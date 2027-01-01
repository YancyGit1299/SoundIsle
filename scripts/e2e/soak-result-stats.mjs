#!/usr/bin/env node
// Compact, privacy-safe summary extractor for Phase 3 soak results.
// Reads WEB-SOAK-30M.json / WEB-SMOKE-MINI.json and prints (or writes) the
// numbers used in the report: timeline, gaps, stage durations, coverage, RTP /
// UDP evidence, heap object checkpoints, telemetry trends + node-only
// correction (node group in early runs included Chrome/SFU children; corrected
// value is derived from the raw per-sample series: node - Σchrome - sfu).
//
// Usage: node scripts/e2e/soak-result-stats.mjs <result.json> [--out <stats.json>]
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const file = process.argv[2];
if (!file) { console.error('usage: node scripts/e2e/soak-result-stats.mjs <result.json> [--out <stats.json>]'); process.exit(2); }
const outAt = process.argv.indexOf('--out');
const outFile = outAt >= 0 ? process.argv[outAt + 1] : null;
const r = JSON.parse(readFileSync(file, 'utf8'));
const s = r.soak || {};
const series = s.telemetry?.series || [];
const nodeOnly = series.map(x => {
  const chromeRss = Object.values(x.chrome || {}).reduce((a, c) => a + (c.rssMB || 0), 0);
  const chromePriv = Object.values(x.chrome || {}).reduce((a, c) => a + (c.privateMB || 0), 0);
  return {
    t: x.t,
    rssMB: x.node?.rssMB != null ? +(x.node.rssMB - chromeRss - (x.sfu?.rssMB || 0)).toFixed(2) : null,
    privateMB: x.node?.privateMB != null ? +(x.node.privateMB - chromePriv - (x.sfu?.privateMB || 0)).toFixed(2) : null,
  };
});
const nv = nodeOnly.map(x => x.rssMB).filter(v => typeof v === 'number' && v > 0);
const stat = vals => (vals.length ? { start: vals[0], end: vals[vals.length - 1], min: Math.min(...vals), max: Math.max(...vals) } : null);
const rounds = s.rounds || [];
const gaps = rounds.slice(1).map((x, i) => ({ from: rounds[i].roundId, to: x.roundId, gapMs: x.offsetMs - rounds[i].offsetMs }));
const roundPhaseGaps = (prefix) => {
  const a = rounds.filter(x => x.phase.startsWith(prefix));
  const gs = a.slice(1).map((x, i) => x.offsetMs - a[i].offsetMs);
  return { count: a.length, firstOffsetMs: a[0]?.offsetMs ?? null, lastOffsetMs: a[a.length - 1]?.offsetMs ?? null, gapsMs: gs, maxGapMs: gs.length ? Math.max(...gs) : null, gapsOver45s: gs.filter(g => g > 45000).length };
};
const out = {
  file: path.basename(file), scenarioId: r.scenarioId, status: r.status, tier: r.tier,
  assertions: r.summary && { total: r.summary.assertionsTotal, passed: r.summary.assertionsPassed, failed: r.summary.assertionsFailed, skipped: r.summary.assertionsSkipped },
  rounds: r.summary?.rounds, clients: r.summary?.clients, durationMs: r.durationMs, startedAt: r.startedAt, finishedAt: r.finishedAt,
  git: r.git && { branch: r.git.branch, head: r.git.head, dirtyCount: (r.git.dirty || []).length },
  gate: r.gate, scope: { productionTouched: r.scope?.productionTouched, realListening: r.scope?.realListening, syntheticAudio: r.scope?.syntheticAudio },
  cleanup: r.cleanup && { chromeClosed: r.cleanup.chromeClosed, sfuStopped: r.cleanup.sfuStopped, proxyStopped: r.cleanup.proxyStopped, tempDirsRemoved: r.cleanup.tempDirsRemoved, portsFree: r.cleanup.portsFree, chromeProfilesRemoved: r.cleanup.chromeProfilesRemoved, chromeDebugPortsClosed: r.cleanup.chromeDebugPortsClosed, ownProcessesStopped: r.cleanup.ownProcessesStopped, relayStopped: r.cleanup.relayStopped, relayPortsFree: r.cleanup.relayPortsFree },
  measured: s.measured,
  stimulus: s.stimulus && { variant: s.stimulus.variant, seconds: s.stimulus.seconds, talkers: s.stimulus.talkers, quiet: s.stimulus.quiet, fakeAudio: s.stimulus.fakeAudio, provenance: s.stimulus.provenance },
  roundsTimeline: rounds.map(x => ({ roundId: x.roundId, phase: x.phase, offsetMs: x.offsetMs, present: x.present, left: x.left, exportClients: x.exportClients })),
  gaps, baseline: roundPhaseGaps('baseline'), perturbation: roundPhaseGaps('perturbation'), recovery: roundPhaseGaps('recovery'),
  scheduledExports: s.scheduledExports,
  segments: (s.segments || []).map(x => ({ key: x.key, status: x.status, rounds: x.rounds || null, atMs: x.atMs, reason: x.reason || null, fake: x.fake || null })),
  heap: {
    assessment: s.heap?.assessment,
    checkpoints: (s.heap?.checkpoints || []).map(cp => ({
      label: cp.label, tMs: cp.tMs, durationMs: cp.durationMs,
      clients: Object.fromEntries(Object.entries(cp.clients || {}).map(([id, c]) => [id, c.error ? { error: c.error } : {
        heapUsedMB: c.heapUsedMB, heapTotalMB: c.heapTotalMB, domNodes: c.domNodes, jsEventListeners: c.jsEventListeners,
        live: c.liveObjects, routes: c.audit?.routes, domAnchors: c.audit?.domAnchors,
        appCtx: (c.audit?.contexts || []).filter(x => !x.own).map(x => x.state).join('/'),
        recentRouteCount: c.audit?.recentRouteCount,
      }])),
    })),
    trends: s.heap?.trends, combined: s.heap?.combined,
  },
  rtp: {
    intervalMs: s.rtp?.intervalMs, samples: s.rtp?.samples?.length, anomalyCount: s.rtp?.anomalyCount,
    totals: s.rtp?.totals,
    anomalies: (s.rtp?.anomalies || []).map(a => ({ t: a.t, client: a.client, anomalies: a.anomalies, rows: (a.rows || []).map(x => ({ peer: x.peerName, kind: x.kind, jitterMs: x.jitterMs, jbAvgMs: x.jitterBufferDelayAvgMs, window: x.window })) })),
    summary: s.rtp?.summary,
  },
  udp: s.udp && {
    executed: s.udp.executed, durationMs: s.udp.durationMs, recoveryRound: s.udp.recoveryRound, injectionOk: s.udp.injectionOk, rtpSignal: s.udp.rtpSignal, jbSignal: s.udp.jbSignal, jitterSignal: s.udp.jitterSignal,
    preJbMean: s.udp.preJbMean, duringJbMean: s.udp.duringJbMean, preJitterMax: s.udp.preJitterMax, duringJitterMax: s.udp.duringJitterMax, afterJitterMax: s.udp.afterJitterMax,
    q3DuringLost: s.udp.q3DuringLost, q3DuringConcealed: s.udp.q3DuringConcealed, q3DuringSilent: s.udp.q3DuringSilent, q3DuringEvents: s.udp.q3DuringEvents, q3DuringPackets: s.udp.q3DuringPackets,
    otherLoss: s.udp.otherLoss, nonTargetInjected: s.udp.nonTargetInjected,
    q3Pre: (s.udp.q3Pre || []).map(x => ({ peer: x.peerName, jitterMs: x.jitterMs, jbAvgMs: x.jbAvgMs, window: x.window })),
    q3During: (s.udp.q3During || []).map(x => ({ peer: x.peerName, jitterMs: x.jitterMs, jbAvgMs: x.jbAvgMs, window: x.window })),
    q3After: (s.udp.q3After || []).map(x => ({ peer: x.peerName, jitterMs: x.jitterMs, jbAvgMs: x.jbAvgMs, window: x.window })),
    relay: s.udp.relay,
  },
  telemetry: {
    intervalMs: s.telemetry?.intervalMs, samples: series.length, errors: s.telemetry?.errors, roots: s.telemetry?.roots,
    host: s.telemetry?.summary?.host,
    groups: Object.fromEntries(Object.entries(s.telemetry?.summary?.groups || {}).map(([k, g]) => [k, { rssMB: g.rssMB, privateMB: g.privateMB, cpuPctOneCore: g.cpuPctOneCore, monotonic: g.monotonic, count: g.count }])),
    segments: s.telemetry?.summary?.segments,
    nodeOnlyCorrected: { note: 'Derived from raw per-sample series: node(inclusive of children in runs <= mini10/soak1) - Σchrome - sfu; approximate node-only telemetry process memory. Chrome/SFU/host groups are direct and unaffected.', rssMB: stat(nv), samples: nv.length },
  },
  triage: r.triage && { buckets: (r.triage.buckets || []).map(b => ({ bucket: b.bucket, assertionIds: b.assertionIds })) },
  firstFailure: r.summary?.firstFailure || null,
  artifacts: { total: (r.artifacts || []).length, diagnostics: (r.artifacts || []).filter(a => a.kind === 'diagnostics').length, failure: (r.artifacts || []).filter(a => String(a.kind).startsWith('failure')).length },
  unverified: (r.unverified || []).map(u => ({ id: u.id, area: u.area })),
};
const body = JSON.stringify(out, null, 2) + '\n';
if (outFile) { writeFileSync(outFile, body, 'utf8'); console.log(`stats -> ${outFile} (${Buffer.byteLength(body)} bytes)`); }
else console.log(body);
