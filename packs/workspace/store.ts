// 产品工作区存储：评审挂载、竞品关注词、提醒、聚合视图。合规产品（cp_products）即工作区，同步实现，出错抛 CpError
import type { DB } from '../../packages/core/db.ts';
import { CpError, getProduct } from '../compliance/store.ts';
import { normWatch } from './rules.ts';

export type AlertKind = 'reg' | 'competitor';
export type AlertStatus = 'open' | 'done' | 'dismissed';

export interface AlertView {
  id: number; product_id: number; kind: AlertKind; item_id: number; reason: string; status: AlertStatus;
  created_at: number; closed_at: number | null; review_id: number | null; message_id: number | null;
  title: string; url: string; source_id: string; published_at: number;
}
export interface WsReview { id: number; status: string; mode: string; input: string; updated_at: number; latest_n: number; protos: number; attached_at: number }
export interface WsCampaign { id: number; name: string; updated_at: number; copies: number; finals: number }

type Row = Record<string, unknown>;
const orNull = (v: unknown): number | null => (v === null || v === undefined ? null : Number(v));

const toAlert = (r: Row): AlertView => ({
  id: Number(r.id), product_id: Number(r.product_id), kind: String(r.kind) as AlertKind, item_id: Number(r.item_id),
  reason: String(r.reason), status: String(r.status) as AlertStatus, created_at: Number(r.created_at), closed_at: orNull(r.closed_at),
  review_id: orNull(r.review_id), message_id: orNull(r.message_id), title: String(r.title ?? ''), url: String(r.url ?? ''),
  source_id: String(r.source_id ?? ''), published_at: Number(r.published_at ?? 0),
});

function mustProduct(db: DB, id: number): void {
  if (!db.prepare('SELECT 1 FROM cp_products WHERE id = ?').get(id)) throw new CpError(404, '产品不存在');
}

/** 把评审挂到产品；一个评审只属于一个产品，重复挂载会改挂到新产品 */
export function attachReview(db: DB, productId: number, reviewId: number, now = Date.now()): void {
  mustProduct(db, productId);
  if (!db.prepare('SELECT 1 FROM pm_reviews WHERE id = ?').get(reviewId)) throw new CpError(404, '评审不存在');
  db.prepare(
    `INSERT INTO ws_reviews(review_id, product_id, created_at) VALUES (?, ?, ?)
     ON CONFLICT(review_id) DO UPDATE SET product_id = excluded.product_id, created_at = excluded.created_at`,
  ).run(reviewId, productId, now);
}

export function detachReview(db: DB, productId: number, reviewId: number): boolean {
  return db.prepare('DELETE FROM ws_reviews WHERE review_id = ? AND product_id = ?').run(reviewId, productId).changes > 0;
}

/** 评审所属的产品；未挂载时为 null */
export function productOfReview(db: DB, reviewId: number): { id: number; name: string } | null {
  const r = db.prepare('SELECT p.id, p.name FROM ws_reviews w JOIN cp_products p ON p.id = w.product_id WHERE w.review_id = ?').get(reviewId) as Row | undefined;
  return r ? { id: Number(r.id), name: String(r.name) } : null;
}

/** 评审页顶部的产品归属：未挂载时为 null；alerts 为产品下未处理的竞品提醒数 */
export function workspaceOfReview(db: DB, reviewId: number): { id: number; name: string; alerts: number } | null {
  const p = productOfReview(db, reviewId);
  if (!p) return null;
  const n = (db.prepare("SELECT count(*) AS n FROM ws_alerts WHERE product_id = ? AND kind = 'competitor' AND status = 'open'").get(p.id) as Row).n;
  return { ...p, alerts: Number(n) };
}

export function reviewsOf(db: DB, productId: number): WsReview[] {
  const rows = db.prepare(
    `SELECT r.id, r.status, r.mode, r.input, coalesce(r.updated_at, r.created_at) AS upd, w.created_at AS attached_at,
       coalesce((SELECT max(n) FROM pm_versions v WHERE v.review_id = r.id), 0) AS latest_n,
       (SELECT count(*) FROM pm_prototypes p WHERE p.review_id = r.id) AS protos
     FROM ws_reviews w JOIN pm_reviews r ON r.id = w.review_id WHERE w.product_id = ? ORDER BY upd DESC, r.id DESC`,
  ).all(productId) as Row[];
  return rows.map((r) => ({
    id: Number(r.id), status: String(r.status), mode: String(r.mode), input: [...String(r.input)].slice(0, 120).join(''),
    updated_at: Number(r.upd), latest_n: Number(r.latest_n), protos: Number(r.protos), attached_at: Number(r.attached_at),
  }));
}

export function campaignsOf(db: DB, productId: number): WsCampaign[] {
  const rows = db.prepare(
    `SELECT c.id, c.name, c.updated_at,
       (SELECT count(*) FROM gr_copies x WHERE x.campaign_id = c.id) AS copies,
       (SELECT count(*) FROM gr_copies x WHERE x.campaign_id = c.id AND x.status = 'final') AS finals
     FROM gr_campaigns c WHERE c.product_id = ? ORDER BY c.updated_at DESC, c.id DESC`,
  ).all(productId) as Row[];
  return rows.map((r) => ({ id: Number(r.id), name: String(r.name), updated_at: Number(r.updated_at), copies: Number(r.copies), finals: Number(r.finals) }));
}

/** 设置竞品关注词；词有变化时重新计时（只对此后发布的情报提醒），没变化不动 */
export function setWatch(db: DB, productId: number, input: unknown, now = Date.now()): string[] {
  mustProduct(db, productId);
  let terms: string[];
  try {
    terms = normWatch(input);
  } catch (e) {
    throw new CpError(400, e instanceof Error ? e.message : '关注词格式不对');
  }
  const cur = db.prepare('SELECT watch FROM cp_products WHERE id = ?').get(productId) as Row;
  if (String(cur.watch) !== JSON.stringify(terms)) {
    db.prepare('UPDATE cp_products SET watch = ?, watch_at = ? WHERE id = ?').run(JSON.stringify(terms), terms.length ? now : null, productId);
  }
  return terms;
}

const ALERT_SQL = `SELECT a.*, coalesce(i.title_zh, i.title) AS title, i.url, i.source_id, i.published_at
  FROM ws_alerts a JOIN items i ON i.id = a.item_id`;

export function listAlerts(db: DB, o: { productId?: number; status?: AlertStatus } = {}): AlertView[] {
  const where: string[] = [];
  const args: (number | string)[] = [];
  if (o.productId !== undefined) (where.push('a.product_id = ?'), args.push(o.productId));
  if (o.status !== undefined) (where.push('a.status = ?'), args.push(o.status));
  const sql = `${ALERT_SQL}${where.length ? ` WHERE ${where.join(' AND ')}` : ''} ORDER BY a.created_at DESC, a.id DESC LIMIT 200`;
  return (db.prepare(sql).all(...args) as Row[]).map(toAlert);
}

export function getAlert(db: DB, id: number): AlertView | null {
  const r = db.prepare(`${ALERT_SQL} WHERE a.id = ?`).get(id) as Row | undefined;
  return r ? toAlert(r) : null;
}

export function openAlertCount(db: DB): number {
  return Number((db.prepare("SELECT count(*) AS n FROM ws_alerts WHERE status = 'open'").get() as Row).n);
}

/** 关闭提醒（处理完或忽略）；只关 open 的，返回是否命中 */
export function closeAlert(db: DB, id: number, status: 'done' | 'dismissed', o: { reviewId?: number; messageId?: number } = {}, now = Date.now()): boolean {
  return (
    db.prepare("UPDATE ws_alerts SET status = ?, closed_at = ?, review_id = ?, message_id = ? WHERE id = ? AND status = 'open'")
      .run(status, now, o.reviewId ?? null, o.messageId ?? null, id).changes > 0
  );
}

/** 工作区聚合视图：产品、判定概况、台账、评审（含原型数）、投放、关注词、未处理提醒 */
export function workspaceOf(db: DB, productId: number) {
  const { product, assessment, items } = getProduct(db, productId);
  const w = db.prepare('SELECT watch, watch_at FROM cp_products WHERE id = ?').get(productId) as Row;
  const levels = assessment?.result.items ?? [];
  return {
    product,
    assessment: assessment ? { id: assessment.id, created_at: assessment.created_at, required: levels.filter((i) => i.level === 'required').length, maybe: levels.filter((i) => i.level === 'maybe').length } : null,
    ledger: { total: items.length, open: items.filter((i) => i.status !== 'done' && i.status !== 'na').length, stale: items.filter((i) => i.stale).length },
    watch: JSON.parse(String(w.watch)) as string[],
    watch_at: orNull(w.watch_at),
    reviews: reviewsOf(db, productId),
    campaigns: campaignsOf(db, productId),
    alerts: listAlerts(db, { productId, status: 'open' }),
  };
}
