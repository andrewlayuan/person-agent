# Agent Note: 合规材料按章存版本，模板变化只标记移除，迟到的生成结果按材料 id 和起草时间核对

Status: implemented

## 问题

一份材料由十来章组成，每章都可能被模型生成、手工修改或回退。用户的修改不能丢；资料或问卷变了，要能看出哪些章已经过时；模板升级后，已经写好的内容不能被直接冲掉。生成一章要等模型几十秒，这段时间里用户可能在编辑别的章，也可能删掉材料、新起草一份，迟到的结果不能写错地方，也不能冲掉还没保存的输入。

## 决策

- 迁移 12（[db.ts](../../../../packages/core/db.ts)）建了三张表：
  - `cp_docs`：`UNIQUE (product_id, kind)`，`status` 只能是 `draft` / `final`。
  - `cp_doc_sections`：`UNIQUE (doc_id, key)`。`rev = 0` 表示这一章还没生成；另有 `origin`、`input_hash` 和 `removed` 列。
  - `cp_doc_revisions`：`UNIQUE (section_id, n)`。
- 生成、保存、回退都会写一个新版本，`origin` 记为 `fixed` / `generate` / `edit` / `restore`。每章保留最近 `REVISIONS_KEEP = 50` 个版本，当前版本永远不删（[docs-store.ts](../../../../packs/compliance/docs-store.ts)）。
  - 保存时要求 `baseRev` 等于当前 `rev`，否则返回 409「内容已在别处更新，请刷新」；正文不超过 `SECTION_MAX = 20000` 字。
  - 手工编辑沿用当前的 `input_hash`；回退取被回退那个版本的 `input_hash`。
- `inputHash` 对模板总版本 `tv`、材料版本 `dv`、章 key 和 `uses` 对应的资料值取 sha256：模型章另外加上问卷答案、判定理由、产品名和描述、对外名称；固定章另外加上当前的渲染结果。读取材料时逐章重算，与存储的值不同就标 `stale`，界面显示「资料已更新」。从没生成过、只手写过的章没有输入摘要，不算 stale。
- 模板同步（`syncSections`）在每次读取草稿时执行，已定稿的材料不同步：
  - 当前模板里有、库里没有的章，补建为 `rev = 0`。
  - 模板里已经没有，或 `when` 不再满足的章，标 `removed = 1` 并排到最后；这类章不导出，也不参与定稿检查，只能通过 `DELETE` 显式删除。
  - 被移除的章再次适用时，恢复 `removed = 0`，原来的内容还在。
- 定稿 `finalizeDoc`：还有未生成的章，返回 400「还有未生成的章节」，响应带 `pending`；正文里还有占位，返回 400「还有待填内容」，响应带 `placeholders: [{key, title, fields}]`。定稿成功后记事件 `compliance_doc_final`。定稿后，生成、保存、回退、删除材料和删除章节一律返回 409「材料已定稿，先取消定稿」；`unfinalize` 恢复为草稿。
- 生成的并发保护（72553a8）：
  - 服务端用 `prepareGenerate` 读取上下文，等模型返回后，`writeGenerated` 在事务里重新检查：材料已定稿、章已被移除时返回 409；材料不存在，或者材料的 `created_at` 与发起生成时不同（说明原材料已删除、同一个 id 被新材料复用），都返回 404。`cp_docs.id` 是不带 AUTOINCREMENT 的 `INTEGER PRIMARY KEY`，删除后 id 可能被复用。
  - 前端（[compliance-docs.js](../../../../apps/server/public/compliance-docs.js)）的异步返回统一用 `same(ctx, docId)` 判断是否仍在看同一份材料。编辑面板存在 `ctx.editNode` 里，重绘时原样复用；有未保存的修改时切换章节要先确认；当前版本是手改的，重新生成前也要确认。
  - 「生成剩余章节」按顺序处理未移除、`rev = 0` 的章。单章失败（比如 502）标红，然后继续下一章；遇到 400（比如未配置模型）、404、409 时，逐章重试也不会成功，于是停下并提示原因（90565aa 把这条写回了 spec）。

## 备选方案

**按材料对象的引用判断异步结果是否还有效。** 这是 72553a8 之前的前端做法（`ctx.doc !== doc`）。打开、定稿等操作都会把材料换成新对象，结果明明仍属于当前材料，也会被丢掉。

**迟到的生成结果只按材料 id 写入。** 材料删除后 id 可能被复用，迟到的结果会写进新起草的同 id 材料，所以现在要同时核对起草时间。

**每次重绘都重建编辑面板。** 72553a8 之前就是这样。生成过程中别的章完成会触发重绘，正在编辑、还没保存的内容就丢了。

**「生成剩余章节」遇到任何失败都继续下一章。** 这是 spec 原来的写法，也是 72553a8 之前的代码。遇到 400 / 404 / 409 时，后面每一章都会以同样的原因失败。

## 影响

收益：生成、手改、回退的每一步都能在历史里找回；资料变化后能看出哪些章要更新；模板升级不会删掉用户写过的内容。

代价：`GET` 材料也可能写库（模板同步）。每次读取都要重算每章的输入摘要，固定章还要重新渲染一遍。被移除的章会一直留着，直到用户手动删除。每章只保留 50 个版本，更早的找不回来。

## 来源

- spec：[2026-11-20-compliance-docs-design.md](../../../../docs/superpowers/specs/2026-11-20-compliance-docs-design.md) 第 4.1、4.4、5、6 节
- 提交：2a34992、08b506d、2c429c7、72553a8、90565aa
- 代码：[docs-store.ts](../../../../packs/compliance/docs-store.ts)（`inputHash`、`syncSections`、`editable`、`writeGenerated`、`saveSection`、`restoreSection`、`finalizeDoc`）、[compliance-docs-api.ts](../../../../apps/server/compliance-docs-api.ts)（`generateRoute`）、[compliance-docs.js](../../../../apps/server/public/compliance-docs.js)（`genOne`、`genRemaining`、`editor`）、[db.ts](../../../../packages/core/db.ts) 迁移 12
- 相关记录：[材料起草](2026-11-20-compliance-doc-drafting.md)
