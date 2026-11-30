# Agent Note: 网页条目：只读内嵌数据，原网页在沙箱里预览

Status: implemented

## 问题

用户上传到知识库的网页，常常是单文件的交互页面，比如知识图谱或看板：正文不写在 HTML 标签里，而是放在脚本的数据中，由脚本渲染出来。只提取标签文字，几乎得不到内容，检索和召回都用不上。用户还想看原网页的样子，但原网页带着自己的脚本，如果在控制台同源下打开，脚本能读到登录 Cookie、能调用所有接口。

## 决策

**提取：只解析数据，不执行代码**（[`packs/pm/html.ts`](../../../../packs/pm/html.ts) `scriptData` / `renderData`）。

- 只认两种脚本：一是 `type` 为 `application/json` 或 `application/ld+json` 的 script；二是整段只有一条 `window.X = {...}` 或 `const X = [...]` 赋值的普通脚本。右侧的内容只用 `JSON.parse` 读取，解析失败就忽略。
- 单段脚本超过 8MB 不读；嵌套最多 8 层。
- 读出的数据按记录整理成「页面数据」小节。`id`、`slug`、`color`、`icon` 等内部字段不输出，看起来像内部标识的字符串和纯关系数据也去掉。整理结果合计最多 15 万字（`DATA_CHARS`）。
- 整理结果和标签文字一起进入正文，之后照常分块、检索。

**预览：沙箱 + CSP**（[`apps/server/kb-api.ts`](../../../../apps/server/kb-api.ts) `sendPreview` / `PREVIEW_CSP`）。

- `GET /api/kb/docs/:id/preview` 只对 `file_mime = 'text/html'` 的上传条目生效。文件按声明的编码解码（`decodeHtml`），再统一以 UTF-8 输出。
- 响应头 `Content-Security-Policy` 带 `sandbox allow-scripts`，页面因此是不透明源，读不到 Cookie，也调不了接口。
- 脚本和样式只允许内联；图片、字体、媒体只允许 `data:` / `blob:`。`connect-src`、`frame-src`、`form-action` 都是 `'none'`，另有 `frame-ancestors 'self'`、`X-Frame-Options: SAMEORIGIN`、`cache-control: no-store`。
- 前端 iframe 同样带 `sandbox="allow-scripts"` 和 `referrerpolicy="no-referrer"`，只在切到「网页预览」标签时才创建（[`apps/server/public/kb.js`](../../../../apps/server/public/kb.js)）。从搜索结果跳到某一段时，默认显示「提取的文字」。
- `DocView.preview` 只在 upload、`text/html` 且原文件还在时为真（[`packs/kb/docs.ts`](../../../../packs/kb/docs.ts) `toDocView`）。

普通原文件下载（`/file`）另有 `default-src 'none'; sandbox`，非图片一律按 `application/octet-stream` 附件下载，与预览是两条路径。

## 备选方案

<!-- agent-note: alternatives-not-recorded (补记的历史决策) -->

## 影响

- 交互式单文件页面里的数据能被搜索和召回，服务端也从不运行上传文件里的代码。
- 预览中的页面能运行自己的脚本，但碰不到登录态，也发不出任何网络请求、表单或内嵌框架。代价是依赖外部 CDN 的网页在预览里会缺样式或功能（README 已写明）。
- 数据提取是启发式的：数据不是纯 JSON 字面量（比如由函数生成）的页面，仍然只能拿到标签文字。

## 来源

- 提交：8789b49（网页条目读取内嵌数据并支持沙箱预览）、82177a2（知识库与附件支持 HTML 等格式）
- README「知识库」一节的「网页预览」条
- 代码：`packs/pm/html.ts`（`scriptData`、`renderData`、`DATA_CHARS`、`DATA_SRC_MAX`）、`apps/server/kb-api.ts`（`PREVIEW_CSP`、`sendPreview`、`sendFile`）、`apps/server/public/kb.js`（预览 iframe）
