// Reusable five-client local-SFU harness for Phase 2 web scenarios.
//
// Topology (all on this machine, no production, no real microphone):
//   one throwaway local SoundIsle SFU (--club, VOICE_IP loopback, temp state) +
//   loopback HTTP/WS front door serving the candidate web files +
//   five isolated headless Chrome clients with deterministic fake-audio WAVs.
//
// It owns results in the unified schema v1 (scripts/automation/lib/result.mjs):
// per-client round snapshots, real #audioDiagExport button clicks -> Chrome
// downloads -> parsed unified diagnostics contract, first-failure evidence
// captured BEFORE cleanup, and post-action page/proxy/SFU error checks.
//
// Scenario modules live in scripts/e2e/scenarios/WEB-E2E-*.mjs and export:
//   export default { id, title, tier?, faultInjection?, criteria?, unverified?, async run(env) {...} }
// The runner starts the environment, calls run(env), catches AbortScenario
// (a recorded product-assertion failure) and always calls env.finish().
//
// Public env API (see docs/automation/PHASE2-FIVE-CLIENT-HARNESS-20270101.md):
//   env.specs / env.clients / env.client(ref) / env.clientIds / env.talkerNames
//   env.eval(ref, fn, ...args), env.waitFor(ref, fn, {label, timeoutMs, args}),
//   env.waitForAll(fn, {clients, label, timeoutMs, args}), env.waitUntil(fn, {...}),
//   env.click(ref, selector, {timeoutMs})   // trusted CDP mouse click
//   env.page(ref), env.cdp(ref), env.sleep(ms)
//   env.check({id, category, name, ok, expected, actual, severity?, required?, roundId?, evidence?, detail?})
//   env.measureRound({roundId, phase, present?, left?, export?, exportClients?, sample?, expectedRoutes?, extra?})
//   env.exportClientDiagnostics(ref, {roundId, expectRoutes}), env.copyClientDiagnostics(ref)
//   env.leaveClient(ref), env.rejoinClient(ref), env.leaveAll()
//   env.gcAudit(), env.throwIfFailed(), env.getExport(roundId, ref), env.setExpectedErrors({...})
//   env.finish()  (runner calls it; writes tests/browser/results/phase2/<scenario>.json)
//
// Client refs: numeric index 0..4, client id ('T1'..), display name ('QA-T1'..),
// or a handle from env.clients.
import { spawn, spawnSync } from 'node:child_process';
import { createServer } from 'node:http';
import { connect as tlsConnect } from 'node:tls';
import { connect as netConnect } from 'node:net';
import { createSocket } from 'node:dgram';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, readdir, rm, stat } from 'node:fs/promises';
import { tmpdir, userInfo, release as osRelease, freemem, totalmem, loadavg, cpus } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launchChrome, openPage, addInitScript, navigate, delay } from '../../browser/lib/cdp.mjs';
import {
  createResult, recordAssertion, recordRound, addArtifact, finalizeResult, writeResult,
  privacyFindings, gitSnapshot, sanitizeErrorText, DEFAULT_UNVERIFIED, enrichRoundDeltas,
  readDiagnosticsCompat, exitCodeForStatus,
} from '../../automation/lib/result.mjs';
import { wavBuffer, WAV_SECONDS_DEFAULT } from './fake-audio.mjs';
import {
  validateExportedDiagnostics, summarizeDiagnosticsExport, REQUIRED_TEXT_SECTIONS, EXPECTED_VERSION, EXPECTED_CACHE, EXPECTED_LABEL,
} from './diagnostics-contract.mjs';
import { createRelayPool } from './udp-relay.mjs';
import { createSignalingProxy } from './signal-proxy.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
export const WORKSPACE = path.resolve(here, '../../..');

export const DEFAULT_CLIENT_SPECS = Object.freeze([
  { id: 'T1', name: 'QA-T1', role: 'talker', freq: 220, amp: 0.30, seed: 1 },
  { id: 'T2', name: 'QA-T2', role: 'talker', freq: 330, amp: 0.22, seed: 2 },
  { id: 'Q3', name: 'QA-Q3', role: 'quiet', amp: 0.004, seed: 3 },
  { id: 'Q4', name: 'QA-Q4', role: 'quiet', amp: 0.004, seed: 4 },
  { id: 'Q5', name: 'QA-Q5', role: 'quiet', amp: 0.004, seed: 5 },
]);

export const DEFAULT_PORTS = Object.freeze({ sfuTcp: 17839, sfuUdp: 17838, http: 18080 });
export const DEFAULT_SAMPLE = Object.freeze({
  master: true, masterWindows: 20, masterWindowMs: 150, masterFillMs: 350, quietThreshold: 0.01, routeMeasureMs: 800,
});
export const DEFAULT_DIRS = Object.freeze({
  outDir: 'tests/browser/results/phase2', artifactsSubdir: 'diagnostics',
});

const SENSITIVE_KEY_RE = /^(?:token|access|accessToken|invite|inviteToken|authorization|password|passwd|secret|privateKey|room|roomCode|roomId|sessionToken|cookie|headers)$/i;
const ADDRESS_KEY_RE = /^(?:address|ip|relatedAddress|relatedIp)$/i;
const ICE_KEY_RE = /^(?:usernameFragment|iceLocalUsernameFragment|iceRemoteUsernameFragment)$/;
const TRACK_ID_KEY_RE = /^(?:trackIdentifier|trackId|selfTrackId)$/;
const TRACK_ID_LIST_KEY_RE = /^(?:trackIds|selfTrackIds)$/;
const TRACK_ALIAS_RE = /^(?:track-[A-Za-z0-9_-]+|<redacted-track-id>)$/;
const ROUTE_ALIAS_RE = /^(?:成员\d+-(?:mic|sound|screen)|route-[A-Za-z0-9_-]+|<redacted-route-id>)$/;
const PEER_ALIAS_RE = /^(?:成员\d+|成员-[A-Za-z0-9_-]+)$/;
const IPV4_RE = /(?<![\d.])(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(?:25[0-5]|2[0-4]\d|1?\d?\d)(?![\d.])/g;
const WS_PLACEHOLDER = '<redacted-ip>';
const ADDRESS_PLACEHOLDERS = new Set(['', WS_PLACEHOLDER, '<redacted-non-loopback>']);
const DEVICE_PLACEHOLDERS = new Set(['', '<redacted-device-id>']);

// Non-reversible, privacy-safe aliases for raw session ids that may appear in
// round snapshots / failure evidence. Matching the identifiers accepted by
// result.mjs privacyFindings (track-*, route-*, 成员N / 成员-*).
export function aliasTrackId(raw) {
  if (raw == null || raw === '') return raw;
  const s = String(raw);
  if (TRACK_ALIAS_RE.test(s)) return s;
  return `track-${sha256(s).slice(0, 10)}`;
}
export function aliasRouteId(raw) {
  if (raw == null || raw === '') return raw;
  const s = String(raw);
  if (ROUTE_ALIAS_RE.test(s)) return s;
  return `route-${sha256(s).slice(0, 10)}`;
}
export function aliasPeerId(raw) {
  if (raw == null || raw === '') return raw;
  const s = String(raw);
  if (PEER_ALIAS_RE.test(s)) return s;
  return `成员-${sha256(s).slice(0, 8)}`;
}

// Key-aware privacy transform shared by evidence and artifact sanitizers.
// Returns null when the value is not key-special; { drop:true } for sensitive
// keys; otherwise { value } with an already-safe replacement.
function privacyKeyTransform(key, value) {
  if (SENSITIVE_KEY_RE.test(key)) return { drop: true };
  if (ICE_KEY_RE.test(key) && typeof value === 'string') return { value: value ? '<redacted-ice-ufrag>' : value };
  if (TRACK_ID_KEY_RE.test(key) && typeof value === 'string') return { value: aliasTrackId(value) };
  if (TRACK_ID_LIST_KEY_RE.test(key) && Array.isArray(value)) return { value: value.map(x => (typeof x === 'string' ? aliasTrackId(x) : x)) };
  if ((key === 'track' || key === 'selfTrack') && value && typeof value === 'object' && !Array.isArray(value) && typeof value.id === 'string' && value.id) {
    const next = aliasTrackId(value.id);
    if (next !== value.id) return { value: { ...value, id: next } };
    return null;
  }
  if (key === 'routeId' && typeof value === 'string') return { value: aliasRouteId(value) };
  if (key === 'routeIds' && Array.isArray(value)) return { value: value.map(x => (typeof x === 'string' ? aliasRouteId(x) : x)) };
  if ((key === 'peerId' || key === 'selfId') && typeof value === 'string') return { value: aliasPeerId(value) };
  if (ADDRESS_KEY_RE.test(key) && typeof value === 'string') return { value: ADDRESS_PLACEHOLDERS.has(value) ? value : WS_PLACEHOLDER };
  if ((key === 'deviceId' || key === 'groupId' || key === 'sinkId') && typeof value === 'string') return { value: DEVICE_PLACEHOLDERS.has(value) ? value : '<redacted-device-id>' };
  return null;
}

export class AbortScenario extends Error {
  constructor(message = 'scenario aborted after a recorded assertion failure') {
    super(message);
    this.name = 'AbortScenario';
  }
}

// Raised by start() before any temp/Chrome/SFU work when the shared host is too
// memory/CPU-starved for meaningful audio measurements. The runner records a
// status=error summary entry (INFRA/HOST-LOAD) without overwriting a scenario
// result file or starting a 30–70 s starved run.
export class HostStarvedError extends Error {
  constructor(info) {
    super(`host resource gate failed before start: free ${info.freeMemMB}MB/${info.totalMemMB}MB (${info.freeMemPct}%), CPU ${info.cpuLoadPct}% (thresholds: free>=${info.minFreeMemMB}MB, cpu<=${info.maxCpuLoadPct}%)`);
    this.name = 'HostStarvedError';
    this.info = info;
  }
}

const sha256 = data => createHash('sha256').update(data).digest('hex');
const nowIso = () => new Date().toISOString();
const logTs = () => new Date().toISOString().slice(11, 19);
const round4 = (v, d = 4) => (typeof v === 'number' && Number.isFinite(v) ? Number(v.toFixed(d)) : (v ?? null));
const uniq = arr => [...new Set(arr)];
const sleep = ms => delay(ms);

// Host load snapshot (free RAM always; CPU load best-effort). Recorded in
// environment.host so audio failures caused by a starved shared host can be
// triaged as INFRA/HOST-LOAD rather than product failures.
function hostSnapshot() {
  let free = 0, total = 0;
  try { free = freemem(); total = totalmem(); } catch {}
  let cpuLoadPct = null;
  if (process.platform === 'win32') {
    try {
      const r = spawnSync('powershell', ['-NoProfile', '-Command', "$l=(Get-CimInstance Win32_Processor | Measure-Object -Property LoadPercentage -Average).Average; if($l -ne $null){[math]::Round($l)}else{0}"], { encoding: 'utf8', timeout: 5000, windowsHide: true });
      const n = parseInt(String(r.stdout || '').trim(), 10);
      if (Number.isFinite(n)) cpuLoadPct = n;
    } catch {}
  } else {
    try { cpuLoadPct = Math.round(Math.min(100, (loadavg()[0] / Math.max(1, cpus().length)) * 100)); } catch {}
  }
  return {
    capturedAt: nowIso(),
    freeMemMB: Math.round(free / 1048576), totalMemMB: Math.round(total / 1048576),
    freeMemPct: total > 0 ? Number(((free / total) * 100).toFixed(1)) : null,
    cpuLoadPct,
  };
}

function tcpOpen(port, timeoutMs = 700) {
  return new Promise(resolve => {
    const s = netConnect({ host: '127.0.0.1', port }, () => { s.destroy(); resolve(true); });
    s.on('error', () => resolve(false));
    s.setTimeout(timeoutMs, () => { s.destroy(); resolve(false); });
  });
}
function udpFree(port, timeoutMs = 900) {
  return new Promise(resolve => {
    const s = createSocket('udp4');
    let done = false;
    const finish = v => { if (done) return; done = true; try { s.close(); } catch {} resolve(v); };
    s.once('error', () => finish(false));
    s.bind({ port, address: '127.0.0.1', exclusive: true }, () => finish(true));
    setTimeout(() => finish(false), timeoutMs);
  });
}

async function killProc(proc) {
  if (!proc || proc.exitCode !== null || proc.signalCode) return;
  await new Promise(resolve => {
    const k = spawn('taskkill', ['/pid', String(proc.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
    const t = setTimeout(resolve, 5000);
    k.on('exit', () => { clearTimeout(t); resolve(); });
    k.on('error', () => { clearTimeout(t); resolve(); });
  });
  await Promise.race([new Promise(resolve => proc.once('exit', resolve)), sleep(2500)]);
}

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml', '.json': 'application/json', '.png': 'image/png', '.ico': 'image/x-icon',
  '.woff2': 'font/woff2', '.map': 'application/json',
};

// ---------------------------------------------------------------------------
// Sanitizers (defense in depth for evidence/artifacts; never store raw IPs,
// local paths, temp dirs, OS account names or credentials in committed JSON).
// ---------------------------------------------------------------------------
export function sanitizeEvidenceString(input, { tempDir = '', workspace = '', username = '' } = {}) {
  let s = String(input ?? '');
  for (const p of [tempDir, workspace]) {
    if (p && p.length > 3) {
      s = s.split(p).join('<local-path>').split(p.replace(/\\/g, '/')).join('<local-path>');
    }
  }
  s = sanitizeErrorText(s, { max: 4000 });
  s = s.replace(/[A-Za-z]:\/[^\s"']*/g, '<local-path>');
  if (username && username.length >= 3) {
    s = s.replace(new RegExp(`(?<![A-Za-z0-9])${username.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![A-Za-z0-9])`, 'gi'), '<local-user>');
  }
  return s;
}

export function sanitizeEvidenceDeep(value, ctx = {}) {
  const seen = new WeakSet();
  const walk = (v, key = '') => {
    const tv = privacyKeyTransform(key, v);
    if (tv) return tv.drop ? undefined : walk(tv.value, '');
    if (typeof v === 'string') return sanitizeEvidenceString(v, ctx);
    if (!v || typeof v !== 'object') return v;
    if (seen.has(v)) return '[circular]';
    seen.add(v);
    if (Array.isArray(v)) return v.map(walk);
    const out = {};
    for (const [k, val] of Object.entries(v)) {
      const t = privacyKeyTransform(k, val);
      if (t) { if (!t.drop) out[k] = walk(t.value, ''); continue; }
      out[k] = walk(val, k);
    }
    return out;
  };
  return walk(value);
}

// Sanitize a diagnostics bundle destined for the Git-committed artifacts dir.
// Replaces every IPv4 (including loopback), local path, credentials, local
// account name and any non-placeholder candidate address. Returns redaction counts.
export function sanitizeArtifactDeep(value, ctx = {}) {
  let redactions = 0;
  const seen = new WeakSet();
  const tempDirCtx = { tempDir: ctx.tempDir || '', workspace: ctx.workspace || '', username: ctx.username || '' };
  const cleanString = s => {
    let x = s;
    for (const p of [tempDirCtx.tempDir, tempDirCtx.tempDir.replace(/\\/g, '/'), tempDirCtx.workspace, tempDirCtx.workspace.replace(/\\/g, '/')]) {
      if (p && p.length > 3) x = x.split(p).join('<local-path>');
    }
    if (IPV4_RE.test(x)) { IPV4_RE.lastIndex = 0; x = x.replace(IPV4_RE, WS_PLACEHOLDER); redactions++; }
    if (/[A-Za-z]:\\|\\\\[^\s"']|\/(?:Users|home|root|tmp)\//.test(x) || /[A-Za-z]:\//.test(x)) {
      x = x.replace(/[A-Za-z]:\\[^"'\r\n]*/g, '<local-path>').replace(/[A-Za-z]:\/[^"'\r\n]*/g, '<local-path>')
        .replace(/\\\\[^"'\r\n]+/g, '<local-path>').replace(/\/(?:Users|home|root|tmp)\/[^"'\r\n]*/g, '<local-path>');
      redactions++;
    }
    if (/\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/i.test(x)) { x = x.replace(/\bBearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer <redacted>'); redactions++; }
    if (tempDirCtx.username && tempDirCtx.username.length >= 3) {
      const re = new RegExp(`(?<![A-Za-z0-9])${tempDirCtx.username.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![A-Za-z0-9])`, 'gi');
      if (re.test(x)) { re.lastIndex = 0; x = x.replace(re, '<local-user>'); redactions++; }
    }
    return x;
  };
  const walk = (v, key) => {
    const tv = privacyKeyTransform(key, v);
    if (tv) {
      if (tv.drop) { redactions++; return undefined; }
      if (Array.isArray(tv.value)) {
        if (JSON.stringify(tv.value) !== JSON.stringify(v)) redactions++;
        return tv.value.map(x => (typeof x === 'string' ? cleanString(x) : walk(x, '')));
      }
      if (tv.value !== v) redactions++;
      if (typeof tv.value === 'string') return cleanString(tv.value);
      return walk(tv.value, '');
    }
    if (typeof v === 'string') return cleanString(v);
    if (!v || typeof v !== 'object') return v;
    if (seen.has(v)) return '[circular]';
    seen.add(v);
    if (Array.isArray(v)) return v.map(item => walk(item, ''));
    const out = {};
    for (const [k, val] of Object.entries(v)) {
      const t = privacyKeyTransform(k, val);
      if (t) {
        if (t.drop) { redactions++; continue; }
        if (Array.isArray(t.value) ? JSON.stringify(t.value) !== JSON.stringify(val) : t.value !== val) redactions++;
        const w = walk(t.value, '');
        if (w !== undefined) out[k] = w;
        continue;
      }
      const w = walk(val, k);
      if (w !== undefined) out[k] = w;
    }
    return out;
  };
  const result = walk(value, '');
  return { value: result, redactions };
}

// ---------------------------------------------------------------------------
// Page functions (serialized into the page; must be self-contained).
// ---------------------------------------------------------------------------
async function pageJoinSetup(spec) {
  const $n = document.getElementById('nick');
  $n.value = spec.name;
  localStorage.nick = spec.name;
  document.getElementById('autoMic').checked = true;
  // Browser NS can strongly attenuate a synthetic steady harmonic; this targets
  // the SFU/WebAudio graph and mirrors the Phase 1 five-client baseline stimulus.
  const nz = document.getElementById('noise');
  nz.checked = false;
  document.getElementById('homeNoise').checked = false;
  if (spec.role === 'quiet') {
    const s = document.getElementById('sensitivity');
    s.value = -65; s.oninput();
  }
  // Production hostname is in fixed-club mode; emulate that flag on loopback
  // without patching app files (same as the Phase 1 baseline script).
  hello.club = true;
  return { name: spec.name, joinDisabled: document.getElementById('join').disabled, joinHidden: document.getElementById('join').hidden };
}

async function pageCollectRound(args) {
  const { present, sample } = args;
  const r4 = (v, d = 4) => (typeof v === 'number' && Number.isFinite(v) ? Number(v.toFixed(d)) : (v ?? null));
  const diag = audioDiagnostics();
  const audit = __qa.snapshot();
  const domAudios = document.querySelectorAll('#audios audio').length;
  let session;
  try {
    session = {
      inRoom: !!room, hasSelf: !!self, peerCount: peers.size,
      wsState: typeof ws !== 'undefined' ? (ws?.readyState ?? null) : null,
      upState: up?.connectionState ?? null, downState: down?.connectionState ?? null,
      selfMicLive: tracks.mic?.readyState === 'live', selfProcessor: !!tracks.mic && processors.has(tracks.mic),
      selfSpeaking: !!self?.speaking, selfMic: !!self?.mic,
      inputsContextState: typeof ctx !== 'undefined' ? (ctx?.state ?? null) : null,
      outputCtxState: outputCtx?.state ?? null,
      outputStateName: outputStateName(),
      liveTracks: { mic: !!tracks.mic, screen: !!tracks.screen, sound: !!tracks.sound },
      dormant: Object.fromEntries(['mic', 'screen', 'sound'].map(k => [k, !!senders?.[k] && !senders[k].track])),
      remoteNames: [...peers.values()].filter(p => p !== self).map(p => p.name),
      allPeerNames: [...peers.values()].map(p => p.name),
    };
  } catch (e) { session = { error: String(e?.message || e) }; }
  const remotes = [...peers.values()].filter(p => p !== self).map(p => {
    const t = p.tracks?.mic, id = t?.id || null;
    // The SFU keeps the stable track id "<peerId>-mic" across leave/rejoin, so
    // the audit history can hold the released old source record and the new
    // live one under the same track id. Count ACTIVE records for the live graph
    // (each current remote track must have exactly one), and keep the historical
    // record count as separate transparency evidence.
    const allSources = id ? audit.sourceDetails.filter(s => s.trackIds.includes(id)) : [];
    const sources = allSources.filter(s => s.alive && !s.disconnected);
    const route = p.audioRoutes?.mic || null;
    const droute = diag.routes.find(r => r.peerId === p.id && r.kind === 'mic') || null;
    return {
      peerId: p.id, name: p.name, mic: !!p.mic, speaking: !!p.speaking,
      talkClass: p.main?.box?.classList.contains('talk') ?? null,
      trackId: id, trackState: t?.readyState || 'none', route: !!route,
      routeSourceKind: route?.src?.constructor?.name || null,
      hasSpeechAnalyser: !!route?.speechAnalyser,
      analyserSameCtx: !!route?.speechAnalyser && route.speechAnalyser.context === route.ctx,
      sources: sources.length,
      historicalSources: allSources.length,
      routeSources: sources.filter(s => s.hasRouteGain).length,
      meterSources: sources.filter(s => !s.hasRouteGain).length,
      liveSources: sources.filter(s => s.alive && !s.disconnected).length,
      anchorPaused: p.audios?.mic?.paused ?? null,
      anchorMuted: p.audios?.mic?.muted ?? null,
      anchorConnected: p.audios?.mic?.isConnected ?? null,
      anchorReadyState: p.audios?.mic?.readyState ?? null,
      level: droute?.level ?? p.level, targetGain: droute?.targetGain ?? route?.targetGain ?? null,
      gainNodeValue: droute?.gainNodeValue ?? route?.gain?.gain?.value ?? null,
      reason: droute?.reason ?? null,
      playFailures: droute?.playFailures ?? null,
      contextState: droute?.contextState ?? route?.ctx?.state ?? null,
      trackEnded: droute?.trackEnded ?? null,
    };
  });
  const remoteTrackIds = new Set(remotes.map(r => r.trackId).filter(Boolean));
  // Only currently ACTIVE app sources count toward the live graph. Released
  // route/input sources stay in the audit history with disconnected/alive=false.
  const activeSourceDetails = audit.sourceDetails.filter(s => s.alive && !s.disconnected);
  const nonRoute = activeSourceDetails.filter(s => !s.hasRouteGain);
  const remoteExtraSources = nonRoute.filter(s => s.trackIds.some(id => remoteTrackIds.has(id)));
  const nonRemoteNonRoute = nonRoute.filter(s => !s.trackIds.some(id => remoteTrackIds.has(id)));
  const inputCaptureSources = nonRemoteNonRoute.filter(s => s.trackIds.length > 0).length;
  const zeroTrackSources = nonRemoteNonRoute.filter(s => s.trackIds.length === 0).length;
  const expectedInputCapture = present ? 1 : 0;
  const otherSources = Math.max(0, inputCaptureSources - expectedInputCapture) + zeroTrackSources;
  const selfTrackId = tracks.mic?.id || null;
  const selfTrackSources = selfTrackId ? audit.sourceDetails.filter(s => s.trackIds.includes(selfTrackId)).length : 0;
  const routeSources = activeSourceDetails.filter(s => s.hasRouteGain).length;
  // The app legitimately creates one MediaStreamDestination per input-capture
  // pipeline (processed mic -> outgoing track). Any destination beyond that is
  // counted as a MediaStreamDestination created for remote audio (must be 0).
  const inputCaptureSourcesCreated = Math.max(0, audit.appSourcesCreated - diag.routesCreated);
  const mediaDestinationsForRemote = Math.max(0, audit.appDestinationsCreated - inputCaptureSourcesCreated);

  // --- master output RMS/peak windows (QA AnalyserNode on the existing final node) ---
  let master = null;
  if (present && sample.master) {
    const tap = __qa.tapMaster();
    if (!tap.ok) master = { error: tap.error || 'tapMaster failed' };
    else {
      try {
        const post = __qa._master?.post;
        if (!post) master = { error: 'master tap post analyser missing' };
        else {
          await __qa.sleep(sample.masterFillMs);
          const buf = new Float32Array(post.fftSize);
          const rmsList = []; let quiet = 0, peak = 0, minRms = Infinity, maxRms = 0, peakWindow = 0;
          for (let w = 0; w < sample.masterWindows; w++) {
            const start = performance.now();
            let sumSq = 0, n = 0, wPeak = 0;
            do {
              post.getFloatTimeDomainData(buf);
              for (let j = 0; j < buf.length; j++) { const v = buf[j]; sumSq += v * v; n++; const a = Math.abs(v); if (a > wPeak) wPeak = a; }
              const remain = sample.masterWindowMs - (performance.now() - start);
              if (remain <= 0) break;
              await __qa.sleep(Math.min(25, remain));
            } while (performance.now() - start < sample.masterWindowMs);
            const rms = Math.sqrt(sumSq / Math.max(1, n));
            rmsList.push(Number(rms.toFixed(4)));
            if (rms < sample.quietThreshold) quiet++;
            if (rms < minRms) minRms = rms;
            if (rms > maxRms) maxRms = rms;
            if (wPeak > peak) { peak = wPeak; peakWindow = w; }
          }
          const mean = rmsList.length ? rmsList.reduce((a, b) => a + b, 0) / rmsList.length : null;
          master = {
            ok: true, windowMs: sample.masterWindowMs, requestedWindows: sample.masterWindows, windows: rmsList.length,
            silentWindows: quiet, quietThreshold: sample.quietThreshold,
            meanRms: r4(mean), minRms: r4(minRms === Infinity ? null : minRms), maxRms: r4(maxRms), peak: r4(peak), peakWindow,
            rmsList, fillMs: sample.masterFillMs,
            tap: { finalSource: tap.finalSource, finalIsLimiter: tap.finalIsLimiter, outputGuardPresent: tap.outputGuardPresent, finalNodeIsGuard: tap.finalNodeIsGuard, contextState: window.soundIsleAudioDebug?.outputCtx?.state ?? null },
          };
        }
      } catch (e) { master = { error: String(e?.message || e) }; }
      finally { try { __qa.releaseMaster(); } catch {} }
    }
  }

  // --- per-route analyser RMS (existing speech-highlight AnalyserNode; no new source) ---
  let routeMeasures = [];
  if (present) {
    const tracks = remotes.filter(r => r.trackId && r.mic);
    const tapResults = tracks.map(t => { try { return __qa.tapTrack(t.trackId); } catch (e) { return { ok: false, error: String(e?.message || e) }; } });
    const measured = await Promise.all(tracks.map(async (t, i) => {
      if (!tapResults[i]?.ok) return { ok: false, error: tapResults[i]?.error || 'tap failed' };
      try {
        const m = await __qa.measureTrack(t.trackId, sample.routeMeasureMs);
        if (m.error) return { ok: false, error: m.error };
        return { ok: true, rms: r4(m.rms), peak: r4(m.peak), gainValue: r4(m.gainValue), contextState: m.contextState };
      } catch (e) { return { ok: false, error: String(e?.message || e) }; }
    }));
    for (const t of tracks) { try { __qa.releaseTap(t.trackId); } catch {} }
    routeMeasures = tracks.map((t, i) => ({ trackId: t.trackId, peerId: t.peerId, name: t.name, ok: measured[i].ok, ...(measured[i].ok ? { rms: measured[i].rms, peak: measured[i].peak, gainValue: measured[i].gainValue, contextState: measured[i].contextState } : { error: measured[i].error }) }));
  }

  // --- complete schema-3 diagnostics read (compact projection; also advances sampling window) ---
  const bundle = await window.soundIsleAudioDebug.diagnosticsFull();
  const rtp = bundle.rtp || {}, rt = bundle.runtime || {}, app = bundle.app || {};
  const inbound = (rtp.inbound || []).map(x => ({
    peerName: x.peerName, peerId: x.peerId, trackKind: x.trackKind, ssrc: x.ssrc ?? null,
    packetsReceived: x.packetsReceived, packetsLost: x.packetsLost, bytesReceived: x.bytesReceived,
    jitterMs: r4(x.jitterMs, 3),
    jitterBufferDelayCumulativeSeconds: x.jitterBufferDelay ?? null, jitterBufferDelay: x.jitterBufferDelay ?? null,
    jitterBufferDelayAvgMs: r4(x.jitterBufferDelayAvgMs, 3), jitterBufferEmittedCount: x.jitterBufferEmittedCount,
    concealedSamples: x.concealedSamples, silentConcealedSamples: x.silentConcealedSamples, concealmentEvents: x.concealmentEvents,
    jitterBufferTargetDelay: x.jitterBufferTargetDelay ?? null, jitterBufferMinimumDelay: x.jitterBufferMinimumDelay ?? null,
    insertedSamplesForDeceleration: x.insertedSamplesForDeceleration ?? null, removedSamplesForAcceleration: x.removedSamplesForAcceleration ?? null,
    totalProcessingDelay: x.totalProcessingDelay ?? null, totalSamplesDuration: x.totalSamplesDuration ?? null,
    totalSamplesReceived: x.totalSamplesReceived ?? null, audioLevel: x.audioLevel ?? null,
    fecPacketsReceived: x.fecPacketsReceived ?? null, fecPacketsDiscarded: x.fecPacketsDiscarded ?? null,
    windowDelta: x.windowDelta ? { ...x.windowDelta } : null,
  }));
  const outbound = (rtp.outbound || []).map(x => ({
    senderKind: x.senderKind, mid: x.mid ?? null, ssrc: x.ssrc ?? null,
    packetsSent: x.packetsSent, bytesSent: x.bytesSent,
    retransmittedPacketsSent: x.retransmittedPacketsSent ?? null, retransmittedBytesSent: x.retransmittedBytesSent ?? null,
    nackCount: x.nackCount ?? null, targetBitrate: x.targetBitrate ?? null, active: x.active ?? null,
    windowDelta: x.windowDelta ? { ...x.windowDelta } : null,
  }));
  const candRows = [...(rtp.raw?.up || []), ...(rtp.raw?.down || [])].filter(r => r.type === 'local-candidate' || r.type === 'remote-candidate');
  const addrOk = new Set(['', '<redacted-ip>', '<redacted-non-loopback>']);
  const candidatesRedactionOk = candRows.every(r => ['address', 'ip', 'relatedAddress', 'relatedIp'].every(k => r[k] == null || addrOk.has(r[k])));
  const appRoutes = (app.routes || []).map(x => ({
    id: x.id, routeId: x.routeId, peerName: x.peerName, kind: x.kind, reason: x.reason, level: x.level, targetGain: x.targetGain,
    gainNodeValue: r4(x.gainNodeValue, 3), contextState: x.contextState,
    anchorPaused: x.anchorPaused, anchorMuted: x.anchorMuted, playFailures: x.playFailures || 0,
    pauseTransitions: x.elementTransitions?.pause ?? null, resumeTransitions: x.elementTransitions?.resume ?? null,
    sourceKind: x.chain?.sourceKind || x.sourceKind || null, mediaElementSource: !!x.chain?.mediaElementSource,
  }));
  const routeSignals = (rt.routeSignals || []).map(x => ({ routeId: x.routeId, peerName: x.peerName, kind: x.kind, speaking: !!x.speaking, rms: x.rms, peak: x.peak, rmsDb: x.rmsDb }));
  const elements = (rt.elements || []).map(x => ({ paused: !!x.paused, muted: !!x.muted, readyState: x.readyState, currentTime: r4(x.currentTime, 2), connected: x.connected !== false }));
  // Raw page-side release history keeps the synthetic fixture peer names (QA-*),
  // so scenarios can attribute member-left/leave releases to the right peer.
  // (The sanitized bundle's alias-only recentRoutes stay in diagnostics.live.)
  const recentRoutes = (diag.recentRoutes || []).slice(-8).map(r => ({ peerName: r.peerName || '', kind: r.kind, endReason: r.endReason || '', reason: r.reason || '' }));
  const bundleSummary = {
    schema: bundle.schema, kind: bundle.kind, version: bundle.version, cacheVersion: bundle.cacheVersion,
    generatedAt: bundle.generatedAt, selfName: (rt.peers || []).find(p => p.isSelf)?.name || null,
    sampling: bundle.sampling || null, productionTouched: bundle.productionTouched, realListening: bundle.realListening,
    privacy: bundle.privacy || null, unverified: (bundle.unverified || []).map(u => ({ id: u.id })),
    app: {
      activeRoutes: app.activeRoutes, activeElements: app.activeElements, summary: app.summary?.reason ?? null,
      outputState: app.output?.state ?? null, outputContextState: app.output?.contextState ?? null,
      routes: appRoutes, sourcesCreated: app.sourcesCreated, sourcesReleased: app.sourcesReleased,
      routesCreated: app.routesCreated, routesReplaced: app.routesReplaced, routesReleased: app.routesReleased,
      elementsCreated: app.elementsCreated, elementsReleased: app.elementsReleased,
      recentRouteCount: (app.recentRoutes || []).length, recentRoutes,
    },
    runtime: {
      routeCount: rt.routeCount, inputContextState: rt.inputContextState ?? null, outputContextState: rt.outputContextState ?? null,
      elementEventTotals: rt.elementEventTotals || null, elementPauseCount: rt.elementPauseCount ?? null,
      elementTransitions: rt.elementTransitions || null, routeCounters: rt.routeCounters || null,
      liveTracks: rt.liveTracks || null, dormantSendTransceivers: rt.dormantSendTransceivers || null,
      deviceCount: (rt.devices || []).length, peerCount: (rt.peers || []).length,
      selectedOutputLabel: rt.selectedOutputLabel || '', elements, routeSignals, visibility: rt.visibility ?? null,
    },
    rtp: {
      error: rtp.error ? { name: rtp.error.name || 'Error', message: String(rtp.error.message || '').slice(0, 300) } : null,
      capturedAt: rtp.capturedAt ?? null, sdp: rtp.sdp || { audioLevelOffered: false, audioLevelNegotiated: false },
      inbound, outbound, remoteInboundCount: (rtp.remoteInbound || []).length,
      candidatePairs: (rtp.candidatePairs || []).length, rawUp: rtp.raw?.up?.length || 0, rawDown: rtp.raw?.down?.length || 0,
      candidateAddressRedactionOk: candidatesRedactionOk, rawCandidateCount: candRows.length,
      codecs: (rtp.codecs || []).map(c => `${c.mimeType}/${c.channels}`),
    },
    diagnosticsTextLength: (bundle.diagnosticsText || '').length,
  };
  return {
    capturedAt: Date.now(), capturedAtIso: new Date().toISOString(),
    session, remotes, routeMeasures, master,
    graph: {
      activeRoutes: diag.activeRoutes, routeIds: diag.routes.map(r => r.id), remoteTrackCount: remotes.length,
      routeSources, inputCaptureSources, speechMeterSources: remoteExtraSources.length, otherSources,
      appSourcesCreated: audit.appSourcesCreated, appSourcesAlive: audit.appSourcesAlive, appSourcesDisconnected: audit.appSourcesDisconnected,
      mediaElementSources: audit.counts.mediaElementSources, mediaDestinationsForRemote,
      auditedDestinationsCreated: audit.appDestinationsCreated, auditedInputCaptureSourcesCreated: inputCaptureSourcesCreated,
      activeGains: audit.appGainsAlive, auditedGainsCreated: audit.appGainsCreated, auditedGainsDisconnected: audit.appGainsDisconnected,
      auditedAnalysersCreated: audit.counts.analysers,
      activeAudioElements: domAudios, domAnchors: domAudios, selfTrackSources,
      screenNodes: 0, sharedSoundNodes: remotes.filter(r => r.kind === 'sound').length,
      liveTracks: { ...(session.liveTracks || { mic: false, screen: false, sound: false }) },
      dormantSendTransceivers: { mic: !!session.dormant?.mic, screen: !!session.dormant?.screen, sound: !!session.dormant?.sound },
      counters: {
        sourcesCreated: diag.sourcesCreated, sourcesReleased: diag.sourcesReleased,
        routesCreated: diag.routesCreated, routesReplaced: diag.routesReplaced, routesReleased: diag.routesReleased,
        elementsCreated: diag.elementsCreated, elementsReleased: diag.elementsReleased,
        outputCreateCount: diag.output.createCount, outputCloseCount: diag.output.closeCount,
        auditSourcesCreated: audit.appSourcesCreated, auditSourcesDisconnected: audit.appSourcesDisconnected,
        auditGainsCreated: audit.appGainsCreated, auditGainsDisconnected: audit.appGainsDisconnected,
      },
      recentRoutes, recentRouteCount: (diag.recentRoutes || []).length,
      activeElements: diag.activeElements, streamSources: diag.streamSources, gains: diag.gains,
      auditErrors: audit.errors?.slice(-5) || [],
    },
    page: {
      title: document.title || '', visibility: document.visibilityState,
      roomVisible: !document.getElementById('room')?.hidden, homeVisible: !document.getElementById('home')?.hidden,
      modalOpen: !!document.getElementById('modal')?.open, personRows: document.querySelectorAll('.person').length,
    },
    bundleSummary,
  };
}

async function pageExportPrepare() {
  await __qa.sleep(150);
  let direct = null, directError = null;
  try { direct = await window.soundIsleAudioDebug.diagnosticsFull(); } catch (e) { directError = String(e?.message || e); }
  let rawGetStats = null, rawError = null;
  try {
    const downStats = typeof down !== 'undefined' && down ? await down.getStats() : new Map();
    const upStats = typeof up !== 'undefined' && up ? await up.getStats() : new Map();
    let inboundStreams = 0, inboundPackets = 0, inboundBytes = 0;
    for (const s of downStats.values()) if (s.type === 'inbound-rtp' && s.kind === 'audio') { inboundStreams++; inboundPackets += s.packetsReceived || 0; inboundBytes += s.bytesReceived || 0; }
    let outboundRows = 0, outboundPackets = 0, outboundBytes = 0, outboundMicPackets = null, outboundMicBytes = null;
    for (const s of upStats.values()) if (s.type === 'outbound-rtp' && s.kind === 'audio') { outboundRows++; outboundPackets += s.packetsSent || 0; outboundBytes += s.bytesSent || 0; }
    try {
      const sender = typeof senders !== 'undefined' ? senders?.mic : null;
      if (sender) {
        const rows = await sender.getStats();
        for (const s of rows.values()) if (s.type === 'outbound-rtp' && s.kind === 'audio') { outboundMicPackets = s.packetsSent ?? null; outboundMicBytes = s.bytesSent ?? null; }
      }
    } catch {}
    rawGetStats = { inboundStreams, inboundPackets, inboundBytes, outboundRows, outboundPackets, outboundBytes, outboundMicPackets, outboundMicBytes, from: 'raw down.getStats()/up.getStats()/senders.mic.getStats()' };
  } catch (e) { rawError = String(e?.message || e); }
  return { direct, directError, rawGetStats, rawError, beforeStamp: document.getElementById('audioDiagUpdated')?.textContent || '' };
}

async function pageExportFinish(args) {
  const { timeoutMs = 15000 } = args;
  const deadline = performance.now() + timeoutMs;
  let done = false;
  while (performance.now() < deadline) {
    await __qa.sleep(100);
    const stamp = document.getElementById('audioDiagUpdated')?.textContent || '';
    const b = document.getElementById('audioDiagExport');
    if (stamp.startsWith('已生成 soundisle-') && b && b.textContent === '导出诊断' && !b.disabled && !b.dataset.busy) { done = true; break; }
  }
  await __qa.sleep(200);
  const btn = document.getElementById('audioDiagExport');
  const modal = document.getElementById('modal');
  const ui = {
    done,
    stamp: document.getElementById('audioDiagUpdated')?.textContent || '',
    text: document.getElementById('audioDiagText')?.textContent || '',
    buttonText: btn?.textContent || '', buttonDisabled: !!btn?.disabled, buttonBusy: btn?.dataset?.busy === '1',
    toast: document.getElementById('toast')?.textContent || '', toastVisible: !document.getElementById('toast')?.hidden,
    modalOpenBeforeClose: !!modal?.open,
  };
  if (modal?.open) { const c = document.getElementById('close'); if (c) c.click(); for (let i = 0; i < 30 && modal.open; i++) await __qa.sleep(40); }
  ui.modalClosed = !modal?.open;
  if (!done) ui.error = 'export did not finish (stamp/button restore)';
  return ui;
}

async function pageCopyFinish() {
  const btn = document.getElementById('audioDiagCopy');
  let copied = false, fallbackToast = false;
  for (let i = 0; i < 100; i++) {
    await __qa.sleep(100);
    const t = document.getElementById('toast')?.textContent || '';
    if (btn?.textContent === '已复制') { copied = true; break; }
    if (t.includes('已选中诊断文本')) { fallbackToast = true; break; }
    if (t.includes('复制失败')) break;
  }
  await __qa.sleep(200);
  const toast = document.getElementById('toast')?.textContent || '';
  let clipboardText = null, clipboardError = null;
  try {
    if (navigator.clipboard?.readText) {
      clipboardText = await Promise.race([
        navigator.clipboard.readText(),
        new Promise((_, rej) => setTimeout(() => rej(new Error('clipboard-read-timeout')), 1200)),
      ]);
    } else clipboardError = 'clipboard-read-unavailable';
  } catch (e) { clipboardError = String(e?.name || e?.message || e); }
  const text = document.getElementById('audioDiagText')?.textContent || '';
  let selectionLength = 0;
  try { selectionLength = String(window.getSelection?.() || '').length; } catch {}
  const out = {
    copied, fallbackToast, toast, text, textLength: text.length, selectionLength,
    clipboardText, clipboardError, buttonText: btn?.textContent || '',
  };
  for (let i = 0; i < 30; i++) { await __qa.sleep(100); if (btn?.textContent === '复制') break; }
  out.buttonTextAfter = btn?.textContent || '';
  out.buttonRestored = out.buttonTextAfter === '复制';
  const modal = document.getElementById('modal');
  if (modal?.open) { const c = document.getElementById('close'); if (c) c.click(); for (let i = 0; i < 30 && modal.open; i++) await __qa.sleep(40); }
  out.modalClosed = !modal?.open;
  return out;
}

async function pageFinalErrors() {
  const snap = typeof __qa !== 'undefined' ? __qa.snapshot() : { errors: [] };
  const audit = window.__audit || null;
  return {
    windowErrors: Array.isArray(audit?.errors) ? audit.errors.slice(-12).map(e => ({ kind: e.kind || 'error', message: String(e.message || '').slice(0, 500) })) : [],
    auditErrors: Array.isArray(snap?.errors) ? snap.errors.slice(-12).map(e => ({ kind: e.kind || 'error', message: String(e.message || '').slice(0, 500) })) : [],
    audioRoutes: typeof audioDiagnostics === 'function' ? (() => { try { return audioDiagnostics().activeRoutes; } catch { return null; } })() : null,
    inRoom: typeof room !== 'undefined' ? !!room : null,
    wsState: typeof ws !== 'undefined' ? (ws?.readyState ?? null) : null,
    pageHasAudioDebug: !!window.soundIsleAudioDebug,
  };
}

async function pageGcAudit() {
  const audit = __qa.snapshot();
  let domAnchors = 0, activeRoutes = null, outputState = null, recentRoutes = 0, routesCreated = null, outputCloseCount = null, inputCtxState = null;
  try { domAnchors = document.querySelectorAll('#audios audio').length; } catch {}
  try {
    const d = audioDiagnostics();
    activeRoutes = d.activeRoutes; outputState = d.output.state; recentRoutes = (d.recentRoutes || []).length;
    routesCreated = d.routesCreated; outputCloseCount = d.output.closeCount;
    inputCtxState = typeof ctx !== 'undefined' ? (ctx?.state ?? null) : null;
  } catch {}
  // Each input-capture pipeline creates one input AudioContext (AudioWorklet gate)
  // and one route source per remote route. audit.appSourcesCreated counts both.
  const inputContextsCreated = (typeof routesCreated === 'number' && audit.appSourcesCreated != null)
    ? Math.max(0, audit.appSourcesCreated - routesCreated) : null;
  return {
    audit: {
      appSourcesAlive: audit.appSourcesAlive, appSourcesDisconnected: audit.appSourcesDisconnected, appSourcesCreated: audit.appSourcesCreated,
      appGainsAlive: audit.appGainsAlive, appGainsDisconnected: audit.appGainsDisconnected, appGainsCreated: audit.appGainsCreated,
      appContextsAlive: audit.appContextsAlive, appDestinationsAlive: audit.appDestinationsAlive, appDestinationsCreated: audit.appDestinationsCreated,
      sourceDetailsAlive: (audit.sourceDetails || []).filter(s => s.alive).length,
      sinkCalls: (audit.sinkCalls || []).length, playCalls: (audit.playCalls || []).length,
      ctxEvents: (audit.ctxEvents || []).map(e => e.op),
      errors: audit.errors?.slice(-5) || [],
    },
    domAnchors, activeRoutes, outputState, recentRoutes, routesCreated, outputCloseCount, inputCtxState,
    inputContextsCreated,
  };
}

// ---------------------------------------------------------------------------
// Harness
// ---------------------------------------------------------------------------
export function createE2EHarness(options = {}) {
  return new FiveClientHarness(options);
}

// Shared release/GC assessment (used by finish's automatic WEB-RES-001 and by
// checkReleaseRound's WEB-RES-003). Honest about a Chrome 159 behavior verified
// in a minimal non-app page (scripts/e2e/chrome-audioworklet-gc-probe.mjs):
// a closed AudioContext that ever hosted an AudioWorkletNode keeps its JS
// wrapper + worklet node (+ connected destination/analyser wrappers) alive in
// the heap after GC. What must be zero is: reachable/non-closed contexts, route
// sources, gains, output-chain nodes (WaveShaper/Compressor/AudioDestination),
// DOM anchors and routes. Retained CLOSED worklet contexts may not exceed the
// number of input-capture contexts created for that client.
export function assessGcAudit(gc) {
  const expected = {
    nonClosedAppContexts: 0, appSourcesAlive: 0, appGainsAlive: 0,
    appDestinationsAlive: '<= workletBackedInputContextsCreated (retained input MediaStreamDestination wrappers are part of the documented Chrome AudioWorklet retention)',
    mediaStreamAudioSourceNodes: 0, mediaElementAudioSourceNodes: 0, appGainNodes: 0,
    waveShaperNodes: 0, dynamicsCompressorNodes: 0, audioDestinationNodes: 0,
    audioElements: 0, domAnchors: 0, activeRoutes: 0,
    retainedClosedWorkletContexts: '<= workletBackedInputContextsCreated (Chrome 159 AudioWorklet wrapper retention; minimal-page probe artifact)',
  };
  const perClient = {}; const issuesAll = []; let ok = gc?.allCollected === true;
  for (const [id, x] of Object.entries(gc?.clients || {})) {
    if (!x || x.error || !x.heap) { ok = false; perClient[x?.clientName || id] = { error: x?.error || 'missing gc audit entry' }; issuesAll.push(`${id}:missing`); continue; }
    const expectedInputCtx = x.inputContextsCreated ?? 0;
    const closedAlive = (x.audit.appContextsAlive || []).filter(s => s === 'closed').length;
    const nonClosed = (x.audit.appContextsAlive || []).filter(s => s !== 'closed').length;
    const issues = [];
    if (nonClosed !== 0) issues.push(`nonClosedAppContexts=${nonClosed}`);
    if (x.audit.appSourcesAlive !== 0) issues.push(`appSourcesAlive=${x.audit.appSourcesAlive}`);
    if (x.audit.appGainsAlive !== 0) issues.push(`appGainsAlive=${x.audit.appGainsAlive}`);
    if ((x.audit.appDestinationsAlive ?? 0) > expectedInputCtx) issues.push(`retained input MediaStreamDestinations ${x.audit.appDestinationsAlive} > worklet input contexts created ${expectedInputCtx}`);
    if (x.heap.mediaStreamAudioSourceNodes !== 0) issues.push(`heap MediaStreamAudioSourceNode=${x.heap.mediaStreamAudioSourceNodes}`);
    if (x.heap.mediaElementAudioSourceNodes !== 0) issues.push(`heap MediaElementAudioSourceNode=${x.heap.mediaElementAudioSourceNodes}`);
    if (x.heap.appGainNodes !== 0) issues.push(`heap GainNode=${x.heap.appGainNodes}`);
    if ((x.heap.waveShaperNodes ?? 0) !== 0) issues.push(`heap WaveShaperNode=${x.heap.waveShaperNodes}`);
    if ((x.heap.dynamicsCompressorNodes ?? 0) !== 0) issues.push(`heap DynamicsCompressorNode=${x.heap.dynamicsCompressorNodes}`);
    if ((x.heap.audioDestinationNodes ?? 0) !== 0) issues.push(`heap AudioDestinationNode=${x.heap.audioDestinationNodes}`);
    if (x.domAnchors !== 0) issues.push(`domAnchors=${x.domAnchors}`);
    if (x.activeRoutes !== 0) issues.push(`activeRoutes=${x.activeRoutes}`);
    if (x.outputState !== 'closed') issues.push(`outputState=${x.outputState}`);
    if (x.inputCtxState != null) issues.push('input AudioContext variable still set');
    if (x.heap.appAudioContexts !== closedAlive) issues.push(`heap app AudioContexts(${x.heap.appAudioContexts})!=closed audit contexts(${closedAlive})`);
    if (x.heap.appAudioContexts > expectedInputCtx) issues.push(`retained closed AudioContexts ${x.heap.appAudioContexts} > worklet input contexts created ${expectedInputCtx}`);
    if ((x.heap.audioWorkletNodes ?? 0) > expectedInputCtx) issues.push(`retained AudioWorkletNodes ${x.heap.audioWorkletNodes} > ${expectedInputCtx}`);
    if ((x.heap.mediaStreamDestinationNodes ?? 0) > expectedInputCtx) issues.push(`retained MediaStreamDestinationNodes ${x.heap.mediaStreamDestinationNodes} > ${expectedInputCtx}`);
    if ((x.heap.analyserNodes ?? 0) > expectedInputCtx) issues.push(`retained AnalyserNodes ${x.heap.analyserNodes} > ${expectedInputCtx}`);
    const cOk = issues.length === 0;
    if (!cOk) { ok = false; issuesAll.push(...issues.map(i => `${id}:${i}`)); }
    perClient[x.clientName || id] = {
      heap: x.heap,
      audit: { appSourcesAlive: x.audit.appSourcesAlive, appGainsAlive: x.audit.appGainsAlive, appContextsAlive: x.audit.appContextsAlive, sourceDetailsAlive: x.audit.sourceDetailsAlive, appDestinationsAlive: x.audit.appDestinationsAlive },
      domAnchors: x.domAnchors, activeRoutes: x.activeRoutes, outputState: x.outputState, inputCtxState: x.inputCtxState,
      workletBackedInputContextsCreated: expectedInputCtx,
      retainedClosedWorkletContexts: x.heap.appAudioContexts,
      retainedWorkletNodes: x.heap.audioWorkletNodes ?? null,
      retainedInputDestinations: x.audit.appDestinationsAlive ?? null,
      knownChromeAudioWorkletRetention: x.heap.appAudioContexts > 0 || (x.heap.audioWorkletNodes ?? 0) > 0,
      checks: {
        nonClosedAppContexts: nonClosed, appSourcesAlive: x.audit.appSourcesAlive, appGainsAlive: x.audit.appGainsAlive,
        mediaStreamAudioSourceNodes: x.heap.mediaStreamAudioSourceNodes, appGainNodes: x.heap.appGainNodes,
        waveShaperNodes: x.heap.waveShaperNodes ?? null, dynamicsCompressorNodes: x.heap.dynamicsCompressorNodes ?? null,
        audioDestinationNodes: x.heap.audioDestinationNodes ?? null, domAnchors: x.domAnchors, activeRoutes: x.activeRoutes,
      },
      issues,
    };
  }
  return {
    ok, expected, actual: perClient, issues: issuesAll,
    knownChromeAudioWorkletRetention: {
      note: 'Chrome 159 keeps a CLOSED AudioContext (and its AudioWorkletNode/destination/analyser wrappers) alive in the heap after GC when that context hosted an AudioWorkletNode. Reproduced in a minimal non-app page: oscillator/destination-only contexts collect to 0; worklet contexts retain 1 each. Release gate therefore requires: 0 non-closed contexts, 0 live route sources/gains/output-chain nodes/anchors, and retained closed worklet wrappers <= input contexts created for that client.',
      probeArtifact: 'artifacts/chrome-audioworklet-gc-probe.json',
    },
  };
}

export class FiveClientHarness {
  constructor(options = {}) {
    if (!options.scenarioId) throw new Error('createE2EHarness requires scenarioId');
    if (!options.title) throw new Error('createE2EHarness requires title');
    this.options = { ...options };
    this.scenarioId = options.scenarioId;
    this.title = options.title;
    this.specs = (options.specs || DEFAULT_CLIENT_SPECS).map(s => ({ ...s }));
    this.ports = { ...DEFAULT_PORTS, ...(options.ports || {}) };
    this.sampleDefaults = { ...DEFAULT_SAMPLE, ...(options.sample || {}) };
    this.outDir = path.resolve(WORKSPACE, options.outDir || DEFAULT_DIRS.outDir);
    this.artifactSubdir = options.artifactsSubdir || DEFAULT_DIRS.artifactsSubdir;
    this.tier = options.tier || 'commit';
    this.keepTemp = !!options.keepTemp;
    this.username = (() => { try { return userInfo().username || ''; } catch { return ''; } })();
    this.tempDir = '';
    this.startedAt = new Date();
    this.started = false;
    this.finished = false;
    this.failed = false;
    this.error = null;
    this.firstFailure = null;
    this._failureCapture = null;
    this._failureEvidence = null;
    this._gcAudit = null;
    this._autoLeave = null;
    this._leaveWindows = [];
    this.sfuSpawnedAt = 0;
    this.sfuReadyAt = 0;
    this.hostStarved = null;
    // The SFU prints a TLS handshake EOF for our own plain-TCP readiness probe
    // (tcpOpen against the TLS listener) at startup. That is the only expected
    // stderr line; audio/transport errors are not allowed.
    this._expectedErrors = {
      pageExceptionPatterns: [], consoleErrorPatterns: [], auditErrorPatterns: [], proxyErrorPatterns: [],
      sfuStderrPatterns: [
        'http: TLS handshake error from .*: EOF',
        'ice ERROR: .*Failed to write packet: io: read/write on closed pipe',
      ],
      note: 'Known benign SFU stderr, time-correlated: (1) "http: TLS handshake error ... EOF" is allowed ONLY for lines timestamped inside the SFU startup/readiness-probe window; (2) "ice ERROR: ... Failed to write packet: io: read/write on closed pipe" is allowed ONLY for lines timestamped inside a recorded #leave window (Pion/SFU teardown when a leaving client closes its PC). Anything else, including mid-round ICE errors, fails WEB-ERR-003. Only counts/pattern labels are stored; raw stderr lines are never persisted.',
    };
    this.clients = [];
    this.specById = new Map(this.specs.map((s, i) => [s.id, { ...s, index: i }]));
    this.clientIds = this.specs.map(s => s.id);
    this.clientNames = this.specs.map(s => s.name);
    this.talkerNames = this.specs.filter(s => s.role === 'talker').map(s => s.name);
    this.testNames = this.specs.map(s => s.name);
    this.exports = new Map();
    this.exportList = [];
    this.wsUrls = [];
    this.pageRequests = [];
    this.proxyRequests = [];
    this.proxyUpgrades = [];
    this.proxyErrors = [];
    this.sfu = null;
    this.proxy = null;
    this.proxySetup = null;
    // Phase 3 test-only relay (default off; existing scenarios are unchanged).
    this.relayEnabled = !!(options.relay && options.relay.enabled === true);
    this.relayOptions = { ...(options.relay || {}) };
    this.relay = null;
    this.signalProxy = null;
    this.relayErrors = [];
    this.relaySetup = null;
    this.relayFinalSnapshot = null;
    this.preflight = null;
    this.cleanupReport = null;
    this.chromeStderr = new Map();
    this.sfuStdoutText = '';
    this.sfuStderrText = '';
    this.chromeProduct = '';
    this._runStamp = this.startedAt.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');
    this._downloadSetupMode = 'none';
    this._seed = null;

    const baseScope = {
      evidenceLevels: ['real-browser', 'local-sfu', 'synthetic-audio'],
      productionTouched: false, realListening: false, syntheticAudio: true,
      realMicrophone: false, realSpeaker: false, realBluetooth: false, realNetwork: false,
      faultInjection: options.faultInjection || [],
      notes: options.scopeNotes || '本地回环 SFU + 隔离 headless Chrome + 确定性合成 WAV；无真实麦克风/扬声器/生产房间/真实网络。自动化通过不等于真实设备听感通过。',
      ...(options.scope || {}),
    };
    if (this.relayEnabled && Array.isArray(baseScope.faultInjection) && !baseScope.faultInjection.some(f => f && f.type === 'udp-relay-impairment')) {
      baseScope.faultInjection = [...baseScope.faultInjection, { type: 'udp-relay-impairment', tool: 'scripts/e2e/lib/udp-relay.mjs + signal-proxy.mjs', scope: 'test-only loopback relay; production SFU/Nginx/firewall/UDP buffers untouched' }];
    }
    const criteria = {
      ...(options.criteria || {}),
      topology: { clients: this.specs.length, talkers: this.specs.filter(s => s.role === 'talker').length, quiet: this.specs.filter(s => s.role === 'quiet').length, remoteMemberVolumePct: 200, sharing: 'none' },
      plannedRoundIds: options.criteria?.plannedRoundIds || undefined,
      harness: 'scripts/e2e/lib/five-client-harness.mjs (Phase 2)',
      localOnly: true,
      knownBrowserRetention: {
        id: 'chrome-159-audioworklet-closed-context-heap-retention',
        behavior: 'A closed AudioContext that hosted an AudioWorkletNode keeps its JS wrapper + AudioWorkletNode (+ connected destination/analyser wrappers) alive in the heap after GC. Reproduced without app code in scripts/e2e/chrome-audioworklet-gc-probe.mjs: oscillator/destination-only contexts collect to 0; worklet contexts retain 1 each.',
        releaseCriterion: '0 non-closed app AudioContexts; 0 live route MediaStreamSourceNodes/GainNodes; 0 WaveShaper/DynamicsCompressor/AudioDestination heap wrappers; 0 DOM anchors/routes; retained CLOSED worklet context wrappers <= worklet-backed input contexts created for that client; every retained context is closed.',
        evidence: 'artifacts/chrome-audioworklet-gc-probe.json',
      },
    };
    if (criteria.plannedRoundIds === undefined) delete criteria.plannedRoundIds;
    if (this.relayEnabled) {
      criteria.relay = {
        enabled: true,
        mode: 'test-only WS/SDP/ICE candidate rewrite + per-client x PeerConnection loopback UDP hairpin relay',
        impairmentPolicy: 'only RTP/SRTP is delayed/jittered/reordered/dropped; STUN/DTLS/RTCP are forwarded immediately; impairment is enabled only after ICE/DTLS/RTP is established and cleared before recovery rounds',
        fixedSeedDefault: 20270101,
        profilesSupported: ['delay-jitter-reorder', 'loss', 'combined'],
        productionUntouched: ['SFU binary/source', 'Nginx', 'firewall', 'OS UDP buffers', 'production room'],
        relayModules: ['scripts/e2e/lib/udp-relay.mjs', 'scripts/e2e/lib/signal-proxy.mjs'],
        ...(this.relayOptions.criteria || {}),
      };
    }
    const unverified = [...DEFAULT_UNVERIFIED];
    for (const u of options.unverified || []) if (!unverified.some(x => x.id === u.id)) unverified.push(u);
    if (!unverified.some(u => u.id === 'synthetic-stimulus')) {
      unverified.push({ id: 'synthetic-stimulus', area: '真实人声/噪声、真实自动播放策略、真实网络损伤', reason: '本场景使用确定性合成 WAV、本地回环 SFU 与隔离 headless Chrome；真实音频内容/真实网络/真实设备行为未验证。' });
    }
    if (!unverified.some(u => u.id === 'chrome-audioworklet-gc-retention')) {
      unverified.push({ id: 'chrome-audioworklet-gc-retention', area: 'Chrome 159 关闭后的 AudioWorklet 输入 AudioContext 包装对象堆保留', reason: 'Chrome 对曾承载 AudioWorkletNode 的已关闭 AudioContext 保留 JS 包装对象/Worklet 节点（最小非应用页面可复现，见 chrome-audioworklet-gc-probe.json）。自动化以 0 个非 closed 上下文、0 个 Source/Gain/输出链节点/锚点/路由，以及 retained closed wrappers <= 已创建输入上下文数为释放判据；未修改产品输入处理或 Chrome。' });
    }
    this.result = createResult({
      suiteId: options.suiteId || 'web.e2e',
      scenarioId: this.scenarioId,
      title: this.title,
      tier: this.tier,
      git: gitSnapshot(WORKSPACE),
      environment: {
        node: process.version, platform: process.platform, osRelease: osRelease(), arch: process.arch,
        topology: 'local throwaway SoundIsle SFU (--club) + loopback HTTP/WS front door + 5 isolated headless Chrome clients',
        chrome: 'isolated headless Chrome, temp profile, random DevTools port',
        sfu: { local: true, mode: '--club' },
        webPackage: { version: EXPECTED_VERSION, cache: EXPECTED_CACHE, label: EXPECTED_LABEL },
        clients: this.specs.map(s => ({ id: s.id, name: s.name, role: s.role, fakeAudio: s.role === 'talker' ? `harmonic ${s.freq}Hz amp ${s.amp}` : `noise amp ${s.amp}` })),
        stimulusNote: 'Chrome fake-capture WAV (16-bit PCM mono 48 kHz). Browser noise suppression disabled; quiet open mics use sensitivity -65 so they exercise open-mic routing near-silently. v18 input gate/Opus/SFU/WebAudio graph/200% gain remain active (no audio behavior changed).',
        diagnosticsNote: 'schema 3 in-app diagnostics; routeSignals come from the existing speech-highlight AnalyserNode (not RTP audioLevel); inbound RTP audioLevel can be 0 when ssrc-audio-level is not negotiated (see rtp.sdp).',
        localSafety: {
          pageOrigin: 'loopback front door only',
          sfuAdvertise: 'loopback via VOICE_IP; existing --club listener binds wildcard (unchanged SFU behavior), all automation traffic stays on loopback',
          chromeDebug: 'random port 0; isolated temp profile; never attaches to an existing Chrome',
          note: 'No production domain, credentials, room code or /stats or /pc/* request is used by the page. Evidence stores relative paths and loopback labels only (no IP literals).',
        },
        ...(options.environment || {}),
      },
      scope: baseScope,
      criteria,
      gateRequired: true,
      startedAt: this.startedAt,
      unverified,
    });
    this.result.cleanup = { pending: true };
    this.result.triage = null;
    this.result.failureEvidence = null;
  }

  log(...parts) {
    console.log(`[${logTs()}] [${this.scenarioId}]`, ...parts);
  }

  sanitize(value) {
    return sanitizeEvidenceString(value, { tempDir: this.tempDir, workspace: WORKSPACE, username: this.username });
  }

  _artifactSanitizeContext() {
    return { tempDir: this.tempDir, workspace: WORKSPACE, username: this.username };
  }

  client(ref) {
    if (ref && typeof ref === 'object' && ref.page) return ref;
    if (ref && typeof ref === 'object' && ref.id) {
      const c = this.clients.find(x => x.id === ref.id);
      if (c) return c;
    }
    if (typeof ref === 'number') {
      const c = this.clients[ref];
      if (c) return c;
      throw new Error(`unknown client index: ${ref}`);
    }
    if (typeof ref === 'string') {
      const c = this.clients.find(x => x.id === ref || x.name === ref || x.spec?.id === ref);
      if (c) return c;
      const idx = this.specs.findIndex(s => s.id === ref || s.name === ref);
      if (idx >= 0 && this.clients[idx]) return this.clients[idx];
      throw new Error(`unknown client reference: ${ref}`);
    }
    throw new Error('invalid client reference');
  }

  page(ref) { return this.client(ref).page; }
  cdp(ref) { return this.client(ref).page.cdp; }
  sleep(ms) { return sleep(ms); }
  async delay(ms) { return sleep(ms); }

  setExpectedErrors(patch = {}) {
    this._expectedErrors = { ...this._expectedErrors, ...patch };
    return this._expectedErrors;
  }

  async eval(ref, fn, ...args) {
    const c = this.client(ref);
    return c.page.evaluate(`(${fn.toString()}).apply(null, ${JSON.stringify(args)})`);
  }

  async waitFor(ref, fn, { label = 'page condition', timeoutMs = 15000, intervalMs = 120, args = [] } = {}) {
    const c = this.client(ref);
    const start = Date.now();
    let lastError = '';
    const expr = `(${fn.toString()}).apply(null, ${JSON.stringify(args)})`;
    while (Date.now() - start < timeoutMs) {
      try {
        if (await c.page.evaluate(expr)) return true;
      } catch (e) { lastError = e.message; }
      await delay(intervalMs);
    }
    throw new Error(`Timed out waiting for ${c.name}: ${label}${lastError ? ` (${this.sanitize(lastError).slice(0, 220)})` : ''}`);
  }

  async waitForAll(fn, { clients, label = 'all clients condition', timeoutMs = 20000, intervalMs = 150, args = [] } = {}) {
    const list = clients ? clients.map(r => this.client(r)) : this.clients;
    const start = Date.now();
    const lastErrors = new Map();
    const expr = `(${fn.toString()}).apply(null, ${JSON.stringify(args)})`;
    while (Date.now() - start < timeoutMs) {
      let ok = true;
      for (const c of list) {
        try { if (!(await c.page.evaluate(expr))) { ok = false; break; } } catch (e) { lastErrors.set(c.id, this.sanitize(e.message).slice(0, 200)); ok = false; break; }
      }
      if (ok && list.length) return true;
      await delay(intervalMs);
    }
    const detail = [...lastErrors.entries()].map(([k, v]) => `${k}: ${v}`).join('; ');
    throw new Error(`Timed out waiting for ${label} [${list.map(c => c.name).join(',')}]${detail ? ` (${detail})` : ''}`);
  }

  async waitUntil(fn, { label = 'condition', timeoutMs = 15000, intervalMs = 120 } = {}) {
    const start = Date.now();
    let lastError = '';
    while (Date.now() - start < timeoutMs) {
      try { if (await fn()) return true; } catch (e) { lastError = e.message; }
      await delay(intervalMs);
    }
    throw new Error(`Timed out waiting for ${label}${lastError ? ` (${this.sanitize(lastError).slice(0, 200)})` : ''}`);
  }

  // Trusted CDP mouse click at the element's center (real pointerdown/up/click, user gesture).
  async click(ref, selector, { timeoutMs = 8000, delayAfterMs = 80 } = {}) {
    const c = this.client(ref);
    const deadline = Date.now() + timeoutMs;
    let last = null;
    while (Date.now() < deadline) {
      last = await c.page.evaluate(`(() => { try { const el = document.querySelector(${JSON.stringify(selector)}); if (!el) return { ok: false, reason: 'missing' }; try { el.scrollIntoView({ block: 'center', inline: 'center' }); } catch {} const r = el.getBoundingClientRect(); const cs = getComputedStyle(el); const visible = r.width > 0 && r.height > 0 && cs.display !== 'none' && cs.visibility !== 'hidden' && !el.hidden; const disabled = !!el.disabled; const x = r.left + r.width / 2, y = r.top + r.height / 2; return { ok: visible && !disabled && x >= 0 && y >= 0, visible, disabled, x, y, tag: el.tagName, text: (el.textContent || '').slice(0, 30) }; } catch (e) { return { ok: false, reason: String(e && e.message || e) }; } })()`);
      if (last && last.ok) break;
      await delay(100);
    }
    if (!last || !last.ok) throw new Error(`trusted click on ${selector} for ${c.name} failed: ${last?.reason || (last?.disabled ? 'disabled' : 'not visible')}`);
    const x = Math.round(last.x), y = Math.round(last.y);
    const base = { x, y, button: 'left', clickCount: 1, pointerType: 'mouse' };
    await c.page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, button: 'none', pointerType: 'mouse' });
    await c.page.send('Input.dispatchMouseEvent', { type: 'mousePressed', ...base });
    await c.page.send('Input.dispatchMouseEvent', { type: 'mouseReleased', ...base });
    if (delayAfterMs) await delay(delayAfterMs);
    return { ok: true, clicked: true, selector, x, y, tag: last.tag || null };
  }

  _addArtifactOnce(artifact) {
    const normalized = artifact.path.replace(/\\/g, '/');
    if (!this.result.artifacts.some(a => a.path === normalized)) addArtifact(this.result, { ...artifact, path: normalized });
    else {
      const existing = this.result.artifacts.find(a => a.path === normalized);
      Object.assign(existing, artifact, { path: normalized });
    }
  }

  // Record an assertion. On failure the first-failure evidence bundle is
  // captured immediately (while the live environment is still intact).
  async check({ id, category, name, ok, expected, actual, severity = 'blocker', required = true, roundId = null, evidence, detail }) {
    const item = recordAssertion(this.result, {
      id, category, name, status: ok ? 'pass' : 'fail', severity, required,
      expected: expected === undefined ? undefined : sanitizeEvidenceDeep(expected, this._artifactSanitizeContext()),
      actual: actual === undefined ? undefined : sanitizeEvidenceDeep(actual, this._artifactSanitizeContext()),
      roundId, detail: detail === undefined ? undefined : this.sanitize(detail),
      evidence: evidence || (roundId ? [`rounds/${roundId}`] : []),
    });
    if (!ok) {
      this.failed = true;
      if (!this.firstFailure) this.firstFailure = { id, roundId, name, at: nowIso() };
      console.error(`[${this.scenarioId}] ASSERT FAIL ${id}${roundId ? ` @${roundId}` : ''}: ${name} :: ${detail ?? JSON.stringify(actual ?? '').slice(0, 400)}`);
      await this.captureFirstFailure({ kind: 'assertion', assertionId: id, roundId, name });
    }
    return item;
  }

  async failStep(id, category, name, { expected, actual, detail, severity = 'blocker' } = {}) {
    await this.check({ id, category, name, ok: false, expected, actual, detail, severity, roundId: null });
    throw new AbortScenario(`${id} failed`);
  }

  // Record an optional check that could not be exercised (status=skip, required=false).
  // finalizeResult adds it to unverified[]; a skip is never counted as a pass.
  recordSkipCheck({ id, category, name, expected, actual, severity = 'minor', roundId = null, evidence = [], detail = '' }) {
    return recordAssertion(this.result, {
      id, category, name, status: 'skip', severity, required: false,
      expected: expected === undefined ? undefined : sanitizeEvidenceDeep(expected, this._artifactSanitizeContext()),
      actual: actual === undefined ? undefined : sanitizeEvidenceDeep(actual, this._artifactSanitizeContext()),
      detail: this.sanitize(detail), roundId, evidence,
    });
  }

  async throwIfFailed() {
    if (this.failed) throw new AbortScenario('scenario aborted after recorded assertion failure(s)');
  }

  getExport(roundId, ref) {
    const c = typeof ref === 'object' && ref.id ? ref : this.client(ref);
    return this.exports.get(`${roundId}:${c.id}`) || null;
  }

  // -------------------------------------------------------------------------
  // start(): temp dirs, fake WAVs, port preflight, local SFU, front door,
  // 5 isolated Chrome clients, join, routing wait, 200% remote volume, seed.
  // -------------------------------------------------------------------------
  async start() {
    if (this.started) return this;
    const startedMs = Date.now();
    try {
      this.result.environment.serverBinary = { bytes: 0, sha256: '', name: 'SoundIsle local SFU (prebuilt test binary)' };
      this.result.environment.webFiles = {};
      const serverPath = path.resolve(this.options.server || path.join(tmpdir(), 'SoundIsle-v18-e2e-server.exe'));
      const webDir = path.resolve(WORKSPACE, this.options.webDir || 'site');
      this.serverPath = serverPath;
      this.webDir = webDir;
      if (!existsSync(serverPath)) throw new Error('local SFU binary not found (pass --server <path>)');
      const requiredWeb = ['index.html', 'app.js', 'performance.js', 'gate.js', 'style.css', 'servers.js'];
      const missingWeb = requiredWeb.filter(f => !existsSync(path.join(webDir, f)));
      if (missingWeb.length) throw new Error(`web dir is missing required files: ${missingWeb.join(', ')}`);
      this.result.environment.serverBinary.bytes = (await stat(serverPath)).size;
      this.result.environment.serverBinary.sha256 = sha256(readFileSync(serverPath));
      for (const f of ['index.html', 'app.js', 'performance.js', 'gate.js', 'style.css', 'servers.js']) {
        this.result.environment.webFiles[f] = sha256(readFileSync(path.join(webDir, f)));
      }
      try {
        const appJs = readFileSync(path.join(webDir, 'app.js'), 'utf8');
        const v = /const AUDIO_TEST_TAG='([^']+)'/.exec(appJs)?.[1];
        const c = /AUDIO_CACHE_VERSION='([^']+)'/.exec(appJs)?.[1];
        const l = /AUDIO_BETA_LABEL='([^']+)'/.exec(appJs)?.[1];
        this.result.environment.webPackage = { version: v || EXPECTED_VERSION, cache: c || EXPECTED_CACHE, label: l || EXPECTED_LABEL };
      } catch {}
      // Host resource gate BEFORE generating WAVs/temp/Chrome/SFU: a starved
      // shared host makes Chrome audio silent and jitter/concealment explode;
      // such a run is meaningless and must not overwrite a good scenario result.
      this.hostAtStart = hostSnapshot();
      this.result.environment.host = {
        start: this.hostAtStart,
        note: 'Host free RAM/CPU load around the run (shared Windows dev host). Very low free RAM or high external CPU load can starve headless Chrome audio (talkers silent, huge jitter/concealment) — such failures are INFRA/HOST-LOAD, not product defects; structural/audio gates are NOT loosened for it.',
      };
      {
        const gateOn = this.options.hostGate !== false;
        const minFreeMemMB = Number.isFinite(this.options.minFreeMemMB) ? this.options.minFreeMemMB : 900;
        const maxCpuLoadPct = Number.isFinite(this.options.maxCpuLoadPct) ? this.options.maxCpuLoadPct : 85;
        const gateFail = gateOn && ((this.hostAtStart.freeMemMB != null && this.hostAtStart.freeMemMB < minFreeMemMB) || (this.hostAtStart.cpuLoadPct != null && this.hostAtStart.cpuLoadPct > maxCpuLoadPct));
        this.result.environment.host.gate = { enabled: gateOn, minFreeMemMB, maxCpuLoadPct, passed: !gateFail };
        if (gateFail) {
          this.hostStarved = { ...this.hostAtStart, minFreeMemMB, maxCpuLoadPct, reason: 'host free RAM/CPU load below gate before start; no Chrome/SFU started' };
          throw new HostStarvedError(this.hostStarved);
        }
      }
      this.tempDir = await mkdtemp(path.join(tmpdir(), 'soundisle-v18-phase2-'));
      const stateDir = path.join(this.tempDir, 'state');
      const wavDir = path.join(this.tempDir, 'wav');
      this.downloadsRoot = path.join(this.tempDir, 'downloads');
      this.stateDir = stateDir;
      mkdirSync(stateDir, { recursive: true });
      mkdirSync(wavDir, { recursive: true });
      mkdirSync(this.downloadsRoot, { recursive: true });
      await mkdir(this.outDir, { recursive: true });

      // --- deterministic fake-audio WAV files ---
      const wavSeconds = this.options.wavSeconds || WAV_SECONDS_DEFAULT;
      // Phase 3 additive stimulus variant: speech-like talker bursts separated by
      // silent gaps (staggered across talkers so master output stays audible).
      // Default (no wavStimulus/speechGaps) keeps the Phase 2 continuous WAVs.
      const wavStimulus = this.options.wavStimulus || (this.options.speechGaps ? { variant: 'speech-gaps', ...(this.options.speechGaps === true ? {} : this.options.speechGaps) } : null);
      const gapOffsets = Array.isArray(wavStimulus?.talkerOffsetsMs) ? wavStimulus.talkerOffsetsMs : [0, 1000];
      let gapTalkerIndex = 0;
      this.wavInfo = [];
      for (const spec of this.specs) {
        let speechGaps = null;
        if (spec.role === 'talker' && wavStimulus && (wavStimulus.variant === 'speech-gaps' || wavStimulus.speechMs)) {
          speechGaps = {
            speechMs: wavStimulus.speechMs ?? 1800, silenceMs: wavStimulus.silenceMs ?? 700,
            gapNoiseAmp: wavStimulus.gapNoiseAmp ?? 0.0012, edgeFadeMs: wavStimulus.edgeFadeMs ?? 20,
            offsetMs: gapOffsets[gapTalkerIndex] ?? 0,
          };
          gapTalkerIndex++;
        }
        const wav = spec.role === 'talker'
          ? wavBuffer({ freq: spec.freq ?? 220, amp: spec.amp ?? 0.2, seed: spec.seed ?? 1, seconds: wavSeconds, speechGaps })
          : wavBuffer({ noise: true, amp: spec.amp ?? 0.004, seed: spec.seed ?? 1, seconds: wavSeconds });
        const file = path.join(wavDir, `${spec.id}.wav`);
        writeFileSync(file, wav);
        this.wavInfo.push({ id: spec.id, role: spec.role, bytes: wav.length, seconds: wavSeconds, sha256: sha256(wav), freq: spec.freq ?? null, amp: spec.amp ?? null, seed: spec.seed ?? null, variant: speechGaps ? 'speech-gaps' : (spec.role === 'talker' ? 'continuous-harmonic' : 'continuous-noise'), speechGaps });
      }
      this.result.environment.stimulus = {
        format: 'WAV PCM16 mono 48kHz, deterministic xorshift32', seconds: wavSeconds,
        variant: wavStimulus ? (wavStimulus.variant || 'speech-gaps') : 'continuous-phase2',
        ...(wavStimulus ? { gapPattern: { speechMs: wavStimulus.speechMs ?? 1800, silenceMs: wavStimulus.silenceMs ?? 700, gapNoiseAmp: wavStimulus.gapNoiseAmp ?? 0.0012, talkerOffsetsMs: gapOffsets, note: 'talker bursts are staggered so at least one talker is active; silent gaps let loss/reorder move silentConcealedSamples; quiet members keep deterministic low-level noise' } } : {}),
        files: this.wavInfo.map(w => ({ id: w.id, role: w.role, bytes: w.bytes, sha256: w.sha256, freq: w.freq, amp: w.amp, seed: w.seed, variant: w.variant, ...(w.speechGaps ? { speechGaps: w.speechGaps } : {}) })),
      };
      if (wavStimulus) {
        for (const c of this.result.environment.clients || []) if (c.role === 'talker') c.fakeAudio = `${c.fakeAudio} with periodic silent gaps (speech-like burst; variant speech-gaps)`;
      }
      this.log(`generated ${this.specs.length} deterministic fake-audio WAVs (${wavSeconds}s each${wavStimulus ? ', speech-gap stimulus' : ''})`);

      // --- preflight: never touch ports/processes we do not own ---
      this.preflight = {
        tcpSfuFree: !(await tcpOpen(this.ports.sfuTcp)),
        tcpHttpFree: !(await tcpOpen(this.ports.http)),
        udpSfuFree: await udpFree(this.ports.sfuUdp),
      };
      this.result.environment.localSafety.preflight = { ...this.preflight, checkedBeforeStart: true };
      if (!this.preflight.tcpSfuFree || !this.preflight.tcpHttpFree || !this.preflight.udpSfuFree) {
        const busy = Object.entries(this.preflight).filter(([, v]) => !v).map(([k]) => k).join(', ');
        throw new Error(`local port preflight failed (${busy}); refusing to reuse or kill existing processes`);
      }

      // --- launch local club SFU ---
      const senv = { ...process.env, VOICE_IP: '127.0.0.1', STATE_DIRECTORY: stateDir };
      delete senv.VOICE_STATS_ADDR;
      delete senv.VOICE_ORIGIN;
      this.sfuFlags = ['--club'];
      this.sfuSpawnedAt = Date.now();
      const proc = spawn(serverPath, this.sfuFlags, { cwd: this.tempDir, env: senv, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
      this.sfu = { proc, spawedAt: Date.now() };
      proc.stdout.on('data', d => { this.sfuStdoutText = (this.sfuStdoutText + d.toString()).slice(-16000); });
      proc.stderr.on('data', d => { this.sfuStderrText = (this.sfuStderrText + d.toString()).slice(-16000); });
      proc.on('error', e => { this.sfuStderrText = (this.sfuStderrText + `\n[spawn error] ${e.message}`).slice(-16000); });
      let team = null;
      for (let i = 0; i < 250 && !team; i++) {
        await sleep(80);
        try { team = JSON.parse(await readFile(path.join(stateDir, 'team.json'), 'utf8')); } catch {}
        if (proc.exitCode !== null) throw new Error(`local SFU exited early (code ${proc.exitCode}): ${this.sanitize(this.sfuStderrText || this.sfuStdoutText).slice(-500)}`);
      }
      if (!team || !team.Access) throw new Error('local SFU did not produce team.json with an invite token');
      this._invite = team.Access;
      this._inviteHost = team.Host || '';
      for (let i = 0; i < 100 && !(await tcpOpen(this.ports.sfuTcp)); i++) await sleep(80);
      if (!(await tcpOpen(this.ports.sfuTcp))) throw new Error('local SFU is not listening on its TCP port');
      this.sfuReadyAt = Date.now();
      this.result.environment.localSafety.sfu = {
        mode: '--club', flags: [...this.sfuFlags], advertise: 'loopback (VOICE_IP)', stateDir: 'temporary directory (removed on cleanup)',
        statsAddr: 'disabled (VOICE_STATS_ADDR unset)', proxyOrigin: 'unset (VOICE_ORIGIN unset)',
        listenerBindNote: 'existing --club SFU code binds wildcard TCP/UDP; this harness does not change SFU code/config; all automation clients and the front door connect over loopback only',
      };
      this.log('local SFU ready (--club, loopback advertising)');

      // --- Phase 3 optional relay: per-client x PeerConnection loopback UDP relay ---
      if (this.relayEnabled) {
        try {
          this.relay = createRelayPool({
            clients: this.specs.map(s => ({ id: s.id, name: s.name })),
            sfuPort: this.ports.sfuUdp,
            seed: this.relayOptions.seed ?? undefined,
            onError: entry => { if (!this.relay?.closed) this.relayErrors.push(this.sanitize(`${entry.linkId}/${entry.where}: ${entry.code}`)); },
          });
          await this.relay.start();
          this.signalProxy = createSignalingProxy({
            relay: this.relay,
            clients: this.specs.map(s => ({ id: s.id, name: s.name })),
            sfuTcpPort: this.ports.sfuTcp,
            inviteToken: this._invite,
            onError: message => { if (!this.signalProxy?.closing) this.proxyErrors.push(this.sanitize(message)); },
          });
          this.relay.statsProvider = () => this.signalProxy.statsSnapshot();
          this.relaySetup = 'candidate-rewrite signaling proxy + loopback per-client/PC UDP relay';
          this.result.environment.localSafety.relay = {
            mode: 'test-only WS/SDP/ICE candidate rewrite + loopback UDP hairpin relay',
            bind: 'loopback ephemeral UDP ports (one socket per client x PeerConnection)',
            sfuUdpPort: this.ports.sfuUdp, clients: this.specs.length, peerConnectionsPerClient: 2,
            relays: this.relay.linkList().length,
            impairment: 'user-space Node packet scheduler; only RTP/SRTP impaired; STUN/DTLS/RTCP bypass; no kernel/firewall/UDP-buffer changes',
            note: 'Candidate address/port is rewritten to the relay on both sides; ICE ufrag/pwd and DTLS fingerprints are untouched; all traffic stays on loopback.',
          };
          this.result.criteria.relayRuntime = {
            relayPorts: this.relay.linkList().map(l => ({ id: l.id, port: l.port })),
            seed: this.relayOptions.seed ?? this.relay.seed,
            rewriteModule: 'scripts/e2e/lib/signal-proxy.mjs', relayModule: 'scripts/e2e/lib/udp-relay.mjs',
          };
          this.log(`relay ready: ${this.relay.linkList().length} loopback UDP relays; WS candidate rewrite active`);
        } catch (e) {
          throw new Error(`relay setup failed: ${this.sanitize(e?.message || e)}`);
        }
      }

      // --- front door: candidate static files + authenticated WS proxy (loopback only) ---
      this.proxy = createServer((req, res) => {
        try {
          if (req.method !== 'GET' && req.method !== 'HEAD') { this.proxyRequests.push({ method: req.method, path: 'non-get', allowed: false }); res.writeHead(405); res.end(); return; }
          const hostHeader = req.headers.host || '';
          const localHost = hostHeader === `127.0.0.1:${this.ports.http}` || hostHeader === `localhost:${this.ports.http}`;
          const u = new URL(req.url, `http://127.0.0.1:${this.ports.http}`);
          const pathname = u.pathname;
          this.proxyRequests.push({ method: req.method, path: pathname, localHost });
          let name = pathname === '/' ? 'index.html' : decodeURIComponent(pathname).replace(/^\/+/, '');
          if (name.includes('..') || name.includes('\\') || name.includes('\0') || name.includes('/')) { res.writeHead(404); res.end('not found'); return; }
          const file = path.join(this.webDir, name);
          if (!existsSync(file)) { res.writeHead(404); res.end('not found'); return; }
          const body = readFileSync(file);
          res.writeHead(200, { 'Content-Type': MIME[path.extname(name)] || 'application/octet-stream', 'Cache-Control': 'no-store', 'Content-Length': body.length });
          res.end(req.method === 'HEAD' ? undefined : body);
        } catch (e) {
          this.proxyErrors.push(this.sanitize(e?.message || e));
          try { res.writeHead(500); res.end('error'); } catch {}
        }
      });
      this.proxy.on('upgrade', (req, socket, head) => {
        try {
          const hostHeader = req.headers.host || '';
          const localHost = hostHeader === `127.0.0.1:${this.ports.http}` || hostHeader === `localhost:${this.ports.http}`;
          const pathname = new URL(req.url, `http://127.0.0.1:${this.ports.http}`).pathname;
          this.proxyUpgrades.push({ path: pathname, localHost });
          const key = req.headers['sec-websocket-key'];
          if (pathname !== '/ws' || !key) { socket.destroy(); return; }
          if (this.relayEnabled && this.signalProxy) {
            this.signalProxy.handleUpgrade(req, socket, head);
            return;
          }
          socket.pause();
          const upstream = tlsConnect({ host: '127.0.0.1', port: this.ports.sfuTcp, rejectUnauthorized: false });
          upstream.setNoDelay(true);
          upstream.once('secureConnect', () => {
            const request = [
              'GET /ws HTTP/1.1',
              `Host: 127.0.0.1:${this.ports.sfuTcp}`,
              'Upgrade: websocket',
              'Connection: Upgrade',
              `Sec-WebSocket-Key: ${key}`,
              'Sec-WebSocket-Version: 13',
              `Origin: https://127.0.0.1:${this.ports.sfuTcp}`,
              `Authorization: Bearer ${this._invite}`,
              '', '',
            ].join('\r\n');
            upstream.write(request);
            if (head && head.length) upstream.write(head);
            upstream.pipe(socket);
            socket.pipe(upstream);
            socket.resume();
          });
          upstream.on('error', e => { this.proxyErrors.push(this.sanitize(e?.message || e)); try { socket.destroy(); } catch {} });
          socket.on('error', () => { try { upstream.destroy(); } catch {} });
          socket.on('close', () => { try { upstream.destroy(); } catch {} });
          upstream.on('close', () => { try { socket.destroy(); } catch {} });
        } catch (e) { this.proxyErrors.push(this.sanitize(e?.message || e)); try { socket.destroy(); } catch {} }
      });
      await new Promise((resolve, reject) => {
        this.proxy.once('error', e => reject(new Error(`front door listen failed: ${this.sanitize(e?.message || e)}`)));
        this.proxy.listen(this.ports.http, '127.0.0.1', resolve);
      });
      this.proxySetup = 'loopback http server + WS proxy to local SFU';
      this.log(`front door ready on loopback port ${this.ports.http} (candidate web files)`);

      // --- launch five independent headless Chrome clients ---
      const auditSource = readFileSync(path.join(WORKSPACE, 'scripts/browser/lib/audit-preload.js'), 'utf8');
      const chromePath = this.options.chromePath || this.options.chrome;
      for (const spec of this.specs) {
        const c = { id: spec.id, name: spec.name, role: spec.role, spec, index: this.clients.length, page: null, chrome: null, downloadDir: path.join(this.downloadsRoot, spec.id), downloadSetup: 'none', wavFile: path.join(wavDir, `${spec.id}.wav`) };
        mkdirSync(c.downloadDir, { recursive: true });
        this.log(`launching ${spec.name} (${spec.role})`);
        const chrome = await launchChrome({ chromePath, extraArgs: [`--use-file-for-fake-audio-capture=${c.wavFile}`] });
        c.chrome = chrome;
        this.clients.push(c);
        if (!this.chromeProduct) {
          try { this.chromeProduct = (await chrome.cdp.send('Browser.getVersion')).product || ''; this.result.environment.chromeVersion = this.chromeProduct; } catch {}
        }
        const page = await openPage(chrome.cdp);
        c.page = page;
        page.on('Network.webSocketCreated', p => { if (p?.url) this.wsUrls.push({ clientId: spec.id, url: String(p.url), at: Date.now() }); });
        await addInitScript(page, auditSource);
        await navigate(page, `http://127.0.0.1:${this.ports.http}/`);
        await page.waitForExpression("typeof audioDiagnostics==='function' && typeof hello!=='undefined' && !!hello.id && typeof __qa==='object'", { timeoutMs: 25000, label: `${spec.name} app loaded` });
        await page.waitForExpression("typeof ws!=='undefined' && ws.readyState===1", { timeoutMs: 15000, label: `${spec.name} websocket open` });
        // per-Chrome download directory (real #audioDiagExport downloads land here, then are parsed + removed with temp)
        try {
          await chrome.cdp.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: c.downloadDir, eventsEnabled: true });
          c.downloadSetup = 'Browser.setDownloadBehavior';
        } catch {
          try { await page.send('Page.setDownloadBehavior', { behavior: 'allow', downloadPath: c.downloadDir }); c.downloadSetup = 'Page.setDownloadBehavior'; } catch (e2) { c.downloadSetup = 'failed'; }
        }
        this._downloadSetupMode = c.downloadSetup;
        try {
          await chrome.cdp.send('Browser.grantPermissions', { origin: `http://127.0.0.1:${this.ports.http}`, permissions: ['clipboardReadWrite', 'clipboardSanitizedWrite'] });
          c.clipboardGranted = true;
        } catch { c.clipboardGranted = false; }
      }
      this.result.environment.chromeVersion = this.chromeProduct || this.result.environment.chromeVersion || 'unknown';
      this.result.environment.chromeDownloadSetup = this._downloadSetupMode;
      this.log('all five isolated Chrome clients loaded the candidate web app and connected to the local SFU WS');

      // --- join the same local club room; auto-open mics (real trusted clicks) ---
      for (const c of this.clients) {
        await this.waitFor(c, () => typeof hello !== 'undefined' && !!hello.id && document.getElementById('join') && !document.getElementById('join').disabled, { label: 'join button enabled', timeoutMs: 20000 });
        await this.eval(c, pageJoinSetup, { name: c.name, role: c.role });
        await this.click(c, '#join', { timeoutMs: 6000 });
      }
      for (const c of this.clients) {
        await this.waitFor(c, () => !!room && !!self, { label: 'joined room', timeoutMs: 20000 });
      }
      this.log('all five clients report joined');

      // --- wait for real SFU routing: 5 peers, 4 remote mic routes, live own mic ---
      const expectedRoutes = this.specs.length - 1;
      for (const c of this.clients) {
        await this.waitFor(c, (n) => {
          const remotes = [...peers.values()].filter(p => p !== self);
          const d = audioDiagnostics();
          return peers.size === n + 1 && remotes.length === n && remotes.every(p => p.mic && p.tracks.mic && p.tracks.mic.readyState === 'live'
            && p.audioRoutes && p.audioRoutes.mic && p.audioRoutes.mic.src && p.audios && p.audios.mic && !p.audios.mic.paused)
            && !!tracks.mic && tracks.mic.readyState === 'live' && processors.has(tracks.mic)
            && d.activeRoutes === n && d.output.state === 'running' && d.routes.length === n
            && d.routes.every(r => r.reason === 'ok' && r.anchorPaused === false)
            && up && up.connectionState === 'connected' && down && down.connectionState === 'connected';
        }, { label: `five peers / ${expectedRoutes} routes / both PeerConnections connected`, timeoutMs: 50000, args: [expectedRoutes], intervalMs: 200 });
        this.log(`${c.name}: ${expectedRoutes} remote mic routes active, connections connected`);
      }

      // --- wait for talking halo on remote talkers and dark on quiet open mics (diagnostic, not fatal here) ---
      this.halo = {};
      // Wait in parallel (worst case ~10 s total instead of 5×12 s sequential on a
      // slow/loaded host). A halo timeout is recorded, not fatal; WEB-SIG-002 will
      // judge the actual speaking/RMS evidence in the round.
      await Promise.all(this.clients.map(async c => {
        try {
          await this.waitFor(c, (talkers) => {
            const remotes = [...peers.values()].filter(p => p !== self);
            return remotes.every(p => p.speaking === talkers.includes(p.name));
          }, { label: 'talking halo matches talker roles', timeoutMs: 10000, args: [this.talkerNames] });
          this.halo[c.id] = true;
        } catch {
          this.halo[c.id] = false;
          this.log(`WARNING: talking-halo role check timed out on ${c.name}; continuing to measurement for diagnostics`);
        }
      }));
      this.result.environment.talkingHaloReady = { ...this.halo };

      // --- all remote members to 200% on every client (Phase 1 baseline setup; real slider is covered by WEB-E2E-02) ---
      const volumeCounts = [];
      for (const c of this.clients) {
        const n = await this.eval(c, () => {
          let count = 0;
          for (const p of peers.values()) {
            if (p === self || !p.audioRoutes || !p.audioRoutes.mic || !p.audios || !p.audios.mic) continue;
            p.level = 2;
            setAudioGain(p.audios.mic, 2);
            count++;
          }
          return count;
        });
        volumeCounts.push({ clientId: c.id, applied: n });
        await this.waitFor(c, () => audioDiagnostics().routes.length > 0 && audioDiagnostics().routes.every(r => r.level === 2 && r.targetGain === 2 && Math.abs(r.gainNodeValue - 2) < 0.15), { label: 'remote 200% gain applied', timeoutMs: 8000 });
      }
      this.result.environment.volumeSetup = { remoteMemberVolumePct: 200, method: 'Phase 1 baseline: app route level=2 + setAudioGain(2) (same as five-client-sfu.mjs); real slider path covered by WEB-E2E-02', perClient: volumeCounts };
      await sleep(700);

      // --- seed one schema-3 diagnostics sample per client so round 1 has explicit window deltas ---
      const seeded = [];
      for (const c of this.clients) {
        const s = await this.eval(c, async () => {
          const b = await window.soundIsleAudioDebug.diagnosticsFull();
          return { seq: b.sampling?.sequence ?? null, first: b.sampling?.firstSample ?? null, at: b.sampling?.capturedAt ?? null };
        });
        seeded.push({ clientId: c.id, name: c.name, ...s });
      }
      this._seed = seeded;
      this.result.environment.seededDiagnosticsSamples = seeded;
      this.log('seeded one schema-3 diagnostics sample per client (window deltas enabled)');

      this.started = true;
      this.result.environment.startupMs = Date.now() - startedMs;
      this.result.environment.topologyDetail = {
        clients: this.clients.map(c => ({ id: c.id, name: c.name, role: c.role })),
        http: 'loopback front door', sfu: 'local --club SFU', sfuUdpPort: this.ports.sfuUdp,
      };
      return this;
    } catch (e) {
      this.error = e;
      throw e;
    }
  }

  // -------------------------------------------------------------------------
  // Real-button diagnostics export: trusted click -> Chrome download -> parse
  // -> unified contract -> sanitized artifact. Returns a structured result and
  // never throws for export/contract failures (scenario assertions decide).
  // -------------------------------------------------------------------------
  async listDownloads(c) {
    try { return await readdir(c.downloadDir); } catch { return []; }
  }

  async exportClientDiagnostics(ref, opts = {}) {
    const c = this.client(ref);
    const roundId = opts.roundId || 'manual';
    const expectRoutes = opts.expectRoutes !== undefined ? opts.expectRoutes : null;
    const key = `${roundId}:${c.id}`;
    const out = {
      ok: false, clientId: c.id, clientName: c.name, roundId, startedAt: nowIso(), finishedAt: null,
      error: null, contract: null, ui: null, downloadName: null, downloadBytes: null, downloadSha256: null,
      file: null, artifactPath: null, artifactSha256: null, archiveRedactions: 0, direct: null, rawGetStats: null, sampling: null,
      rawBundle: null, archivedBundle: null, click: null,
    };
    try {
      if (!c.page) throw new Error('client page missing');
      const modalOpen = await this.eval(c, () => !!document.getElementById('modal')?.open);
      if (!modalOpen) {
        await this.click(c, '#settings', { timeoutMs: 6000 });
        await this.waitFor(c, () => !!document.getElementById('modal')?.open, { label: 'settings modal open', timeoutMs: 6000 });
      }
      await this.eval(c, () => __qa.sleep(180));
      const prep = await this.eval(c, pageExportPrepare);
      out.direct = prep.direct;
      out.rawGetStats = prep.rawGetStats;
      if (prep.directError) out.directError = this.sanitize(prep.directError);
      if (prep.rawError) out.rawError = this.sanitize(prep.rawError);
      const existing = new Set(await this.listDownloads(c));
      out.click = await this.click(c, '#audioDiagExport', { timeoutMs: 6000, delayAfterMs: 0 });
      const ui = await this.eval(c, pageExportFinish, { timeoutMs: opts.timeoutMs || this.options.exportTimeoutMs || 15000 });
      out.ui = ui;
      if (!ui.modalClosed) { try { await this.click(c, '#close', { delayAfterMs: 40 }); } catch {} }
      if (!ui.done) throw new Error(`export did not finish (stamp=${ui.stamp || 'empty'}, button=${ui.buttonText || 'missing'}, toast=${ui.toast || 'empty'})`);
      let fileName = null;
      const deadline = Date.now() + (opts.downloadTimeoutMs || this.options.exportTimeoutMs || 15000);
      while (Date.now() < deadline) {
        const files = (await this.listDownloads(c)).filter(f => !existing.has(f));
        const match = files.filter(f => /^soundisle-.*\.json$/.test(f) && !f.endsWith('.crdownload'));
        if (match.length) { fileName = match.sort().at(-1); break; }
        await delay(120);
      }
      if (!fileName) {
        const newFiles = (await this.listDownloads(c)).filter(f => !existing.has(f));
        throw new Error(`diagnostics download not found (new files: ${newFiles.length}; setup=${c.downloadSetup})`);
      }
      out.downloadName = fileName;
      const rawPath = path.join(c.downloadDir, fileName);
      // wait until the file size is stable (download flush)
      let rawText = '';
      for (let i = 0; i < 20; i++) {
        rawText = await readFile(rawPath, 'utf8');
        if (rawText.trim().endsWith('}')) break;
        await delay(100);
      }
      out.downloadBytes = Buffer.byteLength(rawText);
      out.downloadSha256 = sha256(rawText);
      let parsed;
      try { parsed = JSON.parse(rawText); } catch (e) { throw new Error(`diagnostics download is not valid JSON: ${e.message}`); }
      const { value: archived, redactions } = sanitizeArtifactDeep(parsed, this._artifactSanitizeContext());
      out.archiveRedactions = redactions;
      const archivedText = JSON.stringify(archived, null, 2) + '\n';
      const artifactPath = `${this.artifactSubdir}/${this.scenarioId}-${roundId}-${c.name}.json`;
      const absArtifact = path.join(this.outDir, artifactPath);
      await mkdir(path.dirname(absArtifact), { recursive: true });
      const archivedFindings = privacyFindings(archived);
      if (archivedFindings.length) throw new Error(`archived diagnostics still has privacy findings (${archivedFindings.length})`);
      writeFileSync(absArtifact, archivedText, 'utf8');
      out.file = artifactPath;
      out.artifactPath = artifactPath;
      out.artifactSha256 = sha256(archivedText);
      this._addArtifactOnce({
        kind: 'diagnostics', path: artifactPath, sha256: out.artifactSha256, redacted: true,
        description: `Sanitized schema 3 diagnostics bundle downloaded by a trusted #audioDiagExport click (${c.name}, ${roundId}); raw getStats rows included with candidate addresses redacted.`,
      });
      out.rawBundle = parsed;
      out.archivedBundle = archived;
      out.sampling = parsed.sampling || null;
      out.contract = validateExportedDiagnostics(parsed, {
        downloadName: fileName, clientId: c.id, clientName: c.name, testNames: this.testNames, localUsername: this.username,
        expectRoutes, direct: prep.direct, rawGetStats: prep.rawGetStats, ui, downloadBytes: out.downloadBytes, downloadSha256: out.downloadSha256,
      });
      out.contract.privacy.nodeRedactions = redactions;
      out.contract.privacy.rawBundlePrivacyFindings = out.contract.privacy.findings.length;
      out.ok = out.contract.ok === true;
      out.finishedAt = nowIso();
      this.exports.set(key, out);
      this.exportList.push(out);
      return out;
    } catch (e) {
      out.error = this.sanitize(e?.message || e);
      out.finishedAt = nowIso();
      if (!out.contract) out.contract = { ok: false, failures: ['export-failed'], summary: {}, privacy: { ok: false, findings: [], rawNamesFound: [] }, required: { ok: false }, text: { ok: false }, v17: { ok: false }, crossCheck: { ok: false }, ui: { ok: false }, metadata: {} };
      this.exports.set(key, out);
      this.exportList.push(out);
      console.error(`[${this.scenarioId}] diagnostics export failed for ${c.name} (${roundId}): ${out.error}`);
      return out;
    }
  }

  // Real #audioDiagCopy click + post-copy UI text / optional clipboard read.
  async copyClientDiagnostics(ref, opts = {}) {
    const c = this.client(ref);
    const out = { ok: false, clientId: c.id, clientName: c.name, error: null };
    try {
      const modalOpen = await this.eval(c, () => !!document.getElementById('modal')?.open);
      if (!modalOpen) {
        await this.click(c, '#settings', { timeoutMs: 6000 });
        await this.waitFor(c, () => !!document.getElementById('modal')?.open, { label: 'settings modal open', timeoutMs: 6000 });
      }
      await this.eval(c, () => __qa.sleep(180));
      await this.click(c, '#audioDiagCopy', { timeoutMs: 6000, delayAfterMs: 0 });
      const res = await this.eval(c, pageCopyFinish);
      Object.assign(out, res);
      if (await this.eval(c, () => !!document.getElementById('modal')?.open)) {
        try { await this.click(c, '#close', { delayAfterMs: 40 }); } catch { try { await this.eval(c, () => document.getElementById('modal')?.close()); } catch {} }
      }
      out.ok = !!(res.copied || res.fallbackToast || /已选中诊断文本/.test(res.toast || ''));
      if (opts.expectRoutes != null) {
        const m = /route 数量=(\d+)/.exec(res.text || '');
        out.textRouteCount = m ? Number(m[1]) : null;
        out.textInboundStreams = (String(res.text || '').match(/^  \[mic\] 成员\d+ · packetsLost=/gm) || []).length;
        out.textHasCoreSections = ['===== WebRTC 音频 RTP 统计', '关键摘要:', '入站音频（远端 → 本机）', '出站音频（本机 → 远端）', 'route 计数: 创建=', '元素暂停/恢复配对: pause=', '诊断范围: schema=3', 'Δ窗口:'].every(s => (res.text || '').includes(s));
        out.textMatchesExpectedRoutes = out.textRouteCount === opts.expectRoutes && out.textInboundStreams === opts.expectRoutes;
      }
      return out;
    } catch (e) {
      out.error = this.sanitize(e?.message || e);
      out.ok = false;
      return out;
    }
  }

  // -------------------------------------------------------------------------
  // measureRound: per-client graph/rtp/playback/signal snapshot + real exports.
  // -------------------------------------------------------------------------
  async measureRound(opts = {}) {
    if (!opts.roundId) throw new Error('measureRound requires roundId');
    if (!opts.phase) throw new Error('measureRound requires phase');
    const roundId = String(opts.roundId);
    const phase = String(opts.phase);
    const presentIds = opts.present !== undefined ? opts.present.map(r => this.client(r).id) : this.clientIds.slice();
    const leftIds = opts.left !== undefined ? opts.left.map(r => this.client(r).id) : this.clientIds.filter(id => !presentIds.includes(id));
    for (const id of [...presentIds, ...leftIds]) if (!this.specById.has(id)) throw new Error(`unknown client id in round: ${id}`);
    for (const id of presentIds) if (leftIds.includes(id)) throw new Error(`client ${id} cannot be both present and left`);
    const includedIds = uniq([...presentIds, ...leftIds]);
    const sampleOpts = { ...this.sampleDefaults, ...(opts.sample || {}) };
    const exportOpt = opts.export === undefined ? true : opts.export;
    let exportIds;
    if (exportOpt === true) exportIds = this.clientIds.slice();
    else if (exportOpt === false) exportIds = [];
    else if (exportOpt === 'present') exportIds = presentIds.slice();
    else if (Array.isArray(exportOpt)) exportIds = uniq(exportOpt.map(r => this.client(r).id));
    else throw new Error(`invalid measureRound export option: ${JSON.stringify(exportOpt)}`);
    for (const id of exportIds) if (!includedIds.includes(id) && !this.specById.has(id)) throw new Error(`unknown export client id: ${id}`);
    const expectedRoutesFor = id => {
      if (opts.expectedRoutes !== undefined) {
        const er = opts.expectedRoutes;
        if (typeof er === 'function') return er(id);
        if (typeof er === 'number') return er;
        if (er && typeof er === 'object') return er[id] !== undefined ? er[id] : (presentIds.includes(id) ? presentIds.length - 1 : 0);
      }
      return presentIds.includes(id) ? presentIds.length - 1 : 0;
    };
    const startedAt = new Date();
    // Phase 3: scenarios may pass the actual relay impairment config + counters
    // for the round; default stays {profile:'none'} for existing scenarios.
    // Keep the caller's object reference so scenarios can fill in phase
    // counters (relay delayed/reordered/dropped etc.) after the round finishes;
    // recordRound's shallow copy keeps the same `impairment` object reference.
    const impairment = opts.impairment || { profile: 'none' };
    const round = { roundId, phase, startedAt: iso(startedAt), finishedAt: null, impairment, clients: [], extra: { present: presentIds, left: leftIds, exportClients: exportIds, sample: { ...sampleOpts }, notes: opts.extra || {} } };
    const entries = new Map();
    this.log(`round ${roundId} (${phase}): present=[${presentIds.join(',')}] left=[${leftIds.join(',')}] export=[${exportIds.join(',')}]`);

    for (const spec of this.specs) {
      if (!includedIds.includes(spec.id)) continue;
      const c = this.client(spec.id);
      const isPresent = presentIds.includes(spec.id);
      let entry;
      try {
        const raw = await this.eval(c, pageCollectRound, { present: isPresent, sample: sampleOpts });
        const bs = raw.bundleSummary;
        const g = raw.graph;
        const expectedRemoteNames = isPresent ? presentIds.filter(id => id !== spec.id).map(id => this.specById.get(id).name) : [];
        entry = {
          id: c.id, name: c.name, role: c.role, type: 'web',
          graph: {
            activeRoutes: g.activeRoutes, routeIds: (g.routeIds || []).map(aliasRouteId), remoteTracks: raw.remotes.map(r => ({
              peerId: aliasPeerId(r.peerId), peerName: r.name, kind: 'mic', trackId: aliasTrackId(r.trackId),
              sources: r.sources, meterSources: r.meterSources, routeSources: r.routeSources, liveSources: r.liveSources,
              routeAnalyserReused: !!(r.hasSpeechAnalyser && r.analyserSameCtx), sourceKind: r.routeSourceKind,
              trackState: r.trackState, anchorPaused: r.anchorPaused, anchorMuted: r.anchorMuted, anchorConnected: r.anchorConnected,
              reason: r.reason, level: r.level, targetGain: r.targetGain, gainNodeValue: round4(r.gainNodeValue, 3), playFailures: r.playFailures,
            })),
            routeSources: g.routeSources, inputCaptureSources: g.inputCaptureSources, speechMeterSources: g.speechMeterSources, otherSources: g.otherSources,
            appSourcesCreated: g.appSourcesCreated, appSourcesAlive: g.appSourcesAlive, appSourcesDisconnected: g.appSourcesDisconnected,
            mediaElementSources: g.mediaElementSources, mediaDestinationsForRemote: g.mediaDestinationsForRemote,
            activeGains: g.activeGains, auditedGainsCreated: g.auditedGainsCreated, auditedGainsDisconnected: g.auditedGainsDisconnected,
            activeAnalysers: g.auditedAnalysersCreated,
            activeAudioElements: g.activeAudioElements, domAnchors: g.domAnchors, selfTrackSources: g.selfTrackSources,
            screenNodes: g.screenNodes, sharedSoundNodes: g.sharedSoundNodes,
            liveTracks: g.liveTracks, dormantSendTransceivers: g.dormantSendTransceivers,
            counters: g.counters,
            recentRoutes: g.recentRoutes, recentRouteCount: g.recentRouteCount,
          },
          rtp: {
            sdp: bs.rtp.sdp, error: bs.rtp.error, capturedAt: bs.rtp.capturedAt,
            inbound: bs.rtp.inbound, outbound: bs.rtp.outbound,
            remoteInboundCount: bs.rtp.remoteInboundCount, candidatePairs: bs.rtp.candidatePairs,
            rawUp: bs.rtp.rawUp, rawDown: bs.rtp.rawDown,
            candidateAddressRedactionOk: bs.rtp.candidateAddressRedactionOk, rawCandidateCount: bs.rtp.rawCandidateCount,
            codecs: bs.rtp.codecs,
          },
          playback: {
            inputContextState: raw.session.inputsContextState ?? null,
            outputContextState: raw.session.outputCtxState ?? null,
            outputState: raw.session.outputStateName ?? bs.app.outputState ?? null,
            contextState: bs.runtime.outputContextState ?? null,
            elementEvents: bs.runtime.elementEventTotals,
            elementTransitions: bs.runtime.elementTransitions,
            routePauseCount: bs.runtime.elementTransitions?.activeRoutePauseCount ?? null,
            routeResumeCount: bs.runtime.elementTransitions?.activeRouteResumeCount ?? null,
            playFailures: (bs.app.routes || []).reduce((n, r) => n + (r.playFailures || 0), 0),
            sinkError: null,
            deviceChanges: 0,
            unlockRequired: false,
            anchors: { total: g.domAnchors, paused: raw.remotes.filter(r => r.anchorPaused).length, playing: raw.remotes.filter(r => r.anchorPaused === false).length, muted: raw.remotes.filter(r => r.anchorMuted === true).length },
            pauseEvents: raw.remotes.reduce((n, r) => n + (r.playFailures || 0), 0),
          },
          signal: {
            windowMs: sampleOpts.masterWindowMs, windows: raw.master?.windows ?? 0, silentWindows: raw.master?.silentWindows ?? 0,
            meanRms: raw.master?.meanRms ?? null, minRms: raw.master?.minRms ?? null, maxRms: raw.master?.maxRms ?? null, peak: raw.master?.peak ?? null,
            rmsList: raw.master?.rmsList || [], quietThreshold: sampleOpts.quietThreshold, fillMs: raw.master?.fillMs ?? null,
            masterError: raw.master?.error || null, tap: raw.master?.tap || null,
            routeSignals: bs.runtime.routeSignals || [],
            routeMeasures: (raw.routeMeasures || []).map(m => ({ ...m, peerId: aliasPeerId(m.peerId), trackId: aliasTrackId(m.trackId) })),
            source: 'master: QA-only AnalyserNode on the existing final output node; routes: existing speech-highlight AnalyserNode tapped post-route-gain (read-only)',
          },
          diagnostics: {
            exported: false, schema: bs.schema ?? null, kind: bs.kind ?? null, version: bs.version ?? null, cacheVersion: bs.cacheVersion ?? null,
            bytes: null, sha256: null, file: null, sampling: bs.sampling, 
            requiredFieldsComplete: null, textSectionsComplete: null, v17Compatible: null, privacyOk: null, crossCheckOk: null,
            buttonRestored: null, toastOk: null, downloadName: null, contractFailures: [],
            live: {
              selfName: bs.selfName, productionTouched: bs.productionTouched, realListening: bs.realListening,
              privacy: bs.privacy ? { sanitized: bs.privacy.sanitized, peerAliases: bs.privacy.peerAliases, deviceAliases: bs.privacy.deviceAliases, ipRedacted: bs.privacy.ipRedacted, pathsRedacted: bs.privacy.pathsRedacted, rawAudioStored: bs.privacy.rawAudioStored, credentialsRedacted: bs.privacy.credentialsRedacted } : null,
              unverified: bs.unverified, diagnosticsTextLength: bs.diagnosticsTextLength,
              sampling: bs.sampling, routeCounters: bs.runtime.routeCounters, elementTransitions: bs.runtime.elementTransitions,
              liveTracks: bs.runtime.liveTracks, dormantSendTransceivers: bs.runtime.dormantSendTransceivers,
              elements: bs.runtime.elements, routeSignals: bs.runtime.routeSignals, routes: bs.app.routes,
              appOutputState: bs.app.outputState, inputContextState: bs.runtime.inputContextState, outputContextState: bs.runtime.outputContextState,
            },
          },
          extra: {
            status: isPresent ? 'active' : 'left', present: isPresent, expectedRemotes: expectedRemoteNames,
            capturedAt: raw.capturedAt, capturedAtIso: raw.capturedAtIso, session: raw.session, page: raw.page,
            routeMeasures: (raw.routeMeasures || []).map(m => ({ ...m, peerId: aliasPeerId(m.peerId), trackId: aliasTrackId(m.trackId) })),
            master: raw.master ? { ok: raw.master.ok, error: raw.master.error || null, tap: raw.master.tap || null } : null,
            recentRoutes: g.recentRoutes,
          },
        };
      } catch (e) {
        const detail = this.sanitize(e?.message || e);
        const c2 = this.client(spec.id);
        await this.check({
          id: 'WEB-MEAS-001', category: 'resource', name: '每轮每客户端测量可完成（页面读取/采样/诊断 compact 读取）', ok: false,
          expected: { client: c2.name, measurable: true }, actual: { client: c2.name, error: detail }, roundId, severity: 'blocker', required: true,
          evidence: [`rounds/${roundId}`, 'observations/measurement-error'],
        });
        round.clients.push({ id: c2.id, name: c2.name, role: c2.role, type: 'web', extra: { status: 'measurement-error', error: detail } });
        this.log(`measurement failed for ${c2.name}: ${detail}`);
        throw new AbortScenario('measureRound failed');
      }
      entries.set(spec.id, entry);
      round.clients.push(entry);
    }

    // --- real-button exports (parallel across clients; each has its own Chrome + download dir) ---
    if (exportIds.length) {
      const results = await Promise.all(exportIds.map(id => this.exportClientDiagnostics(id, { roundId, expectRoutes: expectedRoutesFor(id) })));
      for (const res of results) {
        const entry = entries.get(res.clientId);
        if (!entry) continue;
        const summary = summarizeDiagnosticsExport(res.contract || {}, { file: res.artifactPath, sampling: res.sampling });
        entry.diagnostics = {
          ...entry.diagnostics,
          ...summary,
          exported: res.ok === true,
          error: res.error || null,
          artifactSha256: res.artifactSha256 || null,
          downloadSha256: res.downloadSha256 || null,
          archiveRedactions: res.archiveRedactions || 0,
          ui: res.ui ? { done: res.ui.done, buttonText: res.ui.buttonText, buttonDisabled: res.ui.buttonDisabled, buttonBusy: res.ui.buttonBusy, stamp: res.ui.stamp, toast: res.ui.toast, modalClosed: res.ui.modalClosed, textLength: (res.ui.text || '').length } : null,
          sampling: res.sampling || entry.diagnostics.sampling,
          crossCheck: res.contract?.crossCheck ? { ok: res.contract.crossCheck.ok, issues: res.contract.crossCheck.issues, counts: res.contract.crossCheck.counts, rawGetStats: res.contract.crossCheck.rawGetStats } : null,
          privacySummary: res.contract?.privacy ? { ok: res.contract.privacy.ok, findings: res.contract.privacy.findings, rawNamesFound: res.contract.privacy.rawNamesFound, aliasIssues: res.contract.privacy.aliasIssues, deviceIssues: res.contract.privacy.deviceIssues, candidateIssues: res.contract.privacy.candidateIssues, trackIssues: res.contract.privacy.trackIssues || [] } : null,
          v17Missing: res.contract?.v17?.missing || [],
          requiredMissing: res.contract?.required?.missing || [],
          textMissing: res.contract?.text?.missing || [],
          contractFailures: res.contract?.failures || ['export-failed'],
        };
      }
      // Generic export gate: one assertion per round covering every export client.
      const exportEntries = exportIds.map(id => entries.get(id)).filter(Boolean);
      const ok = exportEntries.every(e => e.diagnostics.exported === true && (e.diagnostics.contractFailures || []).length === 0);
      await this.check({
        id: 'WEB-DIAG-010', category: 'diagnostics', roundId,
        name: '每轮真实 #audioDiagExport 按钮导出：下载落盘可解析，schema 3 元数据/必需字段/文本段/v17 兼容/隐私/按钮恢复/实时交叉核对通过',
        ok,
        expected: { exportClients: exportIds, exported: true, contractOk: true },
        actual: exportEntries.map(e => ({
          client: e.name, exported: e.diagnostics.exported, file: e.diagnostics.file, downloadName: e.diagnostics.downloadName,
          schema: e.diagnostics.schema, bytes: e.diagnostics.bytes, sha256: e.diagnostics.sha256,
          requiredFieldsComplete: e.diagnostics.requiredFieldsComplete, textSectionsComplete: e.diagnostics.textSectionsComplete,
          v17Compatible: e.diagnostics.v17Compatible, privacyOk: e.diagnostics.privacyOk, crossCheckOk: e.diagnostics.crossCheckOk,
          buttonRestored: e.diagnostics.buttonRestored, toastOk: e.diagnostics.toastOk,
          contractFailures: e.diagnostics.contractFailures, error: e.diagnostics.error || null,
        })),
        evidence: [`rounds/${roundId}`, ...exportEntries.map(e => `artifacts/${e.diagnostics.file}`).filter(x => !x.endsWith('/null'))],
        detail: ok ? '' : 'one or more real-button exports failed the diagnostics contract',
      });
    }

    const finishedAt = new Date();
    round.finishedAt = iso(finishedAt);
    recordRound(this.result, round);
    this.log(`round ${roundId} measured in ${finishedAt - startedAt} ms (clients=${round.clients.length}, exports=${exportIds.length})`);
    if (this.failed) throw new AbortScenario('export contract failed in measureRound');
    return round;
  }

  // -------------------------------------------------------------------------
  // Actions shared by scenarios: trusted-click leave / rejoin / leave-all.
  // -------------------------------------------------------------------------
  async leaveClient(ref, { timeoutMs = 12000 } = {}) {
    const c = this.client(ref);
    const windowStart = Date.now();
    const wasInRoom = await this.eval(c, () => !!room);
    if (!wasInRoom) return { clientId: c.id, clientName: c.name, wasInRoom: false, left: true, state: await this.eval(c, () => ({ activeRoutes: audioDiagnostics().activeRoutes, outputState: audioDiagnostics().output.state })) };
    try {
      const click = await this.click(c, '#leave', { timeoutMs: 6000 });
      await this.waitFor(c, () => !room && !self && audioDiagnostics().activeRoutes === 0 && document.querySelectorAll('#audios audio').length === 0, { label: 'left room, 0 routes/anchors', timeoutMs });
      // allow closeOutputAudio()/closeInputAudio() async close + state events to settle
      await this.waitFor(c, () => audioDiagnostics().output.state === 'closed' && (typeof ctx === 'undefined' || !ctx) && !window.soundIsleAudioDebug.outputCtx, { label: 'output/input contexts closed after leave', timeoutMs: 8000 }).catch(() => {});
      await sleep(250);
      const state = await this.eval(c, () => {
        const d = audioDiagnostics(), a = __qa.snapshot();
        return {
          activeRoutes: d.activeRoutes, domAnchors: document.querySelectorAll('#audios audio').length, outputState: d.output.state,
          outputCreateCount: d.output.createCount, outputCloseCount: d.output.closeCount,
          inputContextNull: typeof ctx === 'undefined' ? true : !ctx, outputCtxNull: !window.soundIsleAudioDebug.outputCtx,
          routeCounters: { created: d.routesCreated, replaced: d.routesReplaced, released: d.routesReleased, active: d.activeRoutes },
          recentRoutes: (d.recentRoutes || []).slice(-6).map(r => ({ kind: r.kind, endReason: r.endReason, reason: r.reason, peerName: r.peerName })),
          audit: { appSourcesAlive: a.appSourcesAlive, appSourcesDisconnected: a.appSourcesDisconnected, appGainsAlive: a.appGainsAlive, appContextsAlive: a.appContextsAlive },
          liveTracks: { mic: !!tracks.mic, screen: !!tracks.screen, sound: !!tracks.sound },
        };
      });
      return { clientId: c.id, clientName: c.name, wasInRoom: true, left: true, click, state };
    } finally {
      this._leaveWindows.push({ start: windowStart, end: Date.now(), clientId: c.id, via: 'leaveClient' });
    }
  }

  async rejoinClient(ref, { timeoutMs = 20000 } = {}) {
    const c = this.client(ref);
    const isInRoom = await this.eval(c, () => !!room);
    if (isInRoom) return { clientId: c.id, clientName: c.name, rejoined: true, alreadyInRoom: true, click: null };
    await this.waitFor(c, () => !room && document.getElementById('join') && !document.getElementById('join').disabled, { label: 'home join button ready', timeoutMs: 8000 });
    const click = await this.click(c, '#join', { timeoutMs: 6000 });
    await this.waitFor(c, () => !!room && !!self, { label: 'rejoined room (room/self)', timeoutMs });
    await this.waitFor(c, () => {
      const d = audioDiagnostics();
      const remotes = [...peers.values()].filter(p => p !== self);
      return d.activeRoutes === remotes.length && d.output.state === 'running' && !!tracks.mic && tracks.mic.readyState === 'live'
        && remotes.every(p => p.tracks?.mic?.readyState === 'live' && p.audioRoutes?.mic?.src && p.audios?.mic && !p.audios.mic.paused);
    }, { label: 'routes rebuilt with live tracks and running output', timeoutMs });
    await sleep(300);
    return { clientId: c.id, clientName: c.name, rejoined: true, click, activeRoutes: await this.eval(c, () => audioDiagnostics().activeRoutes) };
  }

  // Apply a member-volume percentage to all current remote routes on the given
  // clients (app route level + setAudioGain, same as the baseline setup). Used
  // e.g. to restore 200% on rebuilt routes after a leave/rejoin, where new peer
  // objects start at the default 100%. Real slider coverage is scenario 02.
  async setRemoteVolumeAll(percent = 200, { clients, timeoutMs = 8000 } = {}) {
    const level = percent / 100;
    const list = clients ? clients.map(r => this.client(r)) : this.clients;
    const out = [];
    for (const c of list) {
      const n = await this.eval(c, (lv) => {
        let count = 0;
        for (const p of peers.values()) {
          if (p === self || !p.audioRoutes || !p.audioRoutes.mic || !p.audios || !p.audios.mic) continue;
          p.level = lv;
          setAudioGain(p.audios.mic, lv);
          count++;
        }
        return count;
      }, level);
      await this.waitFor(c, (lv) => {
        const d = audioDiagnostics();
        return d.routes.length > 0 && d.routes.every(r => r.level === lv && r.targetGain === lv && Math.abs(r.gainNodeValue - lv) < 0.15);
      }, { label: `remote volume ${percent}% applied`, timeoutMs, args: [level] });
      out.push({ clientId: c.id, applied: n });
    }
    return out;
  }

  async leaveAll({ timeoutMs = 15000 } = {}) {
    const windowStart = Date.now();
    const results = [];
    const stillInRoom = [];
    for (const c of this.clients) {
      let inRoom = false;
      try { inRoom = await this.eval(c, () => !!room); } catch {}
      if (inRoom) stillInRoom.push(c);
    }
    // trusted clicks one after another so each page handles its own modal/overlay state
    for (const c of stillInRoom) {
      try {
        const r = await this.leaveClient(c, { timeoutMs });
        results.push(r);
      } catch (e) {
        results.push({ clientId: c.id, clientName: c.name, left: false, error: this.sanitize(e?.message || e) });
      }
    }
    for (const c of this.clients) {
      if (stillInRoom.includes(c)) continue;
      const state = await this.eval(c, () => ({ activeRoutes: audioDiagnostics().activeRoutes, inRoom: !!room })).catch(() => null);
      results.push({ clientId: c.id, clientName: c.name, wasInRoom: false, left: !state?.inRoom, state });
    }
    this._leaveWindows.push({ start: windowStart, end: Date.now(), clientId: 'all', via: 'leaveAll' });
    return { clients: results, allLeft: results.every(r => r.left === true), leftCount: results.filter(r => r.wasInRoom !== false).length };
  }

  async gcAudit({ label = '' } = {}) {
    const perClient = {};
    await sleep(350);
    await Promise.all(this.clients.map(async c => {
      try {
        // Multiple GC passes with short drains: closed AudioContexts/AudioWorklet
        // wrappers can need a couple of turns before the WeakRef/heap view clears.
        for (let i = 0; i < 3; i++) { await c.page.collectGarbage(); await sleep(220); }
        const heap = {
          mediaStreamAudioSourceNodes: await c.page.countLiveObjects('MediaStreamAudioSourceNode.prototype'),
          mediaElementAudioSourceNodes: await c.page.countLiveObjects('MediaElementAudioSourceNode.prototype'),
          appGainNodes: await c.page.countLiveObjects('GainNode.prototype', { filterExpression: '!window.__audit.ownNodes.has(n)' }),
          appAudioContexts: await c.page.countLiveObjects('AudioContext.prototype', { filterExpression: '!window.__audit.ownContexts.has(n)' }),
          audioWorkletNodes: await c.page.countLiveObjects('AudioWorkletNode.prototype'),
          mediaStreamDestinationNodes: await c.page.countLiveObjects('MediaStreamAudioDestinationNode.prototype'),
          waveShaperNodes: await c.page.countLiveObjects('WaveShaperNode.prototype'),
          dynamicsCompressorNodes: await c.page.countLiveObjects('DynamicsCompressorNode.prototype'),
          audioDestinationNodes: await c.page.countLiveObjects('AudioDestinationNode.prototype'),
          analyserNodes: await c.page.countLiveObjects('AnalyserNode.prototype'),
        };
        const live = await this.eval(c, pageGcAudit);
        perClient[c.id] = { clientName: c.name, heap, ...live };
      } catch (e) {
        perClient[c.id] = { clientName: c.name, error: this.sanitize(e?.message || e), heap: null };
      }
    }));
    const ordered = {};
    for (const c of this.clients) ordered[c.id] = perClient[c.id];
    const audit = { label, collectedAt: nowIso(), clients: ordered, allCollected: Object.values(ordered).every(x => !x.error && x.heap) };
    this._gcAudit = audit;
    return audit;
  }

  // -------------------------------------------------------------------------
  // First-failure evidence: compact live state + full sanitized diagnostics
  // bundles + error/process observations, written BEFORE cleanup.
  // -------------------------------------------------------------------------
  async captureFirstFailure(trigger = {}) {
    if (this._failureCapture) return this._failureCapture;
    this._failureCapture = (async () => {
      const at = nowIso();
      const baseName = `failure-${this.scenarioId}-${this._runStamp}`;
      const evidencePath = `${this.artifactSubdir}/${baseName}-evidence.json`;
      const evidence = {
        kind: 'soundisle.failure-evidence', schemaVersion: '1.0', runId: this.result.runId, scenarioId: this.scenarioId,
        capturedAt: at, trigger, firstFailure: this.firstFailure, error: this.error ? this.sanitize(this.error?.stack || this.error?.message || this.error) : null,
        git: this.result.git, environment: this.result.environment,
        assertionsSoFar: this.result.assertions.map(a => ({ id: a.id, roundId: a.roundId ?? null, status: a.status, name: a.name, expected: a.expected, actual: a.actual, detail: a.detail || '', evidence: a.evidence || [] })),
        roundsSoFar: this.result.rounds.map(r => ({ roundId: r.roundId, phase: r.phase, startedAt: r.startedAt, finishedAt: r.finishedAt, clients: (r.clients || []).map(c => ({ id: c.id, name: c.name, role: c.role, extra: c.extra?.status ?? null, graph: c.graph ? { activeRoutes: c.graph.activeRoutes, routeSources: c.graph.routeSources, counters: c.graph.counters } : null, diagnostics: c.diagnostics ? { exported: c.diagnostics.exported, contractFailures: c.diagnostics.contractFailures || [] } : null })) })),
        exports: this.exportList.map(e => ({ roundId: e.roundId, clientId: e.clientId, ok: e.ok, error: e.error || null, downloadName: e.downloadName || null, contractFailures: e.contract?.failures || [], file: e.file || null })),
        proxyErrors: this.proxyErrors.slice(-10),
        pageRequestsSummary: this._networkSafety ? this._networkSafety.summary : null,
        sfu: { flags: this.sfuFlags || [], stdoutTail: this.sanitize((this.sfuStdoutText || '').slice(-3000)), stderrTail: this.sanitize((this.sfuStderrText || '').slice(-3000)), exitCode: this.sfu?.proc ? this.sfu.proc.exitCode : null },
        clients: [],
      };
      const artifacts = [];
      if (this.tempDir) mkdirSync(path.join(this.outDir, this.artifactSubdir), { recursive: true });
      for (const c of this.clients) {
        if (!c.page) continue;
        const clientEvidence = { clientId: c.id, clientName: c.name, role: c.role, captureError: null };
        try {
          const snap = await this.eval(c, async () => {
            const out = {};
            try { out.audioDiagnostics = audioDiagnostics(); } catch (e) { out.audioError = String(e?.message || e); }
            try { out.audit = __qa.snapshot(); } catch (e) { out.auditError = String(e?.message || e); }
            try { out.internals = { room: !!room, self: !!self, peers: [...peers.values()].map(p => ({ id: p.id, name: p.name, mic: !!p.mic, screen: !!p.screen, sound: !!p.sound, speaking: !!p.speaking, level: p.level, routes: Object.keys(p.audioRoutes || {}), tracks: Object.fromEntries(Object.entries(p.tracks || {}).map(([k, t]) => [k, t ? { id: t.id, readyState: t.readyState, muted: t.muted } : null])) })), upState: up?.connectionState ?? null, downState: down?.connectionState ?? null, wsState: ws?.readyState ?? null, outputState: (typeof outputStateName === 'function' ? outputStateName() : null), inputCtxState: typeof ctx !== 'undefined' ? (ctx?.state ?? null) : null, tracks: Object.fromEntries(Object.entries(tracks || {}).map(([k, t]) => [k, t ? { readyState: t.readyState } : null])) }; } catch (e) { out.internalsError = String(e?.message || e); }
            out.dom = { audios: document.querySelectorAll('#audios audio').length, persons: document.querySelectorAll('.person').length, modalOpen: !!document.getElementById('modal')?.open, roomVisible: !document.getElementById('room')?.hidden, homeVisible: !document.getElementById('home')?.hidden, toast: (document.getElementById('toast')?.textContent || '').slice(0, 300), exportButton: { text: document.getElementById('audioDiagExport')?.textContent || '', disabled: !!document.getElementById('audioDiagExport')?.disabled } };
            try {
              const b = await window.soundIsleAudioDebug.diagnosticsFull();
              const tiny = JSON.parse(JSON.stringify(b));
              out.bundle = tiny;
            } catch (e) { out.bundleError = String(e?.message || e); }
            return out;
          });
          const entryPath = `${this.artifactSubdir}/${baseName}-${c.id}.json`;
          if (snap.bundle) {
            const { value: archived, redactions } = sanitizeArtifactDeep(snap.bundle, this._artifactSanitizeContext());
            const body = JSON.stringify({ kind: 'soundisle.failure-diagnostics', runId: this.result.runId, clientId: c.id, capturedAt: at, redactions, bundle: archived }, null, 2) + '\n';
            const findings = privacyFindings(JSON.parse(body));
            if (!findings.length) {
              const abs = path.join(this.outDir, entryPath);
              mkdirSync(path.dirname(abs), { recursive: true });
              writeFileSync(abs, body, 'utf8');
              const sha = sha256(body);
              this._addArtifactOnce({ kind: 'failure-diagnostics', path: entryPath, sha256: sha, redacted: true, description: `First-failure live schema 3 diagnostics bundle for ${c.name} captured before cleanup (sanitized).` });
              artifacts.push(entryPath);
            }
            clientEvidence.bundleArtifact = entryPath;
            clientEvidence.bundleBytes = Buffer.byteLength(body);
            clientEvidence.bundleSampling = snap.bundle.sampling || null;
            clientEvidence.bundleActiveRoutes = snap.bundle.app?.activeRoutes ?? null;
          }
          if (snap.bundleError) clientEvidence.bundleError = this.sanitize(snap.bundleError);
          delete snap.bundle;
          clientEvidence.snapshot = sanitizeEvidenceDeep(snap, this._artifactSanitizeContext());
          clientEvidence.pageExceptions = (c.page.exceptions || []).slice(-10).map(e => ({ text: this.sanitize(e.text), description: this.sanitize(e.description).slice(0, 800), line: e.line ?? null }));
          clientEvidence.consoleErrors = (c.page.console || []).filter(e => e.type === 'error').slice(-10).map(e => this.sanitize(e.text).slice(0, 500));
          clientEvidence.logs = (c.page.logs || []).slice(-10).map(e => ({ level: e.level, text: this.sanitize(e.text).slice(0, 400) }));
          clientEvidence.chromeStderrTail = this.sanitize((c.chrome?.stderr?.() || '').slice(-1200));
          clientEvidence.chromeExit = c.chrome?.proc ? { exitCode: c.chrome.proc.exitCode, signalCode: c.chrome.proc.signalCode } : null;
        } catch (e) {
          clientEvidence.captureError = this.sanitize(e?.message || e);
        }
        evidence.clients.push(clientEvidence);
      }
      evidence.sfuExit = this.sfu?.proc ? { exitCode: this.sfu.proc.exitCode, signalCode: this.sfu.proc.signalCode } : null;
      evidence.proxyErrors = this.proxyErrors.slice(-10);
      evidence.chromeStderr = this.clients.map(c => ({ clientId: c.id, tail: this.sanitize((c.chrome?.stderr?.() || '').slice(-800)) }));
      const sanitizedEvidence = sanitizeEvidenceDeep(evidence, this._artifactSanitizeContext());
      const evidenceBody = JSON.stringify(sanitizedEvidence, null, 2) + '\n';
      const evidenceFindings = privacyFindings(JSON.parse(evidenceBody));
      if (evidenceFindings.length) {
        // Last-resort: keep only a minimal note; never write raw findings.
        const minimal = { kind: 'soundisle.failure-evidence', capturedAt: at, scenarioId: this.scenarioId, runId: this.result.runId, firstFailure: this.firstFailure, note: 'privacy findings prevented full evidence write', findingKinds: uniq(evidenceFindings.map(f => f.kind)) };
        const minimalBody = JSON.stringify(minimal, null, 2) + '\n';
        writeFileSync(path.join(this.outDir, evidencePath), minimalBody, 'utf8');
        this._addArtifactOnce({ kind: 'failure-evidence', path: evidencePath, sha256: sha256(minimalBody), redacted: true, description: 'Minimal first-failure evidence (full evidence suppressed by privacy check).' });
      } else {
        writeFileSync(path.join(this.outDir, evidencePath), evidenceBody, 'utf8');
        this._addArtifactOnce({ kind: 'failure-evidence', path: evidencePath, sha256: sha256(evidenceBody), redacted: true, description: 'First-failure evidence: live snapshots, assertions so far, exports, proxy/SFU/page errors, captured before cleanup.' });
      }
      this._failureEvidence = { path: evidencePath, artifactPaths: artifacts, capturedAt: at, trigger };
      this.result.failureEvidence = { kind: 'first-failure-artifact', path: evidencePath, capturedAt: at, trigger: { kind: trigger.kind || 'assertion', assertionId: trigger.assertionId || null, roundId: trigger.roundId || null }, clientBundles: artifacts, writtenBeforeCleanup: true };
      this.log(`first-failure evidence written before cleanup: ${evidencePath} (+${artifacts.length} client bundle(s))`);
      return this._failureEvidence;
    })();
    return this._failureCapture;
  }

  // -------------------------------------------------------------------------
  // finish(): final error observations -> failure evidence if needed -> cleanup
  // -> auto safety/error/release assertions -> finalize -> write unified result.
  // -------------------------------------------------------------------------
  async finish({ status, triage } = {}) {
    if (this.finished) return this._finished;
    const startedFinish = Date.now();
    const ctxSan = () => this._artifactSanitizeContext();
    // 0) if a failure/error happened, preserve first-failure evidence BEFORE cleanup
    if ((this.failed || this.error || status === 'error') && !this._failureCapture) {
      await this.captureFirstFailure({ kind: this.error ? 'exception' : (this.firstFailure ? 'assertion' : 'status') }).catch(e => console.error('failure evidence capture error:', this.sanitize(e?.message || e)));
    }
    // 1) final page/console/audit/network/SFU observations AFTER all diagnostics/actions
    let finalErrors = null;
    let networkSafety = null;
    try {
      finalErrors = await this._collectFinalErrors();
      networkSafety = this._analyzeNetwork();
      this._networkSafety = networkSafety;
      if (this.relayEnabled && this.relay) {
        try {
          this.relayFinalSnapshot = this.relay.counters();
          this.result.environment.relay = {
            ...this.relay.status(),
            counters: this.relayFinalSnapshot,
            note: 'Final relay counters/config snapshot captured BEFORE cleanup closes the relay sockets. candidateRewrite = WS/SDP/ICE rewrite counts; counters.links[<clientId>:<up|down>].counters.<uplink|downlink> = real relay datagram counts (received/forwarded/dropped/delayed/reordered/bypass*).',
          };
        } catch (e) { this.log(`relay final snapshot error: ${this.sanitize(e?.message || e)}`); }
      }
    } catch (e) {
      this.log(`final observation collection error: ${this.sanitize(e?.message || e)}`);
    }
    // 2) record pre-cleanup observations as assertions (failures capture evidence while environment is live)
    if (finalErrors) {
      const exp = this._expectedErrors;
      const match = (text, patterns) => patterns.some(p => new RegExp(p, 'i').test(String(text || '')));
      const unexpected = [];
      for (const c of finalErrors.clients) {
        for (const ex of c.pageExceptions) if (!match(ex.description || ex.text, exp.pageExceptionPatterns)) unexpected.push({ clientId: c.clientId, kind: 'page-exception', text: ex.description || ex.text });
        for (const ce of c.consoleErrors) if (!match(ce, exp.consoleErrorPatterns)) unexpected.push({ clientId: c.clientId, kind: 'console-error', text: ce });
        for (const ae of c.auditErrors) if (!match(ae.message, exp.auditErrorPatterns)) unexpected.push({ clientId: c.clientId, kind: 'audit-error', text: ae.message });
      }
      const pageErrorCount = finalErrors.clients.reduce((n, c) => n + c.pageExceptions.length + c.consoleErrors.length + c.auditErrors.length, 0);
      await this.check({
        id: 'WEB-ERR-001', category: 'safety', roundId: null, name: '全部动作与诊断导出之后：无未预期的页面异常、console error 或应用错误（QA audit/window error）',
        ok: unexpected.length === 0,
        expected: { unexpectedErrors: 0, allowedPatterns: { page: exp.pageExceptionPatterns, console: exp.consoleErrorPatterns, audit: exp.auditErrorPatterns } },
        actual: { totalCaptured: pageErrorCount, unexpectedCount: unexpected.length, unexpected: unexpected.slice(0, 12), perClient: finalErrors.clients.map(c => ({ clientId: c.clientId, pageExceptions: c.pageExceptions.length, consoleErrors: c.consoleErrors.length, auditErrors: c.auditErrors.length, consoleWarnings: c.consoleWarnings.length })) },
        evidence: ['observations/final-errors'], severity: 'blocker', required: true,
      });
      const proxyCount = this.proxyErrors.length + (finalErrors.proxyErrors || []).length;
      await this.check({
        id: 'WEB-ERR-002', category: 'safety', roundId: null, name: '本地 HTTP/WS 前门与代理在全部动作及导出后无未预期传输错误',
        ok: proxyCount === 0, expected: { proxyErrors: 0 }, actual: { proxyErrors: proxyCount, samples: (this.proxyErrors.length ? this.proxyErrors : finalErrors.proxyErrors || []).slice(0, 6) },
        evidence: ['observations/proxy-errors'], severity: 'blocker', required: true,
      });
      const sfu = finalErrors.sfu;
      await this.check({
        id: 'WEB-ERR-003', category: 'safety', roundId: null, name: '本地 SFU 在全部动作/诊断导出期间保持运行，无提前退出；stderr 无未预期错误（仅允许启动就绪探测 TLS EOF 与 #leave 窗口内 Pion closed-pipe 清理日志；中途 ICE/传输错误一律失败）',
        ok: sfu.runningBeforeStop === true && sfu.unexpectedStderr.length === 0,
        expected: { runningBeforeStop: true, unexpectedStderr: 0, tlsEofOnlyDuringStartupProbeWindow: true, closedPipeOnlyDuringRecordedLeaveWindow: true },
        actual: { runningBeforeStop: sfu.runningBeforeStop, exitCodeBeforeStop: sfu.exitCodeBeforeStop, stderrBytes: sfu.stderrBytes, totalStderrLines: sfu.stderrLines, classification: sfu.classification, leaveWindowCount: sfu.leaveWindowCount, expectedPatternCounts: sfu.expectedStderrCounts, expectedPatterns: this._expectedErrors.sfuStderrPatterns, unexpectedStderr: sfu.unexpectedStderr.slice(0, 6) },
        evidence: ['observations/sfu'], severity: 'blocker', required: true,
      });
      this.result.environment.sfuStderrObservations = {
        totalLines: sfu.stderrLines, classification: sfu.classification, leaveWindowCount: sfu.leaveWindowCount,
        unexpected: sfu.unexpectedStderr.length, expectedPatternCounts: sfu.expectedStderrCounts,
        unexpectedSamples: sfu.unexpectedStderr.slice(0, 3).map(l => this.sanitize(l)),
        note: 'Time-correlated classification: TLS EOF allowed only in the SFU startup/readiness window; Pion closed-pipe allowed only in recorded #leave windows; anything else (e.g. mid-round ICE errors) fails WEB-ERR-003. Counts/pattern labels only; raw stderr lines are never stored.',
      };
    }
    if (this.relayEnabled) {
      const relayErrs = this.relay ? this.relay.errors.slice(0, 10) : [];
      await this.check({
        id: 'WEB-ERR-004', category: 'safety', roundId: null,
        name: '测试专用 UDP relay 在全部动作/损伤/导出期间无未预期 socket 或调度错误（仅 RTP/SRTP 受损伤；STUN/DTLS/RTCP 透传；错误计数为 0）',
        ok: relayErrs.length === 0 && !!this.relay,
        expected: { relayErrors: 0, relayPresent: true },
        actual: { relayErrors: relayErrs.length, samples: relayErrs, relayClosed: this.relay?.closed === true, candidateRewriteErrors: this.signalProxy?.stats?.errors?.length ?? null },
        evidence: ['environment.relay', 'rounds'], severity: 'blocker', required: true,
      });
    }
    // 3) safety: local-only network assertions (analyzed from CDP requests + WS URLs + proxy records)
    if (networkSafety) {
      await this.check({
        id: 'SAFE-001', category: 'safety', roundId: null, name: '页面与 WebSocket 请求仅命中本地回环前门；无外部/生产域名请求；页面未请求 /stats 或 /pc/*',
        ok: networkSafety.localOnlyOk && networkSafety.productionDomainHits === 0 && networkSafety.forbiddenPageEndpoints === 0 && networkSafety.externalRequestCount === 0,
        expected: { externalRequestCount: 0, productionDomainHits: 0, forbiddenPageEndpoints: 0, onlyLoopbackFrontDoor: true },
        actual: networkSafety.summary, evidence: ['observations/network-safety'], severity: 'blocker', required: true,
      });
    }
    // 4) cleanup (close Chrome, kill own SFU, close front door, remove temp dirs, verify ports/profiles/debug ports)
    await this._cleanup();
    const cleanup = this.cleanupReport || {};
    this.result.cleanup = cleanup;
    // 5) preflight/isolation assertion (can be evaluated after cleanup with recorded preflight facts)
    const isolationOk = !!this.preflight && this.preflight.tcpSfuFree && this.preflight.tcpHttpFree && this.preflight.udpSfuFree && this._downloadSetupMode !== 'none';
    await this.check({
      id: 'SAFE-002', category: 'safety', roundId: null, name: '启动前后仅使用自建临时本地 SFU/前门/隔离 Chrome：启动前端口空闲；Chrome 临时 profile + 随机调试端口；SFU --club + 回环 VOICE_IP + 临时 state',
      ok: isolationOk,
      expected: { preflightPortsFree: true, isolatedChromeProfiles: true, randomDebugPorts: true, sfuMode: '--club', sfuLoopbackAdvertise: true, downloadBehavior: 'Browser.setDownloadBehavior' },
      actual: { preflight: this.preflight, chrome: this.clients.map(c => ({ clientId: c.id, isolatedProfile: !!c.chrome?.userDataDir, debugPort: 'random (port 0)', downloadSetup: c.downloadSetup, clipboardGranted: !!c.clipboardGranted })), sfu: this.result.environment.localSafety?.sfu || null },
      evidence: ['environment/localSafety'], severity: 'blocker', required: true,
    });
    // 6) cleanup/no-leftover assertion
    const cleanupOk = cleanup.chromeClosed === true && cleanup.sfuStopped === true && cleanup.proxyStopped === true && cleanup.tempDirsRemoved === true && cleanup.portsFree === true
      && cleanup.chromeProfilesRemoved === true && cleanup.chromeDebugPortsClosed === true && cleanup.ownProcessesStopped === true
      && cleanup.relayStopped === true && cleanup.relayPortsFree === true;
    await this.check({
      id: 'SAFE-003', category: 'safety', roundId: null, name: '清理验证：自有 Chrome/SFU/前门/relay socket 全部停止、临时 profile/state/download 目录已删除、测试端口与随机调试端口及 relay 临时 UDP 端口全部释放；未触碰其他进程',
      ok: cleanupOk,
      expected: { chromeClosed: true, sfuStopped: true, proxyStopped: true, tempDirsRemoved: true, portsFree: true, chromeProfilesRemoved: true, chromeDebugPortsClosed: true, ownProcessesStopped: true, relayStopped: true, relayPortsFree: true },
      actual: { chromeClosed: cleanup.chromeClosed, sfuStopped: cleanup.sfuStopped, proxyStopped: cleanup.proxyStopped, tempDirsRemoved: cleanup.tempDirsRemoved, portsFree: cleanup.portsFree, chromeProfilesRemoved: cleanup.chromeProfilesRemoved, chromeDebugPortsClosed: cleanup.chromeDebugPortsClosed, ownProcessesStopped: cleanup.ownProcessesStopped, relayStopped: cleanup.relayStopped, relayPortsFree: cleanup.relayPortsFree, relay: cleanup.relay || null, ports: cleanup.ports, errors: cleanup.errors || [] },
      evidence: ['cleanup'], severity: 'blocker', required: true,
    });
    // 7) GC audit / final release assertion (auto-leaves any still-joined client before GC)
    if (this._gcAudit) {
      const gc = this._gcAudit;
      const ga = assessGcAudit(gc);
      await this.check({
        id: 'WEB-RES-001', category: 'release', roundId: null,
        name: '最终 GC 后：0 个非 closed 应用 AudioContext、0 个存活 route Source/Gain/输出链节点（WaveShaper/Compressor/AudioDestination）、0 DOM 锚点/路由；已关闭输入 AudioWorklet 上下文包装对象的 Chrome 堆保留 ≤ 已创建输入上下文数（最小页面探针证实，仅记录）',
        ok: ga.ok, expected: ga.expected, actual: ga.actual, detail: ga.ok ? '' : ga.issues.join('; '),
        evidence: ['cleanup.gcAudit', 'artifacts/chrome-audioworklet-gc-probe.json'], severity: 'blocker', required: true,
      });
    }
    // 8) enrich round deltas, finalize, triage, write unified result
    try { enrichRoundDeltas(this.result.rounds); } catch (e) { this.log(`enrichRoundDeltas: ${this.sanitize(e?.message || e)}`); }
    this.result.environment.expectedErrors = { ...this._expectedErrors };
    this.result.environment.finishMs = Date.now() - startedFinish;
    if (this.result.environment.host) {
      this.result.environment.host.end = hostSnapshot();
      const st = this.result.environment.host.start || {};
      this.result.environment.host.highLoadObserved = (st.freeMemPct != null && st.freeMemPct < 15) || ((st.cpuLoadPct ?? 0) > 70);
    }
    if (this.error) this.result.environment.error = this.sanitize(this.error?.stack || this.error?.message || this.error);
    const finalStatus = status || (this.error ? 'error' : undefined);
    let triageValue = triage;
    if (triageValue === undefined && (this.failed || this.error || finalStatus === 'fail' || finalStatus === 'error')) triageValue = this._suggestTriage();
    try {
      finalizeResult(this.result, { status: finalStatus, finishedAt: new Date(), cleanup, triage: triageValue });
    } catch (e) {
      this.log(`finalizeResult error: ${this.sanitize(e?.message || e)}`);
      throw e;
    }
    this.result.summary.metricsSummary = this._metricsSummary();
    const outPath = path.join(this.outDir, `${this.scenarioId}.json`);
    let written;
    try {
      written = writeResult(this.result, outPath);
    } catch (e) {
      // Never leave the run without any machine-readable outcome; write a minimal privacy-safe error result.
      const msg = this.sanitize(e?.message || e);
      console.error(`[${this.scenarioId}] writeResult failed: ${msg}`);
      const fallback = createResult({
        suiteId: 'web.e2e', scenarioId: this.scenarioId, title: this.title, tier: this.tier, git: this.result.git,
        environment: { node: process.version, note: 'result write fallback after validation/privacy failure' },
        scope: { evidenceLevels: ['real-browser', 'local-sfu', 'synthetic-audio'], productionTouched: false, realListening: false, syntheticAudio: true, realMicrophone: false, realSpeaker: false, realBluetooth: false, realNetwork: false, faultInjection: [], notes: 'fallback error result' },
        criteria: { fallback: true }, unverified: DEFAULT_UNVERIFIED, startedAt: this.startedAt,
      });
      recordAssertion(fallback, { id: 'WEB-RUN-001', category: 'infrastructure', name: '统一结果生成/隐私校验', status: 'fail', severity: 'blocker', detail: msg, roundId: null });
      finalizeResult(fallback, { status: 'error', finishedAt: new Date(), cleanup: { pending: false, note: 'fallback result' } });
      const fbPath = path.join(this.outDir, `${this.scenarioId}.error.json`);
      const fb = writeResult(fallback, fbPath);
      this.finished = true;
      this._finished = { result: fallback, file: fbPath, status: 'error', exitCode: exitCodeForStatus('error'), written: fb, fallback: true, error: msg };
      return this._finished;
    }
    this.finished = true;
    this._finished = { result: this.result, file: outPath, status: this.result.status, exitCode: exitCodeForStatus(this.result.status), written };
    return this._finished;
  }

  async _collectFinalErrors() {
    const clients = [];
    for (const c of this.clients) {
      const entry = { clientId: c.id, clientName: c.name, pageExceptions: [], consoleErrors: [], consoleWarnings: [], auditErrors: [], windowErrors: [], evalError: null };
      try {
        const snap = await this.eval(c, pageFinalErrors);
        entry.auditErrors = snap.auditErrors || [];
        entry.windowErrors = snap.windowErrors || [];
        entry.evalError = null;
      } catch (e) { entry.evalError = this.sanitize(e?.message || e); }
      if (c.page) {
        entry.pageExceptions = (c.page.exceptions || []).map(e => ({ text: this.sanitize(e.text).slice(0, 300), description: this.sanitize(e.description).slice(0, 800), line: e.line ?? null }));
        entry.consoleErrors = (c.page.console || []).filter(e => e.type === 'error').map(e => this.sanitize(e.text).slice(0, 500));
        entry.consoleWarnings = (c.page.console || []).filter(e => e.type === 'warning' || e.type === 'warn').map(e => this.sanitize(e.text).slice(0, 500));
      }
      entry.auditErrors = [...entry.auditErrors, ...entry.windowErrors].map(e => ({ kind: e.kind || 'error', message: this.sanitize(e.message || '').slice(0, 500) }));
      clients.push(entry);
    }
    const exp = this._expectedErrors;
    const match = (text, patterns) => patterns.some(p => new RegExp(p, 'i').test(String(text || '')));
    const stderr = this.sfuStderrText || '';
    const stderrLines = stderr.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
    // Time-correlated classification: the TLS EOF probe line is only expected
    // inside the SFU startup/readiness window; the Pion closed-pipe line is only
    // expected inside a recorded #leave window. Mid-round ICE/transport errors
    // are real and stay in unexpectedStderr (=> WEB-ERR-003 fail). Raw lines are
    // never persisted into the result; only counts/pattern labels are stored.
    const parseLogMs = line => {
      // Go/Pion lines may carry a prefix before the log timestamp, e.g.
      // "ice ERROR: 2027/01/01 22:04:07 Failed to write packet: ..." — do NOT
      // anchor at the start; find the first Go log timestamp anywhere in the line.
      const m = /(\d{4})\/(\d{2})\/(\d{2}) (\d{2}):(\d{2}):(\d{2})/.exec(line);
      return m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]), Number(m[6])).getTime() : null;
    };
    const TLS_PROBE_RE = /http: TLS handshake error from .*: EOF/i;
    const CLOSED_PIPE_RE = /ice ERROR: .*Failed to write packet: io: read\/write on closed pipe/i;
    const startupStart = (this.sfuSpawnedAt || 0) - 1500;
    const startupEnd = (this.sfuReadyAt || this.sfuSpawnedAt || 0) + 5000;
    const leaveWindows = this._leaveWindows || [];
    const classification = { startupProbe: 0, leaveTeardown: 0, customExpected: 0, unexpected: 0 };
    const unexpectedStderr = [];
    for (const line of stderrLines) {
      if (!match(line, exp.sfuStderrPatterns)) { unexpectedStderr.push(line); classification.unexpected++; continue; }
      const ts = parseLogMs(line);
      if (TLS_PROBE_RE.test(line)) {
        if (ts != null && ts >= startupStart && ts <= startupEnd) classification.startupProbe++;
        else { unexpectedStderr.push(line); classification.unexpected++; }
        continue;
      }
      if (CLOSED_PIPE_RE.test(line)) {
        // Go log timestamps are truncated to whole seconds (up to ~1 s early);
        // allow 3 s before the recorded leave window start, 3 s after its end.
        const inLeave = ts != null && leaveWindows.some(w => ts >= w.start - 3000 && ts <= w.end + 3000);
        if (inLeave) classification.leaveTeardown++;
        else { unexpectedStderr.push(line); classification.unexpected++; }
        continue;
      }
      classification.customExpected++;
    }
    // Never persist raw stderr lines in the result (they contain loopback IPv4
    // addresses/ports). Only per-pattern counts go into environment evidence.
    const expectedStderrCounts = exp.sfuStderrPatterns.map(p => ({ pattern: p, count: stderrLines.filter(l => new RegExp(p, 'i').test(l)).length }));
    const sfu = {
      runningBeforeStop: !!(this.sfu?.proc) && this.sfu.proc.exitCode === null && !this.sfu.proc.signalCode,
      exitCodeBeforeStop: this.sfu?.proc ? this.sfu.proc.exitCode : null,
      stdoutBytes: Buffer.byteLength(this.sfuStdoutText || ''), stderrBytes: Buffer.byteLength(stderr),
      stderrLines: stderrLines.length, unexpectedStderr, expectedStderrCounts, classification,
      leaveWindowCount: leaveWindows.length,
      stdoutTail: this.sanitize((this.sfuStdoutText || '').slice(-1200)), stderrTail: this.sanitize(stderr.slice(-1200)),
      flags: this.sfuFlags || [],
    };
    this._finalErrors = { clients, proxyErrors: this.proxyErrors.slice(-12), sfu, capturedAt: nowIso() };
    return this._finalErrors;
  }

  _analyzeNetwork() {
    const localHosts = new Set(['127.0.0.1', 'localhost', '[::1]', '::1']);
    const productionHosts = ['wwryuyin.online', 'www.wwryuyin.online', 'soundisle.online'];
    const httpPort = this.ports.http;
    const external = [];
    const forbidden = [];
    const paths = new Set();
    let total = 0;
    const inspect = (rawUrl, clientId) => {
      if (!rawUrl) return;
      let u;
      try { u = new URL(rawUrl); } catch { return; }
      total++;
      if (!['http:', 'https:', 'ws:', 'wss:'].includes(u.protocol)) return; // data:/blob:/about: are not network
      const port = u.port ? Number(u.port) : (u.protocol.endsWith('s:') ? 443 : 80);
      const host = u.hostname;
      const isLoopback = localHosts.has(host);
      const allowed = isLoopback && port === httpPort;
      const cleanPath = u.pathname;
      paths.add(cleanPath);
      if (!allowed) external.push({ clientId, protocol: u.protocol, path: cleanPath, category: isLoopback ? 'loopback-wrong-port' : 'non-loopback-host' });
      if (isLoopback && (/^\/stats(\/|$)/.test(cleanPath) || /^\/pc(\/|$)/.test(cleanPath))) forbidden.push({ clientId, path: cleanPath });
    };
    for (const c of this.clients) {
      for (const r of c.page?.requests || []) inspect(r.url, c.id);
    }
    for (const w of this.wsUrls) inspect(w.url, w.clientId);
    for (const p of this.proxyRequests) if (!p.localHost) external.push({ clientId: 'proxy', path: p.path, category: 'proxy-non-loopback-host' });
    for (const u of this.proxyUpgrades) if (!u.localHost) external.push({ clientId: 'proxy', path: u.path, category: 'proxy-non-loopback-host' });
    const productionDomainHits = external.filter(e => e.category === 'non-loopback-host').length + (this.wsUrls.filter(w => { try { return productionHosts.includes(new URL(w.url).hostname); } catch { return false; } }).length);
    const forbiddenPageEndpoints = forbidden.length + this.proxyRequests.filter(p => /^\/stats(\/|$)/.test(p.path) || /^\/pc(\/|$)/.test(p.path)).length;
    return {
      localOnlyOk: external.length === 0,
      externalRequestCount: external.length,
      productionDomainHits,
      forbiddenPageEndpoints,
      summary: {
        requestCount: total, localRequestCount: total - external.length, wsUrlCount: this.wsUrls.length,
        proxyRequestCount: this.proxyRequests.length, proxyUpgradeCount: this.proxyUpgrades.length,
        paths: [...paths].sort(), external: external.slice(0, 10), forbidden: forbidden.slice(0, 10),
        productionDomainHits, forbiddenPageEndpoints,
        pageConfig: ['loopback front door', 'local SFU --club via loopback', 'no /stats, no /pc/*'],
      },
    };
  }

  async _cleanup() {
    const errors = [];
    const ports = this.ports;
    const report = {
      chromeClosed: false, sfuStopped: false, proxyStopped: false, tempDirsRemoved: false, portsFree: false,
      chromeProfilesRemoved: false, chromeDebugPortsClosed: false, ownProcessesStopped: false,
      relayStopped: true, relayPortsFree: true, relay: null,
      gcAudit: this._gcAudit ? this._gcAuditSummary() : { collected: false },
      ports: null, errors, autoLeave: this._autoLeave,
      stoppedAt: nowIso(),
    };
    // auto-leave any client still in a room (after evidence capture); then final GC audit
    try {
      const anyInRoom = [];
      for (const c of this.clients) {
        if (!c.page) continue;
        try { if (await this.eval(c, () => !!room)) anyInRoom.push(c); } catch {}
      }
      if (anyInRoom.length) {
        this._autoLeave = await this.leaveAll({ timeoutMs: 12000 });
        if (!this._gcAudit) { try { await this.gcAudit({ label: 'finish-auto-leave' }); report.gcAudit = this._gcAuditSummary(); } catch (e) { errors.push(`gcAudit: ${this.sanitize(e?.message || e)}`); } }
      } else if (!this._gcAudit) {
        try { await this.gcAudit({ label: 'finish' }); report.gcAudit = this._gcAuditSummary(); } catch (e) { errors.push(`gcAudit: ${this.sanitize(e?.message || e)}`); }
      }
    } catch (e) { errors.push(`autoLeave: ${this.sanitize(e?.message || e)}`); }
    // close Chrome clients (kills only the Chrome processes launched here)
    const chromeCloses = await Promise.all(this.clients.map(async c => {
      if (!c.chrome) return { id: c.id, closed: true, profile: true, debugPort: true, error: null };
      try { await c.chrome.close(); } catch (e) { return { id: c.id, closed: c.chrome.proc?.exitCode !== null, profile: existsSync(c.chrome.userDataDir) === false, debugPort: !(await tcpOpen(c.chrome.port, 300)), error: this.sanitize(e?.message || e) }; }
      const closed = c.chrome.proc ? (c.chrome.proc.exitCode !== null || !!c.chrome.proc.signalCode) : true;
      const profile = !existsSync(c.chrome.userDataDir);
      const debugPort = !(await tcpOpen(c.chrome.port, 300));
      return { id: c.id, closed, profile, debugPort, error: null };
    }));
    const chromeErrors = chromeCloses.filter(x => x.error || !x.closed).map(x => `${x.id}: ${x.error || 'not closed'}`);
    if (chromeErrors.length) errors.push(...chromeErrors);
    report.chromeClosed = chromeCloses.every(x => x.closed);
    report.chromeProfilesRemoved = chromeCloses.every(x => x.profile);
    report.chromeDebugPortsClosed = chromeCloses.every(x => x.debugPort);
    report.chromeDetails = chromeCloses.map(x => ({ clientId: x.id, closed: x.closed, profileRemoved: x.profile, debugPortClosed: x.debugPort }));
    // stop the local SFU (tree kill, own PID only)
    if (this.sfu?.proc) {
      try { await killProc(this.sfu.proc); } catch (e) { errors.push(`sfu kill: ${this.sanitize(e?.message || e)}`); }
      await sleep(250);
      const exitCode = this.sfu.proc.exitCode;
      const signalCode = this.sfu.proc.signalCode || null;
      report.sfuStopped = exitCode !== null || signalCode !== null;
      report.sfuExitAfterStop = { exitCode, signalCode, intentional: true };
      this.result.environment.sfuExit = { wasRunningBeforeStop: this._finalErrors?.sfu?.runningBeforeStop ?? null, exitCodeAfterIntentionalStop: exitCode, signalCode, intentional: true, unexpectedStderr: this._finalErrors?.sfu?.unexpectedStderr?.length ?? null };
    } else { report.sfuStopped = true; }
    // close the loopback front door
    if (this.proxy) {
      try { this.proxy.closeAllConnections?.(); } catch {}
      await Promise.race([new Promise(resolve => { try { this.proxy.close(() => resolve()); } catch { resolve(); } }), sleep(5000)]);
      try { this.proxy.closeAllConnections?.(); } catch {}
      await sleep(200);
    }
    report.proxyStopped = !(await tcpOpen(ports.http, 300));
    // Phase 3 relay: close the signaling proxy + every relay UDP socket/timer,
    // then re-bind each relay port exclusively to prove it was released.
    if (this.relay || this.signalProxy) {
      let relayCleanup = null;
      try { if (this.signalProxy) await this.signalProxy.close(); } catch (e) { errors.push(`signalProxy close: ${this.sanitize(e?.message || e)}`); }
      try { if (this.relay) relayCleanup = await this.relay.close(); } catch (e) { errors.push(`relay close: ${this.sanitize(e?.message || e)}`); }
      if (relayCleanup) {
        report.relay = {
          stopped: relayCleanup.closed === true, linksClosed: relayCleanup.linksClosed,
          portsFree: relayCleanup.portsFree === true, portsChecked: relayCleanup.portsChecked,
          ports: (relayCleanup.ports || []).map(p => ({ linkId: p.linkId, port: p.port, free: p.free })),
          errors: relayCleanup.errors,
        };
        report.relayStopped = relayCleanup.closed === true;
        report.relayPortsFree = relayCleanup.portsFree === true;
      } else {
        report.relayStopped = false; report.relayPortsFree = false;
        errors.push('relay close did not produce a cleanup report');
      }
      if (relayCleanup && (!report.relayStopped || !report.relayPortsFree)) errors.push(`relay cleanup incomplete (stopped=${report.relayStopped}, portsFree=${report.relayPortsFree})`);
    }
    if (this.result?.environment?.relay) {
      this.result.environment.relay.cleanup = { relayStopped: report.relayStopped, relayPortsFree: report.relayPortsFree, relay: report.relay };
    }
    // remove temp dirs (state, wav, downloads, Chrome profiles were removed inside launchChrome.close)
    if (this.tempDir && !this.keepTemp) {
      for (let i = 0; i < 6; i++) {
        try { await rm(this.tempDir, { recursive: true, force: true, maxRetries: 6, retryDelay: 150 }); } catch {}
        if (!existsSync(this.tempDir)) break;
        await sleep(200);
      }
    }
    report.tempDirsRemoved = !this.tempDir || !existsSync(this.tempDir);
    // post ports free (allow a short grace period for listener teardown)
    const portFree = async (kind, port) => {
      for (let i = 0; i < 12; i++) {
        if (kind === 'tcp') { if (!(await tcpOpen(port, 300))) return true; } else { if (await udpFree(port, 500)) return true; }
        await sleep(250);
      }
      return false;
    };
    const post = { tcpSfuFree: await portFree('tcp', ports.sfuTcp), tcpHttpFree: await portFree('tcp', ports.http), udpSfuFree: await portFree('udp', ports.sfuUdp) };
    report.ports = { preflight: this.preflight || null, post };
    report.portsFree = !!(post.tcpSfuFree && post.tcpHttpFree && post.udpSfuFree);
    report.ownProcessesStopped = !!report.chromeClosed && !!report.sfuStopped && !this.clients.some(c => c.chrome?.proc && c.chrome.proc.exitCode === null && !c.chrome.proc.signalCode);
    if (!report.portsFree) errors.push('ports still in use after cleanup');
    if (!report.tempDirsRemoved) errors.push('temp dir not removed');
    report.cleanupMs = null;
    this.cleanupReport = report;
    this.log(`cleanup: chrome=${report.chromeClosed} profiles=${report.chromeProfilesRemoved} debugPorts=${report.chromeDebugPortsClosed} sfu=${report.sfuStopped} proxy=${report.proxyStopped} temp=${report.tempDirsRemoved} ports=${report.portsFree}`);
  }

  _gcAuditSummary() {
    const gc = this._gcAudit;
    if (!gc) return { collected: false };
    const vals = Object.values(gc.clients);
    const max = fn => vals.reduce((m, x) => { const v = fn(x); return typeof v === 'number' && v > m ? v : m; }, 0);
    return {
      collected: gc.allCollected,
      aliveRouteSources: max(x => Math.max(x.heap?.mediaStreamAudioSourceNodes ?? 0, x.audit?.appSourcesAlive ?? 0)),
      aliveGains: max(x => Math.max(x.heap?.appGainNodes ?? 0, x.audit?.appGainsAlive ?? 0)),
      // "alive" = reachable/non-closed contexts. Closed AudioWorklet input-context
      // wrappers retained by Chrome are reported separately below (known browser behavior).
      aliveAppContexts: max(x => (x.audit?.appContextsAlive || []).filter(s => s !== 'closed').length),
      retainedClosedWorkletContexts: max(x => x.heap?.appAudioContexts ?? 0),
      retainedWorkletNodes: max(x => x.heap?.audioWorkletNodes ?? 0),
      workletBackedInputContextsCreated: max(x => x.inputContextsCreated ?? 0),
      knownChromeAudioWorkletRetention: 'Chrome 159 retains closed AudioWorklet-backed input AudioContext wrappers after GC (reproduced in a minimal non-app page; artifacts/chrome-audioworklet-gc-probe.json). Output/route graph objects, non-closed contexts, anchors and routes are all zero.',
      nonzeroClosedWorkletClients: vals.filter(x => (x.heap?.appAudioContexts ?? 0) > 0).length,
      perClient: Object.fromEntries(Object.entries(gc.clients).map(([id, x]) => [id, x.error ? { error: x.error } : {
        heap: x.heap, appSourcesAlive: x.audit.appSourcesAlive, appGainsAlive: x.audit.appGainsAlive, appContextsAlive: x.audit.appContextsAlive,
        domAnchors: x.domAnchors, activeRoutes: x.activeRoutes, outputState: x.outputState,
        workletBackedInputContextsCreated: x.inputContextsCreated ?? null,
        retainedClosedWorkletContexts: x.heap?.appAudioContexts ?? null,
        retainedInputDestinations: x.audit?.appDestinationsAlive ?? null,
        knownChromeAudioWorkletRetention: (x.heap?.appAudioContexts ?? 0) > 0,
      }])),
      collector: 'CDP HeapProfiler.collectGarbage + Runtime.queryObjects(prototype) + QA WeakRef audit; QA-owned nodes excluded by __audit.ownNodes/ownContexts',
    };
  }

  _metricsSummary() {
    const rounds = this.result.rounds || [];
    const sig = [];
    const rtp = [];
    for (const r of rounds) for (const c of r.clients || []) {
      if (c.signal && c.signal.windows > 0) sig.push({ roundId: r.roundId, client: c.name, meanRms: c.signal.meanRms, peak: c.signal.peak, windows: c.signal.windows, silentWindows: c.signal.silentWindows });
      if (c.rtp?.inbound?.length) rtp.push({ roundId: r.roundId, client: c.name, streams: c.rtp.inbound.length, packetsReceived: c.rtp.inbound.reduce((n, x) => n + (x.packetsReceived || 0), 0), packetsLost: c.rtp.inbound.reduce((n, x) => n + (x.packetsLost || 0), 0), concealedSamples: c.rtp.inbound.reduce((n, x) => n + (x.concealedSamples || 0), 0), silentConcealedSamples: c.rtp.inbound.reduce((n, x) => n + (x.silentConcealedSamples || 0), 0) });
    }
    return {
      masterSignal: sig,
      rtp: rtp,
      exports: this.exportList.map(e => ({ roundId: e.roundId, clientId: e.clientId, ok: e.ok, bytes: e.downloadBytes, file: e.file, routes: e.contract?.summary?.routes ?? null, inboundStreams: e.contract?.summary?.inboundStreams ?? null, failures: e.contract?.failures || [] })),
      gcAudit: this._gcAudit ? this._gcAuditSummary() : { collected: false },
      firstFailure: this.firstFailure,
      talkingHaloReady: this.halo || null,
    };
  }

  _suggestTriage() {
    const failed = this.result.assertions.filter(a => a.status !== 'pass');
    if (!failed.length) return null;
    const bucketFor = id => {
      if (/^SAFE-/.test(id) || /^WEB-RUN-/.test(id) || /^WEB-ERR-/.test(id) || /^WEB-MEAS-/.test(id)) return 'TRIAGE-INFRA';
      if (/^WEB-GRAPH-/.test(id)) return 'TRIAGE-GRAPH';
      if (/^WEB-SHARE-/.test(id)) return 'TRIAGE-SHARE';
      if (/^WEB-LIFE-/.test(id) || /^WEB-RES-/.test(id)) return 'TRIAGE-LIFECYCLE';
      if (/^WEB-PLAY-/.test(id)) return 'TRIAGE-PLAYBACK';
      if (/^WEB-GAIN-/.test(id)) return 'TRIAGE-GAIN';
      if (/^WEB-RTP-/.test(id) || /^WEB-IMP-/.test(id)) return 'TRIAGE-RTP';
      if (/^WEB-DIAG-/.test(id)) return 'TRIAGE-DIAG';
      if (/^WEB-SIG-/.test(id)) return 'TRIAGE-PLAYBACK';
      return 'TRIAGE-INFRA';
    };
    const ownerFor = b => b === 'TRIAGE-DIAG' ? 'web-diagnostics' : (b === 'TRIAGE-INFRA' ? 'test-harness' : 'web-audio');
    const actionFor = {
      'TRIAGE-INFRA': '检查环境/进程/端口/证据，保留首轮 error/failure；仅 INFRA 允许同 commit 重跑并保留首轮。',
      'TRIAGE-GRAPH': '定位每条远端轨的 Source/Analyser 图与重复源；不通过提高阈值绕过。',
      'TRIAGE-SHARE': '核对共享/语音节点隔离与释放；确认是否只是预协商空 sender（应符合已批准口径）。',
      'TRIAGE-LIFECYCLE': '核对 route/资源计数、DOM/GC/进程/端口残留；按最小动作序列复现。',
      'TRIAGE-PLAYBACK': '核对该客户端元素暂停/恢复、输出上下文、playFailures/sinkError 与 master RMS。',
      'TRIAGE-GAIN': '对比 100%/200% 与独立静音矩阵；确认是否削波/保护节点问题。',
      'TRIAGE-RTP': '按全部/单观众/单发布者范围比对入站出站累计与窗口增量、SFU/relay 证据；不直接改 SFU/码率/UDP。',
      'TRIAGE-DIAG': '核对导出按钮/下载/解析/schema/字段/文本/隐私证据，保留失败 bundle；不得把缺失字段当通过。',
    };
    const groups = new Map();
    for (const a of failed) {
      const bucket = bucketFor(a.id);
      if (!groups.has(bucket)) groups.set(bucket, { bucket, owner: ownerFor(bucket), severity: a.severity === 'blocker' || !a.severity ? 'blocker' : a.severity, assertionIds: [], evidence: [], nextAction: actionFor[bucket] || actionFor['TRIAGE-INFRA'], confidence: 'low' });
      const g = groups.get(bucket);
      if (!g.assertionIds.includes(a.id)) g.assertionIds.push(a.id);
      for (const e of a.evidence || []) if (g.evidence.length < 6 && !g.evidence.includes(e)) g.evidence.push(e);
    }
    const openQuestions = [];
    const hs = this.hostAtStart || {};
    if ((hs.freeMemPct != null && hs.freeMemPct < 15) || ((hs.cpuLoadPct ?? 0) > 70)) {
      openQuestions.push(`运行开始宿主负载偏高（free RAM ${hs.freeMemPct ?? '?'}% / CPU ${hs.cpuLoadPct ?? '?'}%）；若音频/RMS/halo 断言失败，优先按 TRIAGE-INFRA / HOST-LOAD 复核（保留首轮证据，不重跑掩盖）。`);
    }
    return { performed: true, note: '自动初分类（按失败断言 ID 前缀与分流文档 §3）；负责人复核后调整 confidence/结论。', buckets: [...groups.values()], openQuestions };
  }
}

function iso(d = new Date()) { return (d instanceof Date ? d : new Date(d)).toISOString(); }

// Expose small helpers used by scenarios / tests.
export { REQUIRED_TEXT_SECTIONS };
export default { createE2EHarness, FiveClientHarness, AbortScenario, DEFAULT_CLIENT_SPECS, DEFAULT_PORTS, DEFAULT_SAMPLE, WORKSPACE, sanitizeEvidenceString, sanitizeEvidenceDeep, sanitizeArtifactDeep };
