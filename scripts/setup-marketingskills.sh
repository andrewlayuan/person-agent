#!/bin/sh
# 获取 marketingskills（https://github.com/coreyhaines31/marketingskills，MIT）并固定到已审阅的提交。
# 运营模块生成平台文案时只读取其中几个 Markdown 文件的指定段落（见 packs/growth/methods.ts 的 METHOD_PLAN），
# 不执行仓库里的任何脚本。
# 升级：确认新提交内容后修改 MARKETING_SKILLS_REV 再运行本脚本，并检查 METHOD_PLAN 里的标题是否还在。
set -eu
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
REPO="https://github.com/coreyhaines31/marketingskills"
MARKETING_SKILLS_REV="2bf95edb4ebd37198ab7fd18b99ba95c2145ec64"
DIR="$ROOT/marketingskills"

if [ ! -d "$DIR/.git" ]; then
  git clone --quiet "$REPO" "$DIR"
fi
if ! git -C "$DIR" cat-file -e "$MARKETING_SKILLS_REV^{commit}" 2>/dev/null; then
  git -C "$DIR" fetch --quiet origin
fi
git -C "$DIR" -c advice.detachedHead=false checkout --quiet "$MARKETING_SKILLS_REV"

echo "marketingskills @ $(git -C "$DIR" rev-parse --short HEAD)：已就绪（$DIR），重启服务后生效"
