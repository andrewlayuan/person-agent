# Agent Note: Wiki 分类树：节点独立于页面，摄入时顺带分类，整理用快照撤销

Status: implemented

## 问题

Wiki 左侧原来只有一层：`packs/wiki/topics.ts` 按链接距离，把每页归到最近的总览页下。生产库只有 2 个总览页，38 页里有 26 页平铺在同一个总览下面。总览页正文里虽然有模型写的「领域 → 节点」结构，但按正文小节反推层级，只能覆盖 36 页中的 19 页，而且小节名不统一。需要一棵稳定的「领域 → 主题 → 页面」树：新资料进来时自动挂到合适的位置，用户也能做少量手动调整。

## 决策

**存储**（迁移 16，[`packages/core/db.ts`](../../../../packages/core/db.ts)）：

- `wiki_nodes`：分类节点。节点不是页面，没有正文，也没有出处。`manual = 1` 表示用户新建或改过名，自动整理不会删除它，也不会改它的名字。
- `wiki_page_node`：每页最多一个节点。`manual = 1` 表示用户手动放置，自动整理不再移动这一页。
- `wiki_node_undo`：整理前的完整快照，按 `op_id` 存放。

上限在 `WIKI_LIMITS`：节点最多 200 个、最深 3 层，名称 1–40 字。名称先经 `cleanNodeTitle` 做 NFKC、去掉控制字符和不可见字符、折叠空白。同级重名按「NFKC 后不区分大小写」判断，所以只差大小写或全半角的名字也算重名；数据库里的唯一索引仍然按原文比较（8b083e9）。手动新建或改名时遇到重名返回 409，而且先查重、后查数量上限；摄入和整理遇到同名时一律复用。只能删除空节点。

**摄入时顺带分类，不增加模型调用**（[`packs/wiki/tree.ts`](../../../../packs/wiki/tree.ts) `placeIngested`）：

- 规划提示词里附上当前分类树，模型给每个页面多返回一个 `path`（1–3 段）。
- 已有分类的页面不动。只给没有分类的页面落位：逐层匹配同名节点，匹配不到才新建，一次摄入最多新建 5 个节点，超出时放到已经匹配到的最深一层。
- `path` 非法的页面保持未分类，超过 3 层的截到第 3 层。
- 资料摘要页固定放进系统节点「资料摘要」，问答页固定放进「问答」。
- 落位放在摄入事务里的 SAVEPOINT 中，每个页面再各开一个 SAVEPOINT：分类失败只回滚分类这一步，不影响页面写入。

**整理目录**（[`packs/wiki/organize.ts`](../../../../packs/wiki/organize.ts)，`POST /api/wiki/organize` 入队一条 `organize` op）：

- 整理对象是所有未删除、没有手动放置的页面，source、answer、trend 页不参与。每 100 页一次模型调用，最多 10 次，计入每日额度。
- 手动放置的页面作为上下文交给模型，但最多给 200 条（`FIXED_CONTEXT_MAX`，c38a8da）。
- 模型调用期间不碰数据库，每批的结果先合并进内存里的 `VirtualTree`，全部批次都成功后，在一个事务里提交。提交时重新读取 `manual` 标记，所以模型调用期间用户的手动调整不会被覆盖。提交后删掉没有页面、也没有子节点的自动节点。为什么这样做，见 [organize 事务不跨 await](../bug-fix/2026-11-24-wiki-organize-no-tx-across-await.md)。
- 撤销：`organize` 不在 `revertOp` 的 `REVERTABLE` 里。路由层先判断操作类型，交给 `revertOrganize`，用快照整体替换整棵树和全部分类；整理之后做的手动调整也会丢失，所以前端撤销前要二次确认。
- 前端「整理目录」按钮常驻（c38a8da）。有未分类页面时，提示「有 N 个页面还没有分类」。

**手动调整**：`PUT /api/wiki/pages/:slug/node`、`POST /api/wiki/nodes`、`PATCH /api/wiki/nodes/:id`、`DELETE /api/wiki/nodes/:id`。这些修改不进 `wiki_ops`，也不生成页面版本。`pageTopics` 保留，详情接口里的 `topic` 字段照旧返回，只是左侧不再使用它。

## 备选方案

**继续按链接距离把页面归到总览页（`pageTopics`）。** 生产数据里 26/38 页平铺在同一个总览下，起不到分类作用（spec 第 1 节）。

**从总览页正文的小节反推层级。** 实测只能覆盖 36 页中的 19 页，小节名也不统一，不可靠（spec 第 1 节）。

**每次摄入都重新给相关页面分类。** spec 选择已有分类的页面不动，自动分类过的也一样，避免分类树随着摄入反复抖动（spec 4.1）。

**定时自动整理。** 不做：日常的新页面在摄入时已经分类，整理只在用户点按钮时运行（spec 4.3）。

**整理目录复用页面版本的撤销（`revertOp`）。** `revertOp` 是按页面版本回滚的，不适用于分类，所以单独做了快照撤销（spec 4.3）。

**整理时把所有已固定页面都交给模型。** c38a8da 之前就是这样，页面很多时提示词会过大；现在最多给 200 条。

## 影响

- 摄入不多调模型就能维持分类，树也相对稳定；代价是早期分错的页面不会自动挪走，需要用户手动「移到…」，或者重新整理。
- 手动放置有最高优先级，整理不会动它们；但撤销整理会把整理之后做的手动调整一起丢掉。
- 节点名的重名规则（NFKC 后不区分大小写）比数据库唯一索引更严，只在应用层生效。
- 树最多 3 层、200 个节点，资料再多时，粒度会受这个上限限制。

## 来源

- spec：[2026-11-24-wiki-tree-design.md](../../../../docs/superpowers/specs/2026-11-24-wiki-tree-design.md)；计划：[2026-11-24-wiki-tree.md](../../../../docs/superpowers/plans/2026-11-24-wiki-tree.md)
- 提交：3106fde、9e9e6ad、4421a63、8b083e9、f683d40、28182d4、d72da0c、f2bad48、789837a、a2412a8、5b41fa9、14e7bbf、9290178、c38a8da
- 代码：`packages/core/db.ts`（迁移 16）、`packs/wiki/tree.ts`（`cleanNodeTitle`、`createNode`、`placeIngested`、`systemNode`、`VirtualTree`）、`packs/wiki/organize.ts`（`organize`、`revertOrganize`、`FIXED_CONTEXT_MAX`）、`packs/wiki/ingest.ts`（`placeInSavepoint`）、`apps/server/wiki-api.ts`（organize 撤销分派）
