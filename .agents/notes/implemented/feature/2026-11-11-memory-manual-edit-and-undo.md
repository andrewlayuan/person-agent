# Agent Note: 记忆可手动修改与撤销，用户的否决会反馈给整理器

Status: implemented

## 问题

自动整理出的记忆和画像会出错，用户必须能改、能删、能撤销。整理器每隔一段时间就会重新看事件，如果用户刚撤销或删掉的内容下一次又被原样写回，手动纠正就没有意义。用户的修改还会和正在等模型返回的整理任务并发。

## 决策

**变更记录。** 每次变化都写 `memory_changes`：`op` 为 add/update/delete/profile，`source` 为 auto/manual/undo/evict，`before`/`after` 存 JSON 快照（条目为 `{kind, content, manual}`，画像为 `{content, manual}`），自动变化带来源事件 id。「我的」页的「最近变化」显示最近 50 条，附理由和来源事件摘要。

**手动修改**（[store.ts](../../../../packs/memory/store.ts)）。

- 新增、编辑的条目置 `manual = 1`。整理器对手动条目只能 update，不能 delete（`validateOps` 和落库各查一次）；超过 60 条淘汰时按 `manual ASC, coalesce(last_used_at, updated_at) ASC, hits ASC, id ASC` 选，手动条目最后才淘汰。已满 60 条且全是手动条目时，再手动新增返回 409。
- 删除是真删，记一条可撤销的变更。
- 编辑画像会置 `profile.manual = 1`。之后自动整理仍可改画像，但提示词会加一句「用户手动编辑过画像，只做必要的增补」。
- 「清空」要求确认串「清空」，删除 `memories`、`memory_changes`、`events`、`profile_versions` 并把画像置空；技能和评审会话不受影响。

**撤销**（`undoChange`）。只能撤销 30 天内、未撤销、来源不是 undo 的变化。同一条记忆（画像则是任意画像变更）之后还有未撤销的变化时拒绝，返回 409「已被后续修改，请直接编辑」。各类操作的撤销方式：add 删掉条目；update 恢复 before；delete/evict 用原 id 和原 `manual` 重新插入，已满且全是手动条目时返回 409；profile 恢复 before，并记一版画像版本。撤销本身写一条 source=undo 的变更，原变更标记 `undone_at`。

**否决反馈给整理器**（`rejectedContents`，[consolidate.ts](../../../../packs/memory/consolidate.ts)）。取 30 天内最多 20 条：被撤销的自动 add/update 的 after，以及用户手动删除、删除没被撤销、删除前是自动条目的 before。它们放进提示词的 `<rejected>`（「这些是用户否决过的，不要再记」）；`validateOps` 再丢弃与其中某条文字完全相同（空白归一后）的 add/update。

**和整理并发。** 整理落库时跳过模型调用期间被用户改过或删掉的条目；画像在此期间被改过，这次就不写画像。详见[整理流程](../architecture/2026-11-11-memory-consolidation-pipeline.md)。

**页面。** 整理进行中「我的」页每 3 秒轮询一次。如果用户正在编辑画像或条目，轮询只刷新状态和最近变化，不重建编辑区；草稿另存在 `mem.profileDraft`/`mem.itemDraft`（[app.js](../../../../apps/server/public/app.js) `loadMemory(poll)`）。

## 备选方案

**只把撤销过的自动变化当作否决。** 53a0d1f 之前，`<rejected>` 只收被撤销的自动 add/update。用户直接删掉一条自动记忆不算否决，下一次整理可以原样写回。53a0d1f 补上了手动删除的自动条目；手写条目被删、删除又被撤销、超过 30 天的都不算（见该提交的测试）。

**撤销删除时照常淘汰。** da00777 之前，撤销一次删除或淘汰会先插回条目，再由 `evictOverflow` 削到 60 条。如果其余条目全是手动的，被挤掉的就是一条手动条目。da00777 改为直接拒绝并提示「记忆已满 60 条，请先删除不需要的」。

**轮询时整页重绘。** da00777 之前，整理中的 3 秒轮询会重建画像和条目编辑框，正在输入的内容会被打断。

## 影响

- 收益：任何一条自动记忆都能撤销或删除，30 天内不会被原样写回；手写内容不会被自动删除。
- 否决只按文字完全相同兜底。模型换个说法仍可能写回，这部分只靠提示词约束；30 天后否决失效。
- 手动条目仍可能被自动 update 改写措辞，只能撤销那次修改。
- 撤销只能从最近一次往回撤，更早的变化要直接编辑；「清空」不可恢复。

## 来源

- spec：[2026-11-11-memory-design.md](../../../../docs/superpowers/specs/2026-11-11-memory-design.md) 4.2、4.6、4.7、第 7 节
- 提交：d0ef9fa、70a802e、0637079、da00777、53a0d1f、d8e51b7
- 代码：[store.ts](../../../../packs/memory/store.ts)（`addMemory`、`updateMemory`、`deleteMemory`、`setProfile`、`undoChange`、`evictOverflow`、`clearMemory`）、[consolidate.ts](../../../../packs/memory/consolidate.ts)（`rejectedContents`、`validateOps`）、[memory-api.ts](../../../../apps/server/memory-api.ts)、[app.js](../../../../apps/server/public/app.js)「我的」部分
