# Agent Note: 运营文案生成时引用 marketingskills 的写作方法段落

Status: implemented

## 问题

运营模块按平台生成发布文案（见[逐平台生成](2026-11-23-growth-multi-platform-copy.md)），提示词里只有平台写作要求、语气、JSON 结构和《广告法》禁用说法，没有写作方法。生成结果容易带「不是 X，而是 Y」、自问自答、空洞形容词这类 AI 腔，开头也缺少钩子。用户提供的《各领域大 V 方法论与 Skill 资源清单》把 [marketingskills](https://github.com/coreyhaines31/marketingskills)（Corey Haines，MIT）列为运营方向的首选（见对话记录）。

## 决策

**获取方式与 pm-skills 一致。** `scripts/setup-marketingskills.sh` 把仓库克隆到 `marketingskills/`（已加入 `.gitignore`，不纳入本仓库），并检出锁定的提交 `MARKETING_SKILLS_REV`（当前 `2bf95ed`）。目录可以用 `OPC_MARKETING_SKILLS_DIR` 改。升级时先审阅新提交，再改脚本里的提交号，并检查 `METHOD_PLAN` 里的标题还在不在。

**只取指定段落，不取整份技能。** [packs/growth/methods.ts](../../../../packs/growth/methods.ts) 的 `METHOD_PLAN` 按平台列出要读的文件和二级标题：

| 平台 | 段落 |
|---|---|
| 全部 | `copywriting/SKILL.md` 的 Copywriting Principles、Writing Style Rules、No AI Tells |
| 小红书 | 加 `social/SKILL.md` 的 Hook Formulas，`social/references/chinese-platforms.md` 的 Xiaohongshu、Words That Signal Intent |
| 公众号 | 加 Hook Formulas |
| 口播 | 加 Short-Form Video、Hook Formulas |
| 发布页 | 加 `copywriting/SKILL.md` 的 Page Structure Framework、CTA Copy Guidelines |

`extractSection` 取 `## 标题` 到下一个一、二级标题之间的正文（代码块里的 `#` 不算标题），删掉指向未读取 references 文件的行和分隔线，以及因此变空的小标题。每段最多 `MAX_SECTION_CHARS = 4000` 字符，每个平台合计最多 `MAX_PLATFORM_CHARS = 10000`：按长度从短到长分配预算，短段落完整保留，长段落平分剩下的额度，截短后不足 200 字符的段落跳过。按 `2bf95ed` 实测，四个平台分别是 7906、6084、8407、5183 字符，都没有截断。

**读取限制。** 只读这三个 Markdown 文件，不执行仓库里的任何脚本。每一级目录都不能是符号链接，文件必须是普通文件、不超过 64KB、真实路径在 `skills/` 内。服务启动时读取一次，日志写明加载了几段；目录不存在时 `loadMarketingMethods` 返回空对象。

**提示词。** [gen.ts](../../../../packs/growth/gen.ts) 的 `methodBlock` 把段落放在语气之后、JSON 结构和《广告法》要求之前，每段包在 `<method skill="…" section="…">` 里，`unfenceMethod` 去掉材料里出现的 `method` 边界标签。前后的说明要求：输出中文；跳过原文里询问用户、读写文件、查看其他技能、给多个备选、附批注等步骤，不写 `[NEED: …]` 占位；英文例句只说明写法，不照搬；「写具体」的内容只能来自产品资料，资料里没有的时长、数量、比例、前后对比不编；与本项目的平台要求、JSON 结构、合规要求冲突时以本项目为准。摘录结束后再提醒一次不编效果数字。没有段落时提示词与接入前完全一致（测试断言 `deepEqual`）。

**只用于生成。** AI 复核（`review.ts`）不附这些材料，复核标准不变。

## 备选方案

**像产品顾问引用 pm-skills 那样注入整份 SKILL.md。** 审阅时实测各技能的 SKILL.md 在 15–19KB，大部分是英文平台、投放工具和与用户来回确认的交互步骤，和这四个中文平台的文案无关；整份注入会占掉提示词的大头，也更难约束模型跳过那些步骤。所以改为按平台挑段落（对话记录）。

**在产品顾问里把 marketingskills 作为又一个可组合的技能库。** pm-skills 已经有 `pm-marketing-growth`、`pm-go-to-market` 两组营销和上市框架，放进产品顾问会重叠；运营模块真正缺的是写文案时的方法（对话记录）。

**用 `aso` 技能。** 它是抓取应用商店页并打分的审计流程，不是写作方法，没有选（对话记录）。

**复核也引用这些材料。** 本次只改生成，复核仍按原来的标准，留作后续（对话记录）。

## 影响

收益：生成时有了具体的写作方法和「AI 腔」禁忌，小红书还有中文平台的搜索和互动习惯说明；不安装时行为完全不变；只读少量指定段落，第三方文本进提示词的范围可控。

代价：
- 每次生成多 5000–8500 字符的英文输入，成本和延迟随之增加。
- 段落按英文标题定位，上游改标题后对应段落会静默缺失（启动日志的段落数会变少），升级时要人工核对。
- 方法材料是英文，模型要自己迁移到中文写法；与平台要求冲突的地方（如表情符号的用法）靠「以本项目为准」那句约束，无法自动检查。
- 材料偏向「写具体」，提示词虽要求只用产品资料，模型仍可能编出效果数字，要靠复核和用户把关。
