#!/usr/bin/env node
// Real SFU end-to-end regression for the v18 five-person / all-mic diagnostics build.
//
// Topology: one throwaway local SoundIsle SFU (club mode, 127.0.0.1) + a tiny
// static/WebSocket front door serving the exact release package web files +
// five isolated headless Chrome clients with distinct fake-audio WAV files.
// Two clients are talkers; three keep their microphones open with low-level
// room-noise-like audio (inaudible after mixing, but they exercise open mics).
// Every client joins the same channel, auto-opens its microphone, receives four
// real WebRTC/Opus audio tracks through the SFU, and sets every remote member
// to 200%. The test verifies the real graph and output signal on each client:
//   * exactly one app MediaStreamSource per remote track (route source), no
//     duplicate speech-meter MediaStreamSource;
//   * remote speech halo works from the route analyser, quiet mics stay dark;
//   * every client's master output is continuous and audible at 200% (no
//     dropout windows) and below full scale;
//   * each client actually receives the talker's audio (per-route RMS and
//     inbound RTP stats), not just connected tracks.
//   * (v18) each client's full in-app diagnostics bundle reports its routes,
//     running input/output AudioContexts, audio-element event counts and real
//     inbound/outbound RTP metrics (packetsLost, jitter, jitterBufferDelay,
//     concealedSamples, audioLevel, bytesSent, bytesReceived, ...); QA-T1's
//     full bundle (including raw getStats rows) is saved for inspection.
//
// It never touches production, the user's Chrome profile, or real microphones.
// All audio comes from generated WAV files passed via Chrome's fake capture.
//
// Usage (from the host):
//   node scripts/e2e/five-client-sfu.mjs --server <local-sfu.exe> [--web-dir <web files>] [--out result.json] [--diagnostics-out bundle.json]
// The local SFU must be built from native-app/app (CGO_ENABLED=0) and be runnable
// as `--club`; this script supplies VOICE_IP/STATE_DIRECTORY and cleans it up.
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { connect as tlsConnect } from 'node:tls';
import { connect as netConnect } from 'node:net';
import { createHash } from 'node:crypto';
import {
  existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync,
} from 'node:fs';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launchChrome, openPage, addInitScript, navigate, delay } from '../browser/lib/cdp.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const workspace = path.resolve(here, '../..');
const argv = process.argv.slice(2);
const arg = (name, fallback) => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 && argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[i + 1] : fallback;
};
const serverPath = path.resolve(arg('server', ''));
const webDir = path.resolve(arg('web-dir', path.join(workspace, 'release/web-v18-schema3/web')));
const outPath = path.resolve(arg('out', path.join(workspace, 'tests/browser/results/v18-five-client-sfu-e2e.json')));
const diagnosticsOut = path.resolve(arg('diagnostics-out', path.join(workspace, 'tests/browser/results/v18-diagnostics-e2e-QA-T1.json')));
const keepTemp = argv.includes('--keep-temp');
const PROXY_PORT = 18080;
const SFU_PORT = 17839;
const SFU_UDP_PORT = 17838;
const CHROME = arg('chrome', undefined);
const WAV_SECONDS = 60;

const SPECS = [
  { id: 'T1', name: 'QA-T1', role: 'talker', freq: 220, amp: 0.30, seed: 1 },
  { id: 'T2', name: 'QA-T2', role: 'talker', freq: 330, amp: 0.22, seed: 2 },
  { id: 'Q3', name: 'QA-Q3', role: 'quiet', amp: 0.004, seed: 3 },
  { id: 'Q4', name: 'QA-Q4', role: 'quiet', amp: 0.004, seed: 4 },
  { id: 'Q5', name: 'QA-Q5', role: 'quiet', amp: 0.004, seed: 5 },
];

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const sha256 = file => createHash('sha256').update(readFileSync(file)).digest('hex');
const log = (...parts) => console.log(`[${new Date().toISOString().slice(11, 19)}]`, ...parts);

function parseArgsOrExit() {
  if (!arg('server')) {
    console.error('missing --server <local SFU executable>');
    process.exit(2);
  }
  if (!existsSync(serverPath)) {
    console.error(`local SFU not found: ${serverPath}`);
    process.exit(2);
  }
  const required = ['index.html', 'app.js', 'performance.js', 'gate.js', 'style.css', 'servers.js', 'logo.svg', 'isle.svg'];
  const missing = required.filter(f => !existsSync(path.join(webDir, f)));
  if (missing.length) {
    console.error(`web dir ${webDir} is missing: ${missing.join(', ')}`);
    process.exit(2);
  }
}
parseArgsOrExit();

// ---------------------------------------------------------------------------
// Deterministic fake-audio WAV files (16-bit PCM mono 48 kHz).
// ---------------------------------------------------------------------------
function wavBuffer({ freq = 220, amp = 0.2, noise = false, seed = 1, seconds = WAV_SECONDS } = {}) {
  const sr = 48000;
  const n = sr * seconds;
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
  let s = (seed || 1) >>> 0;
  const rnd = () => {
    // xorshift32: deterministic, no dependencies
    s ^= s << 13; s >>>= 0;
    s ^= s >>> 17;
    s ^= s << 5; s >>>= 0;
    return s / 0xffffffff;
  };
  for (let i = 0; i < n; i++) {
    let v;
    if (noise) {
      v = amp * (rnd() * 2 - 1);
    } else {
      const t = i / sr;
      // speech-like harmonic stack; sustained so the talking halo stays lit
      v = amp * (0.70 * Math.sin(2 * Math.PI * freq * t) + 0.22 * Math.sin(2 * Math.PI * freq * 2 * t)
        + 0.08 * Math.sin(2 * Math.PI * freq * 3 * t));
      const fade = Math.min(1, i / (sr * 0.05), (n - i) / (sr * 0.05));
      v *= fade;
    }
    v = Math.max(-1, Math.min(1, v));
    buf.writeInt16LE(Math.round(v * 32767), 44 + i * 2);
  }
  return buf;
}

// ---------------------------------------------------------------------------
// Process helpers.
// ---------------------------------------------------------------------------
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
function tcpOpen(port) {
  return new Promise(resolve => {
    const s = netConnect({ host: '127.0.0.1', port }, () => { s.destroy(); resolve(true); });
    s.on('error', () => resolve(false));
    s.setTimeout(700, () => { s.destroy(); resolve(false); });
  });
}
const mime = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml', '.json': 'application/json', '.png': 'image/png', '.ico': 'image/x-icon',
};

async function main() {
  const result = {
    kind: 'soundisle-web-v18-five-client-real-sfu-e2e',
    startedAt: new Date().toISOString(),
    environment: {
      chrome: CHROME ? 'explicit --chrome override' : 'default Chrome',
      node: process.version,
      serverBinary: { bytes: 0, sha256: '' },
      webFiles: {},
      webPackage: { version: 'web-v18-schema3', cache: '20270101-schema3', label: '网页音频诊断版 v18-schema3' },
      topology: 'local SoundIsle SFU (club mode, loopback only) + local HTTP/WS front door + 5 isolated headless Chrome clients',
      clients: SPECS.map(s => ({ id: s.id, name: s.name, role: s.role, fakeAudio: s.role === 'talker' ? `harmonic ${s.freq}Hz amp ${s.amp}` : `noise amp ${s.amp}` })),
      privacy: 'generated fake-audio WAV files only; no real microphone, no user Chrome profile, no production SFU/room. The full QA-T1 diagnostics copy comes from the in-app schema 3 sanitizer (peer/device aliases, IP/path redaction, credential removal, no raw audio) plus a Node-side defense-in-depth redactor before writing.',
      stimulusNote: 'Chrome fake-capture WAVs; browser noise suppression is disabled so steady synthetic tones yield deterministic route levels. v18 input gate/compressor, Opus, SFU routing, WebAudio route/analyser graph and 200% gain all remain active (audio behavior unchanged from v17).',
      diagnosticsNote: 'v18 schema 3 in-app diagnostics: inbound RTP audioLevel is Chrome\'s raw stat; it can be 0 when the ssrc-audio-level header extension is not negotiated (see rtp.sdp). runtime.routeSignals is an on-demand read of the ALREADY-EXISTING speech-highlight AnalyserNode, not an RTP metric and not an extra audio source.',
    },
    assertions: [],
    clients: [],
    errors: [],
    diagnostics: null,
  };
  const assert = (name, ok, detail) => {
    result.assertions.push({ name, ok: !!ok, detail: detail == null ? '' : String(detail) });
    if (!ok) console.error('ASSERT FAIL:', name, detail == null ? '' : detail);
  };

  let tempDir = '';
  let serverProc = null;
  let proxy = null;
  let serverLog = '';
  const chromes = [];
  const pages = [];
  let proxyErrors = [];

  try {
    tempDir = await mkdtemp(path.join(tmpdir(), 'soundisle-v18-e2e-'));
    const stateDir = path.join(tempDir, 'state');
    const wavDir = path.join(tempDir, 'wav');
    mkdirSync(stateDir, { recursive: true });
    mkdirSync(wavDir, { recursive: true });

    // --- environment hashes ---
    result.environment.serverBinary = { bytes: 0, sha256: sha256(serverPath) };
    result.environment.serverBinary.bytes = readFileSync(serverPath).length;
    for (const rel of ['web/index.html', 'web/app.js', 'web/performance.js', 'web/gate.js', 'web/style.css', 'web/servers.js']) {
      const p = path.join(webDir, path.basename(rel));
      result.environment.webFiles[rel] = sha256(p);
    }

    // --- generate fake audio WAV files ---
    const wavPaths = {};
    for (const spec of SPECS) {
      const wav = spec.role === 'talker'
        ? wavBuffer({ freq: spec.freq, amp: spec.amp, seed: spec.seed })
        : wavBuffer({ noise: true, amp: spec.amp, seed: spec.seed });
      wavPaths[spec.id] = path.join(wavDir, `${spec.id}.wav`);
      writeFileSync(wavPaths[spec.id], wav);
    }
    log('generated fake-audio WAVs');

    // --- defensive port checks: do not collide with a real local service ---
    if (await tcpOpen(SFU_PORT)) throw new Error(`port ${SFU_PORT} already in use; refusing to touch it`);
    if (await tcpOpen(PROXY_PORT)) throw new Error(`port ${PROXY_PORT} already in use; refusing to touch it`);
    // UDP 17838 cannot be probed with a TCP connect; the local SFU binds it (and
    // panics/logs a clear error if something else owns it).

    // --- launch local club SFU ---
    const senv = { ...process.env, VOICE_IP: '127.0.0.1', STATE_DIRECTORY: stateDir };
    delete senv.VOICE_STATS_ADDR;
    delete senv.VOICE_ORIGIN;
    serverProc = spawn(serverPath, ['--club'], {
      cwd: tempDir, env: senv, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true,
    });
    serverProc.stdout.on('data', d => { serverLog = (serverLog + d.toString()).slice(-12000); });
    serverProc.stderr.on('data', d => { serverLog = (serverLog + d.toString()).slice(-12000); });
    let team = null;
    for (let i = 0; i < 200 && !team; i++) {
      await sleep(80);
      try { team = JSON.parse(await readFile(path.join(stateDir, 'team.json'), 'utf8')); } catch {}
      if (serverProc.exitCode !== null) throw new Error(`local SFU exited early (code ${serverProc.exitCode}): ${serverLog.slice(-600)}`);
    }
    if (!team || !team.Access) throw new Error('local SFU did not produce team.json with an invite token');
    for (let i = 0; i < 100 && !(await tcpOpen(SFU_PORT)); i++) await sleep(80);
    if (!(await tcpOpen(SFU_PORT))) throw new Error(`local SFU is not listening on ${SFU_PORT}`);
    log('local SFU ready (club mode)');

    // --- front door: exact release static files + authenticated WS proxy ---
    proxy = createServer((req, res) => {
      try {
        if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405); res.end(); return; }
        const u = new URL(req.url, `http://127.0.0.1:${PROXY_PORT}`);
        let name = u.pathname === '/' ? 'index.html' : decodeURIComponent(u.pathname).replace(/^\/+/, '');
        if (name.includes('..') || name.includes('\\') || name.includes('\0') || name.includes('/')) {
          res.writeHead(404); res.end('not found'); return;
        }
        const file = path.join(webDir, name);
        if (!existsSync(file)) { res.writeHead(404); res.end('not found'); return; }
        const body = readFileSync(file);
        res.writeHead(200, {
          'Content-Type': mime[path.extname(name)] || 'application/octet-stream',
          'Cache-Control': 'no-store',
          'Content-Length': body.length,
        });
        res.end(req.method === 'HEAD' ? undefined : body);
      } catch (e) {
        res.writeHead(500); res.end('error');
      }
    });
    proxy.on('upgrade', (req, socket, head) => {
      const pathname = new URL(req.url, `http://127.0.0.1:${PROXY_PORT}`).pathname;
      const key = req.headers['sec-websocket-key'];
      if (pathname !== '/ws' || !key) { socket.destroy(); return; }
      socket.pause();
      const upstream = tlsConnect({
        host: '127.0.0.1', port: SFU_PORT, rejectUnauthorized: false,
      });
      upstream.setNoDelay(true);
      upstream.once('secureConnect', () => {
        const request = [
          'GET /ws HTTP/1.1',
          'Host: 127.0.0.1:17839',
          'Upgrade: websocket',
          'Connection: Upgrade',
          `Sec-WebSocket-Key: ${key}`,
          'Sec-WebSocket-Version: 13',
          'Origin: https://127.0.0.1:17839',
          `Authorization: Bearer ${team.Access}`,
          '', '',
        ].join('\r\n');
        upstream.write(request);
        if (head && head.length) upstream.write(head);
        upstream.pipe(socket);
        socket.pipe(upstream);
        socket.resume();
      });
      upstream.on('error', e => { proxyErrors.push(String(e)); try { socket.destroy(); } catch {} });
      socket.on('error', () => { try { upstream.destroy(); } catch {} });
      socket.on('close', () => { try { upstream.destroy(); } catch {} });
      upstream.on('close', () => { try { socket.destroy(); } catch {} });
    });
    await new Promise((resolve, reject) => {
      proxy.once('error', reject);
      proxy.listen(PROXY_PORT, '127.0.0.1', resolve);
    });
    log(`front door ready on http://127.0.0.1:${PROXY_PORT} (v18 package files)`);

    // --- launch five independent headless Chrome clients ---
    const auditSource = readFileSync(path.join(workspace, 'scripts/browser/lib/audit-preload.js'), 'utf8');
    for (const spec of SPECS) {
      log(`launching ${spec.name} (${spec.role})`);
      const chrome = await launchChrome({
        chromePath: CHROME,
        extraArgs: [`--use-file-for-fake-audio-capture=${wavPaths[spec.id]}`],
      });
      chromes.push(chrome);
      if (!result.environment.chromeVersion) {
        try { result.environment.chromeVersion = (await chrome.cdp.send('Browser.getVersion')).product; } catch {}
      }
      const page = await openPage(chrome.cdp);
      pages.push(page);
      await addInitScript(page, auditSource);
      await navigate(page, `http://127.0.0.1:${PROXY_PORT}/`);
      await page.waitForExpression("typeof audioDiagnostics==='function' && typeof hello!=='undefined' && !!hello.id && typeof __qa==='object'", { timeoutMs: 20000, label: `${spec.name} app loaded` });
      await page.waitForExpression("typeof ws!=='undefined' && ws.readyState===1", { timeoutMs: 12000, label: `${spec.name} websocket open` });
    }
    log('all five Chrome clients loaded v18 and connected to local SFU WS');
    log('fake-audio args:', chromes.map(c => c.args.find(a => a.includes('fake-audio')) || '(none)').join(' | '));

    // --- join the same club room; auto-open mics ---
    for (let i = 0; i < SPECS.length; i++) {
      const spec = SPECS[i];
      const page = pages[i];
      const info = await evalFn(page, (sp) => {
        const $n = document.getElementById('nick');
        $n.value = sp.name;
        localStorage.nick = sp.name;
        document.getElementById('autoMic').checked = true;
        // Browser NS can strongly attenuate a synthetic steady harmonic and make
        // route levels non-deterministic; this test targets the SFU/WebAudio graph.
        const nz = document.getElementById('noise');
        nz.checked = false;
        document.getElementById('homeNoise').checked = false;
        if (sp.role === 'quiet') {
          const s = document.getElementById('sensitivity');
          s.value = -65; s.oninput();
        }
        // production hostname is in fixed-club mode; emulate that flag on localhost without patching app files
        hello.club = true;
        document.getElementById('join').click();
        return { name: sp.name, joinHidden: document.getElementById('join').hidden, joinDisabled: document.getElementById('join').disabled };
      }, spec);
      result.clients.push({ id: spec.id, name: spec.name, join: info });
    }
    for (let i = 0; i < SPECS.length; i++) {
      const spec = SPECS[i];
      await waitPage(pages[i], () => !!room && !!self, `${spec.name} joined room`, 15000);
    }
    log('all five clients report joined');

    // --- wait for real SFU routing: 5 peers, 4 remote mic routes, live mic ---
    for (let i = 0; i < SPECS.length; i++) {
      const spec = SPECS[i];
      const page = pages[i];
      await waitPage(page, () => {
        const remotes = [...peers.values()].filter(p => p !== self);
        const d = audioDiagnostics();
        return peers.size === 5 && remotes.length === 4 && remotes.every(p => p.mic && p.tracks.mic && p.tracks.mic.readyState === 'live'
          && p.audioRoutes && p.audioRoutes.mic && p.audioRoutes.mic.src && p.audios && p.audios.mic && !p.audios.mic.paused)
          && !!tracks.mic && tracks.mic.readyState === 'live' && processors.has(tracks.mic)
          && d.activeRoutes === 4 && d.output.state === 'running' && d.routes.length === 4
          && d.routes.every(r => r.reason === 'ok' && r.anchorPaused === false)
          && up && up.connectionState === 'connected' && down && down.connectionState === 'connected';
      }, `${spec.name}: five peers, four routes, both PeerConnections connected`, 45000);
      log(`${spec.name}: 4 remote mic routes active, connections connected`);
    }

    // --- wait for the talking halo on remote talkers (and not on quiet open mics) ---
    let haloCheckTimedOut = false;
    for (let i = 0; i < SPECS.length; i++) {
      const spec = SPECS[i];
      const page = pages[i];
      try {
        await waitPage(page, () => {
          const remotes = [...peers.values()].filter(p => p !== self);
          return remotes.every(p => p.speaking === String(p.name || '').startsWith('QA-T'));
        }, `${spec.name}: talking halo matches roles`, 10000);
      } catch (e) {
        haloCheckTimedOut = true;
        const state = await evalFn(page, () => [...peers.values()].filter(p => p !== self).map(p => ({
          name: p.name, speaking: p.speaking, talk: p.main?.box?.classList.contains('talk'),
          mic: p.mic, trackState: p.tracks?.mic?.readyState, route: !!p.audioRoutes?.mic,
        })));
        log('HALO DEBUG', spec.name, JSON.stringify(state));
      }
    }
    if (haloCheckTimedOut) log('WARNING: talking-halo role check timed out; continuing to measurement for diagnostics');
    else log('remote speech halos are active for talkers and dark for quiet open mics');

    // --- set every remote member to 200% on every client ---
    for (let i = 0; i < SPECS.length; i++) {
      await evalFn(pages[i], () => {
        let n = 0;
        for (const p of peers.values()) {
          if (p === self || !p.audioRoutes || !p.audioRoutes.mic || !p.audios || !p.audios.mic) continue;
          p.level = 2;
          setAudioGain(p.audios.mic, 2);
          n++;
        }
        return n;
      });
    }
    await sleep(1200);

    // Seed one schema 3 diagnostics sample per client so the end-of-run export
    // contains explicit cumulative values and window deltas.
    const seeded = [];
    for (let i = 0; i < SPECS.length; i++) {
      const s = await evalFn(pages[i], async () => {
        const b = await window.soundIsleAudioDebug.diagnosticsFull();
        return { seq: b.sampling?.sequence, first: b.sampling?.firstSample, at: b.sampling?.capturedAt };
      });
      seeded.push({ name: SPECS[i].name, ...s });
    }
    result.seededDiagnosticsSamples = seeded;
    log('seeded first schema-3 diagnostics sample (window deltas enabled)');

    // --- measure each client ---
    for (let i = 0; i < SPECS.length; i++) {
      const spec = SPECS[i];
      const page = pages[i];
      log(`measuring ${spec.name}`);
      // per-route measurements of all four remote tracks, plus the final master output
      const remoteTracks = await evalFn(page, () => [...peers.values()].filter(p => p !== self).map(p => ({
        trackId: p.tracks?.mic?.id || null, name: p.name || '',
      })).filter(x => x.trackId));
      const routeMeasures = [];
      const allRouteMeasures = [];
      for (const t of remoteTracks) {
        const m = await evalFn(page, async (trackId) => {
          const tap = __qa.tapTrack(trackId);
          if (!tap.ok) return { ok: false, error: tap.error };
          try {
            const m = await __qa.measureTrack(trackId, 900);
            return { ok: true, rms: m.rms, peak: m.peak, gainValue: m.gainValue, contextState: m.contextState };
          } finally { __qa.releaseTap(trackId); }
        }, t.trackId);
        // Raw page track ids are needed only for tapping within the page; they
        // are deliberately not written into the committed evidence.
        const record = { name: t.name, ...m };
        allRouteMeasures.push(record);
        if (t.name.startsWith('QA-T')) routeMeasures.push(record);
      }
      const continuity = await evalFn(page, async (ms, step) => {
        const dbg = window.soundIsleAudioDebug || {};
        const ctx = dbg.outputCtx, finalNode = dbg.outputGuard || dbg.audioLimiter;
        if (!ctx || !finalNode) return { error: 'missing output graph' };
        const an = ctx.createAnalyser(); an.fftSize = 1024; finalNode.connect(an);
        const buf = new Float32Array(an.fftSize);
        const rmsList = [];
        let quiet = 0, peak = 0, minRms = Infinity, maxRms = 0;
        await new Promise(r => setTimeout(r, 350)); // let the newly tapped analyser fill before sampling
        const start = performance.now();
        while (performance.now() - start < ms) {
          an.getFloatTimeDomainData(buf);
          let sum = 0, p = 0;
          for (let j = 0; j < buf.length; j++) { const v = buf[j]; sum += v * v; const a = Math.abs(v); if (a > p) p = a; }
          const rms = Math.sqrt(sum / buf.length);
          rmsList.push(+rms.toFixed(4));
          if (rms < 0.01) quiet++;
          if (rms < minRms) minRms = rms;
          if (rms > maxRms) maxRms = rms;
          if (p > peak) peak = p;
          await new Promise(r => setTimeout(r, step));
        }
        try { an.disconnect(); } catch {}
        return {
          requestedMs: ms, windows: rmsList.length, quietWindows: quiet,
          minRms: +minRms.toFixed(4), maxRms: +maxRms.toFixed(4), meanRms: +(rmsList.reduce((a, b) => a + b, 0) / Math.max(1, rmsList.length)).toFixed(4),
          finalPeak: +peak.toFixed(4), rmsList,
        };
      }, 3000, 150);
      const facts = await evalFn(page, async () => {
        const d = audioDiagnostics(), a = __qa.snapshot();
        const remotes = [...peers.values()].filter(p => p !== self).map(p => {
          const t = p.tracks?.mic, id = t?.id || null;
          const sources = id ? a.sourceDetails.filter(s => s.trackIds.includes(id)) : [];
          return {
            name: p.name, mic: !!p.mic, speaking: !!p.speaking, talkClass: p.main?.box?.classList.contains('talk') ?? null,
            trackState: t?.readyState || 'none', route: !!p.audioRoutes?.mic,
            routeSourceKind: p.audioRoutes?.mic?.src?.constructor?.name || null,
            hasSpeechAnalyser: !!p.audioRoutes?.mic?.speechAnalyser,
            analyserSameCtx: !!p.audioRoutes?.mic?.speechAnalyser && p.audioRoutes.mic.speechAnalyser.context === p.audioRoutes.mic.ctx,
            sources: sources.length, routeSources: sources.filter(s => s.hasRouteGain).length,
            otherSources: sources.filter(s => !s.hasRouteGain).length,
            liveSources: sources.filter(s => s.alive && !s.disconnected).length,
            anchorPaused: p.audios?.mic?.paused ?? null, anchorMuted: p.audios?.mic?.muted ?? null,
            level: p.level, targetGain: p.audioRoutes?.mic?.targetGain ?? null,
            gainNodeValue: p.audioRoutes?.mic?.gain?.gain?.value ?? null,
          };
        });
        const selfTrackId = tracks.mic?.id || null;
        const selfTrackSources = selfTrackId ? a.sourceDetails.filter(s => s.trackIds.includes(selfTrackId)).length : null;
        const nonRoute = a.sourceDetails.filter(s => !s.hasRouteGain);
        let inbound = null;
        try {
          const stats = await down.getStats();
          let streams = 0, packets = 0, bytes = 0, levels = [];
          for (const s of stats.values()) {
            if (s.type === 'inbound-rtp' && s.kind === 'audio') {
              streams++; packets += s.packetsReceived || 0; bytes += s.bytesReceived || 0;
              if (Number.isFinite(s.audioLevel)) levels.push(s.audioLevel);
            }
          }
          inbound = { audioStreams: streams, packetsReceived: packets, bytesReceived: bytes, maxAudioLevel: levels.length ? Math.max(...levels) : null };
        } catch (e) { inbound = { error: String(e) }; }
        return {
          activeRoutes: d.activeRoutes, outputState: d.output.state, upState: up?.connectionState, downState: down?.connectionState,
          peerCount: peers.size, selfId: 'self', selfMic: !!self.mic, selfTrackState: tracks.mic?.readyState || 'none',
          selfProcessor: processors.has(tracks.mic), selfTrackSources, selfSpeaking: !!self.speaking,
          remotes, appSourcesCreated: a.appSourcesCreated, appSourceKinds: a.appSourceKinds, nonRouteSources: nonRoute.length,
          mediaElementSources: a.counts.mediaElementSources, auditErrors: a.errors, pageExceptions: [], inbound,
          room: { code: room?.code ? 'present' : null },
        };
      });
      // attach client page exceptions/console warnings for diagnostics
      facts.pageExceptions = page.exceptions.slice(-5);
      result.clients[i].measurements = { routeMeasures, allRouteMeasures, continuity, facts };

      // v18: capture the complete in-app diagnostics bundle on every client. The
      // full QA-T1 bundle (including raw getStats rows) is written separately;
      // the main result keeps compact per-client evidence.
      const diagCapture = await evalFn(page, async (wantFull) => {
        const bundle = await window.soundIsleAudioDebug.diagnosticsFull();
        const app = bundle.app || {}, runtime = bundle.runtime || {}, rtp = bundle.rtp || {};
        const round = (v, digits = 4) => typeof v === 'number' && Number.isFinite(v) ? +v.toFixed(digits) : v;
        const inbound = (rtp.inbound || []).map(x => ({
          peerName: x.peerName, peerId: x.peerId, trackIdentifier: x.trackIdentifier, trackKind: x.trackKind,
          packetsReceived: x.packetsReceived, packetsLost: x.packetsLost, bytesReceived: x.bytesReceived,
          jitter: round(x.jitter, 6), jitterMs: round(x.jitterMs, 3), jitterBufferDelay: round(x.jitterBufferDelay, 6),
          jitterBufferEmittedCount: x.jitterBufferEmittedCount, jitterBufferDelayAvgMs: round(x.jitterBufferDelayAvgMs, 3),
          concealedSamples: x.concealedSamples, silentConcealedSamples: x.silentConcealedSamples, concealmentEvents: x.concealmentEvents,
          totalSamplesReceived: x.totalSamplesReceived, totalAudioEnergy: round(x.totalAudioEnergy, 6),
          audioLevel: x.audioLevel, fecPacketsReceived: x.fecPacketsReceived, fecPacketsDiscarded: x.fecPacketsDiscarded,
          windowDelta: x.windowDelta ? {
            packetsReceived: x.windowDelta.packetsReceived, packetsLost: x.windowDelta.packetsLost, bytesReceived: x.windowDelta.bytesReceived,
            jitterBufferDelay: round(x.windowDelta.jitterBufferDelay, 6), jitterBufferEmittedCount: x.windowDelta.jitterBufferEmittedCount,
            jitterBufferDelayAvgMs: round(x.windowDelta.jitterBufferDelayAvgMs, 3), concealedSamples: x.windowDelta.concealedSamples,
            silentConcealedSamples: x.windowDelta.silentConcealedSamples, concealmentEvents: x.windowDelta.concealmentEvents,
          } : null,
        }));
        const outbound = (rtp.outbound || []).map(x => ({
          senderKind: x.senderKind, mid: x.mid, packetsSent: x.packetsSent, bytesSent: x.bytesSent,
          retransmittedPacketsSent: x.retransmittedPacketsSent, retransmittedBytesSent: x.retransmittedBytesSent,
          nackCount: x.nackCount, targetBitrate: x.targetBitrate, active: x.active,
          windowDelta: x.windowDelta ? { packetsSent: x.windowDelta.packetsSent, bytesSent: x.windowDelta.bytesSent, retransmittedPacketsSent: x.windowDelta.retransmittedPacketsSent } : null,
        }));
        const remoteInbound = (rtp.remoteInbound || []).map(x => ({
          fractionLost: x.fractionLost, roundTripTime: x.roundTripTime, jitter: x.jitter,
        }));
        const appRoutes = (app.routes || []).map(x => ({
          peerName: x.peerName, kind: x.kind, reason: x.reason, level: x.level,
          targetGain: x.targetGain, gainNodeValue: round(x.gainNodeValue, 4), contextState: x.contextState,
          pauseCount: x.elementEvents?.pause || 0, playingCount: x.elementEvents?.playing || 0,
          pauseTransitions: x.elementTransitions?.pause ?? null, resumeTransitions: x.elementTransitions?.resume ?? null,
          anchorPaused: x.paused, anchorMuted: x.anchorMuted, playFailures: x.playFailures || 0,
          sourceKind: x.chain?.sourceKind, mediaElementSource: x.chain?.mediaElementSource,
        }));
        const elements = (runtime.elements || []).map(x => ({
          paused: x.paused, muted: x.muted, readyState: x.readyState, currentTime: round(x.currentTime, 2),
        }));
        const routeSignals = (runtime.routeSignals || []).map(x => ({
          routeId: x.routeId, peerName: x.peerName, kind: x.kind, speaking: x.speaking, rms: x.rms, peak: x.peak, rmsDb: x.rmsDb,
        }));
        const sdpAudioLevel = rtp.sdp || { audioLevelOffered: false, audioLevelNegotiated: false };
        const ev = runtime.elementEventTotals || {};
        const routePauseTotal = appRoutes.reduce((n, x) => n + x.pauseCount, 0);
        const text = bundle.diagnosticsText || '';
        const fieldLabels = ['packetsLost=', 'jitter=', 'jitterBufferDelay=', 'jitterBufferDelayAvgMs=', 'concealedSamples=', 'silentConcealedSamples=', 'concealmentEvents=', 'audioLevel=', 'bytesReceived=', 'bytesSent=', 'packetsSent=', 'packetsReceived=', 'Δ窗口:'].filter(k => text.includes(k));
        const summary = {
          schema: bundle.schema, kind: bundle.kind, version: bundle.version, cacheVersion: bundle.cacheVersion,
          generatedAt: bundle.generatedAt,
          selfName: (runtime.peers || []).find(p => p.isSelf)?.name || null,
          app: {
            activeRoutes: app.activeRoutes, outputState: app.output?.state, outputContextState: app.output?.contextState,
            summary: app.summary?.reason, routes: appRoutes,
          },
          runtime: {
            routeCount: runtime.routeCount, inputContextState: runtime.inputContextState,
            outputContextState: runtime.outputContextState, elementEventTotals: ev,
            elementPauseCount: runtime.elementPauseCount, elementTransitions: runtime.elementTransitions,
            routeCounters: runtime.routeCounters, liveTracks: runtime.liveTracks, dormantSendTransceivers: runtime.dormantSendTransceivers,
            deviceCount: (runtime.devices || []).length,
            peerCount: (runtime.peers || []).length, selectedOutputLabel: runtime.selectedOutputLabel || '',
            elements, routeSignals, userAgent: runtime.userAgent || '', visibility: runtime.visibility,
          },
          rtp: {
            error: rtp.error, inbound, outbound, remoteInboundCount: remoteInbound.length, remoteInbound,
            candidatePairs: (rtp.candidatePairs || []).length, rawUp: rtp.raw?.up?.length || 0,
            rawDown: rtp.raw?.down?.length || 0, codecs: (rtp.codecs || []).map(c => `${c.mimeType}/${c.channels}`),
            sdp: rtp.sdp, rawCandidates: [...(rtp.raw?.down || []), ...(rtp.raw?.up || [])].filter(row => row.type === 'local-candidate' || row.type === 'remote-candidate').map(row => ({ type: row.type, address: row.address, ip: row.ip, relatedAddress: row.relatedAddress, candidateType: row.candidateType })),
          },
          scope: { productionTouched: bundle.productionTouched, realListening: bundle.realListening, privacy: bundle.privacy, unverified: bundle.unverified, sampling: bundle.sampling },
          checks: {
            textLength: text.length, routePauseTotal,
            versionHeader: text.includes('网页音频诊断版 v18-schema3') && text.includes('web-v18-schema3'),
            rtpHeader: text.includes('===== WebRTC 音频 RTP 统计'),
            summaryLine: text.includes(`关键摘要: AudioContext 输出=${app.output?.state} · 输入=${runtime.inputContextState} · route 数量=${app.activeRoutes} · audio 元素事件 pause/playing/ended/error=${ev.pause || 0}/${ev.playing || 0}/${ev.ended || 0}/${ev.error || 0}`),
            scopeLine: text.includes('诊断范围: schema=3 · productionTouched=false · realListening=false · 已脱敏=true'),
            transitionLine: text.includes('元素暂停/恢复配对: pause='),
            routeCountersLine: text.includes('route 计数: 创建='),
            inboundHeader: text.includes('入站音频（远端 → 本机）'),
            outboundHeader: text.includes('出站音频（本机 → 远端）'),
            localSignalLine: text.includes('本机路由实测信号（复用现有 AnalyserNode；非 RTP audioLevel）'),
            unverifiedLine: text.includes('未验证范围（本诊断不代表以下项目已验收）'),
            deltaLine: text.includes('Δ窗口:'),
            fieldLabels,
            rtpReadError: text.includes('RTP 读取错误'),
          },
          sdpAudioLevel,
        };
        return { summary, full: wantFull ? bundle : null };
      }, i === 0);
      result.clients[i].diagnostics = diagCapture.summary;
      if (i === 0 && diagCapture.full) {
        mkdirSync(path.dirname(diagnosticsOut), { recursive: true });
        const redacted = redactNonLoopbackAddresses(diagCapture.full);
        const fullJson = JSON.stringify(redacted.bundle, null, 2) + '\n';
        writeFileSync(diagnosticsOut, fullJson, 'utf8');
        result.diagnostics = {
          client: spec.name,
          file: path.relative(workspace, diagnosticsOut).replace(/\\/g, '/'),
          bytes: Buffer.byteLength(fullJson),
          redactedNonLoopbackAddresses: redacted.count,
          note: 'Full in-app v18 schema 3 diagnostics bundle from QA-T1 after real SFU audio flowed. Includes raw getStats rows with all IP/candidate address values redacted by the app; peer names and ids are aliases (成员N); device labels/ids are aliases/redacted; no raw audio, credentials, room code or local paths. A Node-side defense-in-depth redactor runs before writing.',
        };
      }
    }

    // --- assertions ---
    const cs = result.clients;
    const allFacts = cs.map(c => c.measurements.facts);
    assert('all five clients joined the same local SFU room with 5 peers',
      cs.length === 5 && allFacts.every(f => f.peerCount === 5 && f.selfId && f.room.code === 'present'),
      cs.map(c => `${c.name}:peers=${c.measurements.facts.peerCount}`).join(', '));
    assert('all five clients have both PeerConnections connected and own mic live',
      allFacts.every(f => f.upState === 'connected' && f.downState === 'connected' && f.selfMic && f.selfTrackState === 'live' && f.selfProcessor),
      allFacts.map(f => `${f.upState}/${f.downState}/mic:${f.selfMic}/${f.selfTrackState}`).join(', '));
    assert('every client has 4 active remote mic routes with playing anchors and output running',
      allFacts.every(f => f.activeRoutes === 4 && f.outputState === 'running' && f.remotes.length === 4
        && f.remotes.every(r => r.mic && r.trackState === 'live' && r.route && r.anchorPaused === false && r.anchorMuted === true)),
      allFacts.map(f => `${f.activeRoutes}/${f.outputState}`).join(', '));
    assert('every remote mic track is consumed by exactly ONE app MediaStreamSource (its route)',
      allFacts.every(f => f.remotes.every(r => r.sources === 1 && r.routeSources === 1 && r.otherSources === 0 && r.liveSources === 1)),
      JSON.stringify(allFacts.map(f => f.remotes.map(r => `${r.name}:${r.sources}/${r.routeSources}/${r.otherSources}`))));
    assert('whole room per client has exactly 5 app MediaStreamSources (4 routes + 1 input capture), 0 MediaElementSource, no duplicate speech-meter sources',
      allFacts.every(f => f.appSourcesCreated === 5 && f.nonRouteSources === 1 && f.mediaElementSources === 0),
      allFacts.map(f => `created=${f.appSourcesCreated},nonRoute=${f.nonRouteSources},mediaElement=${f.mediaElementSources}`).join('; '));
    assert('own outgoing mic track has no secondary WebAudio MediaStreamSource on any client',
      allFacts.every(f => f.selfTrackSources === 0), JSON.stringify(allFacts.map(f => f.selfTrackSources)));
    assert('all four routes per client reuse a route-level speech AnalyserNode in the same output AudioContext',
      allFacts.every(f => f.remotes.every(r => r.hasSpeechAnalyser && r.analyserSameCtx && r.routeSourceKind === 'MediaStreamAudioSourceNode')),
      JSON.stringify(allFacts.map(f => f.remotes.map(r => `${r.name}:${r.hasSpeechAnalyser}/${r.analyserSameCtx}/${r.routeSourceKind}`))));
    assert('talking halo is active for remote talkers and dark for quiet open mics on every client',
      allFacts.every(f => f.remotes.every(r => r.speaking === r.name.startsWith('QA-T') && r.talkClass === r.name.startsWith('QA-T'))),
      JSON.stringify(allFacts.map(f => f.remotes.map(r => `${r.name}:${r.speaking}/${r.talkClass}`))));
    assert('all remote mics on every client were raised to 200% (targetGain=2, GainNode≈2)',
      allFacts.every(f => f.remotes.every(r => r.level === 2 && r.targetGain === 2 && Math.abs(r.gainNodeValue - 2) < 0.15)),
      JSON.stringify(allFacts.map(f => f.remotes.map(r => Number(r.gainNodeValue))))); 
    assert('each client actually hears the remote talker route at 200% (per-route RMS > 0.02)',
      cs.every(c => c.measurements.routeMeasures.length >= 1 && c.measurements.routeMeasures.every(m => m.ok && m.rms > 0.02 && Math.abs(m.gainValue - 2) < 0.15)),
      cs.map(c => `${c.name}:[${c.measurements.routeMeasures.map(m => m.rms == null ? 'err' : m.rms.toFixed(4)).join(',')}]`).join(' '));
    assert('quiet open mics stay near-silent at 200% (remote route RMS < 0.02)',
      cs.every(c => c.measurements.allRouteMeasures.filter(m => !m.name.startsWith('QA-T')).every(m => m.ok && m.rms < 0.02)),
      cs.map(c => `${c.name}:[${c.measurements.allRouteMeasures.filter(m => !m.name.startsWith('QA-T')).map(m => m.rms == null ? 'err' : m.rms.toFixed(4)).join(',')}]`).join(' '));
    assert('each client receives real inbound audio RTP streams from the SFU',
      allFacts.every(f => f.inbound && f.inbound.audioStreams >= 1 && f.inbound.packetsReceived > 0),
      allFacts.map(f => `${f.inbound?.audioStreams}str/${f.inbound?.packetsReceived}pkt`).join(', '));
    assert('each client master output is continuously audible with no quiet/glitch windows, peak < 1.0, RMS > 0.02',
      cs.every(c => {
        const m = c.measurements.continuity;
        return m && !m.error && m.windows >= 10 && m.quietWindows === 0 && m.finalPeak < 1.0 && m.meanRms > 0.02;
      }),
      cs.map(c => { const m = c.measurements.continuity || {}; return `${c.name}:q=${m.quietWindows}/${m.windows},mean=${m.meanRms},peak=${m.finalPeak}`; }).join(' '));
    assert('no page/application errors on any client',
      allFacts.every(f => (f.auditErrors || []).length === 0 && (f.pageExceptions || []).length === 0),
      JSON.stringify({ audit: allFacts.map(f => f.auditErrors), exceptions: allFacts.map(f => f.pageExceptions) }));
    assert('no local SFU/proxy transport errors captured',
      proxyErrors.length === 0, proxyErrors.slice(0, 3).join('; '));

    // --- v18 schema 3 in-app diagnostics assertions (real RTP through the SFU) ---
    const diags = cs.map(c => c.diagnostics || {});
    const requiredInboundKeys = ['peerName', 'peerId', 'trackIdentifier', 'trackKind', 'packetsReceived', 'packetsLost', 'bytesReceived', 'jitter', 'jitterMs', 'jitterBufferDelay', 'jitterBufferEmittedCount', 'jitterBufferDelayAvgMs', 'concealedSamples', 'silentConcealedSamples', 'concealmentEvents', 'audioLevel', 'windowDelta'];
    const requiredOutboundKeys = ['senderKind', 'mid', 'packetsSent', 'bytesSent', 'retransmittedPacketsSent', 'nackCount', 'targetBitrate', 'windowDelta'];
    const requiredTextLabels = ['packetsLost=', 'jitter=', 'jitterBufferDelay=', 'jitterBufferDelayAvgMs=', 'concealedSamples=', 'silentConcealedSamples=', 'concealmentEvents=', 'audioLevel=', 'bytesReceived=', 'bytesSent=', 'packetsSent=', 'packetsReceived=', 'Δ窗口:'];
    assert('v18 schema 3 diagnostics bundle present on all five clients (kind, version, cache, scope, privacy, unverified; productionTouched=false, realListening=false)',
      diags.every(d => d.schema === 3 && d.kind === 'soundisle-web-audio-diagnostics' && d.version === 'web-v18-schema3' && d.cacheVersion === '20270101-schema3'
        && d.scope?.productionTouched === false && d.scope?.realListening === false
        && d.scope?.privacy?.sanitized === true && Array.isArray(d.scope?.unverified) && d.scope.unverified.length >= 3
        && !JSON.stringify(d).includes('QA-')),
      diags.map(d => `${d.version}/${d.cacheVersion}/schema=${d.schema}/privacy=${JSON.stringify(d.scope?.privacy)}`).join(', '));
    assert('v18 diagnostics on every client report 4 routes, running input+output AudioContext, 4 playing muted anchors, zero active screen/sound tracks and allowed dormant send transceivers',
      diags.every(d => d.app?.activeRoutes === 4 && d.runtime?.routeCount === 4 && d.runtime?.outputContextState === 'running' && d.runtime?.inputContextState === 'running'
        && d.app?.outputState === 'running' && d.runtime?.elements?.length === 4 && d.runtime.elements.every(e => e.paused === false && e.muted === true)
        && typeof d.runtime?.elementPauseCount === 'number' && d.runtime?.elementEventTotals?.pause === d.runtime.elementPauseCount
        && d.checks?.routePauseTotal === d.runtime.elementPauseCount && d.app?.routes?.every(r => r.contextState === 'running' && r.playFailures === 0 && r.mediaElementSource === false)
        && d.app?.routes?.every(r => r.kind === 'mic') && d.runtime?.liveTracks?.mic === true && d.runtime?.liveTracks?.screen === false && d.runtime?.liveTracks?.sound === false
        && d.runtime?.dormantSendTransceivers?.sound === true && d.runtime?.dormantSendTransceivers?.screen === true),
      JSON.stringify(diags.map(d => ({
        name: d.selfName, routes: d.app?.activeRoutes, runtimeRoutes: d.runtime?.routeCount, input: d.runtime?.inputContextState,
        output: d.runtime?.outputContextState, outputs: d.runtime?.elements?.map(e => e.paused), pauses: d.runtime?.elementPauseCount,
        routePauses: d.checks?.routePauseTotal, totals: d.runtime?.elementEventTotals, liveTracks: d.runtime?.liveTracks, dormant: d.runtime?.dormantSendTransceivers,
      }))));
    assert('v18 schema 3 transitions/route counters/window sampling are consistent (seeded sample then measured sample with deltas)',
      diags.every(d => d.runtime?.elementTransitions && typeof d.runtime.elementTransitions.pause === 'number' && typeof d.runtime.elementTransitions.resume === 'number'
        && d.runtime.elementTransitions.pause === 0 && d.runtime.elementTransitions.resume === 0 && d.runtime.elementTransitions.currentlyPaused === 0
        && d.runtime.elementTransitions.windowDelta?.pause === 0 && d.runtime.elementTransitions.windowDelta?.resume === 0
        && d.runtime?.routeCounters && ['created', 'replaced', 'released', 'active'].every(k => typeof d.runtime.routeCounters[k] === 'number')
        && d.runtime.routeCounters.created - d.runtime.routeCounters.released === d.runtime.routeCounters.active
        && d.runtime.routeCounters.replaced === 0
        && d.runtime.routeCounters.windowDelta && ['created', 'replaced', 'released', 'active'].every(k => typeof d.runtime.routeCounters.windowDelta[k] === 'number' && d.runtime.routeCounters.windowDelta[k] === 0)
        && d.scope?.sampling?.firstSample === false && typeof d.scope.sampling.windowMs === 'number' && d.scope.sampling.windowMs > 0
        && typeof d.rtp?.sdp?.audioLevelOffered === 'boolean' && typeof d.rtp?.sdp?.audioLevelNegotiated === 'boolean'),
      JSON.stringify(diags.map(d => ({ name: d.selfName, transitions: d.runtime?.elementTransitions, routeCounters: d.runtime?.routeCounters, sampling: d.scope?.sampling, sdp: d.rtp?.sdp }))));
    assert('v18 local route signal (existing speech AnalyserNode, no new source) shows expected number of speakers audible and quiet open-mic routes near-silent at 200%, with privacy aliases',
      diags.every((d, i) => {
        const sigs = d.runtime?.routeSignals || [];
        const expectedSpeakers = SPECS.filter((s, idx) => s.role === 'talker' && idx !== i).length;
        const speaking = sigs.filter(s => s.speaking === true);
        const quiet = sigs.filter(s => s.speaking === false);
        return sigs.length === 4 && speaking.length === expectedSpeakers && quiet.length === 4 - expectedSpeakers
          && sigs.every(s => s.kind === 'mic' && typeof s.rms === 'number' && typeof s.peak === 'number' && typeof s.rmsDb === 'number' && /^成员\d+$/.test(s.peerName || '') && /^成员\d+-mic$/.test(s.routeId || ''))
          && speaking.every(s => s.rms > 0.02) && quiet.every(s => s.rms < 0.02);
      }),
      JSON.stringify(diags.map((d, i) => ({ name: cs[i].name, signals: d.runtime?.routeSignals?.map(s => `${s.peerName}:${s.rms}/${s.speaking}`) }))));
    assert('v18 diagnostics on every client include 4 inbound audio streams with required schema 3 fields (silentConcealedSamples, jitterBufferDelayAvgMs, window deltas), privacy aliases and no read error',
      diags.every(d => d.rtp?.error === null && Array.isArray(d.rtp?.inbound) && d.rtp.inbound.length === 4
        && d.rtp.inbound.every(x => requiredInboundKeys.every(k => Object.prototype.hasOwnProperty.call(x, k))
          && /^成员\d+$/.test(x.peerName || '') && /^成员\d+$/.test(x.peerId || '') && /^track-\d+$/.test(x.trackIdentifier || '') && x.peerName !== d.selfName && x.trackKind === 'mic'
          && typeof x.packetsReceived === 'number' && x.packetsReceived > 0 && typeof x.bytesReceived === 'number' && x.bytesReceived > 0
          && typeof x.packetsLost === 'number' && typeof x.jitter === 'number' && typeof x.jitterMs === 'number'
          && typeof x.jitterBufferDelay === 'number' && x.jitterBufferDelay > 0 && x.jitterBufferEmittedCount > 0 && typeof x.jitterBufferDelayAvgMs === 'number' && x.jitterBufferDelayAvgMs > 0
          && typeof x.concealedSamples === 'number' && typeof x.silentConcealedSamples === 'number' && typeof x.concealmentEvents === 'number' && (x.audioLevel === null || typeof x.audioLevel === 'number')
          && x.windowDelta && typeof x.windowDelta.packetsReceived === 'number' && x.windowDelta.packetsReceived > 0 && x.windowDelta.bytesReceived > 0
          && typeof x.windowDelta.silentConcealedSamples === 'number' && typeof x.windowDelta.jitterBufferDelayAvgMs === 'number')
        && new Set(d.rtp.inbound.map(x => x.peerName)).size === 4),
      JSON.stringify(diags.map(d => ({
        name: d.selfName, inbound: d.rtp?.inbound?.map(x => ({
          peer: x.peerName, kind: x.trackKind, pkts: x.packetsReceived, lost: x.packetsLost, bytes: x.bytesReceived,
          jitterMs: x.jitterMs, jbMs: x.jitterBufferDelayAvgMs, concealed: x.concealedSamples, silentConcealed: x.silentConcealedSamples,
          deltaPkts: x.windowDelta?.packetsReceived, audioLevel: x.audioLevel,
        })) || d.rtp?.error,
      }))));
    assert('v18 diagnostics on every client include outbound mic RTP with bytesSent/packetsSent/targetBitrate, window deltas, raw getStats rows and fully redacted candidate addresses',
      diags.every(d => Array.isArray(d.rtp?.outbound) && d.rtp.outbound.length >= 1
        && d.rtp.outbound.every(x => requiredOutboundKeys.every(k => Object.prototype.hasOwnProperty.call(x, k)))
        && d.rtp.outbound.some(x => x.senderKind === 'mic' && x.packetsSent > 0 && x.bytesSent > 0 && x.targetBitrate > 0 && x.windowDelta && x.windowDelta.packetsSent > 0 && x.windowDelta.bytesSent > 0)
        && d.rtp.rawUp > 0 && d.rtp.rawDown > 0 && d.rtp.candidatePairs > 0
        && (d.rtp.rawCandidates || []).every(c => (!c.address || c.address === '<redacted-ip>') && (!c.ip || c.ip === '<redacted-ip>') && (!c.relatedAddress || c.relatedAddress === '<redacted-ip>'))),
      JSON.stringify(diags.map(d => ({
        name: d.selfName, rawUp: d.rtp?.rawUp, rawDown: d.rtp?.rawDown, candidates: d.rtp?.candidatePairs, rawCandidates: d.rtp?.rawCandidates?.slice(0, 2),
        mic: d.rtp?.outbound?.filter(x => x.senderKind === 'mic').map(x => ({ packets: x.packetsSent, bytes: x.bytesSent, bitrate: x.targetBitrate, nack: x.nackCount, retrans: x.retransmittedPacketsSent, deltaBytes: x.windowDelta?.bytesSent })),
        allSenderKinds: d.rtp?.outbound?.map(x => x.senderKind),
      }))));
    assert('v18 diagnostics text on every client contains base diagnostics + RTP summary, schema-3 scope/transitions/route counters, unverified scope and all requested metric labels',
      diags.every(d => d.checks?.versionHeader && d.checks.rtpHeader && d.checks.summaryLine && d.checks.scopeLine && d.checks.transitionLine && d.checks.routeCountersLine && d.checks.inboundHeader && d.checks.outboundHeader && d.checks.localSignalLine && d.checks.unverifiedLine && d.checks.deltaLine
        && d.checks.rtpReadError === false && requiredTextLabels.every(k => d.checks.fieldLabels?.includes(k))
        && d.checks.textLength > 3000),
      JSON.stringify(diags.map(d => ({ name: d.selfName, checks: d.checks }))));
    const fullDiagnosticsText = existsSync(diagnosticsOut) ? readFileSync(diagnosticsOut, 'utf8') : '';
    assert('v18 full QA-T1 schema 3 bundle written with privacy sanitization: no synthetic peer names, IPs or local paths; raw rows retained and address fields redacted',
      result.diagnostics && result.diagnostics.client === 'QA-T1' && result.diagnostics.bytes > 10000 && existsSync(diagnosticsOut)
        && !fullDiagnosticsText.includes('QA-')
        && !/(?<![\d.])(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(?:25[0-5]|2[0-4]\d|1?\d?\d)(?![\d.])/.test(fullDiagnosticsText)
        && !/[A-Za-z]:\\|\/Users\/|\/home\/|\/tmp\//.test(fullDiagnosticsText)
        && !/[0-9A-Fa-f]{8,}-(?:mic|sound|screen)/.test(fullDiagnosticsText)
        && !/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i.test(fullDiagnosticsText)
        && /"trackIdentifier": "track-\d+"/.test(fullDiagnosticsText)
        && !/(?:usernameFragment|iceLocalUsernameFragment|iceRemoteUsernameFragment)": "(?!<redacted-ice-ufrag>)/.test(fullDiagnosticsText)
        && (fullDiagnosticsText.includes('<redacted-ip>') || fullDiagnosticsText.includes('<redacted-non-loopback>')),
      JSON.stringify({ ...result.diagnostics, peerNameFound: fullDiagnosticsText.includes('QA-'), rawRows: fullDiagnosticsText.includes('"type": "inbound-rtp"') }));

    const failed = result.assertions.filter(a => !a.ok).map(a => a.name);
    result.summary = {
      ok: failed.length === 0, assertions: result.assertions.length, failed: failed.length, failedNames: failed,
      clients: cs.length, talkers: SPECS.filter(s => s.role === 'talker').map(s => s.name),
      quietOpenMics: SPECS.filter(s => s.role === 'quiet').map(s => s.name),
      perRouteRms: cs.map(c => ({ name: c.name, talkerRms: c.measurements.routeMeasures.map(m => m.rms), talkerGain: c.measurements.routeMeasures.map(m => m.gainValue), allRoutes: c.measurements.allRouteMeasures.map(m => ({ name: m.name, rms: m.rms, peak: m.peak, gain: m.gainValue })) })),
      continuity: cs.map(c => ({ name: c.name, ...c.measurements.continuity })),
      totalAppSources: allFacts.map((f, i) => ({ name: cs[i].name, created: f.appSourcesCreated, nonRoute: f.nonRouteSources, mediaElement: f.mediaElementSources })),
      inbound: allFacts.map(f => f.inbound),
      pageErrors: allFacts.map(f => ({ audit: f.auditErrors, exceptions: f.pageExceptions })),
      diagnostics: {
        file: result.diagnostics,
        perClient: diags.map((d, i) => ({
          name: cs[i].name,
          outputContext: d.runtime?.outputContextState,
          inputContext: d.runtime?.inputContextState,
          routeCount: d.app?.activeRoutes,
          elementEventTotals: d.runtime?.elementEventTotals,
          elementTransitions: d.runtime?.elementTransitions,
          elementPauseCount: d.runtime?.elementPauseCount,
          currentPausedElements: (d.runtime?.elements || []).filter(e => e.paused).length,
          routeCounters: d.runtime?.routeCounters,
          sampling: d.scope?.sampling,
          productionTouched: d.scope?.productionTouched,
          realListening: d.scope?.realListening,
          privacy: d.scope?.privacy,
          unverified: d.scope?.unverified?.map(u => u.id),
          inboundStreams: d.rtp?.inbound?.length,
          inboundPackets: (d.rtp?.inbound || []).reduce((n, x) => n + (x.packetsReceived || 0), 0),
          inboundLost: (d.rtp?.inbound || []).reduce((n, x) => n + (x.packetsLost || 0), 0),
          inboundBytes: (d.rtp?.inbound || []).reduce((n, x) => n + (x.bytesReceived || 0), 0),
          concealedSamples: (d.rtp?.inbound || []).reduce((n, x) => n + (x.concealedSamples || 0), 0),
          silentConcealedSamples: (d.rtp?.inbound || []).reduce((n, x) => n + (x.silentConcealedSamples || 0), 0),
          audioLevels: (d.rtp?.inbound || []).map(x => x.audioLevel),
          maxJitterMs: Math.max(...(d.rtp?.inbound || []).map(x => (x.jitter || 0) * 1000), 0),
          maxJitterBufferDelayMs: Math.max(...(d.rtp?.inbound || []).map(x => x.jitterBufferDelay && x.jitterBufferEmittedCount ? x.jitterBufferDelay / x.jitterBufferEmittedCount * 1000 : 0), 0),
          windowDeltaPackets: (d.rtp?.inbound || []).reduce((n, x) => n + (x.windowDelta?.packetsReceived || 0), 0),
          windowDeltaSilentConcealed: (d.rtp?.inbound || []).reduce((n, x) => n + (x.windowDelta?.silentConcealedSamples || 0), 0),
          outboundMic: (d.rtp?.outbound || []).filter(x => x.senderKind === 'mic').map(x => ({ packetsSent: x.packetsSent, bytesSent: x.bytesSent, targetBitrate: x.targetBitrate })),
          remoteInboundReports: d.rtp?.remoteInboundCount,
          rawStatsRows: { up: d.rtp?.rawUp, down: d.rtp?.rawDown },
          routeSignals: d.runtime?.routeSignals,
          sdpAudioLevel: d.rtp?.sdp,
          textLength: d.checks?.textLength,
        })),
      },
    };
    log('all assertions evaluated:', result.summary.ok ? 'PASS' : 'FAIL', `${result.assertions.filter(a => a.ok).length}/${result.assertions.length}`);
  } catch (e) {
    result.errors.push(String(e.stack || e));
    result.summary = { ok: false, error: String(e.message || e) };
    console.error('E2E ERROR:', e.stack || e);
    if (serverLog) console.error('--- local SFU log tail ---\n' + serverLog.slice(-1800));
    for (const p of pages) {
      try { console.error('page exceptions:', JSON.stringify(p.exceptions.slice(-3))); } catch {}
    }
  } finally {
    // Close browser clients first: their keep-alive HTTP + upgraded WebSocket
    // sockets otherwise keep the local front door from finishing close().
    for (const chrome of chromes.reverse()) await chrome.close().catch(() => {});
    if (serverProc) await killProc(serverProc).catch(() => {});
    if (proxy) {
      try { proxy.closeAllConnections?.(); } catch {}
      await Promise.race([
        new Promise(resolve => { try { proxy.close(() => resolve()); } catch { resolve(); } }),
        sleep(5000),
      ]);
      try { proxy.closeAllConnections?.(); } catch {}
    }
    if (tempDir && !keepTemp) await rm(tempDir, { recursive: true, force: true, maxRetries: 6, retryDelay: 150 }).catch(() => {});
  }
  result.finishedAt = new Date().toISOString();
  await mkdir(path.dirname(outPath), { recursive: true });
  writeFileSync(outPath, JSON.stringify(result, null, 2) + '\n', 'utf8');
  log('wrote', outPath);
  process.exitCode = result.summary?.ok ? 0 : 1;
}

// This function is serialized into the page, so it must not close over Node locals.
async function evalFn(page, fn, ...args) {
  return page.evaluate(`(${fn.toString()}).apply(null, ${JSON.stringify(args)})`);
}
// The full diagnostics copy retains raw getStats rows for review, but local LAN /
// proxy candidate addresses are not needed in Git evidence. Keep loopback values
// (and empty placeholders) as-is and redact every other candidate address/ip and
// related address field. No tokens/SDP are present in the app bundle.
function redactNonLoopbackAddresses(bundle) {
  const copy = JSON.parse(JSON.stringify(bundle));
  let count = 0;
  const loopback = new Set(['', '127.0.0.1', '::1', '[::1]', '<redacted-ip>', '<redacted-non-loopback>']);
  const walk = value => {
    if (!value || typeof value !== 'object') return;
    for (const [key, v] of Object.entries(value)) {
      if (['address', 'ip', 'relatedAddress', 'relatedIp'].includes(key) && typeof v === 'string') {
        if (!loopback.has(v)) { value[key] = '<redacted-non-loopback>'; count++; }
      } else if (v && typeof v === 'object') walk(v);
    }
  };
  walk(copy);
  return { bundle: copy, count };
}
async function waitPage(page, fn, label, timeoutMs = 15000) {
  const start = Date.now();
  let lastError = '';
  while (Date.now() - start < timeoutMs) {
    try {
      if (await page.evaluate(`(${fn.toString()}).apply(null, [])`)) return true;
    } catch (e) { lastError = e.message; }
    await delay(100);
  }
  throw new Error(`Timed out waiting for ${label}${lastError ? `: ${lastError}` : ''}`);
}

await main();
