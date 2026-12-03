import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { openDb } from '../../packages/core/db.ts';
import { dataCatalog, dataEvidence } from './gather.ts';

test('取证：dataCatalog 只列有数据且在目录里的指标；dataEvidence 取最新一期的事实，最多 4 条', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'opc-gather-'));
  const db = openDb(path.join(dir, 't.db'));
  try {
    const ins = db.prepare('INSERT INTO data_points(indicator, period, source, value, url, fetched_at) VALUES (?, ?, ?, ?, ?, 1)');
    ins.run('retail_yoy', '2026-09', 'nbs', 3.0, 'https://stats.gov.cn/9');
    ins.run('retail_yoy', '2026-10', 'nbs', 2.9, 'https://stats.gov.cn/10');
    ins.run('retail_yoy', '2026-10', 'nbs-sum', 2.9, 'https://stats.gov.cn/s10');
    ins.run('urbanization', '2025', 'nbs-gb', 67.5, 'https://stats.gov.cn/gb');
    ins.run('no_such_indicator', '2026-10', 'nbs', 1, 'https://x');
    assert.deepEqual(
      dataCatalog(db).map((c) => c.id).sort(),
      ['retail_yoy', 'urbanization'],
    );
    assert.equal(dataCatalog(db).find((c) => c.id === 'urbanization')!.label, '常住人口城镇化率（%）');

    const ev = dataEvidence(db, ['retail_yoy', 'urbanization', 'no_such_indicator', 'cpi_yoy']);
    assert.deepEqual(ev.map((e) => e.indicator), ['retail_yoy', 'urbanization']);
    const r = ev[0];
    assert.equal(r.kind, 'data');
    assert.equal(r.title, '社会消费品零售总额同比');
    assert.equal(r.url, 'https://stats.gov.cn/10');
    assert.match(r.source, /国家统计局/);
    assert.match(r.date, /2026/);
    assert.match(r.text, /2\.9/);
    assert.match(r.text, /3(\.0)?/);
    assert.match(r.text, /多个官方来源一致/);
    assert.doesNotMatch(r.text, /\n/);
    assert.equal(dataEvidence(db, ['retail_yoy', 'retail_yoy', 'urbanization', 'retail_yoy', 'urbanization', 'retail_yoy']).length, 4, '最多取 4 个');
  } finally {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
