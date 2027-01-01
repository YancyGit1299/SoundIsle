// Phase 4 web<->native interop support library (test-only, standalone).
//
// This module is intentionally self-contained and does NOT import or modify
// five-client-harness.mjs (owned by the Phase 3 agents). It reuses only the
// Phase 1 CDP helper (scripts/browser/lib/cdp.mjs) and the unified result
// helpers (scripts/automation/lib/result.mjs).
//
// Topology implemented by the driver using this library:
//   one throwaway local `SoundIsle ... --club` SFU (UDP 17838 + TLS/TCP 17839,
//   temporary STATE_DIRECTORY/team.json, optional loopback-only /stats on 18081)
//   + loopback HTTP/WS front door on 18080 serving the candidate site/ files
//   + 1..2 isolated headless Chrome clients with deterministic fake WAV capture
//   + 1 real `SoundCore.exe --simulate` client using the same temporary team
//   file. No production access, no real devices, synthetic audio only.
//
// Everything returned by the projection helpers is privacy-safe: no raw peer /
// user / track / route ids, no tokens, no IP literals, no local paths. Raw
// process output stays in memory/temp only and is never committed.
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { connect as tlsConnect } from 'node:tls';
import { connect as netConnect } from 'node:net';
import { createSocket } from 'node:dgram';
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { copyFile, mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { freemem, totalmem, tmpdir } from 'node:os';
import path from 'node:path';
import { sanitizeErrorText } from '../../automation/lib/result.mjs';

// Fixed local-test ports (verified from the existing local scripts/source):
//   * `--club` SFU: UDP 17838 (RTP mux) + TCP 17839 (TLS WebSocket).
//   * web E2E front door: TCP 18080.
//   * this driver adds an opt-in loopback-only /stats listener on TCP 18081.
//   * 17836/17837 belong to the normal (non-club) desktop/LAN mode and are NOT
//     bound by `--club`; we still probe them in preflight to detect collisions.
export const PORTS = Object.freeze({
  normalHttp: 17836,
  normalWs: 17837,
  sfuUdp: 17838,
  sfuTcp: 17839,
  http: 18080,
  stats: 18081,
});

export const PORT_PROBES = Object.freeze([
  { name: 'normal-http-17836', port: PORTS.normalHttp, protocol: 'tcp', boundByDriver: false },
  { name: 'normal-ws-17837', port: PORTS.normalWs, protocol: 'tcp', boundByDriver: false },
  { name: 'sfu-udp-17838', port: PORTS.sfuUdp, protocol: 'udp', boundByDriver: true },
  { name: 'sfu-tcp-17839', port: PORTS.sfuTcp, protocol: 'tcp', boundByDriver: true },
  { name: 'front-door-18080', port: PORTS.http, protocol: 'tcp', boundByDriver: true },
  { name: 'sfu-stats-18081', port: PORTS.stats, protocol: 'tcp', boundByDriver: true },
]);

export const TOPOLOGY = Object.freeze({
  channel: 0,
  nativeName: 'QA-Native',
  webSpecs: [
    { id: 'W1', name: 'QA-Web1', role: 'web-talker', freq: 220, amp: 0.30, seed: 1, wavSeconds: 300 },
    { id: 'W2', name: 'QA-Web2', role: 'web-talker', freq: 330, amp: 0.22, seed: 2, wavSeconds: 300 },
  ],
});

// Thresholds are written into result.criteria.thresholds + provenance; they are
// not hidden in code only. Values are deliberately conservative for a loopback
// run and are justified in docs/automation/PHASE4-WEB-NATIVE-INTEROP-20270101.md.
export const THRESHOLDS = Object.freeze({
  // Phase 2 final runs used free RAM >= 900MB / CPU <= 92% on this shared host.
  host: { minFreeMemMB: 900, maxCpuLoadPct: 92 },
  startup: { sfuReadyMs: 20000, chromeReadyMs: 30000, nativeReadyMs: 15000, statsReadyMs: 12000 },
  join: { webMicLiveMs: 30000, nativeConnectMs: 25000, nativeGotAudioMs: 20000, webNativeRouteMs: 25000 },
  signal: {
    samples: 10, windowMs: 150,
    nativeMinMeanRms: 0.02, nativeMinPeak: 0.02,
    // The native --simulate 500Hz/2400 tone is heavily DTX-attenuated by the
    // bundled libopus (voice DTX=1, 32kbps): 63/100 frames become 1-byte DTX
    // and decoded RMS averages ~0.015 (range 0.002-0.052). The native-tone
    // route therefore uses a calibrated non-silent envelope, while loud web
    // fake-WAV routes keep the Phase 2 >=0.02 RMS threshold.
    nativeToneMinMeanRms: 0.004, nativeToneMinMaxRms: 0.008, nativeToneMinPeak: 0.01,
    mutedMaxMeanRms: 0.005, mutedMaxPeak: 0.01,
  },
  steady: {
    settleMs: 1200, windowMs: 2000,
    minRoutePacketsReceivedDelta: 30, minRouteBytesReceivedDelta: 1000, minNativeToneBytesReceivedDelta: 100,
    minWebOutboundPacketsDelta: 30, minSfuSourcePacketsDelta: 30, minSfuOutputPacketsDelta: 30,
    maxRoutePacketsLost: 0, maxRouteJitterMs: 200, maxRouteJitterBufferAvgMs: 1000,
    maxSfuUpstreamPacketsLost: 5, maxSfuOutputFractionLost: 0.02, maxSfuOutputTotalLost: 5,
    maxSfuJitterMs: 100,
    maxDroppedGrowth: 0, maxQueueDropsGrowth: 0, maxAbsoluteDropped: 2,
  },
  mute: {
    settleMs: 1000, windowMs: 2200,
    maxNativeRoutePacketsDelta: 3, maxNativeRouteBytesDelta: 600,
    maxSfuNativePacketsDelta: 3, minWebSourcePacketsDelta: 30,
    // After native mic OFF, RTP/SFU counters freeze at delta 0. The web route
    // stays active and its last buffered/DTX tail can produce one residual
    // analyser window, so mute is judged by mean RMS, silent-window count and
    // speakingSamples=0 (not a single tail peak). Observed at 800ms settle in
    // run 3: mean 0.0038, 8-9/10 silent windows, speaking=0, one tail peak
    // 0.023-0.031. Settle is 1000ms; require >=8/10 silent windows.
    maxMutedRmsMean: 0.005, minSilentWindows: 8,
    maxDroppedGrowth: 0,
  },
  resume: {
    settleMs: 900, windowMs: 1800, minPacketsDelta: 15, minRmsMean: 0.004, minMaxRms: 0.008, minPeak: 0.01,
  },
  native: { expectedGotAudioFrames: 30, maxUnexpectedNotices: 0 },
  codec: { opusClockRate: 48000, webMicTargetBitrateBps: 32000 },
  run: { budgetMs: 200000 },
});

export class InteropError extends Error {
  constructor(kind, message, detail = null) {
    super(message);
    this.name = 'InteropError';
    this.kind = kind; // INFRA | FIXTURE | PRODUCT | CLEANUP
    this.detail = detail;
  }
}

export const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
export const nowIso = (d = new Date()) => (d instanceof Date ? d : new Date(d)).toISOString();
export const sha256 = data => createHash('sha256').update(data).digest('hex');
export const r = (v, digits = 3) => (typeof v === 'number' && Number.isFinite(v) ? Number(v.toFixed(digits)) : (v ?? null));

export async function fileInfo(filePath) {
  const st = await stat(filePath);
  const body = readFileSync(filePath);
  return { name: path.basename(filePath), bytes: st.size, sha256: sha256(body) };
}

export function hostSnapshot() {
  let free = 0, total = 0;
  try { free = freemem(); total = totalmem(); } catch {}
  let cpuLoadPct = null;
  if (process.platform === 'win32') {
    try {
      const res = spawnSync('powershell', ['-NoProfile', '-Command', "$l=(Get-CimInstance Win32_Processor | Measure-Object -Property LoadPercentage -Average).Average; if($l -ne $null){[math]::Round($l)}else{0}"], { encoding: 'utf8', timeout: 8000, windowsHide: true });
      const n = parseInt(String(res.stdout || '').trim(), 10);
      if (Number.isFinite(n)) cpuLoadPct = n;
    } catch {}
  }
  return {
    capturedAt: nowIso(),
    freeMemMB: Math.round(free / 1048576),
    totalMemMB: Math.round(total / 1048576),
    freeMemPct: total > 0 ? Number(((free / total) * 100).toFixed(1)) : null,
    cpuLoadPct,
  };
}

export function tcpOpen(port, timeoutMs = 700) {
  return new Promise(resolve => {
    const sock = netConnect({ host: '127.0.0.1', port });
    let done = false;
    const finish = v => { if (done) return; done = true; try { sock.destroy(); } catch {} resolve(v); };
    sock.once('connect', () => finish(true));
    sock.once('error', () => finish(false));
    sock.setTimeout(timeoutMs, () => finish(false));
  });
}

export function udpFree(port, timeoutMs = 900) {
  return new Promise(resolve => {
    const sock = createSocket('udp4');
    let done = false;
    const finish = v => { if (done) return; done = true; try { sock.close(); } catch {} resolve(v); };
    sock.once('error', () => finish(false));
    sock.bind({ port, address: '127.0.0.1', exclusive: true }, () => finish(true));
    setTimeout(() => finish(false), timeoutMs);
  });
}

// TLS handshake probe used only for SFU readiness; it completes a real TLS
// handshake and closes before sending HTTP, avoiding spurious TLS-EOF logs.
export function tlsProbe(port, timeoutMs = 1200) {
  return new Promise(resolve => {
    let done = false;
    const finish = v => { if (done) return; done = true; try { sock.destroy(); } catch {} resolve(v); };
    const sock = tlsConnect({ host: '127.0.0.1', port, rejectUnauthorized: false, timeout: timeoutMs }, () => finish(true));
    sock.once('error', () => finish(false));
    sock.once('timeout', () => finish(false));
  });
}

export async function probePorts() {
  const out = [];
  for (const p of PORT_PROBES) {
    const free = p.protocol === 'udp' ? await udpFree(p.port) : !(await tcpOpen(p.port));
    out.push({ ...p, free });
  }
  return out;
}

export function allPortsFree(probes) {
  return probes.every(p => p.free);
}

export async function waitProcExit(proc, timeoutMs = 6000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (proc.exitCode !== null || proc.signalCode) return { code: proc.exitCode, signal: proc.signalCode ?? null, exited: true };
    await sleep(50);
  }
  return { code: proc.exitCode, signal: proc.signalCode ?? null, exited: false };
}

// Kill only a process tree this driver spawned (never a user process).
export async function stopProcessTree(proc, { timeoutMs = 6000 } = {}) {
  if (!proc) return { exited: true, forced: false, code: null, signal: null };
  if (proc.exitCode !== null || proc.signalCode) return { exited: true, forced: false, code: proc.exitCode, signal: proc.signalCode ?? null };
  let forced = false;
  if (process.platform === 'win32') {
    try {
      spawnSync('taskkill', ['/PID', String(proc.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true, timeout: 8000 });
      forced = true;
    } catch {}
  }
  if (!forced) {
    try { proc.kill(); } catch {}
  }
  const res = await waitProcExit(proc, timeoutMs);
  return { ...res, forced };
}

// Deterministic fake microphone WAV for a web talker. 16-bit PCM mono 48 kHz,
// 50 ms fades at both file boundaries, harmonic stack (same stimulus family as
// the Phase 2 fake WAV) so synthetic speech energy is sustained.
export function buildTalkerWav({ freq = 220, amp = 0.2, seconds = 300, seed = 1 } = {}) {
  const sr = 48000;
  const n = Math.round(sr * seconds);
  const buf = Buffer.alloc(44 + n * 2);
  buf.write('RIFF', 0, 'ascii');
  buf.writeUInt32LE(36 + n * 2, 4);
  buf.write('WAVE', 8, 'ascii');
  buf.write('fmt ', 12, 'ascii');
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(sr, 24);
  buf.writeUInt32LE(sr * 2, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36, 'ascii');
  buf.writeUInt32LE(n * 2, 40);
  let state = (seed || 1) >>> 0;
  const rnd = () => { state ^= state << 13; state >>>= 0; state ^= state >>> 17; state ^= state << 5; state >>>= 0; return state / 0xffffffff; };
  void rnd; // keep the PRNG seeded/deterministic; waveform itself is closed-form
  for (let i = 0; i < n; i++) {
    const t = i / sr;
    let v = amp * (0.70 * Math.sin(2 * Math.PI * freq * t) + 0.22 * Math.sin(2 * Math.PI * freq * 2 * t) + 0.08 * Math.sin(2 * Math.PI * freq * 3 * t));
    v *= Math.min(1, i / (sr * 0.05), (n - i) / (sr * 0.05));
    v = Math.max(-1, Math.min(1, v));
    buf.writeInt16LE(Math.round(v * 32767), 44 + i * 2);
  }
  return buf;
}

// ---------------------------------------------------------------------------
// Local throwaway SFU (--club) on loopback; never touches production.
// ---------------------------------------------------------------------------
export async function startLocalSfu({ serverPath, stateDir, logDir, statsPort = PORTS.stats, ports = PORTS }) {
  if (!existsSync(serverPath)) throw new InteropError('FIXTURE', 'local SFU binary not found');
  await mkdir(stateDir, { recursive: true });
  await mkdir(logDir, { recursive: true });
  const env = {
    ...process.env,
    VOICE_IP: '127.0.0.1',
    STATE_DIRECTORY: stateDir,
    VOICE_STATS_ADDR: `127.0.0.1:${statsPort}`,
  };
  // Never inherit production/extra server configuration from the caller env.
  for (const k of ['VOICE_ORIGIN', 'VOICE_TLS', 'VOICE_PIN', 'VOICE_PORT']) delete env[k];
  const proc = spawn(serverPath, ['--club'], { cwd: stateDir, env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  const stderrLines = [];
  const stdoutLines = [];
  let stderrBytes = 0;
  let stdoutBytes = 0;
  let errBuf = '', outBuf = '';
  const pushLines = (chunk, lines, side, logName) => {
    if (side === 'err') stderrBytes += chunk.length; else stdoutBytes += chunk.length;
    let buf = (side === 'err' ? errBuf : outBuf) + chunk.toString('utf8');
    const parts = buf.split(/\r?\n/);
    buf = parts.pop() ?? '';
    if (side === 'err') errBuf = buf; else outBuf = buf;
    for (const line of parts) {
      if (!line) continue;
      lines.push(line);
      if (lines.length > 2000) lines.shift();
      try { appendLogSync(logDir, logName, line); } catch {}
    }
  };
  proc.stderr.on('data', d => pushLines(d, stderrLines, 'err', 'sfu-stderr.log'));
  proc.stdout.on('data', d => pushLines(d, stdoutLines, 'out', 'sfu-stdout.log'));
  const spawnAt = Date.now();

  let teamBytes = null, team = null;
  const teamDeadline = Date.now() + THRESHOLDS.startup.sfuReadyMs;
  while (Date.now() < teamDeadline) {
    try {
      teamBytes = await readFile(path.join(stateDir, 'team.json'));
      team = JSON.parse(teamBytes.toString('utf8'));
      if (team && team.Access && team.Cert) break;
      team = null;
    } catch {}
    if (proc.exitCode !== null) break;
    await sleep(80);
  }
  if (!team || !team.Access || !team.Cert || !teamBytes) {
    await stopProcessTree(proc);
    throw new InteropError('INFRA', `local SFU did not produce a usable temporary team.json (exit ${proc.exitCode})`);
  }
  const host = String(team.Host || '');
  const hostParts = host.split(':');
  const teamHostLoopback = hostParts[0] === '127.0.0.1' && String(hostParts[1]) === String(ports.sfuTcp);
  if (!teamHostLoopback) {
    await stopProcessTree(proc);
    throw new InteropError('INFRA', 'local SFU team.json did not advertise the expected loopback host/port');
  }
  let tlsReady = false;
  const readyDeadline = Date.now() + THRESHOLDS.startup.sfuReadyMs;
  while (Date.now() < readyDeadline) {
    if (await tlsProbe(ports.sfuTcp)) { tlsReady = true; break; }
    if (proc.exitCode !== null) break;
    await sleep(80);
  }
  if (!tlsReady) {
    await stopProcessTree(proc);
    throw new InteropError('INFRA', 'local SFU TLS listener did not become ready');
  }
  let statsReady = false;
  const statsDeadline = Date.now() + THRESHOLDS.startup.statsReadyMs;
  while (Date.now() < statsDeadline) {
    try {
      const res = await fetch(`http://127.0.0.1:${statsPort}/stats`, { signal: AbortSignal.timeout(1500) });
      if (res.ok) { statsReady = true; break; }
    } catch {}
    if (proc.exitCode !== null) break;
    await sleep(100);
  }
  if (!statsReady) {
    await stopProcessTree(proc);
    throw new InteropError('INFRA', 'local SFU loopback /stats endpoint did not become ready');
  }
  const teamMeta = {
    temporaryTeamConfig: true,
    hostLoopback: true,
    hostPort: Number(hostParts[1]),
    accessPresent: true,
    accessLength: String(team.Access).length,
    certPresent: true,
    certLength: typeof team.Cert === 'string' ? team.Cert.length : JSON.stringify(team.Cert || '').length,
  };
  return {
    proc, pid: proc.pid, spawnAt, readyAt: Date.now(), statsReadyAt: Date.now(),
    team, teamBytes, teamMeta,
    stderrLines, stdoutLines,
    stderrBytes: () => stderrBytes, stdoutBytes: () => stdoutBytes,
    running: () => proc.exitCode === null && !proc.signalCode,
    exitInfo: () => ({ code: proc.exitCode, signal: proc.signalCode ?? null }),
    stop: async () => {
      const res = await stopProcessTree(proc);
      try { await writeFile(path.join(logDir, 'sfu-stderr.log'), stderrLines.join('\n') + '\n', 'utf8'); } catch {}
      try { await writeFile(path.join(logDir, 'sfu-stdout.log'), stdoutLines.join('\n') + '\n', 'utf8'); } catch {}
      return res;
    },
  };
}

export function appendLogSync(dir, name, line) {
  try {
    mkdirSync(dir, { recursive: true });
    // Raw diagnostic logs live only in the temporary run directory.
    writeFileSync(path.join(dir, name), line + '\n', { encoding: 'utf8', flag: 'a' });
  } catch {}
}

// ---------------------------------------------------------------------------
// Loopback HTTP/WS front door: static site/ files + authenticated WS proxy to
// the local TLS SFU. Mirrors the Phase 2 harness pattern (test-only).
// ---------------------------------------------------------------------------
const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml', '.json': 'application/json', '.png': 'image/png', '.ico': 'image/x-icon',
  '.woff2': 'font/woff2', '.map': 'application/json',
};

export async function startFrontDoor({ webDir, httpPort = PORTS.http, sfuTcpPort = PORTS.sfuTcp, teamAccess }) {
  if (!teamAccess) throw new InteropError('INFRA', 'front door requires the temporary local team credential');
  const requests = [];
  const upgrades = [];
  const errors = [];
  const clientErrors = [];
  const sockets = new Set();
  const localHosts = new Set([`127.0.0.1:${httpPort}`, `localhost:${httpPort}`]);
  const server = createServer((req, res) => {
    try {
      const hostHeader = req.headers.host || '';
      const localHost = localHosts.has(hostHeader);
      const u = new URL(req.url || '/', `http://127.0.0.1:${httpPort}`);
      const pathname = u.pathname;
      const rec = { method: req.method || '', path: pathname, localHost, status: 0 };
      requests.push(rec);
      if (req.method !== 'GET' && req.method !== 'HEAD') { rec.status = 405; res.writeHead(405); res.end(); return; }
      if (!localHost) { rec.status = 403; res.writeHead(403); res.end('forbidden'); return; }
      let name = pathname === '/' ? 'index.html' : decodeURIComponent(pathname).replace(/^\/+/, '');
      if (name.includes('..') || name.includes('\\') || name.includes('\0') || name.includes('/')) { rec.status = 404; res.writeHead(404); res.end('not found'); return; }
      const file = path.join(webDir, name);
      if (!existsSync(file)) { rec.status = 404; res.writeHead(404); res.end('not found'); return; }
      const body = readFileSync(file);
      rec.status = 200;
      res.writeHead(200, { 'Content-Type': MIME[path.extname(name)] || 'application/octet-stream', 'Cache-Control': 'no-store', 'Content-Length': body.length });
      res.end(req.method === 'HEAD' ? undefined : body);
    } catch (e) {
      errors.push({ where: 'http', code: e?.code || 'ERR', message: sanitizeErrorText(e?.message || e).slice(0, 300), at: Date.now() });
      try { res.writeHead(500); res.end('error'); } catch {}
    }
  });
  server.on('connection', s => { sockets.add(s); s.on('close', () => sockets.delete(s)); });
  server.on('upgrade', (req, socket, head) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
    try {
      const hostHeader = req.headers.host || '';
      const localHost = localHosts.has(hostHeader);
      const pathname = new URL(req.url || '/', `http://127.0.0.1:${httpPort}`).pathname;
      upgrades.push({ path: pathname, localHost, at: Date.now() });
      const key = req.headers['sec-websocket-key'];
      if (!localHost || pathname !== '/ws' || !key) { socket.destroy(); return; }
      socket.pause();
      const upstream = tlsConnect({ host: '127.0.0.1', port: sfuTcpPort, rejectUnauthorized: false });
      upstream.setNoDelay(true);
      upstream.once('secureConnect', () => {
        try {
          const request = [
            'GET /ws HTTP/1.1',
            `Host: 127.0.0.1:${sfuTcpPort}`,
            'Upgrade: websocket',
            'Connection: Upgrade',
            `Sec-WebSocket-Key: ${key}`,
            'Sec-WebSocket-Version: 13',
            `Origin: https://127.0.0.1:${sfuTcpPort}`,
            `Authorization: Bearer ${teamAccess}`,
            '', '',
          ].join('\r\n');
          upstream.write(request);
          if (head && head.length) upstream.write(head);
          upstream.pipe(socket);
          socket.pipe(upstream);
          socket.resume();
        } catch (e) {
          errors.push({ where: 'upgrade-write', code: e?.code || 'ERR', message: sanitizeErrorText(e?.message || e).slice(0, 300), at: Date.now() });
          try { socket.destroy(); } catch {}
        }
      });
      upstream.on('error', e => {
        errors.push({ where: 'upstream', code: e?.code || 'ERR', message: sanitizeErrorText(e?.message || e).slice(0, 300), at: Date.now() });
        try { socket.destroy(); } catch {}
      });
      socket.on('error', e => {
        clientErrors.push({ where: 'client', code: e?.code || 'ERR', at: Date.now() });
        try { upstream.destroy(); } catch {}
      });
      socket.on('close', () => { try { upstream.destroy(); } catch {} });
      upstream.on('close', () => { try { socket.destroy(); } catch {} });
    } catch (e) {
      errors.push({ where: 'upgrade', code: e?.code || 'ERR', message: sanitizeErrorText(e?.message || e).slice(0, 300), at: Date.now() });
      try { socket.destroy(); } catch {}
    }
  });
  await new Promise((resolve, reject) => {
    server.once('error', e => reject(new InteropError('INFRA', `front door listen failed: ${sanitizeErrorText(e?.message || e)}`)));
    server.listen(httpPort, '127.0.0.1', resolve);
  });
  return {
    server, port: httpPort, requests, upgrades, errors, clientErrors,
    close: async () => {
      for (const s of [...sockets]) { try { s.destroy(); } catch {} }
      sockets.clear();
      await new Promise(resolve => { try { server.close(() => resolve()); } catch { resolve(); } setTimeout(resolve, 1500); });
    },
  };
}

// ---------------------------------------------------------------------------
// Real native SoundCore.exe --simulate against the temporary local team file.
// ---------------------------------------------------------------------------
export async function createNativeClient({ packageDir, rootDir, name, teamBytes }) {
  for (const f of ['SoundCore.exe', 'libopus.dll', 'LoopbackCapture.exe']) {
    if (!existsSync(path.join(packageDir, f))) throw new InteropError('FIXTURE', `native package missing ${f}`);
  }
  const clientDir = path.join(rootDir, `native-${name}`);
  await mkdir(clientDir, { recursive: true });
  for (const f of ['SoundCore.exe', 'libopus.dll', 'LoopbackCapture.exe']) {
    await copyFile(path.join(packageDir, f), path.join(clientDir, f));
  }
  await writeFile(path.join(clientDir, 'SoundIsle.team'), teamBytes);
  await mkdir(path.join(clientDir, 'localappdata'), { recursive: true });
  const env = { ...process.env, LOCALAPPDATA: path.join(clientDir, 'localappdata') };
  const proc = spawn(path.join(clientDir, 'SoundCore.exe'), ['--simulate'], { cwd: clientDir, env, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
  const events = [];
  let outBuf = '', inBuf = '', errText = '', stderrBytes = 0, nonJsonLines = 0;
  let exitInfo = null;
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
  proc.stderr.on('data', d => {
    const s = d.toString('utf8');
    stderrBytes += s.length;
    if (errText.length < 60000) errText += s;
  });
  proc.on('error', e => { errText += `\n[spawn error] ${e?.message || e}`; });
  proc.on('exit', (code, signal) => {
    exitInfo = { code, signal: signal ?? null, at: Date.now() };
    while (exitWaiters.length) exitWaiters.shift()(exitInfo);
  });
  const client = {
    name, proc, pid: proc.pid, events, clientDir,
    get stderrText() { return errText; },
    get stderrBytes() { return stderrBytes; },
    get nonJsonLines() { return nonJsonLines; },
    get exitInfo() { return exitInfo; },
    send(obj) {
      if (proc.exitCode !== null) throw new InteropError('INFRA', `native client already exited when sending ${obj?.t}`);
      try { proc.stdin.write(JSON.stringify(obj) + '\n'); } catch (e) { throw new InteropError('INFRA', `native stdin write failed: ${sanitizeErrorText(e?.message || e)}`); }
    },
    closeStdin() { try { proc.stdin.end(); } catch {} },
    count(pred) { return events.filter(pred).length; },
    async waitFor(pred, { timeoutMs = 15000, label = 'native event', count = 1, since = 0 } = {}) {
      const deadline = Date.now() + timeoutMs;
      while (Date.now() < deadline) {
        if (events.slice(Math.max(0, since)).filter(pred).length >= count) return true;
        if (proc.exitCode !== null) break;
        await sleep(40);
      }
      throw new InteropError('PRODUCT', `timed out waiting for ${label}${proc.exitCode !== null ? ` (native exited code ${proc.exitCode})` : ''}`);
    },
    async waitExit(timeoutMs = 8000) {
      if (exitInfo) return exitInfo;
      return await new Promise(resolve => {
        const timer = setTimeout(() => resolve(null), timeoutMs);
        exitWaiters.push(info => { clearTimeout(timer); resolve(info); });
      });
    },
    async stop() { return stopProcessTree(proc); },
  };
  return client;
}

// ---------------------------------------------------------------------------
// Privacy-safe projections.
// ---------------------------------------------------------------------------
const ERROR_NOTICE_RE = /失败|错误|异常|缺少|中断|无法|回退|超时|拒绝|error|fail|invalid/i;

export function projectNativeEvents(events) {
  const timeline = [];
  const byType = {};
  const notices = [];
  const errorNotices = [];
  const gotAudio = [];
  const connectionStatuses = [];
  const controls = [];
  const states = [];
  const peerNames = new Set();
  const transport = [];
  let helloCount = 0, joinedCount = 0, offlineCount = 0, leftCount = 0, levelEvents = 0, unknownEvents = 0, peerEvents = 0, squadsEvents = 0;
  for (const e of events) {
    const t = String(e?.t ?? '');
    byType[t] = (byType[t] || 0) + 1;
    if (t === 'level') { levelEvents++; continue; }
    if (t === 'capabilities') timeline.push({ at: 'event', type: 'capabilities', systemSound: !!e.systemSound });
    else if (t === 'devices') timeline.push({ at: 'event', type: 'devices', inputCount: (e.inputs || e.inputKeys || []).length, outputCount: (e.outputs || e.outputKeys || []).length });
    else if (t === 'servers') timeline.push({ at: 'event', type: 'servers', itemCount: Array.isArray(e.items) ? e.items.length : 0, currentNonEmpty: typeof e.current === 'string' && !!e.current, warningPresent: !!e.warning });
    else if (t === 'hello') { helloCount++; timeline.push({ at: 'event', type: 'hello', h264: !!e.h264 }); }
    else if (t === 'joined') {
      joinedCount++;
      const memberNames = Array.isArray(e.members) ? e.members.map(m => m?.name).filter(Boolean) : [];
      timeline.push({ at: 'event', type: 'joined', owner: !!e.owner, memberNames, squadNames: Array.isArray(e.names) ? e.names : null });
    } else if (t === 'transport') {
      const item = { codec: e.codec || null, ch: e.ch ?? null };
      transport.push(item);
      timeline.push({ at: 'event', type: 'transport', ...item });
    } else if (t === 'connection') {
      const status = String(e.status || '');
      connectionStatuses.push(status);
      timeline.push({ at: 'event', type: 'connection', status });
    } else if (t === 'controls') {
      const item = { mic: !!e.mic, active: !!e.active, micReady: !!e.micReady, micWaiting: !!e.micWaiting, screen: !!e.screen, sound: !!e.sound, deaf: !!e.deaf };
      controls.push(item);
      timeline.push({ at: 'event', type: 'controls', ...item });
    } else if (t === 'state') {
      if (e.info && typeof e.info === 'object') {
        const item = { peerName: e.info.name || null, ch: e.info.ch ?? null, mic: !!e.info.mic, screen: !!e.info.screen, sound: !!e.info.sound, deaf: !!e.info.deaf };
        states.push({ source: 'peer', ...item });
        timeline.push({ at: 'event', type: 'peer-state', ...item });
      } else {
        const item = { mic: !!e.mic, screen: !!e.screen, sound: !!e.sound, deaf: !!e.deaf };
        states.push({ source: 'native', ...item });
        timeline.push({ at: 'event', type: 'native-state', ...item });
      }
    } else if (t === 'peer') {
      peerEvents++;
      const info = e.info || {};
      if (info.name) peerNames.add(String(info.name));
      timeline.push({ at: 'event', type: 'peer', peerName: info.name || null, ch: info.ch ?? null, mic: !!info.mic, screen: !!info.screen, sound: !!info.sound });
    } else if (t === 'gotAudio') {
      const item = { frames: e.frames ?? null, kind: e.kind ?? null };
      gotAudio.push(item);
      timeline.push({ at: 'event', type: 'gotAudio', ...item });
    } else if (t === 'notice') {
      const msg = sanitizeErrorText(String(e.msg || '')).slice(0, 240);
      notices.push(msg);
      if (ERROR_NOTICE_RE.test(msg)) errorNotices.push(msg);
      timeline.push({ at: 'event', type: 'notice', msg });
    } else if (t === 'offline') { offlineCount++; timeline.push({ at: 'event', type: 'offline' }); }
    else if (t === 'left') { leftCount++; timeline.push({ at: 'event', type: 'left' }); }
    else if (t === 'squads') { squadsEvents++; timeline.push({ at: 'event', type: 'squads' }); }
    else { unknownEvents++; timeline.push({ at: 'event', type: 'other', eventType: t }); }
  }
  const micGot = gotAudio.filter(g => g.kind === 'mic');
  return {
    timeline,
    summary: {
      totalEvents: events.length, byType, levelEvents, unknownEvents, peerEvents, squadsEvents,
      helloCount, joinedCount, offlineCount, leftCount,
      gotAudio, gotAudioMicCount: micGot.length, gotAudioOtherCount: gotAudio.length - micGot.length,
      gotAudioFrames: micGot.map(g => g.frames),
      notices, errorNotices, noticeCount: notices.length, errorNoticeCount: errorNotices.length,
      connectionStatuses, controls, states, transport,
      peerNames: [...peerNames].sort(),
    },
  };
}

export function projectSfuStats(raw) {
  const users = (Array.isArray(raw?.users) ? raw.users : []).map(u => ({
    name: u?.name || null, ch: u?.ch ?? null, mic: !!u?.mic, screen: !!u?.screen, sound: !!u?.sound, deaf: !!u?.deaf,
  }));
  const sources = (Array.isArray(raw?.sources) ? raw.sources : []).map(s => ({
    ownerName: s?.ownerName || null, slot: s?.slot || null, watchers: s?.watchers ?? null, ageSeconds: s?.ageSeconds ?? null,
    packetsIn: s?.packetsIn ?? null, bytesIn: s?.bytesIn ?? null,
    upstream: s?.upstream ? {
      rttMs: s.upstream.rttMs ?? null, packetsReceived: s.upstream.packetsReceived ?? null, packetsLost: s.upstream.packetsLost ?? null,
      bytesReceived: s.upstream.bytesReceived ?? null, jitterMs: r(s.upstream.jitterMs, 3), nackCount: s.upstream.nackCount ?? null,
      pliCount: s.upstream.pliCount ?? null, firCount: s.upstream.firCount ?? null,
    } : null,
    outputs: (Array.isArray(s?.outputs) ? s.outputs : []).map(o => ({
      viewerName: o?.viewerName || null, queue: o?.queue ?? null, queueCapacity: o?.queueCapacity ?? null,
      dropped: o?.dropped ?? null, packetsSent: o?.packetsSent ?? null, bytesSent: o?.bytesSent ?? null,
      nackPackets: o?.nackPackets ?? null, nackRequests: o?.nackRequests ?? null, pliRequests: o?.pliRequests ?? null,
      firRequests: o?.firRequests ?? null, rrReports: o?.rrReports ?? null,
      fractionLost: o?.fractionLost ?? null, totalLost: o?.totalLost ?? null,
      jitterMs: r(o?.jitterMs, 3), viewerRttMs: o?.viewerRttMs ?? null,
    })),
  }));
  const totals = raw?.totals || {};
  return {
    capturedAt: Date.now(),
    uptimeSeconds: raw?.uptimeSeconds ?? null,
    goroutines: raw?.goroutines ?? null,
    userCount: raw?.userCount ?? users.length,
    users,
    sources,
    totals: {
      sources: totals.sources ?? sources.length,
      outputs: totals.outputs ?? sources.reduce((n, s) => n + s.outputs.length, 0),
      queueDrops: totals.queueDrops ?? 0,
    },
  };
}

export async function readSfuStats(statsPort = PORTS.stats) {
  const res = await fetch(`http://127.0.0.1:${statsPort}/stats`, { signal: AbortSignal.timeout(4000) });
  if (!res.ok) throw new Error(`stats HTTP ${res.status}`);
  return projectSfuStats(await res.json());
}

export function sfuDelta(prev, next) {
  const srcKey = s => `${s.ownerName}|${s.slot}`;
  const outKey = (owner, slot, viewer) => `${owner}|${slot}|${viewer}`;
  const prevSources = new Map((prev?.sources || []).map(s => [srcKey(s), s]));
  const nextSources = new Map((next?.sources || []).map(s => [srcKey(s), s]));
  const prevOutputs = new Map();
  for (const s of prev?.sources || []) for (const o of s.outputs || []) prevOutputs.set(outKey(s.ownerName, s.slot, o.viewerName), o);
  const nextOutputs = new Map();
  for (const s of next?.sources || []) for (const o of s.outputs || []) nextOutputs.set(outKey(s.ownerName, s.slot, o.viewerName), o);
  const sources = [];
  const missing = [];
  for (const [key, ns] of nextSources) {
    const ps = prevSources.get(key);
    if (!ps) { missing.push(`source:${key}`); sources.push({ ownerName: ns.ownerName, slot: ns.slot, newSource: true, packetsInDelta: null, bytesInDelta: null, outputs: [] }); continue; }
    const outputs = [];
    for (const no of ns.outputs || []) {
      const ok = outKey(ns.ownerName, ns.slot, no.viewerName);
      const po = prevOutputs.get(ok);
      if (!po) { missing.push(`output:${ok}`); outputs.push({ viewerName: no.viewerName, newOutput: true, packetsSentDelta: null, bytesSentDelta: null, droppedDelta: null }); continue; }
      outputs.push({
        viewerName: no.viewerName,
        packetsSentDelta: (no.packetsSent ?? null) != null && (po.packetsSent ?? null) != null ? no.packetsSent - po.packetsSent : null,
        bytesSentDelta: (no.bytesSent ?? null) != null && (po.bytesSent ?? null) != null ? no.bytesSent - po.bytesSent : null,
        droppedDelta: (no.dropped ?? null) != null && (po.dropped ?? null) != null ? no.dropped - po.dropped : null,
        dropped: no.dropped ?? null,
        packetsSent: no.packetsSent ?? null,
      });
    }
    sources.push({
      ownerName: ns.ownerName, slot: ns.slot,
      packetsInDelta: (ns.packetsIn ?? null) != null && (ps.packetsIn ?? null) != null ? ns.packetsIn - ps.packetsIn : null,
      bytesInDelta: (ns.bytesIn ?? null) != null && (ps.bytesIn ?? null) != null ? ns.bytesIn - ps.bytesIn : null,
      packetsIn: ns.packetsIn ?? null, bytesIn: ns.bytesIn ?? null,
      upstream: ns.upstream, outputs,
    });
  }
  for (const key of prevSources.keys()) if (!nextSources.has(key)) missing.push(`source-gone:${key}`);
  let droppedDelta = 0, droppedGrowthUnknown = false, droppedAbsolute = 0;
  for (const s of next?.sources || []) for (const o of s.outputs || []) {
    droppedAbsolute += o.dropped ?? 0;
    const po = prevOutputs.get(outKey(s.ownerName, s.slot, o.viewerName));
    if (!po) droppedGrowthUnknown = true;
    else droppedDelta += (o.dropped ?? 0) - (po.dropped ?? 0);
  }
  return {
    sources,
    missing,
    complete: missing.length === 0 && !droppedGrowthUnknown,
    droppedAbsolute,
    droppedDelta: droppedGrowthUnknown ? null : droppedDelta,
    queueDropsPrev: prev?.totals?.queueDrops ?? null,
    queueDropsNext: next?.totals?.queueDrops ?? null,
    queueDropsDelta: (prev?.totals?.queueDrops ?? null) != null && (next?.totals?.queueDrops ?? null) != null ? next.totals.queueDrops - prev.totals.queueDrops : null,
    totals: { prev: prev?.totals || null, next: next?.totals || null },
  };
}

export function summarizeSignalSamples(samples) {
  const map = new Map();
  for (const frame of samples || []) {
    for (const row of frame?.routes || []) {
      if (!row?.peerName) continue;
      const key = `${row.peerName}|${row.kind || 'audio'}`;
      if (!map.has(key)) map.set(key, { peerName: row.peerName, kind: row.kind || 'audio', rms: [], peak: [], rmsDb: [], speaking: 0 });
      const agg = map.get(key);
      if (typeof row.rms === 'number') agg.rms.push(row.rms);
      if (typeof row.peak === 'number') agg.peak.push(row.peak);
      if (typeof row.rmsDb === 'number') agg.rmsDb.push(row.rmsDb);
      if (row.speaking) agg.speaking++;
    }
  }
  const routes = [...map.values()].map(a => {
    const mean = arr => (arr.length ? arr.reduce((x, y) => x + y, 0) / arr.length : null);
    const rmsMean = mean(a.rms), rmsPeak = a.peak.length ? Math.max(...a.peak) : null;
    return {
      peerName: a.peerName, kind: a.kind, samples: a.rms.length,
      meanRms: r(rmsMean, 5), minRms: a.rms.length ? r(Math.min(...a.rms), 5) : null, maxRms: a.rms.length ? r(Math.max(...a.rms), 5) : null,
      peakMax: r(rmsPeak, 5), meanRmsDb: r(mean(a.rmsDb), 2),
      silentWindows: a.rms.filter(v => v < 0.01).length, speakingSamples: a.speaking,
    };
  }).sort((a, b) => a.peerName.localeCompare(b.peerName) || a.kind.localeCompare(b.kind));
  return { requestedSamples: THRESHOLDS.signal.samples, windowMs: THRESHOLDS.signal.windowMs, frames: (samples || []).length, routes };
}

export function signalFor(summary, peerName, kind = 'mic') {
  return (summary?.routes || []).find(x => x.peerName === peerName && x.kind === kind) || null;
}

export function routeFor(snapshot, peerName, kind = 'mic') {
  return (snapshot?.routes || []).find(x => x.peerName === peerName && x.kind === kind) || null;
}

export function inboundFor(snapshot, peerName, kind = 'mic') {
  return (snapshot?.rtp?.inbound || []).find(x => x.peerName === peerName && x.kind === kind) || null;
}

export function sfuSource(stats, ownerName, slot = 'mic') {
  return (stats?.sources || []).find(s => s.ownerName === ownerName && s.slot === slot) || null;
}

export function sfuOutput(stats, ownerName, viewerName, slot = 'mic') {
  const s = sfuSource(stats, ownerName, slot);
  return s ? (s.outputs || []).find(o => o.viewerName === viewerName) || null : null;
}

export function classifySfuStderr(lines, { leaveWindows = [], statsPort = PORTS.stats, sfuSpawnedAt = 0, sfuReadyAt = 0 } = {}) {
  const counts = { statsStartupLog: 0, leaveWindowIceClosedPipe: 0, startupTlsEof: 0, other: 0 };
  const unexpected = [];
  const leaveAt = leaveWindows.filter(x => typeof x === 'number');
  const startupStart = (sfuSpawnedAt || 0) - 1500;
  const startupEnd = (sfuReadyAt || sfuSpawnedAt || 0) + 5000;
  for (const line of lines || []) {
    const s = String(line || '');
    if (new RegExp(`SFU stats listening on http://127\\.0\\.0\\.1:${statsPort}/stats$`).test(s)) { counts.statsStartupLog++; continue; }
    // Go/Pion lines may carry a prefix before the timestamp, e.g.
    // "ice ERROR: 2027/01/01 22:04:07 Failed to write packet: ...".
    const m = /(\d{4})\/(\d{2})\/(\d{2}) (\d{2}):(\d{2}):(\d{2})/.exec(s);
    let lineMs = null;
    if (m) lineMs = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]), Number(m[6])).getTime();
    if (/http: TLS handshake error .*: EOF$/i.test(s)) {
      if (lineMs != null && lineMs >= startupStart && lineMs <= startupEnd) { counts.startupTlsEof++; continue; }
    }
    if (/ice ERROR: .*Failed to write packet: io: read\/write on closed pipe/i.test(s)) {
      if (lineMs != null && leaveAt.some(t => Math.abs(lineMs - t) <= 5000)) { counts.leaveWindowIceClosedPipe++; continue; }
    }
    counts.other++;
    unexpected.push(sanitizeErrorText(s).slice(0, 300));
  }
  return { totalLines: (lines || []).length, counts, unexpectedCount: unexpected.length, unexpectedSamples: unexpected.slice(0, 6), policy: 'only the stats startup log line, TLS-EOF during the startup probe window, and Pion closed-pipe lines within +/-5s of a recorded leave are expected; raw lines are never stored' };
}

// ---------------------------------------------------------------------------
// Page functions (serialized into the page by Runtime.evaluate; self-contained).
// ---------------------------------------------------------------------------
export function pageReadyToJoin() {
  return typeof hello !== 'undefined' && !!hello.id && typeof ws !== 'undefined' && ws.readyState === 1
    && !!document.getElementById('join') && !document.getElementById('join').disabled;
}

export function pagePrepare(spec) {
  const nick = document.getElementById('nick');
  if (!nick) return { ok: false, reason: 'nick-missing' };
  nick.value = spec.name;
  try { localStorage.nick = spec.name; } catch {}
  const autoMic = document.getElementById('autoMic'); if (autoMic) autoMic.checked = true;
  const noise = document.getElementById('noise'); if (noise) noise.checked = false;
  const homeNoise = document.getElementById('homeNoise'); if (homeNoise) homeNoise.checked = false;
  hello.club = true;
  return { ok: true, name: spec.name, joinDisabled: !!document.getElementById('join')?.disabled };
}

export function pageJoinedLive() {
  return typeof room !== 'undefined' && !!room && !!self && !!tracks.mic && tracks.mic.readyState === 'live'
    && typeof processors !== 'undefined' && processors.has(tracks.mic) && typeof ws !== 'undefined' && ws.readyState === 1
    && typeof up !== 'undefined' && !!up && typeof down !== 'undefined' && !!down
    && up.connectionState === 'connected' && down.connectionState === 'connected';
}

export function pageHasPeer(args) {
  return [...peers.values()].some(p => p !== self && p.name === args.name);
}

export function pageNativeRouteReady(args) {
  const p = [...peers.values()].find(x => x !== self && x.name === args.name);
  if (!p) return { ok: false, reason: 'peer-missing' };
  const d = audioDiagnostics();
  const dr = d.routes.find(x => x.peerId === p.id && x.kind === 'mic') || null;
  const route = dr ? audioRoutes.get(dr.id) : null;
  const ok = !!p.mic && !!p.tracks.mic && p.tracks.mic.readyState === 'live' && !!p.audioRoutes?.mic && !!p.audios?.mic && !p.audios.mic.paused
    && !!dr && dr.reason === 'ok' && !dr.anchorPaused && d.output.state === 'running'
    && up?.connectionState === 'connected' && down?.connectionState === 'connected';
  return {
    ok, reason: dr?.reason || 'route-missing', trackState: p.tracks?.mic?.readyState || null, route: !!p.audioRoutes?.mic,
    output: d.output.state, up: up?.connectionState || null, down: down?.connectionState || null,
    activeRoutes: d.activeRoutes, activeElements: d.activeElements,
  };
}

export function pageRouteSurface(args) {
  // Lightweight check used after native leaves / web leaves.
  const expectedRoutes = Number(args?.expectedRoutes ?? 0);
  const expectedPeers = Number(args?.expectedPeers ?? 0);
  const goneName = args?.goneName || null;
  const d = audioDiagnostics();
  const peersList = [...peers.values()];
  const hasGone = goneName ? peersList.some(p => p.name === goneName) : false;
  const domAnchors = document.querySelectorAll('#audios audio').length;
  return {
    ok: peersList.length === expectedPeers && !hasGone && d.activeRoutes === expectedRoutes && audioRoutes.size === expectedRoutes && domAnchors === expectedRoutes && d.activeElements === expectedRoutes,
    peersCount: peersList.length, hasGone, activeRoutes: d.activeRoutes, routeCount: audioRoutes.size, domAnchors, activeElements: d.activeElements,
    peerNames: peersList.map(p => p.name).sort(), outputState: d.output.state, roomVisible: !document.getElementById('room')?.hidden, homeVisible: !document.getElementById('home')?.hidden,
  };
}

export function pageLeftHome() {
  const d = audioDiagnostics();
  const domAnchors = document.querySelectorAll('#audios audio').length;
  return {
    ok: !room && !self && document.getElementById('room').hidden && !document.getElementById('home').hidden
      && d.output.state === 'closed' && d.activeRoutes === 0 && audioRoutes.size === 0 && domAnchors === 0 && d.activeElements === 0,
    activeRoutes: d.activeRoutes, domAnchors, activeElements: d.activeElements, outputState: d.output.state,
    roomVisible: !document.getElementById('room')?.hidden, homeVisible: !document.getElementById('home')?.hidden,
    routeHistory: (d.recentRoutes || []).slice(-6).map(x => ({ peerName: x.peerName || null, kind: x.kind || null, endReason: x.endReason || null, reason: x.reason || null })),
  };
}

export async function pageSnapshot(args) {
  const rr = (v, d = 3) => (typeof v === 'number' && Number.isFinite(v) ? Number(v.toFixed(d)) : (v ?? null));
  const out = { capturedAt: Date.now(), at: args?.at || null, error: null };
  try {
    const diag = audioDiagnostics();
    const peersList = [...peers.values()];
    const peerByTrack = new Map();
    for (const p of peersList) {
      if (p === self) continue;
      for (const k of ['mic', 'sound']) { const t = p.tracks?.[k]; if (t?.id) peerByTrack.set(t.id, { name: p.name, kind: k }); }
    }
    const roster = peersList.map(p => ({
      name: p.name, isSelf: p === self, ch: p.ch ?? null, mic: !!p.mic, screen: !!p.screen, sound: !!p.sound, deaf: !!p.deaf, speaking: !!p.speaking,
      trackState: p.tracks?.mic?.readyState || null, hasMicRoute: !!p.audioRoutes?.mic, anchorPaused: p.audios?.mic?.paused ?? null, anchorMuted: p.audios?.mic?.muted ?? null,
    }));
    const routes = [];
    for (const [routeId, route] of audioRoutes) {
      const p = peers.get(route.peerId);
      const dr = diag.routes.find(x => x.id === routeId) || null;
      const sig = typeof diagnosticsRouteSignal === 'function' ? diagnosticsRouteSignal(route) : null;
      routes.push({
        peerName: p?.name || dr?.peerName || null, kind: route.kind || dr?.kind || null,
        reason: dr?.reason ?? null, anchorPaused: dr?.anchorPaused ?? null, trackReadyState: dr?.trackReadyState ?? p?.tracks?.[route.kind]?.readyState ?? null,
        trackMuted: dr?.trackMuted ?? null, level: dr?.level ?? null, targetGain: dr?.targetGain ?? null, gainNodeValue: rr(dr?.gainNodeValue, 3),
        contextState: dr?.contextState ?? null, outputState: diag.output?.state ?? null, hasSpeechAnalyser: !!route.speechAnalyser,
        rms: sig?.rms ?? null, peak: sig?.peak ?? null, rmsDb: sig?.rmsDb ?? null,
      });
    }
    const rtp = { error: null, inbound: [], outbound: [], sender: null, codecs: { down: [], up: [] } };
    try {
      const downStats = down ? await down.getStats() : new Map();
      const upStats = up ? await up.getStats() : new Map();
      const downRows = [...downStats.values()];
      const upRows = [...upStats.values()];
      const audioCodec = rows => rows.filter(s => s.type === 'codec' && /audio\/opus/i.test(s.mimeType || '')).map(s => ({ mimeType: s.mimeType || null, clockRate: s.clockRate ?? null, channels: s.channels ?? null, payloadType: s.payloadType ?? null }));
      rtp.codecs.down = audioCodec(downRows);
      rtp.codecs.up = audioCodec(upRows);
      const byId = new Map(downRows.map(s => [s.id, s]));
      const mapInbound = (s, own) => {
        const codec = byId.get(s.codecId) || null;
        const jitter = typeof s.jitter === 'number' ? s.jitter : null;
        const jbd = typeof s.jitterBufferDelay === 'number' ? s.jitterBufferDelay : null;
        const jbe = typeof s.jitterBufferEmittedCount === 'number' ? s.jitterBufferEmittedCount : null;
        return {
          peerName: own?.name || null, kind: own?.kind || null,
          packetsReceived: s.packetsReceived ?? null, packetsLost: s.packetsLost ?? null, bytesReceived: s.bytesReceived ?? null,
          jitterMs: jitter != null ? rr(jitter * 1000, 3) : null,
          jitterBufferDelayAvgMs: jbd != null && jbe ? rr((jbd / jbe) * 1000, 3) : null,
          jitterBufferEmittedCount: jbe, concealedSamples: s.concealedSamples ?? null, silentConcealedSamples: s.silentConcealedSamples ?? null,
          concealmentEvents: s.concealmentEvents ?? null, totalSamplesReceived: s.totalSamplesReceived ?? null,
          codecMime: codec?.mimeType || rtp.codecs.down[0]?.mimeType || null,
          codecClockRate: codec?.clockRate ?? rtp.codecs.down[0]?.clockRate ?? null,
          codecChannels: codec?.channels ?? rtp.codecs.down[0]?.channels ?? null,
        };
      };
      try {
        for (const recv of (down?.getReceivers?.() || [])) {
          const t = recv.track;
          const own = t?.id ? peerByTrack.get(t.id) : null;
          if (!own) continue;
          const rows = [...(await recv.getStats()).values()];
          for (const s of rows) if (s.type === 'inbound-rtp' && (s.kind === 'audio' || s.mediaType === 'audio')) rtp.inbound.push(mapInbound(s, own));
        }
      } catch (e) { rtp.error = String(e?.message || e).slice(0, 200); }
      if (!rtp.inbound.length) {
        for (const s of downRows) if (s.type === 'inbound-rtp' && (s.kind === 'audio' || s.mediaType === 'audio')) {
          const own = s.trackIdentifier ? peerByTrack.get(s.trackIdentifier) : null;
          if (own) rtp.inbound.push(mapInbound(s, own));
        }
      }
      try {
        const micSender = senders?.mic;
        if (micSender) {
          const params = micSender.getParameters?.() || {};
          const enc = (params.encodings && params.encodings[0]) || {};
          rtp.sender = { maxBitrate: enc.maxBitrate ?? null, active: enc.active ?? null, trackState: micSender.track?.readyState ?? null, trackEnabled: micSender.track?.enabled ?? null };
          const rows = [...(await micSender.getStats()).values()];
          for (const s of rows) if (s.type === 'outbound-rtp' && (s.kind === 'audio' || s.mediaType === 'audio')) {
            rtp.outbound.push({ senderKind: 'mic', packetsSent: s.packetsSent ?? null, bytesSent: s.bytesSent ?? null, targetBitrate: s.targetBitrate ?? null, active: s.active ?? null });
          }
        }
      } catch (e) { rtp.error = rtp.error || String(e?.message || e).slice(0, 200); }
    } catch (e) { rtp.error = String(e?.message || e).slice(0, 200); }
    out.live = {
      inRoom: !!room, selfName: self?.name || null, selfCh: self?.ch ?? null, selfMic: !!self?.mic, selfMicLive: tracks?.mic?.readyState === 'live',
      wsState: ws?.readyState ?? null, upState: up?.connectionState ?? null, downState: down?.connectionState ?? null, outputState: diag.output?.state ?? null,
      inputState: typeof ctx !== 'undefined' ? ctx?.state ?? null : null,
      activeRoutes: diag.activeRoutes, activeElements: diag.activeElements, routeCount: audioRoutes.size, peersCount: peers.size,
      personRows: document.querySelectorAll('.person').length, roomVisible: !document.getElementById('room')?.hidden, homeVisible: !document.getElementById('home')?.hidden,
      modalOpen: !!document.getElementById('modal')?.open, unlockRequired: !!diag.unlockRequired, deaf: !!diag.deaf,
      outputCreateCount: diag.output?.createCount ?? null, outputCloseCount: diag.output?.closeCount ?? null,
      routesCreated: diag.routesCreated ?? null, routesReplaced: diag.routesReplaced ?? null, routesReleased: diag.routesReleased ?? null,
      sourcesCreated: diag.sourcesCreated ?? null, sourcesReleased: diag.sourcesReleased ?? null,
      recentRoutes: (diag.recentRoutes || []).slice(-8).map(x => ({ peerName: x.peerName || null, kind: x.kind || null, endReason: x.endReason || null, reason: x.reason || null })),
      peopleText: (document.getElementById('people')?.innerText || '').slice(0, 600),
    };
    try {
      const bundle = await window.soundIsleAudioDebug.diagnosticsFull();
      out.diagMeta = {
        schema: bundle?.schema ?? null, kind: bundle?.kind ?? null, version: bundle?.version ?? null, cacheVersion: bundle?.cacheVersion ?? null,
        productionTouched: bundle?.productionTouched ?? null, realListening: bundle?.realListening ?? null,
        privacy: bundle?.privacy || null, sampling: bundle?.sampling || null,
        activeRoutes: bundle?.app?.activeRoutes ?? null, activeElements: bundle?.app?.activeElements ?? null,
        routeSignals: (bundle?.runtime?.routeSignals || []).map(s => ({ peerName: s.peerName, kind: s.kind, speaking: !!s.speaking, rms: s.rms ?? null, peak: s.peak ?? null, rmsDb: s.rmsDb ?? null })),
        inbound: (bundle?.rtp?.inbound || []).map(x => ({
          peerName: x.peerName ?? null, trackKind: x.trackKind ?? null, packetsReceived: x.packetsReceived ?? null, packetsLost: x.packetsLost ?? null,
          bytesReceived: x.bytesReceived ?? null, jitterMs: x.jitterMs ?? null, jitterBufferDelayAvgMs: x.jitterBufferDelayAvgMs ?? null,
          concealmentEvents: x.concealmentEvents ?? null, windowDelta: x.windowDelta ? { packetsReceived: x.windowDelta.packetsReceived ?? null, packetsLost: x.windowDelta.packetsLost ?? null } : null,
        })),
        unverified: (bundle?.unverified || []).map(u => u.id),
      };
    } catch (e) { out.diagMeta = { error: String(e?.message || e).slice(0, 200) }; }
    out.roster = roster; out.routes = routes; out.rtp = rtp;
    return out;
  } catch (e) { out.error = String(e?.message || e); return out; }
}

export async function pageMeasureRoutes(args) {
  const n = Math.max(1, Number(args?.samples) || 10);
  const gap = Math.max(0, Number(args?.windowMs) || 150);
  const out = [];
  const collect = () => {
    const rows = [];
    for (const route of audioRoutes.values()) {
      const p = peers.get(route.peerId);
      const sig = typeof diagnosticsRouteSignal === 'function' ? diagnosticsRouteSignal(route) : null;
      rows.push({ peerName: p?.name || null, kind: route.kind || null, rms: sig?.rms ?? null, peak: sig?.peak ?? null, rmsDb: sig?.rmsDb ?? null, speaking: !!p?.speaking });
    }
    return rows;
  };
  for (let i = 0; i < n; i++) {
    out.push({ at: Date.now(), routes: collect() });
    if (i < n - 1) await new Promise(res => setTimeout(res, gap));
  }
  return out;
}

export function pageNetworkSummary(args) {
  // Purely informational snapshot for later cross-check against CDP requests.
  return {
    url: location.href,
    host: location.host,
    wsReady: typeof ws !== 'undefined' ? ws?.readyState ?? null : null,
    peerNames: [...peers.values()].map(p => p.name).sort(),
    personRows: document.querySelectorAll('.person').length,
  };
}

export function sanitizeCompact(text, max = 300) {
  return sanitizeErrorText(text, { max });
}

export async function makeTempRoot(prefix = 'soundisle-interop-') {
  return await mkdtemp(path.join(tmpdir(), prefix));
}
