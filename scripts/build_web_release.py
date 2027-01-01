#!/usr/bin/env python3
"""Build a reproducible SoundIsle web release directory and tarball.

The script only packages files that already exist in ``site/``. It does not
deploy, reload nginx, or touch any server. Run it from the repository root:

    python scripts/build_web_release.py \\
        --version web-v18-schema3 \\
        --cache 20270101-schema3 \\
        --title "网页音频诊断版" \\
        --include-beta
"""
from __future__ import annotations

import argparse
import hashlib
import io
import shutil
import tarfile
from pathlib import Path

FILES = [
    "index.html",
    "app.js",
    "performance.js",
    "style.css",
    "gate.js",
    "servers.js",
    "logo.svg",
    "isle.svg",
]
BETA_SUBDIR = "beta/audio-v18"
BETA_URL = "https://wwryuyin.online/beta/audio-v18/"


def sha256(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def write_text(path: Path, text: str) -> None:
    path.write_bytes(text.encode("utf-8"))


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--version", required=True, help="release id, e.g. web-v18-schema3")
    parser.add_argument("--cache", required=True, help="cache-busting version in site/index.html")
    parser.add_argument("--title", default="网页端发布包")
    parser.add_argument("--out-dir", default="")
    parser.add_argument("--tgz", default="")
    parser.add_argument("--include-beta", action="store_true", help="also write install-beta.sh for the isolated path")
    parser.add_argument("--summary", default="", help="one-line summary shown in package README")
    parser.add_argument("--test-notes", default="", help="verification summary shown in package README")
    args = parser.parse_args()

    root = Path(__file__).resolve().parent.parent
    site = root / "site"
    out_dir = Path(args.out_dir) if args.out_dir else root / "release" / args.version
    tgz = Path(args.tgz) if args.tgz else root / "release" / f"SoundIsle-Web-{args.version.removeprefix('web-')}.tgz"
    out_dir = out_dir.resolve()
    tgz = tgz.resolve()
    if root not in out_dir.parents or root not in tgz.parents:
        raise SystemExit("output must stay inside the repository")

    missing = [name for name in FILES if not (site / name).is_file()]
    if missing:
        raise SystemExit(f"missing site files: {', '.join(missing)}")

    index = (site / "index.html").read_bytes()
    if args.cache.encode() not in index:
        raise SystemExit(f"site/index.html does not reference cache version {args.cache}")
    app = (site / "app.js").read_bytes()
    if b"audioDiagnostics" not in app:
        raise SystemExit("site/app.js does not contain audioDiagnostics; not packaging an unfinished build")

    if out_dir.exists():
        shutil.rmtree(out_dir)
    web = out_dir / "web"
    web.mkdir(parents=True)
    for name in FILES:
        shutil.copyfile(site / name, web / name)

    summary = args.summary or "网页音频诊断版 v18-schema3：音频行为与 v17/v16 保持一致；诊断 schema 3 增加 silentConcealedSamples、jitterBufferDelayAvgMs、音频元素暂停/恢复配对与时间、route 创建/替换/释放计数、每轮累计值与窗口增量及未验证范围，并对昵称、设备标识、IP、本地路径和凭据脱敏；不改 SFU、码率、UDP 缓冲区或 AudioContext 路由。"
    test_notes = args.test_notes or "验收结果以仓库 docs/automation/ 的 Phase 报告与最终发布报告为准；真实 5 人房间/声卡听感仍需参与者复验。"

    install_beta = ""
    if args.include_beta:
        install_beta = f"""#!/usr/bin/env bash
# Install ONLY the isolated beta path; no nginx reload or backend restart is needed.
set -euo pipefail
cd -- "$(dirname -- "$0")"
sha256sum -c SHA256SUMS
root=/var/www/wwryuyin.online/{BETA_SUBDIR}
install -d -m 755 "$root"
for f in index.html app.js performance.js style.css gate.js servers.js logo.svg isle.svg; do
  install -m 644 "web/$f" "$root/$f"
done
echo "SoundIsle {args.version} beta installed at {BETA_URL}"
echo "Online root was not modified; nginx/backend were not reloaded or restarted."
"""

    update_sh = """#!/usr/bin/env bash
set -euo pipefail
cd -- "$(dirname -- "$0")"
sha256sum -c SHA256SUMS
root=/var/www/wwryuyin.online
backup=/root/wwryuyin.online.before-{version}-$(date +%Y%m%d-%H%M%S)
install -d -m 755 "$root"
cp -a "$root" "$backup"
for f in index.html app.js performance.js style.css gate.js servers.js logo.svg isle.svg; do
  install -m 644 "web/$f" "$root/$f"
done
nginx -t
systemctl reload nginx
echo "SoundIsle {version} installed. Backend was not restarted. Backup: $backup"
""".replace("{version}", args.version)

    readme = f"""# 音岛 SoundIsle · {args.title}（{args.version}）

{summary}

- 缓存版本：`{args.cache}`
- 源码分支/标签：`test/web-audio-v18` / `{args.version}`
- 前序线上版本：`web-v17-diagnostics1`（`test/web-audio-v17` @ `5d9422d`，线上备份 `/root/wwryuyin.online.before-web-v17-diagnostics1-20270101-162646`）；v18 从 v17 切出，音频行为不变，仅扩展诊断 schema 3、隐私脱敏和自动化可观测性。
- 基线好版本：`web-v14-good-20261230`（网页 v14，`share-quality8`）；v15-beta1 保留但不要部署。
- 本包不覆盖线上根目录、不修改 SFU/信令/端口、不重启后端。`update-web.sh` 是正式的备份/替换脚本，**未获确认不要执行**；`install-beta.sh` 只把文件放到独立子路径，供在线测试。
- 隔离测试地址（安装后）：<{BETA_URL}>
- 回退：本次 `update-web.sh` 会自动生成 `/root/wwryuyin.online.before-{args.version}-<时间>`；也可回退到 v17 备份 `/root/wwryuyin.online.before-web-v17-diagnostics1-20270101-162646` 或 Git 标签 `web-v17-diagnostics1`；更早回退 v16 标签 `web-v16-audio-fix1`。

## 包内容

- `web/`：完整静态网页文件；
- `SHA256SUMS`：目录与网页文件校验和；
- `update-web.sh`：正式替换线上根目录（备份 + 校验 + nginx -t + 只重载 Nginx）；
- `install-beta.sh`：安装到独立 `/beta/audio-v18/` 路径，不重载 Nginx、不重启后端（仅在 `--include-beta` 时生成）。

## 验证摘要

{test_notes}

## 验收边界

- 自动化结果是真实无头 Chrome + 合成音频/故障注入，以及本地真实 SFU + 5 个隔离 Chrome 的 E2E；不等同于真实蓝牙、USB 声卡、HyperX/HDMI 切换或真人 5 人房间听感。
- 立体声是否端到端生效取决于浏览器 SDP 与现有 SFU 协商；本包不修改服务器协议，若协商为单声道会如实记录。
- 本包只包含网页静态文件，不包含 Windows 原生端变更。诊断 schema 3 导出/复制内容已脱敏：不含昵称、peer/设备标识、IP、本地路径、token、房间码、密码、私钥或原始音频；仍仅发送给项目团队。
"""
    write_text(out_dir / "README.md", readme)
    write_text(out_dir / "update-web.sh", update_sh)
    if install_beta:
        write_text(out_dir / "install-beta.sh", install_beta)

    names = ["README.md", "update-web.sh"] + (["install-beta.sh"] if install_beta else []) + [f"web/{n}" for n in FILES]
    sums = "".join(f"{sha256((out_dir / name).read_bytes())}  {name}\n" for name in sorted(names))
    write_text(out_dir / "SHA256SUMS", sums)

    # Deterministic tar.gz: sorted members, normalized metadata.
    with tgz.open("wb") as raw:
        with tarfile.open(fileobj=raw, mode="w:gz", format=tarfile.PAX_FORMAT) as tf:
            for name in sorted(names + ["SHA256SUMS"]):
                data = (out_dir / name).read_bytes()
                info = tarfile.TarInfo(f"{args.version}/{name}")
                info.size = len(data)
                info.mtime = 0
                info.uid = info.gid = 0
                info.uname = info.gname = ""
                info.mode = 0o755 if name.endswith(".sh") else 0o644
                tf.addfile(info, io.BytesIO(data))
    print(f"release_dir={out_dir}")
    print(f"release_tgz={tgz} bytes={tgz.stat().st_size} sha256={sha256(tgz.read_bytes())}")
    print(f"files={len(names)}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
