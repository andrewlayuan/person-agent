// 主题小结：动态页每个主题标签下的「近期要点 + 趋势分析」。
// 「我的关注」另有一张个人化的小结：近期相关更新、与正在做的项目的关系、下一步建议。
// 按职业身份分别保存最新一份（同一主题在不同身份下口径不同）；采集完成后在后台更新，也可以在页面上手动更新。
import type { DB } from '../../packages/core/db.ts';
import type { Llm } from '../../packages/core/llm.ts';
import { SAFETY, sp } from './analyze.ts';
import { isGeneral } from './profile-id.ts';
import type { Lens, Topic } from './text.ts';

export const DIGEST_LIMITS = {
  /** 小结覆盖最近几天的资讯 */
  windowDays: 7,
  /** 少于这个条数不生成（数据太少，趋势说不出什么） */
  minItems: 3,
  maxItems: 30,
  /** 自动更新的最短间隔；手动更新不受限 */
  minIntervalMs: 6 * 3600 * 1000,
  /** 一轮采集后最多并行生成几个主题 */
  concurrency: 3,
};

/** 「我的关注」这张个人化小结在 topic_digests 里的 topic 值（不与 topics.json 的 id 冲突） */
export const FOCUS_DIGEST = 'focus';
export const FOCUS_LABEL = '我的关注';

export interface DigestView {
  topic: string;
  content: string;
  items: { n: number; id: number; title: string; url: string; source: string }[];
  created_at: number;
  days: number;
}

export class DigestError extends Error {}

type Row = { id: number; url: string; title: string; summary_zh: string | null; importance: number; published_at: number; source: string };
type FocusRow = Row & { relevance: number | null; relevance_zh: string | null };

function topicRows(db: DB, topic: string, now: number): Row[] {
  return db
    .prepare(
      `SELECT i.id, i.url, coalesce(i.title_zh, i.title) AS title, i.summary_zh, i.importance, i.published_at, s.name AS source
       FROM items i JOIN sources s ON s.id = i.source_id
       WHERE i.published_at >= ? AND i.dup_of IS NULL AND i.analyzed_at IS NOT NULL AND i.importance >= 2 AND s.enabled = 1
         AND EXISTS (SELECT 1 FROM json_each(i.topics) WHERE value = ?)
       ORDER BY i.importance DESC, i.published_at DESC LIMIT ?`,
    )
    .all(now - DIGEST_LIMITS.windowDays * 24 * 3600 * 1000, topic, DIGEST_LIMITS.maxItems) as unknown as Row[];
}

/**
 * 「我的关注」用的条目：先取关注方向里与该用户相关度 ≥2 的（分析时已判定与项目/关注相关），
 * 不够 3 条时放宽为关注方向里重要度 ≥4 的。两者都只算启用源、近 7 天、已分析、未归并重复。
 */
function focusRows(db: DB, focus: string[], now: number): FocusRow[] {
  if (!focus.length) return [];
  const marks = focus.map(() => '?').join(',');
  const base = `SELECT i.id, i.url, coalesce(i.title_zh, i.title) AS title, i.summary_zh, i.importance, i.published_at, s.name AS source,
       i.relevance, i.relevance_zh
    FROM items i JOIN sources s ON s.id = i.source_id
    WHERE i.published_at >= ? AND i.dup_of IS NULL AND i.analyzed_at IS NOT NULL AND i.importance >= 2 AND s.enabled = 1
      AND EXISTS (SELECT 1 FROM json_each(i.topics) WHERE value IN (${marks}))`;
  const from = now - DIGEST_LIMITS.windowDays * 24 * 3600 * 1000;
  const order = 'ORDER BY i.importance DESC, i.published_at DESC LIMIT ?';
  const hot = db.prepare(`${base} AND i.relevance >= 2 ${order}`).all(from, ...focus, DIGEST_LIMITS.maxItems) as unknown as FocusRow[];
  if (hot.length >= DIGEST_LIMITS.minItems) return hot;
  // 相关条目不够：再补上关注方向里重要度高的，相关的排前面
  const extra = db.prepare(`${base} AND i.importance >= 4 ${order}`).all(from, ...focus, DIGEST_LIMITS.maxItems) as unknown as FocusRow[];
  const seen = new Set(hot.map((r) => r.id));
  return [...hot, ...extra.filter((r) => !seen.has(r.id))].slice(0, DIGEST_LIMITS.maxItems);
}


const mmdd = (t: number): string => {
  const d = new Date(t);
  return `${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

/**
 * 通用维度（政策、楼市、财经股票）的小结写给普通读者：大白话，按「这周发生了什么 → 放到历史里看 → 政策信号 → 接下来可能怎么走」四节，
 * 推演用主题的 digestFrame（专业人士常用的分析思路），每条推演附「看错的信号」（可证伪条件），读者据此判断推演是否还成立。
 * 不随职业身份变口吻：这些维度所有身份共用，读者未必懂行。
 */
function generalPrompt(topic: Topic): { system: string; task: string } {
  return {
    system: `你是严谨的中文${topic.label}分析师，擅长把专业判断讲成大白话。当下发生的事只使用给出的条目；历史对照只用广为人知的公开史实，不编造数字；不写链接。`,
    task: `下面是「${topic.label}」主题近 ${DIGEST_LIMITS.windowDays} 天的资讯${topic.hint ? `（${topic.hint}）` : ''}。请写给不懂行的普通读者看：
- 说大白话：像给朋友解释一样，句子短，少用术语；非用不可的术语，后面用括号加一句白话解释，例如「去化周期（按现在的卖法，多久能把房子卖完）」。
- 把历史、当下和政策走向连起来讲，分四节：
1. 「## 这周发生了什么」3-5 条：最重要的事，每条一两句话，句末用 [编号] 标注来源（可多个，如 [2][5]）。
2. 「## 放到历史里看」1-3 条：拿过去类似的阶段或政策作对照，说明这次一样在哪、不一样在哪，并标出对应的 [编号]。只用广为人知的历史事件和年份，不写条目里没有的具体数字；找不到可靠的对照就写「暂无合适的历史对照」。
3. 「## 政策在释放什么信号」1-3 条：政策是在放松、收紧、托底还是观望，依据哪些条目 [编号]；没有和政策有关的条目就写「本期没有明显的政策信号」。
4. 「## 接下来可能怎么走」2-3 条：按下面的分析思路推演，用「如果……就……」的说法，并点出接下来要盯住的信号。每条推演末尾接一句「看错的信号：……」，写明出现什么情况就说明这条判断不成立，要具体到能观察到的事件或数据变化，不写「情况变化」这类空话。每条都要有条目依据并标 [编号]；证据不足时写明「信号较弱」；不预测具体数字或日期，不给买房卖房、买卖股票的建议。
${topic.digestFrame ? `分析思路：${topic.digestFrame}。\n` : ''}`,
  };
}

/**
 * 生成并保存某个主题的小结；条目不足时抛 DigestError，不调用模型。
 * place 是读者所在地（`<user_info>` 块，只有城市与时区），只用于点明与读者所在地直接相关的内容；为空时提示词不变。
 * skills 是读者配置的分析方法（user-skills.ts 的 skillsBlock），放在条目前面；为空时提示词不变。
 */
export async function generateDigest(db: DB, llm: Llm, topic: Topic, lens: Lens, profile: string, now = Date.now(), place = '', skills = ''): Promise<DigestView> {
  const rows = topicRows(db, topic.id, now);
  if (rows.length < DIGEST_LIMITS.minItems) {
    throw new DigestError(`「${topic.label}」近 ${DIGEST_LIMITS.windowDays} 天已分析的条目不足 ${DIGEST_LIMITS.minItems} 条，暂时无法总结`);
  }
  const list = rows.map((r, i) => `[${i + 1}] (${r.source}｜重要度${r.importance}｜${mmdd(r.published_at)}) ${r.title}：${r.summary_zh ?? ''}`).join('\n');
  const general = isGeneral(topic) ? generalPrompt(topic) : null;
  const system = general?.system ?? `你是严谨的中文${sp(lens.role)}${lens.role}情报分析师，只使用给出的条目，不引入外部事实，不写链接。`;
  const task =
    general?.task ??
    `下面是「${topic.label}」主题近 ${DIGEST_LIMITS.windowDays} 天的资讯${topic.hint ? `（${topic.hint}）` : ''}。请面向${sp(lens.role)}${lens.role}读者写这个主题的小结与趋势：
1. 「## 本期小结」3-5 条，概括最重要的进展，每条一句话，句末用 [编号] 标注来源（可多个，如 [2][5]）。
2. 「## 趋势分析」2-4 条：指出正在形成的方向、反复出现的信号或分歧，并说明${lens.angle}。每条都要有条目依据并标 [编号]；证据不足时写明「信号较弱」，不要预测具体数字或日期。
${lens.frame ? `分析思路：${lens.frame}。\n` : ''}`;
  const content = await llm.chat(
    [
      { role: 'system', content: system },
      {
        role: 'user',
        content: `${SAFETY.replace('<item>', '<items>')}

${task}${topic.digestHint ? `补充要求：${topic.digestHint}。\n` : ''}使用纯文本：节标题以「## 」开头，条目以「- 」开头。不要输出任何 URL。
${place ? `\n下面是读者所在地，只用于判断与读者的关联：与读者所在城市、省份或国家直接相关的条目，在对应那一条里点明；不要当作资讯来源，也不要为此增加条目。\n${place}\n` : ''}${skills ? `\n${skills}\n` : ''}
<items>
${list}
</items>`,
      },
    ],
    { maxTokens: general ? 2200 : 1500, temperature: 0.4 },
  );
  const clean = content.replace(/https?:\/\/\S+/g, '').trim();
  if (!clean) throw new DigestError('模型没有返回内容');
  const items = rows.map((r, i) => ({ n: i + 1, id: r.id, title: r.title, url: r.url, source: r.source }));
  db.prepare(
    `INSERT INTO topic_digests(profile, topic, content, item_ids, created_at) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(profile, topic) DO UPDATE SET content = excluded.content, item_ids = excluded.item_ids, created_at = excluded.created_at`,
  ).run(profile, topic.id, clean, JSON.stringify(items.map((x) => x.id)), now);
  return { topic: topic.id, content: clean, items, created_at: now, days: DIGEST_LIMITS.windowDays };
}

/**
 * 「我的关注」小结：近期与你关注方向相关的更新、对这些更新与你正在做的产品/项目的关系的判断、以及下一步建议。
 * focus 是关注的主题 id；ctx 是用户背景（画像、关注与决定相关的记忆），只用于判断关联，不当成资讯来源。
 */
export async function generateFocusDigest(
  db: DB,
  llm: Llm,
  lens: Lens,
  profile: string,
  focus: string[],
  ctx = '',
  now = Date.now(),
): Promise<DigestView> {
  const rows = focusRows(db, focus, now);
  if (!rows.length) throw new DigestError(`近 ${DIGEST_LIMITS.windowDays} 天你的关注方向里没有已分析的条目，暂时无法总结`);
  const labels = new Map(lens.topics.map((t) => [t.id, t.label]));
  const scope = focus.map((id) => labels.get(id) ?? id).join('、');
  const list = rows
    .map((r, i) => `[${i + 1}] (${r.source}｜重要度${r.importance}｜${r.relevance_zh && (r.relevance ?? 0) >= 2 ? `与你相关：${r.relevance_zh}｜` : ''}${mmdd(r.published_at)}) ${r.title}：${r.summary_zh ?? ''}`)
    .join('\n');
  const content = await llm.chat(
    [
      { role: 'system', content: `你是严谨的中文${sp(lens.role)}${lens.role}情报助理，只使用给出的条目和读者背景，不引入外部事实，不写链接。` },
      {
        role: 'user',
        content: `${SAFETY.replace('<item>', '<items>')}

下面是「${scope}」这些关注方向近 ${DIGEST_LIMITS.windowDays} 天与你较相关的资讯。请面向${sp(lens.role)}${lens.role}读者写一份个人小结：
1. 「## 近期更新」3-5 条，每条一句话，句末用 [编号] 标注来源（可多个，如 [2][5]）。
2. 「## 与你的关系」2-4 条：说明这些更新对读者正在做的产品 / 项目意味着什么，并点出${lens.angle}。背景里没有相关项目时，只说明对所处方向的影响，不要编造项目细节；确实看不出关联就写「关联较弱」。
3. 「## 建议」2-3 条：具体可执行的下一步（去验证什么、跟进什么、避开什么），每条都要有条目依据并标 [编号]；证据不足时写明「信号较弱」，不要预测具体数字或日期。
使用纯文本：节标题以「## 」开头，条目以「- 」开头。不要输出任何 URL。
${ctx ? `\n下面是读者的背景（画像、关注与决定），只用于判断关联，不要当作资讯来源：\n${ctx}\n` : ''}
<items>
${list}
</items>`,
      },
    ],
    { maxTokens: 1800, temperature: 0.4 },
  );
  const clean = content.replace(/https?:\/\/\S+/g, '').trim();
  if (!clean) throw new DigestError('模型没有返回内容');
  const items = rows.map((r, i) => ({ n: i + 1, id: r.id, title: r.title, url: r.url, source: r.source }));
  db.prepare(
    `INSERT INTO topic_digests(profile, topic, content, item_ids, created_at) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(profile, topic) DO UPDATE SET content = excluded.content, item_ids = excluded.item_ids, created_at = excluded.created_at`,
  ).run(profile, FOCUS_DIGEST, clean, JSON.stringify(items.map((x) => x.id)), now);
  return { topic: FOCUS_DIGEST, content: clean, items, created_at: now, days: DIGEST_LIMITS.windowDays };
}

export function getDigest(db: DB, profile: string, topic: string): DigestView | null {
  const r = db.prepare('SELECT content, item_ids, created_at FROM topic_digests WHERE profile = ? AND topic = ?').get(profile, topic) as
    | { content: string; item_ids: string; created_at: number }
    | undefined;
  if (!r) return null;
  const get = db.prepare('SELECT coalesce(i.title_zh, i.title) AS title, i.url, s.name AS source FROM items i JOIN sources s ON s.id = i.source_id WHERE i.id = ?');
  const items = (JSON.parse(r.item_ids) as number[]).map((id, i) => {
    const x = get.get(id) as { title: string; url: string; source: string } | undefined;
    return { n: i + 1, id, title: x?.title ?? '(已删除)', url: x?.url ?? '', source: x?.source ?? '' };
  });
  return { topic, content: r.content, items, created_at: r.created_at, days: DIGEST_LIMITS.windowDays };
}

/** 该主题自上次小结以来是否有新分析的条目 */
function hasNewItems(db: DB, topic: string, since: number, now: number): boolean {
  const r = db
    .prepare(
      `SELECT 1 FROM items i JOIN sources s ON s.id = i.source_id
       WHERE i.analyzed_at > ? AND i.published_at >= ? AND i.dup_of IS NULL AND i.importance >= 2 AND s.enabled = 1
         AND EXISTS (SELECT 1 FROM json_each(i.topics) WHERE value = ?) LIMIT 1`,
    )
    .get(since, now - DIGEST_LIMITS.windowDays * 24 * 3600 * 1000, topic);
  return !!r;
}

/** 「我的关注」自上次小结以来是否有新的相关条目（相关或重要度高的） */
function hasNewFocusItems(db: DB, focus: string[], since: number, now: number): boolean {
  if (!focus.length) return false;
  const marks = focus.map(() => '?').join(',');
  const r = db
    .prepare(
      `SELECT 1 FROM items i JOIN sources s ON s.id = i.source_id
       WHERE i.analyzed_at > ? AND i.published_at >= ? AND i.dup_of IS NULL AND i.importance >= 2 AND s.enabled = 1
         AND (i.relevance >= 2 OR i.importance >= 4)
         AND EXISTS (SELECT 1 FROM json_each(i.topics) WHERE value IN (${marks})) LIMIT 1`,
    )
    .get(since, now - DIGEST_LIMITS.windowDays * 24 * 3600 * 1000, ...focus);
  return !!r;
}

/**
 * 更新当前身份各主题的小结：没有小结的补上；已有的在「距上次超过 6 小时且有新条目」时重做；force 则全部重做。
 * 传了 focus（关注的主题）时顺带更新「我的关注」那张个人小结，ctx 是拼好的用户背景；place 是读者所在地，带进各主题小结；
 * skills 按主题 id 返回读者配置的分析方法段落。
 * 单个主题失败只记日志，不影响其它主题。返回成功更新的条目数（主题 + 我的关注）。
 */
export async function refreshDigests(
  db: DB,
  llm: Llm,
  lens: Lens,
  profile: string,
  opts: { force?: boolean; now?: number; log?: (s: string) => void; focus?: string[]; context?: string; place?: string; skills?: (topicId: string) => string } = {},
): Promise<number> {
  if (!llm.enabled) return 0;
  const now = opts.now ?? Date.now();
  const log = opts.log ?? (() => {});
  const todo = lens.topics.filter((t) => {
    if (opts.force) return true;
    const cur = getDigestMeta(db, profile, t.id);
    if (!cur) return true;
    return now - cur >= DIGEST_LIMITS.minIntervalMs && hasNewItems(db, t.id, cur, now);
  });
  let done = 0;
  let cursor = 0;
  await Promise.all(
    Array.from({ length: Math.min(DIGEST_LIMITS.concurrency, todo.length) }, async () => {
      while (cursor < todo.length) {
        const t = todo[cursor++];
        try {
          await generateDigest(db, llm, t, lens, profile, now, opts.place ?? '', opts.skills?.(t.id) ?? '');
          done++;
        } catch (e) {
          if (!(e instanceof DigestError)) log(`  主题小结失败（${t.label}）：${e instanceof Error ? e.message : e}`);
        }
      }
    }),
  );
  const focus = opts.focus ?? [];
  if (focus.length) {
    const cur = getDigestMeta(db, profile, FOCUS_DIGEST);
    const due = opts.force || cur === null || (now - cur >= DIGEST_LIMITS.minIntervalMs && hasNewFocusItems(db, focus, cur, now));
    if (due) {
      try {
        await generateFocusDigest(db, llm, lens, profile, focus, opts.context ?? '', now);
        done++;
      } catch (e) {
        if (!(e instanceof DigestError)) log(`  我的关注小结失败：${e instanceof Error ? e.message : e}`);
      }
    }
  }
  return done;
}

function getDigestMeta(db: DB, profile: string, topic: string): number | null {
  const r = db.prepare('SELECT created_at FROM topic_digests WHERE profile = ? AND topic = ?').get(profile, topic) as { created_at: number } | undefined;
  return r ? r.created_at : null;
}
