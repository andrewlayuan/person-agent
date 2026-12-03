# Agent Note: 产品工作区

Status: implemented

## 问题

一个产品上线前要做的事散在几个页面：产品顾问里是评审和 PRD，原型是评审下的另一个板块，合规页有判定和台账，运营页有投放文案，雷达里还有监管动态和竞品动向。想知道「这个产品现在卡在哪」，要挨个页面翻，而且没有东西把这些信息连起来：

- 合规判定变化后，PRD 里没有对应的合规章节，写文档的人不知道要补哪些备案。
- 网信办发了新规，不会有人告诉你它可能影响自己哪个产品、影响哪几项备案。
- 竞品发了新版本，已完成的评审不会知道自己依赖的假设可能已经过时。

## 决策

**工作区就是合规产品（`cp_products`），不另建实体**（`packs/workspace/`，迁移 22 追加 `ws_reviews`、`ws_alerts`，`cp_products` 加 `watch`、`watch_at` 两列）。

- **挂载评审**（`store.ts` 的 `attachReview` / `detachReview`）：`ws_reviews` 以 `review_id` 为主键，一个评审只属于一个产品；改挂时直接更新 `product_id`。产品删除时级联删除；评审删除时也级联删除。
- **迁移回填**：`cp_products.review_id` 是建产品时带入的那个评审，迁移按 `review_id` 分组回填 `ws_reviews`（同一评审被多个产品带过时取最早的产品）。之后建产品仍写 `review_id`，同时 `createProduct` 也把评审挂进 `ws_reviews`（`ON CONFLICT DO NOTHING`，评审已在别的产品下时不抢）。
- **聚合视图**（`workspaceOf`）：合规产品与最近判定、台账计数（总数、未办结、陈旧）、挂载的评审（最新版本号、原型数）、该产品的投放与定稿数、关注词、未处理提醒。
- **合规风险写回 PRD**（`rules.ts` 的 `riskSection` / `upsertSection`，接口 `POST /api/workspace/products/:pid/reviews/:rid/risk`）：
  - 段落标题固定为 `## 合规风险与上线前事项`，列出必须办、可能需要的事项与触发理由，加上判定日期和规则版本；不含 URL（PRD 的文档规则不允许）。
  - 已有同名小节时整节替换，否则插在 `## 出处` 之前、没有出处就放末尾。
  - 通过 `pm.saveManual(reviewId, doc, latestN, '写入合规风险')` 存为新的手动版本，所以会留下版本记录、可对比和回退；评审忙时按 `PmError` 返回 409。
  - `packs/pm/evidence.ts` 的 `EXEMPT_SECTION` 加了「合规」：这一小节的数字来自规则表（用户规模门槛、年限等），后续改写时若按证据核对会全部被标「待核实」。
- **新规提醒**（`scan.ts` 的 `scanRegs`）：
  - 只看 `sources.grp = 'reg'` 的条目（网信办「网信发布」「政策法规」），去重后取最近 30 天。
  - 只对已有判定的产品检查；新规发布时间晚于该产品最近一次判定、且标题或摘要命中其「必须办 / 可能需要」事项的识别词（`REG_TERMS`）时，建一条 `reg` 提醒，原因写明命中的事项和词。
  - 重新判定后，`created_at` 早于新判定时间的 `open` 提醒自动改为 `done`；用户「忽略」过的记为 `dismissed`，`UNIQUE(product_id, kind, item_id)` + `INSERT OR IGNORE` 保证不会再冒出来。
- **竞品提醒**（`scanCompetitors`）：
  - 关注词由 `normWatch` 校验：每个 2–30 字、最多 10 个、不分大小写去重；词有变化才更新 `watch_at`（只对此后发布的情报提醒），清空时置空。
  - 只看非 `reg` 分组、非重复、发布时间在 `watch_at` 之后（且最近 14 天内）的条目；英文按词边界匹配，中文按子串。
  - 每个产品每轮最多 10 条。
- **交给评审更新假设**（`POST /api/workspace/alerts/:id/apply`）：走 `PmAdvisor.askAboutItem`，先把这条情报追加进评审证据（`appendEvidence`），再用引用编号生成追问文字（`competitorAsk`），按 `revise` 模式发起一轮改写。`ws_alerts.review_id` / `message_id` 记下处理结果是哪个评审的哪条消息。
- **扫描时机**：读接口（产品列表、产品视图）顺带扫描，同一连接（`WeakMap<DB>`）1 分钟内只扫一次；`main.ts` 另起 15 分钟定时器。扫描全部是确定性的关键词匹配，不调用模型。
- **前端**：顶层新增「产品」菜单（`apps/server/public/workspace.js`，`index.html` 的 `view-ws`），左侧产品列表带未处理提醒角标，右侧分区：提醒、评审与 PRD、合规概况、投放、竞品关注。评审页顶部显示「所属产品」和竞品提醒数，可跳回工作区。合规页导出 `openProduct(pid)`、运营页导出 `open(id)` 供工作区深链。
- **接口**：`GET /api/workspace/products`、`GET /api/workspace/products/:pid`、`PUT /api/workspace/products/:pid/watch`、`POST|DELETE /api/workspace/products/:pid/reviews[/:rid]`、`POST /api/workspace/products/:pid/reviews/:rid/risk`、`POST /api/workspace/alerts/:id/apply|dismiss`、`GET /api/workspace/alerts/count`、`GET /api/workspace/reviews/:rid`。

## 备选方案

**把工作区做成独立的实体（新建 `workspaces` 表、产品和评审都挂上去）。** 合规产品已经是产品身份的所在（台账、投放、判定都引用 `cp_products`），再建一层会出现「产品」和「工作区」两个名字指同一件事，还要处理两边不一致。直接以 `cp_products` 为中心，加一张评审挂载表就够了。

**一个产品挂多个评审改为在 `pm_reviews` 加 `product_id` 列。** 评审表已被多处读写（列表、删除、恢复、导出），加列要改这些查询和索引；`ws_reviews` 用 `review_id` 作主键，语义是「评审 → 产品的从属关系」，增删只碰一张小表，`cp_products.review_id` 也保留原义（建产品时带入的评审）。

**合规章节作为新的版本来源（`source = 'compliance'`）。** 版本来源是前端标签和导出共用的枚举（`ai_initial` / `ai_revise` / `manual`），加一个值要同步前端 `SOURCE_LABEL`、渲染和测试。存为 `manual` 并把说明写进版本的 `note`，在界面上同样显示「本版说明：写入合规风险」，不用动枚举。

**新规提醒按「已读水位」记录扫描到哪一条。** 水位需要一个新表或 prefs 键，还要处理时钟回拨、产品后建、重判后是否回退水位。改成「新规发布时间晚于最近判定时间」后，扫描是幂等的：不需要记录状态，重新判定自然使旧提醒关闭。

**竞品提醒也走大模型判断相关性。** 每轮每产品都要调用模型，成本和延迟都高，而且判断结果不好解释。关键词匹配便宜、可解释（原因里写明命中哪个词），误报可以忽略；需要判断「这条动态是否影响假设」时再交给评审那一轮改写去做。

**合规风险写回时直接让模型改写 PRD。** 合规事项和触发理由来自规则表，让模型重写会引入不准确的条款和数字，也无法解释来源。段落由规则确定性地生成，改不改其他章节是用户自己的事。

## 影响

收益：

- 一个产品相关的评审、PRD、原型、合规、投放和情报在一页可见，不用来回翻。
- 合规判定能一键进入 PRD，文档和台账的口径一致。
- 新规和竞品变化会主动出现，且能落到具体评审的改写动作上。

代价：

- 提醒是关键词匹配，会有误报；关注词太宽泛时噪音明显，需要用户调词。
- 每次打开工作区或 15 分钟定时都要扫一遍最近 30 天的新规和 14 天的情报，产品多时是 O(产品 × 条目) 的字符串匹配；目前按 500 条上限控制，产品数到几十个仍可接受。
- 「合规风险」小节在后续改写中不做数字核对（见 `EXEMPT_SECTION`），如果用户手工往这一节写数字，也不会被校验。
- 一个评审只能挂一个产品；同一份 PRD 服务两条产品线时要复制评审。

## 相关记录

- [产品评审的证据层](2026-12-02-pm-evidence-layer.md)：`askAboutItem` 用它追加情报并编号引用。
- [写作范例与评审里拍板的决定](2026-12-02-pm-exemplars-and-decisions.md)：同样使用迁移 22。
