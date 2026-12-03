# Agent Note: 默认模型改为 deepseek-flash，默认关闭思考模式

Status: implemented

## 问题

所有模型调用（雷达分析与翻译、产品顾问、知识库、Wiki、合规、运营）共用 `packages/core/llm.ts` 的一个 `Llm` 实例和一个默认模型。原默认模型 `deepseek-chat` 已被 DeepSeek 停用，必须换。新模型默认带思考模式，而服务里大量调用是"给定 `max_tokens` 写一篇长文"或"被截断后从断点续写"，思考产生的 token 也计入同一个输出上限。

## 决策

- `packages/core/config.ts` 的 `DEFAULT_MODEL = 'deepseek-flash'`（README 注明为 DeepSeek V4.1 Flash，支持图片输入）；仍可用 `OPC_LLM_MODEL` 覆盖。
- 新增 `OPC_LLM_THINKING`，取值 `on` / `off` / `auto`（默认），由 `thinkingOf(raw, baseUrl)` 解析：
  - `on` / `off`：每次请求都带 `thinking: { type: 'enabled' | 'disabled' }`；
  - `auto`：`OPC_LLM_BASE_URL` 的主机名是 `api.deepseek.com` 时按 `off` 处理，其他兼容接口返回 `null`，请求里不带 `thinking` 字段；
  - 其他取值在启动时报错。
- `Llm.complete` 只在 `thinking` 非空时把该字段加进请求体，其余参数（`max_tokens`、`temperature`、`response_format`）不变。
- `OPC_LLM_BASE_URL` 默认 `https://api.deepseek.com`，必须是 https，否则启动失败。

## 备选方案

**继续用 `deepseek-chat`。** 提交说明写明该模型已停用。README 里也标注"旧名 `deepseek-chat` 已停用"。

**默认开启思考模式。** 提交说明与 `thinkingOf` 的注释写明：思考 token 会占用 `max_tokens`，长文档容易被挤掉篇幅，长文和续写可能直接为空。`auto` 默认关闭，使行为与停用前的 `deepseek-chat` 一致。

## 影响

收益：换模型不需要改任何调用方；默认行为与旧模型一致，产品顾问长文、合规材料逐章生成、`chatLong` 续写都不会被思考过程吃掉输出预算；接其他兼容接口时默认不发送这个 DeepSeek 专有参数。

代价：
- 默认放弃了思考模式可能带来的推理质量提升。原来想要时只能全局打开；现在可以按任务单独选推理模型，见 [多厂商模型与按任务路由](../architecture/2026-12-02-multi-provider-model-routing.md)。
- `auto` 按主机名判断，用代理或自建网关转发 DeepSeek 时会被当成"其他接口"而不发送参数，要关闭思考需显式设 `OPC_LLM_THINKING=off`。
- 默认模型名写死在代码里，下次上游改名仍要改代码或环境变量。

## 来源

- 提交：`ed8e2f0`
- README：环境变量表中的 `OPC_LLM_MODEL`、`OPC_LLM_THINKING`
- 代码：[packages/core/config.ts](../../../../packages/core/config.ts)（`DEFAULT_MODEL`、`thinkingOf`）、[packages/core/llm.ts](../../../../packages/core/llm.ts)（`complete`、`chatLong`）、[packages/core/llm.test.ts](../../../../packages/core/llm.test.ts)
