// Phase 3 soak pure-helper tests: resource/trend math, process-tree parsing,
// telemetry summarization and soak scenario metadata (no SFU/Chrome/relay).
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  slopePerMinute, detectMonotonicGrowth, parseProcessTable, aggregateTree,
  summarizeTelemetry, RTP_FIELDS, TELEMETRY_INTERVAL_MS_DEFAULT, RTP_INTERVAL_MS_DEFAULT,
} from '../scripts/e2e/lib/soak-metrics.mjs';

test('slopePerMinute: exact linear slope and perfect r2', () => {
  const pts = [{ t: 0, y: 100 }, { t: 60000, y: 102 }, { t: 120000, y: 104 }, { t: 180000, y: 106 }];
  const s = slopePerMinute(pts);
  assert.equal(s.slopePerMinute, 2);
  assert.equal(s.r2, 1);
  assert.equal(s.first, 100);
  assert.equal(s.last, 106);
  assert.equal(s.delta, 6);
});

test('slopePerMinute: flat and short series', () => {
  assert.equal(slopePerMinute([{ t: 0, y: 50 }, { t: 60000, y: 50 }]).slopePerMinute, 0);
  assert.equal(slopePerMinute([{ t: 0, y: 50 }]), null);
  assert.equal(slopePerMinute([]), null);
});

test('detectMonotonicGrowth: strictly increasing series is flagged, noisy/flat is not', () => {
  const inc = Array.from({ length: 6 }, (_, i) => ({ t: i * 60000, y: 100 + i * 5 }));
  const r = detectMonotonicGrowth(inc, { minIncreaseRatio: 0.8, minNetDelta: 16 });
  assert.equal(r.suspected, true);
  assert.equal(r.increaseRatio, 1);
  assert.equal(r.netDelta, 25);
  const flat = Array.from({ length: 6 }, () => ({ t: 0, y: 100 }));
  assert.equal(detectMonotonicGrowth(flat, { minNetDelta: 16 }).suspected, false);
  const wiggle = [{ t: 0, y: 100 }, { t: 1, y: 120 }, { t: 2, y: 90 }, { t: 3, y: 130 }, { t: 4, y: 80 }];
  assert.equal(detectMonotonicGrowth(wiggle, { minNetDelta: 16 }).suspected, false);
  // small net delta below threshold is not flagged even if monotonic
  assert.equal(detectMonotonicGrowth([{ t: 0, y: 100 }, { t: 1, y: 101 }, { t: 2, y: 102 }], { minNetDelta: 16 }).suspected, false);
});

test('parseProcessTable: parses blocked PIDs, memory bytes and 100ns CPU times', () => {
  const rows = parseProcessTable([
    '100|1|chrome.exe|104857600|52428800|10000000|5000000',
    '101|100|chrome.exe|52428800|26214400|20000000|0',
    '',
    'not-a-line',
  ].join('\r\n'));
  assert.equal(rows.length, 2);
  assert.deepEqual(rows[0], { pid: 100, ppid: 1, name: 'chrome.exe', ws: 104857600, priv: 52428800, cpuSec: 1.5 });
  assert.equal(rows[1].ppid, 100);
  assert.equal(rows[1].cpuSec, 2);
});

test('aggregateTree: includes root + recursive descendants only, sums memory/CPU', () => {
  const rows = parseProcessTable([
    '500|1|SoundIsle.exe|10000000|5000000|10000000|0',     // 1 s CPU
    '501|500|chrome.exe|20000000|10000000|20000000|0',     // child 2 s
    '502|501|chrome.exe|30000000|15000000|30000000|0',     // grandchild 3 s
    '503|1|chrome.exe|40000000|20000000|40000000|0',       // unrelated
    '504|999|chrome.exe|40000000|20000000|40000000|0',     // orphan
  ].join('\n'));
  const g = aggregateTree(rows, [500]);
  assert.equal(g.count, 3);
  assert.equal(g.rssMB, 57.22); // (10+20+30)MB → 60,000,000 B = 57.22 MiB
  assert.equal(g.privateMB, 28.61); // 30,000,000 B
  assert.equal(g.cpuSeconds, 6);
  assert.equal(aggregateTree(rows, [999]).count, 0);
  assert.equal(aggregateTree(rows, [12345]).count, 0);
  // Node-only group (no descendants) must not double-count Chrome/SFU children.
  const nodeOnly = aggregateTree(rows, [500], { includeDescendants: false });
  assert.equal(nodeOnly.count, 1);
  assert.equal(nodeOnly.cpuSeconds, 1);
  assert.equal(aggregateTree(rows, [500]).count, 3);
});

test('summarizeTelemetry: per-group start/peak/end, trend and host summary', () => {
  const samples = [];
  for (let i = 0; i < 5; i++) {
    samples.push({
      t: i * 60000, at: new Date(i * 60000).toISOString(),
      host: { freeMB: 5000 - i * 10, totalMB: 16000, freePct: 31, cpuBusyPct: 20 + i },
      chrome: {
        T1: { count: 8, rssMB: 300 + i * 5, privateMB: 200 + i * 3, cpuPctOneCore: 10 },
        T2: { count: 8, rssMB: 300, privateMB: 200, cpuPctOneCore: 10 },
      },
      sfu: { count: 1, rssMB: 20, privateMB: 10, cpuPctOneCore: 1 },
      node: { count: 1, rssMB: 80, privateMB: 60, cpuPctOneCore: 2 },
    });
  }
  const s = summarizeTelemetry(samples, { segments: [{ name: 'baseline', fromMs: 0, toMs: 240000 }] });
  assert.equal(s.groups.chromeTotal.rssMB.start, 600);
  assert.equal(s.groups.chromeTotal.rssMB.end, 620);
  assert.equal(s.groups.chromeTotal.rssMB.slopePerMinute, 5);
  assert.equal(s.groups['chrome:T1'].rssMB.start, 300);
  assert.equal(s.groups['chrome:T1'].rssMB.end, 320);
  assert.equal(s.groups['chrome:T1'].monotonic.rss.suspected, true);
  assert.equal(s.groups['chrome:T2'].monotonic.rss.suspected, false);
  assert.equal(s.groups.sfu.rssMB.start, 20);
  assert.equal(s.host.freeMB.start, 5000);
  assert.equal(s.host.freeMB.min, 4960);
  assert.equal(s.host.cpuBusyPct.max, 24);
  assert.equal(s.host.sustainedStarvation.sustained, false);
  assert.equal(s.segments.length, 1);
  assert.equal(s.segments[0].samples, 5);
  assert.equal(s.segments[0].groups['chrome:T1'].rssMB.slopePerMinute, 5);
});

test('summarizeTelemetry: sustained host starvation requires 3 consecutive samples', () => {
  const mk = (free, cpu) => ({ t: 0, host: { freeMB: free, totalMB: 16000, freePct: free / 160, cpuBusyPct: cpu }, chrome: {}, sfu: { rssMB: 1, privateMB: 1 }, node: { rssMB: 1, privateMB: 1 } });
  const two = summarizeTelemetry([mk(100, 10), mk(100, 10), mk(500, 10), mk(500, 10)]);
  assert.equal(two.host.sustainedStarvation.sustained, false);
  assert.equal(two.host.sustainedStarvation.freeBelow150MBConsecutiveMax, 2);
  const three = summarizeTelemetry([mk(100, 10), mk(100, 10), mk(100, 10)]);
  assert.equal(three.host.sustainedStarvation.sustained, true);
  const cpu = summarizeTelemetry([mk(5000, 98), mk(5000, 98), mk(5000, 98)]);
  assert.equal(cpu.host.sustainedStarvation.sustained, true);
  assert.equal(cpu.host.sustainedStarvation.cpuAbove97PctConsecutiveMax, 3);
});

test('telemetry/RTP defaults and field list', () => {
  assert.equal(TELEMETRY_INTERVAL_MS_DEFAULT, 10000);
  assert.equal(RTP_INTERVAL_MS_DEFAULT, 5000);
  for (const k of ['packetsReceived', 'packetsLost', 'concealedSamples', 'silentConcealedSamples', 'jitterMs', 'jitterBufferDelayAvgMs', 'outboundPackets']) {
    assert.ok(RTP_FIELDS.includes(k), `missing RTP field ${k}`);
  }
});

test('soak scenarios: metadata, long stimulus, timeline plan and relay option', async () => {
  const mini = (await import('../scripts/e2e/scenarios/WEB-SMOKE-MINI.mjs')).default;
  const full = (await import('../scripts/e2e/scenarios/WEB-SOAK-30M.mjs')).default;
  assert.equal(mini.id, 'WEB-SMOKE-MINI');
  assert.equal(full.id, 'WEB-SOAK-30M');
  assert.equal(mini.suiteId, 'web.soak');
  assert.equal(full.suiteId, 'web.soak');
  assert.equal(typeof mini.run, 'function');
  assert.equal(typeof full.run, 'function');
  // Stimulus long enough: full >= 35 min (2100 s) so the 30-min measured window never reaches EOF; mini < 10 min.
  assert.ok(full.wavSeconds >= 35 * 60, `full wavSeconds ${full.wavSeconds} must be >= 2100`);
  assert.ok(mini.wavSeconds >= 300 && mini.wavSeconds <= 600);
  // 30-min measured plan encoded in criteria/timing.
  assert.equal(full.criteria.timing.baselineRounds, 30);
  assert.equal(full.criteria.timing.t15ExportOffsetMs, 900000);
  assert.equal(full.criteria.timing.recoveryWindowMs, 300000);
  assert.equal(full.criteria.timing.perturbSlotBudgetsMs.reduce((a, b) => a + b, 0), 590000);
  assert.equal(full.criteria.timing.measuredMinMs, 1800000);
  assert.ok(full.criteria.timing.watchdogMs >= 35 * 60 * 1000 && full.criteria.timing.watchdogMs <= 40 * 60 * 1000);
  assert.equal(full.criteria.plannedRoundIds.length, 63);
  assert.equal(full.criteria.plannedRoundIds[0], 'R01');
  assert.equal(full.criteria.plannedRoundIds.at(-1), 'R90');
  assert.equal(full.criteria.timing.expectedRounds.totalIncludingRelease, 63);
  // Mini scales read-only sampling windows in time (6×150ms) while keeping thresholds.
  assert.equal(mini.criteria.thresholds.masterWindows, 6);
  assert.equal(mini.criteria.cadence.masterWindows, 6);
  assert.equal(full.criteria.thresholds.masterWindows, 20);
  // Relay is enabled via scenario option (test-only); UDP segment is conditional/unverified when absent.
  assert.equal(mini.relay?.enabled, true);
  assert.equal(full.relay?.enabled, true);
  // Stage plan covers all required perturbation families.
  const planText = full.criteria.stagePlan.join('\n');
  for (const k of ['join-leave', 'join-rejoin', 'mic-off', 'mic-on', 'deaf-on', 'deaf-off', 'volume-100', 'volume-200', 'mic-switch', 'context-suspend', 'autoplay-block', 'sink-fail', 'sink-recover', 'share-start', 'share-stop', 'UDP-impair', 'UDP-recovery']) {
    assert.ok(planText.includes(k), `full stage plan missing ${k}`);
  }
  // Exports at T0/T+15/T+30, no per-round export policy.
  assert.ok(full.criteria.exports.includes('T0') && full.criteria.exports.includes('T+15') && full.criteria.exports.includes('T+30'));
  assert.ok(full.unverified.some(u => u.id === 'real-device-listening'));
  assert.ok(full.unverified.some(u => u.id === 'memory-thresholds'));
  assert.ok(mini.unverified.some(u => u.id === 'mini-not-soak'));
  // Full tier is release (soak release gate); mini is commit smoke.
  assert.equal(full.tier, 'release');
  assert.equal(mini.tier, 'commit');
});
