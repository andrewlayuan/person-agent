import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import type { DB } from '../../packages/core/db.ts';
import type { EvidenceDraft } from '../../packs/pm/evidence.ts';
import { assessAndMerge, createProduct } from '../../packs/compliance/store.ts';
import type { Answers } from '../../packs/compliance/rules.ts';
import { tmpWikiDb } from '../../packs/wiki/testutil.ts';
import { sendJson } from './http.ts';
import { competitorAsk, handleWorkspaceApi, type WorkspaceDeps, type WorkspacePm } from './workspace-api.ts';

type Saved = { id: number; content: string; baseN: number; note?: string };
type Asked = { id: number; itemId: number; text: string };

const ANSWERS: Answers = {
  forms: ['app'], audience: 'public', overseas: 'no', charge: ['paid'], ai_use: 'cn_api', ai_output: 'raw', ai_media: ['text'], algo: 'no',
  social: ['none'], companion: 'no', scale: 'prelaunch', pi: ['general'], minors: 'no', cross_border: 'no',
};

function stubPm(): WorkspacePm & { saved: Saved[]; asked: Asked[] } {
  const saved: Saved[] = [];
  const asked: Asked[] = [];
  let n = 5;
  return {
    saved,
    asked,
    saveManual: (id, content, baseN, note) => (saved.push({ id, content, baseN: baseN as number, note }), ++n),
    askAboutItem: (id, itemId, build) => {
      const draft: EvidenceDraft = { kind: 'radar', id: itemId, title: '竞品更新', source: '36氪', date: '2026-12-01', url: 'https://x.test/1', text: '摘要' };
      asked.push({ id, itemId, text: build('[7]', draft) });
      return 77;
    },
  };
}

async function setup() {
  const t = tmpWikiDb();
  const pm = stubPm();
  const deps: WorkspaceDeps = { db: t.db, pm };
  const server = http.createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://x');
    handleWorkspaceApi(deps, req, res, req.method ?? 'GET', url)
      .then((hit) => {
        if (!hit) sendJson(res, 404, { error: 'not workspace' });
      })
      .catch((e: any) => sendJson(res, Number(e?.status) || 500, { error: e instanceof Error ? e.message : String(e) }));
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const call = async (method: string, p: string, body?: unknown) => {
    const init: RequestInit = { method };
    if (body !== undefined) (init.body = JSON.stringify(body)), (init.headers = { 'content-type': 'application/json' });
    const r = await fetch(base + p, init);
    return { status: r.status, data: (await r.json()) as Record<string, any> };
  };
  const close = async () => {
    await new Promise<void>((r) => server.close(() => r()));
    t.done();
  };
  return { db: t.db, pm, call, close };
}

/** 建一个有 v1（含出处）的已完成评审 */
function review(db: DB, doc = '# 结论\n\n## 背景\n正文\n\n## 出处\n[1] 来源\n'): number {
  const now = Date.now();
  const id = Number(db.prepare(`INSERT INTO pm_reviews(created_at, updated_at, status, mode, input) VALUES (?, ?, 'done', 'idea', '律所助手')`).run(now, now).lastInsertRowid);
  db.prepare(`INSERT INTO pm_versions(review_id, n, created_at, source, content) VALUES (?, 1, ?, 'ai_initial', ?)`).run(id, now, doc);
  return id;
}

test('竞品动态文案：带出处与关注词原因，要求检查假设', () => {
  const e: EvidenceDraft = { kind: 'radar', id: 1, title: 'Notion 发布新功能', source: '36氪', date: '2026-12-01', url: 'https://x', text: '摘要' };
  const t = competitorAsk('[3]', e, '命中关注词：Notion');
  assert.ok(t.includes('竞品动态[3]：「Notion 发布新功能」（36氪，2026-12-01）'));
  assert.ok(t.includes('命中关注词：Notion'));
  assert.ok(t.includes('关键假设'));
  assert.ok(competitorAsk('', e, '命中关注词：Notion').includes('竞品动态：「'));
});

test('列表与视图：非法 id 400、不存在 404；非工作区路径返回 false', async () => {
  const s = await setup();
  try {
    const l = await s.call('GET', '/api/workspace/products');
    assert.equal(l.status, 200);
    assert.deepEqual([l.data.products, l.data.open], [[], 0]);
    assert.equal((await s.call('GET', '/api/workspace/products/abc')).status, 400);
    assert.equal((await s.call('GET', '/api/workspace/products/9')).status, 404);
    assert.deepEqual((await s.call('GET', '/api/workspace/alerts/count')).data, { open: 0 });
    assert.equal((await s.call('GET', '/api/workspace/nope')).status, 404);
    assert.equal((await s.call('GET', '/api/pm/reviews')).status, 404);
  } finally {
    await s.close();
  }
});

test('挂载与解绑评审：状态 404 与列表计数', async () => {
  const s = await setup();
  try {
    const pid = createProduct(s.db, { name: '律所助手', description: '' });
    const rid = review(s.db);
    assert.equal((await s.call('POST', `/api/workspace/products/${pid}/reviews`, { reviewId: 'x' })).status, 400);
    assert.equal((await s.call('POST', `/api/workspace/products/${pid}/reviews`, { reviewId: 999 })).status, 404);
    const a = await s.call('POST', `/api/workspace/products/${pid}/reviews`, { reviewId: rid });
    assert.equal(a.status, 200);
    assert.deepEqual(a.data.reviews.map((r: any) => [r.id, r.latest_n]), [[rid, 1]]);
    const l = await s.call('GET', '/api/workspace/products');
    assert.deepEqual(l.data.products.map((p: any) => [p.id, p.reviews]), [[pid, 1]]);
    const rv = await s.call('GET', `/api/workspace/reviews/${rid}`);
    assert.deepEqual(rv.data, { product: { id: pid, name: '律所助手' }, alerts: 0 });
    assert.equal((await s.call('GET', '/api/workspace/reviews/999')).data.product, null);
    assert.equal((await s.call('DELETE', `/api/workspace/products/${pid}/reviews/999`)).status, 404);
    assert.equal((await s.call('DELETE', `/api/workspace/products/${pid}/reviews/${rid}`)).status, 200);
    assert.equal((await s.call('GET', `/api/workspace/reviews/${rid}`)).data.product, null);
  } finally {
    await s.close();
  }
});

test('关注词：写入后立即扫描并返回视图；非法 400', async () => {
  const s = await setup();
  try {
    const pid = createProduct(s.db, { name: 'P', description: '' });
    assert.equal((await s.call('PUT', `/api/workspace/products/${pid}/watch`, { terms: ['a'] })).status, 400);
    assert.equal((await s.call('PUT', '/api/workspace/products/9/watch', { terms: [] })).status, 404);
    const r = await s.call('PUT', `/api/workspace/products/${pid}/watch`, { terms: [' Notion ', 'notion'] });
    assert.equal(r.status, 200);
    assert.deepEqual(r.data.watch, ['Notion']);
    assert.ok(r.data.watch_at > 0);
    assert.equal((await s.call('PUT', `/api/workspace/products/${pid}/watch`, { terms: [] })).data.watch_at, null);
  } finally {
    await s.close();
  }
});

test('写回合规风险：没有判定 400、评审未挂载 404、成功写新版本并保留原小节', async () => {
  const s = await setup();
  try {
    const pid = createProduct(s.db, { name: '写作 App', description: '' });
    const rid = review(s.db);
    await s.call('POST', `/api/workspace/products/${pid}/reviews`, { reviewId: rid });
    assert.equal((await s.call('POST', `/api/workspace/products/${pid}/reviews/${rid}/risk`)).status, 400);
    assessAndMerge(s.db, pid, ANSWERS, []);
    const other = review(s.db);
    assert.equal((await s.call('POST', `/api/workspace/products/${pid}/reviews/${other}/risk`)).status, 404);
    const r = await s.call('POST', `/api/workspace/products/${pid}/reviews/${rid}/risk`);
    assert.equal(r.status, 200);
    assert.equal(r.data.version, 6);
    const [saved] = s.pm.saved;
    assert.deepEqual([saved.id, saved.baseN, saved.note], [rid, 1, '写入合规风险']);
    assert.ok(saved.content.includes('## 合规风险与上线前事项'));
    assert.ok(saved.content.indexOf('## 合规风险与上线前事项') < saved.content.indexOf('## 出处'));
    assert.ok(saved.content.includes('写作 App'));
    assert.ok(saved.content.includes('### 必须办理'));
    // 第二次写入替换同一小节，不会重复
    assert.equal((await s.call('POST', `/api/workspace/products/${pid}/reviews/${rid}/risk`)).status, 200);
    assert.equal(s.pm.saved[1].content.split('## 合规风险与上线前事项').length - 1, 1);
  } finally {
    await s.close();
  }
});

test('提醒：只处理竞品提醒，处理结果带评审与消息；重复处理 409', async () => {
  const s = await setup();
  try {
    const pid = createProduct(s.db, { name: 'P', description: '' });
    const rid = review(s.db);
    await s.call('POST', `/api/workspace/products/${pid}/reviews`, { reviewId: rid });
    s.db.prepare(`INSERT INTO sources(id, name, url, grp) VALUES ('s1', 's1', 'https://s1.example/', 'media')`).run();
    const iid = Number(
      s.db.prepare(`INSERT INTO items(source_id, url, title, norm_title, published_at, fetched_at) VALUES ('s1', 'https://s1.example/a', 'Notion 更新', 'notion 更新', ?, ?)`)
        .run(Date.now(), Date.now()).lastInsertRowid,
    );
    const aid = Number(
      s.db.prepare(`INSERT INTO ws_alerts(product_id, kind, item_id, reason, created_at) VALUES (?, 'competitor', ?, '命中关注词：Notion', ?)`).run(pid, iid, Date.now()).lastInsertRowid,
    );
    const regId = Number(
      s.db.prepare(`INSERT INTO ws_alerts(product_id, kind, item_id, reason, created_at) VALUES (?, 'reg', ?, '可能影响：隐私', ?)`).run(pid, iid, Date.now()).lastInsertRowid,
    );
    assert.deepEqual((await s.call('GET', '/api/workspace/alerts/count')).data, { open: 2 });
    assert.deepEqual((await s.call('GET', `/api/workspace/reviews/${rid}`)).data, { product: { id: pid, name: 'P' }, alerts: 1 });
    assert.equal((await s.call('POST', `/api/workspace/alerts/${regId}/apply`, { reviewId: rid })).status, 400);
    assert.equal((await s.call('POST', `/api/workspace/alerts/${aid}/apply`, { reviewId: rid + 99 })).status, 404);
    const ok = await s.call('POST', `/api/workspace/alerts/${aid}/apply`, { reviewId: rid });
    assert.deepEqual(ok.data, { messageId: 77 });
    assert.equal(s.pm.asked.length, 1);
    assert.ok(s.pm.asked[0].text.startsWith('竞品动态[7]：'));
    const row = s.db.prepare('SELECT status, review_id, message_id FROM ws_alerts WHERE id = ?').get(aid) as any;
    assert.deepEqual([row.status, row.review_id, row.message_id], ['done', rid, 77]);
    assert.equal((await s.call('POST', `/api/workspace/alerts/${aid}/apply`, { reviewId: rid })).status, 409);
    assert.equal((await s.call('POST', `/api/workspace/alerts/${regId}/dismiss`)).status, 200);
    assert.equal((await s.call('POST', `/api/workspace/alerts/${regId}/dismiss`)).status, 409);
    assert.equal((await s.call('POST', '/api/workspace/alerts/999/dismiss')).status, 404);
    assert.deepEqual((await s.call('GET', '/api/workspace/alerts/count')).data, { open: 0 });
  } finally {
    await s.close();
  }
});
