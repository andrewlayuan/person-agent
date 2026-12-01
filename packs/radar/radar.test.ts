import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { openDb } from '../../packages/core/db.ts';
import { parseEntries, syncSources } from './collect.ts';
import { getItem, listItems } from './query.ts';
import { TopicMatcher, detectLang, loadTopics, normTitle, normalizeUrl, titleSimilarity } from './text.ts';

test('URL 规范化去掉跟踪参数与锚点', () => {
  assert.equal(normalizeUrl('http://Example.com/a/?utm_source=x&b=2&a=1#top'), 'https://example.com/a/?a=1&b=2');
  assert.equal(normalizeUrl('https://example.com/post/'), 'https://example.com/post');
});

test('标题相似度识别转载', () => {
  assert.ok(titleSimilarity(normTitle('OpenAI releases GPT-6 with new reasoning'), normTitle('OpenAI releases GPT-6, with new reasoning!')) > 0.8);
  assert.ok(titleSimilarity(normTitle('DeepSeek 发布 V4 多模态模型'), normTitle('DeepSeek发布V4多模态模型')) > 0.5);
  assert.ok(titleSimilarity(normTitle('Mem0 adds graph memory'), normTitle('Pipecat 1.0 released')) < 0.2);
});

test('主题匹配：短词按整词；技术身份的六个主题与五个通用主题都能命中', () => {
  const m = new TopicMatcher(loadTopics());
  assert.ok(m.match('A new RAG pipeline with rerankers').includes('agent'));
  assert.ok(!m.match('Paragraph about storage').includes('agent'));
  assert.ok(m.match('Anthropic Skills 与 MCP 工具调用').includes('agent'));
  assert.ok(m.match('Qwen 发布新一代多模态模型').includes('llm'));
  assert.ok(m.match('一人公司与数字员工：AI Native 组织的雏形').includes('ai-native-org'));
  assert.ok(m.match('A personal AI assistant that remembers everything').includes('personal-ai'));
  assert.ok(m.match('A股、港股集体收涨，纳指创新高').includes('gen-stock'));
  assert.ok(m.match('10 月商品房销售下滑，楼市仍在探底').includes('gen-property'));
  assert.ok(m.match('2026年10月份70个大中城市商品住宅销售价格变动情况').includes('gen-property'));
  assert.ok(m.match('中国人民银行有关部门负责人就《人民币存贷款利率管理规定》答记者问').includes('gen-cn-policy'));
  assert.ok(m.match('国务院常务会议部署新一轮政策').includes('gen-cn-policy'));
  assert.ok(m.match('Trump signs executive order on tariffs').includes('gen-us-policy'));
  assert.ok(m.match('国家统计局解读2026年11月中国采购经理指数').includes('gen-macro'));
  assert.ok(m.match('10月CPI同比上涨0.2%，PPI降幅收窄').includes('gen-macro'));
  assert.ok(m.match('Minutes of the Federal Open Market Committee').includes('gen-macro'));
  assert.ok(m.match('US inflation cools as nonfarm payrolls beat forecasts').includes('gen-macro'));
  assert.ok(!m.match('AI 会抢走程序员的工作吗').includes('gen-macro'), '泛泛谈工作、就业的不算宏观');
});

test('语言检测', () => {
  assert.equal(detectLang('这是一个关于大模型的新闻'), 'zh');
  assert.equal(detectLang('This is English news about LLMs'), 'en');
});

test('查询：过滤、全文检索与 SQL 特殊字符安全', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'opc-test-'));
  const db = openDb(path.join(dir, 't.db'));
  syncSources(db);
  const ins = db.prepare("INSERT INTO items(source_id, url, title, norm_title, published_at, fetched_at, content, topics, importance) VALUES ('openai', ?, ?, '', ?, ?, ?, ?, ?)");
  const now = Date.now();
  ins.run('https://x.com/1', 'Voice agents get memory', now, now, 'long-term memory for realtime voice', '["voice","memory"]', 4);
  ins.run('https://x.com/2', '多模态模型发布', now - 1000, now, '视频生成', '["multimodal"]', 3);
  ins.run('https://x.com/3', "Robert'); DROP TABLE items;--", now - 2000, now, '100% _wild_', '[]', 1);
  assert.equal(listItems(db, { topic: 'voice' }).length, 1);
  assert.equal(listItems(db, { minImportance: 3 }).length, 2);
  assert.equal(listItems(db, { q: 'memory' })[0].url, 'https://x.com/1');
  assert.equal(listItems(db, { q: '多模态' }).length, 1); // 2 字符走 LIKE
  assert.equal(listItems(db, { q: '"memory OR' }).length, 0);
  assert.equal(listItems(db, { q: '%' }).length, 1);
  assert.equal(listItems(db, { q: 'DROP TABLE' }).length, 1);
  assert.ok(getItem(db, 1));
  assert.equal(getItem(db, 999), null);
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('查询范围：excludeSources 排除通用源；anyOf = 来自通用源或打了通用主题（未打主题的通用源条目也在）', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'opc-test-'));
  const db = openDb(path.join(dir, 't.db'));
  syncSources(db);
  const ins = db.prepare("INSERT INTO items(source_id, url, title, norm_title, published_at, fetched_at, content, topics, importance) VALUES (?, ?, ?, '', ?, ?, '', ?, 3)");
  const now = Date.now();
  ins.run('openai', 'https://x.com/a', 'GPT 发布', now, now, '["llm"]');
  ins.run('openai', 'https://x.com/b', '关税影响芯片', now - 1, now, '["gen-us-policy"]');
  ins.run('ustr', 'https://x.com/c', 'USTR 公告（未打主题）', now - 2, now, '[]');
  ins.run('scmp-property', 'https://x.com/d', '香港楼市', now - 3, now, '["gen-property"]');
  const urls = (p: Parameters<typeof listItems>[1]) => listItems(db, p).map((i) => i.url.slice(-1)).sort().join('');
  const general = ['ustr', 'scmp-property'];
  assert.equal(urls({ excludeSources: general }), 'ab', '「全部」只留身份自己的源，身份源里打了通用主题的仍在');
  assert.equal(urls({ anyOf: { sources: general, topics: ['gen-us-policy', 'gen-property'] } }), 'bcd', '「全部通用」含未打主题的通用源条目');
  assert.equal(urls({ anyOf: { sources: [], topics: [] } }), '', '空范围什么都不返回');
  assert.equal(urls({}), 'abcd');
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('全文补全判定：短摘要的博客/媒体需要，论文/Release/长正文不需要', async () => {
  const { needsFulltext } = await import('./enrich.ts');
  assert.equal(needsFulltext({ content: 'short summary', kind: 'feed', grp: 'media', fulltext_at: null }), true);
  assert.equal(needsFulltext({ content: 'short', kind: 'feed', grp: 'media', fulltext_at: 1 }), false);
  assert.equal(needsFulltext({ content: 'x'.repeat(2000), kind: 'feed', grp: 'blog', fulltext_at: null }), false);
  assert.equal(needsFulltext({ content: 'short', kind: 'feed', grp: 'paper', fulltext_at: null }), false);
  assert.equal(needsFulltext({ content: 'short', kind: 'github-releases', grp: 'release', fulltext_at: null }), false);
  assert.equal(needsFulltext({ content: 'short', kind: 'reach', grp: 'community', fulltext_at: null }), false);
});

test('parseEntries：page-list 解析为 0 条时报结构变化；feed 非 XML 仍报不是 RSS/Atom', () => {
  const url = 'https://www.cac.gov.cn/wxzw/wxfb/A093702index_1.htm';
  assert.throws(() => parseEntries({ kind: 'page-list', url }, '<ul><li>无链接</li></ul>'), /页面结构可能已变化/);
  const ok = parseEntries({ kind: 'page-list', url }, '<li><a href=//www.cac.gov.cn/2026-11/10/c_1.htm title="t">t</a>2026-11-10</li>');
  assert.equal(ok.length, 1);
  assert.throws(() => parseEntries({ kind: 'feed', url: 'https://a.example/feed' }, '<html>blocked</html>'), /不是 RSS\/Atom/);
  assert.equal(parseEntries({ kind: 'feed', url: 'https://a.example/feed' }, '<rss><channel></channel></rss>').length, 0);
});

test('sources.json：网信办两个栏目登记为 page-list、合规监管分组', () => {
  const defs = JSON.parse(fs.readFileSync(new URL('./sources.json', import.meta.url), 'utf8')).sources;
  for (const id of ['cac-wxfb', 'cac-zcfg']) {
    const d = defs.find((x: { id: string }) => x.id === id);
    assert.ok(d, id);
    assert.deepEqual([d.kind, d.grp, d.lang], ['page-list', 'reg', 'zh']);
    assert.equal(new URL(d.url).hostname, 'www.cac.gov.cn');
  }
});

test('sources.json：政策与楼市的官方、专业媒体源登记为通用源，各归一组', () => {
  const defs = JSON.parse(fs.readFileSync(new URL('./sources.json', import.meta.url), 'utf8')).sources;
  const want: Record<string, [string, string]> = {
    'gov-zhengce': ['page-list', 'gen-cn-policy'],
    'ndrc-xwfb': ['page-list', 'gen-cn-policy'],
    'mof-news': ['page-list', 'gen-cn-policy'],
    'stats-release': ['page-list', 'gen-property'],
    'yicai-property': ['page-list', 'gen-property'],
    'jiemian-property': ['page-list', 'gen-property'],
    'cnbc-realestate': ['feed', 'gen-property'],
    'redfin-news': ['feed', 'gen-property'],
    'stats-sjjd': ['page-list', 'gen-macro'],
    'jiemian-macro': ['page-list', 'gen-macro'],
    'fed-monetary': ['feed', 'gen-macro'],
    'econbrowser': ['feed', 'gen-macro'],
  };
  for (const [id, [kind, topic]] of Object.entries(want)) {
    const d = defs.find((x: { id: string }) => x.id === id);
    assert.ok(d, id);
    assert.deepEqual([d.kind ?? 'feed', d.profiles, d.topics], [kind, ['*'], [topic]], id);
  }
  assert.ok(!defs.some((d: { url: string }) => new URL(d.url).hostname === 'www.pbc.gov.cn'), '人民银行 robots.txt 禁止抓取，不登记');
});

test('sources.json：通用维度每组都有官方数据、媒体与大V观点三类源', () => {
  const defs = JSON.parse(fs.readFileSync(new URL('./sources.json', import.meta.url), 'utf8')).sources;
  const want: Record<string, [string, string, string]> = {
    'ndrc-jd': ['page-list', 'reg', 'gen-cn-policy'],
    'fed-speech': ['feed', 'reg', 'gen-macro'],
    'bis-cbspeech': ['feed', 'reg', 'gen-macro'],
    'census-ind': ['feed', 'reg', 'gen-macro'],
    'sina-zl-china': ['page-list', 'blog', 'gen-macro'],
    'yicai-macro': ['page-list', 'media', 'gen-macro'],
    'krugman': ['feed', 'blog', 'gen-macro'],
    'tooze': ['feed', 'blog', 'gen-macro'],
    'noahpinion': ['feed', 'blog', 'gen-macro'],
    'overshoot': ['feed', 'blog', 'gen-macro'],
    'apricitas': ['feed', 'blog', 'gen-macro'],
    'cih-index': ['page-list', 'media', 'gen-property'],
    'hkex-news': ['feed', 'reg', 'gen-stock'],
    'hkma-press': ['feed', 'reg', 'gen-stock'],
    'wallstreetcn': ['feed', 'media', 'gen-stock'],
    'yicai-stock': ['page-list', 'media', 'gen-stock'],
    'jiemian-stock': ['page-list', 'media', 'gen-stock'],
    'sina-zl-stock': ['page-list', 'blog', 'gen-stock'],
    'ritholtz': ['feed', 'blog', 'gen-stock'],
    'abnormal-returns': ['feed', 'blog', 'gen-stock'],
    'wolfstreet': ['feed', 'blog', 'gen-stock'],
  };
  for (const [id, [kind, grp, topic]] of Object.entries(want)) {
    const d = defs.find((x: { id: string }) => x.id === id);
    assert.ok(d, id);
    assert.deepEqual([d.kind ?? 'feed', d.grp, d.profiles, d.topics], [kind, grp, ['*'], [topic]], id);
    assert.ok(d.maxItems > 0 && d.maxItems <= 15, `${id} 要设条数上限`);
  }
  const hosts = defs.map((d: { url: string }) => new URL(d.url).hostname);
  for (const h of ['apps.bea.gov', 'www.ftchinese.com']) assert.ok(!hosts.includes(h), `${h} 的 robots.txt 禁止抓取，不登记`);
});

test('sources.json：Anthropic 新闻、宝玉、橡树资本备忘录', () => {
  const defs = JSON.parse(fs.readFileSync(new URL('./sources.json', import.meta.url), 'utf8')).sources;
  const by = (id: string) => defs.find((x: { id: string }) => x.id === id);
  assert.deepEqual([by('anthropic-news').kind, by('anthropic-news').grp, by('anthropic-news').profiles], ['page-list', 'lab', undefined]);
  assert.equal(by('baoyu').url, 'https://s.baoyu.io/feed.xml', 'baoyu.io/feed.xml 会 301 跳到 s.baoyu.io');
  assert.deepEqual([by('oaktree-memos').kind, by('oaktree-memos').profiles], ['page-list', ['finance', 'founder']]);
});
