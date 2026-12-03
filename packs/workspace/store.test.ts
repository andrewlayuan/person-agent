import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { openDb } from '../../packages/core/db.ts';
import type { DB } from '../../packages/core/db.ts';
import type { Answers } from '../compliance/rules.ts';
import { CpError, assessAndMerge, createProduct, deleteProduct, getProduct } from '../compliance/store.ts';
import { scanAll, scanCompetitors, scanRegs } from './scan.ts';
import { attachReview, closeAlert, detachReview, listAlerts, openAlertCount, productOfReview, setWatch, workspaceOf } from './store.ts';

const DAY = 86_400_000;
const NOW = 1_800_000_000_000;

function tmp(): { db: DB; done: () => void } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'opc-ws-'));
  const db = openDb(path.join(dir, 't.db'));
  return { db, done: () => (db.close(), fs.rmSync(dir, { recursive: true, force: true })) };
}
const answers = (): Answers => ({
  forms: ['app'], audience: 'public', overseas: 'no', charge: ['paid'], ai_use: 'cn_api', ai_output: 'raw', ai_media: ['text'], algo: 'no',
  social: ['none'], companion: 'no', scale: 'prelaunch', pi: ['general'], minors: 'no', cross_border: 'no',
});
const throwsCp = (fn: () => unknown, status: number) => assert.throws(fn, (e: unknown) => e instanceof CpError && e.status === status);
const review = (db: DB): number =>
  Number(db.prepare(`INSERT INTO pm_reviews(created_at, updated_at, status, mode, input) VALUES (1, 1, 'done', 'idea', '评审输入')`).run().lastInsertRowid);
const source = (db: DB, id: string, grp: string): void => {
  db.prepare(`INSERT OR IGNORE INTO sources(id, name, url, grp) VALUES (?, ?, ?, ?)`).run(id, id, `https://${id}.example/`, grp);
};
let seq = 0;
function item(db: DB, src: string, title: string, published: number, o: { dup?: number } = {}): number {
  return Number(
    db.prepare(`INSERT INTO items(source_id, url, title, norm_title, published_at, fetched_at, dup_of) VALUES (?, ?, ?, ?, ?, ?, ?)`)
      .run(src, `https://x.example/${++seq}`, title, title.toLowerCase(), published, published, o.dup ?? null).lastInsertRowid,
  );
}

/** 已判定的产品（10 天前判定）加几条新规：命中、判定之前、非新规来源、重复、无关 */
function regCase(db: DB) {
  const pid = createProduct(db, { name: 'P', description: '' }, null, NOW - 20 * DAY);
  assessAndMerge(db, pid, answers(), [], NOW - 10 * DAY);
  assert.notEqual(getProduct(db, pid).assessment!.result.items.find((i) => i.id === 'privacy_policy')!.level, 'na');
  source(db, 'reg1', 'reg');
  source(db, 'm1', 'media');
  const hit = item(db, 'reg1', '个人信息保护合规审计管理办法', NOW - 5 * DAY);
  item(db, 'reg1', '个人信息保护旧规定', NOW - 15 * DAY);
  item(db, 'm1', '个人信息保护新闻', NOW - 5 * DAY);
  item(db, 'reg1', '个人信息保护重复稿', NOW - 4 * DAY, { dup: hit });
  item(db, 'reg1', '关于举办会议的通知', NOW - 3 * DAY);
  return { pid, hit };
}

test('挂载评审：一个评审只属于一个产品，可改挂、解绑；产品或评审删除时随之清理', () => {
  const { db, done } = tmp();
  const a = createProduct(db, { name: 'A', description: '' });
  const b = createProduct(db, { name: 'B', description: '' });
  const r = review(db);
  attachReview(db, a, r);
  assert.deepEqual(productOfReview(db, r), { id: a, name: 'A' });
  attachReview(db, b, r);
  assert.equal(productOfReview(db, r)?.id, b);
  assert.equal(workspaceOf(db, a).reviews.length, 0);
  assert.equal(workspaceOf(db, b).reviews.length, 1);
  throwsCp(() => attachReview(db, 999, r), 404);
  throwsCp(() => attachReview(db, a, 999), 404);
  assert.equal(detachReview(db, a, r), false);
  assert.equal(detachReview(db, b, r), true);
  assert.equal(productOfReview(db, r), null);
  attachReview(db, a, r);
  deleteProduct(db, a);
  assert.equal(productOfReview(db, r), null);
  attachReview(db, b, r);
  db.prepare('DELETE FROM pm_reviews WHERE id = ?').run(r);
  assert.equal(productOfReview(db, r), null);
  done();
});

test('setWatch：规整关注词，词变化才重新计时，非法输入 400', () => {
  const { db, done } = tmp();
  const pid = createProduct(db, { name: 'P', description: '' });
  const at = () => (db.prepare('SELECT watch_at FROM cp_products WHERE id = ?').get(pid) as { watch_at: number | null }).watch_at;
  assert.deepEqual(setWatch(db, pid, [' Notion ', 'notion', '飞书'], NOW), ['Notion', '飞书']);
  assert.equal(at(), NOW);
  setWatch(db, pid, ['Notion', '飞书'], NOW + 1000);
  assert.equal(at(), NOW);
  setWatch(db, pid, ['Notion'], NOW + 2000);
  assert.equal(at(), NOW + 2000);
  setWatch(db, pid, [], NOW + 3000);
  assert.equal(at(), null);
  assert.deepEqual(workspaceOf(db, pid).watch, []);
  throwsCp(() => setWatch(db, pid, ['a']), 400);
  throwsCp(() => setWatch(db, 999, []), 404);
  done();
});

test('scanRegs：只提醒判定之后发布、来自新规来源、非重复且命中适用事项的新规；幂等', () => {
  const { db, done } = tmp();
  const { pid, hit } = regCase(db);
  assert.equal(scanRegs(db, NOW), 1);
  const open = listAlerts(db, { productId: pid, status: 'open' });
  assert.equal(open.length, 1);
  assert.equal(open[0].item_id, hit);
  assert.equal(open[0].kind, 'reg');
  assert.ok(open[0].reason.startsWith('可能影响：'));
  assert.equal(scanRegs(db, NOW), 0);
  assert.equal(openAlertCount(db), 1);
  done();
});

test('scanRegs：没有判定的产品不提醒；重新判定后 open 的新规提醒自动关闭且不再新增', () => {
  const { db, done } = tmp();
  const { pid } = regCase(db);
  const bare = createProduct(db, { name: '未判定', description: '' }, null, NOW - 20 * DAY);
  assert.equal(scanRegs(db, NOW), 1);
  assert.equal(listAlerts(db, { productId: bare }).length, 0);
  assessAndMerge(db, pid, answers(), [], NOW + DAY);
  assert.equal(scanRegs(db, NOW + 2 * DAY), 0);
  const all = listAlerts(db, { productId: pid });
  assert.equal(all.length, 1);
  assert.equal(all[0].status, 'done');
  assert.equal(openAlertCount(db), 0);
  done();
});

test('忽略过的新规提醒不会再出现', () => {
  const { db, done } = tmp();
  const { pid } = regCase(db);
  scanRegs(db, NOW);
  const [al] = listAlerts(db, { productId: pid, status: 'open' });
  assert.equal(closeAlert(db, al.id, 'dismissed', {}, NOW), true);
  assert.equal(closeAlert(db, al.id, 'done', {}, NOW), false);
  assert.equal(scanRegs(db, NOW + 1000), 0);
  const all = listAlerts(db, { productId: pid });
  assert.equal(all.length, 1);
  assert.equal(all[0].status, 'dismissed');
  done();
});

test('scanCompetitors：只看开始关注之后的非新规、非重复情报，英文按词边界；幂等', () => {
  const { db, done } = tmp();
  const pid = createProduct(db, { name: 'P', description: '' });
  setWatch(db, pid, ['Notion'], NOW - DAY);
  source(db, 'm1', 'media');
  source(db, 'reg1', 'reg');
  item(db, 'm1', 'Notion 发布 AI 新功能', NOW - 2 * DAY);
  const hit = item(db, 'm1', 'Notion launches AI agents', NOW - DAY / 2);
  item(db, 'm1', 'Notional fund raises', NOW - DAY / 2);
  item(db, 'reg1', 'Notion 相关新规', NOW - DAY / 2);
  item(db, 'm1', 'Notion dup', NOW - DAY / 2, { dup: hit });
  assert.equal(scanCompetitors(db, NOW), 1);
  const open = listAlerts(db, { productId: pid, status: 'open' });
  assert.equal(open.length, 1);
  assert.equal(open[0].item_id, hit);
  assert.equal(open[0].kind, 'competitor');
  assert.ok(open[0].reason.includes('Notion'));
  assert.equal(scanCompetitors(db, NOW), 0);
  assert.equal(openAlertCount(db), 1);
  assert.equal(closeAlert(db, open[0].id, 'done', {}, NOW), true);
  assert.equal(scanAll(db, NOW).competitor, 0);
  assert.equal(listAlerts(db, { productId: pid })[0].status, 'done');
  done();
});

test('workspaceOf：聚合评审（含最新版本号）、投放、台账与关注词', () => {
  const { db, done } = tmp();
  const pid = createProduct(db, { name: 'P', description: '' }, null, NOW);
  const r = review(db);
  db.prepare(`INSERT INTO pm_versions(review_id, n, created_at, source, content) VALUES (?, 2, 1, 'manual', 'x')`).run(r);
  attachReview(db, pid, r, NOW);
  const cid = Number(db.prepare(`INSERT INTO gr_campaigns(name, product_id, product_name, points, created_at, updated_at) VALUES ('投放', ?, 'P', '[]', 1, 1)`).run(pid).lastInsertRowid);
  db.prepare(`INSERT INTO gr_copies(campaign_id, platform, status, created_at, updated_at) VALUES (?, 'xhs', 'final', 1, 1)`).run(cid);
  setWatch(db, pid, ['飞书'], NOW);
  const ws = workspaceOf(db, pid);
  assert.equal(ws.product.id, pid);
  assert.equal(ws.assessment, null);
  assert.deepEqual(ws.ledger, { total: 0, open: 0, stale: 0 });
  assert.equal(ws.reviews.length, 1);
  assert.equal(ws.reviews[0].latest_n, 2);
  assert.equal(ws.reviews[0].protos, 0);
  assert.equal(ws.campaigns.length, 1);
  assert.deepEqual([ws.campaigns[0].copies, ws.campaigns[0].finals], [1, 1]);
  assert.deepEqual(ws.watch, ['飞书']);
  assert.equal(ws.watch_at, NOW);
  assert.deepEqual(ws.alerts, []);
  done();
});
