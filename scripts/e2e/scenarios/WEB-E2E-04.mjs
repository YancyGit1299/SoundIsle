// WEB-E2E-04 - autoplay block and unlock (single anchor + multiple anchors).
//
// One client (QA-Q3, a listener) gets its remote playback blocked by injecting
// HTMLMediaElement.play() NotAllowedError (test fault; headless Chrome runs
// with --autoplay-policy=no-user-gesture-required, so REAL autoplay policy is
// NOT verified here). The blocked anchor is a real decode-anchor pause plus a
// real play attempt through the app's own recovery path:
//   R02 single anchor: QA-Q3 remote QA-T1 anchor paused + __qa.rejectNextPlay
//       NotAllowedError; app arms #unlock and classifies autoplay-blocked.
//   R03 after a REAL trusted CDP mouse click on #unlock (Input.dispatchMouseEvent
//       pointerdown/up/click; gesture isTrusted proven) + injection cleared:
//       all routes play again, playBlocked/playError cleared, pause->resume
//       transitions paired, master RMS/peak back inside the baseline envelope.
//   R04 multiple anchors: QA-Q3 remote QA-T1 + QA-T2 anchors paused; play()
//       wrapper rejects both (audit __qa.rejectNextPlay supports one target, so
//       the multi case uses a labelled scenario-level wrapper).
//   R05 second trusted #unlock click: both talkers resume, RMS recovers.
// Other four clients are measured in every round and stay within their own
// baseline envelopes with 4 ok routes. Each round exports real diagnostics from
// all 5 clients; exported bundles from QA-Q3 are cross-checked for
// unlockRequired / playFailures / elementTransitions / route reasons.
//
// AUDIO NOTE: the audible path is WebAudio (MediaStreamAudioSourceNode from the
// remote stream); the muted <audio> anchor only drives Chrome's WebRTC decoder.
// A real browser autoplay block stops audio because the AudioContext is
// suspended; here headless Chrome starts with --autoplay-policy=no-user-gesture-required
// so the output context stays running. The injected play() NotAllowedError plus
// real anchor pause proves the classification/unlock/transition/recovery flow;
// route RMS during the injected block is recorded but NOT asserted to be silent
// (real output-context suspension + silence is covered in WEB-E2E-03, real
// autoplay policy is explicitly unverified). Unlock recovery IS asserted via
// real route/master RMS returning to the baseline envelope.
//
// No product/SFU/harness files modified. Synthetic WAV stimulus only.
import { pfSnapshot, pfMeasureRoutes, pfReleaseQa } from './lib/page-fns.mjs';
import {
  pfArmGestureLog, pfResetGestureLog, pfReadGestureLog,
  pfBlockAutoplaySingle, pfBlockAutoplayMulti, pfClearPlayInjection,
} from './lib/action-fns.mjs';
import { ev, chk, measureRound, leaveAll, gcAudit, sleep, hostGate, ALL, NAME } from './lib/envx.mjs';
import { verifyRound } from './lib/round-verify.mjs';
import { checkBaselineRound, checkReleaseRound, DEFAULT_THRESHOLDS, THRESHOLD_PROVENANCE } from '../lib/round-checks.mjs';
import { assessGcAudit } from '../lib/five-client-harness.mjs';

const T1 = NAME.T1, T2 = NAME.T2, Q3 = NAME.Q3, Q4 = NAME.Q4, Q5 = NAME.Q5;
const FAULT_CLIENT = Q3;
const OTHERS = [T1, T2, Q4, Q5];

const snap = (env, name) => ev(env, name, pfSnapshot);
const routes = (env, name, items) => ev(env, name, pfMeasureRoutes, items);
const routeBy = (snapshot, peerName) => (snapshot?.routes || []).find(r => r.peerName === peerName && r.kind === 'mic') || null;
const close = (a, b, tol = 0.15) => typeof a === 'number' && typeof b === 'number' && Math.abs(a - b) <= tol;

export default {
  id: 'WEB-E2E-04',
  title: 'Five-client local-SFU fault matrix 04: single-client autoplay block (injected NotAllowedError) -> #unlock/classification/other 4 clients unaffected -> real trusted CDP click unlock -> RMS/peak recovery; second round with multiple anchors; per-round export/transitions/playFailures evidence/final release',
  tier: 'commit',
  faultInjection: ['play-NotAllowedError-single-anchor', 'play-NotAllowedError-multi-anchor'],
  criteria: {
    plannedRoundIds: ['R01', 'R02', 'R03', 'R04', 'R05', 'R90'],
    rounds: ['R01', 'R02', 'R03', 'R04', 'R05', 'R90'],
    faultClient: FAULT_CLIENT,
    roundsPlan: [
      'R01 baseline (no fault)',
      'R02 single anchor QA-T1 paused on QA-Q3 + injected play NotAllowedError (autoplay-blocked; alert UI/classification/transitions; audio during injection recorded, not asserted silent)',
      'R03 after trusted CDP click on #unlock (single anchor unlocked)',
      'R04 multiple anchors QA-T1+QA-T2 paused on QA-Q3 + injected NotAllowedError for both (classification/UI/transitions; QA-Q4 quiet route stays quiet; master recorded)',
      'R05 after second trusted CDP click on #unlock (multi unlocked)',
    ],
    injection: 'single: __qa.rejectNextPlay(trackId, NotAllowedError, count 12) + real anchor.pause() + restoreRemotePlayback(); multi: scenario-level HTMLMediaElement.play wrapper rejecting the two target anchors (audit helper supports a single target only); injection cleared before each trusted unlock click',
    unlockGesture: 'env.click(#unlock) = trusted CDP Input.dispatchMouseEvent mousePressed/mouseReleased at element center; page capture listeners assert isTrusted pointerdown on #unlock (JS .click() would be isTrusted=false)',
    realAutoplayPolicy: 'NOT VERIFIED: headless Chrome runs with --autoplay-policy=no-user-gesture-required; NotAllowedError is a test fault injection; real browser autoplay policy/blocking is not covered',
    masterSignal: { windows: 20, windowMs: 150, quietThreshold: 0.01, duringInjectedBlock: 'recorded, not asserted silent (output AudioContext stays running under headless autoplay policy; audible path is WebAudio); other non-blocked talker route must stay audible', afterUnlock: 'back inside baseline +/-15%, silentWindows=0, peak<1.0' },
    thresholds: { ...DEFAULT_THRESHOLDS },
    thresholdProvenance: { ...THRESHOLD_PROVENANCE },
    syntheticFixture: 'QA-* names are synthetic test peers; fake WAV stimulus only; no real microphone/speaker',
  },
  unverified: [
    { id: 'real-autoplay-policy', area: 'real browser autoplay policy (non-injected NotAllowedError / non --autoplay-policy=no-user-gesture-required startup)', reason: 'NotAllowedError here is test injection; real browser autoplay blocking and real user-gesture policy are not verified.' },
    { id: 'audible-silence-during-play-injection', area: 'real output silence caused by an autoplay block', reason: 'A real autoplay block silences audio because the AudioContext is suspended; this scenario keeps the context running (headless policy) and injects play() NotAllowedError. Real output-context suspension and clock-frozen silence are verified separately in WEB-E2E-03; this scenario verifies classification/unlock/transition/recovery and records audio during the injected block without requiring it to be silent.' },
    { id: 'real-device-playback', area: 'real speaker/headphone playback and listening', reason: 'headless Chrome + --mute-audio + synthetic WAV; output is checked only via QA Analyser master RMS/peak.' },
  ],
  async run(env) {
    await hostGate(env, { label: 'WEB-E2E-04' });
    await env.start();
    env.log('WEB-E2E-04 start: baseline round R01');
    const rounds = {};
    await ev(env, FAULT_CLIENT, pfArmGestureLog);

    // ================================================================ R01 baseline
    rounds.R01 = await measureRound(env, { roundId: 'R01', phase: 'baseline', extra: { note: 'no fault: all 5 present, 4 ok routes each, all remote members 200%' } });
    await checkBaselineRound(env, rounds.R01, { present: env.clientIds, left: [] });
    await env.throwIfFailed();
    const baseSignal = Object.fromEntries(rounds.R01.clients.map(c => [c.name, c.signal?.meanRms]));
    const bounds = Object.fromEntries(Object.entries(baseSignal).map(([n, v]) => [n, { meanRmsMin: +(v * 0.85).toFixed(4), meanRmsMax: +(v * 1.15).toFixed(4) }]));

    // ================================================================ R02 single-anchor autoplay block
    const beforeBlock1 = await snap(env, FAULT_CLIENT);
    const b1 = await ev(env, FAULT_CLIENT, pfBlockAutoplaySingle, { peerName: T1, count: 12 });
    await env.waitFor(FAULT_CLIENT, () => {
      const d = audioDiagnostics();
      return d.unlockRequired === true && d.unlockVisible === true && document.getElementById('unlock').hidden === false
        && d.routes.length === 4 && d.routes.every(r => r.targetGain === 2 && r.gainNodeValue != null && Math.abs(r.gainNodeValue - 2) < 0.15)
        && d.routes.some(r => r.peerName === 'QA-T1' && r.reason === 'autoplay-blocked' && r.anchorPaused === true && r.playBlocked === true)
        && d.routes.filter(r => r.reason === 'ok').length === 3;
    }, { label: 'QA-Q3 single anchor autoplay-blocked UI/classification', timeoutMs: 8000 });
    const duringBlock1 = await snap(env, FAULT_CLIENT);
    const rmsDuringBlock1 = await routes(env, FAULT_CLIENT, [{ name: T1, kind: 'mic', ms: 420 }, { name: T2, kind: 'mic', ms: 420 }, { name: Q4, kind: 'mic', ms: 320 }]);

    rounds.R02 = await measureRound(env, { roundId: 'R02', phase: 'action-autoplay-block-single', extra: { action: 'QA-Q3 remote QA-T1 anchor paused + injected play NotAllowedError (single)', expectedRoutes: 4 } });
    const q3R02 = rounds.R02.clients.find(c => c.name === FAULT_CLIENT);
    await verifyRound(env, rounds.R02, {
      scenario: '04', tag: 'R02', present: ALL, left: [],
      perClient: {
        [FAULT_CLIENT]: {
          routeReasons: { [T1]: 'autoplay-blocked' },
          routeGainTargets: { [T1]: 2, [T2]: 2, [Q4]: 2, [Q5]: 2 },
          anchorsPausedByPeer: { [T1]: true, [T2]: false, [Q4]: false, [Q5]: false },
          routePlayFailures: { [T1]: 1 },
          playFailuresTotal: { min: 1, max: null },
          transitions: { currentlyPaused: 1, activeRoutePauseCount: 1, activeRouteResumeCount: 0, pauseMin: 1, resumeMin: 0, pauseDeltaMin: 1, pauseDeltaMax: 1, resumeDeltaMin: 0, resumeDeltaMax: 0 },
          // QA-Q3 still hears loud QA-T2 -> no silent windows, clearly audible.
          // The master upper bound is the normal +15% envelope; the exact value
          // (with or without QA-T1's paused-route contribution) is recorded.
          signal: { silentWindows: 0, meanRmsMin: 0.02, meanRmsMax: +(baseSignal[FAULT_CLIENT] * 1.15).toFixed(4), peakMax: 1.0 },
          // QA-T1's route may or may not be silenced by pausing the muted decode
          // anchor, so no per-route quiet assertion on QA-T1 here.
          routeMeasures: { talkers: false, quiet: false, expectedGain: 2 },
        },
        [T1]: { signal: bounds[T1] }, [T2]: { signal: bounds[T2] }, [Q4]: { signal: bounds[Q4] }, [Q5]: { signal: bounds[Q5] },
      },
    });
    await env.throwIfFailed();
    const r02Signal = Object.fromEntries(rounds.R02.clients.map(c => [c.name, { meanRms: c.signal?.meanRms, silentWindows: c.signal?.silentWindows, ratio: c.signal?.meanRms != null ? +(c.signal.meanRms / baseSignal[c.name]).toFixed(3) : null }]));
    await chk(env, {
      id: 'WEB-PLAY-0401', category: 'playback', name: 'Single-anchor autoplay block (injected NotAllowedError): injection recorded; QA-Q3 QA-T1 anchor really paused, route autoplay-blocked/playBlocked/playError=NotAllowedError/playFailures>=1; #unlock visible + toast; other 3 routes ok and non-blocked audio (QA-T2) remains audible; other 4 clients completely unaffected. Route RMS during the injected block is recorded, not required to be silent (headless AudioContext stays running; real suspend silence covered in 03)',
      ok: b1.injected?.ok === true && b1.injected?.name === 'NotAllowedError'
        && b1.blocked.injectedCalls >= 1 && b1.blocked.playCalls.some(c => c.injected === true && c.result === 'NotAllowedError')
        && b1.blocked.paused === true && b1.blocked.unlockRequired === true && b1.blocked.unlockArmed === true
        && b1.blocked.unlockVisible === true && b1.blocked.unlockHidden === false && b1.blocked.unlockText === '开启声音'
        && b1.blocked.summary === 'autoplay-blocked' && b1.blocked.route.reason === 'autoplay-blocked' && b1.blocked.route.reasons.includes('autoplay-blocked')
        && b1.blocked.route.playBlocked === true && b1.blocked.route.playError?.name === 'NotAllowedError' && b1.blocked.route.playFailures >= 1
        && b1.blocked.route.transitions?.pause === 1 && b1.blocked.route.transitions?.resume === 0 && b1.blocked.route.pausedSeen === true
        && b1.blocked.lockedRoutes.length === 1 && b1.blocked.lockedRoutes[0] === T1
        && b1.blocked.anchorsPaused === 1 && b1.blocked.transitionsTotal === 1
        && b1.blocked.toast.text.includes('浏览器限制了自动播放') && b1.blocked.toast.text.includes('开启声音') && b1.blocked.toast.hidden === false
        && b1.blocked.appSourcesCreated === beforeBlock1.audit.appSourcesCreated && b1.blocked.routesCreated === beforeBlock1.diag.counters.routesCreated
        && beforeBlock1.audit.playCalls.every(c => c.injected === false)
        && duringBlock1.diag.unlockRequired === true && duringBlock1.diag.unlockVisible === true && duringBlock1.dom.unlockHidden === false
        && routeBy(duringBlock1, T1)?.reason === 'autoplay-blocked' && routeBy(duringBlock1, T1)?.anchorPaused === true && routeBy(duringBlock1, T1)?.playBlocked === true
        && routeBy(duringBlock1, T2)?.reason === 'ok' && routeBy(duringBlock1, Q4)?.reason === 'ok'
        && rmsDuringBlock1.find(x => x.name === T2)?.rms > 0.15 && rmsDuringBlock1.find(x => x.name === Q4)?.rms < 0.02
        && q3R02?.signal?.meanRms <= baseSignal[FAULT_CLIENT] * 1.15 && q3R02?.signal?.meanRms > 0.02 && q3R02?.signal?.silentWindows === 0
        && OTHERS.every(n => { const sig = rounds.R02.clients.find(c => c.name === n)?.signal; return sig && sig.meanRms >= baseSignal[n] * 0.85 && sig.meanRms <= baseSignal[n] * 1.15 && sig.silentWindows === 0; }),
      expected: {
        injection: { mechanism: '__qa.rejectNextPlay(trackId, NotAllowedError, count 12) + real anchor.pause() + restoreRemotePlayback()', recorded: 'injected play call -> NotAllowedError' },
        blockedClient: { anchorPaused: true, routeReason: 'autoplay-blocked', playBlocked: true, playError: 'NotAllowedError', playFailures: '>=1', unlockRequired: true, unlockVisible: true, toast: '浏览器限制了自动播放...开启声音', transitions: { pause: 1, resume: 0 }, anchorsPaused: 1, routeOrSourceRebuild: 0 },
        audio: { t2RouteRmsMin: 0.15, quietRouteRmsMax: 0.02, t1RouteRms: 'recorded only (anchor paused; may or may not silence the WebAudio route)', master: '>0.02, no silent windows, <= 1.15x baseline (QA-T2 remains audible)' },
        others: { withinBaselineEnvelope: '0.85-1.15x', silentWindows: 0, allRoutesOk: true },
      },
      actual: {
        injected: b1.injected, blocked: { paused: b1.blocked.paused, unlockRequired: b1.blocked.unlockRequired, unlockArmed: b1.blocked.unlockArmed, unlockVisible: b1.blocked.unlockVisible, unlockHidden: b1.blocked.unlockHidden, unlockText: b1.blocked.unlockText, toast: b1.blocked.toast, summary: b1.blocked.summary, route: b1.blocked.route, lockedRoutes: b1.blocked.lockedRoutes, injectedCalls: b1.blocked.injectedCalls, playCalls: b1.blocked.playCalls, anchorsPaused: b1.blocked.anchorsPaused, transitionsTotal: b1.blocked.transitionsTotal, appSourcesCreated: b1.blocked.appSourcesCreated, routesCreated: b1.blocked.routesCreated },
        before: { appSourcesCreated: beforeBlock1.audit.appSourcesCreated, routesCreated: beforeBlock1.diag.counters.routesCreated, playCallsCount: beforeBlock1.audit.playCalls.length, playInjectedBefore: beforeBlock1.audit.playInjectedCount },
        rmsDuringBlock1: rmsDuringBlock1.map(x => ({ name: x.name, ok: x.ok, rms: x.rms, gain: x.gainValue })),
        r02Signal,
      },
      roundId: 'R02',
    });

    // --- clear injection, trusted CDP click on #unlock ---
    const cleared1 = await ev(env, FAULT_CLIENT, pfClearPlayInjection);
    await ev(env, FAULT_CLIENT, pfResetGestureLog);
    const unlockClick1 = await env.click(FAULT_CLIENT, '#unlock');
    await env.waitFor(FAULT_CLIENT, () => {
      const d = audioDiagnostics();
      return d.unlockRequired === false && document.getElementById('unlock').hidden === true
        && d.routes.length === 4 && d.routes.every(r => r.reason === 'ok' && r.anchorPaused === false && r.playBlocked === false && r.playError === null)
        && d.output.state === 'running';
    }, { label: 'QA-Q3 unlocked after trusted #unlock click (single anchor)', timeoutMs: 10000 });
    await env.sleep(500);
    const gesture1 = await ev(env, FAULT_CLIENT, pfReadGestureLog);
    const afterUnlock1 = await snap(env, FAULT_CLIENT);
    const rmsAfterUnlock1 = await routes(env, FAULT_CLIENT, [{ name: T1, kind: 'mic', ms: 420 }, { name: T2, kind: 'mic', ms: 420 }, { name: Q4, kind: 'mic', ms: 320 }]);

    rounds.R03 = await measureRound(env, { roundId: 'R03', phase: 'action-autoplay-unlocked-single', extra: { action: 'trusted CDP click on #unlock after single-anchor injection', expectedRoutes: 4 } });
    await verifyRound(env, rounds.R03, {
      scenario: '04', tag: 'R03', present: ALL, left: [],
      perClient: {
        [FAULT_CLIENT]: {
          routeGainTargets: { [T1]: 2, [T2]: 2, [Q4]: 2, [Q5]: 2 },
          routePlayFailures: { [T1]: 1 },
          playFailuresTotal: { min: 1, max: null },
          transitions: { currentlyPaused: 0, activeRoutePauseCount: 1, activeRouteResumeCount: 1, pauseMin: 1, resumeMin: 1, pauseDeltaMin: 0, pauseDeltaMax: 0, resumeDeltaMin: 1, resumeDeltaMax: 1 },
          signal: bounds[FAULT_CLIENT],
          routeMeasures: { talkers: true, quiet: true, expectedGain: 2 },
        },
        [T1]: { signal: bounds[T1] }, [T2]: { signal: bounds[T2] }, [Q4]: { signal: bounds[Q4] }, [Q5]: { signal: bounds[Q5] },
      },
    });
    await env.throwIfFailed();
    const q3R03 = rounds.R03.clients.find(c => c.name === FAULT_CLIENT);
    await chk(env, {
      id: 'WEB-PLAY-0402', category: 'playback', name: 'Real trusted CDP mouse click on #unlock (single anchor): page records isTrusted #unlock pointerdown (not JS .click); after unlock unlockRequired=false/#unlock hidden, QA-T1 route reason=ok/playBlocked=false/playError=null/anchor playing, pause->resume paired 1/1, real RMS and master RMS recover to baseline envelope, no duplicate Source',
      ok: cleared1.clearedPlayBehavior === true && unlockClick1.ok === true && unlockClick1.selector === '#unlock'
        && gesture1.trustedPointerdownOnUnlock === true && gesture1.anyTrustedPointer === true && gesture1.syntheticOnly === false
        && afterUnlock1.diag.unlockRequired === false && afterUnlock1.dom.unlockHidden === true
        && routeBy(afterUnlock1, T1)?.reason === 'ok' && routeBy(afterUnlock1, T1)?.playBlocked === false && routeBy(afterUnlock1, T1)?.playError === null
        && routeBy(afterUnlock1, T1)?.anchorPaused === false && routeBy(afterUnlock1, T1)?.playFailures >= 1
        && routeBy(afterUnlock1, T1)?.transitions?.pause === 1 && routeBy(afterUnlock1, T1)?.transitions?.resume === 1
        && afterUnlock1.routes.every(r => r.reason === 'ok' && r.anchorPaused === false && r.playBlocked === false && r.targetGain === 2 && close(r.gainNodeValue, 2))
        && afterUnlock1.audit.appSourcesCreated === beforeBlock1.audit.appSourcesCreated
        && afterUnlock1.diag.counters.routesCreated === beforeBlock1.diag.counters.routesCreated
        && afterUnlock1.diag.counters.routesReleased === beforeBlock1.diag.counters.routesReleased
        // Remote mic routes only: trackSourceMap also lists the client's OWN mic
        // (self capture source is not a route source -> count 0).
        && Object.entries(afterUnlock1.trackSourceMap).filter(([k]) => k.endsWith(':mic') && !k.startsWith(FAULT_CLIENT + ':')).every(([, v]) => v.routeSources === 1 && v.count === 1)
        && rmsAfterUnlock1.find(x => x.name === T1)?.rms > 0.2 && rmsAfterUnlock1.find(x => x.name === T2)?.rms > 0.15 && rmsAfterUnlock1.find(x => x.name === Q4)?.rms < 0.02
        && q3R03?.signal?.meanRms >= baseSignal[FAULT_CLIENT] * 0.85 && q3R03?.signal?.meanRms <= baseSignal[FAULT_CLIENT] * 1.15
        && q3R03?.signal?.silentWindows === 0 && q3R03?.signal?.peak < 1.0
        && rounds.R03.clients.every(c => c.signal?.meanRms > 0.02 && c.signal?.silentWindows === 0 && c.signal?.peak < 1.0),
      expected: {
        gesture: 'trusted CDP mousePressed/mouseReleased at #unlock center; isTrusted pointerdown target #unlock',
        afterUnlock: { unlockRequired: false, unlockHidden: true, routeReason: 'ok', playBlocked: false, playError: null, anchorPaused: false, transitions: { pause: 1, resume: 1 }, currentlyPaused: 0 },
        audio: { t1RmsMin: 0.2, t2RmsMin: 0.15, quietQ4RmsMax: 0.02, master: 'baseline 0.85-1.15x, silentWindows=0, peak<1.0' },
        duplicates: 0, routeRebuild: 0,
      },
      actual: {
        cleared: cleared1, unlockClick: unlockClick1, gesture: gesture1,
        afterUnlock: { unlockRequired: afterUnlock1.diag.unlockRequired, unlockHidden: afterUnlock1.dom.unlockHidden, routes: afterUnlock1.routes.map(r => ({ peer: r.peerName, reason: r.reason, playBlocked: r.playBlocked, playError: r.playError, playFailures: r.playFailures, anchorPaused: r.anchorPaused, targetGain: r.targetGain, gain: r.gainNodeValue, transitions: r.transitions })), counters: afterUnlock1.diag.counters, appSourcesCreated: afterUnlock1.audit.appSourcesCreated },
        rmsAfterUnlock1: rmsAfterUnlock1.map(x => ({ name: x.name, ok: x.ok, rms: x.rms })),
        r03Signal: rounds.R03.clients.map(c => ({ name: c.name, meanRms: c.signal?.meanRms, silentWindows: c.signal?.silentWindows, pause: c.playback?.elementTransitions?.pause, resume: c.playback?.elementTransitions?.resume, currentlyPaused: c.playback?.elementTransitions?.currentlyPaused })),
      },
      roundId: 'R03',
    });

    // ================================================================ R04 multi-anchor autoplay block
    const beforeBlock2 = await snap(env, FAULT_CLIENT);
    const b2 = await ev(env, FAULT_CLIENT, pfBlockAutoplayMulti, { peerNames: [T1, T2] });
    await env.waitFor(FAULT_CLIENT, () => {
      const d = audioDiagnostics();
      return d.unlockRequired === true && d.unlockVisible === true && document.getElementById('unlock').hidden === false
        && d.routes.filter(r => r.reason === 'autoplay-blocked' && r.anchorPaused === true && r.playBlocked === true).length === 2
        && d.routes.filter(r => r.reason === 'ok').length === 2;
    }, { label: 'QA-Q3 multi-anchor autoplay-blocked (QA-T1 + QA-T2)', timeoutMs: 8000 });
    const duringBlock2 = await snap(env, FAULT_CLIENT);
    const rmsDuringBlock2 = await routes(env, FAULT_CLIENT, [{ name: T1, kind: 'mic', ms: 420 }, { name: T2, kind: 'mic', ms: 420 }, { name: Q4, kind: 'mic', ms: 320 }]);

    rounds.R04 = await measureRound(env, { roundId: 'R04', phase: 'action-autoplay-block-multi', extra: { action: 'QA-Q3 remote QA-T1+QA-T2 anchors paused + injected play NotAllowedError (multi)', expectedRoutes: 4 } });
    const q3R04 = rounds.R04.clients.find(c => c.name === FAULT_CLIENT);
    await verifyRound(env, rounds.R04, {
      scenario: '04', tag: 'R04', present: ALL, left: [],
      perClient: {
        [FAULT_CLIENT]: {
          routeReasons: { [T1]: 'autoplay-blocked', [T2]: 'autoplay-blocked' },
          routeGainTargets: { [T1]: 2, [T2]: 2, [Q4]: 2, [Q5]: 2 },
          anchorsPausedByPeer: { [T1]: true, [T2]: true, [Q4]: false, [Q5]: false },
          routePlayFailures: { [T1]: 2, [T2]: 1 },
          playFailuresTotal: { min: 3, max: null },
          transitions: { currentlyPaused: 2, activeRoutePauseCount: 3, activeRouteResumeCount: 1, pauseMin: 3, resumeMin: 1, pauseDeltaMin: 2, pauseDeltaMax: 2, resumeDeltaMin: 0, resumeDeltaMax: 0 },
          // Both talker anchors are paused. If pausing the muted decode anchors
          // stalls their WebAudio routes the master drops to the quiet floor;
          // otherwise it stays near baseline. Either way it must not exceed the
          // baseline +15% envelope and QA-Q4's quiet route stays quiet (checked
          // directly). Silent-window count is recorded as evidence, not asserted.
          signal: { silentWindows: null, meanRmsMin: 0.002, meanRmsMax: +(baseSignal[FAULT_CLIENT] * 1.15).toFixed(4), peakMax: 1.0 },
          routeMeasures: { talkers: false, quiet: false, expectedGain: 2 },
        },
        [T1]: { signal: bounds[T1] }, [T2]: { signal: bounds[T2] }, [Q4]: { signal: bounds[Q4] }, [Q5]: { signal: bounds[Q5] },
      },
    });
    await env.throwIfFailed();
    const r04Signal = Object.fromEntries(rounds.R04.clients.map(c => [c.name, { meanRms: c.signal?.meanRms, silentWindows: c.signal?.silentWindows, peak: c.signal?.peak, ratio: c.signal?.meanRms != null ? +(c.signal.meanRms / baseSignal[c.name]).toFixed(3) : null }]));
    await chk(env, {
      id: 'WEB-PLAY-0403', category: 'playback', name: 'Multi-anchor block round (QA-T1+QA-T2, scenario-level play injection; audit helper supports only one target): both anchors really paused and routes autoplay-blocked; #unlock visible; QA-Q4 quiet route stays quiet; QA-Q3 master recorded (quiet floor if paused anchors stall the WebAudio routes, otherwise near baseline; never above baseline +15%); no duplicate Source/route rebuild; other 4 clients stay in baseline envelope',
      ok: b2.error === undefined && b2.peerNames?.join(',') === `${T1},${T2}` && b2.targetCount === 2
        && b2.blocked.unlockRequired === true && b2.blocked.unlockVisible === true && b2.blocked.unlockHidden === false
        && b2.blocked.summary === 'autoplay-blocked'
        && b2.blocked.blockedPeers.length === 2 && b2.blocked.blockedPeers.includes(T1) && b2.blocked.blockedPeers.includes(T2)
        && b2.blocked.routes.filter(r => r.reason === 'autoplay-blocked' && r.playBlocked === true && r.paused === true && r.playFailures >= 1).length === 2
        && b2.blocked.routes.filter(r => r.reason === 'ok' && r.paused === false && r.playBlocked === false).length === 2
        && b2.blocked.anchorsPaused === 2
        && b2.blocked.blocker.attempts >= 2 && b2.blocked.blocker.injected >= 2
        && b2.blocked.toast.text.includes('浏览器限制了自动播放') && b2.blocked.toast.hidden === false
        && b2.blocked.appSourcesCreated === beforeBlock2.audit.appSourcesCreated && b2.blocked.routesCreated === beforeBlock2.diag.counters.routesCreated
        && duringBlock2.diag.unlockRequired === true && routeBy(duringBlock2, T1)?.reason === 'autoplay-blocked' && routeBy(duringBlock2, T2)?.reason === 'autoplay-blocked'
        && routeBy(duringBlock2, Q4)?.reason === 'ok' && routeBy(duringBlock2, Q5)?.reason === 'ok'
        && duringBlock2.dom.audios === 4 && duringBlock2.diag.activeRoutes === 4
        && rmsDuringBlock2.find(x => x.name === Q4)?.rms < 0.02
        && q3R04?.signal?.meanRms <= baseSignal[FAULT_CLIENT] * 1.15 && q3R04?.signal?.meanRms > 0.002 && q3R04?.signal?.windows >= 20
        && OTHERS.every(n => { const sig = rounds.R04.clients.find(c => c.name === n)?.signal; return sig && sig.meanRms >= baseSignal[n] * 0.85 && sig.meanRms <= baseSignal[n] * 1.15 && sig.silentWindows === 0 && sig.windows >= 20; }),
      expected: {
        injection: { mechanism: 'scenario-level HTMLMediaElement.play wrapper rejecting both target anchors; audit log records attempts/injected', targets: [T1, T2] },
        blockedClient: { anchorPausedCount: 2, routeReasons: '2 x autoplay-blocked + 2 x ok', playBlocked: true, unlockRequired: true, unlockVisible: true, toast: true },
        audio: { quietRouteRmsMax: 0.02, talkerRouteRmsDuringBlock: 'recorded only (anchors paused; may or may not silence the WebAudio routes)', master: 'recorded; 0.002 < meanRms <= 1.15x baseline; silentWindows recorded (quiet floor if paused anchors stall the WebAudio routes)' },
        others: { withinBaselineEnvelope: '0.85-1.15x', silentWindows: 0 },
        duplicates: 0, routeRebuild: 0,
      },
      actual: {
        block: b2.error ? { error: b2.error } : { peerNames: b2.peerNames, targetCount: b2.targetCount, blocked: { unlockRequired: b2.blocked.unlockRequired, unlockVisible: b2.blocked.unlockVisible, unlockHidden: b2.blocked.unlockHidden, summary: b2.blocked.summary, blockedPeers: b2.blocked.blockedPeers, routes: b2.blocked.routes.map(r => ({ peer: r.peerName, reason: r.reason, playBlocked: r.playBlocked, playFailures: r.playFailures, paused: r.paused, transitions: r.transitions })), blocker: b2.blocked.blocker, anchorsPaused: b2.blocked.anchorsPaused, toast: b2.blocked.toast, appSourcesCreated: b2.blocked.appSourcesCreated, routesCreated: b2.blocked.routesCreated }, injection: b2.injection },
        before: { appSourcesCreated: beforeBlock2.audit.appSourcesCreated, routesCreated: beforeBlock2.diag.counters.routesCreated },
        during: { unlockRequired: duringBlock2.diag.unlockRequired, audios: duringBlock2.dom.audios, activeRoutes: duringBlock2.diag.activeRoutes, routes: duringBlock2.routes.map(r => ({ peer: r.peerName, reason: r.reason, anchorPaused: r.anchorPaused, playBlocked: r.playBlocked, playFailures: r.playFailures })) },
        rmsDuringBlock2: rmsDuringBlock2.map(x => ({ name: x.name, ok: x.ok, rms: x.rms })),
        r04Signal,
      },
      roundId: 'R04',
    });

    // --- clear injection, second trusted CDP click on #unlock ---
    const cleared2 = await ev(env, FAULT_CLIENT, pfClearPlayInjection);
    await ev(env, FAULT_CLIENT, pfResetGestureLog);
    const unlockClick2 = await env.click(FAULT_CLIENT, '#unlock');
    await env.waitFor(FAULT_CLIENT, () => {
      const d = audioDiagnostics();
      return d.unlockRequired === false && document.getElementById('unlock').hidden === true
        && d.routes.length === 4 && d.routes.every(r => r.reason === 'ok' && r.anchorPaused === false && r.playBlocked === false && r.playError === null)
        && d.output.state === 'running';
    }, { label: 'QA-Q3 unlocked after second trusted #unlock click (multi anchors)', timeoutMs: 10000 });
    await env.sleep(500);
    const gesture2 = await ev(env, FAULT_CLIENT, pfReadGestureLog);
    const afterUnlock2 = await snap(env, FAULT_CLIENT);
    const rmsAfterUnlock2 = await routes(env, FAULT_CLIENT, [{ name: T1, kind: 'mic', ms: 420 }, { name: T2, kind: 'mic', ms: 420 }, { name: Q4, kind: 'mic', ms: 320 }]);

    rounds.R05 = await measureRound(env, { roundId: 'R05', phase: 'action-autoplay-unlocked-multi', extra: { action: 'trusted CDP click on #unlock after multi-anchor injection', expectedRoutes: 4 } });
    await verifyRound(env, rounds.R05, {
      scenario: '04', tag: 'R05', present: ALL, left: [],
      perClient: {
        [FAULT_CLIENT]: {
          routeGainTargets: { [T1]: 2, [T2]: 2, [Q4]: 2, [Q5]: 2 },
          routePlayFailures: { [T1]: 2, [T2]: 1 },
          playFailuresTotal: { min: 3, max: null },
          // The two new pauses happen during R04 (before R04 is measured), so
          // R04->R05 only adds the two resumes: pause delta 0, resume delta 2.
          transitions: { currentlyPaused: 0, activeRoutePauseCount: 3, activeRouteResumeCount: 3, pauseMin: 3, resumeMin: 3, pauseDeltaMin: 0, pauseDeltaMax: 0, resumeDeltaMin: 2, resumeDeltaMax: 2 },
          signal: bounds[FAULT_CLIENT],
          routeMeasures: { talkers: true, quiet: true, expectedGain: 2 },
        },
        [T1]: { signal: bounds[T1] }, [T2]: { signal: bounds[T2] }, [Q4]: { signal: bounds[Q4] }, [Q5]: { signal: bounds[Q5] },
      },
    });
    await env.throwIfFailed();
    const q3R05 = rounds.R05.clients.find(c => c.name === FAULT_CLIENT);
    await chk(env, {
      id: 'WEB-PLAY-0404', category: 'playback', name: 'Second real trusted CDP click on #unlock unlocks both anchors: both talker anchors resume, unlockRequired=false/#unlock hidden, cumulative pause->resume 3/3, currentlyPaused=0, real RMS and master RMS/peak recover to baseline envelope, no duplicate Source/route rebuild',
      ok: cleared2.clearedPlayBehavior === true && cleared2.clearedBlocker === true && cleared2.blockerStats?.injected >= 2
        && unlockClick2.ok === true && unlockClick2.selector === '#unlock'
        && gesture2.trustedPointerdownOnUnlock === true && gesture2.anyTrustedPointer === true && gesture2.syntheticOnly === false
        && afterUnlock2.diag.unlockRequired === false && afterUnlock2.dom.unlockHidden === true
        && afterUnlock2.routes.every(r => r.reason === 'ok' && r.anchorPaused === false && r.playBlocked === false && r.playError === null && r.targetGain === 2 && close(r.gainNodeValue, 2))
        && routeBy(afterUnlock2, T1)?.playFailures >= 2 && routeBy(afterUnlock2, T2)?.playFailures >= 1
        && routeBy(afterUnlock2, T1)?.transitions?.pause === 2 && routeBy(afterUnlock2, T1)?.transitions?.resume === 2
        && routeBy(afterUnlock2, T2)?.transitions?.pause === 1 && routeBy(afterUnlock2, T2)?.transitions?.resume === 1
        && afterUnlock2.audit.appSourcesCreated === beforeBlock2.audit.appSourcesCreated
        && afterUnlock2.diag.counters.routesCreated === beforeBlock2.diag.counters.routesCreated
        && afterUnlock2.diag.counters.routesReleased === beforeBlock2.diag.counters.routesReleased
        && Object.entries(afterUnlock2.trackSourceMap).filter(([k]) => k.endsWith(':mic') && !k.startsWith(FAULT_CLIENT + ':')).every(([, v]) => v.routeSources === 1 && v.count === 1)
        && rmsAfterUnlock2.find(x => x.name === T1)?.rms > 0.2 && rmsAfterUnlock2.find(x => x.name === T2)?.rms > 0.15 && rmsAfterUnlock2.find(x => x.name === Q4)?.rms < 0.02
        && q3R05?.signal?.meanRms >= baseSignal[FAULT_CLIENT] * 0.85 && q3R05?.signal?.meanRms <= baseSignal[FAULT_CLIENT] * 1.15
        && q3R05?.signal?.silentWindows === 0 && q3R05?.signal?.peak < 1.0
        && rounds.R05.clients.every(c => c.signal?.meanRms > 0.02 && c.signal?.silentWindows === 0 && c.signal?.peak < 1.0),
      expected: {
        gesture2: 'trusted CDP mousePressed/mouseReleased at #unlock center; isTrusted pointerdown target #unlock',
        afterUnlock: { unlockRequired: false, unlockHidden: true, routesAllOk: 4, anchorsPlaying: 4, transitions: { pause: 3, resume: 3, currentlyPaused: 0 }, t1Route: { pause: 2, resume: 2 }, t2Route: { pause: 1, resume: 1 } },
        audio: { t1RmsMin: 0.2, t2RmsMin: 0.15, quietQ4RmsMax: 0.02, master: 'baseline 0.85-1.15x, silentWindows=0, peak<1.0' },
        duplicates: 0, routeRebuild: 0,
      },
      actual: {
        cleared: cleared2, unlockClick: unlockClick2, gesture: gesture2,
        afterUnlock: { unlockRequired: afterUnlock2.diag.unlockRequired, unlockHidden: afterUnlock2.dom.unlockHidden, routes: afterUnlock2.routes.map(r => ({ peer: r.peerName, reason: r.reason, playBlocked: r.playBlocked, playError: r.playError, playFailures: r.playFailures, anchorPaused: r.anchorPaused, targetGain: r.targetGain, gain: r.gainNodeValue, transitions: r.transitions })), counters: afterUnlock2.diag.counters, appSourcesCreated: afterUnlock2.audit.appSourcesCreated },
        rmsAfterUnlock2: rmsAfterUnlock2.map(x => ({ name: x.name, ok: x.ok, rms: x.rms })),
        r05Signal: rounds.R05.clients.map(c => ({ name: c.name, meanRms: c.signal?.meanRms, silentWindows: c.signal?.silentWindows, peak: c.signal?.peak, pause: c.playback?.elementTransitions?.pause, resume: c.playback?.elementTransitions?.resume, currentlyPaused: c.playback?.elementTransitions?.currentlyPaused })),
      },
      roundId: 'R05',
    });

    // ================================================================ exported-bundle transition/playFailure evidence
    const bundleFacts = {};
    for (const rid of ['R02', 'R03', 'R04', 'R05']) {
      const exp = env.getExport(rid, FAULT_CLIENT);
      const b = exp?.rawBundle || null;
      const rts = b?.app?.routes || [];
      bundleFacts[rid] = b ? {
        exported: exp.ok === true, contractOk: exp.contract?.ok === true, file: exp.file || null,
        unlockRequired: b.app?.unlockRequired === true, unlockVisible: b.app?.unlockVisible === true,
        routeReasons: rts.map(r => ({ kind: r.kind, reason: r.reason, playFailures: r.playFailures || 0, playBlocked: !!r.playBlocked, anchorPaused: r.anchorPaused === true, targetGain: r.targetGain })),
        playFailuresTotal: rts.reduce((n, r) => n + (r.playFailures || 0), 0),
        transitions: b.runtime?.elementTransitions ? { pause: b.runtime.elementTransitions.pause, resume: b.runtime.elementTransitions.resume, currentlyPaused: b.runtime.elementTransitions.currentlyPaused, pauseDelta: b.runtime.elementTransitions.windowDelta?.pause ?? null, resumeDelta: b.runtime.elementTransitions.windowDelta?.resume ?? null } : null,
        routeCounters: b.runtime?.routeCounters ? { created: b.runtime.routeCounters.created, replaced: b.runtime.routeCounters.replaced, released: b.runtime.routeCounters.released, active: b.runtime.routeCounters.active } : null,
        productionTouched: b.productionTouched, realListening: b.realListening,
      } : { exported: false, error: exp?.error || 'no bundle' };
    }
    const sumPf = rid => (bundleFacts[rid].routeReasons || []).reduce((n, r) => n + r.playFailures, 0);
    const abReasons = rid => (bundleFacts[rid].routeReasons || []).filter(r => r.reason === 'autoplay-blocked').length;
    await chk(env, {
      id: 'WEB-DIAG-0405', category: 'diagnostics', name: 'QA-Q3 real exported schema-3 bundle per round records block/recovery transitions and playFailures: R02 autoplay-blocked x1/currentlyPaused=1/pause=1/resume=0/playFailures>=1; R03 ok x4/currentlyPaused=0/pause=1/resume=1/playFailures retained; R04 autoplay-blocked x2/currentlyPaused=2/pause=3/resume=1; R05 ok x4/currentlyPaused=0/pause=3/resume=3; route counters not rebuilt by play block',
      ok: ['R02', 'R03', 'R04', 'R05'].every(rid => bundleFacts[rid].exported === true && bundleFacts[rid].contractOk === true && bundleFacts[rid].productionTouched === false && bundleFacts[rid].realListening === false)
        && bundleFacts.R02.unlockRequired === true && bundleFacts.R02.unlockVisible === true && abReasons('R02') === 1 && bundleFacts.R02.transitions.currentlyPaused === 1 && bundleFacts.R02.transitions.pause === 1 && bundleFacts.R02.transitions.resume === 0 && sumPf('R02') >= 1
        && bundleFacts.R03.unlockRequired === false && abReasons('R03') === 0 && bundleFacts.R03.transitions.currentlyPaused === 0 && bundleFacts.R03.transitions.pause === 1 && bundleFacts.R03.transitions.resume === 1 && sumPf('R03') >= 1
        && bundleFacts.R04.unlockRequired === true && bundleFacts.R04.unlockVisible === true && abReasons('R04') === 2 && bundleFacts.R04.transitions.currentlyPaused === 2 && bundleFacts.R04.transitions.pause === 3 && bundleFacts.R04.transitions.resume === 1 && sumPf('R04') >= 3
        && bundleFacts.R05.unlockRequired === false && abReasons('R05') === 0 && bundleFacts.R05.transitions.currentlyPaused === 0 && bundleFacts.R05.transitions.pause === 3 && bundleFacts.R05.transitions.resume === 3 && sumPf('R05') >= 3
        && ['R02', 'R03', 'R04', 'R05'].every(rid => bundleFacts[rid].routeCounters && bundleFacts[rid].routeCounters.created === 4 && bundleFacts[rid].routeCounters.released === 0 && bundleFacts[rid].routeCounters.active === 4),
      expected: {
        R02: { autoplayBlockedRoutes: 1, unlockRequired: true, transitions: { pause: 1, resume: 0, currentlyPaused: 1 }, playFailuresTotalMin: 1 },
        R03: { autoplayBlockedRoutes: 0, unlockRequired: false, transitions: { pause: 1, resume: 1, currentlyPaused: 0 }, playFailuresTotalMin: 1 },
        R04: { autoplayBlockedRoutes: 2, unlockRequired: true, transitions: { pause: 3, resume: 1, currentlyPaused: 2 }, playFailuresTotalMin: 3 },
        R05: { autoplayBlockedRoutes: 0, unlockRequired: false, transitions: { pause: 3, resume: 3, currentlyPaused: 0 }, playFailuresTotalMin: 3 },
        routeCounters: 'created=4, released=0, active=4 (no rebuild on play block)',
      },
      actual: bundleFacts,
      roundId: 'R05',
    });

    // ================================================================ final release + GC
    for (const c of ALL) await ev(env, c, pfReleaseQa);
    await env.sleep(250);
    const leaveAllRes = await leaveAll(env);
    const gc = await gcAudit(env, { label: 'WEB-E2E-04 final' });
    const ga = assessGcAudit(gc);
    rounds.R90 = await measureRound(env, { roundId: 'R90', phase: 'after-release', present: [], left: ALL, export: true, sample: { master: false } });
    await checkReleaseRound(env, rounds.R90, { present: [], left: env.clientIds, gc, leave: leaveAllRes });
    await chk(env, {
      id: 'WEB-RES-0401', category: 'release', name: 'Final release: 5 clients real #leave, GC assessment passes (no non-closed contexts/route Sources/Gains/output chain/DOM/route residues; documented closed AudioWorklet input-context retention bounded), after-release round real exports still work, all play injections cleared',
      ok: leaveAllRes.allLeft === true && gc.allCollected === true && ga.ok === true
        && rounds.R90.clients.every(c => c.diagnostics?.exported === true && c.diagnostics?.contractFailures?.length === 0),
      expected: { allLeft: true, gcAssessmentOk: true, afterReleaseExports: 5, injectionsCleared: true, retentionPolicy: 'closed AudioWorklet input contexts/destinations <= input contexts created' },
      actual: { allLeft: leaveAllRes.allLeft, gc: { allCollected: gc.allCollected, assessmentOk: ga.ok, issues: ga.issues, perClient: ga.actual }, afterReleaseExports: rounds.R90.clients.map(c => ({ client: c.name, exported: c.diagnostics?.exported, failures: c.diagnostics?.contractFailures || [] })) },
      roundId: 'R90',
    });
    await env.throwIfFailed();
    env.log('WEB-E2E-04 completed: all rounds verified');
  },
};
