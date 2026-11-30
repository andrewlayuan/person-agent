// 职业档案 id 的约定（无依赖，供 collect / profiles / prefs 共用）
export const DEFAULT_PROFILE = 'tech';
/** 早期版本的档案 id：ai、dev 合并为 tech，investor 并入 founder */
const LEGACY: Record<string, string> = { ai: 'tech', dev: 'tech', investor: 'founder' };

/** 把库里保存的档案 id 规范成当前 id；空值返回默认档案 */
export function normalizeProfileId(v: string | null | undefined): string {
  if (!v) return DEFAULT_PROFILE;
  return LEGACY[v] ?? v;
}
export const isLegacyProfileId = (v: string | null | undefined): boolean => !!v && v in LEGACY;

/** profiles 里写 "*" 表示所有档案共用（通用维度：中美政策、楼市、财经股票） */
export const ALL_PROFILES = '*';

/** 某个信息源 / 主题属于哪些档案；省略 profiles 表示只属于默认档案 */
export function profilesOf(def: { profiles?: string[] }): string[] {
  return def.profiles?.length ? def.profiles : [DEFAULT_PROFILE];
}

/** 某个信息源 / 主题是否属于指定档案（通用的对所有档案都成立） */
export function inProfile(def: { profiles?: string[] }, id: string): boolean {
  const mine = profilesOf(def);
  return mine.includes(ALL_PROFILES) || mine.includes(id);
}

/** 是否是通用（不属于任何职业身份）的信息源 / 主题：政策、楼市、财经股票 */
export function isGeneral(def: { profiles?: string[] }): boolean {
  return profilesOf(def).includes(ALL_PROFILES);
}

/**
 * 两个信息源 / 主题是否共属一个档案。通用（"*"）只和通用配对：
 * 通用主题的关键词（policy、stock 这类词）很宽，不能让某个身份的综合站点（HN、arXiv）因此放进无关内容
 */
export function shareProfile(a: { profiles?: string[] }, b: { profiles?: string[] }): boolean {
  const pa = profilesOf(a);
  const pb = profilesOf(b);
  const ga = pa.includes(ALL_PROFILES);
  const gb = pb.includes(ALL_PROFILES);
  if (ga || gb) return ga && gb;
  return pa.some((p) => pb.includes(p));
}
