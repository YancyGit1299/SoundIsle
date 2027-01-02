#!/usr/bin/env python3
"""rc.18 live verification: Go fetch helper + UpdateClient against the real primary host.

What it does (all build/download artifacts live in one temporary directory and
are deleted afterwards; nothing is installed or replaced):

  1. Build SoundCore.exe with `-tags soundnative` (offline env, as in
     native/build_native.py) into the temp dir.
  2. Run `SoundCore.exe --fetch https://wwryuyin.online/updates/native/latest.json`
     and check exit 0, byte count and SHA-256 (rc.18 final manifest).
  3. Compile UpdateClient.cs + UpdateClientTests.cs with csc into the SAME temp
     dir (so SoundCore.exe is discovered as the default fetch helper).
  4. Run the harness `--live 0.2.0-rc.16` with
     SOUNDISLE_UPDATE_MANIFEST_URLS=https://wwryuyin.online/updates/native/latest.json
     only: CheckForUpdate must report Version 0.2.0-rc.18 and SourceUrl equal to
     the primary URL, SelectAsset must pick the patch, DownloadVerified must
     download 5,920,303 bytes with the expected SHA-256 (independent hash in
     this script as well).
  5. Run `--live 0.2.0-rc.18` with the same primary-only env: CheckForUpdate
     succeeds (manifest rc.18) and no update is selected.
  6. Run `--check 0.2.0-rc.17` with the default URL list (no override).
  7. Diagnostic negative control: repeat the primary-only check with
     SOUNDISLE_UPDATE_USE_FETCHER=0 so HttpWebRequest/Schannel is used directly.

Raw command stdout/stderr and measurements are written to live-verify-rc18.json and
live-verify-rc18.txt next to this script. Nothing from the temp dir is kept.

Usage (from anywhere):
    python -X utf8 native-app/qa/evidence/native-update-rc18-20270102/live_verify_final.py
"""
from __future__ import annotations

import argparse
import hashlib
import json
import os
import pathlib
import shutil
import subprocess
import sys
import tempfile
import time
from datetime import datetime, timezone

PRIMARY = "https://wwryuyin.online/updates/native/latest.json"
EXPECT_MANIFEST_BYTES = 7867
EXPECT_MANIFEST_SHA = "8d59a1152d7cfbdbeab685c35cd3c3a96febc30e655062510cb0257cd2321d68"
EXPECT_VERSION = "0.2.0-rc.18"
EXPECT_PATCH_BYTES = 5920303
EXPECT_PATCH_SHA = "658603d0f269296101ecee7587df5ce96d58474f1b829c13e331558e7fe7a78b"
CURRENT_OLD = "0.2.0-rc.17"
CURRENT_NEW = "0.2.0-rc.18"


def find_go() -> pathlib.Path:
    candidates = []
    if os.environ.get("SOUNDISLE_GO"):
        candidates.append(pathlib.Path(os.environ["SOUNDISLE_GO"]))
    found = shutil.which("go")
    if found:
        candidates.append(pathlib.Path(found))
    candidates += [
        pathlib.Path(r"C:\Users\Administrator\Documents\Codex\2026-12-27\new-chat-3\work\go\bin\go.exe"),
        pathlib.Path(r"C:\Program Files\Go\bin\go.exe"),
        pathlib.Path(r"C:\Program Files (x86)\Go\bin\go.exe"),
    ]
    for c in candidates:
        if c.is_file():
            return c
    raise SystemExit("Go toolchain not found; set SOUNDISLE_GO")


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


def sha256_file(path: pathlib.Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def clean_env() -> dict[str, str]:
    env = dict(os.environ)
    for key in (
        "SOUNDISLE_UPDATE_MANIFEST_URLS", "SOUNDISLE_UPDATE_ALLOW_LOOPBACK_HTTP",
        "SOUNDISLE_UPDATE_FETCHER", "SOUNDISLE_UPDATE_USE_FETCHER",
        "FAKE_HELPER_LOG", "FAKE_HELPER_FAIL",
    ):
        env.pop(key, None)
    return env


def run_cmd(cmd: list[str], cwd: pathlib.Path, env: dict[str, str], timeout: int) -> dict:
    started = time.time()
    try:
        proc = subprocess.run(cmd, cwd=str(cwd), env=env, capture_output=True, text=True,
                              encoding="utf-8", errors="replace", timeout=timeout)
        return {
            "exit": proc.returncode,
            "stdout": proc.stdout,
            "stderr": proc.stderr,
            "seconds": round(time.time() - started, 2),
            "timedOut": False,
        }
    except subprocess.TimeoutExpired as exc:
        out = exc.stdout.decode("utf-8", "replace") if isinstance(exc.stdout, bytes) else (exc.stdout or "")
        err = exc.stderr.decode("utf-8", "replace") if isinstance(exc.stderr, bytes) else (exc.stderr or "")
        return {
            "exit": None,
            "stdout": out,
            "stderr": err,
            "seconds": round(time.time() - started, 2),
            "timedOut": True,
            "error": f"timed out after {timeout}s",
        }


def parse_kv(line: str) -> dict[str, str]:
    out: dict[str, str] = {}
    for token in line.split()[1:]:
        if "=" in token:
            k, v = token.split("=", 1)
            out[k] = v
    return out


def parse_lines(stdout: str) -> dict[str, str]:
    lines = [line.strip() for line in stdout.splitlines() if line.strip()]
    out: dict[str, str] = {}
    for line in lines:
        prefix = line.split(" ", 1)[0]
        if prefix in ("CHECK_OK", "CHECK_ERR", "ASSET", "PROGRESS", "DOWNLOAD_OK", "DOWNLOAD_MATCH", "UP_TO_DATE", "LIVE_ERR", "DOWNLOAD_ERR"):
            out[prefix] = line
    return out


def step_record(name: str, cmd: list[str], cwd: pathlib.Path, env_overrides: dict[str, str],
                result: dict, ok: bool, extra: dict | None = None) -> dict:
    rec = {
        "name": name,
        "cmd": cmd,
        "cwd": str(cwd),
        "envOverrides": env_overrides,
        "exit": result.get("exit"),
        "seconds": result.get("seconds"),
        "timedOut": result.get("timedOut", False),
        "stdout": result.get("stdout", ""),
        "stderr": result.get("stderr", ""),
        "ok": bool(ok),
    }
    if result.get("error"):
        rec["error"] = result["error"]
    if extra:
        rec.update(extra)
    return rec


def format_raw(steps: list[dict], diagnostics: dict) -> str:
    out = ["# SoundIsle rc.18 update fetch helper - live verification raw log", ""]
    for s in steps:
        out.append("=" * 78)
        out.append(f"STEP: {s['name']}")
        out.append(f"OK: {s['ok']}")
        out.append(f"CWD: {s['cwd']}")
        if s.get("envOverrides"):
            out.append("ENV: " + json.dumps(s["envOverrides"], ensure_ascii=False))
        out.append("CMD: " + subprocess.list2cmdline(s["cmd"]))
        out.append(f"EXIT: {s['exit']}   SECONDS: {s['seconds']}   TIMED_OUT: {s['timedOut']}")
        for key, value in s.items():
            if key in ("name", "ok", "cwd", "cmd", "envOverrides", "exit", "seconds", "timedOut", "stdout", "stderr"):
                continue
            out.append(f"{key}: {json.dumps(value, ensure_ascii=False)}")
        out.append("--- stdout ---")
        out.append(s["stdout"].rstrip())
        out.append("--- stderr ---")
        out.append(s["stderr"].rstrip())
        out.append("")
    out.append("=" * 78)
    out.append("DIAGNOSTICS: " + json.dumps(diagnostics, ensure_ascii=False, indent=2))
    out.append("")
    return "\n".join(out)


def main() -> int:
    here = pathlib.Path(__file__).resolve().parent
    app = here.parents[2] / "app"  # native-app/app
    native = here.parents[2] / "native"
    qa = here.parents[2] / "qa"
    ap = argparse.ArgumentParser()
    ap.add_argument("--out-dir", type=pathlib.Path, default=here)
    args = ap.parse_args()

    go = find_go()
    csc = find_csc()
    tmp = pathlib.Path(tempfile.mkdtemp(prefix="soundisle-update-live-"))
    started_at = datetime.now(timezone.utc).isoformat()
    steps: list[dict] = []
    diagnostics: dict = {}
    cleanup: dict = {"tempDir": str(tmp), "removed": False}
    try:
        version_run = run_cmd([str(go), "version"], app, clean_env(), 60)
        go_env = clean_env()
        go_env.update({
            "GOOS": "windows", "GOARCH": "amd64", "CGO_ENABLED": "0", "GOWORK": "off",
            "GOPROXY": "off", "GOFLAGS": "", "GOTOOLCHAIN": "local",
        })
        go_env["PATH"] = str(go.parent) + os.pathsep + go_env.get("PATH", "")
        diagnostics["goPath"] = str(go)
        diagnostics["goVersion"] = version_run["stdout"].strip()
        diagnostics["csc"] = str(csc)
        diagnostics["startedAt"] = started_at
        diagnostics["primaryUrl"] = PRIMARY

        # 1) Build SoundCore.exe into the temp dir.
        soundcore = tmp / "SoundCore.exe"
        build_cmd = [str(go), "build", "-tags", "soundnative", "-trimpath", "-buildvcs=false",
                     "-ldflags", "-s -w", "-o", str(soundcore), "."]
        build = run_cmd(build_cmd, app, go_env, 600)
        build_ok = build["exit"] == 0 and soundcore.is_file()
        steps.append(step_record(
            "build SoundCore.exe (offline, -tags soundnative)", build_cmd, app,
            {k: go_env[k] for k in ("GOOS", "GOARCH", "CGO_ENABLED", "GOWORK", "GOPROXY", "GOFLAGS", "GOTOOLCHAIN")},
            build, build_ok,
            {
                "exePath": str(soundcore),
                "exeBytes": soundcore.stat().st_size if soundcore.is_file() else None,
                "exeSha256": sha256_file(soundcore) if soundcore.is_file() else None,
                "goVersion": version_run["stdout"].strip(),
            },
        ))
        if not build_ok:
            raise RuntimeError("SoundCore.exe build failed; aborting live verification")

        # 2) Raw helper fetch of the primary manifest.
        manifest_out = tmp / "m.json"
        helper_cmd = [str(soundcore), "--fetch", PRIMARY, str(manifest_out)]
        helper_result = run_cmd(helper_cmd, tmp, clean_env(), 60)
        measured = {
            "bytes": manifest_out.stat().st_size if manifest_out.is_file() else None,
            "sha256": sha256_file(manifest_out) if manifest_out.is_file() else None,
            "expectedBytes": EXPECT_MANIFEST_BYTES,
            "expectedSha256": EXPECT_MANIFEST_SHA,
        }
        helper_ok = (
            helper_result["exit"] == 0
            and measured["bytes"] == EXPECT_MANIFEST_BYTES
            and measured["sha256"] == EXPECT_MANIFEST_SHA
            and f"P {EXPECT_MANIFEST_BYTES} {EXPECT_MANIFEST_BYTES}" in helper_result["stdout"]
        )
        steps.append(step_record(
            "helper raw fetch: SoundCore.exe --fetch primary latest.json", helper_cmd, tmp, {},
            helper_result, helper_ok, {"measured": measured},
        ))

        # Load the fetched manifest for reference values (version/asset urls).
        fetched_manifest = json.loads(manifest_out.read_text(encoding="utf-8")) if manifest_out.is_file() else {}
        diagnostics["fetchedManifestVersion"] = fetched_manifest.get("version")
        diagnostics["fetchedManifestFullBytes"] = (fetched_manifest.get("full") or {}).get("bytes")
        diagnostics["fetchedManifestPatches"] = [
            {"file": p.get("file"), "bytes": p.get("bytes"), "sha256": p.get("sha256"), "from": p.get("from"), "urls": p.get("urls")}
            for p in (fetched_manifest.get("patches") or [])
        ]

        # 3) Compile the C# harness into the same temp dir as SoundCore.exe.
        harness = tmp / "UpdateHarness.exe"
        sources = [native / "UpdateClient.cs", qa / "UpdateClientTests.cs"]
        compile_cmd = [
            str(csc), "/nologo", "/target:exe", "/platform:x64", "/optimize+",
            "/codepage:65001", "/r:System.Web.Extensions.dll", f"/out:{harness}",
        ] + [str(s) for s in sources]
        compiled = run_cmd(compile_cmd, app, clean_env(), 120)
        compile_ok = compiled["exit"] == 0 and harness.is_file()
        steps.append(step_record(
            "compile C# live harness next to SoundCore.exe", compile_cmd, app, {}, compiled, compile_ok,
            {"harnessPath": str(harness), "harnessBytes": harness.stat().st_size if harness.is_file() else None},
        ))
        if not compile_ok:
            raise RuntimeError("csc compile failed; aborting live verification")

        # 4) Primary-only live check + patch download, current version rc.17.
        downloads = tmp / "downloads-rc17"
        live16_env = clean_env()
        live16_env["SOUNDISLE_UPDATE_MANIFEST_URLS"] = PRIMARY
        live16_cmd = [str(harness), "--live", CURRENT_OLD, str(downloads)]
        live16 = run_cmd(live16_cmd, tmp, live16_env, 900)
        parsed16 = parse_lines(live16["stdout"])
        check_parts = parsed16.get("CHECK_OK", "").split(" ", 2)
        check_version = check_parts[1] if len(check_parts) == 3 else None
        check_source = check_parts[2] if len(check_parts) == 3 else None
        asset = parse_kv(parsed16.get("ASSET", ""))
        dl = parse_kv(parsed16.get("DOWNLOAD_OK", ""))
        match = parse_kv(parsed16.get("DOWNLOAD_MATCH", ""))
        progress = parse_kv(parsed16.get("PROGRESS", ""))
        downloaded = downloads / "live-download.bin"
        file_bytes = downloaded.stat().st_size if downloaded.is_file() else None
        file_sha = sha256_file(downloaded) if downloaded.is_file() else None
        measured16 = {
            "checkVersion": check_version,
            "sourceUrl": check_source,
            "sourceIsPrimary": check_source == PRIMARY,
            "asset": asset,
            "download": dl,
            "downloadMatch": match,
            "progress": progress,
            "downloadedBytes": file_bytes,
            "downloadedSha256": file_sha,
            "expectedBytes": EXPECT_PATCH_BYTES,
            "expectedSha256": EXPECT_PATCH_SHA,
        }
        live16_ok = (
            live16["exit"] == 0
            and check_version == EXPECT_VERSION
            and check_source == PRIMARY
            and asset.get("patch") == "true"
            and asset.get("bytes") == str(EXPECT_PATCH_BYTES)
            and asset.get("sha256", "").lower() == EXPECT_PATCH_SHA
            and dl.get("bytes") == str(EXPECT_PATCH_BYTES)
            and dl.get("sha256", "").lower() == EXPECT_PATCH_SHA
            and match == {"bytes": "true", "sha256": "true"}
            and file_bytes == EXPECT_PATCH_BYTES
            and file_sha == EXPECT_PATCH_SHA
            and int(progress.get("calls", "0") or "0") >= 1
            and progress.get("last") == f"{EXPECT_PATCH_BYTES}/{EXPECT_PATCH_BYTES}"
        )
        steps.append(step_record(
            "live harness (primary URL only, current rc.17): CheckForUpdate + SelectAsset + DownloadVerified",
            live16_cmd, tmp, {"SOUNDISLE_UPDATE_MANIFEST_URLS": PRIMARY}, live16, live16_ok, {"measured": measured16},
        ))
        shutil.rmtree(downloads, ignore_errors=True)

        # 5) Primary-only check with current version rc.17: manifest found, no update.
        live17_env = clean_env()
        live17_env["SOUNDISLE_UPDATE_MANIFEST_URLS"] = PRIMARY
        live17_cmd = [str(harness), "--live", CURRENT_NEW, str(tmp / "downloads-rc17")]
        live17 = run_cmd(live17_cmd, tmp, live17_env, 120)
        parsed17 = parse_lines(live17["stdout"])
        check17 = parsed17.get("CHECK_OK", "").split(" ", 2)
        measured17 = {
            "checkVersion": check17[1] if len(check17) == 3 else None,
            "sourceUrl": check17[2] if len(check17) == 3 else None,
            "upToDate": parsed17.get("UP_TO_DATE", ""),
            "downloaded": "DOWNLOAD_OK" in parsed17,
        }
        live17_ok = (
            live17["exit"] == 0
            and len(check17) == 3
            and check17[1] == EXPECT_VERSION
            and check17[2] == PRIMARY
            and "UP_TO_DATE current=0.2.0-rc.18 manifest=0.2.0-rc.18" in live17["stdout"]
            and "DOWNLOAD_OK" not in live17["stdout"]
        )
        steps.append(step_record(
            "live harness (primary URL only, current rc.18): CheckForUpdate finds rc.18, no newer version",
            live17_cmd, tmp, {"SOUNDISLE_UPDATE_MANIFEST_URLS": PRIMARY}, live17, live17_ok, {"measured": measured17},
        ))

        # 6) Default URL list: primary should be selected (helper auto-discovered).
        check_cmd = [str(harness), "--check", CURRENT_OLD]
        check_default = run_cmd(check_cmd, tmp, clean_env(), 120)
        parsed_def = parse_lines(check_default["stdout"])
        def_parts = parsed_def.get("CHECK_OK", "").split(" ", 2)
        default_ok = (
            check_default["exit"] == 0
            and len(def_parts) == 3
            and def_parts[1] == EXPECT_VERSION
            and def_parts[2] == PRIMARY
        )
        steps.append(step_record(
            "live harness default URLs (no env override): primary selected", check_cmd, tmp, {},
            check_default, default_ok,
            {"measured": {"checkVersion": def_parts[1] if len(def_parts) == 3 else None,
                          "sourceUrl": def_parts[2] if len(def_parts) == 3 else None}},
        ))

        # 7) Diagnostic negative control: disable the helper so Schannel is used.
        direct_env = clean_env()
        direct_env["SOUNDISLE_UPDATE_MANIFEST_URLS"] = PRIMARY
        direct_env["SOUNDISLE_UPDATE_USE_FETCHER"] = "0"
        direct_cmd = [str(harness), "--check", CURRENT_OLD]
        direct = run_cmd(direct_cmd, tmp, direct_env, 60)
        direct_failed = direct["exit"] != 0 and "CHECK_ERR" in direct["stdout"]
        diagnostics["negativeControl"] = {
            "name": "primary-only --check with SOUNDISLE_UPDATE_USE_FETCHER=0 (HttpWebRequest/Schannel)",
            "cmd": direct_cmd,
            "envOverrides": {"SOUNDISLE_UPDATE_MANIFEST_URLS": PRIMARY, "SOUNDISLE_UPDATE_USE_FETCHER": "0"},
            "exit": direct["exit"],
            "seconds": direct["seconds"],
            "timedOut": direct["timedOut"],
            "stdout": direct["stdout"].strip(),
            "stderr": direct["stderr"].strip(),
            "directFailedAsDiagnosed": direct_failed,
        }
        steps.append(step_record(
            "diagnostic negative control: helper disabled (direct HttpWebRequest)", direct_cmd, tmp,
            {"SOUNDISLE_UPDATE_MANIFEST_URLS": PRIMARY, "SOUNDISLE_UPDATE_USE_FETCHER": "0"},
            direct, True, {"diagnostic": True, "directFailedAsDiagnosed": direct_failed},
        ))
    except Exception as exc:  # keep whatever evidence was collected
        diagnostics["scriptError"] = f"{type(exc).__name__}: {exc}"
    finally:
        try:
            shutil.rmtree(tmp, ignore_errors=True)
            cleanup["removed"] = not tmp.exists()
        except Exception as exc:  # pragma: no cover
            cleanup["error"] = str(exc)
        diagnostics["cleanup"] = cleanup

    required = [s for s in steps if not s.get("diagnostic")]
    passed = sum(1 for s in required if s["ok"])
    failed = len(required) - passed
    finished_at = datetime.now(timezone.utc).isoformat()
    report = {
        "kind": "soundisle.update-client-live-verify",
        "startedAt": started_at,
        "finishedAt": finished_at,
        "host": os.environ.get("COMPUTERNAME", ""),
        "expected": {
            "primaryUrl": PRIMARY,
            "manifestVersion": EXPECT_VERSION,
            "manifestBytes": EXPECT_MANIFEST_BYTES,
            "manifestSha256": EXPECT_MANIFEST_SHA,
            "patchBytes": EXPECT_PATCH_BYTES,
            "patchSha256": EXPECT_PATCH_SHA,
            "currentVersions": [CURRENT_OLD, CURRENT_NEW],
        },
        "diagnostics": diagnostics,
        "steps": steps,
        "passed": passed,
        "failed": failed,
        "ok": failed == 0 and "scriptError" not in diagnostics,
    }
    args.out_dir.mkdir(parents=True, exist_ok=True)
    (args.out_dir / "live-verify-rc18.json").write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    (args.out_dir / "live-verify-rc18.txt").write_text(format_raw(steps, diagnostics), encoding="utf-8")

    print(f"temp dir cleaned: {cleanup['removed']} ({tmp})")
    for s in steps:
        label = "PASS" if s["ok"] else "FAIL"
        tag = " [diagnostic]" if s.get("diagnostic") else ""
        print(f"{label} {s['name']}{tag} (exit={s['exit']}, {s['seconds']}s)")
        if s["name"].startswith("live harness (primary URL only, current rc.17)"):
            m = s.get("measured", {})
            print(f"      SourceUrl={m.get('sourceUrl')} Version={m.get('checkVersion')} patch={m.get('asset', {}).get('patch')} bytes={m.get('downloadedBytes')} sha256={m.get('downloadedSha256')}")
        if s["name"].startswith("helper raw fetch"):
            m = s.get("measured", {})
            print(f"      bytes={m.get('bytes')} sha256={m.get('sha256')}")
        if s.get("diagnostic"):
            print(f"      directFailedAsDiagnosed={s.get('directFailedAsDiagnosed')} stdout={s['stdout'].strip()[:300]}")
    if diagnostics.get("negativeControl"):
        print(f"negative control directFailedAsDiagnosed: {diagnostics['negativeControl']['directFailedAsDiagnosed']}")
    if diagnostics.get("scriptError"):
        print("SCRIPT ERROR: " + diagnostics["scriptError"])
    print(f"required steps: {passed} passed, {failed} failed; overall ok={report['ok']}")
    print(f"evidence: {args.out_dir / 'live-verify-rc18.json'}")
    return 0 if report["ok"] else 1


if __name__ == "__main__":
    raise SystemExit(main())
