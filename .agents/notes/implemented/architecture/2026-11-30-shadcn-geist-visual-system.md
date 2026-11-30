# Agent Note: 界面视觉改为 shadcn/ui · Vercel Geist 风格，字体放在本地

Status: implemented

## 问题

`57a9378` 引入的「深空曜石」视觉是墨蓝黑底、极光渐变背景、毛玻璃面板、青紫渐变按钮和发光下划线。用户反馈"太丑了"，要求参考 GitHub 上 star 多的项目整体美化。旧样式还有两个结构问题：视觉层是写在 `style.css` 中段的一整段覆盖规则，后面的组件又各自写死渐变和颜色（如 `#c0392b`、`#ffeb3b`），改配色要改很多处；另外 `button:hover:not(:disabled)` 的优先级高于组件类，组件按钮（胶囊、标签页）悬停时会被主按钮的样式盖掉。

## 决策

**风格。** 参照 shadcn/ui 和 Vercel Geist：中性锌灰配色（深色以 `#09090b` 为底、`#27272a` 为边框；浅色以白色为底、`#e4e4e7` 为边框），黑白主按钮，`--radius` 6px / `--radius-lg` 10px。不用渐变和毛玻璃。阴影只给浮层（弹窗、提示、手机宽度下的侧栏）用 `--shadow-pop`；浅色模式的面板另有一层极淡的 `--shadow`。彩色只用于链接（`--accent`）、状态（`--err`、`--ok`、`--danger`、`--gr-warn`）、知识库条目类型和通用维度暖色（`--gen`）。深浅两套配色跟随系统（`prefers-color-scheme`）。

**令牌集中在 `style.css` 开头。** 配色、圆角、字体、焦点环（`--ring`）、遮罩（`--overlay`）都是 `:root` 变量，组件只引用变量。旧变量名（`--glass`、`--glow`、`--aurora-*`、`--wash`、`--accent-2`）仍保留：前三个改成纯色或 `transparent`，`--wash`、`--accent-2` 仍用于少量状态色，避免漏改的引用失效。

**导航。** 保留顶栏，选中的标签页用 2px 黑白下划线压在顶栏底线上。标签栏会横向滚动，而 `overflow` 会把超出自身盒子的部分裁掉，所以 `.tabs` 用 `align-self: stretch` 撑满顶栏高度，让下划线落在它自己的盒子里。

**按钮优先级约定。** 主按钮的底色、文字色和悬停色写在 `:where(button)` / `:where(button:not(:disabled):hover)` 里，优先级为零，组件只要写一个类选择器就能覆盖。全局的 `button, input, select` 重置里不再给 `button` 设 `color: inherit`，否则它的优先级 (0,0,1) 会盖过 `:where(button)` 的文字色，主按钮会变成白底白字。

**字体放在本地。** 页面 CSP 是 `font-src 'self'`、`style-src 'self'`（`apps/server/http.ts` 的安全头），不能从 Google Fonts 等 CDN 加载。Geist / Geist Mono 可变字体（来自 npm 包 `geist@1.9.2`，SIL OFL 1.1，许可证随附在 `fonts/OFL.txt`）放在 `apps/server/public/fonts/`，由 `STATIC` 路由表提供，类型 `font/woff2`，缓存头 `public, max-age=31536000, immutable`（其他静态文件仍是 `no-cache`）。中文回退到苹方、冬青黑、雅黑、思源黑体。

**图标。** `favicon.svg` 改为黑底白色四角星，用 SVG 内的 `prefers-color-scheme` 在浅色系统下反色。顶栏和登录页的 `.brand-mark` 用 `--fg` 纯色。

## 备选方案

**GitHub Primer 风。** 给用户的选项说明是"蓝色链接和绿色主按钮，方框分组、表格感强，偏工具化，熟悉但不太有个性"，用户没有选。

**Linear 风。** 说明是"深色为主，低对比的灰阶层次，单一紫蓝强调色，列表行紧凑，左侧导航栏"，用户没有选。它和改成左侧导航是绑在一起的。

**改为左侧导航栏。** 像 Linear、Dify 那样常驻左侧栏。不选的原因：知识库、合规、产品顾问、运营页面已经有自己的左侧栏，会变成两层侧栏，窄屏更挤；顶栏标签页的选择器也被界面模拟测试 `apps/server/ui-sim.test.mjs` 引用，结构改动风险大。

**只做深色或只做浅色。** 选项里有"固定深色""固定浅色"，用户选的是跟随系统、两套都做好。

**从 CDN 加载字体。** 违反现有 CSP，放宽 `font-src` 只为一个字体不值得，还会多一个对外请求。

## 影响

收益：深浅两套都干净一致；改配色或圆角只需改开头的变量；组件按钮悬停不再被主按钮样式盖掉；字体不依赖外网。

代价：
- 仓库多了约 140 KB 字体文件，首次访问多下载两个 woff2（之后长期缓存）。字体换版本时要改文件名，否则 `immutable` 缓存不会刷新。
- 旧变量名保留着，读样式时要知道 `--glass`、`--glow` 等已经没有视觉作用。
- 字体只覆盖拉丁字符，中文的观感取决于系统字体，不同系统之间会有差异。

## 相关记录

- 安全头与 CSP：[单管理员 Web 安全基线](2026-11-10-single-admin-web-security-baseline.md)
