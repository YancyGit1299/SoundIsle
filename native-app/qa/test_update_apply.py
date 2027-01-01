#!/usr/bin/env python3
"""Offline tests for native/Update-SoundIsle.ps1 (patch/full/rollback).

Uses synthetic package files and temporary directories only; -NoRestart and
-NoDialogs keep tests non-interactive. LOCALAPPDATA is redirected to a temp dir
so real user state and update backups are never touched.

Usage (from native-app/):
    python -X utf8 qa/test_update_apply.py [--out qa/evidence/.../update-apply.json]
"""
from __future__ import annotations

import argparse
import ctypes
import hashlib
import json
import os
import pathlib
import shutil
import subprocess
import sys
import tempfile
import zipfile


ALL_FILES = [
    "SoundCore.exe", "SoundIsle.exe", "LoopbackCapture.exe", "ffmpeg.exe", "ffplay.exe", "libopus.dll",
    "LICENSE", "README.txt", "OPUS-LICENSE.txt", "SPEEXDSP-LICENSE.txt", "THIRD_PARTY.txt",
    "使用说明.txt", "安装与卸载.txt", "Install-SoundIsle.ps1", "Uninstall-SoundIsle.ps1",
    "Update-SoundIsle.ps1", "VERSION", "BUILD-INFO.json", "SHA256SUMS",
]


def sha(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def make_files(version: str, marker: str, changed: tuple[str, ...] = ()) -> dict[str, bytes]:
    files: dict[str, bytes] = {}
    for name in ALL_FILES:
        if name == "VERSION":
            data = (version + "\n").encode("utf-8")
        elif name in ("SoundIsle.exe", "SoundCore.exe") or name in changed:
            data = (f"fixture {name} {version} {marker}\n" * 50).encode("utf-8")
        else:
            data = (f"fixture {name} stable\n" * 10).encode("utf-8")
        files[name] = data
    return files


def write_zip(path: pathlib.Path, files: dict[str, bytes], order: list[str] | None = None) -> None:
    names = order if order is not None else list(files)
    with zipfile.ZipFile(path, "w", compression=zipfile.ZIP_DEFLATED) as z:
        for name in names:
            z.writestr("SoundIsle/" + name, files[name])


def install_from(path: pathlib.Path, files: dict[str, bytes]) -> None:
    path.mkdir(parents=True, exist_ok=True)
    for name, data in files.items():
        (path / name).write_bytes(data)


def file_map(files: dict[str, bytes]) -> dict:
    return {name: {"sha256": sha(data), "bytes": len(data)} for name, data in files.items()}


def meta(path: pathlib.Path, old: str, new: str, mode: str, files: dict[str, bytes]) -> pathlib.Path:
    path.write_text(json.dumps({
        "version": new, "oldVersion": old, "mode": mode, "files": file_map(files),
    }, ensure_ascii=False), encoding="utf-8")
    return path


def run_apply(script: pathlib.Path, install: pathlib.Path, zip_path: pathlib.Path,
              meta_path: pathlib.Path, old: str, new: str, mode: str,
              localappdata: pathlib.Path, extra: list[str] | None = None):
    env = dict(os.environ)
    env["LOCALAPPDATA"] = str(localappdata)
    cmd = [
        "powershell.exe", "-NoProfile", "-STA", "-ExecutionPolicy", "Bypass",
        "-File", str(script),
        "-InstallDir", str(install), "-PackageZip", str(zip_path),
        "-FilesJson", str(meta_path), "-TargetVersion", new, "-OldVersion", old,
        "-Mode", mode, "-NoRestart", "-NoDialogs",
        "-LogPath", str(localappdata / "SoundIsle" / "updates" / "test-update.log"),
    ] + (extra or [])
    return subprocess.run(cmd, capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=90, env=env)


def tree_hashes(root: pathlib.Path) -> dict[str, str]:
    return {p.name: sha(p.read_bytes()) for p in root.iterdir() if p.is_file()}


def main() -> int:
    here = pathlib.Path(__file__).resolve().parent
    app = here.parent
    script = app / "native" / "Update-SoundIsle.ps1"
    if not script.is_file():
        raise SystemExit("missing Update-SoundIsle.ps1")
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", type=pathlib.Path, default=None)
    args = ap.parse_args()
    checks: list[dict] = []
    base = pathlib.Path(tempfile.mkdtemp(prefix="soundisle-update-apply-"))
    try:
        old_v, new_v = "0.2.0-rc.16", "0.2.0-rc.17"
        old_files = make_files(old_v, "old")
        new_files = make_files(new_v, "new", changed=("使用说明.txt",))
        # Both executables change, so a patch must include them plus VERSION and the doc.
        changed = sorted(n for n in new_files if n not in old_files or old_files[n] != new_files[n])
        patch_files = {n: new_files[n] for n in changed}
        patch_order = ["SoundIsle.exe", "SoundCore.exe", "VERSION", "使用说明.txt"]

        def case_dir(name: str) -> tuple[pathlib.Path, pathlib.Path]:
            d = base / name
            (d / "localappdata").mkdir(parents=True, exist_ok=True)
            d.mkdir(parents=True, exist_ok=True)
            return d, d / "localappdata"

        # 1) Incremental patch success, preserving team/user/unknown files.
        d, lad = case_dir("patch-ok")
        inst = d / "install"
        install_from(inst, old_files)
        (inst / "SoundIsle.team").write_text("guest-team-fixture", encoding="utf-8")
        (inst / "user-note.txt").write_text("keep me", encoding="utf-8")
        zp = d / "patch.zip"
        write_zip(zp, patch_files, patch_order)
        mp = meta(d / "meta.json", old_v, new_v, "patch", new_files)
        r = run_apply(script, inst, zp, mp, old_v, new_v, "patch", lad)
        got = tree_hashes(inst)
        ok = (r.returncode == 0 and all(got.get(n) == sha(new_files[n]) for n in new_files)
              and (inst / "SoundIsle.team").read_text(encoding="utf-8") == "guest-team-fixture"
              and (inst / "user-note.txt").read_text(encoding="utf-8") == "keep me")
        backup_ok = False
        rollbacks = list((lad / "SoundIsle" / "updates").glob("rollback-*")) if (lad / "SoundIsle" / "updates").is_dir() else []
        if rollbacks:
            backup_ok = all((rollbacks[0] / "backup" / n).is_file() and
                            sha((rollbacks[0] / "backup" / n).read_bytes()) == sha(old_files[n]) for n in changed)
        ok = ok and backup_ok
        checks.append({"name": "patch success preserves .team/user/unknown files", "ok": ok, "exit": r.returncode, "rollback_dirs": len(rollbacks), "stdout": r.stdout.strip()[-300:]})
        if not ok:
            print("patch-ok log:", (lad / "SoundIsle" / "updates" / "test-update.log").read_text(encoding="utf-8", errors="replace")[-2000:])

        # 2) Full package success.
        d, lad = case_dir("full-ok")
        inst = d / "install"
        install_from(inst, old_files)
        (inst / "SoundIsle.team").write_text("host? no, guest fixture", encoding="utf-8")
        zf = d / "full.zip"
        write_zip(zf, new_files)
        mf = meta(d / "meta.json", old_v, new_v, "full", new_files)
        r = run_apply(script, inst, zf, mf, old_v, new_v, "full", lad)
        got = tree_hashes(inst)
        ok = r.returncode == 0 and all(got.get(n) == sha(new_files[n]) for n in new_files) and (inst / "SoundIsle.team").is_file()
        checks.append({"name": "full package success preserves .team", "ok": ok, "exit": r.returncode, "stdout": r.stdout.strip()[-300:]})

        # 3) Tampered patch is rejected before touching install dir.
        d, lad = case_dir("tampered")
        inst = d / "install"
        install_from(inst, old_files)
        (inst / "SoundIsle.team").write_text("team", encoding="utf-8")
        zp = d / "patch.zip"
        write_zip(zp, patch_files, patch_order)
        # Corrupt a payload in the zip by rewriting with one changed byte.
        bad_files = dict(patch_files)
        bad_files["SoundIsle.exe"] = b"TAMPERED" + bad_files["SoundIsle.exe"][8:]
        write_zip(zp, bad_files, patch_order)
        mp = meta(d / "meta.json", old_v, new_v, "patch", new_files)
        before = tree_hashes(inst)
        r = run_apply(script, inst, zp, mp, old_v, new_v, "patch", lad)
        ok = r.returncode == 1 and tree_hashes(inst) == before and (inst / "SoundIsle.team").read_text(encoding="utf-8") == "team"
        checks.append({"name": "tampered patch rejected without modification", "ok": ok, "exit": r.returncode})

        # 4) Patch missing a changed file is rejected before copying.
        d, lad = case_dir("missing")
        inst = d / "install"
        install_from(inst, old_files)
        zp = d / "patch.zip"
        missing_files = {k: v for k, v in patch_files.items() if k != "SoundCore.exe"}
        write_zip(zp, missing_files, [n for n in patch_order if n in missing_files])
        mp = meta(d / "meta.json", old_v, new_v, "patch", new_files)
        before = tree_hashes(inst)
        r = run_apply(script, inst, zp, mp, old_v, new_v, "patch", lad)
        ok = r.returncode == 1 and tree_hashes(inst) == before
        checks.append({"name": "patch missing changed file rejected", "ok": ok, "exit": r.returncode})

        # 5) Simulated copy failure after first file replaced: lock old SoundCore.exe
        # with share-read so backup can read it but overwrite fails; rollback must
        # restore the already-replaced SoundIsle.exe.
        d, lad = case_dir("rollback")
        inst = d / "install"
        install_from(inst, old_files)
        (inst / "SoundIsle.team").write_text("team-rollback", encoding="utf-8")
        zp = d / "patch.zip"
        write_zip(zp, patch_files, patch_order)
        mp = meta(d / "meta.json", old_v, new_v, "patch", new_files)
        k32 = ctypes.WinDLL("kernel32", use_last_error=True)
        k32.CreateFileW.restype = ctypes.c_void_p
        k32.CreateFileW.argtypes = [ctypes.c_wchar_p, ctypes.c_uint32, ctypes.c_uint32, ctypes.c_void_p, ctypes.c_uint32, ctypes.c_uint32, ctypes.c_void_p]
        k32.CloseHandle.argtypes = [ctypes.c_void_p]
        h = k32.CreateFileW(str(inst / "SoundCore.exe"), 0x80000000, 0x00000001, None, 3, 0, None)  # GENERIC_READ, FILE_SHARE_READ, OPEN_EXISTING
        locked = h not in (None, 0, ctypes.c_void_p(-1).value)
        try:
            r = run_apply(script, inst, zp, mp, old_v, new_v, "patch", lad)
        finally:
            if locked:
                k32.CloseHandle(ctypes.c_void_p(h))
        got = tree_hashes(inst)
        log = lad / "SoundIsle" / "updates" / "test-update.log"
        log_text = log.read_text(encoding="utf-8", errors="replace") if log.is_file() else ""
        ok = (locked and r.returncode == 1 and got.get("SoundIsle.exe") == sha(old_files["SoundIsle.exe"])
              and got.get("SoundCore.exe") == sha(old_files["SoundCore.exe"])
              and got.get("VERSION") == sha(old_files["VERSION"])
              and (inst / "SoundIsle.team").read_text(encoding="utf-8") == "team-rollback"
              and "rollback files restored" in log_text)
        checks.append({"name": "copy failure rolls back already-replaced files", "ok": ok, "locked": locked, "exit": r.returncode})
        if not ok and locked:
            print("rollback log:", log_text[-2000:] if log_text else "(no log)")

        passed = sum(1 for c in checks if c["ok"])
        failed = len(checks) - passed
        for c in checks:
            print(("PASS " if c["ok"] else "FAIL ") + c["name"] + ("" if c["ok"] else " :: " + str(c)[:500]))
        print(json.dumps({"passed": passed, "failed": failed, "checks": checks}, ensure_ascii=False))
        if args.out:
            args.out.parent.mkdir(parents=True, exist_ok=True)
            args.out.write_text(json.dumps({"kind": "soundisle.update-apply-tests", "passed": passed, "failed": failed, "checks": checks}, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        return 0 if failed == 0 else 1
    finally:
        shutil.rmtree(base, ignore_errors=True)


if __name__ == "__main__":
    raise SystemExit(main())
