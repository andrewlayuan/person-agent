# Agent Note: 备案判定由规则表确定性给出，模型只做问卷预填与灰色事项解释

Status: implemented

## 问题

一人公司上线前要知道该办哪些备案、登记和自查事项，依据是哪条法规、什么时候办。如果让模型直接下结论，同样的产品可能每次得到不同的清单，依据条款也可能是编的；完全手填问卷又费时，判为「可能需要」的事项，用户也不知道为什么可能需要、该去问谁。

## 决策

- 事项目录和问卷都写在 [rules.ts](../../../../packs/compliance/rules.ts) 里。`CATALOG` 共 17 项，每项有 id、中文名、主管部门、依据、办理时点、`timingOrder`、官方链接，有有效期的另带 `validity`。`QUESTIONS` 共 14 题，分单选和多选；`exclusive` 标出互斥选项；`ai_output`、`ai_media` 通过 `dependsOn` 设置，只有 `ai_use` 取相应值时才必答。规则版本为 `RULES_VERSION = 1`，问卷和规则共用这个版本号。
- `assess(answers)` 是纯函数。它为每个事项给出 `required` / `maybe` / `na` 和规则生成的中文 `reasons`，另外输出 `social`（舆论属性的推导结论和理由）和 `notes`（仅内部使用、有境外用户、使用境外模型 API 时的提示）。舆论属性不让用户勾选，而是从 `social` 题推导：选了发帖评论、公开主页、群聊或直播中的任意一项，即判为具有舆论属性。
- 依据、办理时点和官方链接只来自 `CATALOG`。链接必须是 https，域名在固定名单内，由 `rules.test.ts` 校验。条款号逐条对照原文核对后才写进去，没核对的只写法规名；核对结果记在 09d1ea4 的提交说明里。
- 判定接口 `POST /api/compliance/products/:id/assess` 先比对请求里的 `version`，与 `RULES_VERSION` 不一致时返回 409「问卷已更新，请刷新」。答案经 `validateAnswers` 校验，缺题或有非法选项时返回 400，响应里带 `missing` / `invalid`，不做部分判定。前端收到 409 后立即重新拉取 `meta` 并重绘问卷，用户填到一半的答案保留（db67b88）。
- 模型只在两处使用，都在 [prefill.ts](../../../../packs/compliance/prefill.ts) 里：
  - **预填**：产品名称和描述放在 `<product>` 标签内，其中出现的同名标签会被转义；模型按 `{answers, basis}` 格式输出。服务端用 `validOption` 逐题校验，丢弃选项外的值和没有依据的题；依据去掉网址，截到 `BASIS_MAX = 200` 字。接口只返回建议，不写库。前端只填用户还没答的题，标上「AI 预填」并显示依据；这些题全部逐题确认后，「判定」按钮才可用。判定时，AI 填过的题 id 记入 `cp_assessments.prefilled`。产品描述为空时，接口直接返回 400「请先填写产品描述，再用 AI 预填」，不调用模型（8aaf52c）。
  - **解释**：只对台账里 `level = maybe` 的事项开放。把事项的依据、办理时点、触发理由和产品材料交给模型，要求输出纯文本；结果去掉网址，截到 `EXPLAIN_MAX = 600` 字，存进 `cp_items.explain`。
  - 未配置模型时这两个接口返回 400，模型调用失败统一返回 502（`viaLlm`）。问卷和判定都不受影响。
- 页面固定显示 `NOTICE`：「结果为自查参考，以属地主管部门口径为准。」可以从产品顾问的评审新建产品，此时产品描述取评审输入的原文（`createProduct` 的 `reviewId` 参数）；评审页上有「做合规自查」入口（4962adf）。
- 网信办的备案入口自 2026-11-09 起统一为「互联网新技术新应用信息服务备案系统」。`genai_filing`、`algo_filing` 的链接改为指向这个系统和它的上线通告，旧系统名不再出现（cc7a911，`rules.test.ts` 有对应用例）。
- 与 spec 不同的地方（09d1ea4 提交说明里写明了这是有意偏离）：`anthro_assess` 只要上线拟人化服务就判为 `required`，用户规模达到门槛只作为追加理由；`model_disclosure` 也覆盖自研模型；spec 表里 `genai_filing` 占了两行，所以目录实际是 17 项。

## 备选方案

**由模型直接判定，或由模型生成依据。** spec 的成功标准要求：同样的问卷答案永远得到同样的事项清单，规则全部有测试覆盖；依据来自代码里的事项目录，不由模型生成。错误处理一节也写明「判定不依赖模型」。

**让用户直接勾选「具有舆论属性或社会动员能力」。** spec 第 2 节明确不这样做，改为从问卷里的社区类功能推导，并要求把推导结论和理由写进判定结果。spec 没有写其他原因。

**收到 409 时把问卷元数据置空。** 这是 db67b88 之前的前端做法。元数据置空后，用户点任何选项都会报错，只能刷新页面。

## 影响

收益：判定结果确定、可测、不需要联网。`rules.test.ts` 用典型画像和边界情况（二次加工、仅内部使用、境外模型 API、拟人化门槛）覆盖判定，并检查每个事项至少被一个画像触发、同样的输入得到同样的结果；模型出错或没有配置时，判定照常可用。

代价：法规或主管部门口径一变，就得改代码并提升 `RULES_VERSION`，正打开着的页面会收到 409，重新载入问卷。目录只覆盖这 17 项，境外法规只给一句提示。舆论属性的推导比较粗：选了任意一项公开传播功能就判为「是」。

## 来源

- spec：[2026-11-20-compliance-design.md](../../../../docs/superpowers/specs/2026-11-20-compliance-design.md) 第 1、2、3、7、11 节；计划：[2026-11-20-compliance.md](../../../../docs/superpowers/plans/2026-11-20-compliance.md)
- 提交：09d1ea4、08a09f5、8aa9ce1、7aa2a15、4962adf、db67b88、8aaf52c、cc7a911
- 代码：[rules.ts](../../../../packs/compliance/rules.ts)（`QUESTIONS`、`CATALOG`、`validateAnswers`、`assess`）、[prefill.ts](../../../../packs/compliance/prefill.ts)、[compliance-api.ts](../../../../apps/server/compliance-api.ts)（`assessRoute`、`prefillRoute`、`explainRoute`）、[compliance.js](../../../../apps/server/public/compliance.js)（`prefill`、`submitAssess`）
