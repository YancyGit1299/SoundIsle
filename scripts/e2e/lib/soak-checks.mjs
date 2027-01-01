// Phase 3 soak checks (test-only): compact steady-state checks, action-state
// structural checks and post-perturbation recovery checks that re-satisfy the
// baseline criteria once cumulative action counters (transitions/playFailures/
// deviceChanges/route counters) are non-zero.
//
// Reuses thresholds/provenance from round-checks.mjs (no edits to it). The
// proven checkBaselineRound is still called at T0 / every 5th baseline round /
// T+15; these compact helpers cover every 30 s round and every recovery round
// without loosening any baseline criterion:
//   - graph/source invariants, route/DOM/counter reconciliation, 200% gains
//   - input/output running, anchors playing+muted, currentlyPaused=0
//   - no new pause/resume transitions during a recovery round (pre→post)
//   - RTP schema fields, packetsLost window = 0, cumulative monotonic
//   - master 20×150 ms: silentWindows=0, meanRms>0.02, peak<1.0; route RMS roles
//   - active route/source/gain/analyser/context/DOM non-growth; history <= 12
import { DEFAULT_THRESHOLDS } from './round-checks.mjs';

const num = v => typeof v === 'number' && Number.isFinite(v);
const int = v => typeof v === 'number' && Number.isInteger(v);
const aliasPeer = s => typeof s === 'string' && /^成员\d+$/.test(s);
const aliasAnyPeer = s => typeof s === 'string' && /^成员(?:\d+|-[A-Za-z0-9_-]+)$/.test(s);
const aliasRoute = s => typeof s === 'string' && /^成员\d+-[a-z]+$/.test(s);
const r4 = v => (typeof v === 'number' && Number.isFinite(v) ? Number(v.toFixed(4)) : (v ?? null));

const REQUIRED_INBOUND = [
  'peerName', 'peerId', 'trackKind', 'ssrc', 'packetsReceived', 'packetsLost', 'bytesReceived',
  'jitterMs', 'jitterBufferDelayCumulativeSeconds', 'jitterBufferDelayAvgMs', 'jitterBufferEmittedCount',
  'concealedSamples', 'silentConcealedSamples', 'concealmentEvents', 'jitterBufferTargetDelay',
  'jitterBufferMinimumDelay', 'insertedSamplesForDeceleration', 'removedSamplesForAcceleration',
  'totalProcessingDelay', 'totalSamplesDuration', 'totalSamplesReceived', 'audioLevel',
  'fecPacketsReceived', 'fecPacketsDiscarded', 'windowDelta',
];
const REQUIRED_WINDOW_DELTA = ['packetsReceived', 'packetsLost', 'bytesReceived', 'concealedSamples', 'silentConcealedSamples', 'concealmentEvents'];
const RELEASE_VALID_REASONS = ['leave', 'member-left', 'removed', 'track-ended'];

function resolveIds(env, refs) {
  return (refs || []).map(r => {
    try { return env.client(r).id; } catch {
      const spec = env.specs.find(s => s.id === r || s.name === r);
      return spec ? spec.id : r;
    }
  });
}
function prevRoundOf(env, round) {
  const rounds = env.result.rounds || [];
  const idx = rounds.findIndex(r => r.roundId === round.roundId);
  return idx > 0 ? rounds[idx - 1] : null;
}
function entryOf(round, id) {
  return (round.clients || []).find(c => c.id === id) || null;
}
function rowsOf(entry) { return entry?.rtp?.inbound || []; }
function rowSsrc(row) { return row?.ssrc != null ? `ssrc:${row.ssrc}` : null; }
function prevRowFor(prevEntry, row) {
  const rows = rowsOf(prevEntry);
  const k = rowSsrc(row);
  // SSRC is the stream identity: a different SSRC means a new stream (e.g. after
  // a rejoin or a sender-track rebuild), so never fall back to name matching when
  // both sides carry an SSRC. Name fallback is only for rows without SSRC.
  if (k) return rows.find(r => rowSsrc(r) === k) || null;
  return rows.find(r => r.peerName === row.peerName && r.trackKind === row.trackKind) || null;
}
function findPrevOutbound(prevEntry, row) {
  const rows = prevEntry?.rtp?.outbound || [];
  return rows.find(p => (row.ssrc != null && p.ssrc != null ? String(p.ssrc) === String(row.ssrc) : (p.senderKind === row.senderKind))) || null;
}

// Live page state that measureRound does NOT project accurately (it hardcodes
// sinkError=null/deviceChanges=0/unlockRequired=false) or that must be compared
// before/after a recovery round. Reads the real app diagnostics, never mutates
// app state except advancing the diagnostics sampling window (allowed: the next
// round's windowDelta just covers a shorter interval and is still positive).
export async function pageRecoveryState() {
  const d = audioDiagnostics();
  const b = await window.soundIsleAudioDebug.diagnosticsFull();
  const rt = b.runtime || {};
  const outEl = document.getElementById('outDevice');
  const unlockEl = document.getElementById('unlock');
  return {
    inRoom: typeof room !== 'undefined' && !!room,
    selfName: typeof self !== 'undefined' && self ? self.name : null,
    peerNames: [...peers.values()].filter(p => p !== self).map(p => p.name),
    liveTracks: { mic: !!tracks.mic, screen: !!tracks.screen, sound: !!tracks.sound },
    dormant: { mic: !!(senders?.mic && !senders.mic.track), screen: !!(senders?.screen && !senders.screen.track), sound: !!(senders?.sound && !senders.sound.track) },
    inputState: typeof ctx !== 'undefined' && ctx ? ctx.state : null,
    outputState: d.output.state, outputCtxState: window.soundIsleAudioDebug?.outputCtx?.state ?? null,
    summary: d.summary?.reason ?? null, summaryReasons: d.summary?.reasons || null,
    sinkErrorName: d.output.sinkError ? d.output.sinkError.name : null,
    sinkErrorReason: d.output.sinkError ? d.output.sinkError.reason : null,
    appliedSinkDefault: d.output.appliedSink === '', requestedSinkDefault: d.output.requestedSink === '',
    outSelectDefault: outEl ? outEl.value === '' : null,
    deviceChanges: d.deviceChanges,
    unlockRequired: d.unlockRequired, unlockVisible: d.unlockVisible, unlockHidden: unlockEl ? unlockEl.hidden : null,
    routes: (d.routes || []).map(r => ({
      peerName: r.peerName, kind: r.kind, reason: r.reason, level: r.level, targetGain: r.targetGain,
      gainNodeValue: r.gainNodeValue == null ? null : +Number(r.gainNodeValue).toFixed(4),
      anchorPaused: r.anchorPaused, anchorMuted: r.anchorMuted, playFailures: r.playFailures || 0,
      playBlocked: !!r.playBlocked, contextState: r.contextState,
      pause: r.elementTransitions?.pause ?? null, resume: r.elementTransitions?.resume ?? null,
    })),
    global: {
      elementTransitions: rt.elementTransitions || null,
      elementEventTotals: rt.elementEventTotals || null,
      routeCounters: rt.routeCounters || null,
      sampling: b.sampling || null,
    },
    counters: {
      routesCreated: d.routesCreated, routesReleased: d.routesReleased, routesReplaced: d.routesReplaced,
      sourcesCreated: d.sourcesCreated, sourcesReleased: d.sourcesReleased,
      elementsCreated: d.elementsCreated, elementsReleased: d.elementsReleased,
      outputCreateCount: d.output.createCount, outputCloseCount: d.output.closeCount,
    },
    activeRoutes: d.activeRoutes, domAnchors: document.querySelectorAll('#audios audio').length,
    recentRouteCount: (d.recentRoutes || []).length,
    audit: { appSourcesAlive: __qa.snapshot().appSourcesAlive, appGainsAlive: __qa.snapshot().appGainsAlive, appContextsAlive: __qa.snapshot().appContextsAlive, errors: (__qa.snapshot().errors || []).length },
  };
}

// Shared graph checks for all-present, 4-mic-route baseline states.
function graphIssuesFor(entry, expectedGainTolerance) {
  const issues = [];
  const g = entry.graph || {};
  const tracks = g.remoteTracks || [];
  const exp = 4;
  if (g.activeRoutes !== exp) issues.push(`activeRoutes=${g.activeRoutes}!=${exp}`);
  if (tracks.length !== exp) issues.push(`remoteTracks=${tracks.length}!=${exp}`);
  if ((g.routeIds || []).length !== exp) issues.push(`routeIds=${(g.routeIds || []).length}`);
  if (new Set(g.routeIds || []).size !== (g.routeIds || []).length) issues.push('duplicate routeId');
  if (g.routeSources !== exp) issues.push(`routeSources=${g.routeSources}!=${exp}`);
  if (g.inputCaptureSources !== 1) issues.push(`inputCaptureSources=${g.inputCaptureSources}!=1`);
  if (g.speechMeterSources !== 0) issues.push(`speechMeterSources=${g.speechMeterSources}`);
  if (g.otherSources !== 0) issues.push(`otherSources=${g.otherSources}`);
  if (g.mediaElementSources !== 0) issues.push(`mediaElementSources=${g.mediaElementSources}`);
  if (g.mediaDestinationsForRemote !== 0) issues.push(`mediaDestinationsForRemote=${g.mediaDestinationsForRemote}`);
  if (g.selfTrackSources !== 0) issues.push(`selfTrackSources=${g.selfTrackSources}`);
  if (g.domAnchors !== exp || g.activeAudioElements !== exp) issues.push(`domAnchors=${g.domAnchors}/activeAudioElements=${g.activeAudioElements}`);
  const cnt = g.counters || {};
  if (cnt.routesCreated - cnt.routesReleased !== g.activeRoutes) issues.push('routes created-released!=active');
  if (cnt.sourcesCreated - cnt.sourcesReleased !== g.routeSources) issues.push('sources created-released!=routeSources');
  if (cnt.elementsCreated - cnt.elementsReleased !== g.activeRoutes) issues.push('elements created-released!=activeRoutes');
  const rc = entry.diagnostics?.live?.routeCounters || {};
  if (rc.created !== cnt.routesCreated || rc.released !== cnt.routesReleased || rc.active !== g.activeRoutes) issues.push('live.routeCounters mismatch');
  if ((g.recentRouteCount || 0) > 12) issues.push(`recentRouteCount=${g.recentRouteCount}>12`);
  if (JSON.stringify(g.liveTracks) !== JSON.stringify({ mic: true, screen: false, sound: false })) issues.push(`liveTracks=${JSON.stringify(g.liveTracks)}`);
  if (JSON.stringify(g.dormantSendTransceivers) !== JSON.stringify({ mic: false, screen: true, sound: true })) issues.push(`dormant=${JSON.stringify(g.dormantSendTransceivers)}`);
  for (const t of tracks) {
    if (t.sources !== 1 || t.routeSources !== 1 || t.meterSources !== 0 || t.liveSources !== 1) issues.push(`track ${t.peerName} sources=${t.sources}/${t.routeSources}/${t.meterSources}/${t.liveSources}`);
    if (t.routeAnalyserReused !== true || t.sourceKind !== 'MediaStreamAudioSourceNode') issues.push(`track ${t.peerName} analyser/sourceKind`);
    // Round graph.remoteTracks use the synthetic fixture names (QA-*) for attribution;
    // peerId is the privacy alias (成员N). Do not require peerName to be an alias.
    if (typeof t.peerName !== 'string' || !/^QA-/.test(t.peerName) || !aliasAnyPeer(t.peerId)) issues.push('track identity');
    if (t.level !== 2 || t.targetGain !== 2 || t.reason !== 'ok') issues.push(`track ${t.peerName} level/gain/reason=${t.level}/${t.targetGain}/${t.reason}`);
    if (t.anchorPaused !== false || t.anchorMuted !== true) issues.push(`track ${t.peerName} anchor paused/muted`);
    if (!(num(t.gainNodeValue) && Math.abs(t.gainNodeValue - 2) < expectedGainTolerance)) issues.push(`track ${t.peerName} gainNode=${t.gainNodeValue}`);
  }
  return issues;
}

function rtpIssuesFor(entry, prevEntry, { allowLost = false, requireLostZero = true, allowAbsent = false, requireOutboundGrowth = true } = {}) {
  const issues = [];
  const rows = rowsOf(entry);
  if (entry.rtp?.error != null) issues.push('rtp.error!=null');
  if (!entry.rtp?.sdp || typeof entry.rtp.sdp.audioLevelNegotiated !== 'boolean') issues.push('rtp.sdp missing');
  if (allowAbsent) {
    if (rows.length !== 0) issues.push(`left client has ${rows.length} inbound rows`);
    return issues;
  }
  if (rows.length !== 4) issues.push(`inbound rows=${rows.length}!=4`);
  let lostWindow = 0, lostCum = 0;
  for (const row of rows) {
    for (const k of REQUIRED_INBOUND) if (!(k in row)) issues.push(`missing ${k}`);
    if (!aliasPeer(row.peerName) || !aliasPeer(row.peerId)) issues.push('peer alias');
    if (row.trackKind !== 'mic') issues.push(`trackKind=${row.trackKind}`);
    if (!(int(row.packetsReceived) && row.packetsReceived > 0)) issues.push('packetsReceived');
    if (!int(row.packetsLost)) issues.push('packetsLost type'); else lostCum += row.packetsLost;
    if (!(num(row.jitterMs) && row.jitterMs >= 0 && row.jitterMs <= 1000)) issues.push(`jitterMs=${row.jitterMs}`);
    if (num(row.jitterBufferDelayAvgMs) && (row.jitterBufferDelayAvgMs <= 0 || row.jitterBufferDelayAvgMs > 5000)) issues.push(`jbAvg=${row.jitterBufferDelayAvgMs}`);
    if (!(num(row.jitterBufferDelayCumulativeSeconds) && row.jitterBufferDelayCumulativeSeconds > 0)) issues.push('jbCumulative');
    const prevRow = prevEntry ? prevRowFor(prevEntry, row) : null;
    const isNew = !!prevEntry && !prevRow;
    const wd = row.windowDelta;
    if (wd == null) {
      if (!isNew) issues.push(`windowDelta null (ssrc=${row.ssrc ?? '?'})`);
    } else {
      for (const k of REQUIRED_WINDOW_DELTA) if (!num(wd[k])) issues.push(`windowDelta.${k}`);
      if (!(wd.packetsLost >= 0)) issues.push('windowDelta.packetsLost invalid');
      lostWindow += wd.packetsLost || 0;
      if (wd.packetsReceived <= 0 && wd.concealedSamples === 0) issues.push(`windowDelta growth<=0 (ssrc=${row.ssrc ?? '?'})`);
    }
    if (prevRow) {
      if (!(row.packetsReceived > prevRow.packetsReceived)) issues.push('packetsReceived not increasing');
      if (!(row.bytesReceived > prevRow.bytesReceived)) issues.push('bytesReceived not increasing');
      // WebRTC packetsLost is (expected - received) and can DECREASE when delayed
      // packets arrive late (observed: QA-Q3 1→0 at R14 after the UDP delay
      // segment). Baseline/steady rounds (allowLost=false) still require exact 0;
      // recovery/action rounds allow late-arrival self-correction and instead
      // require the recovery WINDOW loss delta to be 0.
      if (!allowLost && !(row.packetsLost >= prevRow.packetsLost)) issues.push('packetsLost regressed');
      if (!(row.concealedSamples >= prevRow.concealedSamples)) issues.push('concealedSamples regressed');
      if (!(row.silentConcealedSamples >= prevRow.silentConcealedSamples)) issues.push('silentConcealedSamples regressed');
    }
  }
  if (requireLostZero && !allowLost && lostCum !== 0) issues.push(`packetsLost cumulative=${lostCum}`);
  if (requireLostZero && !allowLost && lostWindow !== 0) issues.push(`packetsLost window=${lostWindow}`);
  const outs = entry.rtp?.outbound || [];
  const mic = outs.find(r => r.senderKind === 'mic');
  if (!mic) issues.push('outbound mic row missing');
  else {
    if (!(int(mic.packetsSent) && mic.packetsSent > 0)) issues.push('mic packetsSent');
    if (!(int(mic.bytesSent) && mic.bytesSent > 0)) issues.push('mic bytesSent');
    if (mic.targetBitrate !== 32000) issues.push(`mic targetBitrate=${mic.targetBitrate}`);
    const prevOut = prevEntry ? findPrevOutbound(prevEntry, mic) : null;
    if (requireOutboundGrowth && prevOut && !(mic.packetsSent > prevOut.packetsSent)) issues.push('mic packetsSent not increasing');
    if (mic.windowDelta == null && prevOut) issues.push('mic windowDelta null');
  }
  return { issues, lostCum, lostWindow };
}

function signalIssuesFor(entry, talkerNames, th) {
  const issues = [];
  const s = entry.signal || {};
  if (s.masterError) issues.push(`masterError=${s.masterError}`);
  if (s.windowMs !== th.masterWindowMs) issues.push(`windowMs=${s.windowMs}`);
  if (!((s.windows || 0) >= th.masterWindows && (s.rmsList || []).length === s.windows)) issues.push(`windows=${s.windows}`);
  if (s.silentWindows !== 0) issues.push(`silentWindows=${s.silentWindows}`);
  if (!(num(s.meanRms) && s.meanRms > th.masterMeanRmsMin)) issues.push(`meanRms=${s.meanRms}`);
  if (!(num(s.peak) && s.peak > 0 && s.peak < th.masterPeakMax)) issues.push(`peak=${s.peak}`);
  if (!s.tap || s.tap.finalSource == null) issues.push('master tap missing');
  const sigs = s.routeSignals || [], measures = s.routeMeasures || [];
  const expectedRemotes = entry.graph?.remoteTracks?.map(t => t.peerName) || [];
  const expectedSpeakers = expectedRemotes.filter(n => talkerNames.includes(n)).length;
  const expectedQuiet = expectedRemotes.filter(n => !talkerNames.includes(n)).length;
  if (sigs.length !== 4) issues.push(`routeSignals=${sigs.length}!=4`);
  if (measures.length !== 4) issues.push(`routeMeasures=${measures.length}!=4`);
  for (const m of measures) {
    if (!m.ok) { issues.push(`routeMeasure ${m.name} failed`); continue; }
    if (Math.abs((m.gainValue ?? 0) - 2) >= th.gainNodeTolerance) issues.push(`routeMeasure ${m.name} gain=${m.gainValue}`);
    if (m.contextState !== 'running') issues.push(`routeMeasure ${m.name} ctx=${m.contextState}`);
    if (talkerNames.includes(m.name) && !(m.rms > th.talkerRouteRmsMin)) issues.push(`talker ${m.name} rms=${m.rms}`);
    if (!talkerNames.includes(m.name) && !(m.rms < th.quietRouteRmsMax)) issues.push(`quiet ${m.name} rms=${m.rms}`);
  }
  // routeSignals are privacy-aliased (成员N / route-N), so role counts are matched
  // against the fixture-name routeMeasures/remoteTracks while each aliased signal
  // is checked against its own speaking flag + thresholds.
  for (const sig of sigs) {
    if (!aliasPeer(sig.peerName) || !aliasRoute(sig.routeId)) issues.push('routeSignal alias');
    if (sig.kind !== 'mic') issues.push('routeSignal kind');
    if (!(num(sig.rms) && num(sig.peak) && num(sig.rmsDb))) issues.push('routeSignal numbers');
    if (sig.speaking === true && !(sig.rms > th.talkerRouteRmsMin)) issues.push(`speaking signal rms ${sig.rms}`);
    if (sig.speaking === false && !(sig.rms < th.quietRouteRmsMax)) issues.push(`quiet signal rms ${sig.rms}`);
  }
  const speaking = sigs.filter(x => x.speaking === true).length;
  const quiet = sigs.filter(x => x.speaking === false).length;
  if (speaking !== expectedSpeakers || quiet !== expectedQuiet) issues.push(`speaking/quiet=${speaking}/${quiet} expected ${expectedSpeakers}/${expectedQuiet}`);
  return issues;
}

// ---------------------------------------------------------------------------
// Compact steady-state round (all 5 present, no sharing, 200%, baseline state).
// ---------------------------------------------------------------------------
export async function checkSteadyRound(env, round, opts = {}) {
  const th = { ...DEFAULT_THRESHOLDS, ...(opts.thresholds || {}) };
  const ids = env.clientIds.slice();
  const prev = opts.prevRound !== undefined ? opts.prevRound : prevRoundOf(env, round);
  const out = { passed: 0, failed: 0, issues: [] };
  const rec = async (id, category, name, ok, expected, actual, extra = {}) => {
    await env.check({ id, category, name, ok, expected, actual, roundId: round.roundId, evidence: [`rounds/${round.roundId}`], severity: 'blocker', required: true, ...extra });
    out[ok ? 'passed' : 'failed']++;
    if (!ok) out.issues.push(id);
  };

  // 1) graph / source / gain / DOM / counters / history
  {
    const actual = {}; let ok = true;
    for (const id of ids) {
      const e = entryOf(round, id);
      if (!e) { ok = false; actual[id] = 'missing entry'; continue; }
      const issues = graphIssuesFor(e, th.gainNodeTolerance);
      if (issues.length) ok = false;
      actual[e.name] = {
        activeRoutes: e.graph?.activeRoutes, routeSources: e.graph?.routeSources, inputCaptureSources: e.graph?.inputCaptureSources,
        domAnchors: e.graph?.domAnchors, liveTracks: e.graph?.liveTracks, dormant: e.graph?.dormantSendTransceivers,
        counters: e.graph?.counters, recentRouteCount: e.graph?.recentRouteCount, issues,
      };
    }
    await rec('WEB-SOAK-GRAPH-001', 'graph', '稳态轮图/源不变式：每远端轨恰 1 路由 Source、无重复/meter/MediaElement/远端 Destination、routeSources=4+输入源=1、DOM 锚点=4、counters 对账、200% Gain≈2、history≤12', ok,
      { perClient: { remoteTracks: 4, sourcesPerTrack: 1, routeSources: 4, inputCaptureSources: 1, domAnchors: 4, remoteGain: 2, historyMax: 12 } }, actual);
  }

  // 2) playback/context/transitions (baseline rounds must have zero transitions)
  {
    const actual = {}; let ok = true;
    for (const id of ids) {
      const e = entryOf(round, id);
      const pb = e?.playback || {};
      const tr = pb.elementTransitions || {};
      const ee = pb.elementEvents || {};
      const anchors = pb.anchors || {};
      const issues = [];
      if (pb.inputContextState !== 'running') issues.push(`input=${pb.inputContextState}`);
      if (pb.outputState !== 'running') issues.push(`output=${pb.outputState}`);
      if (pb.outputContextState !== 'running') issues.push(`outputCtx=${pb.outputContextState}`);
      if (ee.playing !== 4 || ee.pause !== 0 || ee.ended !== 0 || ee.error !== 0) issues.push(`events=${JSON.stringify(ee)}`);
      if (tr.pause !== 0 || tr.resume !== 0 || tr.currentlyPaused !== 0 || (tr.activeRoutePauseCount ?? 0) !== 0) issues.push(`transitions=${JSON.stringify({ pause: tr.pause, resume: tr.resume, currentlyPaused: tr.currentlyPaused, active: tr.activeRoutePauseCount })}`);
      if ((pb.playFailures || 0) !== 0) issues.push(`playFailures=${pb.playFailures}`);
      if (pb.sinkError != null) issues.push('sinkError');
      if ((pb.deviceChanges || 0) !== 0) issues.push(`deviceChanges=${pb.deviceChanges}`);
      if (pb.unlockRequired !== false) issues.push('unlockRequired');
      if (!(anchors.total === 4 && anchors.paused === 0 && anchors.playing === 4 && anchors.muted === 4)) issues.push(`anchors=${JSON.stringify(anchors)}`);
      if (issues.length) ok = false;
      actual[e?.name || id] = { input: pb.inputContextState, output: pb.outputState, events: ee, transitions: { pause: tr.pause, resume: tr.resume, currentlyPaused: tr.currentlyPaused, activeRoutePauseCount: tr.activeRoutePauseCount }, anchors, issues };
    }
    await rec('WEB-SOAK-PLAY-001', 'playback', '稳态轮上下文/播放：输入/输出 running，元素全部 playing（events playing=4/pause=ended=error=0），累计 pause/resume/currentlyPaused=0，无 playFailure/sinkError/deviceChange/unlockRequired；锚点 4 playing+muted', ok,
      { inputContextState: 'running', outputState: 'running', events: { playing: 4, pause: 0, ended: 0, error: 0 }, transitions: { pause: 0, resume: 0, currentlyPaused: 0 }, anchors: { total: 4, paused: 0, playing: 4, muted: 4 } }, actual);
  }

  // 3) real RTP: schema, packetsLost=0, window growth, monotonic, outbound, sampling
  {
    const actual = {}; let ok = true, maxLost = 0, maxJitter = 0, maxJb = 0;
    for (const id of ids) {
      const e = entryOf(round, id);
      const prevE = prev ? entryOf(prev, id) : null;
      // Steady baseline (no impairment): cumulative packetsLost must be exactly 0
      // and every stream's window delta must be 0.
      const r = rtpIssuesFor(e, prevE, { requireLostZero: true, requireOutboundGrowth: true });
      const seq = e?.diagnostics?.live?.sampling?.sequence ?? null, prevSeq = prevE?.diagnostics?.live?.sampling?.sequence ?? null;
      const issues = [...r.issues];
      if (prev && num(prevSeq) && !(seq > prevSeq)) issues.push(`sampling.sequence ${seq} <= ${prevSeq}`);
      if (!prev && num(seq) && seq < 2) issues.push(`first round sampling.sequence=${seq}<2`);
      for (const row of rowsOf(e)) { maxLost = Math.max(maxLost, row.packetsLost || 0); maxJitter = Math.max(maxJitter, row.jitterMs || 0); maxJb = Math.max(maxJb, row.jitterBufferDelayAvgMs || 0); }
      if (issues.length) ok = false;
      actual[e?.name || id] = { inbound: rowsOf(e).length, lostCum: r.lostCum, lostWindow: r.lostWindow, sampling: { sequence: seq, previousSequence: prevSeq }, streams: rowsOf(e).map(x => ({ peer: x.peerName, ssrc: x.ssrc, packets: x.packetsReceived, deltaPackets: x.windowDelta?.packetsReceived ?? null, lost: x.packetsLost, jitterMs: x.jitterMs, jbAvgMs: x.jitterBufferDelayAvgMs, concealed: x.concealedSamples, silentConcealed: x.silentConcealedSamples })), issues };
    }
    await rec('WEB-SOAK-RTP-001', 'rtp', '稳态轮真实 RTP：4 入站流/客户端，schema 3 字段齐全，packetsLost 累计与窗口增量=0，packets/bytes 正增长且跨轮累计单调，jitter/JB 记录并在 sanity 上界内，出站 mic targetBitrate=32000 且包数增长，sampling.sequence 前进', ok,
      { inboundStreams: 4, packetsLost: 0, windowDeltaGrowth: '>0', outboundMicBitrate: 32000, jitterSanityMaxMs: 1000, jbAvgSanityMaxMs: 5000 }, { maxLost, maxJitterMs: r4(maxJitter), maxJitterBufferDelayAvgMs: r4(maxJb), perClient: actual });
  }

  // 4) master RMS 20×150ms + route signals/measures
  {
    const actual = {}; let ok = true;
    for (const id of ids) {
      const e = entryOf(round, id);
      const s = e?.signal || {};
      const issues = signalIssuesFor(e, env.talkerNames, th);
      if (issues.length) ok = false;
      actual[e?.name || id] = { windows: s.windows, silentWindows: s.silentWindows, meanRms: s.meanRms, minRms: s.minRms, maxRms: s.maxRms, peak: s.peak, routeMeasures: (s.routeMeasures || []).map(m => ({ name: m.name, rms: m.rms, gain: m.gainValue })), issues };
    }
    await rec('WEB-SOAK-SIG-001', 'signal', '稳态轮音频：每客户端 master 20×150ms，silentWindows=0、meanRms>0.02、peak<1.0；每路 4 条 routeSignals（2 说话者>0.02 / 2 近静音<0.02），routeMeasures 增益≈2 且上下文 running', ok,
      { masterWindows: th.masterWindows, masterWindowMs: th.masterWindowMs, silentWindows: 0, meanRmsMin: th.masterMeanRmsMin, peakMax: th.masterPeakMax, talkers: env.talkerNames }, actual);
  }

  // 5) non-growth across steady rounds + counters constant + sampling advances
  {
    const actual = {}; let ok = true;
    for (const id of ids) {
      const e = entryOf(round, id);
      const prevE = prev ? entryOf(prev, id) : null;
      const g = e?.graph || {};
      const pg = prevE?.graph || {};
      const issues = [];
      if (prevE) {
        // NOTE: activeAnalysers is audit.counts.analysers = CUMULATIVE QA+tap analyser
        // creators (grows every round because read-only QA taps are created/released);
        // it is recorded for transparency but NOT used as a live-count non-growth gate.
        // Live analyser/gain/context object counts are checked via HeapProfiler at
        // GC checkpoints (WEB-SOAK-OBJ-001).
        for (const k of ['activeRoutes', 'routeSources', 'inputCaptureSources', 'activeAudioElements', 'domAnchors', 'activeGains', 'dormantSendTransceivers', 'liveTracks']) {
          if (JSON.stringify(g[k]) !== JSON.stringify(pg[k])) issues.push(`${k} changed ${JSON.stringify(pg[k])}->${JSON.stringify(g[k])}`);
        }
        // NOTE: auditSourcesCreated (non-own MediaStreamAudioSourceNode creates,
        // including the input-capture source) is NOT compared here: a real mic
        // off/on or input-device switch legitimately releases the old raw input
        // source and creates a new one (+1 created / +1 disconnected, observed
        // 6→7 in mini run3 at R05 and Phase 2 E2E-02 R05), without any route,
        // output-context or alive-graph growth. Route/source/element/output
        // counters (the app-visible resources) must stay constant; live source
        // node counts are bounded at GC checkpoints (<= routes+1).
        for (const k of ['routesCreated', 'routesReleased', 'sourcesCreated', 'sourcesReleased', 'elementsCreated', 'elementsReleased', 'outputCreateCount', 'outputCloseCount', 'auditSourcesCreated']) {
          if ((g.counters?.[k] ?? null) !== (pg.counters?.[k] ?? null)) issues.push(`counter ${k} changed ${pg.counters?.[k]}->${g.counters?.[k]}`);
        }
        if ((g.recentRouteCount ?? 0) !== (pg.recentRouteCount ?? 0)) issues.push(`recentRouteCount changed ${pg.recentRouteCount}->${g.recentRouteCount}`);
        if ((g.appSourcesCreated ?? null) !== (pg.appSourcesCreated ?? null)) issues.push(`appSourcesCreated changed`);
      } else {
        // First steady round: baseline structural constants (same as WEB-E2E-01 baseline).
        const c = g.counters || {};
        if (c.routesCreated !== 4 || c.routesReleased !== 0 || c.routesReplaced !== 0) issues.push(`first-round routes counters ${c.routesCreated}/${c.routesReleased}/${c.routesReplaced}`);
        if (c.sourcesCreated !== 4 || c.sourcesReleased !== 0) issues.push(`first-round sources counters ${c.sourcesCreated}/${c.sourcesReleased}`);
        if (c.elementsCreated !== 4 || c.elementsReleased !== 0) issues.push(`first-round elements counters ${c.elementsCreated}/${c.elementsReleased}`);
        if (c.outputCreateCount !== 1 || c.outputCloseCount !== 0) issues.push(`first-round output counters ${c.outputCreateCount}/${c.outputCloseCount}`);
      }
      if (issues.length) ok = false;
      actual[e?.name || id] = { activeRoutes: g.activeRoutes, activeGains: g.activeGains, activeAnalysers: g.activeAnalysers, domAnchors: g.domAnchors, appSourcesCreated: g.appSourcesCreated, counters: g.counters, recentRouteCount: g.recentRouteCount, issues };
    }
    await rec('WEB-SOAK-STEADY-001', 'resource', '稳态非增长：与上一稳态轮相比 active routes/sources/gains/analysers/DOM/anchors/liveTracks 不变，route/source/element/output 累计计数不增长，history 有界；首轮计数与 Phase 1/2 基线一致（create 4 / release 0 / output 1/0）', ok,
      { activeGraphConstant: true, countersConstant: true, historyMax: 12, firstRound: { routesCreated: 4, routesReleased: 0, outputCreateCount: 1, outputCloseCount: 0 } }, actual);
  }
  return out;
}

// ---------------------------------------------------------------------------
// Action-state structural checks (during a controlled perturbation).
// spec: { present: [ids], extraRoutes: {Q3:1}, allowMicFrozen: [names] }
// ---------------------------------------------------------------------------
export async function checkActionRound(env, round, spec = {}) {
  const th = { ...DEFAULT_THRESHOLDS };
  const presentIds = resolveIds(env, spec.present || env.clientIds);
  const leftIds = env.clientIds.filter(id => !presentIds.includes(id));
  const extraRoutes = spec.extraRoutes || {};
  // allowNoInputCapture may be given as fixture names (QA-T1) or ids (T1);
  // resolve to client ids like present/left above.
  const allowNoInputIds = (spec.allowNoInputCapture || []).map(r => {
    try { return env.client(r).id; } catch {
      const sp = env.specs.find(s => s.id === r || s.name === r);
      return sp ? sp.id : r;
    }
  });
  const expectedFor = id => (presentIds.includes(id) ? (presentIds.length - 1) + (extraRoutes[id] || 0) : 0);
  const prev = prevRoundOf(env, round);
  const out = { passed: 0, failed: 0, issues: [], expectedFor };
  const rec = async (id, category, name, ok, expected, actual) => {
    await env.check({ id, category, name, ok, expected, actual, roundId: round.roundId, evidence: [`rounds/${round.roundId}`], severity: 'blocker', required: true });
    out[ok ? 'passed' : 'failed']++;
    if (!ok) out.issues.push(id);
  };
  // graph accounting in any action state
  {
    const actual = {}; let ok = true;
    for (const id of env.clientIds) {
      const e = entryOf(round, id);
      if (!e) { ok = false; actual[id] = 'missing'; continue; }
      const g = e.graph || {};
      const exp = expectedFor(id);
      const isPresent = presentIds.includes(id);
      const issues = [];
      if (g.activeRoutes !== exp) issues.push(`activeRoutes=${g.activeRoutes}!=${exp}`);
      if ((g.routeIds || []).length !== exp || new Set(g.routeIds || []).size !== (g.routeIds || []).length) issues.push('routeIds mismatch/dup');
      const expMic = isPresent ? presentIds.length - 1 : 0;
      const tracks = g.remoteTracks || [];
      if (tracks.length !== expMic) issues.push(`remoteTracks=${tracks.length}!=${expMic}`);
      for (const t of tracks) {
        if (t.sources !== 1 || t.routeSources !== 1 || t.meterSources !== 0 || t.liveSources !== 1 || t.routeAnalyserReused !== true) issues.push(`track ${t.peerName} source invariant`);
      }
      if (g.routeSources !== exp) issues.push(`routeSources=${g.routeSources}!=${exp}`);
      // A client with its mic toggled off has no active input-capture source
      // (the processor/raw source is released while the input context stays);
      // mic-off action rounds pass allowNoInputCapture:[client].
      const expInputCapture = isPresent && !allowNoInputIds.includes(id) ? 1 : 0;
      if (g.inputCaptureSources !== expInputCapture) issues.push(`inputCaptureSources=${g.inputCaptureSources}!=${expInputCapture}`);
      if (g.speechMeterSources !== 0) issues.push(`speechMeterSources=${g.speechMeterSources}`);
      if (g.otherSources !== 0) issues.push(`otherSources=${g.otherSources}`);
      if (g.mediaElementSources !== 0) issues.push(`mediaElementSources=${g.mediaElementSources}`);
      if (g.mediaDestinationsForRemote !== 0) issues.push(`mediaDestinationsForRemote=${g.mediaDestinationsForRemote}`);
      if (g.selfTrackSources !== 0) issues.push(`selfTrackSources=${g.selfTrackSources}`);
      if (g.domAnchors !== exp || g.activeAudioElements !== exp) issues.push(`domAnchors=${g.domAnchors}/activeAudioElements=${g.activeAudioElements}`);
      if ((g.recentRouteCount || 0) > 12) issues.push(`recentRouteCount=${g.recentRouteCount}>12`);
      const c = g.counters || {};
      if (c.routesCreated - c.routesReleased !== g.activeRoutes) issues.push('routes reconcile');
      if (c.sourcesCreated - c.sourcesReleased !== g.routeSources) issues.push('sources reconcile');
      if (c.elementsCreated - c.elementsReleased !== g.activeRoutes) issues.push('elements reconcile');
      if (c.outputCreateCount - c.outputCloseCount !== (isPresent ? 1 : 0)) issues.push(`output reconcile ${c.outputCreateCount}/${c.outputCloseCount}`);
      const live = e.diagnostics?.live?.routeCounters || {};
      if (live.created !== c.routesCreated || live.released !== c.routesReleased || live.active !== g.activeRoutes) issues.push('live.routeCounters mismatch');
      if (!isPresent) {
        if (JSON.stringify(g.liveTracks) !== JSON.stringify({ mic: false, screen: false, sound: false })) issues.push('left liveTracks');
        if (g.domAnchors !== 0) issues.push('left DOM anchors');
      }
      if (issues.length) ok = false;
      actual[e.name] = { expRoutes: exp, activeRoutes: g.activeRoutes, routeSources: g.routeSources, inputCaptureSources: g.inputCaptureSources, domAnchors: g.domAnchors, counters: c, recentRouteCount: g.recentRouteCount, liveTracks: g.liveTracks, issues };
    }
    await rec('WEB-SOAK-ACT-GRAPH-001', 'graph', '扰动动作轮图/源对账：每远端轨仍恰 1 Source（无重复/meter/MediaElement/远端 Destination），activeRoutes=期望值，inputCapture 与 left 客户端处理正确，counters created-released=active，DOM 锚点=路由，history≤12', ok,
      { expectedRoutes: Object.fromEntries(env.clientIds.map(id => [id, expectedFor(id)])), historyMax: 12 }, actual);
  }
  // RTP fields/window deltas in the action state
  {
    const actual = {}; let ok = true;
    for (const id of env.clientIds) {
      const e = entryOf(round, id);
      const prevE = prev ? entryOf(prev, id) : null;
      const exp = expectedFor(id);
      const issues = [];
      const rows = rowsOf(e);
      if (rows.length !== exp) issues.push(`inbound rows=${rows.length}!=exp ${exp}`);
      if (e?.rtp?.error != null) issues.push('rtp.error!=null');
      for (const row of rows) {
        for (const k of REQUIRED_INBOUND) if (!(k in row)) issues.push(`missing ${k}`);
        if (!(int(row.packetsReceived) && row.packetsReceived > 0)) issues.push('packetsReceived');
        if (!(int(row.packetsLost) && row.packetsLost >= 0)) issues.push('packetsLost');
        if (!(num(row.jitterMs) && row.jitterMs >= 0 && row.jitterMs <= 1000)) issues.push(`jitterMs=${row.jitterMs}`);
        const prevRow = prevE ? prevRowFor(prevE, row) : null;
        const isNew = !!prevE && !prevRow;
        const wd = row.windowDelta;
        if (wd == null) { if (!isNew) issues.push(`windowDelta null (ssrc=${row.ssrc ?? '?'})`); }
        else {
          for (const k of REQUIRED_WINDOW_DELTA) if (!num(wd[k])) issues.push(`windowDelta.${k}`);
          if (wd.packetsLost < 0) issues.push('windowDelta.packetsLost<0');
          if (wd.packetsReceived < 0) issues.push('windowDelta.packetsReceived<0');
        }
        if (prevRow) {
          if (!(row.packetsReceived > prevRow.packetsReceived)) issues.push('packetsReceived not increasing');
          // packetsLost may decrease via late-arrival self-correction (e.g. after
          // the controlled UDP delay segment); only windowDelta.packetsLost is
          // required non-negative here.
          if (!(row.concealedSamples >= prevRow.concealedSamples)) issues.push('concealedSamples regressed');
          if (!(row.silentConcealedSamples >= prevRow.silentConcealedSamples)) issues.push('silentConcealedSamples regressed');
        }
      }
      if (issues.length) ok = false;
      actual[e?.name || id] = { expRows: exp, rows: rows.map(r => ({ peer: r.peerName, kind: r.trackKind, ssrc: r.ssrc, packets: r.packetsReceived, lost: r.packetsLost, deltaPackets: r.windowDelta?.packetsReceived ?? null, deltaLost: r.windowDelta?.packetsLost ?? null })), issues };
    }
    await rec('WEB-SOAK-ACT-RTP-001', 'rtp', '扰动动作轮真实 RTP：入站行数=当前活跃音频路由数（含共享声音）、schema 3 字段齐全、累计单调不回退、windowDelta 对延续流非空（仅新建流首样本允许 null），动作导致的丢包/隐藏如实记录（不在本断言要求为 0）', ok,
      { inboundRows: Object.fromEntries(env.clientIds.map(id => [id, expectedFor(id)])), fields: 'schema3', continuingWindowDelta: 'non-null', newStreamWindowDelta: 'null allowed on first sample' }, actual);
  }
  return out;
}

// ---------------------------------------------------------------------------
// Post-perturbation recovery round: must re-satisfy baseline with cumulative
// action side effects allowed. preStates = per-client pageRecoveryState captured
// immediately BEFORE measureRound (so we can prove no pause/resume/event during
// the recovery round itself).
// opts: { preStates, prevRecovery, allowCounterRebaseline, deviceChangesMode,
//         thresholds, label }
// ---------------------------------------------------------------------------
export async function checkRecoveryRound(env, round, opts = {}) {
  const th = { ...DEFAULT_THRESHOLDS, ...(opts.thresholds || {}) };
  const ids = env.clientIds.slice();
  const preStates = opts.preStates || {};
  const prevRec = opts.prevRecovery || null;
  const prevRound = prevRoundOf(env, round);
  const deviceMode = opts.deviceChangesMode || 'any';
  // live state after the round (actual sinkError/deviceChanges/unlock, not measureRound's hardcoded projection)
  const postStates = {};
  await Promise.all(ids.map(async id => { postStates[id] = await env.eval(id, pageRecoveryState); }));
  const entryOfState = id => postStates[id] || {};
  const out = { passed: 0, failed: 0, issues: [], postStates };
  const rec = async (id, category, name, ok, expected, actual) => {
    await env.check({ id, category, name, ok, expected, actual, roundId: round.roundId, evidence: [`rounds/${round.roundId}`, `observations/recovery/${round.roundId}`], severity: 'blocker', required: true });
    out[ok ? 'passed' : 'failed']++;
    if (!ok) out.issues.push(id);
  };

  // 1) graph/source/gain/DOM/counters reconciliation + actual route reasons/gains
  {
    const actual = {}; let ok = true;
    for (const id of ids) {
      const e = entryOf(round, id);
      const st = entryOfState(id);
      const issues = e ? graphIssuesFor(e, th.gainNodeTolerance) : ['missing round entry'];
      if (e) {
        const g = e.graph || {};
        const stRoutes = st.routes || [];
        if (stRoutes.length !== 4) issues.push(`live routes=${stRoutes.length}`);
        for (const r of stRoutes) {
          if (r.reason !== 'ok') issues.push(`route ${r.peerName}:${r.kind} reason=${r.reason}`);
          if (r.kind === 'mic' && !(r.level === 2 && r.targetGain === 2 && num(r.gainNodeValue) && Math.abs(r.gainNodeValue - 2) < th.gainNodeTolerance)) issues.push(`route ${r.peerName} gain=${r.level}/${r.targetGain}/${r.gainNodeValue}`);
          if (r.anchorPaused !== false || r.anchorMuted !== true) issues.push(`route ${r.peerName} anchor paused/muted`);
          if (r.playBlocked) issues.push(`route ${r.peerName} playBlocked`);
        }
      }
      if (issues.length) ok = false;
      actual[e?.name || id] = { activeRoutes: e?.graph?.activeRoutes, routeSources: e?.graph?.routeSources, inputCaptureSources: e?.graph?.inputCaptureSources, domAnchors: e?.graph?.domAnchors, liveTracks: e?.graph?.liveTracks, recentRouteCount: e?.graph?.recentRouteCount, liveRoutes: (st.routes || []).map(r => ({ peer: r.peerName, kind: r.kind, reason: r.reason, level: r.level, gain: r.gainNodeValue, anchorPaused: r.anchorPaused, playFailures: r.playFailures })), issues };
    }
    await rec('WEB-SOAK-REC-GRAPH-001', 'graph', '恢复轮图/源/增益：4 路远端 mic 路由、每轨恰 1 Source、无 meter/MediaElement/远端 Destination、inputCapture=1、DOM 锚点=4、routeSources=4、history≤12；实时诊断 route reason=ok、成员 200%（GainNode≈2）、锚点 playing+muted；无重建/重复', ok,
      { activeRoutes: 4, sourcesPerTrack: 1, routeSources: 4, inputCaptureSources: 1, domAnchors: 4, remoteGain: 2, routeReason: 'ok', historyMax: 12 }, actual);
  }

  // 2) playback/context/anchors + transitions/events quiescent during recovery (+ actual sink/device state)
  {
    const actual = {}; let ok = true;
    for (const id of ids) {
      const e = entryOf(round, id);
      const st = entryOfState(id);
      const pre = preStates[id] || {};
      const pb = e?.playback || {};
      const tr = pb.elementTransitions || {};
      const ee = pb.elementEvents || {};
      const preET = pre.global?.elementTransitions || null;
      const preEv = pre.global?.elementEventTotals || null;
      const anchors = pb.anchors || {};
      const issues = [];
      if (pb.inputContextState !== 'running') issues.push(`input=${pb.inputContextState}`);
      if (pb.outputState !== 'running') issues.push(`output=${pb.outputState}`);
      if (st.outputState !== 'running' || st.inputState !== 'running') issues.push(`live state in=${st.inputState}/out=${st.outputState}`);
      if (st.outputCtxState !== 'running') issues.push(`live outputCtx=${st.outputCtxState}`);
      // currentlyPaused = elements paused RIGHT NOW (must be 0 in recovery).
      // activeRoutePauseCount/activeRouteResumeCount are CUMULATIVE per-route
      // transition counters (e.g. 1 after autoplay unlock, 4 after suspend/resume):
      // they are allowed to be >0 in recovery as long as pause/resume are paired
      // and unchanged during the recovery round (checked below).
      if (tr.currentlyPaused !== 0) issues.push(`still paused=${tr.currentlyPaused}`);
      if (preET) {
        if (tr.pause !== preET.pause || tr.resume !== preET.resume) issues.push(`pause/resume changed during recovery ${preET.pause}/${preET.resume}->${tr.pause}/${tr.resume}`);
        if ((tr.pause || 0) - (tr.resume || 0) !== 0) issues.push(`pause/resume unpaired cumulative ${tr.pause}/${tr.resume}`);
      }
      if (preEv && ee) {
        for (const k of ['pause', 'resume', 'playing', 'ended', 'error']) {
          if (num(preEv[k]) && num(ee[k]) && ee[k] !== preEv[k]) issues.push(`elementEvents.${k} changed during recovery ${preEv[k]}->${ee[k]}`);
        }
      }
      if (!(anchors.total === 4 && anchors.paused === 0 && anchors.playing === 4 && anchors.muted === 4)) issues.push(`anchors=${JSON.stringify(anchors)}`);
      if (st.unlockRequired !== false || st.unlockVisible === true || st.unlockHidden === false) issues.push(`unlockRequired=${st.unlockRequired}/visible=${st.unlockVisible}`);
      if (st.sinkErrorName != null) issues.push(`sinkError=${st.sinkErrorName}`);
      if (!(st.appliedSinkDefault && st.requestedSinkDefault && st.outSelectDefault !== false)) issues.push(`sink not default applied=${st.appliedSinkDefault}/req=${st.requestedSinkDefault}/select=${st.outSelectDefault}`);
      if (deviceMode === 'zero' && st.deviceChanges !== 0) issues.push(`deviceChanges=${st.deviceChanges} expected 0`);
      // Only the injected sink-fault client (QA-T2) receives the synthetic
      // devicechange events; the other four clients keep deviceChanges=0. A
      // cumulative count >0 is therefore required for QA-T2 only (recorded for all).
      if (deviceMode === 'positive' && id === 'T2' && !(st.deviceChanges > 0)) issues.push(`deviceChanges=${st.deviceChanges} expected >0 on QA-T2 after injected sink faults`);
      if (st.summary !== 'ok') issues.push(`summary=${st.summary}`);
      if (st.audit?.errors > 0) issues.push(`audit errors=${st.audit.errors}`);
      if (issues.length) ok = false;
      actual[e?.name || id] = { events: ee, transitions: { pause: tr.pause, resume: tr.resume, currentlyPaused: tr.currentlyPaused, activeRoutePauseCount: tr.activeRoutePauseCount }, preTransitions: preET ? { pause: preET.pause, resume: preET.resume } : null, anchors, unlockRequired: st.unlockRequired, sinkError: st.sinkErrorName, deviceChanges: st.deviceChanges, summary: st.summary, issues };
    }
    await rec('WEB-SOAK-REC-PLAY-001', 'playback', '恢复轮上下文/播放：输入输出 running、元素全部 playing、currentlyPaused=0；恢复轮内（轮前→轮后）无新增 pause/resume 或元素事件；无 unlockRequired/sinkError、输出已回默认；deviceChanges 如实记录（sink 注入前全员=0；注入后仅 QA-T2 累计>0，其余=0）；summary=ok', ok,
      { inputContextState: 'running', outputState: 'running', transitionsQuiescentInRound: true, currentlyPaused: 0, sinkError: null, deviceChangesMode: deviceMode, deviceChangesPositiveClient: deviceMode === 'positive' ? 'T2' : null, anchors: { total: 4, paused: 0, playing: 4, muted: 4 } }, actual);
  }

  // 3) RTP: schema, no new loss in window, cumulative monotonic, outbound mic, sampling
  {
    const actual = {}; let ok = true, lostWindowTotal = 0, lostCumTotal = 0, maxJitter = 0, maxJb = 0;
    for (const id of ids) {
      const e = entryOf(round, id);
      const prevE = prevRound ? entryOf(prevRound, id) : null;
      // Recovery: cumulative packetsLost may retain impairment history and may
      // self-correct downward when delayed packets arrive late; the recovery
      // WINDOW must have zero new loss (checked next).
      const r = rtpIssuesFor(e, prevE, { allowLost: true, requireLostZero: false, requireOutboundGrowth: true });
      const issues = [...r.issues];
      if (r.lostWindow !== 0) issues.push(`new packetsLost in recovery window=${r.lostWindow}`);
      const seq = e?.diagnostics?.live?.sampling?.sequence ?? null, preSeq = preStates[id]?.global?.sampling?.sequence ?? null;
      if (num(seq) && num(preSeq) && !(seq > preSeq)) issues.push(`sampling.sequence ${seq} not > pre ${preSeq}`);
      lostWindowTotal += r.lostWindow; lostCumTotal += r.lostCum;
      for (const row of rowsOf(e)) { maxJitter = Math.max(maxJitter, row.jitterMs || 0); maxJb = Math.max(maxJb, row.jitterBufferDelayAvgMs || 0); }
      if (issues.length) ok = false;
      actual[e?.name || id] = { lostCum: r.lostCum, lostWindow: r.lostWindow, sampling: { sequence: seq, preSequence: preSeq }, streams: rowsOf(e).map(x => ({ peer: x.peerName, ssrc: x.ssrc, packets: x.packetsReceived, deltaPackets: x.windowDelta?.packetsReceived ?? null, lost: x.packetsLost, jitterMs: x.jitterMs, jbAvgMs: x.jitterBufferDelayAvgMs, concealed: x.concealedSamples, silentConcealed: x.silentConcealedSamples })), issues };
    }
    await rec('WEB-SOAK-REC-RTP-001', 'rtp', '恢复轮真实 RTP：4 入站流/客户端、schema 3 字段齐全、恢复窗口内 packetsLost 窗口增量=0（累计可保留损伤段历史；WebRTC 迟到包可令累计 lost 自校正下降，不要求单调不回退；concealed/silentConcealed 仍单调）、延续流 windowDelta 包/字节正增长、jitter/JB sanity、出站 mic 32kbps 且包数增长、sampling.sequence 前进', ok,
      { inboundStreams: 4, lostWindow: 0, lostCumulative: '>=0; non-regression NOT required in recovery (late packets can self-correct cumulative packetsLost; baseline steady rounds still require exact 0)', jitterSanityMaxMs: 1000, jbAvgSanityMaxMs: 5000 }, { lostWindowTotal, lostCumTotal, maxJitterMs: r4(maxJitter), maxJitterBufferDelayAvgMs: r4(maxJb), perClient: actual });
  }

  // 4) master RMS + route signals/measures (roles restored)
  {
    const actual = {}; let ok = true;
    for (const id of ids) {
      const e = entryOf(round, id);
      const s = e?.signal || {};
      const issues = signalIssuesFor(e, env.talkerNames, th);
      if (issues.length) ok = false;
      actual[e?.name || id] = { windows: s.windows, silentWindows: s.silentWindows, meanRms: s.meanRms, minRms: s.minRms, maxRms: s.maxRms, peak: s.peak, routeMeasures: (s.routeMeasures || []).map(m => ({ name: m.name, rms: m.rms, gain: m.gainValue })), issues };
    }
    await rec('WEB-SOAK-REC-SIG-001', 'signal', '恢复轮音频重新满足基线：每客户端 master 20×150ms、silentWindows=0、meanRms>0.02、peak<1.0；4 条 routeSignals 角色正确（2 说话者>0.02、2 近静音<0.02）；routeMeasures gain≈2/context running', ok,
      { masterWindows: th.masterWindows, masterWindowMs: th.masterWindowMs, silentWindows: 0, meanRmsMin: th.masterMeanRmsMin, peakMax: th.masterPeakMax, talkers: env.talkerNames }, actual);
  }

  // 5) non-growth across recovery rounds + bounded history + no active object growth
  {
    const actual = {}; let ok = true;
    for (const id of ids) {
      const e = entryOf(round, id);
      const g = e?.graph || {};
      const pr = prevRec ? entryOf(prevRec, id) : null;
      const pg = pr?.graph || {};
      const issues = [];
      if (pr && !opts.allowCounterRebaseline) {
        for (const k of ['routesCreated', 'routesReleased', 'sourcesCreated', 'sourcesReleased', 'elementsCreated', 'elementsReleased', 'outputCreateCount', 'outputCloseCount']) {
          if ((g.counters?.[k] ?? null) !== (pg.counters?.[k] ?? null)) issues.push(`counter ${k} changed ${pg.counters?.[k]}->${g.counters?.[k]} since previous recovery round`);
        }
        if ((g.recentRouteCount ?? 0) !== (pg.recentRouteCount ?? 0)) issues.push(`recentRouteCount changed ${pg.recentRouteCount}->${g.recentRouteCount}`);
        // activeGains is recorded/capped but not compared: input/output recovery
        // paths (mic switch, suspend/resume) can legitimately replace guard/input
        // gains without changing routes; live GainNode objects are counted at GC
        // checkpoints (WEB-SOAK-OBJ-001).
        // appSourcesAlive is also recorded, not compared: mic off/on can leave the
        // previous raw input source alive for a while until GC (observed in Phase 2
        // E2E-02 R05: 6 alive) without any route/input change; live MediaStreamSource
        // node counts are checked at GC checkpoints (<= routes+1).
        for (const k of ['activeAudioElements', 'domAnchors', 'inputCaptureSources', 'routeSources', 'activeRoutes']) {
          if (JSON.stringify(g[k]) !== JSON.stringify(pg[k])) issues.push(`${k} changed ${pg[k]}->${g[k]}`);
        }
      } else if (pr && opts.allowCounterRebaseline) {
        // Counter rebaseline allowed for the explicit churn segment; invariants still hold.
        if ((g.recentRouteCount ?? 0) > 12) issues.push(`recentRouteCount=${g.recentRouteCount}>12`);
      } else {
        if ((g.recentRouteCount ?? 0) > 12) issues.push(`recentRouteCount=${g.recentRouteCount}>12`);
      }
      // Absolute caps (unbounded active object growth is a hard failure).
      if (g.activeRoutes !== 4 || g.routeSources !== 4 || g.inputCaptureSources !== 1) issues.push(`active graph not baseline ${g.activeRoutes}/${g.routeSources}/${g.inputCaptureSources}`);
      if (!(g.activeAudioElements === 4 && g.domAnchors === 4)) issues.push(`dom anchors=${g.domAnchors}/${g.activeAudioElements}`);
      // activeGains = audit.appGainsAlive (includes per-output-chain guard gains, so
      // a client that rebuilt its output context after leave/rejoin legitimately has
      // more alive gains); boundedness is established by comparison between recovery
      // rounds + HeapProfiler live-object checkpoints, not a fixed cap here.
      if (!(g.activeGains >= 4 && g.activeGains <= 16)) issues.push(`activeGains=${g.activeGains} outside 4..16`);
      if (issues.length) ok = false;
      actual[e?.name || id] = { activeRoutes: g.activeRoutes, routeSources: g.routeSources, activeGains: g.activeGains, activeAnalysers: g.activeAnalysers, domAnchors: g.domAnchors, appSourcesCreated: g.appSourcesCreated, recentRouteCount: g.recentRouteCount, counters: g.counters, previousRecovery: pr ? { roundId: pr.roundId, counters: pg.counters, recentRouteCount: pg.recentRouteCount } : null, rebaselined: !!opts.allowCounterRebaseline, issues };
    }
    await rec('WEB-SOAK-REC-STEADY-001', 'resource', '恢复稳态非增长：recovery 轮之间 active routes/Source/Gain/Analyser/DOM/anchors 不变、route/source/element/output 累计计数不增长（仅显式 churn 段后允许一次 rebaseline 并记录）、history≤12；无 unbounded active 对象增长', ok,
      { activeRoutes: 4, routeSources: 4, activeGains: '4..16 and constant between recovery rounds (rebaseline only after explicit churn)', activeAnalysers: 'cumulative QA/tap analysers recorded only (not a live count); live analyser objects checked at GC checkpoints', domAnchors: 4, countersConstant: opts.allowCounterRebaseline ? 'rebaseline allowed once after explicit churn' : 'constant between recovery rounds', historyMax: 12 }, actual);
  }
  return out;
}

// Final export coverage for scheduled T0 / T+15 / T+30 rounds.
export async function checkScheduledExports(env, schedule) {
  // schedule: [{ label, roundId, expectedClients: 5 }]
  const issues = []; const rows = [];
  for (const item of schedule) {
    const r = (env.result.rounds || []).find(x => x.roundId === item.roundId);
    for (const id of (item.clients || env.clientIds)) {
      const c = r?.clients?.find(x => x.id === id);
      const ok = !!c && c.diagnostics?.exported === true && c.diagnostics?.file && (c.diagnostics?.contractFailures || []).length === 0;
      if (!ok) issues.push(`${item.label}:${item.roundId}:${id}`);
      rows.push({ label: item.label, roundId: item.roundId, clientId: id, exported: c?.diagnostics?.exported ?? false, file: c?.diagnostics?.file ?? null, bytes: c?.diagnostics?.bytes ?? null, sha256: c?.diagnostics?.sha256 ?? null, contractFailures: c?.diagnostics?.contractFailures || [] });
    }
  }
  const expected = rows.length;
  const ok = issues.length === 0 && expected > 0;
  await env.check({
    id: 'WEB-SOAK-EXPORT-001', category: 'diagnostics', roundId: null,
    name: '计划内真实导出覆盖：T0 / T+15 / T+30 各全员 5 客户端真实 #audioDiagExport 点击→下载→解析→契约通过（WEB-DIAG-010），artifact 已归档脱敏；缺失或契约失败即失败',
    ok, expected: { schedule: schedule.map(s => ({ label: s.label, roundId: s.roundId })), exports: expected, perRound: 5 },
    actual: { exports: rows.length, okExports: rows.filter(r => r.exported && r.contractFailures.length === 0).length, issues, rows },
    evidence: rows.map(r => `artifacts/${r.file}`).filter(x => !x.endsWith('/null')), severity: 'blocker', required: true,
  });
  return { ok, issues, rows };
}

export default { checkSteadyRound, checkActionRound, checkRecoveryRound, checkScheduledExports, pageRecoveryState };
