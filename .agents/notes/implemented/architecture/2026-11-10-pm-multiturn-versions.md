# Agent Note: 产品顾问多轮对话：消息与版本分表、轮次输出协议与上下文组装

Status: implemented

## 问题

产品顾问最初只做一次性评审，结果存在 `pm_reviews.content` 一个字段里。拿到首版后不能追问，不能要求改写，也不能手动修订，更看不到每次改了什么。要支持多轮迭代，得先回答两件事：对话和文档版本怎么存；每轮发给模型的上下文怎么控制在预算内，同时不丢掉当前文档。

## 决策

**数据模型（迁移 4，[`packages/core/db.ts`](../../../../packages/core/db.ts)）**：对话和文档分两张表。

- `pm_messages` 存对话：`role` 为 user/assistant，`kind` 为 ask/revise，`status` 为 running/done/error，改写轮记下产出的 `version_n`。
- `pm_versions` 存每一版文档的全文快照：`n`、`source`（`ai_initial` / `ai_revise` / `manual`）、`note`，约束 `UNIQUE (review_id, n)`。

两张表都随 `pm_reviews` 级联删除。迁移时，已完成的旧评审回填为 v1。首版完成时，在同一个事务里写 `pm_reviews.content`（为兼容保留）和 v1。新版本号取当前最大 n 加 1。

**轮次输出协议**（[`packs/pm/turn.ts`](../../../../packs/pm/turn.ts) 的 `parseTurn`）：

- 模型第一行只写 `[改写]` 或 `[回答]`，全角、半角括号都认。改写输出完整文档，再另起一行 `---变更说明---`，写一句不超过 80 字的说明。回答不超过 3000 字（`ANSWER_MAX`）。
- 默认由模型判断是追问还是改写。前端的「改写文档」开关对应 `mode=revise`，强制改写。
- 没有标记时，`revise` 模式按改写处理，`auto` 模式按回答处理。`revise` 模式下模型仍然给了回答，就如实按回答处理，不硬造版本。
- 改写正文会去掉外层的 ```` ```markdown ```` 围栏和 URL；剩下不足 200 字（`DOC_MIN`）时判为失败，提示「模型没有返回完整文档」。

**上下文组装**（`buildTurnMessages`、`pickHistory`）：

- 消息依次是：system（角色设定、本评审框架说明、输出协议；追问轮框架说明总预算 `TURN_SKILLS_CHARS` 2 万字）→ user「原始需求」，带首版雷达引用，沿用 `[n]` 编号 → assistant「当前文档（v{n}）」，放最新版全文 → 最近的对话历史 → 本轮输入。
- 对话历史从新往旧累加，预算 `HISTORY_BUDGET` 1.2 万字，超出就丢掉最早的轮次。改写轮的 assistant 只放变更说明，前缀「（已改写文档）」。
- 失败的轮次不进上下文。assistant 不是 done 时，紧挨在它前面的 user 消息也跳过（cabfd46）。
- 组装完以后，相邻的同角色消息（system 除外）合并成一条（cabfd46）。

**手动编辑**：`saveManual` 要求 `baseN` 等于当前最新版本号，否则返回 409「已有更新的 v{n}」。有进行中的轮次时也返回 409；内容和最新版相同时返回 400「内容没有变化」。手动版本的 `source='manual'`，不产生对话消息，之后的追问以它为底稿。

**并发与恢复**：同一评审同时只能有一个 running 消息，否则返回 409「上一轮还在进行中」，删除评审时也做同样的检查。全站首版和追问合计最多 `MAX_RUNNING` 2 个。服务启动时，残留的 running 消息标为「服务重启，已中断」。

**请求体上限**按「字数上限 × UTF-8 每字最坏字节数，再留 JSON 转义余量」计算，见 [`apps/server/main.ts`](../../../../apps/server/main.ts) 的注释。当前新建评审和追问是 64KB（对应 8000 字），手动版本是 384KB（对应 8 万字）。cabfd46 先放宽了一次：16KB→32KB、96KB→192KB，以容纳当时的 4 万字中文文档。a2192d8 把篇幅上限翻倍时，请求体上限也跟着翻倍。

**导出**（[`packs/pm/render.ts`](../../../../packs/pm/render.ts)）：

- `exportMarkdown` 生成 `.md` 文件，带头部（方案、版本、原始需求引用）和引用来源列表。文件名为 `opc-review-{id}-v{n}.md`，只由数字组成。
- `renderPrintHtml` 先把全文转义，再识别有限的几种 Markdown 结构。输出不含原始 HTML、链接、脚本或内联样式，样式通过外链 `/print.css` 引入。
- 打印页地址是 `/print/pm/:id/:n`，未登录时跳转登录页。用户在浏览器里「打印 → 另存为 PDF」。

**版本对比**（bfd74d7）：

- 接口是 `GET /api/pm/reviews/:id/versions/:n/diff?base=`，复用 [`packs/wiki/diff.ts`](../../../../packs/wiki/diff.ts) 的 `lineDiff`（LCS）。任一侧超过 2000 行时，只比较前后各 200 行，并标记 `clipped`。
- `base` 默认是 n−1，只允许和更早的版本比。
- 折叠未改动的行（改动前后各留 2 行）、对相邻的删除行和新增行做字符级高亮（去掉公共前后缀），都在前端 [`pm-diff.js`](../../../../apps/server/public/pm-diff.js) 里完成；服务端只返回逐行结果。

## 备选方案

**改写轮次在历史里放全文。** spec 3.2 否决了：最新全文已经作为「当前文档」放进上下文，再放旧版全文只会挤占 1.2 万字的历史预算。

**失败轮次的 user 消息照常进上下文。** 这是 cabfd46 之前的做法。当时失败的 assistant 会被过滤，但它前面那条 user 消息的状态是 done，仍然留在上下文里。模型因此会看到一条没有回应的提问，而且这条提问和本轮输入会形成相邻的 user 消息。

**相邻的同角色消息原样发送。** 代码注释记录了部分模型不接受相邻的同角色消息；历史被预算截断时也会出现这种情况，所以统一合并。

**残缺的改写也存成新版本。** spec 3.3 否决了：不足 200 字视为失败，避免用残缺内容覆盖文档；失败时文档不变，可以重试。

**Word 导出、服务端生成 PDF。** 第一期 spec 明确不做，改用不含脚本的打印页，由浏览器另存为 PDF。

## 影响

收益：任一版本都可以直接查看、下载、对比，不需要回放对话；上下文长度有上限，与对话轮数无关；手动版本和 AI 版本共用一条版本线，之后的对话总是基于最新版。

代价：每个版本都存全文，同一文档改写多次时，占用空间线性增长。每次改写都要模型重新输出整份文档（输出上限 16000 tokens），耗时和费用与首版相当。超出 1.2 万字预算的早期对话，模型看不到。

## 来源

- spec：[2026-11-10-pm-multiturn-design.md](../../../../docs/superpowers/specs/2026-11-10-pm-multiturn-design.md)；计划：[2026-11-10-pm-multiturn.md](../../../../docs/superpowers/plans/2026-11-10-pm-multiturn.md)
- 提交：60457a1、242d839、52b2050、16b09e0、ba3c4a8、a1dd270、9fecf66、cabfd46、a2192d8、bfd74d7
- 代码：`packs/pm/turn.ts`；`packs/pm/advisor.ts` 的 `ask`、`runTurn`、`saveManual`、`versionDiff`；`packs/pm/render.ts`；`apps/server/main.ts` 中的 `/api/pm/reviews/...` 与 `/print/pm/...`；`apps/server/public/pm-diff.js`
