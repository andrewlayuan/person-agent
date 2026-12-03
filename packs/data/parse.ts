// 官方发布的解析：只用确定性的规则从原文抽数值，每个数值都带上原文片段，方便核对。
// 不用模型抽取：模型可能编造或错配数字，且无法逐条复核。
import type { SourceId } from './catalog.ts';

export interface Obs {
  indicator: string;
  /** YYYY-MM 或 YYYY */
  period: string;
  value: number;
  /** 原文片段（数值出处） */
  snippet: string;
}

export interface Link {
  url: string;
  title: string;
  /** YYYY-MM-DD，取自网址里的 tYYYYMMDD */
  date: string;
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: '', ldquo: '“', rdquo: '”', mdash: '—', middot: '·' };

function decode(s: string): string {
  return s
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&(\w+);/g, (m, k) => ENTITIES[k.toLowerCase()] ?? m);
}

/** 网页正文压成一行：去掉脚本、样式、注释和标签，解码实体，删除所有空白（中文发布里数字和文字被标签拆开） */
export function pageText(html: string): string {
  return decode(
    html
      .replace(/<!--[\s\S]*?-->/g, '')
      .replace(/<(script|style|noscript)\b[\s\S]*?<\/\1>/gi, '')
      .replace(/<[^>]+>/g, ''),
  ).replace(/[\s\u3000\u00a0]+/g, '');
}

/** 列表页里形如 …/tYYYYMMDD_数字.html 的发布链接（统计局、财政部、生态环境部同一套站群模板） */
export function parseLinks(html: string, base: string): Link[] {
  const out = new Map<string, Link>();
  for (const m of html.matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a>/gi)) {
    const attrs = m[1];
    const href = attrs.match(/href\s*=\s*["']([^"']+)["']/i)?.[1];
    if (!href) continue;
    const d = href.match(/t(\d{4})(\d{2})(\d{2})_\d+\.s?html?$/);
    if (!d) continue;
    let url: string;
    try {
      url = new URL(decode(href), base).href;
    } catch {
      continue;
    }
    const titleAttr = attrs.match(/title\s*=\s*(["'])([\s\S]*?)\1/i)?.[2];
    const title = decode((titleAttr || m[2]).replace(/<[^>]+>/g, '')).replace(/\s+/g, ' ').trim();
    if (!title) continue;
    const prev = out.get(url);
    // 同一链接出现多次时取最完整的标题（列表里的标题常被截断成「…」）
    if (!prev || (prev.title.endsWith('...') && !title.endsWith('...')) || title.length > prev.title.length) out.set(url, { url, title, date: `${d[1]}-${d[2]}-${d[3]}` });
  }
  return [...out.values()];
}

// ---------- 小工具 ----------

const N = String.raw`(\d+(?:\.\d+)?)`;
const UPDOWN = '(增长|上涨|上升|下降|回落|减少)';

function signed(verb: string, n: string | undefined): number {
  if (verb === '持平') return 0;
  const v = Number(n);
  return /下降|回落|减少/.test(verb) ? -v : v;
}

const ym = (y: number, m: number) => `${y}-${String(m).padStart(2, '0')}`;

function snip(text: string, m: RegExpExecArray | RegExpMatchArray): string {
  const i = m.index ?? 0;
  // 往前带几个字的上下文，但只到最近的句读为止（避免带进「分享到：」之类的页面元素）
  const before = text.slice(Math.max(0, i - 8), i);
  const cut = Math.max(...['。', '；', '：', '|', '！', '？'].map((c) => before.lastIndexOf(c)));
  return (before.slice(cut + 1) + text.slice(i, Math.min(text.length, i + m[0].length + 4))).slice(0, 240);
}

class Collector {
  readonly out: Obs[] = [];
  readonly text: string;
  readonly period: string;
  constructor(text: string, period: string) {
    this.text = text;
    this.period = period;
  }

  add(indicator: string, value: number, snippet: string, period = this.period): void {
    if (!Number.isFinite(value)) return;
    if (this.out.some((o) => o.indicator === indicator && o.period === period)) return;
    this.out.push({ indicator, period, value, snippet });
  }

  /** 第一个匹配；pick 从匹配结果算数值 */
  first(indicator: string, re: RegExp, pick: (m: RegExpExecArray) => number): RegExpExecArray | null {
    const m = re.exec(this.text);
    if (m) this.add(indicator, pick(m), snip(this.text, m));
    return m;
  }
}

/** 「M月份，…」形式的当月数；2 月找不到时用 1—2 月合并数（工业、社零只发布合并数；价格指数逐月发布，传 merged=false） */
function monthRe(month: number, body: string, merged = true): RegExp[] {
  const list = [new RegExp(`(?<![—\\-–\\d])${month}月份?，${body}`)];
  if (month === 2 && merged) list.push(new RegExp(`1[—\\-–]2月份?，${body}`));
  return list;
}

function firstOf(text: string, res: RegExp[]): RegExpExecArray | null {
  for (const re of res) {
    const m = re.exec(text);
    if (m) return m;
  }
  return null;
}

/** 标题里的年月：「2026年10月份…」「2026年1—4月份…」取 2026-10 / 2026-04 */
export function titleMonth(title: string): { year: number; month: number } | null {
  const m = title.match(/(\d{4})年(?:1[—\-–])?(\d{1,2})月/);
  if (!m) return null;
  const month = Number(m[2]);
  return month >= 1 && month <= 12 ? { year: Number(m[1]), month } : null;
}

const QUARTER_END: Record<string, number> = { 一季度: 3, 上半年: 6, 前三季度: 9, 全年: 12 };

/** 标题里的累计期：一季度 / 上半年 / 前三季度 / 1-10月 / 全年（只写年份时视为全年） */
export function titleCumPeriod(title: string): { year: number; month: number } | null {
  const y = title.match(/(\d{4})年/);
  if (!y) return null;
  const year = Number(y[1]);
  const q = title.match(/一季度|上半年|前三季度/);
  if (q) return { year, month: QUARTER_END[q[0]] };
  const r = title.match(/\d{4}年1[—\-–](\d{1,2})月/);
  if (r) return { year, month: Number(r[1]) };
  const one = title.match(/\d{4}年(\d{1,2})月/);
  if (one) return { year, month: Number(one[1]) };
  return { year, month: 12 };
}

/** 发布日期的上一个月（月度国民经济运行在次月中旬发布） */
export function previousMonth(date: string): { year: number; month: number } {
  const [y, m] = date.split('-').map(Number);
  return m === 1 ? { year: y - 1, month: 12 } : { year: y, month: m - 1 };
}

/** 「2236515.9」这类表格里数值与占比粘在一起的情况：按总数拆开，返回占比 */
export function splitShare(digits: string, total: number): number | null {
  const m = digits.match(/^(\d+)(\d{1,2}\.\d)$/);
  if (!m) return null;
  const s = digits;
  const dot = s.indexOf('.');
  for (let k = 1; k < dot; k++) {
    const a = Number(s.slice(0, k));
    const b = Number(s.slice(k));
    if (b < 100 && Math.abs((a / total) * 100 - b) < 0.1) return b;
  }
  return null;
}

// ---------- 国家统计局 ----------

export type NbsKind = 'gb' | 'summary' | 'cpi' | 'ppi' | 'pmi' | 'ip' | 'retail' | 'fai' | 'energy' | 'income';

const NBS_KINDS: [NbsKind, RegExp][] = [
  ['gb', /国民经济和社会发展统计公报/],
  // 月度稿叫「X月份国民经济…」；季度、年度稿常省掉「国民」：「上半年经济运行在合理区间」「2025年经济发展向新向优」。
  // 「2025年经济发展新动能指数增长12.5%」之类的专项发布要排除
  ['summary', /国民经济|^(?:\d{4}年)?(?:一季度|上半年|前三季度|全年)?经济(?:运行|发展)(?!.*指数)/],
  ['cpi', /居民消费价格/],
  ['ppi', /工业生产者出厂价格/],
  ['pmi', /采购经理指数运行情况/],
  ['ip', /规模以上工业增加值/],
  ['retail', /社会消费品零售总额/],
  ['fai', /全国固定资产投资/],
  ['energy', /能源生产情况/],
  ['income', /居民收入和消费支出情况/],
];

/** 按标题判断统计局发布的类型；不关心的发布返回 null */
export function nbsKind(title: string): NbsKind | null {
  return NBS_KINDS.find(([, re]) => re.test(title))?.[0] ?? null;
}

/** 解析一份统计局发布。date 为发布日期（YYYY-MM-DD），月度国民经济运行用它推算所属月份 */
export function parseNbsRelease(kind: NbsKind, title: string, text: string, date: string): { source: SourceId; obs: Obs[] } {
  switch (kind) {
    case 'gb':
      return { source: 'nbs-gb', obs: parseNbsGb(title, text) };
    case 'summary':
      return { source: 'nbs-sum', obs: parseNbsSummary(text, date) };
    case 'income':
      return { source: 'nbs', obs: parseNbsIncome(title, text) };
    case 'pmi':
      return { source: 'nbs', obs: parseNbsPmi(title, text) };
    default:
      return { source: 'nbs', obs: parseNbsMonthly(kind, title, text) };
  }
}

/** 「上涨0.5%」「持平」，以及「由上月下降0.9%转为上涨0.5%」（只取转为后的当月数） */
const VERB_FLAT = String.raw`(?:由上月(?:(?:上涨|下降)\d+(?:\.\d+)?%|持平)转为)?(上涨|下降|持平)(?:` + N + '%)?';

function parseNbsMonthly(kind: NbsKind, title: string, text: string): Obs[] {
  // 季度、年度稿的标题只有累计期：「2026年上半年社会消费品零售总额增长1.3%」「2025年全国固定资产投资基本情况」
  const p = titleMonth(title) ?? (kind === 'retail' || kind === 'fai' || kind === 'ip' ? titleCumPeriod(title) : null);
  if (!p) return [];
  const c = new Collector(text, ym(p.year, p.month));
  const sg = (m: RegExpExecArray, vi = 1) => signed(m[vi], m[vi + 1]);
  if (kind === 'cpi') {
    c.first('cpi_yoy', new RegExp(`全国居民消费价格同比${VERB_FLAT}`), (m) => sg(m));
    c.first('cpi_core_yoy', /不包括食品和能源(-?\d+\.\d)(-?\d+\.\d)/, (m) => Number(m[2]));
  } else if (kind === 'ppi') {
    c.first('ppi_yoy', new RegExp(`全国工业生产者出厂价格同比${VERB_FLAT}`), (m) => sg(m));
  } else if (kind === 'ip') {
    const m = firstOf(text, monthRe(p.month, `(?:全国)?规模以上工业增加值同比(?:实际)?${UPDOWN}${N}%`));
    if (m) c.add('ip_yoy', sg(m), snip(text, m));
  } else if (kind === 'retail') {
    const m = firstOf(text, monthRe(p.month, `社会消费品零售总额(?:\\d+亿元，)?同比${UPDOWN}${N}%`));
    if (m) c.add('retail_yoy', sg(m), snip(text, m));
  } else if (kind === 'fai') {
    c.first('fai_yoy', new RegExp(`全国固定资产投资（不含农户）\\d+亿元，(?:同比|比上年)?${UPDOWN}${N}%`), (m) => sg(m));
    c.first('hitech_inv_yoy', new RegExp(`高技术产业投资(?:同比)?${UPDOWN}${N}%`), (m) => sg(m));
  } else if (kind === 'energy') {
    // 发布里先说当月（或 1—2 月合并）再说累计，取第一处
    c.first('coal_yoy', new RegExp(`规上工业原煤产量[\\d.]+亿吨，同比${UPDOWN}${N}%`), (m) => sg(m));
    c.first('crude_yoy', new RegExp(`规上工业原油产量[\\d.]+万吨，同比${UPDOWN}${N}%`), (m) => sg(m));
    c.first('gas_yoy', new RegExp(`规上工业天然气产量[\\d.]+亿立方米，同比${UPDOWN}${N}%`), (m) => sg(m));
    c.first('power_yoy', new RegExp(`规上工业发电量[\\d.]+亿千瓦时，同比${UPDOWN}${N}%`), (m) => sg(m));
    c.first('thermal_yoy', new RegExp(`规上工业火电(?:同比)?${UPDOWN}${N}%`), (m) => sg(m));
    c.first('wind_yoy', new RegExp(`规上工业风电(?:同比)?${UPDOWN}${N}%`), (m) => sg(m));
    c.first('solar_yoy', new RegExp(`规上工业太阳能发电(?:同比)?${UPDOWN}${N}%`), (m) => sg(m));
  }
  return c.out;
}

/** PMI 发布：当月指数 + 表 1（制造业 PMI）、表 2（新出口订单）里近 13 个月的历史 */
function parseNbsPmi(title: string, text: string): Obs[] {
  const p = titleMonth(title);
  if (!p) return [];
  const c = new Collector(text, ym(p.year, p.month));
  c.first('pmi_mfg', /制造业采购经理指数（PMI）为(\d+\.\d)%/, (m) => Number(m[1]));
  c.first('pmi_nonmfg', /非制造业商务活动指数为(\d+\.\d)%/, (m) => Number(m[1]));
  const table = (head: string, indicator: string) => {
    const i = text.indexOf(head);
    if (i < 0) return;
    const part = text.slice(i, i + 1500);
    for (const m of part.matchAll(/(\d{4})年(\d{1,2})月(\d{2}\.\d)/g)) {
      const month = Number(m[2]);
      if (month < 1 || month > 12) continue;
      c.add(indicator, Number(m[3]), `${head}：${m[0]}`, ym(Number(m[1]), month));
    }
  };
  table('中国制造业PMI及构成指数', 'pmi_mfg');
  table('中国制造业PMI其他相关指标情况', 'pmi_export');
  return c.out;
}

const CUM = '(?:1[—\\-–]\\d{1,2}月份?|一季度|上半年|前三季度|全年)，?';

/** 月度国民经济运行（统计局新闻稿）：就业、工时、外贸、消费结构等只在这里发布 */
function parseNbsSummary(text: string, date: string): Obs[] {
  const p = previousMonth(date);
  const c = new Collector(text, ym(p.year, p.month));
  const mo = (body: string) => firstOf(text, monthRe(p.month, body));
  const add = (id: string, m: RegExpExecArray | null, v: (m: RegExpExecArray) => number) => m && c.add(id, v(m), snip(text, m));
  const sg = (m: RegExpExecArray, vi = 1) => signed(m[vi], m[vi + 1]);

  add('unemployment', mo('全国城镇调查失业率为(\\d+\\.\\d)%'), (m) => Number(m[1]));
  c.first('work_hours', /全国企业就业人员周平均工作时间为(\d+(?:\.\d+)?)小时/, (m) => Number(m[1]));
  add('ip_yoy', mo(`(?:全国)?规模以上工业增加值同比(?:实际)?${UPDOWN}${N}%`), sg);
  add('pmi_mfg', mo('制造业采购经理指数(?:（PMI）)?为(\\d+\\.\\d)%'), (m) => Number(m[1]));
  add('retail_yoy', mo(`社会消费品零售总额(?:\\d+亿元，)?同比${UPDOWN}${N}%`), sg);
  // 1—2 月稿写「1—2月份，…CPI同比上涨0.8%，其中1月份上涨0.2%，2月份上涨1.3%」：合并数是两月平均，不能当 2 月数
  const cpiSplit = new RegExp(`1[—\\-–]2月份?，全国居民消费价格（CPI）同比${VERB_FLAT}，其中1月份${VERB_FLAT}，2月份${VERB_FLAT}`).exec(text);
  if (cpiSplit && p.month === 2) {
    const s = snip(text, cpiSplit);
    c.add('cpi_yoy', signed(cpiSplit[5], cpiSplit[6]), s);
    c.add('cpi_yoy', signed(cpiSplit[3], cpiSplit[4]), s, ym(p.year, 1));
  } else {
    add('cpi_yoy', firstOf(text, monthRe(p.month, `全国居民消费价格（CPI）同比${VERB_FLAT}`, false)), sg);
  }
  c.first('fai_yoy', new RegExp(`全国固定资产投资（不含农户）\\d+亿元，(?:同比|比上年)?${UPDOWN}${N}%`), sg);
  c.first('hitech_inv_yoy', new RegExp(`高技术产业投资(?:同比)?${UPDOWN}${N}%`), sg);
  c.first('hitech_mfg_yoy', new RegExp(`高技术制造业增加值(?:同比)?${UPDOWN}${N}%`), sg);
  c.first('service_retail_yoy', new RegExp(`服务零售额(?:同比)?${UPDOWN}${N}%`), sg);

  const trade = new RegExp(`${CUM}货物进出口总额(\\d+)亿元，[^。]*。其中，出口(\\d+)亿元，(?:同比)?${UPDOWN}${N}%；进口(\\d+)亿元，(?:同比)?${UPDOWN}${N}%`).exec(text);
  if (trade) {
    const s = snip(text, trade);
    c.add('export_yoy', signed(trade[3], trade[4]), s);
    c.add('import_yoy', signed(trade[6], trade[7]), s);
    c.add('trade_balance', Number(trade[2]) - Number(trade[5]), s);
  }
  const retailCum = new RegExp(`${CUM}社会消费品零售总额(\\d+)亿元`).exec(text);
  const online = /网上商品零售额(\d+)亿元/.exec(text);
  if (retailCum && online && Number(retailCum[1]) > 0) {
    c.add('online_share', Math.round((Number(online[1]) / Number(retailCum[1])) * 1000) / 10, `${snip(text, retailCum)}；${snip(text, online)}`);
  }
  const gdp = new RegExp(`(一季度|上半年|前三季度|全年)国内生产总值(?:\\[\\d+\\])?\\d+亿元，(?:按不变价格计算，)?(?:同比|比上年)${UPDOWN}${N}%`).exec(text);
  if (gdp && QUARTER_END[gdp[1]] === p.month) c.add('gdp_yoy', signed(gdp[2], gdp[3]), snip(text, gdp));
  return c.out;
}

/** 居民收入和消费支出情况（季度，年初累计） */
function parseNbsIncome(title: string, text: string): Obs[] {
  const p = titleCumPeriod(title);
  if (!p) return [];
  const c = new Collector(text, ym(p.year, p.month));
  const inc = c.first('income_pc', /全国居民人均可支配收入(\d+)元/, (m) => Number(m[1]));
  c.first('income_real_yoy', /全国居民人均可支配收入\d+元，[^。]*?实际(增长|下降)(\d+(?:\.\d+)?)%/, (m) => signed(m[1], m[2]));
  c.first('income_median_ratio', /全国居民人均可支配收入中位数\d+元，[^。]*?中位数是平均数的(\d+(?:\.\d+)?)%/, (m) => Number(m[1]));
  const urban = /城镇居民人均可支配收入(\d+)元/.exec(text);
  const rural = /农村居民人均可支配收入(\d+)元/.exec(text);
  if (urban && rural && Number(rural[1]) > 0) c.add('urban_rural_ratio', Math.round((Number(urban[1]) / Number(rural[1])) * 100) / 100, `${snip(text, urban)}；${snip(text, rural)}`);
  const cons = /全国居民人均消费支出(\d+)元/.exec(text);
  if (inc && cons && Number(inc[1]) > 0) c.add('saving_rate', Math.round((1 - Number(cons[1]) / Number(inc[1])) * 1000) / 10, `${snip(text, inc)}；${snip(text, cons)}`);
  return c.out;
}

/** 国民经济和社会发展统计公报（年度） */
function parseNbsGb(title: string, text: string): Obs[] {
  const y = title.match(/(\d{4})年/);
  if (!y) return [];
  const c = new Collector(text, y[1]);
  const pop = c.first('population', /年末全国人口(?:\[\d+\])?(\d+)万人/, (m) => Number(m[1]));
  c.first('urbanization', /常住人口城镇化率为(\d+(?:\.\d+)?)%/, (m) => Number(m[1]));
  c.first('birth_rate', /出生率为(\d+(?:\.\d+)?)‰/, (m) => Number(m[1]));
  c.first('rd_gdp', /研究与试验发展（R&D）经费支出\d+亿元，[^。]*?与国内生产总值之比为(\d+(?:\.\d+)?)%/, (m) => Number(m[1]));
  const old = /65周岁及以上(\d+\.\d)/.exec(text);
  if (pop && old) {
    const share = splitShare(old[1], Number(pop[1]));
    if (share != null) c.add('age65_share', share, snip(text, old));
  }
  return c.out;
}

// ---------- 财政部 ----------

/** 财政收支情况（年初累计）。标题如「2026年1-10月财政收支情况」「2026年前三季度财政收支情况」 */
export function parseMofRelease(title: string, text: string): Obs[] {
  const p = titleCumPeriod(title);
  if (!p) return [];
  const c = new Collector(text, ym(p.year, p.month));
  const item = (id: string, name: string) => c.first(id, new RegExp(`${name}(\\d+)亿元，同比(增长|下降|持平)(?:${N}%)?`), (m) => signed(m[2], m[3]));
  const rev = item('fiscal_rev_yoy', '全国一般公共预算收入');
  item('tax_rev_yoy', '全国税收收入');
  item('pit_yoy', '个人所得税');
  item('cit_yoy', '企业所得税');
  item('env_tax_yoy', '环境保护税');
  const exp = item('fiscal_exp_yoy', '全国一般公共预算支出');
  item('sci_exp_yoy', '科学技术支出');
  item('social_exp_yoy', '社会保障和就业支出');
  item('energy_exp_yoy', '节能环保支出');
  if (rev && exp) c.add('fiscal_balance', Number(rev[1]) - Number(exp[1]), `${snip(text, rev)}；${snip(text, exp)}`);
  return c.out;
}

// ---------- 生态环境部 ----------

/** 「生态环境部公布2026年10月全国环境空气质量状况」新闻稿 */
export function parseMeeRelease(title: string, text: string): Obs[] {
  const p = titleMonth(title);
  if (!p) return [];
  const c = new Collector(text, ym(p.year, p.month));
  const re = (body: string) => new RegExp(`(?<![—\\-–\\d])${p.month}月，全国\\d+个地级及以上城市${body}`);
  c.first('aqi_good', re(`平均空气质量优良天数比例为${N}%`), (m) => Number(m[1]));
  c.first('pm25', re(`PM2\\.5平均浓度为${N}微克`), (m) => Number(m[1]));
  return c.out;
}

// ---------- 中国货币网 ----------

interface CfetsJson {
  records?: Record<string, unknown>[];
}

/** LPR 历史：每月一次报价，记在报价月 */
export function parseLpr(json: unknown): Obs[] {
  const out: Obs[] = [];
  for (const r of (json as CfetsJson)?.records ?? []) {
    const d = String(r.showDateCN ?? '');
    const m = d.match(/^(\d{4})-(\d{2})-\d{2}$/);
    if (!m) continue;
    const period = `${m[1]}-${m[2]}`;
    for (const [id, key] of [['lpr_1y', '1Y'], ['lpr_5y', '5Y']] as const) {
      const v = Number(r[key]);
      if (r[key] != null && Number.isFinite(v) && !out.some((o) => o.indicator === id && o.period === period)) out.push({ indicator: id, period, value: v, snippet: `${d} ${key} LPR ${r[key]}%` });
    }
  }
  return out;
}

/** 人民币汇率中间价（美元）：按月取均值 */
export function parseFxMonth(json: unknown, period: string): Obs[] {
  const vals: { date: string; v: number }[] = [];
  for (const r of (json as CfetsJson)?.records ?? []) {
    const date = String(r.date ?? '');
    const raw = Array.isArray(r.values) ? r.values[0] : undefined;
    const v = Number(raw);
    if (date.startsWith(period) && Number.isFinite(v) && v > 0) vals.push({ date, v });
  }
  if (!vals.length) return [];
  vals.sort((a, b) => a.date.localeCompare(b.date));
  const avg = vals.reduce((s, x) => s + x.v, 0) / vals.length;
  return [{ indicator: 'usdcny', period, value: Math.round(avg * 10000) / 10000, snippet: `${vals[0].date} 至 ${vals.at(-1)!.date} 共 ${vals.length} 个交易日中间价均值` }];
}

// ---------- 世界银行 ----------

/** 世界银行指标代码 → 本地指标（scale：单位换算） */
export const WB_SERIES: { id: string; code: string; scale?: number }[] = [
  { id: 'population', code: 'SP.POP.TOTL', scale: 1e-4 },
  { id: 'pop_density', code: 'EN.POP.DNST' },
  { id: 'age0_14_share', code: 'SP.POP.0014.TO.ZS' },
  { id: 'fertility', code: 'SP.DYN.TFRT.IN' },
  { id: 'gini', code: 'SI.POV.GINI' },
  { id: 'gross_saving_gdp', code: 'NY.GDS.TOTL.ZS' },
  { id: 'deposit_rate', code: 'FR.INR.DPST' },
  { id: 'tax_gdp', code: 'GC.TAX.TOTL.GD.ZS' },
  { id: 'current_account_gdp', code: 'BN.CAB.XOKA.GD.ZS' },
  { id: 'emp_services', code: 'SL.SRV.EMPL.ZS' },
  { id: 'emp_industry', code: 'SL.IND.EMPL.ZS' },
  { id: 'emp_agri', code: 'SL.AGR.EMPL.ZS' },
  { id: 'tertiary_enroll', code: 'SE.TER.ENRR' },
  { id: 'female_lfp', code: 'SL.TLF.CACT.FE.ZS' },
  { id: 'water_pc', code: 'ER.H2O.INTR.PC' },
  { id: 'co2_pc', code: 'EN.GHG.CO2.PC.CE.AR5' },
  { id: 'renewable_share', code: 'EG.FEC.RNEW.ZS' },
  { id: 'patents', code: 'IP.PAT.RESD', scale: 1e-4 },
  { id: 'hitech_export_share', code: 'TX.VAL.TECH.MF.ZS' },
  { id: 'rd_gdp', code: 'GB.XPD.RSDV.GD.ZS' },
  { id: 'trade_gdp', code: 'NE.TRD.GNFS.ZS' },
  { id: 'fdi_gdp', code: 'BX.KLT.DINV.WD.GD.ZS' },
];

export function parseWorldBank(json: unknown, id: string, scale = 1): Obs[] {
  if (!Array.isArray(json) || !Array.isArray(json[1])) {
    const msg = Array.isArray(json) ? (json[0] as { message?: { value?: string }[] })?.message?.[0]?.value : '';
    throw new Error(`世界银行接口返回异常${msg ? `：${msg}` : ''}`);
  }
  const out: Obs[] = [];
  for (const r of json[1] as { date?: string; value?: number | null; indicator?: { value?: string } }[]) {
    if (r.value == null || !/^\d{4}$/.test(String(r.date))) continue;
    const v = Number(r.value) * scale;
    if (!Number.isFinite(v)) continue;
    out.push({ indicator: id, period: String(r.date), value: Math.round(v * 1e4) / 1e4, snippet: `${r.indicator?.value ?? id}，${r.date}：${r.value}` });
  }
  return out;
}

// ---------- OECD ----------

/** 按 RFC 4180 拆一行 CSV（字段里可能有带逗号的引号串） */
export function csvRow(line: string): string[] {
  const out: string[] = [];
  let cur = '';
  let q = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (q) {
      if (ch === '"' && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else if (ch === '"') q = false;
      else cur += ch;
    } else if (ch === '"') q = true;
    else if (ch === ',') {
      out.push(cur);
      cur = '';
    } else cur += ch;
  }
  out.push(cur);
  return out;
}

/** OECD SDMX CSV：中国 CPI 同比（月度），只用于和统计局数据交叉验证 */
export function parseOecdCpi(csv: string): Obs[] {
  const lines = csv.split(/\r?\n/).filter(Boolean);
  if (!lines.length) return [];
  const head = csvRow(lines[0]);
  const ti = head.indexOf('TIME_PERIOD');
  const vi = head.indexOf('OBS_VALUE');
  if (ti < 0 || vi < 0) throw new Error('OECD 返回的不是预期的 CSV');
  const out: Obs[] = [];
  for (const line of lines.slice(1)) {
    const f = csvRow(line);
    const period = f[ti];
    const v = Number(f[vi]);
    if (!/^\d{4}-\d{2}$/.test(period) || f[vi] === '' || !Number.isFinite(v)) continue;
    out.push({ indicator: 'cpi_yoy', period, value: v, snippet: `OECD Consumer price index, China, growth rate over 1 year, ${period}: ${f[vi]}` });
  }
  return out;
}
