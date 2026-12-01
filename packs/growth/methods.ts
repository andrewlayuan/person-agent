import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { PlatformId } from './platforms.ts';

/**
 * 读取 marketingskills（https://github.com/coreyhaines31/marketingskills，MIT）里与文案写作相关的段落，
 * 作为生成平台文案时的写作方法参考。
 * 只读取 METHOD_PLAN 列出的几个 Markdown 文件中的指定二级标题段落，不执行仓库里的任何脚本；
 * 拒绝符号链接与越出目录的路径，单文件限制 64KB，每个平台合计不超过 MAX_PLATFORM_CHARS 字符。
 */

export interface MethodSection {
  /** 来源：技能名，参考文件写作 `技能/文件名` */
  skill: string;
  /** 原文二级标题（计划中的前缀） */
  heading: string;
  text: string;
}

export type MethodKit = Partial<Record<PlatformId, MethodSection[]>>;

interface Source {
  skill: string;
  file: string;
  heading: string;
}

const COPY = (heading: string): Source => ({ skill: 'copywriting', file: 'copywriting/SKILL.md', heading });
const SOCIAL = (heading: string): Source => ({ skill: 'social', file: 'social/SKILL.md', heading });
const CN = (heading: string): Source => ({ skill: 'social/chinese-platforms', file: 'social/references/chinese-platforms.md', heading });

/** 所有平台都用的通用写作原则 */
const COMMON = [COPY('Copywriting Principles'), COPY('Writing Style Rules'), COPY('No AI Tells')];

/** 每个平台取哪些段落，按顺序放进提示词；超出预算时短段落完整保留，长段落平分剩余额度 */
export const METHOD_PLAN: Record<PlatformId, Source[]> = {
  xhs: [...COMMON, SOCIAL('Hook Formulas'), CN('Xiaohongshu'), CN('Words That Signal Intent')],
  wechat: [...COMMON, SOCIAL('Hook Formulas')],
  video: [...COMMON, SOCIAL('Short-Form Video'), SOCIAL('Hook Formulas')],
  landing: [...COMMON, COPY('Page Structure Framework'), COPY('CTA Copy Guidelines')],
};

const MAX_FILE = 64 * 1024;
export const MAX_SECTION_CHARS = 4000;
export const MAX_PLATFORM_CHARS = 10000;
/** 截短后不足这个长度的段落直接跳过 */
const MIN_SECTION_CHARS = 200;

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

export function defaultMarketingDir(): string {
  return process.env.OPC_MARKETING_SKILLS_DIR?.trim() || path.join(ROOT, 'marketingskills');
}

/** 去掉材料里的边界标签，防止伪造方法材料的结束位置 */
export const unfenceMethod = (s: string): string => s.replace(/<\/?\s*method\b[^>]*>/gi, '');

/**
 * 取 `## <heading…>` 开头的段落正文（到下一个一级或二级标题为止），代码块里的 # 不算标题。
 * 去掉指向未读取的 references 文件的整行和分隔线，合并多余空行。
 */
export function extractSection(src: string, heading: string): string {
  const lines = src.replace(/\r\n/g, '\n').split('\n');
  let fence = false;
  let inside = false;
  const out: string[] = [];
  for (const line of lines) {
    const isFence = /^\s*(```|~~~)/.test(line);
    if (!fence && /^#{1,2} /.test(line)) {
      if (inside) break;
      if (line.startsWith('## ') && line.slice(3).trim().startsWith(heading)) inside = true;
      continue;
    }
    if (isFence) fence = !fence;
    if (!inside) continue;
    if (!fence && (/\]\(references\//.test(line) || /^-{3,}\s*$/.test(line))) continue;
    out.push(line);
  }
  // 去掉没有内容的小标题（其下只剩被删掉的指引行）
  const level = (l: string) => /^(#{3,6}) /.exec(l)?.[1].length ?? 0;
  const kept = out.filter((line, i) => {
    const lv = level(line);
    if (!lv) return true;
    const next = out.slice(i + 1).find((l) => l.trim());
    return next != null && (level(next) === 0 || level(next) > lv);
  });
  return kept.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

function plainDir(p: string): boolean {
  try {
    const st = fs.lstatSync(p);
    return st.isDirectory() && !st.isSymbolicLink();
  } catch {
    return false;
  }
}

/** 逐级检查：每一级目录都不是符号链接，文件是普通文件、不超过 64KB、真实路径在根目录内 */
function readSafe(root: string, realRoot: string, rel: string): string | null {
  const parts = rel.split('/');
  let cur = root;
  for (const part of parts.slice(0, -1)) {
    cur = path.join(cur, part);
    if (!plainDir(cur)) return null;
  }
  const file = path.join(cur, parts[parts.length - 1]);
  try {
    const st = fs.lstatSync(file);
    if (!st.isFile() || st.size > MAX_FILE) return null;
    if (!fs.realpathSync(file).startsWith(realRoot + path.sep)) return null;
    return fs.readFileSync(file, 'utf8');
  } catch {
    return null;
  }
}

function clip(s: string, max: number): string {
  if (s.length <= max) return s;
  const cut = s.slice(0, max);
  const nl = cut.lastIndexOf('\n');
  return (nl > max / 2 ? cut.slice(0, nl) : cut).trim();
}

export function loadMarketingMethods(dir = defaultMarketingDir()): MethodKit {
  if (!plainDir(dir)) return {};
  const skills = path.join(dir, 'skills');
  if (!plainDir(skills)) return {};
  const realRoot = fs.realpathSync(skills);
  const files = new Map<string, string | null>();
  const read = (rel: string) => {
    if (!files.has(rel)) files.set(rel, readSafe(skills, realRoot, rel));
    return files.get(rel)!;
  };
  const kit: MethodKit = {};
  for (const [id, plan] of Object.entries(METHOD_PLAN) as [PlatformId, Source[]][]) {
    const found = plan.flatMap((s) => {
      const src = read(s.file);
      const full = src == null ? '' : unfenceMethod(extractSection(src, s.heading));
      return full ? [{ s, full }] : [];
    });
    // 按长度从短到长分配预算：短段落完整保留，长段落平分剩余额度
    const caps = new Map<number, number>();
    let left = MAX_PLATFORM_CHARS;
    const order = found.map((_, i) => i).sort((a, b) => found[a].full.length - found[b].full.length);
    order.forEach((i, k) => {
      const cap = Math.min(MAX_SECTION_CHARS, found[i].full.length, Math.floor(left / (order.length - k)));
      caps.set(i, cap);
      left -= cap;
    });
    const list: MethodSection[] = [];
    found.forEach(({ s, full }, i) => {
      const text = clip(full, caps.get(i)!);
      if (!text || (text.length < full.length && text.length < MIN_SECTION_CHARS)) return;
      list.push({ skill: s.skill, heading: s.heading, text });
    });
    if (list.length) kit[id] = list;
  }
  return kit;
}

/** 读 marketingskills/skills 下的一个文件，安全检查与 loadMarketingMethods 相同；读不到返回 null（雷达的身份分析方法用） */
export function readMarketingFile(dir: string, rel: string): string | null {
  const skills = path.join(dir, 'skills');
  if (!plainDir(dir) || !plainDir(skills)) return null;
  return readSafe(skills, fs.realpathSync(skills), rel);
}

/** 启动日志用：已加载的不同段落数 */
export function countMethods(kit: MethodKit): number {
  return new Set(Object.values(kit).flatMap((l) => l!.map((s) => `${s.skill}:${s.heading}`))).size;
}
