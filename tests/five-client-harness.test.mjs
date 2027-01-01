// Deterministic Node tests for Phase 2 pure helpers (no browser/SFU/network):
// fake-audio WAV determinism, privacy-safe evidence/artifact sanitizers,
// release/GC assessment (incl. documented Chrome AudioWorklet retention),
// diagnostics contract constants and threshold provenance.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { wavBuffer, isWavBuffer, WAV_SAMPLE_RATE } from '../scripts/e2e/lib/fake-audio.mjs';
import {
  sanitizeEvidenceDeep, sanitizeArtifactDeep, assessGcAudit, aliasTrackId, aliasRouteId, aliasPeerId,
} from '../scripts/e2e/lib/five-client-harness.mjs';
import {
  DOWNLOAD_NAME_RE, findRawNames, V17_COMPAT_KEYS, EXPECTED_VERSION, EXPECTED_CACHE, validateExportedDiagnostics,
} from '../scripts/e2e/lib/diagnostics-contract.mjs';
import { DEFAULT_THRESHOLDS, THRESHOLD_PROVENANCE } from '../scripts/e2e/lib/round-checks.mjs';
import { privacyFindings } from '../scripts/automation/lib/result.mjs';

test('fake WAV: deterministic 16-bit PCM mono 48 kHz with RIFF/WAVE header', () => {
  const a = wavBuffer({ freq: 220, amp: 0.3, seed: 7, seconds: 0.1 });
  const b = wavBuffer({ freq: 220, amp: 0.3, seed: 7, seconds: 0.1 });
  const c = wavBuffer({ noise: true, amp: 0.004, seed: 7, seconds: 0.1 });
  assert.ok(isWavBuffer(a));
  assert.equal(a.length, 44 + Math.round(WAV_SAMPLE_RATE * 0.1) * 2);
  assert.equal(a.toString('ascii', 0, 4), 'RIFF');
  assert.equal(a.toString('ascii', 8, 12), 'WAVE');
  assert.equal(a.readUInt32LE(24), 48000);
  assert.equal(a.readUInt16LE(22), 1); // mono
  assert.equal(a.readUInt16LE(34), 16); // bits
  assert.ok(a.equals(b), 'same seed/params -> identical WAV bytes');
  assert.ok(!a.equals(c), 'noise vs harmonic differ');
  assert.notEqual(Buffer.compare(a.subarray(44), b.subarray(44)), 1);
});

test('alias helpers produce privacy-safe identifiers accepted by result.mjs privacyFindings', () => {
  const track = aliasTrackId('ABCDEF1234567890-mic');
  const route = aliasRouteId('ABCDEF1234567890-mic');
  const peer = aliasPeerId('ABCDEF1234567890');
  assert.match(track, /^track-[0-9a-f]{10}$/);
  assert.match(route, /^route-[0-9a-f]{10}$/);
  assert.match(peer, /^成员-[0-9a-f]{8}$/);
  assert.equal(aliasTrackId(track), track, 'already-safe alias is stable');
  assert.equal(aliasRouteId('成员1-mic'), '成员1-mic', 'sanitized route alias preserved');
  assert.equal(aliasPeerId('成员2'), '成员2', 'sanitized peer alias preserved');
  const probe = { trackId: track, routeId: route, peerId: peer };
  assert.deepEqual(privacyFindings(probe), []);
});

test('sanitizeEvidenceDeep: aliases raw session ids, redacts ICE/device/IP/path/credentials and local account', () => {
  const raw = {
    graph: { routeIds: ['ABCDEF1234567890-mic'], remoteTracks: [{ peerId: 'ABCDEF1234567890', trackId: 'ABCDEF1234567890-mic' }] },
    runtime: {
      selfTrack: { id: '382d2e7b-0de5-4ae2-96c0-a077fc7b9790', settings: { deviceId: 'raw-device-id', channelCount: 1 } },
      elements: [{ trackIds: ['ABCDEF1234567890-mic'] }],
      peerId: 'ABCDEF1234567890',
    },
    rtp: { raw: { up: [{ type: 'local-candidate', address: '127.0.0.1', ip: '10.0.0.5', relatedAddress: '192.168.1.9', usernameFragment: 'ufrag-secret' }] } },
    err: 'failed at C:\\Users\\Alice\\work\\x.js while calling http://127.0.0.1:18080/ws for Alice',
    token: 'should-drop', authorization: 'Bearer abcdefghijklmnop', password: 'x', room: '654321', secret: 'shh',
    routeId: 'rawhex1234-mic',
  };
  const out = sanitizeEvidenceDeep(raw, { workspace: 'C:\\Users\\Alice\\work', username: 'Alice', tempDir: 'C:\\Temp\\si-123' });
  assert.match(out.graph.routeIds[0], /^route-/);
  assert.match(out.graph.remoteTracks[0].peerId, /^成员-/);
  assert.match(out.graph.remoteTracks[0].trackId, /^track-/);
  assert.match(out.runtime.selfTrack.id, /^track-/);
  assert.match(out.runtime.elements[0].trackIds[0], /^track-/);
  assert.equal(out.runtime.selfTrack.settings.deviceId, '<redacted-device-id>');
  assert.equal(out.rtp.raw.up[0].address, '<redacted-ip>');
  assert.equal(out.rtp.raw.up[0].ip, '<redacted-ip>');
  assert.equal(out.rtp.raw.up[0].relatedAddress, '<redacted-ip>');
  assert.equal(out.rtp.raw.up[0].usernameFragment, '<redacted-ice-ufrag>');
  assert.equal(out.token, undefined);
  assert.equal(out.authorization, undefined);
  assert.equal(out.password, undefined);
  assert.equal(out.room, undefined);
  assert.equal(out.secret, undefined);
  assert.match(out.routeId, /^route-/);
  assert.ok(!/127\.0\.0\.1|10\.0\.0\.5|192\.168\.1\.9/.test(out.err), 'no IPv4 remains in error text');
  assert.ok(!/C:\\Users|Alice/.test(out.err), 'no local path/account remains in error text');
  assert.deepEqual(privacyFindings(out), []);
});

test('sanitizeArtifactDeep: idempotent on the sanitized schema-3 field conventions (track-N / 成员N / placeholders)', () => {
  const clean = {
    kind: 'soundisle-web-audio-diagnostics',
    app: { routes: [{ id: '成员1-mic', routeId: '成员1-mic', peerId: '成员1', track: { id: 'track-2', kind: 'audio' } }] },
    runtime: {
      selfTrack: { id: 'track-1', settings: { deviceId: '<redacted-device-id>' } },
      elements: [{ trackIds: ['track-1'] }],
      devices: [{ kind: 'audioinput', label: '输入设备1', deviceId: '<redacted-device-id>', groupId: '<redacted-device-id>' }],
      routeSignals: [{ routeId: '成员1-mic', peerName: '成员1', kind: 'mic', speaking: true, rms: 0.1 }],
      liveTracks: { mic: true, screen: false, sound: false },
      dormantSendTransceivers: { mic: false, screen: true, sound: true },
      routeCounters: { created: 4, replaced: 0, released: 0, active: 4, windowDelta: { created: 0, replaced: 0, released: 0, active: 0 } },
      elementTransitions: { pause: 0, resume: 0, currentlyPaused: 0, windowDelta: { pause: 0, resume: 0 } },
    },
    rtp: {
      error: null, sdp: { audioLevelOffered: true, audioLevelNegotiated: false },
      inbound: [{ peerName: '成员1', peerId: '成员1', trackIdentifier: 'track-2', packetsReceived: 10, packetsLost: 0, bytesReceived: 500, silentConcealedSamples: 0 }],
      raw: { up: [{ type: 'local-candidate', address: '<redacted-ip>', ip: '<redacted-ip>', relatedAddress: '', usernameFragment: '<redacted-ice-ufrag>' }] },
    },
    productionTouched: false, realListening: false,
    privacy: { sanitized: true, peerAliases: true, deviceAliases: true, ipRedacted: true, pathsRedacted: true, rawAudioStored: false, credentialsRedacted: true },
    unverified: [{ id: 'real-device-listening', area: 'a', reason: 'r' }, { id: 'rtp-audio-level', area: 'a', reason: 'r' }, { id: 'production-room', area: 'a', reason: 'r' }],
  };
  assert.deepEqual(privacyFindings(clean), [], 'fixture itself is already privacy-clean');
  const { value, redactions } = sanitizeArtifactDeep(clean, {});
  assert.equal(redactions, 0, 'already-sanitized bundle needs no further Node redaction');
  assert.deepEqual(value, clean);
  assert.deepEqual(privacyFindings(value), []);
  // Raw ids still get transformed if an app build regresses.
  const regressed = JSON.parse(JSON.stringify(clean));
  regressed.app.routes[0].track.id = 'ABCDEF1234567890-mic';
  regressed.runtime.selfTrack.id = '382d2e7b-0de5-4ae2-96c0-a077fc7b9790';
  regressed.rtp.raw.up[0].address = '127.0.0.1';
  regressed.rtp.raw.up[0].usernameFragment = 'plain-ufrag';
  const fixed = sanitizeArtifactDeep(regressed, {});
  assert.ok(fixed.redactions >= 4);
  assert.match(fixed.value.app.routes[0].track.id, /^track-/);
  assert.match(fixed.value.runtime.selfTrack.id, /^track-/);
  assert.equal(fixed.value.rtp.raw.up[0].address, '<redacted-ip>');
  assert.equal(fixed.value.rtp.raw.up[0].usernameFragment, '<redacted-ice-ufrag>');
  assert.deepEqual(privacyFindings(fixed.value), []);
});

test('assessGcAudit: allows only documented closed AudioWorklet retention and rejects live/leaked graph state', () => {
  const base = {
    clientName: 'QA-T1', inputContextsCreated: 1, domAnchors: 0, activeRoutes: 0, outputState: 'closed', inputCtxState: null,
    heap: { mediaStreamAudioSourceNodes: 0, mediaElementAudioSourceNodes: 0, appGainNodes: 0, appAudioContexts: 1, audioWorkletNodes: 1, mediaStreamDestinationNodes: 1, waveShaperNodes: 0, dynamicsCompressorNodes: 0, audioDestinationNodes: 0, analyserNodes: 1 },
    audit: { appSourcesAlive: 0, appGainsAlive: 0, appContextsAlive: ['closed'], sourceDetailsAlive: 0, appDestinationsAlive: 0 },
  };
  const entry = over => ({ ...base, ...over, heap: { ...base.heap, ...(over.heap || {}) }, audit: { ...base.audit, ...(over.audit || {}) } });
  const gc = clients => ({ allCollected: true, clients });
  const ok = assessGcAudit(gc({ T1: entry({}) }));
  assert.equal(ok.ok, true, JSON.stringify(ok.issues));
  assert.equal(ok.actual['QA-T1'].retainedClosedWorkletContexts, 1);
  assert.equal(ok.actual['QA-T1'].workletBackedInputContextsCreated, 1);
  assert.equal(ok.actual['QA-T1'].knownChromeAudioWorkletRetention, true);
  // Closed wrapper collected by a future Chrome build: also pass.
  const collected = assessGcAudit(gc({ T1: entry({ heap: { appAudioContexts: 0, audioWorkletNodes: 0, mediaStreamDestinationNodes: 0, analyserNodes: 0 }, audit: { appContextsAlive: [] } }) }));
  assert.equal(collected.ok, true);
  // A retained input MediaStreamDestination (part of Chrome's worklet retention) is allowed up to input contexts created; more is a leak.
  assert.equal(assessGcAudit(gc({ T1: entry({ audit: { appDestinationsAlive: 1 } }) })).ok, true);
  assert.equal(assessGcAudit(gc({ T1: entry({ audit: { appDestinationsAlive: 2 } }) })).ok, false);
  // A non-closed context, a live route source/gain/output-chain node, a DOM anchor or residual route must fail.
  for (const bad of [
    entry({ audit: { appContextsAlive: ['running'] } }),
    entry({ heap: { mediaStreamAudioSourceNodes: 1 } }),
    entry({ heap: { appGainNodes: 1 } }),
    entry({ heap: { waveShaperNodes: 1 } }),
    entry({ heap: { dynamicsCompressorNodes: 1 } }),
    entry({ heap: { audioDestinationNodes: 1 } }),
    entry({ domAnchors: 1 }),
    entry({ activeRoutes: 1 }),
    entry({ outputState: 'running' }),
    entry({ inputCtxState: 'running' }),
    entry({ heap: { appAudioContexts: 2, audioWorkletNodes: 2 }, audit: { appContextsAlive: ['closed', 'closed'] } }), // exceeds 1 input context created
    entry({ heap: { analyserNodes: 2 } }), // more retained analysers than input contexts
  ]) {
    const res = assessGcAudit(gc({ T1: bad }));
    assert.equal(res.ok, false, `expected fail for ${JSON.stringify({ heap: bad.heap, audit: bad.audit, dom: bad.domAnchors, routes: bad.activeRoutes })}`);
  }
  // A rejoined client (2 worklet input contexts) may retain 2 closed wrappers.
  const rejoined = assessGcAudit(gc({ Q5: entry({ inputContextsCreated: 2, heap: { appAudioContexts: 2, audioWorkletNodes: 2, mediaStreamDestinationNodes: 2, analyserNodes: 2 }, audit: { appContextsAlive: ['closed', 'closed'] } }) }));
  assert.equal(rejoined.ok, true, JSON.stringify(rejoined.issues));
  // Missing collection is never a pass.
  assert.equal(assessGcAudit({ allCollected: false, clients: {} }).ok, false);
  assert.equal(assessGcAudit(null).ok, false);
});

test('diagnostics contract constants: filename, v17 field surface, raw-name scan, version/cache', () => {
  assert.equal(EXPECTED_VERSION, 'web-v18-schema3');
  assert.equal(EXPECTED_CACHE, '20270101-schema3');
  assert.match('soundisle-web-v18-schema3-diagnostics-20270101-182216.json', DOWNLOAD_NAME_RE);
  assert.doesNotMatch('soundisle-web-v17-diagnostics1-diagnostics-20270101-182216.json', DOWNLOAD_NAME_RE);
  assert.doesNotMatch('soundisle-web-v18-schema3-diagnostics-20270101-182216 (1).json', DOWNLOAD_NAME_RE);
  for (const k of ['top', 'app', 'runtime', 'rtp', 'inbound', 'outbound']) assert.ok(Array.isArray(V17_COMPAT_KEYS[k]) && V17_COMPAT_KEYS[k].length > 0, `v17 ${k} keys present`);
  for (const k of ['schema', 'version', 'diagnosticsText', 'kind', 'generatedAt', 'inbound', 'outbound', 'elementEventTotals', 'routeSignals']) {
    assert.ok([...V17_COMPAT_KEYS.top, ...V17_COMPAT_KEYS.runtime, ...V17_COMPAT_KEYS.rtp, ...V17_COMPAT_KEYS.inbound, ...V17_COMPAT_KEYS.outbound].includes(k), `v17 surface includes ${k}`);
  }
  const bundle = { diagnosticsText: 'SoundIsle 远端音频诊断 · 网页音频诊断版 v18-schema3 QA-T1 C:\\Users\\Alice\\x 127.0.0.1', app: { routes: [{ peerName: '成员1' }] } };
  const hits = findRawNames(bundle, { testNames: ['QA-T1', 'QA-T2'], localUsername: 'Alice' });
  assert.ok(hits.some(h => h.name === 'test-name:QA-T1'));
  assert.ok(hits.some(h => h.name === 'test-name-pattern'));
  assert.ok(hits.some(h => h.name === 'local-username'));
  assert.deepEqual(findRawNames({ diagnosticsText: 'SoundIsle 远端音频诊断 · 网页音频诊断版 v18-schema3 成员1', app: { routes: [{ peerName: '成员1' }] } }, { testNames: ['QA-T1'], localUsername: 'Alice' }), []);
});

test('baseline thresholds are explicit and carry calibration provenance (no hidden hard-coded concealment=0)', () => {
  const required = ['masterWindows', 'masterWindowMs', 'masterMeanRmsMin', 'masterPeakMax', 'talkerRouteRmsMin', 'quietRouteRmsMax', 'inboundLostMax', 'jitterMsMax', 'jitterBufferDelayAvgMsMax', 'remoteTargetGain'];
  for (const k of required) assert.ok(typeof DEFAULT_THRESHOLDS[k] === 'number' && Number.isFinite(DEFAULT_THRESHOLDS[k]), `threshold ${k}`);
  assert.equal(DEFAULT_THRESHOLDS.masterWindows, 20);
  assert.equal(DEFAULT_THRESHOLDS.masterWindowMs, 150);
  assert.equal(DEFAULT_THRESHOLDS.inboundLostMax, 0);
  for (const k of ['source', 'masterWindows', 'masterMeanRmsMin', 'masterPeakMax', 'talkerRouteRmsMin', 'quietRouteRmsMax', 'inboundLostMax', 'jitterMsMax', 'jitterBufferDelayAvgMsMax', 'concealment', 'note']) {
    assert.ok(typeof THRESHOLD_PROVENANCE[k] === 'string' && THRESHOLD_PROVENANCE[k].length > 10, `provenance ${k}`);
  }
  assert.match(THRESHOLD_PROVENANCE.concealment, /NOT hard-coded/);
  assert.match(THRESHOLD_PROVENANCE.inboundLostMax, /packetsLost=0/);
});

test('diagnostics contract accepts negative cumulative packetsLost (WebRTC late/reordered reclassification)', () => {
  // Evidence from clean release-gate WEB-E2E-08 R02 (delay+jitter+reorder):
  // QA-Q3 exported packetsLost=-2 on one inbound stream while windowDelta.packetsLost=0.
  const bundle = JSON.parse(readFileSync(new URL('./browser/results/phase5/triage/WEB-E2E-08-r02-negative-packetsLost/WEB-E2E-08-R02-QA-Q3.json', import.meta.url), 'utf8').replace(/^\uFEFF/, ''));
  assert.ok(bundle.rtp.inbound.some(r => r.packetsLost === -2), 'fixture has negative cumulative packetsLost');
  assert.ok(bundle.rtp.inbound.every(r => r.windowDelta && r.windowDelta.packetsLost === 0), 'window lost is still 0');
  const contract = validateExportedDiagnostics(bundle, { downloadName: 'soundisle-web-v18-schema3-diagnostics-20270102-013320.json', expectRoutes: 4 });
  assert.equal(contract.required.ok, true, JSON.stringify(contract.required.missing));
  assert.ok(!contract.failures.includes('requiredFields'));
});
