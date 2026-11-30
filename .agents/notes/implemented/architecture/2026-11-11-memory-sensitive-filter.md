# Agent Note: 敏感信息在写入记忆时过滤，事件日志只过滤附件摘录

Status: implemented

## 问题

记忆会被长期保存，并在之后的每次评审、分析里发给模型；画像和记忆还能通过 MCP 被外部 agent 读取。Key、手机号这类内容一旦进了记忆，就会被反复扩散。另一方面，事件日志要保留用户原话，整理器才能判断偏好，在记录事件时整段过滤会损失信号。

## 决策

`hasSensitive`（[sensitive.ts](../../../../packs/memory/sensitive.ts)）用四条正则判断：`sk-`/`ak-`/`pk-` 开头的 Key、11 位手机号、18 位身份证号、邮箱。它在**写入记忆的一端**生效：

- 整理器输出（`validateOps`，[consolidate.ts](../../../../packs/memory/consolidate.ts)）：记忆内容命中时丢弃这条操作；画像命中时整份画像都不改；操作理由和 `profile_reason` 命中时置空。
- 手动输入（[store.ts](../../../../packs/memory/store.ts) 的 `addMemory`、`updateMemory`、`setProfile`）：命中时返回 400「看起来包含敏感信息（如 Key、手机号），没有保存」。
- 正则覆盖不到的密码、住址，只靠整理提示词第 4 条「不记录任何密码、Key、手机号、身份证号、邮箱、住址」约束。

**事件日志写入端不过滤。** `recordEvent` 按原文保存 summary（≤300 字）和 payload（≤4KB），整理时作为 `<events>` 发给模型。唯一的例外是产品顾问附件摘录：`review_create`/`turn_*` 事件 payload 里的 `attachments[].excerpt`（前 200 字）在记录前由 `main.ts` 的 `scrubAttachments` 检查，命中就置空。附件设计在 2a5f2df 里写明了这样做的原因：现有敏感过滤只在整理器输出端，事件写入端没有。

技能（名称、场景、步骤等）不做敏感检查，无论是沉淀出来的还是手写的。

## 备选方案

<!-- agent-note: alternatives-not-recorded (补记的历史决策) -->

## 影响

- 收益：记忆、画像，以及通过 MCP 读出的内容不会带上这几类信息；事件日志保留原话，整理器能看到完整的上下文。
- 代价：原文里的手机号、邮箱会留在 `events` 表，并随整理请求发给模型。事件整理后最多再保留 180 天，「清空」会一并删除。
- 正则会误报：任何 18 位数字（如订单号）都会被当成身份证号，手动保存时返回 400，整理时那条记忆被丢弃。
- 正则会漏报：座机、带分隔符的号码、住址、密码都不在规则里。

## 来源

- spec：[2026-11-11-memory-design.md](../../../../docs/superpowers/specs/2026-11-11-memory-design.md) 4.3 第 4 条、4.4、第 6 节末；[2026-11-11-pm-attachments-design.md](../../../../docs/superpowers/specs/2026-11-11-pm-attachments-design.md) 第 6 节「历史检索与记忆」
- 提交：212369f、8c3fc01、d0ef9fa、da00777（理由置空）、2a5f2df
- 代码：[sensitive.ts](../../../../packs/memory/sensitive.ts)、[consolidate.ts](../../../../packs/memory/consolidate.ts) `validateOps`、[store.ts](../../../../packs/memory/store.ts) `cleanContent`/`setProfile`、[main.ts](../../../../apps/server/main.ts) `scrubAttachments`
