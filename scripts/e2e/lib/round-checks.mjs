// Reusable per-round assertions for the five-client local-SFU harness.
// Designed for baseline / stable rounds where: all present clients have their
// microphone live, no screen/sound sharing, every remote member is at 200%,
// and no pause/resume transitions are expected. Action/fault scenarios
// (WEB-E2E-02..06) should call checkBaselineRound only on stable rounds and
// add their own action-specific assertions; checkReleaseRound is reusable for
// final all-client leave rounds.
import { DEFAULT_CLIENT_SPECS, assessGcAudit } from './five-client-harness.mjs';

export const DEFAULT_THRESHOLDS = Object.freeze({
  remoteMemberVolumePct: 200,
  remoteTargetGain: 2,
  gainNodeTolerance: 0.15,
  masterWindows: 20,
  masterWindowMs: 150,
  masterQuietRms: 0.01,
  masterMeanRmsMin: 0.02,
  masterPeakMax: 1.0,
  talkerRouteRmsMin: 0.02,
  quietRouteRmsMax: 0.02,
  inboundLostMax: 0,
  // Loose sanity caps only: under heavy host CPU contention on a shared dev box
  // we observed jitterBufferDelayAvgMs up to ~660 ms and large concealment with
  // packetsLost=0 and audible master output. Phase 2 records jitter/JB/concealed
  // values as Phase 3 calibration input; it must not fail on uncalibrated caps.
  jitterMsMax: 1000,
  jitterBufferDelayAvgMsMax: 5000,
});

export const THRESHOLD_PROVENANCE = Object.freeze({
  source: 'Phase 1 local-SFU five-client baseline evidence (tests/browser/results/v18-five-client-sfu-e2e.json, 2027-01-01) + AUTOMATION-TEST-PLAN §4.3; Phase 2 records envelope data for Phase 3 calibration.',
  remoteTargetGain: 'Baseline sets every remote member to 200%: app targetGain=2, GainNode≈2 (tolerance 0.15), measured 200% route RMS in Phase 1 was ~0.26/0.21 for talkers and ~0.0026 for quiet open mics.',
  masterWindows: 'Plan §4.3: short-scenario master output sampled at least 20×150 ms per round. Phase 1 measured 20 windows, quietWindows=0, meanRms 0.30–0.41, peak 0.84–0.86.',
  masterMeanRmsMin: 'Plan §4.3 baseline criterion meanRms>0.02 (large margin over Phase 1 observed 0.30–0.41).',
  masterPeakMax: 'Plan §4.3 baseline criterion peak<1.0; limiter + outputGuard keep final output below full scale (Phase 1 peak ~0.84–0.86).',
  talkerRouteRmsMin: 'Matches legacy five-client baseline: remote talker route RMS > 0.02 at 200% (Phase 1 observed ~0.21–0.26 post-gain).',
  quietRouteRmsMax: 'Matches legacy five-client baseline: quiet open-mic route RMS < 0.02 at 200% (Phase 1 observed ~0.0026).',
  inboundLostMax: 'Plan §4.3: baseline packetsLost=0 is a hard criterion; Phase 1 local loopback measured 0 on all streams/clients.',
  jitterMsMax: 'Sanity cap only (1000 ms): catches broken/absurd stats, NOT a calibrated baseline envelope. Phase 1 local observations: jitterMs 0–10 ms. Tightening requires Phase 3 baseline calibration (≥3 baseline runs) + TRIAGE-EXPECTATION.',
  jitterBufferDelayAvgMsMax: 'Sanity cap only (5000 ms): catches broken/absurd stats, NOT a calibrated baseline envelope. Phase 1 observed ~20–37 ms; a Phase 2 run on a CPU-contended host observed ~660 ms average with packetsLost=0, master output still audible. Tightening requires Phase 3 calibration.',
  concealment: 'NOT hard-coded to 0: concealedSamples / silentConcealedSamples / concealmentEvents are recorded per stream per round as Phase 3 calibration input. Phase 1 observed occasional concealedSamples (e.g. 1830 on one client) while packetsLost stayed 0; a single historical value is not a pass/fail threshold.',
  note: 'Phase 2 hard baseline gates: per-track graph/source invariants, route/context/playback state, RTP fields/types + packetsLost=0 + cumulative monotonic + window continuity, master signal thresholds, route signal thresholds. Jitter/JB/concealment are recorded; only generous sanity caps apply. Do not loosen structural/safety invariants without review.',
});

const hasOwn = (o, k) => !!o && typeof o === 'object' && Object.prototype.hasOwnProperty.call(o, k);
const num = v => typeof v === 'number' && Number.isFinite(v);
const int = v => typeof v === 'number' && Number.isInteger(v);
const aliasPeer = s => typeof s === 'string' && /^成员\d+$/.test(s);
const aliasRoute = s => typeof s === 'string' && /^成员\d+-[a-z]+$/.test(s);
const fmt = v => (typeof v === 'number' ? String(Number(v.toFixed(4))) : String(v));

function clientMap(round) {
  const m = new Map();
  for (const c of round.clients || []) m.set(c.id, c);
  return m;
}
function prevRoundOf(env, round) {
  const rounds = env.result.rounds || [];
  const idx = rounds.findIndex(r => r.roundId === round.roundId);
  return idx > 0 ? rounds[idx - 1] : null;
}
function nameOf(env, id) {
  const spec = env.specs.find(s => s.id === id);
  return spec ? spec.name : id;
}
// Accept client ids, display names, numeric indices or handles for present/left opts.
function resolveIds(env, refs) {
  if (!Array.isArray(refs)) return refs;
  return refs.map(r => {
    try { return env.client(r).id; } catch {
      const spec = env.specs.find(s => s.id === r || s.name === r);
      return spec ? spec.id : r;
    }
  });
}
function inboundKey(row) {
  return row.ssrc != null ? `ssrc:${row.ssrc}` : `${row.peerName}|${row.trackKind}`;
}
function findPrevInbound(prevEntry, row) {
  if (!prevEntry?.rtp?.inbound) return null;
  return prevEntry.rtp.inbound.find(p => (row.ssrc != null && p.ssrc != null ? String(p.ssrc) === String(row.ssrc) : (p.peerName === row.peerName && p.trackKind === row.trackKind))) || null;
}
function findPrevOutbound(prevEntry, row) {
  if (!prevEntry?.rtp?.outbound) return null;
  return prevEntry.rtp.outbound.find(p => (row.ssrc != null && p.ssrc != null ? String(p.ssrc) === String(row.ssrc) : (p.senderKind === row.senderKind && p.mid === row.mid))) || null;
}

const REQUIRED_ROUND_INBOUND = [
  'peerName', 'peerId', 'trackKind', 'ssrc', 'packetsReceived', 'packetsLost', 'bytesReceived',
  'jitterMs', 'jitterBufferDelayCumulativeSeconds', 'jitterBufferDelayAvgMs', 'jitterBufferEmittedCount',
  'concealedSamples', 'silentConcealedSamples', 'concealmentEvents', 'jitterBufferTargetDelay',
  'jitterBufferMinimumDelay', 'insertedSamplesForDeceleration', 'removedSamplesForAcceleration',
  'totalProcessingDelay', 'totalSamplesDuration', 'totalSamplesReceived', 'audioLevel',
  'fecPacketsReceived', 'fecPacketsDiscarded', 'windowDelta',
];
const REQUIRED_WINDOW_DELTA = ['packetsReceived', 'packetsLost', 'bytesReceived', 'concealedSamples', 'silentConcealedSamples', 'concealmentEvents'];

// ---------------------------------------------------------------------------
// checkBaselineRound: standard per-round checks across all clients in the round
// (supports both present 'active' clients and 'left' clients whose expected
// state is zero routes/anchors/contexts, e.g. WEB-E2E-07 R02 or after-release).
// ---------------------------------------------------------------------------
export async function checkBaselineRound(env, round, opts = {}) {
  const th = { ...DEFAULT_THRESHOLDS, ...(opts.thresholds || env.result.criteria?.thresholds || {}) };
  const presentIds = resolveIds(env, opts.present || round.extra?.present || env.clientIds);
  const leftIds = resolveIds(env, opts.left || round.extra?.left || env.clientIds.filter(id => !presentIds.includes(id)));
  const talkerNames = opts.talkers || env.talkerNames;
  const prevRound = prevRoundOf(env, round);
  const prevMap = prevRound ? clientMap(prevRound) : new Map();
  const entries = round.clients || [];
  const presentEntries = entries.filter(c => presentIds.includes(c.id));
  const leftEntries = entries.filter(c => leftIds.includes(c.id));
  const ev = [`rounds/${round.roundId}`];
  const result = { passed: 0, failed: 0 };

  // ---- WEB-GRAPH-001: one route source per remote track, no duplicate/meter source, analyser reused ----
  {
    const expected = {}; const actual = {}; let ok = true;
    for (const c of entries) {
      const isPresent = presentIds.includes(c.id);
      const expectedRemotes = isPresent ? presentIds.filter(id => id !== c.id).map(id => nameOf(env, id)) : [];
      const tracks = c.graph?.remoteTracks || [];
      const names = tracks.map(t => t.peerName).sort();
      const namesOk = JSON.stringify(names) === JSON.stringify([...expectedRemotes].sort());
      const perTrackOk = tracks.every(t => t.sources === 1 && t.routeSources === 1 && t.meterSources === 0 && t.liveSources === 1 && t.routeAnalyserReused === true && t.sourceKind === 'MediaStreamAudioSourceNode');
      const cOk = tracks.length === expectedRemotes.length && namesOk && perTrackOk;
      if (!cOk) ok = false;
      expected[c.name] = { remoteTracks: expectedRemotes.length, sourcesPerTrack: 1, meterSources: 0, routeAnalyserReused: true };
      actual[c.name] = { remoteTracks: tracks.length, names, tracks: tracks.map(t => ({ peer: t.peerName, sources: t.sources, routeSources: t.routeSources, meterSources: t.meterSources, liveSources: t.liveSources, analyserReused: t.routeAnalyserReused, sourceKind: t.sourceKind })) };
    }
    await env.check({ id: 'WEB-GRAPH-001', category: 'graph', roundId: round.roundId, name: '每条远端 mic 轨仅 1 个路由 MediaStreamAudioSourceNode（无重复 Source/speechMeter Source），route Analyser 复用同一上下文', ok, expected, actual, evidence: ev, severity: 'blocker', required: true });
    result[ok ? 'passed' : 'failed']++;
  }

  // ---- WEB-GRAPH-002: source accounting / no MediaElementSource / no MediaStreamDestination / no self-track tap ----
  {
    const expected = {}; const actual = {}; let ok = true;
    for (const c of entries) {
      const p = presentIds.includes(c.id);
      const g = c.graph || {};
      const exp = { routeSources: p ? (presentIds.length - 1) : 0, inputCaptureSources: p ? 1 : 0, speechMeterSources: 0, otherSources: 0, mediaElementSources: 0, mediaDestinationsForRemote: 0, selfTrackSources: 0 };
      const act = { routeSources: g.routeSources, inputCaptureSources: g.inputCaptureSources, speechMeterSources: g.speechMeterSources, otherSources: g.otherSources, mediaElementSources: g.mediaElementSources, mediaDestinationsForRemote: g.mediaDestinationsForRemote, selfTrackSources: g.selfTrackSources, appSourcesCreated: g.appSourcesCreated, appSourcesAlive: g.appSourcesAlive };
      const cOk = act.routeSources === exp.routeSources && act.inputCaptureSources === exp.inputCaptureSources && act.speechMeterSources === exp.speechMeterSources
        && act.otherSources === exp.otherSources && act.mediaElementSources === exp.mediaElementSources && act.mediaDestinationsForRemote === exp.mediaDestinationsForRemote && act.selfTrackSources === exp.selfTrackSources;
      if (!cOk) ok = false;
      expected[c.name] = exp; actual[c.name] = act;
    }
    await env.check({ id: 'WEB-GRAPH-002', category: 'source-count', roundId: round.roundId, name: '整房 Source 计数：仅 路由 Source（各 1）+ 1 本机采集 Source；无 speechMeter/其他重复 Source、无 MediaElementSource、无远端 MediaStreamDestination、自家 outgoing 轨无二次 Source', ok, expected, actual, evidence: ev, severity: 'blocker', required: true });
    result[ok ? 'passed' : 'failed']++;
  }

  // ---- WEB-GRAPH-003: no sharing nodes/tracks; dormant send transceivers allowed and recorded ----
  {
    const expected = {}; const actual = {}; let ok = true;
    for (const c of entries) {
      const p = presentIds.includes(c.id);
      const g = c.graph || {};
      const lt = g.liveTracks || {};
      const ds = g.dormantSendTransceivers || {};
      const exp = p
        ? { liveTracks: { mic: true, screen: false, sound: false }, screenNodes: 0, sharedSoundNodes: 0, dormantSendTransceivers: { mic: false, screen: true, sound: true } }
        : { liveTracks: { mic: false, screen: false, sound: false }, screenNodes: 0, sharedSoundNodes: 0, dormantSendTransceivers: { mic: false, screen: false, sound: false } };
      const cOk = JSON.stringify(lt) === JSON.stringify(exp.liveTracks) && g.screenNodes === 0 && g.sharedSoundNodes === 0 && JSON.stringify(ds) === JSON.stringify(exp.dormantSendTransceivers);
      if (!cOk) ok = false;
      expected[c.name] = exp; actual[c.name] = { liveTracks: lt, screenNodes: g.screenNodes, sharedSoundNodes: g.sharedSoundNodes, dormantSendTransceivers: ds };
    }
    await env.check({ id: 'WEB-GRAPH-003', category: 'share', roundId: round.roundId, name: '无人共享阶段：无 screen/sound 活轨与共享节点；仅记录 SFU 预协商空 sender 为 dormantSendTransceivers（sound/screen），不视为共享节点', ok, expected, actual, evidence: ev, severity: 'blocker', required: true });
    result[ok ? 'passed' : 'failed']++;
  }

  // ---- WEB-GRAPH-004: route/anchor/counter reconciliation ----
  {
    const expected = {}; const actual = {}; let ok = true;
    for (const c of entries) {
      const p = presentIds.includes(c.id);
      const g = c.graph || {};
      const cnt = g.counters || {};
      const live = c.diagnostics?.live || {};
      const rc = live.routeCounters || {};
      const expRoutes = p ? presentIds.length - 1 : 0;
      const checks = {
        activeRoutesOk: g.activeRoutes === expRoutes,
        remoteTracksOk: (g.remoteTracks || []).length === expRoutes,
        domAnchorsOk: g.domAnchors === g.activeRoutes && g.activeAudioElements === g.activeRoutes,
        uniqueRouteIds: new Set(g.routeIds || []).size === (g.routeIds || []).length && (g.routeIds || []).length === g.activeRoutes,
        routeCountersReconcile: cnt.routesCreated - cnt.routesReleased === g.activeRoutes,
        sourceCountersReconcile: cnt.sourcesCreated - cnt.sourcesReleased === g.routeSources,
        elementCountersReconcile: cnt.elementsCreated - cnt.elementsReleased === g.activeRoutes,
        liveRouteCountersMatch: rc.created === cnt.routesCreated && rc.replaced === cnt.routesReplaced && rc.released === cnt.routesReleased && rc.active === g.activeRoutes,
        liveCreatedMinusReleased: rc.created - rc.released === rc.active,
        liveRouteCountMatch: live.routeCount === undefined || live.routeCount === g.activeRoutes,
        recentHistoryBounded: (g.recentRouteCount || 0) <= 12,
      };
      const cOk = Object.values(checks).every(Boolean);
      if (!cOk) ok = false;
      expected[c.name] = { activeRoutes: expRoutes, domAnchors: expRoutes, countersReconcile: 'created - released = active', liveCountersMatch: true };
      actual[c.name] = { activeRoutes: g.activeRoutes, domAnchors: g.domAnchors, routeIds: (g.routeIds || []).length, routeCounters: { created: cnt.routesCreated, replaced: cnt.routesReplaced, released: cnt.routesReleased, active: g.activeRoutes }, sources: { created: cnt.sourcesCreated, released: cnt.sourcesReleased, routeSources: g.routeSources }, elements: { created: cnt.elementsCreated, released: cnt.elementsReleased, activeElements: g.activeElements }, liveRouteCounters: rc, checks };
    }
    await env.check({ id: 'WEB-GRAPH-004', category: 'graph', roundId: round.roundId, name: 'route/DOM 锚点/资源计数对账：activeRoutes=远端路由数=DOM anchors；created-released=active（route/source/element）；诊断 routeCounters 与 app 计数一致，历史有界', ok, expected, actual, evidence: ev, severity: 'blocker', required: true });
    result[ok ? 'passed' : 'failed']++;
  }

  // ---- WEB-GRAPH-005: 200% remote gain + anchors muted-playing + route reason ok ----
  {
    const expected = { allRemotes: { level: 2, targetGain: 2, gainNodeValue: 2, reason: 'ok', anchorPaused: false, anchorMuted: true, playFailures: 0 } };
    const actual = {}; let ok = true;
    for (const c of entries) {
      if (!presentIds.includes(c.id)) continue;
      const tracks = c.graph?.remoteTracks || [];
      const cOk = tracks.length > 0 && tracks.every(t => t.level === 2 && t.targetGain === 2 && Math.abs((t.gainNodeValue ?? 0) - 2) < th.gainNodeTolerance && t.reason === 'ok' && t.anchorPaused === false && t.anchorMuted === true && (t.playFailures || 0) === 0);
      if (!cOk) ok = false;
      actual[c.name] = tracks.map(t => ({ peer: t.peerName, level: t.level, targetGain: t.targetGain, gain: t.gainNodeValue, reason: t.reason, anchorPaused: t.anchorPaused, anchorMuted: t.anchorMuted, playFailures: t.playFailures }));
    }
    await env.check({ id: 'WEB-GRAPH-005', category: 'gain', roundId: round.roundId, name: '全员远端成员 200%：targetGain=2、GainNode≈2、route reason=ok、锚点 muted 且 playing、无 playFailure', ok, expected, actual, evidence: ev, severity: 'blocker', required: true });
    result[ok ? 'passed' : 'failed']++;
  }

  // ---- WEB-PLAY-001: contexts / element events / transitions / sink / device changes ----
  {
    const expected = {}; const actual = {}; let ok = true;
    for (const c of entries) {
      const p = presentIds.includes(c.id);
      const pb = c.playback || {};
      const tr = pb.elementTransitions || {};
      const ee = pb.elementEvents || {};
      const anchors = pb.anchors || {};
      const expRoutes = p ? presentIds.length - 1 : 0;
      let checks;
      if (p) {
        checks = {
          inputRunning: pb.inputContextState === 'running', outputRunning: pb.outputState === 'running', outputCtxRunning: pb.outputContextState === 'running',
          eventsOk: ee.playing === expRoutes && ee.pause === 0 && ee.ended === 0 && ee.error === 0,
          transitionsZero: tr.pause === 0 && tr.resume === 0 && tr.currentlyPaused === 0 && (tr.activeRoutePauseCount ?? 0) === 0,
          noPlayFailures: (pb.playFailures || 0) === 0, noSinkError: pb.sinkError == null, noUnlock: pb.unlockRequired === false,
          deviceChangesZero: (pb.deviceChanges || 0) === 0,
          anchorsOk: anchors.total === expRoutes && anchors.paused === 0 && anchors.playing === expRoutes && anchors.muted === expRoutes,
          rtpErrorNull: (c.rtp?.error ?? null) === null,
        };
      } else {
        checks = {
          outputClosed: pb.outputState === 'closed', inputClosed: pb.inputContextState == null, outputCtxGone: pb.outputContextState == null,
          eventsOk: ee.playing === 0 && ee.pause === 0 && ee.ended === 0 && ee.error === 0,
          transitionsNotPaused: tr.currentlyPaused === 0 && (tr.activeRoutePauseCount ?? 0) === 0,
          noPlayFailures: (pb.playFailures || 0) === 0, noSinkError: pb.sinkError == null,
          anchorsEmpty: anchors.total === 0 && anchors.paused === 0,
          rtpErrorNull: (c.rtp?.error ?? null) === null,
        };
      }
      const cOk = Object.values(checks).every(Boolean);
      if (!cOk) ok = false;
      expected[c.name] = p ? { inputContextState: 'running', outputState: 'running', elementEvents: { playing: expRoutes, pause: 0, ended: 0, error: 0 }, elementTransitions: { pause: 0, resume: 0, currentlyPaused: 0 }, playFailures: 0, sinkError: null } : { outputState: 'closed', inputContextState: null, elementEvents: { playing: 0, pause: 0, ended: 0, error: 0 }, anchors: 0 };
      actual[c.name] = { inputContextState: pb.inputContextState, outputState: pb.outputState, outputContextState: pb.outputContextState, elementEvents: ee, elementTransitions: tr, routePauseCount: pb.routePauseCount, playFailures: pb.playFailures, sinkError: pb.sinkError, deviceChanges: pb.deviceChanges, unlockRequired: pb.unlockRequired, anchors, checks };
    }
    await env.check({ id: 'WEB-PLAY-001', category: 'playback', roundId: round.roundId, name: 'AudioContext/播放状态：present 客户端输入输出 running、元素全部 playing、pause/resume/currentPaused=0、无 playFailure/sinkError/deviceChange；left 客户端上下文关闭且无元素；基线无暂停', ok, expected, actual, evidence: ev, severity: 'blocker', required: true });
    result[ok ? 'passed' : 'failed']++;
  }

  // ---- WEB-RTP-001: inbound streams, fields/types, packetsLost=0 hard criterion, windowDelta shape ----
  {
    const expected = {}; const actual = {}; let ok = true;
    for (const c of entries) {
      const p = presentIds.includes(c.id);
      const expRoutes = p ? presentIds.length - 1 : 0;
      const rows = c.rtp?.inbound || [];
      const prev = prevMap.get(c.id);
      const issues = [];
      if ((c.rtp?.error ?? null) !== null) issues.push('rtp.error!=null');
      if (!c.rtp?.sdp || typeof c.rtp.sdp.audioLevelOffered !== 'boolean' || typeof c.rtp.sdp.audioLevelNegotiated !== 'boolean') issues.push('rtp.sdp missing');
      if (rows.length !== expRoutes) issues.push(`inbound.length=${rows.length}!=${expRoutes}`);
      const lost = rows.reduce((n, r) => n + (r.packetsLost || 0), 0);
      if (lost !== 0) issues.push(`packetsLost sum=${lost}`);
      for (const row of rows) {
        for (const k of REQUIRED_ROUND_INBOUND) if (!hasOwn(row, k)) issues.push(`missing ${k}`);
        if (!aliasPeer(row.peerName) || !aliasPeer(row.peerId)) issues.push('peer alias');
        if (row.trackKind !== 'mic') issues.push('trackKind!=mic');
        if (!(int(row.packetsReceived) && row.packetsReceived > 0)) issues.push('packetsReceived');
        if (!(int(row.packetsLost) && row.packetsLost === 0)) issues.push(`packetsLost=${row.packetsLost}`);
        if (!(int(row.bytesReceived) && row.bytesReceived > 0)) issues.push('bytesReceived');
        if (!(num(row.jitterMs) && row.jitterMs >= 0)) issues.push('jitterMs');
        const wd = row.windowDelta;
        const prevRow = prev ? findPrevInbound(prev, row) : null;
        const isNewStream = !!prev && !prevRow;
        if (wd == null) {
          if (!isNewStream) issues.push(`windowDelta null (ssrc=${row.ssrc ?? '?'})`);
        } else {
          for (const k of REQUIRED_WINDOW_DELTA) if (!num(wd[k])) issues.push(`windowDelta.${k}`);
          // jitterBufferDelayAvgMs window delta is null when the emitted-sample delta is 0 (result format §7.4).
          if (!hasOwn(wd, 'jitterBufferDelayAvgMs') || !(wd.jitterBufferDelayAvgMs === null || num(wd.jitterBufferDelayAvgMs))) issues.push('windowDelta.jitterBufferDelayAvgMs:type');
          if (wd.packetsLost !== 0) issues.push(`windowDelta.packetsLost=${wd.packetsLost}`);
          if (!(wd.packetsReceived > 0) || !(wd.bytesReceived > 0)) issues.push('windowDelta growth<=0');
        }
      }
      if (!p && rows.length !== 0) issues.push('left client has inbound rows');
      const cOk = issues.length === 0;
      if (!cOk) ok = false;
      expected[c.name] = { inboundStreams: expRoutes, requiredFields: true, packetsLost: 0, windowDelta: 'non-null for continuing streams; null allowed only for new streams after churn' };
      actual[c.name] = { inboundStreams: rows.length, totalPackets: rows.reduce((n, r) => n + (r.packetsReceived || 0), 0), totalBytes: rows.reduce((n, r) => n + (r.bytesReceived || 0), 0), packetsLost: lost, sdp: c.rtp?.sdp, windowDeltas: rows.map(r => ({ ssrc: r.ssrc ?? null, packets: r.windowDelta?.packetsReceived ?? null, lost: r.windowDelta?.packetsLost ?? null })), issues };
    }
    await env.check({ id: 'WEB-RTP-001', category: 'rtp', roundId: round.roundId, name: '每轮每客户端入站 RTP：流数=远端路由数、schema 3 规范字段齐全、别名化、packetsLost=0（累计与窗口增量）、窗口包/字节增长，SDP audioLevel 字段存在', ok, expected, actual, evidence: ev, severity: 'blocker', required: true });
    result[ok ? 'passed' : 'failed']++;
  }

  // ---- WEB-RTP-002: cumulative monotonic across rounds + window deltas vs previous round ----
  {
    const expected = {}; const actual = {}; let ok = true;
    for (const c of entries) {
      if (!presentIds.includes(c.id)) continue;
      const prev = prevMap.get(c.id);
      const rows = c.rtp?.inbound || [];
      const issues = [];
      const seq = c.diagnostics?.live?.sampling?.sequence ?? null;
      const prevSeq = prev?.diagnostics?.live?.sampling?.sequence ?? null;
      if (prev && num(seq) && num(prevSeq) && !(seq > prevSeq)) issues.push(`diagnostics sampling.sequence ${seq} not > previous ${prevSeq}`);
      if (!prev && num(seq) && seq < 2) issues.push(`round 1 sampling.sequence=${seq} (expected >=2 after seeded sample)`);
      const streamInfo = [];
      for (const row of rows) {
        const prevRow = prev ? findPrevInbound(prev, row) : null;
        const isNew = !!prev && !prevRow;
        const info = { ssrc: row.ssrc ?? null, peerName: row.peerName, newStream: isNew, packets: row.packetsReceived, deltaPackets: row.windowDelta?.packetsReceived ?? null };
        if (prevRow) {
          if (!(row.packetsReceived > prevRow.packetsReceived)) issues.push(`packetsReceived not increasing (ssrc=${row.ssrc})`);
          if (!(row.bytesReceived > prevRow.bytesReceived)) issues.push(`bytesReceived not increasing (ssrc=${row.ssrc})`);
          if (!(row.packetsLost >= prevRow.packetsLost)) issues.push(`packetsLost regressed (ssrc=${row.ssrc})`);
          if (!(row.concealedSamples >= prevRow.concealedSamples)) issues.push(`concealedSamples regressed (ssrc=${row.ssrc})`);
          if (!(row.silentConcealedSamples >= prevRow.silentConcealedSamples)) issues.push(`silentConcealedSamples regressed (ssrc=${row.ssrc})`);
          if (!row.windowDelta) issues.push(`continuing stream windowDelta null (ssrc=${row.ssrc})`);
          else if (!(row.windowDelta.packetsReceived > 0) || !(row.windowDelta.bytesReceived > 0)) issues.push(`continuing stream windowDelta growth<=0 (ssrc=${row.ssrc})`);
        } else if (!prev) {
          // Round 1: the harness seeded one diagnostics sample before round 1, so window deltas must be present.
          if (!row.windowDelta) issues.push(`round 1 windowDelta null (ssrc=${row.ssrc})`);
          else if (!(row.windowDelta.packetsReceived > 0) || !(row.windowDelta.bytesReceived > 0)) issues.push(`round 1 windowDelta growth<=0 (ssrc=${row.ssrc})`);
        } else {
          // New stream after leave/rejoin: windowDelta is allowed to be null on its first sample; cumulative must be >0.
          if (row.windowDelta && !(row.windowDelta.packetsReceived >= 0)) issues.push(`new stream windowDelta invalid (ssrc=${row.ssrc})`);
        }
        if (prev && row.windowDelta) {
          const prevDelta = prevRow?.windowDelta?.packetsReceived ?? 0;
          info.prevDeltaPackets = prevDelta;
        }
        streamInfo.push(info);
      }
      const cOk = issues.length === 0;
      if (!cOk) ok = false;
      expected[c.name] = { cumulativeMonotonic: true, windowDeltaFromPreviousRound: true, samplingSequenceAdvances: true };
      actual[c.name] = { sampling: { sequence: seq, previousSequence: prevSeq }, streams: streamInfo, issues };
    }
    await env.check({ id: 'WEB-RTP-002', category: 'rtp', roundId: round.roundId, name: '跨轮累计单调（packetsReceived/bytesReceived 严格增长，lost/concealed/silentConcealed 不回退）+ 窗口增量：延续流必须有正增量，仅重进新流首样本允许 null（不把首样本 null 当失败）', ok, expected, actual, evidence: ev.length ? [...ev, 'rounds/' + (prevRound?.roundId || '')] : ev, severity: 'blocker', required: true });
    result[ok ? 'passed' : 'failed']++;
  }

  // ---- WEB-RTP-003: jitter/JB/concealment recording + sanity caps; outbound mic evidence ----
  {
    const expected = {}; const actual = {}; let ok = true;
    for (const c of entries) {
      const p = presentIds.includes(c.id);
      const issues = [];
      const rows = c.rtp?.inbound || [];
      const outs = c.rtp?.outbound || [];
      const prev = prevMap.get(c.id);
      const obs = { concealedSamples: 0, silentConcealedSamples: 0, concealmentEvents: 0, maxJitterMs: 0, maxJitterBufferDelayAvgMs: 0 };
      for (const row of rows) {
        obs.concealedSamples += row.concealedSamples || 0; obs.silentConcealedSamples += row.silentConcealedSamples || 0; obs.concealmentEvents += row.concealmentEvents || 0;
        if (num(row.jitterMs)) { obs.maxJitterMs = Math.max(obs.maxJitterMs, row.jitterMs); if (row.jitterMs > th.jitterMsMax) issues.push(`jitterMs ${row.jitterMs} > ${th.jitterMsMax}`); } else issues.push('jitterMs not numeric');
        if (num(row.jitterBufferDelayAvgMs)) { obs.maxJitterBufferDelayAvgMs = Math.max(obs.maxJitterBufferDelayAvgMs, row.jitterBufferDelayAvgMs); if (row.jitterBufferDelayAvgMs <= 0 || row.jitterBufferDelayAvgMs > th.jitterBufferDelayAvgMsMax) issues.push(`jitterBufferDelayAvgMs ${row.jitterBufferDelayAvgMs} outside sanity cap`); } else issues.push('jitterBufferDelayAvgMs not numeric');
        if (!(num(row.jitterBufferDelayCumulativeSeconds) && row.jitterBufferDelayCumulativeSeconds > 0)) issues.push('jitterBufferDelay cumulative');
        if (!(int(row.jitterBufferEmittedCount) && row.jitterBufferEmittedCount > 0)) issues.push('jitterBufferEmittedCount');
        if (!(int(row.silentConcealedSamples) && row.silentConcealedSamples >= 0)) issues.push('silentConcealedSamples');
        if (!(int(row.concealmentEvents) && row.concealmentEvents >= 0)) issues.push('concealmentEvents');
        if (!(row.audioLevel === null || num(row.audioLevel))) issues.push('audioLevel type');
        if (row.windowDelta) {
          if (!(row.windowDelta.jitterBufferDelayAvgMs === null || num(row.windowDelta.jitterBufferDelayAvgMs))) issues.push('windowDelta.jitterBufferDelayAvgMs');
          if (!num(row.windowDelta.silentConcealedSamples) || row.windowDelta.silentConcealedSamples < 0) issues.push('windowDelta.silentConcealedSamples');
          if (!num(row.windowDelta.concealmentEvents) || row.windowDelta.concealmentEvents < 0) issues.push('windowDelta.concealmentEvents');
        }
      }
      const micRows = outs.filter(r => r.senderKind === 'mic');
      if (p) {
        if (!micRows.length) issues.push('outbound mic row missing');
        else {
          const m = micRows[0];
          if (!(int(m.packetsSent) && m.packetsSent > 0)) issues.push('mic packetsSent');
          if (!(int(m.bytesSent) && m.bytesSent > 0)) issues.push('mic bytesSent');
          if (m.targetBitrate !== 32000) issues.push(`mic targetBitrate=${m.targetBitrate}`);
          if (!(int(m.retransmittedPacketsSent) && m.retransmittedPacketsSent >= 0)) issues.push('mic retransmittedPacketsSent');
          if (!(int(m.nackCount) && m.nackCount >= 0)) issues.push('mic nackCount');
          const prevOut = prev ? findPrevOutbound(prev, m) : null;
          const isNewOut = !!prev && !prevOut;
          if (m.windowDelta == null) { if (!isNewOut) issues.push('mic windowDelta null'); }
          else if (prevOut && !(m.packetsSent > prevOut.packetsSent)) issues.push('mic packetsSent not increasing');
        }
        for (const o of outs) {
          if (o.senderKind !== 'mic' && o.senderKind != null && (o.packetsSent || 0) !== 0) issues.push(`dormant sender ${o.senderKind} sent ${o.packetsSent} packets`);
          // New senders created by a rejoin get null windowDelta on their first sample; continuing senders must have one.
          const prevOut = prev ? findPrevOutbound(prev, o) : null;
          const isNewOut = !!prev && !prevOut;
          if (o.windowDelta == null && !isNewOut) issues.push(`outbound row ${o.senderKind} windowDelta null`);
        }
        if (!c.rtp?.sdp) issues.push('sdp missing');
      } else {
        if (rows.length !== 0) issues.push('left client has inbound rows');
        if (outs.length !== 0) issues.push('left client has outbound rows');
      }
      const cOk = issues.length === 0;
      if (!cOk) ok = false;
      expected[c.name] = p ? { jitterMsMax: th.jitterMsMax, jitterBufferDelayAvgMsMax: th.jitterBufferDelayAvgMsMax, outboundMic: { packetsSent: '>0', bytesSent: '>0', targetBitrate: 32000 }, dormantSenders: '0 packets', concealment: 'recorded only (not hard-zero)' } : { inbound: 0, outbound: 0 };
      actual[c.name] = { observations: obs, outbound: outs.map(o => ({ sender: o.senderKind, packetsSent: o.packetsSent, bytesSent: o.bytesSent, targetBitrate: o.targetBitrate, retransmitted: o.retransmittedPacketsSent, nack: o.nackCount, deltaPackets: o.windowDelta?.packetsSent ?? null })), issues };
    }
    await env.check({ id: 'WEB-RTP-003', category: 'rtp', roundId: round.roundId, name: 'RTP 观测与出站对账：jitter/JB 在合理上界内、隐藏指标按规范字段如实记录（不硬编码 0，作为 Phase 3 标定输入）；出站 mic bytes/packets>0、targetBitrate=32000；空 sender 0 包；left 客户端无 RTP 行', ok, expected, actual, evidence: ev, severity: 'blocker', required: true });
    result[ok ? 'passed' : 'failed']++;
  }

  // ---- WEB-SIG-001: master RMS windows (20 x 150 ms) ----
  {
    const expected = { windowMs: th.masterWindowMs, windows: th.masterWindows, silentWindows: 0, meanRms: `>${th.masterMeanRmsMin}`, peak: `<${th.masterPeakMax}` };
    const actual = {}; let ok = true;
    for (const c of presentEntries) {
      const s = c.signal || {};
      const checks = {
        noMasterError: !s.masterError,
        windowMs: s.windowMs === th.masterWindowMs,
        windows: (s.windows || 0) >= th.masterWindows && (s.rmsList || []).length === s.windows,
        silentWindows: s.silentWindows === 0,
        meanRms: num(s.meanRms) && s.meanRms > th.masterMeanRmsMin,
        peak: num(s.peak) && s.peak > 0 && s.peak < th.masterPeakMax,
        tap: !!s.tap && s.tap.finalSource != null,
      };
      const cOk = Object.values(checks).every(Boolean);
      if (!cOk) ok = false;
      actual[c.name] = { windowMs: s.windowMs, windows: s.windows, silentWindows: s.silentWindows, meanRms: s.meanRms, minRms: s.minRms, maxRms: s.maxRms, peak: s.peak, quietThreshold: s.quietThreshold, tap: s.tap ? { finalSource: s.tap.finalSource, outputGuardPresent: s.tap.outputGuardPresent, finalNodeIsGuard: s.tap.finalNodeIsGuard, contextState: s.tap.contextState } : null, masterError: s.masterError || null, checks };
    }
    for (const c of leftEntries) {
      const s = c.signal || {};
      const cOk = (s.windows || 0) === 0 && (s.routeSignals || []).length === 0 && (s.routeMeasures || []).length === 0;
      if (!cOk) ok = false;
      actual[c.name] = { windows: s.windows ?? 0, routeSignals: (s.routeSignals || []).length, routeMeasures: (s.routeMeasures || []).length, note: 'left client: no output sampling' };
    }
    if (!presentEntries.length) actual.note = 'no present clients in round (release-only round): master sampling not applicable';
    await env.check({ id: 'WEB-SIG-001', category: 'gain', roundId: round.roundId, name: '每客户端 master 输出连续可听：≥20×150ms 采样窗、silentWindows=0、meanRms>0.02、peak<1.0（QA 只读 Analyser 接在既有最终输出节点，不改图）', ok, expected, actual, evidence: ev, severity: 'blocker', required: true });
    result[ok ? 'passed' : 'failed']++;
  }

  // ---- WEB-SIG-002: routeSignals (aliased) + per-route analysed RMS vs speaker roles ----
  {
    const expected = {}; const actual = {}; let ok = true;
    for (const c of entries) {
      if (!presentIds.includes(c.id)) continue;
      const s = c.signal || {};
      const expectedRemotes = presentIds.filter(id => id !== c.id).map(id => nameOf(env, id));
      const expectedSpeakers = expectedRemotes.filter(n => talkerNames.includes(n));
      const expectedQuiet = expectedRemotes.filter(n => !talkerNames.includes(n));
      const sigs = s.routeSignals || [];
      const measures = s.routeMeasures || [];
      const issues = [];
      if (sigs.length !== expectedRemotes.length) issues.push(`routeSignals.length=${sigs.length}!=${expectedRemotes.length}`);
      for (const sig of sigs) {
        if (!aliasPeer(sig.peerName) || !aliasRoute(sig.routeId)) issues.push('routeSignal alias');
        if (sig.kind !== 'mic') issues.push('routeSignal kind');
        if (!(num(sig.rms) && num(sig.peak) && num(sig.rmsDb))) issues.push('routeSignal numbers');
        if (sig.speaking === true && !(num(sig.rms) && sig.rms > th.talkerRouteRmsMin)) issues.push(`speaking signal rms ${sig.rms}`);
        if (sig.speaking === false && !(num(sig.rms) && sig.rms < th.quietRouteRmsMax)) issues.push(`quiet signal rms ${sig.rms}`);
      }
      const speakingSignals = sigs.filter(x => x.speaking === true).length;
      const quietSignals = sigs.filter(x => x.speaking === false).length;
      if (speakingSignals !== expectedSpeakers.length) issues.push(`speaking count=${speakingSignals}!=${expectedSpeakers.length}`);
      if (quietSignals !== expectedQuiet.length) issues.push(`quiet count=${quietSignals}!=${expectedQuiet.length}`);
      const measureNames = measures.map(m => m.name).sort();
      if (JSON.stringify(measureNames) !== JSON.stringify([...expectedRemotes].sort())) issues.push(`routeMeasures names mismatch (${measureNames.join(',')})`);
      for (const m of measures) {
        if (!m.ok) { issues.push(`routeMeasure ${m.name} failed: ${m.error || 'unknown'}`); continue; }
        if (Math.abs((m.gainValue ?? 0) - 2) >= th.gainNodeTolerance) issues.push(`routeMeasure ${m.name} gain=${m.gainValue}`);
        if (m.contextState !== 'running') issues.push(`routeMeasure ${m.name} ctx=${m.contextState}`);
        if (expectedSpeakers.includes(m.name) && !(m.rms > th.talkerRouteRmsMin)) issues.push(`talker ${m.name} rms=${m.rms} <= ${th.talkerRouteRmsMin}`);
        if (expectedQuiet.includes(m.name) && !(m.rms < th.quietRouteRmsMax)) issues.push(`quiet ${m.name} rms=${m.rms} >= ${th.quietRouteRmsMax}`);
      }
      const cOk = issues.length === 0;
      if (!cOk) ok = false;
      expected[c.name] = { remotes: expectedRemotes, speakers: expectedSpeakers.length, quiet: expectedQuiet.length, talkerRouteRmsMin: th.talkerRouteRmsMin, quietRouteRmsMax: th.quietRouteRmsMax, routeSignalsAliased: true };
      actual[c.name] = { speakingSignals, quietSignals, routeSignals: sigs.map(x => ({ peer: x.peerName, route: x.routeId, speaking: x.speaking, rms: x.rms, peak: x.peak })), routeMeasures: measures.map(m => ({ name: m.name, ok: m.ok, rms: m.rms, peak: m.peak, gain: m.gainValue, error: m.error || null })), issues };
    }
    for (const c of leftEntries) {
      const s = c.signal || {};
      if ((s.routeSignals || []).length !== 0 || (s.routeMeasures || []).length !== 0) { ok = false; actual[c.name] = { routeSignals: (s.routeSignals || []).length, routeMeasures: (s.routeMeasures || []).length }; }
    }
    await env.check({ id: 'WEB-SIG-002', category: 'gain', roundId: round.roundId, name: '路由信号与角色一致：每路 4 条（按房间成员）、说话者路由 RMS>0.02、近静音路由 RMS<0.02、speaking 高亮计数匹配、别名化 routeSignals、每路 tap 测量 gain≈2', ok, expected, actual, evidence: ev, severity: 'blocker', required: true });
    result[ok ? 'passed' : 'failed']++;
  }

  return result;
}

// ---------------------------------------------------------------------------
// checkReleaseRound: final all-client leave round assertions.
// Requires the preceding round in env.result.rounds to be the last active round.
// ---------------------------------------------------------------------------
export async function checkReleaseRound(env, round, opts = {}) {
  const presentIds = resolveIds(env, opts.present || round.extra?.present || []);
  const leftIds = resolveIds(env, opts.left || round.extra?.left || env.clientIds);
  const gc = opts.gc || env._gcAudit;
  const leave = opts.leave || null;
  const prevRound = prevRoundOf(env, round);
  const prevMap = prevRound ? clientMap(prevRound) : new Map();
  const entries = round.clients || [];
  const ev = [`rounds/${round.roundId}`];
  const out = { passed: 0, failed: 0 };

  // ---- WEB-RES-002: route/source/element/output counters reconciled to zero vs last active round ----
  {
    const expected = {}; const actual = {}; let ok = entries.length === env.clientIds.length;
    for (const c of entries) {
      const prev = prevMap.get(c.id);
      const g = c.graph || {};
      const cnt = g.counters || {};
      const issues = [];
      if (!prev) { issues.push('no preceding active round'); }
      else {
        const pg = prev.graph || {}, pc = pg.counters || {};
        const expCreate = pc.routesCreated;
        const expReleased = pc.routesReleased + (pg.activeRoutes || 0);
        const expSrcCreate = pc.sourcesCreated;
        const expSrcRelease = pc.sourcesReleased + (pg.routeSources || 0);
        const expElCreate = pc.elementsCreated;
        const expElRelease = pc.elementsReleased + (pg.activeRoutes || 0);
        const expClose = pc.outputCloseCount + (prev.playback?.outputState === 'running' ? 1 : 0);
        if (cnt.routesCreated !== expCreate) issues.push(`routesCreated ${cnt.routesCreated}!=${expCreate}`);
        if (cnt.routesReleased !== expReleased) issues.push(`routesReleased ${cnt.routesReleased}!=${expReleased}`);
        if (cnt.sourcesCreated !== expSrcCreate) issues.push(`sourcesCreated ${cnt.sourcesCreated}!=${expSrcCreate}`);
        if (cnt.sourcesReleased !== expSrcRelease) issues.push(`sourcesReleased ${cnt.sourcesReleased}!=${expSrcRelease}`);
        if (cnt.elementsCreated !== expElCreate) issues.push(`elementsCreated ${cnt.elementsCreated}!=${expElCreate}`);
        if (cnt.elementsReleased !== expElRelease) issues.push(`elementsReleased ${cnt.elementsReleased}!=${expElRelease}`);
        if (cnt.outputCreateCount !== pc.outputCreateCount) issues.push(`outputCreateCount ${cnt.outputCreateCount}!=${pc.outputCreateCount}`);
        if (cnt.outputCloseCount !== expClose) issues.push(`outputCloseCount ${cnt.outputCloseCount}!=${expClose}`);
        expected[c.name] = { routes: `${expCreate}/${expReleased}/0`, sources: `${expSrcCreate}/${expSrcRelease}/0`, elements: `${expElCreate}/${expElRelease}/0`, outputCreateClose: `${pc.outputCreateCount}/${expClose}` };
      }
      if (g.activeRoutes !== 0) issues.push(`activeRoutes=${g.activeRoutes}`);
      if ((g.remoteTracks || []).length !== 0) issues.push('remoteTracks remain');
      if (g.domAnchors !== 0 || g.activeAudioElements !== 0) issues.push(`domAnchors=${g.domAnchors}`);
      if ((g.routeIds || []).length !== 0) issues.push('routeIds remain');
      if ((g.routeSignals || []).length !== 0) issues.push('routeSignals remain');
      if (cnt.routesCreated - cnt.routesReleased !== 0) issues.push('route counters not zero');
      if (cnt.sourcesCreated - cnt.sourcesReleased !== 0) issues.push('source counters not zero');
      if (cnt.elementsCreated - cnt.elementsReleased !== 0) issues.push('element counters not zero');
      if (c.playback?.outputState !== 'closed') issues.push(`outputState=${c.playback?.outputState}`);
      if ((c.rtp?.inbound || []).length !== 0 || (c.rtp?.outbound || []).length !== 0) issues.push('RTP rows remain');
      const cOk = issues.length === 0;
      if (!cOk) ok = false;
      actual[c.name] = { activeRoutes: g.activeRoutes, domAnchors: g.domAnchors, routeSignals: (g.routeSignals || []).length, counters: { routes: `${cnt.routesCreated}/${cnt.routesReleased}/${g.activeRoutes}`, sources: `${cnt.sourcesCreated}/${cnt.sourcesReleased}/${g.routeSources}`, elements: `${cnt.elementsCreated}/${cnt.elementsReleased}/${g.activeElements}`, outputCreateClose: `${cnt.outputCreateCount}/${cnt.outputCloseCount}` }, recentRoutes: (g.recentRoutes || []).slice(-5), issues };
    }
    await env.check({ id: 'WEB-RES-002', category: 'release', roundId: round.roundId, name: '全员真实 leave 后：route/Source/Element 创建/释放对账并归零，active=0、DOM 锚点=0、routeSignals=0、输出上下文=closed；相对上一活跃轮 deleted=活跃数', ok, expected, actual, evidence: [...ev, `rounds/${prevRound?.roundId || ''}`], severity: 'blocker', required: true });
    out[ok ? 'passed' : 'failed']++;
  }

  // ---- WEB-RES-003: GC audit zero alive route sources/gains/contexts ----
  if (gc) {
    const ga = assessGcAudit(gc);
    const missingClients = env.clientIds.filter(id => !gc.clients?.[id]);
    const ok = ga.ok && missingClients.length === 0;
    await env.check({
      id: 'WEB-RES-003', category: 'release', roundId: round.roundId,
      name: '全员 leave 后 GC 审计（HeapProfiler + queryObjects + WeakRef）：0 个非 closed 应用 AudioContext、0 个存活 route Source/Gain/输出链节点、0 DOM 锚点/路由；Chrome 对已关闭输入 AudioWorklet 上下文的包装对象保留 ≤ 已创建输入上下文数（最小页面探针证实，仅记录，不算泄漏）',
      ok, expected: { ...ga.expected, missingClients: 0 }, actual: { perClient: ga.actual, issues: ga.issues, missingClients, knownChromeAudioWorkletRetention: ga.knownChromeAudioWorkletRetention },
      evidence: ['cleanup.gcAudit', 'artifacts/chrome-audioworklet-gc-probe.json', ...ev], severity: 'blocker', required: true,
    });
    out[ok ? 'passed' : 'failed']++;
  } else {
    await env.check({ id: 'WEB-RES-003', category: 'release', roundId: round.roundId, name: '全员 leave 后 GC 审计：Source/Gain/AudioContext 存活=0', ok: false, expected: { gc: 'collected' }, actual: { gc: 'missing' }, evidence: ev, severity: 'blocker', required: true });
    out.failed++;
  }

  // ---- WEB-RES-004: all clients really left, home UI / contexts / liveTracks ----
  {
    const VALID_REASONS = ['leave', 'member-left', 'removed', 'track-ended'];
    const expected = { allLeft: true, clients: env.clientIds.length, perClient: { endReasonsSubsetOf: VALID_REASONS, historyNonEmpty: true }, atLeastOneClientWithLeaveEndReason: true };
    const actual = {}; let ok = entries.length === env.clientIds.length && (leave ? leave.allLeft === true : true);
    let anyLeaveReason = false;
    for (const c of entries) {
      const sess = c.extra?.session || {};
      const g = c.graph || {};
      const issues = [];
      const endReasons = (g.recentRoutes || []).map(r => r.endReason);
      if (c.extra?.status !== 'left' || c.extra?.present !== false) issues.push('extra.status!=left');
      if (sess.inRoom !== false || sess.hasSelf !== false || (sess.peerCount ?? 0) !== 0) issues.push('session still in room');
      if (g.liveTracks && (g.liveTracks.mic || g.liveTracks.screen || g.liveTracks.sound)) issues.push('liveTracks still true');
      // The last client to leave may only see member-left/removed for its routes
      // (its peers left first), so history validity is per-reason, not "must be leave".
      if (!endReasons.length) issues.push('release history empty');
      if (!endReasons.every(r => VALID_REASONS.includes(r))) issues.push(`unexpected endReason (${[...new Set(endReasons)].join(',')})`);
      if (endReasons.includes('leave')) anyLeaveReason = true;
      if (c.playback?.outputState !== 'closed') issues.push('output not closed');
      if (c.extra?.page && (c.extra.page.roomVisible === true || c.extra.page.homeVisible === false)) issues.push('UI not back on home');
      const cOk = issues.length === 0;
      if (!cOk) ok = false;
      actual[c.name] = { status: c.extra?.status, inRoom: sess.inRoom, peerCount: sess.peerCount, liveTracks: g.liveTracks, outputState: c.playback?.outputState, homeVisible: c.extra?.page?.homeVisible, recentEndReasons: endReasons, issues };
    }
    if (!anyLeaveReason) { ok = false; actual._issues = ['no client recorded a leave endReason in release history']; }
    actual._leaveAnyLeaveReason = anyLeaveReason;
    if (leave) actual._leave = { leftCount: leave.leftCount, allLeft: leave.allLeft, errors: (leave.clients || []).filter(c => c.error).map(c => ({ clientId: c.clientId, error: c.error })) };
    await env.check({ id: 'WEB-RES-004', category: 'release', roundId: round.roundId, name: '全员真实点击 #leave 后回到首页：无房间/无 self/无 peers、liveTracks 全 false、输出上下文 closed；释放历史非空且 endReason 均为合法值（leave/member-left/removed/track-ended），且至少一个客户端记录了 leave（最后离开者可能只记录 member-left）', ok, expected, actual, evidence: ev, severity: 'blocker', required: true });
    out[ok ? 'passed' : 'failed']++;
  }

  return out;
}

export default { DEFAULT_THRESHOLDS, THRESHOLD_PROVENANCE, checkBaselineRound, checkReleaseRound };
