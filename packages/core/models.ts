import type { AppConfig, LlmThinking } from './config.ts';
import { apiPost } from './net.ts';
import { Llm, type Dialect, type Effort } from './llm.ts';

export type ProviderId = 'deepseek' | 'kimi' | 'zhipu' | 'qwen';
/** flash：快、便宜，用于批量分析、翻译、摘要；reason：强推理，用于产品评审首版与红队批评 */
export type Tier = 'flash' | 'reason';

export interface Provider { label: string; keyEnv: string; baseUrl: string; dialect: Dialect }

export const PROVIDERS: Record<ProviderId, Provider> = {
  deepseek: { label: 'DeepSeek', keyEnv: 'DEEPSEEK_API_KEY', baseUrl: 'https://api.deepseek.com', dialect: 'deepseek' },
  kimi: { label: 'Kimi', keyEnv: 'MOONSHOT_API_KEY', baseUrl: 'https://api.moonshot.cn/v1', dialect: 'kimi' },
  zhipu: { label: '智谱', keyEnv: 'ZHIPU_API_KEY', baseUrl: 'https://open.bigmodel.cn/api/paas/v4', dialect: 'zhipu' },
  qwen: { label: '千问', keyEnv: 'DASHSCOPE_API_KEY', baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', dialect: 'qwen' },
};

/**
 * 已对照官方文档核实的型号（2026-12）。没列出的型号也能配置，是否思考按所在档位决定。
 * Kimi 没有 flash 型号：highspeed 约快 3 倍但价格翻倍，不适合批量任务
 */
export const CATALOG: { provider: ProviderId; model: string; tier: Tier; vision: boolean; note: string }[] = [
  { provider: 'deepseek', model: 'deepseek-flash', tier: 'flash', vision: true, note: '默认模型，思考关闭' },
  { provider: 'kimi', model: 'kimi-k3.1-pro', tier: 'reason', vision: true, note: 'Kimi 旗舰，始终思考；图片只收 base64' },
  { provider: 'kimi', model: 'kimi-k3.1-pro-highspeed', tier: 'reason', vision: true, note: '同等能力约 3 倍速度，价格翻倍' },
  { provider: 'zhipu', model: 'glm-5.3', tier: 'reason', vision: false, note: '智谱旗舰，始终思考，只收文本' },
  { provider: 'zhipu', model: 'glm-5.3-flash', tier: 'flash', vision: true, note: '轻量版，思考关不掉，按 low 强度' },
  { provider: 'qwen', model: 'qwen4-max', tier: 'reason', vision: true, note: '千问旗舰，思考可开关' },
  { provider: 'qwen', model: 'qwen3.8-flash', tier: 'flash', vision: true, note: '轻量版，flash 档关闭思考' },
];

/** 目录外的型号不确定能否看图，按不支持处理（带图的调用回退 flash）；DeepSeek 沿用原来的假设 */
export function visionOf(ref: ModelRef): boolean {
  return CATALOG.find((c) => c.provider === ref.provider && c.model === ref.model)?.vision ?? ref.provider === 'deepseek';
}

/** 按任务选模型：各任务的默认档位；OPC_MODEL_<TASK> 可单独指定 */
export const TASKS = {
  default: 'flash',
  pm_review: 'reason',
  pm_critique: 'reason',
} as const satisfies Record<string, Tier>;
export type Task = keyof typeof TASKS;

export interface ModelRef { provider: ProviderId; model: string }

export interface ModelsConfig {
  flash: ModelRef;
  /** 未配置时推理任务回退到 flash */
  reason: ModelRef | null;
  tasks: Partial<Record<Task, ModelRef | Tier>>;
  effort: Effort;
  keys: Record<ProviderId, string>;
  /** DeepSeek 沿用 OPC_LLM_BASE_URL / OPC_LLM_THINKING */
  deepseekBaseUrl: string;
  deepseekThinking: LlmThinking;
  concurrency: number;
}

export function parseRef(raw: string, name: string): ModelRef {
  const m = raw.trim().match(/^([a-z]+):([\w.\-]+)$/i);
  const provider = m?.[1].toLowerCase();
  if (!m || !provider || !(provider in PROVIDERS)) {
    throw new Error(`${name} 格式应为 厂商:型号，厂商可选 ${Object.keys(PROVIDERS).join(' / ')}，例如 kimi:kimi-k3.1-pro`);
  }
  return { provider: provider as ProviderId, model: m[2] };
}

const envKey = (task: string) => `OPC_MODEL_${task.toUpperCase()}`;

export function modelsConfig(env: NodeJS.ProcessEnv, llm: AppConfig['llm']): ModelsConfig {
  const get = (k: string) => env[k]?.trim() || '';
  const effort = (get('OPC_REASONING_EFFORT') || 'high').toLowerCase();
  if (effort !== 'low' && effort !== 'high' && effort !== 'max') throw new Error('OPC_REASONING_EFFORT 只能是 low、high 或 max');
  const tasks: ModelsConfig['tasks'] = {};
  for (const t of Object.keys(TASKS) as Task[]) {
    const v = get(envKey(t));
    if (!v || t === 'default') continue;
    tasks[t] = v === 'flash' || v === 'reason' ? v : parseRef(v, envKey(t));
  }
  return {
    flash: get('OPC_MODEL_FLASH') ? parseRef(get('OPC_MODEL_FLASH'), 'OPC_MODEL_FLASH') : { provider: 'deepseek', model: llm.model },
    reason: get('OPC_MODEL_REASON') ? parseRef(get('OPC_MODEL_REASON'), 'OPC_MODEL_REASON') : null,
    tasks,
    effort,
    keys: {
      deepseek: llm.apiKey,
      kimi: get(PROVIDERS.kimi.keyEnv),
      zhipu: get(PROVIDERS.zhipu.keyEnv),
      qwen: get(PROVIDERS.qwen.keyEnv),
    },
    deepseekBaseUrl: llm.baseUrl,
    deepseekThinking: llm.thinking,
    concurrency: llm.concurrency,
  };
}

export interface RouteStatus { task: Task; tier: Tier; provider: ProviderId; label: string; model: string; reasoning: boolean; note?: string }

type Post = typeof apiPost;

/** 模型路由：同一型号与强度共用一个 Llm 实例（共享并发上限） */
export class Models {
  readonly cfg: ModelsConfig;
  readonly flash: Llm;
  private readonly post: Post;
  private readonly pool = new Map<string, Llm>();
  private readonly routes = new Map<Task, { llm: Llm; status: RouteStatus }>();

  constructor(cfg: ModelsConfig, post: Post = apiPost) {
    this.cfg = cfg;
    this.post = post;
    this.flash = this.make(cfg.flash, 'flash');
    for (const t of Object.keys(TASKS) as Task[]) this.routes.set(t, this.route(t));
  }

  /** 某个任务该用的模型 */
  for(task: Task): Llm {
    return this.routes.get(task)!.llm;
  }

  status(): RouteStatus[] {
    return [...this.routes.values()].map((r) => r.status);
  }

  /** 已配置密钥的厂商 */
  ready(): ProviderId[] {
    return (Object.keys(PROVIDERS) as ProviderId[]).filter((p) => this.cfg.keys[p]);
  }

  private route(task: Task): { llm: Llm; status: RouteStatus } {
    const pick = this.cfg.tasks[task] ?? TASKS[task];
    const tier: Tier = typeof pick === 'string' ? pick : TASKS[task];
    const want = typeof pick === 'string' ? (pick === 'reason' ? this.cfg.reason : this.cfg.flash) : pick;
    let note: string | undefined;
    let ref = want;
    if (!ref) {
      ref = this.cfg.flash;
      note = '未配置 OPC_MODEL_REASON，用 flash 模型';
    } else if (!this.cfg.keys[ref.provider] && ref !== this.cfg.flash) {
      note = `未配置 ${PROVIDERS[ref.provider].keyEnv}，${PROVIDERS[ref.provider].label} ${ref.model} 不可用，用 flash 模型`;
      ref = this.cfg.flash;
    }
    const useTier: Tier = note ? 'flash' : tier;
    const llm = ref === this.cfg.flash && useTier === 'flash' ? this.flash : this.make(ref, useTier);
    return { llm, status: { task, tier: useTier, provider: ref.provider, label: PROVIDERS[ref.provider].label, model: ref.model, reasoning: llm.reasoning, ...(note ? { note } : {}) } };
  }

  private make(ref: ModelRef, tier: Tier): Llm {
    const p = PROVIDERS[ref.provider];
    const ds = ref.provider === 'deepseek';
    const effort = tier === 'reason' ? this.cfg.effort : null;
    const thinking: LlmThinking = ds ? (tier === 'reason' ? 'on' : this.cfg.deepseekThinking) : null;
    const key = `${ref.provider}:${ref.model}:${effort ?? '-'}:${thinking ?? '-'}`;
    let llm = this.pool.get(key);
    if (!llm) {
      llm = new Llm(
        {
          apiKey: this.cfg.keys[ref.provider],
          baseUrl: ds ? this.cfg.deepseekBaseUrl : p.baseUrl,
          model: ref.model,
          thinking,
          concurrency: this.cfg.concurrency,
          dialect: p.dialect,
          effort,
          keyEnv: p.keyEnv,
          vision: visionOf(ref),
        },
        this.post,
      );
      this.pool.set(key, llm);
    }
    return llm;
  }
}
