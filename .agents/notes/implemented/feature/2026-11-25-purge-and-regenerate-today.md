# Agent Note: 清理情报与重新生成今日——先预览再确认，保留收藏和已入库条目

Status: implemented

## 问题

情报库会越积越多，换了身份或信息源之后，旧内容和不满意的当天结果需要清掉。但直接删行有几个坑：仍挂在信息源里的旧文章下一轮会被原样采回来；知识库条目和 Wiki 引用依赖情报条目取正文；被删的条目可能是一组"同一事件"的代表条目；删除不可恢复，用户需要在动手前知道会删多少。

## 决策

**一个删除函数，两种用法。** `purgeItems(db, range, { dryRun, tombstone })`（`packs/radar/purge.ts`）按 `published_at` 区间（含端点）选条目；不给区间表示全部。

- **保留**：已收藏的、已存入知识库的（`kb_docs.item_id` 指向它）不删，结果里分别报告 `keptStarred`、`keptInKb`。
- **先预览**：`dryRun: true` 只返回 `matched` / `deleted` / 保留数，不写库。界面两步走：先请求预览，在确认框里写明将删除和保留的条数，确认后再发真正的请求。
- **墓碑**：被删条目的 URL 写入 `radar_deleted_urls`（迁移 18），`insertEntries` 采集时跳过这些 URL；墓碑保留 180 天，每次清理时顺带删掉更早的。
- **代表条目被删**：留下的被并入条目改为指向其中发布最早的一条，那一条成为新的代表（`dup_of` 置空），分组不丢。
- 全部改动在一个事务里完成。

**清理情报**：`POST /api/items/purge`，请求体为 `{ all: true }` 或 `{ from, to }`（毫秒时间戳），可带 `dryRun`；两种写法不能混用，`from > to` 报 400。界面入口在「情报 → 动态」筛选栏的「清理…」。

**重新生成今日**：`POST /api/regenerate`，只接受 `{ from, to }`，不接受 `all`。前端按浏览器本地时区算出今天 00:00 到 23:59:59.999。预览时额外返回启用中的信息源数。确认后服务端在后台执行 `radar.runCycle({ regenerate })`：

1. 用 `tombstone: false` 删除该时段的条目（同样保留收藏和已入库的），**不写墓碑**；
2. `resetSourceCache` 清掉所有启用源的 ETag / Last-Modified；
3. 走一遍完整的采集 → 全文 → 分析 → 归并 → …… 流程；
4. 主题小结与「我的关注」以 `force` 全部重做。

已有一轮在跑时返回 409。之前用「清理…」删掉的 URL 仍在墓碑里，重新生成也不会采回。

## 备选方案

**只删行、不记 URL。** 代码与迁移 18 的注释写明：仍在信息源里的旧条目下一轮会被重新采回来，清理等于白做，所以要记墓碑。

**连已存入知识库的条目一起删。** `purge.ts` 的注释写明：知识库条目靠情报条目取内容，删了会变成「来源已删除」并清空分块，Wiki 里引用它的出处随之失效。

**重新生成时也写墓碑。** 重新生成的目的就是让今天的内容被重新采集、重新分析，写了墓碑就再也采不回来，所以传 `tombstone: false`（函数注释）。

**重新生成时保留 ETag / Last-Modified 缓存。** 信息源没变时服务端会返回 304，采集直接跳过，删掉的当天条目回不来；`resetSourceCache` 的注释写明是为了"不会因「未修改」而跳过"。

## 影响

收益：删除前能看到准确条数；清掉的内容不会自己长回来；知识库、Wiki、收藏不受清理影响；"重新生成今日"在换源后能得到一份按新配置重做的当天结果。

代价：
- 删除不可恢复，没有回收站；收藏和已入库条目不能通过这个入口删除。
- 墓碑只按规范化后的 URL 判断，同一篇文章换了 URL 仍会被采回；墓碑 180 天后过期（超过 `OPC_MAX_AGE_DAYS` 的旧文章本来就不会被采集，过期后一般不会回来）。
- 重新生成会让所有启用源完整重新下载，并重新消耗当天条目的分析、归并和全部主题小结的模型调用；分析有每轮上限，条目多时剩余部分留给后续轮次。
- 信息源里已经下架的内容无法通过重新生成找回。
- "今天"按浏览器时区计算，服务端不做时区校正。

## 来源

- 提交：`e32c061`（清理情报、`radar_deleted_urls`、迁移 18）、`dae3d94`（重新生成今日、`resetSourceCache`、`tombstone` 参数）、`ef1e98a`（重新生成改为重做主题小结）
- README：「清理情报」「重新生成今日」两节
- 代码：[packs/radar/purge.ts](../../../../packs/radar/purge.ts)、[packs/radar/service.ts](../../../../packs/radar/service.ts)（`runCycle` 的 `regenerate` 分支）、[packs/radar/collect.ts](../../../../packs/radar/collect.ts)（`resetSourceCache`、`insertEntries`）、[apps/server/main.ts](../../../../apps/server/main.ts)（`/api/items/purge`、`/api/regenerate`）、[packages/core/db.ts](../../../../packages/core/db.ts)（迁移 18）、[packs/radar/purge.test.ts](../../../../packs/radar/purge.test.ts)、[packs/radar/regenerate.test.ts](../../../../packs/radar/regenerate.test.ts)
- 相关记录：[同一事件的多条报道归并为一条](2026-11-25-event-merge.md)
