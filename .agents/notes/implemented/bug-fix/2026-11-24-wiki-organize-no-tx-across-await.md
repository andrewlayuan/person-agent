# Agent Note: 整理目录不让数据库事务跨 await：内存虚拟树 + 一次提交

Status: implemented

## 问题

整理目录（`organize` op）要分批调用模型，每批最多 100 页、最多 10 批，整个过程可能持续几分钟。后一批要能看到前一批已经形成的树，失败时又必须整体不生效。最早的实现（d72da0c）为此在开始时执行 `SAVEPOINT organize_run`，每批结果直接写进真实的表，全部完成后才 `RELEASE`，出错时 `ROLLBACK TO`。

服务里所有请求共用同一个 `node:sqlite` 连接。`SAVEPOINT` 在没有外层事务时，相当于开启了一个事务；这个事务在 `await` 模型调用期间一直开着，带来两个问题：

- 其他请求的 `BEGIN` 会报错（不能在事务中再开事务）。
- 这期间其他请求的写入都落在同一个未提交的事务里。整理一旦失败回滚，会把别人的写入一起带走。

## 决策

f2bad48 把整理改成「先在内存里算，最后一次写库」（[`packs/wiki/organize.ts`](../../../../packs/wiki/organize.ts)，[`packs/wiki/tree.ts`](../../../../packs/wiki/tree.ts) `VirtualTree`）：

- 模型调用期间不碰数据库。`VirtualTree` 从当前节点表初始化，按和 `ensurePath` 相同的规则（同名复用、深度和数量上限）在内存里新建节点，用负数 id 区分。每批的结果合并进这棵虚拟树，下一批的提示词用 `tree.render()` 渲染，所以看得到前面已经形成的树。
- 任何一批失败都只是抛错，数据库里的分类、节点和快照都没有改动；op 由队列记为 `error`，可以重试。
- 全部批次成功后，进入一个同步的 `tx()`：先写快照，重新读取页面的 `manual` 标记和未删除页面，逐个 `VirtualTree.commit` 建节点并落位，清理空的自动节点，写入 `wiki_node_undo`，把 op 置为 `done`。
- 快照在提交事务里获取，不在开始时获取。所以撤销恢复的，就是整理提交前那一刻的状态，包括模型调用期间用户做的手动调整。spec 写的是「先做快照」，实际改成了提交时取。

摄入（[`packs/wiki/ingest.ts`](../../../../packs/wiki/ingest.ts)）和趋势预测（[`packs/wiki/trend.ts`](../../../../packs/wiki/trend.ts)）也是这个模式：所有模型调用都在事务外完成，最后用一个同步的 `tx()` 提交。`packs/wiki/store.ts` 的 `tx` 支持嵌套，只有最外层真正执行 `BEGIN` / `COMMIT`。

## 备选方案

**在 SAVEPOINT 里逐批写真实表（d72da0c 的做法）。** 能让后一批看到已经形成的树，失败也能回滚；但事务会跨 `await` 打开，导致其他请求的 `BEGIN` 报错，回滚时还会带走别人的写入。f2bad48 用内存虚拟树取代了它。

## 影响

- 无论整理持续多久，都不会占着数据库事务，其他请求照常读写；整理失败也不会留下半个结果，不会误删别人的写入。
- 规则要写两份：`VirtualTree` 必须和 `ensurePath` 保持一致（同名复用、3 层、200 个节点），改其中一处时要同步另一处。
- 提交时以当前的 `manual` 状态为准：模型调用期间被用户手动移动的页面，整理结果会跳过它。
- 往后凡是在模型调用前后写库的代码，都应该沿用「事务外调用模型、同步事务内提交」的写法。

## 来源

- 提交：d72da0c（初版，SAVEPOINT 跨批次）、f2bad48（改为内存虚拟树 + 单个 tx 提交）
- spec：[2026-11-24-wiki-tree-design.md](../../../../docs/superpowers/specs/2026-11-24-wiki-tree-design.md) 4.3
- 代码：`packs/wiki/organize.ts`（`organize` 顶部注释）、`packs/wiki/tree.ts`（`VirtualTree` 注释）、`packs/wiki/store.ts`（`tx`）
- 相关记录：[Wiki 分类树](../feature/2026-11-24-wiki-category-tree.md)
