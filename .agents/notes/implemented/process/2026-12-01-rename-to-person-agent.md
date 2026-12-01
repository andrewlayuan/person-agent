# Agent Note: 项目与部署从 opc-agent 改名为 person-agent，内部的 OPC 名称保留

Status: implemented

## 问题

用户要求把项目名称从 opc-agent 改成 person-agent，范围包括 GitHub 仓库，之后又要求部署目录和 systemd 服务也一起改（见对话记录）。

改名前，主机上有不少地方写死了 `/opt/opc-agent` 这个绝对路径，单改一处服务就起不来：
- systemd 单元的 `WorkingDirectory` 和 `ReadWritePaths`；
- `/etc/opc-agent/opc.env`、`/opt/opc-agent.env`、`/opt/start.sh`；
- Python venv 脚本开头的 shebang 和 `pyvenv.cfg`；
- `.agent-reach-home` 里各工具的 venv 和一个绝对路径符号链接；
- `.dsh/profiles` 的配置；
- `/opt/opc-wt-p2` 这个 worktree 的 `.git` 文件。

## 决策

- GitHub 仓库改名为 `andrewlayuan/person-agent`（`gh repo rename`），本地 `origin` 已换成新地址；旧地址由 GitHub 自动跳转。
- `package.json` 的 `name`、README 和 AGENTS.md 的标题、`bin/` 里的注释、`integrations/dsh/opc-radar.cordis.yml` 里的路径，都改成 person-agent 和 `/opt/person-agent`。
- 部署迁移由 [scripts/migrate-to-person-agent.sh](../../../../scripts/migrate-to-person-agent.sh) 完成，需要 root 执行：
  - 停服务；把目录改名为 `/opt/person-agent`；在 `agent-reach/.venv`、`.agent-reach-home`、`.dsh/profiles` 里改写写死的旧路径和指向旧路径的符号链接；修复 worktree 的指向。
  - 把两个环境变量文件改名，并更新 `/opt/start.sh`。
  - 用原单元生成 `person-agent.service`，只换路径和 Description，加固配置原样保留；然后删掉旧单元、启动新单元，再请求 `/login` 做健康检查。
  - 支持 `--check`（只读预检）和 `--rollback`。在假根目录里实测过：回滚后与迁移前逐字节一致。
- 默认保留兼容链接 `/opt/opc-agent → /opt/person-agent`。IDE 工作区、DSH 的历史会话、`docs/superpowers/` 里的旧命令都还指向旧路径，有这个链接就不会失效。不需要时可以直接删掉，迁移时也可以加 `--no-compat-link` 不建。
- **以下名称不改**：环境变量前缀 `OPC_*`（包括 `OPC_AGENT_REACH`）、数据库 `data/opc.db`、MCP 服务 `mcp/opc-radar` 和工具名 `opc_radar`、产品名「OPC Radar」、上游目录 `opc-agent-starter/`。这些名字不含部署路径，它们出现在环境变量文件、DSH 配置和外部 MCP 客户端里，改了会让现有配置失效，却没有任何功能上的收益。
- `docs/superpowers/` 是历史文档，不随这次改名修改。

## 备选方案

**只改仓库名和文档，部署目录和服务名保持 opc-agent**：这是第一轮的做法。用户随后明确要求部署目录和 systemd 服务也改。

**迁移后重建所有 venv，不做文本改写**：`agent-reach` 和 `.agent-reach-home` 里的工具 venv 都要重新安装依赖，需要联网，耗时也更长。venv 里写到绝对路径的只有脚本开头、`pyvenv.cfg` 和安装元数据这些文本文件，逐处改写就能恢复，而且可以原样回滚。

**连同 `OPC_*` 环境变量、`opc.db` 和 `opc_radar` 一起改名**：理由见上面的「以下名称不改」：会让现有环境变量文件、DSH 配置和外部 MCP 客户端失效，换不来功能上的好处。

## 影响

收益：项目名、仓库名、部署目录和服务名统一成 person-agent。迁移有预检、健康检查和回滚，停服时间就是一次重启。

代价：
- 外部名称改了，内部仍叫 OPC，新人可能会疑惑，这份记录就是用来说明原因的。
- 改名前的 systemd 日志要用 `journalctl -u opc-agent` 查看。
- 只要兼容链接还在，旧路径照样能用，残留的旧路径引用不会暴露出来。
