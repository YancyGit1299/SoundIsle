#!/usr/bin/env python3
"""Compile the QA-only synthetic capture window (SyntheticWindow.exe).

Uses the .NET Framework 4.x csc.exe that ships with Windows; no network access,
no project source changes. Output defaults to qa/capture/bin/SyntheticWindow.exe.
"""
from __future__ import annotations

import argparse
import os
import shutil
import subprocess
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
QA_DIR = HERE.parent
APP_ROOT = QA_DIR.parent
DEFAULT_OUT = HERE / "bin" / "SyntheticWindow.exe"


def find_csc() -> Path:
    candidates = []
    if os.environ.get("SOUNDISLE_CSC"):
        candidates.append(Path(os.environ["SOUNDISLE_CSC"]))
    windir = os.environ.get("WINDIR", r"C:\Windows")
    candidates.append(Path(windir) / "Microsoft.NET" / "Framework64" / "v4.0.30319" / "csc.exe")
    candidates.append(Path(windir) / "Microsoft.NET" / "Framework" / "v4.0.30319" / "csc.exe")
    for c in candidates:
        if c.is_file():
            return c
    raise SystemExit("csc.exe not found (need .NET Framework 4.x). Set SOUNDISLE_CSC.")


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--out", type=Path, default=DEFAULT_OUT, help="output exe (default: qa/capture/bin/SyntheticWindow.exe)")
    ap.add_argument("--csc", type=Path, default=None, help="path to csc.exe")
    args = ap.parse_args()

    csc = args.csc or find_csc()
    src = HERE / "SyntheticWindow.cs"
    out = args.out.resolve()
    out.parent.mkdir(parents=True, exist_ok=True)
    cmd = [
        str(csc), "/nologo", "/target:winexe", "/platform:x64", "/optimize+", "/codepage:65001",
        "/r:System.Drawing.dll", "/r:System.Windows.Forms.dll",
        f"/out:{out}", str(src),
    ]
    print("Compiling synthetic window:")
    print("  " + " ".join(cmd))
    proc = subprocess.run(cmd, capture_output=True, text=True, errors="replace")
    if proc.stdout.strip():
        print(proc.stdout.strip())
    if proc.stderr.strip():
        print(proc.stderr.strip(), file=sys.stderr)
    if proc.returncode != 0 or not out.is_file():
        print("csc failed (exit %d)" % proc.returncode, file=sys.stderr)
        return 1
    print(f"OK {out} ({out.stat().st_size} bytes)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
