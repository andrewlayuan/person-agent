# Agent Note: 监管动态用 page-list 信息源解析网信办栏目列表页

Status: implemented

## 问题

合规判定依赖的法规和备案入口会变，比如 cc7a911 那次备案系统更名。网信办的栏目以 HTML 列表页发布，而情报原有的信息源类型只能读 RSS/Atom、HF 模型、GitHub Releases 和 Agent-Reach，监管公告进不了情报，用户也就看不到规则可能需要更新的信号。

## 决策

- 新增信息源类型 `page-list`。解析器是 [feed.ts](../../../../packages/core/feed.ts) 里的 `parsePageList(html, pageUrl)`：
  - 逐个 `<li>` 取第一个链接。只收 http(s) 链接，而且主机名必须与列表页相同、路径必须匹配 `/YYYY-MM/DD/c_数字.htm`；重复的链接去掉。
  - 标题优先取 `title` 属性，没有就取链接文字（去掉标签、解码实体）。
  - 日期取 `<li>` 里第一个 `YYYY-MM-DD`，按东八区零点计算。
  - `content` 留空。正文由已有的正文补全（[enrich.ts](../../../../packs/radar/enrich.ts)）在通过公网与 robots 检查后读取。
- [collect.ts](../../../../packs/radar/collect.ts) 的 `parseEntries` 按信息源类型分派解析器。`page-list` 一条都没解析出来时抛出「页面结构可能已变化（未解析到文章链接）」，作为采集错误显示，不会静默返回空结果。列表页本身照常经 `politeFetch` 抓取。
- [sources.json](../../../../packs/radar/sources.json) 内置两个源：`cac-wxfb`（网信发布）和 `cac-zcfg`（政策法规），都是 `grp: "reg"`、`maxItems: 20`。`GROUPS` 新增 `reg: '合规监管'`。这两个源上的 `profiles` 字段是后来职业档案功能加的，不属于本决策。
- 合规页侧栏的「监管动态」调用 app.js 注入的 `openFeed('reg')`，切换到情报页并选中「合规监管」分组（4962adf）。

## 备选方案

<!-- agent-note: alternatives-not-recorded (补记的历史决策) -->

## 影响

收益：不需要站点提供订阅源；同样结构的栏目，加一条配置就能接入。链接过滤很严，列表页里混进来的栏目页、站外链接和 `javascript:` 链接都会被丢掉。

代价：解析规则绑死在网信办当前的 HTML 结构和文章 URL 格式上，网站改版后会报「页面结构可能已变化」，只能改代码。其他政府网站要先核对页面结构才能加（spec 第 9 节）。列表页不带正文，要再抓一次文章页。

## 来源

- spec：[2026-11-20-compliance-design.md](../../../../docs/superpowers/specs/2026-11-20-compliance-design.md) 第 9 节
- 提交：f483fa6（解析器、`parseEntries`、两个信息源、`reg` 分组）、4962adf（合规页「监管动态」跳转）
- 代码：[feed.ts](../../../../packages/core/feed.ts)（`parsePageList`、`ARTICLE_PATH`）、[collect.ts](../../../../packs/radar/collect.ts)（`GROUPS`、`parseEntries`）、[compliance.js](../../../../apps/server/public/compliance.js)（`openFeed('reg')`）
