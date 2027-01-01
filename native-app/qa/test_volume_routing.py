#!/usr/bin/env python3
"""Compile and run the pure C# playback-volume / shared-sound tests.

Builds native/VolumeRouting.cs + qa/VolumeRoutingTests.cs with the same
.NET Framework 4.x csc used by build_native.py, runs the resulting console
executable, and reports the checks/failures JSON line. It does not start a
window, open audio hardware, touch the network, or launch SoundCore.exe.

The tests use JavaScriptSerializer (System.Web.Extensions, the serializer
SoundIsle.cs uses in Post()) to pin the exact JSON shape of the volume/mute
control messages sent to the Go core.

Usage (from native-app/):
    python -X utf8 qa/test_volume_routing.py [--out qa/evidence/.../csharp.json]
"""
from __future__ import annotations

import argparse
import json
import os
import pathlib
import shutil
import subprocess
import sys
import tempfile


def find_csc() -> pathlib.Path:
    candidates = []
    if os.environ.get("SOUNDISLE_CSC"):
        candidates.append(pathlib.Path(os.environ["SOUNDISLE_CSC"]))
    windir = pathlib.Path(os.environ.get("WINDIR", r"C:\Windows"))
    candidates += [
        windir / "Microsoft.NET" / "Framework64" / "v4.0.30319" / "csc.exe",
        windir / "Microsoft.NET" / "Framework" / "v4.0.30319" / "csc.exe",
    ]
    for c in candidates:
        if c.is_file():
            return c
    raise SystemExit("csc.exe (.NET Framework 4.x) not found; set SOUNDISLE_CSC")


def main() -> int:
    here = pathlib.Path(__file__).resolve().parent
    app = here.parent
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", type=pathlib.Path, default=None, help="optional JSON summary path")
    args = ap.parse_args()

    csc = find_csc()
    sources = [app / "native" / "VolumeRouting.cs", here / "VolumeRoutingTests.cs"]
    for src in sources:
        if not src.is_file():
            raise SystemExit(f"missing source: {src}")

    tmp = pathlib.Path(tempfile.mkdtemp(prefix="soundisle-volume-routing-"))
    exe = tmp / "VolumeRoutingTests.exe"
    try:
        cmd = [
            str(csc), "/nologo", "/target:exe", "/platform:x64", "/optimize+",
            "/codepage:65001", "/r:System.Web.Extensions.dll", f"/out:{exe}",
        ] + [str(s) for s in sources]
        comp = subprocess.run(cmd, cwd=str(app), capture_output=True, text=True,
                              encoding="utf-8", errors="replace", timeout=60)
        if comp.stdout.strip():
            print(comp.stdout.rstrip())
        if comp.stderr.strip():
            print(comp.stderr.rstrip(), file=sys.stderr)
        if comp.returncode != 0 or not exe.is_file():
            print(f"csc failed with exit code {comp.returncode}", file=sys.stderr)
            return 1

        run = subprocess.run([str(exe)], cwd=str(app), capture_output=True, text=True,
                             encoding="utf-8", errors="replace", timeout=60)
        print(run.stdout.rstrip())
        if run.stderr.strip():
            print(run.stderr.rstrip(), file=sys.stderr)
        summary = None
        for line in reversed(run.stdout.splitlines()):
            line = line.strip()
            if line.startswith("{") and line.endswith("}"):
                try:
                    summary = json.loads(line)
                except ValueError:
                    summary = None
                if summary is not None:
                    break
        if summary is None:
            print("no JSON summary line from VolumeRoutingTests", file=sys.stderr)
            return 1
        summary["exit_code"] = run.returncode
        summary["csc"] = str(csc)
        if args.out is not None:
            args.out.parent.mkdir(parents=True, exist_ok=True)
            args.out.write_text(json.dumps(summary, ensure_ascii=False, indent=2) + "\n",
                                encoding="utf-8")
        return 0 if run.returncode == 0 and summary.get("failures") == 0 else 1
    finally:
        shutil.rmtree(tmp, ignore_errors=True)


if __name__ == "__main__":
    raise SystemExit(main())
