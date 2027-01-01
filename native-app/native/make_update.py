#!/usr/bin/env python3
"""Build a SoundIsle native auto-update manifest and optional patch ZIPs.

This tool is release tooling only; it does not run clients or touch production.
It reads an already-built full portable ZIP, derives the target file hashes and
creates per-file incremental patch ZIPs for explicitly supplied old packages.

Usage (from native-app/):
  python -X utf8 native/make_update.py \
    --package qa/dist/SoundIsle-Windows-x64-portable-0.2.0-rc.16.zip \
    --version 0.2.0-rc.16 \
    --min-updater-version 0.2.0-rc.16 \
    --out-dir ../releases/native-0.2.0-rc.16 \
    --tag native-0.2.0-rc.16 \
    --notes-file ../releases/native-0.2.0-rc.16/release-notes.txt

For a follow-up release, pass one or more old packages:
  --patch-from <old portable zip> [--patch-from <older zip> ...]

Outputs:
  native-update.json                    manifest (also a GitHub Release asset)
  SoundIsle-patch-<from>-to-<to>.zip    only changed files (top-level SoundIsle/)

The generated manifest lists the GitHub Release URL for each asset and, when
--server-base is given, a server URL for patches (and full when --server-full).
The client tries URLs in manifest order and then the fallback manifest.
"""
from __future__ import annotations

import argparse
import datetime as dt
import hashlib
import json
import pathlib
import sys
import zipfile

PRODUCT = "SoundIsle"
CHANNEL = "native-win-x64"
SCHEMA = 1
GITHUB_REPO_DEFAULT = "YancyGit1299/SoundIsle"
SERVER_BASE_DEFAULT = "https://wwryuyin.online/updates/native"
REQUIRED_FILES = (
    "SoundIsle.exe", "SoundCore.exe", "LoopbackCapture.exe", "ffmpeg.exe",
    "libopus.dll", "VERSION", "SHA256SUMS", "Update-SoundIsle.ps1",
)


def die(msg: str) -> "NoReturn":
    print("ERROR: " + msg, file=sys.stderr)
    raise SystemExit(2)


def sha256_bytes(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def sha256_file(path: pathlib.Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(1024 * 1024), b""):
            h.update(chunk)
    return h.hexdigest()


def read_package(path: pathlib.Path) -> tuple[dict[str, dict], str, dict[str, bytes]]:
    """Return (files metadata, VERSION, raw bytes) from a portable ZIP."""
    if not path.is_file():
        die(f"package not found: {path}")
    files: dict[str, dict] = {}
    blobs: dict[str, bytes] = {}
    version = ""
    try:
        with zipfile.ZipFile(path) as z:
            for info in z.infolist():
                name = info.filename
                if name.endswith("/"):
                    continue
                if not name.startswith("SoundIsle/") or "/" in name[len("SoundIsle/"):]:
                    die(f"unexpected package entry: {name}")
                rel = name[len("SoundIsle/"):]
                if rel in files:
                    die(f"duplicate package entry: {rel}")
                data = z.read(info)
                files[rel] = {"sha256": sha256_bytes(data), "bytes": len(data)}
                blobs[rel] = data
                if rel == "VERSION":
                    version = data.decode("utf-8-sig").strip()
    except zipfile.BadZipFile:
        die(f"not a valid ZIP: {path}")
    if not version:
        die("package has no SoundIsle/VERSION")
    for req in REQUIRED_FILES:
        if req not in files:
            die(f"package missing required file: {req}")
    if "SoundIsle.team" in files or any(k.endswith(".team") for k in files):
        die("package contains a .team file")
    return files, version, blobs


def github_asset_url(repo: str, tag: str, filename: str) -> str:
    return f"https://github.com/{repo}/releases/download/{tag}/{filename}"


def write_patch(old_zip: pathlib.Path, new_blobs: dict[str, bytes], new_files: dict[str, dict],
                out_path: pathlib.Path, old_version: str, new_version: str) -> dict:
    old_files, old_ver, _ = read_package(old_zip)
    if old_ver == new_version:
        die(f"patch source has the same version as target: {old_zip}")
    changed = []
    for name in sorted(new_files):
        if name not in old_files or old_files[name] != new_files[name]:
            changed.append(name)
    if "VERSION" not in changed:
        die(f"old package version does not differ ({old_ver}); refusing empty patch")
    out_path.parent.mkdir(parents=True, exist_ok=True)
    with zipfile.ZipFile(out_path, "w", compression=zipfile.ZIP_DEFLATED, compresslevel=6) as z:
        for name in changed:
            zi = zipfile.ZipInfo("SoundIsle/" + name, date_time=(2027, 1, 1, 0, 0, 0))
            zi.compress_type = zipfile.ZIP_DEFLATED
            zi.external_attr = 0o644 << 16
            z.writestr(zi, new_blobs[name])
    return {
        "from": [old_version],
        "file": out_path.name,
        "bytes": out_path.stat().st_size,
        "sha256": sha256_file(out_path),
        "changedFiles": changed,
    }


def main(argv: list[str]) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--package", type=pathlib.Path, required=True, help="new full portable ZIP")
    ap.add_argument("--version", required=True, help="target version, must match SoundIsle/VERSION")
    ap.add_argument("--min-updater-version", required=True,
                    help="oldest client updater that may apply this manifest")
    ap.add_argument("--patch-from", type=pathlib.Path, action="append", default=[],
                    help="old portable ZIP to build an incremental patch from (repeatable)")
    ap.add_argument("--out-dir", type=pathlib.Path, required=True)
    ap.add_argument("--tag", required=True, help="GitHub Release tag, e.g. native-0.2.0-rc.16")
    ap.add_argument("--github-repo", default=GITHUB_REPO_DEFAULT)
    ap.add_argument("--server-base", default=SERVER_BASE_DEFAULT,
                    help="primary server base URL (pass '' to disable server URLs)")
    ap.add_argument("--server-full", action="store_true",
                    help="also put the full ZIP URL on the primary server (only after uploading it)")
    ap.add_argument("--notes", default="")
    ap.add_argument("--notes-file", type=pathlib.Path, default=None)
    ap.add_argument("--published-at", default=None, help="ISO-8601 timestamp (default: now UTC)")
    args = ap.parse_args(argv)

    package = args.package.resolve()
    out_dir = args.out_dir.resolve()
    out_dir.mkdir(parents=True, exist_ok=True)
    files, package_version, blobs = read_package(package)
    if package_version != args.version:
        die(f"--version {args.version!r} != package VERSION {package_version!r}")

    notes = args.notes
    if args.notes_file:
        if not args.notes_file.is_file():
            die(f"notes file not found: {args.notes_file}")
        notes = args.notes_file.read_text(encoding="utf-8-sig").strip()
    if not notes:
        die("update notes are required (--notes or --notes-file)")

    published = args.published_at or dt.datetime.now(dt.timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z")
    server_base = (args.server_base or "").rstrip("/")
    tag = args.tag
    full_file = package.name
    if not full_file.lower().endswith(".zip"):
        full_file += ".zip"
    full_urls: list[str] = []
    if server_base and args.server_full:
        full_urls.append(f"{server_base}/{args.version}/{full_file}")
    full_urls.append(github_asset_url(args.github_repo, tag, full_file))

    patches: list[dict] = []
    for old in args.patch_from:
        old = old.resolve()
        old_files, old_version, _ = read_package(old)
        patch_name = f"SoundIsle-patch-{old_version}-to-{args.version}.zip"
        patch_info = write_patch(old, blobs, files, out_dir / patch_name, old_version, args.version)
        urls = []
        if server_base:
            urls.append(f"{server_base}/{args.version}/{patch_name}")
        urls.append(github_asset_url(args.github_repo, tag, patch_name))
        patches.append({
            "from": patch_info["from"],
            "file": patch_info["file"],
            "bytes": patch_info["bytes"],
            "sha256": patch_info["sha256"],
            "urls": urls,
        })
        print(f"patch {old_version} -> {args.version}: {patch_name} bytes={patch_info['bytes']} changed={len(patch_info['changedFiles'])}")
        print("  changed: " + ", ".join(patch_info["changedFiles"]))

    manifest = {
        "schema": SCHEMA,
        "product": PRODUCT,
        "channel": CHANNEL,
        "version": args.version,
        "publishedAt": published,
        "notes": notes,
        "minUpdaterVersion": args.min_updater_version,
        "full": {
            "file": full_file,
            "bytes": package.stat().st_size,
            "sha256": sha256_file(package),
            "urls": full_urls,
        },
        "patches": patches,
        "files": files,
    }
    manifest_path = out_dir / "native-update.json"
    manifest_path.write_text(json.dumps(manifest, ensure_ascii=False, indent=2) + "\n", encoding="utf-8", newline="\n")
    print(f"manifest: {manifest_path} bytes={manifest_path.stat().st_size} sha256={sha256_file(manifest_path)}")
    print(f"full: {package.name} bytes={package.stat().st_size} sha256={sha256_file(package)}")
    # Copy a byte-identical full ZIP into out-dir so a release directory can be
    # uploaded as a unit without pointing back into the build tree.
    out_full = out_dir / full_file
    if out_full.resolve() != package.resolve():
        if out_full.exists():
            die(f"refusing to overwrite existing release asset: {out_full}")
        with package.open("rb") as src, out_full.open("wb") as dst:
            for chunk in iter(lambda: src.read(1024 * 1024), b""):
                dst.write(chunk)
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
