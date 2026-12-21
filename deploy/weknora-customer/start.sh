#!/bin/sh
# 仅供独立实例首次启动与后续重启。环境变量只读文件，拒绝意外继承同名密码。
set -eu
cd "$(dirname "$0")"
if docker compose version >/dev/null 2>&1; then
    compose() { docker compose -f compose.yaml "$@"; }
elif command -v docker-compose >/dev/null 2>&1; then
    compose() { docker-compose -f compose.yaml "$@"; }
else
    echo "请先安装 Docker 与 Compose v2 或更高版本。" >&2
    exit 1
fi
case "${1:-}" in --check|--customer|'') ;; *) echo "sh start.sh [--check | --customer]" >&2; exit 2 ;; esac
unset DB_PASSWORD REDIS_PASSWORD JWT_SECRET SYSTEM_AES_KEY SYSTEM_SIGNING_KEY ADMIN_EMAIL REGISTRY_PREFIX
unset DISABLE_REGISTRATION MODE HUMAN_URL BACKUP_PHONE SITE_ORIGIN PUBLIC_KBS CHANNEL_ID EMBED_TOKEN COMPOSE_PROJECT_NAME
unset TRIAL_DOCUMENT_ID WX_LOGIN WX_APP_ID WX_APP_SECRET WX_HISTORY_KEY WX_CONTACT AI_DISCLOSURE
if [ ! -f .env ]; then
    if [ -e published ] || [ "${1:-}" = '--customer' ]; then
        echo "目录已使用，请从加密备份恢复 .env，禁止重建密钥。" >&2
        exit 1
    fi
    volumes=$(docker volume ls -q --filter label=com.docker.compose.project=pc-weknora)
    if [ -n "$volumes" ]; then
        echo "已发现现有数据卷，请先确认项目并恢复配套密钥。" >&2
        exit 1
    fi
    printf '首次初始化的管理邮箱  '
    read -r email
    printf '%s\n' "$email" | grep -Eq '^[a-zA-Z0-9._+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$' || exit 2
    command -v openssl >/dev/null
    (
        umask 077
        set -C
        printf 'ADMIN_EMAIL=%s\n' "$email" > .env
        for key in DB_PASSWORD REDIS_PASSWORD JWT_SECRET SYSTEM_AES_KEY SYSTEM_SIGNING_KEY; do
            size=32
            if [ "$key" = SYSTEM_AES_KEY ]; then size=16; fi
            value=$(openssl rand -hex "$size")
            printf '%s=%s\n' "$key" "$value" >> .env
        done
        printf '%s\n' 'DISABLE_REGISTRATION=false' 'MODE=setup' 'SITE_ORIGIN=https://kf.booksee.top' 'HUMAN_URL=' 'BACKUP_PHONE=' 'WX_LOGIN=off' 'WX_CONTACT=false' 'WX_APP_ID=' 'WX_APP_SECRET=' 'WX_HISTORY_KEY=' 'AI_DISCLOSURE=' 'CHANNEL_ID=' 'PUBLIC_KBS=' 'EMBED_TOKEN=' >> .env
    )
fi
chmod 600 .env
awk '/^[[:space:]]*(#|$)/ {next} !/^[A-Z_]+=[^[:space:]]*$/ {exit 1} {split($0,p,"="); if (++seen[p[1]]>1) exit 1}' .env || {
    echo ".env 请使用不带引号的单行 KEY=value，每项仅填写一次。" >&2
    exit 1
}
grep -Eq '^MODE=(setup|manual|preview|trial|excel|excel_pdf|live)$' .env || { echo "请检查运行模式。" >&2; exit 1; }
grep -Eq '^SYSTEM_AES_KEY=[a-fA-F0-9]{32}$' .env || { echo '请恢复原 32 字节 AES 密钥' >&2; exit 1; }
if ! grep -qx 'MODE=setup' .env; then
    grep -qx 'DISABLE_REGISTRATION=true' .env || { echo '请先关闭公开注册' >&2; exit 1; }
    grep -Eq '^SITE_ORIGIN=https://[a-z0-9.-]+$' .env || { echo '请设置 HTTPS 来源' >&2; exit 1; }
fi
if grep -qx 'MODE=preview' .env; then
    grep -Eq '"demo"[[:space:]]*:[[:space:]]*true' published/catalog.json || { echo '试用必须提供演示目录' >&2; exit 1; }
    if grep -Eq '^(CHANNEL_ID|PUBLIC_KBS|EMBED_TOKEN|HUMAN_URL|BACKUP_PHONE)=.' .env; then
        echo '试用不允许配置上游渠道或联系方式' >&2
        exit 1
    fi
fi
if grep -Eq '^MODE=(live|manual)$' .env; then
    grep -Eq '^HUMAN_URL=https://(work|kf)\.weixin\.qq\.com/kf/[a-zA-Z0-9_-]+$' .env || { echo '请设置微信客服链接' >&2; exit 1; }
    grep -Eq '^BACKUP_PHONE=\+?[0-9]{7,15}$' .env || { echo '请设置纯数字备用电话，可带国际区号' >&2; exit 1; }
fi
if grep -Eq '^MODE=(trial|excel|excel_pdf|live)$' .env; then
    grep -Eq '^CHANNEL_ID=[a-zA-Z0-9_-]{1,100}$' .env || { echo '请填写渠道 ID' >&2; exit 1; }
    grep -Eq '^EMBED_TOKEN=em_[a-zA-Z0-9_.-]{12,}$' .env || { echo '请填写渠道发布令牌' >&2; exit 1; }
fi
if grep -Eq '^MODE=(trial|excel|excel_pdf)$' .env; then
    if grep -qx 'MODE=trial' .env; then
        grep -Eq '^TRIAL_DOCUMENT_ID=[a-zA-Z0-9_-]{1,100}$' .env || { echo '请指定试用手册 ID' >&2; exit 1; }
    elif grep -Eq '^TRIAL_DOCUMENT_ID=.' .env; then
        echo '专用公开 Excel 库请清空旧手册 ID' >&2
        exit 1
    fi
    grep -Eq '^PUBLIC_KBS=[a-zA-Z0-9_-]{1,100}$' .env || { echo 'AI 试用只允许一个公开库' >&2; exit 1; }
    if ! grep -qx 'MODE=excel_pdf' .env && grep -Eq '^(HUMAN_URL|BACKUP_PHONE)=.' .env; then
        echo 'AI 试用请清空联系方式' >&2
        exit 1
    fi
elif grep -Eq '^TRIAL_DOCUMENT_ID=.' .env; then
    echo '非 AI 试用模式请清空手册 ID' >&2
    exit 1
fi
if grep -qx 'MODE=excel_pdf' .env; then
    if grep -Eq '^HUMAN_URL=.' .env; then
        grep -Eq '^HUMAN_URL=https://(work|kf)\.weixin\.qq\.com/kf/[a-zA-Z0-9_-]+$' .env || { echo '请核对微信客服链接' >&2; exit 1; }
    fi
    if grep -Eq '^BACKUP_PHONE=.' .env; then
        grep -Eq '^BACKUP_PHONE=\+?[0-9]{7,15}$' .env || { echo '请核对公开电话' >&2; exit 1; }
    fi
elif grep -Eq '^(WX_CONTACT=true|WX_LOGIN=(optional|required)|AI_DISCLOSURE=.)' .env; then
    echo '微信登录、原生客服和模型说明仅用于商品证书模式' >&2; exit 1
fi
if grep -E '^WX_CONTACT=.' .env | grep -Evq '^WX_CONTACT=(true|false)$'; then
    echo '请核对微信客服开关' >&2; exit 1
fi
if grep -Eq '^WX_LOGIN=(optional|required)$' .env; then
    grep -Eq '^WX_APP_ID=wx[a-f0-9]{16}$' .env &&
    grep -Eq '^WX_APP_SECRET=[a-zA-Z0-9_-]{32,128}$' .env &&
    grep -Eq '^WX_HISTORY_KEY=[a-fA-F0-9]{64}$' .env || { echo '请核对微信应用凭据和历史记录密钥' >&2; exit 1; }
elif grep -Eq '^WX_(APP_ID|APP_SECRET|HISTORY_KEY)=.' .env || grep -E '^WX_LOGIN=.' .env | grep -Evq '^WX_LOGIN=off$'; then
    echo '关闭登录请清空微信应用凭据和历史记录密钥，并另行安全备份' >&2; exit 1
fi
if grep -qx 'MODE=live' .env; then
    test -s published/catalog.json || { echo '请先准备正式目录' >&2; exit 1; }
    grep -Eq '"demo"[[:space:]]*:[[:space:]]*false' published/catalog.json || { echo '不能发布样例' >&2; exit 1; }
    grep -Eq '^PUBLIC_KBS=[a-zA-Z0-9_-]{1,100},[a-zA-Z0-9_-]{1,100}$' .env || { echo '请配置两个公开库' >&2; exit 1; }
    awk -F '[=,]' '$1 == "PUBLIC_KBS" && $2 == $3 { exit 1 }' .env || { echo '产品库和 FAQ 库不能相同' >&2; exit 1; }
fi
mkdir -p published
compose config --quiet
if grep -Eq '^MODE=(preview|trial|excel|excel_pdf)$' .env; then
    printf '%s\n' '<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>浏览器试用</title><h2>试用页暂时休息</h2><p>请稍后再试，报价和库存请与原销售人员核实。</p></html>' > published/contact.html
    chmod 644 published/contact.html
elif grep -Eq '^MODE=(live|manual)$' .env; then
    # 此文件独立于 Node 进程，即使容器重启，宿主 Nginx 也可以给出联系方式。
    url=$(sed -n 's/^HUMAN_URL=//p' .env)
    phone=$(sed -n 's/^BACKUP_PHONE=//p' .env)
    page=$(mktemp published/contact.XXXXXXXX)
    cat > "$page" <<EOF
<!doctype html><html lang="zh-CN"><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1"><title>联系人工</title>
<main style="margin:12vh auto;max-width:28em;padding:24px;font:18px/2 sans-serif;color:#152e3b">
<h2>联系人工</h2><p>智能咨询暂时休息。您可以把型号、配置和数量发给销售人员。</p>
<p><a href="$url">打开微信客服</a></p><p><a href="tel:$phone">拨打 $phone</a></p></main></html>
EOF
    chmod 644 "$page"
    mv "$page" published/contact.html
fi
if [ "${1:-}" = '--check' ]; then compose config --services; exit 0; fi
if [ "${1:-}" = '--customer' ]; then
    compose up -d --no-deps --force-recreate --wait --wait-timeout 90 customer
    exit 0
fi
compose up -d --wait --wait-timeout 300
compose ps
echo '管理端仅监听本机 18680。首次注册完成后，请关闭注册并按操作指南配置客户入口。'
