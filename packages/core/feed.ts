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
/** 文章链接的路径格式；dated 的前三个分组是年、月、日 */
const ARTICLE_PATHS: { re: RegExp; dated: boolean }[] = [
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
];
const CN_OFFSET = 8 * 3600_000;
const FULL_DATE = /(\d{4})[-/.年](\d{1,2})[-/.月](\d{1,2})/;
const SHORT_DATE = /(?<![\d/-])(\d{1,2})[-/](\d{1,2})\s+(\d{1,2}):(\d{2})/;

const stripTags = (s: string) => decodeEntities(s.replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim();

/** 链接附近的发布日期（东八区）：完整日期按零点；「11-06 22:03」这类不带年份的按今年，晚于现在两天以上算去年 */
function nearbyDate(text: string, now: number): number | undefined {
  const f = FULL_DATE.exec(text);
  if (f) return Date.UTC(+f[1], +f[2] - 1, +f[3]) - CN_OFFSET;
  const s = SHORT_DATE.exec(text);
  if (!s || +s[1] < 1 || +s[1] > 12 || +s[2] < 1 || +s[2] > 31) return undefined;
  const year = new Date(now + CN_OFFSET).getUTCFullYear();
  const at = (y: number) => Date.UTC(y, +s[1] - 1, +s[2], +s[3], +s[4]) - CN_OFFSET;
  return at(year) > now + 2 * 86400_000 ? at(year - 1) : at(year);
}

/**
 * 网站文章列表页（政府栏目页、媒体频道页）：逐个链接检查，只保留与列表页同域名、路径符合 ARTICLE_PATHS 的文章链接，重复的去掉。
 * 标题依次取 title 属性、链接里的标题标签、链接文字。日期优先取路径里的日期（东八区零点），
 * 没有时取链接开头往后约 600 字符内的第一个日期。
 */
export function parsePageList(html: string, pageUrl: string, now = Date.now()): FeedEntry[] {
  const base = new URL(pageUrl);
  const seen = new Set<string>();
  const out: FeedEntry[] = [];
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
      m = p.re.exec(u.pathname);
      if (m) {
        kind = p;
        break;
      }
    }
    if (!kind || !m) continue;
    const url = `${base.protocol}//${u.host}${u.pathname}`;
    if (seen.has(url)) continue;
    const heading = /<h[1-6]\b[^>]*>([\s\S]*?)<\/h[1-6]>/i.exec(a[2]);
    const title = stripTags(attrOf(a[1], 'title') ?? '') || (heading ? stripTags(heading[1]) : '') || stripTags(a[2]);
    if (!title) continue;
    seen.add(url);
    const publishedAt = kind.dated
      ? Date.UTC(+m[1], +m[2] - 1, +m[3]) - CN_OFFSET
      : nearbyDate(stripTags(html.slice(a.index, a.index + a[0].length + 600)), now);
    out.push({ title: title.slice(0, 300), url, ...(publishedAt !== undefined ? { publishedAt } : {}), content: '' });
  }
  return out;
}
