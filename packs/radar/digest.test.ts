import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { openDb } from '../../packages/core/db.ts';
import type { DB } from '../../packages/core/db.ts';
import type { Llm } from '../../packages/core/llm.ts';
import { syncSources } from './collect.ts';
import { DIGEST_LIMITS, DigestError, FOCUS_DIGEST, generateDigest, generateFocusDigest, getDigest, refreshDigests } from './digest.ts';
import { applyProfile, lensFor } from './profiles.ts';
import { loadTopics } from './text.ts';

const topics = loadTopics();
const byId = (id: string) => topics.find((t) => t.id === id)!;
const HOUR = 3600 * 1000;
type Msg = { role: string; content: string };

function tmpDb(): { db: DB; done: () => void } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'opc-digest-'));
  const db = openDb(path.join(dir, 't.db'));
  syncSources(db);
  return { db, done: () => (db.close(), fs.rmSync(dir, { recursive: true, force: true })) };
}

function add(
  db: DB,
  n: number,
  topic: string,
  o: { importance?: number; analyzedAt?: number; publishedAt?: number; source?: string; relevance?: number | null; relevanceZh?: string } = {},
): number {
  const now = Date.now();
  return Number(
    db
      .prepare(
        `INSERT INTO items(source_id, url, title, norm_title, published_at, fetched_at, topics, title_zh, summary_zh, analyzed_at, importance, relevance, relevance_zh)
         VALUES (?, ?, ?, '', ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        o.source ?? 'openai',
        `https://a.com/${topic}/${n}`,
        `T${n}`,
        o.publishedAt ?? now - n * 1000,
        now,
        JSON.stringify([topic]),
        `标题${n}`,
        `摘要${n}`,
        o.analyzedAt ?? now,
        o.importance ?? 3,
        o.relevance ?? null,
        o.relevanceZh ?? null,
      ).lastInsertRowid,
  );
}

function fakeLlm(seen: Msg[][], out = '## 本期小结\n- 进展 [1] https://evil.example/x\n## 趋势分析\n- 方向 [2]', enabled = true): Llm {
  return { enabled, chat: async (m: Msg[]) => (seen.push(m), out) } as unknown as Llm;
}

/** 切到该身份（同时启用它的信息源）并取它的口径 */
const lensOf = (db: DB, profile: string) => (applyProfile(db, profile), lensFor(db, topics));

test('generateDigest：只用该主题、启用源、重要度 ≥2 的条目；去掉链接；按身份保存并可读回', async () => {
  const { db, done } = tmpDb();
  for (let i = 1; i <= 3; i++) add(db, i, 'llm');
  add(db, 4, 'hardware');
  add(db, 5, 'llm', { importance: 1 });
  add(db, 6, 'llm', { source: 'deepmind' });
  const l = lensOf(db, 'tech');
  db.prepare("UPDATE sources SET enabled = 0 WHERE id = 'deepmind'").run();
  const seen: Msg[][] = [];
  const d = await generateDigest(db, fakeLlm(seen), byId('llm'), l, 'tech');
  assert.equal(d.items.length, 3);
  const prompt = seen[0][1].content;
  assert.match(prompt, /「大模型」主题近 7 天/);
  assert.doesNotMatch(prompt, /T4|标题4|标题5|标题6/);
  assert.match(prompt, /\[1\] \(OpenAI News｜重要度3｜\d\d-\d\d\) 标题\d：摘要\d/);
  assert.doesNotMatch(d.content, /https?:/);
  assert.match(d.content, /## 本期小结/);
  assert.deepEqual(getDigest(db, 'tech', 'llm')?.items.map((x) => [x.n, x.title, x.url]), d.items.map((x) => [x.n, x.title, x.url]));
  assert.equal(getDigest(db, 'product', 'llm'), null, '别的身份没有这份小结');
  done();
});

test('generateDigest：条目不足不调模型；重新生成覆盖旧的；口吻随身份', async () => {
  const { db, done } = tmpDb();
  add(db, 1, 'product', { source: 'lenny' });
  add(db, 2, 'product', { source: 'lenny' });
  const seen: Msg[][] = [];
  await assert.rejects(() => generateDigest(db, fakeLlm(seen), byId('product'), lensOf(db, 'product'), 'product'), DigestError);
  assert.equal(seen.length, 0);
  add(db, 3, 'product', { source: 'lenny' });
  await generateDigest(db, fakeLlm(seen, '## 本期小结\n- 旧 [1]'), byId('product'), lensOf(db, 'product'), 'product', 1000);
  assert.match(seen[0][0].content, /产品与设计情报分析师/);
  assert.match(seen[0][1].content, /对产品决策、用户体验和竞品格局的启示/);
  await generateDigest(db, fakeLlm(seen, '## 本期小结\n- 新 [1]'), byId('product'), lensOf(db, 'product'), 'product', 2000);
  const g = getDigest(db, 'product', 'product')!;
  assert.deepEqual([g.content, g.created_at], ['## 本期小结\n- 新 [1]', 2000]);
  assert.equal(db.prepare('SELECT count(*) AS n FROM topic_digests').get()!.n, 1);
  done();
});

test('generateDigest：传了读者所在地时带进提示词，只用于判断关联；没传时提示词不变', async () => {
  const { db, done } = tmpDb();
  for (let i = 1; i <= 3; i++) add(db, i, 'llm');
  const l = lensOf(db, 'tech');
  const seen: Msg[][] = [];
  await generateDigest(db, fakeLlm(seen), byId('llm'), l, 'tech', 1000);
  const place = '<user_info>\n读者所在城市：杭州。\n</user_info>';
  await generateDigest(db, fakeLlm(seen), byId('llm'), l, 'tech', 1000, place);
  const [plain, withPlace] = [seen[0][1].content, seen[1][1].content];
  assert.doesNotMatch(plain, /user_info|所在地/);
  assert.ok(withPlace.includes(place));
  assert.match(withPlace, /只用于判断与读者的关联/);
  assert.equal(withPlace.replace(/\n下面是读者所在地[\s\S]*<\/user_info>\n/, ''), plain, '除所在地一段外与不带时逐字相同');
  done();
});

test('generateDigest：身份主题的趋势分析按各身份自己的分析思路写；通用维度不用身份思路', async () => {
  const { db, done } = tmpDb();
  for (let i = 1; i <= 3; i++) add(db, i, 'llm');
  for (let i = 1; i <= 3; i++) add(db, i, 'product', { source: 'lenny' });
  for (let i = 1; i <= 3; i++) add(db, i, 'gen-macro', { source: 'stats-sjjd' });
  const seen: Msg[][] = [];
  const tech = lensOf(db, 'tech');
  await generateDigest(db, fakeLlm(seen), byId('llm'), tech, 'tech');
  const product = lensOf(db, 'product');
  await generateDigest(db, fakeLlm(seen), byId('product'), product, 'product');
  await generateDigest(db, fakeLlm(seen), byId('gen-macro'), product, 'product');
  const [t, p, g] = seen.map((m) => m[1].content);
  assert.ok(tech.frame && product.frame && tech.frame !== product.frame);
  assert.ok(t.includes(`分析思路：${tech.frame}`) && !t.includes(product.frame!));
  assert.ok(p.includes(`分析思路：${product.frame}`));
  assert.ok(!g.includes(product.frame!), '通用维度用自己的 digestFrame');
  done();
});

test('generateDigest：传了读者的分析方法时附在条目前；没传时提示词不变', async () => {
  const { db, done } = tmpDb();
  for (let i = 1; i <= 3; i++) add(db, i, 'gen-macro', { source: 'stats-sjjd' });
  const l = lensOf(db, 'finance');
  const seen: Msg[][] = [];
  await generateDigest(db, fakeLlm(seen), byId('gen-macro'), l, 'finance', 1000);
  const skills = '下面是读者自己配置的分析方法\n<user_skill name="美林时钟">\n看增长和通胀\n</user_skill>';
  await generateDigest(db, fakeLlm(seen), byId('gen-macro'), l, 'finance', 1000, '', skills);
  const [plain, withSkills] = [seen[0][1].content, seen[1][1].content];
  assert.doesNotMatch(plain, /user_skill/);
  assert.ok(withSkills.indexOf(skills) > 0 && withSkills.indexOf(skills) < withSkills.lastIndexOf('<items>'));
  assert.equal(withSkills.replace(`\n${skills}\n`, ''), plain, '除方法一段外与不带时逐字相同');
  done();
});

test('refreshDigests：按主题取各自的分析方法', async () => {
  const { db, done } = tmpDb();
  for (let i = 1; i <= 3; i++) add(db, i, 'gen-macro', { source: 'stats-sjjd' });
  for (let i = 1; i <= 3; i++) add(db, i, 'gen-stock', { source: 'sfc-press' });
  const seen: Msg[][] = [];
  const asked: string[] = [];
  const skills = (t: string) => (asked.push(t), t === 'gen-macro' ? '<user_skill name="m">\n宏观方法\n</user_skill>' : '');
  await refreshDigests(db, fakeLlm(seen), lensOf(db, 'finance'), 'finance', { skills });
  assert.ok(asked.includes('gen-macro') && asked.includes('gen-stock'));
  const prompts = seen.map((m) => m[1].content);
  assert.equal(prompts.filter((p) => p.includes('宏观方法')).length, 1);
  assert.ok(prompts.find((p) => p.includes('宏观方法'))!.includes('「宏观经济」'));
  done();
});

test('generateDigest：通用维度按「发生了什么→历史对照→政策信号→走向」写大白话，带分析思路，不随身份变口吻', async () => {
  const { db, done } = tmpDb();
  for (let i = 1; i <= 3; i++) add(db, i, 'gen-property', { source: i === 1 ? 'stats-release' : 'yicai-property' });
  for (let i = 1; i <= 3; i++) add(db, i, 'llm');
  const calls: { m: Msg[]; o: { maxTokens?: number } }[] = [];
  const llm = { enabled: true, chat: async (m: Msg[], o: { maxTokens?: number }) => (calls.push({ m, o }), '## 这周发生了什么\n- 房价还在跌 [1]') } as unknown as Llm;
  const place = '<user_info>\n读者所在城市：杭州。\n</user_info>';
  await generateDigest(db, llm, byId('gen-property'), lensOf(db, 'finance'), 'finance', Date.now(), place);
  const [sys, user] = [calls[0].m[0].content, calls[0].m[1].content];
  assert.match(sys, /楼市分析师，擅长把专业判断讲成大白话/);
  assert.match(sys, /历史对照只用广为人知的公开史实，不编造数字/);
  assert.doesNotMatch(sys + user, /金融|情报分析师/, '不用身份口吻');
  for (const h of ['## 这周发生了什么', '## 放到历史里看', '## 政策在释放什么信号', '## 接下来可能怎么走']) assert.ok(user.includes(`「${h}」`), h);
  assert.match(user, /说大白话/);
  assert.match(user, /「如果……就……」/);
  assert.match(user, /「看错的信号：……」/, '每条推演写明什么情况说明判断错了');
  assert.match(user, /不给买房卖房、买卖股票的建议/);
  assert.match(user, /分析思路：按看楼市常用的五个方面推演：供需/);
  assert.match(user, /\[1\] \(国家统计局·数据发布｜重要度3｜/);
  assert.ok(user.includes(place));
  assert.equal(calls[0].o.maxTokens, 2200);
  await generateDigest(db, llm, byId('llm'), lensOf(db, 'tech'), 'tech');
  const other = calls.at(-1)!;
  assert.match(other.m[1].content, /「## 本期小结」3-5 条[\s\S]*「## 趋势分析」/, '身份主题保持原结构');
  assert.doesNotMatch(other.m[1].content, /大白话|看错的信号|按看楼市常用的五个方面/, '身份主题不用通用维度的写法与思路');
  assert.equal(other.o.maxTokens, 1500);
  done();
});

test('topics.json：五个通用主题都有小结用的分析思路', () => {
  for (const id of ['gen-cn-policy', 'gen-us-policy', 'gen-macro', 'gen-property', 'gen-stock']) assert.ok((byId(id).digestFrame ?? '').length >= 40, id);
  assert.ok(!topics.some((t) => t.digestFrame && !(t.profiles ?? []).includes('*')), '只有通用主题用 digestFrame');
});

test('topics.json：分析思路覆盖措辞对比、领先指标、预期差，且不点名人物', () => {
  const policy = byId('gen-cn-policy').digestFrame ?? '';
  assert.match(policy, /措辞/);
  assert.match(policy, /条目里引用了原文/, '措辞对比只基于条目原文，不凭记忆补');
  assert.match(policy, /配套细则/);
  const property = byId('gen-property').digestFrame ?? '';
  for (const k of ['领先', '挂牌量', '租售比', '居民中长期贷款', '长期看人口']) assert.ok(property.includes(k), k);
  const macro = byId('gen-macro').digestFrame ?? '';
  for (const k of ['增长', '通胀', '领先指标', '预期', '中国和美国分开']) assert.ok(macro.includes(k), k);
  const stock = byId('gen-stock').digestFrame ?? '';
  for (const k of ['预期差', '周期', '先想']) assert.ok(stock.includes(k), k);
  const all = topics.map((t) => t.digestFrame ?? '').join('');
  assert.doesNotMatch(all, /巴菲特|芒格|达利欧|任泽平|高善文|马克斯|口吻/, '只写分析思路，不模仿具体人物');
});

test('refreshDigests：把读者所在地传给每个主题小结', async () => {
  const { db, done } = tmpDb();
  for (let i = 1; i <= 3; i++) add(db, i, 'llm');
  for (let i = 1; i <= 3; i++) add(db, i, 'agent');
  const seen: Msg[][] = [];
  assert.equal(await refreshDigests(db, fakeLlm(seen), lensOf(db, 'tech'), 'tech', { place: '<user_info>\n读者所在城市：杭州。\n</user_info>' }), 2);
  assert.ok(seen.every((m) => m[1].content.includes('读者所在城市：杭州')));
  done();
});

test('refreshDigests：补缺、6 小时内不重做、有新条目且超过间隔才重做、force 全部重做；条目不足的主题跳过', async () => {
  const { db, done } = tmpDb();
  const T0 = Date.now() + 60_000; // 晚于下面插入的条目
  for (let i = 1; i <= 3; i++) add(db, i, 'llm');
  for (let i = 1; i <= 3; i++) add(db, i, 'agent');
  add(db, 1, 'hardware');
  const l = lensOf(db, 'tech');
  const seen: Msg[][] = [];
  assert.equal(await refreshDigests(db, fakeLlm(seen), l, 'tech', { now: T0 }), 2);
  assert.equal(seen.length, 2, '只为有 3 条以上的主题调用模型');
  assert.ok(getDigest(db, 'tech', 'llm') && getDigest(db, 'tech', 'agent'));
  assert.equal(getDigest(db, 'tech', 'hardware'), null);

  assert.equal(await refreshDigests(db, fakeLlm(seen), l, 'tech', { now: T0 + HOUR }), 0, '没有变化不重做');
  add(db, 9, 'llm', { analyzedAt: T0 + HOUR });
  assert.equal(await refreshDigests(db, fakeLlm(seen), l, 'tech', { now: T0 + 2 * HOUR }), 0, '有新条目但没到 6 小时');
  assert.equal(await refreshDigests(db, fakeLlm(seen), l, 'tech', { now: T0 + DIGEST_LIMITS.minIntervalMs + HOUR }), 1, '只重做有新条目的主题');
  assert.equal(seen.length, 3);
  assert.equal(await refreshDigests(db, fakeLlm(seen), l, 'tech', { now: T0 + 8 * HOUR, force: true }), 2);
  assert.equal(await refreshDigests(db, fakeLlm([], '', false), l, 'tech', { force: true }), 0, '没配置模型不做');
  done();
});

test('refreshDigests：一个主题失败不影响其它主题，并记日志', async () => {
  const { db, done } = tmpDb();
  for (let i = 1; i <= 3; i++) add(db, i, 'llm');
  for (let i = 1; i <= 3; i++) add(db, i, 'agent');
  const logs: string[] = [];
  let n = 0;
  const llm = { enabled: true, chat: async () => (n++ === 0 ? Promise.reject(new Error('boom')) : '## 本期小结\n- x [1]') } as unknown as Llm;
  assert.equal(await refreshDigests(db, llm, lensOf(db, 'tech'), 'tech', { log: (s) => logs.push(s) }), 1);
  assert.equal(logs.length, 1);
  assert.match(logs[0], /主题小结失败.*boom/);
  done();
});

test('generateFocusDigest：只用关注方向里相关的（或重要度高的）条目；带用户背景；按身份保存', async () => {
  const { db, done } = tmpDb();
  add(db, 1, 'llm', { relevance: 3, relevanceZh: '和你的合同审查工具直接相关', importance: 4 });
  add(db, 2, 'agent', { relevance: 2, relevanceZh: '可复用的做法', importance: 3 });
  add(db, 3, 'hardware', { importance: 5 });
  add(db, 4, 'llm', { relevance: 0, importance: 3 });
  add(db, 5, 'llm', { relevance: 1, importance: 3 });
  add(db, 6, 'pm-method', { relevance: 3, importance: 5 });
  const l = lensOf(db, 'tech');
  const seen: Msg[][] = [];
  const d = await generateFocusDigest(db, fakeLlm(seen), l, 'tech', ['llm', 'agent', 'hardware'], '## 关于用户\n- 在做律所合同审查工具');
  assert.deepEqual(d.items.map((x) => x.id).sort((a, b) => a - b), [1, 2, 3].map((n) => (db.prepare('SELECT id FROM items WHERE title = ?').get(`T${n}`) as { id: number }).id), '相关的在前，不够时补重要度 ≥4 的');
  const prompt = seen[0][1].content;
  assert.match(prompt, /「大模型、Agent、AI 硬件」这些关注方向/);
  assert.match(prompt, /与你相关：和你的合同审查工具直接相关/);
  assert.match(prompt, /## 与你的关系/);
  assert.match(prompt, /## 建议/);
  assert.match(prompt, /在做律所合同审查工具/, '用户背景要进提示词');
  assert.match(prompt, /只用于判断关联/);
  assert.doesNotMatch(prompt, /T4|标题4|T5|标题5|T6|标题6/, '不相关或不属于关注方向的条目不进提示词');
  assert.doesNotMatch(d.content, /https?:/);
  assert.equal(getDigest(db, 'tech', FOCUS_DIGEST)?.content, d.content);
  assert.equal(getDigest(db, 'product', FOCUS_DIGEST), null, '别的身份没有这份小结');
  done();
});

test('generateFocusDigest：没有关注方向或没有条目时不调模型', async () => {
  const { db, done } = tmpDb();
  const seen: Msg[][] = [];
  await assert.rejects(() => generateFocusDigest(db, fakeLlm(seen), lensOf(db, 'tech'), 'tech', []), DigestError);
  await assert.rejects(() => generateFocusDigest(db, fakeLlm(seen), lensOf(db, 'tech'), 'tech', ['llm']), DigestError);
  assert.equal(seen.length, 0);
  done();
});

test('refreshDigests：有我的关注时补上这张小结，6 小时内不重做，有新相关条目才重做；没有关注时不生成', async () => {
  const { db, done } = tmpDb();
  const T0 = Date.now() + 60_000;
  add(db, 1, 'llm', { relevance: 3, importance: 4, analyzedAt: T0 - 1000 });
  const l = lensOf(db, 'tech');
  const seen: Msg[][] = [];
  assert.equal(await refreshDigests(db, fakeLlm(seen), l, 'tech', { now: T0, focus: ['llm'], context: '背景' }), 1);
  assert.match(seen[0][1].content, /背景/);
  assert.ok(getDigest(db, 'tech', FOCUS_DIGEST));
  assert.equal(await refreshDigests(db, fakeLlm(seen), l, 'tech', { now: T0 + HOUR, focus: ['llm'] }), 0, '没有变化不重做');
  add(db, 2, 'llm', { relevance: 2, importance: 3, analyzedAt: T0 + 2 * HOUR });
  assert.equal(await refreshDigests(db, fakeLlm(seen), l, 'tech', { now: T0 + 2 * HOUR, focus: ['llm'] }), 0, '有新条目但没到 6 小时');
  assert.equal(await refreshDigests(db, fakeLlm(seen), l, 'tech', { now: T0 + DIGEST_LIMITS.minIntervalMs + HOUR, focus: ['llm'] }), 1, '到点且有关注相关更新');
  assert.equal(await refreshDigests(db, fakeLlm(seen), l, 'tech', { now: T0 + 8 * HOUR }), 0, '没有关注时不生成');
  done();
});
