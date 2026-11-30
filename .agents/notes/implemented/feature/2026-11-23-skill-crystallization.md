# Agent Note: 技能由模型从事件里归纳，规则校验证据并保护手改

Status: implemented

## 问题

记忆记住了「你是谁、偏好什么」，没记住「你是怎么干活的」。同一个套路会反复出现在评审、追问、改写里，但每次都要从头说。让模型从操作记录里归纳工作方法可以解决这个问题，但模型容易凭空写出空泛的方法；用户自己改过的技能也不能被下一次沉淀覆盖。沉淀还要花模型调用，需要限次。

## 决策

**存储**（迁移 14，[skills.ts](../../../../packs/memory/skills.ts)）。`skills` 表存名称（8–40 字）、何时用（20–200 字）、步骤（2–8 条，每条 ≤200 字）、注意（0–5 条，每条 ≤120 字）、示例（≤600 字），以及 `source`、`status`（candidate/active/retired）、`manual`、`pending`、`uses`/`hits`。最多 40 条（包括候选和停用）。`skill_revisions` 每个技能保留最近 20 个版本；`skill_runs` 每次沉淀记一行，作为事件游标、每日计数和运行记录。

**何时跑**（`crystalSkip`，[crystallize.ts](../../../../packs/memory/crystallize.ts)）。按顺序检查：

1. 当日 `skill_runs` 行数不少于 `OPC_SKILL_DAILY_CALLS`（默认 12，范围 0–1000，失败也算一次）时不跑。
2. 游标是最近一次**成功完成**的运行（`error IS NULL AND finished_at IS NOT NULL`）的 `upto_event`。之后没有新事件就不跑。
3. 自动触发时还要求距上次成功满 3 天，且游标之后新增事件不少于 20 条。

`SkillKeeper.notify()` 由记忆整理结束后的 `after` 钩子调用；「立即沉淀」（`POST /api/memory/skills/crystallize`）跳过第 3 步，其余条件不满足时返回 409 并说明原因，满足时后台运行并返回 202。`OPC_SKILLS=off`、未配置模型或每日次数为 0 时不沉淀。

**怎么跑**。取最近 180 天里最新的 120 条事件（含已整理的），只用 summary（截到 300 字），连同现有技能的名称和场景一起放进 `<events>`/`<skills>`，调用一次模型（maxTokens 3000）。提示词要求：只归纳在多次操作中反复出现的做法，用建议的口吻，不写「总是」「必须」；每个技能带 `evidence: [{id, quote}]`；最多 5 个。

**规则校验**（`validateCrystals`）。

- 字段按 `validateSkill` 校验，不合法丢弃。
- 证据：quote 去空白后至少 2 字，并逐字出现在对应 id 事件的 summary 里，至少覆盖 2 条不同的事件；不满足就丢弃。证据摘要写进版本说明。
- 名称按 NFKC、小写、去空白与标点归一化。与已有技能同名时：已停用的丢弃（不复活）；手改过（`manual=1`）的不覆盖，暂存到 `pending`，页面显示「有新版可参考」，由用户采用或忽略；其余写一个新版本。同一次输出里重名的只取第一个。
- 每次最多新增 5 个、更新 5 个；总数到 40 后新增计入丢弃。
- 新增的技能进入「候选」，用户采纳后才参与[召回](2026-11-23-skill-recall.md)。

**写库**。在一个事务里，按**写库时**的最新技能列表重新跑一遍归并。内容与当前相同的更新不写版本；暂存内容与当前相同时不写 `pending`。写库出错时记入这次运行的 error，游标不前进。手动编辑、回退都会置 `manual = 1`，之后自动流程不再覆盖。

## 备选方案

**自动启用沉淀出的技能。** spec 第 9 节把「定时自动采纳」排除在本期之外，一律人工采纳。计划的「风险」一节写明，模型归纳容易写出空泛技能，要靠证据逐字校验加人工采纳挡一道。

**复用 Wiki 的每日计数，或另建 `meta` 表计数。** spec 5.1 原想复用 `OPC_WIKI_DAILY_CALLS` 那套计数，计划第一版要存 `meta` 表。d8e51b7 改为直接数 `skill_runs` 当天的行数，失败也算，避免反复重试刷调用。

**以「未整理事件 ≥ 20」为门槛。** spec 5.1 和计划第一版是这么写的。d8e51b7 把计划改为「上次成功后新增事件 ≥ 20」，提交没有说明原因。

**按调用模型前的快照归并、逐条建技能。** 2e7ac8f 用调用模型前读到的技能列表做归并，每个新技能各开一个事务。3d9296a 指出，等模型的这段时间里，用户可能手改、停用、删除技能，或新建同名技能；于是改成在写库事务里按最新状态重新归并。

**未完成的运行也算成功。** 2e7ac8f 的游标只看 `error IS NULL`。进程中途崩溃留下的未完成记录也会被当成「上次成功」：游标退回 0，自动沉淀还要从它的开始时间起再等满 3 天。3d9296a 加上了 `finished_at IS NOT NULL`。

**内容没变也写版本。** 2e7ac8f 的 `updateSkill` 每次都写一个新版本，重复沉淀会刷出相同的版本。3d9296a 改为内容相同时不写版本。

## 影响

- 收益：凭空捏造的技能进不了库；用户改过、停用过的技能不会被悄悄覆盖或复活；每天的模型调用次数有上限。
- 证据只校验摘要里的字面片段，不校验这个方法真的成立；质量最终靠人工采纳把关。
- 事件窗口里包含已整理的事件，相邻两次沉淀会看到大量相同的材料。
- 最近一次运行的结果（`SkillKeeper.last`）只存在进程里，重启后页面只能看到 `skill_runs` 里的记录。
- 「清空」记忆不删技能和运行记录。

## 来源

- spec：[2026-11-23-skills-profile-design.md](../../../../docs/superpowers/specs/2026-11-23-skills-profile-design.md) 第 4、5、9 节；计划 [2026-11-23-skills-profile.md](../../../../docs/superpowers/plans/2026-11-23-skills-profile.md) Task 2、3 与「风险」
- 提交：e777fb1、2e7ac8f、d8e51b7、86801be、18e884f、3d9296a、5fc6bb8
- 代码：[crystallize.ts](../../../../packs/memory/crystallize.ts)（`CRYSTAL`、`crystalSkip`、`validateCrystals`、`crystallize`、`SkillKeeper`）、[skills.ts](../../../../packs/memory/skills.ts)（`SKILL_LIMITS`、`applySkillUpdate`、`acceptPending`）、[memory-api.ts](../../../../apps/server/memory-api.ts)、[db.ts](../../../../packages/core/db.ts) 迁移 14、[config.ts](../../../../packages/core/config.ts)
