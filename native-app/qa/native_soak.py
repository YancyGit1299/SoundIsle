#!/usr/bin/env python3
"""NATIVE-SOAK-30M driver for SoundIsle Windows native (rc.15).

Two honest, complementary parts run in the same wall-clock window:

  (a) SFU part: two real ``SoundCore.exe --simulate`` clients (not the mixer)
      join a throw-away local ``SoundClub --club`` SFU on fixed local ports
      (UDP 17838, TCP 17839, loopback /stats on --stats-port), enable their
      simulated microphones and receive each other's Opus/mic RTP for the full
      duration. Recorded: connection/disconnect/reconnect events, occasional
      SFU /stats (RTP packet/byte growth, queue drops, loss, NACK/PLI, jitter,
      goroutines), per-process RSS/private bytes/handles/CPU-time samples, and
      cleanup evidence. ``--simulate`` deliberately skips the playback mixer
      and does not open a real microphone or speaker.

  (b) Fake-engine part: the Go test binary ``TestNativeSoakFakeEngine``
      (built with ``-tags soundnative``; gated by SOUNDISLE_SOAK_SECONDS)
      runs the REAL ``audioMix``/``outputEngine``/``playoutGovernor``/
      ``inputEngine``/``record``/``micChain``/AEC(AGC off)/libopus paths with
      fake real-time device IO and synthetic Opus-fed mic/sound/monitor
      sources. It injects write/stall/open failures, default-device changes,
      explicit fallback, AddBuffer/no-DONE watchdogs, device disappearance,
      monitor failure, empty-buffer underruns/prebuffer, source starvation,
      backlog bursts and the 5 s idle release, while verifying per-kind gains,
      independent mutes, global deaf, earbud monitoring and route state through
      band-energy checks on the PCM actually submitted to the fake output sink.

Scope is explicitly NOT covered: real audio devices, real microphones or
speakers, real listening quality, real Bluetooth/USB hotplug, real network
loss, AEC/AGC subjective quality, or shared system-sound capture (the SFU part
is mic-only; the fake-engine part uses synthetic sources). No production
server, production /stats, user call, or SFU/Nginx change is touched.

The driver only manages processes it started itself, refuses to run when the
fixed ports are already occupied (it never kills an unknown process), cleans
its temporary client/server directories, verifies its own PIDs exited and the
ports are free again, and writes a sanitized JSON summary (no local paths,
usernames, IPs or opaque peer IDs) to --out. Raw logs stay in the gitignored
sandbox run directory.

Usage (from native-app/):
  # fake-engine-only short validation (no ports, no SFU):
  python -X utf8 qa/native_soak.py --fake-only --seconds 120 --out <sandbox>/fake-only-120s.json

  # full 30-minute run (only inside an exclusive local-SFU window granted by lead):
  python -X utf8 qa/native_soak.py --seconds 1800 \
      --package-dir qa/sandbox/phase4-soak-rc15/SoundIsle-Windows-x64 \
      --out qa/evidence/audio-native-soak-rc15-20270101/native-soak-30m-summary.json \
      --evidence-dir qa/evidence/audio-native-soak-rc15-20270101
"""
from __future__ import annotations

import argparse
import ctypes
import hashlib
import json
import os
import pathlib
import re
import shutil
import socket
import subprocess as sp
import sys
import threading
import time
import urllib.request
from ctypes import wintypes as wt

HERE = pathlib.Path(__file__).resolve().parent
NATIVE_APP = HERE.parent
APP_DIR = NATIVE_APP / "app"
DEFAULT_GO = r"C:\Users\Administrator\Documents\Codex\2026-12-27\new-chat-3\work\go\bin\go.exe"
DEFAULT_PACKAGE = HERE / "sandbox" / "phase4-soak-rc15-final" / "SoundIsle-Windows-x64"
DEFAULT_WORK_ROOT = HERE / "sandbox" / "phase4-soak" / "runs"
DEFAULT_STATS_PORT = 18081

UDP_PORT = 17838
TCP_PORT = 17839
CREATE_NO_WINDOW = 0x08000000
EXPECTED_FAULTS = 14

# Notices that must never appear in a healthy --simulate SFU-only run. Any
# notice at all is reported; these are the ones that indicate a real signaling,
# media or device failure.
FATAL_NOTICE_MARKERS = [
    "连接中断", "媒体连接失败", "服务器无法建立媒体通道", "无法创建音视频通道",
    "媒体协商失败", "连接失败", "缺少 libopus", "媒体连接失败",
]


def utc_now() -> str:
    return time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())


def sha256_file(path: pathlib.Path) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def read_version(pkg: pathlib.Path) -> str:
    try:
        return (pkg / "VERSION").read_text(encoding="utf-8").strip()
    except Exception:
        return ""


# --------------------------------------------------------------------------
# Windows process metrics (read-only, our own child PIDs only)
# --------------------------------------------------------------------------

class _PROCESS_MEMORY_COUNTERS_EX(ctypes.Structure):
    _fields_ = [
        ("cb", wt.DWORD),
        ("PageFaultCount", wt.DWORD),
        ("PeakWorkingSetSize", ctypes.c_size_t),
        ("WorkingSetSize", ctypes.c_size_t),
        ("QuotaPeakPagedPoolUsage", ctypes.c_size_t),
        ("QuotaPagedPoolUsage", ctypes.c_size_t),
        ("QuotaPeakNonPagedPoolUsage", ctypes.c_size_t),
        ("QuotaNonPagedPoolUsage", ctypes.c_size_t),
        ("PagefileUsage", ctypes.c_size_t),
        ("PeakPagefileUsage", ctypes.c_size_t),
        ("PrivateUsage", ctypes.c_size_t),
    ]


class _FILETIME(ctypes.Structure):
    _fields_ = [("dwLowDateTime", wt.DWORD), ("dwHighDateTime", wt.DWORD)]


def _ft_seconds(ft: _FILETIME) -> float:
    return ((ft.dwHighDateTime << 32) | ft.dwLowDateTime) / 1e7


class ProcessSampler:
    """Samples WorkingSet/Private bytes, handle count and CPU time of one PID."""

    def __init__(self, pid: int):
        self.pid = int(pid)
        self.k32 = ctypes.WinDLL("kernel32", use_last_error=True)
        self.psapi = ctypes.WinDLL("psapi", use_last_error=True)
        self.k32.OpenProcess.argtypes = [wt.DWORD, wt.BOOL, wt.DWORD]
        self.k32.OpenProcess.restype = wt.HANDLE
        self.k32.CloseHandle.argtypes = [wt.HANDLE]
        self.k32.CloseHandle.restype = wt.BOOL
        self.k32.GetProcessHandleCount.argtypes = [wt.HANDLE, ctypes.POINTER(wt.DWORD)]
        self.k32.GetProcessHandleCount.restype = wt.BOOL
        self.k32.GetProcessTimes.argtypes = [wt.HANDLE, ctypes.POINTER(_FILETIME), ctypes.POINTER(_FILETIME),
                                             ctypes.POINTER(_FILETIME), ctypes.POINTER(_FILETIME)]
        self.k32.GetProcessTimes.restype = wt.BOOL
        self.psapi.GetProcessMemoryInfo.argtypes = [wt.HANDLE, ctypes.POINTER(_PROCESS_MEMORY_COUNTERS_EX), wt.DWORD]
        self.psapi.GetProcessMemoryInfo.restype = wt.BOOL

    def sample(self):
        if self.pid <= 0:
            return None
        h = self.k32.OpenProcess(0x1010, False, self.pid)  # QUERY_LIMITED_INFORMATION | VM_READ
        if not h:
            h = self.k32.OpenProcess(0x1000, False, self.pid)  # QUERY_LIMITED_INFORMATION
        if not h:
            return None
        try:
            mem = _PROCESS_MEMORY_COUNTERS_EX()
            mem.cb = ctypes.sizeof(mem)
            ok_mem = self.psapi.GetProcessMemoryInfo(h, ctypes.byref(mem), ctypes.sizeof(mem))
            handles = wt.DWORD(0)
            ok_h = self.k32.GetProcessHandleCount(h, ctypes.byref(handles))
            c, e, kt, ut = _FILETIME(), _FILETIME(), _FILETIME(), _FILETIME()
            ok_t = self.k32.GetProcessTimes(h, ctypes.byref(c), ctypes.byref(e), ctypes.byref(kt), ctypes.byref(ut))
            cpu = _ft_seconds(kt) + _ft_seconds(ut) if ok_t else None
            return {
                "t": time.monotonic(),
                "rssMB": round(mem.WorkingSetSize / 1048576, 2) if ok_mem else None,
                "privateMB": round(mem.PrivateUsage / 1048576, 2) if ok_mem else None,
                "handles": int(handles.value) if ok_h else None,
                "cpuSeconds": round(cpu, 4) if cpu is not None else None,
            }
        finally:
            self.k32.CloseHandle(h)


class ProcTracker:
    def __init__(self, name: str, proc: sp.Popen):
        self.name = name
        self.proc = proc
        self.sampler = ProcessSampler(proc.pid)
        self.prev = None

    def alive(self) -> bool:
        return self.proc.poll() is None

    def sample(self, t_sec: float):
        s = self.sampler.sample()
        if s is None:
            return {"tSec": round(t_sec, 3), "alive": self.alive(), "rssMB": None, "privateMB": None,
                    "handles": None, "cpuPercent": None, "cpuSeconds": None}
        out = {
            "tSec": round(t_sec, 3),
            "alive": self.alive(),
            "rssMB": s["rssMB"],
            "privateMB": s["privateMB"],
            "handles": s["handles"],
            "cpuSeconds": s["cpuSeconds"],
            "cpuPercent": None,
        }
        if self.prev is not None and s["cpuSeconds"] is not None and self.prev["cpuSeconds"] is not None:
            dt = s["t"] - self.prev["t"]
            if dt > 0:
                out["cpuPercent"] = round((s["cpuSeconds"] - self.prev["cpuSeconds"]) / dt * 100.0, 2)
        self.prev = s
        return out


# --------------------------------------------------------------------------
# Port helpers
# --------------------------------------------------------------------------

def ports_state(stats_port: int):
    """Read-only local listener check via `netstat -ano` (no probe, no bind).

    The previous helper used bind probes; an unrelated external plain-TCP probe
    hit the relay's SFU during Phase 3, so this driver deliberately uses only
    local socket-table inspection to decide whether the fixed ports are free and
    to confirm cleanup. It never connects to or binds the ports itself.
    """
    res = {f"udp/{UDP_PORT}": "free", f"tcp/{TCP_PORT}": "free", f"tcp/{stats_port}": "free"}
    try:
        # netstat writes in the console code page (not UTF-8) on localized
        # Windows; capture bytes and decode with the ANSI code page.
        raw = sp.run(["netstat", "-ano"], capture_output=True, timeout=15,
                     creationflags=CREATE_NO_WINDOW).stdout
        try:
            out = raw.decode("mbcs", errors="replace")
        except LookupError:
            out = raw.decode("utf-8", errors="replace")
    except Exception:
        return {k: "unknown" for k in res}
    for line in out.splitlines():
        parts = line.split()
        if len(parts) < 4:
            continue
        proto = parts[0].upper()
        local = parts[1]
        state = parts[3].upper() if len(parts) > 3 else ""
        if proto == "UDP" and local.endswith(f":{UDP_PORT}"):
            res[f"udp/{UDP_PORT}"] = "busy"
        if proto == "TCP" and state == "LISTENING":
            if local.endswith(f":{TCP_PORT}"):
                res[f"tcp/{TCP_PORT}"] = "busy"
            if local.endswith(f":{stats_port}"):
                res[f"tcp/{stats_port}"] = "busy"
    return res


def busy_ports(stats_port: int):
    return [k for k, v in ports_state(stats_port).items() if v != "free"]


# --------------------------------------------------------------------------
# Local SFU stats
# --------------------------------------------------------------------------

def fetch_sfu_stats(stats_port: int) -> dict:
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
    with opener.open(f"http://127.0.0.1:{stats_port}/stats", timeout=5) as r:
        return json.loads(r.read().decode("utf-8"))


def sanitize_stats(raw: dict, t_sec: float) -> dict:
    """Strips opaque peer IDs/names and host details from SFU /stats."""
    users = raw.get("users") or []
    sources = []
    for s in raw.get("sources") or []:
        upstream = s.get("upstream") or {}
        outputs = []
        for o in s.get("outputs") or []:
            outputs.append({
                "queue": o.get("queue"), "queueCapacity": o.get("queueCapacity"),
                "dropped": o.get("dropped"), "packetsSent": o.get("packetsSent"),
                "bytesSent": o.get("bytesSent"), "nackPackets": o.get("nackPackets"),
                "nackRequests": o.get("nackRequests"), "pliRequests": o.get("pliRequests"),
                "firRequests": o.get("firRequests"), "rrReports": o.get("rrReports"),
                "fractionLost": o.get("fractionLost"), "totalLost": o.get("totalLost"),
                "jitterMs": o.get("jitterMs"), "viewerRttMs": o.get("viewerRttMs"),
            })
        sources.append({
            "slot": s.get("slot"),
            "watchers": s.get("watchers"),
            "ageSeconds": s.get("ageSeconds"),
            "packetsIn": s.get("packetsIn"),
            "bytesIn": s.get("bytesIn"),
            "pliSent": s.get("pliSent"),
            "upstream": {
                "packetsReceived": upstream.get("packetsReceived"),
                "packetsLost": upstream.get("packetsLost"),
                "bytesReceived": upstream.get("bytesReceived"),
                "jitterMs": upstream.get("jitterMs"),
                "nackCount": upstream.get("nackCount"),
                "pliCount": upstream.get("pliCount"),
                "firCount": upstream.get("firCount"),
                "rttMs": upstream.get("rttMs"),
            },
            "outputs": outputs,
        })
    totals = raw.get("totals") or {}
    return {
        "tSec": round(t_sec, 3),
        "uptimeSeconds": raw.get("uptimeSeconds"),
        "goroutines": raw.get("goroutines"),
        "rooms": raw.get("rooms"),
        "userCount": raw.get("userCount"),
        "totals": {"sources": totals.get("sources"), "outputs": totals.get("outputs"),
                   "queueDrops": totals.get("queueDrops")},
        "sources": sources,
    }


def summarize_sfu_sample(s: dict, first: dict | None) -> dict:
    """Compact live view used for validation/first-failure evidence."""
    drops = sum((o.get("dropped") or 0) for src in s["sources"] for o in src["outputs"])
    lost = sum((o.get("totalLost") or 0) for src in s["sources"] for o in src["outputs"])
    up_lost = sum(((src.get("upstream") or {}).get("packetsLost") or 0) for src in s["sources"])
    slots = sorted(src.get("slot") for src in s["sources"])
    return {
        "tSec": s["tSec"],
        "userCount": s["userCount"],
        "sources": s["totals"]["sources"],
        "outputs": s["totals"]["outputs"],
        "queueDrops": s["totals"]["queueDrops"],
        "outputDropped": drops,
        "outputTotalLost": lost,
        "upstreamPacketsLost": up_lost,
        "slots": slots,
    }


# --------------------------------------------------------------------------
# Event classification
# --------------------------------------------------------------------------

def classify_events(events: list[dict]) -> dict:
    out = {"connection": [], "notices": [], "gotAudio": [], "controls": [], "offline": 0,
           "errors": [], "bad": [], "counts": {}, "levels": 0}
    connected = 0
    for e in events:
        t = e.get("t")
        out["counts"][t] = out["counts"].get(t, 0) + 1
        if t == "connection":
            st = str(e.get("status", ""))
            out["connection"].append(st)
            if st == "connected":
                connected += 1
            elif st in ("failed", "disconnected", "closed"):
                out["bad"].append(f"connection:{st}")
        elif t == "notice":
            msg = str(e.get("msg", ""))
            out["notices"].append(msg)
            if any(marker in msg for marker in FATAL_NOTICE_MARKERS):
                out["bad"].append("notice:" + msg)
        elif t == "offline":
            out["offline"] += 1
            out["bad"].append("offline")
        elif t == "error":
            msg = str(e.get("msg", ""))
            out["errors"].append(msg)
            out["bad"].append("error:" + msg)
        elif t == "gotAudio":
            out["gotAudio"].append({"frames": e.get("frames"), "kind": e.get("kind")})
        elif t == "controls":
            out["controls"].append({"mic": e.get("mic"), "active": e.get("active"),
                                    "micReady": e.get("micReady"), "outputWaiting": e.get("outputWaiting")})
        elif t == "level":
            out["levels"] += 1
    out["connectedCount"] = connected
    return out


# --------------------------------------------------------------------------
# Client subprocess wrapper (derived from qa/audio_sfu_smoke.py)
# --------------------------------------------------------------------------

class Client:
    def __init__(self, name: str, directory: pathlib.Path, logfile):
        self.name = name
        self.dir = directory
        self.events: list[dict] = []
        self.lock = threading.Lock()
        self.error_lines: list[str] = []
        self.exited = False
        env = dict(os.environ)
        (directory / "localappdata").mkdir(exist_ok=True)
        env["LOCALAPPDATA"] = str(directory / "localappdata")
        self.p = sp.Popen(
            [str(directory / "SoundCore.exe"), "--simulate"],
            cwd=str(directory), stdin=sp.PIPE, stdout=sp.PIPE, stderr=sp.PIPE,
            text=True, encoding="utf-8", errors="replace", env=env,
            creationflags=CREATE_NO_WINDOW,
        )
        self.reader = threading.Thread(target=self._read, daemon=True)
        self.errreader = threading.Thread(target=self._err, daemon=True)
        self.reader.start()
        self.errreader.start()
        self.send("list")
        self.profile = self.wait("servers", 10)["current"]

    def _read(self):
        try:
            for line in self.p.stdout:
                try:
                    e = json.loads(line)
                except Exception:
                    continue
                with self.lock:
                    self.events.append(e)
        finally:
            self.exited = True

    def _err(self):
        try:
            for line in self.p.stderr:
                self.error_lines.append(line.rstrip())
                if len(self.error_lines) > 200:
                    del self.error_lines[:100]
        except Exception:
            pass

    def send(self, t: str, **kw):
        self.p.stdin.write(json.dumps({"t": t, **kw}) + "\n")
        self.p.stdin.flush()

    def events_snapshot(self) -> list[dict]:
        with self.lock:
            return list(self.events)

    def wait(self, t: str, timeout: float = 15.0, pred=None, since: int = 0) -> dict:
        deadline = time.time() + timeout
        while time.time() < deadline:
            with self.lock:
                for i in range(since, len(self.events)):
                    e = self.events[i]
                    if e.get("t") == t and (pred is None or pred(e)):
                        return e
            if self.p.poll() is not None:
                break
            time.sleep(0.05)
        raise RuntimeError(f"{self.name}: expected event {t!r} within {timeout}s")

    def event_index(self) -> int:
        with self.lock:
            return len(self.events)


# --------------------------------------------------------------------------
# Driver
# --------------------------------------------------------------------------

class Run:
    def __init__(self, args):
        self.args = args
        self.seconds = args.seconds
        self.fake_only = args.fake_only
        self.evidence_dir = args.evidence_dir.resolve() if args.evidence_dir else None
        self.out = args.out.resolve() if args.out else None
        stamp = time.strftime("%Y%m%d-%H%M%S", time.localtime())
        root = args.workdir.resolve() if args.workdir else (args.work_root.resolve() / f"run-{stamp}")
        self.workdir = root
        self.tmp = root / "tmp"
        self.logs = root / "logs"
        self.bin = root / "bin"
        self.fake_json_path = root / "fake-telemetry.json"
        self.test_bin = args.test_binary.resolve() if args.test_binary else (self.bin / "native-soak.test.exe")
        self.server_bin = args.server.resolve() if args.server else (self.bin / "SoundIsle-local-server.exe")
        self.package = args.package_dir.resolve()
        self.go = pathlib.Path(args.go)
        self.stats_port = args.stats_port
        self.clientA = None
        self.clientB = None
        self.server = None
        self.fake_proc = None
        self.server_log = None
        self.fake_log = None
        self.trackers: dict[str, ProcTracker] = {}
        self.fake_telemetry = None
        self.fake_exit = None
        self.fake_wall_seconds = None
        self.first_failure = None
        self.failures: list[str] = []
        self.checks: list[dict] = []
        self.process_samples: list[dict] = []
        self.stats_samples: list[dict] = []
        self.sfu_meta: dict = {}
        self.started_at = None
        self.ended_at = None

    # -- helpers -----------------------------------------------------------

    def fail(self, msg: str):
        self.failures.append(msg)
        print("FAIL", msg, flush=True)
        if self.first_failure is None:
            self.first_failure = {"atUtc": utc_now(), "message": msg}

    def check(self, name: str, ok: bool, detail: str = ""):
        self.checks.append({"name": name, "ok": bool(ok), "detail": str(detail)})
        print(("PASS " if ok else "FAIL ") + name + (f" {detail}" if detail else ""), flush=True)
        if not ok:
            self.fail(f"check {name}: {detail}")

    def rel(self) -> float:
        return time.monotonic() - self.t0 if hasattr(self, "t0") else 0.0

    def run_cmd(self, cmd: list[str], cwd: pathlib.Path, logfile: pathlib.Path, env=None) -> int:
        logfile.parent.mkdir(parents=True, exist_ok=True)
        with open(logfile, "w", encoding="utf-8") as lf:
            p = sp.run(cmd, cwd=str(cwd), env=env, stdout=lf, stderr=sp.STDOUT,
                       creationflags=CREATE_NO_WINDOW)
        return p.returncode

    def build_binaries(self):
        self.bin.mkdir(parents=True, exist_ok=True)
        if not self.args.test_binary:
            rc = self.run_cmd([str(self.go), "test", "-c", "-tags", "soundnative", "-o", str(self.test_bin), "."],
                              APP_DIR, self.logs / "build-test-binary.log")
            if rc != 0 or not self.test_bin.is_file():
                raise RuntimeError(f"failed to build soak test binary (exit {rc}); see build-test-binary.log")
        if not self.fake_only and not self.args.server:
            rc = self.run_cmd([str(self.go), "build", "-trimpath", "-o", str(self.server_bin), "."],
                              APP_DIR, self.logs / "build-server.log")
            if rc != 0 or not self.server_bin.is_file():
                raise RuntimeError(f"failed to build local SFU server binary (exit {rc}); see build-server.log")

    def check_fake_binary(self):
        for name in ("SoundCore.exe", "LoopbackCapture.exe", "libopus.dll"):
            if not (self.package / name).is_file():
                raise RuntimeError(f"missing package file: {self.package / name}")
        if not self.test_bin.is_file():
            raise RuntimeError(f"missing soak test binary: {self.test_bin}")

    # -- fake engine -------------------------------------------------------

    def prepare_fake_env(self):
        env = dict(os.environ)
        env["SOUNDISLE_SOAK_SECONDS"] = str(self.seconds)
        env["SOUNDISLE_SOAK_OUT"] = str(self.fake_json_path)
        env["SOUNDISLE_SOAK_SAMPLE_MS"] = str(max(1000, int(self.args.sample_interval * 1000)))
        env["SOUNDISLE_SOAK_LABEL"] = "fake-engine-" + ("30m" if self.seconds >= 1800 else f"{self.seconds}s")
        return env

    def start_fake_engine(self):
        env = self.prepare_fake_env()
        self.fake_log = open(self.logs / "fake-engine.log", "w", encoding="utf-8")
        self.fake_started = time.monotonic()
        self.fake_proc = sp.Popen(
            [str(self.test_bin), "-test.run=^TestNativeSoakFakeEngine$", "-test.v",
             f"-test.timeout={self.seconds + 300}s"],
            cwd=str(APP_DIR), env=env, stdout=self.fake_log, stderr=sp.STDOUT,
            creationflags=CREATE_NO_WINDOW,
        )
        self.trackers["fakeEngine"] = ProcTracker("fakeEngine", self.fake_proc)

    def wait_fake_engine(self, timeout: float):
        try:
            self.fake_exit = self.fake_proc.wait(timeout=timeout)
        except sp.TimeoutExpired:
            self.fail(f"fake-engine process did not exit within {timeout:.0f}s; terminating own process")
            self.kill_proc(self.fake_proc)
            self.fake_exit = self.fake_proc.poll()
        finally:
            self.fake_wall_seconds = round(time.monotonic() - self.fake_started, 3)
            try:
                self.fake_log.close()
            except Exception:
                pass
        if self.fake_json_path.is_file():
            try:
                self.fake_telemetry = json.loads(self.fake_json_path.read_text(encoding="utf-8"))
            except Exception as exc:
                self.fail(f"fake-engine telemetry JSON unreadable: {exc}")

    def validate_fake_telemetry(self, phase: str):
        ft = self.fake_telemetry
        if not isinstance(ft, dict):
            self.check(f"{phase}.fake_telemetry_present", False, "missing fake-engine telemetry JSON")
            return
        ok = ft.get("ok") is True
        self.check(f"{phase}.fake_engine_ok", ok, "" if ok else f"failures={ft.get('failures')}")
        dur = float(ft.get("durationMeasuredSeconds") or 0)
        self.check(f"{phase}.fake_engine_duration", dur >= self.seconds - 1.0,
                   f"measured={dur:.2f}s requested={self.seconds}s")
        faults = ft.get("faults") or []
        bad_faults = [f.get("name") for f in faults if not f.get("ok")]
        self.check(f"{phase}.fake_engine_faults", len(faults) == EXPECTED_FAULTS and not bad_faults,
                   f"executed={len(faults)} expected={EXPECTED_FAULTS} failed={bad_faults}")
        if self.seconds >= 600:
            self.check(f"{phase}.fake_engine_full_mode", ft.get("shortMode") is False,
                       f"shortMode={ft.get('shortMode')}")
        rt = ft.get("runtime") or {}
        base = rt.get("goroutinesBaseline")
        after = rt.get("goroutinesAfterShutdown")
        self.check(f"{phase}.fake_engine_goroutines_bounded", base is not None and after is not None and after <= base + 3,
                   f"baseline={base} afterShutdown={after} max={rt.get('goroutinesMax')} (one persistent audioMix.run)")
        bus = ft.get("bus") or {}
        self.check(f"{phase}.fake_engine_no_hard_clip", bus.get("hardClip") == 0,
                   f"hardClip={bus.get('hardClip')} limitedSamples={bus.get('limitedSamples')}")
        bad_checks = [c.get("name") for c in (ft.get("checks") or []) if not c.get("ok")]
        self.check(f"{phase}.fake_engine_checks", not bad_checks, f"failedChecks={bad_checks}")

    # -- server/clients ----------------------------------------------------

    def start_server(self):
        state = self.tmp / "server-state"
        state.mkdir(parents=True, exist_ok=True)
        senv = dict(os.environ)
        senv["VOICE_IP"] = "127.0.0.1"
        senv["STATE_DIRECTORY"] = str(state)
        senv["VOICE_STATS_ADDR"] = f"127.0.0.1:{self.stats_port}"
        for k in ("VOICE_ORIGIN", "VOICE_PIN", "VOICE_ICE", "VOICE_TLS"):
            senv.pop(k, None)
        self.server_log = open(self.logs / "server.log", "w", encoding="utf-8")
        self.server = sp.Popen([str(self.server_bin), "--club"], cwd=str(self.tmp), env=senv,
                               stdout=self.server_log, stderr=sp.STDOUT,
                               creationflags=CREATE_NO_WINDOW)
        self.trackers["server"] = ProcTracker("server", self.server)
        team = None
        for _ in range(300):
            time.sleep(0.05)
            try:
                team = (state / "team.json").read_bytes()
                json.loads(team)
                break
            except Exception:
                team = None
            if self.server.poll() is not None:
                break
        if not team:
            raise RuntimeError(f"local server did not produce team.json (exit {self.server.poll()})")
        return team

    def make_client_dir(self, name: str, team: bytes) -> pathlib.Path:
        d = self.tmp / name
        d.mkdir(parents=True, exist_ok=True)
        for fn in ("SoundCore.exe", "LoopbackCapture.exe", "libopus.dll"):
            shutil.copy2(self.package / fn, d / fn)
        (d / "SoundIsle.team").write_bytes(team)
        return d

    def start_clients(self, team: bytes):
        self.clientA = Client("QA_A", self.make_client_dir("clientA", team), None)
        self.clientB = Client("QA_B", self.make_client_dir("clientB", team), None)
        self.trackers["clientA"] = ProcTracker("clientA", self.clientA.p)
        self.trackers["clientB"] = ProcTracker("clientB", self.clientB.p)
        for c in (self.clientA, self.clientB):
            c.send("join", name=c.name, id=c.profile, ch=4, encoder="x264", quality="720")
            c.wait("hello", 10)
            c.wait("joined", 10)
            c.wait("connection", 15, lambda e: e.get("status") == "connected")
        self.clientA.send("mic")
        self.clientB.send("mic")
        for c in (self.clientA, self.clientB):
            c.wait("controls", 8, lambda e: e.get("mic") is True)
        for receiver, sender in ((self.clientA, self.clientB), (self.clientB, self.clientA)):
            receiver.wait("gotAudio", 15, lambda e: e.get("kind") == "mic")

    def wait_sfu_ready(self, timeout: float = 15.0):
        deadline = time.time() + timeout
        last = None
        while time.time() < deadline:
            try:
                raw = fetch_sfu_stats(self.stats_port)
            except Exception as exc:
                last = f"stats fetch failed: {exc}"
                time.sleep(0.2)
                continue
            s = sanitize_stats(raw, 0.0)
            slots = sorted(src.get("slot") for src in s["sources"])
            if s["userCount"] == 2 and s["totals"]["sources"] == 2 and s["totals"]["outputs"] >= 2 and slots == ["mic", "mic"]:
                return s
            last = f"userCount={s['userCount']} sources={s['totals']['sources']} outputs={s['totals']['outputs']} slots={slots}"
            time.sleep(0.2)
        raise RuntimeError(f"local SFU did not reach steady 2-user/2-mic/2-output audio state: {last}")

    # -- sampling ----------------------------------------------------------

    def take_sample(self, label: str):
        t = self.rel()
        procs = {}
        for name, tr in self.trackers.items():
            procs[name] = tr.sample(t)
        entry = {"tSec": round(t, 3), "label": label, "processes": procs}
        if not self.fake_only:
            try:
                raw = fetch_sfu_stats(self.stats_port)
                s = sanitize_stats(raw, t)
                self.stats_samples.append(s)
                entry["sfu"] = summarize_sfu_sample(s, None)
                entry["sfu"]["goroutines"] = s["goroutines"]
            except Exception as exc:
                self.fail(f"SFU /stats fetch failed at t={t:.1f}s: {exc}")
                entry["sfu"] = {"error": str(exc)}
        self.process_samples.append(entry)

    def check_alive(self):
        if self.fake_proc is not None and self.fake_proc.poll() is not None:
            self.fail(f"fake-engine process exited early (exit {self.fake_proc.returncode}) at t={self.rel():.1f}s")
            return False
        for name in ("clientA", "clientB", "server"):
            if name in self.trackers and self.trackers[name].proc.poll() is not None:
                self.fail(f"{name} process exited early (exit {self.trackers[name].proc.returncode}) at t={self.rel():.1f}s")
                return False
        return True

    def check_events_live(self) -> list[str]:
        problems = []
        for name, c in (("clientA", self.clientA), ("clientB", self.clientB)):
            if c is None:
                continue
            info = classify_events(c.events_snapshot())
            if info["bad"]:
                problems.extend(f"{name}:{b}" for b in info["bad"])
                return problems
        return problems

    # -- full run ----------------------------------------------------------

    def run_full(self):
        self.workdir.mkdir(parents=True, exist_ok=True)
        self.logs.mkdir(parents=True, exist_ok=True)
        busy = busy_ports(self.stats_port)
        if busy:
            raise RuntimeError(f"required local ports already in use: {busy}; refusing to run or kill another process")
        self.build_binaries()
        self.check_fake_binary()
        self.started_at = utc_now()
        print(f"run dir: {self.workdir}", flush=True)

        team = self.start_server()
        self.start_clients(team)
        ready = self.wait_sfu_ready()
        self.sfu_meta["readySnapshot"] = summarize_sfu_sample(ready, None)
        print(f"two --simulate clients connected, mic tracks flowing; starting fake engine + {self.seconds}s window", flush=True)

        self.start_fake_engine()
        self.t0 = time.monotonic()
        window_end = self.t0 + self.seconds
        interval = self.args.sample_interval
        self.take_sample("t0")
        next_sample = self.t0 + interval
        aborted = False
        while True:
            now = time.monotonic()
            if now >= window_end:
                break
            if not self.check_alive():
                aborted = True
                break
            problems = self.check_events_live()
            if problems:
                self.fail("live event check: " + "; ".join(problems))
                aborted = True
                break
            if now >= next_sample:
                self.take_sample("periodic")
                next_sample = self.t0 + ((int((now - self.t0) / interval) + 1) * interval)
            time.sleep(min(0.5, max(0.05, next_sample - time.monotonic())))
        self.sfu_meta["measuredSeconds"] = round(self.rel(), 3)
        self.sfu_meta["abortedEarly"] = aborted
        # Final sample at the end of the window so RTP growth spans the whole run.
        self.take_sample("final")

        # Snapshot events before leaving so the intentional leave is not a failure.
        evA = self.clientA.events_snapshot() if self.clientA else []
        evB = self.clientB.events_snapshot() if self.clientB else []
        infoA = classify_events(evA)
        infoB = classify_events(evB)
        self.sfu_meta["clientA"] = {k: infoA[k] for k in ("connection", "notices", "gotAudio", "controls", "offline", "errors", "bad", "counts", "connectedCount")}
        self.sfu_meta["clientB"] = {k: infoB[k] for k in ("connection", "notices", "gotAudio", "controls", "offline", "errors", "bad", "counts", "connectedCount")}

        # If the SFU part aborted on a failure, do not keep the independent fake
        # engine running for the rest of the window: preserve the first failure
        # evidence and terminate only our own fake-engine process.
        if aborted and self.fake_proc is not None and self.fake_proc.poll() is None:
            self.fail("fake-engine part terminated early because the SFU window aborted; first failure preserved above")
            self.kill_proc(self.fake_proc)

        # Stop clients explicitly, then server; only our own PIDs.
        for c in (self.clientA, self.clientB):
            if c is not None and c.p.poll() is None:
                try:
                    c.send("leave")
                except Exception:
                    pass
                try:
                    # Closing stdin ends SoundCore's command scanner so the
                    # process exits cleanly after the intentional leave instead
                    # of waiting for a forced kill.
                    c.p.stdin.close()
                except Exception:
                    pass
        for c in (self.clientA, self.clientB):
            if c is not None:
                try:
                    c.p.wait(timeout=6)
                except sp.TimeoutExpired:
                    self.kill_proc(c.p)
        if self.server is not None:
            self.terminate_proc(self.server, 5)
        if self.server_log is not None:
            try:
                self.server_log.close()
            except Exception:
                pass

        # Fake engine should finish on its own shortly after the window.
        self.wait_fake_engine(self.seconds + 180)
        self.fake_wall_seconds = round(self.fake_wall_seconds or 0, 3)

        self.ended_at = utc_now()
        self.evaluate_full(infoA, infoB)
        self.cleanup()

    def evaluate_full(self, infoA: dict, infoB: dict):
        secs = self.seconds
        self.check("sfu.window_completed", not self.sfu_meta.get("abortedEarly"),
                   f"measured={self.sfu_meta.get('measuredSeconds')}s requested={secs}s")
        self.check("sfu.two_clients_mic_tracks_ready", self.sfu_meta.get("readySnapshot", {}).get("slots") == ["mic", "mic"],
                   f"ready={self.sfu_meta.get('readySnapshot')}")
        self.check("fake_engine.part_duration", self.fake_wall_seconds is not None and self.fake_wall_seconds >= secs - 1.0,
                   f"fake-process wall={self.fake_wall_seconds}s requested={secs}s")
        if self.fake_exit != 0:
            self.fail(f"fake-engine process exit code {self.fake_exit}")
        self.validate_fake_telemetry("soak")

        # Client events.
        for name, info in (("clientA", infoA), ("clientB", infoB)):
            self.check(f"sfu.{name}.no_bad_events", not info["bad"], f"bad={info['bad']} connection={info['connection']}")
            self.check(f"sfu.{name}.connected_once", info["connectedCount"] == 1, f"connection={info['connection']}")
            self.check(f"sfu.{name}.got_mic_audio", any(g.get("kind") == "mic" for g in info["gotAudio"]), f"gotAudio={info['gotAudio']}")
            self.check(f"sfu.{name}.no_notices", not info["notices"], f"notices={info['notices']}")
            ctrl = info["controls"]
            first_true = next((i for i, c in enumerate(ctrl) if c.get("mic") is True), None)
            mic_stayed = first_true is not None and all(c.get("mic") is True for c in ctrl[first_true:])
            active_seen = any(c.get("mic") is True and c.get("active") is True for c in ctrl)
            self.check(f"sfu.{name}.mic_stayed_on", mic_stayed and active_seen, f"controls={ctrl[:6]}")

        # SFU stats validation.
        samples = self.stats_samples
        self.check("sfu.stats_samples_present", len(samples) >= 2, f"samples={len(samples)}")
        if samples:
            max_drops = 0
            max_out_dropped = 0
            max_out_lost = 0
            max_up_lost = 0
            max_goroutines = 0
            min_users = 99
            bad_shapes = []
            for s in samples:
                comp = summarize_sfu_sample(s, None)
                max_drops = max(max_drops, comp["queueDrops"] or 0)
                max_out_dropped = max(max_out_dropped, comp["outputDropped"])
                max_out_lost = max(max_out_lost, comp["outputTotalLost"])
                max_up_lost = max(max_up_lost, comp["upstreamPacketsLost"])
                max_goroutines = max(max_goroutines, s.get("goroutines") or 0)
                min_users = min(min_users, s.get("userCount") or 0)
                if comp["slots"] != ["mic", "mic"] or comp["sources"] != 2 or comp["outputs"] < 2:
                    bad_shapes.append({k: comp[k] for k in ("tSec", "slots", "sources", "outputs")})
            self.check("sfu.users_stable_2", min_users == 2, f"minUserCount={min_users}")
            self.check("sfu.sources_outputs_stable", not bad_shapes, f"badShapes={bad_shapes[:3]}")
            self.check("sfu.queue_drops_zero", max_drops == 0, f"maxQueueDrops={max_drops}")
            self.check("sfu.output_dropped_zero", max_out_dropped == 0, f"maxOutputDropped={max_out_dropped}")
            self.check("sfu.output_total_lost_zero", max_out_lost == 0, f"maxOutputTotalLost={max_out_lost}")
            self.check("sfu.upstream_packets_lost_zero", max_up_lost == 0, f"maxUpstreamPacketsLost={max_up_lost}")
            g0 = samples[0].get("goroutines") or 0
            self.check("sfu.goroutines_bounded", g0 > 0 and max_goroutines <= g0 + 25,
                       f"first={g0} last={samples[-1].get('goroutines')} max={max_goroutines}")

            def source_totals(s):
                return sum((src.get("packetsIn") or 0) for src in s["sources"]), sum((src.get("bytesIn") or 0) for src in s["sources"])

            def output_totals(s):
                p = sum((o.get("packetsSent") or 0) for src in s["sources"] for o in src["outputs"])
                b = sum((o.get("bytesSent") or 0) for src in s["sources"] for o in src["outputs"])
                return p, b

            pin0, bin0 = source_totals(samples[0])
            pin1, bin1 = source_totals(samples[-1])
            pout0, bout0 = output_totals(samples[0])
            pout1, bout1 = output_totals(samples[-1])
            min_pkts = int(secs * 40)
            self.check("sfu.rtp_in_growth", pin1 - pin0 >= min_pkts and bin1 > bin0,
                       f"packetsInDelta={pin1 - pin0} (min {min_pkts}) bytesInDelta={bin1 - bin0}")
            self.check("sfu.rtp_out_growth", pout1 - pout0 >= min_pkts and bout1 > bout0,
                       f"packetsSentDelta={pout1 - pout0} (min {min_pkts}) bytesSentDelta={bout1 - bout0}")
            # Monotonic non-decreasing packet counters (allow a stalled sample only if no loss).
            mono = True
            for name, getter in (("in", source_totals), ("out", output_totals)):
                prev = getter(samples[0])[0]
                for s in samples[1:]:
                    cur = getter(s)[0]
                    if cur < prev:
                        mono = False
                        break
                    prev = cur
            self.check("sfu.rtp_counters_monotonic", mono, "packetsIn/packetsSent never decrease")
            self.sfu_meta["summary"] = {
                "packetsInDelta": pin1 - pin0, "bytesInDelta": bin1 - bin0,
                "packetsSentDelta": pout1 - pout0, "bytesSentDelta": bout1 - bout0,
                "maxQueueDrops": max_drops, "maxOutputDropped": max_out_dropped,
                "maxOutputTotalLost": max_out_lost, "maxUpstreamPacketsLost": max_up_lost,
                "maxGoroutines": max_goroutines,
                "firstGoroutines": g0, "lastGoroutines": samples[-1].get("goroutines"),
            }

        # Process resource bounds.
        self.evaluate_resources()

    def evaluate_resources(self):
        per_proc: dict[str, dict] = {}
        for sample in self.process_samples:
            for name, p in sample["processes"].items():
                if name not in per_proc:
                    per_proc[name] = {"rss": [], "private": [], "handles": [], "cpu": [], "ts": [],
                                      "aliveSamples": 0, "samples": 0}
                d = per_proc[name]
                d["samples"] += 1
                d["ts"].append(sample["tSec"])
                if p.get("alive"):
                    d["aliveSamples"] += 1
                for key, dst in (("rssMB", "rss"), ("privateMB", "private"), ("handles", "handles"), ("cpuPercent", "cpu")):
                    if p.get(key) is not None:
                        d[dst].append(p[key])
        res = {}
        for name, d in per_proc.items():
            if not d["rss"]:
                self.check(f"resources.{name}.samples", False, "no process metric samples captured")
                continue
            rss_first, rss_last, rss_max = d["rss"][0], d["rss"][-1], max(d["rss"])
            h_first, h_last = (d["handles"][0], d["handles"][-1]) if d["handles"] else (None, None)
            # Ignore the first few seconds of process startup when measuring
            # growth: a freshly spawned Go/.NET process opens its DLL/runtime
            # handles in the first sample(s). Baseline is the first sample >= 5s.
            base_idx = 0
            for i, ts in enumerate(d["ts"]):
                if ts >= 5.0:
                    base_idx = i
                    break
            rss_base = d["rss"][min(base_idx, len(d["rss"]) - 1)]
            h_base = d["handles"][min(base_idx, len(d["handles"]) - 1)] if d["handles"] else None
            cpu_vals = d["cpu"]
            res[name] = {
                "samples": d["samples"], "aliveSamples": d["aliveSamples"],
                "baselineSampleTSec": d["ts"][base_idx],
                "rssMB": {"first": rss_first, "baseline": rss_base, "last": rss_last, "max": rss_max},
                "privateMB": {"first": d["private"][0] if d["private"] else None, "last": d["private"][-1] if d["private"] else None},
                "handles": {"first": h_first, "baseline": h_base, "last": h_last, "max": max(d["handles"]) if d["handles"] else None},
                "cpuPercent": {"avg": round(sum(cpu_vals) / len(cpu_vals), 2) if cpu_vals else None,
                               "max": max(cpu_vals) if cpu_vals else None},
            }
            self.check(f"resources.{name}.alive_all_samples", d["aliveSamples"] == d["samples"],
                       f"alive={d['aliveSamples']}/{d['samples']}")
            self.check(f"resources.{name}.rss_bounded", rss_max <= max(400.0, rss_base * 3.0) and rss_last <= rss_base + 250.0,
                       f"first={rss_first}MB baseline={rss_base}MB last={rss_last}MB max={rss_max}MB")
            if h_base is not None and h_last is not None:
                self.check(f"resources.{name}.handles_bounded", h_last <= h_base + 100 and max(d["handles"]) <= h_base + 150,
                           f"first={h_first} baseline={h_base} last={h_last} max={max(d['handles'])}")
        self.resources_summary = res

    # -- fake-only ---------------------------------------------------------

    def run_fake_only(self):
        self.workdir.mkdir(parents=True, exist_ok=True)
        self.logs.mkdir(parents=True, exist_ok=True)
        self.build_binaries()
        self.check_fake_binary()
        self.started_at = utc_now()
        print(f"fake-only run dir: {self.workdir}", flush=True)
        self.start_fake_engine()
        self.t0 = time.monotonic()
        interval = self.args.sample_interval
        self.take_sample("t0")
        next_sample = self.t0 + interval
        while True:
            now = time.monotonic()
            if now >= self.t0 + self.seconds:
                break
            if not self.check_alive():
                break
            if now >= next_sample:
                self.take_sample("periodic")
                next_sample = self.t0 + ((int((now - self.t0) / interval) + 1) * interval)
            time.sleep(min(0.5, max(0.05, next_sample - time.monotonic())))
        self.window_seconds = round(self.rel(), 3)
        self.wait_fake_engine(self.seconds + 180)
        self.fake_wall_seconds = round(self.fake_wall_seconds or 0, 3)
        self.ended_at = utc_now()
        self.check("fake_engine.window_completed", self.window_seconds >= self.seconds - 0.5,
                   f"window={self.window_seconds}s requested={self.seconds}s")
        self.check("fake_engine.part_duration", self.fake_wall_seconds is not None and self.fake_wall_seconds >= self.seconds - 1.0,
                   f"fake-process wall={self.fake_wall_seconds}s")
        if self.fake_exit != 0:
            self.fail(f"fake-engine process exit code {self.fake_exit}")
        self.validate_fake_telemetry("fake_only")
        self.evaluate_resources()
        self.cleanup(ports=False)

    # -- process control / cleanup ----------------------------------------

    @staticmethod
    def kill_proc(p: sp.Popen):
        try:
            sp.run(["taskkill", "/PID", str(p.pid), "/T", "/F"], stdout=sp.DEVNULL, stderr=sp.DEVNULL, timeout=8)
        except Exception:
            try:
                p.kill()
            except Exception:
                pass

    def terminate_proc(self, p: sp.Popen, timeout: float = 5.0):
        if p.poll() is not None:
            return
        try:
            p.terminate()
            p.wait(timeout=timeout)
        except Exception:
            self.kill_proc(p)

    def cleanup(self, ports: bool = True):
        info = {"tempRemoved": False, "portsStateAfter": None, "residualPids": [], "ownPidsExited": True}
        # Ensure no process we started is left (never touches unknown processes).
        for name, tr in self.trackers.items():
            p = tr.proc
            if p.poll() is None:
                self.kill_proc(p)
        for name, tr in self.trackers.items():
            try:
                tr.proc.wait(timeout=4)
            except Exception:
                pass
            if tr.proc.poll() is None:
                info["ownPidsExited"] = False
                info["residualPids"].append(name)
        if ports:
            try:
                time.sleep(0.3)
                info["portsStateAfter"] = ports_state(self.stats_port)
            except Exception as exc:
                info["portsStateAfter"] = {"error": str(exc)}
        # Remove bulky/private temp files (client copies, server state, team.json).
        try:
            if self.tmp.exists():
                shutil.rmtree(self.tmp, ignore_errors=False)
            info["tempRemoved"] = not self.tmp.exists()
        except Exception as exc:
            info["tempRemoved"] = False
            info["tempError"] = str(exc)
        self.cleanup_info = info
        if ports:
            st = info["portsStateAfter"] or {}
            self.check("cleanup.own_processes_exited", info["ownPidsExited"], f"residual={info['residualPids']}")
            self.check("cleanup.ports_free_after", all(v == "free" for v in st.values()), f"ports={st}")
            self.check("cleanup.temp_removed", info["tempRemoved"], f"tempRemoved={info['tempRemoved']}")

    # -- result ------------------------------------------------------------

    def fake_summary(self) -> dict:
        ft = self.fake_telemetry or {}
        faults = [{"name": f.get("name"), "ok": f.get("ok"), "startSec": f.get("startSec"),
                   "durationSec": f.get("durationSec"), "detail": f.get("detail", "")} for f in (ft.get("faults") or [])]
        bands = {}
        for b in ft.get("bandChecks") or []:
            s = bands.setdefault(b.get("state"), {"total": 0, "ok": 0, "skipped": 0})
            s["total"] += 1
            if b.get("skipped"):
                s["skipped"] += 1
            elif b.get("ok"):
                s["ok"] += 1
        notices: dict[str, int] = {}
        for n in ft.get("notices") or []:
            key = f"{n.get('source')}:{n.get('msg')}"
            notices[key] = notices.get(key, 0) + 1
        under = {}
        for u in ft.get("underruns") or []:
            under[u.get("kind")] = under.get(u.get("kind"), 0) + 1
        return {
            "ok": ft.get("ok"),
            "durationRequestedSeconds": ft.get("durationRequestedSeconds"),
            "durationMeasuredSeconds": ft.get("durationMeasuredSeconds"),
            "shortMode": ft.get("shortMode"),
            "failures": ft.get("failures") or [],
            "failedChecks": [c for c in (ft.get("checks") or []) if not c.get("ok")],
            "faults": faults,
            "bandChecks": bands,
            "notices": notices,
            "underrunEventKinds": under,
            "outputCounters": ft.get("outputCounters"),
            "inputCounters": ft.get("inputCounters"),
            "pipeline": ft.get("pipeline"),
            "sources": ft.get("sources"),
            "sink": ft.get("sink"),
            "bus": ft.get("bus"),
            "runtime": ft.get("runtime"),
            "finalOutput": (ft.get("final") or {}).get("output"),
            "finalInputs": (ft.get("final") or {}).get("inputs"),
        }

    def write_result(self):
        mode = "fake-only" if self.fake_only else "full"
        def scrub(text: str) -> str:
            """Remove host-local paths/user names from committed evidence."""
            out = str(text)
            for prefix, repl in (
                (str(self.workdir), "<run-dir>"),
                (str(NATIVE_APP), "<native-app>"),
                (str(NATIVE_APP.parent), "<workspace>"),
            ):
                out = out.replace(prefix, repl)
            user = os.environ.get("USERNAME") or ""
            if user:
                out = out.replace("\\Users\\" + user, "\\Users\\<user>")
                out = out.replace("Users/" + user, "Users/<user>")
            return out
        result = {
            "test": "NATIVE-SOAK-30M",
            "scope": "two real SoundCore.exe --simulate native clients on a local SFU (signaling/RTP/Opus, no mixer) "
                     "PLUS the real audioMix/outputEngine/inputEngine/record paths with fake device IO and synthetic "
                     "Opus-fed sources. NOT covered: real audio devices/listening, shared system-sound capture, real "
                     "network loss, real hotplug, AEC/AGC subjective quality.",
            "mode": mode,
            "ok": len(self.failures) == 0,
            "requestedSeconds": self.seconds,
            "startedAtUtc": self.started_at,
            "endedAtUtc": self.ended_at,
            "failures": [scrub(f) for f in self.failures],
            "firstFailure": ({"atUtc": self.first_failure.get("atUtc"), "message": scrub(self.first_failure.get("message", ""))}
                             if self.first_failure else None),
            "checks": [{"name": c["name"], "ok": c["ok"], "detail": scrub(c.get("detail", ""))} for c in self.checks],
            "package": {
                "version": read_version(self.package),
                "soundCoreSha256": sha256_file(self.package / "SoundCore.exe") if (self.package / "SoundCore.exe").is_file() else None,
                "serverSha256": sha256_file(self.server_bin) if (not self.fake_only and self.server_bin.is_file()) else None,
                "testBinarySha256": sha256_file(self.test_bin) if self.test_bin.is_file() else None,
                "soakTestSource": "app/audio_soak_test.go + app/audio_soak_fakes_test.go + app/audio_soak_faults_test.go",
            },
            "sfu": None if self.fake_only else {
                "enabled": True, "clients": 2, "simulate": True,
                "measuredSeconds": self.sfu_meta.get("measuredSeconds"),
                "abortedEarly": self.sfu_meta.get("abortedEarly"),
                "readySnapshot": self.sfu_meta.get("readySnapshot"),
                "summary": self.sfu_meta.get("summary"),
                "clientA": self.sfu_meta.get("clientA"),
                "clientB": self.sfu_meta.get("clientB"),
                "statsSamples": self.stats_samples,
            },
            "fakeEngine": {
                "enabled": True,
                "wallSeconds": self.fake_wall_seconds,
                "exitCode": self.fake_exit,
                "summary": self.fake_summary(),
            },
            "processSamples": self.process_samples,
            "resources": getattr(self, "resources_summary", {}),
            "cleanup": getattr(self, "cleanup_info", {}),
        }
        evidence_files = []
        if self.evidence_dir is not None:
            try:
                self.evidence_dir.mkdir(parents=True, exist_ok=True)
                if isinstance(self.fake_telemetry, dict):
                    dst = self.evidence_dir / ("fake-engine-telemetry.json" if not self.fake_only else "fake-engine-telemetry-short.json")
                    dst.write_text(json.dumps(self.fake_telemetry, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
                    evidence_files.append(dst.name)
                if self.out is None:
                    self.out = self.evidence_dir / ("native-soak-30m-summary.json" if not self.fake_only else "native-soak-fake-only-summary.json")
            except Exception as exc:
                self.fail(f"could not write evidence files: {exc}")
        if self.out is not None:
            self.out.parent.mkdir(parents=True, exist_ok=True)
            sanitized = dict(result)
            sanitized["evidenceFiles"] = evidence_files
            self.out.write_text(json.dumps(sanitized, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
            print(f"summary written: {self.out}", flush=True)
        if self.fake_only:
            print("RESULT " + json.dumps({"ok": result["ok"], "failures": result["failures"],
                                          "fakeOk": result["fakeEngine"]["summary"]["ok"],
                                          "wallSeconds": result["fakeEngine"]["wallSeconds"]}, ensure_ascii=False), flush=True)
        else:
            print("RESULT " + json.dumps({"ok": result["ok"], "failures": result["failures"],
                                          "sfuSummary": (result["sfu"] or {}).get("summary"),
                                          "fakeOk": result["fakeEngine"]["summary"]["ok"]}, ensure_ascii=False), flush=True)
        return result

    def execute(self) -> int:
        try:
            if self.fake_only:
                self.run_fake_only()
            else:
                self.run_full()
        except Exception as exc:
            self.fail(f"driver error: {exc}")
            try:
                self.cleanup(ports=not self.fake_only)
            except Exception:
                pass
            self.ended_at = self.ended_at or utc_now()
        result = self.write_result()
        return 0 if result["ok"] else 1


def main() -> int:
    ap = argparse.ArgumentParser(description="NATIVE-SOAK-30M driver (native --simulate local-SFU clients + fake-engine soak)")
    ap.add_argument("--seconds", type=int, default=1800, help="wall-clock soak duration (default 1800 = 30 min)")
    ap.add_argument("--sample-interval", type=float, default=10.0, help="process/SFU/sample interval in seconds (default 10)")
    ap.add_argument("--package-dir", type=pathlib.Path, default=DEFAULT_PACKAGE, help="rc.15 temporary package directory with SoundCore.exe/libopus.dll/LoopbackCapture.exe")
    ap.add_argument("--server", type=pathlib.Path, default=None, help="local SFU server binary (default: build to workdir/bin from native-app/app without soundnative)")
    ap.add_argument("--test-binary", type=pathlib.Path, default=None, help="prebuilt soak test binary (default: build with go test -c -tags soundnative)")
    ap.add_argument("--go", default=DEFAULT_GO, help="go.exe path used to build the local server and soak test binary")
    ap.add_argument("--workdir", type=pathlib.Path, default=None, help="raw run directory (logs kept, temp removed); default qa/sandbox/phase4-soak/runs/run-<ts>")
    ap.add_argument("--work-root", type=pathlib.Path, default=DEFAULT_WORK_ROOT, help="root for auto-created run directories")
    ap.add_argument("--stats-port", type=int, default=DEFAULT_STATS_PORT, help="loopback SFU /stats TCP port (default 18081)")
    ap.add_argument("--out", type=pathlib.Path, default=None, help="sanitized summary JSON path")
    ap.add_argument("--evidence-dir", type=pathlib.Path, default=None, help="directory to also receive sanitized fake-engine telemetry and default summary")
    ap.add_argument("--fake-only", action="store_true", help="run only the fake-engine part (no SFU, no port binding); for short validation")
    args = ap.parse_args()
    if args.seconds <= 0:
        ap.error("--seconds must be positive")
    if args.sample_interval < 1:
        ap.error("--sample-interval must be >= 1")
    return Run(args).execute()


if __name__ == "__main__":
    sys.exit(main())
