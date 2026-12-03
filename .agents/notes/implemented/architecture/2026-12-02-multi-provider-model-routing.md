# Agent Note: 多厂商模型与按任务路由

Status: implemented

## 问题

全站原来只有一个 `Llm` 实例和一个全局思考开关（见 [默认模型改为 deepseek-flash](../process/2026-11-17-default-model-deepseek-flash.md)）。批量任务（情报分析、翻译、小结）要快、要便宜；产品评审首版和后续的红队批评要推理质量。只有一个全局开关，就只能二选一。用户要求接入 Kimi、智谱、千问最强的推理模型和 flash 模型，并按任务选择。

四家都号称兼容 OpenAI 接口，但请求参数不一致，同一份请求体发给不同厂商会报错或被静默忽略：

- Kimi K3 系列：思考关不掉，推理强度用顶层 `reasoning_effort`；输出上限用 `max_completion_tokens`；`temperature` 为固定值，建议不传；多轮对话要原样带回 `reasoning_content`。
- 智谱 GLM-5.3：必须传 `thinking: {type: "enabled"}`，传 `disabled` 直接报错；`glm-5.3` 只收文本。
- 千问：用 `enable_thinking` 开关思考；思考时 `max_tokens` 只接受 1–32768。

## 决策

- **方言放在 `Llm` 里**（`packages/core/llm.ts`）：`LlmOptions` 新增 `dialect`（`deepseek` / `kimi` / `zhipu` / `qwen`，缺省 `deepseek`）、`effort`（`low` / `high` / `max` / `null`）、`keyEnv`、`vision`。导出的 `requestBody()` 按方言组装请求体，调用方的 `chat` / `chatLong` / `json` 接口不变。DeepSeek 方言的请求体与改动前完全一致。
- **思考额度与超时**：思考和回答共用输出上限，所以思考调用在调用方给的上限之上加 `REASONING_HEADROOM`（low 4000 / high 12000 / max 24000），封顶 131072（智谱上限）。超时取调用方超时的 3 倍，至少 3 分钟。
- **思考阶段用完上限**：此时 `content` 为 `null` 且 `finish_reason=length`，按空正文交给 `chatLong` 续写，不再报「格式异常」。Kimi 续写时把上一段的 `reasoning_content` 带回；其他方言在发送前去掉这个字段。
- **注册表与路由**（`packages/core/models.ts`）：
  - `PROVIDERS`：各厂商的 base URL 和密钥变量名。
  - `CATALOG`：已对照官方文档核实的型号，以及是否收图片。
  - `TASKS`：各任务的默认档位，`default` 为 flash，`pm_review` 和 `pm_critique` 为 reason。
  - `Models`：按任务给出 `Llm`。同一型号和强度共用一个实例，因此 `OPC_LLM_CONCURRENCY` 按模型分别计数。
- **配置**：
  - `OPC_MODEL_FLASH` 默认为 `deepseek:` 加 `OPC_LLM_MODEL`；`OPC_MODEL_REASON` 默认为空。
  - `OPC_MODEL_<TASK>` 可以写 `厂商:型号`、`flash` 或 `reason`；`OPC_REASONING_EFFORT` 默认 `high`。
  - DeepSeek 继续使用 `OPC_LLM_BASE_URL` 和 `OPC_LLM_THINKING`；在推理档时开启思考。
- **回退**：没配推理模型，或选中厂商缺少密钥时，该任务用 flash 模型，并在 `status().note` 和启动日志里写明原因，服务照常启动。flash 档的千问关闭思考；Kimi 和智谱关不掉思考，按 `low` 强度。
- **接入点**：
  - `Radar` 接受外部传入的 `llm`，不传时用 `new Models(cfg.models).flash`，这样 CLI 和服务一致。
  - 产品顾问通过 `hooks.llmFor('pm_review')` 取首版的写作模型；智能匹配、追问和改写仍用 flash。带图片而写作模型 `vision === false` 时，首版回退到 flash。
  - `/api/meta` 的 `llm.routes` 列出各任务实际使用的模型。

## 备选方案

**保持单一全局模型，用 `OPC_LLM_THINKING=on` 全局开思考。** 旧记录已写明代价：思考 token 占用输出上限，长文档和续写会被挤掉篇幅；批量任务还会变慢、变贵。此外这条路只能用 DeepSeek，接不了其他厂商。

**Kimi 的 flash 档用 `kimi-k3.1-pro-highspeed`。** 官方定价页显示，highspeed 只是速度约为 3 倍，价格是 K3.1 Pro 的 2 倍，不是轻量模型。拿它跑批量分析会显著增加成本。所以目录把它列为推理档，Kimi 不提供 flash 型号。

**智谱 flash 档关闭思考。** 文档写明 GLM-5.3 和 GLM-5.3-Flash 的 `thinking.type` 只支持 `enabled`，传 `disabled` 会报错，所以只能把强度降到 `low`。

**千问思考时继续用 `max_tokens`。** 思考模式下 `max_tokens` 只接受 1–32768，超出返回 400，而首版评审要 12000–16000 tokens 再加思考额度，所以改用 `max_completion_tokens`。

**Kimi 和思考中的千问也发 `response_format: json_object`。** Kimi K3 文档只给出了 `json_schema` 的严格模式，千问文档没有说明思考模式能否同时使用 `json_object`。不发这个参数，由提示词约束输出 JSON，`Llm.json` 再用正则提取兜底。

**选中的厂商缺少密钥时启动报错。** 这样会让一个可选的增强功能拖垮整个服务。线上 `opc.env` 当前只有 DeepSeek 的密钥，所以改为回退 flash 并在日志里说明。

## 影响

收益：
- 不改调用方，就能把产品评审首版交给 Kimi、智谱或千问的旗舰推理模型；批量任务仍走便宜的 flash，默认行为与改动前完全一致。
- 各厂商的参数差异集中在 `requestBody()` 一处，并有单测覆盖。
- 多轮生成的红队批评通过 `pm_critique` 任务接入，见[红队复核](../feature/2026-12-02-pm-red-team-review.md)。

代价：
- 型号目录和参数规则来自 2026-12 的官方文档，没有用真实密钥实测。厂商改名或改参数时，需要同步修改 `CATALOG` 和 `requestBody()`。
- 思考额度是固定估算值。如果模型在 `max` 强度下思考超过预留额度，正文会变短，要靠续写补上，并且多花 token。
- 目录外的非 DeepSeek 型号按不收图片处理，带图片的评审会退回 flash，即使该型号其实支持图片。
- 推理模型调用更慢（超时放宽到至少 3 分钟），单次评审更贵。

## 测试

- `packages/core/llm.test.ts`：各方言的请求体、思考额度与封顶、超时放宽、空正文续写、Kimi 带回 `reasoning_content`、缺少密钥时的报错提示。
- `packages/core/models.test.ts`：`parseRef`、默认路由、缺少密钥时回退、按任务指定、共用实例、千问 flash 关闭思考、DeepSeek 推理档开思考。
- `packs/pm/pm.test.ts`：首版使用 `llmFor('pm_review')`；带图片而写作模型不收图片时回退。
