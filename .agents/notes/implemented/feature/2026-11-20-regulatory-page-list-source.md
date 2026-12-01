# Agent Note: 监管动态用 page-list 信息源解析网信办栏目列表页

Status: implemented

## 问题

合规判定依赖的法规和备案入口会变，比如 cc7a911 那次备案系统更名。网信办的栏目以 HTML 列表页发布，而情报原有的信息源类型只能读 RSS/Atom、HF 模型、GitHub Releases 和 Agent-Reach，监管公告进不了情报，用户也就看不到规则可能需要更新的信号。

## 决策

- 新增信息源类型 `page-list`。解析器是 [feed.ts](../../../../packages/core/feed.ts) 里的 `parsePageList(html, pageUrl, now?)`：
  - 逐个 `<a>` 检查（最初是逐个 `<li>` 取第一个链接，2026-11-30 为了接入表格布局的列表页改成逐个链接）。只收 http(s) 链接，而且主机名必须与列表页相同、路径必须匹配 `ARTICLE_PATHS` 里的一种：网信办 `/YYYY-MM/DD/c_数字.htm`、TRS 发布系统 `/YYYYMM/tYYYYMMDD_数字.html`、中国政府网 `/YYYYMM/content_数字.htm`、人民银行式 `/YYYYMMDD+时间戳/index.html`、媒体 `/news|article/数字.html`；重复的链接去掉。规则可以带 `host`，只对这个域名生效：英文网站的路径多是 `/news/<slug>` 这类通用写法，不限定域名会把别的网站的导航链接当成文章。目前有 Anthropic 新闻 `/news/带连字符的slug`（单个单词的是分类页）、橡树资本备忘录 `/insights/memo/<slug>`、新浪财经意见领袖 `/zl/<栏目>/YYYY-MM-DD/zl-<id>.shtml` 和中指研究院 `/news/YYYY-MM-DD/<数字>.html`（后两个从路径取日期）。
  - 标题依次取 `title` 属性、链接里的 `<h1>`–`<h6>`、链接文字（去掉标签、解码实体），最多 300 字。
  - 日期优先取路径里的年月日（东八区零点）；路径不带日期时，取链接开头往后约 600 字符内的第一个日期，「11-06 22:03」这类不带年份的按今年算，晚于现在两天以上算去年。也认「Oct 18, 2026」这类英文日期。带 `cardDate` 的规则（Anthropic）日期位置不固定：同一页里卡片式的日期在标题前、列表式的在摘要和分类之后，所以先收集全部文章链接，再在这篇文章自己的区域里找——在 `<article>` 里先往前找，没有再往后找到下一篇文章的链接或 `</article>` 为止，只认带年份的日期，取不到就不填（采集时按当时时间入库），不借用相邻文章的日期。
  - `content` 留空。正文由已有的正文补全（[enrich.ts](../../../../packs/radar/enrich.ts)）在通过公网与 robots 检查后读取。
- [collect.ts](../../../../packs/radar/collect.ts) 的 `parseEntries` 按信息源类型分派解析器。`page-list` 一条都没解析出来时抛出「页面结构可能已变化（未解析到文章链接）」，作为采集错误显示，不会静默返回空结果。列表页本身照常经 `politeFetch` 抓取。
- [sources.json](../../../../packs/radar/sources.json) 内置两个源：`cac-wxfb`（网信发布）和 `cac-zcfg`（政策法规），都是 `grp: "reg"`、`maxItems: 20`。`GROUPS` 新增 `reg: '合规监管'`。这两个源上的 `profiles` 字段是后来职业档案功能加的，不属于本决策。
- 合规页侧栏的「监管动态」调用 app.js 注入的 `openFeed('reg')`，切换到情报页并选中「合规监管」分组（4962adf）。

## 备选方案

<!-- agent-note: alternatives-not-recorded (补记的历史决策) -->

## 影响

收益：不需要站点提供订阅源；同样结构的栏目，加一条配置就能接入。链接过滤很严，列表页里混进来的栏目页、站外链接和 `javascript:` 链接都会被丢掉。

代价：解析规则绑死在这几种 URL 格式上，网站改版后会报「页面结构可能已变化」，只能改代码。新网站要先核对页面结构才能加（spec 第 9 节）。列表页不带正文，要再抓一次文章页。逐个链接检查会把列表页侧栏、页脚里同格式的链接一起收进来（如统计局页脚的「服务条款」），靠发布日期窗口和分析重要度过滤。

## 相关记录

- [通用维度的政策与楼市信息源](2026-11-30-general-policy-property-sources.md)：用 `page-list` 接入政府网站和地产媒体。

## 来源

- spec：[2026-11-20-compliance-design.md](../../../../docs/superpowers/specs/2026-11-20-compliance-design.md) 第 9 节
- 提交：f483fa6（解析器、`parseEntries`、两个信息源、`reg` 分组）、4962adf（合规页「监管动态」跳转）
- 代码：[feed.ts](../../../../packages/core/feed.ts)（`parsePageList`、`ARTICLE_PATH`）、[collect.ts](../../../../packs/radar/collect.ts)（`GROUPS`、`parseEntries`）、[compliance.js](../../../../apps/server/public/compliance.js)（`openFeed('reg')`）
