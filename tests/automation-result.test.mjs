// Phase 1 regression checks for the unified automation result library.
// Deterministic Node-only tests; no browser, SFU, devices or network.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  RESULT_KIND, RESULT_SCHEMA_VERSION, createResult, recordAssertion, recordRound, finalizeResult,
  validateResult, enrichRoundDeltas, readDiagnosticsCompat, writeResult, privacyFindings,
  sanitizeErrorText, addUnverified, setTriage, gitSnapshot,
} from '../scripts/automation/lib/result.mjs';

const scope = {
  evidenceLevels: ['real-browser', 'local-sfu'],
  productionTouched: false, realListening: false, syntheticAudio: true,
  realMicrophone: false, realSpeaker: false, realBluetooth: false, realNetwork: false,
  faultInjection: ['fake-wav'],
};
const git = { branch: 'test/web-audio-v18', head: 'deadbeef', dirty: [] };

function baseResult(extra = {}) {
  return createResult({
    suiteId: 'web.e2e', scenarioId: 'WEB-E2E-01', title: 'test baseline', tier: 'release',
    git, environment: { node: process.version, platform: 'win32' }, scope,
    criteria: { clients: 5, windowMs: 150 },
    unverified: [{ id: 'real-device-listening', area: '真实听感', reason: '自动化不含人耳听感' }],
    ...extra,
  });
}

test('result envelope declares schema v1, automated scope, and rejects production/listening claims', () => {
  const r = baseResult();
  assert.equal(r.schemaVersion, RESULT_SCHEMA_VERSION);
  assert.equal(r.kind, RESULT_KIND);
  assert.equal(r.scope.productionTouched, false);
  assert.equal(r.scope.realListening, false);
  assert.match(r.runId, /^run-\d{8}T\d{6}Z-release-web\.e2e-WEB-E2E-01/);
  assert.throws(() => baseResult({ scope: { ...scope, productionTouched: true } }), /productionTouched=false/);
  assert.throws(() => baseResult({ scope: { ...scope, realListening: true } }), /realListening=false/);
  assert.throws(() => createResult({ suiteId: 'x', title: 'x', tier: 'invalid' }), /invalid tier/);
});

test('assertions: pass/fail/skip semantics; skip never counts as pass and blocks required gate', () => {
  const r = baseResult();
  recordAssertion(r, { id: 'WEB-GRAPH-001', category: 'graph', name: 'one source per remote track', status: 'pass', severity: 'blocker', roundId: 'R01' });
  recordAssertion(r, { id: 'WEB-RTP-001', category: 'rtp', name: 'baseline RTP fields', status: 'pass', severity: 'blocker', roundId: 'R01' });
  finalizeResult(r, { cleanup: { chromeClosed: true, sfuStopped: true, tempDirsRemoved: true } });
  assert.equal(r.status, 'pass');
  assert.equal(r.gate.eligible, true);
  assert.equal(r.summary.assertionsPassed, 2);
  assert.equal(r.durationMs >= 0, true);
  assert.equal(r.cleanup.chromeClosed, true);
  validateResult(r);

  const f = baseResult({ tier: 'commit' });
  recordAssertion(f, { id: 'WEB-GRAPH-002', category: 'graph', name: 'bad graph', status: 'fail', severity: 'blocker' });
  finalizeResult(f);
  assert.equal(f.status, 'fail');
  assert.equal(f.gate.eligible, false);
  assert.ok(f.gate.blockers.some(x => x.includes('WEB-GRAPH-002 fail')));

  const s = baseResult({ tier: 'commit' });
  recordAssertion(s, { id: 'WEB-RTP-002', category: 'rtp', name: 'required field skipped', status: 'skip', severity: 'blocker', detail: 'schema 2 missing' });
  finalizeResult(s);
  assert.equal(s.status, 'blocked');
  assert.equal(s.summary.assertionsSkipped, 1);
  assert.equal(s.summary.assertionsPassed, 0);
  assert.equal(s.gate.eligible, false);

  const o = baseResult({ tier: 'commit' });
  recordAssertion(o, { id: 'NATIVE-LIVE-001', category: 'native-audio', name: 'optional live check', status: 'skip', severity: 'info', required: false, detail: 'privacy/hardware window not available' });
  recordAssertion(o, { id: 'NATIVE-UNIT-001', category: 'native-route', name: 'unit pass', status: 'pass', severity: 'blocker' });
  finalizeResult(o);
  assert.equal(o.status, 'pass');
  assert.equal(o.gate.eligible, true);
  assert.equal(o.summary.assertionsSkipped, 1);
  assert.ok(o.unverified.some(u => u.id === 'assertion:NATIVE-LIVE-001'), 'optional skip is recorded as unverified, not pass');

  const none = baseResult();
  finalizeResult(none);
  assert.equal(none.status, 'error');
  assert.equal(none.gate.eligible, false);
  assert.throws(() => { const p = baseResult(); recordAssertion(p, { id: 'X-1', category: 'x', name: 'x', status: 'fail' }); finalizeResult(p, { status: 'pass' }); }, /cannot mark result pass/);
});

test('rounds preserve cumulative + window deltas and route/transition counter deltas; first sample is null', () => {
  const r = baseResult();
  recordRound(r, {
    roundId: 'R01', phase: 'baseline', impairment: { profile: 'none' },
    clients: [{
      id: 'T1', name: 'T1', role: 'talker', type: 'web',
      graph: { counters: { sourcesCreated: 4, sourcesReleased: 0, routesCreated: 4, routesReplaced: 0, routesReleased: 0, elementsCreated: 4, elementsReleased: 0, outputCreateCount: 1, outputCloseCount: 0 } },
      rtp: { inbound: [{ peerName: '成员1', trackKind: 'mic', ssrc: 11, packetsReceived: 100, packetsLost: 0, bytesReceived: 5000, concealedSamples: 0, silentConcealedSamples: 0, windowDelta: null }], outbound: [{ senderKind: 'mic', ssrc: 21, packetsSent: 50, bytesSent: 2000, windowDelta: null }] },
      playback: { elementTransitions: { pause: 0, resume: 0, currentlyPaused: 0, windowDelta: null } },
    }],
  });
  recordRound(r, {
    roundId: 'R02', phase: 'soak', impairment: { profile: 'none' },
    clients: [{
      id: 'T1', name: 'T1', role: 'talker', type: 'web',
      graph: { counters: { sourcesCreated: 5, sourcesReleased: 1, routesCreated: 5, routesReplaced: 1, routesReleased: 1, elementsCreated: 5, elementsReleased: 1, outputCreateCount: 1, outputCloseCount: 0 } },
      rtp: { inbound: [{ peerName: '成员1', trackKind: 'mic', ssrc: 11, packetsReceived: 180, packetsLost: 2, bytesReceived: 9000, concealedSamples: 40, silentConcealedSamples: 5 }], outbound: [{ senderKind: 'mic', ssrc: 21, packetsSent: 90, bytesSent: 3600 }] },
      playback: { elementTransitions: { pause: 1, resume: 1, currentlyPaused: 0 } },
    }],
  });
  enrichRoundDeltas(r.rounds);
  const first = r.rounds[0].clients[0], second = r.rounds[1].clients[0];
  assert.equal(first.rtp.inbound[0].windowDelta, null);
  assert.equal(first.rtp.outbound[0].windowDelta, null);
  assert.equal(first.graph.countersDelta, null);
  assert.deepEqual(second.rtp.inbound[0].windowDelta, {
    packetsReceived: 80, packetsLost: 2, bytesReceived: 4000, jitterBufferDelay: null,
    jitterBufferEmittedCount: null, concealedSamples: 40, silentConcealedSamples: 5,
    concealmentEvents: null, fecPacketsReceived: null, fecPacketsDiscarded: null,
    totalSamplesReceived: null, insertedSamplesForDeceleration: null, removedSamplesForAcceleration: null,
    jitterBufferDelayAvgMs: null,
  });
  assert.equal(second.rtp.outbound[0].windowDelta.packetsSent, 40);
  assert.equal(second.rtp.outbound[0].windowDelta.bytesSent, 1600);
  assert.deepEqual(second.graph.countersDelta, { sourcesCreated: 1, sourcesReleased: 1, routesCreated: 1, routesReplaced: 1, routesReleased: 1, elementsCreated: 1, elementsReleased: 1, outputCreateCount: 0, outputCloseCount: 0 });
  assert.deepEqual(second.playback.elementTransitions.windowDelta, { pause: 1, resume: 1 });
  recordAssertion(r, { id: 'WEB-RTP-010', category: 'rtp', name: 'cumulative + delta present', status: 'pass', severity: 'blocker', roundId: 'R02' });
  finalizeResult(r);
  validateResult(r);
  assert.equal(r.summary.rounds, 2);
  assert.equal(r.summary.clients, 1);
});

test('privacy gates reject IPs, local paths, bearer tokens and sensitive keys; sanitizeErrorText neutralizes them', () => {
  const r = baseResult();
  recordAssertion(r, { id: 'SAFE-001', category: 'safety', name: 'local only', status: 'pass', severity: 'blocker' });
  finalizeResult(r);
  assert.equal(privacyFindings(r).length, 0);
  const dir = mkdtempSync(path.join(tmpdir(), 'soundisle-result-'));
  try {
    const ok = writeResult(r, path.join(dir, 'ok.json'));
    assert.ok(ok.bytes > 100);
    assert.equal(ok.findings.length, 0);
    const bad = baseResult({ environment: { chrome: 'Chrome/159', host: '192.168.1.25', home: 'C:\\Users\\tester\\profile' } });
    recordAssertion(bad, { id: 'SAFE-002', category: 'safety', name: 'local only', status: 'pass', severity: 'blocker' });
    finalizeResult(bad);
    assert.throws(() => writeResult(bad, path.join(dir, 'bad.json')), /privacy check failed/);
    assert.ok(privacyFindings([{ token: 'x' }]).some(f => f.kind === 'sensitive-key'));
    assert.match(sanitizeErrorText('failed at C:\\Users\\alice\\x.js via 10.0.0.5 Bearer abcdefghijklmnop'), /<local-path>/);
    assert.match(sanitizeErrorText('failed at C:\\Users\\alice\\x.js via 10.0.0.5 Bearer abcdefghijklmnop'), /<ip>/);
    assert.match(sanitizeErrorText('Bearer abcdefghijklmnop'), /Bearer <redacted>/);
    assert.throws(() => createResult({ suiteId: 'x', title: 'x', artifacts: [{ kind: 'x', path: 'C:\\temp\\a.json' }] }), /artifact path must be relative/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

function schema3Fixture() {
  return {
    schema: 3, kind: 'soundisle-web-audio-diagnostics', version: 'web-v18-schema3', cacheVersion: '20270101-schema3',
    generatedAt: 1000, productionTouched: false, realListening: false,
    privacy: { sanitized: true },
    unverified: [{ id: 'real-device-listening', area: '真实听感', reason: 'not automated' }],
    sampling: { sequence: 2, firstSample: false, previousCapturedAt: 900, capturedAt: 1000, windowMs: 100 },
    app: {
      activeRoutes: 1, routesCreated: 2, routesReplaced: 1, routesReleased: 1, sourcesCreated: 3, sourcesReleased: 1,
      elementsCreated: 2, elementsReleased: 1, output: { state: 'running', createCount: 1, closeCount: 0, sinkError: null },
      routes: [{ peerName: '成员1', peerId: '成员1', kind: 'mic', elementEvents: { pause: 1, playing: 2, ended: 0, error: 0 }, elementTransitions: { pause: 1, resume: 1 }, playFailures: 0 }],
    },
    runtime: {
      inputContextState: 'running', outputContextState: 'running', elementEventTotals: { pause: 1, playing: 2, ended: 0, error: 0 },
      elementTransitions: { pause: 1, resume: 1, currentlyPaused: 0, firstPauseAt: 950, firstResumeAt: 980, lastAbnormalAt: 950, lastAbnormalReason: 'pause', windowDelta: { pause: 1, resume: 1 }, activeRoutePauseCount: 1 },
      routeCounters: { created: 2, replaced: 1, released: 1, active: 1, windowDelta: { created: 0, replaced: 0, released: 0, active: 0 } },
      liveTracks: { mic: true, screen: false, sound: false }, dormantSendTransceivers: { mic: false, screen: true, sound: true },
      routeSignals: [{ routeId: '成员1-mic', peerName: '成员1', kind: 'mic', speaking: true, rms: 0.1, peak: 0.2, rmsDb: -20 }],
      peers: [{ peerId: '成员1', name: '成员1', isSelf: false }],
    },
    rtp: {
      sdp: { audioLevelOffered: true, audioLevelNegotiated: false },
      inbound: [{
        id: 'in1', ssrc: 123, peerName: '成员1', peerId: '成员1', trackKind: 'mic', trackIdentifier: 'track-a',
        packetsReceived: 100, packetsLost: 1, bytesReceived: 4000, jitterMs: 5.5, jitterBufferDelay: 500, jitterBufferEmittedCount: 20000,
        jitterBufferDelayAvgMs: 25, concealedSamples: 50, silentConcealedSamples: 10, concealmentEvents: 2, audioLevel: 0.02,
        windowDelta: { packetsReceived: 40, packetsLost: 1, bytesReceived: 1600, concealedSamples: 30, silentConcealedSamples: 10, jitterBufferDelayAvgMs: 27 },
      }],
      outbound: [{ senderKind: 'mic', ssrc: 456, mid: '0', packetsSent: 50, bytesSent: 2000, retransmittedPacketsSent: 0, nackCount: 0, targetBitrate: 32000, windowDelta: { packetsSent: 20, bytesSent: 800 } }],
      raw: { up: [], down: [] }, error: null,
    },
  };
}

test('diagnostics schema 3 is read directly with full normalized fields, privacy scope, transitions and unverified', () => {
  const d = readDiagnosticsCompat(schema3Fixture());
  assert.equal(d.schema, 3);
  assert.equal(d.compatMode, false);
  assert.deepEqual(d.missingFields, []);
  assert.equal(d.rtp.inbound.length, 1);
  assert.equal(d.rtp.inbound[0].silentConcealedSamples, 10);
  assert.equal(d.rtp.inbound[0].jitterBufferDelayAvgMs, 25);
  assert.equal(d.playback.elementTransitions.resume, 1);
  assert.equal(d.playback.elementTransitions.firstPauseAt, 950);
  assert.equal(d.routeCounters.replaced, 1);
  assert.equal(d.scope.productionTouched, false);
  assert.equal(d.scope.privacy.sanitized, true);
  assert.equal(d.scope.unverified.length, 1);
  assert.equal(d.scope.sampling.windowMs, 100);
  assert.equal(d.rtp.sdp.audioLevelNegotiated, false);
  assert.equal(privacyFindings(d).length, 0);
});

test('v17 schema 2 diagnostics remain readable: raw fallback for silentConcealedSamples, derived avg ms, aliases, explicit missing fields', () => {
  const old = schema3Fixture();
  old.schema = 2; old.version = 'web-v17-diagnostics1'; old.cacheVersion = '20270101-diagnostics1';
  delete old.productionTouched; delete old.realListening; delete old.privacy; delete old.unverified; delete old.sampling;
  for (const k of ['elementTransitions', 'routeCounters', 'liveTracks', 'dormantSendTransceivers']) delete old.runtime[k];
  old.app.routes[0].peerName = 'Alice'; old.app.routes[0].peerId = 'peer-alice';
  delete old.app.routesReplaced;
  old.runtime.peers = [{ peerId: 'peer-alice', name: 'Alice', isSelf: false }];
  old.runtime.routeSignals = [{ routeId: 'peer-alice-mic', peerName: 'Alice', kind: 'mic', speaking: true, rms: 0.1, peak: 0.2, rmsDb: -20 }];
  old.rtp.inbound[0] = {
    id: 'in1', ssrc: 123, peerName: 'Alice', peerId: 'peer-alice', trackKind: 'mic', trackIdentifier: 'track-a',
    packetsReceived: 100, packetsLost: 1, bytesReceived: 4000, jitter: 0.0055, jitterBufferDelay: 500, jitterBufferEmittedCount: 20000,
    concealedSamples: 50, audioLevel: 0.02,
  };
  delete old.rtp.sdp;
  old.rtp.raw.down = [{ id: 'in1', type: 'inbound-rtp', kind: 'audio', ssrc: 123, silentConcealedSamples: 7, concealmentEvents: 1, address: '192.168.1.5' }];
  const d = readDiagnosticsCompat(old);
  assert.equal(d.schema, 2);
  assert.equal(d.compatMode, true);
  assert.equal(d.rtp.inbound[0].peerName, '成员1');
  assert.equal(d.rtp.inbound[0].peerId, '成员1');
  assert.equal(d.rtp.inbound[0].silentConcealedSamples, 7);
  assert.equal(d.fieldSources.silentConcealedSamples, 'raw-fallback');
  assert.equal(d.rtp.inbound[0].jitterBufferDelayAvgMs, 25);
  assert.equal(d.rtp.inbound[0].jitterMs, 5.5);
  assert.equal(d.rtp.inbound[0].windowDelta, null);
  assert.equal(d.playback.elementTransitions, null);
  assert.equal(d.routeCounters.replaced, null);
  for (const expected of ['runtime.elementTransitions', 'scope.productionTouched', 'scope.realListening', 'scope.privacy', 'scope.unverified', 'scope.sampling', 'routeCounters.replaced', 'routeCounters.windowDelta', 'rtp.sdp']) {
    assert.ok(d.missingFields.includes(expected), `missingFields should include ${expected}`);
  }
  assert.equal(JSON.stringify(d).includes('Alice'), false, 'legacy peer name must not leak into normalized metrics');
  assert.equal(JSON.stringify(d).includes('192.168.1.5'), false, 'raw IP must not leak into normalized metrics');
  assert.equal(privacyFindings(d).length, 0);
});

test('committed v17 schema 2 E2E diagnostics bundle remains readable without leaking raw peer/IP data', () => {
  const file = new URL('../tests/browser/results/v17-diagnostics-e2e-QA-T1.json', import.meta.url);
  const bundle = JSON.parse(readFileSync(file, 'utf8'));
  const d = readDiagnosticsCompat(bundle);
  assert.equal(d.schema, 2);
  assert.equal(d.compatMode, true);
  assert.equal(d.rtp.inbound.length, 4);
  assert.ok(d.rtp.inbound.every(x => typeof x.packetsReceived === 'number' && x.packetsReceived > 0));
  assert.ok(d.rtp.inbound.every(x => /^成员\d+$/.test(x.peerName || '')));
  assert.equal(d.rtp.inbound[0].jitterBufferDelayAvgMs > 0, true);
  assert.ok(d.missingFields.includes('runtime.elementTransitions'));
  assert.equal(JSON.stringify(d).match(/QA-T|192\.168\.|127\.0\.0\.1|198\.18\./), null, 'normalized schema 2 metrics must not leak peer names or IPs');
  assert.equal(privacyFindings(d).length, 0);
});
