#!/usr/bin/env python3
"""Compile and test native/UpdateClient.cs (pure + local HTTP checks).

No real network, SoundCore or visible window is used: a temporary HTTP server
on 127.0.0.1 exercises manifest fallback, HTTPS-only enforcement, asset
download fallback and SHA-256 rejection. Real update-channel hosts are checked
separately after release.

Usage (from native-app/):
    python -X utf8 qa/test_update_client.py [--out qa/evidence/.../update-client.json]
"""
from __future__ import annotations

import argparse
import hashlib
import http.server
import json
import os
import pathlib
import shutil
import socket
import subprocess
import sys
import tempfile
import threading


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


def free_closed_port() -> int:
    s = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    s.bind(("127.0.0.1", 0))
    port = s.getsockname()[1]
    s.close()
    return port


class QuietHandler(http.server.SimpleHTTPRequestHandler):
    def log_message(self, fmt, *args):
        return


def main() -> int:
    here = pathlib.Path(__file__).resolve().parent
    app = here.parent
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", type=pathlib.Path, default=None)
    args = ap.parse_args()

    csc = find_csc()
    sources = [app / "native" / "UpdateClient.cs", here / "UpdateClientTests.cs"]
    for src in sources:
        if not src.is_file():
            raise SystemExit(f"missing source: {src}")
    tmp = pathlib.Path(tempfile.mkdtemp(prefix="soundisle-update-client-"))
    checks: list[dict] = []
    server = None
    try:
        exe = tmp / "UpdateClientTests.exe"
        cmd = [
            str(csc), "/nologo", "/target:exe", "/platform:x64", "/optimize+",
            "/codepage:65001", "/r:System.Web.Extensions.dll", f"/out:{exe}",
        ] + [str(s) for s in sources]
        comp = subprocess.run(cmd, cwd=str(app), capture_output=True, text=True,
                              encoding="utf-8", errors="replace", timeout=60)
        if comp.returncode != 0 or not exe.is_file():
            print(comp.stdout)
            print(comp.stderr, file=sys.stderr)
            raise SystemExit("csc failed")

        base_env = dict(os.environ)
        base_env.pop("SOUNDISLE_UPDATE_MANIFEST_URLS", None)
        base_env.pop("SOUNDISLE_UPDATE_ALLOW_LOOPBACK_HTTP", None)
        pure = subprocess.run([str(exe)], cwd=str(app), env=base_env, capture_output=True,
                              text=True, encoding="utf-8", errors="replace", timeout=60)
        summary = None
        for line in reversed(pure.stdout.splitlines()):
            line = line.strip()
            if line.startswith("{") and line.endswith("}"):
                try:
                    summary = json.loads(line)
                except ValueError:
                    pass
                if summary is not None:
                    break
        pure_ok = pure.returncode == 0 and summary is not None and summary.get("failed") == 0 and summary.get("passed", 0) >= 28
        checks.append({"name": "pure unit checks", "ok": pure_ok, "detail": summary, "exit": pure.returncode})
        for line in pure.stdout.splitlines():
            if line.startswith("FAIL ") or line.startswith("HARNESS_EXCEPTION"):
                print(line)

        # Local fixture server (loopback only).
        serve_dir = tmp / "www"
        serve_dir.mkdir()
        payload = b"SoundIsle update payload fixture\n" * 64
        payload_sha = hashlib.sha256(payload).hexdigest()
        (serve_dir / "payload.zip").write_bytes(payload)
        (serve_dir / "bad.zip").write_bytes(b"X" * len(payload))

        files = {
            name: {"bytes": 1, "sha256": "a" * 64}
            for name in (
                "SoundIsle.exe", "SoundCore.exe", "LoopbackCapture.exe", "ffmpeg.exe",
                "libopus.dll", "VERSION", "SHA256SUMS", "Update-SoundIsle.ps1",
            )
        }
        manifest = {
            "schema": 1, "product": "SoundIsle", "channel": "native-win-x64",
            "version": "0.2.0-rc.17", "publishedAt": "2027-01-02T00:00:00Z",
            "notes": "fixture update", "minUpdaterVersion": "0.2.0-rc.16",
            "full": {"file": "payload.zip", "bytes": len(payload), "sha256": payload_sha,
                     "urls": ["http://127.0.0.1:__PORT__/payload.zip"]},
            "patches": [], "files": files,
        }
        # Write manifest after the server port is known.
        handler = lambda *a, **kw: QuietHandler(*a, directory=str(serve_dir), **kw)
        server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), handler)
        port = server.server_address[1]
        manifest["full"]["urls"] = [f"http://127.0.0.1:{port}/payload.zip"]
        (serve_dir / "latest.json").write_text(json.dumps(manifest), encoding="utf-8")
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        good_manifest = f"http://127.0.0.1:{port}/latest.json"
        dead_port = free_closed_port()
        bad_manifest = f"http://127.0.0.1:{dead_port}/latest.json"
        good_zip = f"http://127.0.0.1:{port}/payload.zip"
        bad_zip = f"http://127.0.0.1:{dead_port}/payload.zip"
        tampered_zip = f"http://127.0.0.1:{port}/bad.zip"

        def run_client(args: list[str], env_extra: dict[str, str] | None = None):
            env = dict(base_env)
            if env_extra:
                env.update(env_extra)
            return subprocess.run([str(exe)] + args, cwd=str(app), env=env, capture_output=True,
                                  text=True, encoding="utf-8", errors="replace", timeout=60)

        allow = {"SOUNDISLE_UPDATE_ALLOW_LOOPBACK_HTTP": "1"}
        # 1) primary manifest fails, fallback manifest succeeds
        r = run_client(["--check", "0.2.0-rc.16"], {**allow, "SOUNDISLE_UPDATE_MANIFEST_URLS": bad_manifest + ";" + good_manifest})
        ok = r.returncode == 0 and ("CHECK_OK 0.2.0-rc.17 " + good_manifest) in r.stdout
        checks.append({"name": "manifest primary failure falls back", "ok": ok, "exit": r.returncode, "stdout": r.stdout.strip()[:300]})
        # 2) plain HTTP rejected unless loopback test override is set
        r = run_client(["--check", "0.2.0-rc.16"], {"SOUNDISLE_UPDATE_MANIFEST_URLS": good_manifest})
        ok = r.returncode == 2 and "CHECK_ERR" in r.stdout
        checks.append({"name": "plain HTTP rejected by default", "ok": ok, "exit": r.returncode, "stdout": r.stdout.strip()[:300]})
        # 3) fallback asset URL after primary download failure
        dest = tmp / "downloaded.zip"
        r = run_client(["--download", bad_zip + ";" + good_zip, payload_sha, str(len(payload)), str(dest), str(len(payload))], allow)
        got_sha = hashlib.sha256(dest.read_bytes()).hexdigest() if dest.is_file() else ""
        ok = r.returncode == 0 and got_sha == payload_sha and "DOWNLOAD_OK" in r.stdout
        checks.append({"name": "asset primary failure falls back to second URL", "ok": ok, "exit": r.returncode, "stdout": r.stdout.strip()[:300]})
        # 4) hash mismatch rejected even when HTTP succeeds
        dest2 = tmp / "tampered.zip"
        r = run_client(["--download", tampered_zip, payload_sha, str(len(payload)), str(dest2), str(len(payload))], allow)
        ok = r.returncode == 3 and "DOWNLOAD_ERR" in r.stdout and "SHA-256" in r.stdout and not dest2.exists()
        checks.append({"name": "tampered asset rejected by SHA-256", "ok": ok, "exit": r.returncode, "stdout": r.stdout.strip()[:300]})
        # 5) manifest source fallback when only a dead primary exists also yields a clear error
        r = run_client(["--check", "0.2.0-rc.16"], {**allow, "SOUNDSILE_UPDATE_MANIFEST_URLS": bad_manifest})
        ok = r.returncode == 2 and "CHECK_ERR" in r.stdout
        checks.append({"name": "all manifest sources failing reports error", "ok": ok, "exit": r.returncode, "stdout": r.stdout.strip()[:300]})

        server.shutdown()
        server.server_close()
        server = None
        passed = sum(1 for c in checks if c["ok"])
        failed = len(checks) - passed
        for c in checks:
            print(("PASS " if c["ok"] else "FAIL ") + c["name"] + ("" if c["ok"] else " :: " + str(c)[:400]))
        print(json.dumps({"passed": passed, "failed": failed, "checks": checks}, ensure_ascii=False))
        if args.out:
            args.out.parent.mkdir(parents=True, exist_ok=True)
            args.out.write_text(json.dumps({"kind": "soundisle.update-client-tests", "passed": passed, "failed": failed, "checks": checks}, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        return 0 if failed == 0 else 1
    finally:
        if server is not None:
            try:
                server.shutdown()
                server.server_close()
            except Exception:
                pass
        shutil.rmtree(tmp, ignore_errors=True)


if __name__ == "__main__":
    raise SystemExit(main())
