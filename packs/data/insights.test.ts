import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { openDb } from '../../packages/core/db.ts';
import type { DB } from '../../packages/core/db.ts';
import type { Llm } from '../../packages/core/llm.ts';
import { INDICATOR_BY_ID } from './catalog.ts';
import { DataInsights, PROMPT_VERSION, RETRY_AFTER_H, acceptModelDims, basisOf, dimFacts, factOf, factorHash, insightsView, periodLabel, ruleInsight, unknownNumbers } from './insights.ts';
import { allSeries, savePoints } from './store.ts';
import type { PointView } from './store.ts';

function tmpDb(): { db: DB; done: () => void } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'opc-ins-'));
  const db = openDb(path.join(dir, 't.db'));
  return { db, done: () => (db.close(), fs.rmSync(dir, { recursive: true, force: true })) };
}

const def = (id: string) => INDICATOR_BY_ID.get(id)!;
const pv = (period: string, value: number) => ({ period, value, status: 'single', sources: [] }) as unknown as PointView;
const save = (db: DB, source: Parameters<typeof savePoints>[2]['source'], rows: [string, string, number][]) =>
  savePoints(db, rows.map(([indicator, period, value]) => ({ indicator, period, value, snippet: '' })), { source, url: 'https://x/1' });

/** 经济（通货膨胀率、利率）与人口（收入分配）各有数据，其他要素没有 */
function seed(db: DB): void {
  save(db, 'nbs', [
    ['cpi_yoy', '2025-10', 0.2],
    ['cpi_yoy', '2026-08', 0.5],
    ['cpi_yoy', '2026-09', 0.4],
    ['cpi_yoy', '2026-10', 0.7],
    ['income_pc', '2025-09', 32509],
    ['income_pc', '2026-03', 12782],
    ['income_pc', '2026-06', 22981],
    ['income_pc', '2026-09', 34230],
  ]);
  save(db, 'cfets', [
    ['lpr_1y', '2026-09', 3],
    ['lpr_1y', '2026-10', 3],
    ['lpr_1y', '2026-11', 3],
  ]);
  save(db, 'wb', [
    ['deposit_rate', '2023', 1.5],
    ['deposit_rate', '2024', 1.5],
  ]);
}

test('periodLabel：月度、累计、季度、年度的写法', () => {
  assert.equal(periodLabel(def('cpi_yoy'), '2026-10'), '2026年10月');
  assert.equal(periodLabel(def('export_yoy'), '2026-10'), '2026年1—10月');
  assert.equal(periodLabel(def('export_yoy'), '2026-01'), '2026年1月');
  assert.equal(periodLabel(def('income_pc'), '2026-09'), '2026年前三季度');
  assert.equal(periodLabel(def('deposit_rate'), '2024'), '2024年');
});

test('factOf：上期、上年同期、今年区间；累计水平量不比上期；过旧或当年无数据为 null', () => {
  const cpi = factOf(def('cpi_yoy'), [pv('2025-10', 0.2), pv('2026-08', 0.5), pv('2026-09', 0.4), pv('2026-10', 0.7)], 2026)!;
  assert.equal(cpi.latest.label, '2026年10月');
  assert.deepEqual(cpi.prev, { label: '2026年9月', value: '0.4', delta: 0.3, deltaText: '上升0.3个百分点' });
  assert.equal(cpi.lastYear?.deltaText, '上升0.5个百分点');
  assert.deepEqual(cpi.range, { min: '0.4', minLabel: '2026年9月', max: '0.7', maxLabel: '2026年10月' });
  const income = factOf(def('income_pc'), [pv('2025-09', 32509), pv('2026-03', 12782), pv('2026-06', 22981), pv('2026-09', 34230)], 2026)!;
  assert.equal(income.prev, null, '前三季度累计收入和上半年比没有意义');
  assert.equal(income.range, null);
  assert.equal(income.lastYear?.deltaText, '上升1721元');
  assert.equal(factOf(def('cpi_yoy'), [pv('2025-12', 0.1)], 2026), null, '当年没有数据');
  assert.equal(factOf(def('deposit_rate'), [pv('2021', 1.5)], 2026), null, '年度数据超过 3 年不算');
  assert.equal(factOf(def('deposit_rate'), [pv('2024', 1.5)], 2026)?.latest.label, '2024年');
});

test('basisOf：月度与年度分开写；随日更新的当期值不算', () => {
  const f = (id: string, list: PointView[]) => factOf(def(id), list, 2026)!;
  assert.equal(basisOf([f('lpr_1y', [pv('2026-11', 3)]), f('deposit_rate', [pv('2024', 1.5)])]), '数据截至2026年11月；年度数据截至2024年');
  assert.equal(basisOf([f('export_yoy', [pv('2026-10', 5)]), f('usdcny', [pv('2026-12', 7.1)])]), '数据截至2026年1—10月');
  assert.equal(basisOf([f('usdcny', [pv('2026-12', 7.1)])]), '数据截至2026年12月', '只有随日更新的指标时仍照写');
});

test('ruleInsight：只陈述数据；区间上下限相同写「保持在」；没有数据时说明', () => {
  const { db, done } = tmpDb();
  try {
    seed(db);
    const all = allSeries(db);
    const rate = ruleInsight(dimFacts(all, { name: '利率', indicators: ['lpr_1y', 'lpr_5y', 'deposit_rate'] }, 2026), 2026);
    assert.equal(rate.origin, 'rule');
    assert.equal(rate.headline, '1 年期 LPR持平于 3.00%');
    assert.match(rate.points[0], /今年以来保持在 3\.00%/);
    assert.doesNotMatch(rate.points.join(''), /～/);
    assert.equal(rate.basis, '数据截至2026年11月；年度数据截至2024年');
    const cpi = ruleInsight(dimFacts(all, { name: '通货膨胀率', indicators: ['cpi_yoy'] }, 2026), 2026);
    assert.equal(cpi.headline, 'CPI 同比升至 0.7%');
    assert.equal(cpi.points[0], 'CPI 同比2026年10月为 0.7%，较2026年9月上升0.3个百分点，比上年同期上升0.5个百分点；今年以来在 0.4～0.7% 之间。');
    assert.deepEqual(ruleInsight([], 2025), { headline: '2025 年暂无数据', points: [], origin: 'rule', basis: '' });
  } finally {
    done();
  }
});

test('unknownNumbers：输入里没有的数字挑出来，月份序数和年份放过', () => {
  assert.deepEqual(unknownNumbers('CPI 2026年10月升至 0.7%，第 3 条：高于 1.2', '序列：2026年10月 0.7'), [1.2]);
  assert.deepEqual(unknownNumbers('涨了 35%', '0.35'), [35]);
});

test('factorHash：数据相同摘要相同；提示词版本变了当数据变了', async () => {
  assert.equal(factorHash('a\nb'), factorHash('a\nb'));
  assert.notEqual(factorHash('a\nb'), factorHash('a\nc'));
  assert.notEqual(factorHash('a', PROMPT_VERSION), factorHash('a', PROMPT_VERSION - 1), '提示词或校验规则改了，旧分析要重做');
  // 用上一版摘要存的分析，这一版读出来标待刷新
  const { db, done } = tmpDb();
  try {
    seed(db);
    await new DataInsights(db, fakeLlm([]), { log: () => {}, now: () => 1 }).refresh(2026);
    assert.equal(insightsView(db, 2026, { modelOk: true }).economy['通货膨胀率'].stale, undefined, '刚生成的标不标待刷新');
    db.prepare('UPDATE data_insights SET input_hash = ? WHERE year = 2026 AND factor = ?').run(factorHash('旧版本写出的分析', PROMPT_VERSION - 1), 'economy');
    assert.equal(insightsView(db, 2026, { modelOk: true }).economy['通货膨胀率'].stale, true, '旧版本摘要对不上，显示待刷新');
  } finally {
    done();
  }
});

test('acceptModelDims：维度名、长度、陌生数字逐维度校验；给出原因用于重写', () => {
  const inputs = new Map([
    ['通货膨胀率', 'CPI 最新：2026年10月 0.7；较2026年9月（0.4）上升0.3个百分点'],
    ['利率', '1 年期 LPR 3.00'],
  ]);
  const pool = [...inputs.values()].join('\n');
  const out = acceptModelDims(
    {
      dims: [
        { name: '通货膨胀率', headline: '物价温和回升', points: ['CPI 升至 0.7% <b>x</b> https://evil.example/a', '  '] },
        { name: '利率', headline: 'LPR 维持 3.00%', points: ['预计明年降到 2.80%'] },
        { name: '不存在', headline: 'x', points: ['y'] },
        { name: '通货膨胀率', headline: '重复', points: ['z'] },
      ],
    },
    inputs,
    { pool },
  );
  assert.deepEqual(out.dims, [{ name: '通货膨胀率', headline: '物价温和回升', points: ['CPI 升至 0.7% ＜b＞x＜/b＞'] }]);
  assert.equal(out.rejected.length, 3);
  assert.match(out.rejected.join('\n'), /利率：出现数据里没有的数字 2\.8/);
  assert.match(out.rejected.join('\n'), /未知或重复的维度「不存在」/);
  assert.match(out.rejected.join('\n'), /未知或重复的维度「通货膨胀率」/);
  assert.match(out.bad.get('利率')!, /出现数据里没有的数字 2\.8/, '未通过的维度带原因，供重写时告诉模型');
  // 同一要素的数字池：可以引用同要素其他维度的数字；只按本维度校验时不算
  const sibling = { dims: [{ name: '利率', headline: 'LPR 维持 3.00%', points: ['远高于 CPI 的 0.7%'] }] };
  assert.equal(acceptModelDims(sibling, inputs, { pool }).dims.length, 1);
  assert.equal(acceptModelDims(sibling, inputs).dims.length, 0, '不给数字池时只认本维度的数字');
  const long = acceptModelDims({ dims: [{ name: '利率', headline: '很'.repeat(31), points: ['a'] }] }, inputs, { pool });
  assert.match(long.rejected[0], /标题为空或超过 30 字/);
  assert.deepEqual(acceptModelDims('oops', inputs), { dims: [], rejected: ['输出里没有 dims'], bad: new Map() });
});

/** 假模型：按「要素：X」回答；经济给通过校验的分析，其他要素报错。重写请求（提示里有「请只重写」）另给一份 */
function fakeLlm(calls: string[], enabled = true, rewrite?: string): Llm {
  return {
    enabled,
    chat: async (m: { content: string }[]) => {
      const u = m[1].content;
      const factor = /^要素：(\S+?)。/.exec(u)?.[1] ?? '?';
      const redo = u.includes('请只重写这些维度');
      calls.push(`${factor}${redo ? '·重写' : ''}`);
      if (factor !== '经济') throw new Error('模型超时');
      if (redo) return rewrite ?? JSON.stringify({ dims: [{ name: '利率', headline: 'LPR 连续保持不变', points: ['1 年期 LPR 为 3.00%。'] }] });
      return JSON.stringify({ dims: [{ name: '通货膨胀率', headline: '物价温和回升', points: ['CPI 同比升至 0.7%，高于 9 月的 0.4%。'] }] });
    },
  } as unknown as Llm;
}

test('DataInsights.refresh：每个有数据的要素一次调用；漏写或未通过的维度重写一次；数据不变不重做；失败 6 小时后再试', async () => {
  const { db, done } = tmpDb();
  try {
    seed(db);
    let t = Date.UTC(2026, 11, 1);
    const calls: string[] = [];
    const logs: string[] = [];
    assert.deepEqual(await new DataInsights(db, fakeLlm(calls, false), { log: () => {} }).refresh(2026), { made: 0, failed: 0, skipped: 0, retried: 0 }, '没配模型不调用');
    assert.equal(calls.length, 0);
    const ins = new DataInsights(db, fakeLlm(calls), { log: (s) => logs.push(s), now: () => t });
    assert.deepEqual(await ins.refresh(2026), { made: 1, failed: 1, skipped: 0, retried: 1 });
    assert.deepEqual(calls.sort(), ['人口', '经济', '经济·重写'], '经济漏写「利率」，重写一次补上');
    assert.match(logs.join('\n'), /经济 分析：1 个维度重写，1 个通过/);
    assert.match(logs.join('\n'), /人口 分析失败：模型超时/);
    assert.deepEqual(Object.keys(insightsView(db, 2026, { modelOk: true }).economy).sort(), ['利率', '通货膨胀率'], '重写通过的分析与第一次的一起存下');
    calls.length = 0;
    t += (RETRY_AFTER_H - 1) * 3600e3;
    assert.deepEqual(await ins.refresh(2026), { made: 0, failed: 0, skipped: 2, retried: 0 }, '数据没变、失败未满 6 小时都跳过');
    assert.equal(calls.length, 0);
    t += 3600e3;
    await ins.refresh(2026);
    assert.deepEqual(calls, ['人口'], '失败的要素满 6 小时再试，成功的不重做');
    calls.length = 0;
    save(db, 'nbs', [['cpi_yoy', '2026-11', 0.9]]);
    assert.equal(insightsView(db, 2026, { modelOk: true }).economy['通货膨胀率'].stale, true, '数据更新后、重写之前标待刷新');
    await ins.refresh(2026);
    assert.deepEqual(calls, ['经济', '经济·重写'], '只有数据变了的要素重做');
  } finally {
    done();
  }
});

test('DataInsights.refresh：重写仍不通过时该维度改用数据要点，原因存下来；重写失败不影响第一次的结果', async () => {
  const { db, done } = tmpDb();
  try {
    seed(db);
    const bad = (n: number) => JSON.stringify({ dims: [{ name: '利率', headline: `LPR 将降到 ${n}%`, points: ['2.80%'] }] });
    let n = 0;
    const llm = {
      enabled: true,
      chat: async (m: { content: string }[]) => {
        const u = m[1].content;
        if (!u.startsWith('要素：经济')) throw new Error('不需要');
        if (u.includes('请只重写这些维度')) return bad(1 + ++n);
        return JSON.stringify({
          dims: [
            { name: '通货膨胀率', headline: '物价温和回升', points: ['CPI 同比升至 0.7%。'] },
            { name: '利率', headline: 'LPR 将降到 2.50%', points: ['还会再降。'] },
          ],
        });
      },
    } as unknown as Llm;
    const r = await new DataInsights(db, llm, { log: () => {}, now: () => 1 }).refresh(2026);
    assert.equal(r.retried, 1);
    const v = insightsView(db, 2026, { modelOk: true }).economy;
    assert.equal(v['利率'].origin, 'rule', '重写仍写出数据里没有的数字，改用数据要点');
    assert.equal(v['通货膨胀率'].origin, 'model');
    const row = db.prepare("SELECT error FROM data_insights WHERE factor = 'economy'").get() as { error: string };
    assert.match(row.error, /^利率：出现数据里没有的数字/);
    // 重写本身报错：第一次通过的维度照常保存
    const db2 = tmpDb();
    try {
      seed(db2.db);
      const flaky = {
        enabled: true,
        chat: async (m: { content: string }[]) => {
          const u = m[1].content;
          if (!u.startsWith('要素：经济')) throw new Error('不需要');
          if (u.includes('请只重写这些维度')) throw new Error('模型超时');
          return JSON.stringify({ dims: [{ name: '通货膨胀率', headline: '物价温和回升', points: ['CPI 同比升至 0.7%。'] }] });
        },
      } as unknown as Llm;
      const logs: string[] = [];
      assert.equal((await new DataInsights(db2.db, flaky, { log: (s) => logs.push(s), now: () => 1 }).refresh(2026)).made, 1);
      assert.match(logs.join('\n'), /经济 分析：重写失败（模型超时），1 个维度改用数据要点/);
      assert.equal(insightsView(db2.db, 2026, { modelOk: true }).economy['通货膨胀率'].origin, 'model');
    } finally {
      db2.done();
    }
  } finally {
    done();
  }
});

test('insightsView：模型分析优先；未覆盖的维度、模型不可用时的过期分析、往年都用规则版', async () => {
  const { db, done } = tmpDb();
  try {
    seed(db);
    await new DataInsights(db, fakeLlm([]), { log: () => {}, now: () => 1000 }).refresh(2026);
    const v = insightsView(db, 2026, { modelOk: false });
    assert.deepEqual(Object.keys(v.economy).sort(), ['利率', '通货膨胀率'], '没有数据的维度不出现');
    assert.deepEqual(v.economy['通货膨胀率'], { headline: '物价温和回升', points: ['CPI 同比升至 0.7%，高于 9 月的 0.4%。'], origin: 'model', basis: '数据截至2026年10月', at: 1000 });
    assert.equal(v.economy['利率'].headline, 'LPR 连续保持不变', '漏写的维度重写后也是模型分析');
    assert.equal(v.economy['利率'].origin, 'model');
    assert.equal(v.population['收入分配'].origin, 'rule', '生成失败的要素用规则版');
    save(db, 'nbs', [['cpi_yoy', '2026-11', 0.9]]);
    assert.equal(insightsView(db, 2026, { modelOk: false }).economy['通货膨胀率'].origin, 'rule', '过期且模型不可用：改用规则版');
    assert.equal(insightsView(db, 2026, { modelOk: true }).economy['通货膨胀率'].origin, 'model');
    const y2025 = insightsView(db, 2025, { modelOk: true }).economy;
    assert.deepEqual(Object.keys(y2025), ['通货膨胀率', '利率']);
    assert.ok(Object.values(y2025).every((i) => i.origin === 'rule'), '往年没有模型分析');
    assert.equal(y2025['通货膨胀率'].basis, '数据截至2025年10月');
  } finally {
    done();
  }
});
