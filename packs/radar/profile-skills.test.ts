import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { defaultSkillsDir } from '../pm/skills.ts';
import { defaultMarketingDir } from '../growth/methods.ts';
import { PROFILE_SKILL_LIMITS, loadProfileSkills, profileSkillsBlock } from './profile-skills.ts';
import { loadProfiles } from './profiles.ts';

function tree(files: Record<string, string>): { dir: string; done: () => void } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'opc-pskill-'));
  for (const [rel, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), text);
  }
  return { dir, done: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

const md = (name: string, body: string) => `---\nname: ${name}\ndescription: "d of ${name}"\n---\n\n# T\n\n${body}`;

test('loadProfileSkills：按身份读取 pm-skills 与 marketingskills 的指定段落，缺失的标出来', () => {
  const t = tree({
    'pm/pm-market-research/skills/competitor-analysis/SKILL.md': md('competitor-analysis', '## Purpose\nskip me\n\n## Instructions\nCompare <rivals>.\n\n## Best Practices\nBe fair.'),
    'mk/skills/reverse-engineer-marketing/SKILL.md': md('reverse-engineer-marketing', '## Before Starting\nask user\n\n## Evidence Standard\nLabel every finding.\n\n## Stage 7: Find What Moved the Curve\nTiming is a lead.'),
  });
  const profiles = [
    { id: 'product', digestSkills: [{ lib: 'pm-skills', skill: 'competitor-analysis', label: '竞品分析', sections: ['Instructions', 'Best Practices'] }, { lib: 'pm-skills', skill: 'nope', label: '不存在' }] },
    { id: 'growth', digestSkills: [{ lib: 'marketingskills', skill: 'reverse-engineer-marketing', label: '拆解增长打法', sections: ['Evidence Standard', 'Stage 7'] }] },
    { id: 'tech' },
  ];
  const kits = loadProfileSkills(profiles as never, { pmDir: path.join(t.dir, 'pm'), marketingDir: path.join(t.dir, 'mk') });
  const p = kits.get('product')!;
  assert.deepEqual(p.map((s) => [s.skill, s.loaded]), [['competitor-analysis', true], ['nope', false]]);
  assert.match(p[0].text, /^## Instructions\nCompare ＜rivals＞\.\n\n## Best Practices\nBe fair\.$/);
  assert.doesNotMatch(p[0].text, /skip me/);
  assert.equal(p[0].description, 'd of competitor-analysis');
  const g = kits.get('growth')![0];
  assert.ok(g.loaded && g.text.includes('Label every finding.') && g.text.includes('Timing is a lead.') && !g.text.includes('ask user'));
  assert.deepEqual(kits.get('tech'), []);
  t.done();
});

test('loadProfileSkills：目录不存在时全部标为未加载；单个方法按上限截断', () => {
  const t = tree({ 'pm/pm-x/skills/big/SKILL.md': md('big', `## Instructions\n${'line\n'.repeat(PROFILE_SKILL_LIMITS.perSkill)}`) });
  const kits = loadProfileSkills([{ id: 'a', digestSkills: [{ lib: 'pm-skills', skill: 'big', label: '大' }, { lib: 'marketingskills', skill: 'x', label: 'x' }] }] as never, { pmDir: path.join(t.dir, 'pm'), marketingDir: path.join(t.dir, 'none') });
  const [big, x] = kits.get('a')!;
  assert.ok(big.loaded && big.text.length <= PROFILE_SKILL_LIMITS.perSkill + 20, String(big.text.length));
  assert.match(big.text, /（已截断）$/);
  assert.equal(x.loaded, false);
  t.done();
});

test('profileSkillsBlock：说明只借框架、跳过操作步骤；没有已加载的方法时为空', () => {
  assert.equal(profileSkillsBlock('产品 / 设计', []), '');
  assert.equal(profileSkillsBlock('产品 / 设计', [{ lib: 'pm-skills', skill: 'x', label: 'X', description: '', text: '', loaded: false }]), '');
  const b = profileSkillsBlock('产品 / 设计', [{ lib: 'pm-skills', skill: 'competitor-analysis', label: '竞品分析', description: 'd', text: 'Compare.', loaded: true }]);
  assert.match(b, /「产品 \/ 设计」身份/);
  assert.match(b, /一律跳过/);
  assert.match(b, /（方法：名称）/);
  assert.match(b, /<skill name="竞品分析" source="pm-skills\/competitor-analysis">\nCompare\.\n<\/skill>/);
});

test('profiles.json：每个身份都有自己的分析思路；引用的方法在本机 skill 库里都能找到', () => {
  const profiles = loadProfiles();
  for (const p of profiles) assert.ok((p.frame ?? '').length >= 60, `${p.id} 缺分析思路`);
  assert.equal(new Set(profiles.map((p) => p.frame)).size, profiles.length, '各身份的分析思路不一样');
  const refs = profiles.flatMap((p) => p.digestSkills ?? []);
  assert.ok(refs.length >= 6);
  for (const r of refs) assert.ok(['pm-skills', 'marketingskills'].includes(r.lib) && r.label, JSON.stringify(r));
  const have = fs.existsSync(defaultSkillsDir()) && fs.existsSync(defaultMarketingDir());
  if (!have) return;
  const kits = loadProfileSkills(profiles, { pmDir: defaultSkillsDir(), marketingDir: defaultMarketingDir() });
  for (const [id, list] of kits) for (const s of list) assert.ok(s.loaded && s.text.length > 500, `${id}/${s.skill} 没读到对应段落`);
});

test('digestSkillsResolver：身份主题带当前身份的内置方法和读者方法；通用维度只带读者方法', async () => {
  const { openDb } = await import('../../packages/core/db.ts');
  const { applyProfile } = await import('./profiles.ts');
  const { loadTopics } = await import('./text.ts');
  const { setAnalysisSkills } = await import('./user-skills.ts');
  const { syncSources } = await import('./collect.ts');
  const { digestSkillsResolver } = await import('./profile-skills.ts');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'opc-pskill-db-'));
  const db = openDb(path.join(dir, 't.db'));
  syncSources(db);
  const topics = loadTopics();
  const kit = (label: string) => [{ lib: 'pm-skills' as const, skill: 's', label, description: '', text: 'body', loaded: true }];
  const kits = new Map([['product', kit('竞品分析')], ['tech', []]]);
  setAnalysisSkills(db, [{ name: '我的宏观法', body: 'm', topics: ['gen-macro'] }, { name: '我的通用法', body: 'a' }], topics.map((t) => t.id));
  const resolve = digestSkillsResolver(db, topics, kits);
  applyProfile(db, 'product');
  const prod = resolve('product');
  assert.ok(prod.includes('「产品 / 设计」身份') && prod.includes('name="竞品分析"') && prod.includes('我的通用法') && !prod.includes('我的宏观法'));
  const macro = resolve('gen-macro');
  assert.ok(!macro.includes('竞品分析') && macro.includes('我的宏观法') && macro.includes('我的通用法'));
  applyProfile(db, 'tech');
  const tech = resolve('llm');
  assert.ok(!tech.includes('竞品分析') && tech.includes('我的通用法'), '切到技术身份后不带产品的方法');
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});
