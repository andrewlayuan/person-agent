// 职业档案：每个档案对应一组默认启用的内置信息源、一组主题和一套分析口径。
// 切换档案只改内置源的启用状态，自定义添加的源不受影响。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { DB } from '../../packages/core/db.ts';
import { loadSourceDefs } from './collect.ts';
import { DEFAULT_PROFILE, inProfile, isGeneral, isLegacyProfileId, normalizeProfileId, profilesOf } from './profile-id.ts';
import type { Lens, Topic } from './text.ts';
import type { SkillRef } from './profile-skills.ts';

export { DEFAULT_PROFILE, profilesOf };

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PREF_KEY = 'source_profile';

export interface Profile {
  id: string;
  name: string;
  /** 适用人群 */
  who: string;
  /** 关注点 */
  focus: string[];
  /** 为什么选这些信息源 */
  why: string;
  /** 以下用于分析与主题小结的提示词 */
  role: string;
  importance: string;
  angle: string;
  /** 该身份主题小结的分析思路（专业人士常用的看法），写进「趋势分析」的要求 */
  frame?: string;
  /** 写主题小结时附进提示词的开源 skill 方法，见 profile-skills.ts */
  digestSkills?: SkillRef[];
}

export interface GeneralCategory {
  /** 分组名：政策 / 楼市 / 财经股票 */
  label: string;
  /** 这一组对应的通用主题 id */
  topics: string[];
  /** 归到这一组的内置信息源 id */
  sourceIds: string[];
}

/** 通用大类：不属于任何职业身份的信息源（政策、楼市、财经股票） */
export interface General {
  name: string;
  why: string;
  categories: GeneralCategory[];
  /** 没有标 topics 的通用源，前端归到「其它」 */
  others: string[];
}

export function loadProfiles(): Profile[] {
  return (JSON.parse(fs.readFileSync(path.join(HERE, 'profiles.json'), 'utf8')) as { profiles: Profile[] }).profiles;
}

function loadGeneralDef(): { name: string; why: string; categories: { label: string; topics: string[] }[] } {
  const raw = JSON.parse(fs.readFileSync(path.join(HERE, 'profiles.json'), 'utf8')) as { general?: { name?: string; why?: string; categories?: { label: string; topics: string[] }[] } };
  const g = raw.general;
  return { name: g?.name ?? '通用', why: g?.why ?? '', categories: Array.isArray(g?.categories) ? g.categories : [] };
}

/** 内置源 / 主题所属的档案；省略 profiles 的只属于默认档案 */
export function getActiveProfile(db: DB): string {
  const row = db.prepare('SELECT value FROM prefs WHERE key = ?').get(PREF_KEY) as { value: string } | undefined;
  const id = normalizeProfileId(row?.value);
  return loadProfiles().some((p) => p.id === id) ? id : DEFAULT_PROFILE;
}

/** 当前档案可选的主题（主题栏、「我的关注」、分析提示词只用这些）；一个都没有时退回全部 */
export function topicsOfProfile(topics: Topic[], id: string): Topic[] {
  const mine = topics.filter((t) => inProfile(t, id));
  return mine.length ? mine : topics;
}

/** 当前档案的完整定义（含提示词口径） */
export function activeProfile(db: DB): Profile {
  const id = getActiveProfile(db);
  const all = loadProfiles();
  return all.find((p) => p.id === id) ?? all[0];
}

/** 当前档案的分析口径 */
export function lensFor(db: DB, topics: Topic[]): Lens {
  const p = activeProfile(db);
  return { role: p.role, importance: p.importance, angle: p.angle, frame: p.frame, topics: topicsOfProfile(topics, p.id) };
}

/** 信息源列表附带「是否属于当前档案」与「是否是通用源」：自定义源总是属于；内置源看 sources.json 里的归属 */
export function withProfileFlag<T extends { id: string; custom: number }>(db: DB, rows: T[]): (T & { in_profile: boolean; general: boolean })[] {
  const active = getActiveProfile(db);
  const defs = new Map(loadSourceDefs().map((d) => [d.id, d]));
  const mine = new Set([...defs.values()].filter((d) => inProfile(d, active)).map((d) => d.id));
  return rows.map((r) => {
    const def = defs.get(r.id);
    return { ...r, in_profile: !!r.custom || mine.has(r.id), general: !!def && isGeneral(def) };
  });
}

/** 通用类目：每组信息源及其所属主题。通用源不属于任何身份，切换身份不动它们 */
export function listGeneral(): General {
  const def = loadGeneralDef();
  const defs = loadSourceDefs().filter(isGeneral);
  const assigned = new Set<string>();
  const categories = def.categories.map((c) => {
    const sourceIds = defs.filter((d) => !assigned.has(d.id) && (d.topics ?? []).some((t) => c.topics.includes(t))).map((d) => d.id);
    for (const id of sourceIds) assigned.add(id);
    return { label: c.label, topics: c.topics, sourceIds };
  });
  return { name: def.name, why: def.why, categories, others: defs.filter((d) => !assigned.has(d.id)).map((d) => d.id) };
}

/** 档案列表，附带各自包含的内置源数量与主题数量；通用源和通用主题不算进任何身份 */
export function listProfiles(db: DB, topics: Topic[] = []): { profiles: (Profile & { count: number; topicCount: number })[]; active: string; general: General & { count: number } } {
  const defs = loadSourceDefs();
  const general = listGeneral();
  return {
    profiles: loadProfiles().map((p) => ({
      ...p,
      count: defs.filter((d) => !isGeneral(d) && inProfile(d, p.id)).length,
      topicCount: topics.filter((t) => !isGeneral(t) && inProfile(t, p.id)).length,
    })),
    active: getActiveProfile(db),
    general: { ...general, count: defs.filter(isGeneral).length },
  };
}

export class ProfileError extends Error {}

/**
 * 切换档案：启用该档案的内置源，停用其它内置源；自定义源保持原样。
 * 通用源（政策、楼市、财经股票）不属于任何身份，这里不碰它们的启用状态。整个切换在一个事务里完成
 */
export function applyProfile(db: DB, id: unknown, now = Date.now()): { id: string; name: string; enabled: number; disabled: number; kept: number } {
  const profile = typeof id === 'string' ? loadProfiles().find((p) => p.id === id) : undefined;
  if (!profile) throw new ProfileError('职业档案不存在');
  const defs = loadSourceDefs();
  const mine = new Set(defs.filter((d) => !isGeneral(d) && inProfile(d, profile.id)).map((d) => d.id));
  const general = new Set(defs.filter(isGeneral).map((d) => d.id));
  const rows = db.prepare('SELECT id FROM sources WHERE custom = 0').all() as { id: string }[];
  const set = db.prepare('UPDATE sources SET enabled = ? WHERE id = ?');
  let enabled = 0;
  let disabled = 0;
  db.exec('BEGIN');
  try {
    for (const r of rows) {
      if (general.has(r.id)) continue;
      const on = mine.has(r.id);
      set.run(on ? 1 : 0, r.id);
      if (on) enabled++;
      else disabled++;
    }
    db.prepare('INSERT INTO prefs(key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at').run(PREF_KEY, profile.id, now);
    db.exec('COMMIT');
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
  return { id: profile.id, name: profile.name, enabled, disabled, kept: rows.filter((r) => general.has(r.id)).length };
}

/** 早期版本保存的身份（ai / dev / investor）迁移到新的身份：重新应用一次，让合并后的信息源生效。没有需要迁移的返回 null */
export function migrateLegacyProfile(db: DB, now = Date.now()): string | null {
  const row = db.prepare('SELECT value FROM prefs WHERE key = ?').get(PREF_KEY) as { value: string } | undefined;
  if (!row || !isLegacyProfileId(row.value)) return null;
  return applyProfile(db, normalizeProfileId(row.value), now).id;
}
