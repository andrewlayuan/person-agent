# Agent Note: 产品顾问长输出：篇幅上限翻倍，长度截断时自动续写并标注

Status: implemented

## 问题

多框架评审和 PRD 初稿经常写不下。原先的篇幅上限是：首版按 3000/4500 字撰写，`maxTokens` 6000/8000；改写 8000 tokens；回答 1500 字；需求和追问 4000 字；文档最长 4 万字；单次模型调用限时 300 秒。

更大的问题是，旧的 `Llm.chat` 只返回正文，丢掉了 `finish_reason`，调用方无从得知输出是否被长度截断。结果是，被截断的首版直接存成 v1；被截断的改写只要超过 200 字，也会成为一个看似完整的新版本。

## 决策

- **续写**：[`packages/core/llm.ts`](../../../../packages/core/llm.ts) 新增 `chatLong`。内部的 `complete()` 读取 `finish_reason`，值为 `length` 时，把已有输出作为一条 assistant 消息，再追加一条 user 消息，要求模型「从中断处直接接着写，不要重复已经写过的内容」，然后再调用一次。最多续写 `CONTINUE_MAX` 2 次，续写后仍是 `length` 时返回 `truncated: true`。`chat()` 的签名保持不变。
- **截断标注**：首版评审和追问都改用 `chatLong`。续写后仍被截断时，内容照常保存，不判失败：
  - 首版 v1 和改写版本的 `note` 写成 `TRUNC_NOTE`「输出达到上限，内容可能不完整」，覆盖模型给出的变更说明。
  - 回答末尾追加「（回答达到长度上限，可能不完整）」。
- **篇幅上限翻倍**（[`packs/pm/advisor.ts`](../../../../packs/pm/advisor.ts)、[`packs/pm/turn.ts`](../../../../packs/pm/turn.ts)）：
  - 需求和追问 `INPUT_MAX` 8000 字。
  - 首版按 6000 字撰写（4 个以上框架时 9000 字），`maxTokens` 12000/16000。
  - 改写 16000 tokens；回答 `ANSWER_MAX` 3000 字；文档 `DOC_MAX` 8 万字。
  - 单次模型调用超时 `LLM_TIMEOUT_MS` 10 分钟。
  - 请求体上限跟着翻倍，见[多轮对话与版本](../architecture/2026-11-10-pm-multiturn-versions.md)。
- **原型**：同一个提交把原型的 PRD 输入上限也翻了倍，大纲用 2.4 万字、单页用 1.2 万字（[`packs/proto/types.ts`](../../../../packs/proto/types.ts) 的 `PROTO_LIMITS`）。但原型页面生成没有改用 `chatLong`，仍然用 `chat` 加结构判断截断，见[原型生成](../architecture/2026-11-16-prd-prototype-generation.md)。

## 备选方案

**单次调用，不看 `finish_reason`。** 这是 a2192d8 之前的做法。被截断的首版直接存为 v1；被截断的改写只要超过 200 字就成为新版本。用户既看不出内容不完整，也没有机会让模型写完。

## 影响

收益：长文档大多能一次写完；没写完时，版本说明或回答末尾会明确标注，用户不会把残缺文档当成完整版本。

代价：
- 一次生成最多变成 3 次模型调用，耗时和 token 用量成倍增加，因此单次调用超时放宽到 10 分钟。
- 每次续写都要把已经写出的内容再作为输入发送一遍。
- 续写的衔接处可能重复，或者断句不自然：提示词要求不重复，但程序没有校验。
- 截断标注会覆盖模型自己给出的变更说明。

## 来源

- 提交：a2192d8（同时更新了 README 的「篇幅上限」一段）
- 代码：`packages/core/llm.ts` 的 `chatLong`、`complete`、`CONTINUE_MAX`；`packs/pm/advisor.ts` 的 `TRUNC_NOTE`、`TRUNC_ANSWER`、`run`、`runTurn`；`packs/pm/turn.ts` 的 `ANSWER_MAX`；`packs/proto/types.ts` 的 `PROTO_LIMITS`
