# Unified Result Envelopes — Final Gate Adapters (2027-01-02)

Task: convert the existing clean-gate evidence into the extended unified result
envelope (`scripts/automation/lib/result.mjs`, schema `1.0`) and aggregate the
final release gate. **No test, browser, SFU, native binary, soak, device, port
or production service was executed by these adapters or by the baseline
generation.** They only read already-recorded evidence, hash it, map it and
validate the result. Human listening is always `unverified`.

## Status at baseline (generated 2027-01-02 from current evidence)

| Item | Result |
|---|---|
| Final envelopes emitted | 13 in `tests/browser/results/final/envelopes/` |
| Envelope validation | every emitted envelope passes `validateResult` + `privacyFindings=0` |
| Final summary | `tests/browser/results/final/release-gate-summary.json` |
| Overall automated gate | **blocked / automated-fail** — 13 of 16 required gates pass |
| Passing gates | node 100/100, chrome 458/458 (+14 safety), e2e 616/616 (57 rounds, 286 exports), relay-poc 14/14, web soak 379/379, mini 123/123, interop legacy 34/34, csharp 159/159 (120 volume + 39 device), native soak 60/60 (46 checks + 14 faults), native SFU smoke 3/4 (3 functional pass + 1 explicit skip), web package audit 6/6, native package audit 13/13, privacy scan (351 phase5 files + final envelopes, 0 findings) |
| Not pass — Go | `native.go.json` = **blocked**: raw evidence has **no `go test -json` output**, only plain-text `ok soundisle 4.196s` and a 205-name list. 0 test assertions were fabricated. |
| Not pass — interop-5mix | `interop-5mix-2w3n.json` and `interop-5mix-3w2n.json` were **not yet produced** by phase4-interop when the baseline was generated; aggregator marks them `missing` (never synthesized). |
| Tests | `node --test tests/unified-adapters.test.mjs` → 25/25 pass. Full `node scripts/automation/run-node-tests.mjs` → **132/132 pass**, 0 failed, 0 skipped. |

Baseline hashes (SHA-256):

| File | Bytes | SHA-256 |
|---|---:|---|
| `web.chrome.json` | 249209 | `af07457ac3077811e92d5fee0a7c03fb8ec9d03c65b7abeede946a80d88b6c26` |
| `web.node.json` | 34564 | `ae40e579bfaea9c965b202ad97ef7f5ca038560b7d6325e816b0ea0853fe092a` |
| `web.e2e.json` | 4663004 | `669e2a746148287b55876a1019c83744e1c3f388bd42669c06183e97c71ae19b` |
| `web.relay-poc.json` | 148117 | `7be50e5ecafc64b230210d25ff6d6f177def55a255ff980c0af937c521358bec` |
| `web.soak-30m.json` | 2574515 | `8021ee0c317e34f70a6d0d1ba81b49826b2f660815713d454bd2987c104f27f7` |
| `web.mini.json` | 882062 | `1c9bde17ffeb157f6286784e61929a88e2b27f6bd38f3e0223eef0114bee8154` |
| `web.interop-legacy.json` | 112022 | `efa00818cfc9cca534090351ecc7b4927cf34aaf79fbe8339c6459dd46143fb7` |
| `native.go.json` | 11804 | `2d00834092bc684d501aa72327c35e686a95e6035b9fe5eead9d4d6c3e3e1901` |
| `native.csharp.json` | 103403 | `5109508b67ac0e9249d768fdeb48187ea9e6ca202a56a0d48f6f7dca691764e2` |
| `native.soak.json` | 47248 | `16f782d7a7f228f46e915782223d721606cd974d4c99cd657a34234d2c69d7dd` |
| `native.sfu-smoke.json` | 15904 | `4cb71407a3b11a70648154275bc06ee6c70658edd3ed1e38e7366dd3a278c806` |
| `web.package-audit.json` | 8914 | `e9d71fa3ebedc700362fb5657aac1569c73f971b246639515e115d4c71a327e2` |
| `native.package-audit.json` | 19223 | `20a20ce8b0dfb455d60f0331ffba7228e15eae5662d6a3cd62582a69b2a5c2ae` |
| `final/release-gate-summary.json` | 84853 | `edbf5775e6f0cfbb28d8ff9840cf2df1c0b334ba4e5c25778fb5197f51842030` |

(Hashes are baseline-specific: envelopes contain generation timestamps for
evidence that has no recorded run timestamp, and the Go/core envelope is
regenerated after the clean-clone `go test -json` run.)

## Files

- `scripts/automation/adapters/lib.mjs` — shared helpers: arg/path/git parsing,
  artifact hashing, privacy-safe text sanitization, package projections,
  envelope writing (`validateResult` + `privacyFindings=0`).
- `scripts/automation/adapters/chrome-to-result.mjs` → `web.chrome.json`
- `scripts/automation/adapters/native-go-to-result.mjs` → `native.go.json`
- `scripts/automation/adapters/native-csharp-to-result.mjs` → `native.csharp.json`
- `scripts/automation/adapters/native-soak-to-result.mjs` → `native.soak.json`
- `scripts/automation/adapters/native-sfu-smoke-to-result.mjs` → `native.sfu-smoke.json`
- `scripts/automation/adapters/package-audit-to-result.mjs` → `web.package-audit.json`, `native.package-audit.json`
- `scripts/automation/adapters/accepted-gate-to-result.mjs` → `web.node.json`, `web.e2e.json`, `web.mini.json`, `web.relay-poc.json`, `web.soak-30m.json`, `web.interop-legacy.json` (+ copies/validates `interop-5mix-*` when they exist)
- `scripts/automation/adapters/release-gate-summary.mjs` → `final/release-gate-summary.json`
- `scripts/automation/emit-final-gate-envelopes.mjs` — end-to-end CLI
- `tests/unified-adapters.test.mjs` — 25 pure/fixture tests
- Generated baseline: `tests/browser/results/final/envelopes/*.json`, `tests/browser/results/final/release-gate-summary.json`

No existing runner, result, native repo or package was edited; `result.mjs` was
not modified.

## Mapping rules

### Chrome (`web.chrome.json`)
Source: `tests/browser/results/summary.json` + `summary.md`, package from
`tests/browser/results/phase5/web-package-audit.json`. 458 suite assertions +
14 safety assertions = **472** envelope assertions (12/12 suites, 458/458,
14/14 safety). `pass:true` → pass, anything else → fail. Names/details are
sanitized (IPv4/IPv6, local paths, UUIDs, long hex track/device/sink ids are
redacted; raw `actual`/`expected` objects are not copied, only sanitized scalar
values). Integrity checks fail the envelope on raw count mismatches, raw
failure indicators without a mapped failure, or a dirty git snapshot. Scope:
`real-browser`, `synthetic-audio`, `fault-injection`; all real-device flags false.

### Native Go (`native.go.json`)
Source: `go test -json -tags soundnative -count=1 ./...` output (`--go-json`).
One assertion per **top-level** test (`Test` without `/`); subtests are counted
and excluded. `pass`→pass, `fail`→fail, `skip`→**skip `required:false`** with
detail from `--- SKIP:` output and auto `unverified[assertion:<id>]`; a run
without a terminal event fails; build-fail / package-fail without a mapped
failing test adds a required fail; zero top-level tests fails. `--go-json`
missing, unreadable, or containing only plain text → **blocked** envelope with
one required-skip evidence-gap assertion (`GO-JSON-EVIDENCE-001`) and
`unverified[go-test-json-missing]`; no names/statuses are synthesized from the
205-name list. Clean-clone top-level count is enforced against
`clean-post-gate-summary.json` (`topLevelTestCount=205`; override with
`--expect-top-level-tests`, or `--no-enforce-post-gate-count`).
`--native-head/--native-branch/--native-dirty` override the evidence default
(clean-post-gate head `13063fb…`, dirty derived from empty porcelain).

### Native C# (`native.csharp.json`)
Raw `csharp-volume-routing.json` (120 checks, 0 failures, exit 0) and
`csharp-device-routing.json` (39 checks, 0 failures, exit 0) only contain
aggregate counts. The adapter emits **one assertion per counted check**
(`CS-VOL-001..120`, `CS-DEV-001..39`). Names are parsed from `Check(…, "name")`
calls in `native-app/qa/VolumeRoutingTests.cs` / `DeviceRoutingTests.cs` **only
when** parsed names exactly equal the raw count and expected count (120/39) and
the raw aggregate says `failures=0` / `exit_code=0`; otherwise ordinal
`aggregate-derived` names are used. Provenance is recorded in
`criteria.namesProvenance`, `environment.namesProvenance`, each assertion's
`evidence[]`, and `criteria.mapping`. Clean baseline: 120 + 39 = **159**
assertions, source-derived names, all pass. Raw failures are mapped to a
required fail aggregate assertion; per-check assertions become optional skips
and are not upgraded to pass. Non-zero exit / count mismatch fail integrity.

### Native soak (`native.soak.json`)
Source: `native-soak-30m-summary.json` + `fake-engine-telemetry.json`. **46**
summary checks + **14** telemetry fault windows = **60** assertions. Telemetry's
57 checks are deliberately not double-counted; any failed telemetry check or
raw top-level failure without a mapped failing assertion adds a required fail.
Raw check `ok:true`→pass else fail; fault window detail records
`startSec/endSec/durationSec`. Rounds are `[]` (181 stats + 181 process samples
stay in raw artifacts). Cleanup copied (tempRemoved, ownPidsExited, residualPids
[], ports free); package carries ZIP/SoundCore/server/soak-test hashes;
`startedAtUtc`/`endedAtUtc` drive envelope timestamps; scope includes
`real-native`, `local-sfu`, `synthetic-audio`, `soak`, `fault-injection`.

### Native SFU mic-only smoke (`native.sfu-smoke.json`)
Source: `native-sfu-smoke-mic-only.json` + `clean-post-gate-summary.json`.
Raw checks: 3 functional `ok:true` → required pass; the 4th check
(`mic-only mode: system-sound capture/helper intentionally skipped`) has raw
`ok:true` but is emitted as **status `skip`, `required:false`, severity info**
— never pass. `finalizeResult` records `unverified[assertion:NATIVE-SFU-SMOKE-004]`
and the adapter adds `unverified[system-sound-capture]`. Result: 3/4 passed,
0 failed, 1 skipped, `status=pass`, `gate.eligible=true`. Post-gate counts
(functional 3, skip 1), `sfuSmokeFinal.checks` equality, ports after smoke and
final all `free` are checked; mismatch/free-port failure maps to required fail.
The first smoke attempt's resolved TEMP-write failure is kept in
`environment.firstAttemptTriage`/`criteria.firstAttemptTriage` (not a final
failure; final rerun is authoritative).

### Package audits
- `web.package-audit.json`: one assertion per `audit.checks.*` boolean (6 on
  clean evidence: SHA256SUMS, site=package, soak webFiles match, update script,
  install-beta, no-deploy). Aggregate `allOk` flags cross-checked; deployment
  performed or dirty tree fails. Package object carries version, packageDir,
  tgz path/bytes/sha256, build commit, clean-tree state, deployment=false.
- `native.package-audit.json`: 13 hash-chain/verification assertions from
  `final-package-audit.json` + `final-package-verify.json` (+ soak package when
  supplied): verify ok/errors, audit verify ok, verified ZIP bytes/sha, release
  copy sha, version agreement, clean build + commit + source-tree agreement,
  per-binary hash chain across audit/directory/ZIP SHA256SUMS, clean-gate
  source-tree/SoundCore identity, soak package version+SoundCore binding,
  non-deployment. Optional `--expect-zip-sha256`/`--expect-soundcore-sha256`
  add explicit expected-hash assertions. Real package hashes stay unchanged
  (SoundCore `e6c2a8bb…`, ZIP `4b95e5e9…`).

## Accepted clean-gate wrapper

Pre-extension results (Phase 1–5) are converted without rerun. Per source:
assertions copied verbatim (id/category/name/status/severity/required/
expected/actual/detail/evidence), original git snapshot preserved, source
tier recorded as `criteria.sourceTier`, source summary as
`criteria.sourceSummary`, and `createResult`+`finalizeResult` add zero-human
fields, package, `gate.automatedPass/automatedStatus/humanListening` and
`humanListening{status:'unverified'}`. `environment.derivedFrom` and
`criteria.note` state that assertions are copied from accepted clean-gate
evidence and were **not re-executed**. Source artifacts are rewritten from
run-relative paths to repository-relative paths with recomputed SHA-256, and
the untouched source result file(s) are added as `source-result` artifacts.

| Envelope | Source | Counts | Head (source git) | Notes |
|---|---|---|---|---|
| `web.node.json` | `phase5/node-tests.json` | 100/100, 0 rounds | `cdf26f7…` | final run, clean |
| `web.e2e.json` | `phase5/e2e/WEB-E2E-01..11.json` + `summary.json` | 616/616, 57 rounds, 286 exports | aggregate `a88d7ad…` dirty=[]; per-scenario heads preserved | assertion ids prefixed `<scenarioId>:`; rounds compact projections; 298 artifacts |
| `web.mini.json` | `phase5/mini/WEB-SMOKE-MINI.json` | 123/123, 16 rounds, 15 diagnostics | `58b722b…` dirty=[] | compact rounds |
| `web.relay-poc.json` | `phase5/poc-clean/RELAY-POC.json` | 14/14 | `930db20…` | source tier diagnostic → sourceTier recorded |
| `web.soak-30m.json` | `phase3/WEB-SOAK-30M.json` | 379/379, 63 rounds, 15 diagnostics | `69cf255…` dirty=[] | compact rounds; cleanup copied |
| `web.interop-legacy.json` | `phase5/interop-clean/web-native-interop.json` | 34/34, 5 rounds, 3 clients | `3a27776…` | package.native from rc.15 audit |

`--full-rounds` copies complete round payloads instead of compact projections.
The wrapper refuses to upgrade source failure: a non-pass source with no
failing/required-skipped assertion gets `WRAP-SOURCE-STATUS` fail; a summary
count mismatch gets `WRAP-SUMMARY-MISMATCH`; source triage buckets are
canonicalized via `setTriage` (e.g. `TEST-EXPECTATION` → `EXPECTATION`).

`interop-5mix-2w3n.json` / `interop-5mix-3w2n.json`: when phase4-interop lands
unified envelopes at `tests/browser/results/final/`, the wrapper validates them
and copies them as-is into `final/envelopes/` (or normalizes a legacy result);
the aggregator also reads them directly from `final/` if not copied yet. They
were absent at baseline and are reported as `missing`, never synthesized.

## Final aggregator

Reads the envelopes (or `final/interop-5mix-*.json`), validates each with
`validateResult` + `privacyFindings`, and computes gate entries with
status/automatedPass/counts/evidence/sha256. A gate passes **only** when its
envelope exists, is valid/privacy-clean, has `status=pass` and
`gate.automatedPass=true`. Any required gate that is missing/blocked/invalid/
fail makes overall `blocked` (no hard failure) or `fail` (hard failure);
`overall.automatedStatus` is `automated-pass` only when all required gates pass.
Privacy gate combines the Phase 5 `privacy-scan.json` (351 files, 0 findings),
a direct scan of every final envelope, and the interop-5mix privacy scan when
present. The summary includes `zeroHumanPolicy`, `overall.realPersonSpotCheck
{performed:false}`, union `unverified[]`, `evidenceGaps[]`, `acceptedEvidence`
(clean-gate vs accepted-clean-gate), `acceptedTriage` from the Phase 5 summary,
sources with SHA-256, and `deployment.performed=false`.

Baseline: `overall.status=blocked`, `automatedStatus=automated-fail`,
`gatesPassed=13/16`, blockers = `nativeGo` (blocked, no go-test-json),
`interop5mix2w3n` (missing), `interop5mix3w2n` (missing).

## Clean-gate vs accepted Phase 1–5 evidence

- **Clean-gate / direct from clean evidence at baseline:** `web.chrome.json`
  (Chrome clean summary head `b61eed2`, dirty=[]), `native.csharp.json` and
  `native.sfu-smoke.json` (native clean post-gate head `13063fb…`, tree clean),
  `native.soak.json` (head `13063fb…`, clean), `native.package-audit.json`
  (final ZIP built from clean commit `79485f7…`, same source tree/SoundCore as
  clean gate `13063fb…`), `web.package-audit.json` (built at `074ccd2…`, clean),
  `web.chrome`/privacy.
- **Accepted clean-gate evidence copied without rerun:** node tests
  (`cdf26f7…`), E2E WEB-E2E-01..11 (per-scenario heads, aggregate workspace
  head `a88d7ad…` dirty=[]), mini (`58b722b…`), relay PoC (`930db20…`), 30m web
  soak (`69cf255…`), interop legacy (`3a27776…`; native `13063fb…`). Each
  envelope records its source git and `sourceTier`; wrapper added zero-human
  fields and package binding only.
- **Native Go** evidence is missing structured per-test data at baseline and is
  blocked; the clean-clone run will produce the only clean gate envelope.
- **interop-5mix** 2W+3N and 3W+2N are part of the final gate but were not
  produced at baseline; the aggregator keeps them non-pass until they land.

## How to rerun

```powershell
# From the web repo. Node path used in this environment:
$node = "C:\Users\Administrator\.dsh\dsh-runtimes\dsh-primary-runtime\dependencies\node\bin\node.exe"

# 1) Offline tests (new suite + full regression)
& $node --test tests/unified-adapters.test.mjs
& $node scripts/automation/run-node-tests.mjs --out "$env:TEMP\si-node-full.json"

# 2) Baseline regeneration from current evidence (no ports, no tests executed)
& $node scripts/automation/emit-final-gate-envelopes.mjs --native-branch test/native-audio-rc14
# -> tests/browser/results/final/envelopes/*.json + final/release-gate-summary.json
# Exit 0 = emitted (read overall.status); add --strict for exit 1/3 when not all gates pass.

# 3) After the clean isolated native clone produces structured Go evidence:
& $node scripts/automation/emit-final-gate-envelopes.mjs `
  --native-branch test/native-audio-rc14 `
  --go-json <clean-clone>\qa\evidence\go-test.json `
  --native-head <clean-native-head> --native-dirty "" `
  [--expect-top-level-tests 205]
#    go test -json -tags soundnative -count=1 ./...  (run by lead in the clean clone; NOT run by these adapters)

# 4) After phase4-interop lands tests/browser/results/final/interop-5mix-*.json:
#    Either rerun the wrapper (it copies/validates the envelopes as-is):
& $node scripts/automation/adapters/accepted-gate-to-result.mjs --native-branch test/native-audio-rc14
#    or just regenerate the aggregate (it reads final/interop-5mix-*.json directly):
& $node scripts/automation/adapters/release-gate-summary.mjs
#    (or the emit CLI with --aggregate-only; --strict makes non-pass exit 1/3)
```

Useful emit CLI options: `--out-dir`, `--final-dir`, `--native-evidence`,
`--go-json`, `--go-log`, `--go-list`, `--native-head/--native-branch/
--native-dirty`, `--chrome-head/--chrome-branch/--chrome-dirty`,
`--web-package-audit`, `--package-audit`, `--post-gate`, `--soak-summary`
(native), `--expect-zip-sha256`, `--expect-soundcore-sha256`,
`--expect-top-level-tests`, `--no-enforce-post-gate-count`, `--full-rounds`,
`--aggregate-only`, `--no-aggregate`, `--strict`, `--now`.

## Zero-human policy fields

Every envelope carries `humanTest=false`, `realListening=false`,
`productionTouched=false`, `productionRoomTouched=false`,
`humanListening{status:'unverified', humanTest:false, realListening:false,
productionTouched:false, productionRoomTouched:false, note}`, and
`gate.humanListening='unverified'`. `finalizeResult` enforces these, and
`validateResult` rejects tampering. Automated pass never means real device
listening/hardware/network/production room verified.

## Known gaps / notes

1. **Go `-json` raw evidence missing (blocking native.go / overall).** Only
   `go-test-full.txt` (plain `ok soundisle 4.196s`), `go-test-list-full.txt`
   (205 names incl. trailing ok line) and `clean-post-gate-summary.json`
   (`topLevelTestCount=205`, clean tree, ports free) exist. Baseline
   `native.go.json` is intentionally `blocked` with zero test assertions; do not
   read it as a Go failure or a pass. Resolve by running `go test -json …` in
   the clean isolated native clone and regenerating with `--go-json`.
2. **interop-5mix envelopes absent at baseline (blocking overall).** Phase4
   task-24 was still in progress; aggregator marks both `missing` and lists
   evidence gaps. No prior/failed interop attempts are aggregated.
3. **Native C# names are source-derived** from `native-app/qa/*Tests.cs`
   (parsed 120/39 exactly matched raw counts and clean aggregate); raw JSON
   itself only has counts. If sources are unavailable, ordinal
   `aggregate-derived` names are emitted and marked in provenance. Counts
   always match raw JSON.
4. **Go baseline envelope is timestamped at generation time** (no go-test JSON
   timestamps exist); C# and SFU smoke also lack raw timestamps and use
   generation time (`criteria.rawTimestampRecorded=false`). Envelope hashes
   will differ on regeneration; evidence hashes are embedded in artifacts.
5. **Human/unverified scope:** real device listening, real headphones/
   speakers/Bluetooth/USB, real system-sound capture, real WinForms UI,
   real network/WAN, production room, deployment, Chrome-only/headless/fake
   device limits, native --simulate limits, and single-run soak baseline limits
   remain unverified (union in summary `unverified[]`).
6. **Artifact paths:** web evidence artifacts are repository-relative; native
   evidence artifact paths are relative to the shared default-workspace root
   (`native-app/qa/evidence/audio-native-soak-20270101/...`). Source-result and
   rewritten diagnostic artifacts are SHA-256 verified during wrapping. No
   local absolute paths, IPs, secrets or raw track ids are present
   (`privacyFindings=0` on every envelope; final summary scans all envelopes).
