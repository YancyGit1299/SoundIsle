# rc.18 update fetch helper — verification evidence (2027-01-02)

## Outcome

The Windows in-app updater now fetches the update manifest and update assets through the
already-shipped Go core (`SoundCore.exe --fetch ...`) when it is available, and falls back to the
existing `HttpWebRequest` implementation when it is not. This fixes the rc.17 symptom where
Schannel reset the TLS handshake to the primary host (`wwryuyin.online`): the Go helper's default
TLS stack succeeds from this PC.

> **Final rc.18 deployment note (2027-01-02 22:43 CST):** the live table below was captured
> before rc.18 was uploaded, when the primary source still served the rc.17 manifest (it proves the
> helper/fallback behaviour in isolation). After the rc.18 manifest and patch went live, the final
> run was repeated with `live_verify_final.py`: `0.2.0-rc.17` → `CHECK_OK 0.2.0-rc.18` and a
> downloaded, SHA-matched 5,920,303-byte patch (`658603d0…`); 6/6 required steps passed and the
> `SOUNDISLE_UPDATE_USE_FETCHER=0` negative control still reproduced the original error. See
> `live-verify-rc18.json` / `live-verify-rc18.txt` in this directory.

Live verification (primary URL only, real channel):

| Check | Result |
| --- | --- |
| `SoundCore.exe --fetch https://wwryuyin.online/updates/native/latest.json <tmp>/m.json` | exit 0; **6,451 bytes**; SHA-256 `0156a275fed52048d287eb7b4739b49783a22b89682327afca4b1204cb21d5d3`; stdout `P 0 6451` / `P 6451 6451` |
| `CheckForUpdate("0.2.0-rc.16")` (primary-only env; helper auto-discovered next to harness) | `CHECK_OK 0.2.0-rc.17 https://wwryuyin.online/updates/native/latest.json`; `SourceUrl` = primary |
| `SelectAsset(...)` | patch `SoundIsle-patch-0.2.0-rc.16-to-0.2.0-rc.17.zip`, `patch=true`, 5,900,583 bytes, SHA-256 `517b7f27c6e6f29f707cfd9dfde565b1b26427a0e689677ce6af6a28078dc459`, URLs=2 |
| `DownloadVerified(...)` | 5,900,583 bytes; SHA-256 `517b7f27c6e6f29f707cfd9dfde565b1b26427a0e689677ce6af6a28078dc459`; `PROGRESS calls=2 first=0/5900583 last=5900583/5900583`; `DOWNLOAD_MATCH bytes=true sha256=true` |
| `CheckForUpdate("0.2.0-rc.17")` (primary-only env) | `CHECK_OK 0.2.0-rc.17 https://wwryuyin.online/updates/native/latest.json`; `UP_TO_DATE current=0.2.0-rc.17 manifest=0.2.0-rc.17`; no download |
| Default URL list, no env override | primary URL selected (`CHECK_OK 0.2.0-rc.17 https://wwryuyin.online/...`) |
| Negative control: `SOUNDISLE_UPDATE_USE_FETCHER=0` | exit 2, `CHECK_ERR 检查更新失败：主源 基础连接已经关闭: 发送时发生错误。` — reproduces the original rc.17 error, proving the successful runs above went through the Go helper |

The downloaded patch, the built `SoundCore.exe`, the compiled harness and all temp files were
deleted after the run (`cleanup.removed=true`; no `soundisle-update-*` temp directories remain).
No installer was launched and no installed files were replaced. No commit/push was made.

## Files changed / added (all within task-28 write scope)

| Path | Change |
| --- | --- |
| `native-app/app/update_fetch.go` | **New.** Go fetch helper mode: URL/output validation, Go-TLS HTTP client, progress writer, atomic download, CLI parser. |
| `native-app/app/update_fetch_test.go` | **New.** 11 test functions (53 assertions incl. subtests) for URL policy, progress throttling, success/atomic rename, HTTP 404/403/500, refused connection, TLS verification, oversize (Content-Length and chunked), redirect policy, progress output (known/unknown total), CLI args, output-path errors. |
| `native-app/app/main.go` | +6 lines: `--fetch` is dispatched at the very start of `main()` (before `platformClient()`/server setup) via `os.Exit(runUpdateFetchCLI(...))`. |
| `native-app/native/UpdateClient.cs` | Helper discovery, `RunFetchHelper` (stdout progress parsing, stderr capture, exit code + timeout handling, argument quoting), manifest fetch via helper, asset download via helper with per-URL HttpWebRequest fallback, 15 s manifest timeout, one retry for fallback manifest source after 1.5 s, preserved error text shape and all existing validation/public API. |
| `native-app/qa/UpdateClientTests.cs` | Pure tests for helper discovery/argument quoting; test-only fake `--fetch` helper mode (so the C# helper path can be exercised without Go); `--live` harness mode (`CHECK_OK`/`ASSET`/`PROGRESS`/`DOWNLOAD_OK`/`DOWNLOAD_MATCH`). |
| `native-app/qa/test_update_client.py` | Loopback fixture server extended (`/flaky/...` 503-then-200, `/helper-fail/...` helper failure); 12 new helper/fallback/retry checks (18 checks total including the pure aggregate and the 5 original checks). |
| `native-app/qa/evidence/native-update-rc18-20270102/**` | This report, raw logs/JSON, reproducible live script. |

Untouched by this task: `native/SoundIsle.cs`, `build_native.py`, `VERSION`, README/docs, `Update-SoundIsle.ps1`.

## Helper CLI specification

```
SoundCore.exe --fetch <url> <outputPath> [timeoutSeconds] [maxBytes]
```

* Handled at the very start of `main()` in `native-app/app/main.go`; exits with `os.Exit(code)` before any `platformClient()`/server/side effects.
* Defaults: `timeoutSeconds=20` (allowed 1..3600), `maxBytes=160 MiB` (allowed 1..1 GiB, `1073741824`).
* URL policy (checked for the initial URL and every redirect target): `https` only; plain `http` only for loopback hosts (`localhost`, `127.0.0.0/8`, `::1`) when env `SOUNDISLE_UPDATE_ALLOW_LOOPBACK_HTTP=1`. The env name is the exact one used by C# `UpdateClient.AllowLoopbackHttp` (`SOUNDISLE_UPDATE_ALLOW_LOOPBACK_HTTP`, **not** `SOUNDSILE_...`). Other schemes, non-loopback HTTP, lookalike hosts (`127.0.0.1.evil.example`), and empty hosts are rejected.
* TLS: Go defaults (system roots, certificate verification on, TLS 1.2/1.3 negotiation); redirect limit 10; environment proxy supported via Go's default transport; `User-Agent: SoundIsleUpdater/1.0`, `Accept: */*`, `Cache-Control: no-cache`.
* Response size: `Content-Length > maxBytes` rejected before reading; chunked/unknown-length bodies are counted while streaming and aborted once over the limit.
* Output: parent directories created; body streams to `<outputPath>.tmp` in the destination directory, is fsynced/closed, then atomically renamed to `<outputPath>`. On any error the temp file is removed and an existing destination file is left untouched. Nothing is written outside the given output path (plus its `.tmp` sibling).
* Progress (stdout): `P <done> <total>` — one initial line, then at most once per ~300 ms, and one forced final line; `total` is `-1` when unknown (e.g. chunked/gzip). On success the last line has `done == total` when known.
* Errors (stderr): one concise line. Exit codes:

| Exit | Meaning |
| --- | --- |
| 0 | Success; output file is in place |
| 2 | Bad arguments, unsafe URL/scheme/host, or invalid output path (directory, trailing separator, empty) |
| 3 | Network/TLS failure, blocked redirect, redirect limit, or non-2xx HTTP status |
| 4 | Local file failure (mkdir/open/write/fsync/rename) or response larger than `maxBytes` |

No build tag is required, so the file compiles in both the Windows `soundnative` core and the
Linux server build; `--fetch` is inert for every other invocation.

## How `UpdateClient` picks helper vs. fallback

1. `SOUNDISLE_UPDATE_USE_FETCHER=0` → helper disabled (old path; used by tests/rollback).
2. Else `SOUNDISLE_UPDATE_FETCHER` if set to an existing file → use that path.
3. Else `<AppDomain.CurrentDomain.BaseDirectory>/SoundCore.exe` if it exists → use it.
4. Else → existing `HttpWebRequest` path. (A missing env-specified helper also falls back to the old path.)

Manifest (`DownloadString` → `DownloadStringViaHelper`):

* Helper writes to `%TEMP%/soundisle-update-<guid>.json`; timeout 15 s, max 2 MiB. C# reads UTF-8 (BOM stripped), enforces the pre-existing 512 KiB manifest cap, and always deletes the temp file and its `.tmp` sibling.
* Helper failure becomes `UpdateException("fetch helper: 退出码 <code>：<stderr>")` (or timeout/launch messages) and is treated as that source failing; it does **not** retry the same URL through direct HTTP. `CheckForUpdate` moves to the next manifest source.
* Manifest timeout raised from 9 s to **15 s** for both helper and direct paths. Primary source is attempted once; fallback source(s) get **2 attempts** with a 1.5 s pause, so a slow/flaky GitHub answer can recover. Error shape is unchanged: `检查更新失败：主源 …；备用源 …`.

Asset (`DownloadToFile` used by `DownloadVerified`):

* Timeout 600 s; `maxBytes` = the manifest's expected asset size. Helper streams directly to the `.part` path; stdout `P done total` lines are parsed and forwarded to the caller's progress callback (if the helper somehow emits none, one final progress call is synthesized).
* If the helper fails for a URL, the partial `.part` and `.tmp` are deleted and the same URL is tried once with the old `HttpWebRequest` path (20 s/30 s timeouts). If both fail the error text is `fetch helper: …；直连失败: …`, then the next asset URL is tried as before.
* `DownloadVerified`'s size check, SHA-256 check, `.part` rename and `主源/备用源` error labels are unchanged. Existing loopback-HTTP test override, parsing, version ordering, filename safety and URL validation are untouched.

## Commands and results

All Go commands used the offline environment (`GOOS=windows GOARCH=amd64 CGO_ENABLED=0 GOWORK=off GOPROXY=off GOFLAGS= GOTOOLCHAIN=local`) and Go 1.27.5 at
`C:\Users\Administrator\Documents\Codex\2026-12-27\new-chat-3\work\go\bin\go.exe` (not on PATH).

| # | Command | Result |
| --- | --- | --- |
| 1 | `cd native-app/app; go test -count=1 -run TestUpdateFetch -v .` | **PASS** — 11 top-level functions, 53 assertions incl. subtests, 0 fail, `ok soundisle 1.567s` (`go-fetch-tests-no-tag.txt`) |
| 2 | `cd native-app/app; go test -tags soundnative -count=1 -run TestUpdateFetch -v .` | **PASS** — 11 top-level functions, 53 assertions incl. subtests, 0 fail, `ok soundisle 1.564s` (`go-fetch-tests-soundnative.txt`) |
| 3 | `cd native-app/app; go test -count=1 -v .` | **PASS** — 27 pass, 4 skip (`TestBrowserMedia`, `TestNativeLoop`, `TestInvitedCall`, `TestClubCapability` — env-gated), 0 fail, `ok soundisle 2.799s` (`go-tests-full-no-tag.txt`) |
| 4 | `cd native-app/app; go test -count=1 -timeout 240s -tags soundnative .` | **PASS** — `ok soundisle 7.170s` (all 223 tests in package; `go-tests-full-soundnative.txt`) |
| 5 | `cd native-app/app; go vet .` | **PASS** — exit 0 |
| 6 | `cd native-app/app; GOOS=linux GOARCH=amd64 go build -trimpath -buildvcs=false -o <temp>/soundisle-server .` (no tag) | **PASS** — exit 0, 19,648,873-byte Linux server binary, deleted after (`build-linux-server.txt`) |
| 7 | `cd native-app; python -X utf8 qa/test_update_client.py --out qa/evidence/native-update-rc18-20270102/update-client-tests.json` | **PASS** — 18/18 checks, 0 failed; pure unit assertions 34/34 (`update-client-tests.json`) |
| 8 | `cd native-app; python -X utf8 qa/evidence/native-update-rc18-20270102/live_verify.py` | **PASS** — 6/6 required live steps, 0 failed; negative control reproduced the Schannel error; temp dir removed (`live-verify.json`, `live-verify.txt`) |

Helper-specific checks covered by command 7 (all passed): explicit env helper used for manifest
(`helperLog` shows `url|exit=0`); manifest helper failure on primary moves to fallback source;
error text `主源 fetch helper: 退出码 3：simulated helper failure`; manifest helper failure does
not silently use direct HTTP; asset download through helper with progress (`progressCalls=1`);
asset helper failure falls back to direct download for that URL; `SOUNDISLE_UPDATE_USE_FETCHER=0`
disables the helper; default `SoundCore.exe` next to the executable is discovered; plain HTTP is
rejected before the helper is invoked; fallback manifest source retried once after HTTP 503
(direct and helper variants); primary manifest not retried. Existing checks (fallback, loopback
HTTP rejection, tampered SHA-256, dead source) still pass.

### Live run details

* `live_verify.py` builds `SoundCore.exe` into `%TEMP%/soundisle-update-live-<rand>/` with
  `go build -tags soundnative -trimpath -buildvcs=false -ldflags "-s -w" -o <tmp>/SoundCore.exe .`
  (offline env as above), then compiles `UpdateClient.cs` + `UpdateClientTests.cs` with csc into the
  **same** temp dir as `UpdateHarness.exe`, so the helper is found by default discovery.
* Raw outputs are in `live-verify.json` (`steps[].stdout/stderr/measured`) and `live-verify.txt`.
  Key harness output:

  ```
  CHECK_OK 0.2.0-rc.17 https://wwryuyin.online/updates/native/latest.json
  ASSET file=SoundIsle-patch-0.2.0-rc.16-to-0.2.0-rc.17.zip bytes=5900583 sha256=517b7f27c6e6f29f707cfd9dfde565b1b26427a0e689677ce6af6a28078dc459 patch=true urls=2
  PROGRESS calls=2 first=0/5900583 last=5900583/5900583
  DOWNLOAD_OK bytes=5900583 sha256=517b7f27c6e6f29f707cfd9dfde565b1b26427a0e689677ce6af6a28078dc459 expectedBytes=5900583 expectedSha256=517b7f27c6e6f29f707cfd9dfde565b1b26427a0e689677ce6af6a28078dc459
  DOWNLOAD_MATCH bytes=true sha256=true
  ```

  The script independently hashes the downloaded file and checks its byte count (5,900,583 and
  `517b…c459`). The `rc.17` run printed `CHECK_OK 0.2.0-rc.17 <primary>` +
  `UP_TO_DATE current=0.2.0-rc.17 manifest=0.2.0-rc.17` and downloaded nothing.
* Negative control (`SOUNDISLE_UPDATE_MANIFEST_URLS=<primary>` +
  `SOUNDISLE_UPDATE_USE_FETCHER=0`) exited 2 in 0.17 s with
  `CHECK_ERR 检查更新失败：主源 基础连接已经关闭: 发送时发生错误。`, matching the reported rc.17
  failure and confirming the successful steps used the Go helper.

## Caveats / notes

* The `--fetch` mode and the `--live`/fake-helper modes in `UpdateClientTests.cs` are test support
  only; production uses `SoundCore.exe` built from `native-app/app` via the normal build script
  (which compiles all `*.go` in the package, so no build-script change is needed).
* Manifest helper failure fails over to the next manifest source rather than re-trying the same
  URL over Schannel; asset helper failure does fall back to direct HTTP for the same URL. This is
  intentional (Schannel is the broken transport on the affected PC; direct retry for assets keeps
  non-primary/GitHub URLs resilient).
* The fallback manifest retry can add up to ~16.5 s in the worst case (second attempt) on top of
  the failed primary, only when the primary source fails and the fallback is slow/flaky.
* `timeoutSeconds` is forced to 1..3600 by the helper; C# passes 15 s for manifests and 600 s for
  assets. Asset `maxBytes` is the manifest-declared byte count (capped by helper argument limit
  1 GiB; if larger, the helper exits 2 and the code falls back to direct HTTP).
* The live channel fixture values (manifest 6,451 B / `0156…d5d3`; patch 5,900,583 B / `517b…c459`,
  version `0.2.0-rc.17`) are hard-coded in `live_verify.py` for this rc.18 verification; a
  republished channel would require updating those expected constants.
* No changes were made outside task-28 scope; other modified files in `git status`
  (`SoundIsle.cs`, README/docs, `VERSION`, `qa/package/*`) belong to the lead/other tasks.

## Evidence index

| File | Contents |
| --- | --- |
| `update-client-tests.json` | Full result JSON of `qa/test_update_client.py` (18 checks, pure 34/34). |
| `go-fetch-tests-no-tag.txt` | Verbose `go test -run TestUpdateFetch` output without build tag. |
| `go-fetch-tests-soundnative.txt` | Same with `-tags soundnative`. |
| `go-tests-full-no-tag.txt` | Full package test log (no tag; 27 pass, 4 skip). |
| `go-tests-full-soundnative.txt` | Full package test log with `-tags soundnative` (`ok soundisle 7.170s`). |
| `build-linux-server.txt` | Linux server cross-build command/result. |
| `live-verify.json` / `live-verify.txt` | Raw live verification commands, stdout/stderr, measurements, negative control, cleanup status. |
| `live_verify.py` | Reproducible live verification script (uses temp dir only, cleans up). |
