# Agent Note: 产品顾问评审框架：方案多选合并、按数量分配说明预算、追问时追加框架

Status: implemented

## 问题

产品顾问的评审方法来自 pm-skills 里的几十个框架。最初的接口是 `mode` 加一个可选的 `skill`：要么选一个预设方案，要么在 `custom` 模式下指定一个框架。这带来三个问题：

- 想同时从商业模式和市场竞争两个角度评审，只能提交两次。
- 已有的评审想补一个框架，只能新开一个评审。
- 框架名是英文 slug，不方便挑选。

## 决策

**多选合并**（127e5db，[`packs/pm/advisor.ts`](../../../../packs/pm/advisor.ts) 的 `resolve`）：

- 预设方案（`PRESETS`）可以多选。展开后与自选框架按选择顺序合并去重，并去掉当前 pm-skills 里不存在的框架。
- 一次最多组合 `MAX_SELECTED` 6 个框架，超出时直接报错，不静默截断。
- 不选任何方案（或只选「智能匹配」）时，先让模型从框架清单里挑 2–3 个（`MAX_SKILLS` 3）。模型一个也没挑出来时，用 value-proposition、identify-assumptions-new、pre-mortem 兜底。
- `pm_reviews.mode` 存成 `idea+business+custom` 这样的组合串，由 `modeLabel` 转成可读名称。只选了 `create-prd` 一个框架时，按 PRD 初稿的结构输出。

**框架说明的预算**：

- 首版评审时，框架说明总预算 `SKILLS_TOTAL_CHARS` 4 万字，按框架数均分，每个框架最多 `SKILL_MAX_CHARS` 9000 字。
- 首版篇幅也随框架数变化：4 个以上框架时按 9000 字撰写、`maxTokens` 16000，否则按 6000 字、12000 tokens。
- 提示词要求多个框架结论重复的地方只写一次，并指出框架之间相互印证或矛盾之处。

**中文名**（74f0fc4，[`packs/pm/skills.ts`](../../../../packs/pm/skills.ts) 的 `SKILL_LABELS`、`skillLabel`）：中文名只用于界面显示，`catalog()` 在返回结果里带上 `label`。发给模型和存进数据库的仍是英文 name。

**追问时追加框架**（11d30d2，迁移 10）：

- `ask` 接受 `skills` 参数，先去掉评审里已有的框架。每轮最多追加 `MAX_ADD` 3 个，一个评审累计最多 `MAX_REVIEW_SKILLS` 12 个。只追加框架时可以不写文字，系统自动补一句「用新追加的框架补充评审：…」。
- 追加的框架记在该轮 user 消息的 `pm_messages.skills` 列。
- 这一轮的 system 提示词（`turnSystem`）里，新框架的说明优先，给 `TURN_ADD_CHARS` 2 万字，原有框架压缩到 `TURN_KEEP_CHARS` 1 万字。
- 提示词要求在「## 框架分析」里为每个新框架新增一个「### 中文名」小节，并更新受影响的结论、风险和行动清单。`auto` 模式下，除非用户明确只是提问，否则按改写输出。
- 这一轮成功后，新框架才并入 `pm_reviews.skills`；失败就不并入。前端重试时带上同样的框架。

## 备选方案

**单选：一个预设方案，或一个自选框架（`mode` + `skill` 接口）。** 这是 127e5db 之前的接口，一次评审只能用一种视角，后来被多选合并取代。

**每个框架固定给 9000 字说明。** 这是 127e5db 之前的做法，框架越多，提示词越长。改为按数量均分 4 万字总预算后，`MAX_SELECTED` 的注释说明了这样做的目的：避免提示词过长、输出过散。

## 影响

收益：一次评审可以组合多个视角，历史评审也可以在原文档上补框架，不必重新开始；界面显示中文名，存储和模型侧仍用稳定的英文 name，以后改中文译名不影响历史数据。

代价：框架越多，每个框架分到的说明越短（6 个框架时每个约 6600 字），可能截掉 SKILL.md 后半部分的方法细节。追加框架那一轮，原有框架的说明被压缩到 1 万字。`SKILL_LABELS` 是手工维护的表，pm-skills 新增框架时，界面会显示英文名，直到补上中文名。

## 来源

- 提交：127e5db、74f0fc4、11d30d2（提交说明列出了追加框架的上限、预算和「成功才并入」规则）
- 代码：`packs/pm/advisor.ts` 的 `PRESETS`、`resolve`、`skillBlocks`、`turnSystem`、`addable`、`runTurn`；`packs/pm/skills.ts`；`packages/core/db.ts` 迁移 10；`apps/server/main.ts` 的 `/api/pm/meta`
