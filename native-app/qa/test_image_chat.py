#!/usr/bin/env python3
"""Compile and run the offline rc.17 image-chat helper tests.

Builds native/ImageChat.cs + qa/ImageChatTests.cs with the same .NET Framework
4.x csc used by build_native.py, runs the console executable, and records the
checks/failures JSON summary plus the PASS/FAIL log as evidence.

The tests generate every image with System.Drawing (gradients/noise/alpha/
EXIF fixtures) and never open a window, network, audio device or Go core. The
real user cache is never touched: SOUNDISLE_IMAGE_CACHE_DIR is pointed at a
fresh temp directory for the child process, and the C# tests redirect it again
for each scenario.

Usage (from native-app/):
    python -X utf8 qa/test_image_chat.py [--out qa/evidence/native-image-rc17-20270102/image-chat-tests.json]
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
import time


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


def utc_now() -> str:
    return time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())


def write_json(path: pathlib.Path, payload: dict) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(payload, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")


def main() -> int:
    here = pathlib.Path(__file__).resolve().parent
    app = here.parent
    default_out = here / "evidence" / "native-image-rc17-20270102" / "image-chat-tests.json"
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", type=pathlib.Path, default=default_out,
                    help="JSON evidence path (default: qa/evidence/native-image-rc17-20270102/image-chat-tests.json)")
    args = ap.parse_args()
    out: pathlib.Path = args.out
    log_path = out.with_suffix(".txt")

    base = {
        "kind": "soundisle.image-chat-tests",
        "generated_utc": utc_now(),
        "script": "native-app/qa/test_image_chat.py",
        "source_files": ["native-app/native/ImageChat.cs", "native-app/qa/ImageChatTests.cs"],
    }

    def fail_evidence(passed: int, failed: int, checks: int, exit_code: int, **extra) -> int:
        payload = dict(base)
        payload.update({"passed": passed, "failed": failed, "checks": checks, "failures": failed,
                        "exit_code": exit_code})
        payload.update(extra)
        write_json(out, payload)
        return 1

    csc = find_csc()
    sources = [app / "native" / "ImageChat.cs", here / "ImageChatTests.cs"]
    for src in sources:
        if not src.is_file():
            print(f"missing source: {src}", file=sys.stderr)
            return fail_evidence(0, 1, 0, 2, error=f"missing source: {src}", csc=str(csc))

    tmp = pathlib.Path(tempfile.mkdtemp(prefix="soundisle-image-chat-"))
    exe = tmp / "ImageChatTests.exe"
    child_cache = tmp / "cache"
    started = time.time()
    try:
        cmd = [
            str(csc), "/nologo", "/target:exe", "/platform:x64", "/optimize+",
            "/codepage:65001", "/r:System.Drawing.dll", "/r:System.Web.Extensions.dll",
            f"/out:{exe}",
        ] + [str(s) for s in sources]
        comp = subprocess.run(cmd, cwd=str(app), capture_output=True, text=True,
                              encoding="utf-8", errors="replace", timeout=90)
        compile_log = (comp.stdout or "") + (comp.stderr or "")
        if comp.stdout.strip():
            print(comp.stdout.rstrip())
        if comp.stderr.strip():
            print(comp.stderr.rstrip(), file=sys.stderr)
        if comp.returncode != 0 or not exe.is_file():
            print(f"csc failed with exit code {comp.returncode}", file=sys.stderr)
            log_path.parent.mkdir(parents=True, exist_ok=True)
            log_path.write_text(compile_log, encoding="utf-8")
            return fail_evidence(0, 1, 0, comp.returncode or 1, csc=str(csc),
                                 error="csc compile failed", compile_output=compile_log,
                                 log_file=log_path.name)

        env = dict(os.environ)
        env["SOUNDISLE_IMAGE_CACHE_DIR"] = str(child_cache)
        env.pop("SOUNDISLE_IMAGE_CACHE_MAX_BYTES", None)
        env.pop("SOUNDSILE_IMAGE_CACHE_DIR", None)
        env.pop("SOUNDSILE_IMAGE_CACHE_MAX_BYTES", None)
        run = subprocess.run([str(exe)], cwd=str(app), env=env, capture_output=True, text=True,
                             encoding="utf-8", errors="replace", timeout=300)
        duration_ms = int((time.time() - started) * 1000)
        combined = (run.stdout or "") + (run.stderr or "")
        print(run.stdout.rstrip())
        if run.stderr.strip():
            print(run.stderr.rstrip(), file=sys.stderr)
        log_path.parent.mkdir(parents=True, exist_ok=True)
        log_path.write_text(combined, encoding="utf-8")

        summary = None
        for line in reversed((run.stdout or "").splitlines()):
            line = line.strip()
            if line.startswith("{") and line.endswith("}"):
                try:
                    parsed = json.loads(line)
                except ValueError:
                    parsed = None
                if isinstance(parsed, dict) and "checks" in parsed:
                    summary = parsed
                    break
        if summary is None:
            print("no JSON summary line from ImageChatTests", file=sys.stderr)
            return fail_evidence(0, 1, 0, run.returncode or 1, csc=str(csc),
                                 error="no JSON summary line from ImageChatTests",
                                 log_file=log_path.name, duration_ms=duration_ms,
                                 stdout_tail=(run.stdout or "")[-2000:],
                                 stderr_tail=(run.stderr or "")[-2000:])

        checks = int(summary.get("checks", 0))
        passed = int(summary.get("passed", checks - int(summary.get("failures", 0))))
        failed = int(summary.get("failed", summary.get("failures", 0)))
        failures = int(summary.get("failures", failed))
        consistent = passed + failed == checks and failed == failures and checks > 0
        ok = run.returncode == 0 and failures == 0 and failed == 0 and consistent

        log_text = log_path.read_text(encoding="utf-8") if log_path.is_file() else ""
        failed_names = []
        for line in log_text.splitlines():
            if line.startswith("FAIL "):
                failed_names.append(line[5:].strip())
        if not consistent:
            failed_names.append("inconsistent summary counts: checks=%d passed=%d failed=%d failures=%d"
                                % (checks, passed, failed, failures))

        payload = dict(base)
        payload.update({
            "passed": passed,
            "failed": failures if not consistent else failed,
            "checks": checks,
            "failures": failures,
            "exit_code": run.returncode,
            "csc": str(csc),
            "duration_ms": duration_ms,
            "test_exe": "ImageChatTests.exe",
            "cache_isolated": True,
            "cache_dir_env": "SOUNDISLE_IMAGE_CACHE_DIR",
            "log_file": log_path.name,
            "failed_checks": failed_names,
        })
        write_json(out, payload)
        print(f"evidence: {out}")
        print(f"checks={checks} passed={passed} failed={failed}")
        return 0 if ok else 1
    except subprocess.TimeoutExpired:
        print("ImageChatTests timed out", file=sys.stderr)
        return fail_evidence(0, 1, 0, 124, csc=str(csc), error="test run timed out")
    finally:
        shutil.rmtree(tmp, ignore_errors=True)


if __name__ == "__main__":
    raise SystemExit(main())
