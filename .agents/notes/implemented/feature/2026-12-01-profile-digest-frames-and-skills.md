# Agent Note: 各身份的分析思路与内置 skill；分析路径只显示选中的那一块

Status: implemented

## 问题

信息源页底部的「分析路径」最初一次列出所有模块。用户选了「通用 → 楼市」，看到的却是全部模块的路径。各身份的主题小结也只在角色、重要度刻度、影响角度三个字段上不同，分析方法其实是同一套。用户的原话是：「分析路径只呈现上面选择的信息源模块就好了」「每个模块应该不一样；比如技术从业者，调用的 skill 分析也跟产品的不一样吧」（见对话记录）。

## 决策

- **每个身份有自己的分析思路。** 七个身份在 [profiles.json](../../../../packs/radar/profiles.json) 里各有一段 `frame`，写的是这一行专业人士常用的看法。举例：
  - 技术：先分清论文、预览还是正式可用，再看基准测试是否可信、成本和延迟。
  - 产品：用 JTBD 看新功能，竞品动作分成补齐、差异、收缩三类。
  - 创投：用五力看利润流向，先找出一致预期最脆弱的那个假设。
  - 其余身份同理。

  `lensFor` 会带上 `frame`。[digest.ts](../../../../packs/radar/digest.ts) 只在身份主题的小结任务末尾加一句「分析思路：…」；通用维度不加，仍然用 `topics.json` 的 `digestFrame`。
- **有对口 skill 库的身份，写小结时调用对应的 skill。** 哪个身份用哪几个，写在 `profiles.json` 的 `digestSkills` 里，`sections` 指定只取 SKILL.md 中哪几个二级标题段落：
  - 产品 / 设计：pm-skills 的 `competitor-analysis`（竞品分析）、`value-proposition`（价值主张设计）。
  - 运营 / 市场：marketingskills 的 `reverse-engineer-marketing`（拆解增长打法，只取 `Evidence Standard` 和 `Stage 7`）、pm-skills 的 `growth-loops`（增长飞轮）。
  - 创业者 / 投资人：pm-skills 的 `porters-five-forces`（波特五力）、`strategy-red-team`（战略红队）。
  - 技术、金融、法务、科研：本机的两个库分别面向产品增长和营销，没有对口的 skill，所以不配，只用 `frame`。界面上明确写了这一点。
- **加载与注入**，代码在 [profile-skills.ts](../../../../packs/radar/profile-skills.ts)：
  - 启动时 `loadProfileSkills` 读一次。pm-skills 走 `loadPmSkills`，marketingskills 走 `readMarketingFile`，沿用两边原有的安全检查：拒绝符号链接、越界路径和超过 64KB 的文件。只读 Markdown，不执行仓库里的脚本。
  - 每个方法最多 `PROFILE_SKILL_LIMITS.perSkill = 6000` 字，超出截断；尖括号换成全角。
  - `digestSkillsResolver`：身份主题取「当前身份的内置方法 + 读者方法」，通用主题只取读者方法。每次调用都重新读取当前身份，切换身份后下一次小结就生效。
  - 提示词里说明：只借用 skill 的分析框架和判断标准，跳过其中询问用户、运行脚本、按模板出文档的步骤；用到某个方法的那一条，在句末注明「（方法：名称）」。
  - 没读到的 skill（比如本机没有该库）不注入，`/api/meta` 返回 `loaded: false`。启动日志打印「身份分析方法：主题小结可调用 x/y 个 skill」。
- **分析路径只显示选中的那一块。** [app.js](../../../../apps/server/public/app.js) 的 `renderAnalysisPath()` 按 `srcState.pane` 选择内容：
  - 选身份：用 `profilePath()`，内容是这个身份的信息源统计、主题、重要度刻度、影响角度、`frame` 和调用的 skill。
  - 选「全部通用」或某个通用大类：用 `generalPath(pane)`，内容是那几个维度的 `digestFrame`。
  
  数据来自 `/api/meta` 的 `profile`（`role`、`importance`、`angle`、`frame`、`skills[]`）。产品顾问、运营、合规这些模块的流程不再放在信息源页。

## 备选方案

**继续在信息源页列出所有模块的分析路径**：这是上一版的做法。用户明确指出它和上面选中的信息源对不上，信息太多，所以改成只显示选中的那一块。

**各身份共用一套分析方法，只换角色、重要度刻度和影响角度**：这是改动前的现状。用户指出技术和产品的分析方法不应该一样，所以给每个身份加了 `frame`，有对口库的身份再加上 skill。

**给技术、金融、法务、科研也从 pm-skills / marketingskills 里挑几个 skill**：这两个库面向产品增长和营销，硬配上去名义上「调用了 skill」，实际上和这些行业的判断方式对不上。所以这几个身份只用 `frame`，界面上也说明没有接入 skill 库，读者可以添加自己的方法。

**通用维度也调用当前身份的 skill**：通用维度写给普通读者，已有的决策是「不随身份变口吻」，各维度用自己的 `digestFrame`。所以通用维度不调用身份的 skill，只带读者自己勾选的方法。

## 影响

收益：
- 选中哪一块就只看哪一块的路径，和上面的信息源一一对应。
- 不同身份的小结按各自行业的判断方式写，产品、运营、创投三个身份有可以追溯的 skill 原文作依据，结论后面会注明用了哪个方法。

代价：
- `pm-skills/`、`marketingskills/` 是本机目录，不在仓库里。目录缺失时这几个身份只剩 `frame`，界面会标出「未找到」。
- skill 原文是英文，每个最多 6000 字，有 skill 的身份每次小结的提示词会长一些。
- 分析路径的步骤文案在 `profilePath()` / `generalPath()` 里手写，小结或分析流程变了要同步改。
- `frame` 只影响以后生成的小结，已有的小结要等下一次更新才会变。

## 相关记录

- [职业身份决定信息源、主题与分析口径](2026-11-26-career-profiles.md)
- [读者自定义分析方法（skill）用于主题小结](2026-12-01-user-analysis-skills.md)
- [主题小结取代整体简报](2026-11-30-topic-digests-replace-brief.md)
- [运营文案引用 marketingskills](2026-12-01-growth-marketingskills-methods.md)
- [产品顾问的 skill 组合](2026-11-10-pm-skill-combination.md)
