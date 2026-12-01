import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { test } from 'node:test';
import { hashPassword, verifyPassword } from './auth.ts';
import { decodeEntities, htmlToText, parseFeed, parseHfModels, parsePageList } from './feed.ts';
import { isBlockedIp, isHostAllowed, allowHost, parseRobots, robotsAllows, politeFetch } from './net.ts';

test('scrypt 哈希可往返校验，错误密码失败', () => {
  const h = hashPassword('correct horse battery', 1024, 8, 1);
  assert.match(h, /^scrypt\$1024\$8\$1\$[0-9a-f]{32}\$[0-9a-f]{128}$/);
  assert.equal(verifyPassword('correct horse battery', h), true);
  assert.equal(verifyPassword('wrong', h), false);
});

test('兼容盐按字符串使用的 scrypt 实现', () => {
  const salt = crypto.randomBytes(16).toString('hex');
  const key = crypto.scryptSync('pw-123456', salt, 64, { N: 1024, r: 8, p: 1 });
  assert.equal(verifyPassword('pw-123456', `scrypt$1024$8$1$${salt}$${key.toString('hex')}`), true);
});

test('畸形哈希直接拒绝', () => {
  assert.equal(verifyPassword('x', 'scrypt$3$8$1$aa$bb'), false);
  assert.equal(verifyPassword('x', 'bcrypt$whatever'), false);
  assert.equal(verifyPassword('x', 'scrypt$1024$8$1$zz$' + 'a'.repeat(64)), false);
});

test('内网与保留地址被拦截，含 9/10/11/21/30 段', () => {
  for (const ip of ['127.0.0.1', '10.1.2.3', '9.9.9.9', '11.0.0.1', '21.3.4.5', '30.1.1.1', '172.16.0.1', '192.168.1.1', '169.254.169.254', '100.64.0.1', '0.0.0.0', '::1', 'fd00::1', 'fe80::1', '::ffff:10.0.0.1', '::ffff:127.0.0.1']) {
    assert.equal(isBlockedIp(ip), true, ip);
  }
  for (const ip of ['8.8.8.8', '140.82.112.3', '2606:4700::1111']) assert.equal(isBlockedIp(ip), false, ip);
});

test('白名单支持通配后缀', () => {
  allowHost('*.example-allowed.com');
  assert.equal(isHostAllowed('feeds.example-allowed.com'), true);
  assert.equal(isHostAllowed('example-allowed.com.evil.io'), false);
});

test('不在白名单或指向 IP 的地址拒绝外发', async () => {
  await assert.rejects(politeFetch('https://not-allowed.invalid/feed'), /白名单/);
  await assert.rejects(politeFetch('http://127.0.0.1/'), /IP/);
  await assert.rejects(politeFetch('file:///etc/passwd'), /协议/);
});

test('robots.txt 解析：最长匹配，Allow 优先', () => {
  const rules = parseRobots('User-agent: *\nDisallow: /private\nAllow: /private/feed\nDisallow: /*.json$\n\nUser-agent: other\nDisallow: /');
  assert.equal(robotsAllows(rules, '/blog/rss.xml'), true);
  assert.equal(robotsAllows(rules, '/private/x'), false);
  assert.equal(robotsAllows(rules, '/private/feed.xml'), true);
  assert.equal(robotsAllows(rules, '/a/b.json'), false);
  assert.equal(robotsAllows(parseRobots('User-agent: *\nDisallow:'), '/x'), true);
});

test('解析 RSS 与 Atom，处理 CDATA 和实体', () => {
  const rss = `<?xml version="1.0"?><!DOCTYPE x [<!ENTITY boom "x">]><rss><channel><item><title><![CDATA[Hello <b>World</b>]]></title>
    <link>https://a.com/p1</link><pubDate>Tue, 03 Nov 2026 10:00:00 GMT</pubDate>
    <description>&lt;p&gt;Body &amp;amp; more&lt;/p&gt;</description><dc:creator>Ann</dc:creator></item></channel></rss>`;
  const [r] = parseFeed(rss, 'https://a.com/feed');
  assert.equal(r.title, 'Hello World');
  assert.equal(r.url, 'https://a.com/p1');
  assert.equal(r.author, 'Ann');
  assert.equal(r.publishedAt, Date.parse('2026-11-03T10:00:00Z'));
  assert.equal(r.content, 'Body & more');

  const atom = `<feed xmlns="http://www.w3.org/2005/Atom"><entry><title type="html">v1.2 &amp;amp; fixes</title>
    <link rel="alternate" href="/r/v1.2"/><updated>2026-11-01T00:00:00Z</updated><content type="html">&lt;ul&gt;&lt;li&gt;A&lt;/li&gt;&lt;/ul&gt;</content>
    <author><name>Bob</name></author></entry></feed>`;
  const [a] = parseFeed(atom, 'https://github.com/x/y/releases.atom');
  assert.equal(a.url, 'https://github.com/r/v1.2');
  assert.equal(a.author, 'Bob');
  assert.equal(a.title, 'v1.2 & fixes');
  assert.match(a.content, /• A/);
});

test('忽略非 http 链接与脚本内容', () => {
  const rss = '<rss><item><title>x</title><link>javascript:alert(1)</link></item><item><title>y</title><link>https://ok.com</link><description>&lt;script&gt;bad()&lt;/script&gt;fine</description></item></rss>';
  const out = parseFeed(rss, 'https://ok.com');
  assert.equal(out.length, 1);
  assert.equal(out[0].content, 'fine');
  assert.equal(decodeEntities('&#x4e2d;&#25991;'), '中文');
  assert.equal(htmlToText('<style>a{}</style>hi'), 'hi');
});

test('解析 Hugging Face 模型列表', () => {
  const out = parseHfModels(JSON.stringify([{ id: 'deepseek-ai/X', createdAt: '2026-11-01T00:00:00Z', pipeline_tag: 'text-generation', tags: ['license:mit', 'moe'] }, { id: '../evil' }]));
  assert.equal(out.length, 1);
  assert.equal(out[0].url, 'https://huggingface.co/deepseek-ai/X');
  assert.match(out[0].content, /moe/);
});

test('parsePageList：网信办列表页，无引号 href、title 属性、东八区日期', () => {
  const page = 'https://www.cac.gov.cn/wxzw/wxfb/A093702index_1.htm';
  const html = `<ul class="list">
    <li><h5><a href=//www.cac.gov.cn/2026-11/10/c_1796065949954025.htm target="_blank" title="国家网信办部署开展&ldquo;清朗&rdquo;专项行动">国家网信办部署…</a></h5><div class="times">2026-11-10</div></li>
    <li><a href="javascript:void(0);">更多</a></li>
    <li><a href="https://evil.example/2026-11/10/c_1.htm" title="站外">站外</a> 2026-11-09</li>
    <li><a href="//www.cac.gov.cn/wxzw/A0937index_1.htm">栏目页</a></li>
    <li><h5><a href="../../2026-11/08/c_1795.htm">  关于 印发
      办法的通知 </a></h5><span>2026-11-08</span></li>
    <li><a href=//www.cac.gov.cn/2026-11/10/c_1796065949954025.htm title="重复">重复</a></li>
    <li><a href=//www.cac.gov.cn/2026-11/07/c_1794.htm title="">   </a></li>
  </ul>`;
  const r = parsePageList(html, page);
  assert.deepEqual(r.map((e) => e.url), ['https://www.cac.gov.cn/2026-11/10/c_1796065949954025.htm', 'https://www.cac.gov.cn/2026-11/08/c_1795.htm']);
  assert.equal(r[0].title, '国家网信办部署开展“清朗”专项行动');
  assert.equal(r[0].publishedAt, Date.UTC(2026, 10, 9, 16));
  assert.equal(r[0].content, '');
  assert.equal(r[1].title, '关于 印发 办法的通知');
  assert.equal(r[1].publishedAt, Date.UTC(2026, 10, 7, 16));
});

test('parsePageList：TRS 与政府网路径、表格布局、标题标签、不带年份的日期', () => {
  const trs = parsePageList(
    `<div class="list-content"><ul><li>
      <a class="fl pc_1600" href="./202611/t20261130_1965955.html" title='2026年11月中国采购经理指数运行情况'>2026年11月…</a>
      <a class="fl pchide" href="./202611/t20261130_1965955.html">2026年11月中国采购经理指数运行情况</a><span>2026-11-30</span></li>
      <li><a href="http://kjs.mof.gov.cn/zhengcejiedu/202611/t20261126_4005500.htm" title="子站">子站</a></li>
      <li><a href="./" title="新闻发布">新闻发布</a></li></ul></div>`,
    'https://www.stats.gov.cn/sj/zxfb/',
  );
  assert.deepEqual(trs.map((e) => [e.url, e.title, e.publishedAt]), [
    ['https://www.stats.gov.cn/sj/zxfb/202611/t20261130_1965955.html', '2026年11月中国采购经理指数运行情况', Date.UTC(2026, 10, 29, 16)],
  ]);
  const gov = parsePageList(
    `<ul><li> <a href="./202611/content_7086080.htm" target="_blank"> 某条例 </a> <span> 2026-11-15 </span> </li>
      <li> <a href="https://www.gov.cn/zhengce/content/202611/content_7085661.htm"> 基金会管理条例 </a> <span> 2026-11-10 </span> </li>
      <li><a href="https://www.gov.cn/home/2023-03/29/content_5748953.htm">导航</a></li></ul>`,
    'https://www.gov.cn/zhengce/',
  );
  assert.deepEqual(gov.map((e) => [e.url, e.publishedAt]), [
    ['https://www.gov.cn/zhengce/202611/content_7086080.htm', Date.UTC(2026, 10, 14, 16)],
    ['https://www.gov.cn/zhengce/content/202611/content_7085661.htm', Date.UTC(2026, 10, 9, 16)],
  ]);
  const pbc = parsePageList(
    `<table><tr><td><font><a href="/goutongjiaoliu/113456/113469/2026112718161199485/index.html" title="发布金融稳定报告">发布…</a></font><span>2026-11-27</span></td></tr></table>
     <a href="/goutongjiaoliu/113456/113469/index.html">栏目首页</a>`,
    'https://www.pbc.gov.cn/goutongjiaoliu/113456/113469/index.html',
  );
  assert.deepEqual(pbc.map((e) => [e.title, e.publishedAt]), [['发布金融稳定报告', Date.UTC(2026, 10, 26, 16)]]);
  const now = Date.UTC(2027, 0, 3, 4);
  const media = parsePageList(
    `<a href="/news/103455952.html"><div class="m-list"><img src="x.jpg"><div class="common"><h2>金茂拿下深圳宅地</h2><p>溢价近49%。</p>
       <span class="news_hot">135</span> <span>12-26 21:09</span></div></div></a>
     <a href="/news/103455953.html"><h2>元旦楼市</h2><span>01-02 08:30</span></a>
     <a href="/news/103455954.html" title=""><img src="y.jpg"></a>
     <a href="/news/103455954.html"><h3>没有日期</h3></a>`,
    'https://www.yicai.com/news/loushi/',
    now,
  );
  assert.deepEqual(media.map((e) => [e.title, e.publishedAt]), [
    ['金茂拿下深圳宅地', Date.UTC(2026, 11, 26, 13, 9)],
    ['元旦楼市', Date.UTC(2027, 0, 2, 0, 30)],
    ['没有日期', undefined],
  ]);
});

test('parsePageList：按域名限定的路径（Anthropic 新闻、橡树资本备忘录），英文日期、日期在同一篇文章的区域里', () => {
  const anthropic = parsePageList(
    `<article><a href="/claude-fable-5-2"><h2>根路径的发布页</h2></a></article>
     <article><header><p><a href="/news/announcements">Announcements</a></p><time>Oct 18, 2026</time></header>
       <a tabindex="-1" aria-hidden="true" href="/news/public-benefit-fund"><img alt="Investing in the public benefit" srcSet="${'https://assets.example/x.png 640w, '.repeat(40)}"></a>
       <a href="/news/public-benefit-fund"><h3>Investing in the public benefit</h3><p>摘要</p></a></article>
     <article><header><p><a href="/news/product">Product</a></p></header>
       <a href="/news/no-date-here"><h3>No date</h3></a></article>
     <article><header><time>Sept 3, 2026</time></header><a href="https://www.anthropic.com/news/s1-sec"><h3>S-1</h3></a></article>
     <div><div><a href="/news/ipo-close"><span><h3>IPO closes</h3></span></a></div>
       <div><a tabindex="-1" href="/news/ipo-close"><p>${'Long excerpt. '.repeat(80)}</p></a></div>
       <div><a href="/news/announcements">Announcements</a></div><div><time>Oct 29, 2026</time></div></div>
     <div><a href="/news/list-no-date"><h3>List row without date</h3></a></div>
     <div><a href="/news/next-row"><h3>Next row</h3></a><time>Oct 1, 2026</time></div>`,
    'https://www.anthropic.com/news',
  );
  assert.deepEqual(anthropic.map((e) => [e.url, e.title, e.publishedAt]), [
    ['https://www.anthropic.com/news/public-benefit-fund', 'Investing in the public benefit', Date.UTC(2026, 9, 17, 16)],
    ['https://www.anthropic.com/news/no-date-here', 'No date', undefined],
    ['https://www.anthropic.com/news/s1-sec', 'S-1', Date.UTC(2026, 8, 2, 16)],
    ['https://www.anthropic.com/news/ipo-close', 'IPO closes', Date.UTC(2026, 9, 28, 16)],
    ['https://www.anthropic.com/news/list-no-date', 'List row without date', undefined],
    ['https://www.anthropic.com/news/next-row', 'Next row', Date.UTC(2026, 8, 30, 16)],
  ], '分类页（单个单词）、根路径不收；卡片式日期在标题前、列表式在摘要后；取不到不借用相邻文章的');
  const oaktree = parsePageList(
    `<a class="oc-title-link" href="/insights/memo/a-layman-thinks-about-ai">A Layman Thinks About AI</a>
     <time class="oc-date" datetime="2026-09-22T07:00:00.0000000Z" pubdate title="Time posted: >9/22/2026 7:00:00 AM (UTC)">Sep 22, 2026</time>
     <a href="/insights/memos">Memos</a>`,
    'https://www.oaktreecapital.com/insights/memos',
  );
  assert.deepEqual(oaktree.map((e) => [e.url, e.publishedAt]), [
    ['https://www.oaktreecapital.com/insights/memo/a-layman-thinks-about-ai', Date.UTC(2026, 8, 21, 16)],
  ]);
  const other = parsePageList('<a href="/news/some-english-slug"><h3>别的网站</h3></a>', 'https://www.yicai.com/news/loushi/');
  assert.equal(other.length, 0, '按域名限定的规则不影响其他网站');
});

test('parsePageList：新浪财经意见领袖专栏、中指研究院资讯，路径带日期', () => {
  const r = parsePageList(
    `<a href="http://finance.sina.com.cn/zl/china/">宏观</a>
     <a href="http://finance.sina.com.cn/zl/bank/2026-12-01/zl-inkaqvsk3068877.shtml" target="_blank">管涛：人民币经常项目可兑换</a>
     <a href="//finance.sina.com.cn/zl/china/2026-11-30/zl-inkannmn8097772.shtml">徐高：一次把“政策底”挑明的国务院常务会议</a>
     <a href="http://finance.sina.com.cn/zl/bank/2026-12-01/zl-inkaqvsk3068877.shtml"><img src="x.jpg"></a>
     <a href="http://finance.sina.com.cn/roll/2026-11-30/doc-abc.shtml">滚动新闻</a>`,
    'https://finance.sina.com.cn/zl/',
  );
  const cih = parsePageList('<a href="/news/2026-12-01/55278749.html">中指研究院：第48周30城新房成交环比增25.4%</a><a href="https://www.cih-index.com/data/land.html">土地</a>', 'https://www.cih-index.com/');
  assert.deepEqual(cih.map((e) => [e.url, e.publishedAt]), [['https://www.cih-index.com/news/2026-12-01/55278749.html', Date.UTC(2026, 10, 30, 16)]]);
  assert.deepEqual(r.map((e) => [e.url, e.title, e.publishedAt]), [
    ['https://finance.sina.com.cn/zl/bank/2026-12-01/zl-inkaqvsk3068877.shtml', '管涛：人民币经常项目可兑换', Date.UTC(2026, 10, 30, 16)],
    ['https://finance.sina.com.cn/zl/china/2026-11-30/zl-inkannmn8097772.shtml', '徐高：一次把“政策底”挑明的国务院常务会议', Date.UTC(2026, 10, 29, 16)],
  ]);
});
