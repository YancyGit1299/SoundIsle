// Phase 3 web soak engine shared by WEB-SMOKE-MINI (fast, scaled in time) and
// WEB-SOAK-30M (30 min measured). Drives the proven Phase 2 five-client
// local-SFU harness and reuses existing page/action helpers read-only:
//   scripts/e2e/scenarios/lib/{envx,page-fns,action-fns}.mjs
//
// Test-only. No product/SFU/site/bitrate/UDP/AEC changes. All traffic loopback;
// synthetic WAV stimulus + labelled fake/injected fault stand-ins; relay is the
// test-only UDP relay provided by scripts/e2e/lib/udp-relay.mjs via env.relay
// (only when the scenario exports relay:{enabled:true}).
import {
  ev, sleep, ALL, NAME,
} from '../scenarios/lib/envx.mjs';
import {
  pfSnapshot, pfMemberVolumeUi, pfReleaseQa, pfSetRemoteVolume200,
} from '../scenarios/lib/page-fns.mjs';
import {
  pfInstallSynthMic, pfUninstallSynthMic, pfMicSwitchCycle,
  pfSuspendBlock, pfResumeAfterSuspend, pfSuspendCycle,
  pfBlockAutoplaySingle, pfClearPlayInjection,
  pfSinkPickTarget, pfSinkChoose, pfSinkReject, pfSinkRestoreAndReselect, pfSinkReset, pfSinkState, pfSinkClearToast,
  pfInstallFakeDisplay, pfUninstallFakeDisplay, pfPrepareShareUi, pfStartFakeShare, pfWatchShare, pfStopShare,
} from '../scenarios/lib/action-fns.mjs';
import { checkBaselineRound, checkReleaseRound, DEFAULT_THRESHOLDS } from './round-checks.mjs';
import { checkSteadyRound, checkActionRound, checkRecoveryRound, checkScheduledExports, pageRecoveryState } from './soak-checks.mjs';
import { SoakTelemetry, SoakRtpSampler, SoakHeapSampler, summarizeTelemetry } from './soak-metrics.mjs';
import { diffSnapshotCounters } from './udp-relay.mjs';

export const T1 = NAME.T1, T2 = NAME.T2, Q3 = NAME.Q3, Q4 = NAME.Q4, Q5 = NAME.Q5;
export const TALKERS = [T1, T2];
export const SEGMENT_KEYS = ['join', 'mic', 'deaf', 'volume', 'micswitch', 'context', 'autoplay', 'sink', 'share', 'udp'];
export const SEGMENT_LABELS = Object.freeze({
  join: 'join/leave/rejoin (QA-Q5 real #leave → #join, 200% restored)',
  mic: 'mic on/off (QA-T1 real #mic off → on)',
  deaf: 'mute/unmute (QA-Q4 real #deaf on → off)',
  volume: 'member volume 200↔100 (QA-Q3 real member-volume slider on QA-T1)',
  micswitch: 'mic switch (QA-T1 real #inDevice change with synthetic capture stand-in, 440 Hz/0.14, restored to fake WAV)',
  context: 'AudioContext suspend/resume (QA-Q3 real outputCtx.suspend + blocked resume + app recoverOutputAudio)',
  autoplay: 'autoplay injection/recovery (QA-Q3 QA-T1 anchor paused + injected NotAllowedError → trusted #unlock)',
  sink: 'sink failure/recovery (QA-T2 Chrome Fake Audio Output → injected setSinkId NotFoundError → fallback → restore/reselect → default)',
  share: 'screen share start/stop (QA-T1 real #screen + fake display/canvas + synthetic audio stand-in; QA-Q3 real watch → #screen stop)',
  udp: 'controlled UDP impairment (QA-Q3 downlink delay-jitter-reorder ~100 ms + 0–60 ms jitter + 1.5% reorder, relay counters)',
});

const r4 = v => (typeof v === 'number' && Number.isFinite(v) ? Number(v.toFixed(4)) : (v ?? null));
const r2 = v => (typeof v === 'number' && Number.isFinite(v) ? Number(v.toFixed(2)) : (v ?? null));

async function chk(env, id, category, name, ok, expected, actual, opts = {}) {
  await env.check({ id, category, name, ok: !!ok, expected, actual, ...opts });
}

async function waitHalo(env, label, timeoutMs = 18000) {
  await env.waitForAll((talkers) => {
    const remotes = [...peers.values()].filter(p => p !== self);
    return remotes.length === 4 && remotes.every(p => p.speaking === talkers.includes(p.name));
  }, { clients: ALL, label: `talking halos restored: ${label}`, timeoutMs, args: [env.talkerNames] });
}

async function pageActionRoutes() {
  const d = audioDiagnostics();
  return {
    activeRoutes: d.activeRoutes, summary: d.summary?.reason || null,
    selfMic: !!tracks.mic, processorCount: processors.size, selfSenderTrack: !!(senders.mic && senders.mic.track),
    deaf: !!d.deaf, inputState: typeof ctx !== 'undefined' && ctx ? ctx.state : null, outputState: d.output.state,
    peerCount: peers.size, domAnchors: document.querySelectorAll('#audios audio').length,
    liveTracks: { mic: !!tracks.mic, screen: !!tracks.screen, sound: !!tracks.sound },
    dormant: { mic: !!(senders.mic && !senders.mic.track), screen: !!(senders.screen && !senders.screen.track), sound: !!(senders.sound && !senders.sound.track) },
    routes: (d.routes || []).map(r => ({ peerName: r.peerName, kind: r.kind, reason: r.reason, level: r.level, targetGain: r.targetGain, gainNodeValue: r.gainNodeValue == null ? null : +Number(r.gainNodeValue).toFixed(4), anchorPaused: r.anchorPaused, playBlocked: !!r.playBlocked, playFailures: r.playFailures || 0 })),
  };
}

async function pageSelectState() {
  const s = document.getElementById('inDevice');
  return { selectedIndex: s ? s.selectedIndex : null, optionCount: s ? s.options.length : 0 };
}
async function pageSelectRestore(index) {
  const s = document.getElementById('inDevice');
  if (!s) return { restored: false };
  s.selectedIndex = Math.max(0, Math.min(index, s.options.length - 1));
  s.dispatchEvent(new Event('change', { bubbles: true }));
  return { restored: true, selectedIndex: s.selectedIndex, optionCount: s.options.length };
}
async function pageMicRestoreState() {
  const p = tracks.mic ? processors.get(tracks.mic) : null;
  return {
    micLive: !!tracks.mic && tracks.mic.readyState === 'live', processorCount: processors.size,
    senderHasTrack: !!(senders.mic && senders.mic.track), senderMatchesOwn: !!(tracks.mic && senders.mic?.track && senders.mic.track.id === tracks.mic.id),
    gateIsWorklet: !!p?.gate && p.gate instanceof AudioWorkletNode, synthProviderInstalled: !!window.__qaSynthMic,
    inputCtxState: typeof ctx !== 'undefined' && ctx ? ctx.state : null, activeRoutes: audioDiagnostics().activeRoutes,
  };
}

export async function runSoakEngine(env, options = {}) {
  const mode = options.mode === 'mini' ? 'mini' : 'full';
  const isFull = mode === 'full';
  const plan = {
    slotMs: 30000,
    baselineRounds: isFull ? 30 : 2,
    baselineGapMs: isFull ? 30000 : 0,
    // Full: 10 segments with per-segment budgets (ms) starting at T+15:30; sums to 590 s.
    perturbSlotBudgetsMs: [60000, 55000, 55000, 55000, 60000, 55000, 55000, 60000, 60000, 75000],
    perturbationStartMs: isFull ? 930000 : 0,
    measuredMinMs: isFull ? 1800000 : 0,
    telemetryIntervalMs: isFull ? 10000 : 3000,
    rtpIntervalMs: isFull ? 5000 : 2000,
    udpImpairMs: isFull ? 20000 : 8000,
    udpRecoveryWaitMs: isFull ? 6000 : 4000,
    udpPreGapMs: isFull ? 3000 : 2000,
    udpDuringWaitMs: isFull ? 6000 : 3000,
    // Mini scales read-only sampling in time (same assertions, fewer 150 ms master
    // windows per client): full = 20×150 ms; mini = 6×150 ms.
    miniSample: { masterWindows: 6, masterWindowMs: 150, masterFillMs: 150, routeMeasureMs: 300 },
    udpPolicy: isFull ? (options.udpPolicy || 'block') : (options.udpPolicy || 'unverified'),
    watchdogMs: isFull ? (options.watchdogMs || 38 * 60 * 1000) : (options.watchdogMs || 5 * 60 * 1000),
  };
  const mw = isFull ? 20 : plan.miniSample.masterWindows;
  const thresholds = isFull ? DEFAULT_THRESHOLDS : { ...DEFAULT_THRESHOLDS, masterWindows: plan.miniSample.masterWindows };
  const t0 = Date.now();
  const elapsed = () => Date.now() - t0;
  const heap = new SoakHeapSampler({ env });
  const gc00 = await heap.sample('gc-00m', { t0: Date.now(), expected: Object.fromEntries(env.clientIds.map(id => [id, { routes: 4, worklets: 1 }])), note: 'before baseline stage (after harness start + prewarm)' });
  const telemetry = new SoakTelemetry({ env, intervalMs: plan.telemetryIntervalMs, sanitize: s => env.sanitize(s) });
  const rtpSampler = new SoakRtpSampler({ env, intervalMs: plan.rtpIntervalMs, sanitize: s => env.sanitize(s) });
  const timeline = {
    mode, t0Iso: new Date(t0).toISOString(), planned: { ...plan },
    rounds: [], stages: [], segments: [], heap: [{ label: 'gc-00m', tMs: 0, durationMs: gc00.durationMs, afterRound: null }],
    t0ExportRound: null, t15ExportRound: null, t30ExportRound: null,
  };
  const ctx = {
    mode, isFull, plan, env, t0, timeline, heap, telemetry, rtpSampler, mw, thresholds,
    roundCounter: 0, lastRecovery: null, deviceChangesMode: 'zero',
    joinCounters: null,
    nextRoundId() { return `R${String(++this.roundCounter).padStart(2, '0')}`; },
    async at(offsetMs) {
      const wait = offsetMs - (Date.now() - this.t0);
      if (wait > 0) await sleep(wait);
      else if (wait < -1500) env.log(`WARN: slot at +${Math.round(offsetMs / 1000)}s overrun by ${Math.round(-wait)}ms (continuing immediately)`);
    },
    async measure({ phase, roundId, export: doExport = false, present, left, extra, sample, expectedRoutes }) {
      if (Date.now() - this.t0 > plan.watchdogMs) throw new Error(`soak watchdog: exceeded ${plan.watchdogMs}ms before round ${phase}`);
      const id = roundId || this.nextRoundId();
      const offsetMs = Date.now() - this.t0;
      const sampleOpts = isFull ? (sample || undefined) : { ...plan.miniSample, ...(sample || {}) };
      const round = await env.measureRound({
        roundId: id, phase, export: doExport,
        ...(present ? { present } : {}), ...(left ? { left } : {}),
        ...(sampleOpts ? { sample: sampleOpts } : {}), ...(expectedRoutes ? { expectedRoutes } : {}),
        extra: { ...(extra || {}), offsetMs },
      });
      this.timeline.rounds.push({
        roundId: id, phase, offsetMs, startedAt: round.startedAt, finishedAt: round.finishedAt,
        present: present || env.clientIds, left: left || [], exportClients: doExport === true ? env.clientIds.slice() : [],
      });
      return round;
    },
    segment(key, status, extra = {}) {
      const rec = { key, label: SEGMENT_LABELS[key], status, atMs: elapsed(), ...extra };
      this.timeline.segments.push(rec);
      return rec;
    },
  };

  let udpResult = null;
  let relayEnabled = false;
  try {
    await env.start();
    const relays = typeof env.relay !== 'undefined' && env.relay;
    relayEnabled = !!relays;
    env.log(`${mode === 'full' ? 'WEB-SOAK-30M' : 'WEB-SMOKE-MINI'} engine start: 5-client local-SFU room, relay=${relayEnabled ? 'enabled' : 'absent'}, t0 set`);
    telemetry.start();
    rtpSampler.start();

    // rebuild 200% on all remotes (used after Q5 rejoin where rebuilt peers default to 100%)
    const restore200 = async (label) => {
      const out = {};
      for (const c of ALL) out[c] = await ev(env, c, pfSetRemoteVolume200);
      await env.waitForAll(() => {
        const d = audioDiagnostics();
        return d.routes.length === 4 && d.routes.every(r => r.kind !== 'mic' || (r.level === 2 && r.targetGain === 2 && r.gainNodeValue != null && Math.abs(r.gainNodeValue - 2) < 0.15 && r.reason === 'ok'));
      }, { clients: ALL, label: `200% restored ${label}`, timeoutMs: 12000 });
      await env.sleep(350);
      return out;
    };

    const heapCheck = async (label, round, note) => {
      const cp = await heap.sample(label, {
        t0: ctx.t0, afterRound: round.roundId,
        expected: Object.fromEntries(env.clientIds.map(id => [id, { routes: 4, worklets: 1 }])),
        note: note || `after round ${round.roundId} (all 5 present, 4 mic routes, no sharing)`,
      });
      timeline.heap.push({ label, tMs: Date.now() - t0, durationMs: cp.durationMs, afterRound: round.roundId });
      env.log(`heap checkpoint ${label} after ${round.roundId} (${cp.durationMs}ms, GC 2x/client)`);
      await env.throwIfFailed();
    };

    // Default phase = perturbation-recovery: every segment's recovery round is
    // part of the perturbation stage; the 5-min recovery stage passes phase
    // 'recovery' / 'recovery-export-t30' explicitly, and the UDP recovery uses
    // 'perturbation-recovery-udp'.
    const runRecovery = async ({ label, allowCounterRebaseline = false, export: doExport = false, phase = 'perturbation-recovery' }) => {
      const preStates = {};
      await Promise.all(env.clientIds.map(async id => { preStates[id] = await env.eval(id, pageRecoveryState); }));
      const round = await ctx.measure({ phase, export: doExport, extra: { label, action: 'post-perturbation recovery to baseline' } });
      const res = await checkRecoveryRound(env, round, {
        preStates, prevRecovery: ctx.lastRecovery, allowCounterRebaseline,
        deviceChangesMode: ctx.deviceChangesMode, thresholds: ctx.thresholds, label,
      });
      await env.throwIfFailed();
      ctx.lastRecovery = round;
      return { round, res };
    };

    // =====================================================================
    // STAGE 2 — controlled perturbation (shared action helpers)
    // =====================================================================

    // ---- join / leave / rejoin -------------------------------------------------
    const joinLeave = async ({ withRound, slot = false }) => {
      const before = { t1: await ev(env, T1, pageActionRoutes), q5: await ev(env, Q5, pageActionRoutes) };
      const leaveRes = await env.leaveClient(Q5);
      await env.waitForAll(() => {
        const remotes = [...peers.values()].filter(p => p !== self);
        const d = audioDiagnostics();
        return peers.size === 4 && remotes.length === 3 && !remotes.some(p => p.name === 'QA-Q5') && d.activeRoutes === 3
          && document.querySelectorAll('#audios audio').length === 3 && d.routes.every(r => r.reason === 'ok' && r.anchorPaused === false);
      }, { clients: [T1, T2, Q3, Q4], label: '4 peers / 3 remote routes after QA-Q5 left', timeoutMs: 15000 });
      const after = { t1: await ev(env, T1, pageActionRoutes), q5: await ev(env, Q5, pageActionRoutes) };
      await chk(env, 'WEB-SOAK-ACT-JOIN-001', 'lifecycle',
        'QA-Q5 真实受信任 #leave：Q5 离房并释放 4 路由/锚点、输入输出上下文关闭；其余 4 客户端立即降为 3 路由/3 锚点且 route reason=ok，无残留',
        leaveRes.wasInRoom === true && leaveRes.left === true && leaveRes.state?.activeRoutes === 0 && leaveRes.state?.domAnchors === 0
          && leaveRes.state?.outputState === 'closed' && leaveRes.state?.inputContextNull === true && leaveRes.state?.liveTracks && Object.values(leaveRes.state.liveTracks).every(v => v === false)
          && after.q5.activeRoutes === 0 && after.q5.domAnchors === 0 && after.q5.outputState === 'closed' && after.q5.liveTracks.mic === false
          && after.t1.activeRoutes === 3 && after.t1.domAnchors === 3 && after.t1.routes.length === 3 && after.t1.routes.every(r => r.reason === 'ok')
          && before.t1.activeRoutes === 4 && before.q5.activeRoutes === 4,
        { q5: { left: true, activeRoutes: 0, domAnchors: 0, outputState: 'closed', liveTracksAllFalse: true }, observers: { activeRoutes: 3, domAnchors: 3, routesOk: true } },
        { leaveRes, before: { t1ActiveRoutes: before.t1.activeRoutes, q5ActiveRoutes: before.q5.activeRoutes }, after: { q5: after.q5, t1: { activeRoutes: after.t1.activeRoutes, domAnchors: after.t1.domAnchors, routes: after.t1.routes } } });
      if (withRound) {
        const round = await ctx.measure({ phase: 'perturbation-join-leave', present: [T1, T2, Q3, Q4], left: [Q5], export: false, extra: { action: 'QA-Q5 real #leave; observers 3 mic routes', offsetMs: slot ? undefined : undefined } });
        ctx.timeline.joinCounters = { q5LeftRound: round.roundId };
        await checkActionRound(env, round, { present: [T1, T2, Q3, Q4] });
        const sigs = round.clients.filter(c => c.name !== Q5).map(c => ({ name: c.name, windows: c.signal?.windows, silentWindows: c.signal?.silentWindows, meanRms: c.signal?.meanRms, peak: c.signal?.peak }));
        await chk(env, 'WEB-SOAK-ACT-JOIN-002', 'signal',
          'QA-Q5 离开期间其余 4 客户端音频不中断：master 窗口（full 20×150ms / mini 6×150ms 缩放）、silentWindows=0、meanRms>0.02、peak<1.0；Q5 条目标记 left 且无采样',
          sigs.length === 4 && sigs.every(s => s.windows >= ctx.mw && s.silentWindows === 0 && s.meanRms > 0.02 && s.peak > 0 && s.peak < 1)
            && round.clients.find(c => c.name === Q5)?.extra?.status === 'left',
          { presentClients: 4, master: 'master 窗口（full 20×150ms / mini 6×150ms 缩放）, silentWindows=0, meanRms>0.02, peak<1.0', q5: 'left, no sampling' }, { signals: sigs, q5Status: round.clients.find(c => c.name === Q5)?.extra?.status });
        await env.throwIfFailed();
        return round;
      }
      await env.throwIfFailed();
      return null;
    };

    const joinRejoin = async () => {
      const rejoinRes = await env.rejoinClient(Q5);
      await env.waitForAll(() => {
        const remotes = [...peers.values()].filter(p => p !== self);
        const d = audioDiagnostics();
        return peers.size === 5 && remotes.length === 4 && remotes.every(p => p.mic && p.tracks?.mic?.readyState === 'live' && p.audioRoutes?.mic?.src && p.audios?.mic && !p.audios.mic.paused)
          && !!tracks.mic && tracks.mic.readyState === 'live' && processors.has(tracks.mic)
          && d.activeRoutes === 4 && d.output.state === 'running' && d.routes.every(r => r.reason === 'ok' && r.anchorPaused === false);
      }, { clients: ALL, label: '5 peers / 4 routes / own mic live after QA-Q5 rejoin', timeoutMs: 25000 });
      const restore = await restore200('after QA-Q5 rejoin');
      try { await waitHalo(env, 'after QA-Q5 rejoin'); } catch (e) { env.log(`WARN halo wait after rejoin: ${env.sanitize(e?.message || e).slice(0, 200)}`); }
      await env.sleep(600);
      const q5 = await ev(env, Q5, pageActionRoutes);
      const t1 = await ev(env, T1, pageActionRoutes);
      await chk(env, 'WEB-SOAK-ACT-JOIN-003', 'lifecycle',
        'QA-Q5 真实受信任 #join 重进：5 peer / 4 路由恢复；Q5 输入/输出重建、own mic live；全部客户端真实成员音量滑杆恢复 200%（Gain≈2、route ok）；无重复/残留',
        rejoinRes.rejoined === true && q5.activeRoutes === 4 && q5.peerCount === 5 && q5.selfMic === true && q5.processorCount === 1 && q5.inputState === 'running' && q5.outputState === 'running'
          && t1.activeRoutes === 4 && t1.peerCount === 5 && t1.domAnchors === 4
          && ALL.every(c => restore[c]?.reached === true)
          && t1.routes.length === 4 && t1.routes.every(r => r.level === 2 && r.targetGain === 2 && r.gainNodeValue != null && Math.abs(r.gainNodeValue - 2) < 0.15 && r.reason === 'ok'),
        { rejoined: true, peers: 5, activeRoutes: 4, q5SelfMicLive: true, q5ProcessorCount: 1, volumeRestoredPct: 200 },
        { rejoinRes, q5: { activeRoutes: q5.activeRoutes, peerCount: q5.peerCount, selfMic: q5.selfMic, processorCount: q5.processorCount, input: q5.inputState, output: q5.outputState }, t1: { activeRoutes: t1.activeRoutes, peerCount: t1.peerCount, routes: t1.routes }, restoreVolume: Object.fromEntries(Object.entries(restore).map(([k, v]) => [k, { reached: v.reached, changed: (v.changed || []).map(x => ({ name: x.name, path: x.path })) }])) });
      await env.throwIfFailed();
      const { round } = await runRecovery({ label: 'after QA-Q5 rejoin + 200% restore', allowCounterRebaseline: true });
      ctx.segment('join', 'executed', { rounds: [round.roundId], fake: false });
      return round;
    };

    // ---- mic on/off -----------------------------------------------------------
    const micOff = async ({ withRound }) => {
      await env.click(T1, '#mic');
      await env.waitFor(T1, () => !tracks.mic && processors.size === 0 && !!senders.mic && !senders.mic.track && audioDiagnostics().activeRoutes === 4 && audioDiagnostics().summary.reason === 'ok', { label: 'QA-T1 mic off: no self mic/processor, sender track null, 4 routes kept', timeoutMs: 12000 });
      await env.waitForAll(() => {
        const p = [...peers.values()].find(x => x.name === 'QA-T1');
        const rv = audioDiagnostics().routes.find(r => r.peerName === 'QA-T1');
        return peers.size === 5 && p && p.mic === false && rv && rv.reason === 'member-muted' && rv.targetGain === 2 && rv.gainNodeValue != null && Math.abs(rv.gainNodeValue - 2) < 0.15 && rv.anchorPaused === false && audioDiagnostics().activeRoutes === 4;
      }, { clients: [T2, Q3, Q4, Q5], label: 'observers classify QA-T1 member-muted (gain kept, anchor playing)', timeoutMs: 12000 });
      const t1 = await ev(env, T1, pageActionRoutes);
      const q3 = await ev(env, Q3, pageActionRoutes);
      const muted = q3.routes.find(r => r.peerName === T1);
      await chk(env, 'WEB-SOAK-ACT-MIC-001', 'lifecycle',
        'QA-T1 真实 #mic 停麦：自身 tracks.mic/processor/sender track 释放（输入上下文保留），4 条远端路由不重建；观察方分类 member-muted、成员增益仍 200%、锚点继续 playing',
        t1.selfMic === false && t1.processorCount === 0 && t1.selfSenderTrack === false && t1.inputState === 'running' && t1.outputState === 'running' && t1.activeRoutes === 4
          && t1.dormant.mic === true && t1.liveTracks.mic === false
          && muted?.reason === 'member-muted' && muted?.targetGain === 2 && muted?.gainNodeValue != null && Math.abs(muted.gainNodeValue - 2) < 0.15 && muted?.anchorPaused === false && q3.activeRoutes === 4,
        { t1: { selfMic: false, processorCount: 0, inputCtx: 'running', activeRoutes: 4 }, observers: { routeReason: 'member-muted', gain: 2, anchorPlaying: true } },
        { t1, q3T1Route: muted });
      if (withRound) {
        const round = await ctx.measure({ phase: 'perturbation-mic-off', export: false, extra: { action: 'QA-T1 real #mic off; observers keep 4 routes / gain 200%' } });
        await checkActionRound(env, round, { allowNoInputCapture: [T1] });
        const rows = round.clients.map(c => ({ name: c.name, windows: c.signal?.windows, silentWindows: c.signal?.silentWindows, meanRms: c.signal?.meanRms, peak: c.signal?.peak, masterError: c.signal?.masterError || null }));
        const t2Row = rows.find(x => x.name === T2);
        const audible = rows.filter(x => x.name !== T2);
        await chk(env, 'WEB-SOAK-ACT-MIC-002', 'signal',
          'QA-T1 停麦期间：其余 4 客户端仍可听（master 窗口（full 20×150ms / mini 6×150ms 缩放），silentWindows=0，meanRms>0.02，peak<1）；QA-T2 只听近静音成员，master 降至安静底噪（记录，不要求 >0.02/0 静默窗）；无 masterError',
          audible.every(x => x.windows >= ctx.mw && x.silentWindows === 0 && x.meanRms > 0.02 && x.peak > 0 && x.peak < 1) && t2Row && t2Row.windows >= ctx.mw && t2Row.meanRms != null && t2Row.meanRms >= 0.0005 && t2Row.meanRms < 0.03 && t2Row.peak != null && t2Row.peak < 0.08 && rows.every(x => x.masterError === null),
          { audibleClients: [T1, Q3, Q4, Q5], t1MasterQuiet: 'recorded only (only talker T1 is muted; hears 3 near-silent open mics)', t2: { meanRms: '0.0005..0.03', peakMax: 0.08 } },
          { signals: rows });
        await env.throwIfFailed();
        return round;
      }
      await env.throwIfFailed();
      return null;
    };

    const micOn = async () => {
      await env.click(T1, '#mic');
      await env.waitFor(T1, () => !!tracks.mic && tracks.mic.readyState === 'live' && processors.has(tracks.mic) && !!senders.mic && !!senders.mic.track && audioDiagnostics().activeRoutes === 4, { label: 'QA-T1 mic on: live track + processor + sender track', timeoutMs: 12000 });
      await env.waitForAll(() => {
        const p = [...peers.values()].find(x => x.name === 'QA-T1');
        const rv = audioDiagnostics().routes.find(r => r.peerName === 'QA-T1');
        return p && p.mic === true && rv && rv.reason === 'ok' && rv.anchorPaused === false && rv.targetGain === 2 && rv.gainNodeValue != null && Math.abs(rv.gainNodeValue - 2) < 0.15;
      }, { clients: [T2, Q3, Q4, Q5], label: 'QA-T1 route ok @200% after mic on', timeoutMs: 12000 });
      try { await waitHalo(env, 'after QA-T1 mic on'); } catch (e) { env.log(`WARN halo wait after mic on: ${env.sanitize(e?.message || e).slice(0, 200)}`); }
      await env.sleep(600);
      const t1 = await ev(env, T1, pageActionRoutes);
      await chk(env, 'WEB-SOAK-ACT-MIC-003', 'lifecycle',
        'QA-T1 真实 #mic 重新开麦：live track/processor/sender 恢复，观察方 route reason=ok、成员增益 200%、锚点 playing，输入上下文原样复用（无重建）',
        t1.selfMic === true && t1.processorCount === 1 && t1.selfSenderTrack === true && t1.inputState === 'running' && t1.activeRoutes === 4 && t1.liveTracks.mic === true,
        { selfMic: true, processorCount: 1, senderTrack: true, inputCtx: 'running', activeRoutes: 4 }, { t1 });
      await env.throwIfFailed();
      const { round } = await runRecovery({ label: 'after QA-T1 mic on (recovery to baseline)' });
      ctx.segment('mic', 'executed', { rounds: [round.roundId] });
      return round;
    };

    // ---- deaf mute/unmute ------------------------------------------------------
    const deafOn = async ({ withRound }) => {
      await env.click(Q4, '#deaf');
      await env.waitFor(Q4, () => {
        const d = audioDiagnostics();
        return d.deaf === true && d.routes.length === 4 && d.routes.every(r => r.targetGain === 0 && r.anchorPaused === false) && d.output.state === 'running';
      }, { label: 'QA-Q4 #deaf on: targetGain 0, anchors still playing, output running', timeoutMs: 10000 });
      const q4 = await ev(env, Q4, pageActionRoutes);
      await chk(env, 'WEB-SOAK-ACT-DEAF-001', 'lifecycle',
        'QA-Q4 真实 #deaf 静音：本地输出增益变 0（targetGain=0）、锚点仍 playing、输出上下文 running，路由/远端 Source 不重建（成员静音≠本地 deaf 语义）',
        q4.deaf === true && q4.activeRoutes === 4 && q4.routes.length === 4 && q4.routes.every(r => r.targetGain === 0 && r.anchorPaused === false) && q4.outputState === 'running' && q4.liveTracks.mic === true,
        { deaf: true, targetGain: 0, anchorPaused: false, activeRoutes: 4, output: 'running' }, { q4 });
      if (withRound) {
        const round = await ctx.measure({ phase: 'perturbation-deaf-on', export: false, extra: { action: 'QA-Q4 real #deaf mute: local targetGain 0' } });
        await checkActionRound(env, round, {});
        const rows = round.clients.map(c => ({ name: c.name, windows: c.signal?.windows, silentWindows: c.signal?.silentWindows, meanRms: c.signal?.meanRms, peak: c.signal?.peak }));
        const q4Row = rows.find(x => x.name === Q4);
        const others = rows.filter(x => x.name !== Q4);
        await chk(env, 'WEB-SOAK-ACT-DEAF-002', 'signal',
          'QA-Q4 deaf 静音期间：Q4 master 输出为静音（master 窗口（full 20×150ms / mini 6×150ms 缩放），meanRms<0.01，静默窗=windows，peak<0.02）；其余 4 客户端保持基线可听（silentWindows=0、meanRms>0.02、peak<1）',
          q4Row && q4Row.windows >= ctx.mw && q4Row.meanRms != null && q4Row.meanRms < 0.01 && q4Row.silentWindows === q4Row.windows && q4Row.peak < 0.02
            && others.every(x => x.windows >= ctx.mw && x.silentWindows === 0 && x.meanRms > 0.02 && x.peak > 0 && x.peak < 1),
          { q4: { meanRms: '<0.01', silentWindows: 'all windows', peak: '<0.02' }, others: 'baseline audible' }, { signals: rows });
        await env.throwIfFailed();
        return round;
      }
      await env.throwIfFailed();
      return null;
    };

    const deafOff = async () => {
      await env.click(Q4, '#deaf');
      await env.waitFor(Q4, () => {
        const d = audioDiagnostics();
        return d.deaf === false && d.routes.length === 4 && d.routes.every(r => r.targetGain === 2 && r.anchorPaused === false && r.gainNodeValue != null && Math.abs(r.gainNodeValue - 2) < 0.15) && d.output.state === 'running';
      }, { label: 'QA-Q4 #deaf off: targetGain 2 restored', timeoutMs: 10000 });
      await env.sleep(500);
      const q4 = await ev(env, Q4, pageActionRoutes);
      await chk(env, 'WEB-SOAK-ACT-DEAF-003', 'lifecycle', 'QA-Q4 真实 #deaf 取消静音：targetGain 恢复 2、GainNode≈2、锚点 playing、输出 running；路由未重建', q4.deaf === false && q4.routes.length === 4 && q4.routes.every(r => r.targetGain === 2 && r.anchorPaused === false), { deaf: false, targetGain: 2, activeRoutes: 4 }, { q4 });
      await env.throwIfFailed();
      const { round } = await runRecovery({ label: 'after QA-Q4 #deaf off (recovery to baseline)' });
      ctx.segment('deaf', 'executed', { rounds: [round.roundId] });
      return round;
    };

    // ---- member volume 200 <-> 100 via real UI ---------------------------------
    const volume100 = async ({ withRound }) => {
      const ui = await ev(env, Q3, pfMemberVolumeUi, { peerName: T1, values: [100], controls: [T2, Q4], measureMs: 300 });
      const step = ui.steps?.[0] || {};
      const t1Route = step.target?.route || {};
      const t2Ctrl = (step.controls || []).find(c => c.name === T2)?.route || {};
      await chk(env, 'WEB-SOAK-ACT-VOL-001', 'lifecycle',
        'QA-Q3 通过真实成员行“调整成员音量”按钮+滑杆把 QA-T1 调到 100%：仅 QA-T1 路由 level=1/targetGain=1/Gain≈1；对照成员 QA-T2 保持 200%；其它客户端不受影响',
        !ui.error && step.value === 100 && step.rangeValue === '100' && step.rangeMax === '200' && t1Route.level === 1 && t1Route.targetGain === 1 && t1Route.gainNodeValue != null && Math.abs(t1Route.gainNodeValue - 1) < 0.15 && t1Route.reason === 'ok'
          && t2Ctrl.level === 2 && t2Ctrl.targetGain === 2 && t2Ctrl.gainNodeValue != null && Math.abs(t2Ctrl.gainNodeValue - 2) < 0.15,
        { target: { peer: T1, level: 1, targetGain: 1, gain: 1 }, control: { peer: T2, level: 2, targetGain: 2, gain: 2 }, path: 'real member-row button + inserted range input event' },
        { meta: ui.meta, step: { value: step.value, rangeValue: step.rangeValue, target: t1Route, controls: (step.controls || []).map(c => ({ name: c.name, route: c.route })), rms: step.rms } });
      if (withRound) {
        const round = await ctx.measure({ phase: 'perturbation-volume-100', export: false, extra: { action: 'QA-Q3 real member-volume slider on QA-T1: 200→100' } });
        await checkActionRound(env, round, {});
        const q3 = round.clients.find(c => c.name === Q3);
        const t1RouteRound = q3?.signal?.routeMeasures?.find(m => m.name === T1);
        const t2RouteRound = q3?.signal?.routeMeasures?.find(m => m.name === T2);
        const rows = round.clients.map(c => ({ name: c.name, meanRms: c.signal?.meanRms, silentWindows: c.signal?.silentWindows, peak: c.signal?.peak }));
        await chk(env, 'WEB-SOAK-ACT-VOL-002', 'signal',
          'QA-T1 调至 100% 期间：QA-Q3 仍可听（silentWindows=0、meanRms>0.02、peak<1）；QA-Q3 的 QA-T1 路由 RMS 明显低于 QA-T2 路由但 >0.02；其余客户端基线可听',
          rows.every(x => x.silentWindows === 0 && x.meanRms > 0.02 && x.peak > 0 && x.peak < 1) && !!t1RouteRound && t1RouteRound.rms > 0.02 && t1RouteRound.rms < t2RouteRound.rms * 0.8 && t2RouteRound.rms > 0.1,
          { master: 'all 5 audible, silentWindows=0', q3Routes: { T1_100pct: '>0.02 and <0.8×T2@200%', T2_200pct: '>0.1' } },
          { signals: rows, q3RouteMeasures: q3?.signal?.routeMeasures?.map(m => ({ name: m.name, rms: m.rms, gain: m.gainValue })) });
        await env.throwIfFailed();
        return round;
      }
      await env.throwIfFailed();
      return null;
    };

    const volume200 = async () => {
      const ui = await ev(env, Q3, pfMemberVolumeUi, { peerName: T1, values: [200], controls: [T2, Q4], measureMs: 300 });
      await restore200('after volume 200 restore');
      const step = ui.steps?.[0] || {};
      const t1Route = step.target?.route || {};
      await chk(env, 'WEB-SOAK-ACT-VOL-003', 'lifecycle', 'QA-Q3 真实成员音量滑杆把 QA-T1 恢复 200%：level=2/targetGain=2/Gain≈2，对照成员不变；随后确认全员远端成员 200%', !ui.error && t1Route.level === 2 && t1Route.targetGain === 2 && t1Route.gainNodeValue != null && Math.abs(t1Route.gainNodeValue - 2) < 0.15, { value: 200, level: 2, targetGain: 2, gain: 2 }, { meta: ui.meta, step: { value: step.value, rangeValue: step.rangeValue, target: t1Route } });
      await env.throwIfFailed();
      const { round } = await runRecovery({ label: 'after QA-T1 member volume restored 200%' });
      ctx.segment('volume', 'executed', { rounds: [round.roundId] });
      return round;
    };

    // ---- mic switch (synthetic capture stand-in, moderate) --------------------
    const micSwitchOn = async ({ withRound }) => {
      const selBefore = await ev(env, T1, pageSelectState);
      const install = await ev(env, T1, pfInstallSynthMic);
      const sw = await ev(env, T1, pfMicSwitchCycle, { freq: 440, amp: 0.14, tag: 'qa-soak-mic-switch-1' });
      const state = await ev(env, T1, pageMicRestoreState);
      await chk(env, 'WEB-SOAK-ACT-MICSW-001', 'lifecycle',
        'QA-T1 经真实 #inDevice change 路径切到合成采集替身（440 Hz/0.14，延迟 400ms 起音）：旧 track/processor 释放、新 track 经 replaceTrack、processor=1、gate worklet 重建、输入上下文 running、4 路由不重建；明确标注非真实麦克风',
        install.installed === true && sw.reached === true && sw.hadAlternateDevice === true && sw.selectedAlternateDevice === true && sw.now?.senderTrackChanged === true && sw.now?.senderTrackMatchesOutgoing === true
          && sw.now?.outgoingReplaced === true && sw.now?.rawTrackIdMatchesSynth === true && sw.now?.processorCount === 1 && sw.now?.gateIsWorklet === true && sw.now?.inputCtx === 'running'
          && sw.now?.activeRoutes === 4 && sw.old?.processorStillPresent === false && state.processorCount === 1 && state.micLive === true,
        { standIn: 'synthetic oscillator→MediaStreamDestination capture provider (NOT a real microphone)', freq: 440, amp: 0.14, onsetDelayMs: 400, oldReleased: true, replaceTrack: true, routesKept: 4 },
        { install, synthCalls: sw.synthCalls, before: sw.before, old: sw.old, now: sw.now, counters: sw.counters, state, nonRealMic: true });
      if (withRound) {
        const round = await ctx.measure({ phase: 'perturbation-mic-switch', export: false, extra: { action: 'QA-T1 real input-device change; synthetic capture stand-in 440Hz/0.14 (NOT a real mic)' } });
        await checkActionRound(env, round, {});
        const rows = round.clients.map(c => ({ name: c.name, meanRms: c.signal?.meanRms, silentWindows: c.signal?.silentWindows, peak: c.signal?.peak, routeMeasures: (c.signal?.routeMeasures || []).map(m => ({ name: m.name, rms: m.rms })) }));
        const t1AudibleForOthers = rows.filter(x => x.name !== T1).every(x => (x.routeMeasures.find(m => m.name === T1)?.rms ?? 0) > 0.02);
        await chk(env, 'WEB-SOAK-ACT-MICSW-002', 'signal',
          '合成采集替身激活期间：所有客户端 master 仍可听（master 窗口（full 20×150ms / mini 6×150ms 缩放）、silentWindows=0、meanRms>0.02、peak<1），观察方对 QA-T1 的 routeMeasure RMS>0.02（合成音经真实 gate/Opus/SFU/WebAudio 链）；来源标注为合成替身',
          rows.every(x => x.silentWindows === 0 && x.meanRms > 0.02 && x.peak > 0 && x.peak < 1) && t1AudibleForOthers,
          { stimulus: 'synthetic 440Hz amp 0.14 stand-in', master: 'all 5 audible, silentWindows=0', t1RouteRms: '>0.02 on all observers' }, { signals: rows });
        await env.throwIfFailed();
        return { round, selBefore };
      }
      await env.throwIfFailed();
      return { round: null, selBefore };
    };

    const micSwitchRestore = async (selBefore) => {
      const uninstall = await ev(env, T1, pfUninstallSynthMic);
      let restored;
      try {
        restored = await ev(env, T1, pageSelectRestore, selBefore?.selectedIndex ?? 0);
        await env.waitFor(T1, (selIdx) => {
          const p = tracks.mic ? processors.get(tracks.mic) : null;
          const s = document.getElementById('inDevice');
          return !!tracks.mic && tracks.mic.readyState === 'live' && processors.size === 1 && !!senders.mic?.track && p && p.gate instanceof AudioWorkletNode && s && s.selectedIndex === selIdx && audioDiagnostics().activeRoutes === 4;
        }, { label: 'QA-T1 input-device change back to original option restores fake-WAV mic', timeoutMs: 12000, args: [Math.max(0, Math.min(selBefore?.selectedIndex ?? 0, (selBefore?.optionCount ?? 1) - 1))] });
      } catch (e) {
        // Fallback: real #mic off → on re-acquires the default fake-capture WAV input.
        env.log(`WARN input-device restore path failed, falling back to #mic off/on: ${env.sanitize(e?.message || e).slice(0, 160)}`);
        await env.click(T1, '#mic');
        await env.waitFor(T1, () => !tracks.mic && processors.size === 0, { label: 'QA-T1 mic off for restore', timeoutMs: 6000 });
        await env.click(T1, '#mic');
        await env.waitFor(T1, () => !!tracks.mic && tracks.mic.readyState === 'live' && processors.has(tracks.mic) && !!senders.mic?.track, { label: 'QA-T1 mic on with fake WAV', timeoutMs: 8000 });
        restored = { restored: true, fallback: 'mic-off-on' };
      }
      await env.waitForAll(() => {
        const p = [...peers.values()].find(x => x.name === 'QA-T1');
        const rv = audioDiagnostics().routes.find(r => r.peerName === 'QA-T1');
        return p && p.mic === true && rv && rv.reason === 'ok' && rv.anchorPaused === false;
      }, { clients: [T2, Q3, Q4, Q5], label: 'QA-T1 route ok after restoring fake-WAV capture', timeoutMs: 15000 });
      try { await waitHalo(env, 'after QA-T1 fake-WAV mic restored'); } catch (e) { env.log(`WARN halo wait after mic restore: ${env.sanitize(e?.message || e).slice(0, 200)}`); }
      await env.sleep(700);
      const state = await ev(env, T1, pageMicRestoreState);
      const audio = await ev(env, T1, pfSnapshot);
      const t1RouteOther = audio.routes ? null : null;
      await chk(env, 'WEB-SOAK-ACT-MICSW-003', 'lifecycle',
        '合成采集替身卸载并恢复原输入设备路径：合成 provider 已移除，QA-T1 重新经 fake-capture WAV 采音（mic live、processor=1、gate worklet、sender 匹配、4 路由），无替身残留；随后恢复轮验证 220Hz WAV 角色电平',
        uninstall.installed === true && state.synthProviderInstalled === false && state.micLive === true && state.processorCount === 1 && state.senderHasTrack === true && state.senderMatchesOwn === true && state.gateIsWorklet === true && state.inputCtxState === 'running' && state.activeRoutes === 4,
        { synthProviderUninstalled: true, micLive: true, processorCount: 1, gateIsWorklet: true, activeRoutes: 4, capture: 'fake-capture WAV (not real microphone)' },
        { uninstall, restored, state });
      await env.throwIfFailed();
      const { round } = await runRecovery({ label: 'after mic switch restored to fake-WAV capture' });
      ctx.segment('micswitch', 'executed', { rounds: [round.roundId], fake: 'synthetic capture stand-in 440Hz/0.14 (labeled)' });
      return round;
    };

    // ---- AudioContext suspend / resume ----------------------------------------
    const contextSuspend = async ({ withRound, useCycle = false }) => {
      if (useCycle) {
        const cyc = await ev(env, Q3, pfSuspendCycle, { mode: 'pending', waitMs: 6000 });
        await chk(env, 'WEB-SOAK-ACT-SUSP-001', 'playback',
          'QA-Q3 真实输出 AudioContext.suspend() + 暂阻 resume（test-only stub）：during 阶段输出 suspended、summary/route=output-suspended、unlockRequired=false、锚点保持 playing（0 paused）、4 路由保留且无重建；随后经 app recoverOutputAudio 恢复 running、route reason=ok、无 Source 重建',
          cyc.mode === 'pending' && cyc.suspendError == null && cyc.during?.state === 'suspended' && cyc.during?.diagState === 'suspended' && cyc.during?.summary === 'output-suspended'
            && cyc.during?.unlockRequired === false && cyc.during?.unlockVisible === false && cyc.during?.anchorsPaused === 0
            && cyc.during?.activeRoutes === 4 && cyc.during?.routesCreated === cyc.before?.routesCreated && cyc.during?.appSourcesCreated === cyc.before?.appSourcesCreated
            && (cyc.during?.routeReasons || []).includes('output-suspended') && cyc.during?.resumeAttempts >= (cyc.before?.resumeAttempts ?? 0) + 1 && cyc.during?.resumeFailures === cyc.before?.resumeFailures
            && cyc.recoverOk === true && cyc.after?.state === 'running' && cyc.after?.diagState === 'running' && cyc.after?.routeReasons?.length === 1 && cyc.after.routeReasons[0] === 'ok' && cyc.after?.anchorsPaused === 0 && cyc.restore?.armRestored === true && cyc.restore?.resumeRestored === true && (cyc.errors || []).length === 0,
          { during: { state: 'suspended', summary: 'output-suspended', unlockRequired: false, anchorsPaused: 0, routes: 4, noRebuild: true, resumeAttemptsDelta: '>=1' }, after: { state: 'running', routesOk: true, anchorsPaused: 0, restoredStubs: true } },
          { mode: cyc.mode, during: cyc.during, after: cyc.after, recoverOk: cyc.recoverOk, restore: cyc.restore, errors: cyc.errors });
        await env.throwIfFailed();
        return { cycle: cyc };
      }
      const block = await ev(env, Q3, pfSuspendBlock, { mode: 'pending' });
      await env.waitFor(Q3, () => !!window.__qaSuspendHold && window.soundIsleAudioDebug?.outputCtx?.state === 'suspended', { label: 'QA-Q3 output suspended (held)', timeoutMs: 6000 });
      await chk(env, 'WEB-SOAK-ACT-SUSP-001', 'playback',
        'QA-Q3 真实输出 AudioContext.suspend() 并暂阻 resume（test-only stub，hold 状态保留以便测量）：during 阶段输出 suspended、summary/route=output-suspended、unlockRequired=false、HTML 锚点保持 playing（0 paused；AudioContext 挂起≠元素暂停）、4 路由保留、无重建',
        block.held === true && block.suspendError == null && block.during?.state === 'suspended' && block.during?.diagState === 'suspended' && block.during?.summary === 'output-suspended'
          && block.during?.routeReason === 'output-suspended' && block.during?.unlockRequired === false && block.during?.unlockVisible === false && block.during?.anchorsPaused === 0
          && block.during?.activeRoutes === 4 && block.during?.routesCreated === block.before?.routesCreated && block.during?.appSourcesCreated === block.before?.appSourcesCreated
          && block.during?.resumeAttempts >= (block.before?.resumeAttempts ?? 0) + 1 && block.during?.resumeFailures === block.before?.resumeFailures,
        { state: 'suspended', summary: 'output-suspended', routeReason: 'output-suspended', unlockRequired: false, anchorsPaused: 0, routesKept: 4, appSourcesCreatedUnchanged: true, resumeAttemptsDelta: '>=1' },
        { held: block.held, before: block.before, during: block.during, suspendError: block.suspendError });
      if (withRound) {
        const round = await ctx.measure({ phase: 'perturbation-context-suspend', export: false, extra: { action: 'QA-Q3 real outputCtx.suspend() held (resume stubbed pending); measured while suspended' } });
        await checkActionRound(env, round, {});
        const rows = round.clients.map(c => ({ name: c.name, windows: c.signal?.windows, silentWindows: c.signal?.silentWindows, meanRms: c.signal?.meanRms, peak: c.signal?.peak, output: c.playback?.outputState }));
        const q3Row = rows.find(x => x.name === Q3);
        const others = rows.filter(x => x.name !== Q3);
        await chk(env, 'WEB-SOAK-ACT-SUSP-002', 'signal',
          'QA-Q3 suspend 期间真实测量：Q3 输出上下文 suspended、master 窗口（full 20×150ms / mini 6×150ms 缩放） 全静默（meanRms<0.01、silentWindows=windows）；其余 4 客户端保持基线可听（silentWindows=0、meanRms>0.02、peak<1）；路由/RTP 保留',
          q3Row && q3Row.output === 'suspended' && q3Row.windows >= ctx.mw && q3Row.meanRms != null && q3Row.meanRms < 0.01 && q3Row.silentWindows === q3Row.windows && q3Row.peak < 0.02
            && others.every(x => x.windows >= ctx.mw && x.silentWindows === 0 && x.meanRms > 0.02 && x.peak > 0 && x.peak < 1),
          { q3: { output: 'suspended', meanRms: '<0.01', silentWindows: 'all windows', peak: '<0.02' }, others: 'baseline audible' }, { signals: rows });
        await env.throwIfFailed();
        return { round };
      }
      await env.throwIfFailed();
      return {};
    };

    const contextResume = async () => {
      const resumed = await ev(env, Q3, pfResumeAfterSuspend, { waitMs: 8000 });
      await env.waitFor(Q3, () => {
        const d = audioDiagnostics();
        const out = window.soundIsleAudioDebug?.outputCtx?.state;
        return out === 'running' && d.output.state === 'running' && d.routes.length === 4 && d.routes.every(r => r.reason === 'ok' && r.anchorPaused === false);
      }, { label: 'QA-Q3 output recovered running, 4 routes ok', timeoutMs: 12000 });
      try { await waitHalo(env, 'after QA-Q3 AudioContext resume'); } catch (e) { env.log(`WARN halo wait after context resume: ${env.sanitize(e?.message || e).slice(0, 200)}`); }
      await env.sleep(500);
      await chk(env, 'WEB-SOAK-ACT-SUSP-003', 'playback',
        'QA-Q3 经 app recoverOutputAudio 真实恢复：输出上下文 running、summary=ok、4 路由 reason=ok、锚点始终 playing（0 paused）；resume stub 与 armAudioUnlock 已还原；恢复后无页错/无重建',
        resumed.recovered === true && resumed.recoverOk === true && resumed.after?.state === 'running' && resumed.after?.diagState === 'running' && resumed.after?.routeReasons?.length === 1 && resumed.after.routeReasons[0] === 'ok'
          && resumed.after?.anchorsPaused === 0 && resumed.after?.transitions?.every(t => (t.pause || 0) === (t.resume || 0)) && resumed.restore?.armRestored === true && resumed.restore?.resumeRestored === true && (resumed.after?.errors || []).length === 0,
        { recovered: true, output: 'running', summary: 'ok', routeReasons: ['ok'], anchorsPaused: 0, pauseResumePairedPerRoute: true, stubsRestored: true },
        { recovered: resumed.recovered, recoverOk: resumed.recoverOk, after: resumed.after, restore: resumed.restore });
      await env.throwIfFailed();
      const { round } = await runRecovery({ label: 'after QA-Q3 AudioContext resume (recovery to baseline)' });
      ctx.segment('context', 'executed', { rounds: [round.roundId], transitionNote: 'real outputCtx.suspend() freezes output rendering (master RMS=0 during hold) while HTML anchors stay playing; element transitions stay 0/0; recovery round is transition-quiescent and audio returns to baseline' });
      return round;
    };

    // ---- autoplay injection + trusted unlock ----------------------------------
    const autoplayBlock = async ({ withRound }) => {
      const b1 = await ev(env, Q3, pfBlockAutoplaySingle, { peerName: T1, count: 12 });
      await env.waitFor(Q3, () => {
        const d = audioDiagnostics();
        return d.unlockRequired === true && d.unlockVisible === true && document.getElementById('unlock').hidden === false
          && d.routes.length === 4 && d.routes.every(r => r.targetGain === 2)
          && d.routes.some(r => r.peerName === 'QA-T1' && r.reason === 'autoplay-blocked' && r.anchorPaused === true && r.playBlocked === true)
          && d.routes.filter(r => r.reason === 'ok').length === 3;
      }, { label: 'QA-Q3 QA-T1 autoplay-blocked UI/classification', timeoutMs: 8000 });
      await chk(env, 'WEB-SOAK-ACT-AUTO-001', 'playback',
        '测试注入自动播放失败（QA-Q3 的 QA-T1 锚点真实 pause + play() NotAllowedError）：#unlock 可见、toast；QA-Q1 路由 autoplay-blocked/playBlocked、其余 3 路 ok；无路由/Source 重建；标注为测试注入（非真实自动播放策略）',
        b1.injected?.ok === true && b1.injected?.name === 'NotAllowedError' && b1.blocked?.injectedCalls >= 1 && b1.blocked?.paused === true && b1.blocked?.unlockRequired === true && b1.blocked?.unlockVisible === true
          && b1.blocked?.summary === 'autoplay-blocked' && b1.blocked?.route?.reason === 'autoplay-blocked' && b1.blocked?.route?.playBlocked === true && b1.blocked?.route?.playFailures >= 1
          && b1.blocked?.lockedRoutes?.length === 1 && b1.blocked.lockedRoutes[0] === T1 && b1.blocked?.anchorsPaused === 1
          && b1.blocked?.appSourcesCreated === b1.before?.appSourcesCreated && b1.blocked?.routesCreated === b1.before?.routesCreated,
        { injection: 'test-only: real anchor.pause() + play() NotAllowedError via audit helper', blockedClient: Q3, blockedRoute: T1, unlockVisible: true, otherRoutesOk: 3, noRebuild: true },
        { injected: b1.injected, blocked: { paused: b1.blocked?.paused, unlockRequired: b1.blocked?.unlockRequired, unlockVisible: b1.blocked?.unlockVisible, summary: b1.blocked?.summary, route: b1.blocked?.route, lockedRoutes: b1.blocked?.lockedRoutes, anchorsPaused: b1.blocked?.anchorsPaused, injectedCalls: b1.blocked?.injectedCalls, appSourcesCreated: b1.blocked?.appSourcesCreated, routesCreated: b1.blocked?.routesCreated }, before: { appSourcesCreated: b1.before?.appSourcesCreated, routesCreated: b1.before?.routesCreated } });
      if (withRound) {
        const round = await ctx.measure({ phase: 'perturbation-autoplay-block', export: false, extra: { action: 'injected play NotAllowedError on QA-Q3 QA-T1 anchor (test-only)' } });
        await checkActionRound(env, round, {});
        const q3 = round.clients.find(c => c.name === Q3);
        const rows = round.clients.map(c => ({ name: c.name, meanRms: c.signal?.meanRms, silentWindows: c.signal?.silentWindows, peak: c.signal?.peak }));
        await chk(env, 'WEB-SOAK-ACT-AUTO-002', 'signal',
          '自动播放注入期间：QA-Q3 仍可听（仍收到 QA-T2 等 3 路；headless WebAudio 路由本身不因注入静音——如实记录），其余 4 客户端基线可听（silentWindows=0、meanRms>0.02、peak<1）',
          rows.every(x => x.silentWindows === 0 && x.meanRms > 0.02 && x.peak > 0 && x.peak < 1) && q3?.signal?.windows >= ctx.mw,
          { q3: 'still audible via remaining ok routes (recorded truthfully; injection blocks element play, not WebAudio graph)', others: 'baseline audible' }, { signals: rows });
        await env.throwIfFailed();
        return round;
      }
      await env.throwIfFailed();
      return null;
    };

    const autoplayUnlock = async () => {
      const cleared = await ev(env, Q3, pfClearPlayInjection);
      const click = await env.click(Q3, '#unlock');
      await env.waitFor(Q3, () => {
        const d = audioDiagnostics();
        return d.unlockRequired === false && document.getElementById('unlock').hidden === true
          && d.routes.length === 4 && d.routes.every(r => r.reason === 'ok' && r.anchorPaused === false && r.playBlocked === false && r.playError === null)
          && d.output.state === 'running';
      }, { label: 'QA-Q3 unlocked after trusted #unlock click', timeoutMs: 10000 });
      await env.sleep(600);
      try { await waitHalo(env, 'after QA-Q3 autoplay unlock'); } catch (e) { env.log(`WARN halo wait after unlock: ${env.sanitize(e?.message || e).slice(0, 200)}`); }
      const q3 = await ev(env, Q3, pageActionRoutes);
      await chk(env, 'WEB-SOAK-ACT-AUTO-003', 'playback',
        '清除自动播放注入并真实受信任 CDP 点击 #unlock：unlockRequired=false/#unlock 隐藏，4 路由 reason=ok/anchor playing、无 playBlocked；元素恢复播放（累计 playFailures 保留记录）；无路由/Source 重建',
        cleared.clearedPlayBehavior === true && click.clicked === true && q3.activeRoutes === 4 && q3.routes.length === 4 && q3.routes.every(r => r.reason === 'ok' && r.anchorPaused === false && !r.playBlocked) && q3.outputState === 'running',
        { injectionCleared: true, trustedClick: '#unlock', routes: '4 x ok/playing', playFailuresCumulative: 'recorded' }, { cleared, click: { clicked: click.clicked, selector: click.selector }, q3 });
      await env.throwIfFailed();
      const { round } = await runRecovery({ label: 'after autoplay injection cleared + trusted #unlock (recovery to baseline)' });
      ctx.segment('autoplay', 'executed', { rounds: [round.roundId], transitionNote: 'injected pause + unlock resume leave cumulative pause/resume=1/1 and playFailures=1 on QA-Q3→QA-T1; recovery check verifies quiescence + baseline audio' });
      return round;
    };

    // ---- output sink failure / recovery (fake/injected only) -------------------
    const sinkFail = async ({ withRound }) => {
      const picked = await ev(env, T2, pfSinkPickTarget);
      const baseSelect = await ev(env, T2, pfSinkChoose, { which: 'target' });
      await env.waitFor(T2, () => {
        const o = audioDiagnostics().output;
        return o.state === 'running' && o.appliedSink !== '' && o.requestedSink !== '' && o.sinkError === null && audioDiagnostics().routes.every(r => r.reason === 'ok' && r.anchorPaused === false);
      }, { label: 'QA-T2 real setSinkId to Chrome Fake Audio Output', timeoutMs: 10000 });
      const beforeReject = await ev(env, T2, pfSinkState);
      await ev(env, T2, pfSinkClearToast);
      const reject = await ev(env, T2, pfSinkReject);
      await env.waitFor(T2, () => {
        const d = audioDiagnostics();
        const e = d.output.sinkError;
        return e && e.reason === 'select' && e.name === 'NotFoundError' && document.getElementById('outDevice').value === ''
          && d.output.appliedSink === '' && d.output.requestedSink === '' && d.output.state === 'running'
          && d.routes.length === 4 && d.routes.every(r => r.anchorPaused === false)
          && d.routes.every(r => r.reason === 'device-failed');
      }, { label: 'QA-T2 injected setSinkId NotFoundError -> fallback default (device-failed, still playing)', timeoutMs: 10000 });
      await env.sleep(450);
      const st = await ev(env, T2, pfSinkState);
      await chk(env, 'WEB-SOAK-ACT-SINK-001', 'playback',
        '输出设备失效（test-only：Chrome Fake Audio Output + 注入 setSinkId NotFoundError）：回退默认输出、sinkError=NotFoundError/reason=select、select 回默认、路由分类 device-failed 但仍 playing、无路由/Source 重建；明确非物理设备',
        picked.ok === true && picked.pickedFakeAudioOutput === true && picked.isHeadlessFakeOutput === true && picked.sinkSupported === true && baseSelect.reached === true
          && reject.reached === true
          && st.output?.sinkError?.name === 'NotFoundError' && st.output?.sinkError?.reason === 'select' && st.output?.sinkError?.fallbackAttempted === true
          && st.output?.appliedIsDefault === true && st.output?.requestedIsDefault === true && st.outValueIsDefault === true && st.speakerValueIsDefault === true && st.targetStillListed === true
          && st.output?.state === 'running' && st.routes.length === 4 && st.routes.every(r => r.reason === 'device-failed' && r.targetGain === 2 && r.anchorPaused === false)
          && st.counters.sourcesCreated === beforeReject.counters.sourcesCreated && st.counters.routesCreated === beforeReject.counters.routesCreated,
        { device: 'Chrome Fake Audio Output 1 (non-physical)', fault: 'injected setSinkId NotFoundError', fallback: 'default', sinkError: { name: 'NotFoundError', reason: 'select' }, routes: '4 x device-failed, playing', noRebuild: true },
        { picked, baseSelect, reject, state: { output: st.output, routes: st.routes.map(r => ({ peer: r.peerName, reason: r.reason, gain: r.gainNodeValue, paused: r.anchorPaused })), counters: st.counters, sinkEvents: st.output?.sinkEvents }, beforeReject: { sourcesCreated: beforeReject.counters.sourcesCreated, routesCreated: beforeReject.counters.routesCreated } });
      if (withRound) {
        const round = await ctx.measure({ phase: 'perturbation-sink-reject', export: false, extra: { action: 'QA-T2 injected setSinkId NotFoundError → default fallback; routes device-failed, still playing' } });
        await checkActionRound(env, round, {});
        const rows = round.clients.map(c => ({ name: c.name, meanRms: c.signal?.meanRms, silentWindows: c.signal?.silentWindows, peak: c.signal?.peak }));
        await chk(env, 'WEB-SOAK-ACT-SINK-002', 'signal',
          'sink 失败回退默认输出期间：QA-T2 仍可听（回退默认输出有真实 RMS：silentWindows=0、meanRms>0.02、peak<1）；其余 4 客户端不受影响保持基线',
          rows.every(x => x.silentWindows === 0 && x.meanRms > 0.02 && x.peak > 0 && x.peak < 1),
          { allClients: 'audible on fallback/default output during fault', t2: 'silentWindows=0, meanRms>0.02, peak<1' }, { signals: rows });
        await env.throwIfFailed();
        return round;
      }
      await env.throwIfFailed();
      return null;
    };

    const sinkRecover = async () => {
      const recover = await ev(env, T2, pfSinkRestoreAndReselect);
      await env.waitFor(T2, () => {
        const d = audioDiagnostics();
        return d.output.state === 'running' && d.output.sinkError === null && d.output.appliedSink !== '' && d.output.requestedSink !== ''
          && d.routes.length === 4 && d.routes.every(r => r.reason === 'ok' && r.anchorPaused === false);
      }, { label: 'QA-T2 sink recovered after device list restored + re-select', timeoutMs: 12000 });
      await env.sleep(350);
      const stReselected = await ev(env, T2, pfSinkState);
      const reset = await ev(env, T2, pfSinkReset);
      await env.sleep(450);
      await env.waitFor(T2, () => {
        const d = audioDiagnostics();
        return d.output.state === 'running' && d.output.sinkError === null && d.output.appliedSink === '' && d.output.requestedSink === ''
          && d.routes.length === 4 && d.routes.every(r => r.reason === 'ok' && r.anchorPaused === false);
      }, { label: 'QA-T2 sink reset to default output, all routes ok', timeoutMs: 10000 });
      const st = await ev(env, T2, pfSinkState);
      await chk(env, 'WEB-SOAK-ACT-SINK-003', 'playback',
        'sink 恢复：enumerateDevices 还原 + 真实 devicechange 后重新选择 Fake Audio Output 成功（applied/requested/ctx=target、无 sinkError、routes ok）；随后恢复默认输出并清除全部注入（applied/requested/select=默认、sinkError=null、summary ok）；非物理设备',
        recover.restoredReached === true && recover.reselectReached === true && stReselected.targetStillListed === true && stReselected.output?.appliedIsTarget === true && stReselected.output?.requestedIsTarget === true && stReselected.output?.ctxSinkIsTarget === true && stReselected.output?.sinkError === null && stReselected.summary === 'ok'
          && reset.outValueIsDefault === true && reset.appliedIsDefault === true && reset.requestedIsDefault === true && reset.sinkErrorName === null
          && st.output?.sinkError === null && st.output?.state === 'running' && st.summary === 'ok' && st.targetStillListed === true && st.routes.length === 4 && st.routes.every(r => r.reason === 'ok' && r.anchorPaused === false),
        { restored: true, reselect: 'Fake Audio Output target', then: 'reset to default; injections cleared; sinkError=null; 4 routes ok' },
        { recover, state: { targetStillListed: stReselected.targetStillListed, output: stReselected.output, summary: stReselected.summary, routes: stReselected.routes.map(r => ({ peer: r.peerName, reason: r.reason })) }, reset, final: { targetStillListed: st.targetStillListed, output: st.output, summary: st.summary, toast: st.toast, deviceChanges: st.deviceChanges } });
      await env.throwIfFailed();
      ctx.deviceChangesMode = 'positive';
      const { round } = await runRecovery({ label: 'after sink failure recovered + reset to default output (recovery to baseline)' });
      ctx.segment('sink', 'executed', { rounds: [round.roundId], fake: 'Chrome Fake Audio Output + injected setSinkId rejection/devicechange (non-physical); deviceChanges cumulative >0 recorded' });
      return round;
    };

    // ---- screen share start/stop (fake display + synthetic audio) -------------
    const shareStart = async ({ withRound }) => {
      await ev(env, T1, pfInstallFakeDisplay);
      const ui = await ev(env, T1, pfPrepareShareUi);
      const start = await ev(env, T1, pfStartFakeShare);
      await env.waitForAll(() => {
        const p = [...peers.values()].find(x => x.name === 'QA-T1');
        const btn = [...document.querySelectorAll('#streams button')].find(b => (b.textContent || '').includes('QA-T1'));
        return !!p && p.screen === true && p.sound === true && !!btn;
      }, { clients: [T2, Q3, Q4, Q5], label: 'remote clients see QA-T1 screen+sound + real watch button', timeoutMs: 15000 });
      const watch = await ev(env, Q3, pfWatchShare, { sharerName: T1 });
      await env.waitFor(T1, () => {
        const d = audioDiagnostics();
        return !!tracks.screen && !!tracks.sound && tracks.screen.waiting === false && senders.screen?.track?.id === tracks.screen.id && senders.sound?.track?.id === tracks.sound.id && d.output.state === 'running' && d.routes.length === 4;
      }, { label: 'QA-T1 share publication woken by viewer: senders attached, output running', timeoutMs: 15000 });
      await env.waitFor(Q3, () => {
        const p = [...peers.values()].find(x => x.name === 'QA-T1');
        return !!p && !!p.tracks?.screen && p.tracks.screen.readyState === 'live' && p.share?.video && p.share.video.videoWidth > 0 && !!p.tracks?.sound && p.tracks.sound.readyState === 'live' && p.audioRoutes?.sound?.element && !p.audioRoutes.sound.element.paused && !!document.querySelector('#shares input.shareVolume');
      }, { label: 'QA-Q3 watching: screen video decoding + shared sound route playing', timeoutMs: 15000 });
      await env.sleep(700);
      await chk(env, 'WEB-SOAK-ACT-SHARE-001', 'share',
        'QA-Q1 经真实 #screen 路径启动屏幕共享（测试替身：canvas.captureStream 视频 + 合成 550Hz/0.10 音频）：screen/sound live + sender 匹配、viewer QA-Q3 真实“观看”后收到 video/sound 并挂载独立 sound 路由（kind=sound，gain=1）；4 条语音路由不变；明确非真实屏幕/系统声音',
        // NOTE: at pfStartFakeShare return the screen sender is still "waiting" for a
        // viewer (senderScreenMatchesOwn=false); the subsequent T1 wait proves senders
        // attach once QA-Q3 clicks watch. Do not require sender attachment here.
        start.reached === true && start.fixture?.synthetic === true && start.fixture.framesDrawn > 0 && start.self?.tracksAreFixture === true && start.self?.screenReadyState === 'live' && start.self?.soundReadyState === 'live' && start.self?.screenWaiting === true && start.self?.liveTracks?.screen === true && start.self?.liveTracks?.sound === true && start.self?.liveTracks?.mic === true && start.self?.screenButtonText === '停止共享'
          && watch.reached === true && watch.buttonFound === true && watch.watchingSharer === true && watch.tracks?.screenReadyState === 'live' && watch.tracks?.soundReadyState === 'live'
          && watch.soundRoute?.kind === 'sound' && watch.soundRoute?.reason === 'ok' && watch.soundRoute?.anchorPaused === false && watch.soundRoute?.gainNodeValue != null && Math.abs(watch.soundRoute.gainNodeValue - 1) < 0.1,
        { standIn: 'fake getDisplayMedia: canvas video + oscillator/MediaStreamDestination audio (NOT real screen/system sound)', sharer: T1, viewer: Q3, soundRoute: { kind: 'sound', gain: 1, reason: 'ok' }, voiceRoutesKept: 4 },
        { ui, start: { reached: start.reached, fixture: start.fixture, self: start.self, diag: start.diag }, watch: { reached: watch.reached, tracks: watch.tracks, soundRoute: watch.soundRoute, videoFrames: watch.videoFrames, diag: watch.diag, sourceCounts: watch.sourceCounts } });
      if (withRound) {
        const round = await ctx.measure({ phase: 'perturbation-share-start', export: false, expectedRoutes: { T1: 4, T2: 4, Q3: 5, Q4: 4, Q5: 4 }, extra: { action: 'QA-T1 real #screen with fake display/synthetic audio; QA-Q3 real watch → 5 routes on Q3 (4 mic + 1 sound)' } });
        await checkActionRound(env, round, { extraRoutes: { Q3: 1 } });
        const q3 = round.clients.find(c => c.name === Q3);
        const others = round.clients.filter(c => c.name !== Q3);
        const rows = round.clients.map(c => ({ name: c.name, meanRms: c.signal?.meanRms, silentWindows: c.signal?.silentWindows, peak: c.signal?.peak, activeRoutes: c.graph?.activeRoutes, routeSources: c.graph?.routeSources, liveTracks: c.graph?.liveTracks }));
        await chk(env, 'WEB-SOAK-ACT-SHARE-002', 'share',
          '共享期间：QA-Q3 5 条活跃音频路由（4 mic + 1 sound，routeSources=5）且 master 仍可听（silentWindows=0、meanRms>0.02、peak<1）；其余 4 客户端保持 4 mic 路由/基线可听；语音链路不回归',
          q3?.graph?.activeRoutes === 5 && q3?.graph?.routeSources === 5 && q3?.signal?.silentWindows === 0 && q3?.signal?.meanRms > 0.02 && q3?.signal?.peak < 1
            && others.every(c => c.graph?.activeRoutes === 4 && c.graph?.routeSources === 4 && c.signal?.silentWindows === 0 && c.signal?.meanRms > 0.02 && c.signal?.peak < 1 && (c.name === T1 || (c.graph?.liveTracks?.screen === false && c.graph?.liveTracks?.sound === false))),
          { q3: { activeRoutes: 5, routeSources: 5, audio: 'audible' }, others: { activeRoutes: 4, routeSources: 4, audio: 'baseline audible', liveTracks: 'sharer QA-T1: mic+screen+sound; QA-T2/Q4/Q5: mic only' } },
          { rows, q3Routes: q3?.signal?.routeSignals?.map(s => ({ peer: s.peerName, kind: s.kind, speaking: s.speaking, rms: s.rms })) });
        await env.throwIfFailed();
        return round;
      }
      await env.throwIfFailed();
      return null;
    };

    const shareStop = async () => {
      const stop = await ev(env, T1, pfStopShare, { sharerName: T1 });
      await env.waitFor(T1, () => !tracks.screen && !tracks.sound && senders.screen && !senders.screen.track && senders.sound && !senders.sound.track && audioDiagnostics().summary.reason === 'ok', { label: 'QA-T1 share stopped: screen/sound senders detached, summary ok', timeoutMs: 14000 });
      // Same wait semantics as proven Phase 2 WEB-E2E-06 stop: after stop the
      // #shares container is hidden and stream buttons are gone; a detached
      // share-volume input may remain in the hidden container (do not require
      // its removal). All clients: own screen/sound tracks gone, senders empty,
      // 4 ok mic routes, output running; observers see screen/sound false & no
      // sound route.
      await env.waitForAll(() => {
        const p = [...peers.values()].find(x => x.name === 'QA-T1');
        const d = audioDiagnostics();
        return (!p || (p.screen === false && !p.tracks?.screen && !p.tracks?.sound && !p.audioRoutes?.sound))
          && !tracks.screen && !tracks.sound && (!senders.screen || !senders.screen.track) && (!senders.sound || !senders.sound.track)
          && document.querySelectorAll('#streams button').length === 0 && document.getElementById('shares').hidden === true
          && d.output.state === 'running' && d.routes.length === 4 && d.routes.every(r => r.kind === 'mic' && r.reason === 'ok');
      }, { clients: ALL, label: 'all clients back to 4 mic routes / no share UI after stop', timeoutMs: 14000 });
      const uninstall = await ev(env, T1, pfUninstallFakeDisplay);
      try { await waitHalo(env, 'after share stop'); } catch (e) { env.log(`WARN halo wait after share stop: ${env.sanitize(e?.message || e).slice(0, 200)}`); }
      await env.sleep(600);
      const t1 = await ev(env, T1, pageActionRoutes);
      const q3 = await ev(env, Q3, pageActionRoutes);
      await chk(env, 'WEB-SOAK-ACT-SHARE-003', 'share',
        '真实 #screen 停止共享：QA-T1 screen/sound 活轨与 sender 释放、分享声音 outbound 冻结（两样本 500ms 差=0 或行消失）；全员回到 4 mic 路由、sound 路由移除、分享 UI 消失；viewer 无残留；替身已卸载',
        stop.reached === true && stop.after?.liveTracks?.screen === false && stop.after?.liveTracks?.sound === false && stop.after?.liveTracks?.mic === true
          && stop.after?.senderScreenHasTrack === false && stop.after?.senderSoundHasTrack === false && stop.soundOutbound?.stopped === true
          && t1.activeRoutes === 4 && t1.liveTracks.screen === false && t1.liveTracks.sound === false && t1.dormant.screen === true && t1.dormant.sound === true
          && q3.activeRoutes === 4 && q3.routes.length === 4 && q3.routes.every(r => r.kind === 'mic' && r.reason === 'ok') && q3.liveTracks.screen === false
          && uninstall.installed === true,
        { stop: { reached: true, screenTrackReleased: true, soundSenderFrozen: true }, allClients: { activeRoutes: 4, routeKinds: ['mic'], noShareUi: true }, fakeDisplayUninstalled: true },
        { stop: { reached: stop.reached, after: stop.after, soundOutbound: stop.soundOutbound }, uninstall, t1: { activeRoutes: t1.activeRoutes, liveTracks: t1.liveTracks, dormant: t1.dormant }, q3: { activeRoutes: q3.activeRoutes, routes: q3.routes.map(r => ({ kind: r.kind, reason: r.reason })) } });
      await env.throwIfFailed();
      const { round } = await runRecovery({ label: 'after screen share stopped (recovery to baseline, counter rebaseline after Q3 sound-route churn)', allowCounterRebaseline: true });
      ctx.segment('share', 'executed', { rounds: [round.roundId], fake: 'fake getDisplayMedia (canvas video + synthetic 550Hz audio); QA-Q3 real watch; counter rebaseline: Q3 +1 route created/released' });
      return round;
    };

    // ---- controlled UDP impairment (relay module) -------------------------------
    const udpImpair = async ({ withRound, durationMs, slot = false }) => {
      const relay = env.relay;
      const canImpair = !!(relay && typeof relay.setImpairment === 'function' && typeof relay.clearImpairment === 'function' && typeof relay.counters === 'function');
      if (!canImpair) {
        env.log('UDP segment: env.relay impairment API unavailable -> recording segment unverified/blocked (NOT executed)');
        const skip = env.recordSkipCheck({
          id: 'WEB-SOAK-UDP-001', category: 'impairment', name: '受控 UDP 损伤段（QA-Q3 下行 delay-jitter-reorder ~20s）：测试专用 loopback relay 注入 → relay 计数 delayed/reordered>0、非目标链路无注入、目标 RTP jitter/JB 变化、解除后恢复基线',
          expected: { relayEnabled: true, target: 'QA-Q3 downlink', profile: 'delay-jitter-reorder' },
          actual: { relayEnabled: false, reason: 'env.relay impairment API unavailable at UDP slot (relay module/hook not ready or scenario not relay-enabled)' },
          detail: 'UDP impairment segment NOT executed; recorded as unverified/blocked; do not count as pass.', evidence: ['environment/relay'], severity: 'major', roundId: null,
        });
        if (plan.udpPolicy === 'block') { try { skip.required = true; } catch {} }
        else { env.result.unverified.push({ id: 'controlled-udp-impairment', area: '受控 UDP 损伤段（WEB-E2E-08/09/10 relay）', reason: 'env.relay impairment API unavailable at the UDP slot; the segment was not executed and is not counted as pass.', impact: 'Only the 9 non-UDP perturbation segments are verified in this run; controlled UDP impairment remains unverified/blocked.' }); }
        ctx.segment('udp', 'blocked', { reason: 'relay unavailable' });
        if (withRound) {
          const round = await ctx.measure({ phase: 'perturbation-udp-blocked', export: false, extra: { label: 'UDP segment NOT executed (relay unavailable); structure/audio measured only — NOT counted as UDP coverage', udpBlocked: true } });
          await checkActionRound(env, round, {});
          const rows = round.clients.map(c => ({ name: c.name, windows: c.signal?.windows, silentWindows: c.signal?.silentWindows, meanRms: c.signal?.meanRms, peak: c.signal?.peak }));
          await chk(env, 'WEB-SOAK-ACT-UDP-BLOCKED-001', 'signal', 'UDP 段未执行（relay 不可用）：该轮仅记录普通稳态结构/音频，不当作 UDP 损伤覆盖（WEB-SOAK-UDP-001 标记 unverified/blocked）', rows.every(x => x.windows >= ctx.mw && x.silentWindows === 0 && x.meanRms > 0.02 && x.peak > 0 && x.peak < 1), { master: `windows>=${ctx.mw}, silentWindows=0, meanRms>0.02, peak<1` }, { signals: rows });
          await env.throwIfFailed();
          return { blocked: true, round };
        }
        await env.throwIfFailed();
        return { blocked: true, round: null };
      }
      const profile = { profile: 'delay-jitter-reorder', seed: 20270101 };
      const t0Udp = Date.now();
      const pre0 = await rtpSampler.detailSnapshot('udp-pre0');
      await env.sleep(plan.udpPreGapMs);
      const pre1 = await rtpSampler.detailSnapshot('udp-pre1');
      const countersBefore = relay.counters();
      const statusBefore = relay.status();
      const imp = relay.setImpairment({ target: Q3, direction: 'downlink', ...profile });
      env.log(`UDP impairment ON: target=QA-Q3 downlink profile=delay-jitter-reorder seed=20270101 duration≈${durationMs}ms`);
      // Impairment stays active through the during-round measurement; combined
      // active time ≈ udpDuringWaitMs + round duration (full ≈ 6 s + ~20 s; mini
      // ≈ 3 s + ~10 s). Relay is cleared immediately after the during-round.
      await env.sleep(plan.udpDuringWaitMs);
      const during = await rtpSampler.detailSnapshot('udp-during');
      let roundDuring = null;
      if (withRound) {
        roundDuring = await ctx.measure({ phase: 'perturbation-udp-impair', export: false, extra: { action: `QA-Q3 downlink delay-jitter-reorder (~${durationMs}ms); relay counters + RTP sampled during injection` } });
        await checkActionRound(env, roundDuring, {});
        const rows = roundDuring.clients.map(c => ({ name: c.name, meanRms: c.signal?.meanRms, silentWindows: c.signal?.silentWindows, windows: c.signal?.windows, peak: c.signal?.peak }));
        await chk(env, 'WEB-SOAK-ACT-UDP-003', 'signal',
          'UDP 损伤注入期间：QA-Q3 仍可听（master 窗口（full 20×150ms / mini 6×150ms 缩放）、meanRms>0.02、peak<1；静默窗如实记录，损伤期间不要求为 0）；其余 4 客户端基线可听（silentWindows=0、meanRms>0.02、peak<1）；结构/上下文无页错',
          rows.every(x => x.windows >= ctx.mw && x.meanRms > 0.02 && x.peak > 0 && x.peak < 1) && rows.filter(x => x.name !== Q3).every(x => x.silentWindows === 0),
          { q3During: 'meanRms>0.02, silentWindows recorded (not required 0 during injection)', others: 'baseline audible, silentWindows=0' }, { signals: rows });
        await env.throwIfFailed();
      }
      const duringCounters = relay.counters();
      const clearRes = relay.clearImpairment();
      const cleared = relay.counters();
      env.log('UDP impairment cleared; flushing; waiting 6s before recovery round');
      await env.sleep(plan.udpRecoveryWaitMs);
      const afterClear = await rtpSampler.detailSnapshot('udp-after');
      const afterCounters = relay.counters();
      const diff = diffSnapshotCounters(countersBefore, duringCounters);
      const diffAfterClear = diffSnapshotCounters(cleared, afterCounters);
      const targetLink = `${'Q3'}:down`; // relay link id = <client.id>:<side>
      const targetDelta = diff.links?.[targetLink]?.downlink || diff.links?.['Q3:down']?.downlink || null;
      const nonTarget = Object.entries(diff.links || {}).filter(([id]) => id !== targetLink && id !== 'Q3:down');
      const nonTargetInjected = nonTarget.map(([id, d]) => ({ id, downlink: d.downlink, uplink: d.uplink })).filter(x => ((x.downlink.delayed || 0) + (x.downlink.dropped || 0) + (x.downlink.reordered || 0) + (x.uplink.delayed || 0) + (x.uplink.dropped || 0) + (x.uplink.reordered || 0)) > 0);
      // RTP per-stream deltas for target Q3
      const streamDelta = (from, to) => {
        const a = from.clients?.['Q3']?.rows || [];
        const b = to.clients?.['Q3']?.rows || [];
        return b.map(r => {
          const p = a.find(x => x.ssrc != null && String(x.ssrc) === String(r.ssrc)) || a.find(x => x.peerName === r.peerName && x.kind === r.kind);
          let jbAvgMs = null, packets = null, lost = null, concealed = null, silent = null, events = null;
          if (p) {
            packets = r.packetsReceived - p.packetsReceived; lost = r.packetsLost - p.packetsLost;
            concealed = r.concealedSamples - p.concealedSamples; silent = r.silentConcealedSamples - p.silentConcealedSamples; events = r.concealmentEvents - p.concealmentEvents;
            if (r.jbEmitted > p.jbEmitted && r.jbCumulativeSec != null && p.jbCumulativeSec != null) jbAvgMs = r4((r.jbCumulativeSec - p.jbCumulativeSec) / (r.jbEmitted - p.jbEmitted) * 1000);
          }
          return { peerName: r.peerName, kind: r.kind, ssrc: r.ssrc, jitterMs: r.jitterMs, jbAvgMs, window: { packets, lost, concealed, silent, events } };
        });
      };
      const q3Pre = streamDelta(pre0, pre1);
      const q3During = streamDelta(pre1, during);
      const q3After = streamDelta(during, afterClear);
      // Nested-path sum (e.g. 'window.packets'); a flat r[path] lookup returned
      // undefined for 'window.*' and silently produced 0 (caught in mini run6).
      const sum = (rows, path) => rows.reduce((n, r) => {
        const v = path.split('.').reduce((o, k) => (o == null ? undefined : o[k]), r);
        return n + (typeof v === 'number' ? v : 0);
      }, 0);
      const preJb = q3Pre.map(x => x.jbAvgMs).filter(v => typeof v === 'number');
      const duringJb = q3During.map(x => x.jbAvgMs).filter(v => typeof v === 'number');
      const preJbMean = preJb.length ? preJb.reduce((a, b) => a + b, 0) / preJb.length : null;
      const duringJbMean = duringJb.length ? duringJb.reduce((a, b) => a + b, 0) / duringJb.length : null;
      const maxJitter = rows => (rows.length ? Math.max(...rows.map(r => r.jitterMs || 0)) : null);
      const preJitterMax = maxJitter(q3Pre), duringJitterMax = maxJitter(q3During), afterJitterMax = maxJitter(q3After);
      const q3DuringLost = sum(q3During, 'window.lost');
      const q3DuringConcealed = sum(q3During, 'window.concealed');
      const q3DuringSilent = sum(q3During, 'window.silent');
      const q3DuringEvents = sum(q3During, 'window.events');
      const q3DuringPackets = sum(q3During, 'window.packets');
      // non-target RTP lost during impairment window (all other clients)
      const otherLoss = {};
      for (const cid of ['T1', 'T2', 'Q4', 'Q5']) {
        const a = pre1.clients?.[cid]?.rows || [], b = during.clients?.[cid]?.rows || [];
        let lost = 0, rx = 0;
        for (const r of b) { const p = a.find(x => x.ssrc != null && String(x.ssrc) === String(r.ssrc)) || a.find(x => x.peerName === r.peerName && x.kind === r.kind); if (p) { lost += r.packetsLost - p.packetsLost; rx += r.packetsReceived - p.packetsReceived; } }
        otherLoss[cid] = { lost, rx };
      }
      const injectionOk = !!imp?.active && targetDelta && (targetDelta.delayed || 0) > 0 && (targetDelta.reordered || 0) > 0 && (targetDelta.forwarded || 0) > 0;
      await chk(env, 'WEB-SOAK-ACT-UDP-001', 'impairment',
        '受控 UDP 损伤注入证据（测试专用 relay，仅 QA-Q3 下行 delay-jitter-reorder 100ms/0–60ms/1.5%）：目标链路 delayed>0、reordered>0、forwarded>0；非目标链路注入计数全 0；清除后新窗口 delayed/dropped/reordered=0（注入已停止）',
        injectionOk && nonTargetInjected.length === 0 && (diffAfterClear.links?.[targetLink]?.downlink?.delayed || 0) === 0 && (diffAfterClear.links?.[targetLink]?.downlink?.dropped || 0) === 0 && (diffAfterClear.links?.[targetLink]?.downlink?.reordered || 0) === 0,
        { target: { link: targetLink, direction: 'downlink', must: 'delayed>0, reordered>0, forwarded>0' }, nonTargetInjected: 0, afterClear: { delayed: 0, dropped: 0, reordered: 0 } },
        { impairment: { profile: imp?.profile, params: imp?.params, targets: imp?.targets, active: imp?.active }, targetDelta, nonTargetInjected, cleared: { wasActive: clearRes?.wasActive, diffAfterClear: diffAfterClear.links?.[targetLink]?.downlink || null }, clearRes: { cleared: clearRes?.cleared, wasActive: clearRes?.wasActive } });
      await env.throwIfFailed();
      const jbSignal = preJbMean != null && duringJbMean != null && duringJbMean > preJbMean * 1.3 + 2;
      // Inter-arrival jitter is the other direct RTP-visible effect of the
      // external delay+jitter; accept either JB-average increase, jitter increase,
      // or concealment/loss increments as the end-to-end signal (relay counters
      // separately prove the injection).
      const jitterSignal = preJitterMax != null && duringJitterMax != null && duringJitterMax > preJitterMax * 1.5 + 2;
      const rtpSignal = jbSignal || jitterSignal || q3DuringConcealed > 0 || q3DuringEvents > 0 || q3DuringLost > 0;
      await chk(env, 'WEB-SOAK-ACT-UDP-002', 'rtp',
        '损伤效果的端到端 RTP 证据：目标 QA-Q3 注入窗口相对注入前基线出现 jitterBufferDelayAvgMs 明显上升（>1.3×+2ms）、或 jitterMs 上升（>1.5×+2ms）、或 concealment/loss 增量；注入期间目标入站包持续增长（无断流）；非目标 4 客户端损伤窗口 packetsLost 增量=0 且正常收包',
        rtpSignal && q3DuringPackets > 0 && Object.values(otherLoss).every(x => x.lost === 0 && x.rx > 0),
        { targetRtp: 'jbAvg during > 1.3×pre + 2ms OR concealed/events/lost increment > 0; packets keep growing', nonTarget: { packetsLost: 0, rxGrowing: true } },
        { preJbMean: r4(preJbMean), duringJbMean: r4(duringJbMean), preJitterMax: r4(preJitterMax), duringJitterMax: r4(duringJitterMax), afterJitterMax: r4(afterJitterMax), jbSignal, jitterSignal, q3Pre, q3During, q3After, q3DuringTotals: { packets: q3DuringPackets, lost: q3DuringLost, concealed: q3DuringConcealed, silent: q3DuringSilent, events: q3DuringEvents }, otherLoss, relayTargetDelta: targetDelta, rtpSamplerNote: 'pre0→pre1 = baseline gap; pre1→during = impairment window (includes during-round); during→after = clear + recovery wait' });
      await env.throwIfFailed();
      const relaySummary = {
        enabled: true, profile: imp?.profile, params: imp?.params, targets: imp?.targets || null, seed: profile.seed,
        targetLink, targetDelta, nonTargetInjectedCount: nonTargetInjected.length,
        afterClearTargetDelta: diffAfterClear.links?.[targetLink]?.downlink || null,
        // Candidate-rewrite statistics are recorded in full by the harness
        // (environment.relay) and in phase3-relay's own scenarios; here only a
        // presence flag is needed so this result stays compact/privacy-safe.
        candidateRewriteStatsAvailable: !!duringCounters?.candidateRewrite,
        relayErrors: relay.errors?.length ?? 0,
        statusBefore: statusBefore ? { enabled: statusBefore.enabled, links: Object.values(statusBefore.links || {}).map(l => ({ id: l.id, port: l.port, activeRules: l.activeRules, forwarded: l.forwarded, dropped: l.dropped })) } : null,
      };
      udpResult = {
        executed: true, atMs: elapsed(), durationMs: Date.now() - t0Udp,
        injectionOk, rtpSignal, jbSignal, jitterSignal, preJbMean: r4(preJbMean), duringJbMean: r4(duringJbMean), preJitterMax: r4(preJitterMax), duringJitterMax: r4(duringJitterMax), afterJitterMax: r4(afterJitterMax), q3DuringLost, q3DuringConcealed, q3DuringSilent, q3DuringEvents, q3DuringPackets,
        otherLoss, nonTargetInjected, q3Pre, q3During, q3After, relay: relaySummary,
        recoveryWaitMs: plan.udpRecoveryWaitMs,
      };
      ctx.segment('udp', 'executed', { rounds: roundDuring ? [roundDuring.roundId] : [], fake: 'test-only local UDP relay impairment (loopback); target QA-Q3 downlink', injectionOk, rtpSignal });
      await env.throwIfFailed();
      return { blocked: false, round: roundDuring, udpResult };
    };

    const udpRecovery = async () => {
      // Part of the perturbation stage (20th perturbation round, R51).
      const { round } = await runRecovery({ label: 'after UDP impairment cleared + flush + settle (perturbation recovery to baseline)', phase: 'perturbation-recovery-udp' });
      if (udpResult) udpResult.recoveryRound = round.roundId;
      return round;
    };

    // =====================================================================
    // STAGE 1 — steady baseline
    // =====================================================================
    const baselineRounds = [];
    const runBaseline = async () => {
      if (isFull) {
        const fullAt = new Set([0, 4, 9, 14, 19, 24, 29]);
        for (let i = 0; i < 30; i++) {
          await ctx.at(i * 30000);
          const round = await ctx.measure({ roundId: ctx.nextRoundId(), phase: 'baseline', export: i === 0, extra: { label: `steady baseline round ${i + 1}/30 (30s cadence)`, cadenceMs: 30000 } });
          if (i === 0) { timeline.t0ExportRound = round.roundId; }
          if (fullAt.has(i)) await checkBaselineRound(env, round, { present: env.clientIds, left: [], thresholds: ctx.thresholds });
          else await checkSteadyRound(env, round, { prevRound: baselineRounds[i - 1] || null, thresholds: ctx.thresholds });
          await env.throwIfFailed();
          baselineRounds.push(round);
          if (i === 9) await heapCheck('gc-05m', round);
          if (i === 19) await heapCheck('gc-10m', round);
          if (i === 29) await heapCheck('gc-15m', round);
        }
        await ctx.at(900000);
        const r15 = await ctx.measure({ roundId: ctx.nextRoundId(), phase: 'baseline-export-t15', export: true, extra: { label: 'T+15 export round: all 5 clients real #audioDiagExport', scheduledExport: 'T+15' } });
        timeline.t15ExportRound = r15.roundId;
        await checkBaselineRound(env, r15, { present: env.clientIds, left: [], thresholds: ctx.thresholds });
        await env.throwIfFailed();
        baselineRounds.push(r15);
        timeline.stages.push({ name: 'baseline', fromMs: 0, toMs: elapsed(), rounds: baselineRounds.map(r => r.roundId), targetMs: 900000 });
      } else {
        const r1 = await ctx.measure({ roundId: ctx.nextRoundId(), phase: 'baseline', export: true, extra: { label: 'mini T0 baseline round 1/2', scheduledExport: 'T0' } });
        timeline.t0ExportRound = r1.roundId;
        await checkBaselineRound(env, r1, { present: env.clientIds, left: [], thresholds: ctx.thresholds });
        await env.throwIfFailed();
        baselineRounds.push(r1);
        // Mini: second baseline round runs immediately after R01 (scaled time, no 30 s grid).
        const r2 = await ctx.measure({ roundId: ctx.nextRoundId(), phase: 'baseline', export: true, extra: { label: 'mini baseline round 2/2 (baseline-end export)', scheduledExport: 'T+15-mini(baseline-end)' } });
        timeline.t15ExportRound = r2.roundId;
        await checkBaselineRound(env, r2, { present: env.clientIds, left: [], thresholds: ctx.thresholds });
        await env.throwIfFailed();
        baselineRounds.push(r2);
        await heapCheck('gc-baseline', r2);
        timeline.stages.push({ name: 'baseline', fromMs: 0, toMs: elapsed(), rounds: baselineRounds.map(r => r.roundId), targetMs: null });
      }
    };

    // =====================================================================
    // STAGE 2 — fixed perturbation sequence
    // =====================================================================
    let udpBlocked = false;
    const runPerturbation = async () => {
      if (isFull) {
        // 10 segments; each segment's action round and recovery round are 30 s
        // apart (same 30 s round grid as baseline). Budgets pad each segment to
        // its slot so the perturbation stage spans ~T+15:30..T+25:00.
        const budgets = plan.perturbSlotBudgetsMs;
        const starts = [];
        { let acc = plan.perturbationStartMs; for (const b of budgets) { starts.push(acc); acc += b; } }
        const segs = [
          { key: 'join', fn: async () => { await joinLeave({ withRound: true, slot: true }); await joinRejoin(); } },
          { key: 'mic', fn: async () => { await micOff({ withRound: true }); await micOn(); } },
          { key: 'deaf', fn: async () => { await deafOn({ withRound: true }); await deafOff(); } },
          { key: 'volume', fn: async () => { await volume100({ withRound: true }); await volume200(); } },
          { key: 'micswitch', fn: async () => { const r = await micSwitchOn({ withRound: true }); ctx._micSelBefore = r.selBefore; const round = await micSwitchRestore(ctx._micSelBefore); await heapCheck('gc-20m', round); } },
          { key: 'context', fn: async () => { await contextSuspend({ withRound: true }); await contextResume(); } },
          { key: 'autoplay', fn: async () => { await autoplayBlock({ withRound: true }); await autoplayUnlock(); } },
          { key: 'sink', fn: async () => { await sinkFail({ withRound: true }); await sinkRecover(); } },
          { key: 'share', fn: async () => { await shareStart({ withRound: true }); await shareStop(); } },
          { key: 'udp', fn: async () => { const u = await udpImpair({ withRound: true, durationMs: plan.udpImpairMs, slot: true }); udpBlocked = !!u.blocked; const round = await udpRecovery(); await heapCheck('gc-25m', round); } },
        ];
        const pertRounds = [];
        for (let i = 0; i < segs.length; i++) {
          const start = starts[i];
          await ctx.at(start);
          if (Date.now() - t0 > plan.watchdogMs) throw new Error(`soak watchdog: exceeded ${plan.watchdogMs}ms before segment ${segs[i].key}`);
          env.log(`perturbation segment ${i + 1}/10 (${segs[i].key}) start at +${Math.round((Date.now() - t0) / 1000)}s (budget ${budgets[i] / 1000}s)`);
          const beforeCount = timeline.rounds.length;
          await segs[i].fn();
          pertRounds.push(...timeline.rounds.slice(beforeCount).map(r => r.roundId));
          if (i < segs.length - 1) await ctx.at(start + budgets[i]);
        }
        timeline.stages.push({ name: 'perturbation', fromMs: timeline.rounds.find(r => r.phase.startsWith('perturbation'))?.offsetMs ?? starts[0], toMs: elapsed(), rounds: pertRounds, slots: segs.map((s, i) => ({ key: s.key, startMs: starts[i], budgetMs: budgets[i] })), targetMs: 600000 });
      } else {
        // Mini: same fixed sequence, actions immediately followed by recovery (no 30 s grid).
        await joinLeave({ withRound: true });
        await joinRejoin();
        await micOff({ withRound: false });
        await micOn();
        await deafOn({ withRound: false });
        await deafOff();
        await volume100({ withRound: false });
        await volume200();
        const msw = await micSwitchOn({ withRound: false });
        await micSwitchRestore(msw.selBefore);
        const cs = await contextSuspend({ withRound: false, useCycle: true });
        await runRecovery({ label: 'after QA-Q3 AudioContext suspend+resume (mini: cycle measured via helper during-state; recovery round re-satisfies baseline)' });
        ctx.segment('context', 'executed', { rounds: [ctx.lastRecovery.roundId], transitionNote: 'mini uses pfSuspendCycle; during state (suspended/output-suspended, anchors playing, master silent) asserted from helper, after state running/ok; recovery round is transition-quiescent + baseline audio' });
        await autoplayBlock({ withRound: false });
        await autoplayUnlock();
        await sinkFail({ withRound: false });
        await sinkRecover();
        // Mini share: rich helper checks (start/watch/stop) + recovery round (scaled time).
        await shareStart({ withRound: false });
        await shareStop();
        const u = await udpImpair({ withRound: true, durationMs: plan.udpImpairMs });
        udpBlocked = !!u.blocked;
        if (!u.blocked) await udpRecovery();
        timeline.stages.push({ name: 'perturbation', fromMs: 0, toMs: elapsed(), slots: ['join', 'mic', 'deaf', 'volume', 'micswitch', 'context', 'autoplay', 'sink', 'share', 'udp'], targetMs: null });
      }
    };

    // =====================================================================
    // STAGE 3 — recovery steady (full: 11 rounds @30 s over 5 min; last = T+30 export)
    // =====================================================================
    const runRecoveryStage = async () => {
      if (isFull) {
        // 5-minute recovery window starts when the perturbation stage ends (at
        // least T+25:00 if perturbation was faster); R52..R62 are 30 s apart and
        // R62 at +300 s is the T+30 export round.
        const recStart = Math.max(plan.perturbationStartMs + 570000, Date.now() - t0);
        timeline.recoveryStartMs = recStart;
        for (let k = 0; k <= 10; k++) {
          await ctx.at(recStart + k * 30000);
          const isLast = k === 10;
          const { round } = await runRecovery({
            label: isLast ? 'T+30 recovery steady export round (all 5 clients real #audioDiagExport)' : `steady recovery round ${k + 1}/11 after perturbations (30s cadence)`,
            export: isLast,
            phase: isLast ? 'recovery-export-t30' : 'recovery',
          });
          if (isLast) {
            timeline.t30ExportRound = round.roundId;
            await heapCheck('gc-30m', round);
          }
        }
        timeline.stages.push({ name: 'recovery', fromMs: recStart, toMs: elapsed(), rounds: timeline.rounds.filter(r => r.phase.startsWith('recovery')).map(r => r.roundId), targetMs: 300000 });
      } else {
        // Mini: one final steady round with export (T+30-mini) + heap checkpoint.
        const preStates = {};
        await Promise.all(env.clientIds.map(async id => { preStates[id] = await env.eval(id, pageRecoveryState); }));
        const round = await ctx.measure({ roundId: ctx.nextRoundId(), phase: 'recovery-export-t30', export: true, extra: { label: 'mini final steady recovery round + all 5 real exports (T+30-mini)', scheduledExport: 'T+30-mini(final)' } });
        timeline.t30ExportRound = round.roundId;
        await checkRecoveryRound(env, round, { preStates, prevRecovery: ctx.lastRecovery, allowCounterRebaseline: false, deviceChangesMode: ctx.deviceChangesMode, thresholds: ctx.thresholds, label: 'mini final steady' });
        await env.throwIfFailed();
        ctx.lastRecovery = round;
        await heapCheck('gc-final', round);
        timeline.stages.push({ name: 'recovery', fromMs: 0, toMs: elapsed(), rounds: [round.roundId], targetMs: null });
      }
    };

    await runBaseline();
    await runPerturbation();
    await runRecoveryStage();

    // measured duration gate before final leave (full: >= 30 min from t0)
    if (isFull) {
      const remain = plan.measuredMinMs - elapsed();
      if (remain > 0) { env.log(`waiting ${Math.round(remain / 1000)}s to reach 30 min measured before final leave`); await sleep(remain); }
    } else {
      const remain = plan.measuredMinMs - elapsed();
      if (remain > 0) await sleep(remain);
    }
    timeline.measuredBeforeLeaveMs = elapsed();

    // =====================================================================
    // final release: QA cleanup, all-client leave, GC audit, after-release round
    // =====================================================================
    await rtpSampler.stop();
    // best-effort: ensure test-only injection/patch state is gone before leave/GC
    try { await ev(env, T1, pfUninstallSynthMic); } catch {}
    try { await ev(env, T1, pfUninstallFakeDisplay); } catch {}
    try { if (env.relay && typeof env.relay.isActive === 'function' && env.relay.isActive()) env.relay.clearImpairment(); } catch {}
    for (const c of ALL) await ev(env, c, pfReleaseQa);
    await env.sleep(300);
    const leaveAllRes = await env.leaveAll();
    const gc = await env.gcAudit({ label: `WEB-SOAK-${mode === 'full' ? '30M' : 'MINI'} after final all-client leave` });
    const r90 = await ctx.measure({ phase: 'after-release', present: [], left: env.clientIds, export: false, sample: { master: false }, extra: { label: 'after final all-client leave: release counters, GC audit, after-release round' } });
    await checkReleaseRound(env, r90, { present: [], left: env.clientIds, gc, leave: leaveAllRes });
    await env.throwIfFailed();
    timeline.measuredToReleaseMs = elapsed();
    timeline.stages.push({ name: 'final-release', fromMs: timeline.measuredBeforeLeaveMs, toMs: elapsed(), rounds: [r90.roundId], targetMs: null });
    await env.sleep(500);
    await telemetry.stop();
    timeline.endedAtMs = elapsed();

    // =====================================================================
    // telemetry / RTP / heap summaries + final soak assertions
    // =====================================================================
    const telemetrySummary = summarizeTelemetry(telemetry.samples, {
      segments: timeline.stages.map(s => ({ name: s.name, fromMs: s.fromMs, toMs: s.toMs })),
    });
    const rtpResult = rtpSampler.buildResult({ absentWindows: [] });
    const heapSummary = heap.summary();
    const heapAssess = heap.assess();
    const soak = {
      kind: 'soundisle.soak.telemetry', schemaVersion: '1.0', mode, generatedAt: new Date().toISOString(),
      measured: {
        t0Iso: timeline.t0Iso, beforeLeaveMs: timeline.measuredBeforeLeaveMs, toReleaseMs: timeline.measuredToReleaseMs, endedAtMs: timeline.endedAtMs,
        full30MinMeasured: isFull ? timeline.measuredToReleaseMs >= 1800000 : null,
        stageDurations: timeline.stages.map(s => ({ name: s.name, fromMs: s.fromMs, toMs: s.toMs, durationMs: s.toMs - s.fromMs, targetMs: s.targetMs ?? null, rounds: s.rounds || s.slots || null })),
      },
      stimulus: {
        variant: isFull ? 'continuous-40min-wav' : 'continuous-6min-wav',
        seconds: isFull ? 2400 : 360,
        provenance: isFull
          ? 'Deterministic fake-audio.mjs WAVs: 2 talkers (220 Hz/amp 0.30, 330 Hz/amp 0.22 harmonic stack with 50 ms boundary fades), 3 quiet open mics (deterministic noise amp 0.004); 2400 s (40 min) each so the 30 min measured window never reaches EOF (no loop/seam dependency). Chrome EOF/loop behavior empirically probed separately: WEB-SOAK-STIMULUS-PROBE (8 s WAV observed 30 s: Chrome loops at EOF; loop seams show a short fade dip every file length; hence long WAV).'
          : 'Same deterministic fake-audio WAV generator, 360 s (6 min) per client so the ~2-4 min mini run never reaches EOF.',
        talkers: ['QA-T1 (220Hz, amp 0.30)', 'QA-T2 (330Hz, amp 0.22)'], quiet: ['QA-Q3 (noise 0.004, sensitivity -65)', 'QA-Q4', 'QA-Q5'],
        fakeAudio: true, realMicrophone: false, realSpeaker: false,
      },
      phases: timeline.stages, rounds: timeline.rounds, segments: timeline.segments, heapCheckpoints: timeline.heap,
      scheduledExports: { t0: timeline.t0ExportRound, t15: timeline.t15ExportRound, t30: timeline.t30ExportRound },
      telemetry: { ...telemetry._meta(), series: telemetry.samples, summary: telemetrySummary, errors: telemetry.errors },
      rtp: rtpResult,
      heap: { ...heapSummary, assessment: { ok: heapAssess.ok, issues: heapAssess.issues } },
      udp: udpResult,
      relay: relayEnabled ? { enabled: true, note: 'test-only per-client loopback UDP relay + WS/SDP/ICE candidate rewrite active for the whole run; final counters in environment.relay' } : { enabled: false },
    };
    env.result.soak = soak;

    // ---- final assertions (coverage, timeline, telemetry, host, heap, exports, memory report) ----
    {
      const segs = timeline.segments;
      const executed = segs.filter(s => s.status === 'executed').map(s => s.key);
      const blocked = segs.filter(s => s.status === 'blocked').map(s => s.key);
      const missing = SEGMENT_KEYS.filter(k => !executed.includes(k) && !blocked.includes(k));
      await chk(env, 'WEB-SOAK-COVERAGE-001', 'lifecycle', '扰动固定序列覆盖：join/leave/rejoin、mic on/off、mute/unmute、member volume 200↔100、mic switch、AudioContext suspend/resume、autoplay 注入/恢复、sink 失效/恢复、screen share 开始/停止、受控 UDP 损伤段均执行并各自以恢复轮重新满足基线；未执行段必须显式标 blocked/unverified（不得当作通过）',
        missing.length === 0 && executed.length + blocked.length === SEGMENT_KEYS.length && (blocked.length === 0 || (blocked.length === 1 && blocked[0] === 'udp')),
        { planned: SEGMENT_KEYS, executed, blocked, unverifiedPolicy: plan.udpPolicy },
        { executed, blocked, missing, segments: segs.map(s => ({ key: s.key, status: s.status, atMs: s.atMs, rounds: s.rounds || null, reason: s.reason || null })) });
      await env.throwIfFailed();

      // timeline: cadence + stage durations
      const rs = timeline.rounds;
      const gaps = [];
      for (let i = 1; i < rs.length; i++) gaps.push({ from: rs[i - 1].roundId, to: rs[i].roundId, gapMs: rs[i].offsetMs - rs[i - 1].offsetMs });
      if (isFull) {
        const base = rs.filter(r => r.phase === 'baseline').map(r => r.offsetMs);
        const pert = rs.filter(r => r.phase.startsWith('perturbation')).map(r => r.offsetMs);
        const rec = rs.filter(r => r.phase.startsWith('recovery')).map(r => r.offsetMs);
        const maxBaseGap = Math.max(...base.slice(1).map((v, i) => v - base[i]));
        const maxPertGap = Math.max(...pert.slice(1).map((v, i) => v - pert[i]));
        const maxRecGap = Math.max(...rec.slice(1).map((v, i, a) => v - a[i]));
        const pertGaps = pert.slice(1).map((v, i) => v - pert[i]);
        const pertBigGaps = pertGaps.filter(g => g > 45000).length;
        const t15 = rs.find(r => r.roundId === timeline.t15ExportRound)?.offsetMs;
        const t30 = rs.find(r => r.roundId === timeline.t30ExportRound)?.offsetMs;
        const stages = Object.fromEntries(timeline.stages.map(s => [s.name, { fromMs: s.fromMs, toMs: s.toMs, durationMs: s.toMs - s.fromMs }]));
        await chk(env, 'WEB-SOAK-TIMELINE-001', 'lifecycle', '30 分钟真实时序：基线 30 轮@30s（15 min）→ T+15 导出轮（+900s）→ 扰动 10 段 20 轮@~30s（+15:30..+25:00；段间 padding 与 UDP 准备使部分间隔 ~30–40s）→ 恢复 11 轮@30s（5 min，末轮=T+30 导出）→ 全员 leave/GC/after-release；实测 t0→最终释放 ≥ 1800 s，总耗时在 38 min watchdog 内，基线/恢复轮间隔 ≤ 45 s，扰动轮间隔 ≤ 60 s',
          base.length === 30 && base[0] <= 2000 && maxBaseGap <= 45000 && base[base.length - 1] >= 865000 && t15 != null && Math.abs(t15 - 900000) <= 15000
            && pert.length === 20 && maxPertGap <= 60000 && pertBigGaps <= 2 && pert[0] >= 925000 && pert[0] <= 945000 && pert[pert.length - 1] >= 1450000
            && rec.length === 11 && maxRecGap <= 45000 && t30 != null && t30 >= 1790000 && t30 <= 1880000
            && stages.baseline?.durationMs >= 880000 && stages.perturbation?.durationMs >= 540000 && stages.recovery?.durationMs >= 300000
            && timeline.measuredToReleaseMs >= 1800000 && elapsed() <= plan.watchdogMs + 90000,
          { baselineRounds: 30, baselineCadenceMs: 30000, baselineStageDurationMs: '>=880000', t15OffsetMs: '900000±15000', perturbationRounds: 20, perturbationCadenceMs: 30000, perturbationGapsOver45sMax: 2, maxPerturbationGapMs: 60000, perturbationStageDurationMs: '>=540000', recoveryRounds: 11, recoveryCadenceMs: 30000, recoveryStageDurationMs: '>=300000', t30OffsetMs: 'recoveryStart+300000 (>=1790000)', measuredToReleaseMs: '>=1800000', watchdogMs: plan.watchdogMs },
          { roundCount: rs.length, baselineRounds: base.length, baselineFirstOffsetMs: base[0], baselineLastOffsetMs: base[base.length - 1], maxBaseGapMs: maxBaseGap, t15OffsetMs: t15, t30OffsetMs: t30, perturbationRounds: pert.length, maxPertGapMs: maxPertGap, pertBigGaps, recoveryRounds: rec.length, recoveryFirstOffsetMs: rec[0], recoveryLastOffsetMs: rec[rec.length - 1], maxRecGapMs: maxRecGap, stageDurations: stages, recoveryStartMs: timeline.recoveryStartMs, measuredBeforeLeaveMs: timeline.measuredBeforeLeaveMs, measuredToReleaseMs: timeline.measuredToReleaseMs, endedAtMs: timeline.endedAtMs, durationMs: elapsed(), gaps });
      } else {
        await chk(env, 'WEB-SOAK-TIMELINE-001', 'lifecycle', '迷你场景时序（缩放）：2 个基线轮（T0 + baseline-end 导出）→ 全量固定扰动序列（join/UDP 含动作轮，share 动作态由 helper 断言，其余动作态由页面断言；每段均有恢复轮；UDP 段在 relay 可用时执行）→ 最终稳态导出轮 → 全员 leave/GC/after-release；缩放采样（6×150ms master、300ms route measure）下实测时长 >=90 s 且 <=330 s，导出覆盖 T0/baseline-end/final',
          rs.length >= 13 && timeline.measuredToReleaseMs >= 90000 && timeline.measuredToReleaseMs <= 330000 && elapsed() <= plan.watchdogMs + 60000,
          { mode: 'mini', minRounds: 13, measuredToReleaseMs: '90000..330000', watchdogMs: plan.watchdogMs, masterWindows: plan.miniSample.masterWindows, actionCoverage: 'all 10 segments (UDP conditional on relay)' },
          { roundCount: rs.length, phases: rs.map(r => ({ roundId: r.roundId, phase: r.phase, offsetMs: r.offsetMs })), measuredBeforeLeaveMs: timeline.measuredBeforeLeaveMs, measuredToReleaseMs: timeline.measuredToReleaseMs, endedAtMs: timeline.endedAtMs, durationMs: elapsed(), gaps });
      }
      await env.throwIfFailed();

      // scheduled exports coverage
      const schedule = isFull
        ? [{ label: 'T0', roundId: timeline.t0ExportRound }, { label: 'T+15', roundId: timeline.t15ExportRound }, { label: 'T+30', roundId: timeline.t30ExportRound }]
        : [{ label: 'T0', roundId: timeline.t0ExportRound }, { label: 'T+15-mini(baseline-end)', roundId: timeline.t15ExportRound }, { label: 'T+30-mini(final)', roundId: timeline.t30ExportRound }];
      await checkScheduledExports(env, schedule);
      await env.throwIfFailed();

      // telemetry sufficiency + memory report (no hard RSS threshold)
      const minTelemetry = isFull ? 120 : 8;
      const minRtp = isFull ? 200 : 15;
      const minHeap = isFull ? 7 : 3;
      await chk(env, 'WEB-SOAK-TELEMETRY-001', 'resource', '资源遥测采集充分：进程树（5 Chrome 浏览器+子进程、SFU、Node）RSS/private/CPU + 宿主 free RAM/CPU 每 ~10s（迷你 ~3s），RTP 每 ~5s（迷你 ~2s），GC/heap/对象检查点覆盖 0/5/10/15/20/25/30 min（迷你 3 点）；时间序列完整记录',
        telemetry.samples.length >= minTelemetry && telemetry.errors.length === 0 && rtpResult.samples.length >= minRtp && rtpSampler.errors.length === 0 && heap.checkpoints.length >= minHeap && telemetrySummary.host?.samples >= minTelemetry
          && Object.keys(telemetrySummary.groups || {}).length >= 3,
        { telemetrySamplesMin: minTelemetry, telemetryIntervalMs: plan.telemetryIntervalMs, rtpSamplesMin: minRtp, rtpIntervalMs: plan.rtpIntervalMs, heapCheckpointsMin: minHeap, groups: 'chromeTotal, chrome:T1..T5, sfu, node' },
        { telemetrySamples: telemetry.samples.length, telemetryErrors: telemetry.errors, rtpSamples: rtpResult.samples.length, rtpErrors: rtpSampler.errors.length, rtpAnomalyCount: rtpResult.anomalyCount, anomalies: rtpResult.anomalies.slice(0, 20), anomaliesNote: 'anomalies are RTP loss/concealment/zero-growth observations; GC-checkpoint-adjacent ones are correlated in the report', heapCheckpoints: heap.checkpoints.length, heapLabels: timeline.heap.map(h => ({ label: h.label, tMs: h.tMs, afterRound: h.afterRound, durationMs: h.durationMs })), telemetryGroups: Object.fromEntries(Object.entries(telemetrySummary.groups || {}).map(([k, g]) => [k, { rss: g.rssMB, private: g.privateMB, cpu: g.cpuPctOneCore, monotonic: g.monotonic }])), host: telemetrySummary.host });
      await env.throwIfFailed();

      // host starvation guard during run (catastrophic only; audio failures are still product/triage failures)
      const host = telemetrySummary.host || {};
      await chk(env, 'SAFE-HOST-002', 'safety', '运行期宿主未持续资源饥饿（仅灾难性守卫：连续 ≥3 个采样 free RAM <150 MB 或 CPU >97% 才判 INFRA/HOST-LOAD；未放宽任何音频/结构断言）；记录 min free RAM 与 max CPU',
        !(host.sustainedStarvation?.sustained === true),
        { sustainedStarvation: false, thresholds: { freeBelowMB: 150, cpuAbovePct: 97, consecutiveSamples: 3 }, rule: 'no audio/structure threshold loosened for host load' },
        { host: { freeMB: host.freeMB, cpuBusyPct: host.cpuBusyPct, totalMemMB: host.totalMemMB, sustainedStarvation: host.sustainedStarvation }, startHost: env.result.environment?.host?.start || null, gate: env.result.environment?.host?.gate || null });
      await env.throwIfFailed();

      // heap/object hard invariants (unbounded active growth = failure)
      await chk(env, 'WEB-SOAK-OBJ-001', 'resource', 'GC/heap 对象不变式（硬失败；仅计 app 对象，QA 只读 tap/tone 的 ownNodes 已排除）：各检查点 running app AudioContext=2（输出+输入）、closed app AudioContext≤2（仅显式 mic off/on 或 leave/rejoin 后；closed AudioWorklet 包装保留按已知 Chrome 行为）、AudioContext 包装≤4、MediaStreamAudioSourceNode≤routes+1、app AudioWorkletNode≤6（允许 mic off/on 与 mic switch 的有限旧处理器包装，释放后清零由 WEB-RES-001/003 严格校验）、app GainNode≤routes+3、app AnalyserNode≤routes+4、DOM 锚点≤routes；history≤12；无 unbounded active route/source/context/DOM 增长',
        heapAssess.ok === true,
        { runningAppContexts: 2, closedAppContextsMax: 2, appContextWrappersMax: 4, sourceNodesMax: 'activeRoutes+1', appWorkletNodesMax: 6, appGainNodesMax: 'activeRoutes+3', appAnalyserNodesMax: 'activeRoutes+4', domAnchorsMax: 'activeRoutes', historyMax: 12, qaOwnNodes: 'excluded from checkpoint counts (pfReleaseQa + release GC audit counts everything)', heapGrowth: 'reported only (no threshold until >=3 baselines)' },
        { assessment: { ok: heapAssess.ok, issues: heapAssess.issues, checkpoints: heapAssess.checkpoints }, trends: heapSummary.trends, combined: heapSummary.combined });
      await env.throwIfFailed();

      // memory trend report (passes when recorded; flags delivered in actual)
      const g = telemetrySummary.groups || {};
      const flags = [];
      for (const [k, v] of Object.entries(g)) {
        if (v.monotonic?.rss?.suspected) flags.push({ group: k, metric: 'rssMB', ...v.monotonic.rss, slopePerMinute: v.rssMB?.slopePerMinute, provenance: 'RSS working-set sum; reported, not thresholded in Phase 3' });
        if (v.monotonic?.private?.suspected) flags.push({ group: k, metric: 'privateMB', ...v.monotonic.private, slopePerMinute: v.privateMB?.slopePerMinute, provenance: 'private bytes sum; reported, not thresholded in Phase 3' });
      }
      const heapFlags = Object.entries(heapSummary.trends || {}).filter(([, t]) => t.heapUsedMB?.monotonic?.suspected).map(([cid, t]) => ({ client: cid, metric: 'heapUsedMB', ...t.heapUsedMB.monotonic, slopePerMinute: t.heapUsedMB.slopePerMinute }));
      await chk(env, 'WEB-SOAK-MEM-001', 'resource', '内存/堆趋势如实报告（不作硬阈值）：Chrome 进程树/SFU/Node 的 RSS、private bytes、CPU 与每 5 min GC 后 heap used/DOM 节点的 start/peak/end/trend/monotonic 标记全部写入结果；Phase 3 不设 RSS 硬阈值（需 ≥3 次基线标定后写入 criteria），增长仅按资源泄漏线索复核',
        Object.keys(g).length >= 3 && telemetrySummary.host?.freeMB != null && heapSummary.combined?.heapUsedMBTotal != null,
        { rssThreshold: 'none in Phase 3 (report actual values/trends/flags)', baselineCalibrationNeeded: '>=3 baseline runs before any RSS/heap threshold', activeObjectGrowth: 'hard-failed separately by WEB-SOAK-OBJ-001 / WEB-SOAK-REC-STEADY-001' },
        { groups: Object.fromEntries(Object.entries(g).map(([k, v]) => [k, { rssMB: { start: v.rssMB?.start, peak: v.rssMB?.max, end: v.rssMB?.end, slopePerMinute: v.rssMB?.slopePerMinute, r2: v.rssMB?.r2 }, privateMB: { start: v.privateMB?.start, peak: v.privateMB?.max, end: v.privateMB?.end, slopePerMinute: v.privateMB?.slopePerMinute, r2: v.privateMB?.r2 }, cpuPctOneCore: v.cpuPctOneCore, monotonicFlags: { rss: v.monotonic?.rss?.suspected ?? false, private: v.monotonic?.private?.suspected ?? false } }])), host: telemetrySummary.host, heapUsedMBTotal: heapSummary.combined?.heapUsedMBTotal, domNodesTotal: heapSummary.combined?.domNodesTotal, memoryGrowthFlags: flags, heapGrowthFlags: heapFlags, baselineCalibrationNote: 'Flags are observations, not failures. Absolute RSS/private values and slopes are recorded with provenance; >=3 baseline soak runs are required before any threshold can be written.' });
      await env.throwIfFailed();
    }
    ctx.segment; // no-op reference to keep helper shape explicit
    env.log(`soak engine done: mode=${mode}, rounds=${timeline.rounds.length}, measuredToRelease=${Math.round(timeline.measuredToReleaseMs / 1000)}s, segments=${timeline.segments.map(s => `${s.key}:${s.status}`).join(',')}, heap=${heap.checkpoints.length}, rtpSamples=${rtpResult.samples.length}, telemetrySamples=${telemetry.samples.length}`);
    return { timeline, soak, udpResult, udpBlocked, relayEnabled, measuredMs: timeline.measuredToReleaseMs };
  } catch (e) {
    // Stop samplers so no timers keep the process alive; harness finish() captures first-failure evidence + cleans up.
    try { if (rtpSampler.running || rtpSampler._loopPromise) await rtpSampler.stop(); } catch {}
    try { if (telemetry.running || telemetry._loopPromise) await telemetry.stop(); } catch {}
    try { if (env.relay && typeof env.relay.isActive === 'function' && env.relay.isActive()) env.relay.clearImpairment(); } catch {}
    // Best-effort removal of TEST-ONLY fixture state (synthetic capture provider,
    // fake display provider, QA tones/taps/master) so the automatic release/GC
    // assertions in finish() see only app state even when a segment threw before
    // its normal cleanup. Never masks the original error (re-thrown below).
    try { await ev(env, T1, pfUninstallSynthMic); } catch {}
    try { await ev(env, T1, pfUninstallFakeDisplay); } catch {}
    try { for (const c of ALL) await ev(env, c, pfReleaseQa); } catch {}
    try {
      // attach whatever partial telemetry/rtp we have for triage (still privacy-safe, written by finish)
      env.result.soak = {
        kind: 'soundisle.soak.telemetry', schemaVersion: '1.0', mode, generatedAt: new Date().toISOString(), partial: true,
        error: env.sanitize(e?.message || e).slice(0, 600),
        measured: { t0Iso: timeline.t0Iso, beforeLeaveMs: timeline.measuredBeforeLeaveMs ?? null, toReleaseMs: timeline.measuredToReleaseMs ?? null, endedAtMs: elapsed() },
        phases: timeline.stages, rounds: timeline.rounds, segments: timeline.segments, heapCheckpoints: timeline.heap,
        telemetry: { ...telemetry._meta(), series: telemetry.samples, summary: summarizeTelemetry(telemetry.samples, { segments: [] }), errors: telemetry.errors },
        rtp: rtpSampler.buildResult({}),
        heap: { ...heap.summary(), assessment: heap.assess() },
        udp: udpResult,
      };
    } catch {}
    throw e;
  }
}

export default { runSoakEngine, T1, T2, Q3, Q4, Q5, TALKERS, SEGMENT_KEYS, SEGMENT_LABELS };
