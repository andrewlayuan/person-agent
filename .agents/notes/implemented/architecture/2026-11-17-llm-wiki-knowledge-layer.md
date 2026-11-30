# Agent Note: LLM Wiki 知识层：模型维护的互链页面，所有改动可追溯、可撤销

Status: implemented

## 问题

知识库是切段检索：每次评审都从原文里重新拼凑片段，整理过的结论不会积累下来，也没有一张能浏览的「知识地图」。同一件事在两份资料里说法不同时，没人会发现。按 Karpathy 的「LLM Wiki」模式，可以让模型把资料整理成实体页、概念页、对比页和总览页，页面之间互相链接。但模型会写错、会漏写，还可能把已有内容覆盖掉，所以模型的每一次改动都必须能看到、能撤销，模型调用的费用也要有上限。

## 决策

**三层结构，知识库原样保留**：知识库是只读的原始资料层，表结构和行为都不改；Wiki 是模型撰写的一层；页面类型和写法规范写在提示词里（[`packs/wiki/prompts.ts`](../../../../packs/wiki/prompts.ts)）。Wiki 只摄入知识库里的条目；趋势页是唯一例外，直接读取情报，见[趋势预测](../feature/2026-11-25-wiki-trend-forecast.md)。

**存储**（迁移 9，[`packages/core/db.ts`](../../../../packages/core/db.ts)）：页面存在 `opc.db`，没有单独的文件仓库。

- `wiki_pages`：`slug` 唯一，带软删除标记 `deleted` 和版本号 `rev`；source 页用 `source_doc` 指回资料，资料删除时置空。
- `wiki_revisions`：每一版的完整快照。
- `wiki_ops`：操作日志，每次改动是一条 op，`pages` 字段记录 `[{page_id, slug, from_rev, to_rev}]`，`from_rev = 0` 表示这次新建。
- `wiki_links`：链接，可以指向还不存在的 slug，即缺页。
- `wiki_cites`：原文引用，不设外键，资料删除后用来报告「依据失效」。
- `wiki_docs`：每份资料的摄入状态与内容哈希。
- `wiki_fts`：trigram 全文索引，触发器只收录未删除的页面。
- 上限集中在 `WIKI_LIMITS`（[`packs/wiki/types.ts`](../../../../packs/wiki/types.ts)）：3000 页，每页正文 2 万字。

**页面语法**（[`packs/wiki/parse.ts`](../../../../packs/wiki/parse.ts)）：`[[目标|显示文字]]` 是链接，`[^资料id:段号]` 是原文出处，`![](asset:N)` 是图片。`slugify` 依次做 NFKC、转小写、把空白和标点换成 `-`，最长 80 码点。

写入时（`store.ts` 的 `writePages` / `linkResolver`），不存在的段落引用会被删掉。按标题而不是 slug 写的链接，会依次解析到：同批页面、已有页面的标题（包括去掉括号说明后的标题）、资料的原标题对应的摘要页（f01c9f9、312503c）。都匹配不到时保持原样，作为缺页处理。

**摄入**（[`packs/wiki/ingest.ts`](../../../../packs/wiki/ingest.ts)）：先找候选页：用资料标题和各级小标题的三元组检索 40 页，加上总览页和这份资料已有的摘要页。

1. 规划：1 次 JSON 调用，资料摘要页加上其他页面一共最多 15 页。资料超过 10 万字时，先按约 3 万字一块逐块提炼要点，再基于要点规划。
2. 撰写：每批 3 页，摘要页放在第一批。
3. 防截断（`guardShrink`）：已有页面的新正文不到旧正文一半时，判定模型输出不完整，保留旧正文，把新内容追加到 `## 新增信息` 下。
4. 冲突处理：新旧说法冲突时，不覆盖旧说法，写成 `> 矛盾：…`，两边都附出处。
5. 已有的问答页保持 answer 类型（ef9664f）。
6. 所有模型调用都在事务之外完成，最后在一个事务里写入页面、版本、链接和引用，并把 op 置为 `done`。JSON 无法解析时重试一次（`Calls.json`）。

**撤销与版本**（[`packs/wiki/revert.ts`](../../../../packs/wiki/revert.ts)、[`packs/wiki/diff.ts`](../../../../packs/wiki/diff.ts)）：`revertOp` 按 op 的 `pages` 逐页处理：本次新建的页面软删除，其余页面写回 `from_rev` 的快照，作为一个新版本。

- 某页之后又被改过（当前 `rev ≠ to_rev`）时，返回冲突列表，传 `force` 才强制恢复。撤销本身也记为一条 `revert` op，原 op 改为 `reverted`。撤销的是摄入时，`wiki_docs.state` 置为 `reverted`，这份资料不再自动摄入。
- 差异由 LCS 逐行计算，超过 2000 行时只比较前后各 200 行。
- 每页保留最近 50 版，另外保留**最近 200 条 op**（`OPS_PROTECTED`）引用到的版本；更早的 op 撤销时会报告「历史版本已清理」。spec 原本写的是保留所有 op 引用到的版本。

**后台队列**（[`packs/wiki/queue.ts`](../../../../packs/wiki/queue.ts)）：服务启动 30 秒后开始，之后每 2 分钟扫描一次 ready 的资料：

- 没摄入过的，或者哈希变了的，就入队；同一份资料同一时间只有一条排队中的摄入 op。
- 同一时间只执行一个任务。产品顾问的评审、追问或原型在生成时，暂不开始新任务。
- 每日额度按当天所有 op 的 `llm_calls` 之和计算，`OPC_WIKI_DAILY_CALLS` 默认 200。额度只在开始新任务前检查，进行中的任务可以超出。
- 摄入失败时 `wiki_docs.fails` 加 1，`fails < 3`（`MAX_FAILS`）时会自动再入队，也就是最多尝试 3 次。原文哈希变了，或者用户手动重新编入，都会清零。
- 服务重启时，遗留的 `running` op 改为 `error`。

**体检**（[`packs/wiki/lint.ts`](../../../../packs/wiki/lint.ts)）：每周一 03:00 之后自动入队一次（错过了就补跑），也可以手动触发。

- 程序检查（不调模型）：孤立页、缺页、依据失效、页面过时、无依据、提到了却没加链接。
- 模型检查（最多 20 次调用）：页面之间的矛盾、数据缺口。
- 自动修复只做三类，记为一条可撤销的 `fix` op：补交叉链接、把按标题写的缺页链接重新解析、删除失效出处。矛盾和缺页只报告；缺页可以手动「生成此页」，记为 `generate` op。

**导出**（[`packs/wiki/export.ts`](../../../../packs/wiki/export.ts)、[`packs/wiki/zip.ts`](../../../../packs/wiki/zip.ts)）：用 `deflateRawSync` 自己写的最小 zip，不引入依赖。纯文字页面导出为 `.md`，含图片的页面经 LibreOffice 转成 `.docx`，转换失败时退回 `.md`。单次最大 200MB。

召回、提问和 MCP 见 [Wiki 召回与问 Wiki](../feature/2026-11-17-wiki-recall-and-ask.md)，分类树见 [Wiki 分类树](../feature/2026-11-24-wiki-category-tree.md)。

## 备选方案

**只用 Wiki，替换切段检索。** spec 引用的公开评测（1914 页文档、77 个问题）里，只用 Wiki 得 0.64，切段 RAG 得 0.72，Wiki 加上它引用的原文得 0.79。所以知识库保留为原始资料层（方案 A，用户确认），Wiki 不单独作为依据。

**模型的改动需要人工确认后才生效。** spec 的关键决策表里，用户选择的是「自动生效，可回滚」：每页保留历史版本，日志里列出差异，整次摄入可以一键撤销。

**自动修复矛盾、从外部编辑器回写、雷达资讯直接进 Wiki。** spec 列为本期不做；矛盾只报告，不自动修复。spec 没有单独写原因。雷达资讯后来改为先自动存入知识库，再走同一条摄入链路，这部分不属于本记录。

## 影响

- 模型的每一次改动都有 op、版本和差异，可以整次撤销；撤销不会悄悄覆盖之后的修改，而是报告冲突。代价是版本表会增长，所以设了 50 版和 200 条 op 的保留上限，很久以前的 op 可能撤销不了。
- 费用有上限：一次只跑一个任务，每天有调用额度，还会给评审让路；代价是资料多的时候编入要排队，额度用完就要等到第二天。
- 防截断和「矛盾块」让页面只会变长、不会丢内容，但页面可能越写越长，要靠 2 万字上限和体检里的「页面过时」来约束。
- Wiki 和知识库在同一个 SQLite 文件里，备份和迁移都跟着 `opc.db` 走；外部编辑器改了导出的文件，不会写回来。

## 来源

- spec：[2026-11-17-llm-wiki-design.md](../../../../docs/superpowers/specs/2026-11-17-llm-wiki-design.md)（第 1、2、3、4、6、7、8 节）；计划：[2026-11-17-llm-wiki.md](../../../../docs/superpowers/plans/2026-11-17-llm-wiki.md)
- 提交：539fdc1、094180f、5e8edfd、d681031、af2596c、8e4624d、574d48a、08b7c9e、4e6d89e、0a2c564、f5f33e5、f01c9f9、312503c、ef9664f、365d4c6
- 代码：`packages/core/db.ts`（迁移 9）、`packs/wiki/types.ts`（`WIKI_LIMITS`）、`packs/wiki/parse.ts`、`packs/wiki/store.ts`（`writePages`、`linkResolver`、`pruneRevisions`、`OPS_PROTECTED`）、`packs/wiki/ingest.ts`（`ingestDoc`、`guardShrink`、`Calls`）、`packs/wiki/queue.ts`（`MAX_FAILS`、`maybeWeeklyLint`）、`packs/wiki/lint.ts`（`autoFix`）、`packs/wiki/revert.ts`、`packs/wiki/diff.ts`、`packs/wiki/export.ts`
