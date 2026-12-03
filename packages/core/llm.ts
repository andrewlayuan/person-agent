import { allowHost, apiPost } from './net.ts';

/** 多模态内容块；图片只能出现在 user 消息里 */
export type ContentPart = { type: 'text'; text: string } | { type: 'image_url'; image_url: { url: string } };

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string | ContentPart[];
  /** 只在 Kimi 续写时回传上一段的思考内容（K3 系列要求多轮时原样带回） */
  reasoning_content?: string;
}

/**
 * 请求方言：各家兼容 OpenAI 接口，但思考开关、输出上限字段和固定参数不同。
 * deepseek：thinking {type}；kimi：始终思考，顶层 reasoning_effort，max_completion_tokens，temperature 固定不传；
 * zhipu：thinking 必须 enabled + reasoning_effort；qwen：enable_thinking 开关，思考时用 max_completion_tokens
 */
export type Dialect = 'deepseek' | 'kimi' | 'zhipu' | 'qwen';
export type Effort = 'low' | 'high' | 'max';

export interface LlmOptions {
  apiKey: string;
  baseUrl: string;
  model: string;
  /** on / off 时发送 thinking 参数；null 或缺省时不发送（仅 deepseek 方言） */
  thinking?: 'on' | 'off' | null;
  concurrency: number;
  /** 缺省为 deepseek */
  dialect?: Dialect;
  /** 推理强度；null 表示尽量不思考（千问关闭思考，Kimi / 智谱关不掉，按 low 处理） */
  effort?: Effort | null;
  /** 缺少密钥时报错里提示的环境变量名 */
  keyEnv?: string;
  /** 是否接受图片输入；缺省视为支持（DeepSeek 默认模型支持） */
  vision?: boolean;
}

export class LlmError extends Error {}

export interface ChatOptions { json?: boolean; maxTokens?: number; temperature?: number; timeoutMs?: number }
type Post = typeof apiPost;

/** 思考内容与回答共用输出上限：按推理强度在调用方给的上限之上预留思考额度 */
export const REASONING_HEADROOM: Record<Effort, number> = { low: 4000, high: 12000, max: 24000 };
/** 各家思考模式下单次输出上限的公共下界（智谱 GLM-5.3 为 131072） */
const OUTPUT_CAP = 131072;
/** 思考模型的超时：调用方超时的 3 倍，至少 3 分钟 */
const REASONING_MIN_TIMEOUT_MS = 180_000;
const QWEN_EFFORT: Record<Effort, string> = { low: 'low', high: 'high', max: 'xhigh' };

/** 这次调用实际会不会思考（决定是否预留额度、放宽超时） */
export function reasons(o: Pick<LlmOptions, 'dialect' | 'effort' | 'thinking'>): boolean {
  const d = o.dialect ?? 'deepseek';
  if (d === 'deepseek') return o.thinking === 'on';
  if (d === 'qwen') return Boolean(o.effort);
  return true;
}

/** 按方言组装请求体（导出供测试） */
export function requestBody(opts: LlmOptions, messages: ChatMessage[], o: ChatOptions): Record<string, unknown> {
  const d = opts.dialect ?? 'deepseek';
  const max = o.maxTokens ?? 1200;
  const temperature = o.temperature ?? 0.3;
  const json = o.json ? { response_format: { type: 'json_object' } } : {};
  const base = { model: opts.model, messages: d === 'kimi' ? messages : messages.map(({ reasoning_content: _, ...m }) => m), stream: false };
  const effort: Effort = opts.effort ?? 'low';
  const budget = Math.min(OUTPUT_CAP, max + REASONING_HEADROOM[effort]);
  switch (d) {
    case 'deepseek':
      return {
        ...base, temperature, max_tokens: max, ...json,
        ...(opts.thinking ? { thinking: { type: opts.thinking === 'on' ? 'enabled' : 'disabled' } } : {}),
      };
    case 'kimi':
      // 官方文档只给了 json_schema 严格模式，没有说明 json_object，JSON 由提示词约束，解析时再兜底
      return { ...base, reasoning_effort: effort, max_completion_tokens: budget };
    case 'zhipu':
      return { ...base, thinking: { type: 'enabled' }, reasoning_effort: effort, temperature: Math.min(1, temperature), max_tokens: budget, ...json };
    case 'qwen':
      // 思考模式下 max_tokens 只接受 1–32768，改用覆盖思考+回答的 max_completion_tokens；思考时不传 response_format（文档未说明二者可同用）
      return opts.effort
        ? { ...base, enable_thinking: true, reasoning_effort: QWEN_EFFORT[opts.effort], max_completion_tokens: budget }
        : { ...base, enable_thinking: false, temperature, max_tokens: max, ...json };
  }
}

/** 输出达到上限后，最多自动续写的次数 */
export const CONTINUE_MAX = 2;
const CONTINUE_PROMPT = '你上一条回复因长度限制被截断。请从中断处直接接着写，不要重复已经写过的内容，不要加任何开场白、标记或说明。';

export class Llm {
  private active = 0;
  private waiters: (() => void)[] = [];
  readonly opts: LlmOptions;
  private readonly post: Post;

  constructor(opts: LlmOptions, post: Post = apiPost) {
    this.opts = opts;
    this.post = post;
    if (opts.apiKey) allowHost(new URL(opts.baseUrl).hostname);
  }

  get enabled(): boolean {
    return Boolean(this.opts.apiKey);
  }

  private async slot<T>(fn: () => Promise<T>): Promise<T> {
    if (this.active >= this.opts.concurrency) await new Promise<void>((r) => this.waiters.push(r));
    this.active++;
    try {
      return await fn();
    } finally {
      this.active--;
      this.waiters.shift()?.();
    }
  }

  async chat(messages: ChatMessage[], o: ChatOptions = {}): Promise<string> {
    return (await this.complete(messages, o)).content;
  }

  /** 长文输出：被长度截断时从断点续写，最多 CONTINUE_MAX 次；仍未写完时 truncated 为 true */
  async chatLong(messages: ChatMessage[], o: ChatOptions = {}): Promise<{ content: string; truncated: boolean }> {
    let r = await this.complete(messages, o);
    let content = r.content;
    for (let i = 0; i < CONTINUE_MAX && r.finish === 'length'; i++) {
      const prev: ChatMessage = { role: 'assistant', content, ...(r.reasoning ? { reasoning_content: r.reasoning } : {}) };
      r = await this.complete([...messages, prev, { role: 'user', content: CONTINUE_PROMPT }], o);
      content += r.content;
    }
    return { content, truncated: r.finish === 'length' };
  }

  /** 是否为思考调用（预留思考额度、放宽超时） */
  get reasoning(): boolean {
    return reasons(this.opts);
  }

  private async complete(messages: ChatMessage[], o: ChatOptions): Promise<{ content: string; finish: string; reasoning?: string }> {
    if (!this.enabled) throw new LlmError(`未配置 ${this.opts.keyEnv ?? 'DEEPSEEK_API_KEY'}，无法调用模型`);
    const timeoutMs = this.reasoning ? Math.max(3 * (o.timeoutMs ?? 30000), REASONING_MIN_TIMEOUT_MS) : o.timeoutMs;
    return this.slot(async () => {
      let lastErr: unknown;
      for (let attempt = 0; attempt < 3; attempt++) {
        try {
          const res = await this.post(
            `${this.opts.baseUrl}/chat/completions`,
            { authorization: `Bearer ${this.opts.apiKey}` },
            requestBody(this.opts, messages, o),
            timeoutMs,
          );
          if (res.status === 429 || res.status >= 500) {
            lastErr = new LlmError(`模型服务暂时不可用（HTTP ${res.status}）`);
            await new Promise((r) => setTimeout(r, 2000 * (attempt + 1)));
            continue;
          }
          if (res.status !== 200) {
            const msg = (res.json as { error?: { message?: string } } | null)?.error?.message ?? res.text.slice(0, 200);
            throw new LlmError(`模型调用失败（HTTP ${res.status}）：${msg}`);
          }
          const choice = (res.json as { choices?: { message?: unknown; finish_reason?: string }[] } | null)?.choices?.[0];
          const msg = choice?.message as { content?: unknown; reasoning_content?: unknown } | undefined;
          const finish = String(choice?.finish_reason ?? '');
          // 思考模型在思考阶段就用完上限时 content 可能为 null，按空正文 + length 交给续写处理
          const content = typeof msg?.content === 'string' ? msg.content : msg?.content == null && finish === 'length' ? '' : null;
          if (content === null) throw new LlmError('模型返回格式异常');
          const reasoning = this.opts.dialect === 'kimi' && typeof msg?.reasoning_content === 'string' ? msg.reasoning_content : undefined;
          return { content, finish, ...(reasoning ? { reasoning } : {}) };
        } catch (e) {
          if (e instanceof LlmError && !String(e.message).includes('暂时不可用')) throw e;
          lastErr = e;
          await new Promise((r) => setTimeout(r, 1500 * (attempt + 1)));
        }
      }
      throw lastErr instanceof Error ? lastErr : new LlmError(String(lastErr));
    });
  }

  async json<T>(messages: ChatMessage[], maxTokens = 1200, timeoutMs?: number): Promise<T> {
    const text = await this.chat(messages, { json: true, maxTokens, ...(timeoutMs ? { timeoutMs } : {}) });
    try {
      return JSON.parse(text) as T;
    } catch {
      const m = text.match(/\{[\s\S]*\}/);
      if (m) return JSON.parse(m[0]) as T;
      throw new LlmError('模型未返回合法 JSON');
    }
  }
}
