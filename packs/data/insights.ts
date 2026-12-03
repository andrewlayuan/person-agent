// 七要素各维度的分析总结。
// 模型分析：每个要素一次调用，只给它该要素各维度的数据；写出的每个数字都必须能在该要素的数据里找到，没通过的维度重写一次，仍不通过的改用规则生成的「数据要点」。
// 数据没变就不重新生成（按输入摘要判断）；没有配置模型、查看往年时只显示规则版。
import { createHash } from 'node:crypto';
import type { DB } from '../../packages/core/db.ts';
import type { Llm } from '../../packages/core/llm.ts';
import { FACTORS, INDICATOR_BY_ID } from './catalog.ts';
import type { Dimension, Factor, Indicator } from './catalog.ts';
import { allSeries } from './store.ts';
import type { PointView } from './store.ts';

const HOUR = 3600 * 1000;
/** 生成失败后多久再试（同一份数据） */
export const RETRY_AFTER_H = 6;
export const INSIGHT_LIMITS = { headline: 30, point: 110, points: 3 };

export interface Fact {
  id: string;
  label: string;
  unit: string;
  freq: Indicator['freq'];
  /** 写给人看的期，如「2026年1—10月」「2026年前三季度」「2025年」 */
  latest: { period: string; label: string; value: string };
  prev: { label: string; value: string; delta: number; deltaText: string } | null;
  lastYear: { label: string; value: string; delta: number; deltaText: string } | null;
  /** 今年以来（月度、季度）的最低和最高 */
  range: { min: string; minLabel: string; max: string; maxLabel: string } | null;
  /** 图上的序列：月度、季度为今年各期，年度为最近 6 年 */
  series: { label: string; value: string }[];
  status: PointView['status'];
  note?: string;
}

export interface Insight {
  headline: string;
  points: string[];
  origin: 'model' | 'rule';
  /** 数据截至哪一期 */
  basis: string;
  /** 模型分析的生成时间 */
  at?: number;
  /** 生成后数据又更新了，分析会在下一轮刷新 */
  stale?: boolean;
}

const CN_Q = ['一', '二', '三', '四'];
const CUM_Q: Record<number, string> = { 3: '一季度', 6: '上半年', 9: '前三季度', 12: '全年' };

export function periodLabel(def: Indicator, period: string): string {
  if (def.freq === 'year') return `${period}年`;
  const y = period.slice(0, 4);
  const m = Number(period.slice(5));
  if (def.freq === 'quarter') return `${y}年${def.cum ? CUM_Q[m] ?? `1—${m}月` : `${CN_Q[Math.ceil(m / 3) - 1]}季度`}`;
  return `${y}年${def.cum && m > 1 ? `1—${m}月` : `${m}月`}`;
}

const num = (def: Indicator, v: number) => v.toFixed(def.decimals ?? 1);
const deltaUnit = (unit: string) => (unit.startsWith('%') ? '个百分点' : unit === '‰' ? '个千分点' : unit);

function deltaText(def: Indicator, d: number): string {
  const abs = num(def, Math.abs(d));
  if (Number(abs) === 0) return '持平';
  return `${d > 0 ? '上升' : '下降'}${abs}${deltaUnit(def.unit)}`;
}

/** 年初至今累计的水平量（如累计收入、累计差额）：和上一个累计期相比只是多累计了几个月，不比较 */
export const cumLevel = (def: Pick<Indicator, 'cum' | 'unit'>) => !!def.cum && !/^[%‰]/.test(def.unit);

/** 某指标在所选年份的事实；该年没有数据时为 null（年度指标取不晚于该年的最近一期） */
export function factOf(def: Indicator, list: PointView[], year: number): Fact | null {
  const upto = list.filter((p) => (def.freq === 'year' ? Number(p.period) <= year : p.period <= `${year}-12`));
  const last = upto.at(-1);
  if (!last) return null;
  if (def.freq === 'year' ? Number(last.period) < year - 3 : !last.period.startsWith(`${year}-`)) return null;
  const prevP = cumLevel(def) ? undefined : upto.at(-2);
  const mk = (p: PointView) => ({ label: periodLabel(def, p.period), value: num(def, p.value) });
  const diff = (p: PointView) => Number(num(def, last.value - p.value));
  const sameLast = def.freq === 'year' ? null : list.find((p) => p.period === `${year - 1}${last.period.slice(4)}`);
  const inYear = def.freq === 'year' ? [] : upto.filter((p) => p.period.startsWith(`${year}-`));
  let range: Fact['range'] = null;
  if (inYear.length >= 3 && !cumLevel(def)) {
    const lo = inYear.reduce((a, b) => (b.value < a.value ? b : a));
    const hi = inYear.reduce((a, b) => (b.value > a.value ? b : a));
    range = { min: num(def, lo.value), minLabel: periodLabel(def, lo.period), max: num(def, hi.value), maxLabel: periodLabel(def, hi.period) };
  }
  const series = def.freq === 'year' ? upto.slice(-6) : inYear;
  return {
    id: def.id,
    label: def.label,
    unit: def.unit,
    freq: def.freq,
    latest: { period: last.period, ...mk(last) },
    prev: prevP ? { ...mk(prevP), delta: diff(prevP), deltaText: deltaText(def, diff(prevP)) } : null,
    lastYear: sameLast ? { ...mk(sameLast), delta: diff(sameLast), deltaText: deltaText(def, diff(sameLast)) } : null,
    range,
    series: series.map(mk),
    status: last.status,
    ...(def.note ? { note: def.note } : {}),
  };
}

export function dimFacts(all: Map<string, PointView[]>, dim: Dimension, year: number): Fact[] {
  const out: Fact[] = [];
  for (const id of dim.indicators ?? []) {
    const def = INDICATOR_BY_ID.get(id);
    const f = def ? factOf(def, all.get(id) ?? [], year) : null;
    if (f) out.push(f);
  }
  return out;
}

const unitText = (f: Fact) => (f.unit && !/^[%‰]/.test(f.unit) ? ` ${f.unit}` : f.unit);
/** 「数据截至」：月度/季度与年度分开写（年度数据滞后，混在一起会误导）；随日更新的当期值不计入 */
export function basisOf(facts: Fact[]): string {
  const latest = (fs: Fact[]) => (fs.length ? fs.reduce((a, b) => (b.latest.period > a.latest.period ? b : a)).latest.label : '');
  const solid = facts.filter((f) => !INDICATOR_BY_ID.get(f.id)?.live);
  const use = solid.length ? solid : facts;
  const sub = latest(use.filter((f) => f.freq !== 'year'));
  const yr = latest(use.filter((f) => f.freq === 'year'));
  if (sub && yr) return `数据截至${sub}；年度数据截至${yr}`;
  return `数据截至${sub || yr}`;
}

/** 规则生成的数据要点：只陈述数据，不做判断 */
export function ruleInsight(facts: Fact[], year: number): Insight {
  if (!facts.length) return { headline: `${year} 年暂无数据`, points: [], origin: 'rule', basis: '' };
  const f0 = facts[0];
  const move = !f0.prev ? '为' : f0.prev.delta > 0 ? '升至' : f0.prev.delta < 0 ? '降至' : '持平于';
  const headline = `${f0.label}${move} ${f0.latest.value}${unitText(f0)}`.trim();
  const points = facts.slice(0, INSIGHT_LIMITS.points).map((f) => {
    const parts = [`${f.label}${f.latest.label}为 ${f.latest.value}${unitText(f)}`];
    if (f.prev) parts.push(`较${f.prev.label}${f.prev.deltaText}`);
    if (f.lastYear) parts.push(`比上年同期${f.lastYear.deltaText}`);
    let s = parts.join('，');
    if (f.range) s += f.range.min === f.range.max ? `；今年以来保持在 ${f.range.min}${unitText(f)}` : `；今年以来在 ${f.range.min}～${f.range.max}${unitText(f)} 之间`;
    return `${s}。`;
  });
  return { headline, points, origin: 'rule', basis: basisOf(facts) };
}

const STATUS_TEXT: Record<PointView['status'], string> = { confirmed: '多个官方来源一致', single: '单一官方来源', conflict: '官方来源之间不一致' };
const FREQ_TEXT = { month: '月度', quarter: '季度', year: '年度' } as const;

/** 给模型的数据：一个维度一段，事实逐条列出，数值写法与界面一致 */
export function factText(f: Fact): string {
  const def = INDICATOR_BY_ID.get(f.id)!;
  const lines = [`- ${f.label}（单位：${f.unit || '无'}，${FREQ_TEXT[f.freq]}${def.cum ? '，年初至当期累计' : ''}）`];
  lines.push(`  序列：${f.series.map((s) => `${s.label} ${s.value}`).join('；')}`);
  const tail = [`最新：${f.latest.label} ${f.latest.value}`];
  if (f.prev) tail.push(`较${f.prev.label}（${f.prev.value}）${f.prev.deltaText}`);
  if (f.lastYear) tail.push(`比上年同期（${f.lastYear.label} ${f.lastYear.value}）${f.lastYear.deltaText}`);
  if (f.range) tail.push(`今年以来最低 ${f.range.min}（${f.range.minLabel}），最高 ${f.range.max}（${f.range.maxLabel}）`);
  tail.push(`核对：${STATUS_TEXT[f.status]}`);
  lines.push(`  ${tail.join('；')}`);
  if (f.note) lines.push(`  口径：${f.note}`);
  return lines.join('\n');
}

export function dimText(dim: Dimension, facts: Fact[]): string {
  return [`## 维度：${dim.name}`, ...(dim.note ? [`说明：${dim.note}`] : []), ...facts.map(factText)].join('\n');
}

const numbers = (s: string) => (s.match(/\d+(?:\.\d+)?/g) ?? []).map(Number);

/** 模型输出里的数字必须都出现在输入里（年份和 1–12 的月份、序数除外） */
export function unknownNumbers(out: string, input: string): number[] {
  const known = new Set(numbers(input));
  return numbers(out).filter((n) => !known.has(n) && !(Number.isInteger(n) && (n <= 12 || (n >= 1990 && n <= 2100))));
}

/** 去掉链接、把尖括号换成全角，压成一行 */
function clean(s: unknown, max: number): string {
  if (typeof s !== 'string') return '';
  const t = s
    .replace(/https?:\/\/\S+/g, '')
    .replace(/</g, '＜')
    .replace(/>/g, '＞')
    .replace(/\s+/g, ' ')
    .trim();
  return [...t].length > max ? '' : t;
}

interface ModelDim {
  name: string;
  headline: string;
  points: string[];
}

/**
 * 校验模型的输出：维度名要对得上、长度在限制内、数字都能在模型看到的数据里找到（pool：同一要素各维度的数据，默认只用该维度自己的）。
 * 返回通过的维度、被丢弃的原因，以及每个真实维度未通过的原因（bad，用于让模型重写）
 */
export function acceptModelDims(raw: unknown, inputs: Map<string, string>, opts: { pool?: string } = {}): { dims: ModelDim[]; rejected: string[]; bad: Map<string, string> } {
  const list = (raw as { dims?: unknown })?.dims;
  const bad = new Map<string, string>();
  if (!Array.isArray(list)) return { dims: [], rejected: ['输出里没有 dims'], bad };
  const dims: ModelDim[] = [];
  const rejected: string[] = [];
  const fail = (name: string, why: string) => {
    bad.set(name, why);
    rejected.push(`${name}：${why}`);
  };
  for (const d of list as Record<string, unknown>[]) {
    const name = typeof d?.name === 'string' ? d.name.trim() : '';
    const input = inputs.get(name);
    if (!input || dims.some((x) => x.name === name)) {
      rejected.push(`未知或重复的维度「${name}」`);
      continue;
    }
    const headline = clean(d.headline, INSIGHT_LIMITS.headline);
    const points = (Array.isArray(d.points) ? d.points : []).map((p) => clean(p, INSIGHT_LIMITS.point)).filter(Boolean).slice(0, INSIGHT_LIMITS.points);
    if (!headline || !points.length) {
      fail(name, `标题为空或超过 ${INSIGHT_LIMITS.headline} 字，或要点为空、超过 ${INSIGHT_LIMITS.point} 字`);
      continue;
    }
    const unknown = unknownNumbers([headline, ...points].join('\n'), opts.pool ?? input);
    if (unknown.length) {
      fail(name, `出现数据里没有的数字 ${unknown.slice(0, 3).join('、')}`);
      continue;
    }
    bad.delete(name);
    dims.push({ name, headline, points });
  }
  return { dims, rejected, bad };
}

const SYSTEM =
  '你是严谨的中文宏观经济分析师，为做行业分析和经营决策的读者解读官方统计数据。只使用给出的数据，不引入数据以外的数字、政策或事件，不写链接。用平实的中文，术语第一次出现时用括号加半句解释。';

const JSON_SHAPE = '只输出 JSON：{"dims":[{"name":"维度名（与「## 维度：」后的名字完全一致）","headline":"…","points":["…","…"]}]}';

/** only/feedback：重写时只写这几个维度，并告诉模型上次为什么没通过 */
function prompt(factor: Factor, blocks: string[], retry?: { feedback: string[] }): string {
  return [
    `要素：${factor.label}。下面是该要素各维度的官方数据（国家统计局、财政部、生态环境部、中国货币网、世界银行等）。`,
    '',
    blocks.join('\n\n'),
    '',
    retry ? '下面这些维度上次写的分析没有通过数据核对，请只重写这些维度（其他维度不要输出）：' : '请为上面每个维度各写一段分析总结：',
    ...(retry ? [...retry.feedback, '', '要求：'] : []),
    `- headline：一句话判断这个维度的现状和方向，不超过 ${INSIGHT_LIMITS.headline - 6} 个字。`,
    '- points：2–3 条，每条不超过 80 个字。第 1 条说现状和变化（引用最关键的一两个数字）；第 2 条说含义：几个指标是相互印证还是背离（可以对照本要素其他维度的数据），对企业经营、行业需求或成本意味着什么；第 3 条（可选）说接下来要盯哪个指标、出现什么变化会改变这个判断。',
    '- 引用数字时与数据中的写法完全一致（例如 67.89 不能写成 68 或 67.9），不要换算，也不要自己计算差值、比值等新的数字；需要比较时用「上升」「回落」「高于上年同期」这样的说法。',
    '- 维度只用上面「## 维度：」列出的名字，不要拆分、合并或新增维度。',
    '- 分清当月值和年初至今的累计值、季度值；年度数据说明是哪一年（年度数据通常滞后一到两年）。',
    '- 「官方来源之间不一致」的数据要提醒口径差异；有「口径」说明的按说明理解。',
    '- 不预测具体数字或日期，不给投资建议。',
    '',
    JSON_SHAPE,
  ].join('\n');
}

interface Row {
  input_hash: string | null;
  dims: string;
  created_at: number | null;
  tried_hash: string | null;
  tried_at: number | null;
  error: string | null;
}

/** 提示词或校验规则改动后加一：数据没变也会重新生成，界面上不会留着旧规则写出的分析 */
export const PROMPT_VERSION = 2;

/** 一个要素的输入摘要。带上提示词版本，版本一变就当数据变了 */
export const factorHash = (text: string, version = PROMPT_VERSION): string => createHash('sha256').update(`v${version}\n${text}`).digest('hex').slice(0, 32);

/** 一个要素给模型的输入：只含有数据的维度 */
function factorInput(all: Map<string, PointView[]>, factor: Factor, year: number): { text: string; inputs: Map<string, string> } {
  const inputs = new Map<string, string>();
  for (const dim of factor.dims) {
    const facts = dimFacts(all, dim, year);
    if (facts.length) inputs.set(dim.name, dimText(dim, facts));
  }
  return { text: [...inputs.values()].join('\n\n'), inputs };
}

export class DataInsights {
  private readonly db: DB;
  private readonly llm: Llm;
  private readonly log: (s: string) => void;
  private readonly now: () => number;
  private busy = false;

  constructor(db: DB, llm: Llm, opts: { log?: (s: string) => void; now?: () => number } = {}) {
    this.db = db;
    this.llm = llm;
    this.log = opts.log ?? ((s) => console.log(s));
    this.now = opts.now ?? Date.now;
  }

  private async ask(factor: Factor, blocks: string[], retry?: { feedback: string[] }): Promise<unknown> {
    const out = await this.llm.chat(
      [
        { role: 'system', content: SYSTEM },
        { role: 'user', content: prompt(factor, blocks, retry) },
      ],
      { json: true, maxTokens: 2400, temperature: 0.2 },
    );
    try {
      return JSON.parse(out);
    } catch {
      throw new Error('模型输出不是 JSON');
    }
  }

  /**
   * 数据有变化的要素重新生成分析：每个要素一次调用，有维度没通过核对时再重写一次（只写这几个维度）。
   * 失败的同一份数据 6 小时后再试
   */
  async refresh(year: number): Promise<{ made: number; failed: number; skipped: number; retried: number }> {
    const r = { made: 0, failed: 0, skipped: 0, retried: 0 };
    if (!this.llm.enabled || this.busy) return r;
    this.busy = true;
    try {
      const all = allSeries(this.db);
      for (const factor of FACTORS) {
        const { text, inputs } = factorInput(all, factor, year);
        if (!inputs.size) continue;
        const hash = factorHash(text);
        const row = this.db.prepare('SELECT * FROM data_insights WHERE year = ? AND factor = ?').get(year, factor.id) as Row | undefined;
        if (row?.input_hash === hash || (row?.tried_hash === hash && this.now() - (row.tried_at ?? 0) < RETRY_AFTER_H * HOUR)) {
          r.skipped++;
          continue;
        }
        try {
          const blocks = [...inputs.values()];
          const first = acceptModelDims(await this.ask(factor, blocks), inputs, { pool: text });
          const dims = first.dims;
          let left = [...inputs.keys()].filter((n) => !dims.some((d) => d.name === n));
          let rejected = first.rejected;
          // 没通过或漏写的维度重写一次：给出同样的数据和上次的原因，只要这几个维度
          if (left.length) {
            const feedback = left.map((n) => `- ${n}：${first.bad.get(n) ?? '上次没有写这个维度'}`);
            try {
              const again = acceptModelDims(await this.ask(factor, blocks, { feedback }), new Map(left.map((n) => [n, inputs.get(n)!])), { pool: text });
              dims.push(...again.dims);
              r.retried++;
              const still = left.filter((n) => !again.dims.some((d) => d.name === n));
              rejected = still.map((n) => `${n}：${again.bad.get(n) ?? '重写时没有写这个维度'}`);
              this.log(`[data] ${factor.label} 分析：${left.length} 个维度重写，${left.length - still.length} 个通过${still.length ? `；仍未通过的改用数据要点（${rejected.slice(0, 2).join('；')}）` : ''}`);
              left = still;
            } catch (e) {
              rejected = left.map((n) => `${n}：${first.bad.get(n) ?? '没有写这个维度'}`);
              this.log(`[data] ${factor.label} 分析：重写失败（${e instanceof Error ? e.message : String(e)}），${left.length} 个维度改用数据要点`);
            }
          }
          if (!dims.length) throw new Error(`没有可用的维度分析（${rejected.slice(0, 3).join('；')}）`);
          this.db
            .prepare(
              `INSERT INTO data_insights(year, factor, input_hash, dims, created_at, tried_hash, tried_at, error) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
               ON CONFLICT(year, factor) DO UPDATE SET input_hash = excluded.input_hash, dims = excluded.dims, created_at = excluded.created_at,
                 tried_hash = excluded.tried_hash, tried_at = excluded.tried_at, error = excluded.error`,
            )
            .run(year, factor.id, hash, JSON.stringify(dims), this.now(), hash, this.now(), left.length ? rejected.join('；').slice(0, 500) : null);
          r.made++;
        } catch (e) {
          const msg = e instanceof Error ? e.message : String(e);
          this.db
            .prepare(
              `INSERT INTO data_insights(year, factor, tried_hash, tried_at, error) VALUES (?, ?, ?, ?, ?)
               ON CONFLICT(year, factor) DO UPDATE SET tried_hash = excluded.tried_hash, tried_at = excluded.tried_at, error = excluded.error`,
            )
            .run(year, factor.id, hash, this.now(), msg.slice(0, 500));
          r.failed++;
          this.log(`[data] ${factor.label} 分析失败：${msg}`);
        }
      }
      return r;
    } finally {
      this.busy = false;
    }
  }
}

/**
 * 所选年份各维度的总结：{ 要素 id: { 维度名: Insight } }。没有数据的维度不出现。
 * 当年有模型分析时用模型分析（数据已更新而分析还没刷新的标 stale；modelOk=false 时 stale 的改用规则版）；其他情况用规则版
 */
export function insightsView(db: DB, year: number, opts: { modelOk: boolean }): Record<string, Record<string, Insight>> {
  const all = allSeries(db);
  const out: Record<string, Record<string, Insight>> = {};
  for (const factor of FACTORS) {
    const row = db.prepare('SELECT input_hash, dims, created_at FROM data_insights WHERE year = ? AND factor = ?').get(year, factor.id) as Pick<Row, 'input_hash' | 'dims' | 'created_at'> | undefined;
    let model: ModelDim[] = [];
    try {
      model = row?.input_hash ? (JSON.parse(row.dims) as ModelDim[]) : [];
    } catch {
      model = [];
    }
    const { text } = factorInput(all, factor, year);
    const stale = !!row?.input_hash && row.input_hash !== factorHash(text);
    const m: Record<string, Insight> = {};
    for (const dim of factor.dims) {
      const facts = dimFacts(all, dim, year);
      if (!facts.length) continue;
      const md = model.find((x) => x.name === dim.name);
      if (md && (!stale || opts.modelOk)) {
        m[dim.name] = { headline: md.headline, points: md.points, origin: 'model', basis: basisOf(facts), at: row?.created_at ?? undefined, ...(stale ? { stale: true } : {}) };
      } else m[dim.name] = ruleInsight(facts, year);
    }
    out[factor.id] = m;
  }
  return out;
}
