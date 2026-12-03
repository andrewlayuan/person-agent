# Agent Note: 写作范例与评审里拍板的决定

Status: implemented

## 问题

产品顾问每次都用同一套提示词写评审和 PRD，用户认可的写法（章节怎么组织、写多详细、措辞习惯）不会被沿用。评审里定下来的事（例如「首版只做 iOS」）只留在对话中，之后的评审不知道，可能重复讨论或前后矛盾。用户要求：PRD 可以标为范例存进知识库；评审中拍板的决策写进记忆。

## 决策

- **范例存在知识库里**（`packs/pm/style.ts`，迁移 22 新建 `pm_exemplars`）：
  - 每条记录是 `doc_id`（引用 `kb_docs`，删除资料时级联删除）、`kind`（`prd` / `review`）和 `created_at`。最多 20 篇（`STYLE_LIMITS.exemplars`）。
  - 只有已就绪、有正文的资料才能标为范例。
  - 从评审标记时，评审还不在知识库就先用 `createDoc({kind:'review'})` 存进去，内容跟随最新版本。知识库里的笔记、上传资料和资讯也能在条目页标记。
- **写作时注入**（`exemplarBlock`）：
  - 按类型取最近标记的 2 篇，每篇取开头 3000 字，保留标题层级，放进系统提示词的 `<exemplar>` 块，说明只学章节组织、详略和措辞。
  - 只选了「PRD 初稿」时算 PRD，其余都算评审报告。首版和追问轮都会带上范例。
  - 不拿当前评审自己当范例。
  - 通过 `hooks.exemplars` 注入，用到的范例 id 记在 `context_refs.exemplars`，会话页「参考了…」会列出来。
- **拍板的决定**（迁移 22 新建 `pm_decisions`）：
  - 每条决定用 `addMemory(db, 'decision', '（评审 #id）内容')` 存成一条手动「决定」记忆。
  - `pm_decisions` 记录 `memory_id` 和 `review_id`；记忆删除时级联删除这条记录。
  - 限制：每条 2–160 字，每个评审最多 20 条。
  - 召回沿用 `packs/memory/context.ts` 在 pm 场景里对 `decision` 类记忆的召回，之后的评审和追问按相关度带上这些决定。
- **接口**：
  - `POST /api/pm/reviews/:id/exemplar`、`GET/POST /api/pm/reviews/:id/decisions`、`DELETE /api/pm/decisions/:memoryId`、`GET /api/pm/exemplars`。
  - 知识库：`POST /api/kb/docs/:id/exemplar`。
  - 评审详情返回 `exemplar` 和 `decisions`。

## 备选方案

**给记忆表加字段，记录决定来自哪个评审。** 记忆表由记忆整理流程统一维护，加字段需要改动它的读写和整理逻辑。实际做法是复用 `addMemory`，另建 `pm_decisions` 记录评审编号和 `memory_id`，不改记忆表结构。记忆被删除时通过外键级联删掉关联记录。

**范例也作为证据编号，和知识库召回一样进 `<evidence>`。** 范例里的产品、数字和结论和本次评审无关。放进证据后，模型可能把它们当事实引用，写后核对也会把范例里的数字算作「有出处」。所以范例只作为结构和文风参考，单独放在系统提示词里，并明确说明不要引用或照搬。证据层见[产品评审的证据层](2026-12-02-pm-evidence-layer.md)。

## 影响

收益：
- 用户认可的写法可以沿用，不用每次重复提要求。
- 决定进入现有的记忆召回，评审和追问都能对照，「我的 → 记忆」里也能查看和删除。

代价：
- 每篇范例最多给系统提示词增加约 3000 字。只按标记时间取最近 2 篇，不按与本次需求的相关度挑选。
- 范例取的是开头部分，文风较好的段落如果在后面就学不到。
- 决定占用记忆名额（最多 60 条）。记忆已满且全是手动条目时，无法再记新的决定。
- 删除评审时决定记忆保留，内容里的「（评审 #编号）」会指向已删除的评审。

## 相关记录

- [用户上下文注入](../architecture/2026-11-11-user-context-injection.md)
- [记忆整理流程](../architecture/2026-11-11-memory-consolidation-pipeline.md)
- [树形知识库](2026-11-12-tree-knowledge-base.md)
