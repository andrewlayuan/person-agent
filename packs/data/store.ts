import type { DB } from '../../packages/core/db.ts';
import { FACTORS, INDICATORS, INDICATOR_BY_ID, SOURCE_LABELS } from './catalog.ts';
import type { Factor, Indicator, SourceId } from './catalog.ts';
import type { Obs } from './parse.ts';

/** 一份发布解析不出数值时最多重试几次（页面临时出错 vs 格式变了） */
export const MAX_DOC_TRIES = 3;
/** 正文取不到时最多重试几次：各来源 6 小时一轮，约一周 */
export const MAX_FETCH_FAILS = 28;

export interface SaveMeta {
  source: SourceId;
  url: string;
  publishedAt?: string | null;
  now?: number;
}

/** 入库前校验：指标存在、来源对得上、期的格式对、数值在合理范围；不通过的不入库，返回原因 */
export function savePoints(db: DB, obs: Obs[], meta: SaveMeta): { saved: number; rejected: string[] } {
  const rejected: string[] = [];
  const now = meta.now ?? Date.now();
  const stmt = db.prepare(
    `INSERT INTO data_points(indicator, period, source, value, url, snippet, published_at, fetched_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(indicator, period, source) DO UPDATE SET value = excluded.value, url = excluded.url, snippet = excluded.snippet,
       published_at = coalesce(excluded.published_at, data_points.published_at), fetched_at = excluded.fetched_at`,
  );
  let saved = 0;
  for (const o of obs) {
    const def = INDICATOR_BY_ID.get(o.indicator);
    if (!def) {
      rejected.push(`${o.indicator}：未知指标`);
      continue;
    }
    if (!def.sources.includes(meta.source)) {
      rejected.push(`${def.label}：来源 ${meta.source} 不在目录里`);
      continue;
    }
    const okPeriod = def.freq === 'year' ? /^\d{4}$/.test(o.period) : /^\d{4}-(0[1-9]|1[0-2])$/.test(o.period);
    if (!okPeriod) {
      rejected.push(`${def.label}：期「${o.period}」格式不对`);
      continue;
    }
    if (!Number.isFinite(o.value) || o.value < def.range[0] || o.value > def.range[1]) {
      rejected.push(`${def.label} ${o.period}：${o.value} 超出合理范围 ${def.range[0]}～${def.range[1]}`);
      continue;
    }
    stmt.run(o.indicator, o.period, meta.source, o.value, meta.url, o.snippet.slice(0, 300), meta.publishedAt ?? null, now);
    saved++;
  }
  return { saved, rejected };
}

/** 没解析过，或上次没解析出数值且还没到重试上限 */
export function needsWork(db: DB, url: string): boolean {
  const r = db.prepare('SELECT points, tries, fails FROM data_docs WHERE url = ?').get(url) as { points: number; tries: number; fails: number } | undefined;
  return !r || (r.points === 0 && r.tries < MAX_DOC_TRIES && r.fails < MAX_FETCH_FAILS);
}

/**
 * 记一次处理结果。fetchFailed：正文没取到（5xx、断连、反爬页），记进 fails，不占解析重试次数——
 * 财政部个别正文会连续几天 502，按解析失败算 3 次就永久漏掉了
 */
export function markDoc(db: DB, d: { url: string; source: string; title: string; publishedAt: string | null; points: number; fetchFailed?: boolean; now?: number }): void {
  const [t, f] = d.fetchFailed ? [0, 1] : [1, 0];
  db.prepare(
    `INSERT INTO data_docs(url, source, title, published_at, points, tries, fails, fetched_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(url) DO UPDATE SET title = excluded.title, points = excluded.points, tries = data_docs.tries + ?, fails = data_docs.fails + ?, fetched_at = excluded.fetched_at`,
  ).run(d.url, d.source, d.title, d.publishedAt, d.points, t, f, d.now ?? Date.now(), t, f);
}

/** 本年度等待重试的发布：直接按网址重取，不用为它们翻列表页 */
export function retryDocs(db: DB, source: string, since: string): { url: string; title: string; date: string }[] {
  return db
    .prepare('SELECT url, title, published_at AS date FROM data_docs WHERE source = ? AND points = 0 AND tries < ? AND fails < ? AND published_at >= ? ORDER BY published_at')
    .all(source, MAX_DOC_TRIES, MAX_FETCH_FAILS, since) as { url: string; title: string; date: string }[];
}

export interface SourceState {
  id: string;
  last_run_at: number | null;
  last_ok_at: number | null;
  last_error: string | null;
  points: number;
  backfill_year: number | null;
}

export function sourceState(db: DB, id: string): SourceState | null {
  return (db.prepare('SELECT * FROM data_sources WHERE id = ?').get(id) as SourceState | undefined) ?? null;
}

export function recordRun(db: DB, id: string, r: { ok: boolean; error?: string | null; points: number; backfillYear?: number; now?: number }): void {
  const now = r.now ?? Date.now();
  db.prepare(
    `INSERT INTO data_sources(id, last_run_at, last_ok_at, last_error, points, backfill_year) VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET last_run_at = excluded.last_run_at, last_ok_at = coalesce(excluded.last_ok_at, data_sources.last_ok_at),
       last_error = excluded.last_error, points = excluded.points, backfill_year = coalesce(excluded.backfill_year, data_sources.backfill_year)`,
  ).run(id, now, r.ok ? now : null, r.error ?? null, r.points, r.backfillYear ?? null);
}

// ---------- 交叉验证与视图 ----------

export type Status = 'confirmed' | 'single' | 'conflict';

export interface SourceValue {
  source: SourceId;
  label: string;
  value: number;
  url: string;
  snippet: string;
  published_at: string | null;
}

export interface PointView {
  period: string;
  value: number;
  status: Status;
  sources: SourceValue[];
}

/** 主值取目录里排在最前的来源；其他来源与主值的差都在容差内为「多源一致」，有一个超出为「来源不一致」 */
export function verify(def: Indicator, values: { source: SourceId; value: number }[]): { value: number; source: SourceId; status: Status } | null {
  const sorted = [...values].sort((a, b) => def.sources.indexOf(a.source) - def.sources.indexOf(b.source));
  const main = sorted[0];
  if (!main) return null;
  if (sorted.length === 1) return { value: main.value, source: main.source, status: 'single' };
  const tol = def.tolRel != null ? Math.abs(main.value) * def.tolRel : (def.tol ?? 0.05);
  const agree = sorted.slice(1).every((x) => Math.abs(x.value - main.value) <= tol + 1e-9);
  return { value: main.value, source: main.source, status: agree ? 'confirmed' : 'conflict' };
}

interface Row {
  indicator: string;
  period: string;
  source: SourceId;
  value: number;
  url: string;
  snippet: string;
  published_at: string | null;
}

function points(db: DB, where = '', args: (string | number)[] = []): Map<string, PointView[]> {
  const rows = db.prepare(`SELECT indicator, period, source, value, url, snippet, published_at FROM data_points ${where} ORDER BY indicator, period`).all(...args) as unknown as Row[];
  const grouped = new Map<string, Map<string, Row[]>>();
  for (const r of rows) {
    if (!INDICATOR_BY_ID.has(r.indicator)) continue;
    const byPeriod = grouped.get(r.indicator) ?? new Map<string, Row[]>();
    grouped.set(r.indicator, byPeriod);
    byPeriod.set(r.period, [...(byPeriod.get(r.period) ?? []), r]);
  }
  const out = new Map<string, PointView[]>();
  for (const [id, byPeriod] of grouped) {
    const def = INDICATOR_BY_ID.get(id)!;
    const list: PointView[] = [];
    for (const [period, rs] of byPeriod) {
      const v = verify(def, rs);
      if (!v) continue;
      const sources = rs
        .sort((a, b) => def.sources.indexOf(a.source) - def.sources.indexOf(b.source))
        .map((r) => ({ source: r.source, label: SOURCE_LABELS[r.source] ?? r.source, value: r.value, url: r.url, snippet: r.snippet, published_at: r.published_at }));
      list.push({ period, value: v.value, status: v.status, sources });
    }
    out.set(id, list.sort((a, b) => a.period.localeCompare(b.period)));
  }
  return out;
}

export function seriesOf(db: DB, id: string): PointView[] {
  return points(db, 'WHERE indicator = ?', [id]).get(id) ?? [];
}

/** 全部指标的序列（已做交叉验证），按期排序 */
export function allSeries(db: DB): Map<string, PointView[]> {
  return points(db);
}

export interface IndicatorView extends Indicator {
  /** 图表用：按月/季度的指标只给所选年份，年度指标给最近 12 年 */
  points: PointView[];
  latest: PointView | null;
  prev: PointView | null;
}

export interface DataView {
  year: number;
  years: number[];
  factors: Factor[];
  indicators: IndicatorView[];
  sources: { id: string; label: string; last_run_at: number | null; last_ok_at: number | null; last_error: string | null; points: number }[];
}

export const YEAR_SPAN = 12;

/** jobs：采集任务（id、名称），用于展示各来源的运行状态 */
export function dataView(db: DB, year: number, jobs: { id: string; label: string }[]): DataView {
  const all = points(db);
  const years = new Set<number>();
  for (const def of INDICATORS) if (def.freq !== 'year') for (const p of all.get(def.id) ?? []) years.add(Number(p.period.slice(0, 4)));
  const indicators = INDICATORS.map((def) => {
    const list = all.get(def.id) ?? [];
    const inRange = def.freq === 'year' ? list.filter((p) => Number(p.period) > year - YEAR_SPAN && Number(p.period) <= year) : list.filter((p) => p.period.startsWith(`${year}-`));
    const upto = list.filter((p) => (def.freq === 'year' ? Number(p.period) <= year : p.period <= `${year}-12`));
    return { ...def, points: inRange, latest: upto.at(-1) ?? null, prev: upto.at(-2) ?? null };
  });
  const sources = jobs.map(({ id, label }) => {
    const s = sourceState(db, id);
    return { id, label, last_run_at: s?.last_run_at ?? null, last_ok_at: s?.last_ok_at ?? null, last_error: s?.last_error ?? null, points: s?.points ?? 0 };
  });
  return { year, years: [...years].sort((a, b) => b - a), factors: FACTORS, indicators, sources };
}

export interface ExportRow {
  factor: string;
  indicator: string;
  label: string;
  unit: string;
  freq: string;
  cumulative: boolean;
  period: string;
  value: number;
  status: Status;
  sources: { source: string; value: number; url: string }[];
}

const STATUS_LABEL: Record<Status, string> = { confirmed: '多源一致', single: '单一官方来源', conflict: '来源不一致' };

/** 导出全部数据点（主值 + 验证状态 + 各来源数值与出处），供行业分析、趋势预测使用 */
export function exportRows(db: DB): ExportRow[] {
  const all = points(db);
  const factorOf = new Map<string, string>();
  for (const f of FACTORS) for (const d of f.dims) for (const id of d.indicators ?? []) if (!factorOf.has(id)) factorOf.set(id, f.label);
  const rows: ExportRow[] = [];
  for (const def of INDICATORS) {
    for (const p of all.get(def.id) ?? []) {
      rows.push({
        factor: factorOf.get(def.id) ?? '',
        indicator: def.id,
        label: def.label,
        unit: def.unit,
        freq: def.freq,
        cumulative: !!def.cum,
        period: p.period,
        value: p.value,
        status: p.status,
        sources: p.sources.map((s) => ({ source: s.source, value: s.value, url: s.url })),
      });
    }
  }
  return rows;
}

function csvCell(v: string | number | boolean): string {
  const s = String(v);
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function exportCsv(db: DB): string {
  const head = ['要素', '指标ID', '指标', '单位', '频率', '年初累计', '期', '数值', '验证', '各来源数值', '出处'];
  const lines = [head.join(',')];
  for (const r of exportRows(db)) {
    lines.push(
      [
        r.factor,
        r.indicator,
        r.label,
        r.unit,
        r.freq,
        r.cumulative ? '是' : '否',
        r.period,
        r.value,
        STATUS_LABEL[r.status],
        r.sources.map((s) => `${SOURCE_LABELS[s.source as SourceId] ?? s.source}=${s.value}`).join('；'),
        r.sources[0]?.url ?? '',
      ]
        .map(csvCell)
        .join(','),
    );
  }
  // 带 BOM，Excel 直接打开不乱码
  return '\ufeff' + lines.join('\r\n') + '\r\n';
}

export { STATUS_LABEL };
