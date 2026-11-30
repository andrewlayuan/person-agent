# Agent Note: 合规台账按判定增补，不覆盖手填内容；续办时按本次办结日重算到期日

Status: implemented

## 问题

产品变了，判定就要重跑。如果每次判定都重建事项列表，用户在台账里记的备案号、办结日期和备注都会丢；某个事项不再适用时直接删掉，记录也就没了。ICP 经营许可、等保测评这类有有效期的事项需要到期提醒，续办之后，提醒应当转到下一轮。

## 决策

- 迁移 11（[db.ts](../../../../packages/core/db.ts)）建了三张表：`cp_products`、`cp_assessments`、`cp_items`。每次判定往 `cp_assessments` 写一行，存答案、`prefilled`、`assess()` 完整输出的 JSON 快照和 `rules_version`。`cp_items` 有 `UNIQUE (product_id, item)` 约束，每个产品的每个事项只有一行。
- `assessAndMerge`（[store.ts](../../../../packs/compliance/store.ts)）在一个 `BEGIN IMMEDIATE` 事务里完成增补：
  - 判为 `required` / `maybe` 的事项做 upsert，只更新 `level` 和 `assessment_id`，并清掉 `stale`；状态、编号、日期、备注都不动。
  - 已在台账里、但新判定为 `na` 的事项，只把 `stale` 设为 1（状态已经是 `na` 的不标）。前端在这类行上显示「确认不适用 / 保留」：改成 `na` 必须填原因；`{ keep: true }` 清掉 `stale`。
- `updateItem` 的校验：状态只能是 todo / preparing / submitted / done / na；编号不超过 100 字（`REF_MAX`），不适用原因不超过 200 字（`NA_REASON_MAX`），备注不超过 2000 字（`NOTE_MAX`）；日期是非负安全整数，单位毫秒。
- 到期推算由 `nextDates`（[rules.ts](../../../../packs/compliance/rules.ts)）完成：
  - `icp_license` 的 `validity` 是 `{ years: 5, yearlyReminder: true }`：办结后 5 年到期，1 年后提醒年报。
  - `mlps` 只有 `yearlyReminder`：办结 1 年后提醒测评。
  - 第一次标为 done 时，`done_at` 未填就取当前时间；只有 `due_at` 和 `remind_at` 都为空，才按规则推算。
- 续办（8aaf52c）：事项以前办结过（`done_at` 非空）、当前不是 done、提醒已经触发（快到期或已逾期），这时再标为 done，就算新的一轮。办结日取本次填写的日期（未填取今天），按它重算 `due_at` 和 `remind_at`；请求里显式给出的日期优先。
- 提醒由 `alertOf`（[reminders.ts](../../../../packs/compliance/reminders.ts)）计算：在 `remind_at` 和 `due_at` 中取较早的一个非空值；已经过了算逾期，30 天以内（`REMIND_DAYS = 30`）算快到期；状态为 `na` 的不提醒。`GET /api/compliance/reminders` 汇总所有产品的提醒，逾期排在前面。产品列表带 `alerts` 数，顶部「合规」菜单的角标显示快到期和已逾期的总数。产品列表一次查出全部事项，再按产品分组（8aaf52c），不逐个产品去查。
- 判定成功后发一条记忆事件 `compliance_assess`（refType 为 `product`，payload 是必须办事项的中文名列表）。事件写入失败只记日志，不影响判定。

## 备选方案

**重新判定时重建或覆盖台账。** spec 的成功标准要求「重新判定只增补台账，用户手填的编号、日期、备注不丢」，实施计划也把这一条列为第一项审查重点。

**新判定为不适用的事项，直接删除或自动改成不适用。** spec 规定这类事项只标 `stale`、状态不变，由用户在台账里确认是改为不适用还是保留，这样一次判定不会清掉已经记下的编号和日期。

**续办时沿用原来的到期日。** 8aaf52c 之前，标为 done 时只有 `due_at` 和 `remind_at` 都为空才推算。续办之后旧日期还在，提醒就一直停在「已逾期」。现在改为按本次办结日重算。

## 影响

收益：台账成了跨越多次判定的长期记录，判定可以随时重跑；到期提醒不需要用户自己算日期。

代价：标了 stale 的事项要用户一条条处理，不确认就一直挂着。续办重算只在提醒已经触发时才生效；在提醒窗口之外提前续办，重新标 done 不会重算日期，要手动改。有有效期规则的事项目前只有两个。

## 来源

- spec：[2026-11-20-compliance-design.md](../../../../docs/superpowers/specs/2026-11-20-compliance-design.md) 第 4 节；计划：[2026-11-20-compliance.md](../../../../docs/superpowers/plans/2026-11-20-compliance.md)（审查重点第 1 条）
- 提交：675dab7、08a09f5、8aa9ce1、8aaf52c
- 代码：[store.ts](../../../../packs/compliance/store.ts)（`assessAndMerge`、`updateItem`、`listProducts`）、[reminders.ts](../../../../packs/compliance/reminders.ts)（`alertOf`、`listReminders`）、[rules.ts](../../../../packs/compliance/rules.ts)（`nextDates`）、[db.ts](../../../../packages/core/db.ts) 迁移 11
- 相关记录：[备案判定](2026-11-20-rule-based-filing-assessment.md)
