// Phase 1 schema 3 contract tests: privacy sanitizer, window deltas, and source
// invariants around diagnostic counters. Node-only and deterministic.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const app = readFileSync(new URL('../site/app.js', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const html = readFileSync(new URL('../site/index.html', import.meta.url), 'utf8').replace(/\r\n/g, '\n');

test('schema 3 diagnostics source contract: new normalized fields, SDP audioLevel, transitions/timestamps, route counters and scope/unverified', () => {
  assert.match(app, /const bundle=\{schema:3,kind:'soundisle-web-audio-diagnostics',version:AUDIO_TEST_TAG,cacheVersion:AUDIO_CACHE_VERSION,generatedAt:Date\.now\(\),generatedAtIso:new Date\(\)\.toISOString\(\),app,runtime,rtp\};/);
  const collectFn = app.slice(app.indexOf('async function collectRtpAudioStats(){'), app.indexOf('async function collectDiagnosticsRuntime('));
  for (const field of ['silentConcealedSamples', 'concealmentEvents', 'jitterBufferDelayAvgMs', 'jitterMs', 'jitterBufferTargetDelay', 'jitterBufferMinimumDelay', 'insertedSamplesForDeceleration', 'removedSamplesForAcceleration', 'totalProcessingDelay', 'windowDelta']) {
    assert.ok(collectFn.includes(field), `RTP collector includes ${field}`);
  }
  assert.match(collectFn, /audioLevelOffered/);
  assert.match(collectFn, /audioLevelNegotiated/);
  const runtimeFn = app.slice(app.indexOf('async function collectDiagnosticsRuntime('), app.indexOf('function diagnosticsSanitizeBundle('));
  for (const field of ['elementTransitions', 'routeCounters', 'liveTracks', 'dormantSendTransceivers', 'firstPauseAt', 'firstResumeAt', 'lastAbnormalAt']) {
    assert.ok(runtimeFn.includes(field), `runtime collector includes ${field}`);
  }
  assert.match(app, /const elementTransitionState=\{pause:0,resume:0,firstPauseAt:null,firstResumeAt:null,lastAbnormalAt:null,lastAbnormalReason:''\};/);
  assert.match(app, /if\(tr\.pausedSeen\)\{tr\.resume\+\+;if\(tr\.firstResumeAt==null\)tr\.firstResumeAt=at;/);
  assert.match(app, /if\(!tr\.pausedSeen\)\{tr\.pausedSeen=true;tr\.pause\+\+;if\(tr\.firstPauseAt==null\)tr\.firstPauseAt=at;/);
  assert.match(app, /noteRouteAbnormal\(route,'pause',at\);/);
  assert.match(app, /noteRouteAbnormal\(route,'play-failed',route\.lastPlayError\.at\);/);
  assert.match(app, /routesReleased\+\+;if\(reason==='replace'\)routesReplaced\+\+;/);
  assert.match(app, /if\(t\)\{\n   \/\/ A new track for an existing peer\+kind is a real route replacement\.\n   if\(p\.audios\[k\]\|\|p\.audioRoutes\[k\]\)releaseAudioRoute\(p,k,'replace'\);\n   createAudioRoute\(p,k,t\);\n  \}else if\(p\.audios\[k\]\|\|p\.audioRoutes\[k\]\)\{\n   \/\/ Detach \/ track-ended \/ removal is a plain release, not a replacement\.\n   releaseAudioRoute\(p,k,'removed'\);/);
  assert.match(app, /dormantSendTransceivers\[k\]=!!senders\?\.\[k\]&&!senders\[k\]\.track&&!liveTracks\[k\]/);
  assert.match(app, /async function renderAudioDiagnostics\(\)\{/);
  assert.match(app, /const bundle=await buildAudioDiagnosticsBundle\(\);\n  if\(seq!==diagRenderSeq\)return;\n  pre\.textContent=bundle\.diagnosticsText/);
  assert.match(app, /完整诊断采集失败，拒绝复制未脱敏文本/);
  assert.match(app, /const sanitized=diagnosticsSanitizeBundle\(bundle\);/);
  assert.match(app, /diagnosticsApplyWindow\(sanitized\);/);
  assert.match(app, /sanitized\.diagnosticsText=audioDiagnosticsText\(sanitized\.app\)\+'\\n'\+formatRtpDiagnosticsText\(sanitized\);/);
  assert.match(html, /网页音频诊断版 v18-schema3/);
  assert.match(html, /20270101-schema3/);
});

function sanitizerContext(fixedClub = false) {
  const start = app.indexOf('function diagnosticsSanitizeBundle(rawBundle){');
  const end = app.indexOf('const DIAG_WINDOW_INBOUND=');
  assert.ok(start > 0 && end > start, 'sanitizer source exists');
  const ctx = { fixedClub };
  vm.createContext(ctx);
  new vm.Script(`${app.slice(start, end)};globalThis.__sanitize=diagnosticsSanitizeBundle;`).runInContext(ctx);
  return ctx;
}

function rawBundle() {
  return {
    schema: 3, kind: 'soundisle-web-audio-diagnostics', version: 'web-v18-schema3',
    generatedAt: 1000,
    app: {
      output: { state: 'running', sink: 'dev-out', requestedSink: 'dev-out', appliedSink: 'dev-out', sinkId: 'dev-out', sinkEvents: [{ requested: 'dev-out', ok: true }], sinkErrors: [{ sink: 'dev-out', name: 'NotFoundError', message: 'missing' }], sinkError: { sink: 'dev-out', name: 'NotFoundError', message: 'missing', reason: 'select' } },
      outputs: [{ deviceId: 'dev-out', label: 'Alice Headset' }],
      routes: [{ id: 'peerA-mic', routeId: 'peerA-mic', peerId: 'peerA', peerName: '小明', kind: 'mic', sink: 'dev-out', sinkError: { sink: 'dev-out' }, sinkEvents: [{ requested: 'dev-out' }], elementEvents: { pause: 0, playing: 1 }, elementTransitions: { pause: 0, resume: 0 }, track: { id: '00AA11BB22CC33DD-mic' } }],
      recentRoutes: [{ id: 'peerB-mic', peerId: 'peerB', peerName: '小明', kind: 'mic' }],
      routesCreated: 2, routesReleased: 0, routesReplaced: 0, sourcesCreated: 3, sourcesReleased: 0,
    },
    runtime: {
      inputContextState: 'running', outputContextState: 'running', routeCount: 1,
      selectedOutput: 'dev-out', selectedOutputLabel: 'Alice Headset',
      devices: [{ kind: 'audiooutput', label: 'Alice Headset', deviceId: 'dev-out', groupId: 'grp' }, { kind: 'audioinput', label: 'Built-in Mic', deviceId: 'dev-in', groupId: 'grp2' }],
      peers: [{ peerId: 'peerA', name: '小明', isSelf: false }, { peerId: 'peerB', name: '小明', isSelf: false }, { peerId: 'self1', name: 'Me', isSelf: true }],
      routeSignals: [{ routeId: 'peerA-mic', peerId: 'peerA', peerName: '小明', kind: 'mic', speaking: true, rms: 0.1 }],
      selfTrack: { id: '382d2e7b-0de5-4ae2-96c0-a077fc7b9790', settings: { deviceId: 'dev-in', sampleRate: 48000 } },
      senders: { mic: { trackSettings: { deviceId: 'dev-in' }, encodings: [] } },
      elements: [{ index: 0, paused: false, trackIds: ['00AA11BB22CC33DD-mic'] }],
      token: 'secret-token', roomCode: 'ROOM999', password: 'hunter2', privateKey: '-----BEGIN PRIVATE KEY-----\nabc\n-----END PRIVATE KEY-----',
      userAgent: 'Mozilla/5.0 C:\\Users\\Alice\\AppData\\Local\\Chrome',
    },
    rtp: {
      error: null, sdp: { audioLevelOffered: true, audioLevelNegotiated: false },
      inbound: [{ id: 'in1', ssrc: 1, peerId: 'peerA', peerName: '小明', trackIdentifier: '00AA11BB22CC33DD-mic', trackKind: 'mic', packetsReceived: 100, bytesReceived: 4000, jitterBufferDelay: 500, jitterBufferEmittedCount: 20000, silentConcealedSamples: 1 }],
      outbound: [{ senderKind: 'mic', mid: '0', packetsSent: 50, bytesSent: 2000 }],
      raw: {
        up: [{ type: 'local-candidate', id: 'c1', address: '192.168.1.9', ip: '192.168.1.9', relatedAddress: '10.0.0.1', port: 5000, usernameFragment: 'TBSpjXPcXVJkirBW' }, { type: 'outbound-rtp', id: 'out1', trackIdentifier: '382d2e7b-0de5-4ae2-96c0-a077fc7b9790', iceLocalUsernameFragment: '1TWA' }],
        down: [{ type: 'remote-candidate', id: 'c2', address: '127.0.0.1', ip: '::1', port: 17838 }, { type: 'inbound-rtp', id: 'in1', trackIdentifier: '00AA11BB22CC33DD-mic' }],
      },
    },
  };
}

test('privacy sanitizer aliases peers/devices, redacts IPs and local paths, deletes credentials/room codes and sets scope fields', () => {
  const ctx = sanitizerContext(false);
  const out = ctx.__sanitize(rawBundle());
  const json = JSON.stringify(out);
  for (const forbidden of ['小明', 'Alice', 'Bob', 'peerA', 'peerB', 'Me', 'self1', 'dev-out', 'dev-in', 'ROOM999', 'hunter2', 'secret-token', '00AA11BB22CC33DD-mic', '382d2e7b-0de5-4ae2-96c0-a077fc7b9790', 'TBSpjXPcXVJkirBW', '1TWA']) {
    assert.equal(json.includes(`"${forbidden}"`), false, `sanitized bundle must not contain ${forbidden}`);
  }
  for (const pattern of [/192\.168\.1\.9/, /10\.0\.0\.1/, /127\.0\.0\.1/, /::1/, /PRIVATE KEY/, /C:\\\\Users/]) {
    assert.doesNotMatch(json, pattern, `sanitized bundle must not match ${pattern}`);
  }
  assert.equal(out.productionTouched, false);
  assert.equal(out.realListening, false);
  assert.ok(Array.isArray(out.unverified) && out.unverified.length >= 3);
  assert.equal(out.privacy.sanitized, true);
  assert.equal(out.app.routes[0].id, '成员1-mic');
  assert.equal(out.app.routes[0].routeId, '成员1-mic');
  assert.equal(out.app.routes[0].peerId, '成员1');
  assert.equal(out.app.routes[0].peerName, '成员1');
  assert.equal(out.app.recentRoutes[0].peerName, '成员2');
  assert.equal(out.app.recentRoutes[0].peerId, '成员2');
  assert.equal(out.runtime.peers.find(p => p.peerId === '成员1').name, '成员1');
  assert.equal(out.runtime.peers.find(p => p.peerId === '成员2').name, '成员2');
  assert.equal(out.runtime.peers.find(p => p.isSelf).name, '成员3');
  assert.equal(out.runtime.routeSignals[0].routeId, '成员1-mic');
  assert.equal(out.runtime.routeSignals[0].peerName, '成员1');
  assert.equal(out.runtime.devices[0].label, '输出设备1');
  assert.equal(out.runtime.devices[0].deviceId, '<redacted-device-id>');
  assert.equal(out.runtime.selectedOutput, '<redacted-device-id>');
  assert.equal(out.runtime.selectedOutputLabel, '输出设备1');
  assert.equal(out.app.output.sink, '<redacted-device-id>');
  assert.equal(out.app.output.sinkId, '<redacted-device-id>');
  assert.equal(out.app.routes[0].sink, '<redacted-device-id>');
  assert.equal(out.app.routes[0].sinkError.sink, '<redacted-device-id>');
  assert.equal(out.rtp.inbound[0].peerName, '成员1');
  assert.equal(out.rtp.inbound[0].peerId, '成员1');
  assert.equal(out.rtp.raw.up[0].address, '<redacted-ip>');
  assert.equal(out.rtp.raw.up[0].ip, '<redacted-ip>');
  assert.equal(out.rtp.raw.up[0].relatedAddress, '<redacted-ip>');
  assert.equal(out.rtp.raw.down[0].address, '<redacted-ip>');
  assert.equal(out.rtp.raw.down[0].ip, '<redacted-ip>');
  // Peer-derived track ids are aliased consistently across route/runtime/RTP/raw
  // rows; ICE username fragments are redacted as ephemeral credentials.
  assert.match(out.app.routes[0].track.id, /^track-\d+$/);
  assert.equal(out.app.routes[0].track.id, out.runtime.elements[0].trackIds[0]);
  assert.equal(out.app.routes[0].track.id, out.rtp.inbound[0].trackIdentifier);
  assert.equal(out.app.routes[0].track.id, out.rtp.raw.down[1].trackIdentifier);
  assert.match(out.runtime.selfTrack.id, /^track-\d+$/);
  assert.equal(out.runtime.selfTrack.id, out.rtp.raw.up[1].trackIdentifier);
  assert.equal(out.rtp.raw.up[0].usernameFragment, '<redacted-ice-ufrag>');
  assert.equal(out.rtp.raw.up[1].iceLocalUsernameFragment, '<redacted-ice-ufrag>');
  assert.notEqual(out.app.routes[0].id, out.app.recentRoutes[0].id);
  assert.equal(out.runtime.token, undefined);
  assert.equal(out.runtime.roomCode, undefined);
  assert.equal(out.runtime.password, undefined);
  assert.equal(out.runtime.privateKey, undefined);
  assert.match(out.runtime.userAgent, /<redacted-path>/);
  // fixedClub=true reflects production origin in the diagnostic, not in automated results.
  const prod = sanitizerContext(true).__sanitize(rawBundle());
  assert.equal(prod.productionTouched, true);
  assert.equal(prod.realListening, false);
});

test('window delta helper emits firstSample/null then cumulative deltas for RTP, route counters and pause/resume pairs', () => {
  const start = app.indexOf('const DIAG_WINDOW_INBOUND=');
  const end = app.indexOf('function formatRtpMetric(');
  assert.ok(start > 0 && end > start, 'window helper source exists');
  const ctx = {};
  vm.createContext(ctx);
  new vm.Script(`let diagPrevSample=null,diagSampleSeq=0;\n${app.slice(start, end)};globalThis.__win={diagnosticsApplyWindow};`).runInContext(ctx);
  const make = (at, cum, counters, trans) => ({
    schema: 3, app: {}, runtime: { routeCounters: { ...counters, windowDelta: null }, elementTransitions: { ...trans, windowDelta: null } },
    rtp: {
      capturedAt: at,
      inbound: [{ ssrc: 11, id: 'in1', ...cum.in, windowDelta: null }],
      outbound: [{ ssrc: 21, id: 'out1', senderKind: 'mic', ...cum.out, windowDelta: null }],
    },
  });
  const a = make(10000, { in: { packetsReceived: 100, packetsLost: 0, bytesReceived: 4000, jitterBufferDelay: 500, jitterBufferEmittedCount: 20000, concealedSamples: 0, silentConcealedSamples: 0, concealmentEvents: 0 }, out: { packetsSent: 50, bytesSent: 2000, retransmittedPacketsSent: 0, nackCount: 0 } }, { created: 4, replaced: 0, released: 0, active: 4 }, { pause: 0, resume: 0 });
  const b = make(12500, { in: { packetsReceived: 160, packetsLost: 1, bytesReceived: 6400, jitterBufferDelay: 850, jitterBufferEmittedCount: 36000, concealedSamples: 30, silentConcealedSamples: 5, concealmentEvents: 2 }, out: { packetsSent: 80, bytesSent: 3100, retransmittedPacketsSent: 1, nackCount: 2 } }, { created: 5, replaced: 1, released: 1, active: 4 }, { pause: 1, resume: 1 });
  ctx.__win.diagnosticsApplyWindow(a);
  assert.equal(a.sampling.firstSample, true);
  assert.equal(a.sampling.windowMs, null);
  assert.equal(a.rtp.inbound[0].windowDelta, null);
  assert.equal(a.runtime.routeCounters.windowDelta, null);
  ctx.__win.diagnosticsApplyWindow(b);
  assert.equal(b.sampling.firstSample, false);
  assert.equal(b.sampling.sequence, 2);
  assert.equal(b.sampling.windowMs, 2500);
  assert.deepEqual({ ...b.rtp.inbound[0].windowDelta }, {
    packetsReceived: 60, packetsLost: 1, bytesReceived: 2400, jitterBufferDelay: 350,
    jitterBufferEmittedCount: 16000, concealedSamples: 30, silentConcealedSamples: 5,
    concealmentEvents: 2, fecPacketsReceived: null, fecPacketsDiscarded: null,
    totalSamplesReceived: null, insertedSamplesForDeceleration: null, removedSamplesForAcceleration: null,
    jitterBufferDelayAvgMs: 21.875,
  });
  assert.equal(b.rtp.outbound[0].windowDelta.bytesSent, 1100);
  assert.equal(b.rtp.outbound[0].windowDelta.packetsSent, 30);
  assert.deepEqual({ ...b.runtime.routeCounters.windowDelta }, { created: 1, replaced: 1, released: 1, active: 0 });
  assert.deepEqual({ ...b.runtime.elementTransitions.windowDelta }, { pause: 1, resume: 1 });
});
