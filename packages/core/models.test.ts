import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { AppConfig } from './config.ts';
import { CATALOG, Models, PROVIDERS, TASKS, modelsConfig, parseRef } from './models.ts';

const llm: AppConfig['llm'] = { apiKey: 'ds', baseUrl: 'https://api.deepseek.com', model: 'deepseek-flash', thinking: 'off', concurrency: 2, analyzeLimitPerRun: 10 };
const noPost = async () => ({ status: 200, text: '', json: null });
const build = (env: Record<string, string>) => new Models(modelsConfig(env, llm), noPost);
const route = (m: Models, task: string) => m.status().find((s) => s.task === task)!;

test('parseRef：厂商:型号，厂商须在注册表内', () => {
  assert.deepEqual(parseRef(' Kimi:kimi-k3.1-pro ', 'X'), { provider: 'kimi', model: 'kimi-k3.1-pro' });
  assert.deepEqual(parseRef('qwen:qwen3.8-flash', 'X'), { provider: 'qwen', model: 'qwen3.8-flash' });
  for (const bad of ['kimi-k3', 'openai:gpt', 'kimi:', 'kimi:a b']) assert.throws(() => parseRef(bad, 'OPC_MODEL_REASON'), /OPC_MODEL_REASON/);
});

test('目录：每家都有推理模型，型号都能解析', () => {
  for (const p of Object.keys(PROVIDERS)) if (p !== 'deepseek') assert.ok(CATALOG.some((c) => c.provider === p && c.tier === 'reason'), p);
  for (const c of CATALOG) assert.deepEqual(parseRef(`${c.provider}:${c.model}`, 'x'), { provider: c.provider, model: c.model });
});

test('默认：全部任务用 DeepSeek flash，推理任务注明未配置', () => {
  const m = build({});
  for (const t of Object.keys(TASKS)) assert.equal(m.for(t as keyof typeof TASKS), m.flash, t);
  assert.equal(m.flash.opts.model, 'deepseek-flash');
  assert.equal(m.flash.opts.thinking, 'off');
  assert.match(route(m, 'pm_review').note ?? '', /OPC_MODEL_REASON/);
  assert.equal(route(m, 'default').note, undefined);
  assert.deepEqual(m.ready(), ['deepseek']);
});

test('配置推理模型：缺密钥回退 flash 并说明；有密钥则按方言与强度建实例，同型号共用', () => {
  const miss = build({ OPC_MODEL_REASON: 'kimi:kimi-k3.1-pro' });
  assert.equal(miss.for('pm_review'), miss.flash);
  assert.match(route(miss, 'pm_review').note ?? '', /MOONSHOT_API_KEY/);

  const m = build({ OPC_MODEL_REASON: 'kimi:kimi-k3.1-pro', MOONSHOT_API_KEY: 'mk', OPC_REASONING_EFFORT: 'MAX' });
  const r = m.for('pm_review');
  assert.equal(r.opts.dialect, 'kimi');
  assert.equal(r.opts.baseUrl, 'https://api.moonshot.cn/v1');
  assert.equal(r.opts.effort, 'max');
  assert.equal(r.opts.keyEnv, 'MOONSHOT_API_KEY');
  assert.equal(m.for('pm_critique'), r, '同型号同强度共用一个实例（共享并发）');
  assert.equal(m.for('default'), m.flash);
  assert.deepEqual(route(m, 'pm_review'), { task: 'pm_review', tier: 'reason', provider: 'kimi', label: 'Kimi', model: 'kimi-k3.1-pro', reasoning: true });
});

test('按任务单独指定：厂商:型号或 flash / reason', () => {
  const m = build({
    OPC_MODEL_REASON: 'zhipu:glm-5.3', ZHIPU_API_KEY: 'z', DASHSCOPE_API_KEY: 'q',
    OPC_MODEL_PM_CRITIQUE: 'qwen:qwen4-max', OPC_MODEL_PM_REVIEW: 'flash',
  });
  assert.equal(m.for('pm_review'), m.flash);
  const c = m.for('pm_critique');
  assert.equal(c.opts.dialect, 'qwen');
  assert.equal(c.opts.effort, 'high');
  assert.equal(c.reasoning, true);
  assert.throws(() => build({ OPC_MODEL_PM_REVIEW: 'gpt' }), /OPC_MODEL_PM_REVIEW/);
  assert.throws(() => build({ OPC_REASONING_EFFORT: 'xhigh' }), /OPC_REASONING_EFFORT/);
});

test('flash 换成千问：关闭思考；DeepSeek 推理档开启思考', () => {
  const q = build({ OPC_MODEL_FLASH: 'qwen:qwen3.8-flash', DASHSCOPE_API_KEY: 'q' });
  assert.equal(q.flash.opts.dialect, 'qwen');
  assert.equal(q.flash.opts.effort, null);
  assert.equal(q.flash.reasoning, false);
  const d = build({ OPC_MODEL_REASON: 'deepseek:deepseek-flash' });
  const r = d.for('pm_review');
  assert.notEqual(r, d.flash);
  assert.equal(r.opts.thinking, 'on');
  assert.equal(r.opts.baseUrl, 'https://api.deepseek.com', 'DeepSeek 沿用 OPC_LLM_BASE_URL');
});
