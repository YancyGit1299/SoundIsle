#!/usr/bin/env bash
set -euo pipefail
cd -- "$(dirname -- "$0")"
sha256sum -c SHA256SUMS
root=/var/www/wwryuyin.online
backup=/root/wwryuyin.online.before-web-v17-diagnostics1-$(date +%Y%m%d-%H%M%S)
install -d -m 755 "$root"
cp -a "$root" "$backup"
for f in index.html app.js performance.js style.css gate.js servers.js logo.svg isle.svg; do
  install -m 644 "web/$f" "$root/$f"
done
nginx -t
systemctl reload nginx
echo "SoundIsle web-v17-diagnostics1 installed. Backend was not restarted. Backup: $backup"
