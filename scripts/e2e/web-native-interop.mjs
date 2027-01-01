#!/usr/bin/env node
// Phase 4 web<->native interop driver (test-only, standalone).
//
// Topology (all loopback, no production, no real devices, synthetic audio):
//   one throwaway local `SoundIsle --club` SFU (UDP 17838 + TLS/TCP 17839,
//   temporary STATE_DIRECTORY/team.json, opt-in loopback-only /stats on 18081)
//   + loopback HTTP/WS front door on 18080 serving the candidate site/ files
//   + 1..2 isolated headless Chrome clients (deterministic fake WAV capture,
//     --mute-audio) + 1 real SoundCore.exe --simulate native client using the
//     same temporary team file. Audio-only: no screen share, sound=false.
//
// It writes a unified schema v1 result (scripts/automation/lib/result.mjs),
// a sanitized detailed evidence JSON and (on failure) first-failure evidence
// captured BEFORE cleanup. No raw tokens, peer/track/route ids, IP literals,
// local paths, usernames or raw audio are written to committed artifacts.
//
// Usage:
//   node scripts/e2e/web-native-interop.mjs \
//     --server %TEMP%\SoundIsle-v18-e2e-server.exe \
//     --native-package ..\default-workspace\native-app\qa\sandbox\phase4-rc15-tests\SoundIsle-Windows-x64 \
//     --web-clients 2 --out-dir tests/browser/results/phase4
//   node scripts/e2e/web-native-interop.mjs --self-test
//   node scripts/e2e/web-native-interop.mjs --preflight
//
// The driver refuses to run if any local test port is busy (never reuses or
// kills existing processes). Run only in an exclusive SFU port window.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { cpus, release as osRelease, tmpdir, userInfo } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launchChrome, openPage, addInitScript, navigate, delay } from '../browser/lib/cdp.mjs';
import {
  createResult, recordAssertion, recordRound, addArtifact, finalizeResult, writeResult,
  privacyFindings, gitSnapshot, sanitizeErrorText, exitCodeForStatus, isoNow, RESULT_KIND,
} from '../automation/lib/result.mjs';
import * as I from './lib/interop-support.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const WORKSPACE = path.resolve(here, '../..');
const NATIVE_WORKSPACE = path.resolve(WORKSPACE, '../default-workspace');
const DEFAULT_SERVER = path.join(tmpdir(), 'SoundIsle-v18-e2e-server.exe');
const DEFAULT_NATIVE_PACKAGE = path.join(NATIVE_WORKSPACE, 'native-app', 'qa', 'sandbox', 'phase4-rc15-tests', 'SoundIsle-Windows-x64');
const WEB_REQUIRED = ['index.html', 'app.js', 'performance.js', 'gate.js', 'style.css', 'servers.js'];
const OUT_FILES = Object.freeze({
  result: 'web-native-interop.json',
  evidence: 'web-native-interop-evidence.json',
  failure: 'web-native-interop-failure.json',
});

class AbortInterop extends Error {
  constructor(assertionId) { super(`assertion failed: ${assertionId}`); this.name = 'AbortInterop'; this.assertionId = assertionId; }
}

function usage() {
  return [
    'Usage: node scripts/e2e/web-native-interop.mjs [options]',
    '  --server <local-sfu.exe>        local SFU binary (default %TEMP%\\SoundIsle-v18-e2e-server.exe)',
    '  --native-package <dir>          rc.15 portable package dir (contains SoundCore.exe + libopus.dll)',
    '  --web-dir <dir>                 candidate site dir (default site)',
    '  --out-dir <dir>                 result dir (default tests/browser/results/phase4)',
    '  --web-clients <1|2>             headless Chrome fake-WAV clients (default 2)',
    '  --chrome <chrome.exe>           Chrome/Edge executable (default: scripts/browser/lib/cdp.mjs)',
    '  --min-free-mem-mb <n>           host gate (default 900)',
    '  --max-cpu-pct <n>               host gate (default 92)',
    '  --no-host-gate                  disable the host resource gate',
    '  --keep-temp                     keep the temporary run dir (raw logs) for triage',
    '  --self-test                     pure/non-port self tests only; exits immediately',
    '  --preflight                     fixture/native-startup probe only; binds no SFU/front-door ports',
  ].join('\n');
}

function parseArgs(argv) {
  const out = {
    server: DEFAULT_SERVER, nativePackage: DEFAULT_NATIVE_PACKAGE, webDir: 'site',
    outDir: 'tests/browser/results/phase4', webClients: 2, chrome: '', minFreeMemMB: null, maxCpuPct: null,
    noHostGate: false, keepTemp: false, selfTest: false, preflight: false, help: false,
  };
  const valueKeys = new Set(['server', 'native-package', 'web-dir', 'out-dir', 'web-clients', 'chrome', 'min-free-mem-mb', 'max-cpu-pct']);
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--self-test') out.selfTest = true;
    else if (a === '--preflight') out.preflight = true;
    else if (a === '--keep-temp') out.keepTemp = true;
    else if (a === '--no-host-gate') out.noHostGate = true;
    else if (a === '--help' || a === '-h') out.help = true;
    else if (valueKeys.has(a.replace(/^--/, ''))) {
      const k = a.replace(/^--/, '');
      const val = argv[++i];
      if (val === undefined) throw new Error(`missing value for ${a}`);
      if (k === 'min-free-mem-mb') out.minFreeMemMB = Number(val);
      else if (k === 'max-cpu-pct') out.maxCpuPct = Number(val);
      else if (k === 'web-clients') out.webClients = Number(val);
      else if (k === 'native-package') out.nativePackage = val;
      else if (k === 'web-dir') out.webDir = val;
      else if (k === 'out-dir') out.outDir = val;
      else if (k === 'server') out.server = val;
      else if (k === 'chrome') out.chrome = val;
    } else if (a.startsWith('--') && a.includes('=')) {
      const eq = a.indexOf('=');
      const k = a.slice(2, eq), val = a.slice(eq + 1);
      if (k === 'min-free-mem-mb') out.minFreeMemMB = Number(val);
      else if (k === 'max-cpu-pct') out.maxCpuPct = Number(val);
      else if (k === 'web-clients') out.webClients = Number(val);
      else if (k === 'native-package') out.nativePackage = val;
      else if (k === 'web-dir') out.webDir = val;
      else if (k === 'out-dir') out.outDir = val;
      else if (k === 'server') out.server = val;
      else if (k === 'chrome') out.chrome = val;
      else throw new Error(`unknown option ${a}`);
    } else throw new Error(`unknown argument: ${a}`);
  }
  if (!Number.isFinite(out.webClients) || out.webClients < 1 || out.webClients > 2) throw new Error('--web-clients must be 1 or 2');
  return out;
}

function stampForFile(d = new Date()) {
  return d.toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z');
}

function archiveExistingOutputs(outDir, stamp) {
  const archived = [];
  for (const base of [OUT_FILES.result, OUT_FILES.evidence, OUT_FILES.failure]) {
    const src = path.join(outDir, base);
    if (!existsSync(src)) continue;
    const dst = path.join(outDir, base.replace(/\.json$/, `-prior-${stamp}.json`));
    try { renameSync(src, dst); archived.push(path.basename(dst)); } catch {}
  }
  return archived;
}

function makeScope() {
  return {
    evidenceLevels: ['real-browser', 'real-native', 'local-sfu', 'synthetic-audio'],
    productionTouched: false,
    realListening: false,
    syntheticAudio: true,
    realMicrophone: false,
    realSpeaker: false,
    realBluetooth: false,
    realNetwork: false,
    faultInjection: [],
    notes: '1 real SoundCore.exe --simulate with synthetic 500Hz mic (no real devices/mixer/AEC) + 1-2 isolated headless Chrome with deterministic fake WAV capture (--mute-audio) over a local loopback --club SFU and temporary local team; audio-only; no production room, no real listening.',
  };
}

function makeUnverified(webCount) {
  return [
    { id: 'real-device-listening', area: '真实耳机/扬声器、真实麦克风与真实听感', reason: '自动化不含真实耳机、扬声器、蓝牙、声学回声、真实麦克风或 AGC/降噪听感验收；本次只有合成音频。' },
    { id: 'production-room', area: '生产固定 club 房间/真实公网', reason: '仅使用本机 loopback 本地 SFU 与临时 team；未进入生产房间或使用生产凭据。' },
    { id: 'native-simulate-limits', area: '原生 --simulate 不覆盖真实播放/混音/设备/AEC/NS', reason: 'SoundCore.exe --simulate 不创建输入/输出引擎，audioMix.run 直接返回并跳过 AEC/NS；本次只证明信令、合成 500Hz 麦克风、Opus 编解码、本地 SFU 转发与网页路由解码/RTP。真实播放/混音/underrun、设备路由重建、声学回声与降噪未验证。' },
    { id: 'native-simulate-dtx-tone', area: '原生 --simulate 500Hz 激励被 Opus DTX 大幅衰减', reason: 'native --simulate 的 500Hz/2400 正弦被 libopus voice DTX=1 大部分按 1 字节 DTX 帧编码（离线复现 63/100 帧 1 字节，解码 RMS 均值约 0.015、范围 0.002-0.052）；网页端 native 路由实测 mean RMS≈0.010 / peak≈0.031，非静音但电平低且间歇。本轮以 routeSignals 非静音 + RTP 增长证明解码，不代表响度/听感；原生真实麦克风/真实语音内容与 DTX 交互未在本次验证。' },
    { id: 'web-headless-muted', area: '网页端无头/静音输出与真实听感', reason: 'Chrome 以 --headless=new --mute-audio 运行并使用 fake WAV 采集；routeSignals/RTP 只证明路由与统计，不是可听输出或人耳听感。' },
    { id: 'audio-only-no-screen-sound', area: '原生屏幕共享/系统共享声音互通', reason: '本次默认纯音频（sound=false、无屏幕共享）；原生 lavfi 屏幕、LoopbackCapture 系统声音与网页观看/共享声音互通未验证。' },
    { id: 'real-network', area: '真实网络/生产固定房间', reason: '仅本机 loopback；无真实公网、丢包/延迟/抖动、Nginx、生产固定房间或防火墙路径。' },
    { id: 'hardware-codec', area: '真实硬件编解码', reason: '无真实硬件编码器/声卡；Opus 为 libopus/Chrome 软件编解码；视频 H.264/VP8 未在本次互通断言。' },
    { id: 'native-gotAudio-one-shot', area: '原生 gotAudio 为单次阈值事件', reason: 'native --simulate 仅在每条远端轨第 30 个可听帧时发出一次 gotAudio{frames:30}；不能据此持续计数或单独证明静音后无音频，静音断言依赖网页入站 RTP/routeSignals 与 SFU /stats。' },
    { id: 'two-web-only', area: '多方互通规模', reason: `本次为 1 native + ${webCount} web 的互通冒烟（上限 2）；5 web + 多 native 或 30 分钟互通长稳未验证。` },
  ];
}

function makeCriteria(webCount, specs) {
  return {
    scenario: 'INTEROP-01',
    description: 'web<->native loopback interop smoke: local temp --club SFU + loopback front door + 1 native SoundCore.exe --simulate + 1-2 isolated headless Chrome (fake WAV); bidirectional audio, native mute/unmute, leave/exit cleanup, SFU /stats',
    topology: {
      nativeClients: 1, webClients: webCount, channel: I.TOPOLOGY.channel, audioOnly: true, sound: false, screen: false,
      nativeClient: 'SoundCore.exe --simulate (synthetic 500Hz mic, no real devices/mixer/AEC; audio-only; join encoder=vp8 so the unused screen transceiver does not add H264 variables)',
      webClients: specs.map(s => ({ id: s.id, name: s.name, capture: 'Chrome --use-file-for-fake-audio-capture deterministic WAV', wavSeconds: s.wavSeconds, freq: s.freq, amp: s.amp })),
      sfu: 'local prebuilt test binary --club (VOICE_IP loopback, temp STATE_DIRECTORY/team.json); loopback-only /stats on 18081',
      frontDoor: 'loopback HTTP static site/ + authenticated WS proxy to local TLS SFU',
    },
    stimulus: {
      nativeSimulatedMic: { toneHz: 500, frameMs: 20, gotAudioThresholdFrames: 30, note: 'sin(i*2*pi/96)*2400 at 48kHz; native --simulate does not touch real devices; this low-level steady tone is largely DTX-attenuated by libopus (voice DTX=1), so the web native route is checked with a calibrated non-silent envelope' },
      webFakeAudio: { format: 'WAV PCM16 mono 48kHz, deterministic harmonic stack, 50ms edge fades', frequenciesHz: specs.map(s => s.freq), amplitudes: specs.map(s => s.amp) },
      audioOnly: true,
    },
    thresholds: I.THRESHOLDS,
    thresholdProvenance: {
      host: 'shared dev host gate (free RAM >= 900MB, CPU <= 92%; Phase 2 final runs used the same envelope) so headless fake WAV/WebRTC is not starved; otherwise the run is classified INFRA',
      startup: 'cold start timeouts (12-30s) for local SFU/Chrome/native on a shared Windows host; exclusive ~4min port window',
      signal: 'app diagnosticsRouteSignal (existing speech AnalyserNode, byte time-domain RMS). Web fake-WAV talker routes (amp 0.22-0.30) keep the Phase 2 calibrated mean RMS >= 0.02 / peak >= 0.02 over 10x150ms. The native --simulate 500Hz/2400 tone is largely DTX-attenuated by bundled libopus (voice DTX=1, 32kbps, FEC=1): offline reproduction with libopus.dll = 63/100 1-byte DTX frames, decoded RMS avg 0.015 (0.002-0.052); observed web native route = mean 0.010, min 0.007, max 0.018, peak 0.031. Native-tone route therefore uses calibrated non-silent envelope mean >= 0.004, max >= 0.008, peak >= 0.01 (verified against this run first evidence), not a loudness/listening claim. Muted native route after 800ms settle must fall below mean 0.005 / peak 0.01.',
      steadyRtp: '20ms frames => ~50 packets/s; R01A snapshot -> 10x150ms signal sampling -> R01B snapshot (~1.6-2.0s) => expect ~60-100 packets; min 30 accepts scheduling jitter; loopback packetsLost must be 0; jitter/JB caps are sanity caps only (same family as Phase 2). Native-tone RTP is mostly 1-byte DTX payloads (observed native-route bytes delta 337, web-route bytes delta 5670), so native-tone bytes delta >= 100 while web fake-WAV routes keep >= 1000.',
      sfu: 'local /stats: each expected mic source packetsIn and each expected output packetsSent must grow >= 30 over the steady window; dropped growth must be 0 and queueDrops growth 0; absolute dropped <= 2; upstream packetsLost <= 5; output fractionLost <= 0.02, totalLost <= 5; jitter <= 100ms',
      mute: 'native protocol {t:"mic"} off; after 1000ms settle measure ~2.2s: native-route inbound packet delta <= 3 (in-flight only; run 3 observed 0), SFU native source/output delta <= 3 (observed 0), routeSignals mean < 0.005 with >= 8/10 silent windows and speakingSamples=0 (run 3 at 800ms: mean 0.0038, 8-9/10 silent, one buffered/DTX tail sample up to 0.031 — recorded, not a pass criterion); web mic sources must keep growing >= 30 (web->native unaffected); unmute resumes >= 15 packets and native-tone route returns to mean >= 0.004 / max >= 0.008 / peak >= 0.01; route count must not change/same routesCreated',
      nativeGotAudio: 'native --simulate emits gotAudio once per incoming track at 30 audible frames (~600ms at 20ms); expect exactly one per web talker; SFU fanout excludes the owner, so count == webClients also means no self-echo',
      codec: 'local SFU registers Opus 48kHz/2ch; web limit("mic") sets RTCRtpSender maxBitrate=32000; web getStats codec row must be audio/opus 48000; native gotAudio frames=30 proves decode of web Opus; native transport event reports the video codec/slot only, not audio',
      cleanup: 'own Chrome/native/SFU/front door stopped, isolated Chrome profiles removed, temp dir removed, all six probed ports free; no user process is touched or killed',
    },
    ports: { boundByDriver: [17838, 17839, 18080, 18081], probedOnly: [17836, 17837], note: '--club binds 17838/UDP + 17839/TCP; 17836/17837 are normal-mode HTTP/WS+LAN and only probed for collisions; front door 18080; SFU /stats 18081 loopback' },
    rounds: ['R01', 'R02', 'R03', 'R04', 'R05'],
    runBudgetMs: I.THRESHOLDS.run.budgetMs,
    nativePackageNote: 'rc.15 temp package is used read-only (hashes recorded); BUILD-INFO records a pre-commit build (1f6edd4 + tracked dirty) and the native repo HEAD is 33cfef9 (same rc.15 candidate feature commit); a fresh rebuild from the current dirty native worktree (Phase 4 soak edits) is NOT byte-identical, so this run binds to the provided package hashes, not to a clean-HEAD rebuild',
  };
}

// ---------------------------------------------------------------------------
// Small page helpers (serialize self-contained functions into the page).
// ---------------------------------------------------------------------------
async function pageEval(page, fn, ...args) {
  return page.evaluate(`(${fn.toString()}).apply(null, ${JSON.stringify(args)})`);
}

async function waitPage(page, fn, args = [], { timeoutMs = 15000, label = 'page condition', intervalMs = 150 } = {}) {
  const deadline = Date.now() + timeoutMs;
  let last = null, lastErr = '';
  let expression = `(${fn.toString()}).apply(null, ${JSON.stringify(args)})`;
  while (Date.now() < deadline) {
    try {
      last = await page.evaluate(expression);
      if (last === true || (last && typeof last === 'object' && last.ok === true)) return last;
      if (last && typeof last === 'object' && last.ok === false) lastErr = `ok=false reason=${last.reason || last.error || 'unknown'}`;
    } catch (e) { lastErr = sanitizeErrorText(e?.message || e, { max: 220 }); }
    await delay(intervalMs);
  }
  const err = new I.InteropError('PRODUCT', `timed out waiting for ${label} on page`, { last, lastError: lastErr });
  throw err;
}

async function trustedClick(page, selector, { timeoutMs = 8000 } = {}) {
  const deadline = Date.now() + timeoutMs;
  let last = null;
  while (Date.now() < deadline) {
    last = await page.evaluate(`(() => { try { const el = document.querySelector(${JSON.stringify(selector)}); if (!el) return { ok: false, reason: 'missing' }; try { el.scrollIntoView({ block: 'center', inline: 'center' }); } catch {} const r = el.getBoundingClientRect(); const cs = getComputedStyle(el); const visible = r.width > 0 && r.height > 0 && cs.display !== 'none' && cs.visibility !== 'hidden' && !el.hidden; const disabled = !!el.disabled; const x = r.left + r.width / 2, y = r.top + r.height / 2; return { ok: visible && !disabled && x >= 0 && y >= 0, visible, disabled, x, y, reason: disabled ? 'disabled' : visible ? 'ok' : 'not-visible' }; } catch (e) { return { ok: false, reason: String(e && e.message || e) }; } })()`);
    if (last && last.ok) break;
    await delay(100);
  }
  if (!last || !last.ok) throw new I.InteropError('PRODUCT', `trusted click on ${selector} failed: ${last?.reason || 'not clickable'}`);
  const x = Math.round(last.x), y = Math.round(last.y);
  const base = { x, y, button: 'left', clickCount: 1, pointerType: 'mouse' };
  await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, button: 'none', pointerType: 'mouse' });
  await page.send('Input.dispatchMouseEvent', { type: 'mousePressed', ...base });
  await page.send('Input.dispatchMouseEvent', { type: 'mouseReleased', ...base });
  await delay(80);
  return { ok: true, selector };
}

// ---------------------------------------------------------------------------
// Offline self-test (no ports, no processes).
// ---------------------------------------------------------------------------
async function runSelfTest() {
  const problems = [];
  const ok = (name, cond, detail = '') => { console.log(`${cond ? 'PASS' : 'FAIL'} ${name}${detail ? ` ${detail}` : ''}`); if (!cond) problems.push(name); };
  const w1 = I.buildTalkerWav({ freq: 220, amp: 0.30, seconds: 1, seed: 1 });
  const w2 = I.buildTalkerWav({ freq: 220, amp: 0.30, seconds: 1, seed: 1 });
  ok('WAV header PCM16 mono 48kHz', w1.toString('ascii', 0, 4) === 'RIFF' && w1.toString('ascii', 8, 12) === 'WAVE' && w1.readUInt16LE(20) === 1 && w1.readUInt16LE(22) === 1 && w1.readUInt32LE(24) === 48000 && w1.readUInt16LE(34) === 16 && w1.length === 44 + 48000 * 2);
  ok('WAV deterministic', I.sha256(w1) === I.sha256(w2), I.sha256(w1).slice(0, 16));
  let nonzero = 0; for (let i = 44; i + 1 < w1.length; i += 2) if (w1.readInt16LE(i) !== 0) nonzero++;
  ok('WAV has synthetic speech energy', nonzero > 40000, `nonzeroSamples=${nonzero}`);
  ok('WAV starts/ends at fade boundary', Math.abs(w1.readInt16LE(44)) < 50 && Math.abs(w1.readInt16LE(w1.length - 2)) < 50);

  const raw = {
    users: [{ id: 'deadbeefcafebabe', name: 'QA-Web1', ch: 0, mic: true, screen: false, sound: false, deaf: false }],
    sources: [{ ownerId: 'deadbeef00000001', ownerName: 'QA-Web1', slot: 'mic', watchers: 1, ageSeconds: 2, packetsIn: 10, bytesIn: 100, outputs: [{ viewerId: 'feedface00000002', viewerName: 'QA-Native', dropped: 0, packetsSent: 9, bytesSent: 90, queue: 0, queueCapacity: 160, nackPackets: 0, nackRequests: 0, fractionLost: 0, totalLost: 0, jitterMs: 1.25, viewerRttMs: null }] }],
    totals: { sources: 1, outputs: 1, queueDrops: 0 }, uptimeSeconds: 3,
  };
  const proj = I.projectSfuStats(raw);
  const projText = JSON.stringify(proj);
  ok('SFU projection strips raw user/owner/viewer ids', !projText.includes('deadbeef') && !projText.includes('feedface'));
  ok('SFU projection keeps fixture names + counters', proj.users[0].name === 'QA-Web1' && proj.sources[0].ownerName === 'QA-Web1' && proj.sources[0].outputs[0].viewerName === 'QA-Native' && proj.sources[0].packetsIn === 10 && proj.totals.queueDrops === 0);
  const rawB = JSON.parse(JSON.stringify(raw));
  rawB.sources[0].packetsIn = 60; rawB.sources[0].bytesIn = 600; rawB.sources[0].outputs[0].packetsSent = 59; rawB.sources[0].outputs[0].bytesSent = 590; rawB.uptimeSeconds = 5;
  const delta = I.sfuDelta(proj, I.projectSfuStats(rawB));
  ok('SFU delta computes source/output growth', delta.complete && delta.sources[0].packetsInDelta === 50 && delta.sources[0].outputs[0].packetsSentDelta === 50 && delta.droppedDelta === 0 && delta.queueDropsDelta === 0);

  const rawEvents = [
    { t: 'capabilities', systemSound: true }, { t: 'devices', inputs: ['x'], outputs: ['y'] },
    { t: 'hello', id: 'deadbeef01', h264: true },
    { t: 'joined', members: [{ id: 'abcd1234', name: 'QA-Web1' }, { id: 'abcd1235', name: 'QA-Web2' }], names: ['第一小队'], owner: false },
    { t: 'peer', info: { id: 'abcd1234', name: 'QA-Web1', ch: 0, mic: true, screen: false, sound: false } },
    { t: 'state', info: { id: 'abcd1234', name: 'QA-Web1', ch: 0, mic: true, screen: false, sound: false, deaf: false } },
    { t: 'controls', mic: true, active: true, micReady: true, micWaiting: false, screen: false, sound: false, deaf: false },
    { t: 'connection', status: 'connecting' }, { t: 'connection', status: 'connected' }, { t: 'transport', codec: 'video/H264', ch: 0 },
    { t: 'gotAudio', frames: 30, kind: 'mic' }, { t: 'notice', msg: '连接中断' }, { t: 'level', value: 30 }, { t: 'offline' },
  ];
  const np = I.projectNativeEvents(rawEvents);
  const npText = JSON.stringify(np);
  ok('native projection strips raw ids', !npText.includes('deadbeef01') && !npText.includes('abcd1234') && !npText.includes('abcd1235'));
  ok('native projection counts gotAudio/notices/connections', np.summary.gotAudioMicCount === 1 && np.summary.gotAudioFrames[0] === 30 && np.summary.errorNoticeCount === 1 && np.summary.connectionStatuses.includes('connected') && np.summary.transport[0].codec === 'video/H264');
  ok('native projection records joined member names + peer names', np.timeline.find(x => x.type === 'joined').memberNames.join(',') === 'QA-Web1,QA-Web2' && np.summary.peerNames.includes('QA-Web1'));

  const base = new Date('2027-01-01T10:00:00').getTime();
  const fmt = ms => { const d = new Date(ms); const p = n => String(n).padStart(2, '0'); return `${d.getFullYear()}/${p(d.getMonth() + 1)}/${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`; };
  const cls = I.classifySfuStderr([
    `${fmt(base)} SFU stats listening on http://127.0.0.1:18081/stats`,
    `${fmt(base + 1000)} http: TLS handshake error from 127.0.0.1:5555: EOF`,
    `${fmt(base + 5000)} ice ERROR: 1 Failed to write packet: io: read/write on closed pipe`,
    `${fmt(base + 9000)} unexpected line with 127.0.0.1 and C:\\Users\\somebody\\x`,
  ], { sfuSpawnedAt: base, sfuReadyAt: base + 2000, leaveWindows: [base + 5000], statsPort: 18081 });
  ok('SFU stderr classifier (allowed + unexpected)', cls.counts.statsStartupLog === 1 && cls.counts.startupTlsEof === 1 && cls.counts.leaveWindowIceClosedPipe === 1 && cls.unexpectedCount === 1 && cls.unexpectedSamples[0].includes('<ip>') && !cls.unexpectedSamples[0].includes('C:\\Users'));

  const sig = I.summarizeSignalSamples([
    { at: 1, routes: [{ peerName: 'QA-Native', kind: 'mic', rms: 0.05, peak: 0.07, speaking: true }, { peerName: 'QA-Web2', kind: 'mic', rms: 0.08, peak: 0.11, speaking: true }] },
    { at: 2, routes: [{ peerName: 'QA-Native', kind: 'mic', rms: 0.07, peak: 0.09, speaking: true }, { peerName: 'QA-Web2', kind: 'mic', rms: 0.10, peak: 0.14, speaking: true }] },
  ]);
  ok('signal summary mean/peak per route', I.signalFor(sig, 'QA-Native').meanRms === 0.06 && I.signalFor(sig, 'QA-Native').peakMax === 0.09 && I.signalFor(sig, 'QA-Web2').meanRms === 0.09);

  const fakeEvidence = { kind: 'soundisle.interop.evidence', sfu: proj, native: np, signal: sig, stderr: cls };
  const findings = privacyFindings(fakeEvidence);
  ok('projected evidence has no privacy findings', findings.length === 0, findings.length ? JSON.stringify(findings.slice(0, 4).map(f => `${f.path}:${f.kind}`)) : '');
  const combined = JSON.stringify(fakeEvidence);
  ok('projected evidence contains no raw ids/tokens/IP/paths', !/deadbeef|feedface|abcd1234|abcd1235/.test(combined) && !/127\.0\.0\.1|C:\\\\Users|Bearer /.test(combined));
  const bad = privacyFindings({ a: 'http://127.0.0.1:18080/', b: 'C:\\Users\\demo\\x', c: 'Authorization: Bearer abcdefghijkl' });
  ok('privacy scan detects IP/path/secret probes', bad.some(f => f.kind === 'ipv4') && bad.some(f => f.kind === 'local-path') && bad.some(f => f.kind === 'secret'));
  const result = createResult({ suiteId: 'interop.web-native', scenarioId: 'INTEROP-01', title: 'self-test', tier: 'diagnostic', scope: makeScope(), unverified: makeUnverified(2), criteria: makeCriteria(2, I.TOPOLOGY.webSpecs) });
  ok('result factory accepts scope/criteria/unverified', result.kind === RESULT_KIND && result.scope.productionTouched === false && result.scope.realListening === false && result.unverified.length >= 2);
  ok('result factory output passes privacy scan', privacyFindings(result).length === 0);
  console.log(`self-test: ${problems.length ? `FAIL (${problems.length})` : 'PASS'}`);
  return problems.length ? 1 : 0;
}

// ---------------------------------------------------------------------------
// Fixture/native preflight (no SFU/front-door ports bound; no join).
// ---------------------------------------------------------------------------
async function runPreflight(args) {
  const checks = [];
  const add = (name, ok, detail = '') => { checks.push({ name, ok: !!ok }); console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` ${detail}` : ''}`); };
  const serverPath = path.resolve(args.server);
  const nativePkg = path.resolve(args.nativePackage);
  const webDir = path.resolve(WORKSPACE, args.webDir);
  const chromePath = args.chrome || process.env.CHROME_PATH || 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
  add('local SFU binary exists', existsSync(serverPath), path.basename(serverPath));
  add('Chrome executable exists', existsSync(chromePath), path.basename(chromePath));
  for (const f of ['SoundCore.exe', 'libopus.dll', 'LoopbackCapture.exe']) add(`native package file ${f}`, existsSync(path.join(nativePkg, f)));
  add('native package VERSION', existsSync(path.join(nativePkg, 'VERSION')), existsSync(path.join(nativePkg, 'VERSION')) ? readFileSync(path.join(nativePkg, 'VERSION'), 'utf8').trim() : '');
  for (const f of WEB_REQUIRED) add(`web file ${f}`, existsSync(path.join(webDir, f)));
  if (existsSync(serverPath)) {
    const b = readFileSync(serverPath);
    add('local SFU binary supports loopback /stats (VOICE_STATS_ADDR strings)', b.includes(Buffer.from('VOICE_STATS_ADDR')) && b.includes(Buffer.from('SFU stats listening on')));
    console.log(`  local SFU binary sha256=${I.sha256(b)} bytes=${b.length}`);
  }
  if (existsSync(path.join(nativePkg, 'SoundCore.exe'))) {
    const sc = await I.fileInfo(path.join(nativePkg, 'SoundCore.exe'));
    const opus = await I.fileInfo(path.join(nativePkg, 'libopus.dll'));
    console.log(`  native SoundCore sha256=${sc.sha256} bytes=${sc.bytes}`);
    console.log(`  native libopus sha256=${opus.sha256} bytes=${opus.bytes}`);
    let bi = null; try { bi = JSON.parse(readFileSync(path.join(nativePkg, 'BUILD-INFO.json'), 'utf8')); } catch {}
    if (bi) console.log(`  native BUILD-INFO version=${bi.version} builtAt=${bi.built_at_utc} sourceCommit=${bi.source?.git?.commit || 'n/a'} trackedDirty=${bi.source?.git?.native_app_tracked_dirty ?? 'n/a'}`);
    try {
      const snap = gitSnapshot(NATIVE_WORKSPACE);
      console.log(`  native repo branch=${snap.branch} head=${snap.head} dirtyNativeEntries=${snap.dirty.filter(p => p.startsWith('native-app/')).length}`);
    } catch {}
  }
  // Native startup probe: copy only needed files, NO team file, NO join, NO network.
  if (existsSync(path.join(nativePkg, 'SoundCore.exe'))) {
    const probeRoot = await mkdtemp(path.join(tmpdir(), 'soundisle-interop-preflight-'));
    let proc = null, events = [], err = '', buf = '', exitInfo = null;
    try {
      for (const f of ['SoundCore.exe', 'libopus.dll', 'LoopbackCapture.exe']) await writeFile(path.join(probeRoot, f), readFileSync(path.join(nativePkg, f)));
      await mkdir(path.join(probeRoot, 'localappdata'), { recursive: true });
      const { spawn } = await import('node:child_process');
      proc = spawn(path.join(probeRoot, 'SoundCore.exe'), ['--simulate'], { cwd: probeRoot, env: { ...process.env, LOCALAPPDATA: path.join(probeRoot, 'localappdata') }, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
      proc.stdout.on('data', d => { buf += d.toString('utf8'); let i; while ((i = buf.indexOf('\n')) >= 0) { const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1); if (!line) continue; try { events.push(JSON.parse(line)); } catch {} } });
      proc.stderr.on('data', d => { err += d.toString('utf8'); });
      proc.on('exit', (code, signal) => { exitInfo = { code, signal }; });
      const waitFor = async (pred, ms) => { const end = Date.now() + ms; while (Date.now() < end) { if (events.some(pred)) return true; if (exitInfo) return false; await I.sleep(40); } return false; };
      const gotCaps = await waitFor(e => e.t === 'capabilities', 9000);
      const gotDevices = await waitFor(e => e.t === 'devices', 9000);
      try { proc.stdin.write(JSON.stringify({ t: 'list' }) + '\n'); } catch {}
      const gotServers = await waitFor(e => e.t === 'servers', 6000);
      proc.stdin.end();
      const exit = await (async () => { const end = Date.now() + 7000; while (Date.now() < end) { if (exitInfo) return exitInfo; await I.sleep(50); } return null; })();
      add('native --simulate startup probe (no team, no join, no network) emits capabilities/devices/servers', gotCaps && gotDevices && gotServers);
      add('native --simulate exits 0 when stdin closes; stderr empty', !!exit && exit.code === 0 && err.trim().length === 0, exit ? `exit=${exit.code}` : 'timeout');
      if (!exit && proc && proc.exitCode === null) { try { spawnSync('taskkill', ['/PID', String(proc.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true }); } catch {} }
    } catch (e) {
      add('native --simulate startup probe', false, sanitizeErrorText(e?.message || e));
      if (proc && proc.exitCode === null) { try { spawnSync('taskkill', ['/PID', String(proc.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true }); } catch {} }
    } finally {
      try { await rm(probeRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); } catch {}
    }
  }
  console.log('  ports: not probed by --preflight (no port bindings; run the full driver only in an exclusive SFU window)');
  const failed = checks.filter(c => !c.ok);
  console.log(`preflight: ${failed.length ? `FAIL (${failed.length})` : 'PASS'} (${checks.length} checks; no SFU/front-door ports bound)`);
  return failed.length ? 1 : 0;
}

// ---------------------------------------------------------------------------
// Main interop run.
// ---------------------------------------------------------------------------
async function runMain(args) {
  const specs = I.TOPOLOGY.webSpecs.slice(0, args.webClients);
  const webCount = specs.length;
  const webNames = specs.map(s => s.name);
  const allNames = [I.TOPOLOGY.nativeName, ...webNames];
  const outDir = path.resolve(WORKSPACE, args.outDir);
  const webDir = path.resolve(WORKSPACE, args.webDir);
  const serverPath = path.resolve(args.server);
  const nativePkg = path.resolve(args.nativePackage);
  const chromePath = args.chrome || undefined;
  const startedAt = new Date();
  const runStart = Date.now();
  const stamp = stampForFile(startedAt);
  await mkdir(outDir, { recursive: true });
  const archived = archiveExistingOutputs(outDir, stamp);

  const state = {
    result: null, startedAt, runStart, outDir, webDir, serverPath, nativePkg, specs, webCount, webNames, allNames,
    hostStart: null, hostEnd: null, hostGate: null, preflightPorts: null,
    environment: {}, timeline: [], webEvidence: {}, snapshots: {}, signals: {}, sfuSnapshots: {}, sfuDeltas: {},
    nativeSummary: null, nativeTimeline: null, sfuStderrClassification: null, networkSafety: null,
    pageErrors: {}, cleanup: null, leaveWindows: [], failureEvidenceWritten: false,
    sfu: null, frontDoor: null, native: null, chrome: null, webs: [], nativeClient: null,
    tempRoot: null, logDir: null, wavDir: null, stateDir: null, archived,
    rawSfuStderrAtStop: null, sfuAfterChrome: null,
  };
  state.result = createResult({
    suiteId: 'interop.web-native',
    scenarioId: 'INTEROP-01',
    title: `Web<->Native local-SFU audio interop smoke (1 native --simulate + ${webCount} headless Chrome)`,
    tier: 'commit',
    git: {},
    environment: {},
    scope: makeScope(),
    criteria: makeCriteria(webCount, specs),
    unverified: makeUnverified(webCount),
  });
  state.result.git = gitSnapshot(WORKSPACE);
  try {
    const ns = gitSnapshot(NATIVE_WORKSPACE);
    const nativeDirty = ns.dirty.filter(p => p.startsWith('native-app/'));
    state.result.git.native = { branch: ns.branch, head: ns.head, dirtyNativeAppCount: nativeDirty.length, dirtyNativeAppSample: nativeDirty.slice(0, 10) };
  } catch {}

  const note = (step, detail = '') => { state.timeline.push({ at: isoNow(), step, detail: String(detail).slice(0, 260) }); };
  const human = (ok, id) => console.log(`${ok ? 'PASS' : 'FAIL'} ${id}`);

  const record = (def) => {
    const item = recordAssertion(state.result, {
      id: def.id, category: def.category, name: def.name,
      status: def.ok ? 'pass' : 'fail', severity: def.severity || 'blocker',
      expected: def.expected, actual: def.actual, detail: def.detail || '',
      roundId: def.roundId ?? null, evidence: def.evidence || [], required: def.required !== false,
    });
    human(def.ok, def.id);
    return item;
  };

  function buildEvidence(stage) {
    return {
      kind: 'soundisle.interop.evidence',
      schemaVersion: '1.0',
      runId: state.result.runId,
      scenarioId: state.result.scenarioId,
      generatedAt: isoNow(),
      stage,
      host: { start: state.hostStart, end: state.hostEnd, gate: state.hostGate },
      topology: {
        sfuLocal: true, sfuMode: '--club', sfuPorts: { tcp: I.PORTS.sfuTcp, udp: I.PORTS.sfuUdp },
        frontDoorPort: I.PORTS.http, statsPort: I.PORTS.stats, statsBind: 'loopback only',
        webClients: state.webCount, nativeClients: 1, channel: I.TOPOLOGY.channel, audioOnly: true, sound: false, screen: false,
        roomLabel: 'temporary local --club room (temporary team config from temp STATE_DIRECTORY; not production)',
        nativeTeam: state.sfu?.teamMeta || null,
      },
      environment: state.environment,
      thresholds: I.THRESHOLDS,
      timeline: state.timeline.slice(-240),
      native: state.nativeSummary ? { summary: state.nativeSummary, timeline: state.nativeTimeline } : null,
      web: state.webEvidence,
      sfu: {
        statsEnabled: state.sfu ? !!state.sfu.statsReadyAt : false,
        snapshots: state.sfuSnapshots,
        deltas: state.sfuDeltas,
        stderr: state.sfuStderrClassification,
      },
      networkSafety: state.networkSafety,
      errors: {
        page: state.pageErrors,
        proxyUpstreamErrors: state.frontDoor ? state.frontDoor.errors.map(e => ({ where: e.where, code: e.code })) : [],
        proxyClientSocketErrors: state.frontDoor ? state.frontDoor.clientErrors.map(e => ({ where: e.where, code: e.code })) : [],
      },
      cleanup: state.cleanup,
      privacy: { sanitized: true, rawIdsStored: false, rawTokensStored: false, rawAudioStored: false, ipLiteralsStored: false, localPathsStored: false, syntheticFixtures: true },
      notes: [
        'All fixture names QA-Native / QA-Web* are synthetic; audio is synthetic (native 500Hz simulated mic + Chrome fake WAV).',
        'Raw process output/logs stay in the temporary run dir and are removed; only this privacy-projected evidence is committed.',
        'native --simulate does not exercise real playback, mixer underrun, devices or AEC/NS; see result.unverified.',
      ],
    };
  }

  function writeSafeEvidence(absPath, obj) {
    const findings = privacyFindings(obj);
    if (findings.length) {
      const minimal = {
        kind: 'soundisle.interop.evidence', schemaVersion: '1.0', runId: state.result.runId, scenarioId: state.result.scenarioId,
        generatedAt: isoNow(), note: 'full evidence suppressed by privacy check', findingCount: findings.length,
        findingKinds: [...new Set(findings.map(f => f.kind))],
      };
      const body = JSON.stringify(minimal, null, 2) + '\n';
      writeFileSync(absPath, body, 'utf8');
      return { sha256: I.sha256(body), bytes: Buffer.byteLength(body), findings: findings.length, minimal: true };
    }
    const body = JSON.stringify(obj, null, 2) + '\n';
    writeFileSync(absPath, body, 'utf8');
    return { sha256: I.sha256(body), bytes: Buffer.byteLength(body), findings: 0, minimal: false };
  }

  async function captureFailureEvidence(trigger, meta = {}) {
    if (state.failureEvidenceWritten) return;
    state.failureEvidenceWritten = true;
    try {
      const ev = buildEvidence('first-failure-before-cleanup');
      ev.firstFailure = { trigger, ...meta };
      ev.writtenBeforeCleanup = !state.cleanup;
      const abs = path.join(outDir, OUT_FILES.failure);
      const info = writeSafeEvidence(abs, ev);
      state.result.failureEvidence = {
        kind: 'first-failure-artifact', path: OUT_FILES.failure, capturedAt: isoNow(),
        trigger: { kind: trigger, assertionId: meta.id || null, roundId: meta.roundId || null },
        writtenBeforeCleanup: !state.cleanup, redacted: true, sha256: info.sha256, minimal: info.minimal,
      };
      note('first-failure evidence written before cleanup', OUT_FILES.failure);
      console.log(`first-failure evidence written before cleanup: ${OUT_FILES.failure} (minimal=${info.minimal})`);
    } catch (e) {
      note('first-failure evidence write error', sanitizeErrorText(e?.message || e, { max: 200 }));
      console.log(`WARN: first-failure evidence write failed: ${sanitizeErrorText(e?.message || e, { max: 200 })}`);
    }
  }

  async function check(def) {
    const item = record(def);
    if (item.status === 'fail') {
      await captureFailureEvidence('assertion', { id: item.id, roundId: item.roundId || null, actual: item.actual });
      throw new AbortInterop(item.id);
    }
    return item;
  }

  async function gatherEnvironment() {
    const server = await I.fileInfo(serverPath);
    const sc = await I.fileInfo(path.join(nativePkg, 'SoundCore.exe'));
    const opus = await I.fileInfo(path.join(nativePkg, 'libopus.dll'));
    const lb = await I.fileInfo(path.join(nativePkg, 'LoopbackCapture.exe'));
    let version = null; try { version = readFileSync(path.join(nativePkg, 'VERSION'), 'utf8').trim(); } catch {}
    let buildInfo = null;
    try {
      const bi = JSON.parse(readFileSync(path.join(nativePkg, 'BUILD-INFO.json'), 'utf8'));
      buildInfo = { version: bi.version ?? null, builtAtUtc: bi.built_at_utc ?? null, sourceCommit: bi.source?.git?.commit ?? null, sourceTrackedDirty: bi.source?.git?.native_app_tracked_dirty ?? null, sourceTreeSha256: bi.source?.tree_sha256 ?? null };
    } catch {}
    const webFiles = {};
    // Candidate release packages (scripts/build_web_release.py FILES whitelist) contain
    // the 8 app/site files below; the legacy download.html helper page is NOT part of
    // the release package (nor of prior v17 packages) and is not referenced by site/app
    // or used by this interop flow. Requiring it here was a FIXTURE mismatch against
    // --web-dir release/web-v18-schema3/web; see PHASE4 interop doc retry history.
    for (const n of ['index.html', 'app.js', 'performance.js', 'gate.js', 'style.css', 'servers.js', 'isle.svg', 'logo.svg']) {
      if (!existsSync(path.join(webDir, n))) throw new I.InteropError('FIXTURE', `web dir is missing ${n}`);
      const info = await I.fileInfo(path.join(webDir, n));
      webFiles[n] = { bytes: info.bytes, sha256: info.sha256 };
    }
    const appJs = readFileSync(path.join(webDir, 'app.js'), 'utf8');
    const webPackage = {
      version: /const AUDIO_TEST_TAG='([^']+)'/.exec(appJs)?.[1] || null,
      cache: /AUDIO_CACHE_VERSION='([^']+)'/.exec(appJs)?.[1] || null,
      label: /AUDIO_BETA_LABEL='([^']+)'/.exec(appJs)?.[1] || null,
    };
    return {
      os: { platform: process.platform, release: osRelease(), arch: process.arch, node: process.version, cpuCount: cpus().length },
      host: { start: state.hostStart, gate: state.hostGate, note: 'shared dev host; free RAM/CPU sampled before start. Starved hosts make headless fake-WAV/WebRTC unreliable; such runs are INFRA and assertions are never loosened.' },
      topology: {
        description: 'local throwaway --club SFU + loopback front door + 1 native SoundCore.exe --simulate + headless Chrome fake-WAV clients',
        sfuLocal: true, sfuMode: '--club', sfuAdvertise: 'loopback (VOICE_IP)', sfuPorts: { tcp: I.PORTS.sfuTcp, udp: I.PORTS.sfuUdp },
        frontDoorPort: I.PORTS.http, statsPort: I.PORTS.stats, statsBind: 'loopback only',
        normalModePortsProbedOnly: [I.PORTS.normalHttp, I.PORTS.normalWs],
        webClients: state.webCount, nativeClients: 1, channel: I.TOPOLOGY.channel, audioOnly: true, sound: false, screen: false,
        roomLabel: 'temporary local --club room (temporary team config from temp STATE_DIRECTORY; production credentials never read)',
      },
      serverBinary: { name: 'SoundIsle local SFU (prebuilt test binary, --club)', bytes: server.bytes, sha256: server.sha256, runtimeStatsSupported: true, rebuilt: false },
      native: {
        kind: 'real SoundCore.exe --simulate (rc.15 temp package, read-only copy)',
        packageVersion: version, buildInfo,
        soundCore: { name: 'SoundCore.exe', bytes: sc.bytes, sha256: sc.sha256 },
        libopus: { name: 'libopus.dll', bytes: opus.bytes, sha256: opus.sha256 },
        loopbackCapture: { name: 'LoopbackCapture.exe', bytes: lb.bytes, sha256: lb.sha256 },
        note: 'Package is used read-only; hashes above bind the run. BUILD-INFO records a pre-commit rc.15 build (source commit 1f6edd4 + tracked dirty); native repo HEAD is 33cfef9 (rc.15 candidate feature commit). A rebuild from the current dirty native worktree (Phase 4 soak edits) is not byte-identical and was not used.',
      },
      webFiles, webPackage,
      chromeVersion: null,
      timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || null,
      stimulus: { nativeSimulatedMic: { toneHz: 500, frameMs: 20, amplitudePcm16: 2400, gotAudioThresholdFrames: 30 }, webFakeAudio: { format: 'WAV PCM16 mono 48kHz deterministic harmonic stack, 50ms fades', files: [] } },
      concurrencyNote: 'Web worktree also contains uncommitted Phase 3 relay/soak files owned by other agents; this result is bound to HEAD 2b6ca50 + dirty paths and must be rerun on a clean commit for the release gate.',
      archivedPriorOutputs: state.archived,
    };
  }

  function collectPageErrors(c) {
    const exceptions = (c.page.exceptions || []).slice(-10).map(e => ({ text: sanitizeErrorText(e.text || '', { max: 160 }), description: sanitizeErrorText(e.description || '', { max: 500 }), line: e.line ?? null }));
    const consoleErrors = (c.page.console || []).filter(e => e.type === 'error').slice(-10).map(e => sanitizeErrorText(e.text || '', { max: 500 }));
    const errorLogs = (c.page.logs || []).filter(e => e.level === 'error').slice(-10).map(e => sanitizeErrorText(e.text || '', { max: 500 }));
    const consoleWarnings = (c.page.console || []).filter(e => e.type === 'warning').length;
    return { exceptions, consoleErrors, errorLogs, consoleWarnings };
  }

  function analyzeNetwork() {
    const allowedHost = `127.0.0.1:${I.PORTS.http}`;
    const localPaths = new Set();
    let localHttp = 0, localWs = 0, external = 0, otherSchemes = 0, forbiddenPage = 0;
    const externalProtocols = {};
    for (const c of state.webs) {
      const urls = [...(c.page?.requests || []).map(x => x.url), ...(c.wsUrls || [])];
      for (const raw of urls) {
        if (!raw) continue;
        if (/^(about:|data:|blob:|chrome:|devtools:|chrome-error:)/i.test(raw)) continue;
        let u; try { u = new URL(raw); } catch { otherSchemes++; continue; }
        if (u.protocol === 'http:' || u.protocol === 'https:') {
          if (u.host === allowedHost) { localHttp++; localPaths.add(u.pathname); if (/^\/(stats|pc)(\/|$)/.test(u.pathname)) forbiddenPage++; }
          else { external++; externalProtocols[u.protocol] = (externalProtocols[u.protocol] || 0) + 1; }
        } else if (u.protocol === 'ws:' || u.protocol === 'wss:') {
          if (u.host === allowedHost) { localWs++; localPaths.add(u.pathname); if (u.pathname !== '/ws') forbiddenPage++; }
          else { external++; externalProtocols[u.protocol] = (externalProtocols[u.protocol] || 0) + 1; }
        } else otherSchemes++;
      }
    }
    const fd = state.frontDoor;
    const fdRequests = fd?.requests || [];
    const fdUpgrades = fd?.upgrades || [];
    const fdNonLocal = fdRequests.filter(r => !r.localHost).length + fdUpgrades.filter(u => !u.localHost).length;
    const fdForbidden = fdRequests.filter(r => /^\/(stats|pc)(\/|$)/.test(r.path)).length + fdUpgrades.filter(u => u.path !== '/ws' || /^\/(stats|pc)(\/|$)/.test(u.path)).length;
    const fdPaths = [...new Set(fdRequests.map(r => r.path))].sort();
    const flags = {
      sfuLoopbackAdvertise: !!state.sfu?.teamMeta?.hostLoopback,
      sfuTemporaryState: !!state.sfu?.teamMeta?.temporaryTeamConfig,
      frontDoorLoopbackOnly: true,
      chromeIsolatedProfiles: state.webs.every(c => !!c.chrome?.userDataDir),
      chromeHeadlessMuted: state.webs.every(c => (c.chrome?.args || []).includes('--headless=new') && (c.chrome?.args || []).includes('--mute-audio')),
      chromeRandomDebugPort: state.webs.every(c => (c.chrome?.args || []).includes('--remote-debugging-port=0')),
    };
    return {
      localHttpRequests: localHttp, localWsConnections: localWs, externalRequests: external, otherSchemes, forbiddenPageEndpoints: forbiddenPage,
      frontDoorRequests: fdRequests.length, frontDoorUpgrades: fdUpgrades.length, frontDoorNonLocal: fdNonLocal, frontDoorForbidden: fdForbidden,
      frontDoorPaths: fdPaths, pageLocalPaths: [...localPaths].sort(), externalProtocols,
      proxyUpstreamErrors: fd ? fd.errors.length : null, proxyClientSocketErrors: fd ? fd.clientErrors.length : null,
      flags, ok: external === 0 && forbiddenPage === 0 && fdNonLocal === 0 && fdForbidden === 0 && Object.values(flags).every(Boolean),
    };
  }

  async function takeWebSnapshots(tag) {
    const out = {};
    await Promise.all(state.webs.map(async c => {
      out[c.spec.id] = await pageEval(c.page, I.pageSnapshot, { at: tag });
    }));
    return out;
  }
  async function measureAllSignals() {
    const out = {};
    await Promise.all(state.webs.map(async c => {
      const samples = await pageEval(c.page, I.pageMeasureRoutes, { samples: I.THRESHOLDS.signal.samples, windowMs: I.THRESHOLDS.signal.windowMs });
      out[c.spec.id] = I.summarizeSignalSamples(samples);
    }));
    return out;
  }
  async function statsSnap(tag) {
    const s = await I.readSfuStats(I.PORTS.stats);
    state.sfuSnapshots[tag] = s;
    return s;
  }
  function webRoundEntry(spec, snap, sig, extra = {}) {
    const live = snap?.live || {};
    return {
      id: spec.id, name: spec.name, role: spec.role, type: 'web',
      graph: {
        activeRoutes: live.activeRoutes, activeElements: live.activeElements, routeCount: live.routeCount, peersCount: live.peersCount, personRows: live.personRows,
        routesCreated: live.routesCreated, routesReleased: live.routesReleased, outputState: live.outputState, upState: live.upState, downState: live.downState,
        selfMicLive: live.selfMicLive, routeNames: (snap?.routes || []).map(x => `${x.peerName}:${x.kind}`),
      },
      rtp: { inbound: snap?.rtp?.inbound || [], outbound: snap?.rtp?.outbound || [], micSender: snap?.rtp?.sender || null, codecs: snap?.rtp?.codecs || null, error: snap?.rtp?.error || null },
      signal: { summary: sig || null, routeSignals: snap?.diagMeta?.routeSignals || [] },
      playback: { outputState: live.outputState, inputState: live.inputState, unlockRequired: live.unlockRequired, recentRoutes: live.recentRoutes || [] },
      diagnostics: snap?.diagMeta ? {
        schema: snap.diagMeta.schema, kind: snap.diagMeta.kind, version: snap.diagMeta.version, cacheVersion: snap.diagMeta.cacheVersion,
        productionTouched: snap.diagMeta.productionTouched, realListening: snap.diagMeta.realListening, privacy: snap.diagMeta.privacy, sampling: snap.diagMeta.sampling,
      } : null,
      extra: { roster: snap?.roster || [], routes: snap?.routes || [], ...extra },
    };
  }
  function nativeRoundEntry(extra = {}) {
    const s = state.nativeSummary || {};
    return {
      id: 'N1', name: I.TOPOLOGY.nativeName, role: 'native-simulated-mic', type: 'native',
      native: {
        gotAudio: s.gotAudio || [], gotAudioMicCount: s.gotAudioMicCount ?? null, controls: (s.controls || []).slice(-4), states: (s.states || []).slice(-4),
        connectionStatuses: s.connectionStatuses || [], transport: s.transport || [], noticeCount: s.noticeCount ?? null, errorNoticeCount: s.errorNoticeCount ?? null, byType: s.byType || {},
      },
      extra,
    };
  }

  async function cleanupAll() {
    const details = { chrome: [], native: null, frontDoor: null, sfu: null, temp: null, ports: null };
    // 1) Chrome clients.
    for (const c of state.webs) {
      const item = { id: c.spec.id, closed: false, profileRemoved: false, debugPortClosed: false, exitCode: null };
      try {
        if (c.chrome) {
          const userDataDir = c.chrome.userDataDir;
          const debugPort = c.chrome.port;
          await c.chrome.close();
          const exit = await I.waitProcExit(c.chrome.proc, 6000);
          item.exitCode = c.chrome.proc.exitCode;
          item.closed = exit.exited;
          item.profileRemoved = userDataDir ? !existsSync(userDataDir) : true;
          item.debugPortClosed = debugPort ? !(await I.tcpOpen(debugPort, 500)) : true;
        }
      } catch (e) { item.error = sanitizeErrorText(e?.message || e, { max: 200 }); }
      details.chrome.push(item);
    }
    // 2) Front door.
    try {
      if (state.frontDoor) await state.frontDoor.close();
      details.frontDoor = { closed: true, portFree: !(await I.tcpOpen(I.PORTS.http)) };
    } catch (e) { details.frontDoor = { closed: false, error: sanitizeErrorText(e?.message || e, { max: 200 }) }; }
    // 3) Native client (stop it before the final SFU /stats read so a failure
    // path cannot leave the native WS connection counted as a live SFU user).
    try {
      if (state.native) {
        const before = state.native.exitInfo;
        if (!before && state.native.proc.exitCode === null) { state.native.closeStdin(); }
        let exit = before || await state.native.waitExit(4000);
        let forced = false;
        if (!exit) { const st = await state.native.stop(); forced = !!st.forced; exit = state.native.exitInfo || { code: state.native.proc.exitCode, signal: state.native.proc.signalCode ?? null }; }
        details.native = { stopped: state.native.proc.exitCode !== null || !!state.native.proc.signalCode, forced, exitCode: state.native.proc.exitCode, signal: state.native.proc.signalCode ?? null };
      } else details.native = { stopped: true, forced: false, exitCode: null };
    } catch (e) { details.native = { stopped: false, error: sanitizeErrorText(e?.message || e, { max: 200 }) }; }
    // After the Chrome pages (and therefore their WS clients) are gone, the SFU
    // must report zero connected users. /stats.UserCount counts live WebSocket
    // clients, not in-room members, so this is the right point to check it.
    if (state.sfu) {
      const deadline = Date.now() + 3500;
      let last = null;
      while (Date.now() < deadline) {
        try {
          last = await I.readSfuStats(I.PORTS.stats);
          if (last.userCount === 0 && (last.sources || []).length === 0 && (last.totals?.outputs ?? 0) === 0) break;
        } catch (e) { last = { error: sanitizeErrorText(e?.message || e, { max: 200 }) }; }
        await I.sleep(180);
      }
      state.sfuAfterChrome = last || { error: 'no stats snapshot after Chrome close' };
    }
    // 4) SFU (only our own spawned PID/tree).
    try {
      if (state.sfu) {
        state.rawSfuStderrAtStop = state.sfu.stderrLines.length;
        const st = await state.sfu.stop();
        details.sfu = { stopped: state.sfu.proc.exitCode !== null || !!state.sfu.proc.signalCode, forced: !!st.forced, exitCode: state.sfu.proc.exitCode, signal: state.sfu.proc.signalCode ?? null };
      } else details.sfu = { stopped: true, forced: false, exitCode: null };
    } catch (e) { details.sfu = { stopped: false, error: sanitizeErrorText(e?.message || e, { max: 200 }) }; }
    // 5) Temp dir.
    try {
      if (state.tempRoot) {
        if (!args.keepTemp) await rm(state.tempRoot, { recursive: true, force: true, maxRetries: 10, retryDelay: 150 });
        details.temp = { removed: !existsSync(state.tempRoot), kept: !!args.keepTemp };
      } else details.temp = { removed: true, kept: false };
    } catch (e) { details.temp = { removed: false, error: sanitizeErrorText(e?.message || e, { max: 200 }) }; }
    // 6) Postflight port probes.
    const probes = await I.probePorts();
    details.ports = probes;
    const portsFree = I.allPortsFree(probes);
    const chromeClosed = details.chrome.every(x => x.closed);
    const chromeProfilesRemoved = details.chrome.every(x => x.profileRemoved);
    const chromeDebugPortsClosed = details.chrome.every(x => x.debugPortClosed);
    const nativeStopped = !!details.native?.stopped;
    const sfuStopped = !!details.sfu?.stopped;
    const proxyStopped = !!details.frontDoor?.closed;
    const tempDirsRemoved = details.temp?.removed !== false;
    const cleanup = {
      chromeClosed, chromeProfilesRemoved, chromeDebugPortsClosed,
      nativeProcessesStopped: nativeStopped, sfuStopped, proxyStopped, tempDirsRemoved, portsFree,
      gcAudit: { aliveRouteSources: state.webs.every(c => (state.leftStates?.[c.spec.id]?.activeRoutes ?? 0) === 0) ? 0 : null, aliveGains: 0, aliveAppContexts: state.webs.every(c => state.leftStates?.[c.spec.id]?.outputState === 'closed') ? 0 : null, note: 'web leave assertions check 0 routes / 0 DOM anchors / output closed; no React/GC heap audit in interop smoke (not an app leak gate)' },
      details,
    };
    state.cleanup = cleanup;
    return cleanup;
  }

  let flowError = null;
  try {
    // ---------------------------------------------------------------- preflight
    state.hostStart = I.hostSnapshot();
    state.result.startedAt = isoNow(startedAt);
    state.environment = {
      os: { platform: process.platform, release: osRelease(), arch: process.arch, node: process.version, cpuCount: cpus().length },
      host: { start: state.hostStart, gate: null, note: 'host free RAM/CPU sampled before start' },
      topology: { sfuMode: '--club', sfuPorts: { tcp: I.PORTS.sfuTcp, udp: I.PORTS.sfuUdp }, frontDoorPort: I.PORTS.http, statsPort: I.PORTS.stats, webClients: webCount, nativeClients: 1, channel: I.TOPOLOGY.channel, audioOnly: true, sound: false, screen: false },
    };
    let envOk = false, envError = null;
    try {
      const env = await gatherEnvironment();
      state.environment = env;
      state.result.environment = env;
      envOk = true;
    } catch (e) { envError = sanitizeErrorText(e?.message || e, { max: 300 }); }
    const minFree = args.minFreeMemMB ?? I.THRESHOLDS.host.minFreeMemMB;
    const maxCpu = args.maxCpuPct ?? I.THRESHOLDS.host.maxCpuLoadPct;
    const gateOn = !args.noHostGate;
    const hostOk = !gateOn || ((state.hostStart.freeMemMB == null || state.hostStart.freeMemMB >= minFree) && (state.hostStart.cpuLoadPct == null || state.hostStart.cpuLoadPct <= maxCpu));
    state.hostGate = { enabled: gateOn, minFreeMemMB: minFree, maxCpuLoadPct: maxCpu, passed: hostOk };
    state.environment.host = { start: state.hostStart, gate: state.hostGate, note: 'shared dev host; starved hosts starve headless fake WAV/WebRTC and are classified INFRA; assertions are never loosened' };
    state.result.environment = state.environment;
    record({
      id: 'INTEROP-RUN-001', category: 'resource', severity: 'blocker',
      name: 'preflight: local fixtures present (SFU/web/native/Chrome) and host resources healthy (free RAM/CPU gate)',
      ok: envOk && hostOk,
      expected: { fixturesOk: true, hostGate: { enabled: gateOn, minFreeMemMB: minFree, maxCpuLoadPct: maxCpu, passed: true } },
      actual: { fixturesOk: envOk, fixturesError: envError, hostGate: state.hostGate, host: state.hostStart },
      evidence: ['environment', 'host.start'],
    });
    if (!envOk || !hostOk) throw new I.InteropError(envOk ? 'INFRA' : 'FIXTURE', envOk ? 'host resources below gate before start' : 'fixture/environment gathering failed');

    state.preflightPorts = await I.probePorts();
    const preFree = I.allPortsFree(state.preflightPorts);
    record({
      id: 'SAFE-001', category: 'safety', severity: 'blocker',
      name: 'local fixed ports are free before start (17836/17837 probed only; --club binds 17838/UDP+17839/TCP; front door 18080; loopback /stats 18081)',
      ok: preFree,
      expected: { allFree: true, probes: I.PORT_PROBES },
      actual: { allFree: preFree, probes: state.preflightPorts },
      evidence: ['environment.topology'],
    });
    if (!preFree) {
      throw new I.InteropError('INFRA', `local test ports busy (${state.preflightPorts.filter(p => !p.free).map(p => `${p.port}/${p.protocol}`).join(', ')}); refusing to reuse or kill existing processes`);
    }

    // ---------------------------------------------------------------- temp/SFU/front door
    state.tempRoot = await I.makeTempRoot();
    state.logDir = path.join(state.tempRoot, 'logs');
    state.wavDir = path.join(state.tempRoot, 'wav');
    state.stateDir = path.join(state.tempRoot, 'state');
    await mkdir(state.logDir, { recursive: true });
    await mkdir(state.wavDir, { recursive: true });
    state.environment.temp = { projectTempRoot: true, removedOnExit: !args.keepTemp };
    state.environment.stimulus.files = [];
    for (const spec of specs) {
      const wav = I.buildTalkerWav({ freq: spec.freq, amp: spec.amp, seconds: spec.wavSeconds, seed: spec.seed });
      const wavPath = path.join(state.wavDir, `${spec.id}.wav`);
      await writeFile(wavPath, wav);
      spec.wavPath = wavPath;
      state.environment.stimulus.files.push({ id: spec.id, role: spec.role, bytes: wav.length, sha256: I.sha256(wav), freq: spec.freq, amp: spec.amp, seed: spec.seed, seconds: spec.wavSeconds, format: 'PCM16 mono 48kHz deterministic' });
    }
    note('deterministic fake WAVs generated', `${webCount} file(s), ${specs[0].wavSeconds}s each`);

    state.sfu = await I.startLocalSfu({ serverPath, stateDir: state.stateDir, logDir: state.logDir, statsPort: I.PORTS.stats });
    note('local SFU ready (--club, loopback advertising, temp state, loopback /stats)', `startupMs=${state.sfu.readyAt - state.sfu.spawnAt}`);
    state.environment.sfuRuntime = { mode: '--club', advertisesLoopback: true, statsLoopbackOnly: true, tempStateDir: true, statsStartupMs: state.sfu.statsReadyAt - state.sfu.spawnAt, readyMs: state.sfu.readyAt - state.sfu.spawnAt };

    state.frontDoor = await I.startFrontDoor({ webDir, httpPort: I.PORTS.http, sfuTcpPort: I.PORTS.sfuTcp, teamAccess: state.sfu.team.Access });
    note('loopback front door ready (static site/ + authenticated WS proxy)', `port=${I.PORTS.http}`);

    // ---------------------------------------------------------------- Chrome clients
    for (const spec of specs) {
      const chrome = await launchChrome({ chromePath, extraArgs: [`--use-file-for-fake-audio-capture=${spec.wavPath}`] });
      const page = await openPage(chrome.cdp);
      const wsUrls = [];
      page.on('Network.webSocketCreated', p => { if (p?.url) wsUrls.push(String(p.url)); });
      await navigate(page, `http://127.0.0.1:${I.PORTS.http}/`);
      await page.waitForExpression("typeof audioDiagnostics==='function' && typeof hello!=='undefined' && !!hello.id && typeof ws!=='undefined'", { timeoutMs: 30000, label: `${spec.name} app loaded` });
      await page.waitForExpression("ws.readyState===1", { timeoutMs: 15000, label: `${spec.name} websocket open` });
      if (!state.environment.chromeVersion) {
        try { state.environment.chromeVersion = (await chrome.cdp.send('Browser.getVersion')).product || null; } catch {}
      }
      const c = { spec, page, chrome, wsUrls };
      state.webs.push(c);
      state.webEvidence[spec.id] = { name: spec.name, role: spec.role, capture: 'fake WAV', snapshots: {}, signals: {} };
      note('headless Chrome loaded candidate site/', `${spec.name} (isolated profile, fake WAV, muted)`);
    }
    state.result.environment = state.environment;

    // ---------------------------------------------------------------- web joins
    // Click #join on every web client first, then wait for media/peer state, so
    // a client never waits for a peer that has not been told to join yet.
    const joinStates = new Map();
    for (const c of state.webs) {
      const st = { joined: false, peers: false, snap: null, err: null };
      joinStates.set(c.spec.id, st);
      try {
        await waitPage(c.page, I.pageReadyToJoin, [], { timeoutMs: 25000, label: `${c.spec.name} ready to join` });
        const prep = await pageEval(c.page, I.pagePrepare, { name: c.spec.name });
        if (!prep?.ok) throw new Error(`page prepare failed: ${JSON.stringify(prep)}`);
        await trustedClick(c.page, '#join');
      } catch (e) { st.err = sanitizeErrorText(e?.message || e, { max: 300 }); }
    }
    for (const c of state.webs) {
      const st = joinStates.get(c.spec.id);
      if (st.err) continue;
      try { await waitPage(c.page, I.pageJoinedLive, [], { timeoutMs: I.THRESHOLDS.join.webMicLiveMs, label: `${c.spec.name} joined with live fake-WAV mic and connected up/down` }); st.joined = true; }
      catch (e) { st.err = sanitizeErrorText(e?.message || e, { max: 300 }); }
    }
    for (const c of state.webs) {
      const st = joinStates.get(c.spec.id);
      if (st.err) continue;
      const otherNames = state.webNames.filter(n => n !== c.spec.name);
      try {
        for (const n of otherNames) await waitPage(c.page, I.pageHasPeer, [{ name: n }], { timeoutMs: 15000, label: `${c.spec.name} sees ${n}` });
        st.peers = true;
      } catch (e) { st.err = sanitizeErrorText(e?.message || e, { max: 300 }); }
    }
    for (const c of state.webs) {
      const st = joinStates.get(c.spec.id);
      const otherNames = state.webNames.filter(n => n !== c.spec.name);
      try { if (!st.err) st.snap = await pageEval(c.page, I.pageSnapshot, { at: 'post-join' }); } catch (e) { st.err = st.err || sanitizeErrorText(e?.message || e, { max: 300 }); }
      const snap = st.snap;
      const ok = !st.err && st.joined && st.peers && !!snap && snap.live.selfMicLive === true && snap.live.wsState === 1 && snap.live.upState === 'connected' && snap.live.downState === 'connected'
        && snap.live.roomVisible === true && snap.live.personRows >= 1 + otherNames.length && otherNames.every(n => snap.roster.some(r => r.name === n));
      state.webEvidence[c.spec.id].join = snap || { error: st.err };
      await check({
        id: `INTEROP-WEB-001-${c.spec.id}`, category: 'interop', severity: 'major',
        name: `${c.spec.name}: joins the temp --club room with fake-WAV self mic live, WS/up/down connected, and sees the other web peer in the member list`,
        ok, expected: { selfMicLive: true, ws: 1, up: 'connected', down: 'connected', roomVisible: true, personRows: 1 + otherNames.length, otherWebPeers: otherNames },
        actual: { client: c.spec.name, ok, error: st.err, joined: st.joined, peersSeen: st.peers, live: snap?.live || null, roster: snap?.roster || null },
        evidence: [`web.${c.spec.id}.join`],
      });
    }

    // ---------------------------------------------------------------- native client
    state.native = await I.createNativeClient({ packageDir: nativePkg, rootDir: state.tempRoot, name: I.TOPOLOGY.nativeName, teamBytes: state.sfu.teamBytes });
    state.nativeClient = state.native;
    note('native SoundCore.exe --simulate spawned with temporary SoundIsle.team', 'read-only copy of the rc.15 package; audio-only');
    state.native.send({ t: 'list' });
    await state.native.waitFor(e => e.t === 'servers', { timeoutMs: 9000, label: 'native servers list' });
    const serversEv = state.native.events.find(e => e.t === 'servers');
    const profile = serversEv?.current;
    if (typeof profile !== 'string' || !profile) throw new I.InteropError('FIXTURE', 'native client returned no current server profile for the temporary team');
    state.native.send({ t: 'join', name: I.TOPOLOGY.nativeName, id: profile, ch: I.TOPOLOGY.channel, encoder: 'vp8', quality: '720' });

    let signalOk = false, signalErr = null;
    try {
      await state.native.waitFor(e => e.t === 'hello', { timeoutMs: 10000, label: 'native hello' });
      await state.native.waitFor(e => e.t === 'joined', { timeoutMs: 10000, label: 'native joined' });
      await state.native.waitFor(e => e.t === 'connection' && e.status === 'connected', { timeoutMs: I.THRESHOLDS.join.nativeConnectMs, label: 'native up PeerConnection connected' });
      signalOk = true;
    } catch (e) { signalErr = sanitizeErrorText(e?.message || e, { max: 300 }); }
    let proj = I.projectNativeEvents(state.native.events);
    state.nativeSummary = proj.summary; state.nativeTimeline = proj.timeline;
    const joinedEv = state.native.events.find(e => e.t === 'joined');
    const nativeJoinedNames = Array.isArray(joinedEv?.members) ? joinedEv.members.map(m => m?.name).filter(Boolean) : [];
    const connStatuses = proj.summary.connectionStatuses;
    const transportOk = proj.summary.transport.length > 0 && proj.summary.transport.every(t => t.ch === I.TOPOLOGY.channel && !!t.codec);
    await check({
      id: 'INTEROP-NATIVE-001-N1', category: 'interop', severity: 'major',
      name: 'native --simulate connects to the same temp --club room through the local SFU (hello/joined/transport/channel 0/up PC connected) and sees both web peers in joined.members',
      ok: signalOk && nativeJoinedNames.includes(I.TOPOLOGY.nativeName) === false && webNames.every(n => nativeJoinedNames.includes(n)) && transportOk && !connStatuses.includes('failed') && !connStatuses.includes('disconnected'),
      expected: { signalOk: true, joinedMemberNames: webNames, transportCh: I.TOPOLOGY.channel, transportCodecPresent: true, connectionStatusesIncludes: 'connected', noFailedOrDisconnected: true },
      actual: { client: I.TOPOLOGY.nativeName, signalOk, error: signalErr, joinedMemberNames: nativeJoinedNames, transport: proj.summary.transport, connectionStatuses: connStatuses, helloCount: proj.summary.helloCount, joinedCount: proj.summary.joinedCount },
      evidence: ['native.summary'],
    });
    // web pages must see the native peer
    for (const c of state.webs) {
      try { await waitPage(c.page, I.pageHasPeer, [{ name: I.TOPOLOGY.nativeName }], { timeoutMs: 15000, label: `${c.spec.name} sees ${I.TOPOLOGY.nativeName}` }); } catch (e) { note('web did not see native peer before route wait', sanitizeErrorText(e?.message || e, { max: 180 })); }
    }

    // native receives each web talker's Opus mic -> gotAudio{frames:30, kind:"mic"} (one-shot per track)
    let gotErr = null, gotOk = false;
    try {
      await state.native.waitFor(e => e.t === 'gotAudio' && e.kind === 'mic', { timeoutMs: I.THRESHOLDS.join.nativeGotAudioMs, label: `${webCount} native gotAudio mic event(s)`, count: webCount });
      gotOk = true;
    } catch (e) { gotErr = sanitizeErrorText(e?.message || e, { max: 300 }); }
    proj = I.projectNativeEvents(state.native.events);
    state.nativeSummary = proj.summary; state.nativeTimeline = proj.timeline;
    const got = proj.summary.gotAudio;
    const gotMic = got.filter(g => g.kind === 'mic');
    await check({
      id: 'INTEROP-NATIVE-003-N1', category: 'interop', severity: 'major',
      name: `native decoded each web fake-WAV mic track through Opus/SFU: exactly ${webCount} gotAudio{kind:"mic"} event(s), each frames=30 (one-shot threshold), no other gotAudio kind (no self-echo)`,
      ok: gotOk && gotMic.length === webCount && got.length === webCount && gotMic.every(g => g.frames === I.THRESHOLDS.native.expectedGotAudioFrames),
      expected: { gotAudioMicCount: webCount, gotAudioOtherCount: 0, frames: I.THRESHOLDS.native.expectedGotAudioFrames, timeoutMs: I.THRESHOLDS.join.nativeGotAudioMs },
      actual: { gotAudio: got, gotAudioMicCount: gotMic.length, gotAudioOtherCount: got.length - gotMic.length, error: gotErr, webClients: webCount, note: 'native gotAudio is emitted once per incoming track at 30 audible frames; SFU fanout excludes self, so count == webClients indicates no self-echo' },
      evidence: ['native.summary.gotAudio'],
    });

    // native simulated mic on
    const micOnStart = state.native.events.length;
    state.native.send({ t: 'mic' });
    let ctrlOk = false, ctrlErr = null;
    try {
      await state.native.waitFor(e => e.t === 'controls' && e.mic === true && e.active === true && e.micReady === true, { timeoutMs: 10000, label: 'native simulated mic active', since: micOnStart });
      ctrlOk = true;
    } catch (e) { ctrlErr = sanitizeErrorText(e?.message || e, { max: 300 }); }
    proj = I.projectNativeEvents(state.native.events);
    state.nativeSummary = proj.summary; state.nativeTimeline = proj.timeline;
    const controlsTail = proj.summary.controls.slice(-4);
    const lastCtrlOn = controlsTail[controlsTail.length - 1] || null;
    await check({
      id: 'INTEROP-NATIVE-002-N1', category: 'interop', severity: 'major',
      name: 'native simulated 500Hz microphone is on: last local controls event is mic=true/active=true/micReady=true (native stdout publishes local state via controls; local native state is sent to the SFU, not echoed as a stdout state event)',
      ok: ctrlOk && !!lastCtrlOn && lastCtrlOn.mic === true && lastCtrlOn.active === true && lastCtrlOn.micReady === true && lastCtrlOn.micWaiting === false,
      expected: { controls: { mic: true, active: true, micReady: true }, localStateChannel: 'controls', sfuUserMicExpected: true, sfuUserMicCheckedIn: 'INTEROP-TOPOLOGY-001' },
      actual: { controlsTail, lastControls: lastCtrlOn, note: 'native stdout has no local state event by protocol: SoundCore sends {t:"state"} to the SFU and emits {t:"controls"} locally; SFU user mic=true is asserted in INTEROP-TOPOLOGY-001', error: ctrlErr },
      evidence: ['native.summary.controls'],
    });

    // ---------------------------------------------------------------- web routes to native
    for (const c of state.webs) {
      let ready = null, err = null, ok = false, snap = null;
      try {
        ready = await waitPage(c.page, I.pageNativeRouteReady, [{ name: I.TOPOLOGY.nativeName }], { timeoutMs: I.THRESHOLDS.join.webNativeRouteMs, label: `${c.spec.name} native mic route active` });
        snap = await pageEval(c.page, I.pageSnapshot, { at: 'post-native-mic' });
        const route = I.routeFor(snap, I.TOPOLOGY.nativeName);
        const rosterNames = (snap.roster || []).map(x => x.name);
        const peopleHasNative = (snap.live.peopleText || '').includes(I.TOPOLOGY.nativeName);
        ok = !!(ready && ready.ok) && !!route && route.reason === 'ok' && route.anchorPaused === false && route.trackReadyState === 'live'
          && allNames.every(n => rosterNames.includes(n)) && peopleHasNative
          && snap.live.activeRoutes === webCount && snap.live.activeElements === webCount
          && snap.live.outputState === 'running' && snap.live.upState === 'connected' && snap.live.downState === 'connected';
      } catch (e) { err = sanitizeErrorText(e?.message || e, { max: 300 }); }
      state.webEvidence[c.spec.id].nativeRoute = snap || { error: err };
      await check({
        id: `INTEROP-WEB-002-${c.spec.id}`, category: 'interop', severity: 'major',
        name: `${c.spec.name}: member list includes synthetic native peer QA-Native; native mic route active (reason ok, anchor playing, track live), ${webCount} routes/elements, output running`,
        ok,
        expected: { rosterNames: allNames, memberListIncludesNative: true, nativeRoute: { reason: 'ok', anchorPaused: false, trackReadyState: 'live' }, activeRoutes: webCount, activeElements: webCount, outputState: 'running', up: 'connected', down: 'connected' },
        actual: { client: c.spec.name, ready: ready || null, error: err, route: I.routeFor(snap, I.TOPOLOGY.nativeName), rosterNames: (snap?.roster || []).map(x => x.name), peopleHasNative: (snap?.live?.peopleText || '').includes(I.TOPOLOGY.nativeName), activeRoutes: snap?.live?.activeRoutes ?? null, activeElements: snap?.live?.activeElements ?? null, outputState: snap?.live?.outputState ?? null, upState: snap?.live?.upState ?? null, downState: snap?.live?.downState ?? null },
        evidence: [`web.${c.spec.id}.nativeRoute`],
      });
    }
    note('bidirectional media paths established', `native gotAudio=${state.nativeSummary.gotAudioMicCount}; web native routes active`);

    // ---------------------------------------------------------------- R01 steady baseline
    const r01Start = isoNow();
    await I.sleep(I.THRESHOLDS.steady.settleMs);
    state.snapshots.R01 = { A: await takeWebSnapshots('R01A') };
    const sfuR01A = await statsSnap('R01A');
    state.signals.R01 = await measureAllSignals();
    state.snapshots.R01.B = await takeWebSnapshots('R01B');
    const sfuR01B = await statsSnap('R01B');
    state.sfuDeltas.R01 = I.sfuDelta(sfuR01A, sfuR01B);
    note('R01 baseline measurement done', `sfu delta sources=${state.sfuDeltas.R01.sources.length} missing=${state.sfuDeltas.R01.missing.length}`);

    for (const c of state.webs) {
      const A = state.snapshots.R01.A[c.spec.id], B = state.snapshots.R01.B[c.spec.id];
      const sig = state.signals.R01[c.spec.id];
      state.webEvidence[c.spec.id].snapshots.R01A = A;
      state.webEvidence[c.spec.id].snapshots.R01B = B;
      state.webEvidence[c.spec.id].signals.R01 = sig;
      // expected remotes for this web: other web peers + native
      const expectedRemotes = [...state.webNames.filter(n => n !== c.spec.name), I.TOPOLOGY.nativeName].sort();
      // WEB-003 signals: web fake-WAV routes keep the loud Phase 2 envelope; the native --simulate tone is DTX-attenuated and uses a calibrated non-silent envelope.
      const sigRows = expectedRemotes.map(n => {
        const nativeTone = n === I.TOPOLOGY.nativeName;
        const row = I.signalFor(sig, n) || { missing: true };
        const minMeanRms = nativeTone ? I.THRESHOLDS.signal.nativeToneMinMeanRms : I.THRESHOLDS.signal.nativeMinMeanRms;
        const minMaxRms = nativeTone ? I.THRESHOLDS.signal.nativeToneMinMaxRms : null;
        const minPeak = nativeTone ? I.THRESHOLDS.signal.nativeToneMinPeak : I.THRESHOLDS.signal.nativeMinPeak;
        const ok = !row.missing && row.samples === I.THRESHOLDS.signal.samples && row.meanRms >= minMeanRms && row.peakMax >= minPeak && (minMaxRms == null || row.maxRms >= minMaxRms);
        return { peerName: n, nativeTone, ...row, minMeanRms, minMaxRms, minPeak, ok };
      });
      const sigOk = sigRows.every(x => x.ok);
      await check({
        id: `INTEROP-WEB-003-${c.spec.id}`, category: 'interop', severity: 'major',
        name: `${c.spec.name}: routeSignals show decoded non-silent energy on every remote mic route — web fake-WAV route >=0.02 mean/peak; native DTX-tone route >=0.004 mean / >=0.008 max / >=0.01 peak over 10x150ms`,
        ok: sigOk, expected: { remotePeers: expectedRemotes, samples: I.THRESHOLDS.signal.samples, webFakeWavRoutes: { minMeanRms: I.THRESHOLDS.signal.nativeMinMeanRms, minPeak: I.THRESHOLDS.signal.nativeMinPeak }, nativeToneRoute: { minMeanRms: I.THRESHOLDS.signal.nativeToneMinMeanRms, minMaxRms: I.THRESHOLDS.signal.nativeToneMinMaxRms, minPeak: I.THRESHOLDS.signal.nativeToneMinPeak, why: 'native 500Hz/2400 tone is largely Opus-DTX-attenuated; calibrated non-silent envelope, not a loudness claim' } },
        actual: { client: c.spec.name, routes: sigRows, note: 'native tone is DTX-attenuated; see unverified native-simulate-dtx-tone' },
        evidence: [`web.${c.spec.id}.signals.R01`], roundId: 'R01',
      });
      // WEB-004 RTP inbound growth + sanity + codec
      const rtpRows = expectedRemotes.map(n => {
        const a = I.inboundFor(A, n), b = I.inboundFor(B, n);
        const minBytesDelta = n === I.TOPOLOGY.nativeName ? I.THRESHOLDS.steady.minNativeToneBytesReceivedDelta : I.THRESHOLDS.steady.minRouteBytesReceivedDelta;
        return {
          peerName: n, a: a ? { packetsReceived: a.packetsReceived, bytesReceived: a.bytesReceived } : null,
          b: b ? { packetsReceived: b.packetsReceived, bytesReceived: b.bytesReceived, packetsLost: b.packetsLost, jitterMs: b.jitterMs, jitterBufferDelayAvgMs: b.jitterBufferDelayAvgMs, concealmentEvents: b.concealmentEvents, codecMime: b.codecMime, codecClockRate: b.codecClockRate, codecChannels: b.codecChannels } : null,
          packetsDelta: a && b ? (b.packetsReceived ?? null) - (a.packetsReceived ?? null) : null,
          bytesDelta: a && b ? (b.bytesReceived ?? null) - (a.bytesReceived ?? null) : null,
          minPacketsDelta: I.THRESHOLDS.steady.minRoutePacketsReceivedDelta, minBytesDelta,
        };
      });
      const rtpOk = rtpRows.every(r => r.b && r.a && r.packetsDelta >= r.minPacketsDelta && r.bytesDelta >= r.minBytesDelta
        && r.b.packetsLost === I.THRESHOLDS.steady.maxRoutePacketsLost && r.b.jitterMs != null && r.b.jitterMs <= I.THRESHOLDS.steady.maxRouteJitterMs
        && r.b.jitterBufferDelayAvgMs != null && r.b.jitterBufferDelayAvgMs <= I.THRESHOLDS.steady.maxRouteJitterBufferAvgMs
        && r.b.codecMime === 'audio/opus' && r.b.codecClockRate === I.THRESHOLDS.codec.opusClockRate);
      await check({
        id: `INTEROP-WEB-004-${c.spec.id}`, category: 'interop', severity: 'major',
        name: `${c.spec.name}: inbound RTP from native (and other web) is Opus 48kHz, packets grow >=30, bytes grow (native DTX-tone >=100, web fake-WAV >=1000), packetsLost=0, jitter/jitter-buffer sane (real SFU path)`,
        ok: rtpOk,
        expected: { remotes: expectedRemotes, minPacketsDelta: I.THRESHOLDS.steady.minRoutePacketsReceivedDelta, webFakeWavMinBytesDelta: I.THRESHOLDS.steady.minRouteBytesReceivedDelta, nativeToneMinBytesDelta: I.THRESHOLDS.steady.minNativeToneBytesReceivedDelta, packetsLost: I.THRESHOLDS.steady.maxRoutePacketsLost, maxJitterMs: I.THRESHOLDS.steady.maxRouteJitterMs, maxJitterBufferAvgMs: I.THRESHOLDS.steady.maxRouteJitterBufferAvgMs, codec: 'audio/opus', clockRate: I.THRESHOLDS.codec.opusClockRate },
        actual: { client: c.spec.name, windowMsEstimate: B.capturedAt - A.capturedAt, rows: rtpRows },
        evidence: [`web.${c.spec.id}.snapshots.R01A`, `web.${c.spec.id}.snapshots.R01B`], roundId: 'R01',
      });
      // WEB-005 outbound mic + codec
      const outA = (A.rtp?.outbound || []).find(x => x.senderKind === 'mic');
      const outB = (B.rtp?.outbound || []).find(x => x.senderKind === 'mic');
      const outDelta = outA && outB ? (outB.packetsSent ?? null) - (outA.packetsSent ?? null) : null;
      const upCodecOk = (B.rtp?.codecs?.up || []).some(x => x.mimeType === 'audio/opus' && x.clockRate === I.THRESHOLDS.codec.opusClockRate);
      const micSenderOk = B.rtp?.sender && B.rtp.sender.maxBitrate === I.THRESHOLDS.codec.webMicTargetBitrateBps && B.rtp.sender.trackState === 'live';
      await check({
        id: `INTEROP-WEB-005-${c.spec.id}`, category: 'interop', severity: 'major',
        name: `${c.spec.name}: fake-WAV mic is publishing Opus 48kHz with RTCRtpSender maxBitrate=32000 and outbound mic packets growing (web->native path)`,
        ok: !!outA && !!outB && outDelta >= I.THRESHOLDS.steady.minWebOutboundPacketsDelta && upCodecOk && !!micSenderOk,
        expected: { senderMaxBitrate: I.THRESHOLDS.codec.webMicTargetBitrateBps, codec: 'audio/opus', clockRate: I.THRESHOLDS.codec.opusClockRate, minPacketsSentDelta: I.THRESHOLDS.steady.minWebOutboundPacketsDelta },
        actual: { client: c.spec.name, micSender: B.rtp?.sender || null, outboundA: outA || null, outboundB: outB || null, packetsSentDelta: outDelta, upCodecs: B.rtp?.codecs?.up || [], selfMicLive: B.live.selfMicLive },
        evidence: [`web.${c.spec.id}.snapshots.R01B`], roundId: 'R01',
      });
      // WEB-006 app schema-3 diagnostics meta
      const dm = B.diagMeta || {};
      const inboundDeltas = (dm.inbound || []).map(x => x.windowDelta).filter(Boolean);
      const dmOk = dm.schema === 3 && dm.kind === 'soundisle-web-audio-diagnostics' && dm.productionTouched === false && dm.realListening === false
        && !!dm.privacy?.sanitized && dm.activeRoutes === webCount && (dm.routeSignals || []).length === webCount && (dm.inbound || []).length === webCount
        && inboundDeltas.length === webCount && inboundDeltas.every(d => typeof d.packetsReceived === 'number')
        && dm.sampling && typeof dm.sampling.sequence === 'number' && dm.sampling.sequence >= 2;
      await check({
        id: `INTEROP-WEB-006-${c.spec.id}`, category: 'diagnostics', severity: 'major',
        name: `${c.spec.name}: app's own schema-3 diagnosticsFull bundle is sanitized (productionTouched=false, realListening=false, privacy.sanitized=true) with ${webCount} routes/inbound RTP streams and non-null windowDelta`,
        ok: dmOk,
        expected: { schema: 3, kind: 'soundisle-web-audio-diagnostics', productionTouched: false, realListening: false, privacySanitized: true, activeRoutes: webCount, routeSignals: webCount, inbound: webCount, nonNullWindowDeltas: webCount },
        actual: { client: c.spec.name, diagMeta: dm.error ? dm : { schema: dm.schema, kind: dm.kind, version: dm.version, cacheVersion: dm.cacheVersion, productionTouched: dm.productionTouched, realListening: dm.realListening, privacy: dm.privacy, sampling: dm.sampling, activeRoutes: dm.activeRoutes, activeElements: dm.activeElements, routeSignals: (dm.routeSignals || []).map(s => ({ peerName: s.peerName, kind: s.kind, rms: s.rms, peak: s.peak, speaking: s.speaking })), inbound: (dm.inbound || []).map(x => ({ peerName: x.peerName, trackKind: x.trackKind, packetsReceived: x.packetsReceived, packetsLost: x.packetsLost, windowDelta: x.windowDelta })) } },
        evidence: [`web.${c.spec.id}.snapshots.R01B.diagMeta`], roundId: 'R01',
      });
    }

    // TOPOLOGY-001: same room/channel and member lists
    const webRosters = Object.fromEntries(state.webs.map(c => [c.spec.id, { names: (state.snapshots.R01.B[c.spec.id].roster || []).map(x => x.name).sort(), peopleHasNative: (state.snapshots.R01.B[c.spec.id].live.peopleText || '').includes(I.TOPOLOGY.nativeName), ch: state.snapshots.R01.B[c.spec.id].live.selfCh }]));
    const sfuUsersB = sfuR01B.users || [];
    const sfuUserNames = sfuUsersB.map(u => u.name).sort();
    const topo1Ok = sfuR01B.userCount === 1 + webCount && JSON.stringify(sfuUserNames) === JSON.stringify([...allNames].sort())
      && sfuUsersB.every(u => u.ch === I.TOPOLOGY.channel && u.mic === true)
      && nativeJoinedNames.every(n => allNames.includes(n)) && webNames.every(n => nativeJoinedNames.includes(n))
      && state.webs.every(c => { const r = webRosters[c.spec.id]; return allNames.every(n => r.names.includes(n)) && r.peopleHasNative && r.ch === I.TOPOLOGY.channel; });
    await check({
      id: 'INTEROP-TOPOLOGY-001', category: 'interop', severity: 'major',
      name: `same temporary --club room and channel ${I.TOPOLOGY.channel}: SFU sees ${1 + webCount} users (all mic=true), native joined.members includes all web peers, every web roster/DOM member list includes QA-Native and all peers`,
      ok: topo1Ok,
      expected: { sfuUserCount: 1 + webCount, sfuUserNames: [...allNames].sort(), channel: I.TOPOLOGY.channel, allMic: true, nativeJoinedNames: webNames, webRostersIncludeAll: allNames, memberListIncludesNative: true },
      actual: { sfuUserCount: sfuR01B.userCount, sfuUsers: sfuUsersB, nativeJoinedNames, webRosters },
      evidence: ['sfu.snapshots.R01B', 'web.*.roster'], roundId: 'R01',
    });

    // TOPOLOGY-002: SFU sources/outputs topology
    const sourcesB = sfuR01B.sources || [];
    const expectedSourceKeys = allNames.map(n => `${n}|mic`).sort();
    const actualSourceKeys = sourcesB.map(s => `${s.ownerName}|${s.slot}`).sort();
    const expectedPairs = [];
    for (const owner of allNames) for (const viewer of allNames) if (owner !== viewer) expectedPairs.push({ ownerName: owner, slot: 'mic', viewerName: viewer });
    const outputKeys = new Set();
    for (const s of sourcesB) for (const o of s.outputs || []) outputKeys.add(`${s.ownerName}|${s.slot}|${o.viewerName}`);
    const missingPairs = expectedPairs.filter(p => !outputKeys.has(`${p.ownerName}|${p.slot}|${p.viewerName}`));
    const topo2Ok = JSON.stringify(actualSourceKeys) === JSON.stringify(expectedSourceKeys) && expectedPairs.length === webCount * (1 + webCount)
      && missingPairs.length === 0 && (sfuR01B.totals?.outputs ?? 0) === expectedPairs.length && sourcesB.every(s => s.watchers === webCount);
    await check({
      id: 'INTEROP-TOPOLOGY-002', category: 'interop', severity: 'major',
      name: `SFU /stats topology: exactly ${allNames.length} mic sources (native + webs) and ${expectedPairs.length} viewer outputs (every peer receives every other peer's mic); each source has watchers=${webCount}`,
      ok: topo2Ok,
      expected: { sourceKeys: expectedSourceKeys, outputs: expectedPairs, totalOutputs: expectedPairs.length, watchersPerSource: webCount },
      actual: { sourceKeys: actualSourceKeys, outputs: expectedPairs.map(p => ({ ...p, present: outputKeys.has(`${p.ownerName}|${p.slot}|${p.viewerName}`) })), missingPairs, totals: sfuR01B.totals, watchers: sourcesB.map(s => ({ ownerName: s.ownerName, slot: s.slot, watchers: s.watchers })) },
      evidence: ['sfu.snapshots.R01B'], roundId: 'R01',
    });

    // SFU-001: growth
    const d01 = state.sfuDeltas.R01;
    const srcDeltaRows = expectedSourceKeys.map(k => {
      const [ownerName, slot] = k.split('|');
      return d01.sources.find(s => s.ownerName === ownerName && s.slot === slot) || { ownerName, slot, missing: true };
    });
    const outDeltaRows = expectedPairs.map(p => {
      const s = d01.sources.find(x => x.ownerName === p.ownerName && x.slot === p.slot);
      const o = s?.outputs?.find(x => x.viewerName === p.viewerName);
      return { ...p, packetsSentDelta: o?.packetsSentDelta ?? null, bytesSentDelta: o?.bytesSentDelta ?? null, droppedDelta: o?.droppedDelta ?? null, missing: !o };
    });
    const sfuGrowthOk = d01.complete && d01.missing.length === 0
      && srcDeltaRows.every(s => !s.missing && s.packetsInDelta != null && s.packetsInDelta >= I.THRESHOLDS.steady.minSfuSourcePacketsDelta && s.bytesInDelta > 0)
      && outDeltaRows.every(o => !o.missing && o.packetsSentDelta != null && o.packetsSentDelta >= I.THRESHOLDS.steady.minSfuOutputPacketsDelta && o.bytesSentDelta > 0);
    await check({
      id: 'INTEROP-SFU-001', category: 'interop', severity: 'major',
      name: `local SFU /stats shows real bidirectional audio flow: all ${allNames.length} mic sources packetsIn grow and all ${expectedPairs.length} outputs packetsSent grow over the R01 window (>= ${I.THRESHOLDS.steady.minSfuSourcePacketsDelta} packets)`,
      ok: sfuGrowthOk,
      expected: { complete: true, sources: expectedSourceKeys, minPacketsInDelta: I.THRESHOLDS.steady.minSfuSourcePacketsDelta, minPacketsSentDelta: I.THRESHOLDS.steady.minSfuOutputPacketsDelta, outputs: expectedPairs },
      actual: { windowMs: sfuR01B.capturedAt - sfuR01A.capturedAt, sourceDeltas: srcDeltaRows.map(s => ({ ownerName: s.ownerName, slot: s.slot, packetsInDelta: s.packetsInDelta, bytesInDelta: s.bytesInDelta })), outputDeltas: outDeltaRows, missing: d01.missing },
      evidence: ['sfu.deltas.R01'], roundId: 'R01',
    });

    // SFU-002: sanity (loss/jitter/drops)
    const sfuUpstreamBad = [];
    const sfuOutputBad = [];
    for (const s of sourcesB) {
      const u = s.upstream;
      if (!u || u.packetsLost == null || u.packetsLost > I.THRESHOLDS.steady.maxSfuUpstreamPacketsLost || u.jitterMs == null || u.jitterMs > I.THRESHOLDS.steady.maxSfuJitterMs) sfuUpstreamBad.push({ ownerName: s.ownerName, upstream: u || null });
      for (const o of s.outputs || []) {
        if (o.fractionLost == null || o.fractionLost > I.THRESHOLDS.steady.maxSfuOutputFractionLost || o.totalLost == null || o.totalLost > I.THRESHOLDS.steady.maxSfuOutputTotalLost || o.jitterMs == null || o.jitterMs > I.THRESHOLDS.steady.maxSfuJitterMs) sfuOutputBad.push({ ownerName: s.ownerName, viewerName: o.viewerName, fractionLost: o.fractionLost, totalLost: o.totalLost, jitterMs: o.jitterMs });
      }
    }
    const sfuSanityOk = sfuUpstreamBad.length === 0 && sfuOutputBad.length === 0
      && d01.droppedDelta === I.THRESHOLDS.steady.maxDroppedGrowth && d01.queueDropsDelta === I.THRESHOLDS.steady.maxQueueDropsGrowth
      && d01.droppedAbsolute <= I.THRESHOLDS.steady.maxAbsoluteDropped;
    await check({
      id: 'INTEROP-SFU-002', category: 'interop', severity: 'major',
      name: 'SFU /stats loss/jitter/drop sanity: upstream packetsLost<=5 & jitter<=100ms, output fractionLost<=0.02/totalLost<=5/jitter<=100ms; dropped and queueDrops growth = 0, absolute dropped <= 2',
      ok: sfuSanityOk,
      expected: { maxUpstreamPacketsLost: I.THRESHOLDS.steady.maxSfuUpstreamPacketsLost, maxOutputFractionLost: I.THRESHOLDS.steady.maxSfuOutputFractionLost, maxOutputTotalLost: I.THRESHOLDS.steady.maxSfuOutputTotalLost, maxJitterMs: I.THRESHOLDS.steady.maxSfuJitterMs, maxDroppedGrowth: I.THRESHOLDS.steady.maxDroppedGrowth, maxQueueDropsGrowth: I.THRESHOLDS.steady.maxQueueDropsGrowth, maxAbsoluteDropped: I.THRESHOLDS.steady.maxAbsoluteDropped },
      actual: { upstream: sourcesB.map(s => ({ ownerName: s.ownerName, slot: s.slot, upstream: s.upstream })), outputs: sourcesB.flatMap(s => (s.outputs || []).map(o => ({ ownerName: s.ownerName, viewerName: o.viewerName, fractionLost: o.fractionLost, totalLost: o.totalLost, jitterMs: o.jitterMs, dropped: o.dropped, droppedDelta: d01.sources.find(x => x.ownerName === s.ownerName && x.slot === s.slot)?.outputs?.find(x => x.viewerName === o.viewerName)?.droppedDelta ?? null }))), droppedAbsolute: d01.droppedAbsolute, droppedDelta: d01.droppedDelta, queueDropsDelta: d01.queueDropsDelta, queueDropsNext: d01.queueDropsNext, upstreamBad: sfuUpstreamBad, outputBad: sfuOutputBad },
      evidence: ['sfu.snapshots.R01B', 'sfu.deltas.R01'], roundId: 'R01',
    });

    // R01 round
    recordRound(state.result, {
      roundId: 'R01', phase: 'baseline', startedAt: r01Start, finishedAt: isoNow(), impairment: { profile: 'none' },
      clients: [
        ...state.webs.map(c => webRoundEntry(c.spec, state.snapshots.R01.B[c.spec.id], state.signals.R01[c.spec.id], { phase: 'steady', windowMs: state.snapshots.R01.B[c.spec.id].capturedAt - state.snapshots.R01.A[c.spec.id].capturedAt })),
        nativeRoundEntry({ phase: 'steady', codecContract: { audio: 'opus', sampleRateHz: 48000, frameMs: 20, simulatedMicToneHz: 500, gotAudioThresholdFrames: 30 }, gotAudioOneShot: true }),
      ],
      extra: {
        webClients: webCount,
        sfu: { before: { userCount: sfuR01A.userCount, sources: sfuR01A.sources.length, totals: sfuR01A.totals }, after: { userCount: sfuR01B.userCount, sources: sfuR01B.sources.length, totals: sfuR01B.totals }, delta: { sources: srcDeltaRows.map(s => ({ ownerName: s.ownerName, slot: s.slot, packetsInDelta: s.packetsInDelta, bytesInDelta: s.bytesInDelta })), outputs: outDeltaRows, droppedDelta: d01.droppedDelta, queueDropsDelta: d01.queueDropsDelta } },
        notes: 'steady bidirectional audio window; gotAudio is one-shot from native --simulate',
      },
    });
    note('R01 baseline passed');

    // ---------------------------------------------------------------- R02 native mic off
    const muteStart = state.native.events.length;
    state.native.send({ t: 'mic' });
    let offCtrlOk = false, offCtrlErr = null;
    try { await state.native.waitFor(e => e.t === 'controls' && e.mic === false && e.active === false, { timeoutMs: 8000, label: 'native controls mic off', since: muteStart }); offCtrlOk = true; } catch (e) { offCtrlErr = sanitizeErrorText(e?.message || e, { max: 300 }); }
    await I.sleep(I.THRESHOLDS.mute.settleMs);
    const muteA = await takeWebSnapshots('R02A');
    const sfuMuteA = await statsSnap('R02A');
    const muteSignals = await measureAllSignals();
    const muteB = await takeWebSnapshots('R02B');
    const sfuMuteB = await statsSnap('R02B');
    state.sfuDeltas.R02 = I.sfuDelta(sfuMuteA, sfuMuteB);
    state.snapshots.R02 = { A: muteA, B: muteB };
    state.signals.R02 = muteSignals;
    for (const c of state.webs) {
      state.webEvidence[c.spec.id].snapshots.R02A = muteA[c.spec.id];
      state.webEvidence[c.spec.id].snapshots.R02B = muteB[c.spec.id];
      state.webEvidence[c.spec.id].signals.R02 = muteSignals[c.spec.id];
    }
    proj = I.projectNativeEvents(state.native.events);
    state.nativeSummary = proj.summary; state.nativeTimeline = proj.timeline;
    const offControls = proj.summary.controls.slice(-4);
    const lastCtrlOff = offControls[offControls.length - 1] || null;
    const gotAfterMute = proj.summary.gotAudioMicCount;
    const sfuNativeOffUser = (sfuMuteB.users || []).find(u => u.name === I.TOPOLOGY.nativeName) || null;
    const getWebMuteRow = (c) => {
      const A = muteA[c.spec.id], B = muteB[c.spec.id];
      const a = I.inboundFor(A, I.TOPOLOGY.nativeName), b = I.inboundFor(B, I.TOPOLOGY.nativeName);
      const routeB = I.routeFor(B, I.TOPOLOGY.nativeName);
      const sig = I.signalFor(muteSignals[c.spec.id], I.TOPOLOGY.nativeName);
      return {
        client: c.spec.name, a: a ? { packetsReceived: a.packetsReceived, bytesReceived: a.bytesReceived } : null,
        b: b ? { packetsReceived: b.packetsReceived, bytesReceived: b.bytesReceived } : null,
        packetsDelta: a && b ? (b.packetsReceived ?? null) - (a.packetsReceived ?? null) : null,
        bytesDelta: a && b ? (b.bytesReceived ?? null) - (a.bytesReceived ?? null) : null,
        routePresent: !!routeB, routeReason: routeB?.reason ?? null, activeRoutes: B.live.activeRoutes, outputState: B.live.outputState,
        signal: sig || null,
      };
    };
    const muteRows = state.webs.map(getWebMuteRow);
    const dMute = state.sfuDeltas.R02;
    const muteWebRows = state.webs.map(c => {
      const s = dMute.sources.find(x => x.ownerName === c.spec.name && x.slot === 'mic');
      return { ownerName: c.spec.name, packetsInDelta: s?.packetsInDelta ?? null };
    });
    const muteNativeSrc = dMute.sources.find(x => x.ownerName === I.TOPOLOGY.nativeName && x.slot === 'mic') || null;
    const muteNativeOutDeltas = muteNativeSrc ? (muteNativeSrc.outputs || []).map(o => ({ viewerName: o.viewerName, packetsSentDelta: o.packetsSentDelta })) : [];
    const muteOk = offCtrlOk && !!lastCtrlOff && lastCtrlOff.mic === false && lastCtrlOff.active === false && lastCtrlOff.micReady === false
      && !!sfuNativeOffUser && sfuNativeOffUser.mic === false
      && muteRows.every(r => r.routePresent && r.activeRoutes === webCount && r.packetsDelta != null && r.packetsDelta <= I.THRESHOLDS.mute.maxNativeRoutePacketsDelta
        && r.bytesDelta != null && r.bytesDelta <= I.THRESHOLDS.mute.maxNativeRouteBytesDelta
        && r.signal && r.signal.samples === I.THRESHOLDS.signal.samples && r.signal.meanRms < I.THRESHOLDS.mute.maxMutedRmsMean
        && r.signal.silentWindows >= I.THRESHOLDS.mute.minSilentWindows && r.signal.speakingSamples === 0)
      && !!muteNativeSrc && muteNativeSrc.packetsInDelta != null && muteNativeSrc.packetsInDelta <= I.THRESHOLDS.mute.maxSfuNativePacketsDelta
      && muteNativeOutDeltas.length === webCount && muteNativeOutDeltas.every(o => o.packetsSentDelta != null && o.packetsSentDelta <= I.THRESHOLDS.mute.maxSfuNativePacketsDelta)
      && muteWebRows.every(r => r.packetsInDelta != null && r.packetsInDelta >= I.THRESHOLDS.mute.minWebSourcePacketsDelta)
      && dMute.droppedDelta === I.THRESHOLDS.mute.maxDroppedGrowth && dMute.queueDropsDelta === 0
      && gotAfterMute === webCount;
    await check({
      id: 'INTEROP-MUTE-001', category: 'interop', severity: 'major',
      name: 'native protocol mic OFF stops native->web audio: last local controls mic=false/active=false, SFU user mic=false, each web native-route packets freeze (<=3, observed 0) and routeSignals go mostly silent (>=8/10 silent windows, mean<0.005, speaking=0; one buffered tail sample recorded); web->native mic sources keep growing; no drops, no route churn, gotAudio count unchanged',
      ok: muteOk,
      expected: { controlsMic: false, controlsActive: false, sfuUserMic: false, maxNativeRoutePacketsDelta: I.THRESHOLDS.mute.maxNativeRoutePacketsDelta, maxNativeRouteBytesDelta: I.THRESHOLDS.mute.maxNativeRouteBytesDelta, mutedRmsMeanBelow: I.THRESHOLDS.mute.maxMutedRmsMean, minSilentWindows: I.THRESHOLDS.mute.minSilentWindows, speakingSamples: 0, maxSfuNativePacketsDelta: I.THRESHOLDS.mute.maxSfuNativePacketsDelta, minWebSourcePacketsDelta: I.THRESHOLDS.mute.minWebSourcePacketsDelta, routeCountUnchanged: webCount, gotAudioMicCount: webCount },
      actual: { error: offCtrlErr, controlsTail: offControls, lastControls: lastCtrlOff, sfuNativeUser: sfuNativeOffUser, perWeb: muteRows, sfu: { nativeSource: muteNativeSrc ? { packetsInDelta: muteNativeSrc.packetsInDelta, packetsIn: muteNativeSrc.packetsIn } : null, nativeOutputDeltas: muteNativeOutDeltas, webSourceDeltas: muteWebRows, droppedDelta: dMute.droppedDelta, queueDropsDelta: dMute.queueDropsDelta }, gotAudioMicCountBefore: webCount, gotAudioMicCountAfter: gotAfterMute, note: 'gotAudio is one-shot per remote track; no new gotAudio is emitted while the native mic is off, but that alone cannot prove silence; web RTP/routeSignals + SFU /stats are the primary mute evidence. Native stdout has no local state event; last local controls + SFU user mic=false are used.' },
      evidence: ['web.*.snapshots.R02A', 'web.*.snapshots.R02B', 'web.*.signals.R02', 'sfu.snapshots.R02A', 'sfu.snapshots.R02B', 'sfu.deltas.R02', 'native.summary'], roundId: 'R02',
    });
    recordRound(state.result, {
      roundId: 'R02', phase: 'action-native-mute', startedAt: isoNow(), finishedAt: isoNow(), impairment: { profile: 'none' },
      clients: [
        ...state.webs.map(c => webRoundEntry(c.spec, muteB[c.spec.id], muteSignals[c.spec.id], { phase: 'native-mic-off', nativeRoutePacketsDelta: muteRows.find(r => r.client === c.spec.name)?.packetsDelta ?? null })),
        nativeRoundEntry({ phase: 'native-mic-off', command: 'mic', controlsTail: offControls }),
      ],
      extra: { webClients: webCount, sfu: { nativeSource: muteNativeSrc ? { packetsInDelta: muteNativeSrc.packetsInDelta } : null, nativeOutputDeltas: muteNativeOutDeltas, webSourceDeltas: muteWebRows, droppedDelta: dMute.droppedDelta }, notes: 'native 500Hz simulated mic switched off via protocol; web fake-WAV mics remain on' },
    });
    note('R02 native-muted window done');

    // ---------------------------------------------------------------- R03 native mic back on
    const resumeStart = state.native.events.length;
    state.native.send({ t: 'mic' });
    let onCtrlOk = false, onCtrlErr = null;
    try { await state.native.waitFor(e => e.t === 'controls' && e.mic === true && e.active === true && e.micReady === true, { timeoutMs: 10000, label: 'native mic re-enabled', since: resumeStart }); onCtrlOk = true; } catch (e) { onCtrlErr = sanitizeErrorText(e?.message || e, { max: 300 }); }
    await I.sleep(I.THRESHOLDS.resume.settleMs);
    const resumeA = await takeWebSnapshots('R03A');
    const sfuResumeA = await statsSnap('R03A');
    const resumeSignals = await measureAllSignals();
    const resumeB = await takeWebSnapshots('R03B');
    const sfuResumeB = await statsSnap('R03B');
    state.sfuDeltas.R03 = I.sfuDelta(sfuResumeA, sfuResumeB);
    state.snapshots.R03 = { A: resumeA, B: resumeB };
    state.signals.R03 = resumeSignals;
    for (const c of state.webs) {
      state.webEvidence[c.spec.id].snapshots.R03A = resumeA[c.spec.id];
      state.webEvidence[c.spec.id].snapshots.R03B = resumeB[c.spec.id];
      state.webEvidence[c.spec.id].signals.R03 = resumeSignals[c.spec.id];
    }
    proj = I.projectNativeEvents(state.native.events);
    state.nativeSummary = proj.summary; state.nativeTimeline = proj.timeline;
    const onControls = proj.summary.controls.slice(-4);
    const lastCtrlResume = onControls[onControls.length - 1] || null;
    const sfuResumeNativeUser = (sfuResumeB.users || []).find(u => u.name === I.TOPOLOGY.nativeName) || null;
    const dResume = state.sfuDeltas.R03;
    const resumeRows = state.webs.map(c => {
      const A = resumeA[c.spec.id], B = resumeB[c.spec.id];
      const a = I.inboundFor(A, I.TOPOLOGY.nativeName), b = I.inboundFor(B, I.TOPOLOGY.nativeName);
      const sig = I.signalFor(resumeSignals[c.spec.id], I.TOPOLOGY.nativeName);
      return {
        client: c.spec.name, packetsDelta: a && b ? (b.packetsReceived ?? null) - (a.packetsReceived ?? null) : null,
        bytesDelta: a && b ? (b.bytesReceived ?? null) - (a.bytesReceived ?? null) : null,
        signal: sig || null, routePresent: !!I.routeFor(B, I.TOPOLOGY.nativeName), activeRoutes: B.live.activeRoutes,
        routesCreated: B.live.routesCreated, routesCreatedBefore: state.snapshots.R01.B[c.spec.id].live.routesCreated,
      };
    });
    const resumeNativeSrc = dResume.sources.find(x => x.ownerName === I.TOPOLOGY.nativeName && x.slot === 'mic') || null;
    const resumeNativeOut = resumeNativeSrc ? (resumeNativeSrc.outputs || []).map(o => ({ viewerName: o.viewerName, packetsSentDelta: o.packetsSentDelta })) : [];
    const resumeOk = onCtrlOk && !!lastCtrlResume && lastCtrlResume.mic === true && lastCtrlResume.active === true && lastCtrlResume.micReady === true
      && !!sfuResumeNativeUser && sfuResumeNativeUser.mic === true
      && resumeRows.every(r => r.routePresent && r.activeRoutes === webCount && r.packetsDelta != null && r.packetsDelta >= I.THRESHOLDS.resume.minPacketsDelta
        && r.bytesDelta > 0 && r.signal && r.signal.samples === I.THRESHOLDS.signal.samples && r.signal.meanRms >= I.THRESHOLDS.resume.minRmsMean
        && r.signal.maxRms >= I.THRESHOLDS.resume.minMaxRms && r.signal.peakMax >= I.THRESHOLDS.resume.minPeak
        && typeof r.routesCreated === 'number' && typeof r.routesCreatedBefore === 'number' && r.routesCreated === r.routesCreatedBefore)
      && !!resumeNativeSrc && resumeNativeSrc.packetsInDelta != null && resumeNativeSrc.packetsInDelta >= I.THRESHOLDS.resume.minPacketsDelta
      && resumeNativeOut.length === webCount && resumeNativeOut.every(o => o.packetsSentDelta != null && o.packetsSentDelta >= I.THRESHOLDS.resume.minPacketsDelta)
      && dResume.droppedDelta === I.THRESHOLDS.steady.maxDroppedGrowth && dResume.queueDropsDelta === 0;
    await check({
      id: 'INTEROP-MUTE-002', category: 'interop', severity: 'major',
      name: 'native protocol mic ON resumes native->web audio cleanly: last local controls active, SFU user mic=true, each web native route grows >=15 packets and native-tone routeSignals return to mean>=0.004/max>=0.008/peak>=0.01 (DTX-attenuated tone envelope); SFU native source/outputs grow; no new route created, no drops',
      ok: resumeOk,
      expected: { controls: { mic: true, active: true, micReady: true }, minPacketsDelta: I.THRESHOLDS.resume.minPacketsDelta, minRmsMean: I.THRESHOLDS.resume.minRmsMean, minMaxRms: I.THRESHOLDS.resume.minMaxRms, minPeak: I.THRESHOLDS.resume.minPeak, minSfuPacketsDelta: I.THRESHOLDS.resume.minPacketsDelta, routesCreatedUnchanged: true, droppedDelta: 0 },
      actual: { error: onCtrlErr, controlsTail: onControls, lastControls: lastCtrlResume, sfuNativeUser: sfuResumeNativeUser, perWeb: resumeRows, sfu: { nativeSource: resumeNativeSrc ? { packetsInDelta: resumeNativeSrc.packetsInDelta } : null, nativeOutputDeltas: resumeNativeOut, droppedDelta: dResume.droppedDelta, queueDropsDelta: dResume.queueDropsDelta }, note: 'route resumed on the same track; no route recreate/replacement' },
      evidence: ['web.*.snapshots.R03A', 'web.*.snapshots.R03B', 'web.*.signals.R03', 'sfu.deltas.R03'], roundId: 'R03',
    });
    recordRound(state.result, {
      roundId: 'R03', phase: 'recovery-native-unmute', startedAt: isoNow(), finishedAt: isoNow(), impairment: { profile: 'none' },
      clients: [
        ...state.webs.map(c => webRoundEntry(c.spec, resumeB[c.spec.id], resumeSignals[c.spec.id], { phase: 'native-mic-on', nativeRoutePacketsDelta: resumeRows.find(r => r.client === c.spec.name)?.packetsDelta ?? null })),
        nativeRoundEntry({ phase: 'native-mic-on', command: 'mic', controlsTail: onControls }),
      ],
      extra: { webClients: webCount, sfu: { nativeSource: resumeNativeSrc ? { packetsInDelta: resumeNativeSrc.packetsInDelta } : null, nativeOutputDeltas: resumeNativeOut, droppedDelta: dResume.droppedDelta }, notes: 'native mic resumed after mute; same route/track, packets and routeSignals recovered' },
    });
    note('R03 native-unmute recovery done');

    // ---------------------------------------------------------------- R04 native leave
    state.leaveWindows.push(Date.now());
    const leaveStart = state.native.events.length;
    state.native.send({ t: 'leave' });
    let offlineOk = false, offlineErr = null;
    try { await state.native.waitFor(e => e.t === 'offline', { timeoutMs: 8000, label: 'native offline after leave', since: leaveStart }); offlineOk = true; } catch (e) { offlineErr = sanitizeErrorText(e?.message || e, { max: 300 }); }
    const leaveSurfaces = {};
    for (const c of state.webs) {
      try {
        leaveSurfaces[c.spec.id] = await waitPage(c.page, I.pageRouteSurface, [{ expectedRoutes: webCount - 1, expectedPeers: webCount, goneName: I.TOPOLOGY.nativeName }], { timeoutMs: 12000, label: `${c.spec.name} native route released after native leave` });
      } catch (e) { leaveSurfaces[c.spec.id] = { ok: false, error: sanitizeErrorText(e?.message || e, { max: 220 }) }; }
    }
    await I.sleep(350);
    const r04 = await takeWebSnapshots('R04');
    const sfuR04 = await statsSnap('R04');
    for (const c of state.webs) { state.webEvidence[c.spec.id].snapshots.R04 = r04[c.spec.id]; state.webEvidence[c.spec.id].leaveSurface = leaveSurfaces[c.spec.id]; }
    const expectedRemainingPairs = webCount * (webCount - 1);
    const r04SourceKeys = (sfuR04.sources || []).map(s => `${s.ownerName}|${s.slot}`).sort();
    const expectedR04Sources = webNames.map(n => `${n}|mic`).sort();
    const r04Users = (sfuR04.users || []).map(u => u.name).sort();
    const r04Ok = offlineOk && state.webs.every(c => leaveSurfaces[c.spec.id]?.ok === true)
      && state.webs.every(c => { const s = r04[c.spec.id]; return s && s.live.activeRoutes === webCount - 1 && s.live.activeElements === webCount - 1 && !s.roster.some(r => r.name === I.TOPOLOGY.nativeName) && s.live.recentRoutes.some(x => x.peerName === I.TOPOLOGY.nativeName && ['member-left', 'leave', 'removed', 'track-ended'].includes(x.endReason)); })
      && sfuR04.userCount === webCount && JSON.stringify(r04Users) === JSON.stringify([...webNames].sort())
      && JSON.stringify(r04SourceKeys) === JSON.stringify(expectedR04Sources)
      && (sfuR04.totals?.outputs ?? 0) === expectedRemainingPairs && sfuR04.totals.queueDrops === 0;
    await check({
      id: 'INTEROP-LIFE-001', category: 'lifecycle', severity: 'major',
      name: `native leave releases its routes on every web (roster/route/anchor -1, recentRoutes member-left/leave) and SFU /stats drops to ${webCount} web users, ${webCount} sources, ${expectedRemainingPairs} outputs`,
      ok: r04Ok,
      expected: { nativeOffline: true, webActiveRoutesAfter: webCount - 1, webActiveElementsAfter: webCount - 1, nativeAbsentFromRoster: true, recentRouteEndReasons: ['member-left', 'leave', 'removed', 'track-ended'], sfuUsers: [...webNames].sort(), sfuSources: expectedR04Sources, sfuOutputs: expectedRemainingPairs },
      actual: { offlineOk, offlineError: offlineErr, leaveSurfaces, webAfter: state.webs.map(c => ({ client: c.spec.name, activeRoutes: r04[c.spec.id].live.activeRoutes, activeElements: r04[c.spec.id].live.activeElements, outputState: r04[c.spec.id].live.outputState, rosterNames: r04[c.spec.id].roster.map(x => x.name).sort(), recentRoutes: r04[c.spec.id].live.recentRoutes })), sfuAfter: { userCount: sfuR04.userCount, users: r04Users, sources: r04SourceKeys, totals: sfuR04.totals } },
      evidence: ['web.*.snapshots.R04', 'sfu.snapshots.R04'], roundId: 'R04',
    });
    // close native stdin and require clean exit 0 (no forced kill)
    state.native.closeStdin();
    const nativeExit = await state.native.waitExit(8000);
    if (!nativeExit) { await state.native.stop(); }
    proj = I.projectNativeEvents(state.native.events);
    state.nativeSummary = proj.summary; state.nativeTimeline = proj.timeline;
    const exitCode = state.native.proc.exitCode;
    const exitSignal = state.native.proc.signalCode ?? null;
    const nat4Ok = proj.summary.noticeCount === I.THRESHOLDS.native.maxUnexpectedNotices && proj.summary.errorNoticeCount === 0
      && !proj.summary.connectionStatuses.includes('failed') && !proj.summary.connectionStatuses.includes('disconnected')
      && state.native.stderrBytes === 0 && state.native.nonJsonLines === 0 && !!nativeExit && nativeExit.code === 0 && exitSignal === null
      && proj.summary.offlineCount >= 1 && proj.summary.gotAudioMicCount === webCount;
    await check({
      id: 'INTEROP-NATIVE-004-N1', category: 'interop', severity: 'major',
      name: 'native lifecycle is clean: leave emits offline, stdin close exits 0 (no forced kill), stderr empty, no unexpected notices/errors, no failed/disconnected media state',
      ok: nat4Ok,
      expected: { offlineCountMin: 1, exitCode: 0, forcedKill: false, stderrBytes: 0, nonJsonLines: 0, noticeCount: 0, errorNoticeCount: 0, connectionStatusesNoFailedOrDisconnected: true, gotAudioMicCount: webCount },
      actual: { offlineOk, offlineError: offlineErr, exit: nativeExit, exitCode, exitSignal, killedByDriver: !nativeExit, stderrBytes: state.native.stderrBytes, nonJsonLines: state.native.nonJsonLines, notices: proj.summary.notices, errorNotices: proj.summary.errorNotices, connectionStatuses: proj.summary.connectionStatuses, offlineCount: proj.summary.offlineCount, gotAudioMicCount: proj.summary.gotAudioMicCount, eventCounts: proj.summary.byType },
      evidence: ['native.summary', 'native.timeline'], roundId: 'R04',
    });
    recordRound(state.result, {
      roundId: 'R04', phase: 'action-native-leave', startedAt: isoNow(), finishedAt: isoNow(), impairment: { profile: 'none' },
      clients: [
        ...state.webs.map(c => webRoundEntry(c.spec, r04[c.spec.id], null, { phase: 'after-native-leave', leaveSurface: leaveSurfaces[c.spec.id] })),
        nativeRoundEntry({ phase: 'offline', exit: nativeExit, exitCode, killedByDriver: !nativeExit }),
      ],
      extra: { webClients: webCount, sfu: { userCount: sfuR04.userCount, sources: r04SourceKeys, totals: sfuR04.totals }, notes: 'native left via protocol; its routes were released on all web clients; stdin closed -> exit 0' },
    });
    note('R04 native leave/exit done', `exitCode=${exitCode}`);

    // ---------------------------------------------------------------- Web leaves
    const leftStates = {};
    for (let i = 0; i < state.webs.length; i++) {
      const c = state.webs[i];
      state.leaveWindows.push(Date.now());
      let clickErr = null;
      try { await trustedClick(c.page, '#leave'); } catch (e) { clickErr = sanitizeErrorText(e?.message || e, { max: 220 }); }
      let left = null, leftErr = null;
      try { left = await waitPage(c.page, I.pageLeftHome, [], { timeoutMs: 12000, label: `${c.spec.name} returned home with 0 routes and closed output` }); } catch (e) { leftErr = sanitizeErrorText(e?.message || e, { max: 240 }); }
      if (!left && c.page) { try { left = await pageEval(c.page, I.pageLeftHome); } catch {} }
      leftStates[c.spec.id] = { ...(left || {}), clickErr, leftErr };
      state.webEvidence[c.spec.id].left = leftStates[c.spec.id];
      // remaining web(s) should release this leaving peer
      const remaining = state.webs.slice(i + 1);
      for (const r of remaining) {
        try {
          await waitPage(r.page, I.pageRouteSurface, [{ expectedRoutes: Math.max(0, remaining.length - 1), expectedPeers: remaining.length, goneName: c.spec.name }], { timeoutMs: 8000, label: `${r.spec.name} releases ${c.spec.name}` });
        } catch (e) { note('remaining web release wait', sanitizeErrorText(e?.message || e, { max: 180 })); }
      }
      await I.sleep(250);
    }
    state.leftStates = leftStates;
    const r05 = {};
    for (const c of state.webs) { try { r05[c.spec.id] = await pageEval(c.page, I.pageSnapshot, { at: 'R05-after-leave' }); } catch (e) { r05[c.spec.id] = { error: sanitizeErrorText(e?.message || e, { max: 200 }) }; } state.webEvidence[c.spec.id].snapshots.R05 = r05[c.spec.id]; }
    await I.sleep(500);
    const sfuR05 = await statsSnap('R05');
    // Web pages keep their WebSocket open after #leave (to allow re-join), so
    // /stats.UserCount still counts webCount live WS clients here. Room-empty is
    // proven by 0 sources / 0 outputs; userCount==0 is asserted again after the
    // Chrome pages close (INTEROP-LIFE-003).
    const life2Ok = state.webs.every(c => leftStates[c.spec.id]?.ok === true)
      && sfuR05.userCount === webCount && (sfuR05.sources || []).length === 0 && (sfuR05.totals?.outputs ?? 0) === 0 && sfuR05.totals.queueDrops === 0;
    await check({
      id: 'INTEROP-LIFE-002', category: 'lifecycle', severity: 'major',
      name: 'all web clients leave via trusted #leave: home visible, room hidden, 0 routes/anchors, output state closed; SFU /stats shows 0 sources / 0 outputs (room empty; live WS userCount remains webCount until Chrome closes, checked in LIFE-003)',
      ok: life2Ok,
      expected: { allWebLeftClean: true, perWeb: { activeRoutes: 0, activeElements: 0, outputState: 'closed', homeVisible: true, roomVisible: false }, sfu: { userCount: webCount, sources: 0, outputs: 0, queueDrops: 0, note: 'UserCount counts connected WS clients; pages stay connected after #leave until Chrome closes' } },
      actual: { leftStates, sfuAfter: { userCount: sfuR05.userCount, users: sfuR05.users, sources: sfuR05.sources.length, totals: sfuR05.totals }, pageAfter: state.webs.map(c => ({ client: c.spec.name, error: r05[c.spec.id]?.error || null, live: r05[c.spec.id]?.live || null })) },
      evidence: ['web.*.left', 'web.*.snapshots.R05', 'sfu.snapshots.R05'], roundId: 'R05',
    });
    recordRound(state.result, {
      roundId: 'R05', phase: 'after-release', startedAt: isoNow(), finishedAt: isoNow(), impairment: { profile: 'none' },
      clients: [
        ...state.webs.map(c => webRoundEntry(c.spec, r05[c.spec.id], null, { phase: 'left', leftState: { activeRoutes: leftStates[c.spec.id]?.activeRoutes ?? null, domAnchors: leftStates[c.spec.id]?.domAnchors ?? null, outputState: leftStates[c.spec.id]?.outputState ?? null, homeVisible: leftStates[c.spec.id]?.homeVisible ?? null } })),
        nativeRoundEntry({ phase: 'offline', exit: nativeExit, exitCode, killedByDriver: !nativeExit }),
      ],
      extra: { webClients: webCount, sfu: { userCount: sfuR05.userCount, sources: sfuR05.sources.length, outputs: sfuR05.totals.outputs, queueDrops: sfuR05.totals.queueDrops }, notes: 'all clients left the room; SFU sources/outputs are 0. /stats.UserCount counts live WS clients, so it stays at webCount until the Chrome pages close (INTEROP-LIFE-003 after cleanup closes Chrome).' },
    });
    note('R05 all left done');

    // ---------------------------------------------------------------- page errors + network safety
    for (const c of state.webs) {
      const e = collectPageErrors(c);
      state.pageErrors[c.spec.id] = e;
      await check({
        id: `INTEROP-ERR-001-${c.spec.id}`, category: 'safety', severity: 'major',
        name: `${c.spec.name}: no page exceptions, console errors or error-level logs across join/media/mute/leave`,
        ok: e.exceptions.length === 0 && e.consoleErrors.length === 0 && e.errorLogs.length === 0,
        expected: { pageExceptions: 0, consoleErrors: 0, errorLogs: 0 },
        actual: { client: c.spec.name, ...e },
        evidence: ['errors.page'],
      });
    }
    state.networkSafety = analyzeNetwork();
    await check({
      id: 'SAFE-002', category: 'safety', severity: 'blocker',
      name: 'local-only interop: page requests/WS only hit the loopback front door (no external hosts, no /stats or /pc/* from page); front door only local Host; SFU --club loopback advertise + temp state; Chrome isolated headless muted profiles',
      ok: state.networkSafety.ok === true,
      expected: { externalRequests: 0, forbiddenPageEndpoints: 0, frontDoorNonLocal: 0, frontDoorForbidden: 0, flags: { sfuLoopbackAdvertise: true, sfuTemporaryState: true, frontDoorLoopbackOnly: true, chromeIsolatedProfiles: true, chromeHeadlessMuted: true, chromeRandomDebugPort: true } },
      actual: state.networkSafety, evidence: ['networkSafety'],
    });

    // ---------------------------------------------------------------- SFU stderr / proxy errors (before stopping SFU)
    await I.sleep(600);
    const stderrPreStop = state.sfu.stderrLines.slice();
    state.sfuStderrClassification = I.classifySfuStderr(stderrPreStop, { leaveWindows: state.leaveWindows, statsPort: I.PORTS.stats, sfuSpawnedAt: state.sfu.spawnAt, sfuReadyAt: state.sfu.readyAt });
    const err2Ok = state.frontDoor.errors.length === 0 && state.sfu.running() === true && state.sfuStderrClassification.unexpectedCount === 0;
    await check({
      id: 'INTEROP-ERR-002', category: 'safety', severity: 'blocker',
      name: 'loopback front door has no upstream/proxy errors; local SFU stays running through all actions; SFU stderr contains only allowed startup stats log / startup-probe TLS EOF / leave-window Pion closed-pipe lines (raw lines never stored)',
      ok: err2Ok,
      expected: { proxyUpstreamErrors: 0, sfuRunningBeforeStop: true, unexpectedSfuStderr: 0, allowed: ['stats startup log line', 'startup-probe TLS EOF', 'leave-window Pion closed-pipe'] },
      actual: { proxyUpstreamErrors: state.frontDoor.errors.length, proxyClientSocketErrors: state.frontDoor.clientErrors.length, sfuRunningBeforeStop: state.sfu.running(), sfuExitCodeBeforeStop: state.sfu.proc.exitCode, stderrBytes: state.sfu.stderrBytes(), stderrClassification: state.sfuStderrClassification, leaveWindowCount: state.leaveWindows.length },
      evidence: ['sfu.stderr', 'errors.proxy'],
    });
    note('pre-cleanup error/safety checks done');
  } catch (e) {
    if (e instanceof AbortInterop) {
      // Failure evidence was already captured before cleanup.
    } else {
      const kind = e instanceof I.InteropError ? e.kind : 'INFRA';
      const message = sanitizeErrorText(e?.message || e, { max: 500 });
      flowError = { kind, message };
      console.error(`ERROR (${kind}): ${message}`);
      if (!state.failureEvidenceWritten) await captureFailureEvidence('exception', { kind, message });
      if (!state.result.assertions.some(a => a.status === 'fail')) {
        record({ id: 'INTEROP-RUN-003', category: 'resource', severity: 'blocker', name: 'interop flow completes without infrastructure/fixture exception', ok: false, expected: { exception: null }, actual: { kind, message }, evidence: ['timeline'] });
      }
      state.result.error = { kind, message };
    }
  } finally {
    // Cleanup must always run, even after a failure or infra error.
    state.hostEnd = I.hostSnapshot();
    if (state.environment) state.environment.host = { start: state.hostStart, end: state.hostEnd, gate: state.hostGate, note: 'host sampled before start and after cleanup' };
    let cleanup = null;
    try { cleanup = await cleanupAll(); } catch (e) {
      state.cleanup = { chromeClosed: false, chromeProfilesRemoved: false, nativeProcessesStopped: false, sfuStopped: false, proxyStopped: false, tempDirsRemoved: false, portsFree: false, error: sanitizeErrorText(e?.message || e, { max: 300 }) };
      cleanup = state.cleanup;
    }
    // Capture post-stop SFU stderr count; those lines are caused by our own shutdown and excluded from the pre-stop classification.
    const postStop = state.sfu ? { preStopLines: state.rawSfuStderrAtStop ?? null, postStopLines: Math.max(0, state.sfu.stderrLines.length - (state.rawSfuStderrAtStop ?? state.sfu.stderrLines.length)) } : null;
    if (state.cleanup) state.cleanup.sfuStderr = { preStopClassification: state.sfuStderrClassification, lines: postStop };
    if (state.cleanup && state.sfuAfterChrome) state.cleanup.sfuFinal = state.sfuAfterChrome;
    // After all Chrome pages closed, the SFU must have dropped every WS client.
    if (state.sfuAfterChrome) {
      const sf = state.sfuAfterChrome;
      const sfOk = !sf.error && sf.userCount === 0 && (sf.sources || []).length === 0 && (sf.totals?.outputs ?? 0) === 0 && sf.totals.queueDrops === 0;
      record({
        id: 'INTEROP-LIFE-003', category: 'lifecycle', severity: 'major',
        name: 'after all Chrome pages close, the local SFU /stats reports 0 connected WebSocket users / 0 sources / 0 outputs (all client connections gone)',
        ok: sfOk,
        expected: { userCount: 0, sources: 0, outputs: 0, queueDrops: 0 },
        actual: { userCount: sf.userCount ?? null, users: sf.users || null, sources: (sf.sources || []).length, totals: sf.totals || null, error: sf.error || null },
        evidence: ['cleanup.sfuFinal'], roundId: 'R05',
      });
    }
    // Cleanup assertion.
    const cl = state.cleanup || {};
    const cleanupOk = cl.chromeClosed === true && cl.chromeProfilesRemoved === true && cl.nativeProcessesStopped === true && cl.sfuStopped === true && cl.proxyStopped === true && cl.tempDirsRemoved === true && cl.portsFree === true && cl.chromeDebugPortsClosed !== false;
    record({
      id: 'SAFE-003', category: 'safety', severity: 'blocker',
      name: 'cleanup: own Chrome/native/SFU/front door stopped, isolated Chrome profiles+debug ports closed, temp dir removed, all six probed ports free after cleanup (no user process touched)',
      ok: cleanupOk,
      expected: { chromeClosed: true, chromeProfilesRemoved: true, chromeDebugPortsClosed: true, nativeProcessesStopped: true, sfuStopped: true, proxyStopped: true, tempDirsRemoved: true, portsFree: true },
      actual: { cleanupOk, cleanup: { chromeClosed: cl.chromeClosed, chromeProfilesRemoved: cl.chromeProfilesRemoved, chromeDebugPortsClosed: cl.chromeDebugPortsClosed, nativeProcessesStopped: cl.nativeProcessesStopped, sfuStopped: cl.sfuStopped, proxyStopped: cl.proxyStopped, tempDirsRemoved: cl.tempDirsRemoved, portsFree: cl.portsFree, details: cl.details || null } },
      evidence: ['cleanup'], roundId: 'R05',
    });
    if (!cleanupOk) {
      state.result.cleanupFailure = true;
      if (!state.failureEvidenceWritten) await captureFailureEvidence('cleanup', { cleanupOk: false });
    }
    // Runtime budget.
    const elapsed = Date.now() - runStart;
    const budgetOk = elapsed <= I.THRESHOLDS.run.budgetMs;
    record({
      id: 'INTEROP-RUN-002', category: 'resource', severity: 'major',
      name: `interop run completes within the ${I.THRESHOLDS.run.budgetMs}ms budget (fits the exclusive ~4min SFU port window)`,
      ok: budgetOk && !flowError, expected: { budgetMs: I.THRESHOLDS.run.budgetMs, withinBudget: true }, actual: { elapsedMs: elapsed, budgetMs: I.THRESHOLDS.run.budgetMs, flowError: flowError || null }, evidence: ['timeline'],
    });

    // Final evidence, privacy checks, write result.
    state.result.environment = state.environment;
    let finalEvidence = buildEvidence('final');
    finalEvidence.cleanup = state.cleanup;
    const evidenceFindings = privacyFindings(finalEvidence);
    const resultFindings = privacyFindings(state.result);
    record({
      id: 'SAFE-004', category: 'safety', severity: 'blocker',
      name: 'privacy/scope: unified result and sanitized evidence pass privacyFindings (no IPv4/6, local paths, tokens, raw peer/track/route ids); scope productionTouched=false, realListening=false, syntheticAudio=true; raw audio not stored',
      ok: evidenceFindings.length === 0 && resultFindings.length === 0 && state.result.scope.productionTouched === false && state.result.scope.realListening === false,
      expected: { evidenceFindings: 0, resultFindings: 0, productionTouched: false, realListening: false, syntheticAudio: true },
      actual: { evidenceFindings: evidenceFindings.length, evidenceFindingKinds: [...new Set(evidenceFindings.map(f => f.kind))], resultFindings: resultFindings.length, resultFindingKinds: [...new Set(resultFindings.map(f => f.kind))], scope: { productionTouched: state.result.scope.productionTouched, realListening: state.result.scope.realListening, syntheticAudio: state.result.scope.syntheticAudio, realMicrophone: state.result.scope.realMicrophone, realSpeaker: state.result.scope.realSpeaker, realNetwork: state.result.scope.realNetwork } },
      evidence: ['privacy'],
    });
    // Rebuild evidence after the final assertion so the saved copy includes all assertions/cleanup.
    finalEvidence = buildEvidence('final');
    finalEvidence.cleanup = state.cleanup;
    finalEvidence.assertions = state.result.assertions.map(a => ({ id: a.id, status: a.status, category: a.category, name: a.name }));
    const evInfo = writeSafeEvidence(path.join(outDir, OUT_FILES.evidence), finalEvidence);
    addArtifact(state.result, { kind: 'interop-evidence', path: OUT_FILES.evidence, sha256: evInfo.sha256, redacted: true, description: 'Privacy-projected web<->native interop evidence: topology, sanitized snapshots, native event timeline, SFU /stats snapshots/deltas, stderr classification, cleanup.' });
    if (evInfo.minimal) {
      record({ id: 'SAFE-005', category: 'safety', severity: 'blocker', name: 'sanitized evidence written without privacy suppression', ok: false, expected: { minimal: false }, actual: { minimal: true, findings: evInfo.findings }, evidence: [] });
    }
    const statusOverride = flowError ? 'error' : undefined;
    finalizeResult(state.result, { status: statusOverride, cleanup: state.cleanup });
    // Defensive final privacy check before writing the result.
    const preWriteFindings = privacyFindings(state.result);
    if (preWriteFindings.length) {
      console.error(`ERROR: result privacy scan found ${preWriteFindings.length} issue(s): ${preWriteFindings.slice(0, 6).map(f => `${f.path}:${f.kind}`).join(', ')}`);
      const minimal = createResult({
        suiteId: 'interop.web-native', scenarioId: 'INTEROP-01', title: 'Web<->Native interop (evidence suppressed by privacy check)', tier: 'diagnostic',
        git: state.result.git, scope: makeScope(), criteria: { note: 'privacy fallback result' }, unverified: makeUnverified(webCount),
      });
      recordAssertion(minimal, { id: 'SAFE-004', category: 'safety', name: 'privacy scan of full result failed; minimal fallback written', status: 'fail', severity: 'blocker', expected: { findings: 0 }, actual: { findings: preWriteFindings.length, kinds: [...new Set(preWriteFindings.map(f => f.kind))] }, roundId: null });
      finalizeResult(minimal, { status: 'error', cleanup: state.cleanup });
      writeResult(minimal, path.join(outDir, OUT_FILES.result));
      return exitCodeForStatus('error');
    }
    const written = writeResult(state.result, path.join(outDir, OUT_FILES.result));
    console.log(`RESULT ${state.result.status} assertions=${state.result.summary.assertionsPassed}/${state.result.summary.assertionsTotal} fail=${state.result.summary.assertionsFailed} rounds=${state.result.summary.rounds} clients=${state.result.summary.clients} durationMs=${state.result.durationMs}`);
    console.log(`result=${OUT_FILES.result} sha256=${written.sha256} bytes=${written.bytes}`);
    console.log(`evidence=${OUT_FILES.evidence} sha256=${evInfo.sha256} bytes=${evInfo.bytes}`);
    if (state.result.failureEvidence) console.log(`failureEvidence=${state.result.failureEvidence.path} sha256=${state.result.failureEvidence.sha256}`);
    return exitCodeForStatus(state.result.status);
  }
  return exitCodeForStatus(flowError ? 'error' : 'fail');
}

async function main() {
  let args;
  try { args = parseArgs(process.argv.slice(2)); } catch (e) {
    console.error(`args error: ${e.message}\n${usage()}`);
    return 2;
  }
  if (args.help) { console.log(usage()); return 0; }
  if (args.selfTest) return await runSelfTest();
  if (args.preflight) return await runPreflight(args);
  return await runMain(args);
}

main().then(code => { process.exitCode = code; }).catch(e => {
  console.error(`fatal: ${sanitizeErrorText(e?.stack || e?.message || e, { max: 1200 })}`);
  process.exitCode = 2;
});
