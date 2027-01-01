#!/usr/bin/env bash
# Install ONLY the isolated beta path; no nginx reload or backend restart is needed.
set -euo pipefail
cd -- "$(dirname -- "$0")"
sha256sum -c SHA256SUMS
root=/var/www/wwryuyin.online/beta/audio-v17
install -d -m 755 "$root"
for f in index.html app.js performance.js style.css gate.js servers.js logo.svg isle.svg; do
  install -m 644 "web/$f" "$root/$f"
done
echo "SoundIsle web-v17-diagnostics1 beta installed at https://wwryuyin.online/beta/audio-v17/"
echo "Online root was not modified; nginx/backend were not reloaded or restarted."
