# Agent Note: 合规材料用模板骨架加逐章模型填写，缺项一律写成待填占位

Status: implemented

## 问题

判定完成后，用户还要准备隐私政策、用户协议、算法自评估报告这类材料。让模型一次写完整份材料，篇幅长，失败了只能整份重来；公司名、备案号、联系方式这些事实模型并不知道，很容易编出来，而编造的信息一旦提交或公示就有风险。没有配置模型时，至少引言、SDK 表、联系方式这类固定内容也应该能直接生成。

## 决策

- **资料**（[facts.ts](../../../../packs/compliance/facts.ts)）：
  - `ENTITY_FIELDS` 共 7 项，是所有产品共用的主体信息，存在 `cp_entity` 表里（只有一行，`id = 1`）。
  - `FACT_FIELDS` 共 11 项，是各产品自己的资料，存在 `cp_products.facts` 这一 JSON 列里，迁移 12 加入。
  - 字段清单本身就是校验规则：清单外的字段丢弃，空串视为未填。统一社会信用代码和邮箱有格式校验，日期须为合法的 `YYYY-MM-DD`；第三方 SDK 最多 30 行，名称必填，隐私政策链接只接受 https。
- **模板**（[templates.ts](../../../../packs/compliance/templates.ts) 汇总，类型定义在 `template-kit.ts`，数据分在 `templates-public.ts` 和 `templates-filing.ts`）：
  - 共 10 种材料，每种由若干章组成。章分两类：`fixed` 用 `render` 把模板文字和资料直接拼出来；`model` 带写作要点 `points`，交给模型写。章可以带 `when`，按问卷答案决定是否出现；`uses` 列出这一章用到的资料字段。
  - 版本号分两级：整体的 `TEMPLATES_VERSION` 和每种材料自己的 `version`。
  - `availability` 决定能否起草：必须已经有判定；材料的 `items` 为空时任何产品都能起草；否则要求 `items` 中至少有一项在最近一次判定里不是 `na`，不满足时提示「当前判定不需要这份材料」。
- **占位**：缺失的信息一律写成 `【待填：字段名】`，识别用 `PLACEHOLDER_RE`。固定章遇到缺字段直接写占位（`v()`）；对外名称没填时退回用产品名，不写占位。交给模型的资料 JSON 里，缺失的值本身就是占位。system 提示要求模型照抄占位，不编造公司信息、数据、认证、网址或承诺；条款编号只能用写作要点里给出的。
- **逐章生成**（[docs-gen.ts](../../../../packs/compliance/docs-gen.ts)）：
  - 每章调用一次 `llm.chat`，`temperature 0.3`，`maxTokens 2500`，不用 JSON 模式。
  - user 消息依次放 `<chapter>`（标题和要点）、`<facts>`（资料）、`<assessment>`（问卷答案的中文和判定理由）、`<product>`（产品名和描述）。各段里的尖括号换成全角；`<facts>` 里保留 `&`，好让网址原样可引。
  - 固定章重新生成不需要模型。模型章在未配置模型时返回 400 `NO_LLM`，调用失败返回 502。
- **输出清洗** `sanitizeChapter`：
  - 去掉代码围栏，删除一、二级标题行（三级及以下保留），去掉 NUL 字符。
  - 网址只保留在资料（主体信息和产品资料，含 SDK 各列）里出现过的；其余 Markdown 链接只留文字，裸网址直接删除。协议名不区分大小写，链接文字里的网址也一并处理。
  - 按码点截到 `CHAPTER_MAX = 6000` 字；截断处如果剩下半个占位，就把残片删掉。清洗后为空，返回 502「模型没有返回内容」。
- **导出**（[docs-export.ts](../../../../packs/compliance/docs-export.ts)）：
  - 支持 Markdown、单文件 HTML 和 Word 三种格式。HTML 的样式内联，用共享渲染器输出，占位渲染为黄色 `<mark>`。Word 由 HTML 经 LibreOffice（`convertHtmlToDocx`）转换，转换失败返回 422。
  - 已移除的章不导出；章标题按「一、二、三」编号。未定稿的材料带「草稿（未定稿）」提示，末尾固定附 `AI_NOTE`。
  - 文件名格式为 `{产品名}-{材料名}-{YYYYMMDD}`，日期按东八区。

## 备选方案

**截断时不管占位是否被截断。** 72553a8 之前就是这样。截断可能留下「【待填：公司」这样的半个占位，定稿检查认不出来，带着待填残片的材料也能定稿。

**只按小写协议匹配网址，链接文字原样保留。** 这也是 72553a8 之前的清洗。`HTTPS://` 开头的网址，以及写在 Markdown 链接文字里的网址，都能漏过清洗；现在两者都会处理。

## 影响

收益：事实性内容只来自用户资料，缺什么在全文里一眼就能看到，有占位时不能定稿。按章生成，失败了只重试那一章。没有配置模型时，固定章照常可用。

代价：一份材料要调用模型很多次。模型不能用一、二级标题组织内容，只能用 `###`。法规原文链接这类资料里没有的网址，即使是对的也会被删掉。改动模板文字必须同时提升版本号，否则已有章节不会被标为需要更新。

## 来源

- spec：[2026-11-20-compliance-docs-design.md](../../../../docs/superpowers/specs/2026-11-20-compliance-docs-design.md) 第 1–4、8 节；计划：[2026-11-20-compliance-docs.md](../../../../docs/superpowers/plans/2026-11-20-compliance-docs.md)
- 提交：3b47e9e、0a0bc2f、c59d0cd、d25acc7、08b506d、2c429c7、72553a8
- 代码：[facts.ts](../../../../packs/compliance/facts.ts)、[template-kit.ts](../../../../packs/compliance/template-kit.ts)、[templates.ts](../../../../packs/compliance/templates.ts)、[docs-gen.ts](../../../../packs/compliance/docs-gen.ts)（`chapterMessages`、`sanitizeChapter`、`allowedUrls`）、[docs-export.ts](../../../../packs/compliance/docs-export.ts)、[compliance-docs-api.ts](../../../../apps/server/compliance-docs-api.ts)（`generateRoute`）
- 相关记录：[章级版本与生成并发](2026-11-20-compliance-doc-chapter-revisions.md)、[共享 Markdown→HTML 渲染](../architecture/2026-11-20-shared-markdown-html-renderer.md)
