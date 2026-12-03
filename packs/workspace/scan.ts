// 工作区扫描：新规可能影响哪些产品、竞品动态是否命中关注词。全部确定性匹配，不调用模型；幂等（同一产品同一条情报只提醒一次，忽略过的不再出现）
import type { DB } from '../../packages/core/db.ts';
import { getProduct } from '../compliance/store.ts';
import { itemName, regHits, watchHits } from './rules.ts';

export const SCAN = { regDays: 30, competitorDays: 14, perProduct: 10, itemLimit: 500 };
const DAY = 86_400_000;

type Row = Record<string, unknown>;
interface Cand { id: number; text: string; published_at: number }

/** 近期情报（去重后）：reg 为新规来源（grp = 'reg'），否则为其余来源 */
function recentItems(db: DB, since: number, reg: boolean): Cand[] {
  const rows = db
    .prepare(
      `SELECT i.id, i.title, i.title_zh, i.summary_zh, i.published_at FROM items i JOIN sources s ON s.id = i.source_id
       WHERE i.published_at >= ? AND i.dup_of IS NULL AND ${reg ? `s.grp = 'reg'` : `s.grp != 'reg'`}
       ORDER BY i.published_at DESC LIMIT ?`,
    )
    .all(since, SCAN.itemLimit) as Row[];
  return rows.map((r) => ({
    id: Number(r.id),
    text: [r.title, r.title_zh, r.summary_zh].filter(Boolean).join('\n'),
    published_at: Number(r.published_at),
  }));
}

/**
 * 新规提醒：只看已有判定的产品；新规发布在最近一次判定之后，且命中其适用事项的识别词时提醒重新判定。
 * 产品重新判定后（判定时间晚于提醒产生时间），open 的新规提醒自动关闭。返回新增提醒数
 */
export function scanRegs(db: DB, now = Date.now()): number {
  const items = recentItems(db, now - SCAN.regDays * DAY, true);
  const ins = db.prepare(`INSERT OR IGNORE INTO ws_alerts(product_id, kind, item_id, reason, created_at) VALUES (?, 'reg', ?, ?, ?)`);
  const close = db.prepare(`UPDATE ws_alerts SET status = 'done', closed_at = ? WHERE product_id = ? AND kind = 'reg' AND status = 'open' AND created_at < ?`);
  let made = 0;
  for (const p of db.prepare('SELECT id FROM cp_products').all() as Row[]) {
    const pid = Number(p.id);
    const { assessment } = getProduct(db, pid);
    if (!assessment) continue;
    close.run(now, pid, assessment.created_at);
    let seen = 0;
    for (const it of items) {
      if (it.published_at <= assessment.created_at) continue;
      const h = regHits(it.text, assessment.result);
      if (!h.items.length) continue;
      if (++seen > SCAN.perProduct) break;
      const reason = `可能影响：${h.items.map(itemName).join('、')}（命中：${h.terms.slice(0, 4).join('、')}）`;
      made += Number(ins.run(pid, it.id, reason, now).changes);
    }
  }
  return made;
}

/** 竞品提醒：只看开始关注之后发布的非新规情报，命中任一关注词即提醒；每个产品每次最多 10 条 */
export function scanCompetitors(db: DB, now = Date.now()): number {
  const rows = db.prepare(`SELECT id, watch, watch_at FROM cp_products WHERE watch_at IS NOT NULL AND watch != '[]'`).all() as Row[];
  if (!rows.length) return 0;
  const ins = db.prepare(`INSERT OR IGNORE INTO ws_alerts(product_id, kind, item_id, reason, created_at) VALUES (?, 'competitor', ?, ?, ?)`);
  let made = 0;
  for (const p of rows) {
    const terms = JSON.parse(String(p.watch)) as string[];
    const since = Math.max(Number(p.watch_at), now - SCAN.competitorDays * DAY);
    let seen = 0;
    for (const it of recentItems(db, since, false)) {
      const hit = watchHits(it.text, terms);
      if (!hit.length) continue;
      if (++seen > SCAN.perProduct) break;
      made += Number(ins.run(Number(p.id), it.id, `命中关注词：${hit.join('、')}`, now).changes);
    }
  }
  return made;
}

export function scanAll(db: DB, now = Date.now()): { reg: number; competitor: number } {
  return { reg: scanRegs(db, now), competitor: scanCompetitors(db, now) };
}
