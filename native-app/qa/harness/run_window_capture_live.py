#!/usr/bin/env python3
"""Run the production window-capture live test against the QA synthetic window.

This orchestrates:
  1. launch qa/capture/bin/SyntheticWindow.exe (borderless, non-activating,
     640x360, auto-exit, fixed title "SoundIsle QA Synthetic <fps>fps");
  2. wait for its ready JSON and verify FindWindowW returns the same hwnd;
  3. run the app's gated Go test that exercises the real production path
     window:<title> -> gdigrab -> showinfo -> encoder (TestWindowCaptureLive);
  4. collect the Go test log, the window's own paint stats and a summary JSON.

It never opens a browser, never connects to a server, never captures the desktop
or any user window, and only captures the exact synthetic title it launched.
Artifacts go under qa/capture/results/window-live-<timestamp>/ only.

Usage:
    python qa/harness/run_window_capture_live.py --dry-run
    python qa/harness/run_window_capture_live.py --fps 60 --encoder x264
    python qa/harness/run_window_capture_live.py --fps 60 --encoder amf

Requires the user to be idle / lead approval because a small visible window is
shown for ~15 seconds (it does not activate or take focus).
"""
from __future__ import annotations

import argparse
import ctypes
import datetime as dt
import json
import os
import shutil
import subprocess
import sys
import time
from ctypes import wintypes
from pathlib import Path

HERE = Path(__file__).resolve().parent
QA_DIR = HERE.parent
APP_ROOT = QA_DIR.parent
APP_DIR = APP_ROOT / "app"
RESULTS_ROOT = (QA_DIR / "capture" / "results").resolve()
SYNTH = QA_DIR / "capture" / "bin" / "SyntheticWindow.exe"
TITLE_FMT = "SoundIsle QA Synthetic {fps}fps"
GO_DEFAULT = Path(r"C:\Users\Administrator\Documents\Codex\2026-12-27\new-chat-3\work\go\bin\go.exe")

user32 = ctypes.WinDLL("user32", use_last_error=True)
FindWindowW = user32.FindWindowW
FindWindowW.argtypes = [wintypes.LPCWSTR, wintypes.LPCWSTR]
FindWindowW.restype = wintypes.HWND
IsWindow = user32.IsWindow
IsWindow.argtypes = [wintypes.HWND]
IsWindow.restype = wintypes.BOOL
GetForegroundWindow = user32.GetForegroundWindow
GetForegroundWindow.restype = wintypes.HWND


def log(msg: str = "") -> None:
    print(msg, flush=True)


def find_go(explicit: str | None) -> Path:
    for cand in [explicit, os.environ.get("SOUNDISLE_GO"), shutil.which("go"), str(GO_DEFAULT),
                 r"C:\Program Files\Go\bin\go.exe"]:
        if cand and Path(cand).is_file():
            return Path(cand)
    raise SystemExit("go toolchain not found; pass --go PATH or set SOUNDISLE_GO")


def wait_ready(run_dir: Path, name: str, timeout: float) -> tuple[dict | None, str | None]:
    deadline = time.time() + timeout
    candidates = [run_dir / name, SYNTH.parent / "logs" / name, Path(os.environ.get("TEMP", ".")) / name]
    while time.time() < deadline:
        for p in candidates:
            if p.is_file():
                try:
                    data = json.loads(p.read_text("utf-8"))
                except (OSError, json.JSONDecodeError):
                    continue
                if p != run_dir / name:
                    try:
                        shutil.copyfile(p, run_dir / name)
                        p.unlink()
                    except OSError:
                        pass
                return data, str(p)
        time.sleep(0.05)
    return None, None


def main(argv: list[str]) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--fps", type=int, default=60, choices=[60, 90])
    ap.add_argument("--encoder", default="x264", choices=["x264", "amf", "nvenc", "qsv", "vp8"])
    ap.add_argument("--seconds", type=float, default=15.0, help="how long the synthetic window stays visible (default 15)")
    ap.add_argument("--go", default=None)
    ap.add_argument("--go-test", default="^TestWindowCaptureLive$")
    ap.add_argument("--out-dir", type=Path, default=None)
    ap.add_argument("--dry-run", action="store_true")
    args = ap.parse_args(argv)

    if not SYNTH.is_file():
        raise SystemExit(f"synthetic tool missing: {SYNTH}; run qa/capture/build_synthetic.py first")
    go = find_go(args.go)
    title = TITLE_FMT.format(fps=args.fps)
    if FindWindowW(None, title):
        raise SystemExit(f"refusing to run: a window titled {title!r} already exists")
    if args.out_dir is None:
        run_dir = RESULTS_ROOT / ("window-live-" + dt.datetime.now().strftime("%Y%m%d-%H%M%S"))
    else:
        run_dir = args.out_dir.resolve()
        if not run_dir.is_relative_to(RESULTS_ROOT):
            raise SystemExit(f"refusing --out-dir outside {RESULTS_ROOT}: {run_dir}")

    env = dict(os.environ)
    env.update({
        "SOUNDISLE_CAPTURE_LIVE": "1",
        "SOUNDISLE_WINDOW_TITLE": title,
        "SOUNDISLE_CAPTURE_LIVE_ENCODER": args.encoder,
        "GOOS": "windows", "GOARCH": "amd64", "CGO_ENABLED": "0",
        "GOWORK": "off", "GOPROXY": "off", "GOFLAGS": "", "GOTOOLCHAIN": "local",
    })
    go_cmd = [str(go), "test", "-tags", "soundnative", "-count=1", "-v", "-run", args.go_test, "."]

    if args.dry_run:
        log("DRY RUN - no window or test will be started.")
        log(f"  window   : {SYNTH} --title {title!r} --fps {args.fps} --seconds {args.seconds:g} (640x360, non-activating, auto-exit)")
        log(f"  go test  : {' '.join(go_cmd)}  (cwd {APP_DIR})")
        log(f"  env      : SOUNDISLE_CAPTURE_LIVE=1 SOUNDISLE_WINDOW_TITLE={title!r} SOUNDISLE_CAPTURE_LIVE_ENCODER={args.encoder}")
        log(f"  artifacts: {RESULTS_ROOT}\\window-live-<timestamp>")
        return 0

    run_dir.mkdir(parents=True, exist_ok=True)
    ready_path = run_dir / "target-ready.json"
    stats_path = run_dir / "target-stats.json"
    go_log = run_dir / "go-test.log"
    summary: dict = {
        "schema": 1, "started_utc": dt.datetime.now(dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "title": title, "fps": args.fps, "encoder": args.encoder, "seconds": args.seconds,
        "window_exe": str(SYNTH), "go": str(go), "go_test": args.go_test,
        "go_command": go_cmd, "ok": False, "errors": [],
    }
    target = None
    try:
        fg_before = int(GetForegroundWindow() or 0)
        log(f"launching synthetic target {title!r} for up to {args.seconds:g}s (non-activating)...")
        target = subprocess.Popen(
            [str(SYNTH), "--title", title, "--fps", str(args.fps), "--seconds", f"{args.seconds:g}",
             "--stats", str(stats_path), "--ready", str(ready_path)],
            cwd=str(run_dir), stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        ready, ready_src = wait_ready(run_dir, ready_path.name, 10.0)
        if ready is None:
            raise RuntimeError("synthetic target did not become ready in 10s")
        hwnd = int(str(ready.get("hwnd")), 16)
        found = int(FindWindowW(None, title) or 0)
        if not hwnd or not IsWindow(hwnd) or found != hwnd:
            raise RuntimeError(f"window handle mismatch: ready=0x{hwnd:X} FindWindowW=0x{found:X}")
        fg_after = int(GetForegroundWindow() or 0)
        summary["foreground"] = {"before": f"0x{fg_before:X}", "after_launch": f"0x{fg_after:X}",
                                 "target_stole_focus": fg_after == hwnd, "unchanged": fg_after == fg_before}
        log(f"window ready hwnd=0x{hwnd:X}; target stole focus: {summary['foreground']['target_stole_focus']}")
        log("running Go live test: " + " ".join(go_cmd))
        t0 = time.time()
        proc = subprocess.run(go_cmd, cwd=str(APP_DIR), env=env, capture_output=True, text=True,
                              encoding="utf-8", errors="replace", timeout=90)
        elapsed = time.time() - t0
        go_log.write_text((proc.stdout or "") + (("\n[stderr]\n" + proc.stderr) if proc.stderr else ""), encoding="utf-8")
        summary["go_exit_code"] = proc.returncode
        summary["go_elapsed_s"] = round(elapsed, 2)
        summary["go_log"] = go_log.name
        summary["go_log_excerpt"] = "\n".join((proc.stdout or "").splitlines()[-25:])
        log("go test exit=%d (%.1fs); log: %s" % (proc.returncode, elapsed, go_log))
        if proc.returncode != 0:
            summary["errors"].append("go test failed; see go-test.log")
        # Let the synthetic window finish and save its own paint stats.
        try:
            summary["target_exit_code"] = target.wait(timeout=max(1.0, args.seconds + 8.0))
        except subprocess.TimeoutExpired:
            summary["errors"].append("synthetic window did not auto-exit in time; killed")
            target.kill()
            target.wait()
        stats, _ = wait_ready(run_dir, stats_path.name, 2.0)
        if stats:
            summary["target"] = {k: stats.get(k) for k in ("painted_frames", "elapsed_s", "painted_fps", "frame_interval_ms", "became_foreground", "last_error")}
        else:
            summary["errors"].append("target stats JSON missing")
        summary["ok"] = proc.returncode == 0 and not summary["errors"]
    except Exception as exc:
        summary["errors"].append(f"{type(exc).__name__}: {exc}")
        log(f"FAILED: {type(exc).__name__}: {exc}")
    finally:
        if target is not None and target.poll() is None:
            try:
                target.kill()
                target.wait(timeout=5)
            except Exception:
                pass
        summary["finished_utc"] = dt.datetime.now(dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
        (run_dir / "summary.json").write_text(json.dumps(summary, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    log(f"RESULT: {'PASS' if summary.get('ok') else 'FAIL'}  artifacts: {run_dir}")
    return 0 if summary.get("ok") else 1


if __name__ == "__main__":
    try:
        sys.exit(main(sys.argv[1:]))
    except SystemExit:
        raise
    except Exception as exc:
        print(f"run_window_capture_live failed: {type(exc).__name__}: {exc}", file=sys.stderr)
        sys.exit(1)
