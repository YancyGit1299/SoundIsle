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
  sanitizeErrorText, addUnverified, setTriage, gitSnapshot, HUMAN_TEST_POLICY, TRIAGE_BUCKETS, canonicalTriageBucket,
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
    assert.ok(privacyFindings([{ secret: 'x' }, { headers: {} }, { access: 'abc' }]).some(f => f.kind === 'sensitive-key'));
    assert.ok(privacyFindings([{ trackIdentifier: '2ED6041C187806E8-mic' }]).some(f => f.kind === 'track-id'));
    assert.ok(privacyFindings([{ trackId: '7D768624FD45B240' }]).some(f => f.kind === 'track-id'));
    assert.ok(privacyFindings([{ routeId: 'peer-alice-mic' }]).some(f => f.kind === 'route-id'));
    assert.ok(privacyFindings([{ peerId: 'peer-alice' }]).some(f => f.kind === 'peer-id'));
    assert.ok(privacyFindings([{ usernameFragment: 'TBSpjXPcXVJkirBW' }]).some(f => f.kind === 'ice-ufrag'));
    assert.equal(privacyFindings([{ routeId: '成员1-mic', trackIdentifier: 'track-1', usernameFragment: '<redacted-ice-ufrag>' }]).length, 0);
    assert.ok(privacyFindings([{ note: 'addr 2001:db8::1 here' }]).some(f => f.kind === 'ipv6'));
    assert.equal(privacyFindings([{ generatedAtIso: '2027-01-01T10:06:02.362Z' }]).some(f => f.kind === 'ipv6'), false, 'timestamps are not IPv6');
    assert.equal(privacyFindings([{ room: { code: 'present' } }]).length, 0, 'presence-only room object is not a room code');
    assert.match(sanitizeErrorText('failed at C:\\Users\\alice\\x.js via 10.0.0.5 Bearer abcdefghijklmnop'), /<local-path>/);
    assert.match(sanitizeErrorText('failed at C:\\Users\\alice\\x.js via 10.0.0.5 Bearer abcdefghijklmnop'), /<ip>/);
    assert.match(sanitizeErrorText('path C:\\Users\\Alice Smith\\secret.txt stays hidden'), /<local-path>/);
    assert.match(sanitizeErrorText('peer 2001:db8::1 joined'), /<ip>/);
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
        id: 'in1', ssrc: 123, peerName: '成员1', peerId: '成员1', trackKind: 'mic', trackIdentifier: 'track-1',
        packetsReceived: 100, packetsLost: 1, bytesReceived: 4000, jitter: 0.0055, jitterMs: 5.5, jitterBufferDelay: 500, jitterBufferEmittedCount: 20000,
        jitterBufferDelayAvgMs: 25, concealedSamples: 50, silentConcealedSamples: 10, concealmentEvents: 2, audioLevel: 0.02,
        jitterBufferTargetDelay: 510, jitterBufferMinimumDelay: 490, insertedSamplesForDeceleration: 2, removedSamplesForAcceleration: 1,
        totalProcessingDelay: 520, totalSamplesDuration: 10.5, totalSamplesReceived: 500, totalAudioEnergy: 0.01,
        fecPacketsReceived: 1, fecPacketsDiscarded: 0,
        windowDelta: {
          packetsReceived: 40, packetsLost: 1, bytesReceived: 1600, jitterBufferDelay: 200, jitterBufferEmittedCount: 8000,
          concealedSamples: 30, silentConcealedSamples: 10, concealmentEvents: 1, jitterBufferDelayAvgMs: 25,
        },
      }],
      outbound: [{
        senderKind: 'mic', ssrc: 456, mid: '0', packetsSent: 50, bytesSent: 2000,
        retransmittedPacketsSent: 0, nackCount: 0, targetBitrate: 32000, active: true,
        windowDelta: { packetsSent: 20, bytesSent: 800 },
      }],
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
  assert.match(d.rtp.inbound[0].trackIdentifier, /^track-\d+$/);
  assert.match(d.routeSignals[0].routeId, /^成员\d+-mic$/);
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
  assert.equal(JSON.stringify(d).includes('peer-alice'), false, 'legacy peer id must not leak into normalized metrics');
  assert.equal(JSON.stringify(d).includes('track-a'), false, 'legacy track id must not leak into normalized metrics');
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
  assert.match(d.rtp.inbound[0].trackIdentifier, /^track-\d+$/);
  assert.ok(d.routeSignals.every(s => /^成员\d+-(?:mic|sound|screen)$/.test(s.routeId || '')));
  assert.equal(JSON.stringify(d).match(/[0-9A-Fa-f]{8,}-(?:mic|sound|screen)|[0-9a-f]{8}-[0-9a-f]{4}-/), null, 'normalized schema 2 metrics must not leak raw track/route ids');
  assert.equal(JSON.stringify(d).match(/QA-T|192\.168\.|127\.0\.0\.1|198\.18\./), null, 'normalized schema 2 metrics must not leak peer names or IPs');
  assert.equal(privacyFindings(d).length, 0);
});

test('validateResult rejects forged gate/summary, optional-only pass, and tampered blockers', () => {
  const forged = baseResult();
  recordAssertion(forged, { id: 'WEB-X-001', category: 'graph', name: 'required failure', status: 'fail', severity: 'blocker' });
  finalizeResult(forged);
  assert.equal(forged.status, 'fail');
  const tampered = structuredClone(forged);
  tampered.gate = { required: true, eligible: true, blockers: [] };
  assert.throws(() => validateResult(tampered), /status pass is inconsistent|gate\.eligible|blockers/);

  const optionalOnly = baseResult();
  recordAssertion(optionalOnly, { id: 'OPT-001', category: 'info', name: 'optional pass', status: 'pass', severity: 'info', required: false });
  finalizeResult(optionalOnly);
  assert.equal(optionalOnly.status, 'error', 'no required assertion means error, never pass');
  assert.equal(optionalOnly.gate.eligible, false);
  assert.ok(optionalOnly.gate.blockers.includes('no required assertions recorded'));

  const badSummary = baseResult();
  recordAssertion(badSummary, { id: 'WEB-X-002', category: 'graph', name: 'pass', status: 'pass', severity: 'blocker' });
  recordRound(badSummary, { roundId: 'R01', phase: 'baseline', clients: [{ id: 'T1', name: 'T1', role: 'talker' }] });
  finalizeResult(badSummary);
  const tamperedCounts = structuredClone(badSummary);
  tamperedCounts.summary.clients = 5;
  assert.throws(() => validateResult(tamperedCounts), /summary\.clients/);

  const extraBlocker = structuredClone(badSummary);
  extraBlocker.gate.blockers = ['made-up blocker'];
  assert.throws(() => validateResult(extraBlocker), /gate\.blockers|eligible result/);
});

test('enrichRoundDeltas handles explicit null placeholders on later rounds and flags counter resets', () => {
  const rounds = [
    {
      roundId: 'R01', phase: 'baseline',
      clients: [{
        id: 'T1', name: 'T1', role: 'talker',
        graph: { counters: { sourcesCreated: 4, routesCreated: 4, routesReleased: 0, outputCreateCount: 1, outputCloseCount: 0 } },
        rtp: { inbound: [{ peerName: '成员1', ssrc: 1, packetsReceived: 100, packetsLost: 0, bytesReceived: 1000, windowDelta: null }] },
        playback: { elementTransitions: { pause: 0, resume: 0, windowDelta: null } },
      }],
    },
    {
      roundId: 'R02', phase: 'churn',
      clients: [{
        id: 'T1', name: 'T1', role: 'talker',
        graph: { counters: { sourcesCreated: 6, routesCreated: 6, routesReleased: 2, outputCreateCount: 1, outputCloseCount: 0 }, countersDelta: null },
        rtp: { inbound: [{ peerName: '成员1', ssrc: 1, packetsReceived: 180, packetsLost: 1, bytesReceived: 1800, windowDelta: null }] },
        playback: { elementTransitions: { pause: 1, resume: 1, windowDelta: null } },
      }],
    },
    {
      roundId: 'R03', phase: 'reset',
      clients: [{
        id: 'T1', name: 'T1', role: 'talker',
        graph: { counters: { sourcesCreated: 1, routesCreated: 1, routesReleased: 0, outputCreateCount: 1, outputCloseCount: 0 } },
        rtp: { inbound: [{ peerName: '成员1', ssrc: 1, packetsReceived: 20, packetsLost: 0, bytesReceived: 200, windowDelta: null }] },
        playback: { elementTransitions: { pause: 0, resume: 0, windowDelta: null } },
      }],
    },
  ];
  enrichRoundDeltas(rounds);
  const [r1, r2, r3] = rounds.map(r => r.clients[0]);
  assert.equal(r1.rtp.inbound[0].windowDelta, null);
  assert.equal(r2.rtp.inbound[0].windowDelta.packetsReceived, 80);
  assert.equal(r2.rtp.inbound[0].windowDelta.bytesReceived, 800);
  assert.deepEqual(r2.graph.countersDelta, { sourcesCreated: 2, routesCreated: 2, routesReleased: 2, outputCreateCount: 0, outputCloseCount: 0 });
  assert.deepEqual(r2.playback.elementTransitions.windowDelta, { pause: 1, resume: 1 });
  assert.equal(r3.rtp.inbound[0].windowDelta, null);
  assert.equal(r3.rtp.inbound[0].windowReset, true);
  assert.equal(r3.graph.countersDelta, null);
  assert.equal(r3.graph.countersReset, true);
  assert.equal(r3.playback.elementTransitions.windowDelta, null);
  assert.equal(r3.playback.elementTransitions.windowReset, true);
});

test('schema 3 completeness reports missing new fields instead of treating them as pass', () => {
  const incomplete = schema3Fixture();
  delete incomplete.runtime.liveTracks;
  delete incomplete.runtime.elementTransitions.firstPauseAt;
  delete incomplete.rtp.inbound[0].jitterBufferTargetDelay;
  delete incomplete.rtp.inbound[0].silentConcealedSamples;
  delete incomplete.rtp.inbound[0].concealmentEvents;
  delete incomplete.rtp.sdp;
  const d = readDiagnosticsCompat(incomplete);
  for (const name of ['runtime.liveTracks.mic', 'runtime.liveTracks.screen', 'runtime.liveTracks.sound', 'runtime.elementTransitions.firstPauseAt', 'inbound.jitterBufferTargetDelay', 'inbound.silentConcealedSamples', 'inbound.concealmentEvents', 'rtp.sdp']) {
    assert.ok(d.missingFields.includes(name), `missingFields should include ${name}`);
  }
  const unsanitized = schema3Fixture();
  unsanitized.privacy = { sanitized: false };
  assert.ok(readDiagnosticsCompat(unsanitized).missingFields.includes('scope.privacy.sanitized'));
});

test('zero-human test policy fields and automated-pass / human-listening-unverified gate are always emitted', () => {
  const pkg = { web: { version: 'web-v18-schema3', sha256: 'a'.repeat(64) }, native: { version: '0.2.0-rc.15', sha256: 'b'.repeat(64) } };
  const r = baseResult({ package: pkg });
  assert.equal(r.humanTest, false);
  assert.equal(r.realListening, false);
  assert.equal(r.productionTouched, false);
  assert.equal(r.productionRoomTouched, false);
  assert.equal(r.humanListening.status, 'unverified');
  assert.equal(r.humanListening.humanTest, false);
  assert.equal(r.humanListening.realListening, false);
  assert.equal(r.humanListening.productionRoomTouched, false);
  assert.equal(r.gate.automatedPass, false);
  assert.equal(r.gate.automatedStatus, 'automated-fail');
  assert.equal(r.gate.humanListening, 'unverified');
  assert.deepEqual(r.package, pkg);
  assert.equal(baseResult().package, null);
  recordAssertion(r, { id: 'FINAL-001', category: 'policy', name: 'automation passes', status: 'pass', severity: 'blocker' });
  finalizeResult(r, { cleanup: { portsFree: true } });
  assert.equal(r.status, 'pass');
  assert.equal(r.gate.eligible, true);
  assert.equal(r.gate.automatedPass, true);
  assert.equal(r.gate.automatedStatus, 'automated-pass');
  assert.equal(r.gate.humanListening, 'unverified', 'automated pass never becomes human listening pass');
  assert.equal(r.humanListening.status, 'unverified');
  validateResult(r);
  // Tampering with the zero-human declarations / gate must be rejected.
  for (const mutate of [
    x => { x.humanTest = true; },
    x => { x.realListening = true; },
    x => { x.productionRoomTouched = true; },
    x => { x.humanListening.status = 'pass'; },
    x => { x.gate.humanListening = 'verified'; },
    x => { x.gate.automatedStatus = 'human-pass'; },
    x => { x.gate.automatedPass = false; },
  ]) {
    const bad = JSON.parse(JSON.stringify(r));
    mutate(bad);
    assert.throws(() => validateResult(bad), /zero-human|human-listening|automated|gate\.|humanListening/);
  }
});

test('failure triage uses the canonical final bucket list and normalizes legacy names', () => {
  assert.deepEqual([...TRIAGE_BUCKETS], ['INFRA', 'FIXTURE', 'FLAKY', 'GRAPH', 'SHARE', 'LIFECYCLE', 'PLAYBACK', 'GAIN', 'RTP', 'DIAG', 'NATIVE-DEVICE', 'NATIVE-AUDIO', 'NATIVE-VIDEO', 'INTEROP', 'FEATURE-GAP', 'EXPECTATION']);
  assert.equal(canonicalTriageBucket('TRIAGE-TEST-EXPECTATION'), 'EXPECTATION');
  assert.equal(canonicalTriageBucket('TRIAGE-NATIVE-ROUTE'), 'NATIVE-DEVICE');
  assert.equal(canonicalTriageBucket('TRIAGE-NATIVE-FPS'), 'NATIVE-VIDEO');
  assert.equal(canonicalTriageBucket('INTEROP'), 'INTEROP');
  assert.throws(() => canonicalTriageBucket('NOT-A-BUCKET'), /invalid triage bucket/);

  const r = baseResult();
  setTriage(r, { performed: true, buckets: [
    { bucket: 'TRIAGE-TEST-EXPECTATION', owner: 'lead', severity: 'major', assertionIds: ['A-1'], nextAction: 'calibrate test' },
    { bucket: 'TRIAGE-NATIVE-ROUTE', owner: 'native', severity: 'major', assertionIds: ['B-1'], nextAction: 'investigate route' },
    { bucket: 'INFRA', owner: 'infra', severity: 'blocker', assertionIds: ['SAFE-1'], nextAction: 'rerun in clean window' },
  ] });
  assert.deepEqual(r.triage.buckets.map(b => b.bucket), ['EXPECTATION', 'NATIVE-DEVICE', 'INFRA']);
  recordAssertion(r, { id: 'A-1', category: 'x', name: 'x', status: 'pass', severity: 'info' });
  finalizeResult(r);
  validateResult(r);
  assert.throws(() => setTriage(baseResult(), { performed: true, buckets: [{ bucket: 'NOPE', owner: 'x', severity: 'minor', assertionIds: [], nextAction: 'x' }] }), /invalid triage bucket/);
});
