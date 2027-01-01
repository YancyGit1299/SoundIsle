#!/usr/bin/env node
// NATIVE-SCREEN-SOUND-FAKE-HELPER: single-link verification of native screen
// share + shared system sound send/receive through the local SFU, using the
// TEST-ONLY fake LoopbackCapture helper in a TEMPORARY copy of the clean rc.15
// package. The native candidate repo/package is never modified.
//
// What is real:
//   * real SoundCore.exe --simulate (unchanged clean rc.15 binary) x2
//   * real local SFU (UDP 17838 / TCP 17839 / loopback /stats 18081)
//   * real native screen share encoder (FFmpeg lavfi testsrc2 -> VP8) and
//     viewer headless FFmpeg decode (`decoded{count}`)
//   * real SoundCore helper-spawn -> 48k mono s16le pipe -> Opus 96 kbps -> RTP
//     -> SFU -> viewer libopus decode (`gotAudio{kind:"sound",frames:30}`)
// What is fake:
//   * LoopbackCapture.exe is our 750 Hz/amp 2000 synthetic PCM generator; no
//     real audio device, no system sound capture, no listening. Real system
//     sound capture/echo exclusion/listening quality are NOT verified.
//
// Ports (17836/17837/17838/17839/18080/18081) must be free: run only in an
// exclusive local-SFU window granted by lead. The driver refuses to run when a
// required port is busy and only stops processes it started itself.
//
// Usage:
//   node scripts/e2e/fixtures/fake-loopback/verify-native-screen-sound.mjs \
//     [--server <local SFU exe>] [--source-package <clean rc.15 package>] \
//     [--out-dir tests/browser/results/final/native-screen-sound] \
//     [--stats-window-ms 2500] [--keep-temp]
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { cp, mkdir, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  FAKE_LOOPBACK, REPO_ROOT, DEFAULT_HELPER_OUT, buildFakeLoopback, prepareFakeNativePackage,
  sha256File,
} from '../../lib/fake-loopback.mjs';
import {
  PORTS, probePorts, allPortsFree, hostSnapshot, startLocalSfu, readSfuStats, sfuDelta,
  stopProcessTree, sleep, nowIso, sanitizeCompact,
} from '../../lib/interop-support.mjs';

const OUT_DIR_DEFAULT = path.join(REPO_ROOT, 'tests', 'browser', 'results', 'final', 'native-screen-sound');
const SOURCE_PACKAGE_DEFAULT = path.resolve(
  REPO_ROOT, '..', 'default-workspace', 'native-app', 'qa', 'sandbox', 'phase5-rc15-clean', 'SoundIsle-Windows-x64',
);

function arg(name, fallback = null) {
  const i = process.argv.indexOf(name);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
}
function hasFlag(name) { return process.argv.includes(name); }

function scrub(text, workRoot) {
  let s = String(text ?? '');
  for (const [p, r] of [
    [workRoot, '<run-tmp>'],
    [OUT_DIR_DEFAULT, 'tests/browser/results/final/native-screen-sound'],
    [REPO_ROOT, '<web-repo>'],
    [path.resolve(REPO_ROOT, '..'), '<harness-root>'],
    [tmpdir(), '<os-temp>'],
  ]) {
    if (p) s = s.split(p).join(r);
  }
  // Generic Windows user-profile paths (never emit a host username).
  s = s.replace(/[A-Za-z]:\\Users\\[^\\\s"']+/g, '<user-profile>');
  s = s.replace(/[A-Za-z]:\/Users\/[^/\s"']+/g, '<user-profile>');
  return sanitizeCompact(s, 500);
}

const sleepMs = ms => new Promise(r => setTimeout(r, ms));

// Spawn a real SoundCore.exe --simulate from a FULL package copy (needs
// ffmpeg.exe for simulate screen share/decode in addition to SoundCore/libopus/
// fake LoopbackCapture). Mirrors interop-support.createNativeClient's event API
// but copies the whole package so FFmpeg is present.
async function spawnNativeClient({ packageDir, dir, name, teamBytes, expectedSoundCoreSha256, expectedHelperSha256 }) {
  await mkdir(dir, { recursive: true });
  await cp(packageDir, dir, { recursive: true, force: true });
  if (sha256File(path.join(dir, 'SoundCore.exe')) !== expectedSoundCoreSha256) throw new Error(`${name}: temp client SoundCore hash mismatch`);
  if (sha256File(path.join(dir, 'LoopbackCapture.exe')) !== expectedHelperSha256) throw new Error(`${name}: temp client fake LoopbackCapture hash mismatch`);
  for (const f of ['ffmpeg.exe', 'libopus.dll', 'SoundIsle.team']) {
    if (f === 'SoundIsle.team') await writeFile(path.join(dir, f), teamBytes);
    else if (!existsSync(path.join(dir, f))) throw new Error(`${name}: temp client missing ${f}`);
  }
  await mkdir(path.join(dir, 'localappdata'), { recursive: true });
  const exe = path.join(dir, 'SoundCore.exe');
  const env = { ...process.env, LOCALAPPDATA: path.join(dir, 'localappdata') };
  const proc = spawn(exe, ['--simulate'], { cwd: dir, env, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
  const events = [];
  let outBuf = '', errText = '', nonJsonLines = 0, exitInfo = null;
  const exitWaiters = [];
  proc.stdout.on('data', d => {
    outBuf += d.toString('utf8');
    let idx;
    while ((idx = outBuf.indexOf('\n')) >= 0) {
      const line = outBuf.slice(0, idx).replace(/\r$/, '').trim();
      outBuf = outBuf.slice(idx + 1);
      if (!line) continue;
      try {
        const e = JSON.parse(line);
        if (e && typeof e === 'object') events.push(e);
      } catch { nonJsonLines++; }
    }
  });
  proc.stderr.on('data', d => { if (errText.length < 40000) errText += d.toString('utf8'); });
  proc.on('error', e => { errText += `\n[spawn error] ${e?.message || e}`; });
  proc.on('exit', (code, signal) => {
    exitInfo = { code, signal: signal ?? null, at: Date.now() };
    while (exitWaiters.length) exitWaiters.shift()(exitInfo);
  });
  return {
    name, proc, pid: proc.pid, dir, events,
    get stderrText() { return errText; },
    get nonJsonLines() { return nonJsonLines; },
    get exitInfo() { return exitInfo; },
    send(obj) {
      if (proc.exitCode !== null) throw new Error(`${name}: native client already exited before ${obj?.t}`);
      proc.stdin.write(JSON.stringify(obj) + '\n');
    },
    closeStdin() { try { proc.stdin.end(); } catch {} },
    waitExit(timeoutMs = 4000) {
      if (exitInfo) return Promise.resolve(exitInfo);
      return new Promise(resolve => {
        const timer = setTimeout(() => resolve(null), timeoutMs);
        exitWaiters.push(info => { clearTimeout(timer); resolve(info); });
      });
    },
    async waitFor(pred, { timeoutMs = 15000, label = 'native event' } = {}) {
      const deadline = Date.now() + timeoutMs;
      while (Date.now() < deadline) {
        const ev = events.find(pred);
        if (ev) return ev;
        if (proc.exitCode !== null) break;
        await sleepMs(40);
      }
      const tail = events.slice(-4).map(e => e.t).join(',');
      throw new Error(`${name}: timed out waiting for ${label} (events tail: ${tail}${proc.exitCode !== null ? `, exit ${proc.exitCode}` : ''})`);
    },
    async stop() { return await stopProcessTree(proc); },
  };
}

function summarizeNative(client) {
  const events = client.events;
  const byType = {};
  for (const e of events) byType[e.t] = (byType[e.t] || 0) + 1;
  const controls = events.filter(e => e.t === 'controls').map(e => ({
    mic: !!e.mic, active: !!e.active, micReady: !!e.micReady, micWaiting: !!e.micWaiting,
    screen: !!e.screen, sound: !!e.sound, deaf: !!e.deaf,
  }));
  const gotAudio = events.filter(e => e.t === 'gotAudio').map(e => ({ frames: e.frames ?? null, kind: e.kind ?? null }));
  const connection = events.filter(e => e.t === 'connection').map(e => String(e.status || ''));
  const notices = events.filter(e => e.t === 'notice').map(e => sanitizeCompact(String(e.msg || ''), 200));
  const encoder = events.filter(e => e.t === 'encoder').map(e => ({
    name: e.name ?? null, requested: e.requested ?? null, fallback: e.fallback ?? null,
    hardware: !!e.hardware, source: e.source ?? null, codec: e.codec ?? null,
    width: e.width ?? null, height: e.height ?? null, target: e.target ?? null,
  }));
  const sent = events.filter(e => e.t === 'sent').map(e => ({ fps: e.fps ?? null, name: e.name ?? null, source: e.source ?? null, codec: e.codec ?? null }));
  const decoded = events.filter(e => e.t === 'decoded').map(e => Number(e.count));
  const capture = events.filter(e => e.t === 'capture').map(e => ({ fps: e.fps ?? null }));
  const encode = events.filter(e => e.t === 'encode').map(e => ({ fps: e.fps ?? null }));
  return {
    name: client.name,
    eventCounts: byType,
    connection, controls, gotAudio, notices, encoder, sent,
    decoded: { events: decoded.length, first: decoded.length ? decoded[0] : null, last: decoded.length ? decoded[decoded.length - 1] : null, max: decoded.length ? Math.max(...decoded) : null },
    capture, encode,
    nonJsonLines: client.nonJsonLines,
    stderrBytes: Buffer.byteLength(client.stderrText || '', 'utf8'),
  };
}

function pickUser(stats, name) { return (stats?.users || []).find(u => u.name === name) || null; }
function pickSource(stats, ownerName, slot) { return (stats?.sources || []).find(s => s.ownerName === ownerName && s.slot === slot) || null; }
function pickOutput(source, viewerName) { return (source?.outputs || []).find(o => o.viewerName === viewerName) || null; }
function deltaSource(delta, ownerName, slot) { return (delta?.sources || []).find(s => s.ownerName === ownerName && s.slot === slot) || null; }

async function main() {
  const outDir = path.resolve(arg('--out-dir', OUT_DIR_DEFAULT));
  const sourcePackage = path.resolve(arg('--source-package', process.env.SOUNDISLE_NATIVE_CLEAN_PACKAGE || SOURCE_PACKAGE_DEFAULT));
  const serverSource = path.resolve(arg('--server', process.env.SOUNDISLE_E2E_SERVER || FAKE_LOOPBACK.defaultServerHint));
  const statsWindowMs = Math.max(1200, Number(arg('--stats-window-ms', '2500')) || 2500);
  const keepTemp = hasFlag('--keep-temp');
  const runId = `run-${new Date().toISOString().replace(/[-:.TZ]/g, '').slice(0, 15)}`;
  const workRoot = path.join(outDir, '.run-tmp', runId);
  const runTmpParent = path.join(outDir, '.run-tmp');
  const resultPath = path.join(outDir, 'native-screen-sound-result.json');

  const startedAtMs = Date.now();
  const startedAt = nowIso();
  const result = {
    test: 'NATIVE-SCREEN-SOUND-FAKE-HELPER',
    schema: 'fake-loopback-native-screen-sound/v1',
    ok: false,
    runId,
    startedAt,
    endedAt: null,
    durationMs: null,
    scope: {
      fakeLoopbackCapture: true,
      realSystemAudioCapture: false,
      realListening: false,
      productionTouched: false,
      nativeCandidateModified: false,
      notes: 'LoopbackCapture.exe is a test-only 750 Hz/amp 2000 synthetic PCM helper in a TEMP copy of the clean rc.15 package; SoundCore.exe is unchanged. Real system sound capture, echo exclusion and listening quality are NOT verified.',
    },
    environment: null, helper: null, package: null,
    ports: { before: null, after: null },
    timeline: {}, native: {}, sfu: null,
    assertions: [], failures: [], cleanup: null,
    unverified: [
      'real system audio capture (WASAPI/process loopback)',
      'real speakers/microphone and human listening quality',
      'echo exclusion / AEC / AGC subjective quality',
      'real Windows audio devices, hotplug and Bluetooth',
      'production SFU/network conditions',
    ],
  };
  const failures = [];
  const assertions = [];
  const check = (name, ok, detail = '') => {
    assertions.push({ name, ok: !!ok, detail: scrub(detail, workRoot) });
    console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ' ' + scrub(detail, workRoot) : ''}`);
    if (!ok) failures.push(`${name}: ${scrub(detail, workRoot)}`);
  };

  let sfu = null, sender = null, viewer = null;
  let tempRemoved = false;
  let portsBefore = null;
  const originalPkgHashes = {};

  try {
    await mkdir(workRoot, { recursive: true });
    await mkdir(path.join(workRoot, 'logs'), { recursive: true });
    result.environment = { host: hostSnapshot(), node: process.version, platform: process.platform, arch: process.arch };

    // --- preflight: ports, candidate package, local SFU --------------------
    portsBefore = await probePorts();
    result.ports.before = portsBefore.map(p => ({ name: p.name, port: p.port, protocol: p.protocol, free: p.free }));
    check('SAFE-001 ports free before start', allPortsFree(portsBefore), JSON.stringify(result.ports.before));

    const required = ['SoundCore.exe', 'libopus.dll', 'ffmpeg.exe', 'ffplay.exe', 'LoopbackCapture.exe'];
    const missing = required.filter(f => !existsSync(path.join(sourcePackage, f)));
    check('FIXTURE-001 clean rc.15 candidate package complete', missing.length === 0, missing.length ? `missing ${missing.join(',')}` : '5 runtime files present');
    if (missing.length) throw new Error(`candidate package missing: ${missing.join(', ')}`);
    originalPkgHashes.soundCore = sha256File(path.join(sourcePackage, 'SoundCore.exe'));
    originalPkgHashes.helper = sha256File(path.join(sourcePackage, 'LoopbackCapture.exe'));
    check('FIXTURE-002 source SoundCore.exe is expected clean rc.15 candidate', originalPkgHashes.soundCore === FAKE_LOOPBACK.expectedSoundCoreSha256, originalPkgHashes.soundCore);
    if (!existsSync(serverSource)) throw new Error(`local SFU binary not found: ${serverSource}`);
    const serverPath = path.join(workRoot, 'SoundIsle-local-server.exe');
    await cp(serverSource, serverPath);
    const serverSha256 = sha256File(serverPath);

    // --- test-only fake helper + temp package copy -------------------------
    const helperOut = path.join(outDir, 'bin', 'FakeLoopbackCapture.exe');
    const builtHelper = await buildFakeLoopback({ outPath: helperOut });
    result.helper = {
      kind: FAKE_LOOPBACK.kind,
      source: 'scripts/e2e/fixtures/fake-loopback/FakeLoopbackCapture.cs',
      sourceSha256: builtHelper.sourceSha256,
      exeLabel: 'tests/browser/results/final/native-screen-sound/bin/FakeLoopbackCapture.exe',
      sha256: builtHelper.sha256, bytes: builtHelper.bytes,
      checkSupport: builtHelper.checkSupport,
      format: { sampleRate: 48000, channels: 1, bitsPerSample: 16, frequencyHz: 750, amplitude: 2000, frameSamples: 960, frameMs: 20, frameBytes: 1920 },
    };
    check('HELPER-001 fake LoopbackCapture built + --check-support exit 0', builtHelper.ok && builtHelper.checkSupport.status === 0, builtHelper.checkSupport.stdout);

    const tempPackage = path.join(workRoot, 'fake-native-package');
    const prep = await prepareFakeNativePackage({ sourcePackage, destination: tempPackage, helperExe: helperOut });
    result.package = {
      version: prep.version,
      files: prep.files,
      sourceSoundCoreSha256: prep.originalSoundCoreSha256,
      tempCopySoundCoreSha256: prep.soundCoreSha256,
      sourceHelperSha256: prep.originalHelperSha256,
      fakeHelperSha256: prep.fakeHelperSha256,
      soundCoreMatchesExpected: prep.soundCoreMatchesExpected,
      helperReplaced: prep.helperReplaced,
      originalUnchanged: prep.originalUnchanged,
      localSfuSha256: serverSha256,
    };
    check('HELPER-002 temp package replaces ONLY LoopbackCapture.exe; SoundCore unchanged', prep.soundCoreMatchesExpected && prep.helperReplaced && prep.originalUnchanged && prep.soundCoreSha256 === originalPkgHashes.soundCore && prep.fakeHelperSha256 === builtHelper.sha256,
      `SoundCore=${prep.soundCoreSha256.slice(0, 12)}… helper=${prep.fakeHelperSha256.slice(0, 12)}…`);

    // --- start local SFU + two native --simulate clients -------------------
    const sfuDir = path.join(workRoot, 'sfu');
    sfu = await startLocalSfu({ serverPath, stateDir: path.join(sfuDir, 'state'), logDir: path.join(workRoot, 'logs') });
    result.timeline.sfuReadyMs = Date.now() - startedAtMs;
    sender = await spawnNativeClient({ packageDir: tempPackage, dir: path.join(workRoot, 'native-sender'), name: 'QA-Sender', teamBytes: sfu.teamBytes, expectedSoundCoreSha256: prep.soundCoreSha256, expectedHelperSha256: prep.fakeHelperSha256 });
    viewer = await spawnNativeClient({ packageDir: tempPackage, dir: path.join(workRoot, 'native-viewer'), name: 'QA-Viewer', teamBytes: sfu.teamBytes, expectedSoundCoreSha256: prep.soundCoreSha256, expectedHelperSha256: prep.fakeHelperSha256 });

    async function joinClient(client, name) {
      client.send({ t: 'list' });
      const servers = await client.waitFor(e => e.t === 'servers', { timeoutMs: 10000, label: `${name} servers list` });
      const profile = servers.current;
      if (typeof profile !== 'string' || !profile) throw new Error(`${name}: no temporary server profile`);
      client.send({ t: 'join', name, id: profile, ch: 0, encoder: 'vp8', quality: '360' });
      await client.waitFor(e => e.t === 'hello', { timeoutMs: 10000, label: `${name} hello` });
      await client.waitFor(e => e.t === 'joined', { timeoutMs: 10000, label: `${name} joined` });
      await client.waitFor(e => e.t === 'connection' && e.status === 'connected', { timeoutMs: 15000, label: `${name} connected` });
      const hello = client.events.find(e => e.t === 'hello');
      return hello?.id;
    }
    const senderId = await joinClient(sender, 'QA-Sender');
    await joinClient(viewer, 'QA-Viewer');
    result.timeline.joinedMs = Date.now() - startedAtMs;

    // Wait until the SFU has recorded the sender's screen=true state before the
    // viewer sends `watch` (server ignores watch when target Screen is false).
    sender.send({ t: 'share', quality: '360', source: 'screen', sound: true });
    await sender.waitFor(e => e.t === 'controls' && e.screen === true, { timeoutMs: 10000, label: 'sender controls screen=true after share' });
    result.timeline.shareSentMs = Date.now() - startedAtMs;

    let serverSawScreen = false;
    let screenStatsAt = null;
    const screenDeadline = Date.now() + 12000;
    while (Date.now() < screenDeadline) {
      const st = await readSfuStats(PORTS.stats).catch(() => null);
      const u = pickUser(st, 'QA-Sender');
      if (st && u && u.screen === true) { serverSawScreen = true; screenStatsAt = st; break; }
      await sleepMs(150);
    }
    check('SCREEN-001 SFU sees sender screen=true before watch', serverSawScreen, serverSawScreen ? 'QA-Sender screen=true' : 'timeout');
    if (!serverSawScreen) throw new Error('SFU never recorded QA-Sender screen=true after share');
    result.timeline.serverSawScreenMs = Date.now() - startedAtMs;

    const shareBeforeStats = screenStatsAt;
    viewer.send({ t: 'watch', id: senderId });
    result.timeline.watchSentMs = Date.now() - startedAtMs;

    // Wait for all four end-to-end signals; each is independent so record time.
    const encoderEv = await sender.waitFor(e => e.t === 'encoder', { timeoutMs: 25000, label: 'sender encoder event' });
    result.timeline.encoderMs = Date.now() - startedAtMs;
    const encoderInfo = { name: encoderEv.name, requested: encoderEv.requested, fallback: encoderEv.fallback, hardware: !!encoderEv.hardware, source: encoderEv.source, codec: encoderEv.codec, width: encoderEv.width, height: encoderEv.height, target: encoderEv.target };
    check('SCREEN-002 sender encoder event from simulate screen share', encoderInfo.source === 'screen' && ['vp8', 'h264'].includes(encoderInfo.codec) && encoderInfo.width >= 640 && encoderInfo.height >= 360,
      JSON.stringify(encoderInfo));
    check('SCREEN-003 quality "360" falls back to 1280x720@60 (honest actual)', encoderInfo.width === 1280 && encoderInfo.height === 720 && encoderInfo.target === 60,
      `width=${encoderInfo.width} height=${encoderInfo.height} target=${encoderInfo.target} (quality "360" is not a native mode; default 720p60)`);

    const soundControlsEv = await sender.waitFor(e => e.t === 'controls' && e.screen === true && e.sound === true, { timeoutMs: 20000, label: 'sender controls screen=true & sound=true (fake helper started)' });
    result.timeline.soundControlsMs = Date.now() - startedAtMs;
    check('SOUND-001 sender controls screen=true AND sound=true (fake helper active)', soundControlsEv.screen === true && soundControlsEv.sound === true, `screen=${soundControlsEv.screen} sound=${soundControlsEv.sound}`);

    const sentEv = await sender.waitFor(e => e.t === 'sent' && Number(e.fps) > 0, { timeoutMs: 25000, label: 'sender sent fps event' });
    result.timeline.sentMs = Date.now() - startedAtMs;
    check('SCREEN-004 sender sent fps reported', Number(sentEv.fps) >= 10 && sentEv.source === 'screen', `fps=${sentEv.fps} name=${sentEv.name} source=${sentEv.source} codec=${sentEv.codec}`);

    const gotSoundEv = await viewer.waitFor(e => e.t === 'gotAudio' && e.kind === 'sound' && Number(e.frames) === 30, { timeoutMs: 20000, label: 'viewer gotAudio sound frames=30' });
    result.timeline.gotSoundMs = Date.now() - startedAtMs;
    check('SOUND-002 viewer decoded + reported sound frames=30 (fake helper -> Opus -> SFU -> viewer)', gotSoundEv.kind === 'sound' && Number(gotSoundEv.frames) === 30, JSON.stringify({ frames: gotSoundEv.frames, kind: gotSoundEv.kind }));

    await viewer.waitFor(e => e.t === 'decoded' && Number(e.count) > 0, { timeoutMs: 25000, label: 'viewer decoded screen frames > 0' });
    result.timeline.decodedMs = Date.now() - startedAtMs;
    await viewer.waitFor(e => e.t === 'decoded' && Number(e.count) >= 5, { timeoutMs: 20000, label: 'viewer decoded screen count >= 5' });
    // FFmpeg writes `-progress` lines every 0.5 s; give it one more interval so
    // the evidence shows the decoded frame counter advancing instead of a
    // single progress sample.
    await sleepMs(1200);
    const decodedCounts = viewer.events.filter(e => e.t === 'decoded').map(e => Number(e.count));
    const decodedOk = decodedCounts.length >= 1 && decodedCounts[decodedCounts.length - 1] >= 5 && decodedCounts[decodedCounts.length - 1] >= decodedCounts[0];
    check('SCREEN-005 viewer decoded screen frames (headless ffmpeg null decode; >0 and >=5)', decodedOk, `decoded events=${decodedCounts.length} first=${decodedCounts[0]} last=${decodedCounts[decodedCounts.length - 1]}`);

    // --- SFU /stats: sound + screen sources grow, no drops/loss ------------
    await sleepMs(600);
    const s1 = await readSfuStats(PORTS.stats);
    await sleepMs(statsWindowMs);
    const s2 = await readSfuStats(PORTS.stats);
    const delta = sfuDelta(s1, s2);
    result.timeline.statsMs = Date.now() - startedAtMs;

    const senderU = pickUser(s2, 'QA-Sender');
    const viewerU = pickUser(s2, 'QA-Viewer');
    check('SFU-001 two users; sender screen+sound true, mic false; viewer clean', s2.users.length === 2 && !!senderU && !!viewerU && senderU.screen === true && senderU.sound === true && senderU.mic === false && viewerU.screen === false && viewerU.sound === false,
      JSON.stringify({ users: s2.users }));

    const screenSrc = pickSource(s2, 'QA-Sender', 'screen');
    const soundSrc = pickSource(s2, 'QA-Sender', 'sound');
    const micSrc = pickSource(s2, 'QA-Sender', 'mic');
    const soundOut = pickOutput(soundSrc, 'QA-Viewer');
    const screenOut = pickOutput(screenSrc, 'QA-Viewer');
    const s1SoundSrc = pickSource(s1, 'QA-Sender', 'sound');
    const s1ScreenSrc = pickSource(s1, 'QA-Sender', 'screen');
    const s1SoundOut = pickOutput(s1SoundSrc, 'QA-Viewer');
    const s1ScreenOut = pickOutput(s1ScreenSrc, 'QA-Viewer');
    check('SFU-002 sources are exactly screen+sound (no mic) with viewer outputs', !!screenSrc && !!soundSrc && !micSrc && s2.totals.sources === 2 && s2.totals.outputs === 2 && !!soundOut && !!screenOut,
      JSON.stringify({ sourceKeys: (s2.sources || []).map(s => `${s.ownerName}|${s.slot}`), outputs: s2.totals.outputs, soundWatchers: soundSrc?.watchers, screenWatchers: screenSrc?.watchers }));

    const dSound = deltaSource(delta, 'QA-Sender', 'sound');
    const dScreen = deltaSource(delta, 'QA-Sender', 'screen');
    const dSoundOut = pickOutput(dSound, 'QA-Viewer');
    const dScreenOut = pickOutput(dScreen, 'QA-Viewer');
    const soundOk = !!dSound && !!dSoundOut && dSound.packetsInDelta >= 80 && dSound.bytesInDelta > 0 && dSoundOut.packetsSentDelta >= 80 && dSoundOut.bytesSentDelta > 0;
    check('SFU-003 sound source packets/bytes grow end-to-end', soundOk,
      JSON.stringify({ windowMs: statsWindowMs, packetsInDelta: dSound?.packetsInDelta, bytesInDelta: dSound?.bytesInDelta, packetsSentDelta: dSoundOut?.packetsSentDelta, bytesSentDelta: dSoundOut?.bytesSentDelta }));
    const screenOk = !!dScreen && !!dScreenOut && dScreen.packetsInDelta >= 20 && dScreen.bytesInDelta > 0 && dScreenOut.packetsSentDelta >= 20 && dScreenOut.bytesSentDelta > 0;
    check('SFU-004 screen source packets/bytes grow end-to-end', screenOk,
      JSON.stringify({ windowMs: statsWindowMs, packetsInDelta: dScreen?.packetsInDelta, bytesInDelta: dScreen?.bytesInDelta, packetsSentDelta: dScreenOut?.packetsSentDelta, bytesSentDelta: dScreenOut?.bytesSentDelta }));

    const upLostSound = (soundSrc?.upstream?.packetsLost ?? 0) - (s1SoundSrc?.upstream?.packetsLost ?? 0);
    const upLostScreen = (screenSrc?.upstream?.packetsLost ?? 0) - (s1ScreenSrc?.upstream?.packetsLost ?? 0);
    const outLostSound = (soundOut?.totalLost ?? 0) - (s1SoundOut?.totalLost ?? 0);
    const outLostScreen = (screenOut?.totalLost ?? 0) - (s1ScreenOut?.totalLost ?? 0);
    const lostOk = upLostSound <= 5 && upLostScreen <= 5 && outLostSound <= 5 && outLostScreen <= 5
      && (soundOut?.fractionLost ?? 0) <= 0.02 && (screenOut?.fractionLost ?? 0) <= 0.02
      && delta.complete === true && (delta.queueDropsDelta ?? 0) === 0 && (delta.droppedDelta ?? 0) === 0 && (s2.totals.queueDrops ?? 0) === 0;
    check('SFU-005 no queue drops / dropped / significant loss in window', lostOk,
      JSON.stringify({ queueDropsDelta: delta.queueDropsDelta, droppedDelta: delta.droppedDelta, complete: delta.complete, upLostSound, upLostScreen, outLostSound, outLostScreen, soundFractionLost: soundOut?.fractionLost, screenFractionLost: screenOut?.fractionLost, soundJitterMs: soundOut?.jitterMs, screenJitterMs: screenOut?.jitterMs }));

    // --- client event sanity ------------------------------------------------
    const projS = summarizeNative(sender);
    const projV = summarizeNative(viewer);
    result.native = { sender: projS, viewer: projV };
    check('NATIVE-001 no unexpected notices/error notices on either native client', projS.notices.length === 0 && projV.notices.length === 0, JSON.stringify({ senderNotices: projS.notices, viewerNotices: projV.notices }));
    const badStates = [...new Set([...projS.connection, ...projV.connection])].filter(s => ['failed', 'disconnected', 'closed'].includes(s));
    check('NATIVE-002 connection stayed healthy (connecting->connected only)', badStates.length === 0 && projS.connection.includes('connected') && projV.connection.includes('connected'), JSON.stringify({ sender: projS.connection, viewer: projV.connection }));
    check('NATIVE-003 sender final controls screen+sound true', projS.controls.length > 0 && projS.controls[projS.controls.length - 1].screen === true && projS.controls[projS.controls.length - 1].sound === true,
      JSON.stringify(projS.controls.slice(-1)));
    check('NATIVE-004 viewer got sound frames=30 only (no mic in this run)', projV.gotAudio.some(g => g.kind === 'sound' && Number(g.frames) === 30) && projV.gotAudio.every(g => g.kind === 'sound'), JSON.stringify(projV.gotAudio));

    result.sfu = { beforeShare: shareBeforeStats, s1, s2, delta: { windowMs: statsWindowMs, sources: delta.sources, queueDropsDelta: delta.queueDropsDelta, droppedDelta: delta.droppedDelta, droppedAbsolute: delta.droppedAbsolute, complete: delta.complete } };

    // --- cleanup -----------------------------------------------------------
    for (const c of [sender, viewer]) {
      try { c.closeStdin(); } catch {}
    }
    const exitS = sender ? await sender.waitExit(4000) : null;
    const exitV = viewer ? await viewer.waitExit(4000) : null;
    if (sender && !exitS) await sender.stop();
    if (viewer && !exitV) await viewer.stop();
    const sfuStop = sfu ? await sfu.stop() : null;
    const afterPorts = await probePorts();
    result.ports.after = afterPorts.map(p => ({ name: p.name, port: p.port, protocol: p.protocol, free: p.free }));
    check('CLEANUP-001 client processes exited', (exitS !== null || !sender) && (exitV !== null || !viewer), `senderExit=${exitS?.code} viewerExit=${exitV?.code}`);
    check('CLEANUP-002 local SFU stopped', !sfu || sfu.exitInfo().code !== null || !sfu.running(), JSON.stringify(sfu?.exitInfo?.()));
    check('CLEANUP-003 ports free after stop', allPortsFree(afterPorts), JSON.stringify(result.ports.after));
    const pkgAfter = { soundCore: sha256File(path.join(sourcePackage, 'SoundCore.exe')), helper: sha256File(path.join(sourcePackage, 'LoopbackCapture.exe')) };
    check('CLEANUP-004 original clean package untouched (SoundCore+helper hashes)', pkgAfter.soundCore === originalPkgHashes.soundCore && pkgAfter.helper === originalPkgHashes.helper && pkgAfter.soundCore === FAKE_LOOPBACK.expectedSoundCoreSha256,
      `SoundCore=${pkgAfter.soundCore.slice(0, 12)}… helper=${pkgAfter.helper.slice(0, 12)}…`);
    result.cleanup = { clientExit: { sender: exitS, viewer: exitV }, sfuStop };
  } catch (e) {
    failures.push(scrub(e?.message || e, workRoot));
    console.error('RUN ERROR:', scrub(e?.stack || e?.message || e, workRoot));
  } finally {
    let resolvedPortsAfter = null;
    try {
      if (sender) { try { sender.closeStdin(); } catch {} await sender.waitExit(2500); if (sender.proc.exitCode === null) await sender.stop(); }
      if (viewer) { try { viewer.closeStdin(); } catch {} await viewer.waitExit(2500); if (viewer.proc.exitCode === null) await viewer.stop(); }
      if (sfu) { try { await sfu.stop(); } catch {} }
      // wait up to 8s for ports to free; record final state (read-only probes)
      const deadline = Date.now() + 8000;
      let st = null;
      do {
        st = (await probePorts().catch(() => null));
        if (st && allPortsFree(st)) break;
        await sleepMs(250);
      } while (Date.now() < deadline);
      resolvedPortsAfter = st;
      if (st) {
        result.ports.after = st.map(p => ({ name: p.name, port: p.port, protocol: p.protocol, free: p.free }));
        if (!result.cleanup) result.cleanup = {};
        result.cleanup.portsFreeAfterFinal = allPortsFree(st);
        result.cleanup.portsAfterFinal = result.ports.after;
      }
      if (!result.native?.sender) {
        // Preserve sanitized partial projections on first failure.
        result.native = { sender: sender ? summarizeNative(sender) : null, viewer: viewer ? summarizeNative(viewer) : null };
      }
      if (!result.cleanup) result.cleanup = {};
      result.cleanup.originalPackageHashesBefore = originalPkgHashes;
      if (!keepTemp) {
        await rm(workRoot, { recursive: true, force: true });
        try { await rm(runTmpParent, { recursive: false }); } catch {}
      }
      tempRemoved = !existsSync(workRoot) || keepTemp;
      result.cleanup.tempRemoved = tempRemoved;
      result.cleanup.keptTemp = keepTemp;
      if (!keepTemp) {
        try {
          const rest = await readdir(runTmpParent);
          if (rest.length === 0) await rm(runTmpParent, { recursive: true, force: true });
        } catch {}
      }
    } catch (ce) {
      failures.push(`cleanup: ${scrub(ce?.message || ce, workRoot)}`);
    }
  }

  const portsAfterFinal = result.cleanup?.portsFreeAfterFinal ?? (result.ports.after ? result.ports.after.every(p => p.free) : false);
  check('CLEANUP-005 temp package/workdir removed', tempRemoved === true, tempRemoved ? 'removed' : 'not removed');
  check('CLEANUP-006 ports free after cleanup (final)', portsAfterFinal === true, JSON.stringify(result.ports.after || []));
  check('CLEANUP-007 no first-failure early abort', failures.length === 0, failures.length ? failures.join(' | ') : 'no failures');

  result.assertions = assertions;
  result.failures = failures;
  result.ok = failures.length === 0 && assertions.every(a => a.ok);
  result.endedAt = nowIso();
  result.durationMs = Date.now() - startedAtMs;
  await mkdir(outDir, { recursive: true });
  await writeFile(resultPath, JSON.stringify(result, null, 2) + '\n', 'utf8');
  console.log(`RESULT ${JSON.stringify({ ok: result.ok, durationMs: result.durationMs, assertions: assertions.filter(a => a.ok).length, total: assertions.length, failures: failures.length, result: 'tests/browser/results/final/native-screen-sound/native-screen-sound-result.json' })}`);
  process.exit(result.ok ? 0 : 1);
}

main().catch(e => {
  console.error('FATAL', sanitizeCompact(String(e?.stack || e?.message || e), 1200));
  process.exit(1);
});
