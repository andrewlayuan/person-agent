# Agent Note: 知识库查询扩写：用模型补同义召回，而不是向量检索

Status: implemented

## 问题

知识库和 Wiki 的召回都只靠 FTS5 trigram 做字面匹配。问「怎么收费」，标题为「价格策略」的段落就找不到；两字词（「合同」「周报」）凑不出三元组，根本进不了索引查询。DeepSeek 没有向量接口，项目也不想为此引入新服务或新依赖。

## 决策

**扩写器**（[`packs/kb/expand.ts`](../../../../packs/kb/expand.ts) `KbExpander`）：在检索前让模型把问题改写成一组检索词，包括同义说法、上位或下位概念、缩写和中英文对照。

- 提示词里附上知识库标题和目录路径，最多 200 个、每个截 40 字，问题截 400 字，全部经过 `fence` 中和。模型只能输出 JSON `{"terms":[…]}`。
- `cleanTerms` 校验输出：做 NFKC 并转小写，去掉首尾标点，但保留 C++、C#、.NET 这类写法（c576529）。每个词 2–20 字；与原问题相同或被原问题包含的去掉；去重后最多保留 12 个。
- 缓存（迁移 15）：`kb_expand` 以「问题经 NFKC、小写、去空白后的 sha256」为键，保存 7 天，最多 2000 条，写入时淘汰最旧的。模型成功返回但没有合格词时，空结果也照样缓存。
- 每日次数：每次调用模型都在 `kb_expand_calls` 记一行，失败也记；这张表只保留 30 天。当天（本地 0 点起）的行数，加上正在进行中的调用数，达到上限时返回 `skip`。在途调用也算进去，否则并发的不同问题会一起越过上限（c576529）。同一个问题并发请求时，共享同一个在途 Promise，只调一次模型。
- 开关（[`packages/core/config.ts`](../../../../packages/core/config.ts)）：`OPC_KB_EXPAND=off` 关闭，默认开；`OPC_KB_EXPAND_DAILY_CALLS` 默认 100，范围 0–10000，0 等同关闭。没有配置模型时返回 `off`。问题去掉标点后不足 2 字，或者知识库没有 ready 条目且 Wiki 没有页面时，返回 `skip`，不调模型。
- 超时兜底：评审和追问等 8 秒，页面上的智能搜索等 15 秒。超时就返回 `fail`，按原问题检索；后台那次调用照常结束并写入缓存，下次同样的问题可以直接用。

**打分规则**（ba926d2，[`packs/kb/search.ts`](../../../../packs/kb/search.ts)、[`packs/wiki/recall.ts`](../../../../packs/wiki/recall.ts)）：召回函数增加可选参数 `extra`，不传时与原来逐条一致；MCP 和普通页面搜索都不传。

- 候选：FTS 表达式是「原问题三元组 OR 扩写词中 3 字及以上的整词短语」，每个词都加双引号并转义，只按字面匹配。
- 两字扩写词：最多取 8 个，额外走一次 `LIKE` 补候选（`kb_chunks` 最多 50 行，Wiki 最多 20 行），参数绑定，并转义 `%`、`_`、`\`。
- 分数是「命中的三元组数 + 2 × 命中的扩写词数」。命中 `min(2, 三元组数)` 个三元组，**或者**命中 1 个扩写词，就算相关。每篇段数、总段数和字数预算都不变。
- 页面智能搜索的排序稍有不同：原本就搜得到的段落固定加 3 分，再加「2 × 扩写词命中数」。

**接入**（ade405c）：`advisor.ts` 的 `hooks.kb` 改成异步。[`apps/server/main.ts`](../../../../apps/server/main.ts) 里注入的是 `kb: async (q) => recallWiki(db, q, (await kbExpander.expand(q)).terms)`。页面上 `GET /api/kb/docs?q=…&smart=1` 返回 `{hits, terms, source, reason?}`，前端会显示「已按这些说法搜索：…」，`skip`、`off`、`fail` 时说明原因，并保留普通搜索的结果。评审的 `context_refs` 不变，只记引用到的段落或页面。

## 备选方案

**向量检索或本地模型。** spec 明确不做：DeepSeek 没有向量接口，项目也不引入新服务和新依赖，选了查询扩写（spec 开头与第 7 节）。

**两字扩写词也走 trigram。** trigram 匹配不到两字词，所以两字词改为对候选做内存匹配，再加一次有上限的 `LIKE` 补查。

**每日额度只统计已经落库的调用。** c576529 之前就是这样：几个不同的问题同时扩写时，各自都看到额度还没用完，结果一起越过上限。现在把在途的调用一并算上。

**校验检索词时把首尾标点全部去掉。** 这样会把「C++」「C#」「.NET」变成「c」「net」之类的词，c576529 改成保留它们。

**人工维护同义词表。** spec 只把它列为本期不做，没有写原因。

## 影响

- 不加服务、不加依赖，就补上了「意思相近、字面不同」的召回；评审最多多等 8 秒，超时就退回原方式，不会因此失败。
- 每个新问题都要调一次模型，每天有次数上限；缓存只对完全相同的问题（规范化之后）生效。
- 扩写词命中 1 个就算相关，召回面变宽了，扩写不准时可能混进不相关的段落；排序上仍然让同时命中原问题三元组的段落靠前。
- 扩写结果只当作字面检索词使用，进 SQL 一律参数绑定，模型输出没有办法变成 FTS 语法或 `LIKE` 通配符。

## 来源

- spec：[2026-11-24-kb-expand-import-export-design.md](../../../../docs/superpowers/specs/2026-11-24-kb-expand-import-export-design.md) 第 2、5、7 节；计划：[2026-11-24-kb-expand-import-export.md](../../../../docs/superpowers/plans/2026-11-24-kb-expand-import-export.md)
- 提交：d8a4cf4、95606dd、ba926d2、ade405c、c576529
- 代码：`packs/kb/expand.ts`（`EXPAND`、`cleanTerms`、`KbExpander.expand`）、`packs/kb/search.ts`（`normExtra`、`ftsExpr`、`likeTerms`、`recallKb`、`searchKb`）、`packs/wiki/recall.ts`、`packages/core/db.ts`（迁移 15）、`apps/server/kb-api.ts`（`smart=1`）
- 相关记录：[树状知识库](2026-11-12-tree-knowledge-base.md)、[Wiki 召回与问 Wiki](2026-11-17-wiki-recall-and-ask.md)
