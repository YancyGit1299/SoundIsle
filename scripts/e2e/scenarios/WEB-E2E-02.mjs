// WEB-E2E-02 - repeated join/leave, mic on/off, deaf on/off and the real member
// volume slider, on the five-client local-SFU room.
//
// Room: QA-T1/QA-T2 talkers + QA-Q3/QA-Q4/QA-Q5 quiet open mics, every remote
// member at 200%. Actions use the real UI paths (trusted CDP clicks):
//   R02 QA-Q5 real #leave -> 4 present / 3 remote routes each
//   R03 QA-Q5 real #join rejoin (auto mic) -> 5 peers / 4 routes again
//   R04 QA-T1 real #mic off -> remote routes stay (member-muted, gain still 200%)
//   R05 QA-T1 real #mic on  -> route audio + halo restored
//   R06 QA-Q4 real #deaf on -> local gain 0 / user-deafened, anchors still playing
//   R07 QA-Q4 real #deaf off -> gains + master RMS restored
//   R08 QA-Q3 member-volume slider via the real "adjust member volume" row button
//       and the inserted range (200 -> 100 -> 0 -> 200) on QA-T1 only
//       (controls QA-T2 / QA-Q4); checks gain isolation and member-mute vs local
//       gain semantics.
// Every round: 20x150ms master RMS, graph/route counters, real SFU RTP,
// contexts, transitions, real #audioDiagExport downloads for every exporting
// client, and continuity vs the previous round. Baseline R01 runs the shared
// checkBaselineRound; final all-client leave + GC + release round runs
// checkReleaseRound. No product/SFU/harness files are modified.
//
// Privacy: raw page identifiers (peer/track/route/device IDs) stay inside page
// functions; evidence carries only booleans, counts and synthetic QA-* names.
import { pfSnapshot, pfMeasureRoutes, pfMemberVolumeUi, pfReleaseQa, pfRememberPeerMic, pfComparePeerMic, pfSetRemoteVolume200 } from './lib/page-fns.mjs';
import { ev, chk, measureRound, leaveClient, rejoinClient, leaveAll, gcAudit, sleep, hostGate, ALL, NAME } from './lib/envx.mjs';
import { verifyRound } from './lib/round-verify.mjs';
import { checkBaselineRound, checkReleaseRound, DEFAULT_THRESHOLDS, THRESHOLD_PROVENANCE } from '../lib/round-checks.mjs';
import { assessGcAudit } from '../lib/five-client-harness.mjs';

const T1 = NAME.T1, T2 = NAME.T2, Q3 = NAME.Q3, Q4 = NAME.Q4, Q5 = NAME.Q5;
const OBSERVERS_AFTER_Q5_LEAVE = [T1, T2, Q3, Q4];

const snap = (env, name) => ev(env, name, pfSnapshot);
const routes = (env, name, items) => ev(env, name, pfMeasureRoutes, items);
const routeBy = (snapshot, peerName, kind = 'mic') => (snapshot?.routes || []).find(r => r.peerName === peerName && r.kind === kind) || null;
const peerBy = (snapshot, name) => (snapshot?.peers || []).find(p => p.name === name) || null;
const close = (a, b, tol = 0.15) => typeof a === 'number' && typeof b === 'number' && Math.abs(a - b) <= tol;

export default {
  id: 'WEB-E2E-02',
  title: 'Five-client local-SFU action matrix 02: real #leave/#join churn, #mic on/off, #deaf mute/unmute, real member-volume slider 200->100->0->200; per-round graph/RTP/context/transitions/counters/master RMS/real export and final release',
  tier: 'commit',
  faultInjection: [],
  criteria: {
    plannedRoundIds: ['R01', 'R02', 'R03', 'R04', 'R05', 'R06', 'R07', 'R08', 'R90'],
    rounds: ['R01', 'R02', 'R03', 'R04', 'R05', 'R06', 'R07', 'R08', 'R90'],
    clients: { talkers: [T1, T2], quietOpenMics: [Q3, Q4, Q5], remoteMemberVolumePct: 200 },
    actions: [
      'R02: QA-Q5 real trusted #leave click; observers keep 3 remote routes',
      'R03: QA-Q5 real trusted #join rejoin; auto-mic; 5 peers / 4 routes',
      'R04: QA-T1 real trusted #mic off (member-muted; local gain stays 200%)',
      'R05: QA-T1 real trusted #mic on (media + halo restored)',
      'R06: QA-Q4 real trusted #deaf on (targetGain 0, anchors still playing)',
      'R07: QA-Q4 real trusted #deaf off (targetGain 2 restored)',
      'R08: QA-Q3 real adjust-member-volume button + inserted range 200->100->0->200 on QA-T1 only',
    ],
    masterSignal: { windows: 20, windowMs: 150, quietThreshold: 0.01, baselineMeanRmsMin: 0.02, baselinePeakMax: 1.0 },
    gainTolerance: 0.15,
    export: 'every exporting round, all present clients, real trusted #audioDiagExport click -> download -> schema-3 contract',
    thresholds: { ...DEFAULT_THRESHOLDS },
    thresholdProvenance: { ...THRESHOLD_PROVENANCE },
    syntheticFixture: 'QA-* names are synthetic test peers; fake WAV stimulus only; no real microphone/speaker',
  },
  async run(env) {
    await hostGate(env, { label: 'WEB-E2E-02' });
    await env.start();
    env.log('WEB-E2E-02 start: baseline round R01');
    const rounds = {};

    // ---------------------------------------------------------------- R01 baseline
    rounds.R01 = await measureRound(env, { roundId: 'R01', phase: 'baseline', extra: { note: 'all 5 present, all mic on, all remote members 200%, no sharing' } });
    await checkBaselineRound(env, rounds.R01, { present: env.clientIds, left: [] });
    await env.throwIfFailed();
    const baseSignal = Object.fromEntries(rounds.R01.clients.map(c => [c.name, c.signal?.meanRms]));
    // QA-T1/QA-T2 each hear only the other talker (plus quiet mics) -> stable
    // ±15% master envelope. QA-Q3/Q4/Q5 hear BOTH talkers mixed through the
    // nonlinear dynamics-compressor/limiter: their master RMS legitimately
    // varies ~±20% run-to-run with talker phase/limiter state (observed
    // 0.34–0.42 for the same two-talker mix across runs), so action rounds use
    // a documented wider envelope for those listeners. Audibility lower bounds,
    // silentWindows=0, peak<1 and the R01 ±15% baseline check are unchanged.
    const bounds = (low = 0.85, high = 1.15) => Object.fromEntries(Object.entries(baseSignal).map(([n, v]) => {
      const listener = n === Q3 || n === Q4 || n === Q5;
      return [n, {
        meanRmsMin: +(v * (listener ? Math.min(low, 0.72) : low)).toFixed(4),
        meanRmsMax: +(v * (listener ? Math.max(high, 1.38) : high)).toFixed(4),
      }];
    }));

    // ================================================================ A) QA-Q5 leaves and rejoins
    await ev(env, T1, pfRememberPeerMic, { peerName: Q5, slot: 'q5-leave-rejoin' });
    const beforeLeave = { q5: await snap(env, Q5), t1: await snap(env, T1), q3: await snap(env, Q3) };
    const leaveRes = await leaveClient(env, Q5);
    await env.waitForAll(() => {
      const remotes = [...peers.values()].filter(p => p !== self);
      const d = audioDiagnostics();
      return peers.size === 4 && remotes.length === 3 && !remotes.some(p => p.name === 'QA-Q5') && d.activeRoutes === 3
        && document.querySelectorAll('#audios audio').length === 3 && d.routes.every(r => r.reason === 'ok' && r.anchorPaused === false);
    }, { clients: OBSERVERS_AFTER_Q5_LEAVE, label: '4 peers / 3 remote routes after QA-Q5 left', timeoutMs: 15000 });
    const afterLeave = { t1: await snap(env, T1), q3: await snap(env, Q3), q5: await snap(env, Q5) };

    rounds.R02 = await measureRound(env, {
      roundId: 'R02', phase: 'action-leave', present: OBSERVERS_AFTER_Q5_LEAVE, left: [Q5], export: 'present',
      extra: { action: 'QA-Q5 real #leave', expectedRoutes: 3 },
    });
    await verifyRound(env, rounds.R02, {
      scenario: '02', tag: 'R02', present: OBSERVERS_AFTER_Q5_LEAVE, left: [Q5],
      perClient: {
        [T1]: { continuity: { routesReleased: 1, sourcesReleased: 1, elementsReleased: 1, auditSourcesDisconnected: 1 } },
        [T2]: { continuity: { routesReleased: 1, sourcesReleased: 1, elementsReleased: 1, auditSourcesDisconnected: 1 } },
        [Q3]: { continuity: { routesReleased: 1, sourcesReleased: 1, elementsReleased: 1, auditSourcesDisconnected: 1 } },
        [Q4]: { continuity: { routesReleased: 1, sourcesReleased: 1, elementsReleased: 1, auditSourcesDisconnected: 1 } },
        [Q5]: { continuity: { routesReleased: 4, sourcesReleased: 4, elementsReleased: 4, auditSourcesDisconnected: 5, outputCloseCount: 1 } },
      },
    });
    await env.throwIfFailed();
    await chk(env, {
      id: 'WEB-LIFE-0201', category: 'lifecycle', name: 'QA-Q5 real trusted #leave: leaves room, releases 4 routes/anchors, closes input+output AudioContexts, disconnects WebAudio Sources (no leftovers)',
      ok: leaveRes.wasInRoom === true && leaveRes.left === true && leaveRes.state?.activeRoutes === 0 && leaveRes.state?.domAnchors === 0
        && leaveRes.state?.outputState === 'closed' && leaveRes.state?.inputContextNull === true && leaveRes.state?.outputCtxNull === true
        && leaveRes.state?.liveTracks && Object.values(leaveRes.state.liveTracks).every(v => v === false)
        && beforeLeave.q5.diag.activeRoutes === 4 && beforeLeave.q5.room?.selfName === Q5
        && afterLeave.q5.room === null && afterLeave.q5.self === null && afterLeave.q5.diag.activeRoutes === 0 && afterLeave.q5.dom.audios === 0
        && afterLeave.q5.audit.contexts.filter(c => c.own === false && !['closed', 'collected'].includes(c.state)).length === 0,
      expected: { left: true, activeRoutes: 0, domAnchors: 0, outputState: 'closed', inputCtxNull: true, nonClosedAppContexts: 0 },
      actual: {
        leaveRes, before: { activeRoutes: beforeLeave.q5.diag.activeRoutes, peers: beforeLeave.q5.peers.length, mic: beforeLeave.q5.self?.mic },
        after: { room: afterLeave.q5.room, activeRoutes: afterLeave.q5.diag.activeRoutes, audios: afterLeave.q5.dom.audios, output: afterLeave.q5.diag.output.state, input: afterLeave.q5.self?.inputCtxState, liveTracks: afterLeave.q5.liveTracks, appContexts: afterLeave.q5.audit.contexts },
      },
      roundId: 'R02',
    });
    await chk(env, {
      id: 'WEB-LIFE-0202', category: 'lifecycle', name: 'After member leaves, remaining 4 clients immediately release that member route/anchor/Source (activeRoutes 4->3, exactly +1 released), no rebuild storm/duplicate Source; remaining members stay continuous',
      ok: afterLeave.t1.diag.activeRoutes === 3 && afterLeave.t1.peers.length === 4 && !afterLeave.t1.peers.some(p => p.name === Q5)
        && beforeLeave.t1.audit.appSourcesCreated === afterLeave.t1.audit.appSourcesCreated
        && afterLeave.t1.diag.counters.routesReleased === beforeLeave.t1.diag.counters.routesReleased + 1
        && afterLeave.t1.diag.counters.sourcesReleased === beforeLeave.t1.diag.counters.sourcesReleased + 1
        && afterLeave.t1.dom.audios === 3 && afterLeave.t1.routes.every(r => r.reason === 'ok')
        && afterLeave.t1.diag.recentRoutes.some(r => r.peerName === Q5 && r.kind === 'mic' && r.endReason === 'member-left')
        && rounds.R02.clients.every(c => c.name === Q5 || (c.signal?.meanRms > 0.02 && c.signal?.silentWindows === 0 && c.signal?.windows >= 20)),
      expected: { observerRoutes: 3, releasedDelta: 1, sourceCreatedDelta: 0, releaseReason: 'member-left', masterMeanRms: '>0.02', silentWindows: 0 },
      actual: {
        t1Before: { activeRoutes: beforeLeave.t1.diag.activeRoutes, peers: beforeLeave.t1.peers.length, appSourcesCreated: beforeLeave.t1.audit.appSourcesCreated, routesReleased: beforeLeave.t1.diag.counters.routesReleased },
        t1After: { activeRoutes: afterLeave.t1.diag.activeRoutes, peers: afterLeave.t1.peers.length, appSourcesCreated: afterLeave.t1.audit.appSourcesCreated, routesReleased: afterLeave.t1.diag.counters.routesReleased, sourcesReleased: afterLeave.t1.diag.counters.sourcesReleased, audios: afterLeave.t1.dom.audios, recentRoutes: afterLeave.t1.diag.recentRoutes },
        r02Signal: rounds.R02.clients.map(c => ({ name: c.name, status: c.extra?.status, meanRms: c.signal?.meanRms, silentWindows: c.signal?.silentWindows })),
      },
      roundId: 'R02',
    });

    // --- QA-Q5 rejoins through real #join ---
    const rejoinRes = await rejoinClient(env, Q5);
    await env.waitForAll(() => {
      const remotes = [...peers.values()].filter(p => p !== self);
      const d = audioDiagnostics();
      return peers.size === 5 && remotes.length === 4 && remotes.every(p => p.mic && p.tracks?.mic?.readyState === 'live' && p.audioRoutes?.mic?.src && p.audios?.mic && !p.audios.mic.paused)
        && !!tracks.mic && tracks.mic.readyState === 'live' && processors.has(tracks.mic)
        && d.activeRoutes === 4 && d.output.state === 'running' && d.routes.every(r => r.reason === 'ok' && r.anchorPaused === false);
    }, { clients: ALL, label: '5 peers / 4 routes / own mic live after QA-Q5 rejoin', timeoutMs: 25000 });
    // Rebuilt peer objects default to 100% member volume: restore every remote
    // member to 200% through the real member-volume slider UI on all clients,
    // then wait for the talking halos to settle (new peer meters warm up).
    const restoreVol = {};
    for (const c of ALL) restoreVol[c] = await ev(env, c, pfSetRemoteVolume200);
    await env.waitForAll(() => {
      const remotes = [...peers.values()].filter(p => p !== self);
      return peers.size === 5 && remotes.every(p => p.speaking === ['QA-T1', 'QA-T2'].includes(p.name))
        && audioDiagnostics().routes.every(r => r.level === 2 && r.targetGain === 2 && r.gainNodeValue != null && Math.abs(r.gainNodeValue - 2) < 0.15 && r.reason === 'ok');
    }, { clients: ALL, label: 'after QA-Q5 rejoin: 200% member volume restored + talking halos settled on all 5 clients', timeoutMs: 15000 });
    const afterRejoin = { q5: await snap(env, Q5), t1: await snap(env, T1), q3: await snap(env, Q3) };
    const q5TrackCompare = await ev(env, T1, pfComparePeerMic, { peerName: Q5, slot: 'q5-leave-rejoin' });

    rounds.R03 = await measureRound(env, { roundId: 'R03', phase: 'action-rejoin', extra: { action: 'QA-Q5 real #join', expectedRoutes: 4 } });
    await verifyRound(env, rounds.R03, {
      scenario: '02', tag: 'R03', present: ALL, left: [],
      perClient: {
        [T1]: { continuity: { routesCreated: 1, sourcesCreated: 1, elementsCreated: 1, auditSourcesCreated: 1 } },
        [T2]: { continuity: { routesCreated: 1, sourcesCreated: 1, elementsCreated: 1, auditSourcesCreated: 1 } },
        [Q3]: { continuity: { routesCreated: 1, sourcesCreated: 1, elementsCreated: 1, auditSourcesCreated: 1 } },
        [Q4]: { continuity: { routesCreated: 1, sourcesCreated: 1, elementsCreated: 1, auditSourcesCreated: 1 } },
        [Q5]: { continuity: { routesCreated: 4, sourcesCreated: 4, elementsCreated: 4, auditSourcesCreated: 5, outputCreateCount: 1 } },
      },
    });
    await env.throwIfFailed();
    await chk(env, {
      id: 'WEB-LIFE-0203', category: 'lifecycle', name: 'QA-Q5 real trusted #join rejoin: 5-peer room restored, observers rebuild exactly 1 route/Source for QA-Q5 (route +1 created; new live route Source; SFU may keep the <peerId>-mic receiver track id stable across rejoin so historical disconnected Source records for the same id are tolerated, never a live duplicate); own input/output AudioContexts rebuilt',
      ok: rejoinRes.rejoined === true && afterRejoin.q5.room?.selfName === Q5 && afterRejoin.q5.peers.length === 5 && afterRejoin.q5.diag.activeRoutes === 4
        && afterRejoin.q5.self?.mic === true && afterRejoin.q5.self?.micReadyState === 'live' && afterRejoin.q5.self?.gateIsWorklet === true && afterRejoin.q5.self?.processorCount === 1
        && afterRejoin.q5.diag.inputContextState === 'running' && afterRejoin.q5.diag.output.state === 'running'
        && afterRejoin.t1.diag.activeRoutes === 4 && afterRejoin.t1.peers.length === 5 && afterRejoin.t1.dom.audios === 4
        && afterRejoin.t1.diag.counters.routesCreated === beforeLeave.t1.diag.counters.routesCreated + 1
        && afterRejoin.t1.diag.counters.sourcesCreated === beforeLeave.t1.diag.counters.sourcesCreated + 1
        && q5TrackCompare.hadBefore === true && q5TrackCompare.hasNow === true
        && routeBy(afterRejoin.t1, Q5)?.reason === 'ok' && routeBy(afterRejoin.t1, Q5)?.targetGain === 2
        // Remote mic routes only: trackSourceMap also lists the client's OWN mic
        // (self capture source is not a route source -> live 0).
        && Object.entries(afterRejoin.t1.trackSourceMap).filter(([k]) => k.endsWith(':mic') && !k.startsWith(T1 + ':')).every(([, v]) => v.live === 1 && v.otherSources === 0)
        && Object.values(restoreVol).every(r => r.reached === true)
        && ALL.every(c => restoreVol[c].routes.every(r => r.kind !== 'mic' || (r.level === 2 && r.targetGain === 2 && close(r.gain, 2))))
        && afterRejoin.t1.audit.contexts.filter(c => c.own === false && c.state === 'running').length === 2,
      expected: { rejoined: true, peers: 5, ownRoutes: 4, observerRoutes: 4, observerRoutesCreatedDelta: 1, observerSourcesCreatedDelta: 1, liveRouteSourcesPerTrack: 1, sfuReceiverTrackId: 'may stay stable across rejoin; rebuild is proven by +1 route/+1 source and exactly 1 live route Source', memberVolumeRestoredToPct: 200, observerPerTrackLiveSources: 1 },
      actual: {
        rejoinRes,
        q5: { room: afterRejoin.q5.room, peers: afterRejoin.q5.peers.length, activeRoutes: afterRejoin.q5.diag.activeRoutes, mic: afterRejoin.q5.self?.mic, micReadyState: afterRejoin.q5.self?.micReadyState, processorCount: afterRejoin.q5.self?.processorCount, gateIsWorklet: afterRejoin.q5.self?.gateIsWorklet, inputCtx: afterRejoin.q5.diag.inputContextState, outputCtx: afterRejoin.q5.diag.output.state },
        observerT1: { peers: afterRejoin.t1.peers.length, activeRoutes: afterRejoin.t1.diag.activeRoutes, audios: afterRejoin.t1.dom.audios, routesCreated: afterRejoin.t1.diag.counters.routesCreated, routesCreatedBefore: beforeLeave.t1.diag.counters.routesCreated, sourcesCreated: afterRejoin.t1.diag.counters.sourcesCreated, sourcesCreatedBefore: beforeLeave.t1.diag.counters.sourcesCreated, remoteTrackIdStableAcrossRejoin: q5TrackCompare.same, q5Route: routeBy(afterRejoin.t1, Q5), trackSourceMap: afterRejoin.t1.trackSourceMap, appContexts: afterRejoin.t1.audit.contexts },
        volumeRestore: Object.fromEntries(Object.entries(restoreVol).map(([c, r]) => [c, { reached: r.reached, changed: r.changed }])),
      },
      roundId: 'R03',
    });

    // ================================================================ B) QA-T1 real #mic off / on
    const beforeMicOff = { t1: await snap(env, T1), q3: await snap(env, Q3) };
    await env.click(T1, '#mic'); // real trusted click on the mic toggle -> toggle('mic') -> replace('mic', null)
    await env.waitFor(T1, () => !tracks.mic && processors.size === 0 && !!senders.mic && !senders.mic.track && audioDiagnostics().activeRoutes === 4 && audioDiagnostics().summary.reason === 'ok', { label: 'QA-T1 mic off: no self mic/processor, sender track null, 4 routes still active', timeoutMs: 12000 });
    await env.waitForAll(() => {
      const p = [...peers.values()].find(x => x.name === 'QA-T1');
      const d = audioDiagnostics();
      // NOTE: the classified `reason` is computed by audioDiagnostics().routes;
      // the raw route object (p.audioRoutes.mic) has no `.reason` field.
      const rv = d.routes.find(r => r.peerName === 'QA-T1');
      return peers.size === 5 && p && p.mic === false && p.tracks?.mic && rv && rv.reason === 'member-muted'
        && rv.targetGain === 2 && p.audios?.mic && p.audios.mic.paused === false && p.speaking === false && d.activeRoutes === 4;
    }, { clients: [T2, Q3, Q4, Q5], label: 'observers classify QA-T1 as member-muted (route + gain kept, anchor playing)', timeoutMs: 12000 });
    const afterMicOff = { t1: await snap(env, T1), q3: await snap(env, Q3) };
    const rmsDuringMicOff = await routes(env, Q3, [{ name: T1, kind: 'mic', ms: 420 }, { name: T2, kind: 'mic', ms: 420 }, { name: Q4, kind: 'mic', ms: 320 }]);

    rounds.R04 = await measureRound(env, { roundId: 'R04', phase: 'action-mic-off', extra: { action: 'QA-T1 #mic off', expectedRoutes: 4 } });
    await verifyRound(env, rounds.R04, {
      scenario: '02', tag: 'R04', present: ALL, left: [],
      perClient: {
        [T1]: {
          liveTracks: { mic: false, screen: false, sound: false }, dormant: { mic: true, screen: true, sound: true },
          signal: bounds()[T1],
          audio: { outboundTargets: [], frozenOutboundKinds: [], allowedKinds: ['mic'] },
          continuity: { auditSourcesDisconnected: 1 },
        },
        // QA-T2's own master only contains the other members (T1 + 3 quiet mics).
        // With QA-T1's mic off, T2 hears only quiet routes -> master legitimately
        // drops to the quiet floor. QA-Q3/Q4/Q5 still hear loud QA-T2 and stay well
        // above 0.02 but below their two-talker baseline.
        [T2]: { routeReasons: { [T1]: 'member-muted' }, routeMeasures: { talkers: false, quiet: true, expectedGain: 2 }, rtp: { maxFrozenInbound: 1 }, signal: { silentWindows: null, meanRmsMin: 0.0005, meanRmsMax: 0.03, peakMaxAbs: 0.08 } },
        [Q3]: { routeReasons: { [T1]: 'member-muted' }, routeMeasures: { talkers: false, quiet: true, expectedGain: 2 }, rtp: { maxFrozenInbound: 1 }, signal: { meanRmsMin: +Math.max(0.02, baseSignal[Q3] * 0.4).toFixed(4), meanRmsMax: +(baseSignal[Q3] * 0.9).toFixed(4) } },
        [Q4]: { routeReasons: { [T1]: 'member-muted' }, routeMeasures: { talkers: false, quiet: true, expectedGain: 2 }, rtp: { maxFrozenInbound: 1 }, signal: { meanRmsMin: +Math.max(0.02, baseSignal[Q4] * 0.4).toFixed(4), meanRmsMax: +(baseSignal[Q4] * 0.9).toFixed(4) } },
        [Q5]: { routeReasons: { [T1]: 'member-muted' }, routeMeasures: { talkers: false, quiet: true, expectedGain: 2 }, rtp: { maxFrozenInbound: 1 }, signal: { meanRmsMin: +Math.max(0.02, baseSignal[Q5] * 0.4).toFixed(4), meanRmsMax: +(baseSignal[Q5] * 0.9).toFixed(4) } },
      },
    });
    await env.throwIfFailed();
    const q3T1Route = routeBy(afterMicOff.q3, T1), q3T2Route = routeBy(afterMicOff.q3, T2);
    await chk(env, {
      id: 'WEB-LIFE-0204', category: 'lifecycle', name: 'QA-T1 real #mic off: own tracks.mic/processor/sender track released, input ctx kept, remote routes stay (no rebuild); observers classify member-muted (gain still 200%, anchor keeps playing)',
      ok: beforeMicOff.t1.self?.mic === true && beforeMicOff.t1.self?.gateIsWorklet === true && beforeMicOff.t1.self?.processorCount === 1
        && afterMicOff.t1.self?.mic === false && afterMicOff.t1.self?.processorCount === 0 && afterMicOff.t1.self?.senderTracks?.mic === false
        && afterMicOff.t1.diag.inputContextState === 'running' && afterMicOff.t1.diag.output.state === 'running' && afterMicOff.t1.diag.activeRoutes === 4
        && afterMicOff.t1.audit.appSourcesDisconnected === beforeMicOff.t1.audit.appSourcesDisconnected + 1 && afterMicOff.t1.audit.appSourcesCreated === beforeMicOff.t1.audit.appSourcesCreated
        && q3T1Route?.reason === 'member-muted' && q3T1Route?.memberMuted === true && q3T1Route?.targetGain === 2 && close(q3T1Route?.gainNodeValue, 2)
        && q3T1Route?.anchorPaused === false && q3T1Route?.anchorMuted === true && q3T1Route?.muteReason === 'member-muted'
        && peerBy(afterMicOff.q3, T1)?.mic === false && peerBy(afterMicOff.q3, T1)?.hasRoute?.mic === true
        && q3T2Route?.reason === 'ok' && close(q3T2Route?.gainNodeValue, 2)
        && afterMicOff.q3.diag.counters.routesCreated === beforeMicOff.q3.diag.counters.routesCreated
        && afterMicOff.q3.diag.counters.routesReleased === beforeMicOff.q3.diag.counters.routesReleased
        && afterMicOff.q3.diag.counters.sourcesCreated === beforeMicOff.q3.diag.counters.sourcesCreated
        && afterMicOff.q3.dom.audios === 4,
      expected: { selfMic: false, processorCount: 0, senderHasTrack: false, inputCtx: 'running', observerRouteReason: 'member-muted', memberMuted: true, targetGain: 2, gain: 2, anchorPaused: false, routeRebuild: 0 },
      actual: {
        t1Before: { mic: beforeMicOff.t1.self?.mic, gateWorklet: beforeMicOff.t1.self?.gateIsWorklet, processorCount: beforeMicOff.t1.self?.processorCount, appSourcesDisconnected: beforeMicOff.t1.audit.appSourcesDisconnected, routesCreated: beforeMicOff.t1.diag.counters.routesCreated },
        t1After: { mic: afterMicOff.t1.self?.mic, processorCount: afterMicOff.t1.self?.processorCount, senderTracks: afterMicOff.t1.self?.senderTracks, inputCtx: afterMicOff.t1.diag.inputContextState, outputCtx: afterMicOff.t1.diag.output.state, activeRoutes: afterMicOff.t1.diag.activeRoutes, appSourcesCreated: afterMicOff.t1.audit.appSourcesCreated, appSourcesDisconnected: afterMicOff.t1.audit.appSourcesDisconnected },
        q3: { routeT1: q3T1Route, routeT2: q3T2Route, peerT1Mic: peerBy(afterMicOff.q3, T1)?.mic, counters: afterMicOff.q3.diag.counters, audios: afterMicOff.q3.dom.audios },
      },
      roundId: 'R04',
    });
    await chk(env, {
      id: 'WEB-LIFE-0205', category: 'lifecycle', name: 'Member-mute semantics != local gain: during QA-T1 mic-off the observer route still has targetGain=2/GainNode~2 (memberMuted only affects classification), real route RMS ~0 while other talker/quiet routes stay audible',
      ok: rmsDuringMicOff.find(x => x.name === T1)?.ok === true && rmsDuringMicOff.find(x => x.name === T1)?.rms < 0.002
        && rmsDuringMicOff.find(x => x.name === T2)?.ok === true && rmsDuringMicOff.find(x => x.name === T2)?.rms > 0.15
        && rmsDuringMicOff.find(x => x.name === Q4)?.ok === true && rmsDuringMicOff.find(x => x.name === Q4)?.rms < 0.02
        && rounds.R04.clients.filter(c => [Q3, Q4, Q5].includes(c.name)).every(c => c.signal?.silentWindows === 0 && c.signal?.meanRms > 0.02)
        && (rounds.R04.clients.find(c => c.name === T2)?.signal?.meanRms ?? 1) < 0.03,
      expected: { memberMuted: true, targetGain: 2, t1RouteRmsMax: 0.002, t2RouteRmsMin: 0.15, quietRouteRmsMax: 0.02, masters: { 'QA-Q3/Q4/Q5': '>0.02, silentWindows=0 (they still hear loud QA-T2)', 'QA-T2': 'quiet floor <0.03 (its master only contains QA-T1 + 3 quiet mics; QA-T1 is muted)', 'QA-T1': 'baseline envelope (hears QA-T2)' } },
      actual: { rmsDuringMicOff: rmsDuringMicOff.map(x => ({ name: x.name, ok: x.ok, rms: x.rms })), r04Signal: rounds.R04.clients.map(c => ({ name: c.name, meanRms: c.signal?.meanRms, silentWindows: c.signal?.silentWindows, silentRatio: c.signal?.meanRms != null ? +(c.signal.meanRms / baseSignal[c.name]).toFixed(3) : null })) },
      roundId: 'R04',
    });

    // --- QA-T1 #mic on again ---
    await env.click(T1, '#mic');
    await env.waitFor(T1, () => {
      const t = tracks.mic, p = t ? processors.get(t) : null;
      return !!t && t.readyState === 'live' && !!p && !!p.gate && p.gate instanceof AudioWorkletNode && p.raw?.readyState === 'live'
        && senders.mic?.track?.id === t.id && processors.size === 1 && ctx?.state === 'running';
    }, { label: 'QA-T1 mic on: live track + gate worklet + sender track', timeoutMs: 12000 });
    await env.waitForAll(() => {
      const p = [...peers.values()].find(x => x.name === 'QA-T1');
      const d = audioDiagnostics();
      const rv = d.routes.find(r => r.peerName === 'QA-T1');
      return peers.size === 5 && p && p.mic === true && rv && rv.reason === 'ok' && rv.targetGain === 2 && d.activeRoutes === 4;
    }, { clients: [T2, Q3, Q4, Q5], label: 'observers see QA-T1 unmuted route ok', timeoutMs: 12000 });
    let haloRestored = false;
    try {
      await env.waitForAll(() => {
        const remotes = [...peers.values()].filter(p => p !== self);
        return peers.size === 5 && remotes.every(p => p.speaking === ['QA-T1', 'QA-T2'].includes(p.name));
      }, { clients: ALL, label: 'talking halos restored on all 5 clients after QA-T1 #mic on', timeoutMs: 10000 });
      haloRestored = true;
    } catch {}
    const afterMicOn = { t1: await snap(env, T1), q3: await snap(env, Q3) };
    const rmsAfterMicOn = await routes(env, Q3, [{ name: T1, kind: 'mic', ms: 420 }, { name: T2, kind: 'mic', ms: 420 }]);

    rounds.R05 = await measureRound(env, { roundId: 'R05', phase: 'action-mic-on', extra: { action: 'QA-T1 #mic on', expectedRoutes: 4 } });
    await verifyRound(env, rounds.R05, {
      scenario: '02', tag: 'R05', present: ALL, left: [],
      perClient: {
        [T1]: { signal: bounds()[T1], continuity: { auditSourcesCreated: 1 } },
        [T2]: { signal: bounds()[T2] }, [Q3]: { signal: bounds()[Q3] }, [Q4]: { signal: bounds()[Q4] }, [Q5]: { signal: bounds()[Q5] },
      },
    });
    await env.throwIfFailed();
    await chk(env, {
      id: 'WEB-LIFE-0206', category: 'lifecycle', name: 'QA-T1 real #mic on again: new capture Source/processor created (audit +1), sender track restored, input ctx reused running; observer route back to ok/200% with real RMS + talking halo',
      ok: afterMicOn.t1.self?.mic === true && afterMicOn.t1.self?.micReadyState === 'live' && afterMicOn.t1.self?.gateIsWorklet === true && afterMicOn.t1.self?.processorCount === 1
        && afterMicOn.t1.self?.senderTrackMatchesOwn?.mic === true && afterMicOn.t1.diag.inputContextState === 'running'
        && afterMicOn.t1.audit.appSourcesCreated === beforeMicOff.t1.audit.appSourcesCreated + 1
        && afterMicOn.t1.diag.counters.routesCreated === beforeMicOff.t1.diag.counters.routesCreated && afterMicOn.t1.diag.counters.routesReleased === beforeMicOff.t1.diag.counters.routesReleased
        && routeBy(afterMicOn.q3, T1)?.reason === 'ok' && close(routeBy(afterMicOn.q3, T1)?.gainNodeValue, 2) && routeBy(afterMicOn.q3, T1)?.memberMuted === false
        && rmsAfterMicOn.find(x => x.name === T1)?.rms > 0.2 && rmsAfterMicOn.find(x => x.name === T2)?.rms > 0.15
        && haloRestored === true
        && afterMicOn.q3.diag.counters.routesCreated === afterMicOff.q3.diag.counters.routesCreated && afterMicOn.q3.diag.counters.routesReleased === afterMicOff.q3.diag.counters.routesReleased,
      expected: { selfMic: true, gateWorklet: true, senderTrack: 'matches own mic track', auditSourcesCreatedDelta: 1, observerRouteReason: 'ok', t1RouteRmsMin: 0.2, haloRestored: true, noRouteRebuild: true },
      actual: {
        t1: { mic: afterMicOn.t1.self?.mic, micReadyState: afterMicOn.t1.self?.micReadyState, gateWorklet: afterMicOn.t1.self?.gateIsWorklet, processorCount: afterMicOn.t1.self?.processorCount, senderTrackMatchesOwnMic: afterMicOn.t1.self?.senderTrackMatchesOwn?.mic, inputCtx: afterMicOn.t1.diag.inputContextState, appSourcesCreated: afterMicOn.t1.audit.appSourcesCreated, appSourcesCreatedBefore: beforeMicOff.t1.audit.appSourcesCreated, routes: afterMicOn.t1.diag.counters },
        q3: { routeT1: routeBy(afterMicOn.q3, T1), rmsAfterMicOn: rmsAfterMicOn.map(x => ({ name: x.name, ok: x.ok, rms: x.rms })), haloRestored, counters: afterMicOn.q3.diag.counters, audios: afterMicOn.q3.dom.audios },
      },
      roundId: 'R05',
    });

    // ================================================================ C) QA-Q4 real #deaf on/off
    const beforeDeaf = { q4: await snap(env, Q4), t1: await snap(env, T1) };
    await env.click(Q4, '#deaf');
    await env.waitFor(Q4, () => {
      const d = audioDiagnostics();
      return deaf === true && d.deaf === true && d.routes.length === 4 && d.routes.every(r => r.reason === 'user-deafened' && r.targetGain === 0 && r.gainNodeValue != null && r.gainNodeValue < 0.03 && r.anchorPaused === false && r.anchorMuted === true);
    }, { label: 'QA-Q4 deaf on: all 4 routes targetGain 0 / user-deafened, anchors still playing', timeoutMs: 10000 });
    await env.waitFor(T1, () => [...peers.values()].some(p => p.name === 'QA-Q4' && p.deaf === true), { label: 'QA-T1 sees QA-Q4 deaf state', timeoutMs: 8000 });
    const afterDeaf = { q4: await snap(env, Q4), t1: await snap(env, T1) };

    rounds.R06 = await measureRound(env, { roundId: 'R06', phase: 'action-deaf-on', extra: { action: 'QA-Q4 #deaf on', expectedRoutes: 4 } });
    await verifyRound(env, rounds.R06, {
      scenario: '02', tag: 'R06', present: ALL, left: [],
      perClient: {
        [Q4]: {
          routeReason: 'user-deafened', routeGainTargets: { [T1]: 0, [T2]: 0, [Q3]: 0, [Q5]: 0 },
          signal: { silentWindows: 20, meanRmsMin: 0, meanRmsMax: 0.001, peakMax: null, peakMaxAbs: 0.005 },
          routeMeasures: { talkers: false, quiet: false, expectedGain: 0, gainTolerance: 0.03 },
        },
        [T1]: { signal: bounds()[T1] }, [T2]: { signal: bounds()[T2] }, [Q3]: { signal: bounds()[Q3] }, [Q5]: { signal: bounds()[Q5] },
      },
    });
    await env.throwIfFailed();
    const q4RoutesDeaf = afterDeaf.q4.routes.map(r => ({ peer: r.peerName, kind: r.kind, level: r.level, targetGain: r.targetGain, gain: r.gainNodeValue, reason: r.reason, muteReason: r.muteReason, userMuted: r.userMuted, anchorPaused: r.anchorPaused, anchorMuted: r.anchorMuted, volume: r.volume, transitions: r.transitions }));
    const r06Q4 = rounds.R06.clients.find(c => c.name === Q4);
    await chk(env, {
      id: 'WEB-PLAY-0207', category: 'playback', name: 'QA-Q4 real #deaf: deaf=true, 4 routes targetGain=0/GainNode~0, reason=user-deafened, anchors still muted+playing (decoder not paused); master output truly silent (20/20 windows RMS<0.01); other 4 clients unaffected',
      ok: beforeDeaf.q4.diag.deaf === false && afterDeaf.q4.diag.deaf === true && afterDeaf.q4.routes.length === 4
        && afterDeaf.q4.routes.every(r => r.targetGain === 0 && r.reason === 'user-deafened' && r.muteReason === 'deaf' && r.userMuted === true && r.anchorPaused === false && r.anchorMuted === true && r.volume === 1 && r.level === 2 && r.playFailures === 0)
        && afterDeaf.q4.dom.audios === 4 && afterDeaf.q4.diag.activeRoutes === 4
        && afterDeaf.q4.diag.output.state === 'running' && afterDeaf.q4.diag.inputContextState === 'running'
        && afterDeaf.q4.audit.appSourcesCreated === beforeDeaf.q4.audit.appSourcesCreated
        && afterDeaf.q4.diag.counters.routesCreated === beforeDeaf.q4.diag.counters.routesCreated && afterDeaf.q4.diag.counters.routesReleased === beforeDeaf.q4.diag.counters.routesReleased
        && afterDeaf.q4.diag.counters.sourcesCreated === beforeDeaf.q4.diag.counters.sourcesCreated
        && peerBy(afterDeaf.t1, Q4)?.deaf === true
        && r06Q4?.signal?.silentWindows === 20 && r06Q4?.signal?.meanRms < 0.001 && r06Q4?.signal?.peak < 0.005
        && rounds.R06.clients.filter(c => c.name !== Q4).every(c => c.signal?.meanRms > 0.02 && c.signal?.silentWindows === 0 && c.signal?.peak < 1.0)
        && afterDeaf.q4.routes.every(r => !r.transitions || (r.transitions.pause === 0 && r.transitions.resume === 0)),
      expected: { deaf: true, routes: 4, targetGain: 0, reason: 'user-deafened', muteReason: 'deaf', anchorsPaused: 0, masterSilentWindows: 20, masterMeanRmsMax: 0.001, otherClients: 'meanRms>0.02, silentWindows=0', routeRebuild: 0 },
      actual: { q4: { deaf: afterDeaf.q4.diag.deaf, routes: q4RoutesDeaf, audios: afterDeaf.q4.dom.audios, counters: afterDeaf.q4.diag.counters, beforeCounters: beforeDeaf.q4.diag.counters }, t1SeesQ4Deaf: peerBy(afterDeaf.t1, Q4)?.deaf, r06Signal: rounds.R06.clients.map(c => ({ name: c.name, meanRms: c.signal?.meanRms, silentWindows: c.signal?.silentWindows, peak: c.signal?.peak })) },
      roundId: 'R06',
    });

    // --- QA-Q4 #deaf off ---
    await env.click(Q4, '#deaf');
    await env.waitFor(Q4, () => {
      const d = audioDiagnostics();
      return deaf === false && d.deaf === false && d.routes.length === 4 && d.routes.every(r => r.reason === 'ok' && r.targetGain === 2 && r.gainNodeValue != null && Math.abs(r.gainNodeValue - 2) < 0.15 && r.anchorPaused === false);
    }, { label: 'QA-Q4 deaf off: routes back to ok/200%, gains restored', timeoutMs: 10000 });
    await env.waitFor(T1, () => [...peers.values()].some(p => p.name === 'QA-Q4' && p.deaf === false), { label: 'QA-T1 sees QA-Q4 deaf=false', timeoutMs: 8000 });
    const afterUndeaf = { q4: await snap(env, Q4), t1: await snap(env, T1) };
    const rmsAfterUndeaf = await routes(env, Q4, [{ name: T1, kind: 'mic', ms: 420 }, { name: T2, kind: 'mic', ms: 420 }, { name: Q5, kind: 'mic', ms: 320 }]);

    rounds.R07 = await measureRound(env, { roundId: 'R07', phase: 'action-deaf-off', extra: { action: 'QA-Q4 #deaf off', expectedRoutes: 4 } });
    await verifyRound(env, rounds.R07, {
      scenario: '02', tag: 'R07', present: ALL, left: [],
      perClient: { [T1]: { signal: bounds()[T1] }, [T2]: { signal: bounds()[T2] }, [Q3]: { signal: bounds()[Q3] }, [Q4]: { signal: bounds()[Q4] }, [Q5]: { signal: bounds()[Q5] } },
    });
    await env.throwIfFailed();
    await chk(env, {
      id: 'WEB-PLAY-0208', category: 'playback', name: 'QA-Q4 real #deaf off: deaf=false, 4 routes targetGain=2/GainNode~2/reason=ok, anchors keep playing; no route/Source rebuild; real RMS/master restore to baseline envelope',
      ok: afterUndeaf.q4.diag.deaf === false && afterUndeaf.q4.routes.every(r => r.targetGain === 2 && r.reason === 'ok' && close(r.gainNodeValue, 2) && r.anchorPaused === false && r.playFailures === 0)
        && rmsAfterUndeaf.find(x => x.name === T1)?.rms > 0.2 && rmsAfterUndeaf.find(x => x.name === T2)?.rms > 0.15 && rmsAfterUndeaf.find(x => x.name === Q5)?.rms < 0.02
        && rmsAfterUndeaf.every(x => x.ok === true)
        && afterUndeaf.q4.audit.appSourcesCreated === beforeDeaf.q4.audit.appSourcesCreated
        && afterUndeaf.q4.diag.counters.routesCreated === beforeDeaf.q4.diag.counters.routesCreated && afterUndeaf.q4.diag.counters.routesReleased === beforeDeaf.q4.diag.counters.routesReleased
        && peerBy(afterUndeaf.t1, Q4)?.deaf === false
        && rounds.R07.clients.every(c => c.signal?.meanRms > 0.02 && c.signal?.silentWindows === 0 && c.signal?.peak < 1.0),
      expected: { deaf: false, targetGain: 2, reason: 'ok', anchorsPaused: 0, routeRebuild: 0, audioRestored: 'QA-T1 route rms>0.2, QA-T2 route rms>0.15, master>0.02 no silent windows' },
      actual: { q4: { deaf: afterUndeaf.q4.diag.deaf, routes: afterUndeaf.q4.routes.map(r => ({ peer: r.peerName, targetGain: r.targetGain, gain: r.gainNodeValue, reason: r.reason, anchorPaused: r.anchorPaused })), audios: afterUndeaf.q4.dom.audios }, rmsAfterUndeaf: rmsAfterUndeaf.map(x => ({ name: x.name, ok: x.ok, rms: x.rms })), r07Signal: rounds.R07.clients.map(c => ({ name: c.name, meanRms: c.signal?.meanRms, silentWindows: c.signal?.silentWindows })) },
      roundId: 'R07',
    });

    // ================================================================ D) member volume via real DOM slider (QA-Q3 -> QA-T1)
    const beforeVolume = { q3: await snap(env, Q3), t1: await snap(env, T1) };
    const vol = await ev(env, Q3, pfMemberVolumeUi, { peerName: T1, values: [200, 100, 0, 200], controls: [T2, Q4], measureMs: 400 });
    await env.sleep(200);
    const afterVolume = { q3: await snap(env, Q3), t1: await snap(env, T1) };
    rounds.R08 = await measureRound(env, { roundId: 'R08', phase: 'action-member-volume', extra: { action: 'QA-Q3 member-volume slider for QA-T1 200->100->0->200 (restored 200%)', expectedRoutes: 4 } });
    await verifyRound(env, rounds.R08, {
      scenario: '02', tag: 'R08', present: ALL, left: [],
      perClient: { [T1]: { signal: bounds()[T1] }, [T2]: { signal: bounds()[T2] }, [Q3]: { signal: bounds()[Q3] }, [Q4]: { signal: bounds()[Q4] }, [Q5]: { signal: bounds()[Q5] } },
    });
    await env.throwIfFailed();
    const steps = vol.steps || [];
    const s200a = steps[0], s100 = steps[1], s0 = steps[2], s200b = steps[3];
    const baseTargetRms = s200a?.rms?.find(x => x.name === T1)?.rms;
    const baseT2Rms = s200a?.rms?.find(x => x.name === T2)?.rms;
    const baseQ4Rms = s200a?.rms?.find(x => x.name === Q4)?.rms;
    const ctrlGainsOk = steps.every(s => s.controls?.length === 2 && s.controls.every(c => c.route && c.route.targetGain === 2 && close(c.route.gainNodeValue, 2, 0.15) && c.route.level === 2));
    const targetGainFor = step => step?.target?.route?.gainNodeValue;
    const ratio100 = (s100?.rms?.find(x => x.name === T1)?.rms || 0) / (baseTargetRms || 1);
    const ratio200b = (s200b?.rms?.find(x => x.name === T1)?.rms || 0) / (baseTargetRms || 1);
    await chk(env, {
      id: 'WEB-GAIN-0209', category: 'gain', name: 'Member volume through real DOM slider (click member-row "adjust member volume" button -> inserted range 0-200): 200->100->0->200 changes only QA-T1 level/targetGain/GainNode and scales real route RMS; QA-T2/QA-Q4 gains and levels unchanged',
      ok: vol.error == null && vol.meta?.min === '0' && vol.meta?.max === '200' && vol.meta?.title?.startsWith('成员语音音量') && vol.meta?.openedByButton === true
        && steps.length === 4 && steps.map(s => s.value).join(',') === '200,100,0,200' && steps.every(s => !s.error && s.rangeMin === '0' && s.rangeMax === '200')
        && s200a?.target?.route?.level === 2 && s200a?.target?.route?.targetGain === 2 && close(targetGainFor(s200a), 2, 0.08)
        && s100?.target?.route?.level === 1 && s100?.target?.route?.targetGain === 1 && close(targetGainFor(s100), 1, 0.05)
        && s0?.target?.route?.level === 0 && s0?.target?.route?.targetGain === 0 && targetGainFor(s0) < 0.03
        && s200b?.target?.route?.level === 2 && s200b?.target?.route?.targetGain === 2 && close(targetGainFor(s200b), 2, 0.08)
        && baseTargetRms > 0.2 && ratio100 > 0.42 && ratio100 < 0.58
        && s0?.rms?.find(x => x.name === T1)?.rms < 0.002
        && Math.abs(ratio200b - 1) < 0.2
        && ctrlGainsOk
        && baseT2Rms > 0.15 && steps.every(s => Math.abs((s.rms?.find(x => x.name === T2)?.rms || 0) / baseT2Rms - 1) < 0.25)
        && baseQ4Rms < 0.02 && steps.every(s => s.rms?.find(x => x.name === Q4)?.rms < 0.02)
        && steps.every(s => s.target?.route?.anchorMuted === true && s.target?.route?.volume === 1)
        && vol.rangeRemovedAfterBlur === true
        && afterVolume.q3.routes.every(r => r.reason === 'ok' && r.targetGain === 2 && close(r.gainNodeValue, 2) && r.anchorPaused === false)
        && afterVolume.q3.audit.appSourcesCreated === beforeVolume.q3.audit.appSourcesCreated
        && afterVolume.q3.diag.counters.routesCreated === beforeVolume.q3.diag.counters.routesCreated,
      expected: { range: { min: '0', max: '200', title: 'member voice volume...' }, steps: [200, 100, 0, 200], targetGain: [2, 1, 0, 2], rmsRatio100: '0.42-0.58', rmsAt0: '<0.002', controlGains: 'QA-T2/QA-Q4 unchanged 200%', noRouteOrSourceRebuild: true },
      actual: {
        meta: vol.meta || vol.error || null,
        steps: steps.map(s => ({
          value: s.value, rangeValue: s.rangeValue, rangeStillPresent: s.rangeStillPresent,
          target: s.target ? { peerLevel: s.target.peerLevel, level: s.target.route?.level, targetGain: s.target.route?.targetGain, gain: s.target.route?.gainNodeValue, reason: s.target.route?.reason, memberMuted: s.target.route?.memberMuted, anchorMuted: s.target.route?.anchorMuted, anchorPaused: s.target.route?.anchorPaused, volume: s.target.route?.volume, sources: s.target.route?.sources, routeSources: s.target.route?.routeSources } : null,
          controls: s.controls?.map(c => ({ name: c.name, peerLevel: c.peerLevel, level: c.route?.level, targetGain: c.route?.targetGain, gain: c.route?.gainNodeValue, reason: c.route?.reason })),
          rms: s.rms?.map(x => ({ name: x.name, ok: x.ok, rms: x.rms, gain: x.gainValue })),
        })),
        rangeRemovedAfterBlur: vol.rangeRemovedAfterBlur,
        q3After: { routes: afterVolume.q3.routes.map(r => ({ peer: r.peerName, level: r.level, targetGain: r.targetGain, gain: r.gainNodeValue, reason: r.reason })), appSourcesCreatedBefore: beforeVolume.q3.audit.appSourcesCreated, appSourcesCreatedAfter: afterVolume.q3.audit.appSourcesCreated, routesCreatedBefore: beforeVolume.q3.diag.counters.routesCreated, routesCreatedAfter: afterVolume.q3.diag.counters.routesCreated },
      },
      roundId: 'R08',
    });
    await chk(env, {
      id: 'WEB-GAIN-0210', category: 'gain', name: 'Member mute vs local gain semantics: muted member route reason=member-muted with gain kept 200%; local slider 0% keeps memberMuted=false/reason=ok and drives targetGain/GainNode to 0; slider only changes local level, not member mic state or other clients',
      ok: q3T1Route?.reason === 'member-muted' && q3T1Route?.memberMuted === true && q3T1Route?.targetGain === 2 && close(q3T1Route?.gainNodeValue, 2)
        && s0?.target?.route?.reason === 'ok' && s0?.target?.route?.memberMuted === false && s0?.target?.route?.targetGain === 0 && s0?.target?.route?.gainNodeValue < 0.03
        && s0?.target?.route?.anchorMuted === true && s0?.target?.route?.volume === 1
        && s0?.target?.peerMic === true
        && beforeVolume.t1.self?.mic === true && afterVolume.t1.self?.mic === true && afterVolume.t1.self?.micReadyState === 'live'
        && afterVolume.t1.self?.senderTrackMatchesOwn?.mic === true && afterVolume.t1.self?.processorCount === 1
        && afterVolume.t1.diag.counters.routesCreated === beforeVolume.t1.diag.counters.routesCreated && afterVolume.t1.diag.counters.routesReleased === beforeVolume.t1.diag.counters.routesReleased
        && afterVolume.q3.diag.activeRoutes === 4 && rounds.R08.clients.find(c => c.name === Q4)?.graph?.activeRoutes === 4,
      expected: { memberMuted: { reason: 'member-muted', targetGain: 2, gain: 2 }, localGain0: { reason: 'ok', memberMuted: false, targetGain: 0, gain: '<0.03' }, peerMicUnaffected: true, t1OwnMicUnaffected: true },
      actual: {
        memberMutedFromR04: q3T1Route ? { reason: q3T1Route.reason, memberMuted: q3T1Route.memberMuted, targetGain: q3T1Route.targetGain, gain: q3T1Route.gainNodeValue, anchorPaused: q3T1Route.anchorPaused } : null,
        localGain0FromR08: s0?.target ? { reason: s0.target.route?.reason, memberMuted: s0.target.route?.memberMuted, targetGain: s0.target.route?.targetGain, gain: s0.target.route?.gainNodeValue, anchorMuted: s0.target.route?.anchorMuted, anchorPaused: s0.target.route?.anchorPaused, volume: s0.target.route?.volume, peerLevel: s0.target.peerLevel, peerMic: s0.target.peerMic } : null,
        t1Own: { micBefore: beforeVolume.t1.self?.mic, micAfter: afterVolume.t1.self?.mic, micReadyStateAfter: afterVolume.t1.self?.micReadyState, senderTrackMatchesOwnMic: afterVolume.t1.self?.senderTrackMatchesOwn?.mic, processorCountAfter: afterVolume.t1.self?.processorCount },
      },
      roundId: 'R08',
    });

    // ================================================================ final release + GC
    for (const c of ALL) await ev(env, c, pfReleaseQa);
    await env.sleep(250);
    const leaveAllRes = await leaveAll(env);
    const gc = await gcAudit(env, { label: 'WEB-E2E-02 final' });
    const ga = assessGcAudit(gc);
    rounds.R90 = await measureRound(env, { roundId: 'R90', phase: 'after-release', present: [], left: ALL, export: true, sample: { master: false } });
    await checkReleaseRound(env, rounds.R90, { present: [], left: env.clientIds, gc, leave: leaveAllRes });
    await chk(env, {
      id: 'WEB-RES-0201', category: 'release', name: 'After all 5 clients real #leave: QA-side read-only taps/tones released; final GC assessment passes (no non-closed contexts, no live route Source/Gain/output chain, no DOM anchors/routes; only documented closed AudioWorklet input-context retention allowed); after-release round real exports still work',
      ok: leaveAllRes.allLeft === true && gc.allCollected === true && ga.ok === true
        && rounds.R90.clients.every(c => c.diagnostics?.exported === true && c.diagnostics?.contractFailures?.length === 0),
      expected: { allLeft: true, allCollected: true, gcAssessmentOk: true, nonClosedAppContexts: 0, routeSourcesAlive: 0, gainsAlive: 0, domAnchors: 0, activeRoutes: 0, afterReleaseExports: 5, retentionPolicy: 'only closed AudioWorklet input contexts/destinations <= input contexts created (documented Chrome 159 retention)' },
      actual: { allLeft: leaveAllRes.allLeft, leftClients: leaveAllRes.clients?.map(c => ({ clientId: c.clientId, left: c.left, wasInRoom: c.wasInRoom })), gc: { allCollected: gc.allCollected, assessmentOk: ga.ok, issues: ga.issues, perClient: ga.actual }, afterReleaseExports: rounds.R90.clients.map(c => ({ client: c.name, exported: c.diagnostics?.exported, failures: c.diagnostics?.contractFailures || [] })) },
      roundId: 'R90',
    });
    await env.throwIfFailed();
    env.log('WEB-E2E-02 completed: all rounds verified');
  },
};
