#!/usr/bin/env python3
"""ffmpeg gdigrab baseline for the SoundIsle QA synthetic window.

What it measures (per fps and visibility scenario):
  * synthetic window's own painted fps;
  * ffmpeg gdigrab-by-title -> showinfo -> scale 1280x720 -> libx264 (same encoder
    settings as the app's 720p path), output frames / fps / speed;
  * CPU of ffmpeg, the synthetic window, and whole-system CPU during capture;
  * whether the synthetic window stole the foreground (it must not);
  * occlusion effect: a second non-activating synthetic window is placed exactly
    over the target; WindowFromPoint is checked to confirm z-order, then the
    captured mp4 is analysed for motion (unique frames / mean abs frame diff);
  * evidence: mp4, first/mid frame PNG, ffmpeg stderr log, target stats, JSON.

Safety:
  * captures ONLY windows whose title is one of our own synthetic targets,
    verified via FindWindowW against the handle reported by the target itself;
  * refuses to start if a window with the target title already exists;
  * never captures the desktop, user windows, Chrome or SoundIsle windows;
  * artifacts are written only inside qa/capture/results/<run>/ (workspace);
  * the synthetic windows are non-activating, borderless, tool-window style and
    auto-exit; every child process is terminated on error.

Usage:
    python qa/capture/bench_gdigrab.py --dry-run
    python qa/capture/bench_gdigrab.py --fps 60 90 --seconds 5 --warmup 1.0 --scenarios visible occluded
"""
from __future__ import annotations

import argparse
import ctypes
import datetime as dt
import hashlib
import json
import os
import re
import shutil
import subprocess
import sys
import time
from ctypes import wintypes
from pathlib import Path

HERE = Path(__file__).resolve().parent
APP_ROOT = HERE.parents[1]  # native-app
RESULTS_ROOT = (HERE / "results").resolve()
DEFAULT_FFMPEG = APP_ROOT / "native" / "runtime" / "ffmpeg.exe"
DEFAULT_SYNTH = HERE / "bin" / "SyntheticWindow.exe"
TITLE_FMT = "SoundIsle QA Synthetic {fps}fps"
OCCLUDER_TITLE = "SoundIsle QA Occluder"

user32 = ctypes.WinDLL("user32", use_last_error=True)
kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
FindWindowW = user32.FindWindowW
FindWindowW.argtypes = [wintypes.LPCWSTR, wintypes.LPCWSTR]
FindWindowW.restype = wintypes.HWND
IsWindow = user32.IsWindow
IsWindow.argtypes = [wintypes.HWND]
IsWindow.restype = wintypes.BOOL
GetForegroundWindow = user32.GetForegroundWindow
GetForegroundWindow.restype = wintypes.HWND
GetWindowRect = user32.GetWindowRect
GetWindowRect.argtypes = [wintypes.HWND, ctypes.POINTER(wintypes.RECT)]
GetWindowRect.restype = wintypes.BOOL
WindowFromPoint = user32.WindowFromPoint
WindowFromPoint.argtypes = [wintypes.POINT]
WindowFromPoint.restype = wintypes.HWND
GetAncestor = user32.GetAncestor
GetAncestor.argtypes = [wintypes.HWND, wintypes.UINT]
GetAncestor.restype = wintypes.HWND


class FILETIME(ctypes.Structure):
    _fields_ = [("dwLowDateTime", wintypes.DWORD), ("dwHighDateTime", wintypes.DWORD)]


GetProcessTimes = kernel32.GetProcessTimes
GetProcessTimes.argtypes = [wintypes.HANDLE, ctypes.POINTER(FILETIME), ctypes.POINTER(FILETIME),
                            ctypes.POINTER(FILETIME), ctypes.POINTER(FILETIME)]
GetProcessTimes.restype = wintypes.BOOL
OpenProcess = kernel32.OpenProcess
OpenProcess.argtypes = [wintypes.DWORD, wintypes.BOOL, wintypes.DWORD]
OpenProcess.restype = wintypes.HANDLE
CloseHandle = kernel32.CloseHandle
CloseHandle.argtypes = [wintypes.HANDLE]
GetSystemTimes = kernel32.GetSystemTimes
GetSystemTimes.argtypes = [ctypes.POINTER(FILETIME), ctypes.POINTER(FILETIME), ctypes.POINTER(FILETIME)]
GetSystemTimes.restype = wintypes.BOOL
PROCESS_QUERY_LIMITED_INFORMATION = 0x1000
GA_ROOT = 2


def ft_seconds(ft: FILETIME) -> float:
    return ((ft.dwHighDateTime << 32) | ft.dwLowDateTime) / 1e7


def proc_cpu_seconds(handle: int | None) -> float | None:
    if not handle:
        return None
    creation, exit_, kernel, user = FILETIME(), FILETIME(), FILETIME(), FILETIME()
    if not GetProcessTimes(handle, ctypes.byref(creation), ctypes.byref(exit_), ctypes.byref(kernel), ctypes.byref(user)):
        return None
    return ft_seconds(kernel) + ft_seconds(user)


def open_proc(pid: int) -> int | None:
    h = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, False, int(pid))
    return int(h) if h else None


def close_proc(handle: int | None) -> None:
    if handle:
        try:
            CloseHandle(handle)
        except Exception:
            pass


def system_cpu_times() -> tuple[float, float, float] | None:
    idle, kernel, user = FILETIME(), FILETIME(), FILETIME()
    if not GetSystemTimes(ctypes.byref(idle), ctypes.byref(kernel), ctypes.byref(user)):
        return None
    return ft_seconds(idle), ft_seconds(kernel), ft_seconds(user)


def system_cpu_pct(a, b) -> float | None:
    if not a or not b:
        return None
    idle_a, kern_a, user_a = a
    idle_b, kern_b, user_b = b
    total = (kern_b - kern_a) + (user_b - user_a)
    idle = idle_b - idle_a
    if total <= 0:
        return None
    return max(0.0, min(100.0, (1.0 - idle / total) * 100.0))


def log(msg: str = "") -> None:
    print(msg, flush=True)


def sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def candidate_paths(run_dir: Path, synth: Path, name: str) -> list[Path]:
    return [
        run_dir / name,
        synth.parent / "logs" / name,              # SafeIO fallback used by SyntheticWindow
        Path(os.environ.get("TEMP", ".")) / name,  # SafeIO second fallback
    ]


def read_with_fallback(run_dir: Path, synth: Path, name: str, timeout: float) -> tuple[dict | None, str | None]:
    """Wait for a JSON file; return (data, path) from primary or SafeIO fallback."""
    deadline = time.time() + timeout
    while time.time() < deadline:
        for p in candidate_paths(run_dir, synth, name):
            if p.is_file():
                try:
                    data = json.loads(p.read_text("utf-8"))
                except (OSError, json.JSONDecodeError):
                    continue
                if p != run_dir / name:
                    # Recover the fallback copy into the run directory and remove it.
                    try:
                        shutil.copyfile(p, run_dir / name)
                        p.unlink()
                    except OSError:
                        pass
                    log(f"  (recovered {name} from fallback {p})")
                return data, str(p)
        time.sleep(0.05)
    return None, None


def window_rect(hwnd: int) -> dict | None:
    r = wintypes.RECT()
    if not hwnd or not GetWindowRect(hwnd, ctypes.byref(r)):
        return None
    return {"left": r.left, "top": r.top, "right": r.right, "bottom": r.bottom,
            "width": r.right - r.left, "height": r.bottom - r.top}


def top_window_at(x: int, y: int) -> int:
    hwnd = WindowFromPoint(wintypes.POINT(x, y))
    if not hwnd:
        return 0
    root = GetAncestor(hwnd, GA_ROOT)
    return int(root or hwnd)


def tail(text: str, n: int = 1200) -> str:
    text = (text or "").strip()
    return text[-n:]


def wait_proc(proc: subprocess.Popen, timeout: float) -> int | None:
    try:
        return proc.wait(timeout=timeout)
    except subprocess.TimeoutExpired:
        return None


def kill_proc(proc: subprocess.Popen | None) -> None:
    if proc is None:
        return
    try:
        if proc.poll() is None:
            proc.kill()
            try:
                proc.wait(timeout=5)
            except subprocess.TimeoutExpired:
                pass
    except Exception:
        pass


def preflight_checks(ffmpeg: Path, synth: Path, fps_list: list[int], dry: bool) -> None:
    if not ffmpeg.is_file():
        raise SystemExit(f"ffmpeg not found: {ffmpeg}")
    if not synth.is_file():
        raise SystemExit(f"synthetic window not built: {synth} (run qa/capture/build_synthetic.py)")
    for fps in fps_list:
        title = TITLE_FMT.format(fps=fps)
        existing = FindWindowW(None, title)
        if existing:
            raise SystemExit(f"refusing to run: a window titled {title!r} already exists (hwnd 0x{int(existing):X}). "
                             "Close it first; this script only captures its own synthetic target.")
    if FindWindowW(None, OCCLUDER_TITLE):
        raise SystemExit(f"refusing to run: a window titled {OCCLUDER_TITLE!r} already exists.")


def build_ffmpeg_cmd(ffmpeg: Path, title: str, fps: int, kbps: int, capture_s: float, mp4: Path) -> list[str]:
    # Mirrors the app's 720p libx264 path (video_native_windows.go), plus showinfo
    # for capture-side frame arrival timing. draw_mouse=0 keeps evidence clean.
    return [
        str(ffmpeg), "-hide_banner", "-nostdin", "-loglevel", "info", "-filter_threads", "3",
        "-f", "gdigrab", "-draw_mouse", "0", "-framerate", str(fps), "-i", f"title={title}",
        "-t", f"{capture_s:g}",
        "-vf", "showinfo=checksum=0,scale=1280:720:flags=fast_bilinear,format=yuv420p",
        "-c:v", "libx264", "-preset", "ultrafast", "-profile:v", "baseline", "-tune", "zerolatency",
        "-threads", "3", "-x264-params", "scenecut=0:repeat-headers=1",
        "-b:v", f"{kbps}k", "-maxrate", f"{kbps}k", "-bufsize", f"{max(1, kbps // 2)}k",
        "-g", str(fps), "-bf", "0", "-flush_packets", "1",
        "-progress", "pipe:1", "-nostats", "-y", str(mp4),
    ]


def parse_ffmpeg(stdout: str, stderr: str, wall: float) -> dict:
    progress: dict[str, str] = {}
    for line in stdout.splitlines():
        if "=" in line:
            k, v = line.split("=", 1)
            progress[k.strip()] = v.strip()
    out_frames = None
    try:
        out_frames = int(progress.get("frame", ""))
    except ValueError:
        pass
    pts = [float(x) for x in re.findall(r"Parsed_showinfo[^\n]*?pts_time:\s*([0-9.]+)", stderr)]
    showinfo_frames = len(pts)
    showinfo_fps = None
    if len(pts) >= 2 and pts[-1] > pts[0]:
        showinfo_fps = round((len(pts) - 1) / (pts[-1] - pts[0]), 3)
    fps_field = progress.get("fps")
    try:
        fps_field = float(fps_field) if fps_field not in (None, "N/A") else None
    except ValueError:
        fps_field = None
    out_fps_wall = round(out_frames / wall, 3) if out_frames and wall > 0 else None
    return {
        "exit_code": None,
        "out_frames": out_frames,
        "progress_fps": fps_field,
        "out_fps_wall": out_fps_wall,
        "speed": progress.get("speed"),
        "out_time_us": progress.get("out_time_us"),
        "progress_end": progress.get("progress"),
        "showinfo_frames": showinfo_frames,
        "showinfo_avg_fps": showinfo_fps,
        "showinfo_first_pts": pts[0] if pts else None,
        "showinfo_last_pts": pts[-1] if pts else None,
        "wall_s": round(wall, 3),
        "stderr_tail": tail(stderr, 700),
    }


def analyze_motion(ffmpeg: Path, mp4: Path, capture_s: float, frame_png: Path) -> dict:
    out: dict = {}
    try:
        raw = subprocess.run(
            [str(ffmpeg), "-hide_banner", "-loglevel", "error", "-i", str(mp4),
             "-vf", "scale=160:90,format=gray", "-f", "rawvideo", "-pix_fmt", "gray", "pipe:1"],
            capture_output=True, timeout=120)
        data = raw.stdout
        size = 160 * 90
        n = len(data) // size
        frames = [data[i * size:(i + 1) * size] for i in range(n)]
        unique = len({hashlib.sha1(f).digest() for f in frames})
        diffs = []
        for i in range(1, n):
            a, b = frames[i - 1], frames[i]
            diffs.append(sum(abs(x - y) for x, y in zip(a, b)) / size)
        out = {
            "decoded_frames": n,
            "unique_frames": unique,
            "unique_ratio": round(unique / n, 4) if n else None,
            "mean_abs_diff": round(sum(diffs) / len(diffs), 3) if diffs else None,
            "max_abs_diff": round(max(diffs), 3) if diffs else None,
            "min_abs_diff": round(min(diffs), 3) if diffs else None,
        }
    except Exception as exc:  # analysis must not hide the capture result
        out = {"error": f"{type(exc).__name__}: {exc}"}
    try:
        subprocess.run(
            [str(ffmpeg), "-hide_banner", "-loglevel", "error", "-ss", f"{max(0.0, capture_s * 0.5):.2f}",
             "-i", str(mp4), "-frames:v", "1", "-y", str(frame_png)],
            capture_output=True, timeout=60)
        if frame_png.is_file():
            out["frame_png"] = frame_png.name
            out["frame_png_sha256"] = sha256_file(frame_png)
    except Exception as exc:
        out["frame_png_error"] = f"{type(exc).__name__}: {exc}"
    return out


def run_scenario(synth: Path, ffmpeg: Path, run_dir: Path, fps: int, scenario: str,
                 capture_s: float, warmup_s: float, kbps: int, position: tuple[int, int] | None) -> dict:
    tag = f"fps{fps}-{scenario}"
    title = TITLE_FMT.format(fps=fps)
    ready_name = f"{tag}-target-ready.json"
    stats_name = f"{tag}-target-stats.json"
    occ_ready_name = f"{tag}-occluder-ready.json"
    mp4 = run_dir / f"{tag}.mp4"
    frame_png = run_dir / f"{tag}-frame.png"
    ff_log = run_dir / f"{tag}-ffmpeg.log"
    row: dict = {"tag": tag, "fps": fps, "scenario": scenario, "title": title,
                 "capture_seconds": capture_s, "warmup_seconds": warmup_s, "kbps": kbps,
                 "errors": []}
    target = occluder = ffmpeg_proc = None
    target_handle = occ_handle = ff_handle = None
    try:
        if FindWindowW(None, title):
            raise RuntimeError(f"target title already exists before launch: {title!r}")
        fg_before = int(GetForegroundWindow() or 0)
        target_seconds = warmup_s + capture_s + 3.0
        tcmd = [str(synth), "--title", title, "--fps", str(fps), "--seconds", f"{target_seconds:g}",
                "--stats", str(run_dir / stats_name), "--ready", str(run_dir / ready_name)]
        if position:
            tcmd += ["--x", str(position[0]), "--y", str(position[1])]
        log(f"[{tag}] launching synthetic target (non-activating, {target_seconds:.1f}s)...")
        target = subprocess.Popen(tcmd, cwd=str(run_dir), stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        ready, ready_path = read_with_fallback(run_dir, synth, ready_name, timeout=10.0)
        if ready is None:
            raise RuntimeError(f"target did not become ready within 10s; see {synth.parent / 'logs' / 'synthetic-window-errors.log'}")
        hwnd = int(str(ready.get("hwnd")), 16)
        found = int(FindWindowW(None, title) or 0)
        if not hwnd or not IsWindow(hwnd) or found != hwnd:
            raise RuntimeError(f"window handle mismatch: ready=0x{hwnd:X} FindWindowW=0x{found:X}")
        target_handle = open_proc(target.pid)
        row["window"] = {"hwnd": f"0x{hwnd:X}", "pid": ready.get("pid"), "ready_source": ready_path,
                         "rect": window_rect(hwnd), "target_reported": {k: ready.get(k) for k in ("width", "height", "x", "y", "target_fps")}}
        fg_after_launch = int(GetForegroundWindow() or 0)
        row["foreground"] = {"before_hwnd": f"0x{fg_before:X}", "after_launch_hwnd": f"0x{fg_after_launch:X}",
                             "target_became_foreground": fg_after_launch == hwnd,
                             "unchanged_after_launch": fg_after_launch == fg_before}

        if scenario == "occluded":
            occ_seconds = warmup_s + capture_s + 2.0
            ocmd = [str(synth), "--occluder", "--target-title", title, "--seconds", f"{occ_seconds:g}",
                    "--ready", str(run_dir / occ_ready_name)]
            log(f"[{tag}] launching non-activating occluder aligned over target...")
            occluder = subprocess.Popen(ocmd, cwd=str(run_dir), stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
            occ_ready, occ_path = read_with_fallback(run_dir, synth, occ_ready_name, timeout=10.0)
            if occ_ready is None:
                raise RuntimeError("occluder did not become ready within 10s")
            occ_hwnd = int(str(occ_ready.get("hwnd")), 16)
            occ_handle = open_proc(occluder.pid)
            rect = window_rect(hwnd)
            cx, cy = (rect["left"] + rect["right"]) // 2, (rect["top"] + rect["bottom"]) // 2
            top_root = 0
            for _ in range(20):
                top_root = top_window_at(cx, cy)
                if top_root == occ_hwnd:
                    break
                time.sleep(0.05)
            row["occluder"] = {
                "hwnd": f"0x{occ_hwnd:X}", "ready_source": occ_path, "rect": window_rect(occ_hwnd),
                "top_window_at_target_center": f"0x{top_root:X}", "is_top_at_target_center": top_root == occ_hwnd,
            }
            if top_root != occ_hwnd:
                raise RuntimeError(f"occluder is not on top at target center (top=0x{top_root:X}, occluder=0x{occ_hwnd:X}); refusing to measure occlusion")
            log(f"[{tag}] occlusion verified: occluder is topmost at target center")

        # Let the render/occlusion settle before measurement.
        time.sleep(warmup_s)
        if target.poll() is not None:
            raise RuntimeError(f"target exited before capture started (exit {target.returncode})")

        cmd = build_ffmpeg_cmd(ffmpeg, title, fps, kbps, capture_s, mp4)
        row["ffmpeg_command"] = cmd
        log(f"[{tag}] capturing {capture_s:g}s with gdigrab title={title!r} -> libx264 1280x720@{fps} ...")
        sys_cpu_a = system_cpu_times()
        target_cpu_a = proc_cpu_seconds(target_handle)
        occ_cpu_a = proc_cpu_seconds(occ_handle)
        wall_a = time.perf_counter()
        ffmpeg_proc = subprocess.Popen(cmd, cwd=str(run_dir), stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                                       text=True, encoding="utf-8", errors="replace")
        ff_handle = open_proc(ffmpeg_proc.pid)
        ff_cpu_a = proc_cpu_seconds(ff_handle)
        try:
            stdout, stderr = ffmpeg_proc.communicate(timeout=capture_s + 25)
        except subprocess.TimeoutExpired:
            kill_proc(ffmpeg_proc)
            stdout, stderr = ffmpeg_proc.communicate()
            raise RuntimeError(f"ffmpeg timed out after {capture_s + 25:g}s")
        wall_b = time.perf_counter()
        wall = wall_b - wall_a
        sys_cpu_b = system_cpu_times()
        target_cpu_b = proc_cpu_seconds(target_handle)
        occ_cpu_b = proc_cpu_seconds(occ_handle)
        ff_cpu_b = proc_cpu_seconds(ff_handle)
        ff_log.write_text(stderr or "", encoding="utf-8")

        info = parse_ffmpeg(stdout or "", stderr or "", wall)
        info["exit_code"] = ffmpeg_proc.returncode
        if ffmpeg_proc.returncode != 0:
            raise RuntimeError(f"ffmpeg exited {ffmpeg_proc.returncode}: {tail(stderr, 500)}")
        if not mp4.is_file() or mp4.stat().st_size == 0:
            raise RuntimeError("ffmpeg produced no output mp4")
        row["ffmpeg"] = info

        logical = os.cpu_count() or 1
        def pct(delta, wall_s):
            return round(delta / wall_s * 100.0, 1) if delta is not None and wall_s > 0 else None
        row["cpu"] = {
            "logical_cpus": logical,
            "ffmpeg_pct_one_core": pct((ff_cpu_b - ff_cpu_a) if ff_cpu_a is not None and ff_cpu_b is not None else None, wall),
            "ffmpeg_pct_total": pct((ff_cpu_b - ff_cpu_a) if ff_cpu_a is not None and ff_cpu_b is not None else None, wall * logical),
            "target_pct_one_core": pct((target_cpu_b - target_cpu_a) if target_cpu_a is not None and target_cpu_b is not None else None, wall),
            "target_pct_total": pct((target_cpu_b - target_cpu_a) if target_cpu_a is not None and target_cpu_b is not None else None, wall * logical),
            "occluder_pct_one_core": pct((occ_cpu_b - occ_cpu_a) if occ_cpu_a is not None and occ_cpu_b is not None else None, wall),
            "system_pct": round(system_cpu_pct(sys_cpu_a, sys_cpu_b), 1) if system_cpu_pct(sys_cpu_a, sys_cpu_b) is not None else None,
        }
        row["motion"] = analyze_motion(ffmpeg, mp4, capture_s, frame_png)
        row["artifacts"] = {"mp4": mp4.name, "mp4_bytes": mp4.stat().st_size, "mp4_sha256": sha256_file(mp4),
                            "ffmpeg_log": ff_log.name, "frame_png": frame_png.name if frame_png.is_file() else None}
        fg_end = int(GetForegroundWindow() or 0)
        row["foreground"]["after_capture_hwnd"] = f"0x{fg_end:X}"
        row["foreground"]["unchanged_overall"] = (fg_end == fg_before)
        row["foreground"]["target_is_foreground_at_end"] = (fg_end == hwnd)

        # Wait for the synthetic target to finish and persist its own paint stats.
        rc = wait_proc(target, timeout=target_seconds + 8.0)
        if rc is None:
            raise RuntimeError("synthetic target did not exit; killing it")
        stats, stats_path = read_with_fallback(run_dir, synth, stats_name, timeout=1.5)
        if stats is None:
            raise RuntimeError("target stats JSON was not written (ready worked, so this is a stats-path issue)")
        row["target"] = {k: stats.get(k) for k in ("painted_frames", "elapsed_s", "painted_fps", "frame_interval_ms", "became_foreground", "last_error")}
        row["target"]["stats_source"] = stats_path
        if occluder is not None:
            wait_proc(occluder, timeout=4.0)
        row["ok"] = True
    except Exception as exc:
        row["ok"] = False
        row["errors"].append(f"{type(exc).__name__}: {exc}")
        log(f"[{tag}] FAILED: {type(exc).__name__}: {exc}")
        # Still collect whatever target stats exist if ready happened.
        if target is not None and "target" not in row:
            stats, _ = read_with_fallback(run_dir, synth, stats_name, timeout=0.2)
            if stats:
                row.setdefault("target", {k: stats.get(k) for k in ("painted_frames", "elapsed_s", "painted_fps", "frame_interval_ms", "became_foreground", "last_error")})
    finally:
        if ffmpeg_proc is not None:
            kill_proc(ffmpeg_proc)
        if occluder is not None:
            kill_proc(occluder)
        if target is not None:
            kill_proc(target)
        for h in (target_handle, occ_handle, ff_handle):
            close_proc(h)
    return row


def fmt(v, nd=1):
    if v is None:
        return "n/a"
    if isinstance(v, float):
        return f"{v:.{nd}f}"
    return str(v)


def write_summary(run_dir: Path, rows: list[dict], args, ffmpeg_version: str) -> dict:
    summary = {
        "schema": 1,
        "generated_at_utc": dt.datetime.now(dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "ffmpeg_version": ffmpeg_version,
        "ffmpeg": str(args.ffmpeg), "synthetic": str(args.synthetic),
        "capture_seconds": args.seconds, "warmup_seconds": args.warmup,
        "scenarios": args.scenarios, "fps_list": args.fps,
        "note": "gdigrab only captures the exact synthetic window title; no desktop/user window is targeted. "
                "draw_mouse=0 differs from the app's draw_mouse=1. "
                "ffmpeg/system CPU values include other activity on the build machine and are indicative only.",
        "rows": rows,
    }
    (run_dir / "summary.json").write_text(json.dumps(summary, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    lines = [
        "# SoundIsle gdigrab baseline (synthetic windows)",
        "",
        f"- generated: {summary['generated_at_utc']}",
        f"- ffmpeg: {ffmpeg_version}",
        f"- capture: {args.seconds:g}s after {args.warmup:g}s warmup; gdigrab title= only; draw_mouse=0; libx264 1280x720; app-style 720p settings",
        f"- artifacts: `{run_dir}`",
        "",
        "| fps | scenario | window painted fps | ffmpeg out frames | out fps (wall) | progress fps | showinfo fps | speed | ffmpeg CPU % (1 core) | target CPU % | system CPU % | unique frames | mean abs diff | occluder top | target stole focus |",
        "| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |",
    ]
    for r in rows:
        t = r.get("target") or {}
        f = r.get("ffmpeg") or {}
        c = r.get("cpu") or {}
        m = r.get("motion") or {}
        oc = r.get("occluder") or {}
        fg = r.get("foreground") or {}
        lines.append("| " + " | ".join([
            str(r.get("fps")), r.get("scenario", ""),
            fmt(t.get("painted_fps"), 2), fmt(f.get("out_frames"), 0), fmt(f.get("out_fps_wall"), 2),
            fmt(f.get("progress_fps"), 2), fmt(f.get("showinfo_avg_fps"), 2), fmt(f.get("speed")),
            fmt(c.get("ffmpeg_pct_one_core")), fmt(c.get("target_pct_one_core")), fmt(c.get("system_pct")),
            fmt(m.get("unique_frames"), 0), fmt(m.get("mean_abs_diff"), 2),
            ("yes" if oc.get("is_top_at_target_center") else ("n/a" if not oc else "no")),
            ("no" if fg.get("target_became_foreground") is False else ("n/a" if fg.get("target_became_foreground") is None else "YES")),
        ]) + " |")
    lines += ["", "## Notes", "",
              "- `window painted fps` is the synthetic window's own OnPaint count / elapsed (target `--fps` 60 or 90).",
              "- `out fps (wall)` = ffmpeg output frames / measured wall time; `progress fps` is ffmpeg's own field; `showinfo fps` derives from filter frame pts.",
              "- Occlusion test overlays a second non-activating synthetic window exactly over the target and verifies `WindowFromPoint` returns the occluder before capture; if gdigrab still shows high motion, gdigrab is reading the window surface rather than occluded screen pixels.",
              "- Errors: " + (", ".join(f"{r['tag']}: {r['errors'][0]}" for r in rows if r.get("errors")) or "none"),
              ""]
    (run_dir / "summary.md").write_text("\n".join(lines), encoding="utf-8")
    return summary


def main(argv: list[str]) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--ffmpeg", type=Path, default=DEFAULT_FFMPEG)
    ap.add_argument("--synthetic", type=Path, default=DEFAULT_SYNTH)
    ap.add_argument("--fps", type=int, nargs="+", default=[60, 90])
    ap.add_argument("--scenarios", nargs="+", choices=["visible", "occluded"], default=["visible", "occluded"])
    ap.add_argument("--seconds", type=float, default=5.0, help="capture duration per scenario (default 5)")
    ap.add_argument("--warmup", type=float, default=1.0, help="settle time before ffmpeg starts (default 1.0)")
    ap.add_argument("--kbps", type=int, default=None, help="bitrate override (default 2800 for 60fps, 4000 for 90fps)")
    ap.add_argument("--x", type=int, default=None, help="target x (default: bottom-right of working area)")
    ap.add_argument("--y", type=int, default=None, help="target y")
    ap.add_argument("--out-dir", type=Path, default=None, help="run output dir under qa/capture/results (default: gdigrab-<UTC>)")
    ap.add_argument("--dry-run", action="store_true", help="print plan and exit; launches no windows")
    args = ap.parse_args(argv)

    ffmpeg = args.ffmpeg.resolve()
    synth = args.synthetic.resolve()
    preflight_checks(ffmpeg, synth, args.fps, args.dry_run)

    if args.dry_run:
        log("DRY RUN - no windows or ffmpeg processes will be launched.")
        log(f"  ffmpeg : {ffmpeg}")
        log(f"  synth  : {synth}")
        log(f"  fps    : {args.fps}; scenarios: {args.scenarios}; capture {args.seconds:g}s; warmup {args.warmup:g}s")
        log(f"  results: {RESULTS_ROOT}\\gdigrab-<UTC> (only under qa/capture/results)")
        for fps in args.fps:
            kbps = args.kbps or (2800 if fps == 60 else 4000 if fps == 90 else max(1000, int(fps * 44)))
            title = TITLE_FMT.format(fps=fps)
            cmd = build_ffmpeg_cmd(ffmpeg, title, fps, kbps, args.seconds, Path("<run>") / f"fps{fps}-visible.mp4")
            log(f"  [{fps}] target title: {title!r}")
            log("       " + " ".join(f'"{c}"' if " " in c else c for c in cmd))
        return 0

    if args.out_dir is None:
        run_dir = RESULTS_ROOT / ("gdigrab-" + dt.datetime.now().strftime("%Y%m%d-%H%M%S"))
    else:
        run_dir = args.out_dir.resolve()
    if not run_dir.is_relative_to(RESULTS_ROOT):
        raise SystemExit(f"refusing --out-dir outside {RESULTS_ROOT}: {run_dir}")
    run_dir.mkdir(parents=True, exist_ok=True)
    log(f"Run directory: {run_dir}")

    try:
        ver = subprocess.run([str(ffmpeg), "-hide_banner", "-version"], capture_output=True, text=True, timeout=30).stdout
        ffmpeg_version = (ver.splitlines() or ["unknown"])[0]
    except Exception as exc:
        raise SystemExit(f"cannot run ffmpeg: {exc}")

    rows: list[dict] = []
    position = (args.x, args.y) if args.x is not None and args.y is not None else None
    for fps in args.fps:
        kbps = args.kbps or (2800 if fps == 60 else 4000 if fps == 90 else max(1000, int(fps * 44)))
        for scenario in args.scenarios:
            row = run_scenario(synth, ffmpeg, run_dir, fps, scenario, args.seconds, args.warmup, kbps, position)
            rows.append(row)
            (run_dir / f"{row['tag']}.json").write_text(json.dumps(row, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
            if row.get("ok"):
                t, f, c, m = row.get("target") or {}, row.get("ffmpeg") or {}, row.get("cpu") or {}, row.get("motion") or {}
                log(f"[{row['tag']}] OK  painted={fmt(t.get('painted_fps'),2)} fps  out={fmt(f.get('out_frames'),0)} frames "
                    f"wall_fps={fmt(f.get('out_fps_wall'),2)}  ffmpeg_cpu={fmt(c.get('ffmpeg_pct_one_core'))}%  "
                    f"system_cpu={fmt(c.get('system_pct'))}%  unique={fmt(m.get('unique_frames'))}/{fmt(m.get('decoded_frames'))}  "
                    f"mean_diff={fmt(m.get('mean_abs_diff'),2)}")
            time.sleep(0.4)  # let the previous window fully disappear before the next scenario

    summary = write_summary(run_dir, rows, args, ffmpeg_version)
    log("")
    log("Summary:")
    for line in (run_dir / "summary.md").read_text("utf-8").splitlines():
        if line.startswith("|") or line.startswith("# "):
            log(line)
    ok = all(r.get("ok") for r in rows)
    log("")
    log(f"RESULT: {'PASS' if ok else 'FAIL'}  ({sum(1 for r in rows if r.get('ok'))}/{len(rows)} scenarios)")
    log(f"artifacts: {run_dir}")
    return 0 if ok else 1


if __name__ == "__main__":
    try:
        sys.exit(main(sys.argv[1:]))
    except SystemExit:
        raise
    except Exception as exc:
        print(f"bench_gdigrab failed: {type(exc).__name__}: {exc}", file=sys.stderr)
        sys.exit(1)
