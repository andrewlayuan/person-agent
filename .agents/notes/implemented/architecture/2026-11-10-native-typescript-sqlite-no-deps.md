# Agent Note: 原生 TypeScript + node:sqlite、零第三方依赖、SQLite 线性迁移

Status: implemented

## 问题

服务单机部署：一个 Node 进程由 systemd 常驻，数据都在本机一个 SQLite 文件里，同一个库文件还会被 DeepSeek Harness 拉起的 MCP 子进程打开。功能在三周内从情报雷达扩展到产品顾问、知识库、Wiki、合规、运营，几乎每个功能都要新增表，已经在用的库必须能原地升级、不丢数据。

## 决策

- **直接运行 `.ts`**：`npm start` 即 `node --disable-warning=ExperimentalWarning apps/server/main.ts`，依靠 Node 内置的类型剥离，没有构建步骤，也没有 `tsconfig`。`package.json` 只声明 `engines.node >=22.18.0`，没有 `dependencies` / `devDependencies`。实施计划里约定只写可以被剥离的类型语法（不用 `enum`、`namespace`、构造函数参数属性）。
- **存储用 `node:sqlite`**：`packages/core/db.ts` 的 `openDb()` 用同步的 `DatabaseSync` 打开 `<OPC_DATA_DIR>/opc.db`（默认 `data/opc.db`，目录 0700），设置 `journal_mode = WAL`、`foreign_keys = ON`、`busy_timeout = 5000`。全文检索用 FTS5 的 `trigram` 分词（如 `items_fts`），中文不需要额外分词器。MCP 服务用 `openDb(path, { readOnly: true })`，只读、不跑迁移。
- **前端无框架**：`apps/server/public/` 下是原生 ES module（`app.js`、`kb.js`、`wiki.js` 等）和手写 CSS，不打包。静态文件只按 `apps/server/http.ts` 里 `STATIC` 表的固定路径提供。
- **测试用 `node --test`**：测试与源码同目录（`*.test.ts`），界面流程用 `apps/server/ui-sim.test.mjs` 模拟。
- **需要第三方能力时不进 npm**：zip 读写用 `node:zlib` 自己实现，原型 HTML 清理用自写分词器（见 LLM Wiki 与原型的设计文档）；PDF、OCR、旧版 Office 转换调用系统命令（`pdftotext`、`tesseract`、LibreOffice）；Agent-Reach 装在自己的 venv 里，通过 `bin/agent-reach` 以子进程调用。

## 迁移约定

- `packages/core/db.ts` 的 `MIGRATIONS` 是一个 SQL 字符串数组，第 N 项就是第 N 版；`PRAGMA user_version` 记录库已经执行到第几版。当前共 19 版，新库打开后 `user_version` 为 19。
- `migrate()` 从 `user_version` 开始逐版执行：每一版在独立的 `BEGIN … COMMIT` 里执行 SQL 并写入新的 `user_version`，出错就回滚并抛出，服务随之启动失败，不会停在半个版本上。
- 只在末尾追加，不改已经发布的项；没有回退（down）迁移。不再使用的表保留不删，例如第 1 版的 `briefs`（第 19 版的注释写明不再使用、旧数据保留）。
- 第 16 版起，每一项上方用注释写明编号和用途。
- 有 12 个测试文件断言 `user_version`，部分测试还维护一份"退回旧版本"的 DROP 列表；每加一版都要同步改这些测试（各功能的实施计划里都把这一步列为固定步骤）。

## 备选方案

<!-- agent-note: alternatives-not-recorded (补记的历史决策) -->

## 影响

收益：部署只要 Node 和仓库本身，`git pull` 后重启即可，systemd 单元直接执行 `node … apps/server/main.ts`；依赖审计面只有 Node 和几个系统命令。迁移按版本号单向推进，任何旧库打开时自动补齐，测试可以用临时库覆盖迁移路径。

代价：
- 硬性要求 Node ≥ 22.18；`node:sqlite` 仍是实验特性，所有入口都要关掉 `ExperimentalWarning`，API 变动需要自己跟进。
- 类型只被剥离、不被检查，仓库里没有类型检查步骤，类型错误只能靠测试暴露。
- `DatabaseSync` 是同步调用，慢查询会阻塞整个事件循环；长任务（导出、批量入库）要自己控制粒度。
- zip、HTML 清理这类通常交给成熟库的代码要自己维护和审查。
- 每加一版迁移要改十几个测试文件；降级代码时没有自动回退表结构的手段。

## 来源

- 提交：`962783f`（首个提交，`package.json`、`packages/core/db.ts` 第 1 版）、`e158042` / `e32c061` / `ef1e98a`（迁移 17–19 及对应的 `user_version` 测试改动）
- 设计与计划：`docs/superpowers/plans/2026-11-10-pm-multiturn.md`（类型语法约束、零依赖）、`docs/superpowers/specs/2026-11-17-llm-wiki-design.md`（自写 zip）、`docs/superpowers/specs/2026-11-16-prd-prototype-design.md`（自写 HTML 清理）
- 代码：[packages/core/db.ts](../../../../packages/core/db.ts)（`MIGRATIONS`、`openDb`、`migrate`）、[package.json](../../../../package.json)、[apps/server/http.ts](../../../../apps/server/http.ts)（`STATIC`）
