# Agent Note: PRD 转 HTML 原型：先出大纲再逐页生成，修改只重做计划内页面，每版存完整快照

Status: implemented

## 问题

我们想把 PRD 直接变成可点击的多页原型，用来发现遗漏的页面和流程。直接让模型生成有几个障碍：

- 单次模型输出上限是 8000 tokens，装不下一份多页 HTML。
- 模型自由发挥写出的页面风格不一致。
- 对话修改时整份重新生成，既慢，又可能改动用户没要求改的页面。
- 生成要经过多次模型调用，需要进度显示、失败重试和版本历史。

## 决策

**首次生成**（[`packs/proto/runner.ts`](../../../../packs/proto/runner.ts)、[`parse.ts`](../../../../packs/proto/parse.ts)、[`prompts.ts`](../../../../packs/proto/prompts.ts)）分三步：

1. **大纲。** 输入所选 PRD 版本的正文，超过 2.4 万字时截断并在提示词里注明。模型输出 JSON 大纲：product、device（phone/desktop）、theme（6 选 1）、nav、假数据 data、pages。JSON 解析失败时重试一次。`parseOutline` 尽量修正，不轻易拒绝：
   - 最多保留 10 页。提示词要求 3–10 页，解析时 1 页以上就接受。
   - 不合法或重复的 slug 按位置改名为 `p<序号>`，并同步更新 nav 和 links 里的引用。
   - device、theme 不合法时分别改用 desktop、blue。
   - data 超过 4KB 时整体丢弃。
2. **逐页生成。** 每页调用一次模型，`maxTokens` 6000，限时 180 秒，同一任务内最多 3 页并发。输入包括完整大纲、本页说明、外壳组件与交互属性说明（`COMPONENT_GUIDE`）和 PRD（最多 1.2 万字）。`extractPage` 取第一个 `<main>` 到最后一个 `</main>` 之间的内容：
   - 有 `<main` 却没有 `</main>`，视为被截断，要求模型精简后重试一次。
   - 没有 `<main>` 时，取 `<body>` 里的内容（对应模型输出了整份文档的情况）。
   - 两者都没有时，整段输出当作页面内容。
   - 结果交给白名单清理（见[原型隔离](2026-11-16-prototype-sandbox-isolation.md)），清理后超过 40KB 记为「页面过大」。
3. **收尾。**
   - 至少一页成功，版本就是 `done`，失败的页显示「此页生成失败」占位。全部失败，或拼装后的整份文档超过 400KB，记为 `error`。
   - 整个任务限时 8 分钟，到时还没完成的页记为「超时」。
   - 完成后记一条 `proto_create` 或 `proto_revise` 事件，交给记忆整理。
   - 每次写库都带 `status='running'` 条件，并先确认版本还在；评审被删后，任务静默结束。

**对话修改**：

- 修改基于当前查看的版本。模型先输出改动计划 JSON：一句话 note、完整的新大纲、需要重新生成的页面及每页的 change。输入是旧大纲，以及每页清理后 HTML 的前 300 字纯文本。
- 新大纲里新增的页面自动加入重做列表。
- 重做超过 10 页，或新大纲本身超过 10 页时，报「改动太大，建议按新 PRD 重新生成」。note 或页面列表为空时，报「没理解修改要求，请换个说法」。
- 计划内的页面带上当前 HTML 和 change 重新生成；其余页面从基础版本原样复制；新大纲里删掉的页面不再保留。
- 修改时的进度只统计重做的页面（4f00d5a）。
- 「按新 PRD 重新生成」完整走一遍首次生成流程，`request` 记为「按 PRD v{n} 重新生成」，旧版本都保留。

**版本与并发**（迁移 8，`pm_prototypes`，[`store.ts`](../../../../packs/proto/store.ts)）：

- 每个版本存一份完整快照：outline 和 pages 都是 JSON。另外记录 `base_version_n`（基于 PRD 的哪一版）、`from_n`（基于原型的哪一版）、`request`、`note`，以及 `progress`（stage 取值 queued、outline、plan、pages）。
- 版本号 n 取现有最大值加 1，不复用。每个评审最多保留 20 版，超出时删除 n>1 中最小的非 running 版本，v1 永久保留。
- 失败的版本「重试」时，在原来的 n 上改回 running 重新跑。
- 同一评审同时只允许一个 running 版本，否则返回 409「原型正在生成」。全站同时最多 2 个任务，多出的排队。对 running 或 error 状态的版本提修改，返回 409。
- 服务启动时，残留的 running 版本标为「服务重启，生成中断，请重试」。
- 有 running 版本时，前端面板每 2 秒轮询一次。PRD 有新版本时，面板会提示，并可以一键按新 PRD 重新生成。

## 备选方案

**一次输出整份多页原型。** spec 第 2 节否决了：单次输出上限 8000 tokens 装不下，所以改为先出大纲、再逐页生成。

**按 `finish_reason` 判断页面是否被截断。** spec 4.2 写作时 `llm.chat` 不返回 `finish_reason`，只能看结构。后来 a2192d8 给 `Llm` 加了能读取 `finish_reason` 的 `chatLong`，但原型页面仍然沿用结构判断。

**改动计划超过页数上限时，像首次生成一样静默截断。** `parsePlan` 的注释写明修改时不这么做，而是报「改动太大」，但没有写原因。按现有代码，如果截断，被截掉的页面不会进入新版本。

## 影响

收益：多页可以并行生成，部分页面失败时整份原型仍然可以预览；修改只重做相关页面，其余页面保持不变；每个旧版本都能直接切换、预览和下载。

代价：
- 完整生成一次大约要 10 万 tokens（spec 的估算），主要花在输入上，因为每页都要带上完整大纲和 PRD。
- 每版快照大约 30–80KB（spec 的估算），保留上限 20 版。
- 修改的质量依赖模型能否给出准确的改动计划；页面之间的一致性只靠新大纲来保证。
- 很长的 PRD 被截断后，后半部分不会体现在原型里。

## 来源

- spec：[2026-11-16-prd-prototype-design.md](../../../../docs/superpowers/specs/2026-11-16-prd-prototype-design.md) 第 2–4、8 节；计划：[2026-11-16-prd-prototype.md](../../../../docs/superpowers/plans/2026-11-16-prd-prototype.md)（「与 spec 的偏差」一节）
- 提交：87ae816、47497fa、ac9d44e、51274ea、b2d94c8、05891b9、4f00d5a、fddc58f、4aa6e71、a2192d8
- 代码：`packs/proto/runner.ts`（`generate`、`runFirst`、`makePage`、`runPages`、`revise`、`runRevise`、`retry`）；`packs/proto/parse.ts`（`parseOutline`、`parsePlan`、`extractPage`）；`packs/proto/store.ts`（`createVersion`、`restart`、`recover`）；`packs/proto/types.ts` 的 `PROTO_LIMITS`；`apps/server/proto-api.ts`；`apps/server/public/proto-panel.js`
