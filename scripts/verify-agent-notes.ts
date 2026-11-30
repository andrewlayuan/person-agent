// 校验 .agents/notes 下 Agent Note 的布局与格式，规则见 .agents/notes/README.md
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..', '.agents', 'notes');
const LIFECYCLES = ['proposed', 'implemented', 'rejected', 'archived'] as const;
const CLASSES = new Set(['feature', 'bug-fix', 'simplification', 'architecture', 'process', 'testing']);
const NAME_RE = /^(\d{4}-\d{2}-\d{2})-[a-z0-9]+(?:-[a-z0-9]+)*\.md$/;
const ALT_MARKER = '<!-- agent-note: alternatives-not-recorded (补记的历史决策) -->';
const MARKER_CUTOFF = '2026-11-30';

const REQUIRED: Record<string, string[]> = {
  proposed: ['问题', '提案', '备选方案', '验收标准', '风险'],
  implemented: ['问题', '决策', '备选方案', '影响'],
  archived: ['问题', '决策', '备选方案', '影响'],
  rejected: ['问题', '提案', '备选方案'],
};
const FORBIDDEN: Record<string, string[]> = {
  implemented: ['提案', '计划', '实施计划', '验收标准'],
  archived: ['提案', '计划', '实施计划', '验收标准'],
};

export function checkNote(rel: string, text: string, exists: (p: string) => boolean): string[] {
  const errs: string[] = [];
  const parts = rel.split('/');
  const [life, cls, file] = parts;
  if (parts.length !== 3 || !(LIFECYCLES as readonly string[]).includes(life)) return [`路径须为 {生命周期}/{类别}/文件名.md`];
  if (!CLASSES.has(cls)) errs.push(`未知类别目录 ${cls}`);
  const m = NAME_RE.exec(file);
  if (!m) errs.push('文件名须为 yyyy-mm-dd-英文小写短横线.md');
  const date = m?.[1] ?? '';

  const lines = text.split('\n');
  if (!/^# Agent Note: \S/.test(lines[0] ?? '')) errs.push('第 1 行须为 "# Agent Note: <标题>"');
  if (lines[1] !== '') errs.push('第 2 行须为空行');
  const status = lines[2] ?? '';
  const expect =
    life === 'proposed' ? /^Status: proposed$/ : life === 'rejected' ? /^Status: rejected — \S/ : /^Status: implemented$/;
  if (!expect.test(status)) errs.push(`第 3 行状态与目录 ${life}/ 不一致：${status}`);
  if (life === 'archived' && !/^Archived: \d{4}-\d{2}-\d{2}$/.test(lines[3] ?? '')) errs.push('归档记录第 4 行须为 "Archived: YYYY-MM-DD"');

  let inFence = false;
  const h2: string[] = [];
  const sections = new Map<string, string>();
  let cur = '';
  for (const line of lines) {
    if (line.startsWith('```')) inFence = !inFence;
    if (!inFence && line.startsWith('## ')) {
      cur = line.slice(3).trim();
      h2.push(cur);
      sections.set(cur, '');
      continue;
    }
    if (cur) sections.set(cur, sections.get(cur) + line + '\n');
  }
  if (h2[0] !== '问题') errs.push('正文第一个二级标题须为 "## 问题"');
  let i = 0;
  for (const name of REQUIRED[life]) {
    const at = h2.indexOf(name, i);
    if (at < 0) errs.push(`缺少章节 "## ${name}"（或顺序不对）`);
    else i = at + 1;
  }
  for (const name of FORBIDDEN[life] ?? []) if (h2.includes(name)) errs.push(`${life}/ 记录不允许出现 "## ${name}"`);
  if (new Set(h2).size !== h2.length) errs.push('二级标题重复');

  const alt = (sections.get('备选方案') ?? '').trim();
  if (sections.has('备选方案')) {
    if (!alt) errs.push('"## 备选方案" 不能为空');
    if (alt.includes(ALT_MARKER) && date >= MARKER_CUTOFF) errs.push(`"备选方案未记录" 标注只允许用于 ${MARKER_CUTOFF} 之前的记录`);
  }

  if (life !== 'archived') {
    const dir = path.posix.dirname(rel);
    for (const lm of text.matchAll(/\]\(([^)\s]+)\)/g)) {
      const target = lm[1];
      if (/^[a-z]+:/i.test(target) || target.startsWith('#')) continue;
      const p = path.posix.normalize(path.posix.join(dir, decodeURI(target.split('#')[0])));
      if (!exists(p)) errs.push(`链接目标不存在：${target}`);
    }
  }
  return errs;
}

function walk(dir: string): string[] {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    return e.isDirectory() ? walk(p) : [p];
  });
}

if (import.meta.main) {
  let failed = 0;
  let count = 0;
  for (const abs of walk(ROOT)) {
    const rel = path.relative(ROOT, abs).split(path.sep).join('/');
    if (!rel.includes('/')) continue;
    if (!rel.endsWith('.md')) {
      console.error(`✗ ${rel}\n    不应出现非 Markdown 文件`);
      failed++;
      continue;
    }
    count++;
    const errs = checkNote(rel, fs.readFileSync(abs, 'utf8'), (p) => fs.existsSync(path.resolve(ROOT, p)));
    if (errs.length) {
      failed++;
      console.error(`✗ ${rel}\n${errs.map((e) => `    ${e}`).join('\n')}`);
    }
  }
  if (failed) {
    console.error(`\n${failed} 个文件不符合 .agents/notes/README.md 的格式`);
    process.exit(1);
  }
  console.log(`✓ ${count} 份 Agent Note 格式正确`);
}
