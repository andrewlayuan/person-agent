import type { DB } from '../../packages/core/db.ts';
import { allowHost, politeFetch } from '../../packages/core/net.ts';
import type { SourceId } from './catalog.ts';
import { WB_SERIES, nbsKind, pageText, parseFxMonth, parseLinks, parseLpr, parseMeeRelease, parseMofRelease, parseNbsRelease, parseOecdCpi, parseWorldBank } from './parse.ts';
import type { Link, Obs } from './parse.ts';
import { YEAR_SPAN, markDoc, needsWork, recordRun, retryDocs, savePoints, sourceState } from './store.ts';

const HOUR = 3600 * 1000;
/** 列表页最多往回翻几页（回填今年的发布） */
const MAX_PAGES = 20;

export interface JobCtx {
  db: DB;
  get: (url: string) => Promise<string>;
  /** 回填年份（北京时间的今年） */
  year: number;
  /** 回填起点 YYYY-01-01 */
  start: string;
  /** 北京时间的今天 YYYY-MM-DD */
  today: string;
  log: (s: string) => void;
}

export interface JobResult {
  points: number;
  notes: string[];
  backfillYear?: number;
}

export interface Job {
  id: string;
  label: string;
  /** 检查间隔（小时）。官方发布日期不固定，按小时级检查，数据本身按月 */
  everyH: number;
  hosts: string[];
  run: (ctx: JobCtx) => Promise<JobResult>;
}

const errMsg = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** 列表页 → 今年的发布 → 逐篇解析。首次运行翻到年初为止（回填），之后只看第一页的新发布 */
async function crawl(
  ctx: JobCtx,
  o: {
    id: string;
    page: (i: number) => string;
    maxPages: number;
    /** 发布所在的目录：页眉页脚里的「联系我们」等链接也带日期，不算发布 */
    within: string;
    match: (l: Link) => boolean;
    parse: (l: Link, text: string) => { source: SourceId; obs: Obs[] };
  },
): Promise<JobResult> {
  const backfilled = sourceState(ctx.db, o.id)?.backfill_year === ctx.year;
  const notes: string[] = [];
  let points = 0;
  let reachedStart = false;
  const done = new Set<string>();
  const handle = async (l: Link) => {
    done.add(l.url);
    let saved = 0;
    let text: string;
    try {
      text = pageText(await ctx.get(l.url));
    } catch (e) {
      notes.push(`${l.title}：${errMsg(e)}`);
      markDoc(ctx.db, { url: l.url, source: o.id, title: l.title, publishedAt: l.date, points: 0, fetchFailed: true });
      return;
    }
    try {
      const { source, obs } = o.parse(l, text);
      const r = savePoints(ctx.db, obs, { source, url: l.url, publishedAt: l.date });
      saved = r.saved;
      if (!saved) notes.push(`未解析出数值：${l.title}`);
      for (const x of r.rejected) notes.push(`${l.title}：${x}`);
    } catch (e) {
      notes.push(`${l.title}：${errMsg(e)}`);
    }
    markDoc(ctx.db, { url: l.url, source: o.id, title: l.title, publishedAt: l.date, points: saved });
    points += saved;
  };
  // 之前失败的发布按网址直接重取
  for (const l of retryDocs(ctx.db, o.id, ctx.start)) await handle(l);
  for (let i = 0; i < o.maxPages; i++) {
    const url = o.page(i);
    const links = parseLinks(await ctx.get(url), url).filter((l) => l.url.startsWith(o.within));
    if (!links.length) {
      if (i === 0) throw new Error('列表页没有解析到发布链接（页面结构可能已变化）');
      reachedStart = true;
      break;
    }
    const oldest = links.reduce((m, l) => (l.date < m ? l.date : m), links[0].date);
    const todo = links.filter((l) => l.date >= ctx.start && !done.has(l.url) && o.match(l) && needsWork(ctx.db, l.url));
    for (const l of todo) await handle(l);
    if (oldest < ctx.start) {
      reachedStart = true;
      break;
    }
    // 回填过以后，一页里没有新发布就不再往后翻
    if (!todo.length && backfilled) break;
  }
  return { points, notes, backfillYear: reachedStart ? ctx.year : undefined };
}

const NBS_LIST = 'https://www.stats.gov.cn/sj/zxfb/';
const MOF_LIST = 'https://www.mof.gov.cn/gkml/caizhengshuju/';
const MEE_LIST = 'https://www.mee.gov.cn/ywdt/xwfb/';
const CFETS = 'https://www.chinamoney.com.cn/ags/ms';
const WB = 'https://api.worldbank.org/v2/country/CHN/indicator';
const OECD_CPI = 'https://sdmx.oecd.org/public/rest/data/OECD.SDD.TPS,DSD_PRICES@DF_PRICES_ALL,1.0/CHN.M.N.CPI.PA._T.N.GY';

function lastDay(period: string): string {
  const [y, m] = period.split('-').map(Number);
  return `${period}-${String(new Date(Date.UTC(y, m, 0)).getUTCDate()).padStart(2, '0')}`;
}

export const JOBS: Job[] = [
  {
    id: 'nbs',
    label: '国家统计局',
    everyH: 6,
    hosts: ['www.stats.gov.cn'],
    run: (ctx) =>
      crawl(ctx, {
        id: 'nbs',
        page: (i) => (i === 0 ? NBS_LIST : `${NBS_LIST}index_${i}.html`),
        maxPages: MAX_PAGES,
        within: NBS_LIST,
        match: (l) => nbsKind(l.title) !== null,
        parse: (l, text) => parseNbsRelease(nbsKind(l.title)!, l.title, text, l.date),
      }),
  },
  {
    id: 'mof',
    label: '财政部',
    everyH: 6,
    hosts: ['www.mof.gov.cn', 'gks.mof.gov.cn'],
    run: (ctx) =>
      crawl(ctx, {
        id: 'mof',
        page: () => MOF_LIST,
        maxPages: 1,
        within: 'https://gks.mof.gov.cn/tongjishuju/',
        match: (l) => /\d{4}年.*财政收支情况/.test(l.title),
        parse: (l, text) => ({ source: 'mof', obs: parseMofRelease(l.title, text) }),
      }),
  },
  {
    id: 'mee',
    label: '生态环境部',
    everyH: 6,
    hosts: ['www.mee.gov.cn'],
    run: (ctx) =>
      crawl(ctx, {
        id: 'mee',
        page: (i) => (i === 0 ? MEE_LIST : `${MEE_LIST}index_${i}.shtml`),
        maxPages: MAX_PAGES,
        within: MEE_LIST,
        match: (l) => /生态环境部公布.*全国环境空气质量状况/.test(l.title),
        parse: (l, text) => ({ source: 'mee', obs: parseMeeRelease(l.title, text) }),
      }),
  },
  {
    id: 'cfets',
    label: '中国货币网',
    everyH: 24,
    hosts: ['www.chinamoney.com.cn'],
    run: async (ctx) => {
      const notes: string[] = [];
      let points = 0;
      const save = (obs: Obs[], url: string) => {
        const r = savePoints(ctx.db, obs, { source: 'cfets', url });
        points += r.saved;
        notes.push(...r.rejected);
      };
      const lprUrl = `${CFETS}/cm-u-bk-currency/LprHis?lang=CN&strStartDate=${ctx.year}-01-01&strEndDate=${ctx.today}`;
      save(parseLpr(JSON.parse(await ctx.get(lprUrl))), lprUrl);
      // 汇率中间价：回填今年各月；之后只重算本月和上月
      const thisMonth = ctx.today.slice(0, 7);
      const have = new Set((ctx.db.prepare("SELECT period FROM data_points WHERE indicator = 'usdcny' AND source = 'cfets'").all() as { period: string }[]).map((r) => r.period));
      const [y, m] = thisMonth.split('-').map(Number);
      const prevMonth = m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, '0')}`;
      for (let i = 1; i <= m; i++) {
        const period = `${ctx.year}-${String(i).padStart(2, '0')}`;
        if (have.has(period) && period < prevMonth) continue;
        const url = `${CFETS}/cm-u-bk-ccpr/CcprHisNew?startDate=${period}-01&endDate=${period === thisMonth ? ctx.today : lastDay(period)}&currency=USD/CNY&pageNum=1&pageSize=50`;
        try {
          save(parseFxMonth(JSON.parse(await ctx.get(url)), period), url);
        } catch (e) {
          notes.push(`${period} 汇率：${errMsg(e)}`);
        }
      }
      return { points, notes };
    },
  },
  {
    id: 'wb',
    label: '世界银行',
    everyH: 24 * 7,
    hosts: ['api.worldbank.org'],
    run: async (ctx) => {
      const notes: string[] = [];
      let points = 0;
      for (const s of WB_SERIES) {
        const url = `${WB}/${s.code}?format=json&date=${ctx.year - YEAR_SPAN}:${ctx.year}&per_page=100`;
        try {
          const r = savePoints(ctx.db, parseWorldBank(JSON.parse(await ctx.get(url)), s.id, s.scale), { source: 'wb', url });
          points += r.saved;
          notes.push(...r.rejected);
        } catch (e) {
          notes.push(`${s.code}：${errMsg(e)}`);
        }
      }
      return { points, notes };
    },
  },
  {
    id: 'oecd',
    label: 'OECD',
    everyH: 24,
    hosts: ['sdmx.oecd.org'],
    run: async (ctx) => {
      const url = `${OECD_CPI}?startPeriod=${ctx.year - 1}-01&format=csvfilewithlabels`;
      const r = savePoints(ctx.db, parseOecdCpi(await ctx.get(url)), { source: 'oecd', url });
      return { points: r.saved, notes: r.rejected };
    },
  },
];

/** 北京时间的日期 YYYY-MM-DD */
export function beijingDate(t: number): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit' }).format(t);
}

async function defaultGet(url: string): Promise<string> {
  const r = await politeFetch(url);
  if (r.status >= 400) throw new Error(`HTTP ${r.status}`);
  if (!r.text) throw new Error('响应为空');
  // 统计局等站点在短时间请求过多时返回 200 + JS 验证页，而不是 4xx
  if (r.text.length < 60000 && /Please enable JavaScript and refresh the page/.test(r.text)) throw new Error('网站返回了反爬验证页（访问过于频繁），稍后自动重试');
  return r.text;
}

export interface MonitorState {
  running: boolean;
  phase: string;
  lastFinishedAt: number | null;
  lastResult: string | null;
}

/** 七要素数据的定时采集：每小时检查一次，到了各来源的检查间隔才去取；也可以手动全部更新 */
export class DataMonitor {
  readonly state: MonitorState = { running: false, phase: 'idle', lastFinishedAt: null, lastResult: null };
  private timers: NodeJS.Timeout[] = [];
  private readonly db: DB;
  private readonly jobs: Job[];
  private readonly get: (url: string) => Promise<string>;
  private readonly log: (s: string) => void;
  private readonly now: () => number;
  /** 每轮采集之后执行（生成分析总结）；参数为北京时间的今年 */
  private readonly after?: (year: number) => Promise<unknown>;

  constructor(db: DB, opts: { jobs?: Job[]; get?: (url: string) => Promise<string>; log?: (s: string) => void; now?: () => number; after?: (year: number) => Promise<unknown> } = {}) {
    this.db = db;
    this.jobs = opts.jobs ?? JOBS;
    this.get = opts.get ?? defaultGet;
    this.log = opts.log ?? ((s) => console.log(s));
    this.now = opts.now ?? Date.now;
    this.after = opts.after;
    for (const j of this.jobs) for (const h of j.hosts) allowHost(h);
  }

  get sources(): { id: string; label: string }[] {
    return this.jobs.map((j) => ({ id: j.id, label: j.label }));
  }

  /** 失败的来源 2 小时后再试，成功的按各自间隔 */
  due(job: Job): boolean {
    const s = sourceState(this.db, job.id);
    if (!s?.last_run_at) return true;
    const ok = s.last_ok_at === s.last_run_at;
    const every = (ok ? job.everyH : Math.min(job.everyH, 2)) * HOUR;
    return this.now() - s.last_run_at >= every;
  }

  async run(opts: { force?: boolean } = {}): Promise<string> {
    if (this.state.running) return '数据更新已在进行';
    this.state.running = true;
    const today = beijingDate(this.now());
    const year = Number(today.slice(0, 4));
    const ctx: JobCtx = { db: this.db, get: this.get, year, start: `${year}-01-01`, today, log: this.log };
    const summary: string[] = [];
    try {
      for (const job of this.jobs) {
        if (!opts.force && !this.due(job)) continue;
        this.state.phase = job.label;
        try {
          const r = await job.run(ctx);
          const notes = r.notes.slice(0, 5).join('；');
          recordRun(this.db, job.id, { ok: true, error: notes ? `${r.notes.length} 条提示：${notes}`.slice(0, 1000) : null, points: r.points, backfillYear: r.backfillYear, now: this.now() });
          summary.push(`${job.label} ${r.points}`);
          this.log(`[data] ${job.label}：更新 ${r.points} 个数值${r.notes.length ? `，${r.notes.length} 条提示（${notes}）` : ''}`);
        } catch (e) {
          recordRun(this.db, job.id, { ok: false, error: errMsg(e).slice(0, 1000), points: 0, now: this.now() });
          summary.push(`${job.label} 失败`);
          this.log(`[data] ${job.label} 失败：${errMsg(e)}`);
        }
      }
      if (this.after) {
        this.state.phase = '分析总结';
        try {
          await this.after(year);
        } catch (e) {
          this.log(`[data] 分析总结出错：${errMsg(e)}`);
        }
      }
      this.state.lastResult = summary.length ? summary.join('，') : '没有到期的来源';
      return this.state.lastResult;
    } finally {
      this.state.running = false;
      this.state.phase = 'idle';
      this.state.lastFinishedAt = this.now();
    }
  }

  start(): void {
    const tick = () => void this.run().catch((e) => this.log(`[data] 出错：${errMsg(e)}`));
    this.timers.push(setTimeout(tick, 60 * 1000), setInterval(tick, HOUR));
    for (const t of this.timers) t.unref();
  }

  stop(): void {
    for (const t of this.timers) clearTimeout(t);
    this.timers = [];
  }
}
