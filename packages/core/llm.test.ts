import { test } from 'node:test';
import assert from 'node:assert/strict';
import { thinkingOf } from './config.ts';
import { Llm, type ChatMessage, type LlmOptions } from './llm.ts';

type Reply = { content: string; finish: string };

function fake(replies: Reply[]) {
  const seen: { messages: ChatMessage[]; max_tokens: number }[] = [];
  const post = async (_url: string, _h: Record<string, string>, body: unknown) => {
    const b = body as { messages: ChatMessage[]; max_tokens: number };
    seen.push({ messages: b.messages, max_tokens: b.max_tokens });
    const r = replies.shift();
    if (!r) throw new Error('no more replies');
    return { status: 200, text: '', json: { choices: [{ message: { content: r.content }, finish_reason: r.finish }] } };
  };
  const llm = new Llm({ apiKey: 'k', baseUrl: 'https://api.example.com', model: 'm', concurrency: 1 }, post);
  return { llm, seen };
}

const ask: ChatMessage[] = [{ role: 'user', content: '写长文' }];

test('chatLong：输出被截断时从断点续写并拼接，最终完整则不标记截断', async () => {
  const { llm, seen } = fake([
    { content: '第一段', finish: 'length' },
    { content: '第二段', finish: 'length' },
    { content: '结尾', finish: 'stop' },
  ]);
  const r = await llm.chatLong(ask, { maxTokens: 100 });
  assert.deepEqual(r, { content: '第一段第二段结尾', truncated: false });
  assert.equal(seen.length, 3);
  const second = seen[1].messages;
  assert.deepEqual(second.slice(0, 1), ask);
  assert.deepEqual(second[1], { role: 'assistant', content: '第一段' });
  assert.equal(second[2].role, 'user');
  assert.match(String(second[2].content), /接着写/);
  assert.deepEqual(seen[2].messages[1], { role: 'assistant', content: '第一段第二段' });
  assert.ok(seen.every((s) => s.max_tokens === 100));
});

test('chatLong：续写次数用尽仍未写完时标记截断', async () => {
  const { llm, seen } = fake([
    { content: 'a', finish: 'length' },
    { content: 'b', finish: 'length' },
    { content: 'c', finish: 'length' },
  ]);
  const r = await llm.chatLong(ask, { maxTokens: 10 });
  assert.deepEqual(r, { content: 'abc', truncated: true });
  assert.equal(seen.length, 3, '默认最多续写 2 次');
});

test('chatLong：一次写完不续写；chat 仍只返回文本', async () => {
  const { llm, seen } = fake([{ content: '完整', finish: 'stop' }, { content: '单次', finish: 'length' }]);
  assert.deepEqual(await llm.chatLong(ask, {}), { content: '完整', truncated: false });
  assert.equal(await llm.chat(ask, {}), '单次');
  assert.equal(seen.length, 2);
});

test('thinking：off / on 时发送对应参数，缺省时不发送', async () => {
  const bodies: Record<string, unknown>[] = [];
  const post = async (_u: string, _h: Record<string, string>, body: unknown) => {
    bodies.push(body as Record<string, unknown>);
    return { status: 200, text: '', json: { choices: [{ message: { content: 'x' }, finish_reason: 'stop' }] } };
  };
  const base: LlmOptions = { apiKey: 'k', baseUrl: 'https://api.example.com', model: 'm', concurrency: 1 };
  for (const thinking of ['off', 'on', null, undefined] as const) await new Llm({ ...base, thinking }, post).chat(ask);
  assert.deepEqual(bodies[0].thinking, { type: 'disabled' });
  assert.deepEqual(bodies[1].thinking, { type: 'enabled' });
  assert.ok(!('thinking' in bodies[2]) && !('thinking' in bodies[3]));
});

test('thinkingOf：auto 时 DeepSeek 官方接口关闭思考，其他接口不发送；非法值报错', () => {
  assert.equal(thinkingOf(undefined, 'https://api.deepseek.com'), 'off');
  assert.equal(thinkingOf(' AUTO ', 'https://api.deepseek.com/v1'), 'off');
  assert.equal(thinkingOf('', 'https://api.example.com'), null);
  assert.equal(thinkingOf('on', 'https://api.deepseek.com'), 'on');
  assert.equal(thinkingOf('off', 'https://api.example.com'), 'off');
  assert.throws(() => thinkingOf('yes', 'https://api.deepseek.com'), /OPC_LLM_THINKING/);
});

import { REASONING_HEADROOM, requestBody } from './llm.ts';

const opt = (o: Partial<LlmOptions>): LlmOptions => ({ apiKey: 'k', baseUrl: 'https://api.example.com', model: 'm', concurrency: 1, ...o });
const withThought: ChatMessage[] = [{ role: 'user', content: '问' }, { role: 'assistant', content: '答', reasoning_content: '想' }];

test('requestBody：Kimi 不传 temperature 与 response_format，用顶层 reasoning_effort 和 max_completion_tokens，保留思考内容', () => {
  const b = requestBody(opt({ dialect: 'kimi', effort: 'high' }), withThought, { json: true, maxTokens: 1000, temperature: 0.5 });
  assert.equal(b.reasoning_effort, 'high');
  assert.equal(b.max_completion_tokens, 1000 + REASONING_HEADROOM.high);
  for (const k of ['temperature', 'max_tokens', 'response_format', 'thinking']) assert.ok(!(k in b), k);
  assert.equal((b.messages as ChatMessage[])[1].reasoning_content, '想');
  assert.equal(requestBody(opt({ dialect: 'kimi', effort: null }), ask, {}).reasoning_effort, 'low', 'Kimi 关不掉思考，flash 档按 low');
});

test('requestBody：智谱必须 thinking enabled，temperature 不超过 1，JSON 用 json_object；不回传思考内容', () => {
  const b = requestBody(opt({ dialect: 'zhipu', effort: 'max' }), withThought, { json: true, maxTokens: 2000, temperature: 1.5 });
  assert.deepEqual(b.thinking, { type: 'enabled' });
  assert.equal(b.reasoning_effort, 'max');
  assert.equal(b.temperature, 1);
  assert.equal(b.max_tokens, 2000 + REASONING_HEADROOM.max);
  assert.deepEqual(b.response_format, { type: 'json_object' });
  assert.ok(!('reasoning_content' in (b.messages as ChatMessage[])[1]));
  assert.equal(requestBody(opt({ dialect: 'zhipu' }), ask, { maxTokens: 200000 }).max_tokens, 131072, '不超过输出上限');
});

test('requestBody：千问推理档开思考、max 映射为 xhigh、用 max_completion_tokens；flash 档关闭思考', () => {
  const r = requestBody(opt({ dialect: 'qwen', effort: 'max' }), ask, { json: true, maxTokens: 500 });
  assert.equal(r.enable_thinking, true);
  assert.equal(r.reasoning_effort, 'xhigh');
  assert.equal(r.max_completion_tokens, 500 + REASONING_HEADROOM.max);
  for (const k of ['max_tokens', 'response_format', 'temperature']) assert.ok(!(k in r), k);
  const f = requestBody(opt({ dialect: 'qwen', effort: null }), ask, { json: true, maxTokens: 500 });
  assert.equal(f.enable_thinking, false);
  assert.equal(f.max_tokens, 500);
  assert.deepEqual(f.response_format, { type: 'json_object' });
  assert.ok(!('reasoning_effort' in f));
});

test('requestBody：DeepSeek 方言与原来一致，不回传思考内容', () => {
  const b = requestBody(opt({ thinking: 'off' }), withThought, { json: true, maxTokens: 300 });
  assert.equal(b.max_tokens, 300);
  assert.equal(b.temperature, 0.3);
  assert.deepEqual(b.thinking, { type: 'disabled' });
  assert.deepEqual(b.response_format, { type: 'json_object' });
  assert.ok(!('reasoning_content' in (b.messages as ChatMessage[])[1]));
});

test('思考模型：放宽超时；思考阶段用完上限（content 为 null）时续写，Kimi 续写带回思考内容', async () => {
  const seen: { body: Record<string, unknown>; timeout?: number }[] = [];
  const replies = [
    { message: { content: null, reasoning_content: '思考一' }, finish_reason: 'length' },
    { message: { content: '正文', reasoning_content: '思考二' }, finish_reason: 'stop' },
  ];
  const post = async (_u: string, _h: Record<string, string>, body: unknown, timeout?: number) => {
    seen.push({ body: body as Record<string, unknown>, timeout });
    return { status: 200, text: '', json: { choices: [replies.shift()] } };
  };
  const llm = new Llm(opt({ dialect: 'kimi', effort: 'high' }), post);
  assert.equal(llm.reasoning, true);
  assert.deepEqual(await llm.chatLong(ask, { timeoutMs: 100_000 }), { content: '正文', truncated: false });
  assert.equal(seen[0].timeout, 300_000);
  const prev = (seen[1].body.messages as ChatMessage[])[1];
  assert.deepEqual(prev, { role: 'assistant', content: '', reasoning_content: '思考一' });

  const flash = new Llm(opt({ dialect: 'qwen', effort: null }), post);
  replies.push({ message: { content: 'x', reasoning_content: '' }, finish_reason: 'stop' });
  await flash.chat(ask, { timeoutMs: 5000 });
  assert.equal(seen[2].timeout, 5000, '不思考时超时不变');
  assert.equal(flash.reasoning, false);
});

test('未配置密钥：报错提示对应的环境变量', async () => {
  const llm = new Llm(opt({ apiKey: '', dialect: 'zhipu', keyEnv: 'ZHIPU_API_KEY' }), async () => ({ status: 200, text: '', json: null }));
  await assert.rejects(llm.chat(ask), /ZHIPU_API_KEY/);
});
