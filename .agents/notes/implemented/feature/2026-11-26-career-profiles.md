# Agent Note: 职业身份决定信息源、主题与分析口径；通用类目独立于身份

Status: implemented

## 问题

雷达最初只面向 AI 技术从业者：一套信息源、一套主题、一套"AI 技术情报分析师"口吻。换成金融、法务、投资等职业，需要的信息源、关注维度、"什么算重要"都完全不同；而政策、楼市、股市这类信息又是任何职业都会看的。如果只是往同一个池子里加源和主题，列表会混杂，HN、arXiv 这类综合站点也会因为宽泛关键词放进大量无关内容。

## 决策

**七个职业身份，一处定义。** `packs/radar/profiles.json` 定义 `tech`（技术从业者，默认）、`product`、`growth`、`founder`、`finance`、`legal`、`research`。每个身份有 `who` / `focus` / `why`（界面直接显示）和 `role` / `importance` / `angle`（分析与主题小结的提示词口径）。`sources.json` 与 `topics.json` 的每一项用 `profiles` 字段声明归属：省略表示只属于 `tech`，可以属于多个身份，`["*"]` 表示通用。当前内置 186 个信息源（12 个通用）、38 个主题（4 个通用：中国政策、美国政策、楼市、财经股票）。当前身份存在 `prefs` 表的 `source_profile` 键。

**切换身份同时改三件事**（`applyProfile`，一个事务）：
1. 启用该身份的内置源、停用其他身份的内置源；通用源和自定义源的启用状态不动。
2. 筛选栏、「我的关注」可选项、分析提示词里的主题只用当前身份的（`topicsOfProfile`，通用主题对所有身份都成立）。`/api/items` 的多选参数 `topics` 也会丢掉不属于当前身份的主题。
3. 分析、主题小结的角色、重要度刻度、影响角度换成该身份的（`lensFor`）。

**可见范围跟着启用状态走。** 动态列表、主题小结只取启用中信息源的条目（`listItems` 的 `enabledOnly`、小结查询的 `s.enabled = 1`），切换后看到的是该身份的内容；旧条目留在库里，切回来还在。

**「我的关注」按身份保留。** `setInterests` 只改当前身份可见的主题，其他身份下选过的关注原样保留。

**综合站点只收本身份的主题。** `filter: true` 的源（HN、极客公园、Product Hunt、arXiv 分类等）在采集时只保留命中"与该源同属一个身份"的主题的条目（`filterTopicIds` + `shareProfile`）；`AI 产品`（id `product`）不计入；通用主题只和通用源配对。自定义源没有归属，按全部主题过滤。

**通用类目独立成组。** 通用源不属于任何身份：切换身份不启用也不停用它们，身份按钮上的源数、主题数都不含通用部分；信息源页把它们单独放在「通用 · 所有身份共用」块里，按 `profiles.json` 的 `general.categories`（政策、楼市、财经股票）分组。

**新源与旧身份。** `syncSources` 同步 `sources.json` 时，新出现的内置源只有属于当前身份（或通用）才默认启用；已有源保留各自的启用状态，`sources.json` 里删掉的内置源连同条目一起删除。早期身份 id `ai`、`dev` 映射为 `tech`，`investor` 映射为 `founder`（`profile-id.ts`），启动时 `migrateLegacyProfile` 重新应用一次。

**信息源列表默认折叠其他身份。** 只显示当前身份的源、自定义源和手动启用的其他源，其余收在「显示其它身份的信息源（N）」里；搜索在全部源中进行。

## 备选方案

**「AI 从业者」与「程序员」分成两个身份（`380c951` 的最初划分）。** `024debf` 合并为 `tech`：README 写明两者的信息源高度重合。同一提交把「投资人」并入「创业者 / 投资人」。

**综合站点命中任意主题就收（`468429a` 之前）。** 原先 filter 源只要命中除 `product` 外的任何主题就放行；新增其他身份的主题后，这些主题的关键词让技术源放进了大量无关内容（提交说明）。改为只认与该源同属一个身份的主题。`AI 产品` 一直不计入，因为它的关键词是 launch / app / 发布这类常用词，几乎条条命中（`filterTopicIds` 注释）。

**动态列表显示所有信息源的条目（`468429a` 之前）。** 切换身份后会混入其他身份的旧条目（提交说明），改为只显示启用中的信息源。

**通用主题与身份主题互相配对。** `shareProfile` 的注释写明：通用主题的关键词（policy、stock 这类）很宽，如果和身份主题配对，某个身份的综合站点（HN、arXiv）会因此放进无关内容，所以通用只和通用配对。

**通用源随身份切换启停。** `profiles.json` 的 `general.why` 写明：政策、楼市、财经股票是任何身份都要看的基础信息，切换身份不应该重置它们，启用状态由用户自己决定。

## 影响

收益：一个开关就能把信息源、主题和分析口径整体切到另一个职业视角；金融身份的重要度刻度按"央行利率或重大监管决定 → 系统性风险"打分，而不是"行业级重大发布"。综合站点的过滤随身份收紧，噪音更少。

代价：
- 切换会重置用户对内置源做过的启用 / 停用调整（确认框里会提示）。
- 同一时间只有一个身份生效，不能同时看两个身份的世界；第一次切到某个身份时，它的主题小结要等下一轮采集或手动生成。
- 分析结果（重要度、主题）按分析当时的身份口径写入，切换后旧条目不会重新打分。
- 身份、源和主题的归属都写在三个 JSON 文件里，增删要改代码并重启；新增源需要逐个实测能通过 robots.txt、白名单和解析（README）。中文法务和金融的公开源很少。

## 来源

- 提交：`380c951`（职业档案与切换）、`534cf06`（列表折叠其他身份的源）、`024debf`（七类身份、主题与口径随身份变化、旧 id 迁移）、`468429a`（综合源只收本身份主题、动态只显示启用源）、`ef1e98a`（通用类目、`profiles: ["*"]`）
- README：「职业档案与信息源」一节
- 代码：[packs/radar/profiles.json](../../../../packs/radar/profiles.json)、[packs/radar/profiles.ts](../../../../packs/radar/profiles.ts)、[packs/radar/profile-id.ts](../../../../packs/radar/profile-id.ts)、[packs/radar/collect.ts](../../../../packs/radar/collect.ts)（`syncSources`、`filterTopicIds`）、[packs/radar/prefs.ts](../../../../packs/radar/prefs.ts)、[packs/radar/query.ts](../../../../packs/radar/query.ts)、[packs/radar/profiles.test.ts](../../../../packs/radar/profiles.test.ts)、[packs/radar/collect-filter.test.ts](../../../../packs/radar/collect-filter.test.ts)
