#!/bin/sh
# 其他站点有独立的续期钩子，此处只处理客服站点。
set -eu
[ "${RENEWED_LINEAGE:-}" = '/etc/letsencrypt/live/kf.booksee.top' ] || exit 0
/usr/bin/openssl x509 -in "$RENEWED_LINEAGE/fullchain.pem" -noout -checkend 86400
/usr/bin/openssl verify -verify_hostname kf.booksee.top -untrusted "$RENEWED_LINEAGE/chain.pem" "$RENEWED_LINEAGE/cert.pem"
/usr/sbin/nginx -t
/usr/bin/systemctl is-active --quiet nginx.service
/usr/bin/systemctl reload nginx.service
