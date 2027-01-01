// Phase 3 soak telemetry helpers: process-tree RSS/private/CPU, host RAM/CPU,
// 5 s RTP sampler and 5 min GC/heap/object checks.
//
// Test-only instrumentation for WEB-SOAK-30M / WEB-SMOKE-MINI. Pure Node
// built-ins + Windows PowerShell Get-CimInstance (no native modules, no
// usernames/paths/command lines captured). PID numbers are kept only as numeric
// evidence for our own processes; process names are the executable basenames.
//
// Everything here is read-only: no app/SFU/UDP/AEC/bitrate changes, no kills,
// no external network access.
import os from 'node:os';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
const sleep = ms => new Promise(r => setTimeout(r, ms));

export const TELEMETRY_INTERVAL_MS_DEFAULT = 10000;
export const RTP_INTERVAL_MS_DEFAULT = 5000;
export const RTP_FIELDS = Object.freeze([
  'packetsReceived', 'bytesReceived', 'packetsLost', 'concealedSamples', 'silentConcealedSamples',
  'concealmentEvents', 'jitterMs', 'jitterBufferDelayAvgMs', 'outboundPackets', 'outboundBytes', 'inboundStreams',
]);

const r2 = v => (typeof v === 'number' && Number.isFinite(v) ? Number(v.toFixed(2)) : (v ?? null));
const r3 = v => (typeof v === 'number' && Number.isFinite(v) ? Number(v.toFixed(3)) : (v ?? null));
const mb = bytes => r2((Number(bytes) || 0) / 1048576);

// ---------------------------------------------------------------------------
// Pure helpers (unit-tested in tests/soak-helpers.test.mjs)
// ---------------------------------------------------------------------------

// Least-squares linear slope over [{t(ms), y}] → MB/min (or units/min).
export function slopePerMinute(points) {
  const pts = (points || []).filter(p => typeof p?.t === 'number' && typeof p?.y === 'number' && Number.isFinite(p.y));
  if (pts.length < 2) return null;
  const t0 = pts[0].t;
  const xs = pts.map(p => (p.t - t0) / 60000);
  const ys = pts.map(p => p.y);
  const n = xs.length;
  const mx = xs.reduce((a, b) => a + b, 0) / n;
  const my = ys.reduce((a, b) => a + b, 0) / n;
  let sxx = 0, sxy = 0, syy = 0;
  for (let i = 0; i < n; i++) { const dx = xs[i] - mx; const dy = ys[i] - my; sxx += dx * dx; sxy += dx * dy; syy += dy * dy; }
  if (sxx === 0) return null;
  const slope = sxy / sxx;
  const r2v = syy === 0 ? 1 : (sxy * sxy) / (sxx * syy);
  return { slopePerMinute: r3(slope), r2: r3(r2v), first: r3(ys[0]), last: r3(ys[n - 1]), delta: r3(ys[n - 1] - ys[0]), min: r3(Math.min(...ys)), max: r3(Math.max(...ys)) };
}

// Sequential increase ratio and a flag for suspected monotonic growth. This is
// an observation flag, not a pass/fail memory threshold: the plan requires
// >=3 baseline calibrations before any RSS/heap threshold is written. Active
// graph/object/DOM growth is checked separately as a hard failure.
export function detectMonotonicGrowth(points, { minIncreaseRatio = 0.8, minNetDelta = 8 } = {}) {
  const pts = (points || []).filter(p => typeof p?.t === 'number' && typeof p?.y === 'number' && Number.isFinite(p.y));
  if (pts.length < 3) return { suspected: false, increaseRatio: null, netDelta: null, steps: 0 };
  let inc = 0;
  for (let i = 1; i < pts.length; i++) if (pts[i].y > pts[i - 1].y + 1e-9) inc++;
  const steps = pts.length - 1;
  const increaseRatio = r3(inc / steps);
  const netDelta = r3(pts[pts.length - 1].y - pts[0].y);
  return { suspected: increaseRatio >= minIncreaseRatio && netDelta >= minNetDelta, increaseRatio, netDelta, steps };
}

export function parseProcessTable(text) {
  const rows = [];
  for (const line of String(text || '').split(/\r?\n/)) {
    const parts = line.trim().split('|');
    if (parts.length < 7) continue;
    const pid = Number(parts[0]), ppid = Number(parts[1]);
    if (!Number.isFinite(pid) || !Number.isFinite(ppid)) continue;
    const ws = Number(parts[3]) || 0, priv = Number(parts[4]) || 0;
    const user = Number(parts[5]) || 0, kern = Number(parts[6]) || 0;
    rows.push({ pid, ppid, name: parts[2] || '', ws, priv, cpuSec: (user + kern) / 1e7 });
  }
  return rows;
}

// Aggregate a root PID + all descendants into one process-tree group.
export function aggregateTree(rows, rootPids, { includeDescendants = true } = {}) {
  const byPid = new Map();
  const byParent = new Map();
  for (const r of rows) {
    byPid.set(r.pid, r);
    if (!byParent.has(r.ppid)) byParent.set(r.ppid, []);
    byParent.get(r.ppid).push(r);
  }
  const seen = new Set();
  const queue = [];
  for (const pid of rootPids) {
    const n = Number(pid);
    // Only walk a tree whose root process is actually present in the snapshot;
    // a missing root must not accidentally adopt an unrelated orphan process.
    if (Number.isFinite(n) && n > 0 && !seen.has(n) && byPid.has(n)) { seen.add(n); queue.push(n); }
  }
  let ws = 0, priv = 0, cpuSec = 0, matched = 0;
  while (queue.length) {
    const pid = queue.shift();
    const row = byPid.get(pid);
    if (row) { ws += row.ws; priv += row.priv; cpuSec += row.cpuSec; matched++; }
    if (includeDescendants) {
      for (const child of (byParent.get(pid) || [])) {
        if (!seen.has(child.pid)) { seen.add(child.pid); queue.push(child.pid); }
      }
    }
  }
  return { count: matched, rssMB: mb(ws), privateMB: mb(priv), cpuSeconds: r3(cpuSec) };
}

const PS_SCRIPT = [
  "$ErrorActionPreference='Stop'",
  '[Console]::OutputEncoding=[System.Text.UTF8Encoding]::new($false)',
  '$p=Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,Name,WorkingSetSize,PrivatePageCount,UserModeTime,KernelModeTime',
  'foreach($x in $p){ \'{0}|{1}|{2}|{3}|{4}|{5}|{6}\' -f $x.ProcessId,$x.ParentProcessId,$x.Name,$x.WorkingSetSize,$x.PrivatePageCount,$x.UserModeTime,$x.KernelModeTime }',
].join('; ');

export async function readProcessTable({ timeoutMs = 8000 } = {}) {
  const { stdout } = await execFileAsync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', PS_SCRIPT], { timeout: timeoutMs, windowsHide: true, maxBuffer: 4 * 1024 * 1024 });
  return parseProcessTable(stdout);
}

// ---------------------------------------------------------------------------
// Host + process-tree telemetry sampler (every ~10 s)
// ---------------------------------------------------------------------------

export class SoakTelemetry {
  constructor({ env, intervalMs = TELEMETRY_INTERVAL_MS_DEFAULT, sanitize = s => String(s || '') } = {}) {
    this.env = env;
    this.intervalMs = intervalMs;
    this.sanitize = sanitize;
    this.samples = [];
    this.errors = [];
    this.startedAt = 0;
    this.running = false;
    this._loopPromise = null;
    this._prevCpus = null;
    this._prevCpuAt = 0;
    this._prevGroups = null;
    this._prevSampleAt = 0;
    this._roots = null;
  }

  _rootsNow() {
    const env = this.env;
    const r = {
      sfu: env.sfu?.proc?.pid ?? null,
      node: process.pid,
      chrome: {},
    };
    for (const c of (env.clients || [])) r.chrome[c.id] = c.chrome?.proc?.pid ?? null;
    return r;
  }

  _hostCpuPct() {
    const cur = os.cpus();
    let idle = 0, total = 0;
    if (this._prevCpus) {
      for (let i = 0; i < Math.min(cur.length, this._prevCpus.length); i++) {
        const t1 = this._prevCpus[i].times, t2 = cur[i].times;
        const sum1 = t1.user + t1.nice + t1.sys + t1.idle + t1.irq, sum2 = t2.user + t2.nice + t2.sys + t2.idle + t2.irq;
        total += sum2 - sum1; idle += t2.idle - t1.idle;
      }
    }
    this._prevCpus = cur;
    return total > 0 ? r2(100 * (1 - idle / total)) : null;
  }

  async sample() {
    const now = Date.now();
    const elapsedMs = now - this.startedAt;
    if (!this._roots) this._roots = this._rootsNow();
    const roots = this._roots;
    const hostCpu = this._hostCpuPct();
    const total = os.totalmem(), free = os.freemem();
    let rows = [];
    let procError = null;
    try {
      rows = await readProcessTable();
    } catch (e) {
      procError = this.sanitize(e?.message || e).slice(0, 160);
      if (this.errors.length < 8) this.errors.push({ at: elapsedMs, kind: 'process-query-failed', message: procError });
    }
    const wallSec = this._prevSampleAt ? (now - this._prevSampleAt) / 1000 : null;
    const groupFor = (pids, opts) => {
      const g = aggregateTree(rows, pids, opts);
      if (!g.count) return { count: 0, rssMB: null, privateMB: null, cpuSec: null, cpuPctOneCore: null };
      return { ...g, cpuPctOneCore: null };
    };
    const chrome = {};
    for (const [cid, pid] of Object.entries(roots.chrome)) chrome[cid] = groupFor([pid]);
    const sfu = groupFor([roots.sfu]);
    // Node is recorded as the telemetry process ONLY: its children are the
    // Chrome/SFU trees already counted separately (counting descendants here
    // would double-count ~4 GB of Chrome RSS; caught in mini run10 evidence).
    const node = groupFor([roots.node], { includeDescendants: false });
    // CPU% per group from cumulative CPU seconds delta (one-core percentage).
    const allGroups = { chrome, sfu, node };
    const prev = this._prevGroups;
    if (prev && wallSec && wallSec > 0) {
      for (const [cid, g] of Object.entries(chrome)) {
        const p = prev.chrome?.[cid];
        g.cpuPctOneCore = p && p.cpuSec != null && g.cpuSec != null ? r2(Math.max(0, g.cpuSec - p.cpuSec) / wallSec * 100) : null;
      }
      for (const k of ['sfu', 'node']) {
        const g = allGroups[k], p = prev[k];
        g.cpuPctOneCore = p && p.cpuSec != null && g.cpuSec != null ? r2(Math.max(0, g.cpuSec - p.cpuSec) / wallSec * 100) : null;
      }
    }
    this._prevGroups = allGroups;
    this._prevSampleAt = now;
    const sample = {
      t: elapsedMs,
      at: new Date(now).toISOString(),
      host: { freeMB: Math.round(free / 1048576), totalMB: Math.round(total / 1048576), freePct: r2(free / total * 100), cpuBusyPct: hostCpu },
      chrome, sfu, node,
      ...(procError ? { procError: true } : {}),
    };
    this.samples.push(sample);
    return sample;
  }

  start() {
    if (this.running) return;
    this.running = true;
    this.startedAt = Date.now();
    this._prevCpus = os.cpus();
    this._roots = this._rootsNow();
    this._loopPromise = (async () => {
      // Immediate baseline sample at t≈0, then fixed-cadence samples.
      let nextAt = Date.now();
      while (this.running) {
        const s = Date.now();
        try { await this.sample(); } catch (e) { if (this.errors.length < 8) this.errors.push({ at: Date.now() - this.startedAt, kind: 'sample-failed', message: this.sanitize(e?.message || e).slice(0, 160) }); }
        nextAt += this.intervalMs;
        if (nextAt < Date.now()) nextAt = Date.now() + this.intervalMs;
        const wait = Math.max(0, nextAt - Date.now());
        if (wait > 0) await sleep(wait);
      }
    })();
  }

  async stop() {
    this.running = false;
    if (this._loopPromise) { try { await this._loopPromise; } catch {} }
    this._loopPromise = null;
  }

  _meta() {
    const r = this._rootsNow();
    return {
      intervalMs: this.intervalMs,
      roots: { sfuPid: r.sfu, nodePid: r.node, chromeBrowserPids: { ...r.chrome } },
      processQuery: 'powershell.exe -NoProfile Get-CimInstance Win32_Process (ProcessId/ParentProcessId/Name/WorkingSetSize/PrivatePageCount/UserModeTime/KernelModeTime); Chrome groups = each browser root + all descendants; SFU group = SFU root + descendants; node group = telemetry node process only (its Chrome/SFU children are NOT included — fixed after mini run10 showed node double-counting Chrome); no command lines, executable paths or usernames captured',
      measurementNote: 'RSS = sum of WorkingSetSize; private = sum of PrivatePageCount; CPU% per group = delta(UserModeTime+KernelModeTime)/(elapsed*1e7) → percent of one core (a multi-process Chrome tree can exceed 100). Host cpuBusyPct = os.cpus() delta between samples; first sample has null CPU.',
    };
  }
}

// Summarize telemetry samples: per-group start/peak/end/trend + monotonic flags,
// host min/max + sustained starvation, optional stage segments.
export function summarizeTelemetry(samples, { segments = [] } = {}) {
  const list = samples || [];
  const groupNames = ['chromeTotal', 'sfu', 'node'];
  const clientIds = list.length ? Object.keys(list[0].chrome || {}) : [];
  for (const id of clientIds) groupNames.push(`chrome:${id}`);
  const pickGroup = (s, name) => {
    if (name === 'chromeTotal') {
      const vals = Object.values(s.chrome || {});
      if (!vals.length) return null;
      const rss = vals.reduce((a, g) => a + (g.rssMB || 0), 0), priv = vals.reduce((a, g) => a + (g.privateMB || 0), 0);
      const cpu = vals.reduce((a, g) => a + (g.cpuPctOneCore || 0), 0);
      return { rssMB: r2(rss), privateMB: r2(priv), cpuPctOneCore: r2(cpu), count: vals.reduce((a, g) => a + (g.count || 0), 0) };
    }
    if (name.startsWith('chrome:')) return s.chrome?.[name.slice(7)] || null;
    return s[name] || null;
  };
  const series = {};
  for (const name of groupNames) {
    series[name] = list.map(s => ({ t: s.t, g: pickGroup(s, name) })).filter(x => x.g && x.g.rssMB != null);
  }
  const stat = (pts) => {
    if (!pts.length) return null;
    const vals = pts.map(p => p.y);
    return { start: r2(vals[0]), end: r2(vals[vals.length - 1]), min: r2(Math.min(...vals)), max: r2(Math.max(...vals)), peakAtMs: pts[vals.indexOf(Math.max(...vals))].t };
  };
  const out = { groups: {}, host: {}, segments: [], notes: [] };
  for (const name of groupNames) {
    const pts = series[name];
    if (!pts.length) continue;
    const rss = pts.map(p => ({ t: p.t, y: p.g.rssMB }));
    const priv = pts.map(p => ({ t: p.t, y: p.g.privateMB }));
    const cpu = pts.map(p => ({ t: p.t, y: p.g.cpuPctOneCore })).filter(p => typeof p.y === 'number');
    const cpuVals = cpu.map(p => p.y);
    const group = {
      samples: pts.length,
      count: { start: pts[0].g.count, end: pts[pts.length - 1].g.count, max: Math.max(...pts.map(p => p.g.count || 0)) },
      rssMB: { ...stat(rss), slopePerMinute: slopePerMinute(rss)?.slopePerMinute ?? null, r2: slopePerMinute(rss)?.r2 ?? null },
      privateMB: { ...stat(priv), slopePerMinute: slopePerMinute(priv)?.slopePerMinute ?? null, r2: slopePerMinute(priv)?.r2 ?? null },
      cpuPctOneCore: cpuVals.length ? { mean: r2(cpuVals.reduce((a, b) => a + b, 0) / cpuVals.length), max: r2(Math.max(...cpuVals)), end: r2(cpuVals[cpuVals.length - 1]) } : null,
      monotonic: {
        rss: detectMonotonicGrowth(rss, { minIncreaseRatio: 0.8, minNetDelta: 16 }),
        private: detectMonotonicGrowth(priv, { minIncreaseRatio: 0.8, minNetDelta: 16 }),
      },
    };
    out.groups[name] = group;
  }
  // host
  {
    const hs = list.map(s => s.host).filter(Boolean);
    if (hs.length) {
      const frees = hs.map(h => h.freeMB), cpus = hs.map(h => h.cpuBusyPct).filter(v => typeof v === 'number');
      out.host = {
        samples: hs.length,
        freeMB: { start: frees[0], end: frees[frees.length - 1], min: Math.min(...frees), max: Math.max(...frees) },
        freePctMin: Math.min(...hs.map(h => h.freePct ?? 100)),
        cpuBusyPct: cpus.length ? { mean: r2(cpus.reduce((a, b) => a + b, 0) / cpus.length), max: r2(Math.max(...cpus)), end: r2(cpus[cpus.length - 1]) } : null,
        totalMemMB: hs[0].totalMB,
      };
      // Sustained (>=3 consecutive samples) catastrophic guard observation.
      let runFree = 0, runCpu = 0, maxRunFree = 0, maxRunCpu = 0;
      for (const s of list) {
        const f = s.host?.freeMB, c = s.host?.cpuBusyPct;
        if (typeof f === 'number' && f < 150) { runFree++; maxRunFree = Math.max(maxRunFree, runFree); } else runFree = 0;
        if (typeof c === 'number' && c > 97) { runCpu++; maxRunCpu = Math.max(maxRunCpu, runCpu); } else runCpu = 0;
      }
      out.host.sustainedStarvation = { freeBelow150MBConsecutiveMax: maxRunFree, cpuAbove97PctConsecutiveMax: maxRunCpu, sustained: maxRunFree >= 3 || maxRunCpu >= 3 };
    }
  }
  // per-segment summaries
  for (const seg of segments) {
    const inside = list.filter(s => s.t >= seg.fromMs && s.t <= seg.toMs);
    if (!inside.length) { out.segments.push({ name: seg.name, fromMs: seg.fromMs, toMs: seg.toMs, samples: 0 }); continue; }
    const groups = {};
    for (const name of groupNames) {
      const pts = inside.map(s => ({ t: s.t, g: pickGroup(s, name) })).filter(x => x.g && x.g.rssMB != null);
      if (!pts.length) continue;
      const rss = pts.map(p => ({ t: p.t, y: p.g.rssMB }));
      const priv = pts.map(p => ({ t: p.t, y: p.g.privateMB }));
      const cpu = pts.map(p => p.g.cpuPctOneCore).filter(v => typeof v === 'number');
      groups[name] = {
        rssMB: { start: r2(rss[0].y), end: r2(rss[rss.length - 1].y), max: r2(Math.max(...rss.map(p => p.y))), slopePerMinute: slopePerMinute(rss)?.slopePerMinute ?? null, r2: slopePerMinute(rss)?.r2 ?? null },
        privateMB: { start: r2(priv[0].y), end: r2(priv[priv.length - 1].y), max: r2(Math.max(...priv.map(p => p.y))), slopePerMinute: slopePerMinute(priv)?.slopePerMinute ?? null },
        cpuPctOneCore: cpu.length ? { mean: r2(cpu.reduce((a, b) => a + b, 0) / cpu.length), max: r2(Math.max(...cpu)) } : null,
        monotonicRss: detectMonotonicGrowth(rss, { minIncreaseRatio: 0.8, minNetDelta: 8 }),
      };
    }
    out.segments.push({ name: seg.name, fromMs: seg.fromMs, toMs: seg.toMs, samples: inside.length, groups });
  }
  out.notes = [
    'RSS/private/heap growth is REPORTED with provenance; no hard RSS/heap threshold is applied in Phase 3 (plan §4.6 requires >=3 baseline calibrations before writing thresholds).',
    'Unbounded active route/source/context/DOM growth is a hard failure (checked in WEB-SOAK-* assertions and heap/object checkpoints).',
    'Chrome tree = browser process + all descendants (renderer/gpu/utility/etc.); SFU tree = SFU process; node = scheduler/telemetry process. PowerShell runs transiently and is excluded from node.',
  ];
  return out;
}

// ---------------------------------------------------------------------------
// RTP sampler (every ~5 s): raw down.getStats()/up.getStats(), compact
// per-client aggregates; per-stream detail is only stored on anomalies or for
// explicit impairment captures. Does NOT call diagnosticsFull(), so it does not
// advance the app diagnostics sampling window used by rounds.
// ---------------------------------------------------------------------------

export async function pageRtpCompact() {
  const out = { ok: true, inRoom: typeof room !== 'undefined' && !!room, rows: [], outRows: 0, outPackets: 0, outBytes: 0 };
  if (typeof down === 'undefined' || !down) { out.ok = false; out.rows = []; return out; }
  try {
    const byTrack = new Map();
    const peerNames = new Map();
    for (const p of peers.values()) {
      if (p === self) continue;
      peerNames.set(p.name, p.name);
      if (p.tracks?.mic?.id) byTrack.set(p.tracks.mic.id, { peerName: p.name, kind: 'mic' });
      if (p.tracks?.sound?.id) byTrack.set(p.tracks.sound.id, { peerName: p.name, kind: 'sound' });
    }
    const stats = await down.getStats();
    for (const s of stats.values()) {
      if (s.type !== 'inbound-rtp' || s.kind !== 'audio') continue;
      const meta = s.trackIdentifier ? byTrack.get(s.trackIdentifier) : null;
      out.rows.push({
        peerName: meta?.peerName || null, kind: meta?.kind || 'unknown', ssrc: s.ssrc ?? null,
        packetsReceived: s.packetsReceived ?? 0, packetsLost: s.packetsLost ?? 0, bytesReceived: s.bytesReceived ?? 0,
        jitter: typeof s.jitter === 'number' ? s.jitter : null,
        jitterBufferDelay: typeof s.jitterBufferDelay === 'number' ? s.jitterBufferDelay : null,
        jitterBufferEmittedCount: s.jitterBufferEmittedCount ?? null,
        concealedSamples: s.concealedSamples ?? 0, silentConcealedSamples: s.silentConcealedSamples ?? 0,
        concealmentEvents: s.concealmentEvents ?? 0,
      });
    }
    if (typeof up !== 'undefined' && up) {
      const us = await up.getStats();
      for (const s of us.values()) if (s.type === 'outbound-rtp' && s.kind === 'audio') {
        out.outRows++; out.outPackets += s.packetsSent ?? 0; out.outBytes += s.bytesSent ?? 0;
      }
    }
  } catch (e) {
    out.ok = false; out.error = String(e?.message || e).slice(0, 160);
  }
  return out;
}

export class SoakRtpSampler {
  constructor({ env, intervalMs = RTP_INTERVAL_MS_DEFAULT, sanitize = s => String(s || '') } = {}) {
    this.env = env;
    this.intervalMs = intervalMs;
    this.sanitize = sanitize;
    this.samples = [];
    this.details = []; // per-stream detail rows for anomaly samples
    this.anomalies = [];
    this.errors = [];
    this.startedAt = 0;
    this.running = false;
    this._loopPromise = null;
    this._prev = new Map(); // clientId -> { t, rowsBySsrc:Map, agg }
    this._anomalyCount = 0;
  }

  async sample() {
    const t = Date.now() - this.startedAt;
    const clients = {};
    const detailRows = {};
    let anyOk = false;
    await Promise.all(this.env.clients.map(async c => {
      let raw = null;
      try { raw = await this.env.eval(c, pageRtpCompact); } catch (e) { raw = { ok: false, rows: [], error: this.sanitize(e?.message || e).slice(0, 120) }; }
      if (!raw || !raw.ok) {
        clients[c.id] = { ok: false, inRoom: false, streams: 0, rx: 0, bytes: 0, lost: 0, concealed: 0, silent: 0, events: 0, jitterMs: null, jbAvgMs: null, tx: 0, txBytes: 0 };
        return;
      }
      anyOk = true;
      const rows = raw.rows || [];
      const agg = { ok: true, inRoom: raw.inRoom !== false, streams: rows.length, rx: 0, bytes: 0, lost: 0, concealed: 0, silent: 0, events: 0, jitterMs: 0, jbDelay: 0, jbEmitted: 0, tx: raw.outPackets || 0, txBytes: raw.outBytes || 0 };
      for (const r of rows) {
        agg.rx += r.packetsReceived || 0; agg.bytes += r.bytesReceived || 0; agg.lost += r.packetsLost || 0;
        agg.concealed += r.concealedSamples || 0; agg.silent += r.silentConcealedSamples || 0; agg.events += r.concealmentEvents || 0;
        if (typeof r.jitter === 'number') agg.jitterMs = Math.max(agg.jitterMs, r.jitter * 1000);
        if (typeof r.jitterBufferDelay === 'number') agg.jbDelay += r.jitterBufferDelay;
        if (r.jitterBufferEmittedCount != null) agg.jbEmitted += r.jitterBufferEmittedCount;
      }
      const prev = this._prev.get(c.id);
      let jbAvgMs = null;
      if (prev && prev.ok && agg.jbEmitted > prev.jbEmitted && agg.jbDelay >= prev.jbDelay) jbAvgMs = (agg.jbDelay - prev.jbDelay) / (agg.jbEmitted - prev.jbEmitted) * 1000;
      else if (!prev && agg.jbEmitted > 0) jbAvgMs = agg.jbDelay / agg.jbEmitted * 1000;

      // anomaly detection: new loss / concealment / silent concealment, or zero
      // inbound packets while in room and previously receiving.
      const anomalies = [];
      if (prev && prev.ok) {
        if (agg.lost > prev.lost) anomalies.push({ field: 'packetsLost', delta: agg.lost - prev.lost });
        if (agg.concealed > prev.concealed) anomalies.push({ field: 'concealedSamples', delta: agg.concealed - prev.concealed });
        if (agg.silent > prev.silent) anomalies.push({ field: 'silentConcealedSamples', delta: agg.silent - prev.silent });
        if (agg.events > prev.events) anomalies.push({ field: 'concealmentEvents', delta: agg.events - prev.events });
        if (agg.rx === prev.rx && agg.inRoom && prev.inRoom && agg.streams > 0) anomalies.push({ field: 'zeroRxGrowth', delta: 0 });
      }
      const curRows = new Map();
      const rowInfo = rows.map(r => {
        const key = r.ssrc != null ? `ssrc:${r.ssrc}` : `${r.peerName || '?'}:${r.kind}`;
        if (r.ssrc != null) curRows.set(key, r);
        const pr = prev?.rowsBySsrc?.get(key);
        let window = null;
        if (pr) window = { packetsReceived: r.packetsReceived - pr.packetsReceived, packetsLost: r.packetsLost - pr.packetsLost, concealedSamples: r.concealedSamples - pr.concealedSamples, silentConcealedSamples: r.silentConcealedSamples - pr.silentConcealedSamples };
        return { peerName: r.peerName, kind: r.kind, ssrc: r.ssrc, isNew: !pr, packetsReceived: r.packetsReceived, bytesReceived: r.bytesReceived, packetsLost: r.packetsLost, jitterMs: r.jitter != null ? r3(r.jitter * 1000) : null, jitterBufferDelayAvgMs: r3(jbAvgMs), concealedSamples: r.concealedSamples, silentConcealedSamples: r.silentConcealedSamples, concealmentEvents: r.concealmentEvents, window };
      });
      if (anomalies.length) {
        this._anomalyCount++;
        if (this.anomalies.length < 80) this.anomalies.push({ t, client: c.name, inRoom: agg.inRoom, anomalies, rows: rowInfo });
        if (this.details.length < 40) this.details.push({ t, client: c.name, rows: rowInfo });
      }
      clients[c.id] = {
        ok: true, inRoom: agg.inRoom, streams: agg.streams, rx: agg.rx, bytes: agg.bytes, lost: agg.lost,
        concealed: agg.concealed, silent: agg.silent, events: agg.events,
        jitterMs: r3(agg.jitterMs), jbAvgMs: r3(jbAvgMs), tx: agg.tx, txBytes: agg.txBytes,
      };
      this._prev.set(c.id, { t, ok: true, rx: agg.rx, lost: agg.lost, concealed: agg.concealed, silent: agg.silent, events: agg.events, jbDelay: agg.jbDelay, jbEmitted: agg.jbEmitted, rowsBySsrc: curRows });
    }));
    const rec = { t, ok: anyOk, c: clients };
    this.samples.push(rec);
    return rec;
  }

  start() {
    if (this.running) return;
    this.running = true;
    this.startedAt = Date.now();
    this._loopPromise = (async () => {
      let nextAt = Date.now();
      while (this.running) {
        try { await this.sample(); } catch (e) { if (this.errors.length < 8) this.errors.push({ at: Date.now() - this.startedAt, kind: 'rtp-sample-failed', message: this.sanitize(e?.message || e).slice(0, 160) }); }
        nextAt += this.intervalMs;
        if (nextAt < Date.now()) nextAt = Date.now() + this.intervalMs;
        const wait = Math.max(0, nextAt - Date.now());
        if (wait > 0) await sleep(wait);
      }
    })();
  }

  async stop() {
    this.running = false;
    if (this._loopPromise) { try { await this._loopPromise; } catch {} }
    this._loopPromise = null;
  }

  // Detailed on-demand capture for the controlled UDP impairment segment.
  async detailSnapshot(label) {
    const at = Date.now();
    const clients = {};
    await Promise.all(this.env.clients.map(async c => {
      try {
        const raw = await this.env.eval(c, pageRtpCompact);
        clients[c.id] = { ok: !!(raw && raw.ok), rows: (raw?.rows || []).map(r => ({ peerName: r.peerName, kind: r.kind, ssrc: r.ssrc, packetsReceived: r.packetsReceived, bytesReceived: r.bytesReceived, packetsLost: r.packetsLost, jitterMs: r.jitter != null ? r3(r.jitter * 1000) : null, jbCumulativeSec: r.jitterBufferDelay != null ? r3(r.jitterBufferDelay) : null, jbEmitted: r.jitterBufferEmittedCount ?? null, concealedSamples: r.concealedSamples, silentConcealedSamples: r.silentConcealedSamples, concealmentEvents: r.concealmentEvents })) };
      } catch (e) { clients[c.id] = { ok: false, error: this.sanitize(e?.message || e).slice(0, 120) }; }
    }));
    return { label, at, t: at - this.startedAt, clients };
  }

  buildResult({ absentWindows = [] } = {}) {
    const samples = this.samples;
    const clientIds = Object.keys(samples[0]?.c || {});
    const summary = {};
    for (const cid of clientIds) {
      const rows = samples.map(s => ({ t: s.t, v: s.c[cid] })).filter(x => x.v && x.v.ok);
      const first = rows[0]?.v, last = rows[rows.length - 1]?.v;
      const delta = (k) => (first && last ? last[k] - first[k] : null);
      // zero-growth windows while in room (excluding expected absence windows)
      let zeroRxWindows = 0, zeroExamples = [];
      for (let i = 1; i < rows.length; i++) {
        const a = rows[i - 1], b = rows[i];
        if (!a.v.inRoom || !b.v.inRoom || b.v.streams === 0) continue;
        if (b.v.rx === a.v.rx) {
          const expectedAbsent = absentWindows.some(w => w.client === cid && b.t >= w.from && b.t <= w.to);
          if (!expectedAbsent) { zeroRxWindows++; if (zeroExamples.length < 4) zeroExamples.push({ t: b.t, rx: b.v.rx }); }
        }
      }
      const losses = rows.map(x => x.v.lost); const maxLoss = losses.length ? Math.max(...losses) : 0;
      summary[cid] = {
        samples: rows.length,
        start: first ? { rx: first.rx, bytes: first.bytes, lost: first.lost, concealed: first.concealed, silent: first.silent, events: first.events, tx: first.tx, streams: first.streams } : null,
        end: last ? { rx: last.rx, bytes: last.bytes, lost: last.lost, concealed: last.concealed, silent: last.silent, events: last.events, tx: last.tx, streams: last.streams } : null,
        deltas: { rx: delta('rx'), bytes: delta('bytes'), lost: delta('lost'), concealed: delta('concealed'), silent: delta('silent'), events: delta('events'), tx: delta('tx') },
        maxCumulativeLost: maxLoss,
        maxObservedJitterMs: rows.length ? Math.max(...rows.map(x => x.v.jitterMs || 0)) : 0,
        maxObservedJitterBufferDelayAvgMs: rows.length ? Math.max(...rows.map(x => x.v.jbAvgMs || 0)) : 0,
        zeroRxWindows, zeroRxExamples: zeroExamples,
      };
    }
    const totalLost = Object.values(summary).reduce((n, s) => n + ((s.end?.lost || 0)), 0);
    const totalSilent = Object.values(summary).reduce((n, s) => n + ((s.end?.silent || 0)), 0);
    const totalConcealed = Object.values(summary).reduce((n, s) => n + ((s.end?.concealed || 0)), 0);
    return {
      intervalMs: this.intervalMs,
      fields: RTP_FIELDS,
      fieldOrderNote: 'samples[].c[clientId] = {ok,inRoom,streams,rx,bytes,lost,concealed,silent,events,jitterMs,jbAvgMs,tx,txBytes}; jbAvgMs is the interval average from jitterBufferDelay/jitterBufferEmittedCount deltas (null when no emitted samples in the interval).',
      samples: samples.map(s => ({ t: s.t, c: s.c })),
      anomalies: this.anomalies,
      anomalyCount: this._anomalyCount,
      summary,
      totals: { maxCumulativeLost: Object.values(summary).reduce((n, s) => n + (s.maxCumulativeLost || 0), 0), endCumulativeLost: totalLost, endConcealedSamples: totalConcealed, endSilentConcealedSamples: totalSilent },
      errors: this.errors,
    };
  }
}

// ---------------------------------------------------------------------------
// GC/heap/object-checkpoint sampler (every ~5 min)
// ---------------------------------------------------------------------------

export async function pageHeapAudit() {
  const a = __qa.snapshot();
  const d = audioDiagnostics();
  return {
    appSourcesAlive: a.appSourcesAlive, appSourcesCreated: a.appSourcesCreated, appSourcesDisconnected: a.appSourcesDisconnected,
    appGainsAlive: a.appGainsAlive, appGainsCreated: a.appGainsCreated, appContextsAlive: a.appContextsAlive,
    appDestinationsAlive: a.appDestinationsAlive, appDestinationsCreated: a.appDestinationsCreated,
    contexts: (a.contexts || []).map(c => ({ own: !!c.own, state: c.state })),
    routes: d.activeRoutes, routeKinds: (d.routes || []).map(r => r.kind),
    liveTracks: d.liveTracks || null,
    outputState: d.output?.state || null,
    outputCreateCount: d.output?.createCount ?? null, outputCloseCount: d.output?.closeCount ?? null,
    routeCounters: { created: d.routesCreated, released: d.routesReleased, active: d.activeRoutes },
    recentRouteCount: (d.recentRoutes || []).length,
    domAnchors: document.querySelectorAll('#audios audio').length,
    domPeople: document.querySelectorAll('#people .person').length,
    domAudios: document.querySelectorAll('#audios audio').length,
    auditErrors: (a.errors || []).length,
  };
}

export class SoakHeapSampler {
  constructor({ env } = {}) {
    this.env = env;
    this.checkpoints = [];
  }

  async sample(label, extra = {}) {
    const started = Date.now();
    const perClient = {};
    await Promise.all(this.env.clients.map(async c => {
      try {
        for (let i = 0; i < 2; i++) { await c.page.collectGarbage(); await sleep(140); }
        let heap = null, dom = null;
        try { heap = await c.page.send('Runtime.getHeapUsage'); } catch {}
        try { dom = await c.page.send('Memory.getDOMCounters'); } catch {}
        const audit = await this.env.eval(c, pageHeapAudit);
        const count = async (proto, filterExpression) => {
          try { return await c.page.countLiveObjects(proto, filterExpression ? { filterExpression } : undefined); } catch { return null; }
        };
        perClient[c.id] = {
          heap: heap ? { usedMB: r2((heap.usedSize || 0) / 1048576), totalMB: r2((heap.totalSize || 0) / 1048576), embedderUsedMB: r2((heap.embedderHeapUsedSize || 0) / 1048576), backingStorageMB: r2((heap.backingStorageSize || 0) / 1048576) } : null,
          dom: dom ? { documents: dom.documents ?? null, nodes: dom.nodes ?? null, jsEventListeners: dom.jsEventListeners ?? null } : null,
          liveObjects: {
            appAudioContexts: await count('AudioContext.prototype', '!window.__audit.ownContexts.has(n)'),
            mediaStreamSourceNodes: await count('MediaStreamAudioSourceNode.prototype'),
            appGainNodes: await count('GainNode.prototype', '!window.__audit.ownNodes.has(n)'),
            // QA-only taps/tone nodes (ownNodes) are read-only test instrumentation
            // and can stay alive in the QA maps until release; exclude them so the
            // hard object bounds count APP objects only (the release audit runs
            // after pfReleaseQa and counts everything).
            audioWorkletNodes: await count('AudioWorkletNode.prototype', '!window.__audit.ownNodes.has(n)'),
            analyserNodes: await count('AnalyserNode.prototype', '!window.__audit.ownNodes.has(n)'),
            mediaStreamDestinationNodes: await count('MediaStreamAudioDestinationNode.prototype'),
          },
          audit,
        };
      } catch (e) {
        perClient[c.id] = { error: String(e?.message || e).slice(0, 160) };
      }
    }));
    const cp = { label, at: new Date().toISOString(), tMs: started - (extra.t0 || started), durationMs: Date.now() - started, ...extra, clients: perClient };
    this.checkpoints.push(cp);
    return cp;
  }

  // Hard invariants: live app contexts/worklets/sources/gains must match the
  // expected active graph (no unbounded active growth), DOM anchors bounded.
  assess() {
    const issues = [];
    for (const cp of this.checkpoints) {
      for (const [cid, c] of Object.entries(cp.clients || {})) {
        if (c.error) { issues.push(`${cp.label}:${cid}: checkpoint error`); continue; }
        const a = c.audit || {}, lo = c.liveObjects || {};
        const exp = cp.expected || {};
        const expRoutes = exp[cid]?.routes ?? null;
        const expWorklets = exp[cid]?.worklets ?? null;
        if (expRoutes != null) {
          if (a.routes !== expRoutes) issues.push(`${cp.label}:${cid}: active routes ${a.routes} != expected ${expRoutes}`);
          if (lo.mediaStreamSourceNodes != null && lo.mediaStreamSourceNodes > expRoutes + 1) issues.push(`${cp.label}:${cid}: MediaStreamAudioSourceNode ${lo.mediaStreamSourceNodes} > routes+input (${expRoutes + 1})`);
        }
        // Context accounting: every present client must have exactly 2 RUNNING app
        // contexts (output + worklet input). A leave/rejoin (Q5) closes the old
        // output+input pair; the closed AudioWorklet input wrapper may be retained
        // by Chrome 159 (documented) → allow <=2 closed app contexts and <=4 live
        // AudioContext wrappers, <=2 AudioWorkletNode wrappers (old closed + new).
        const appCtx = (a.contexts || []).filter(x => !x.own);
        const runningCtx = appCtx.filter(x => x.state === 'running').length;
        const closedCtx = appCtx.filter(x => x.state === 'closed').length;
        if (runningCtx !== 2) issues.push(`${cp.label}:${cid}: running app AudioContexts ${runningCtx} != 2`);
        if (closedCtx > 2) issues.push(`${cp.label}:${cid}: closed app AudioContexts ${closedCtx} > 2`);
        if (lo.appAudioContexts != null && lo.appAudioContexts > 4) issues.push(`${cp.label}:${cid}: app AudioContexts wrappers alive ${lo.appAudioContexts} > 4`);
        // Legit input-pipeline rebuilds (real mic off/on closes the input
        // AudioContext and creates a new one; mic switch replaces the processor
        // within the context) leave a few old app AudioWorkletNode/AnalyserNode
        // wrappers reachable until the leave+release GC (Phase 2 E2E-02 T1:
        // 2 worklets / 2 analysers after leave GC; mini run9 gc-final before
        // leave: T1 4 worklets, Q5 2). Bounds therefore allow the observed
        // bounded wrappers (<=6 worklets; <= routes+4 app analysers) while still
        // hard-failing unbounded growth; the release audit (WEB-RES-001/003)
        // applies the strict zero-live-route-node criteria after leave+GC.
        if (lo.audioWorkletNodes != null && lo.audioWorkletNodes > 6) issues.push(`${cp.label}:${cid}: AudioWorkletNodes ${lo.audioWorkletNodes} > 6 (bounded input-rebuild wrappers)`);
        if (lo.analyserNodes != null && expRoutes != null && lo.analyserNodes > expRoutes + 4) issues.push(`${cp.label}:${cid}: app AnalyserNode ${lo.analyserNodes} > routes+4 (${expRoutes + 4})`);
        if (lo.appGainNodes != null && expRoutes != null && lo.appGainNodes > expRoutes + 3) issues.push(`${cp.label}:${cid}: app GainNode ${lo.appGainNodes} > routes+3 (${expRoutes + 3})`);
        if (a.domAnchors != null && expRoutes != null && a.domAnchors > expRoutes) issues.push(`${cp.label}:${cid}: DOM anchors ${a.domAnchors} > routes ${expRoutes}`);
        if (a.recentRouteCount != null && a.recentRouteCount > 12) issues.push(`${cp.label}:${cid}: recent route history ${a.recentRouteCount} > 12`);
      }
    }
    return { ok: issues.length === 0, issues, checkpoints: this.checkpoints.length };
  }

  summary() {
    const series = {};
    for (const cp of this.checkpoints) {
      for (const [cid, c] of Object.entries(cp.clients || {})) {
        if (!c || c.error) continue;
        if (!series[cid]) series[cid] = [];
        series[cid].push({
          label: cp.label, tMs: cp.tMs,
          heapUsedMB: c.heap?.usedMB ?? null, heapTotalMB: c.heap?.totalMB ?? null,
          embedderUsedMB: c.heap?.embedderUsedMB ?? null, domNodes: c.dom?.nodes ?? null, jsEventListeners: c.dom?.jsEventListeners ?? null,
          appAudioContexts: c.liveObjects?.appAudioContexts ?? null, mediaStreamSourceNodes: c.liveObjects?.mediaStreamSourceNodes ?? null,
          appGainNodes: c.liveObjects?.appGainNodes ?? null, audioWorkletNodes: c.liveObjects?.audioWorkletNodes ?? null,
          analyserNodes: c.liveObjects?.analyserNodes ?? null, activeRoutes: c.audit?.routes ?? null, domAnchors: c.audit?.domAnchors ?? null,
        });
      }
    }
    const trends = {};
    for (const [cid, pts] of Object.entries(series)) {
      const used = pts.map(p => ({ t: p.tMs, y: p.heapUsedMB })).filter(p => typeof p.y === 'number');
      const nodes = pts.map(p => ({ t: p.tMs, y: p.domNodes })).filter(p => typeof p.y === 'number');
      trends[cid] = {
        heapUsedMB: { start: used[0]?.y ?? null, end: used[used.length - 1]?.y ?? null, min: used.length ? Math.min(...used.map(p => p.y)) : null, max: used.length ? Math.max(...used.map(p => p.y)) : null, slopePerMinute: slopePerMinute(used)?.slopePerMinute ?? null, monotonic: detectMonotonicGrowth(used, { minIncreaseRatio: 0.8, minNetDelta: 5 }) },
        domNodes: { start: nodes[0]?.y ?? null, end: nodes[nodes.length - 1]?.y ?? null, min: nodes.length ? Math.min(...nodes.map(p => p.y)) : null, max: nodes.length ? Math.max(...nodes.map(p => p.y)) : null, slopePerMinute: slopePerMinute(nodes)?.slopePerMinute ?? null, monotonic: detectMonotonicGrowth(nodes, { minIncreaseRatio: 0.8, minNetDelta: 50 }) },
        activeRoutes: pts.map(p => p.activeRoutes), appAudioContexts: pts.map(p => p.appAudioContexts), mediaStreamSourceNodes: pts.map(p => p.mediaStreamSourceNodes), audioWorkletNodes: pts.map(p => p.audioWorkletNodes), analyserNodes: pts.map(p => p.analyserNodes), appGainNodes: pts.map(p => p.appGainNodes), domAnchors: pts.map(p => p.domAnchors),
      };
    }
    const domNodesAll = this.checkpoints.map(cp => Object.values(cp.clients || {}).reduce((n, c) => n + (c.dom?.nodes || 0), 0));
    const heapAll = this.checkpoints.map(cp => Object.values(cp.clients || {}).reduce((n, c) => n + (c.heap?.usedMB || 0), 0));
    return {
      note: 'Heap/DOM series collected after 2x HeapProfiler.collectGarbage per client at each checkpoint (≈5 min cadence, 0/5/10/15/20/25/30 min in WEB-SOAK-30M). GC checkpoints can add brief jitter/concealment anomalies in nearby RTP windows; they are correlated in the report. Heap growth is reported, not threshold-gated; active object/DOM counts are hard invariants.',
      checkpoints: this.checkpoints.map(cp => ({ label: cp.label, at: cp.at, tMs: cp.tMs, durationMs: cp.durationMs, ...(cp.note ? { note: cp.note } : {}), clients: Object.fromEntries(Object.entries(cp.clients || {}).map(([cid, c]) => [cid, c.error ? { error: c.error } : { heapUsedMB: c.heap?.usedMB ?? null, heapTotalMB: c.heap?.totalMB ?? null, embedderUsedMB: c.heap?.embedderUsedMB ?? null, domNodes: c.dom?.nodes ?? null, jsEventListeners: c.dom?.jsEventListeners ?? null, liveObjects: c.liveObjects, audit: c.audit }])) })),
      trends,
      combined: {
        heapUsedMBTotal: { points: this.checkpoints.map((cp, i) => ({ label: cp.label, tMs: cp.tMs, y: r2(heapAll[i]) })), slopePerMinute: slopePerMinute(this.checkpoints.map((cp, i) => ({ t: cp.tMs, y: heapAll[i] })))?.slopePerMinute ?? null, monotonic: detectMonotonicGrowth(this.checkpoints.map((cp, i) => ({ t: cp.tMs, y: heapAll[i] })), { minIncreaseRatio: 0.8, minNetDelta: 10 }) },
        domNodesTotal: { points: this.checkpoints.map((cp, i) => ({ label: cp.label, tMs: cp.tMs, y: domNodesAll[i] })), slopePerMinute: slopePerMinute(this.checkpoints.map((cp, i) => ({ t: cp.tMs, y: domNodesAll[i] })))?.slopePerMinute ?? null, monotonic: detectMonotonicGrowth(this.checkpoints.map((cp, i) => ({ t: cp.tMs, y: domNodesAll[i] })), { minIncreaseRatio: 0.8, minNetDelta: 20 }) },
      },
    };
  }
}

export default { SoakTelemetry, SoakRtpSampler, SoakHeapSampler, summarizeTelemetry, slopePerMinute, detectMonotonicGrowth, parseProcessTable, aggregateTree, pageRtpCompact, pageHeapAudit };
