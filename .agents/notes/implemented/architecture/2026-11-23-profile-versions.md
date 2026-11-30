# Agent Note: 画像每次写入都留版本，可对比、回退，记忆可打包导出

Status: implemented

## 问题

画像原来由整理器直接覆盖。改了什么、为什么改、之前是什么样，页面上都看不到；一次不好的自动改写只能靠「最近变化」里逐条撤销来补救。另一方面，整理器每次都可能对画像做措辞上的小调整，如果每次都记一版，历史很快会被无意义的版本刷屏。

## 决策

**存储**（迁移 14 的 `profile_versions`，[profile-versions.ts](../../../../packs/memory/profile-versions.ts)）。每行存一次**写入后**的画像内容，最新一行就是当前内容。字段有 `origin`（auto/manual/restore）、`reason`（≤200 字）、`event_ids`（≤100 个）。`pushProfileVersion` 在内容与最新一版相同时跳过，超过 50 版删最旧的；内容为空不记。升级前已有的画像没有版本，第一次写入前由 `seedProfileVersion` 补一条「升级前的画像」，保证能回退到升级前。

**各写入路径**：

- **自动整理**：在整理事务内调用 `applyProfile`。原画像非空时，`profileDelta`（去空白后按公共前缀和公共后缀估算改动字数）不足 40 字视为没有实质变化，这次画像和版本都不写；原画像为空时不受门槛限制。原因取模型给的 `profile_reason`，没有时写「整理 N 条操作」，并带上本批事件 id。
- **手动保存**：`store.ts` 的 `setProfile` 自己补种子、记一版 manual（原因「手工保存」）、置 `profile.manual = 1`，并写 `memory_changes`。spec 第 6 节要求两条路径都统一走 `writeProfile`，但实际只有自动整理走它（通过事务内版本 `applyProfile`），`writeProfile` 目前只在测试里用到。
- **回退**（`restoreProfile`）：把目标版本的内容写回，记一版 restore（原因「回退到版本 n」），置 `manual = 1`。因为回退本身也是新版本，所以还能再回退。
- **撤销画像变更**（`undoChange`）：恢复变更前的内容，记一版 restore（原因「撤销 #id」）。
- **清空**：同时删除全部画像版本。

所有路径都继续写 `memory_changes`，「最近变化」和撤销的行为不变（见[手动修改与撤销](../feature/2026-11-11-memory-manual-edit-and-undo.md)）。

**接口与页面**（[memory-api.ts](../../../../apps/server/memory-api.ts)）。`GET /api/memory/profile/versions` 列出版本，`POST /api/memory/profile/restore` 回退。`GET /api/memory/profile/versions/:rev/diff` 返回某版与当前内容的逐行差异，技能也有对应的 `revisions/:rev/diff` 和 `pending/diff`，三者都复用 Wiki 的 `lineDiff`。`GET /api/memory` 返回版本数 `profileVersions` 和最大版本号 `profileRev`。前端（[skills.js](../../../../apps/server/public/skills.js)）用最大版本号或当前内容是否变化来判断画像历史列表是否过期；只有最新一版与当前画像一致时，才把它标为「当前」。

**导出**。`GET /api/memory/export` 默认仍是 JSON（画像、记忆、最近 500 条变化）。`?format=zip` 用 [zip.ts](../../../../packs/wiki/zip.ts) 的 `ZipWriter` 打包 `memories.json`、`skills.json`（含各技能的版本）、`profile.md`、`profile-versions.json`，文件名是 `opc-memory-YYYYMMDD.zip`。打包先写进系统临时目录，读进内存后删除，出错时中止写入。

## 备选方案

**差异小时只更新 `updated_at`、不写版本。** 这是 spec 第 6 节初稿的写法。d8e51b7 改成「这次不写画像也不写版本」，提交没有说明为什么连内容也不写。

**用版本数判断历史列表是否过期。** 18e884f 的前端在版本数变化时才重新拉列表。3d9296a 改成看最大版本号，代码注释写明原因：版本数到 50 后不再变化，不能用它判断。

## 影响

- 收益：每次实质改动都能看到来源、原因和差异，并能回退；回退和撤销本身也有记录，可以再回退。
- 40 字门槛会让小而重要的修正（如改一个名称）被整理器忽略，要么手动改，要么等下一次较大的改写。
- 版本只保留 50 个，更早的会被删掉；「清空」后无法恢复。
- 手动保存和 `writeProfile` 是两套代码：手动保存内容没变时仍会写一条 `memory_changes`，`writeProfile` 则会跳过。以后要改写入规则，两处都得改。

## 来源

- spec：[2026-11-23-skills-profile-design.md](../../../../docs/superpowers/specs/2026-11-23-skills-profile-design.md) 第 4、6、8 节；计划 [2026-11-23-skills-profile.md](../../../../docs/superpowers/plans/2026-11-23-skills-profile.md) Task 1、3、5
- 提交：e777fb1、d8e51b7、86801be、66fe901、18e884f、3d9296a、5fc6bb8
- 代码：[profile-versions.ts](../../../../packs/memory/profile-versions.ts)（`pushProfileVersion`、`seedProfileVersion`、`profileDelta`、`applyProfile`、`restoreProfile`）、[consolidate.ts](../../../../packs/memory/consolidate.ts) `applyOps`、[store.ts](../../../../packs/memory/store.ts) `setProfile`/`undoChange`/`clearMemory`、[memory-api.ts](../../../../apps/server/memory-api.ts) `sendZip`、[skills.js](../../../../apps/server/public/skills.js) `renderProfileHistory`、[db.ts](../../../../packages/core/db.ts) 迁移 14
