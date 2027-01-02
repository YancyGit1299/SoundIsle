#!/usr/bin/env python3
"""Compile and test native/UpdateClient.cs (pure + local HTTP checks).

No real network, SoundCore or visible window is used: a temporary HTTP server
on 127.0.0.1 exercises manifest fallback, HTTPS-only enforcement, asset
download fallback and SHA-256 rejection. Real update-channel hosts are checked
separately by the live harness in evidence/native-update-rc18-20270102/.

rc.18 adds helper-path checks. The compiled test exe doubles as a fake
`SoundCore.exe --fetch` helper (see FakeFetch in UpdateClientTests.cs) so the
Go-helper integration can be exercised without building the Go core:
  * SOUNDISLE_UPDATE_FETCHER points at the test exe for env-override checks,
    and a copy named SoundCore.exe next to it covers default discovery;
  * a helper failure on a manifest source is reported as
    "主源 fetch helper: ..." and the next source is tried;
  * a helper failure for an asset URL falls back to HttpWebRequest for that
    URL, after which the normal size/SHA checks still apply;
  * the fallback manifest source gets one retry (HTTP 503 then 200).

Usage (from native-app/):
    python -X utf8 qa/test_update_client.py [--out qa/evidence/.../update-client-tests.json]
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


class QuietHandler(http.server.BaseHTTPRequestHandler):
    """Loopback fixture server.

    Routes (all GET):
      */*/latest.json            -> manifest JSON (except the first /flaky/ hit -> 503)
      */*/payload.zip            -> good payload fixture
      */*/bad.zip                -> same length, wrong bytes (SHA-256 rejection)
      anything else              -> 404
    """

    def log_message(self, fmt, *args):
        return

    def _send(self, status: int, body: bytes, content_type: str) -> None:
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        path = self.path.split("?", 1)[0]
        srv = self.server
        flaky_hit = 0
        with srv.state_lock:
            srv.requests.append(path)
            if path.startswith("/flaky/"):
                srv.flaky_hits += 1
                flaky_hit = srv.flaky_hits
        if path.endswith("/latest.json"):
            if path.startswith("/flaky/") and flaky_hit == 1:
                self._send(503, b"try again", "text/plain")
                return
            self._send(200, srv.manifest_bytes, "application/json")
            return
        if path.endswith("/payload.zip"):
            self._send(200, srv.payload, "application/octet-stream")
            return
        if path.endswith("/bad.zip"):
            self._send(200, srv.bad_payload, "application/octet-stream")
            return
        self._send(404, b"not found", "text/plain")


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
        for key in (
            "SOUNDISLE_UPDATE_MANIFEST_URLS", "SOUNDISLE_UPDATE_ALLOW_LOOPBACK_HTTP",
            "SOUNDISLE_UPDATE_FETCHER", "SOUNDISLE_UPDATE_USE_FETCHER",
            "FAKE_HELPER_LOG", "FAKE_HELPER_FAIL",
        ):
            base_env.pop(key, None)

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
        pure_ok = pure.returncode == 0 and summary is not None and summary.get("failed") == 0 and summary.get("passed", 0) >= 33
        checks.append({"name": "pure unit checks", "ok": pure_ok, "detail": summary, "exit": pure.returncode})
        for line in pure.stdout.splitlines():
            if line.startswith("FAIL ") or line.startswith("HARNESS_EXCEPTION"):
                print(line)

        # Local fixture server (loopback only).
        payload = b"SoundIsle update payload fixture\n" * 64
        payload_sha = hashlib.sha256(payload).hexdigest()
        bad_payload = b"X" * len(payload)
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
                     "urls": []},
            "patches": [], "files": files,
        }
        server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), QuietHandler)
        port = server.server_address[1]
        manifest["full"]["urls"] = [f"http://127.0.0.1:{port}/payload.zip"]
        server.manifest_bytes = json.dumps(manifest).encode("utf-8")
        server.payload = payload
        server.bad_payload = bad_payload
        server.requests = []
        server.flaky_hits = 0
        server.state_lock = threading.Lock()
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()

        def url(path: str) -> str:
            return f"http://127.0.0.1:{port}{path}"

        good_manifest = url("/latest.json")
        dead_port = free_closed_port()
        bad_manifest = f"http://127.0.0.1:{dead_port}/latest.json"
        good_zip = url("/payload.zip")
        bad_zip = f"http://127.0.0.1:{dead_port}/payload.zip"
        tampered_zip = url("/bad.zip")
        flaky_manifest = url("/flaky/latest.json")
        helper_fail_manifest = url("/helper-fail/latest.json")
        helper_fail_zip = url("/helper-fail/payload.zip")

        def run_client(cli_args: list[str], env_extra: dict[str, str] | None = None):
            env = dict(base_env)
            if env_extra:
                env.update(env_extra)
            return subprocess.run([str(exe)] + cli_args, cwd=str(app), env=env, capture_output=True,
                                  text=True, encoding="utf-8", errors="replace", timeout=90)

        def add(name: str, ok: bool, r, extra: dict | None = None) -> None:
            item: dict = {"name": name, "ok": bool(ok), "exit": r.returncode if r is not None else None}
            if r is not None:
                item["stdout"] = r.stdout.strip()[:700]
                if r.stderr.strip():
                    item["stderr"] = r.stderr.strip()[:300]
            if extra:
                item.update(extra)
            checks.append(item)

        allow = {"SOUNDISLE_UPDATE_ALLOW_LOOPBACK_HTTP": "1"}

        # 1) primary manifest fails, fallback manifest succeeds
        r = run_client(["--check", "0.2.0-rc.16"], {**allow, "SOUNDISLE_UPDATE_MANIFEST_URLS": bad_manifest + ";" + good_manifest})
        ok = r.returncode == 0 and ("CHECK_OK 0.2.0-rc.17 " + good_manifest) in r.stdout
        add("manifest primary failure falls back", ok, r)

        # 2) plain HTTP rejected unless loopback test override is set
        r = run_client(["--check", "0.2.0-rc.16"], {"SOUNDISLE_UPDATE_MANIFEST_URLS": good_manifest})
        ok = r.returncode == 2 and "CHECK_ERR" in r.stdout
        add("plain HTTP rejected by default", ok, r)

        # 3) fallback asset URL after primary download failure
        dest = tmp / "downloaded.zip"
        r = run_client(["--download", bad_zip + ";" + good_zip, payload_sha, str(len(payload)), str(dest), str(len(payload))], allow)
        got_sha = hashlib.sha256(dest.read_bytes()).hexdigest() if dest.is_file() else ""
        ok = r.returncode == 0 and got_sha == payload_sha and "DOWNLOAD_OK" in r.stdout
        add("asset primary failure falls back to second URL", ok, r)

        # 4) hash mismatch rejected even when HTTP succeeds
        dest2 = tmp / "tampered.zip"
        r = run_client(["--download", tampered_zip, payload_sha, str(len(payload)), str(dest2), str(len(payload))], allow)
        ok = r.returncode == 3 and "DOWNLOAD_ERR" in r.stdout and "SHA-256" in r.stdout and not dest2.exists()
        add("tampered asset rejected by SHA-256", ok, r)

        # 5) manifest source fallback when only a dead primary exists also yields a clear error
        r = run_client(["--check", "0.2.0-rc.16"], {**allow, "SOUNDISLE_UPDATE_MANIFEST_URLS": bad_manifest})
        ok = r.returncode == 2 and "CHECK_ERR" in r.stdout
        add("all manifest sources failing reports error", ok, r)

        # ---- rc.18 fetch-helper checks (fake helper = compiled test exe) ----
        helper_log = tmp / "helper.log"

        def read_log() -> str:
            return helper_log.read_text(encoding="utf-8") if helper_log.is_file() else ""

        def reset_log() -> None:
            try:
                helper_log.unlink()
            except FileNotFoundError:
                pass

        helper_env = {**allow, "SOUNDISLE_UPDATE_FETCHER": str(exe), "FAKE_HELPER_LOG": str(helper_log)}

        # 6) manifest fetched through SOUNDISLE_UPDATE_FETCHER helper
        reset_log()
        r = run_client(["--check", "0.2.0-rc.16"], {**helper_env, "SOUNDISLE_UPDATE_MANIFEST_URLS": good_manifest})
        log = read_log()
        ok = (r.returncode == 0 and ("CHECK_OK 0.2.0-rc.17 " + good_manifest) in r.stdout
              and (good_manifest + "|exit=0") in log)
        add("manifest fetched through env fetch helper", ok, r, {"helperLog": log.strip()})

        # 7) helper failure on the primary manifest source moves on to the fallback
        reset_log()
        r = run_client(["--check", "0.2.0-rc.16"], {**helper_env, "SOUNDISLE_UPDATE_MANIFEST_URLS": helper_fail_manifest + ";" + good_manifest})
        log = read_log()
        ok = (r.returncode == 0 and ("CHECK_OK 0.2.0-rc.17 " + good_manifest) in r.stdout
              and (helper_fail_manifest + "|exit=3") in log and (good_manifest + "|exit=0") in log)
        add("manifest helper failure moves to next source", ok, r, {"helperLog": log.strip()})

        # 8) helper failure is wrapped as "主源 fetch helper: ..." in the error text
        reset_log()
        r = run_client(["--check", "0.2.0-rc.16"], {**helper_env, "SOUNDISLE_UPDATE_MANIFEST_URLS": helper_fail_manifest})
        log = read_log()
        ok = (r.returncode == 2 and "CHECK_ERR" in r.stdout and "主源 fetch helper" in r.stdout
              and "检查更新失败：主源" in r.stdout and "simulated helper failure" in r.stdout)
        add("manifest helper failure reported as 主源 fetch helper", ok, r, {"helperLog": log.strip()})

        # 9) a manifest helper failure is not retried via direct HttpWebRequest
        reset_log()
        r = run_client(["--check", "0.2.0-rc.16"], {**helper_env, "SOUNDISLE_UPDATE_MANIFEST_URLS": good_manifest, "FAKE_HELPER_FAIL": "1"})
        log = read_log()
        helper_calls = [line for line in log.splitlines() if line.strip()]
        ok = (r.returncode == 2 and "CHECK_ERR" in r.stdout and "主源 fetch helper" in r.stdout
              and len(helper_calls) == 1)
        add("manifest helper failure does not use direct fallback", ok, r, {"helperLog": log.strip(), "helperCalls": len(helper_calls)})

        # 10) asset download through helper, progress lines parsed into callback
        reset_log()
        dest = tmp / "helper-downloaded.zip"
        r = run_client(["--download", good_zip, payload_sha, str(len(payload)), str(dest), str(len(payload))], helper_env)
        log = read_log()
        got_sha = hashlib.sha256(dest.read_bytes()).hexdigest() if dest.is_file() else ""
        ok = (r.returncode == 0 and got_sha == payload_sha and "DOWNLOAD_OK" in r.stdout
              and "progressCalls=0" not in r.stdout and (good_zip + "|exit=0") in log)
        add("asset fetched through env fetch helper with progress", ok, r, {"helperLog": log.strip()})

        # 11) helper failure for an asset URL falls back to HttpWebRequest for that URL
        reset_log()
        dest = tmp / "helper-fallback.zip"
        r = run_client(["--download", helper_fail_zip, payload_sha, str(len(payload)), str(dest), str(len(payload))], helper_env)
        log = read_log()
        got_sha = hashlib.sha256(dest.read_bytes()).hexdigest() if dest.is_file() else ""
        ok = (r.returncode == 0 and got_sha == payload_sha and "DOWNLOAD_OK" in r.stdout
              and (helper_fail_zip + "|exit=3") in log)
        add("asset helper failure falls back to direct download", ok, r, {"helperLog": log.strip()})

        # 12) SOUNDISLE_UPDATE_USE_FETCHER=0 disables the helper
        reset_log()
        r = run_client(["--check", "0.2.0-rc.16"], {**helper_env, "SOUNDISLE_UPDATE_MANIFEST_URLS": good_manifest, "SOUNDISLE_UPDATE_USE_FETCHER": "0"})
        log = read_log()
        ok = (r.returncode == 0 and ("CHECK_OK 0.2.0-rc.17 " + good_manifest) in r.stdout and log == "")
        add("fetch helper disabled with SOUNDISLE_UPDATE_USE_FETCHER=0", ok, r, {"helperLog": log.strip()})

        # 13) plain HTTP is still rejected before the helper is invoked
        reset_log()
        r = run_client(["--check", "0.2.0-rc.16"], {"SOUNDISLE_UPDATE_FETCHER": str(exe), "SOUNDISLE_UPDATE_MANIFEST_URLS": good_manifest, "FAKE_HELPER_LOG": str(helper_log)})
        log = read_log()
        ok = r.returncode == 2 and "CHECK_ERR" in r.stdout and log == ""
        add("plain HTTP rejected before fetching helper", ok, r, {"helperLog": log.strip()})

        # 14) fallback manifest source is retried once after a transient HTTP 503
        #     (direct path: no SoundCore.exe next to the test exe yet)
        with server.state_lock:
            server.flaky_hits = 0
        r = run_client(["--check", "0.2.0-rc.16"], {**allow, "SOUNDISLE_UPDATE_MANIFEST_URLS": bad_manifest + ";" + flaky_manifest})
        with server.state_lock:
            flaky_hits = server.flaky_hits
        ok = (r.returncode == 0 and ("CHECK_OK 0.2.0-rc.17 " + flaky_manifest) in r.stdout
              and flaky_hits == 2 and "CHECK_ERR" not in r.stdout)
        add("fallback manifest retried once after HTTP 503 (direct)", ok, r, {"flakyHits": flaky_hits})

        # 15) the same retry applies when the fetch helper is present
        with server.state_lock:
            server.flaky_hits = 0
        reset_log()
        r = run_client(["--check", "0.2.0-rc.16"], {**helper_env, "SOUNDISLE_UPDATE_MANIFEST_URLS": bad_manifest + ";" + flaky_manifest})
        with server.state_lock:
            flaky_hits = server.flaky_hits
        log = read_log()
        ok = (r.returncode == 0 and ("CHECK_OK 0.2.0-rc.17 " + flaky_manifest) in r.stdout
              and flaky_hits == 2 and (flaky_manifest + "|exit=4") in log and (flaky_manifest + "|exit=0") in log)
        add("fallback manifest retried once after HTTP 503 (helper)", ok, r, {"flakyHits": flaky_hits, "helperLog": log.strip()})

        # 16) primary manifest source is not retried (fails over immediately)
        with server.state_lock:
            server.flaky_hits = 0
        r = run_client(["--check", "0.2.0-rc.16"], {**allow, "SOUNDISLE_UPDATE_MANIFEST_URLS": flaky_manifest})
        with server.state_lock:
            flaky_hits = server.flaky_hits
        ok = r.returncode == 2 and "CHECK_ERR" in r.stdout and flaky_hits == 1 and "503" in r.stdout and "主源" in r.stdout
        add("primary manifest not retried on failure", ok, r, {"flakyHits": flaky_hits})

        # 17) default discovery: SoundCore.exe next to the executable (done last:
        #     the copy below makes the fake helper the default for later runs)
        shutil.copy2(exe, tmp / "SoundCore.exe")
        reset_log()
        r = run_client(["--check", "0.2.0-rc.16"], {**allow, "SOUNDISLE_UPDATE_MANIFEST_URLS": good_manifest, "FAKE_HELPER_LOG": str(helper_log)})
        log = read_log()
        ok = (r.returncode == 0 and ("CHECK_OK 0.2.0-rc.17 " + good_manifest) in r.stdout
              and (good_manifest + "|exit=0") in log)
        add("default SoundCore.exe next to app is used", ok, r, {"helperLog": log.strip()})

        server.shutdown()
        server.server_close()
        server = None
        passed = sum(1 for c in checks if c["ok"])
        failed = len(checks) - passed
        for c in checks:
            print(("PASS " if c["ok"] else "FAIL ") + c["name"] + ("" if c["ok"] else " :: " + str(c)[:700]))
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
