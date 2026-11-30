# Agent Note: 树状知识库：目录树、来源跟随与 FTS5 trigram 召回

Status: implemented

## 问题

用户的资料、评审结论、雷达资讯和笔记散在各处，产品顾问每次评审只能看到当前输入，用不上之前积累的材料。需要一个能按目录浏览、能全文搜索的库；评审时即使需求里没提到某份资料，也能自动召回其中相关的段落，并在「参考了」里留下可点击的引用。评审和资讯入库后自己还会继续变化（评审改出新版、资讯补了翻译或分析），知识库不能停留在入库那一刻的内容上。

## 决策

**数据与目录**（迁移 7，[`packages/core/db.ts`](../../../../packages/core/db.ts)）：`kb_folders`、`kb_docs`、`kb_chunks`、`kb_fts`。「未归类」不是真实目录，就是 `folder_id IS NULL`。目录规则在 [`packs/kb/folders.ts`](../../../../packs/kb/folders.ts)：名称 1–40 字，不能含 `/`、`\` 和控制字符，同层不重名（唯一索引 `coalesce(parent_id, 0), name`）；最多 5 层、200 个；移动时防环；只能删空目录（否则 409）。上限集中在 `KB_LIMITS`（[`packs/kb/types.ts`](../../../../packs/kb/types.ts)）：条目 2000 个、正文 20 万字、单文件 10MB、上传合计 1GB。

**四类条目，评审和资讯只记来源**（[`packs/kb/docs.ts`](../../../../packs/kb/docs.ts)）：`upload` 和 `note` 把正文存在 `kb_docs.body`；`review` 和 `item` 只存 `review_id` / `item_id`（UNIQUE，重复入库返回 409 并带上已有 `docId`），正文每次由 `sourceText()` 从来源现取。资讯的 `analysis_zh` 是 JSON 字符串数组，`analysisText()` 把它转成 Markdown 列表再入库，不是数组时原样使用（8edbbf2）。

**惰性跟随来源**：`indexed_rev` 记录切块时用的来源版本。评审取最大的 `pm_versions.n`；资讯取 `max(coalesce(translated_at,0), coalesce(analyzed_at,0), fetched_at)`。spec 写的是 `coalesce(...)`，代码改成了取最大值。`refreshStale()` 用一条 SQL 找出版本变了或来源没了的条目：版本变了就重新切块，来源没了就把状态改为 `orphan` 并清空分块。每次最多处理 20 条（`refreshBatch`）。召回（`recallKb`）、页面搜索、打开条目、来源查询和导出之前，都会先调用它（[`apps/server/kb-api.ts`](../../../../apps/server/kb-api.ts) 的 `safeRefresh`）。MCP 以只读方式打开数据库，不刷新，工具说明里写明「可能不是最新版本」。

**分块**（[`packs/kb/chunk.ts`](../../../../packs/kb/chunk.ts) `chunkMarkdown`）：按 `#`–`###` 标题分节，标题路径写进 `heading`（如「定价策略 › 海外」）。节内按空行分段，相邻段落合并到约 800 字；单段超过 1200 字时，依次尝试在换行处、句末切开，都不行才硬切。表格按行打包，围栏代码块里的内容不当作标题。每个条目最多 400 块，超出时置 `truncated`，详情页会提示。

**检索不用向量，用 SQLite FTS5 trigram**（[`packs/kb/search.ts`](../../../../packs/kb/search.ts)）：`kb_fts` 是普通 FTS5 表，`rowid = kb_chunks.id`，由三个触发器写入 `heading || char(10) || body`，标题和正文都能搜到。

- 页面搜索 `searchKb`：查询去掉空白后不足 3 字时，trigram 匹配不到，改用 `LIKE` 匹配标题和分块。3 字及以上时，先按 `ftsSegments` 切出的整段词做短语 OR；一条都匹配不到时，退回 `fuzzyHits`：任一三字片段命中即为候选，再按命中的三字片段数（每个 10 分）、两字片段数（每个 1 分）和 bm25 名次排序（bd5a6d8）。每个条目只返回最相关的一段。
- 评审召回 `recallKb`：查询切成滑动三元组（`recallTerms`，最多 48 个），至少命中 `min(2, 三元组数)` 个才算相关。结果最多 5 段、每个条目最多 2 段、累计约 2500 字，用 `fence` 中和后放进 `<kb_excerpts>` 块，单独计预算，不占记忆的 3000 字。首轮评审用当前输入作查询，追问用「本轮问题 + 需求前 200 字」。`advisor.ts` 的 `kbContext` 出错时只记日志，按没有知识库继续。

**引用快照**：`KbRef` 存 `{doc, ord, title, heading}`，标题在召回时就存一份快照，条目改名或删除后，「参考了」里仍显示当时的名字。`resolveRefs` 返回时附带 `exists`。

**目录建议**（[`packs/kb/suggest.ts`](../../../../packs/kb/suggest.ts)）：模型拿到最多 200 条目录路径和正文前 1500 字，输出 JSON，可以选已有目录，或在已有目录下新建一层。输出不合法、没有配置模型、超时（15 秒）或出错时，一律返回「无建议」，前端放进「未归类」。只有用户确认后才真正新建目录。

后来评审召回的入口改成了 Wiki 优先，没命中再退回 `recallKb`，见 [Wiki 召回与问 Wiki](2026-11-17-wiki-recall-and-ask.md)；召回又接入了查询扩写，见[查询扩写](2026-11-24-kb-query-expansion.md)。

## 备选方案

**`kb_fts` 用外部内容表（`content='kb_chunks'`）。** spec 原本这么写。实施计划改成普通 FTS5 表，由触发器写入「标题 + 换行 + 正文」，这样标题和正文都能进索引，删除时也只要 `DELETE ... WHERE rowid = old.id`。

**在产品顾问和雷达的写入路径里同步更新知识库。** spec 选择在读取前调用 `refreshStale`，理由是这样不用改产品顾问和雷达的写入代码。代价是第一次读取时要多做一次刷新，所以每次最多刷新 20 条。

**页面搜索只做整段词短语匹配。** 这是 bd5a6d8 之前的做法。像「律审通定价」这样没有空格的自然说法，整段对不上就一条结果也没有。现在整段词匹配不到时，退回三字片段匹配。

**资讯分析按原始字符串入库。** 这是 8edbbf2 之前的做法。`analysis_zh` 是 JSON 数组，原样入库后，正文和检索里出现的都是带引号和方括号的 JSON 文本。

**向量检索。** spec 把它列为本期不做。后来查询扩写的设计再次否掉了它，原因见[查询扩写](2026-11-24-kb-query-expansion.md)。

## 影响

- 不需要新服务和新依赖，检索完全在 `opc.db` 里完成；评审召回本身不调模型，即使没配模型也能用。
- trigram 只看字面：两字词进不了三元组，意思相近但字面不同的说法也召回不到（例如问「怎么收费」，找不到「价格策略」）。这个缺口后来由查询扩写补上。
- 评审和资讯条目不存正文，打开、搜索和召回时的内容总是来源的最新版；代价是读取路径上要做刷新。MCP 不刷新，可能读到旧的分块。
- 召回出错不会让评审失败，最坏情况是提示词里少了知识库这一节。

## 来源

- spec：[2026-11-12-knowledge-base-design.md](../../../../docs/superpowers/specs/2026-11-12-knowledge-base-design.md)；计划：[2026-11-12-knowledge-base.md](../../../../docs/superpowers/plans/2026-11-12-knowledge-base.md)（「与 spec 的偏差」一节）
- 提交：992b2e4、551f447、d0e2b55、2e7d5ff、0f73db6、1d44814、a09cff0、d03e5ad、bd5a6d8、8edbbf2
- 代码：`packages/core/db.ts`（迁移 7）、`packs/kb/docs.ts`（`refreshStale`、`sourceText`、`analysisText`）、`packs/kb/chunk.ts`、`packs/kb/search.ts`（`searchKb`、`fuzzyHits`、`recallKb`、`recallTerms`）、`packs/kb/suggest.ts`、`packs/pm/advisor.ts`（`kbContext`）、`packs/memory/context.ts`（`resolveRefs`）
