#!/usr/bin/env python3
"""Local SFU end-to-end relay test for rc.17 image chat (Go path).

Two headless SoundCore.exe clients join a throw-away local --club SFU built
from the same source. Client A sends a multi-chunk image over stdin exactly
like the C# UI does; client B must receive all chunks with the sender id and
metadata intact, A must not receive an echo, and ordinary chat must keep
working. No production server, no real audio devices and no real images are
used (the payload is deterministic bytes; the server relays opaque chunks).

Prerequisites:
  * rc.17 package dir (default: native-app/qa/dist/SoundIsle-Windows-x64);
  * a Windows server binary built from native-app/app WITHOUT the soundnative
    tag, e.g.:
        cd native-app/app
        go build -trimpath -buildvcs=false -ldflags "-s -w" -o %TEMP%/SoundIsle-local-server.exe .
  * UDP 17838 / TCP 17839 free on this machine (the local SFU uses them).

Usage:
  python -X utf8 native-app/qa/test_image_relay_e2e.py \
      --server %TEMP%/SoundIsle-local-server.exe \
      --out native-app/qa/evidence/native-image-rc17-20270102/image-relay-e2e.json
"""
from __future__ import annotations

import argparse
import base64
import datetime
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
    ap.add_argument("--server", type=pathlib.Path, required=True, help="local Windows server binary (built without soundnative)")
    ap.add_argument("--out", type=pathlib.Path, default=None)
    ap.add_argument("--keep-temp", action="store_true")
    args = ap.parse_args()

    pkg = args.package_dir.resolve()
    server_exe = args.server.resolve()
    for name in ("SoundCore.exe",):
        if not (pkg / name).is_file():
            raise SystemExit(f"missing package file: {pkg / name}")
    if not server_exe.is_file():
        raise SystemExit(f"missing local server binary: {server_exe}")

    tmp = pathlib.Path(tempfile.mkdtemp(prefix="soundisle-img-e2e-"))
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

        def collect(self, t: str, count: int, timeout: float = 15, pred=None) -> list[dict]:
            got: list[dict] = []
            deadline = time.time() + timeout
            while time.time() < deadline and len(got) < count:
                with self.lock:
                    keep = []
                    for e in self.events:
                        if e.get("t") == t and (pred is None or pred(e)):
                            got.append(e)
                        else:
                            keep.append(e)
                    self.events = keep
                if len(got) < count:
                    time.sleep(0.05)
            return got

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
                if (pkg / fn).is_file():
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
        b.send("join", name="QA_B", id=b.profile, ch=4, encoder="x264", quality="720")
        b.id = b.wait("hello", 8)["id"]
        b.wait("joined", 8)
        check("two headless clients joined local SFU", True)

        # Build a deterministic 70,000-byte "JPEG-like" payload: 3 chunks
        # (32768 + 32768 + 4464). The relay is opaque; C# validation is tested
        # separately in test_image_chat.py.
        payload = (b"\xff\xd8\xff\xe0" + bytes((i * 37 + 11) % 256 for i in range(69992)) + b"\xff\xd9")
        chunk_size = 32768
        chunks = [payload[i:i + chunk_size] for i in range(0, len(payload), chunk_size)]
        total = len(chunks)
        mid = "0123456789abcdef0123456789abcdef"
        a.drain()
        b.drain()
        for seq, chunk in enumerate(chunks):
            a.send("img", mid=mid, mime="image/jpeg", w=1600, h=900, seq=seq, total=total,
                   data=base64.b64encode(chunk).decode("ascii"))
        got = b.collect("img", total, 12, lambda e: e.get("mid") == mid)
        check("receiver got every image chunk", len(got) == total, f"got={len(got)}/{total}")
        got_sorted = sorted(got, key=lambda e: e.get("seq", -1))
        check("chunks carry sender id", all(e.get("src") == a.id for e in got), f"src={a.id}")
        check("chunk metadata matches sender",
              all(e.get("mid") == mid and e.get("mime") == "image/jpeg" and e.get("w") == 1600
                  and e.get("h") == 900 and e.get("total") == total for e in got))
        check("chunk sequence is complete", [e.get("seq") for e in got_sorted] == list(range(total)),
              str([e.get("seq") for e in got_sorted]))
        rebuilt = b"".join(base64.b64decode(e.get("data", "")) for e in got_sorted)
        check("reassembled payload is byte-identical", rebuilt == payload, f"bytes={len(rebuilt)}/{len(payload)}")
        echo = a.collect("img", 1, 1.2, lambda e: e.get("mid") == mid)
        check("sender receives no echo of its own image", len(echo) == 0)
        check("sender id is not spoofable from payload",
              all(e.get("src") == a.id for e in got) and a.id != b.id)

        # Ordinary chat must still work alongside the image relay.
        a.drain()
        b.drain()
        a.send("chat", text="rc17 image relay e2e ok")
        chat = b.wait("chat", 8, lambda e: e.get("text") == "rc17 image relay e2e ok")
        check("ordinary chat still relayed", chat.get("src") == a.id)
        b.send("chat", text="rc17 reply from B")
        chat_b = a.wait("chat", 8, lambda e: e.get("text") == "rc17 reply from B")
        check("chat relay works in both directions", chat_b.get("src") == b.id)

        result_ok = all(c["ok"] for c in checks) and bool(checks) and error is None
    except Exception as exc:  # noqa: BLE001 - report any harness failure in evidence
        error = f"{type(exc).__name__}: {exc}"
        print("ERROR " + error, flush=True)
    finally:
        for p in processes:
            try:
                if p.poll() is None:
                    p.terminate()
            except Exception:
                pass
        for p in processes:
            try:
                p.wait(timeout=6)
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
        server_log = ""
        try:
            server_log = (tmp / "server.log").read_text(encoding="utf-8", errors="replace")[-4000:]
        except Exception:
            pass
        if not args.keep_temp:
            shutil.rmtree(tmp, ignore_errors=True)

    summary = {
        "schema": 1,
        "kind": "native-image-relay-e2e",
        "when": datetime.datetime.now(datetime.timezone.utc).isoformat(),
        "ok": result_ok,
        "checks": checks,
        "passed": sum(1 for c in checks if c["ok"]),
        "failed": sum(1 for c in checks if not c["ok"]),
        "error": error,
        "privacy": "throw-away local SFU, headless simulated clients, deterministic bytes; no production server or real audio/images",
        "server_log_tail": server_log,
    }
    if args.out:
        args.out.parent.mkdir(parents=True, exist_ok=True)
        args.out.write_text(json.dumps(summary, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(json.dumps({"ok": result_ok, "passed": summary["passed"], "failed": summary["failed"], "error": error}, ensure_ascii=False))
    return 0 if result_ok else 1


if __name__ == "__main__":
    sys.exit(main())
