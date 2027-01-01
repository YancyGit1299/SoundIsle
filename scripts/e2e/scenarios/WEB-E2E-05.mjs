// WEB-E2E-05 - output device failure and recovery (one client QA-T2; NOT physical hardware).
//
// One client (QA-T2, talker) exercises the real output-device UI:
//   R02 baseline: real UI selection applies Chrome's Fake Audio Output 1 via the
//       real select change handler -> AudioContext.setSinkId (real setSinkId API;
//       the sink is Chrome's FAKE output, not hardware).
//   R03 injected setSinkId rejection: __qa.setSinkBehavior({rejectNonEmpty:true})
//       makes AudioContext.setSinkId(target) reject NotFoundError; the app falls
//       back to setSinkId(''), clears the select, shows the toast, routes are
//       classified device-failed while the fallback default output stays audible
//       (master RMS within baseline envelope) and nothing is rebuilt.
//   R04 recovery: injection cleared, device re-selected through the real UI ->
//       applied/ctx sink target, sinkError cleared, routes ok.
//   R05 injected device disappearance: enumerateDevices hides the selected fake
//       output + synthetic devicechange event -> app clears selection, records
//       sinkError.reason=devicechange, toast, fallback default audible.
//   R06 recovery: enumerateDevices restored + synthetic devicechange + real
//       re-selection -> applied/ctx target, sinkError cleared, routes ok.
// R01 baseline + stable rounds R02/R04/R06 run checkBaselineRound; fault rounds
// R03/R05 are verified with explicit per-client envelopes; every round exports
// real diagnostics on all 5 clients. Other four clients stay within their
// baseline envelopes. Final leave + GC + after-release round.
//
// Privacy: raw deviceIds never leave page functions; sink evidence is boolean
// comparisons against a page-held target (`window.__qaSinkTarget`).
import { pfSnapshot, pfMeasureRoutes, pfReleaseQa } from './lib/page-fns.mjs';
import {
  pfSinkPickTarget, pfSinkState, pfSinkChoose, pfSinkReject, pfSinkVanish,
  pfSinkRestoreAndReselect, pfSinkReset, pfSinkClearToast,
} from './lib/action-fns.mjs';
import { ev, chk, measureRound, leaveAll, gcAudit, sleep, hostGate, ALL, NAME } from './lib/envx.mjs';
import { verifyRound } from './lib/round-verify.mjs';
import { checkBaselineRound, checkReleaseRound, DEFAULT_THRESHOLDS, THRESHOLD_PROVENANCE } from '../lib/round-checks.mjs';
import { assessGcAudit } from '../lib/five-client-harness.mjs';

const T1 = NAME.T1, T2 = NAME.T2, Q3 = NAME.Q3, Q4 = NAME.Q4, Q5 = NAME.Q5;
const FAULT_CLIENT = T2;
const OTHERS = [T1, Q3, Q4, Q5];

const snap = (env, name) => ev(env, name, pfSnapshot);
const sinkState = (env, name) => ev(env, name, pfSinkState);
const routes = (env, name, items) => ev(env, name, pfMeasureRoutes, items);

export default {
  id: 'WEB-E2E-05',
  title: 'Five-client local-SFU fault matrix 05: single client (QA-T2) real setSinkId to Chrome Fake Audio Output -> injected setSinkId NotFoundError rejection and fallback default -> recover/reselect -> injected device-list disappearance + synthetic devicechange fallback -> restore/reselect; sinkError/sinkEvents/fallback RMS/no Source rebuild/other clients unaffected/real export every round/final release (explicitly non-physical)',
  tier: 'commit',
  faultInjection: ['setSinkId-NotFoundError', 'devicechange-hidden-device'],
  criteria: {
    plannedRoundIds: ['R01', 'R02', 'R03', 'R04', 'R05', 'R06', 'R90'],
    rounds: ['R01', 'R02', 'R03', 'R04', 'R05', 'R06', 'R90'],
    faultClient: FAULT_CLIENT,
    nonPhysical: 'Chrome headless "--use-fake-device-for-media-stream" exposes Fake Audio Output 1/2 only; no physical speaker/USB/Bluetooth device is used or touched. setSinkId rejection is injected via __qa.setSinkBehavior; device disappearance is injected by hiding the selected fake deviceId from enumerateDevices + dispatching a synthetic devicechange event. Real hardware unplug/switch and real listening are NOT verified.',
    roundsPlan: [
      'R01 baseline default output, no fault',
      'R02 real UI selection -> real setSinkId to Chrome Fake Audio Output 1 (fake device baseline)',
      'R03 injected setSinkId(NotFoundError) -> fallback default output, device-failed classification, sinkError/sinkEvents, audible fallback',
      'R04 injection cleared + device re-selected through real UI -> ok',
      'R05 injected device disappearance (enumerateDevices hides selected fake device + synthetic devicechange) -> fallback default, sinkError.reason=devicechange',
      'R06 enumerateDevices restored + synthetic devicechange + real re-selection -> ok',
    ],
    masterSignal: { windows: 20, windowMs: 150, quietThreshold: 0.01, fallbackAudible: 'meanRms within 0.80-1.20x baseline, silentWindows=0, peak<1.0' },
    thresholds: { ...DEFAULT_THRESHOLDS },
    thresholdProvenance: { ...THRESHOLD_PROVENANCE },
    syntheticFixture: 'QA-* names are synthetic test peers; fake WAV stimulus only; Chrome Fake Audio Output is a fake device, not physical hardware',
  },
  unverified: [
    { id: 'real-output-hardware', area: 'real speaker/headphone/HDMI/Bluetooth output hot-plug, default fallback and real listening', reason: 'This scenario uses only Chrome Fake Audio Output (test fake device) and injected setSinkId rejection/device-list disappearance; no physical device is touched; real hardware disconnect/switch/listening is not verified.' },
    { id: 'physical-devicechange', area: 'OS-level devicechange event and real device-list refresh', reason: 'devicechange is a synthetic in-page event and enumerateDevices is hidden at page level; this is not a real Windows device-manager hot-plug.' },
  ],
  async run(env) {
    await hostGate(env, { label: 'WEB-E2E-05' });
    await env.start();
    env.log('WEB-E2E-05 start: baseline round R01');
    const rounds = {};

    // ================================================================ R01 baseline (default output)
    rounds.R01 = await measureRound(env, { roundId: 'R01', phase: 'baseline', extra: { note: 'all 5 present, default output, all mic routes ok at 200%' } });
    await checkBaselineRound(env, rounds.R01, { present: env.clientIds, left: [] });
    await env.throwIfFailed();
    const baseSignal = Object.fromEntries(rounds.R01.clients.map(c => [c.name, c.signal?.meanRms]));
    const bounds = Object.fromEntries(Object.entries(baseSignal).map(([n, v]) => [n, { meanRmsMin: +(v * 0.85).toFixed(4), meanRmsMax: +(v * 1.15).toFixed(4) }]));
    const faultBounds = { meanRmsMin: +(baseSignal[FAULT_CLIENT] * 0.8).toFixed(4), meanRmsMax: +(baseSignal[FAULT_CLIENT] * 1.2).toFixed(4) };

    // ================================================================ R02 real UI selection -> real setSinkId (fake output)
    const picked = await ev(env, FAULT_CLIENT, pfSinkPickTarget);
    const baseSelect = await ev(env, FAULT_CLIENT, pfSinkChoose, { which: 'target' });
    await env.waitFor(FAULT_CLIENT, () => {
      const o = audioDiagnostics().output;
      return o.state === 'running' && o.appliedSink !== '' && o.requestedSink !== '' && o.sinkError === null
        && audioDiagnostics().routes.length === 4 && audioDiagnostics().routes.every(r => r.reason === 'ok' && r.anchorPaused === false);
    }, { label: 'QA-T2 real setSinkId to Chrome Fake Audio Output baseline', timeoutMs: 10000 });
    const beforeR02 = await snap(env, FAULT_CLIENT);
    const stateR02 = await sinkState(env, FAULT_CLIENT);
    rounds.R02 = await measureRound(env, { roundId: 'R02', phase: 'action-sink-baseline-fake-output', extra: { action: 'QA-T2 real UI selection -> real setSinkId to Chrome Fake Audio Output 1 (fake device)', expectedRoutes: 4 } });
    await checkBaselineRound(env, rounds.R02, { present: env.clientIds, left: [] });
    await env.throwIfFailed();
    await chk(env, {
      id: 'WEB-PLAY-0501', category: 'playback', name: 'Output baseline (non-physical): real UI selection + real setSinkId to Chrome Fake Audio Output 1 succeeds (applied/requested/ctx.sinkId/select synced), sinkError=null, output running, 4 routes ok, real route/master RMS matches baseline envelope, no Source/route rebuild',
      ok: picked.ok === true && picked.pickedFakeAudioOutput === true && picked.isHeadlessFakeOutput === true && picked.sinkSupported === true
        && baseSelect.reached === true
        && stateR02.targetPicked === true && stateR02.output.state === 'running'
        && stateR02.output.appliedIsTarget === true && stateR02.output.requestedIsTarget === true && stateR02.output.ctxSinkIsTarget === true && stateR02.output.ctxSinkIsDefault === false
        && stateR02.outValueIsTarget === true && stateR02.speakerValueIsTarget === true && stateR02.targetStillListed === true
        && stateR02.output.sinkError === null && stateR02.output.sinkErrorsCount === 0
        && stateR02.routes.length === 4 && stateR02.routes.every(r => r.reason === 'ok' && r.targetGain === 2 && r.anchorPaused === false && r.playFailures === 0)
        && stateR02.summary === 'ok'
        && stateR02.counters.sourcesCreated === beforeR02.diag.counters.sourcesCreated && stateR02.counters.routesCreated === beforeR02.diag.counters.routesCreated
        && stateR02.audit.sinkCalls.some(c => c.kind === 'context' && c.sinkNonEmpty === true && c.injected === false && c.ok === true)
        && rounds.R02.clients.every(c => c.signal?.meanRms >= baseSignal[c.name] * 0.85 && c.signal?.meanRms <= baseSignal[c.name] * 1.15 && c.signal?.silentWindows === 0),
      expected: { fakeOutputOnly: 'Chrome Fake Audio Output 1 (not physical hardware)', realSetSinkId: true, applied: 'target', ctxSinkId: 'target', selectSynced: true, sinkError: null, routes: '4 x ok @200%', noRebuild: true, master: 'baseline 0.85-1.15x' },
      actual: {
        picked, select: baseSelect,
        state: { targetPicked: stateR02.targetPicked, output: stateR02.output, outValueIsTarget: stateR02.outValueIsTarget, speakerValueIsTarget: stateR02.speakerValueIsTarget, targetStillListed: stateR02.targetStillListed, routes: stateR02.routes.map(r => ({ peer: r.peerName, reason: r.reason, targetGain: r.targetGain, gain: r.gainNodeValue, anchorPaused: r.anchorPaused })), counters: stateR02.counters, sinkCalls: stateR02.audit.sinkCalls },
        r02Signal: rounds.R02.clients.map(c => ({ name: c.name, meanRms: c.signal?.meanRms, silentWindows: c.signal?.silentWindows })),
      },
      roundId: 'R02',
    });

    // ================================================================ R03 injected setSinkId rejection -> fallback default
    await ev(env, FAULT_CLIENT, pfSinkClearToast);
    const rejectRes = await ev(env, FAULT_CLIENT, pfSinkReject);
    await env.waitFor(FAULT_CLIENT, () => {
      const d = audioDiagnostics();
      const e = d.output.sinkError;
      return e && e.reason === 'select' && e.name === 'NotFoundError' && document.getElementById('outDevice').value === ''
        && d.output.appliedSink === '' && d.output.requestedSink === '' && d.output.state === 'running'
        && d.routes.length === 4 && d.routes.every(r => r.anchorPaused === false) && d.routes.every(r => r.reason === 'device-failed');
    }, { label: 'QA-T2 injected setSinkId rejection -> fallback default (device-failed, still playing)', timeoutMs: 10000 });
    await env.sleep(400);
    const stateR03 = await sinkState(env, FAULT_CLIENT);
    const snapR03 = await snap(env, FAULT_CLIENT);
    const rmsR03 = await routes(env, FAULT_CLIENT, [{ name: T1, kind: 'mic', ms: 420 }, { name: Q3, kind: 'mic', ms: 320 }]);
    rounds.R03 = await measureRound(env, { roundId: 'R03', phase: 'action-sink-reject-fallback', extra: { action: 'injected AudioContext.setSinkId rejection (NotFoundError) -> fallback default output', expectedRoutes: 4 } });
    await verifyRound(env, rounds.R03, {
      scenario: '05', tag: 'R03', present: ALL, left: [],
      perClient: {
        [FAULT_CLIENT]: {
          routeReason: 'device-failed', routeGainTargets: { [T1]: 2, [Q3]: 2, [Q4]: 2, [Q5]: 2 },
          signal: faultBounds,
        },
        [T1]: { signal: bounds[T1] }, [Q3]: { signal: bounds[Q3] }, [Q4]: { signal: bounds[Q4] }, [Q5]: { signal: bounds[Q5] },
      },
    });
    await env.throwIfFailed();
    const r03Q2 = rounds.R03.clients.find(c => c.name === FAULT_CLIENT);
    await chk(env, {
      id: 'WEB-PLAY-0502', category: 'playback', name: 'Injected setSinkId rejection (NotFoundError) -> app falls back to default output: applied/requested/select cleared, sinkError.reason=select preserved (fallbackAttempted/Succeeded), toast explicit, routes downgraded to device-failed but targetGain=2/anchors playing, fallback default output real RMS/master RMS audible and other clients unaffected, no Source/route rebuild',
      ok: rejectRes.error === undefined && rejectRes.reached === true
        && rejectRes.sinkCallsSince.some(c => c.kind === 'context' && c.injected === true && c.ok === false && c.error === 'NotFoundError' && c.sinkNonEmpty === true)
        && rejectRes.sinkCallsSince.some(c => c.kind === 'context' && c.injected === false && c.ok === true && c.sinkNonEmpty === false)
        && stateR03.output.state === 'running' && stateR03.output.appliedIsDefault === true && stateR03.output.requestedIsDefault === true && stateR03.output.ctxSinkIsDefault === true
        && stateR03.outValueIsDefault === true && stateR03.speakerValueIsDefault === true && stateR03.output.appliedIsTarget === false
        && stateR03.output.sinkError?.name === 'NotFoundError' && stateR03.output.sinkError?.reason === 'select' && stateR03.output.sinkError?.sinkIsTarget === true
        && stateR03.output.sinkError?.fallbackAttempted === true && stateR03.output.sinkError?.fallbackSucceeded === true
        && stateR03.output.sinkEvents.some(e => e.reason === 'select' && e.ok === false && e.errorName === 'NotFoundError' && e.requestedIsTarget === true)
        && stateR03.output.sinkEvents.some(e => e.reason === 'select-fallback' && e.ok === true && e.requestedIsDefault === true)
        && stateR03.toast.hidden === false && stateR03.toast.text.includes('所选扬声器不可用') && stateR03.toast.text.includes('切回默认输出')
        && stateR03.summary === 'device-failed'
        && stateR03.routes.length === 4 && stateR03.routes.every(r => r.reason === 'device-failed' && r.reasons.includes('device-failed') && r.targetGain === 2 && r.anchorPaused === false && r.playFailures === 0 && r.sinkErrorName === 'NotFoundError')
        && snapR03.dom.audios === 4 && snapR03.diag.activeRoutes === 4 && snapR03.self?.senderTrackMatchesOwn?.mic === true
        && stateR03.audit.sinkCalls.some(c => c.kind === 'context' && c.injected === true && c.ok === false && c.error === 'NotFoundError')
        && stateR03.counters.sourcesCreated === beforeR02.diag.counters.sourcesCreated && stateR03.counters.sourcesReleased === beforeR02.diag.counters.sourcesReleased
        && stateR03.counters.routesCreated === beforeR02.diag.counters.routesCreated && stateR03.counters.routesReleased === beforeR02.diag.counters.routesReleased
        && rmsR03.find(x => x.name === T1)?.rms > 0.2 && rmsR03.find(x => x.name === Q3)?.rms < 0.02
        && r03Q2?.signal?.meanRms >= faultBounds.meanRmsMin && r03Q2?.signal?.meanRms <= faultBounds.meanRmsMax && r03Q2?.signal?.silentWindows === 0 && r03Q2?.signal?.peak < 1.0
        && OTHERS.every(n => { const sig = rounds.R03.clients.find(c => c.name === n)?.signal; return sig && sig.meanRms >= baseSignal[n] * 0.85 && sig.meanRms <= baseSignal[n] * 1.15 && sig.silentWindows === 0; }),
      expected: {
        injection: { rejectedCall: 'setSinkId(non-empty) -> NotFoundError', fallbackCall: 'setSinkId("") -> ok' },
        fallback: { applied: 'default', ctxSinkId: 'default', select: '', sinkError: { name: 'NotFoundError', reason: 'select', sinkIsTarget: true, fallbackAttempted: true, fallbackSucceeded: true }, toast: '所选扬声器不可用，已切回默认输出' },
        routes: { count: 4, reason: 'device-failed', targetGain: 2, anchorPaused: false, playFailures: 0 },
        audio: { t1RmsMin: 0.2, quietQ3RmsMax: 0.02, master: 'fallback default audible within 0.80-1.20x baseline, silentWindows=0' },
        noRebuild: true, othersUnaffected: true,
      },
      actual: {
        rejectRes: rejectRes.error ? { error: rejectRes.error } : { reached: rejectRes.reached, sinkCallsSince: rejectRes.sinkCallsSince },
        state: { output: stateR03.output, outValueIsDefault: stateR03.outValueIsDefault, speakerValueIsDefault: stateR03.speakerValueIsDefault, targetStillListed: stateR03.targetStillListed, summary: stateR03.summary, routes: stateR03.routes.map(r => ({ peer: r.peerName, reason: r.reason, reasons: r.reasons, targetGain: r.targetGain, gain: r.gainNodeValue, anchorPaused: r.anchorPaused, playFailures: r.playFailures, sinkErrorName: r.sinkErrorName })), toast: stateR03.toast, counters: stateR03.counters, sinkCalls: stateR03.audit.sinkCalls },
        rmsR03: rmsR03.map(x => ({ name: x.name, ok: x.ok, rms: x.rms })),
        r03Signal: rounds.R03.clients.map(c => ({ name: c.name, meanRms: c.signal?.meanRms, silentWindows: c.signal?.silentWindows, peak: c.signal?.peak })),
      },
      roundId: 'R03',
    });

    // ================================================================ R04 recovery: clear injection + re-select via real UI
    const recover1 = await ev(env, FAULT_CLIENT, pfSinkRestoreAndReselect);
    await env.waitFor(FAULT_CLIENT, () => {
      const d = audioDiagnostics();
      return d.output.state === 'running' && d.output.sinkError === null && d.output.appliedSink !== '' && d.output.requestedSink !== ''
        && d.routes.length === 4 && d.routes.every(r => r.reason === 'ok' && r.anchorPaused === false);
    }, { label: 'QA-T2 sink recovered after re-select', timeoutMs: 10000 });
    await env.sleep(350);
    const stateR04 = await sinkState(env, FAULT_CLIENT);
    rounds.R04 = await measureRound(env, { roundId: 'R04', phase: 'action-sink-reselected', extra: { action: 'injection cleared + Chrome Fake Audio Output re-selected through real UI', expectedRoutes: 4 } });
    await checkBaselineRound(env, rounds.R04, { present: env.clientIds, left: [] });
    await env.throwIfFailed();
    await chk(env, {
      id: 'WEB-PLAY-0503', category: 'playback', name: 'setSinkId rejection recovery: injection cleared and device re-selected via real UI -> applied/requested/ctx.sinkId/select back to target, sinkError cleared, routes ok/200%, real master RMS back in baseline envelope, no Source/route rebuild',
      ok: recover1.error === undefined && recover1.reselectReached === true
        && stateR04.output.state === 'running' && stateR04.output.appliedIsTarget === true && stateR04.output.requestedIsTarget === true && stateR04.output.ctxSinkIsTarget === true
        && stateR04.outValueIsTarget === true && stateR04.speakerValueIsTarget === true && stateR04.output.sinkError === null
        && stateR04.summary === 'ok' && stateR04.routes.every(r => r.reason === 'ok' && r.targetGain === 2 && r.anchorPaused === false && r.playFailures === 0)
        && stateR04.output.sinkEvents.some(e => e.reason === 'select' && e.ok === true && e.requestedIsTarget === true)
        && stateR04.counters.sourcesCreated === beforeR02.diag.counters.sourcesCreated && stateR04.counters.routesCreated === beforeR02.diag.counters.routesCreated
        && stateR04.counters.routesReleased === beforeR02.diag.counters.routesReleased
        && rounds.R04.clients.every(c => c.signal?.meanRms >= baseSignal[c.name] * 0.85 && c.signal?.meanRms <= baseSignal[c.name] * 1.15 && c.signal?.silentWindows === 0 && c.signal?.peak < 1.0),
      expected: { reselected: true, applied: 'target', ctxSinkId: 'target', sinkError: null, routes: 'ok @200%', master: 'baseline 0.85-1.15x', noRebuild: true },
      actual: { recover: recover1, state: { output: stateR04.output, outValueIsTarget: stateR04.outValueIsTarget, speakerValueIsTarget: stateR04.speakerValueIsTarget, targetStillListed: stateR04.targetStillListed, summary: stateR04.summary, routes: stateR04.routes.map(r => ({ peer: r.peerName, reason: r.reason, targetGain: r.targetGain, gain: r.gainNodeValue })), counters: stateR04.counters }, r04Signal: rounds.R04.clients.map(c => ({ name: c.name, meanRms: c.signal?.meanRms, silentWindows: c.signal?.silentWindows })) },
      roundId: 'R04',
    });

    // ================================================================ R05 injected device disappearance + synthetic devicechange
    await ev(env, FAULT_CLIENT, pfSinkClearToast);
    const vanishRes = await ev(env, FAULT_CLIENT, pfSinkVanish);
    await env.waitFor(FAULT_CLIENT, () => {
      const d = audioDiagnostics();
      const e = d.output.sinkError;
      return e && e.reason === 'devicechange' && d.output.state === 'running' && document.getElementById('outDevice').value === ''
        && d.output.appliedSink === '' && d.output.requestedSink === ''
        && d.routes.length === 4 && d.routes.every(r => r.reason === 'device-failed' && r.anchorPaused === false);
    }, { label: 'QA-T2 synthetic devicechange with hidden selected device -> fallback default (device-failed)', timeoutMs: 10000 });
    await env.sleep(420);
    const stateR05 = await sinkState(env, FAULT_CLIENT);
    const snapR05 = await snap(env, FAULT_CLIENT);
    const rmsR05 = await routes(env, FAULT_CLIENT, [{ name: T1, kind: 'mic', ms: 420 }, { name: Q5, kind: 'mic', ms: 320 }]);
    rounds.R05 = await measureRound(env, { roundId: 'R05', phase: 'action-sink-vanish-devicechange', extra: { action: 'injected enumerateDevices hidden selected fake output + synthetic devicechange -> fallback default', expectedRoutes: 4 } });
    await verifyRound(env, rounds.R05, {
      scenario: '05', tag: 'R05', present: ALL, left: [],
      perClient: {
        [FAULT_CLIENT]: {
          routeReason: 'device-failed', routeGainTargets: { [T1]: 2, [Q3]: 2, [Q4]: 2, [Q5]: 2 },
          signal: faultBounds,
        },
        [T1]: { signal: bounds[T1] }, [Q3]: { signal: bounds[Q3] }, [Q4]: { signal: bounds[Q4] }, [Q5]: { signal: bounds[Q5] },
      },
    });
    await env.throwIfFailed();
    const r05Q2 = rounds.R05.clients.find(c => c.name === FAULT_CLIENT);
    await chk(env, {
      id: 'WEB-PLAY-0504', category: 'playback', name: 'Injected device disappearance (enumerateDevices hides selected Fake Audio Output + synthetic devicechange): deviceChanges increases, select cleared, sinkError.reason=devicechange/name=NotFoundError/message mentions disconnect, toast says fallback default; routes device-failed but still targetGain=2/playing; fallback output real RMS/master RMS audible, other clients unaffected, no Source/route rebuild',
      ok: vanishRes.error === undefined && vanishRes.reached === true && vanishRes.before.outValueIsTarget === true && vanishRes.before.appliedIsTarget === true
        && vanishRes.deviceChangesAfter > vanishRes.before.deviceChanges
        && stateR05.deviceChanges > vanishRes.before.deviceChanges && stateR05.targetStillListed === false
        && stateR05.outValueIsDefault === true && stateR05.speakerValueIsDefault === true
        && stateR05.output.appliedIsDefault === true && stateR05.output.requestedIsDefault === true && stateR05.output.ctxSinkIsDefault === true
        && stateR05.output.sinkError?.name === 'NotFoundError' && stateR05.output.sinkError?.reason === 'devicechange' && (stateR05.output.sinkError?.message || '').includes('断开')
        && stateR05.output.sinkError?.sinkIsTarget === true
        && stateR05.output.sinkEvents.some(e => e.reason === 'devicechange' && e.ok === false && e.errorName === 'NotFoundError' && e.requestedIsTarget === true)
        && stateR05.output.sinkEvents.some(e => e.reason === 'devicechange' && e.ok === true && e.requestedIsDefault === true)
        && stateR05.toast.hidden === false && stateR05.toast.text.includes('所选扬声器已断开') && stateR05.toast.text.includes('切回默认输出')
        && stateR05.summary === 'device-failed'
        && stateR05.routes.length === 4 && stateR05.routes.every(r => r.reason === 'device-failed' && r.targetGain === 2 && r.anchorPaused === false && r.playFailures === 0)
        && snapR05.dom.audios === 4 && snapR05.diag.activeRoutes === 4 && snapR05.diag.output.state === 'running'
        && stateR05.counters.sourcesCreated === beforeR02.diag.counters.sourcesCreated && stateR05.counters.sourcesReleased === beforeR02.diag.counters.sourcesReleased
        && stateR05.counters.routesCreated === beforeR02.diag.counters.routesCreated && stateR05.counters.routesReleased === beforeR02.diag.counters.routesReleased
        && rmsR05.find(x => x.name === T1)?.rms > 0.2 && rmsR05.find(x => x.name === Q5)?.rms < 0.02
        && r05Q2?.signal?.meanRms >= faultBounds.meanRmsMin && r05Q2?.signal?.meanRms <= faultBounds.meanRmsMax && r05Q2?.signal?.silentWindows === 0 && r05Q2?.signal?.peak < 1.0
        && OTHERS.every(n => { const sig = rounds.R05.clients.find(c => c.name === n)?.signal; return sig && sig.meanRms >= baseSignal[n] * 0.85 && sig.meanRms <= baseSignal[n] * 1.15 && sig.silentWindows === 0; }),
      expected: {
        injection: { mechanism: 'enumerateDevices filtered to hide selected fake output deviceId + synthetic devicechange event', deviceChangesDelta: '>0' },
        fallback: { applied: 'default', requested: 'default', select: '', targetStillListed: false, sinkError: { name: 'NotFoundError', reason: 'devicechange', messageIncludes: '断开' }, toast: '所选扬声器已断开，已切回默认输出' },
        routes: { count: 4, reason: 'device-failed', targetGain: 2, anchorPaused: false },
        audio: { t1RmsMin: 0.2, quietQ5RmsMax: 0.02, master: 'fallback default audible within 0.80-1.20x baseline, silentWindows=0' },
        noRebuild: true, othersUnaffected: true,
      },
      actual: {
        vanish: vanishRes.error ? { error: vanishRes.error } : { reached: vanishRes.reached, before: vanishRes.before, deviceChangesAfter: vanishRes.deviceChangesAfter },
        state: { deviceChanges: stateR05.deviceChanges, targetStillListed: stateR05.targetStillListed, outValueIsDefault: stateR05.outValueIsDefault, speakerValueIsDefault: stateR05.speakerValueIsDefault, output: stateR05.output, summary: stateR05.summary, routes: stateR05.routes.map(r => ({ peer: r.peerName, reason: r.reason, targetGain: r.targetGain, gain: r.gainNodeValue, anchorPaused: r.anchorPaused, playFailures: r.playFailures })), toast: stateR05.toast, counters: stateR05.counters },
        rmsR05: rmsR05.map(x => ({ name: x.name, ok: x.ok, rms: x.rms })),
        r05Signal: rounds.R05.clients.map(c => ({ name: c.name, meanRms: c.signal?.meanRms, silentWindows: c.signal?.silentWindows, peak: c.signal?.peak })),
      },
      roundId: 'R05',
    });

    // ================================================================ R06 recovery: restore device list + devicechange + re-select
    const recover2 = await ev(env, FAULT_CLIENT, pfSinkRestoreAndReselect);
    await env.waitFor(FAULT_CLIENT, () => {
      const d = audioDiagnostics();
      return d.output.state === 'running' && d.output.sinkError === null && d.output.appliedSink !== '' && d.output.requestedSink !== ''
        && d.routes.length === 4 && d.routes.every(r => r.reason === 'ok' && r.anchorPaused === false);
    }, { label: 'QA-T2 sink recovered after device list restored + re-select', timeoutMs: 12000 });
    await env.sleep(350);
    const stateR06 = await sinkState(env, FAULT_CLIENT);
    rounds.R06 = await measureRound(env, { roundId: 'R06', phase: 'action-sink-restored-reselected', extra: { action: 'enumerateDevices restored + synthetic devicechange + real re-selection', expectedRoutes: 4 } });
    await checkBaselineRound(env, rounds.R06, { present: env.clientIds, left: [] });
    await env.throwIfFailed();
    await chk(env, {
      id: 'WEB-PLAY-0505', category: 'playback', name: 'Device-list restore + real re-selection: enumerateDevices restored, devicechange fires again (deviceChanges keeps increasing), target device listed and selectable again; applied/requested/ctx.sinkId=target, sinkError cleared, routes ok/200%, master RMS back in baseline envelope, no rebuild',
      ok: recover2.error === undefined && recover2.restoredReached === true && recover2.reselectReached === true
        && recover2.changesAfter > recover2.changesBefore
        && stateR06.targetStillListed === true
        && stateR06.output.state === 'running' && stateR06.output.appliedIsTarget === true && stateR06.output.requestedIsTarget === true && stateR06.output.ctxSinkIsTarget === true
        && stateR06.outValueIsTarget === true && stateR06.speakerValueIsTarget === true && stateR06.output.sinkError === null
        && stateR06.summary === 'ok' && stateR06.routes.every(r => r.reason === 'ok' && r.targetGain === 2 && r.anchorPaused === false && r.playFailures === 0)
        && stateR06.output.sinkEvents.some(e => e.reason === 'devicechange' && e.ok === true && e.requestedIsDefault === true)
        && stateR06.output.sinkEvents.some(e => e.reason === 'select' && e.ok === true && e.requestedIsTarget === true)
        && stateR06.counters.sourcesCreated === beforeR02.diag.counters.sourcesCreated && stateR06.counters.routesCreated === beforeR02.diag.counters.routesCreated
        && stateR06.counters.routesReleased === beforeR02.diag.counters.routesReleased && stateR06.counters.sourcesReleased === beforeR02.diag.counters.sourcesReleased
        && rounds.R06.clients.every(c => c.signal?.meanRms >= baseSignal[c.name] * 0.85 && c.signal?.meanRms <= baseSignal[c.name] * 1.15 && c.signal?.silentWindows === 0 && c.signal?.peak < 1.0),
      expected: { restored: true, deviceChangesContinued: true, targetListed: true, applied: 'target', sinkError: null, routes: 'ok @200%', master: 'baseline 0.85-1.15x', noRebuild: true },
      actual: { recover: recover2, state: { deviceChanges: stateR06.deviceChanges, targetStillListed: stateR06.targetStillListed, output: stateR06.output, outValueIsTarget: stateR06.outValueIsTarget, speakerValueIsTarget: stateR06.speakerValueIsTarget, summary: stateR06.summary, routes: stateR06.routes.map(r => ({ peer: r.peerName, reason: r.reason, targetGain: r.targetGain, gain: r.gainNodeValue })), counters: stateR06.counters }, r06Signal: rounds.R06.clients.map(c => ({ name: c.name, meanRms: c.signal?.meanRms, silentWindows: c.signal?.silentWindows })) },
      roundId: 'R06',
    });

    // ================================================================ reset to default + final release + GC
    const reset = await ev(env, FAULT_CLIENT, pfSinkReset);
    await env.sleep(400);
    const stateReset = await sinkState(env, FAULT_CLIENT);
    await chk(env, {
      id: 'WEB-PLAY-0506', category: 'playback', name: 'Before test end, restore default output and clear all sink/enumerate injection: applied/requested/select default, no lingering sinkError or enumerateDevices patch; then real leave/GC',
      ok: reset.error === undefined && reset.outValueIsDefault === true && reset.appliedIsDefault === true && reset.requestedIsDefault === true && reset.sinkErrorName === null
        && stateReset.output.sinkError === null && stateReset.outValueIsDefault === true && stateReset.summary === 'ok'
        && stateReset.routes.every(r => r.reason === 'ok' && r.anchorPaused === false),
      expected: { output: 'default', sinkError: null, injectionsCleared: true, routes: '4 x ok' },
      actual: { reset, state: { output: stateReset.output, outValueIsDefault: stateReset.outValueIsDefault, summary: stateReset.summary, routes: stateReset.routes.map(r => ({ peer: r.peerName, reason: r.reason })) } },
      roundId: null,
    });

    for (const c of ALL) await ev(env, c, pfReleaseQa);
    await env.sleep(250);
    const leaveAllRes = await leaveAll(env);
    const gc = await gcAudit(env, { label: 'WEB-E2E-05 final' });
    const ga = assessGcAudit(gc);
    rounds.R90 = await measureRound(env, { roundId: 'R90', phase: 'after-release', present: [], left: ALL, export: true, sample: { master: false } });
    await checkReleaseRound(env, rounds.R90, { present: [], left: env.clientIds, gc, leave: leaveAllRes });
    await chk(env, {
      id: 'WEB-RES-0501', category: 'release', name: 'Final release: 5 clients real #leave, GC assessment passes (no non-closed contexts/route Sources/Gains/output chain/DOM/route residues; documented closed AudioWorklet input-context retention bounded), after-release round real exports still work',
      ok: leaveAllRes.allLeft === true && gc.allCollected === true && ga.ok === true
        && rounds.R90.clients.every(c => c.diagnostics?.exported === true && c.diagnostics?.contractFailures?.length === 0),
      expected: { allLeft: true, gcAssessmentOk: true, afterReleaseExports: 5, retentionPolicy: 'closed AudioWorklet input contexts/destinations <= input contexts created' },
      actual: { allLeft: leaveAllRes.allLeft, gc: { allCollected: gc.allCollected, assessmentOk: ga.ok, issues: ga.issues, perClient: ga.actual }, afterReleaseExports: rounds.R90.clients.map(c => ({ client: c.name, exported: c.diagnostics?.exported, failures: c.diagnostics?.contractFailures || [] })) },
      roundId: 'R90',
    });
    await env.throwIfFailed();
    env.log('WEB-E2E-05 completed: all rounds verified');
  },
};
