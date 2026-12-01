#!/usr/bin/env bash
# 一次性迁移：部署从 opc-agent 改名为 person-agent。
#   目录      /opt/opc-agent            → /opt/person-agent
#   服务      opc-agent.service         → person-agent.service（沿用原单元的全部配置，只换路径和名称）
#   环境变量  /etc/opc-agent/opc.env    → /etc/person-agent/opc.env
#             /opt/opc-agent.env        → /opt/person-agent.env（/opt/start.sh 里的引用一并改）
# 另外改写写死了旧绝对路径的本机文件：Python venv（agent-reach、.agent-reach-home 里的工具）、
# .dsh/profiles 的配置、指向旧路径的符号链接、git worktree 的 .git 文件。数据库和 data/ 不动。
#
# 用法：
#   sudo bash scripts/migrate-to-person-agent.sh --check       只检查，不做任何改动
#   sudo bash scripts/migrate-to-person-agent.sh               迁移（默认保留 /opt/opc-agent → /opt/person-agent 兼容链接）
#   sudo bash scripts/migrate-to-person-agent.sh --no-compat-link   迁移，不留兼容链接
#   sudo bash scripts/migrate-to-person-agent.sh --rollback    改回 opc-agent
#
# 仅供测试：MIGRATE_ROOT=<目录> 把所有文件操作放到这个假根目录下；SYSTEMCTL=<命令> 替换 systemctl。
set -euo pipefail

OLD=opc-agent
NEW=person-agent
R="${MIGRATE_ROOT:-}"
SYSTEMCTL="${SYSTEMCTL:-systemctl}"
# 只在这些子目录里改写文件内容和符号链接（相对部署目录）
REWRITE_DIRS=(agent-reach/.venv .agent-reach-home .dsh/profiles)

say() { printf '[migrate] %s\n' "$*"; }
die() { printf '[migrate] 错误：%s\n' "$*" >&2; exit 1; }
DONE=()
step() { DONE+=("$1"); say "✓ $1"; }

on_error() {
  printf '\n[migrate] 中途失败（第 %s 行）。已完成的步骤：\n' "$1" >&2
  for s in "${DONE[@]}"; do printf '  - %s\n' "$s" >&2; done
  printf '[migrate] 请按上面的清单手动收尾，或把输出发给维护者。\n' >&2
}

# 匹配「/opt/<名称>」后面紧跟 / . " ' 空格 冒号 或行尾的写法，不会误伤 /opt/opc-agent-starter 这类名字
pattern() { printf '/opt/%s([/."'"'"' :]|$)' "$1"; }

env_val() { # env_val 文件 变量名
  [[ -f $1 ]] || return 0
  sed -nE "s/^$2=['\"]?([^'\"]*)['\"]?\$/\\1/p" "$1" | tail -n 1
}

files_to_rewrite() { # files_to_rewrite 部署目录 旧名 → 以 NUL 分隔输出
  local d
  for d in "${REWRITE_DIRS[@]}"; do
    [[ -d $1/$d ]] && grep -rIlZE "$(pattern "$2")" "$1/$d" || true
  done
}

links_to_rewrite() { # links_to_rewrite 部署目录 旧名 → 以 NUL 分隔输出
  local d
  for d in "${REWRITE_DIRS[@]}"; do
    [[ -d $1/$d ]] && find "$1/$d" -type l -lname "/opt/$2/*" -print0 || true
  done
}

worktree_files() { # worktree_files 部署目录 → 各 worktree 的 .git 文件（物理路径）
  local g
  for g in "$1"/.git/worktrees/*/gitdir; do
    [[ -f $g ]] && printf '%s\n' "$R$(cat "$g")"
  done
}

move() { # move 旧名 新名 是否留兼容链接 是否只检查
  local from=$1 to=$2 link=$3 check=$4
  local src="$R/opt/$from" dst="$R/opt/$to"
  local unit_dir="$R/etc/systemd/system"
  local old_unit="$unit_dir/$from.service" new_unit="$unit_dir/$to.service"

  # ---- 检查 ----
  [[ -d $src && ! -L $src ]] || die "$src 不存在或不是真实目录（已经迁移过了？）"
  if [[ -e $dst || -L $dst ]]; then
    [[ -L $dst && $(readlink "$dst") == "/opt/$from" ]] || die "$dst 已存在"
  fi
  [[ -f $old_unit ]] || die "找不到 $old_unit"
  [[ ! -e $new_unit ]] || die "$new_unit 已存在"
  [[ ! -e $R/etc/$to ]] || die "$R/etc/$to 已存在"
  [[ ! -e $R/opt/$to.env ]] || die "$R/opt/$to.env 已存在"
  [[ ! -e $unit_dir/$from.service.d ]] || die "$unit_dir/$from.service.d 存在附加配置，请先手动合并"

  local envf="$R/etc/$from/opc.env"
  local port host
  port=$(env_val "$envf" OPC_PORT); port=${port:-4180}
  host=$(env_val "$envf" OPC_HOST); [[ -z $host || $host == 0.0.0.0 || $host == :: ]] && host=127.0.0.1

  local n_files n_links
  n_files=$(files_to_rewrite "$src" "$from" | tr -cd '\0' | wc -c)
  n_links=$(links_to_rewrite "$src" "$from" | tr -cd '\0' | wc -c)
  say "$from → $to"
  say "  目录：$src → $dst"
  say "  服务：$from.service → $to.service（当前 $("$SYSTEMCTL" is-active "$from" 2>/dev/null || true) / $("$SYSTEMCTL" is-enabled "$from" 2>/dev/null || true)）"
  say "  环境变量：$R/etc/$from → $R/etc/$to；$R/opt/$from.env → $R/opt/$to.env"
  say "  改写路径：$n_files 个文件、$n_links 个符号链接；worktree：$(worktree_files "$src" | wc -l) 个"
  say "  健康检查：http://$host:$port/login"
  [[ $check == 1 ]] && { say "检查通过，没有做任何改动。"; return 0; }

  trap 'on_error $LINENO' ERR
  cd /

  # ---- 停服 ----
  local was_active=0 was_enabled=0
  "$SYSTEMCTL" is-active --quiet "$from" && was_active=1
  "$SYSTEMCTL" is-enabled --quiet "$from" && was_enabled=1
  "$SYSTEMCTL" stop "$from"
  step "停止 $from.service"

  # ---- 目录 ----
  [[ -L $dst ]] && rm "$dst"
  mv "$src" "$dst"
  step "目录改名为 $dst"

  # ---- 改写绝对路径（GNU sed -i 会保留属主和权限）----
  files_to_rewrite "$dst" "$from" | xargs -0 -r sed -i -E "s#$(pattern "$from")#/opt/$to\\1#g"
  local l t owner
  while IFS= read -r -d '' l; do
    t=$(readlink "$l"); owner=$(stat -c '%u:%g' "$l")
    ln -sfn "/opt/$to/${t#/opt/$from/}" "$l"
    chown -h "$owner" "$l"
  done < <(links_to_rewrite "$dst" "$from")
  step "改写 venv / .dsh 配置里的绝对路径（$n_files 个文件、$n_links 个链接）"

  local wt
  while IFS= read -r wt; do
    [[ -f $wt ]] && sed -i "s#/opt/$from/.git/#/opt/$to/.git/#" "$wt"
  done < <(worktree_files "$dst")
  step "修复 git worktree 指向"

  # ---- 环境变量文件 ----
  [[ -d $R/etc/$from ]] && mv "$R/etc/$from" "$R/etc/$to"
  [[ -f $R/opt/$from.env ]] && mv "$R/opt/$from.env" "$R/opt/$to.env"
  if [[ -f $R/opt/start.sh ]]; then
    sed -i -E "s#$(pattern "$from")#/opt/$to\\1#g" "$R/opt/start.sh"
  fi
  step "环境变量文件改名，/opt/start.sh 已更新"

  # ---- systemd ----
  local desc_from desc_to
  if [[ $to == "$NEW" ]]; then desc_from='OPC Agent'; desc_to='Person Agent'; else desc_from='Person Agent'; desc_to='OPC Agent'; fi
  sed -E -e "s#$(pattern "$from")#/opt/$to\\1#g" -e "s#/etc/$from/#/etc/$to/#g" -e "s#^Description=$desc_from#Description=$desc_to#" \
    "$old_unit" > "$new_unit"
  chmod 644 "$new_unit"
  [[ $was_enabled == 1 ]] && "$SYSTEMCTL" disable "$from" >/dev/null 2>&1 || true
  rm "$old_unit"
  "$SYSTEMCTL" daemon-reload
  step "新建 $to.service，删除 $from.service"

  if [[ $link == 1 ]]; then
    ln -s "/opt/$to" "$R/opt/$from"
    step "兼容链接 $R/opt/$from → /opt/$to"
  fi

  [[ $was_enabled == 1 ]] && "$SYSTEMCTL" enable "$to" >/dev/null 2>&1
  if [[ $was_active == 1 ]]; then
    "$SYSTEMCTL" start "$to"
    step "启动 $to.service"
  fi
  trap - ERR

  # ---- 健康检查 ----
  if [[ $was_active == 1 && -z $R ]] && command -v curl >/dev/null; then
    local i code=000
    for i in $(seq 1 30); do
      code=$(curl -s -o /dev/null -w '%{http_code}' "http://$host:$port/login" || true)
      [[ $code == 200 ]] && break
      sleep 1
    done
    if [[ $code == 200 ]]; then
      say "健康检查通过：http://$host:$port/login 返回 200"
    else
      say "健康检查失败（最后状态码 $code），最近日志："
      journalctl -u "$to" -n 40 --no-pager || true
      say "需要回滚时运行：sudo bash /opt/$to/scripts/migrate-to-person-agent.sh --rollback"
      exit 1
    fi
  fi
  say "完成。"
}

main() {
  local mode=migrate link=1 check=0 a
  for a in "$@"; do
    case $a in
      --rollback) mode=rollback ;;
      --no-compat-link) link=0 ;;
      --check) check=1 ;;
      -h | --help) sed -n '2,17p' "$0"; return 0 ;;
      *) die "未知参数：$a（见 --help）" ;;
    esac
  done
  [[ -n $R || $check == 1 || $EUID -eq 0 ]] || die "需要 root：sudo bash $0 $*"
  if [[ $mode == migrate ]]; then
    move "$OLD" "$NEW" "$link" "$check"
  else
    move "$NEW" "$OLD" 0 "$check"
  fi
}

# 整个脚本先读完再执行：迁移过程中脚本文件本身也会跟着目录移动
main "$@"
exit $?
