#!/usr/bin/env python3
"""Independent audit of a SoundIsle portable package directory and/or ZIP.

Usage:
    python qa/verify_package.py
    python qa/verify_package.py --dir qa/dist/SoundIsle-Windows-x64 --zip qa/dist/SoundIsle-Windows-x64-portable-0.2.0-rc.1.zip
    python qa/verify_package.py --zip ... --json-out qa/dist/verify.json

Checks (read-only):
  * allow-listed contents only; no extra files, no directories, no symlinks;
  * no .team / private key / token / log / database / user-data files;
  * SHA256SUMS is complete and every digest matches (directory and ZIP);
  * BUILD-INFO.json is coherent with VERSION and actual artifact hashes;
  * ZIP has a single top-level SoundIsle/ folder, no traversal names, and matches
    the directory byte-for-byte;
  * no PEM private-key block in any text file.
Exit code 0 = pass, 1 = fail.
"""
from __future__ import annotations

import argparse
import hashlib
import io
import json
import re
import sys
import zipfile
from pathlib import Path

HERE = Path(__file__).resolve().parent
DEFAULT_DIR = HERE / "dist" / "SoundIsle-Windows-x64"
DEFAULT_ZIP_GLOB = "SoundIsle-Windows-x64-portable-*.zip"

BASE_FILES = [
    "SoundCore.exe", "SoundIsle.exe", "LoopbackCapture.exe", "ffmpeg.exe", "ffplay.exe", "libopus.dll",
    "LICENSE", "README.txt", "OPUS-LICENSE.txt", "SPEEXDSP-LICENSE.txt", "THIRD_PARTY.txt",
    "使用说明.txt", "安装与卸载.txt", "Install-SoundIsle.ps1", "Uninstall-SoundIsle.ps1", "Update-SoundIsle.ps1",
    "VERSION", "BUILD-INFO.json", "SHA256SUMS",
]
# Required components (LoopbackCapture.exe is the system-audio helper called by SoundCore.exe).
OPTIONAL_EXES: list[str] = []
MARKER = ".soundisle-build"
CORE_REQUIRED = [
    "SoundCore.exe", "SoundIsle.exe", "LoopbackCapture.exe", "ffmpeg.exe", "ffplay.exe", "libopus.dll",
    "LICENSE", "README.txt", "OPUS-LICENSE.txt", "SPEEXDSP-LICENSE.txt", "THIRD_PARTY.txt",
    "使用说明.txt", "安装与卸载.txt", "VERSION", "BUILD-INFO.json", "SHA256SUMS",
]
FORBIDDEN_NAME = [
    r"\.team$", r"\.(pem|key|pfx|p12|jks|kdbx|env|log|sqlite|db|bak|tmp)$",
    r"(^|/)(\.git|\.env|id_rsa|id_ed25519|id_dsa|credentials|secrets?|private)(/|$)",
]
PRIVATE_KEY_RE = re.compile(rb"-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----")
TEXT_SUFFIXES = {".txt", ".json", ".ps1", ".md", ".csv", ".xml", ".ini", ".cfg", ""}


def sha256(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def fail(errors: list[str], msg: str) -> None:
    errors.append(msg)


def expected_files(optional_present: list[str]) -> list[str]:
    files = list(BASE_FILES)
    for exe in optional_present:
        if exe not in files:
            files.insert(2, exe)
    return files


def parse_sums(text: str, errors: list[str]) -> dict[str, str]:
    sums: dict[str, str] = {}
    for i, line in enumerate(text.splitlines(), 1):
        if not line.strip():
            continue
        m = re.fullmatch(r"([0-9a-f]{64})  (.+)", line)
        if not m:
            fail(errors, f"SHA256SUMS line {i} malformed: {line!r}")
            continue
        digest, name = m.group(1), m.group(2)
        if name in sums:
            fail(errors, f"SHA256SUMS duplicate entry: {name}")
        if "/" in name or "\\" in name or name in (".", ".."):
            fail(errors, f"SHA256SUMS unsafe name: {name!r}")
        sums[name] = digest
    return sums


def audit_entries(entries: dict[str, bytes], errors: list[str], optional_present: list[str]) -> dict:
    """Audit a mapping name -> content. Returns parsed metadata."""
    names = sorted(entries)
    exp = sorted(expected_files(optional_present))
    if names != exp:
        fail(errors, f"file set mismatch: extra={sorted(set(names) - set(exp))} missing={sorted(set(exp) - set(names))}")
    for name in names:
        data = entries[name]
        if not data:
            fail(errors, f"empty file: {name}")
        for pat in FORBIDDEN_NAME:
            if re.search(pat, name, re.IGNORECASE):
                fail(errors, f"forbidden file name: {name}")
        if name.endswith((".txt", ".json", ".ps1", ".md", ".xml", ".ini", ".cfg")) or name in ("VERSION", "LICENSE"):
            if PRIVATE_KEY_RE.search(data):
                fail(errors, f"private key block found in: {name}")
    for req in CORE_REQUIRED:
        if req not in entries:
            fail(errors, f"required file missing: {req}")

    # SHA256SUMS completeness and correctness.
    sums: dict[str, str] = {}
    if "SHA256SUMS" in entries:
        sums = parse_sums(entries["SHA256SUMS"].decode("utf-8"), errors)
        for name, digest in sums.items():
            if name == "SHA256SUMS":
                fail(errors, "SHA256SUMS must not list itself")
                continue
            if name not in entries:
                fail(errors, f"SHA256SUMS lists missing file: {name}")
                continue
            actual = sha256(entries[name])
            if actual != digest:
                fail(errors, f"SHA256 mismatch for {name}: expected {digest}, got {actual}")
        for name in names:
            if name not in ("SHA256SUMS", MARKER) and name not in sums:
                fail(errors, f"file not covered by SHA256SUMS: {name}")

    # VERSION / BUILD-INFO coherence.
    info = {}
    if "VERSION" in entries and "BUILD-INFO.json" in entries:
        version = entries["VERSION"].decode("utf-8").strip()
        try:
            info = json.loads(entries["BUILD-INFO.json"].decode("utf-8"))
        except json.JSONDecodeError as exc:
            fail(errors, f"BUILD-INFO.json is not valid JSON: {exc}")
            info = {}
        if info:
            if info.get("version") != version:
                fail(errors, f"VERSION {version!r} != BUILD-INFO version {info.get('version')!r}")
            for name in ("SoundCore.exe", "SoundIsle.exe", "LoopbackCapture.exe", "ffmpeg.exe", "ffplay.exe", "libopus.dll"):
                art = (info.get("artifacts") or {}).get(name)
                if not art:
                    fail(errors, f"BUILD-INFO artifacts missing {name}")
                elif name in entries and art.get("sha256") != sha256(entries[name]):
                    fail(errors, f"BUILD-INFO hash mismatch for {name}")
            declared_optional = sorted(info.get("optional_components") or [])
            if declared_optional != sorted(optional_present):
                fail(errors, f"optional components mismatch: BUILD-INFO={declared_optional} actual={optional_present}")
            helper = info.get("audio_helper") or {}
            if helper.get("exe") != "LoopbackCapture.exe" or not helper.get("required"):
                fail(errors, "BUILD-INFO audio_helper must declare required LoopbackCapture.exe")
            elif not any(str(s).endswith("LoopbackCapture.cs") for s in (helper.get("sources") or [])):
                fail(errors, "BUILD-INFO audio_helper sources do not include LoopbackCapture.cs")
            if not info.get("source", {}).get("tree_sha256"):
                fail(errors, "BUILD-INFO source.tree_sha256 missing")
    return {"version": entries.get("VERSION", b"").decode("utf-8", "replace").strip(), "sha256sums": sums, "build_info": info}


def audit_dir(path: Path, errors: list[str]) -> dict:
    if not path.is_dir():
        fail(errors, f"directory not found: {path}")
        return {}
    entries: dict[str, bytes] = {}
    optional_present = []
    for p in sorted(path.iterdir()):
        if p.is_symlink():
            fail(errors, f"symlink not allowed: {p.name}")
            continue
        if p.is_dir():
            fail(errors, f"unexpected subdirectory: {p.name}")
            continue
        if p.name == MARKER:
            if not p.read_text("utf-8", errors="replace").startswith("SoundIsleBuild "):
                fail(errors, f"unexpected marker content: {p.name}")
            continue
        entries[p.name] = p.read_bytes()
        if p.name in OPTIONAL_EXES:
            optional_present.append(p.name)
    meta = audit_entries(entries, errors, optional_present)
    return {"kind": "directory", "path": str(path), "files": len(entries), "optional_components": optional_present, **meta}


def audit_zip(path: Path, errors: list[str], dir_entries: dict[str, bytes] | None = None) -> dict:
    if not path.is_file():
        fail(errors, f"zip not found: {path}")
        return {}
    entries: dict[str, bytes] = {}
    try:
        with zipfile.ZipFile(path) as zf:
            bad = zf.testzip()
            if bad is not None:
                fail(errors, f"zip CRC failure at {bad}")
            for zi in zf.infolist():
                n = zi.filename
                if zi.is_dir():
                    fail(errors, f"unexpected directory entry in zip: {n}")
                    continue
                if n.startswith("/") or "\\" in n or ".." in n.split("/"):
                    fail(errors, f"unsafe zip entry: {n}")
                    continue
                parts = n.split("/")
                if len(parts) != 2 or parts[0] != "SoundIsle":
                    fail(errors, f"zip entry not under single SoundIsle/ folder: {n}")
                    continue
                name = parts[1]
                if name in entries:
                    fail(errors, f"duplicate zip entry: {n}")
                entries[name] = zf.read(zi)
    except zipfile.BadZipFile as exc:
        fail(errors, f"not a valid zip: {exc}")
        return {}
    optional_present = [n for n in OPTIONAL_EXES if n in entries]
    meta = audit_entries(entries, errors, optional_present)
    if dir_entries is not None:
        if sorted(entries) != sorted(dir_entries):
            fail(errors, f"zip/dir file set differs: zip={sorted(entries)} dir={sorted(dir_entries)}")
        for n in sorted(set(entries) & set(dir_entries)):
            if entries[n] != dir_entries[n]:
                fail(errors, f"zip/dir content differs: {n}")
    return {"kind": "zip", "path": str(path), "bytes": path.stat().st_size, "sha256": sha256(path.read_bytes()),
            "files": len(entries), "top_level": "SoundIsle/", "optional_components": optional_present, **meta}


def main(argv: list[str]) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--dir", type=Path, default=None, help="package directory (default qa/dist/SoundIsle-Windows-x64 if exists)")
    ap.add_argument("--zip", type=Path, default=None, help="portable ZIP (default newest matching ZIP in qa/dist if --dir omitted)")
    ap.add_argument("--json-out", type=Path, default=None)
    ap.add_argument("--expect-version", default=None)
    args = ap.parse_args(argv)

    errors: list[str] = []
    do_dir = args.dir is not None or args.zip is None
    do_zip = args.zip is not None or args.dir is None
    target_dir = args.dir
    target_zip = args.zip
    if do_dir and target_dir is None:
        target_dir = DEFAULT_DIR
    if do_zip and target_zip is None:
        candidates = sorted((HERE / "dist").glob(DEFAULT_ZIP_GLOB)) if (HERE / "dist").is_dir() else []
        if not candidates:
            errors.append("no portable ZIP found; pass --zip PATH")
            target_zip = None
        else:
            target_zip = candidates[-1]

    report: dict = {"schema": 1, "checks": []}
    dir_entries: dict[str, bytes] | None = None
    if do_dir and target_dir is not None:
        dmeta = audit_dir(target_dir, errors)
        report["directory"] = dmeta
        if target_dir.is_dir():
            dir_entries = {}
            for p in target_dir.iterdir():
                if p.is_file() and not p.is_symlink() and p.name != MARKER:
                    dir_entries[p.name] = p.read_bytes()
    if do_zip and target_zip is not None:
        report["zip"] = audit_zip(target_zip, errors, dir_entries if do_dir else None)

    expected_version = args.expect_version
    if expected_version:
        got = (report.get("directory") or report.get("zip") or {}).get("version")
        if got != expected_version:
            errors.append(f"expected version {expected_version!r}, got {got!r}")

    report["ok"] = not errors
    report["errors"] = errors
    if args.json_out:
        args.json_out.parent.mkdir(parents=True, exist_ok=True)
        args.json_out.write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")

    summary = {k: v for k, v in report.items() if k not in ("directory", "zip")}
    for kind in ("directory", "zip"):
        if kind in report:
            d = report[kind]
            summary[kind] = {k: d.get(k) for k in ("path", "files", "bytes", "sha256", "version", "optional_components") if k in d}
    print(json.dumps(summary, ensure_ascii=False, indent=2))
    if errors:
        print("\nAUDIT FAILED:", file=sys.stderr)
        for e in errors:
            print("  - " + e, file=sys.stderr)
        return 1
    print("AUDIT OK", file=sys.stderr)
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
