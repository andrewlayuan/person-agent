# Agent Note: 原型 HTML 三层隔离：白名单清理、脚本哈希 CSP、不同源的沙箱 iframe

Status: implemented

## 问题

原型页面是模型生成的 HTML，会在登录后的评审页里预览，也会下载成单个文件发给别人。模型输出里可能带脚本、事件属性、外链或 CSS 注入；PRD 本身也可能夹带诱导指令。另一方面，原型又需要跳页、弹层、Tab 这些交互。

spec 的要求是：原型读不到登录 cookie，调不了任何接口，发不出网络请求；同时交互完整，下载后离线也能打开。

## 决策

**模型不写脚本，交互由外壳提供。**

- 页面只能使用外壳（[`packs/proto/shell/proto.css`](../../../../packs/proto/shell/proto.css)、[`proto.js`](../../../../packs/proto/shell/proto.js)）提供的组件类和声明式属性，例如 `data-goto`、`data-back`、`data-open`/`data-close`、`data-tab`、`data-toggle`、`data-toast`。
- [`assemble.ts`](../../../../packs/proto/assemble.ts) 把外壳的 CSS 和 JS 与各页清理后的 HTML 拼成一份自包含文档。预览和下载用的是同一份。

**第一层：白名单清理**（[`packs/proto/sanitize.ts`](../../../../packs/proto/sanitize.ts)，自写分词器）：

- 先分词，再按白名单重新输出。
- script、style、iframe、object 等标签连同内容整段删除，svg 里的 foreignObject、animate*、use 也一样。其他不在白名单里的标签，去掉标签本身，保留其中内容。
- 属性只保留白名单里的：class、id、aria-*、交互用的 data-*，以及受限的表单属性和 svg 呈现属性。所有 on*、href、src、action 都删除。`id` 不能以 `proto-` 开头，以免和外壳元素冲突。
- 实体先解码，再做判断。
- `style` 逐条声明过滤：属性名必须在白名单内；值里不能出现 `url(`、`expression`、`@`、`\`、引号或注释，函数只允许 var/rgb/rgba/hsl/hsla/calc；单个值最长 200 字符。
- svg 属性值只允许数字、字母、空白和少量标点，防止 `ur\6c(` 这类 CSS 转义（eb75a7c）。
- 输出时属性一律用双引号并转义，保留下来的标签按栈自动闭合。
- `<a href="#/slug">` 转换成带 `data-goto` 的 span。`data-goto` 也可以写页面标题，外壳先按 slug 匹配，再按标题匹配。
- eb75a7c 还修正了几处与浏览器解析不一致的地方：`<!-->`、`--!>` 这类注释写法；`<script/>` 上的自闭合斜杠（浏览器会忽略它）；被删元素内部嵌套标签的计数；省略 `</head>` 时吞掉正文。

**第二层：CSP**（`assemble.ts` 的 `protoCsp`）：

- `script-src` 只放行启动时算出的 `proto.js` SHA-256 哈希。其余指令：`default-src 'none'`、`connect-src 'none'`、`form-action 'none'`、`img-src data:`、`base-uri 'none'`。
- 文档里用 `<meta>` 写一份 CSP，下载后离线打开也生效。
- 预览接口的响应头里另有一份 CSP，多加了 `frame-ancestors 'self'`；响应还把 `X-Frame-Options` 设为 `SAMEORIGIN`，并带 `Cache-Control: no-store`。
- `proto-data` JSON 块里的 `<`、U+2028、U+2029 都会转义。

**第三层：沙箱 iframe**：

- 评审页的面板和全屏页都用 `<iframe sandbox="allow-scripts">` 嵌入原型，不加 `allow-same-origin`，原型运行在不透明来源里。
- 外层页面和原型之间用 `postMessage(msg, '*')` 通信。外层只处理 `e.source === iframe.contentWindow` 的消息，原型只处理 `e.source === window.parent` 的消息。slug 等取值只用来做选择和开关。

**下载文件名**：`protoFileName` 先去掉路径符号和控制字符，再经 `contentDisposition` 按 RFC 5987 输出。

## 备选方案

**iframe 加上 `allow-same-origin`。** spec 第 7 节明确不加。加了以后原型和评审页同源，就违背了「读不到登录 cookie、调不了接口」的要求。

**`postMessage` 的目标源写成 `location.origin`。** a2662c6 曾经这样改过，3fb7e37 又改回了 `'*'`。spec 6.4 说明，隔离来源下只能用 `'*'`：沙箱 iframe 的来源是不透明的，和 `location.origin` 对不上。安全性改由检查 `event.source` 和限制取值来保证。

**直接删掉 `href`，不做转换。** 实施计划的 Review Focus 1 指出，模型常用 `<a href="#/detail">` 来写跳转，直接删掉 `href` 跳转就失效了，所以改为转换成 `data-goto`。

**引入第三方 HTML 清理库。** spec 第 2、5 节要求自写分词器，不用第三方依赖。

## 影响

收益：三层防护相互独立。即使清理器漏掉某种写法，CSP 也只放行外壳脚本；沙箱又让原型拿不到同源权限。下载文件自带 `<meta>` CSP，离线打开时同样受限。

代价：
- 原型只能用外壳组件和有限的交互，只有占位图，没有真实图片，视觉表达受限。
- 自写分词器和浏览器的解析差异，需要靠测试持续覆盖；eb75a7c 就是一次补漏。
- 因为用 `'*'` 发消息，消息里不能放任何敏感数据。

## 来源

- spec：[2026-11-16-prd-prototype-design.md](../../../../docs/superpowers/specs/2026-11-16-prd-prototype-design.md) 第 2、5、6.4、7 节；计划：[2026-11-16-prd-prototype.md](../../../../docs/superpowers/plans/2026-11-16-prd-prototype.md) 的 Review Focus
- 提交：584f799、eb75a7c、1abb306、fddc58f、4aa6e71、a2662c6、3fb7e37
- 代码：`packs/proto/sanitize.ts`（`tokenize`、`cleanAttr`、`cleanStyle`、`hashGoto`、`sanitizeHtml`）；`packs/proto/assemble.ts`（`assemble`、`protoCsp`、`protoFileName`）；`apps/server/proto-api.ts`；`apps/server/public/proto-panel.js`、`proto-full.js` 的 `send` 与消息监听；`packs/proto/shell/proto.js`
