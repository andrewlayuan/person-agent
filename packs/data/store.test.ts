import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { openDb } from '../../packages/core/db.ts';
import type { DB } from '../../packages/core/db.ts';
import { INDICATOR_BY_ID } from './catalog.ts';
import { DataMonitor, JOBS, beijingDate } from './service.ts';
import type { Job } from './service.ts';
import { MAX_DOC_TRIES, dataView, exportCsv, exportRows, markDoc, needsWork, retryDocs, savePoints, seriesOf, sourceState, verify } from './store.ts';

function tmpDb(): { db: DB; done: () => void } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'opc-data-'));
  const db = openDb(path.join(dir, 't.db'));
  return { db, done: () => (db.close(), fs.rmSync(dir, { recursive: true, force: true })) };
}

const ob = (indicator: string, period: string, value: number) => ({ indicator, period, value, snippet: `${indicator} ${value}` });

test('verify：主来源按目录顺序，容差内一致，超出为不一致', () => {
  const cpi = INDICATOR_BY_ID.get('cpi_yoy')!;
  assert.deepEqual(verify(cpi, [{ source: 'oecd', value: 0.3 }, { source: 'nbs', value: 0.3 }]), { value: 0.3, source: 'nbs', status: 'confirmed' });
  assert.deepEqual(verify(cpi, [{ source: 'nbs', value: 0.2 }, { source: 'oecd', value: 0.5 }]), { value: 0.2, source: 'nbs', status: 'conflict' });
  assert.equal(verify(cpi, [{ source: 'oecd', value: 0.4 }])!.status, 'single');
  assert.equal(verify(cpi, []), null);
  const pop = INDICATOR_BY_ID.get('population')!;
  assert.equal(verify(pop, [{ source: 'nbs-gb', value: 140489 }, { source: 'wb', value: 140897.5 }])!.status, 'confirmed', '人口用相对容差 0.5%');
  assert.equal(verify(pop, [{ source: 'nbs-gb', value: 140489 }, { source: 'wb', value: 150000 }])!.status, 'conflict');
});

test('savePoints：拒绝未知指标、来源不符、期格式不对、越界值；同期同来源覆盖', () => {
  const { db, done } = tmpDb();
  try {
    const r = savePoints(db, [ob('cpi_yoy', '2026-10', 0.7), ob('nope', '2026-10', 1), ob('cpi_yoy', '2026-13', 1), ob('cpi_yoy', '2026', 1), ob('cpi_yoy', '2026-09', 99), ob('population', '2025', 140489)], { source: 'nbs', url: 'https://x/1' });
    assert.equal(r.saved, 1);
    assert.equal(r.rejected.length, 5);
    assert.match(r.rejected.join('\n'), /未知指标/);
    assert.match(r.rejected.join('\n'), /格式不对/);
    assert.match(r.rejected.join('\n'), /99 超出合理范围/);
    assert.match(r.rejected.join('\n'), /来源 nbs 不在目录里/);
    savePoints(db, [ob('cpi_yoy', '2026-10', 0.8)], { source: 'nbs', url: 'https://x/2' });
    const s = seriesOf(db, 'cpi_yoy');
    assert.equal(s.length, 1);
    assert.equal(s[0].value, 0.8);
    assert.equal(s[0].sources[0].url, 'https://x/2');
  } finally {
    done();
  }
});

test('发布重试：解析不出最多 3 次；正文取不到另记，不占解析次数', () => {
  const { db, done } = tmpDb();
  try {
    const d = { url: 'https://x/a', source: 'mof', title: 'A', publishedAt: '2026-03-19', points: 0 };
    assert.equal(needsWork(db, d.url), true);
    for (let i = 0; i < 10; i++) markDoc(db, { ...d, fetchFailed: true });
    assert.equal(needsWork(db, d.url), true, '502 十次后仍重试');
    assert.deepEqual(retryDocs(db, 'mof', '2026-01-01').map((x) => x.url), [d.url]);
    for (let i = 0; i < MAX_DOC_TRIES; i++) markDoc(db, d);
    assert.equal(needsWork(db, d.url), false, '解析失败到上限后不再取');
    assert.deepEqual(retryDocs(db, 'mof', '2026-01-01'), []);
    markDoc(db, { ...d, url: 'https://x/b', points: 5 });
    assert.equal(needsWork(db, 'https://x/b'), false);
  } finally {
    done();
  }
});

test('dataView 与导出：月度只给所选年份，年度给近 12 年；CSV 带 BOM、转义', () => {
  const { db, done } = tmpDb();
  try {
    savePoints(db, [ob('cpi_yoy', '2025-12', 0.1), ob('cpi_yoy', '2026-09', 0.3), ob('cpi_yoy', '2026-10', 0.2)], { source: 'nbs', url: 'https://x/1' });
    savePoints(db, [ob('cpi_yoy', '2026-10', 0.5)], { source: 'oecd', url: 'https://o/1' });
    savePoints(db, [ob('population', '2013', 136000), ob('population', '2025', 140489)], { source: 'nbs-gb', url: 'https://x/gb' });
    const v = dataView(db, 2026, [{ id: 'nbs', label: '国家统计局' }]);
    const cpi = v.indicators.find((i) => i.id === 'cpi_yoy')!;
    assert.deepEqual(cpi.points.map((p) => p.period), ['2026-09', '2026-10']);
    assert.equal(cpi.latest!.status, 'conflict');
    assert.equal(cpi.prev!.period, '2026-09');
    assert.deepEqual(v.indicators.find((i) => i.id === 'population')!.points.map((p) => p.period), ['2025'], '2013 不在近 12 年内');
    assert.deepEqual(v.years, [2026, 2025]);
    assert.equal(v.sources[0].label, '国家统计局');
    const v25 = dataView(db, 2025, []);
    assert.equal(v25.indicators.find((i) => i.id === 'cpi_yoy')!.latest!.period, '2025-12', '看往年时最新值截止到当年');
    const rows = exportRows(db);
    const r = rows.find((x) => x.indicator === 'cpi_yoy' && x.period === '2026-10')!;
    assert.equal(r.factor, '经济');
    assert.equal(r.sources.length, 2);
    const csv = exportCsv(db);
    assert.ok(csv.startsWith('\ufeff要素,指标ID'));
    assert.match(csv, /经济,cpi_yoy,CPI 同比,%,month,否,2026-10,0\.2,来源不一致,国家统计局·专项发布=0\.2；OECD=0\.5,https:\/\/x\/1\r\n/);
  } finally {
    done();
  }
});

test('beijingDate：按东八区换日', () => {
  assert.equal(beijingDate(Date.UTC(2026, 11, 31, 16, 30)), '2027-01-01');
  assert.equal(beijingDate(Date.UTC(2026, 11, 31, 15, 30)), '2026-12-31');
});

/** 假的统计局：两页列表 + 正文；记录请求过的网址 */
function fakeNbs(pages: Record<string, string>) {
  const hits: string[] = [];
  return {
    hits,
    get: async (url: string) => {
      hits.push(url);
      const body = pages[url];
      if (body === undefined) throw new Error('HTTP 404');
      if (body === '502') throw new Error('HTTP 502');
      return body;
    },
  };
}

const L = 'https://www.stats.gov.cn/sj/zxfb/';
const a = (d: string, n: number, title: string) => `<a href="./${d.slice(0, 6)}/t${d}_${n}.html" title="${title}">${title}</a>`;

test('crawl：首次回填翻到年初；目录外的页脚链接不算；失败的正文下次按网址重取', async () => {
  const { db, done } = tmpDb();
  try {
    const p1 = `${L}202611/t20261116_2.html`;
    const p2 = `${L}202610/t20261010_3.html`;
    const p3 = `${L}202601/t20260119_4.html`;
    const pages: Record<string, string> = {
      [L]: a('20261116', 2, '10月份国民经济运行总体平稳') + a('20261010', 3, '2026年9月份居民消费价格同比上涨0.3%') + '<a href="https://www.stats.gov.cn/xxgk/t20230101_1.html">联系我们</a>',
      [`${L}index_1.html`]: a('20260119', 4, '2026年1月份居民消费价格同比上涨0.2%') + a('20251215', 5, '2025年11月份居民消费价格同比上涨0.1%'),
      [p1]: '<p>10月份，全国城镇调查失业率为5.1%，比上月</p>',
      [p2]: '502',
      [p3]: '<p>1月份，全国居民消费价格同比上涨0.2%。</p>',
    };
    const f = fakeNbs(pages);
    const nbs = JOBS.find((j) => j.id === 'nbs')!;
    const now = Date.UTC(2026, 11, 1, 2);
    const m = new DataMonitor(db, { jobs: [nbs], get: f.get, log: () => {}, now: () => now });
    const res = await m.run({ force: true });
    assert.equal(res, '国家统计局 2');
    assert.ok(f.hits.includes(`${L}index_1.html`), '翻到第 2 页');
    assert.ok(!f.hits.some((u) => u.includes('20251215')), '去年的发布不取');
    assert.ok(!f.hits.some((u) => u.includes('xxgk')), '页脚链接不取');
    assert.equal(seriesOf(db, 'unemployment')[0].period, '2026-10');
    assert.equal(seriesOf(db, 'cpi_yoy')[0].period, '2026-01');
    const s = sourceState(db, 'nbs')!;
    assert.equal(s.backfill_year, 2026);
    assert.match(s.last_error!, /HTTP 502/);
    // 第二轮：正文恢复；只看第一页，按网址重取失败的那篇
    pages[p2] = '<p>9月份，全国居民消费价格同比上涨0.3%。</p>';
    f.hits.length = 0;
    await m.run({ force: true });
    assert.equal(f.hits[0], p2, '先重取失败的发布');
    assert.ok(!f.hits.includes(`${L}index_1.html`), '回填过后，第一页没有新发布就不往后翻');
    assert.equal(seriesOf(db, 'cpi_yoy').find((p) => p.period === '2026-09')!.value, 0.3);
    assert.equal(f.hits.filter((u) => u === p1).length, 0, '已解析的不重复取');
  } finally {
    done();
  }
});

test('DataMonitor：到期判断、失败 2 小时后重试、并发保护', async () => {
  const { db, done } = tmpDb();
  try {
    let t = Date.UTC(2026, 11, 1);
    let calls = 0;
    let fail = true;
    let release: () => void = () => {};
    const job: Job = {
      id: 'wb',
      label: '世界银行',
      everyH: 24,
      hosts: [],
      run: async () => {
        calls++;
        if (fail) throw new Error('断网');
        await new Promise<void>((r) => (release = r));
        return { points: 1, notes: [] };
      },
    };
    const m = new DataMonitor(db, { jobs: [job], get: async () => '', log: () => {}, now: () => t });
    assert.equal(await m.run(), '世界银行 失败');
    t += 3600e3;
    assert.equal(await m.run(), '没有到期的来源', '失败后 1 小时不重试');
    t += 3600e3;
    fail = false;
    const p = m.run();
    assert.equal(m.state.running, true);
    assert.equal(await m.run(), '数据更新已在进行');
    release();
    assert.equal(await p, '世界银行 1');
    assert.equal(calls, 2);
    t += 23 * 3600e3;
    assert.equal(m.due(job), false, '成功后按 24 小时间隔');
    t += 3600e3;
    assert.equal(m.due(job), true);
  } finally {
    done();
  }
});

test('DataMonitor：每轮结束后调用 after（分析总结），出错只记日志不影响结果', async () => {
  const { db, done } = tmpDb();
  try {
    const t = Date.UTC(2026, 11, 1);
    const job: Job = { id: 'wb', label: '世界银行', everyH: 24, hosts: [], run: async () => ({ points: 2, notes: [] }) };
    const years: number[] = [];
    const logs: string[] = [];
    let phase = '';
    const m = new DataMonitor(db, {
      jobs: [job],
      get: async () => '',
      log: (s) => logs.push(s),
      now: () => t,
      after: async (y) => {
        phase = m.state.phase;
        years.push(y);
        if (years.length === 2) throw new Error('模型超时');
      },
    });
    assert.equal(await m.run(), '世界银行 2');
    assert.deepEqual(years, [2026]);
    assert.equal(phase, '分析总结', '运行中显示在做分析总结');
    assert.equal(await m.run(), '没有到期的来源', 'after 出错不影响本轮结果');
    assert.deepEqual(years, [2026, 2026], '没有到期的来源也调用（数据不变时 after 自己跳过）');
    assert.match(logs.join('\n'), /分析总结出错：模型超时/);
    assert.equal(m.state.running, false);
  } finally {
    done();
  }
});
