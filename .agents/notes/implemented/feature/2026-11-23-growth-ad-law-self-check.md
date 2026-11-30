# Agent Note: 运营文案发布前用确定性规则自查，AI 复核只出建议；保留按前后文跨版本延续

Status: implemented

## 问题

营销文案里的极限用语、疗效和收益承诺等说法有法律风险，发布前需要检查，而且要求敏感词检查 100% 判对。如果交给模型判断，每次结果可能不同，需要联网、要花钱，还可能引用文案里根本没有的句子。固定词表又会误报，比如「第一步」「最新版本」；对「100% 开源」这类事实陈述，用户需要能写下理由予以保留，并且文案改动后这个保留不能转移到别处去。

## 决策

- **本地自查** `check(platform, fields, ctx, kept)`（[checker.ts](../../../../packs/growth/checker.ts)）是纯函数，不读数据库、不调用模型。每次读取文案时都按当前上下文重新计算，结果不入库。
- **规则**：`RULE_DEFS` 共 9 条。
  - `superlative`、`absolute`、`medical`、`finance` 固定为「必须改」。
  - `minors`、`ai_overclaim` 在上下文 `ctx.minors` / `ctx.ai` 为真时是「必须改」，否则是「注意」。
  - `price`、`disparage`、`data` 为「注意」。
  - 每条规则都有 `label`、`basis`、`reason`、`words`（词表摘要，供提示词和界面使用）、正则和替换建议。部分规则带 `unless`：同一段文本里只要出现条件词或出处词，整条规则在这段文本里就不报。易误报的说法用前瞻排除，例如「第一步」「最好先」「最大化」「唯一标识」。
  - 条款号只写文件头注释里列出的、核对过的条款（查询日期 2026-11-23）；`absolute` 和 `ai_overclaim` 没有直接对应的条款，只写法规名。
- **命中**：同一位置有多条规则命中时，保留级别高的；级别相同时，保留跨度长的。位置按码点计算。命中的 `key` 格式为 `${rule}:${path}:${text}:${同字段内第几次出现}`。
- **上下文** `contextFor`（[store.ts](../../../../packs/growth/store.ts)）读取关联合规产品最近一次的判定：问卷 `minors` 为 `maybe` / `mainly` 时，`minors` 为真；收费方式含 `paid` / `ads` / `commerce` 时，`paid` 为真（只影响生成提示词）。`ai` 的判断是看判定结果里有没有出现 `aigc_label`、`model_disclosure`、`genai_filing`、`genai_register` 中的任一项。没有关联产品、产品没判定过或已删除时，三个标志都为假。
- **样例集**：[fixtures.ts](../../../../packs/growth/fixtures.ts) 目前有 74 条，其中反例 30 条。`checker.test.ts` 要求每一条的命中集合（规则加原文）完全一致，总数不少于 60 条、反例不少于 25 条、每条规则至少 3 条正例。新增或修改规则时必须同步补样例。
- **AI 复核**（[review.ts](../../../../packs/growth/review.ts)）：
  - 调用 `llm.chat`，参数为 `json: true`、`temperature 0.2`、`maxTokens 1500`。只让模型找词表查不到的语境问题，比如暗示疗效、变相贬低、制造焦虑、把功能写成承诺、虚构评价或数据；同时把本地已经命中的位置告诉它，避免重复。文案放在 `<copy>` 里，`unfence` 去掉其中的边界标签。
  - `cleanReview` 清洗模型输出：最多 10 条；`quote` 长 2–80 字，必须逐字出现在 `renderCopy` 全文里，不能与本地命中的原文相同，也不能重复；`issue` 和 `suggestion` 去掉网址后，分别截到 120 字和 200 字。输出不是合法 JSON 时按 0 条处理。
  - 复核结果只作为建议，不拦定稿。
- **复核结果的存放**：
  - 结果存在发起复核的那个版本上（`saveReview`）。如果复核期间当前版本已经更新、而且还没有更近的复核，就把 `quote` 仍在当前文案里的条目同步到当前版本。
  - 写新版本时（`writeRevision`），手改和替换继承上一版的复核条目，回退继承被回退的那个版本的条目，都只留 `quote` 仍在新文案里的；生成不继承。`review_base` 记录复核实际基于的版本，界面据此显示「AI 复核基于 vN」。
- **替换** `replaceHits`：
  - `baseRev` 必须等于当前版本，服务端重新计算命中，按 `key` 找到每一处要替换的位置。找不到对应命中或替换文字为空，返回 409；同一个 `key` 提交两次，返回 400「替换内容不对」。
  - 同一字段内从后往前替换，最后写一个 `replace` 版本。
- **保留** `keepHit`：理由 1–200 字，只能保留当前确实存在的命中，传空串表示取消保留。写新版本时由 `carryKept` 把旧的保留带过来：
  - 候选是规则、原文都相同，字段也相同（忽略数组下标）的新命中。
  - 从中挑前后各 10 个字重合最多的一处；重合至少 2 个字，或者同一字段里只有这一个候选，才延续保留。
  - 对不上的保留丢弃，需要用户重新确认。
- 自查面板顶部和导出末尾固定显示 `AI_NOTICE`，提醒用户发布时使用平台的「AI 生成」声明功能。

## 备选方案

**由模型做合规判断，并拦住定稿。** spec 的成功标准要求：规则自查结果确定、离线可用、不花模型调用，样例集 100% 判对；模型只给「建议」、不拦定稿，引用的原文片段必须真实存在，否则丢弃。

**保留只按 `key` 生效。** 这是 spec 第 6.3 节的初版，16ea77a 照此实现。`key` 里带有「第几次出现」的序号：在前面插入同一个词，保留就会落到没审过的新命中上；标签前移、数组下标变了，保留就丢了。0ef0ceb 改为按前后文匹配，3d7ed31 同步了 spec。

**每个新版本都继承上一版的复核。** 这是 spec 第 6.4 节的初版。回退写入的是目标版本的字段，所以 0ef0ceb 改为回退时继承目标版本的复核；生成的是新内容，不继承任何复核。

**允许替换时重复提交同一个 `key`。** 0ef0ceb 之前，同一处会被替换两次，把文本改坏（store.test.ts「替换：同一个 key 提交两次 400，不改坏文本」）。

## 影响

收益：自查结果可复现、离线可用、不花钱，靠样例集防止规则回归；同一个词在不同产品下能按未成年人、AI 上下文调整级别；AI 复核的每条建议都能在原文里找到出处。

代价：词表加正则必然有漏报和误报，`unless` 只要同一段文本里出现条件词就整条规则不报，判断比较粗。文案改动后，对不上前后文的保留要重新确认。每次读取投放（包括列表）都要对所有文案重新跑一遍自查。按当前代码，`assess()` 返回的是全部 17 个事项（含 `na`），所以只要关联的产品判定过，`ai` 就为真，`ai_overclaim` 对所有已判定的产品都是「必须改」。这与 spec 第 2.1 节「判定事项含……」的本意不一致。

## 来源

- spec：[2026-11-23-growth-copy-design.md](../../../../docs/superpowers/specs/2026-11-23-growth-copy-design.md) 第 1、2.1、5、6.2–6.4、7、10 节；计划：[2026-11-23-growth-copy.md](../../../../docs/superpowers/plans/2026-11-23-growth-copy.md)
- 提交：63a8028、16ea77a、bf96642、73bffed、0ef0ceb、3d7ed31
- 代码：[checker.ts](../../../../packs/growth/checker.ts)（`RULE_DEFS`、`scan`、`check`、`carryKept`、`AI_NOTICE`）、[fixtures.ts](../../../../packs/growth/fixtures.ts)、[review.ts](../../../../packs/growth/review.ts)（`buildReviewMessages`、`cleanReview`）、[store.ts](../../../../packs/growth/store.ts)（`contextFor`、`writeRevision`、`replaceHits`、`keepHit`、`saveReview`）
- 相关记录：[多平台文案](2026-11-23-growth-multi-platform-copy.md)、[备案判定](2026-11-20-rule-based-filing-assessment.md)
