// 「我的」页面里的用户个人信息：称呼、阅读语言、所在城市、时区。
// 放在 prefs 表里，和记忆分开：不参与整理，也不会被「清空记忆」删掉。
import type { DB } from '../../packages/core/db.ts';

export type ReadingLang = 'zh' | 'en';

export interface UserPrefs {
  /** 称呼，可留空 */
  name: string;
  /** 阅读语言：决定雷达里标题与正文用哪种语言显示 */
  lang: ReadingLang;
  /** 所在城市，用于财经、政策等通用内容的判断 */
  city: string;
  /** 时区，例如 Asia/Shanghai；可留空 */
  timezone: string;
}

export const DEFAULT_USER: UserPrefs = { name: '', lang: 'zh', city: '', timezone: '' };

const KEY = 'user_info';
const NAME_MAX = 40;
const CITY_MAX = 60;
const TZ_MAX = 60;
/** 时区只接受 IANA 名（Asia/Shanghai）或 UTC+8 这类写法，避免把整句话塞进来 */
const TZ_RE = /^(?:[A-Za-z][A-Za-z0-9_+-]*(?:\/[A-Za-z0-9_+-]+)*|UTC[+-]\d{1,2}(?::?\d{2})?)$/;

export class UserPrefsError extends Error {}

/** 去掉控制字符、尖括号（避免冒充提示词里的标签）和多余空白，再按上限截断 */
function clean(v: unknown, max: number): string {
  return typeof v === 'string' ? v.replace(/[\u0000-\u001f\u007f<>]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max) : '';
}

function parse(row: { value: string } | undefined): UserPrefs {
  if (!row) return { ...DEFAULT_USER };
  try {
    const o = JSON.parse(row.value) as Record<string, unknown>;
    return {
      name: clean(o.name, NAME_MAX),
      lang: o.lang === 'en' ? 'en' : 'zh',
      city: clean(o.city, CITY_MAX),
      timezone: TZ_RE.test(clean(o.timezone, TZ_MAX)) ? clean(o.timezone, TZ_MAX) : '',
    };
  } catch {
    return { ...DEFAULT_USER };
  }
}

export function getUserPrefs(db: DB): UserPrefs {
  return parse(db.prepare('SELECT value FROM prefs WHERE key = ?').get(KEY) as { value: string } | undefined);
}

/** 整体保存用户信息；字段缺省时按空值处理，非法的阅读语言或时区直接报错 */
export function setUserPrefs(db: DB, input: unknown): UserPrefs {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new UserPrefsError('用户信息格式不对');
  const o = input as Record<string, unknown>;
  if (o.lang !== undefined && o.lang !== 'zh' && o.lang !== 'en') throw new UserPrefsError('阅读语言只能是 zh 或 en');
  const timezone = clean(o.timezone, TZ_MAX);
  if (timezone && !TZ_RE.test(timezone)) throw new UserPrefsError('时区写成 Asia/Shanghai 或 UTC+8 这样的格式');
  const prefs: UserPrefs = {
    name: clean(o.name, NAME_MAX),
    lang: o.lang === 'en' ? 'en' : 'zh',
    city: clean(o.city, CITY_MAX),
    timezone,
  };
  db.prepare('INSERT INTO prefs(key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at').run(KEY, JSON.stringify(prefs), Date.now());
  return prefs;
}

/**
 * 给模型的读者所在地：只带城市与时区（称呼对判断关联没有帮助，不发给模型），都没填时返回空串。
 * 用在条目分析的相关度判断、主题小结与「我的关注」小结里。
 */
export function userInfoBlock(p: UserPrefs): string {
  const parts = [p.city && `所在城市：${p.city}`, p.timezone && `时区：${p.timezone}`].filter(Boolean);
  if (!parts.length) return '';
  return `<user_info>\n读者${parts.join('；')}。\n与读者所在城市、省份或国家直接相关的政策、楼市、本地市场与民生内容，关联度应更高；只是提到同名地点、对读者没有实际影响的不算。\n</user_info>`;
}

/** 把所在地与记忆上下文拼在一起，任一为空时只留另一个 */
export function withUserInfo(p: UserPrefs, ctx: string): string {
  const info = userInfoBlock(p);
  return info && ctx ? `${info}\n${ctx}` : info || ctx;
}
