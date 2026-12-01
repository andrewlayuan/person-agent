# AGENTS.md — person-agent（天枢 Tianshu）

给在本仓库里工作的编码 Agent 的约定。用户说明见 [README.md](README.md)。

## 决策记录

- **持久的决策理由写进 Agent Note。** 当一次改动包含代码、测试和 README 说明不了、但以后还会用到的理由（为什么这么做、放弃了什么、有什么代价）时，在同一个提交里新增或更新 [`.agents/notes/`](.agents/notes/README.md) 下的记录。机械改动和局部界面调整不用写。
- **先搜后写。** 新增前先在 `.agents/notes/` 里搜索同一决策的已有记录；有就更新那一份。决策被推翻时写新记录，新旧互相链接。
- **`implemented/` 记录跟着代码走。** 改动移动了文件、改了表名、字段、默认值或上限时，在同一个提交里更新相关记录里的这些事实。
- **备选方案要有据可查，不能编。** 格式与规则见 [.agents/notes/README.md](.agents/notes/README.md)，提交前运行 `npm run verify:notes`。
- `docs/superpowers/` 下的 spec 和计划是写完即止的历史文档，不随代码更新；现状以代码和 Agent Note 为准。

## 常用命令

```bash
npm start              # 启动服务（apps/server/main.ts）
npm test               # 全部测试
npm run verify:notes   # 校验 Agent Note 格式与链接
```

线上由 `person-agent.service`（systemd，部署目录 `/opt/person-agent`，环境变量在 `/etc/person-agent/opc.env`）运行，数据在 `data/opc.db`（SQLite，迁移在 `packages/core/db.ts`）。
