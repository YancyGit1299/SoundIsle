# NATIVE-SCREEN-SOUND-FAKE-HELPER — evidence summary (2027-01-02)

**Test-only fake `LoopbackCapture.exe` substitute + native `--simulate` screen share & shared system-sound send/receive through the local SFU.** No production access, no native repo/package edits, no real audio capture, no listening. Full design/contract/API: [`../../../../../docs/automation/FAKE-LOOPBACK-CAPTURE-20270102.md`](../../../../../docs/automation/FAKE-LOOPBACK-CAPTURE-20270102.md).

## Result: PASS

| Item | Value |
|---|---|
| Exclusive window used | local 2027-01-02 02:06:44 → 02:07:26 (+08); runner rerun 02:07:03–02:07:13; smoke 02:07:21–02:07:26 |
| Screen+sound runner | `verify-native-screen-sound.mjs` → **PASS 28/28**, 9,737 ms, exit 0 |
| `audio_sfu_smoke.py` full mode (fake helper) | **PASS 7/7**, exit 0 (mic + screen + sound; sound 30 frames decoded by viewer; source sound stayed active) |
| Fake helper exe | `bin/FakeLoopbackCapture.exe`, 6,656 B, sha256 `2536db4368017e55789414b72ff4fc0e5157e729b4fc6612a349b8121fa2df7c` |
| Helper source | `scripts/e2e/fixtures/fake-loopback/FakeLoopbackCapture.cs`, 7,099 B, sha256 `b47ba434b7230500cb46d3322e596d9045f16adae5243b6d580d0bac9902947a` |
| Clean rc.15 candidate package (source, untouched) | `SoundCore.exe` `e6c2a8bbe7a516fd139a8940ae949dc1c3c90b84adcc0375dbb86160642f4d7d`; original `LoopbackCapture.exe` `bcedcde6f28e8c73434720380880e7c0a0114d67fc9be83390bc6c12bf2a54e6` |
| Temp package copy | only `LoopbackCapture.exe` replaced; temp `SoundCore.exe` hash identical to candidate; source package hashes identical before/after |
| Local SFU binary | `SoundIsle-v18-e2e-server.exe` sha256 `cbb6562d223f7ff2acb0193334f8b1e8f6a4eb21815a2522268131cbac4182ee` |
| Native candidate repo | HEAD `3c9470f`; `git status --porcelain -- native-app` empty; final ZIP sha256 `4b95e5e9c9662e1a5d10547e8086eecbd9960983718ed207ab56ab53a90f090d` unchanged |
| Privacy scan | `privacy-scan.json`: **PASS** (2 JSON files, 0 findings) |
| Cleanup | client exit codes 0/0; temp package/workdir removed; ports 17836/17837/17838/17839/18080/18081 free before and after; no leftover SoundCore/LoopbackCapture/ffmpeg/server processes |

## Verified chain (real paths except helper substitute)

- **Sender** (`SoundCore.exe --simulate`, unchanged, temp fake-helper package): joined `encoder:"vp8"`; `share {quality:"360", source:"screen", sound:true}`; `controls` screen=true then screen+sound=true; `encoder {name:"vp8", requested:"vp8", fallback:false, hardware:false, source:"screen", codec:"vp8", width:1280, height:720, target:60}`; `capture` fps 60 ×5; `encode` fps 60 ×5; `sent` fps `[62,60,60,61,59]`; no notices; connection `[connecting, connected]`.
- **Viewer** (`SoundCore.exe --simulate`): `watch` sender; headless FFmpeg null decode emitted `decoded{count}` 9 progress events `first=19 → last=261`; `gotAudio{kind:"sound", frames:30}`; `received` ×5; no notices; connection `[connecting, connected]`.
- **SFU `/stats`** (2.5 s window): users 2 — QA-Sender `{screen:true, sound:true, mic:false}`, QA-Viewer `{screen:false, sound:false, mic:false}`; sources exactly `QA-Sender|screen` + `QA-Sender|sound` (no mic); outputs 2 (screen→viewer, sound→viewer); **screen**: packetsIn Δ=842 / bytesIn Δ=915,834, packetsSent Δ=842 / bytesSent Δ=915,834; **sound**: packetsIn Δ=126 / bytesIn Δ=19,804, packetsSent Δ=126 / bytesSent Δ=19,804; `queueDrops=0`, dropped Δ=0, upstream lost 0/0, output totalLost Δ 0/0, fractionLost 0; sound jitter 6.375 ms, screen jitter 1.411 ms.
- **Timeline (ms from runner start)**: SFU ready 2043; joined 2939; share sent 2985; SFU recorded sender screen=true 2991; watch sent 2991; encoder 3451; sound controls true 3452; sent fps 4462; viewer gotAudio sound 4463; decoded progress 5056; stats end 9390.
- **Implication**: from viewer `watch` to sender video encoder event ≈ **460 ms**; to fake-helper `controls.sound=true` ≈ **461 ms**; to viewer sound `gotAudio{kind:"sound",frames:30}` ≈ **1.47 s** (includes 30 Opus frames at 20 ms + jitter buffer); viewer video decode progress first observed ≈ **2.07 s** after watch (headless FFmpeg, 0.5 s progress period).

## Honest labels / unverified

- `LoopbackCapture.exe` in these runs is a **test-only fake helper** (synthetic 750 Hz / amplitude ~2000 / 48 kHz mono s16le PCM, 20 ms/960-sample frames, real-time). It never opens a real audio device and captures no host/application audio.
- **Real system-sound capture (WASAPI/process loopback), real speaker/microphone, echo exclusion/AEC, AGC subjective quality and human listening are NOT verified** by these results.
- Native `--simulate` skips the real playback mixer and real devices; screen share uses FFmpeg `lavfi testsrc2`; receive uses headless FFmpeg null decode (no visible window/ffplay).
- Native `quality:"360"` is not a native mode; it falls back to **1280x720@60** (verified in `encoder` event and asserted as the honest actual; `"30"` is the lighter valid key).
- Single-link verification (1 sender + 1 viewer). The 5-client mixed web+native interop is task-24 (phase4-interop) and consumes this helper/library.

## Files in this evidence directory

- `native-screen-sound-result.json` (24,760 B; sha256 `0fff9b65456f3fe3c401d7cc54310a745e4791ed5973af128428c91be9c9e774`) — full sanitized result: assertions, timeline, projections, SFU snapshots/deltas, cleanup, unverified list.
- `verify-native-screen-sound.txt` — sanitized driver output (PASS/FAIL lines + RESULT).
- `audio-sfu-smoke-full-fake-helper.json` (933 B; sha256 `e22764935f694bda8dbc1117a5b00b06fa4a1366e22f8bbf9fa836a546539754`) + `.txt` — full-mode smoke result/log (7/7).
- `privacy-scan.json` — PASS, 0 findings.
- `bin/FakeLoopbackCapture.exe` — the exact fixture helper used (hash above).

## Triage (honest)

- First runner attempt (02:06:44–02:06:52) failed only harness assertion `SCREEN-005`: it required ≥2 `decoded` progress events, but FFmpeg emits `-progress` every 0.5 s and only one event (`count=18`, frames already decoded) had been observed. This was an over-strict harness timing assertion, not a product defect. Fixed by waiting 1.2 s more and asserting decoded frames >0 and ≥5 with non-decreasing counter; rerun (02:07:03–02:07:13) passed 28/28 with 9 decoded progress events, first 19 → last 261. No native/site/product code changed.
- csc output for the fixture exe is non-deterministic across rebuilds (observed hashes 8b68d079… → 2945019d… → 2536db43…); use the committed prebuilt exe or record your own rebuilt hash. `SoundCore.exe` hash is deterministic and asserted (`e6c2a8bb…`).
