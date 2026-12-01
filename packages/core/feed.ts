export interface FeedEntry {
  title: string;
  url: string;
  author?: string;
  publishedAt?: number;
  content: string;
}

const NAMED: Record<string, string> = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', hellip: '…', mdash: '—', ndash: '–',
  lsquo: '‘', rsquo: '’', ldquo: '“', rdquo: '”', middot: '·', copy: '©', reg: '®', trade: '™', bull: '•',
};

export function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => {
    if (e[0] === '#') {
      const code = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code < 0x110000 ? String.fromCodePoint(code) : '';
    }
    return NAMED[e.toLowerCase()] ?? m;
  });
}

function unwrapCdata(s: string): string {
  return s.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1');
}

/** XML 节点文本：处理 CDATA 与实体 */
function nodeText(raw: string | undefined): string {
  if (!raw) return '';
  const hasCdata = raw.includes('<![CDATA[');
  const s = unwrapCdata(raw);
  return hasCdata ? s.trim() : decodeEntities(s).trim();
}

/** HTML 片段转纯文本 */
export function htmlToText(html: string, maxLen = 8000): string {
  let s = html
    .replace(/<(script|style|noscript|iframe|svg)[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<\s*(br|\/p|\/div|\/li|\/h[1-6]|\/tr|\/blockquote)\s*\/?>/gi, '\n')
    .replace(/<li[^>]*>/gi, '\n• ')
    .replace(/<[^>]+>/g, ' ');
  s = decodeEntities(s)
    .replace(/[ \t\f\v\u00a0]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  return s.length > maxLen ? s.slice(0, maxLen) + '…' : s;
}

function firstTag(block: string, names: string[]): string | undefined {
  for (const n of names) {
    const re = new RegExp(`<${n.replace(':', '\\:')}(?:\\s[^>]*)?>([\\s\\S]*?)</${n.replace(':', '\\:')}>`, 'i');
    const m = block.match(re);
    if (m && m[1].trim()) return m[1];
  }
  return undefined;
}

function attr(tag: string, name: string): string | undefined {
  const m = tag.match(new RegExp(`\\s${name}\\s*=\\s*("([^"]*)"|'([^']*)')`, 'i'));
  return m ? decodeEntities(m[2] ?? m[3] ?? '') : undefined;
}

function parseDate(s: string | undefined): number | undefined {
  if (!s) return undefined;
  const t = Date.parse(nodeText(s));
  return Number.isFinite(t) ? t : undefined;
}

function atomLink(block: string): string | undefined {
  const links = block.match(/<link\b[^>]*\/?>/gi) ?? [];
  let fallback: string | undefined;
  for (const l of links) {
    const href = attr(l, 'href');
    if (!href) continue;
    const rel = (attr(l, 'rel') || 'alternate').toLowerCase();
    if (rel === 'alternate') return href;
    fallback ??= href;
  }
  return fallback;
}

export function parseFeed(xml: string, baseUrl: string): FeedEntry[] {
  // 不解析 DOCTYPE，不展开自定义实体
  const body = xml.replace(/<!DOCTYPE[\s\S]*?>/i, '');
  const isAtom = /<feed[\s>]/i.test(body) && /<entry[\s>]/i.test(body);
  const blocks = isAtom ? body.match(/<entry[\s>][\s\S]*?<\/entry>/gi) : body.match(/<item[\s>][\s\S]*?<\/item>/gi);
  const out: FeedEntry[] = [];
  for (const b of blocks ?? []) {
    const title = htmlToText(nodeText(firstTag(b, ['title'])), 500);
    let link: string | undefined;
    if (isAtom) link = atomLink(b);
    else {
      link = nodeText(firstTag(b, ['link'])) || undefined;
      if (!link) {
        const guid = b.match(/<guid([^>]*)>([\s\S]*?)<\/guid>/i);
        if (guid && !/isPermaLink\s*=\s*["']false/i.test(guid[1])) link = nodeText(guid[2]);
      }
      if (!link) link = atomLink(b);
    }
    if (!title || !link) continue;
    let url: string;
    try {
      url = new URL(link.trim(), baseUrl).href;
    } catch {
      continue;
    }
    if (!/^https?:/.test(url)) continue;
    const rawContent = firstTag(b, ['content:encoded', 'content', 'description', 'summary', 'media:description']) ?? '';
    const authorBlock = firstTag(b, ['dc:creator', 'author']);
    const author = authorBlock ? htmlToText(nodeText(firstTag(authorBlock, ['name']) ?? authorBlock), 200) : undefined;
    out.push({
      title,
      url,
      author: author || undefined,
      publishedAt: parseDate(firstTag(b, ['pubDate', 'published', 'dc:date', 'updated', 'issued'])),
      content: htmlToText(nodeText(rawContent)),
    });
  }
  return out;
}

interface HfModel {
  id?: string;
  modelId?: string;
  createdAt?: string;
  pipeline_tag?: string;
  likes?: number;
  downloads?: number;
  tags?: string[];
}

export function parseHfModels(json: string): FeedEntry[] {
  let arr: unknown;
  try {
    arr = JSON.parse(json);
  } catch {
    return [];
  }
  if (!Array.isArray(arr)) return [];
  const out: FeedEntry[] = [];
  for (const m of arr as HfModel[]) {
    const id = m.id || m.modelId;
    if (!id || !/^[A-Za-z0-9][\w.-]*\/[A-Za-z0-9][\w.-]*$/.test(id) || id.includes('..')) continue;
    const tags = (m.tags ?? []).filter((t) => !/^(region|deploy|endpoints|license):|^(safetensors|transformers)$/.test(t)).slice(0, 12);
    out.push({
      title: `Hugging Face 新模型：${id}`,
      url: `https://huggingface.co/${id}`,
      author: id.split('/')[0],
      publishedAt: m.createdAt ? Date.parse(m.createdAt) || undefined : undefined,
      content: [`任务类型：${m.pipeline_tag ?? '未知'}`, `点赞：${m.likes ?? 0}，下载：${m.downloads ?? 0}`, tags.length ? `标签：${tags.join(', ')}` : '']
        .filter(Boolean)
        .join('\n'),
    });
  }
  return out;
}

interface GhRelease {
  html_url?: string;
  name?: string | null;
  tag_name?: string;
  body?: string | null;
  draft?: boolean;
  prerelease?: boolean;
  published_at?: string | null;
  author?: { login?: string };
}

/** GitHub REST API：/repos/{owner}/{repo}/releases */
export function parseGithubReleases(json: string, apiUrl: string): FeedEntry[] {
  let arr: unknown;
  try {
    arr = JSON.parse(json);
  } catch {
    return [];
  }
  if (!Array.isArray(arr)) return [];
  const repo = new URL(apiUrl).pathname.split('/').slice(2, 4).join('/');
  const out: FeedEntry[] = [];
  for (const r of arr as GhRelease[]) {
    if (r.draft || !r.html_url || !/^https:\/\/github\.com\//.test(r.html_url)) continue;
    const ver = (r.name || r.tag_name || '').trim();
    const body = (r.body ?? '')
      .replace(/<!--[\s\S]*?-->/g, '')
      .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
      .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
      .replace(/^#+\s*/gm, '')
      .replace(/\*\*/g, '')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
    out.push({
      title: `${repo} ${ver}${r.prerelease ? '（预发布）' : ''}`,
      url: r.html_url,
      author: r.author?.login,
      publishedAt: r.published_at ? Date.parse(r.published_at) || undefined : undefined,
      content: body.length > 8000 ? body.slice(0, 8000) + '…' : body,
    });
  }
  return out;
}

const ATTR = (name: string) => new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i');
const attrOf = (attrs: string, name: string): string | null => {
  const m = ATTR(name).exec(attrs);
  return m ? (m[1] ?? m[2] ?? m[3] ?? '') : null;
};
/**
 * 文章链接的路径格式；dated 的前三个分组是年、月、日。
 * host：只对这个域名生效（英文网站的路径多是 /news/<slug> 这类通用写法，不限定域名会把别的网站的导航链接当成文章）。
 * cardDate：日期写在文章所在的区域里，位置不固定（见 cardDate）。
 */
const ARTICLE_PATHS: { re: RegExp; dated: boolean; host?: string; cardDate?: boolean }[] = [
  // 网信办：/2026-11/10/c_123.htm
  { re: /^\/(\d{4})-(\d{2})\/(\d{2})\/c_\d+\.htm$/, dated: true },
  // TRS 发布系统（统计局、发改委、财政部）：/sj/zxfb/202611/t20261126_123.html
  { re: /^(?:\/[\w-]+)*\/\d{6}\/t(\d{4})(\d{2})(\d{2})_\d+\.s?html?$/, dated: true },
  // 人民银行：/goutongjiaoliu/113456/113469/2026112718161199485/index.html
  { re: /^(?:\/[\w-]+)*\/(\d{4})(\d{2})(\d{2})\d{6,}\/index\.html$/, dated: true },
  // 中国政府网 /zhengce/content/202611/content_7085661.htm（路径只有年月，日期取列表里的）
  { re: /^(?:\/[\w-]+)*\/\d{6}\/content_\d+\.htm$/, dated: false },
  // 第一财经 /news/103426262.html、界面 /article/15378886.html（路径不带日期）
  { re: /^\/(?:news|article)\/\d{6,}\.html$/, dated: false },
  // Anthropic 新闻：/news/ipo-close。单个单词的是分类页（/news/announcements），不收；根路径下的发布页（/claude-…）不在这里
  { host: 'www.anthropic.com', re: /^\/news\/[a-z0-9]+(?:-[a-z0-9]+)+$/, dated: false, cardDate: true },
  // 橡树资本（霍华德·马克斯）备忘录：/insights/memo/ai-hurtles-ahead
  { host: 'www.oaktreecapital.com', re: /^\/insights\/memo\/[a-z0-9-]+$/, dated: false },
  // 新浪财经「意见领袖」专栏：/zl/china/2026-11-30/zl-inkannmn8097772.shtml
  { host: 'finance.sina.com.cn', re: /^\/zl\/[a-z]+\/(\d{4})-(\d{2})-(\d{2})\/zl-[a-z0-9]+\.shtml$/, dated: true },
  // 中指研究院资讯：/news/2026-12-01/55278749.html
  { host: 'www.cih-index.com', re: /^\/news\/(\d{4})-(\d{2})-(\d{2})\/\d+\.html$/, dated: true },
];
const CN_OFFSET = 8 * 3600_000;
const FULL_DATE = /(\d{4})[-/.年](\d{1,2})[-/.月](\d{1,2})/;
const SHORT_DATE = /(?<![\d/-])(\d{1,2})[-/](\d{1,2})\s+(\d{1,2}):(\d{2})/;
const EN_DATE = /\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\s+(\d{1,2}),\s*(\d{4})\b/gi;
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

const stripTags = (s: string) => decodeEntities(s.replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim();

/** 文字里带年份的日期（「2026-11-06」「2026年11月6日」「Nov 6, 2026」），东八区零点；last 取最后一个，否则取第一个 */
function fullDate(text: string, last: boolean): number | undefined {
  const hits: [number, number][] = [];
  for (const f of text.matchAll(new RegExp(FULL_DATE, 'g'))) hits.push([f.index, Date.UTC(+f[1], +f[2] - 1, +f[3]) - CN_OFFSET]);
  for (const e of text.matchAll(EN_DATE)) hits.push([e.index, Date.UTC(+e[3], MONTHS.indexOf(e[1].toLowerCase()), +e[2]) - CN_OFFSET]);
  if (!hits.length) return undefined;
  hits.sort((x, y) => x[0] - y[0]);
  return (last ? hits[hits.length - 1] : hits[0])[1];
}

/** 链接附近的发布日期（东八区）：完整日期按零点；「11-06 22:03」这类不带年份的按今年，晚于现在两天以上算去年 */
function nearbyDate(text: string, now: number): number | undefined {
  const f = fullDate(text, false);
  if (f !== undefined) return f;
  const s = SHORT_DATE.exec(text);
  if (!s || +s[1] < 1 || +s[1] > 12 || +s[2] < 1 || +s[2] > 31) return undefined;
  const year = new Date(now + CN_OFFSET).getUTCFullYear();
  const at = (y: number) => Date.UTC(y, +s[1] - 1, +s[2], +s[3], +s[4]) - CN_OFFSET;
  return at(year) > now + 2 * 86400_000 ? at(year - 1) : at(year);
}

/**
 * cardDate 规则的发布日期：日期写在这篇文章所在的那块区域里，可能在标题链接之前（卡片头部），也可能在之后（摘要、分类后面）。
 * 链接在 <article> 里时先往前找到 <article> 开头，取离链接最近的日期；没有时往后找，到下一篇文章的链接或 </article> 为止。
 * 都只认带年份的日期，取不到就不填，不借用相邻文章的日期。
 */
function cardDate(html: string, start: number, end: number, next: number): number | undefined {
  const open = html.lastIndexOf('<article', start);
  const inside = open >= 0 && open > html.lastIndexOf('</article', start) && start - open <= 20_000;
  if (inside) {
    const before = fullDate(stripTags(html.slice(open, start)), true);
    if (before !== undefined) return before;
  }
  let stop = Math.min(next, end + 20_000);
  const close = inside ? html.indexOf('</article', end) : -1;
  if (close >= 0) stop = Math.min(stop, close);
  return stop > end ? fullDate(stripTags(html.slice(end, stop)), false) : undefined;
}

/**
 * 网站文章列表页（政府栏目页、媒体频道页）：逐个链接检查，只保留与列表页同域名、路径符合 ARTICLE_PATHS 的文章链接，重复的去掉。
 * 标题依次取 title 属性、链接里的标题标签、链接文字。日期优先取路径里的日期（东八区零点），
 * 没有时取链接开头往后约 600 字符内的第一个日期；cardDate 的规则见 cardDate。
 */
export function parsePageList(html: string, pageUrl: string, now = Date.now()): FeedEntry[] {
  const base = new URL(pageUrl);
  const links: { start: number; end: number; url: string; kind: (typeof ARTICLE_PATHS)[number]; m: RegExpExecArray; title: string }[] = [];
  for (const a of html.matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a>/gi)) {
    const href = attrOf(a[1], 'href');
    if (!href) continue;
    let u: URL;
    try {
      u = new URL(decodeEntities(href.trim()), base);
    } catch {
      continue;
    }
    if ((u.protocol !== 'https:' && u.protocol !== 'http:') || u.hostname !== base.hostname) continue;
    let kind: (typeof ARTICLE_PATHS)[number] | undefined;
    let m: RegExpExecArray | null = null;
    for (const p of ARTICLE_PATHS) {
      if (p.host && p.host !== u.hostname) continue;
      m = p.re.exec(u.pathname);
      if (m) {
        kind = p;
        break;
      }
    }
    if (!kind || !m) continue;
    const heading = /<h[1-6]\b[^>]*>([\s\S]*?)<\/h[1-6]>/i.exec(a[2]);
    const title = stripTags(attrOf(a[1], 'title') ?? '') || (heading ? stripTags(heading[1]) : '') || stripTags(a[2]);
    links.push({ start: a.index, end: a.index + a[0].length, url: `${base.protocol}//${u.host}${u.pathname}`, kind, m, title });
  }
  const seen = new Set<string>();
  const out: FeedEntry[] = [];
  links.forEach(({ start, end, url, kind, m, title }, i) => {
    if (!title || seen.has(url)) return;
    seen.add(url);
    const next = links.slice(i + 1).find((l) => l.url !== url)?.start ?? html.length;
    const publishedAt = kind.dated
      ? Date.UTC(+m[1], +m[2] - 1, +m[3]) - CN_OFFSET
      : kind.cardDate
        ? cardDate(html, start, end, next)
        : nearbyDate(stripTags(html.slice(start, end + 600)), now);
    out.push({ title: title.slice(0, 300), url, ...(publishedAt !== undefined ? { publishedAt } : {}), content: '' });
  });
  return out;
}
