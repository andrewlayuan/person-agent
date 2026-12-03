// 产品工作区 API：产品列表与聚合视图、挂载评审、合规风险写回 PRD、竞品关注词、提醒。调用方已完成登录与同源校验
import type http from 'node:http';
import type { DB } from '../../packages/core/db.ts';
import { CpError, getProduct, listProducts } from '../../packs/compliance/store.ts';
import type { EvidenceDraft } from '../../packs/pm/evidence.ts';
import { riskSection, upsertSection } from '../../packs/workspace/rules.ts';
import { scanAll, scanCompetitors } from '../../packs/workspace/scan.ts';
import {
  attachReview, closeAlert, detachReview, getAlert, listAlerts, openAlertCount, productOfReview, setWatch, workspaceOf,
} from '../../packs/workspace/store.ts';
import { idOf } from './compliance-api.ts';
import { HttpError, readJson, sendJson } from './http.ts';

/** 工作区用到的产品顾问能力（测试可替换） */
export interface WorkspacePm {
  saveManual(id: number, content: string, baseN: unknown, note?: string): number;
  askAboutItem(id: number, itemId: number, build: (cite: string, e: EvidenceDraft) => string): number;
}
export interface WorkspaceDeps {
  db: DB;
  pm: WorkspacePm;
  /** 把产品顾问的业务错误映射为 HttpError */
  wrap?: <T>(fn: () => T) => T;
}

export const RISK_NOTE = '写入合规风险';
/** 读接口顺带扫描的静默期；定时扫描由 main.ts 负责 */
export const SCAN_GAP_MS = 60_000;
const lastScan = new WeakMap<DB, number>();

/** 距上次扫描超过间隔才扫；静默期内的调用直接跳过 */
export function scanIfStale(db: DB, now = Date.now()): boolean {
  if (now - (lastScan.get(db) ?? 0) < SCAN_GAP_MS) return false;
  lastScan.set(db, now);
  try {
    scanAll(db, now);
  } catch (e) {
    console.error('[workspace] 扫描提醒失败', e);
  }
  return true;
}

function posId(v: unknown, label: string): number {
  if (typeof v !== 'number' || !Number.isSafeInteger(v) || v <= 0) throw new HttpError(400, `${label}格式不对`);
  return v;
}

function mustAttached(db: DB, productId: number, reviewId: number): void {
  if (productOfReview(db, reviewId)?.id !== productId) throw new CpError(404, '评审不在该产品下');
}

/** 把最近一次合规判定写进评审最新版本，存为新的手动版本 */
function writeRisk(deps: WorkspaceDeps, productId: number, reviewId: number): number {
  const { db } = deps;
  mustAttached(db, productId, reviewId);
  const { product, assessment } = getProduct(db, productId);
  if (!assessment) throw new CpError(400, '该产品还没有合规判定，请先到「合规」页完成自查');
  const latest = db.prepare('SELECT n, content FROM pm_versions WHERE review_id = ? ORDER BY n DESC LIMIT 1').get(reviewId) as { n: number; content: string } | undefined;
  if (!latest) throw new CpError(400, '评审还没有可写入的文档');
  const doc = upsertSection(String(latest.content), riskSection(assessment.result, assessment.created_at, product.name));
  const wrap = deps.wrap ?? ((fn) => fn());
  return wrap(() => deps.pm.saveManual(reviewId, doc, Number(latest.n), RISK_NOTE));
}

export function competitorAsk(cite: string, e: EvidenceDraft, reason: string): string {
  const meta = [e.source, e.date].filter(Boolean).join('，');
  return [
    `竞品动态${cite}：「${e.title}」${meta ? `（${meta}）` : ''}，${reason}。`,
    '请据此检查本评审的关键假设、竞品分析和风险是否需要更新：需要的地方直接改写并注明依据；不受影响就保持原样，并在修改说明里讲清楚为什么。',
  ].join('\n');
}

function applyAlert(deps: WorkspaceDeps, alertId: number, reviewId: number): { messageId: number } {
  const { db } = deps;
  const al = getAlert(db, alertId);
  if (!al) throw new CpError(404, '提醒不存在');
  if (al.status !== 'open') throw new CpError(409, '提醒已处理');
  if (al.kind !== 'competitor') throw new CpError(400, '新规提醒请到「合规」页重新判定，判定后自动关闭');
  mustAttached(db, al.product_id, reviewId);
  const wrap = deps.wrap ?? ((fn) => fn());
  const messageId = wrap(() => deps.pm.askAboutItem(reviewId, al.item_id, (cite, e) => competitorAsk(cite, e, al.reason)));
  closeAlert(db, alertId, 'done', { reviewId, messageId });
  return { messageId };
}

function productList(db: DB) {
  const counts = (sql: string) => new Map((db.prepare(sql).all() as { pid: number; n: number }[]).map((r) => [Number(r.pid), Number(r.n)]));
  const reviews = counts('SELECT product_id AS pid, count(*) AS n FROM ws_reviews GROUP BY product_id');
  const alerts = counts("SELECT product_id AS pid, count(*) AS n FROM ws_alerts WHERE status = 'open' GROUP BY product_id");
  return listProducts(db).map((p) => ({ id: p.id, name: p.name, updated_at: p.updated_at, required: p.required, open: p.open, reviews: reviews.get(p.id) ?? 0, ws_alerts: alerts.get(p.id) ?? 0 }));
}

async function route(deps: WorkspaceDeps, req: http.IncomingMessage, res: http.ServerResponse, method: string, parts: string[]): Promise<boolean> {
  const { db } = deps;
  const [a, b, c, d] = parts;
  if (parts.length === 1 && a === 'products' && method === 'GET') {
    scanIfStale(db);
    return sendJson(res, 200, { products: productList(db), open: openAlertCount(db) }), true;
  }
  if (parts.length === 2 && a === 'alerts' && b === 'count' && method === 'GET') return sendJson(res, 200, { open: openAlertCount(db) }), true;
  if (a === 'products' && b !== undefined) {
    const pid = idOf(b);
    if (parts.length === 2 && method === 'GET') {
      scanIfStale(db);
      return sendJson(res, 200, workspaceOf(db, pid)), true;
    }
    if (parts.length === 3 && c === 'watch' && method === 'PUT') {
      const body = await readJson(req, 8192);
      setWatch(db, pid, body.terms);
      scanCompetitors(db);
      return sendJson(res, 200, workspaceOf(db, pid)), true;
    }
    if (parts.length === 3 && c === 'reviews' && method === 'POST') {
      const body = await readJson(req, 4096);
      attachReview(db, pid, posId(body.reviewId, 'reviewId'));
      return sendJson(res, 200, workspaceOf(db, pid)), true;
    }
    if (parts.length === 4 && c === 'reviews' && method === 'DELETE') {
      if (!detachReview(db, pid, idOf(d))) throw new CpError(404, '评审不在该产品下');
      return sendJson(res, 200, workspaceOf(db, pid)), true;
    }
    if (parts.length === 5 && c === 'reviews' && parts[4] === 'risk' && method === 'POST') {
      const n = writeRisk(deps, pid, idOf(d));
      return sendJson(res, 200, { version: n }), true;
    }
    return false;
  }
  if (a === 'alerts' && b !== undefined && parts.length === 3 && method === 'POST') {
    const id = idOf(b);
    if (c === 'dismiss') {
      if (!getAlert(db, id)) throw new CpError(404, '提醒不存在');
      if (!closeAlert(db, id, 'dismissed')) throw new CpError(409, '提醒已处理');
      return sendJson(res, 200, { ok: true }), true;
    }
    if (c === 'apply') {
      const body = await readJson(req, 4096);
      return sendJson(res, 200, applyAlert(deps, id, posId(body.reviewId, 'reviewId'))), true;
    }
    return false;
  }
  if (parts.length === 2 && a === 'reviews' && method === 'GET') {
    const rid = idOf(b);
    const product = productOfReview(db, rid);
    const alerts = product ? listAlerts(db, { productId: product.id, status: 'open' }).filter((x) => x.kind === 'competitor').length : 0;
    return sendJson(res, 200, { product, alerts }), true;
  }
  return false;
}

/** 处理 /api/workspace 下的接口；不是工作区接口时返回 false。CpError 映射为对应状态码 */
export async function handleWorkspaceApi(deps: WorkspaceDeps, req: http.IncomingMessage, res: http.ServerResponse, method: string, url: URL): Promise<boolean> {
  const p = url.pathname;
  if (p !== '/api/workspace' && !p.startsWith('/api/workspace/')) return false;
  const parts = p.slice('/api/workspace/'.length).split('/');
  try {
    if (await route(deps, req, res, method, parts)) return true;
  } catch (e) {
    if (e instanceof CpError) return sendJson(res, e.status, { error: e.message }), true;
    throw e;
  }
  throw new HttpError(404, '接口不存在');
}
