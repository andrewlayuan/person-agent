import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { LoginLimiter, createSession, deleteSession, getSession, safeEqualStr, verifyPassword } from '../../packages/core/auth.ts';
import { loadConfig } from '../../packages/core/config.ts';
import { Models } from '../../packages/core/models.ts';
import { openDb } from '../../packages/core/db.ts';
import { allowHost } from '../../packages/core/net.ts';
import { KbFiles } from '../../packs/kb/uploads.ts';
import { KbExpander } from '../../packs/kb/expand.ts';
import { WikiAssets } from '../../packs/wiki/assets.ts';
import { WikiQueue } from '../../packs/wiki/queue.ts';
import { recallWiki } from '../../packs/wiki/recall.ts';
import { MemoryKeeper } from '../../packs/memory/consolidate.ts';
import { SkillKeeper } from '../../packs/memory/crystallize.ts';
import { resolveRefs, skillsFor, touchMemories, userContext } from '../../packs/memory/context.ts';
import { touchSkillsUsed } from '../../packs/memory/skills.ts';
import { paragraphDiff, recordEvent } from '../../packs/memory/events.ts';
import type { EventInput } from '../../packs/memory/events.ts';
import { hasSensitive } from '../../packs/memory/sensitive.ts';
import { UserPrefsError, getUserPrefs, setUserPrefs, userInfoBlock, withUserInfo } from '../../packs/memory/user.ts';
import { analyzeItem, translateItem, translateTitles, untranslatedTitles } from '../../packs/radar/analyze.ts';
import { DigestError, FOCUS_DIGEST, generateDigest, generateFocusDigest, getDigest } from '../../packs/radar/digest.ts';
import { GROUPS, collectOnce, loadSourceDefs } from '../../packs/radar/collect.ts';
import { SourceInputError, parseSourceInput, updateCustomSource } from '../../packs/radar/custom.ts';
import type { SourceInput } from '../../packs/radar/custom.ts';
import { ProfileError, activeProfile, applyProfile, getActiveProfile, lensFor, listProfiles, loadProfiles, topicsOfProfile, withProfileFlag } from '../../packs/radar/profiles.ts';
import { isGeneral } from '../../packs/radar/profile-id.ts';
import { AnalysisSkillError, SKILL_LIMITS, getAnalysisSkills, setAnalysisSkills } from '../../packs/radar/user-skills.ts';
import { digestSkillsResolver, loadProfileSkills } from '../../packs/radar/profile-skills.ts';
import type { Lens, Topic } from '../../packs/radar/text.ts';
import { enrichItem } from '../../packs/radar/enrich.ts';
import { MAX_ADD, MAX_REVIEW_SKILLS, MAX_SELECTED, PmAdvisor, PmError } from '../../packs/pm/advisor.ts';
import { dataCatalog, dataEvidence, webReader } from '../../packs/pm/gather.ts';
import { StyleError, addDecision, decisionsOf, exemplarBlock, listExemplars, markReviewExemplar, reviewExemplar } from '../../packs/pm/style.ts';
import { MemoryError, deleteMemory } from '../../packs/memory/store.ts';
import type { AdvisorEvent } from '../../packs/pm/advisor.ts';
import { AttachmentError, AttachmentStore, LIMITS } from '../../packs/pm/attachments.ts';
import { exportMarkdown, renderPrintHtml } from '../../packs/pm/render.ts';
import { defaultSkillsDir, loadPmSkills } from '../../packs/pm/skills.ts';
import { countMethods, defaultMarketingDir, loadMarketingMethods } from '../../packs/growth/methods.ts';
import { ProtoRunner } from '../../packs/proto/runner.ts';
import { getVersion as getProtoVersion, recover as recoverProtos } from '../../packs/proto/store.ts';
import { getInterests, setInterests } from '../../packs/radar/prefs.ts';
import { kbFeedEnabled, setKbFeed } from '../../packs/radar/feed.ts';
import { PurgeInputError, parsePurgeBody, parseRegenBody, purgeItems } from '../../packs/radar/purge.ts';
import { getItem, listItems, stats } from '../../packs/radar/query.ts';
import { Radar } from '../../packs/radar/service.ts';
import { HttpError, clientIp, contentDisposition, parseCookies, readBodyToFile, readJson, sameOrigin, securityHeaders, sendJson, staticFor } from './http.ts';
import { handleMemoryApi } from './memory-api.ts';
import { handleKbApi } from './kb-api.ts';
import { handleWikiApi } from './wiki-api.ts';
import { handleProtoApi } from './proto-api.ts';
import { handleComplianceApi } from './compliance-api.ts';
import { handleGrowthApi } from './growth-api.ts';
import { handleDataApi } from './data-api.ts';
import { handleWorkspaceApi, scanIfStale } from './workspace-api.ts';
import { workspaceOfReview } from '../../packs/workspace/store.ts';
import { DataMonitor } from '../../packs/data/service.ts';
import { DataInsights } from '../../packs/data/insights.ts';

const cfg = loadConfig({ requireAuth: true });
const db = openDb(cfg.dbPath);
// 多厂商模型：批量任务走 flash，产品评审首版与红队批评走推理模型（OPC_MODEL_*，未配置时回退 flash）
const models = new Models(cfg.models);
// 自动分析与「我的关注」小结的背景：读者所在地（城市、时区）+ 画像与记忆；各主题小结带所在地，
// 以及分析方法：当前身份内置的开源 skill（profiles.json 的 digestSkills）+ 读者自己配置的方法
const radar = new Radar(db, cfg, undefined, {
  analyzeContext: () => withUserInfo(getUserPrefs(db), userContext(db, 'analyze').text),
  digestContext: () => withUserInfo(getUserPrefs(db), userContext(db, 'digest').text),
  placeContext: () => userInfoBlock(getUserPrefs(db)),
  digestSkills: (topicId) => digestSkillsFor(topicId),
  llm: models.flash,
});
const skillKeeper = new SkillKeeper(db, radar.llm, { enabled: cfg.skillsEnabled, dailyCalls: cfg.skillDailyCalls });
const keeper = new MemoryKeeper(db, radar.llm, { after: () => skillKeeper.notify() });
const pmSkillsDir = defaultSkillsDir();
const marketingDir = defaultMarketingDir();
const marketingMethods = loadMarketingMethods(marketingDir);
const profileSkills = loadProfileSkills(loadProfiles(), { pmDir: pmSkillsDir, marketingDir });
const digestSkillsFor = digestSkillsResolver(db, radar.topics, profileSkills);
const files = new AttachmentStore(db, path.join(cfg.dataDir, 'uploads'), radar.llm);
const kbFiles = new KbFiles(db, path.join(cfg.dataDir, 'kb'), radar.llm);
const kbExpander = new KbExpander(db, radar.llm, { enabled: cfg.kbExpand, dailyCalls: cfg.kbExpandDailyCalls, log: (s) => console.log(s) });
const wikiAssets = new WikiAssets(db, path.join(cfg.dataDir, 'wiki-assets'));
const wikiTmp = path.join(cfg.dataDir, 'wiki-export');
const kbTmp = path.join(cfg.dataDir, 'kb-export');
const wikiQueue = new WikiQueue(db, radar.llm, { dailyCalls: cfg.wikiDailyCalls });
// 七要素数据：定时从官方网站取月度/年度指标（数值不经模型）；每轮之后为数据有变化的要素生成各维度的分析总结（每个要素 1 次模型调用，有维度没通过数字核对时再重写 1 次）
const dataInsights = new DataInsights(db, radar.llm);
const dataMonitor = new DataMonitor(db, { after: (year) => dataInsights.refresh(year) });
const pm = new PmAdvisor(
  db,
  radar.llm,
  loadPmSkills(pmSkillsDir),
  undefined,
  {
    context: (_, o) => userContext(db, 'pm', o),
    onEvent: (e) => record({ ...scrubAttachments(e), refType: 'review' }),
    used: (ids) => touchMemories(db, ids),
    kb: async (q) => recallWiki(db, q, (await kbExpander.expand(q)).terms),
    skills: cfg.skillsEnabled ? (q) => skillsFor(db, q) : undefined,
    skillsUsed: (ids, output) => touchSkillsUsed(db, ids, output),
    llmFor: (task) => models.for(task),
    // 证据层：七要素官方数据与用户指定的竞品网页（Agent-Reach 可用时由它读取，否则直接抓取；都先查 robots.txt）
    data: { catalog: () => dataCatalog(db), evidence: (ids) => dataEvidence(db, ids) },
    web: webReader(radar.reach),
    // 写作风格：用户标为范例的 PRD / 评审作为结构与文风参考
    exemplars: (kind, exclude) => exemplarBlock(db, kind, exclude),
  },
  files,
);
const protoRunner = new ProtoRunner(db, radar.llm, {
  prd: (id, n) => {
    const v = pm.version(id, n);
    const r = v && pm.get(id);
    return v && r ? { title: r.input, content: v.content, status: r.status } : null;
  },
  onEvent: (e) => record(e),
});

/** 事件写入前过滤附件摘录中的敏感内容 */
function scrubAttachments(e: AdvisorEvent): AdvisorEvent {
  const list = e.payload.attachments;
  if (!Array.isArray(list)) return e;
  const attachments = list.map((a: { name: string; excerpt: string }) => (hasSensitive(a.excerpt) ? { ...a, excerpt: '' } : a));
  return { ...e, payload: { ...e.payload, attachments } };
}
const limiter = new LoginLimiter();
const isHttps = cfg.publicOrigin.startsWith('https://');
const COOKIE = 'opc_sid';

function cookieHeader(value: string, maxAge: number): string {
  return `${COOKIE}=${value}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${maxAge}${isHttps ? '; Secure' : ''}`;
}

function intParam(v: string | null, min: number, max: number): number | undefined {
  if (v == null || v === '') return undefined;
  const n = Number(v);
  if (!Number.isFinite(n)) return undefined;
  return Math.min(max, Math.max(min, Math.trunc(n)));
}

function idFrom(m: RegExpMatchArray): number {
  const id = Number(m[1]);
  if (!Number.isSafeInteger(id) || id <= 0) throw new HttpError(400, '非法 id');
  return id;
}

/** 把产品顾问的业务错误映射为 HTTP 状态码 */
function pmCall<T>(fn: () => T): T {
  try {
    return fn();
  } catch (e) {
    if (e instanceof PmError || e instanceof AttachmentError || e instanceof StyleError || e instanceof MemoryError) throw new HttpError(e.status, e.message);
    throw e;
  }
}

/** X-File-Name 为 encodeURIComponent 编码的原文件名 */
function uploadName(req: http.IncomingMessage): string {
  const raw = req.headers['x-file-name'];
  if (typeof raw !== 'string' || !raw) throw new HttpError(400, '缺少文件名');
  try {
    return decodeURIComponent(raw);
  } catch {
    throw new HttpError(400, '文件名编码错误');
  }
}

function sendAttachmentFile(req: http.IncomingMessage, res: http.ServerResponse, id: number): void {
  const f = files.file(id);
  let size: number;
  try {
    if (!f) throw new Error('missing');
    size = fs.statSync(f.path).size;
  } catch {
    throw new HttpError(404, '附件不存在');
  }
  const image = f.kind === 'image';
  res.writeHead(200, {
    'content-type': image ? f.mime : 'application/octet-stream',
    'content-disposition': contentDisposition(f.name, image),
    'content-security-policy': "default-src 'none'; sandbox",
    'cache-control': 'private, max-age=3600',
    'content-length': size,
  });
  if (req.method === 'HEAD') {
    res.end();
    return;
  }
  const rs = fs.createReadStream(f.path);
  rs.on('error', (e) => {
    console.error('[pm] 读取附件失败', e);
    res.destroy();
  });
  rs.pipe(res);
}

function versionNo(s: string): number {
  const n = Number(s);
  if (!Number.isSafeInteger(n) || n <= 0) throw new HttpError(404, '版本不存在');
  return n;
}

const digestRunning = new Set<string>();

/** 把信息源校验错误转成 HTTP 错误 */
function sourceInput(body: Record<string, unknown>): SourceInput {
  try {
    return parseSourceInput(body);
  } catch (e) {
    if (e instanceof SourceInputError) throw new HttpError(e.status, e.message);
    throw e;
  }
}

/** 操作成功后记录交互事件；传函数时在 try 内构造。失败只记日志，不影响原操作的响应 */
function record(input: EventInput | (() => EventInput | null)): void {
  try {
    const e = typeof input === 'function' ? input() : input;
    if (e && recordEvent(db, e) !== null) keeper.notify(e.kind);
  } catch (err) {
    console.error('[memory] 记录事件失败', err);
  }
}

/** 手动分析 / 手动生成小结用的背景（同样带上读者所在地）；上下文计算出错时按无上下文继续 */
function safeContext(purpose: 'analyze' | 'digest'): { text: string; memoryIds: number[] } {
  try {
    const c = userContext(db, purpose);
    return { text: withUserInfo(getUserPrefs(db), c.text), memoryIds: c.memoryIds };
  } catch (err) {
    console.error('[memory] 读取用户上下文失败', err);
    return { text: '', memoryIds: [] };
  }
}

function topicLabels(ids: string[]): string[] {
  const label = Object.fromEntries(radar.topics.map((t) => [t.id, t.label]));
  return ids.map((t) => label[t] ?? t);
}

/** 当前身份可选的主题与主题口径；主题栏、「我的关注」、主题小结和分析都按它来 */
function activeTopics(): Topic[] {
  return topicsOfProfile(radar.topics, getActiveProfile(db));
}

function activeLens(): Lens {
  return lensFor(db, radar.topics);
}

/** 动态的范围：own = 身份自己的源（排除通用源）；general = 通用源 + 打了通用主题的条目；其它值不限 */
function scopeFilter(scope: string | null): { excludeSources?: string[]; anyOf?: { sources: string[]; topics: string[] } } {
  if (scope !== 'own' && scope !== 'general') return {};
  const sources = loadSourceDefs().filter(isGeneral).map((d) => d.id);
  if (scope === 'own') return { excludeSources: sources };
  return { anyOf: { sources, topics: activeTopics().filter(isGeneral).map((t) => t.id) } };
}

function itemTitle(it: { title: string; title_zh: string | null }): string {
  return it.title_zh || it.title;
}

async function handleApi(req: http.IncomingMessage, res: http.ServerResponse, url: URL, user: { username: string } | null): Promise<void> {
  const method = req.method ?? 'GET';
  const p = url.pathname;

  if (method !== 'GET' && method !== 'HEAD' && !sameOrigin(req, cfg.publicOrigin)) throw new HttpError(403, '跨站请求被拒绝');

  if (p === '/api/login' && method === 'POST') {
    const ip = clientIp(req, cfg.trustProxy);
    if (!limiter.allowed(ip)) throw new HttpError(429, '尝试次数过多，请 15 分钟后再试');
    const body = await readJson(req, 4096);
    const username = typeof body.username === 'string' ? body.username.slice(0, 100) : '';
    const password = typeof body.password === 'string' ? body.password.slice(0, 1024) : '';
    const userOk = safeEqualStr(username, cfg.adminUser);
    const passOk = verifyPassword(password, cfg.adminHash);
    if (!userOk || !passOk) {
      limiter.fail(ip);
      throw new HttpError(401, '用户名或密码错误');
    }
    limiter.reset(ip);
    const s = createSession(db, cfg.adminUser);
    res.setHeader('Set-Cookie', cookieHeader(s.token, s.maxAgeSec));
    return sendJson(res, 200, { ok: true });
  }

  if (!user) throw new HttpError(401, '未登录');

  if (p === '/api/logout' && method === 'POST') {
    deleteSession(db, parseCookies(req.headers.cookie)[COOKIE]);
    res.setHeader('Set-Cookie', cookieHeader('', 0));
    return sendJson(res, 200, { ok: true });
  }

  if (p === '/api/me' && method === 'GET') return sendJson(res, 200, { username: user.username });

  if (p === '/api/meta' && method === 'GET') {
    return sendJson(res, 200, {
      // frame 是通用维度小结用的分析思路，信息源页底部「分析路径」里展示
      topics: activeTopics().map((t) => ({ id: t.id, label: t.label, general: isGeneral(t), ...(isGeneral(t) && t.digestFrame ? { frame: t.digestFrame } : {}) })),
      // 信息源页底部「分析路径」用：重要度刻度、分析视角、分析思路，以及写主题小结时调用的开源 skill（loaded=false 表示本机没找到）
      profile: (({ id, name, who, focus, why, role, importance, angle, frame }) => ({
        id, name, who, focus, why, role, importance, angle, frame: frame ?? '',
        skills: (profileSkills.get(id) ?? []).map(({ lib, skill, label, description, loaded }) => ({ lib, skill, label, description, loaded })),
      }))(activeProfile(db)),
      groups: GROUPS,
      llm: { enabled: radar.llm.enabled, model: radar.llm.opts.model, routes: models.status() },
      reach: { enabled: radar.reach.enabled },
      intervalMin: cfg.fetchIntervalMin,
      user: getUserPrefs(db),
    });
  }

  // 「我的」页面里的用户个人信息（阅读语言、所在城市等），和记忆分开存
  if (p === '/api/user' && method === 'GET') return sendJson(res, 200, { user: getUserPrefs(db) });
  if (p === '/api/user' && method === 'PUT') {
    const body = await readJson(req, 4096);
    try {
      return sendJson(res, 200, { user: setUserPrefs(db, body) });
    } catch (e) {
      if (e instanceof UserPrefsError) throw new HttpError(400, e.message);
      throw e;
    }
  }

  // 信息源页底部「我的分析方法」：读者自己的 skill，生成主题小结时附进提示词；整体替换保存
  if (p === '/api/analysis-skills' && method === 'GET') return sendJson(res, 200, { skills: getAnalysisSkills(db), limits: SKILL_LIMITS });
  if (p === '/api/analysis-skills' && method === 'PUT') {
    const body = await readJson(req, (SKILL_LIMITS.body * 3 + 1024) * SKILL_LIMITS.max);
    try {
      return sendJson(res, 200, { skills: setAnalysisSkills(db, body.skills, radar.topics.map((t) => t.id)), limits: SKILL_LIMITS });
    } catch (e) {
      if (e instanceof AnalysisSkillError) throw new HttpError(400, e.message);
      throw e;
    }
  }

  // 「我的 → 设置」：情报自动存入知识库（默认关闭）
  if (p === '/api/settings' && method === 'GET') return sendJson(res, 200, { settings: { kbFeed: kbFeedEnabled(db) } });
  if (p === '/api/settings' && method === 'PUT') {
    const body = await readJson(req, 1024);
    if (typeof body.kbFeed !== 'boolean') throw new HttpError(400, 'kbFeed 只能是 true 或 false');
    return sendJson(res, 200, { settings: { kbFeed: setKbFeed(db, body.kbFeed) } });
  }

  if (p === '/api/status' && method === 'GET') {
    const last = db.prepare('SELECT * FROM runs ORDER BY id DESC LIMIT 1').get();
    return sendJson(res, 200, { state: radar.state, lastRun: last ?? null, stats: stats(db) });
  }

  if (p === '/api/items' && method === 'GET') {
    const s = url.searchParams;
    const q = (s.get('q') ?? '').slice(0, 200);
    // 主题筛选只认当前身份的主题：切到别的身份后，旧链接里的主题不再生效
    const known = new Set(activeTopics().map((t) => t.id));
    const items = listItems(db, {
      topic: s.get('topic')?.slice(0, 40) || undefined,
      topics: (s.get('topics') ?? '').split(',').filter((t) => known.has(t)),
      grp: s.get('grp')?.slice(0, 40) || undefined,
      enabledOnly: true,
      source: s.get('source')?.slice(0, 80) || undefined,
      q: q.trim() || undefined,
      days: intParam(s.get('days'), 1, 365),
      minImportance: intParam(s.get('min'), 1, 5),
      starred: s.get('starred') === '1',
      relevant: s.get('rel') === '1',
      before: intParam(s.get('before'), 0, Number.MAX_SAFE_INTEGER),
      limit: intParam(s.get('limit'), 1, 100) ?? 30,
      // scope=own：只看身份自己的源与自定义源；scope=general：通用源的条目 + 打了通用主题的条目（「全部通用」）
      ...scopeFilter(s.get('scope')),
    });
    return sendJson(res, 200, { items });
  }

  if (p === '/api/items/purge' && method === 'POST') {
    const body = await readJson(req, 1024);
    let parsed: ReturnType<typeof parsePurgeBody>;
    try {
      parsed = parsePurgeBody(body);
    } catch (e) {
      if (e instanceof PurgeInputError) throw new HttpError(400, e.message);
      throw e;
    }
    return sendJson(res, 200, purgeItems(db, parsed.range, { dryRun: parsed.dryRun, dropAutoKb: parsed.dropAutoKb }));
  }

  let m = p.match(/^\/api\/items\/(\d+)$/);
  if (m && method === 'GET') {
    const item = getItem(db, idFrom(m));
    if (!item) throw new HttpError(404, '条目不存在');
    return sendJson(res, 200, { item });
  }
  m = p.match(/^\/api\/items\/(\d+)\/analyze$/);
  if (m && method === 'POST') {
    const id = idFrom(m);
    if (!getItem(db, id)) throw new HttpError(404, '条目不存在');
    await enrichItem(db, radar.reach, id);
    await analyzeItem(db, radar.llm, radar.topics, id, safeContext('analyze').text, activeLens());
    const item = getItem(db, id);
    if (item) record({ kind: 'item_analyze', refType: 'item', refId: id, summary: `手动分析：${itemTitle(item)}`, payload: { topics: item.topics } });
    return sendJson(res, 200, { item });
  }
  if (p === '/api/items/translate-titles' && method === 'POST') {
    const body = await readJson(req, 4096);
    if (!radar.llm.enabled) throw new HttpError(400, `未配置 ${radar.llm.opts.keyEnv ?? 'DEEPSEEK_API_KEY'}，无法翻译`);
    const ids = Array.isArray(body.ids) ? body.ids.filter((x): x is number => Number.isSafeInteger(x) && x > 0).slice(0, 20) : [];
    const rows = untranslatedTitles(db, ids.length, ids);
    if (!rows.length) return sendJson(res, 200, { titles: [] });
    await translateTitles(db, radar.llm, rows, (s) => console.log(s));
    const titles = rows
      .map((r) => ({ id: r.id, title_zh: (db.prepare('SELECT title_zh FROM items WHERE id = ?').get(r.id) as { title_zh: string | null } | undefined)?.title_zh ?? null }))
      .filter((x) => x.title_zh);
    return sendJson(res, 200, { titles });
  }
  m = p.match(/^\/api\/items\/(\d+)\/translate$/);
  if (m && method === 'POST') {
    const id = idFrom(m);
    if (!getItem(db, id)) throw new HttpError(404, '条目不存在');
    await enrichItem(db, radar.reach, id);
    const translation = await translateItem(db, radar.llm, id);
    record(() => {
      const item = getItem(db, id);
      return item ? { kind: 'item_translate', refType: 'item', refId: id, summary: `翻译全文：${itemTitle(item)}`, payload: {} } : null;
    });
    return sendJson(res, 200, { translation });
  }
  m = p.match(/^\/api\/items\/(\d+)\/star$/);
  if (m && method === 'POST') {
    const id = idFrom(m);
    const body = await readJson(req, 1024);
    const r = db.prepare('UPDATE items SET starred=? WHERE id=?').run(body.starred ? 1 : 0, id);
    if (!r.changes) throw new HttpError(404, '条目不存在');
    record(() => {
      const item = getItem(db, id);
      if (!item) return null;
      const meta = [topicLabels(item.topics).join('/'), item.importance ? `重要度 ${item.importance}` : ''].filter(Boolean).join('，');
      return {
        kind: body.starred ? 'item_star' : 'item_unstar',
        refType: 'item',
        refId: id,
        summary: `${body.starred ? '收藏' : '取消收藏'}：${itemTitle(item)}${meta ? `（${meta}）` : ''}`,
        payload: { topics: item.topics, importance: item.importance },
      };
    });
    return sendJson(res, 200, { ok: true });
  }

  if (p === '/api/run' && method === 'POST') {
    if (radar.state.running) return sendJson(res, 202, { message: '已有任务在运行' });
    void radar.runCycle();
    return sendJson(res, 202, { message: '已开始' });
  }

  if (p === '/api/digest' && method === 'GET') {
    const topic = url.searchParams.get('topic') ?? '';
    if (topic !== FOCUS_DIGEST && !activeTopics().some((t) => t.id === topic)) throw new HttpError(404, '主题不存在');
    return sendJson(res, 200, { digest: getDigest(db, getActiveProfile(db), topic) });
  }
  if (p === '/api/digest' && method === 'POST') {
    const body = await readJson(req, 1024);
    const profile = getActiveProfile(db);
    const focusOn = body.topic === FOCUS_DIGEST;
    const topic = activeTopics().find((t) => t.id === body.topic);
    if (!topic && !focusOn) throw new HttpError(404, '主题不存在');
    const key = focusOn ? FOCUS_DIGEST : topic!.id;
    if (digestRunning.has(key)) throw new HttpError(409, focusOn ? '「我的关注」小结正在生成' : '这个主题的小结正在生成');
    digestRunning.add(key);
    try {
      if (focusOn) {
        const focus = getInterests(db, activeTopics()).topics;
        if (!focus.length) throw new HttpError(400, '还没有设置「我的关注」');
        const ctx = safeContext('digest');
        const digest = await generateFocusDigest(db, radar.llm, activeLens(), profile, focus, ctx.text);
        // 用到的记忆记一次命中，方便下次排序；失败不影响返回
        if (ctx.memoryIds.length) {
          try {
            touchMemories(db, ctx.memoryIds);
          } catch (err) {
            console.error('[memory] 更新记忆命中失败', err);
          }
        }
        return sendJson(res, 200, { digest });
      }
      const skills = digestSkillsFor(topic!.id);
      return sendJson(res, 200, { digest: await generateDigest(db, radar.llm, topic!, activeLens(), profile, Date.now(), userInfoBlock(getUserPrefs(db)), skills) });
    } catch (e) {
      if (e instanceof DigestError) throw new HttpError(400, e.message);
      throw e;
    } finally {
      digestRunning.delete(key);
    }
  }

  if (p === '/api/regenerate' && method === 'POST') {
    const body = await readJson(req, 1024);
    let parsed: ReturnType<typeof parseRegenBody>;
    try {
      parsed = parseRegenBody(body);
    } catch (e) {
      if (e instanceof PurgeInputError) throw new HttpError(400, e.message);
      throw e;
    }
    if (parsed.dryRun) {
      const r = purgeItems(db, parsed.range, { dryRun: true });
      const sources = (db.prepare('SELECT count(*) AS n FROM sources WHERE enabled = 1').get() as { n: number }).n;
      return sendJson(res, 200, { ...r, sources: Number(sources) });
    }
    if (radar.state.running) throw new HttpError(409, '已有任务在运行，请稍后再试');
    // 后台执行：清理该时段 → 重新采集（忽略缓存）→ 分析 → 事件归并 → 重做各主题小结
    void radar.runCycle({ regenerate: parsed.range });
    return sendJson(res, 202, { message: '已开始重新生成，请稍候' });
  }

  if (p === '/api/prefs/interests' && method === 'GET') return sendJson(res, 200, { interests: getInterests(db, activeTopics()) });
  if (p === '/api/prefs/interests' && method === 'PUT') {
    const body = await readJson(req, 4096);
    const before = getInterests(db, activeTopics());
    const after = setInterests(db, activeTopics(), body, radar.topics);
    if (JSON.stringify(before) !== JSON.stringify(after)) {
      // 关注方向变了，旧的「我的关注」小结不再对路，删掉让下一轮或手动生成重做
      db.prepare('DELETE FROM topic_digests WHERE profile = ? AND topic = ?').run(getActiveProfile(db), FOCUS_DIGEST);
      const scope = after.topics.length ? topicLabels(after.topics).join('、') : '（无）';
      const level = after.minImportance ? `重要度 ≥${after.minImportance}` : '重要度不限';
      record({ kind: 'interests_update', refType: 'prefs', summary: `关注改为：${scope}；${level}`, payload: { before, after } });
    }
    return sendJson(res, 200, { interests: after });
  }

  if (await handleMemoryApi({ db, keeper, skills: skillKeeper, llmEnabled: radar.llm.enabled }, req, res, method, p)) return;
  if (await handleKbApi({ db, files: kbFiles, llm: radar.llm, expander: kbExpander, tmpDir: kbTmp }, req, res, method, url)) return;
  if (await handleWikiApi({ db, llm: radar.llm, queue: wikiQueue, assets: wikiAssets, tmpDir: wikiTmp }, req, res, method, url)) return;
  if (await handleProtoApi({ db, runner: protoRunner }, req, res, method, url)) return;
  if (await handleComplianceApi({ db, llm: radar.llm, record }, req, res, method, url)) return;
  if (await handleGrowthApi({ db, llm: radar.llm, methods: marketingMethods }, req, res, method, url)) return;
  if (await handleDataApi({ db, monitor: dataMonitor, llmEnabled: radar.llm.enabled }, req, res, method, url)) return;
  if (await handleWorkspaceApi({ db, pm, wrap: pmCall }, req, res, method, url)) return;

  // ---------- 产品顾问（pm-skills） ----------
  if (p === '/api/pm/meta' && method === 'GET') {
    return sendJson(res, 200, {
      enabled: pm.enabled,
      skillsFound: pm.skills.length,
      llm: radar.llm.enabled,
      presets: pm.presets(),
      skills: pm.catalog(),
      maxSelected: MAX_SELECTED,
      maxAdd: MAX_ADD,
      maxReviewSkills: MAX_REVIEW_SKILLS,
    });
  }
  if (p === '/api/pm/uploads' && method === 'POST') {
    if (!String(req.headers['content-type'] || '').startsWith('application/octet-stream')) throw new HttpError(415, '需要 application/octet-stream');
    const name = uploadName(req);
    const tmp = files.tmpPath();
    try {
      await readBodyToFile(req, tmp, LIMITS.fileMax);
    } catch (e) {
      // 剩余请求体不再读取，回应后关闭连接
      if (e instanceof HttpError && e.status === 413) res.setHeader('connection', 'close');
      throw e;
    }
    const attachment = pmCall(() => files.create(tmp, name));
    return sendJson(res, 202, { attachment });
  }
  m = p.match(/^\/api\/pm\/uploads\/(\d+)$/);
  if (m && method === 'GET') {
    const attachment = files.view(idFrom(m));
    if (!attachment) throw new HttpError(404, '附件不存在');
    return sendJson(res, 200, { attachment });
  }
  if (m && method === 'DELETE') {
    const id = idFrom(m);
    pmCall(() => files.remove(id));
    return sendJson(res, 200, { ok: true });
  }
  m = p.match(/^\/api\/pm\/uploads\/(\d+)\/file$/);
  if (m && (method === 'GET' || method === 'HEAD')) return sendAttachmentFile(req, res, idFrom(m));
  if (p === '/api/pm/reviews' && method === 'GET') return sendJson(res, 200, { reviews: pm.list(30) });
  if (p === '/api/pm/reviews' && method === 'POST') {
    // 8000 字上限按 UTF-8 最坏 4 字节/字计，另留 JSON 转义余量
    const body = await readJson(req, 64 * 1024);
    let id: number;
    try {
      id = pm.start({
        input: typeof body.input === 'string' ? body.input : '',
        presets: body.presets,
        skills: body.skills,
        useRadar: body.useRadar !== false,
        attachmentIds: body.attachmentIds,
        urls: body.urls,
        deep: body.deep !== false,
      });
    } catch (e) {
      if (e instanceof AttachmentError) throw new HttpError(e.status, e.message);
      throw new HttpError(400, e instanceof Error ? e.message : '提交失败');
    }
    return sendJson(res, 202, { id });
  }
  m = p.match(/^\/api\/pm\/reviews\/(\d+)$/);
  if (m && method === 'GET') {
    const r = pm.get(idFrom(m));
    if (!r) throw new HttpError(404, '评审不存在');
    const review = {
      ...r,
      context: resolveRefs(db, r.context_refs),
      messages: r.messages.map((x) => ({ ...x, context: resolveRefs(db, x.context_refs) })),
      exemplar: reviewExemplar(db, r.id)?.kind ?? null,
      decisions: decisionsOf(db, r.id),
      workspace: workspaceOfReview(db, r.id),
    };
    return sendJson(res, 200, { review });
  }
  if (m && method === 'DELETE') {
    const id = idFrom(m);
    if (!pmCall(() => pm.delete(id))) throw new HttpError(404, '评审不存在或仍在进行中');
    return sendJson(res, 200, { ok: true });
  }
  if (p === '/api/pm/exemplars' && method === 'GET') return sendJson(res, 200, { exemplars: listExemplars(db) });
  m = p.match(/^\/api\/pm\/reviews\/(\d+)\/exemplar$/);
  if (m && method === 'POST') {
    const id = idFrom(m);
    const body = await readJson(req, 1024);
    const r = pm.get(id);
    if (!r) throw new HttpError(404, '评审不存在');
    if (r.status !== 'done') throw new HttpError(400, '评审完成后才能标为范例');
    const docId = pmCall(() => markReviewExemplar(db, id, body.kind ?? null));
    return sendJson(res, 200, { ok: true, docId: docId || null, exemplar: reviewExemplar(db, id)?.kind ?? null });
  }
  m = p.match(/^\/api\/pm\/reviews\/(\d+)\/decisions$/);
  if (m && method === 'GET') return sendJson(res, 200, { decisions: decisionsOf(db, idFrom(m)) });
  if (m && method === 'POST') {
    const id = idFrom(m);
    const body = await readJson(req, 4096);
    const memoryId = pmCall(() => addDecision(db, id, body.text));
    return sendJson(res, 201, { memoryId, decisions: decisionsOf(db, id) });
  }
  m = p.match(/^\/api\/pm\/decisions\/(\d+)$/);
  if (m && method === 'DELETE') {
    const mid = idFrom(m);
    if (!db.prepare('SELECT 1 FROM pm_decisions WHERE memory_id = ?').get(mid)) throw new HttpError(404, '决定不存在');
    pmCall(() => deleteMemory(db, mid));
    return sendJson(res, 200, { ok: true });
  }
  m = p.match(/^\/api\/pm\/reviews\/(\d+)\/messages$/);
  if (m && method === 'POST') {
    const id = idFrom(m);
    // 8000 字上限按 UTF-8 最坏 4 字节/字计，另留 JSON 转义余量
    const body = await readJson(req, 64 * 1024);
    const messageId = pmCall(() => pm.ask(id, typeof body.text === 'string' ? body.text : '', body.mode, body.attachmentIds, body.skills));
    return sendJson(res, 202, { messageId });
  }
  m = p.match(/^\/api\/pm\/reviews\/(\d+)\/versions$/);
  if (m && method === 'POST') {
    const id = idFrom(m);
    // 80000 字上限：中文 3 字节/字，另留 JSON 转义余量
    const body = await readJson(req, 384 * 1024);
    const content = typeof body.content === 'string' ? body.content : '';
    const n = pmCall(() => pm.saveManual(id, content, body.baseN));
    record(() => ({ kind: 'version_manual', refType: 'review', refId: id, summary: `手动编辑 v${n}`, payload: paragraphDiff(pm.version(id, n - 1)?.content ?? '', content.trim()) }));
    return sendJson(res, 201, { n });
  }
  m = p.match(/^\/api\/pm\/reviews\/(\d+)\/versions\/(\d+)\/diff$/);
  if (m && method === 'GET') {
    const id = idFrom(m);
    const n = versionNo(m[2]);
    const b = url.searchParams.get('base');
    return sendJson(res, 200, pmCall(() => pm.versionDiff(id, n, b == null || b === '' ? undefined : Number(b))));
  }
  m = p.match(/^\/api\/pm\/reviews\/(\d+)\/versions\/(\d+)(\/download)?$/);
  if (m && method === 'GET') {
    const id = idFrom(m);
    const v = pm.version(id, versionNo(m[2]));
    const r = v ? pm.get(id) : null;
    if (!v || !r) throw new HttpError(404, '版本不存在');
    if (!m[3]) return sendJson(res, 200, { version: v });
    const data = Buffer.from(exportMarkdown(r, v, pm.refs(id)));
    res.writeHead(200, {
      'content-type': 'text/markdown; charset=utf-8',
      'content-disposition': `attachment; filename="opc-review-${id}-v${v.n}.md"`,
      'cache-control': 'no-store',
      'content-length': data.length,
    });
    res.end(data);
    return;
  }

  if (p === '/api/sources' && method === 'GET') {
    const rows = db
      .prepare('SELECT id, name, url, kind, grp, lang, filter, enabled, custom, last_fetch_at, last_ok_at, last_error, item_count FROM sources ORDER BY grp, name')
      .all();
    return sendJson(res, 200, { sources: withProfileFlag(db, rows as { id: string; custom: number }[]) });
  }
  if (p === '/api/profiles' && method === 'GET') return sendJson(res, 200, listProfiles(db, radar.topics));
  if (p === '/api/profiles/activate' && method === 'POST') {
    const body = await readJson(req, 1024);
    try {
      return sendJson(res, 200, applyProfile(db, body.id));
    } catch (e) {
      if (e instanceof ProfileError) throw new HttpError(400, e.message);
      throw e;
    }
  }
  m = p.match(/^\/api\/sources\/([\w.-]{1,80})\/update$/);
  if (m && method === 'POST') {
    const input = sourceInput(await readJson(req, 4096));
    let moved: boolean;
    try {
      ({ moved } = updateCustomSource(db, m[1], input));
    } catch (e) {
      if (e instanceof SourceInputError) throw new HttpError(e.status, e.message);
      throw e;
    }
    allowHost(input.url.hostname);
    let error: string | null = null;
    let newItems = 0;
    if (moved) {
      newItems = (await collectOnce(db, radar.matcher, { maxAgeDays: cfg.maxAgeDays, onlySource: m[1], reach: radar.reach })).newItems;
      error = (db.prepare('SELECT last_error FROM sources WHERE id=?').get(m[1]) as { last_error: string | null }).last_error;
    }
    return sendJson(res, 200, { ok: true, newItems, error });
  }
  m = p.match(/^\/api\/sources\/([\w.-]{1,80})\/toggle$/);
  if (m && method === 'POST') {
    const body = await readJson(req, 1024);
    const r = db.prepare('UPDATE sources SET enabled=? WHERE id=?').run(body.enabled ? 1 : 0, m[1]);
    if (!r.changes) throw new HttpError(404, '信息源不存在');
    return sendJson(res, 200, { ok: true });
  }
  m = p.match(/^\/api\/sources\/([\w.-]{1,80})$/);
  if (m && method === 'DELETE') {
    const src = db.prepare('SELECT custom FROM sources WHERE id=?').get(m[1]) as { custom: number } | undefined;
    if (!src) throw new HttpError(404, '信息源不存在');
    if (!src.custom) throw new HttpError(400, '内置信息源只能停用，不能删除');
    db.exec('BEGIN');
    try {
      db.prepare('DELETE FROM items WHERE source_id=?').run(m[1]);
      db.prepare('DELETE FROM sources WHERE id=?').run(m[1]);
      db.exec('COMMIT');
    } catch (e) {
      db.exec('ROLLBACK');
      throw e;
    }
    return sendJson(res, 200, { ok: true });
  }
  if (p === '/api/sources' && method === 'POST') {
    const input = sourceInput(await readJson(req, 4096));
    const id = `custom-${Date.now().toString(36)}`;
    db.prepare("INSERT INTO sources(id, name, url, kind, grp, lang, filter, max_items, custom) VALUES (?, ?, ?, 'feed', 'custom', ?, ?, 20, 1)").run(id, input.name, input.url.href, input.lang, input.filter);
    allowHost(input.url.hostname);
    const r = await collectOnce(db, radar.matcher, { maxAgeDays: cfg.maxAgeDays, onlySource: id, reach: radar.reach });
    const row = db.prepare('SELECT last_error FROM sources WHERE id=?').get(id) as { last_error: string | null };
    return sendJson(res, 200, { id, newItems: r.newItems, error: row.last_error });
  }

  throw new HttpError(404, '接口不存在');
}

const server = http.createServer(async (req, res) => {
  securityHeaders(res, isHttps);
  let url: URL;
  try {
    url = new URL(req.url ?? '/', 'http://localhost');
  } catch {
    res.writeHead(400).end();
    return;
  }
  const token = parseCookies(req.headers.cookie)[COOKIE];
  const user = getSession(db, token);
  try {
    if (url.pathname.startsWith('/api/')) {
      await handleApi(req, res, url, user);
      return;
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') throw new HttpError(405, '方法不允许');
    if (url.pathname === '/' && !user) {
      res.writeHead(302, { location: '/login' }).end();
      return;
    }
    if (url.pathname === '/login' && user) {
      res.writeHead(302, { location: '/' }).end();
      return;
    }
    const pr = url.pathname.match(/^\/print\/pm\/(\d+)\/(\d+)$/);
    if (pr) {
      if (!user) {
        res.writeHead(302, { location: '/login' }).end();
        return;
      }
      const id = idFrom(pr);
      const v = pm.version(id, versionNo(pr[2]));
      const r = v ? pm.get(id) : null;
      if (!v || !r) throw new HttpError(404, 'Not found');
      const html = Buffer.from(renderPrintHtml(r, v, pm.refs(id)));
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'content-length': html.length });
      res.end(req.method === 'HEAD' ? undefined : html);
      return;
    }
    const proto = url.pathname.match(/^\/proto\/([1-9]\d*)\/([1-9]\d*)$/);
    if (proto) {
      if (!user) {
        res.writeHead(302, { location: '/login' }).end();
        return;
      }
      if (!getProtoVersion(db, idFrom(proto), Number(proto[2]))) throw new HttpError(404, '原型版本不存在');
      const page = staticFor('/proto-full.html')!;
      res.writeHead(200, { 'content-type': page.type, 'cache-control': 'no-cache', 'content-length': page.body.length });
      res.end(req.method === 'HEAD' ? undefined : page.body);
      return;
    }
    const s = staticFor(url.pathname);
    if (!s) throw new HttpError(404, 'Not found');
    res.writeHead(200, { 'content-type': s.type, 'cache-control': s.cache, 'content-length': s.body.length });
    res.end(req.method === 'HEAD' ? undefined : s.body);
  } catch (e) {
    const status = e instanceof HttpError ? e.status : 500;
    const msg = e instanceof HttpError ? e.message : e instanceof Error && /模型|DEEPSEEK|条目/.test(e.message) ? e.message : '服务器内部错误';
    if (status === 500) console.error('[http]', e);
    if (res.headersSent) {
      res.end();
      return;
    }
    if (url.pathname.startsWith('/api/')) sendJson(res, status, { error: msg });
    else {
      res.writeHead(status, { 'content-type': 'text/plain; charset=utf-8' });
      res.end(msg);
    }
  }
});

server.headersTimeout = 20000;
server.requestTimeout = 180000;
server.listen(cfg.port, cfg.host, () => {
  console.log(`[opc] 天枢 Tianshu 已启动：${cfg.publicOrigin}（监听 ${cfg.host}:${cfg.port}，数据 ${cfg.dbPath}）`);
  console.log(`[opc] Agent-Reach：${radar.reach.enabled ? `已启用（${radar.reach.bin}）` : '未启用'}`);
  console.log(`[opc] 产品顾问：${pm.skills.length ? `已加载 ${pm.skills.length} 个 pm-skills（${pmSkillsDir}）` : `未找到 pm-skills（${pmSkillsDir}），运行 scripts/setup-pm-skills.sh`}`);
  const nMethods = countMethods(marketingMethods);
  console.log(`[opc] 运营文案方法：${nMethods ? `已加载 marketingskills ${nMethods} 段（${marketingDir}）` : `未找到 marketingskills（${marketingDir}），运行 scripts/setup-marketingskills.sh`}`);
  const ps = [...profileSkills.values()].flat();
  console.log(`[opc] 身份分析方法：主题小结可调用 ${ps.filter((x) => x.loaded).length}/${ps.length} 个 skill${ps.some((x) => !x.loaded) ? `，未找到：${ps.filter((x) => !x.loaded).map((x) => `${x.lib}/${x.skill}`).join('、')}` : ''}`);
  console.log(`[opc] 模型：${radar.llm.enabled ? `flash ${cfg.models.flash.provider}:${radar.llm.opts.model}` : `未配置 ${radar.llm.opts.keyEnv ?? 'DEEPSEEK_API_KEY'}，分析/翻译不可用`}；每 ${cfg.fetchIntervalMin} 分钟采集一次`);
  for (const r of models.status().filter((s) => s.task !== 'default')) {
    console.log(`[opc] 模型路由 ${r.task}：${r.label} ${r.model}${r.reasoning ? `（思考 ${cfg.models.effort}）` : ''}${r.note ? `；${r.note}` : ''}`);
  }
  radar.startSchedule();
  keeper.start();
  dataMonitor.start();
  // 工作区提醒：新规与竞品动态每 15 分钟扫一次（读接口另有 1 分钟静默期内的顺带扫描）
  const wsTimer = setInterval(() => scanIfStale(db), 15 * 60_000);
  wsTimer.unref();
  // 上次运行中断时遗留的导出临时文件
  for (const d of [wikiTmp, kbTmp]) {
    try {
      fs.rmSync(d, { recursive: true, force: true });
    } catch (e) {
      console.error(`[opc] 清理导出临时目录失败 ${d}`, e);
    }
  }
  try {
    wikiQueue.start();
    const ws = wikiQueue.status();
    const pages = Number((db.prepare('SELECT count(*) AS n FROM wiki_pages WHERE deleted = 0').get() as { n: number }).n);
    console.log(`[wiki] ${radar.llm.enabled ? '已启用' : '模型未配置，暂停摄入'}：${pages} 页，排队 ${ws.queued}，今日调用 ${ws.usedToday}/${ws.limit}`);
  } catch (e) {
    console.error('[wiki] 启动队列失败', e);
  }
  try {
    const n = files.recover();
    if (n) console.log(`[pm] ${n} 个附件因重启中断，已标记为失败`);
  } catch (e) {
    console.error('[pm] 恢复附件状态失败', e);
  }
  try {
    const n = kbFiles.recover();
    if (n) console.log(`[kb] ${n} 个上传因重启中断，已标记为失败`);
  } catch (e) {
    console.error('[kb] 恢复上传状态失败', e);
  }
  try {
    const n = recoverProtos(db);
    if (n) console.log(`[proto] ${n} 个原型任务因重启中断，已标记为失败`);
  } catch (e) {
    console.error('[proto] 恢复原型状态失败', e);
  }
  cleanupFiles();
  setInterval(cleanupFiles, 3600000).unref();
});

function cleanupFiles(): void {
  try {
    files.cleanup();
  } catch (e) {
    console.error('[pm] 清理附件失败', e);
  }
}

function shutdown(): void {
  radar.stop();
  keeper.stop();
  skillKeeper.stop();
  wikiQueue.stop();
  dataMonitor.stop();
  server.close(() => {
    db.close();
    process.exit(0);
  });
  setTimeout(() => process.exit(0), 3000).unref();
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
