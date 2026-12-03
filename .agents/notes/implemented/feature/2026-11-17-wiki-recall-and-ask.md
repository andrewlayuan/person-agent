# Agent Note: 评审召回改为「Wiki 结论 + 原文依据」，问 Wiki 一次性返回 JSON

Status: implemented

## 问题

有了 [LLM Wiki 知识层](../architecture/2026-11-17-llm-wiki-knowledge-layer.md) 之后，评审召回如果还只拿原文片段，就用不上已经整理好的结论；但如果只给 Wiki，模型写错的结论又会被当成事实继续传下去。用户还希望能直接向知识库提问，得到带出处的回答，好的回答能存回 Wiki，下次召回时也能用上。

## 决策

**评审召回**（d023692，[`packs/wiki/recall.ts`](../../../../packs/wiki/recall.ts) `recallWiki`）：[`apps/server/main.ts`](../../../../apps/server/main.ts) 注入的 `kb` 钩子从 `recallKb` 换成了 `recallWiki`，`advisor.ts` 的调用方式不变。

1. 用 `recallTerms` 生成的三元组检索 `wiki_fts`，取前 50 页；命中 `min(2, 三元组数)` 个才算相关。answer 和 overview 页额外加 1 分，最后取前 3 页。
2. 每页给出标题、一句话摘要，以及正文中得分最高的一段，最多 500 字。只有小标题的段落会并入下一段正文（9580acd）。Wiki 部分合计不超过 1500 字，放在 `<kb_wiki>` 块里，块头注明「与下方原文依据冲突时以原文依据为准，并指出冲突」。
3. 收集这几页的 `wiki_cites`，只取 ready 状态资料里的段落，按得分排序，最多 3 段、1500 字，用原来的 `<kb_excerpts>` 格式附在后面。
4. 一页都没命中时，原样返回 `recallKb` 的结果，所以 Wiki 为空时，评审和以前完全一样。
5. 引用记录 `KbRef` 增加了可选字段 `wiki`（slug）。Wiki 项的 `doc` 和 `ord` 为 0，原文项照旧，旧评审的数据不受影响。

证据层接入以后，两者还会返回与 `refs` 一一对应的逐条正文 `texts`。产品评审把这些正文作为证据单独编号，不再把整段 `text` 放进系统提示词，见[产品评审的证据层](2026-12-02-pm-evidence-layer.md)。

查询扩写接入以后，`recallWiki` 和 `recallKb` 都接受扩写词，规则见[查询扩写](2026-11-24-kb-query-expansion.md)。

**问 Wiki**（[`packs/wiki/ask.ts`](../../../../packs/wiki/ask.ts)，`POST /api/wiki/ask`）：

- 问题最多 500 字。没有配置模型返回 503，当天额度用完返回 429「今日额度已用完」。Wiki 还没有页面时直接返回提示，不调模型。
- 选页（1 次 JSON 调用）：给模型一份目录，内容是检索命中的最多 60 页加上总览页，命中不足 60 页时用最近更新的页面补足。模型返回 slug，只保留目录里有的，最多 5 个；一个都没有时取目录前 3 页。
- 回答（1 次调用）：给模型选中页面的正文，以及这些页面引用的原文段落（最多 4000 字），要求每个结论都标注 `[[页]]` 或 `[^资料:段]`，依据不足时直接说没有。
- 接口返回一个完整的 JSON `{answer, pages, cites, opId}`，前端在等待期间显示进度提示（094180f）。
- 提问记为一条 `ask` op，只用来计入每日额度，不能撤销；问答记录不单独存表。

**存为问答页**（`saveAnswer`，`POST /api/wiki/answers`）：slug 用 `q-` 加上问题，重名时加序号。页面类型是 `answer`，正文为「## 问题 / ## 回答」，记为一条可撤销的 `query_save` op。之后的摄入更新这一页时，仍然保留 answer 类型。

**MCP**（[`mcp/opc-radar/server.ts`](../../../../mcp/opc-radar/server.ts)）：新增只读工具 `wiki_search`（`q`、`kind`，最多返回 20 条 `{slug, kind, title, summary}`）和 `wiki_page`（每次 8000 字，带 `next_offset`、反向链接和出处）。`kb_search` 和 `kb_doc` 保留。服务说明引导调用方：有整理好的结论时优先用 Wiki，需要细节或原文时用 `kb_doc`。

## 备选方案

**召回只给 Wiki 页面。** spec 引用的评测里，只用 Wiki 得 0.64，比切段 RAG 的 0.72 还低；Wiki 加上它引用的原文得 0.79。所以召回一定附上原文依据，并在提示词里写明以原文为准。

**Wiki 没命中时返回空。** spec 要求 Wiki 为空或没有命中时，召回结果和原来完全一样，所以退回 `recallKb`。

**问 Wiki 用 SSE 流式返回。** spec 初稿是这么写的。094180f 改为一次性返回 JSON：`Llm` 和前端的 `apiPost` 都是整段返回，项目里也没有 SSE；前端改为显示进度提示。

## 影响

- 评审可以用上整理好的结论，同时始终附带原文；两者冲突时，模型被要求指出冲突。召回本身不调模型（扩写除外），没配模型时也照常工作。
- Wiki 页面和原文各有 1500 字预算，合计与原来 `recallKb` 的 2500 字相近，提示词不会因为多了 Wiki 而明显变长。
- 问 Wiki 每问一次要调 2 次模型，计入 Wiki 的每日额度，会和后台摄入抢额度；不是流式返回，长回答要等全部生成完才显示。
- 存为问答页之后，这一页会参与召回，还会获得额外加分；回答质量不好时，要靠撤销或删除来清理。

## 来源

- spec：[2026-11-17-llm-wiki-design.md](../../../../docs/superpowers/specs/2026-11-17-llm-wiki-design.md) 第 1、5 节；计划：[2026-11-17-llm-wiki.md](../../../../docs/superpowers/plans/2026-11-17-llm-wiki.md)（与 spec 的差异：提问改为 JSON）
- 提交：d023692、094180f、4245553、8ebff1d、5a181be、9580acd、ef9664f
- 代码：`packs/wiki/recall.ts`、`packs/wiki/ask.ts`（`askWiki`、`saveAnswer`）、`packs/kb/types.ts`（`KbRef.wiki`）、`packs/pm/advisor.ts`（`kbContext`）、`apps/server/wiki-api.ts`（`/api/wiki/ask`、`/api/wiki/answers`）、`mcp/opc-radar/server.ts`（`wiki_search`、`wiki_page`）
