#!/bin/zsh
# 由管理员本机的脚本建立 SSH 隧道，仓库中不保存主机身份或登录资料。
set -eu
launcher="$HOME/.config/pc-weknora/打开管理后台.command"
if [[ ! -x "$launcher" || "$launcher" -ef "$0" ]]; then
    echo "未找到可用的本机管理脚本。请按《部署说明》中的 SSH 隧道步骤连接。"
    exit 1
fi
exec "$launcher" "$@"
