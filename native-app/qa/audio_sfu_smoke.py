#!/usr/bin/env python3
"""Local SFU end-to-end smoke test for native incoming voice and system sound.

What it verifies (no browser, no production server, no audible test tone):
  * two headless SoundCore clients join a throw-away local SFU room;
  * client A enables its simulated microphone and B receives/decodes its
    published ``mic`` track (the same audioIn jitter path used for teammate
    voice), reporting ``gotAudio{kind: "mic"}``;
  * client A shares a simulated screen with ``sound=true``;
  * client B watches A, A's LoopbackCapture helper starts and reports
    ``controls.sound=true``;
  * B receives and decodes audio frames on A's published ``sound`` track,
    reporting ``gotAudio{kind: "sound"}``.

Privacy: the microphone path is synthetic and private. The system-sound path
uses the same process-exclude loopback as the app: LoopbackCapture excludes
SoundCore and therefore captures audio from OTHER applications on this machine
(including an active call). It is NOT a private/silent capture. Use --mic-only
whenever another call or private audio may be active; run the full mode only in
a quiet window, ideally with a dedicated test tone/process. Silent 20 ms frames
may be produced when nothing else is playing; those frames are still enough to
prove the helper -> Go -> Opus -> sound track -> SFU -> viewer path. Real
echo-exclusion during a two-account call is a separate manual acceptance test.

Prerequisites:
  * native-app/qa/dist/SoundIsle-Windows-x64 (or pass --package-dir);
  * a local server binary built from the same source without the soundnative tag:
        cd native-app/app
        go build -trimpath -o %TEMP%/SoundIsle-local-server.exe .
  * ports 17838/UDP and 17839/TCP available on this machine.

Usage:
  python -X utf8 native-app/qa/audio_sfu_smoke.py \
      --server %TEMP%/SoundIsle-local-server.exe \
      --out native-app/qa/evidence/audio-sfu-smoke/result.json

The script writes local-only test credentials into a temporary directory and
removes the directory and all child processes on exit. It never prints tokens.
"""
from __future__ import annotations

import argparse
import json
import os
import pathlib
import shutil
import subprocess as sp
import sys
import tempfile
import threading
import time


def main() -> int:
    here = pathlib.Path(__file__).resolve().parent
    ap = argparse.ArgumentParser()
    ap.add_argument("--package-dir", type=pathlib.Path, default=here / "dist" / "SoundIsle-Windows-x64")
    ap.add_argument("--server", type=pathlib.Path, required=True, help="local SoundIsle server binary (built without soundnative)")
    ap.add_argument("--out", type=pathlib.Path, default=None)
    ap.add_argument("--mic-only", action="store_true", help="skip screen/system-sound capture (privacy-safe when a call is active); verify only the simulated microphone path")
    args = ap.parse_args()

    pkg = args.package_dir.resolve()
    server_exe = args.server.resolve()
    for name in ("SoundCore.exe", "LoopbackCapture.exe", "ffmpeg.exe", "ffplay.exe", "libopus.dll"):
        if not (pkg / name).is_file():
            raise SystemExit(f"missing package file: {pkg / name}")
    if not server_exe.is_file():
        raise SystemExit(f"missing local server binary: {server_exe}")
    if not args.mic_only:
        print(
            "WARNING: full system-sound mode uses process-exclude loopback and can capture "
            "other applications' audio (including active calls). Use --mic-only while a "
            "call or private audio is active.",
            flush=True,
        )

    tmp = pathlib.Path(tempfile.mkdtemp(prefix="soundisle-audio-sfu-"))
    processes: list[sp.Popen] = []
    logs: list[str] = []
    checks: list[dict] = []
    error: str | None = None
    logfile = None
    result_ok = False

    def check(name: str, ok: bool, detail: str = "") -> None:
        checks.append({"name": name, "ok": bool(ok), "detail": str(detail)})
        print(("PASS " if ok else "FAIL ") + name + (f" {detail}" if detail else ""), flush=True)

    class Client:
        def __init__(self, name: str, directory: pathlib.Path):
            self.name = name
            self.events: list[dict] = []
            self.lock = threading.Lock()
            self.id = ""
            env = dict(os.environ)
            (directory / "localappdata").mkdir(exist_ok=True)
            env["LOCALAPPDATA"] = str(directory / "localappdata")
            self.p = sp.Popen(
                [str(directory / "SoundCore.exe"), "--simulate"],
                cwd=str(directory), stdin=sp.PIPE, stdout=sp.PIPE, stderr=sp.PIPE,
                text=True, encoding="utf-8", errors="replace", env=env,
                creationflags=sp.CREATE_NO_WINDOW,
            )
            processes.append(self.p)
            threading.Thread(target=self._read, daemon=True).start()
            threading.Thread(target=self._err, daemon=True).start()
            self.send("list")
            self.profile = self.wait("servers", 8)["current"]

        def _read(self) -> None:
            for line in self.p.stdout:
                try:
                    e = json.loads(line)
                except Exception:
                    continue
                with self.lock:
                    self.events.append(e)

        def _err(self) -> None:
            for line in self.p.stderr:
                logs.append(self.name + ": " + line.rstrip())

        def send(self, t: str, **kw) -> None:
            self.p.stdin.write(json.dumps({"t": t, **kw}) + "\n")
            self.p.stdin.flush()

        def drain(self) -> None:
            with self.lock:
                self.events.clear()

        def wait(self, t: str, timeout: float = 15, pred=None) -> dict:
            deadline = time.time() + timeout
            while time.time() < deadline:
                with self.lock:
                    for i, e in enumerate(self.events):
                        if e.get("t") == t and (pred is None or pred(e)):
                            self.events.pop(i)
                            return e
                if self.p.poll() is not None:
                    break
                time.sleep(0.05)
            raise RuntimeError(f"{self.name} expected event {t!r}")

    try:
        state = tmp / "server-state"
        state.mkdir()
        senv = dict(os.environ, VOICE_IP="127.0.0.1", STATE_DIRECTORY=str(state))
        senv.pop("VOICE_STATS_ADDR", None)
        logfile = open(tmp / "server.log", "w", encoding="utf-8")
        server = sp.Popen(
            [str(server_exe), "--club"], cwd=str(tmp), env=senv,
            stdout=logfile, stderr=sp.STDOUT, creationflags=sp.CREATE_NO_WINDOW,
        )
        processes.append(server)
        team = None
        for _ in range(160):
            time.sleep(0.05)
            try:
                team = (state / "team.json").read_bytes()
                json.loads(team)
                break
            except Exception:
                team = None
            if server.poll() is not None:
                break
        if not team:
            raise RuntimeError(f"local server did not produce team.json (exit {server.poll()})")

        def make_client_dir(name: str) -> pathlib.Path:
            d = tmp / name
            d.mkdir()
            for fn in ("SoundCore.exe", "LoopbackCapture.exe", "ffmpeg.exe", "ffplay.exe", "libopus.dll"):
                shutil.copy2(pkg / fn, d / fn)
            (d / "SoundIsle.team").write_bytes(team)
            return d

        a = Client("QA_A", make_client_dir("A"))
        b = Client("QA_B", make_client_dir("B"))
        time.sleep(0.3)
        a.drain()
        b.drain()
        a.send("join", name="QA_A", id=a.profile, ch=4, encoder="x264", quality="720")
        a.id = a.wait("hello", 8)["id"]
        a.wait("joined", 8)
        a.wait("connection", 12, lambda e: e.get("status") == "connected")
        b.send("join", name="QA_B", id=b.profile, ch=4, encoder="x264", quality="720")
        b.id = b.wait("hello", 8)["id"]
        b.wait("joined", 8)
        b.wait("connection", 12, lambda e: e.get("status") == "connected")
        check("two headless clients joined local SFU", True)

        a.drain()
        b.drain()
        a.send("mic")
        mic = a.wait("controls", 6, lambda e: e.get("mic") is True)
        got_mic = b.wait("gotAudio", 12, lambda e: e.get("kind") == "mic")
        check("source enabled simulated microphone", mic.get("mic") is True)
        check("viewer decoded audio frames from the mic track", True, got_mic)

        if args.mic_only:
            check("mic-only mode: system-sound capture/helper intentionally skipped", True)
        else:
            a.drain()
            b.drain()
            a.send("share", quality="720", source="screen", sound=True)
            cap = a.wait("controls", 6, lambda e: e.get("screen") is True)
            check("source started sharing with system sound requested", cap.get("screen") is True)
            b.send("watch", id=a.id)
            a.wait("encoder", 10)
            snd = a.wait("controls", 12, lambda e: e.get("sound") is True)
            check("LoopbackCapture helper became active on source", snd.get("sound") is True)
            got = b.wait("gotAudio", 16, lambda e: e.get("kind") == "sound")
            check("viewer decoded audio frames from the sound track", True, got)
            time.sleep(0.6)
            with a.lock:
                later_controls = [e for e in a.events if e.get("t") == "controls"]
            check("source sound stayed active", not any(e.get("sound") is False for e in later_controls))
        result_ok = all(c["ok"] for c in checks) and bool(checks) and error is None
    except Exception as exc:
        error = str(exc)
        print("ERROR:", exc, flush=True)
    finally:
        for p in reversed(processes):
            if p.poll() is not None:
                continue
            try:
                sp.run(["taskkill", "/PID", str(p.pid), "/T", "/F"], stdout=sp.DEVNULL, stderr=sp.DEVNULL, timeout=8)
            except Exception:
                try:
                    p.kill()
                except Exception:
                    pass
        if logfile is not None:
            try:
                logfile.close()
            except Exception:
                pass
        if logs:
            print("--- client stderr tail ---")
            print("\n".join(logs[-10:]))
        result = {"ok": result_ok, "checks": checks}
        if error:
            result["error"] = error
        print("RESULT " + json.dumps(result, ensure_ascii=False))
        if args.out:
            args.out.parent.mkdir(parents=True, exist_ok=True)
            args.out.write_text(json.dumps(result, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        try:
            shutil.rmtree(tmp)
        except Exception as exc:
            print("cleanup warning:", exc, flush=True)
    return 0 if result_ok else 1


if __name__ == "__main__":
    sys.exit(main())
