// Thin Node-side adapter used by the WEB-E2E-02..06 scenario modules around the
// shared five-client harness env API (scripts/e2e/lib/five-client-harness.mjs,
// owned by phase2-core). This file does not fork or duplicate harness logic:
// it only centralizes client addressing, polling and check emission so the
// scenarios stay stable if the harness convention changes.

export const CLIENTS = Object.freeze([
  { name: 'QA-T1', role: 'talker' },
  { name: 'QA-T2', role: 'talker' },
  { name: 'QA-Q3', role: 'quiet' },
  { name: 'QA-Q4', role: 'quiet' },
  { name: 'QA-Q5', role: 'quiet' },
]);
export const ALL = CLIENTS.map(c => c.name);
export const NAME = Object.freeze({ T1: 'QA-T1', T2: 'QA-T2', Q3: 'QA-Q3', Q4: 'QA-Q4', Q5: 'QA-Q5' });

export const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

// ---------------------------------------------------------------------------
// Host-load observation (test environment hygiene; never kills other processes).
// A user game / memory compression on the same Windows host can starve loopback
// audio (silent talkers, halo timeouts). We do NOT relax product assertions:
// instead the load is recorded in result.environment.hostLoad and a starved
// run is triaged as INFRA/HOST-LOAD rather than a product failure.
// ---------------------------------------------------------------------------
import os from 'node:os';

export function sampleHostMem() {
  const total = os.totalmem(), free = os.freemem();
  return {
    totalMemMB: Math.round(total / 1048576),
    freeMemMB: Math.round(free / 1048576),
    freeMemPct: +(free / total * 100).toFixed(1),
  };
}

export async function sampleHostCpuBusyPct(sampleMs = 500) {
  const a = os.cpus();
  await sleep(sampleMs);
  const b = os.cpus();
  let idle = 0, total = 0;
  for (let i = 0; i < Math.min(a.length, b.length); i++) {
    const t1 = a[i].times, t2 = b[i].times;
    const sum1 = t1.user + t1.nice + t1.sys + t1.idle + t1.irq;
    const sum2 = t2.user + t2.nice + t2.sys + t2.idle + t2.irq;
    total += sum2 - sum1;
    idle += t2.idle - t1.idle;
  }
  return total > 0 ? +(100 * (1 - idle / total)).toFixed(1) : null;
}

// Pause briefly while the host is starved (free RAM < lowFreeMB or CPU busy >
// highCpuPct) and re-check, up to maxPauseMs. Records every sample.
export async function hostHeadroom(env, { label = 'scenario', lowFreeMB = 200, highCpuPct = 96, pauseMs = 6000, maxPauseMs = 30000 } = {}) {
  const start = Date.now();
  const samples = [];
  // eslint-disable-next-line no-constant-condition
  while (true) {
    const mem = sampleHostMem();
    const cpu = await sampleHostCpuBusyPct(500);
    const sample = {
      at: new Date().toISOString(), ...mem, cpuBusyPct: cpu,
      thresholds: { minFreeMB: lowFreeMB, maxCpuPct: highCpuPct },
      starved: mem.freeMemMB < lowFreeMB || (cpu != null && cpu > highCpuPct),
    };
    samples.push(sample);
    if (!sample.starved) break;
    if (Date.now() - start >= maxPauseMs) break;
    env.log(`host under load (freeRAM=${sample.freeMemMB}MB, cpu=${sample.cpuBusyPct}%): pausing ${pauseMs}ms before re-check (not touching unrelated processes)`);
    await sleep(pauseMs);
  }
  return {
    threshold: { lowFreeMB, highCpuPct },
    samples, waitedMs: Date.now() - start,
    starvedAtStart: samples[0]?.starved === true,
    healthyBeforeRun: samples[samples.length - 1]?.starved === false,
    note: `Host load sampled with Node os.freemem()/os.cpus() AFTER client startup (5 isolated Chrome clients + local SFU + node are already running) and before any product assertion. The hard PRE-START host gate is the runner's --min-free-mem-mb/--max-cpu-pct (recorded in environment.host.start and environment.host.gate); by this point the harness itself legitimately consumes ~1-1.2GB, so these post-startup thresholds are a lower catastrophic guard only: starved=true means free RAM < ${lowFreeMB}MB or CPU > ${highCpuPct}%. Unrelated host processes (e.g. a user game) are never touched or killed. Product assertions are NOT relaxed for load — if the guard trips, the run is triaged INFRA/HOST-LOAD with explicit evidence and product assertions are not executed.`,
  };
}

export function recordHostLoad(env, host) {
  try {
    if (env?.result?.environment) env.result.environment.hostLoad = host;
  } catch {}
  return host;
}

export class HostStarvedError extends Error {
  constructor(host, label = 'scenario') {
    const last = host?.samples?.[host.samples.length - 1] || {};
    super(`host-starved (${label}): free RAM ${last.freeMemMB ?? '?'}MB (min ${host?.threshold?.lowFreeMB ?? '?'}MB), CPU ${last.cpuBusyPct ?? '?'}% (max ${host?.threshold?.highCpuPct ?? '?'}%) after waiting ${host?.waitedMs ?? 0}ms; unrelated host processes (e.g. a user game) starve loopback audio; scenario product assertions were NOT run`);
    this.name = 'HostStarvedError';
    this.host = host;
  }
}

// POST-STARTUP host headroom guard + observation (called as the first line of
// scenario.run(env), i.e. right after env.start()). The hard pre-start gate is
// the runner's HostStarvedError gate (min-free-mem-mb / max-cpu-pct) which runs
// before any temp/Chrome/SFU work and never overwrites results. This in-run
// check records the host state while the 5 Chrome clients + SFU are alive, and
// only aborts (SAFE-HOST-001 fail -> INFRA/HOST-LOAD error result, no product
// assertions) if the host is catastrophically starved at that point.
export async function hostGate(env, {
  label = 'scenario',
  lowFreeMB = Number(process.env.WEB_E2E_POSTSTART_MIN_FREE_MB || 200),
  highCpuPct = Number(process.env.WEB_E2E_POSTSTART_MAX_CPU_PCT || 96),
  pauseMs = 6000,
  maxPauseMs = 30000,
} = {}) {
  const host = await hostHeadroom(env, { label, lowFreeMB, highCpuPct, pauseMs, maxPauseMs });
  host.observedAtStart = true;
  host.phase = 'post-startup (5 Chrome clients + SFU + node running)';
  host.thresholdSource = (process.env.WEB_E2E_POSTSTART_MIN_FREE_MB || process.env.WEB_E2E_POSTSTART_MAX_CPU_PCT) ? 'env-override (post-startup guard)' : 'default post-startup guard 200MB/96%';
  recordHostLoad(env, host);
  const last = host.samples[host.samples.length - 1] || {};
  const expected = {
    phase: 'post-startup (after env.start; 5 Chrome clients + local SFU + node running)',
    minFreeMemMB: lowFreeMB, maxCpuBusyPct: highCpuPct, maxPauseMs,
    preStartGate: 'hard pre-start gate is the runner --min-free-mem-mb/--max-cpu-pct (environment.host.start / environment.host.gate); it runs before any temp/Chrome/SFU work',
    rule: 'post-startup observations are recorded in environment.hostLoad; only catastrophic starvation (free < minFreeMemMB or CPU > maxCpuBusyPct after the pause budget) aborts with INFRA/HOST-LOAD and no product assertions',
  };
  const actual = {
    healthyBeforeRun: host.healthyBeforeRun, starvedAtStart: host.starvedAtStart, waitedMs: host.waitedMs,
    runnerPreStartGate: env?.result?.environment?.host?.gate || null,
    runnerPreStartHost: env?.result?.environment?.host?.start || null,
    samples: host.samples.slice(-6).map(s => ({ at: s.at, freeMemMB: s.freeMemMB, freeMemPct: s.freeMemPct, cpuBusyPct: s.cpuBusyPct, starved: s.starved })),
    note: host.note,
  };
  if (!host.healthyBeforeRun) {
    await env.check({
      id: 'SAFE-HOST-001', category: 'safety', roundId: null,
      name: `Post-startup host headroom guard (runner pre-start gate already passed): free RAM >= ${lowFreeMB} MB and CPU busy <= ${highCpuPct}% after 5 Chrome + SFU startup (host starvation would invalidate audio/halo/RMS checks; product assertions are NOT run when this catastrophic guard trips)`,
      ok: false, expected, actual, severity: 'blocker', required: true,
      detail: 'Host remained catastrophically starved after the pause budget (post-startup); classified INFRA/HOST-LOAD; product assertions were not executed; no thresholds relaxed',
    });
    throw new HostStarvedError(host, label);
  }
  await env.check({
    id: 'SAFE-HOST-001', category: 'safety', roundId: null,
    name: `Post-startup host headroom guard (runner pre-start gate already passed): free RAM >= ${lowFreeMB} MB and CPU busy <= ${highCpuPct}% after 5 Chrome + SFU startup (host starvation would invalidate audio/halo/RMS checks; product assertions are NOT run when this catastrophic guard trips)`,
    ok: true, expected, actual, severity: 'blocker', required: true,
    detail: 'Post-startup headroom above catastrophic guard; pre-start gate + start host state recorded by the runner in environment.host; post-startup samples recorded in result.environment.hostLoad',
  });
  return host;
}

// Client addressing: the harness env.eval/waitFor accept a client fixture name
// (or index). We pass the synthetic fixture name (QA-*) through; adapt here if
// the harness only accepts an index.
export function resolveClient(env, client) {
  return client;
}

export async function ev(env, client, fn, ...args) {
  return env.eval(resolveClient(env, client), fn, ...args);
}

export async function waitFor(env, client, fn, opts) {
  return env.waitFor(resolveClient(env, client), fn, opts);
}

export async function click(env, client, selector) {
  if (typeof env.click === 'function') return env.click(resolveClient(env, client), selector);
  // Fallback only if the harness has no trusted-click helper: a JS click still
  // exercises the app handler but is NOT a trusted user gesture (scenario 04
  // asserts trusted pointer events and will fail honestly in that case).
  return ev(env, client, sel => {
    const el = document.querySelector(sel);
    if (!el) return { clicked: false, error: 'not found' };
    el.click();
    return { clicked: true, trusted: false, fallback: 'js-click' };
  }, selector);
}

// Poll a Node-side async predicate; never throws, returns the outcome so the
// scenario can emit an explicit pass/fail check with first-failure evidence.
export async function poll(fn, { timeoutMs = 15000, intervalMs = 150, label = 'condition' } = {}) {
  const start = Date.now();
  let last = null, lastError = null;
  while (Date.now() - start < timeoutMs) {
    try {
      const v = await fn();
      last = v;
      if (v) return { ok: true, waitedMs: Date.now() - start, value: v, label };
    } catch (e) {
      lastError = String(e && e.message ? e.message : e);
    }
    await sleep(intervalMs);
  }
  return { ok: false, waitedMs: Date.now() - start, value: last, error: lastError, label };
}

export function delta(after, before) {
  const out = {};
  for (const k of Object.keys(after || {})) {
    if (typeof after[k] === 'number' && typeof before?.[k] === 'number') out[k] = after[k] - before[k];
  }
  return out;
}

export function fmt(obj) {
  try { return JSON.stringify(obj); } catch { return String(obj); }
}

// Emit a scenario check through the harness (which assigns ids/categories and
// records expected/actual/round). `ok` is coerced to boolean; undefined values
// are dropped so JSON stays clean.
export function chk(env, assertion) {
  const { id, category, name, ok, expected, actual, roundId } = assertion;
  const payload = { id, category, name, ok: !!ok };
  if (expected !== undefined) payload.expected = expected;
  if (actual !== undefined) payload.actual = actual;
  if (roundId !== undefined) payload.roundId = roundId;
  return env.check(payload);
}

export async function start(env) {
  return env.start();
}

export async function leaveClient(env, client) {
  return env.leaveClient(resolveClient(env, client));
}

export async function rejoinClient(env, client) {
  return env.rejoinClient(resolveClient(env, client));
}

export async function leaveAll(env) {
  return env.leaveAll();
}

export async function gcAudit(env) {
  return env.gcAudit();
}

export async function exportClientDiagnostics(env, client, meta) {
  if (typeof env.exportClientDiagnostics !== 'function') return { exported: false, error: 'env.exportClientDiagnostics unavailable' };
  return env.exportClientDiagnostics(resolveClient(env, client), meta);
}

export async function measureRound(env, opts = {}) {
  const payload = { ...opts };
  for (const k of ['present', 'left', 'exportClients']) {
    if (Array.isArray(opts[k])) payload[k] = opts[k].map(c => resolveClient(env, c));
  }
  if (Array.isArray(opts.export)) payload.export = opts.export.map(c => resolveClient(env, c));
  if (payload.sample === undefined) payload.sample = { masterWindows: 20, masterWindowMs: 150 };
  if (payload.extra === undefined) delete payload.extra;
  return env.measureRound(payload);
}
