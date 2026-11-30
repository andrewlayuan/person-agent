# Agent Note: 趋势预测：按分类树领域，结合 Wiki 页面与近期情报生成「趋势：领域」页

Status: implemented

## 问题

Wiki 里积累的是长期知识，雷达每天采到的是最新情报，两者是分开的：用户想知道「某个领域接下来会怎样」，只能自己把两边拼起来看。分类树建好以后，有了稳定的领域划分，可以按领域把已有页面和最近的情报一起交给模型，定期写一份带依据、区分事实与推断的趋势判断。

## 决策

实现在 [`packs/wiki/trend.ts`](../../../../packs/wiki/trend.ts) `generateTrends`，作为一条 `trend` op 走 Wiki 队列（[`packs/wiki/queue.ts`](../../../../packs/wiki/queue.ts)）。

**领域怎么划分**（`trendDomains`）：

- 有二级分类的一级分类，每个二级分类（连同它的子孙）是一个领域，名称写成「一级 / 二级」；没有子分类的一级分类，自己就是一个领域。
- 直接挂在「有子分类的一级分类」下面的页面，不归入任何领域。
- 系统节点「资料摘要」「问答」，以及 source、answer、trend 页都不算。
- 分类树的 spec 第 9 节设想的是「直接用一级节点作为领域骨架」，实际实现细化到了二级。

**用哪些情报**（`loadPool` / `pickItems`）：

- 候选是近 30 天内发布、已分析、未被归并（`dup_of IS NULL`）、重要度 ≥ 3、链接是 http(s) 的条目，最多 800 条。
- 关键词取自领域名和领域内前 40 个页面的标题：英文取整词，去掉虚词，较长的词去掉复数 s；中文取相邻两字；最多 150 个。
- 一条情报至少命中 2 个不同的关键词才算相关。按命中数、重要度、发布时间排序，最多取 40 条。

**生成**：

- 领域内页面少于 3 个，或者相关情报少于 5 条，就跳过这个领域，并在 op 备注里写明原因。
- 每个领域 1 次模型调用，一次 op 最多 12 次（`trendCalls`）。还没有趋势页的领域优先，其次是趋势页最久没更新的，所以领域多的时候会轮流覆盖。
- 提示词（`trendPrompt`）要求的小节是：近期信号、趋势判断（每条带置信度）、风险与不确定性、值得关注的指标。必须区分「已发生的事实」和「基于材料的推断」。出处只用情报编号 `[n]`，不用 `[^…]` 引用。
- 如果已有上一期页面，就把去掉「依据」小节后的正文（最多 3000 字）作为「上一期判断」交给模型，新页面里增加「与上期对比」一节。
- 页尾的 `## 依据` 由程序生成：只列出正文或 `evidence` 里实际用到的编号。情报标题和来源名里的方括号会换成全角括号（`plain`），防止伪造 `[[链接]]` 或 `[^引用]`。

**落盘**：

- 所有领域都在事务外调用模型，最后在一个事务里用 `writePages` 写入。slug 是 `trend-<领域>`，页面类型为 `trend`。每页以 `manual = 1` 放进所属的领域节点，「整理目录」因此不会移动它。
- 整次 op 可以撤销（`trend` 在 `REVERTABLE` 里）。只要有一个领域成功，op 就记为 `done`，失败的领域写进备注；所有领域都失败时，op 记为 `error`。
- 体检不把趋势页报为孤立页或无依据页。导出时它单独成「趋势预测」目录。

**触发**：`maybeWeeklyTrend` 在模型可用、Wiki 非空，且距离上一次 `trend` op 创建满 7 天（或从没生成过）时自动入队；手动调用 `POST /api/wiki/trends` 也会重新计时。已经有排队或进行中的趋势 op 时，不重复入队。调用计入 Wiki 的每日额度。

## 备选方案

<!-- agent-note: alternatives-not-recorded (补记的历史决策) -->

## 影响

- 趋势页把 Wiki 的长期知识和最新情报连在一起，每期都和上一期对比，可以撤销，也不会被整理目录挪走。
- 它是唯一不经过知识库、直接读取情报表的 Wiki 页面类型：出处是情报链接，不是 `[^资料:段]`，所以召回时附不上原文依据。
- 情报的相关性靠关键词粗筛：领域名和页面标题太泛或太窄时，可能凑不够 5 条，或混进不相关的条目，真正的取舍交给模型。
- 每周最多 12 次调用，和摄入共用额度；领域超过 12 个时，单个领域的更新间隔会超过一周。

## 来源

- 提交：dc07006（趋势预测——按领域结合页面与近期情报生成「趋势：领域」页，每周自动加手动更新）
- README「趋势预测」一节
- spec：[2026-11-24-wiki-tree-design.md](../../../../docs/superpowers/specs/2026-11-24-wiki-tree-design.md) 第 9 节（领域骨架的设想）
- 代码：`packs/wiki/trend.ts`（`trendDomains`、`loadPool`、`pickItems`、`generateTrends`、`trendSlug`）、`packs/wiki/prompts.ts`（`trendPrompt`）、`packs/wiki/queue.ts`（`maybeWeeklyTrend`、`enqueueTrend`）、`packs/wiki/types.ts`（`trendCalls`、`trendMinPages`、`trendMinItems`、`trendDays`、`trendItems`、`trendPages`）
- 相关记录：[Wiki 分类树](2026-11-24-wiki-category-tree.md)、[LLM Wiki 知识层](../architecture/2026-11-17-llm-wiki-knowledge-layer.md)
