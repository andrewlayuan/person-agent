# Agent Note: 通用维度补充官方讲话与数据、经济学家和投资人专栏

Status: implemented

## 问题

通用维度（政策、宏观、楼市、财经股票）原来共 24 个源，大多是新闻转述。缺两类东西：一是央行官员讲话、交易所和金管局公告、楼市专业机构数据这类一手材料；二是经济学家、投资人的观点。用户反馈：「难道就凭这几个信息的数据，就能判断吗？这些大 V 经常获取的数据是从哪里获取的……要专业一些」（见对话记录）。

## 决策

- 候选源全部用真实采集链路实测：`assertPublicAndRobotsAllowed` 和 `politeFetch` 检查能否抓取，`parseEntries` 检查能否解析。只收同时满足以下条件的源：robots.txt 允许抓取，不解析到内网地址，能稳定解析，条目带日期。
- [sources.json](../../../../packs/radar/sources.json) 新增 21 个通用源（`profiles: ["*"]`），按三类分配：
  - 官方数据与讲话（`grp: reg`）：
    - `ndrc-jd`：发改委·政策解读，属于政策。
    - `fed-speech`：美联储官员讲话，属于宏观。
    - `bis-cbspeech`：BIS 汇总的各国央行讲话，属于宏观。
    - `census-ind`：美国人口普查局经济指标，属于宏观。
    - `hkex-news`：港交所新闻稿，属于股票。
    - `hkma-press`：香港金管局新闻稿，属于股票。订阅源一次给出 429 条，所以设 `maxItems` 和 `filter`。
  - 媒体（`grp: media`）：
    - `cih-index`：中指研究院，属于楼市，有百城房价、30 城成交、百强房企榜。
    - `yicai-macro`：第一财经·宏观。
    - `wallstreetcn`：华尔街见闻。
    - `yicai-stock`：第一财经·股市。
    - `jiemian-stock`：界面新闻·金融（`lists/9`，实际以银行、保险为主，所以名字叫「金融」）。
  - 经济学家与投资人专栏（`grp: blog`）：
    - `sina-zl-china`：新浪财经意见领袖·宏观，作者有管涛、徐高、沈建光、张瑜等首席经济学家。
    - `sina-zl-stock`：新浪财经意见领袖·股市。
    - `krugman`、`tooze`、`noahpinion`、`overshoot`、`apricitas`：宏观经济学家专栏。
    - `ritholtz`、`abnormal-returns`、`wolfstreet`：投资人专栏。
- 综合性强的源设 `filter: true`，只保留命中通用主题关键词的条目：`yicai-macro`、`jiemian-stock`、`wallstreetcn`、`hkma-press`、`noahpinion`、`ritholtz`。专栏作者的文章不设过滤，因为首席经济学家的标题常常不含关键词（如「一次把政策底挑明的国务院常务会议」），低价值文章靠分析阶段的重要度压下去。
- [feed.ts](../../../../packages/core/feed.ts) 的 page-list 规则新增两条，都限定域名、路径带日期：
  - 新浪专栏 `/zl/<栏目>/YYYY-MM-DD/zl-<id>.shtml`
  - 中指研究院 `/news/YYYY-MM-DD/<数字>.html`

## 备选方案

**美国劳工统计局（BLS）**：从服务器访问返回 403，没有收录。**美国经济分析局（BEA）`apps.bea.gov`、FT 中文网**：robots.txt 禁止抓取，没有收录。

**纽约联储 Liberty Street Economics**：域名解析结果被 `isBlockedIp` 判为内网地址，按安全基线不抓取。

**证监会、上交所、深交所、外汇局、商务部、国新办、住建部、gov.cn 解读**：服务器返回 403、连不上，或者列表页解析不出文章，暂未收录。**东方财富、中证网、中国经济网、新华财经、WSJ 中文、财新、CF40、中国首席经济学家论坛、贝壳研究院、IMF 博客、Calculated Risk**：同样不可达或解析失败。**证券时报**：列表能解析，但文章路径里没有日期，没有收录。

**第一财经宏观频道不收**：[宏观维度那次](2026-11-30-general-macro-dimension.md)因为内容杂、取不到日期而没有收录。这次实测已能取到日期，但内容仍然杂，有卫星发射、带状疱疹、药品集采等。所以改为收录并加 `filter: true`，推翻了当时的取舍。

**新浪意见领袖总栏目 `/zl/`**：和 `/zl/china/`、`/zl/stock/` 大量重叠。分栏目分别归入宏观、股票更清楚，所以没有收总栏目。

## 影响

收益：
- 通用维度从 24 个源增加到 45 个。
- 每个维度都有官方一手材料。宏观、股票两组还有经济学家和投资人的观点；政策组新增发改委政策解读，楼市组新增中指研究院数据。
- 信息源页底部的分析路径会按分组统计这三类源各有几个。

代价：
- 每轮采集多 21 次请求，进入分析的条目也更多，模型调用随之增加。各源 `maxItems` 为 5–15。
- 英文专栏长文多，全文补全和翻译的开销更大。
- 新浪、中指、第一财经、界面依赖页面 URL 格式，改版后会报「页面结构可能已变化」。
- 第一财经股市、界面列表首屏有一部分条目没有日期，按采集时间入库。
- Apricitas 实测近 30 天没有更新，留着是因为它是美国宏观数据图解的常用来源。

## 相关记录

- [通用维度的政策与楼市信息源](2026-11-30-general-policy-property-sources.md)
- [通用维度新增宏观经济](2026-11-30-general-macro-dimension.md)
- [page-list 信息源](2026-11-20-regulatory-page-list-source.md)
- [读者自定义分析方法](2026-12-01-user-analysis-skills.md)
