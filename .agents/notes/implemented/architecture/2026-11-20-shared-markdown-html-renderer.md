# Agent Note: Markdown→HTML 导出渲染抽到 core，由 wiki 和合规材料共用

Status: implemented

## 问题

合规材料要导出单文件 HTML，并由它再转成 Word。材料正文是 Markdown，里面有第三方 SDK 管道表格和需要高亮的 `【待填：…】` 占位；正文来自模型输出和用户资料，导出时必须转义，不能带入脚本或外部资源。仓库里原本只有 wiki 导出内部的一份渲染器，它不支持表格，也不认识占位。

## 决策

- [mdhtml.ts](../../../../packages/core/mdhtml.ts) 导出 `escHtml` 和 `renderMdHtml(body, ctx)`，只用于导出。[wiki/export.ts](../../../../packs/wiki/export.ts) 的 `pageToHtml` 和 [docs-export.ts](../../../../packs/compliance/docs-export.ts) 的 `docHtml` 都调用它。页面内的 Markdown 预览走前端自己的 `renderMarkdown`，与这里无关。
- 渲染规则：
  - 先用正则切出语法片段，其余文本一律转义。
  - 只生成白名单标签：h2–h4（`#` 渲染为 h2，更深的标题一律压成 h4）、p、ul/ol/li、blockquote、pre、strong、em、table/tr/th/td、mark。
  - 图片只能经调用方的 `ctx.img` 生成（wiki 用它内嵌 `data:` 图片），没提供时只输出替代文字。
  - Markdown 外部链接（方括号文字加圆括号网址）输出为纯文本「文字（网址）」，不生成 `<a>`。
  - `[[x|y]]` 和 `[^d:o]` 交给 `ctx.link`、`ctx.cite` 处理，没提供时退回纯文本。
- 管道表格：以 `|` 开头的连续行组成一张表，分隔行跳过，第一行作表头；`\|` 还原为 `|`。
- `ctx.mark` 为真时，`【待填：…】` 包进 `<mark style="background:#ffeb3b">`，样式写在标签上，导出文件不依赖外部样式。wiki 导出不传 `mark`，占位按普通文本转义。
- wiki 原有的导出测试不变，并且全部通过；新增的 `mdhtml.test.ts` 覆盖转义、表格和占位高亮。

## 备选方案

**渲染器继续留在 wiki 导出内部。** 这是 425d0f5 之前的状态：`InlineCtx`、`inline`、`renderBlocks` 都是 `packs/wiki/export.ts` 的私有实现，没有表格，也不认识占位。合规材料起草的 spec 第 8 节决定把它抽到 `packages/core/mdhtml.ts`、补上表格，并让 wiki 导出改为调用共享实现。

## 影响

收益：两处导出共用一套转义和标签白名单，安全规则只需维护一处；wiki 导出也顺带支持了表格。

代价：改行内正则或块级规则会同时影响 wiki 和合规材料的导出，两边的测试都要跑。只支持一个很小的 Markdown 子集，不支持嵌套列表和内联 HTML；导出文件里的链接不能点击，只能看到文字形式的网址。

## 来源

- spec：[2026-11-20-compliance-docs-design.md](../../../../docs/superpowers/specs/2026-11-20-compliance-docs-design.md) 第 8 节；计划：[2026-11-20-compliance-docs.md](../../../../docs/superpowers/plans/2026-11-20-compliance-docs.md) Task 1
- 提交：425d0f5（抽出并删除 wiki 内的私有实现）、d25acc7（合规材料导出接入）
- 代码：[mdhtml.ts](../../../../packages/core/mdhtml.ts)（`INLINE`、`inline`、`cells`、`renderMdHtml`）、[wiki/export.ts](../../../../packs/wiki/export.ts)（`pageToHtml`）、[docs-export.ts](../../../../packs/compliance/docs-export.ts)（`docHtml`）
- 相关记录：[材料起草](../feature/2026-11-20-compliance-doc-drafting.md)
