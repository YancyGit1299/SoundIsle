// Scenario-side per-round verification for action / fault / share rounds of
// WEB-E2E-02..06. The shared `checkBaselineRound` in scripts/e2e/lib/round-checks.mjs
// is used for pure baseline rounds (R01 etc.); action rounds have expected
// deviations (member left, mic off, deaf, blocked autoplay, sink fallback, share
// sound route, churn history), so they are verified here with explicit per-client
// profiles. Every scenario also checks: per-track single Source, no duplicate /
// meter / MediaElement / MediaStreamDestination sources, route/source/element
// counter reconciliation and continuity vs the previous round, master RMS
// (>=20x150ms) with expected fault envelopes, RTP fields + packetsLost=0 +
// window deltas, AudioContext/playback/transition state, and real export
// (handled by harness WEB-DIAG-010 inside measureRound).
//
// Design: pass `present` / `left` client names and optional `perClient` profiles.
// Defaults describe the normal steady action state (all present mics on, every
// remote member 200%, no sharing, route reason ok).

const has = (o, k) => !!o && typeof o === 'object' && Object.prototype.hasOwnProperty.call(o, k);
const num = v => typeof v === 'number' && Number.isFinite(v);
const int = v => typeof v === 'number' && Number.isInteger(v);
const aliasPeer = s => typeof s === 'string' && /^成员\d+$/.test(s);
const round4 = v => (typeof v === 'number' && Number.isFinite(v) ? Number(v.toFixed(3)) : v);

const INBOUND_REQUIRED = [
  'peerName', 'peerId', 'trackKind', 'ssrc', 'packetsReceived', 'packetsLost', 'bytesReceived',
  'jitterMs', 'jitterBufferDelayCumulativeSeconds', 'jitterBufferDelayAvgMs', 'jitterBufferEmittedCount',
  'concealedSamples', 'silentConcealedSamples', 'concealmentEvents', 'jitterBufferTargetDelay',
  'jitterBufferMinimumDelay', 'insertedSamplesForDeceleration', 'removedSamplesForAcceleration',
  'totalProcessingDelay', 'totalSamplesDuration', 'totalSamplesReceived', 'audioLevel',
  'fecPacketsReceived', 'fecPacketsDiscarded', 'windowDelta',
];
const WINDOW_DELTA_REQUIRED = ['packetsReceived', 'packetsLost', 'bytesReceived', 'jitterBufferDelayAvgMs', 'silentConcealedSamples', 'concealmentEvents'];
const STEADY_COUNTER_KEYS = ['routesCreated', 'routesReleased', 'sourcesCreated', 'sourcesReleased', 'elementsCreated', 'elementsReleased', 'outputCreateCount', 'outputCloseCount', 'auditSourcesCreated', 'auditSourcesDisconnected'];

function prevRoundOf(env, round) {
  const rounds = env.result.rounds || [];
  const idx = rounds.findIndex(r => r.roundId === round.roundId);
  return idx > 0 ? rounds[idx - 1] : null;
}

// Default per-client profile for a present, active, steady-state client.
function presentDefaults(expectedRoutes) {
  return {
    expectedRoutes,
    soundRoute: { expected: false },
    liveTracks: { mic: true, screen: false, sound: false },
    dormant: { mic: false, screen: true, sound: true },
    inputContextState: 'running',
    outputCtxState: 'running',
    outputState: 'running',
    routeReason: 'ok',
    routeReasons: null,
    routeGainTargets: null,
    anchorPaused: false,
    anchorsPausedByPeer: null,
    levels: null,
    routePlayFailures: {},
    playFailuresTotal: { min: 0, max: 0 },
    transitions: { currentlyPaused: 0 },
    signal: { windowsMin: 20, silentWindows: 0, meanRmsMin: 0.02, meanRmsMax: null, peakMax: 1.0 },
    rtp: { requireGrowth: true, maxFrozenInbound: 0, allowNullDeltaAny: false, allowReset: false },
    audio: { outboundTargets: [{ senderKind: 'mic', targetBitrate: 32000 }], frozenOutboundKinds: [], allowedKinds: [] },
    routeSignals: { count: expectedRoutes, speakingMinRms: 0.02, quietMaxRms: 0.02 },
    routeMeasures: { talkers: true, quiet: true, expectedGain: 2, gainTolerance: 0.15 },
    continuity: {},
  };
}

export async function verifyRound(env, round, opts = {}) {
  const scenario = opts.scenario || '00';
  const tag = opts.tag || round.roundId;
  const idOf = name => env.client(name).id;
  const nameOf = id => env.client(id).name;
  const presentIds = opts.present ? opts.present.map(idOf) : (round.extra?.present || []);
  const leftIds = opts.left ? opts.left.map(idOf) : (round.extra?.left || []);
  const presentNames = presentIds.map(nameOf);
  const leftNames = leftIds.map(nameOf);
  const presentSet = new Set(presentIds);
  const entries = round.clients || [];
  const entryById = new Map(entries.map(c => [c.id, c]));
  const prevRound = prevRoundOf(env, round);
  const prevById = new Map((prevRound?.clients || []).map(c => [c.id, c]));
  const talkerNames = opts.talkers || env.talkerNames;
  const profiles = opts.perClient || {};
  const ev = [`rounds/${round.roundId}`];

  const profileFor = (name) => {
    const isPresent = presentNames.includes(name);
    const base = isPresent ? presentDefaults(isPresent ? presentNames.length - 1 : 0) : null;
    const custom = profiles[name] || {};
    if (!isPresent) return { left: true, ...custom };
    const merged = { ...base, ...custom };
    merged.transitions = { ...base.transitions, ...(custom.transitions || {}) };
    merged.signal = { ...base.signal, ...(custom.signal || {}) };
    merged.rtp = { ...base.rtp, ...(custom.rtp || {}) };
    merged.audio = { ...base.audio, ...(custom.audio || {}) };
    if (custom.audio && custom.audio.allowedKinds) merged.audio.allowedKinds = [...custom.audio.allowedKinds];
    if (custom.audio && custom.audio.outboundTargets) merged.audio.outboundTargets = custom.audio.outboundTargets;
    if (custom.audio && custom.audio.frozenOutboundKinds) merged.audio.frozenOutboundKinds = custom.audio.frozenOutboundKinds;
    merged.routeSignals = { ...base.routeSignals, ...(custom.routeSignals || {}) };
    merged.routeMeasures = { ...base.routeMeasures, ...(custom.routeMeasures || {}) };
    merged.soundRoute = { ...base.soundRoute, ...(custom.soundRoute || {}) };
    merged.continuity = { ...(custom.continuity || {}) };
    if (custom.expectedRoutes !== undefined) merged.expectedRoutes = custom.expectedRoutes;
    return merged;
  };

  // =========================================================================
  // WEB-GRAPH-<tag>: structure / source accounting / counters / live tracks
  // =========================================================================
  {
    const expected = {}; const actual = {}; const issues = [];
    for (const c of entries) {
      const name = c.name, p = profileFor(name), isPresent = presentSet.has(c.id);
      const g = c.graph || {}, cnt = g.counters || {}, live = c.diagnostics?.live || {};
      const cIssues = [];
      if (!isPresent) {
        if (g.activeRoutes !== 0) cIssues.push(`activeRoutes=${g.activeRoutes}!=0`);
        if ((g.remoteTracks || []).length !== 0) cIssues.push('remoteTracks remain');
        if ((g.routeIds || []).length !== 0) cIssues.push('routeIds remain');
        if (g.routeSources !== 0) cIssues.push(`routeSources=${g.routeSources}!=0`);
        if (g.domAnchors !== 0 || g.activeAudioElements !== 0) cIssues.push(`anchors=${g.domAnchors}/${g.activeAudioElements}!=0`);
        const lt = g.liveTracks || {}, ds = g.dormantSendTransceivers || {};
        if (lt.mic || lt.screen || lt.sound) cIssues.push(`liveTracks=${JSON.stringify(lt)}`);
        if (ds.mic || ds.screen || ds.sound) cIssues.push(`dormant=${JSON.stringify(ds)}`);
        if (cnt.routesCreated !== cnt.routesReleased) cIssues.push('route counters not zero');
        if (cnt.sourcesCreated !== cnt.sourcesReleased) cIssues.push('source counters not zero');
        if (cnt.elementsCreated !== cnt.elementsReleased) cIssues.push('element counters not zero');
        if ((live.routeCounters?.active ?? 0) !== 0) cIssues.push('live routeCounters.active!=0');
        expected[name] = { state: 'left', activeRoutes: 0, anchors: 0, liveTracks: { mic: false, screen: false, sound: false } };
        actual[name] = { state: 'left', activeRoutes: g.activeRoutes, anchors: g.domAnchors, liveTracks: lt, dormant: ds, counters: { routes: [cnt.routesCreated, cnt.routesReleased], sources: [cnt.sourcesCreated, cnt.sourcesReleased], elements: [cnt.elementsCreated, cnt.elementsReleased] }, issues: cIssues };
        if (cIssues.length) issues.push(`${name}: ${cIssues.join(', ')}`);
        continue;
      }
      const expectedRemotes = presentNames.filter(n => n !== name).sort();
      const tracks = g.remoteTracks || [];
      const trackNames = tracks.map(t => t.peerName).sort();
      if (JSON.stringify(trackNames) !== JSON.stringify(expectedRemotes)) cIssues.push(`remoteTracks=${trackNames.join(',')} expected ${expectedRemotes.join(',')}`);
      for (const t of tracks) {
        // The SFU keeps "<peerId>-mic" track ids stable across rejoin, so a
        // rebuilt route can share the same receiver track id as its released
        // predecessor: historical disconnected source records may exist. What
        // matters is exactly ONE live route source (no live duplicate/meter).
        if (t.sources < 1) cIssues.push(`${t.peerName}:sources=${t.sources}`);
        if (t.meterSources !== 0) cIssues.push(`${t.peerName}:meterSources=${t.meterSources}`);
        if (t.liveSources !== 1) cIssues.push(`${t.peerName}:liveSources=${t.liveSources}`);
        if (t.routeSources < 1) cIssues.push(`${t.peerName}:routeSources=${t.routeSources}`);
        if (t.routeAnalyserReused !== true) cIssues.push(`${t.peerName}:analyserNotReused`);
        if (t.sourceKind !== 'MediaStreamAudioSourceNode') cIssues.push(`${t.peerName}:sourceKind=${t.sourceKind}`);
      }
      const expRoutes = p.expectedRoutes;
      if (g.activeRoutes !== expRoutes) cIssues.push(`activeRoutes=${g.activeRoutes}!=${expRoutes}`);
      // audit routeSources counts all historical (incl. disconnected, not-yet-GC)
      // route source wrappers; the live count is validated per track above.
      if (!(g.routeSources >= expRoutes)) cIssues.push(`routeSources=${g.routeSources}<${expRoutes}`);
      if (g.routeSources > cnt.sourcesCreated) cIssues.push(`routeSources=${g.routeSources}>sourcesCreated=${cnt.sourcesCreated}`);
      if ((g.routeIds || []).length !== expRoutes || new Set(g.routeIds || []).size !== expRoutes) cIssues.push(`routeIds=${(g.routeIds || []).length}/${new Set(g.routeIds || []).size}`);
      if (g.domAnchors !== expRoutes || g.activeAudioElements !== expRoutes) cIssues.push(`anchors=${g.domAnchors}/${g.activeAudioElements}!=${expRoutes}`);
      // audit.appGainsAlive counts still-dereferenceable GainNode wrappers, including
      // already-disconnected ones until GC; after member churn it can exceed
      // activeRoutes+1. Require at least the live route gains + shared bus gain.
      if (!(g.activeGains >= expRoutes + 1)) cIssues.push(`activeGains=${g.activeGains}<${expRoutes + 1}`);
      if (g.speechMeterSources !== 0) cIssues.push(`speechMeterSources=${g.speechMeterSources}`);
      if (g.otherSources !== 0) cIssues.push(`otherSources=${g.otherSources}`);
      if (g.mediaElementSources !== 0) cIssues.push(`mediaElementSources=${g.mediaElementSources}`);
      if (g.mediaDestinationsForRemote !== 0) cIssues.push(`mediaDestinationsForRemote=${g.mediaDestinationsForRemote}`);
      if (g.selfTrackSources !== 0) cIssues.push(`selfTrackSources=${g.selfTrackSources}`);
      if (cnt.routesCreated - cnt.routesReleased !== expRoutes) cIssues.push('routeCounters.create-release!=active');
      if (cnt.sourcesCreated - cnt.sourcesReleased !== expRoutes) cIssues.push('sourceCounters.create-release!=activeRoutes');
      if (cnt.elementsCreated - cnt.elementsReleased !== expRoutes) cIssues.push('elementCounters.create-release!=active');
      if (cnt.outputCreateCount < 1 || cnt.outputCloseCount < 0) cIssues.push('output create/close counters');
      const rc = live.routeCounters || {};
      if (!(rc.created === cnt.routesCreated && rc.released === cnt.routesReleased && rc.replaced === cnt.routesReplaced && rc.active === expRoutes)) cIssues.push('live routeCounters mismatch');
      if (!(rc.created - rc.released === rc.active)) cIssues.push('live routeCounters not reconciled');
      if ((g.recentRouteCount || 0) > 12) cIssues.push(`recentRouteCount=${g.recentRouteCount}>12`);
      const expLive = p.liveTracks;
      if (JSON.stringify(g.liveTracks || {}) !== JSON.stringify(expLive)) cIssues.push(`liveTracks=${JSON.stringify(g.liveTracks)} expected ${JSON.stringify(expLive)}`);
      const expDormant = p.dormant;
      if (JSON.stringify(g.dormantSendTransceivers || {}) !== JSON.stringify(expDormant)) cIssues.push(`dormant=${JSON.stringify(g.dormantSendTransceivers)} expected ${JSON.stringify(expDormant)}`);
      if (live.liveTracks && JSON.stringify(live.liveTracks) !== JSON.stringify(expLive)) cIssues.push(`diag.liveTracks=${JSON.stringify(live.liveTracks)}`);
      if (live.dormantSendTransceivers && JSON.stringify(live.dormantSendTransceivers) !== JSON.stringify(expDormant)) cIssues.push(`diag.dormant=${JSON.stringify(live.dormantSendTransceivers)}`);
      // shared sound route (viewer of an active share): present in diagnostics bundle routes
      const liveRoutes = live.routes || [];
      const soundRoutes = liveRoutes.filter(r => r.kind === 'sound');
      const expSound = !!p.soundRoute.expected;
      if (soundRoutes.length !== (expSound ? 1 : 0)) cIssues.push(`soundRoutes=${soundRoutes.length} expected ${expSound ? 1 : 0}`);
      if (expSound) {
        const s = soundRoutes[0];
        if (s.level !== (p.soundRoute.level ?? 1)) cIssues.push(`sound.level=${s.level}`);
        if (s.targetGain !== (p.soundRoute.targetGain ?? 1)) cIssues.push(`sound.targetGain=${s.targetGain}`);
        if (!(num(s.gainNodeValue) && Math.abs(s.gainNodeValue - (p.soundRoute.targetGain ?? 1)) < 0.08)) cIssues.push(`sound.gainNodeValue=${s.gainNodeValue}`);
        if (s.reason !== (p.soundRoute.reason ?? 'ok')) cIssues.push(`sound.reason=${s.reason}`);
        if (s.anchorPaused !== false) cIssues.push('sound.anchorPaused');
        if (s.anchorMuted !== true) cIssues.push('sound.anchorMuted');
        if ((s.playFailures || 0) !== 0) cIssues.push(`sound.playFailures=${s.playFailures}`);
        if (s.sourceKind !== 'MediaStreamAudioSourceNode' || s.mediaElementSource !== false) cIssues.push('sound chain');
      }
      expected[name] = {
        activeRoutes: expRoutes, routeSources: expRoutes, remoteTracks: expectedRemotes.length,
        eachRemoteTrack: { sources: 1, routeSources: 1, meterSources: 0, liveSources: 1, routeAnalyserReused: true },
        mediaElementSources: 0, mediaDestinationsForRemote: 0, speechMeterSources: 0, otherSources: 0,
        liveTracks: expLive, dormant: expDormant, soundRoute: expSound, countersReconcile: 'created-released=active',
      };
      actual[name] = {
        activeRoutes: g.activeRoutes, routeSources: g.routeSources, remoteTracks: tracks.map(t => ({ peer: t.peerName, sources: t.sources, routeSources: t.routeSources, meterSources: t.meterSources, liveSources: t.liveSources, analyserReused: t.routeAnalyserReused, sourceKind: t.sourceKind })),
        domAnchors: g.domAnchors, activeGains: g.activeGains, liveTracks: g.liveTracks, dormant: g.dormantSendTransceivers,
        liveTracksDiag: live.liveTracks || null, soundRoutes: soundRoutes.map(s => ({ kind: s.kind, level: s.level, targetGain: s.targetGain, gain: s.gainNodeValue, reason: s.reason, anchorPaused: s.anchorPaused, anchorMuted: s.anchorMuted, playFailures: s.playFailures })),
        counters: { routes: [cnt.routesCreated, cnt.routesReleased, g.activeRoutes], sources: [cnt.sourcesCreated, cnt.sourcesReleased, g.routeSources], elements: [cnt.elementsCreated, cnt.elementsReleased, g.activeRoutes] },
        liveRouteCounters: rc, issues: cIssues,
      };
      if (cIssues.length) issues.push(`${name}: ${cIssues.join(', ')}`);
    }
    await env.check({
      id: `WEB-GRAPH-${scenario}-${tag}`, category: 'graph', roundId: round.roundId,
      name: `[${round.phase}] 结构/图/资源：每条远端 mic 轨 1 个路由 Source、无重复/meter/MediaElement/Destination；route/锚点/计数器对账；期望 liveTracks/共享 sound 路由；left 客户端归零`,
      ok: issues.length === 0, expected, actual: { issues, clients: actual }, evidence: ev, severity: 'blocker', required: true,
    });
  }

  // =========================================================================
  // WEB-PLAY-<tag>: playback / contexts / transitions / route reasons+gains
  // =========================================================================
  {
    const expected = {}; const actual = {}; const issues = [];
    for (const c of entries) {
      const name = c.name, p = profileFor(name), isPresent = presentSet.has(c.id);
      const g = c.graph || {}, pb = c.playback || {}, e = c.extra || {};
      const tr = pb.elementTransitions || {};
      const cIssues = [];
      if (!isPresent) {
        if (pb.outputState !== 'closed') cIssues.push(`outputState=${pb.outputState}`);
        if (pb.inputContextState != null) cIssues.push(`inputCtx=${pb.inputContextState}`);
        if (pb.outputContextState != null) cIssues.push(`outputCtx=${pb.outputContextState}`);
        if ((pb.anchors?.total ?? 0) !== 0) cIssues.push(`anchors=${pb.anchors?.total}`);
        if (tr.currentlyPaused !== 0) cIssues.push(`currentlyPaused=${tr.currentlyPaused}`);
        if ((pb.playFailures || 0) !== 0) cIssues.push(`playFailures=${pb.playFailures}`);
        expected[name] = { state: 'left', outputState: 'closed', anchors: 0 };
        actual[name] = { state: 'left', outputState: pb.outputState, inputContextState: pb.inputContextState, outputContextState: pb.outputContextState, elementTransitions: tr, playFailures: pb.playFailures, issues: cIssues };
        if (cIssues.length) issues.push(`${name}: ${cIssues.join(', ')}`);
        continue;
      }
      const expRoutes = p.expectedRoutes;
      // contexts
      if (pb.inputContextState !== p.inputContextState) cIssues.push(`inputCtx=${pb.inputContextState} expected ${p.inputContextState}`);
      if (pb.outputContextState !== p.outputCtxState) cIssues.push(`outputCtxState=${pb.outputContextState} expected ${p.outputCtxState}`);
      if (pb.outputState !== p.outputState) cIssues.push(`outputState=${pb.outputState} expected ${p.outputState}`);
      if (p.diagOutputCtxState && pb.contextState !== p.diagOutputCtxState) cIssues.push(`bundle outputContextState=${pb.contextState} expected ${p.diagOutputCtxState}`);
      // transitions (cumulative + deltas)
      const t = p.transitions || {};
      const expPaused = t.currentlyPaused ?? 0;
      if (tr.currentlyPaused !== expPaused) cIssues.push(`currentlyPaused=${tr.currentlyPaused} expected ${expPaused}`);
      if (pb.routePauseCount != null && t.activeRoutePauseCount != null && pb.routePauseCount !== t.activeRoutePauseCount) cIssues.push(`activeRoutePauseCount=${pb.routePauseCount} expected ${t.activeRoutePauseCount}`);
      if (pb.routeResumeCount != null && t.activeRouteResumeCount != null && pb.routeResumeCount !== t.activeRouteResumeCount) cIssues.push(`activeRouteResumeCount=${pb.routeResumeCount} expected ${t.activeRouteResumeCount}`);
      if (t.activeRoutePauseCount === undefined && pb.routePauseCount != null && pb.routePauseCount !== expPaused) cIssues.push(`routePauseCount=${pb.routePauseCount} expected ${expPaused}`);
      if (t.pauseMin != null && !(num(tr.pause) && tr.pause >= t.pauseMin)) cIssues.push(`pause=${tr.pause}<${t.pauseMin}`);
      if (t.resumeMin != null && !(num(tr.resume) && tr.resume >= t.resumeMin)) cIssues.push(`resume=${tr.resume}<${t.resumeMin}`);
      const prev = prevById.get(c.id);
      const prevTr = prev?.playback?.elementTransitions;
      if (prevTr) {
        const pd = (tr.pause ?? 0) - (prevTr.pause ?? 0), rd = (tr.resume ?? 0) - (prevTr.resume ?? 0);
        if (t.pauseDeltaMin != null && pd < t.pauseDeltaMin) cIssues.push(`pauseDelta=${pd}<${t.pauseDeltaMin}`);
        if (t.pauseDeltaMax != null && pd > t.pauseDeltaMax) cIssues.push(`pauseDelta=${pd}>${t.pauseDeltaMax}`);
        if (t.resumeDeltaMin != null && rd < t.resumeDeltaMin) cIssues.push(`resumeDelta=${rd}<${t.resumeDeltaMin}`);
        if (t.resumeDeltaMax != null && rd > t.resumeDeltaMax) cIssues.push(`resumeDelta=${rd}>${t.resumeDeltaMax}`);
      }
      // play failures (total across routes) and per-route
      const pf = pb.playFailures || 0;
      if (p.playFailuresTotal.min != null && pf < p.playFailuresTotal.min) cIssues.push(`playFailures=${pf}<${p.playFailuresTotal.min}`);
      if (p.playFailuresTotal.max != null && pf > p.playFailuresTotal.max) cIssues.push(`playFailures=${pf}>${p.playFailuresTotal.max}`);
      // remote mic routes: reasons/gains/anchor state
      const tracks = g.remoteTracks || [];
      const routeReasonsActual = {};
      for (const rt of tracks) {
        const expReason = (p.routeReasons && p.routeReasons[rt.peerName]) ?? p.routeReason;
        routeReasonsActual[rt.peerName] = { reason: rt.reason, targetGain: rt.targetGain, gain: round4(rt.gainNodeValue), anchorPaused: rt.anchorPaused, anchorMuted: rt.anchorMuted, level: rt.level, playFailures: rt.playFailures };
        if (rt.reason !== expReason) cIssues.push(`${rt.peerName}:reason=${rt.reason} expected ${expReason}`);
        const expTarget = (p.routeGainTargets && has(p.routeGainTargets, rt.peerName)) ? p.routeGainTargets[rt.peerName]
          : ((rt.reason === 'ok' || rt.reason === 'member-muted') ? 2 : 0);
        if (rt.targetGain !== expTarget) cIssues.push(`${rt.peerName}:targetGain=${rt.targetGain} expected ${expTarget}`);
        if (expTarget === 2 && !(num(rt.gainNodeValue) && Math.abs(rt.gainNodeValue - 2) < 0.15)) cIssues.push(`${rt.peerName}:gain=${rt.gainNodeValue} expected ~2`);
        if (expTarget === 0 && !(num(rt.gainNodeValue) && rt.gainNodeValue < 0.03)) cIssues.push(`${rt.peerName}:gain=${rt.gainNodeValue} expected ~0`);
        if (expTarget === 1 && !(num(rt.gainNodeValue) && Math.abs(rt.gainNodeValue - 1) < 0.08)) cIssues.push(`${rt.peerName}:gain=${rt.gainNodeValue} expected ~1`);
        const expLevel = p.levels && has(p.levels, rt.peerName) ? p.levels[rt.peerName] : 2;
        if (rt.level !== expLevel) cIssues.push(`${rt.peerName}:level=${rt.level} expected ${expLevel}`);
        const expPausedPeer = p.anchorsPausedByPeer && has(p.anchorsPausedByPeer, rt.peerName) ? p.anchorsPausedByPeer[rt.peerName] : p.anchorPaused;
        if (rt.anchorPaused !== expPausedPeer) cIssues.push(`${rt.peerName}:anchorPaused=${rt.anchorPaused} expected ${expPausedPeer}`);
        if (rt.anchorMuted !== true) cIssues.push(`${rt.peerName}:anchorMuted=${rt.anchorMuted}`);
        if (p.routePlayFailures && p.routePlayFailures[rt.peerName] != null) {
          if (!(num(rt.playFailures) && rt.playFailures >= p.routePlayFailures[rt.peerName])) cIssues.push(`${rt.peerName}:playFailures=${rt.playFailures}<${p.routePlayFailures[rt.peerName]}`);
        } else if ((rt.playFailures || 0) !== 0) cIssues.push(`${rt.peerName}:playFailures=${rt.playFailures}`);
      }
      // anchors aggregate. The harness playback.anchors aggregate is derived from
      // remote MIC tracks only, so in a round with an active shared-sound route
      // (expectedRoutes = mic tracks + 1 sound) its .playing/.muted counts are one
      // short. Use the per-route records from the real exported bundle instead
      // (they cover every active route: mic + sound); fall back to playback.anchors
      // only when the bundle routes are unavailable.
      const liveAnchorRoutes = c.diagnostics?.live?.routes || [];
      const anchors = liveAnchorRoutes.length
        ? {
            total: liveAnchorRoutes.length,
            paused: liveAnchorRoutes.filter(r => r.anchorPaused === true).length,
            playing: liveAnchorRoutes.filter(r => r.anchorPaused === false).length,
            muted: liveAnchorRoutes.filter(r => r.anchorMuted === true).length,
          }
        : (pb.anchors || {});
      const expAnchPaused = expPaused;
      if ((anchors.total ?? 0) !== expRoutes) cIssues.push(`anchors.total=${anchors.total} expected ${expRoutes}`);
      if ((anchors.paused ?? 0) !== expAnchPaused) cIssues.push(`anchors.paused=${anchors.paused} expected ${expAnchPaused}`);
      if ((anchors.playing ?? 0) !== expRoutes - expAnchPaused) cIssues.push(`anchors.playing=${anchors.playing} expected ${expRoutes - expAnchPaused}`);
      if ((anchors.muted ?? 0) !== expRoutes) cIssues.push(`anchors.muted=${anchors.muted} expected ${expRoutes}`);
      expected[name] = {
        inputContextState: p.inputContextState, outputState: p.outputState, elementTransitions: { currentlyPaused: expPaused, pauseDeltaMin: t.pauseDeltaMin ?? null, resumeDeltaMin: t.resumeDeltaMin ?? null },
        playFailuresTotal: p.playFailuresTotal, routeReasons: p.routeReasons || p.routeReason, anchors: { total: expRoutes, paused: expAnchPaused },
      };
      actual[name] = {
        inputContextState: pb.inputContextState, outputState: pb.outputState, outputContextState: pb.outputContextState,
        elementTransitions: { pause: tr.pause, resume: tr.resume, currentlyPaused: tr.currentlyPaused, pauseDelta: prevTr ? (tr.pause ?? 0) - (prevTr.pause ?? 0) : null, resumeDelta: prevTr ? (tr.resume ?? 0) - (prevTr.resume ?? 0) : null, activeRoutePauseCount: tr.activeRoutePauseCount ?? null, activeRouteResumeCount: tr.activeRouteResumeCount ?? null },
        routePauseCount: pb.routePauseCount, routeResumeCount: pb.routeResumeCount,
        playFailures: pf, routePlayFailures: Object.fromEntries(tracks.map(rt => [rt.peerName, rt.playFailures || 0])),
        routes: routeReasonsActual, anchors, issues: cIssues,
      };
      if (cIssues.length) issues.push(`${name}: ${cIssues.join(', ')}`);
    }
    await env.check({
      id: `WEB-PLAY-${scenario}-${tag}`, category: 'playback', roundId: round.roundId,
      name: `[${round.phase}] AudioContext/播放/暂停恢复配对：输入输出状态、元素 pause/resume/currentlyPaused 与窗口增量、playFailures、逐路由 reason/targetGain/GainNode/锚点状态、left 客户端上下文关闭`,
      ok: issues.length === 0, expected, actual: { issues, clients: actual }, evidence: ev, severity: 'blocker', required: true,
    });
  }

  // =========================================================================
  // WEB-RTP-<tag>: real SFU inbound/outbound RTP, fields, lost=0, window deltas
  // =========================================================================
  {
    const expected = {}; const actual = {}; const issues = [];
    for (const c of entries) {
      const name = c.name, p = profileFor(name), isPresent = presentSet.has(c.id);
      const rtp = c.rtp || {};
      const rows = rtp.inbound || [], outs = rtp.outbound || [];
      const prev = prevById.get(c.id);
      const cIssues = [];
      if (!isPresent) {
        if (rows.length !== 0) cIssues.push(`left client inbound=${rows.length}`);
        if (outs.length !== 0) cIssues.push(`left client outbound=${outs.length}`);
        expected[name] = { state: 'left', inbound: 0, outbound: 0 };
        actual[name] = { state: 'left', inbound: rows.length, outbound: outs.length, issues: cIssues };
        if (cIssues.length) issues.push(`${name}: ${cIssues.join(', ')}`);
        continue;
      }
      const expRoutes = p.expectedRoutes;
      const expMicRows = presentNames.filter(n => n !== name).length;
      const expSoundRows = p.soundRoute.expected ? 1 : 0;
      if ((rtp.error ?? null) !== null) cIssues.push(`rtp.error=${JSON.stringify(rtp.error)}`);
      if (!rtp.sdp || typeof rtp.sdp.audioLevelOffered !== 'boolean' || typeof rtp.sdp.audioLevelNegotiated !== 'boolean') cIssues.push('sdp audioLevel fields missing');
      if (rtp.candidateAddressRedactionOk !== true) cIssues.push('candidateAddressRedactionOk!=true');
      if (!(rtp.rawUp > 0) || !(rtp.rawDown > 0)) cIssues.push(`raw stats rows up/down=${rtp.rawUp}/${rtp.rawDown}`);
      if (!(rtp.codecs || []).some(x => /audio\/opus/i.test(x))) cIssues.push('opus codec missing');
      if (rows.length !== expRoutes) cIssues.push(`inbound.length=${rows.length}!=${expRoutes}`);
      const micRows = rows.filter(r => r.trackKind === 'mic');
      const soundRows = rows.filter(r => r.trackKind === 'sound');
      if (micRows.length !== expMicRows) cIssues.push(`micRows=${micRows.length}!=${expMicRows}`);
      if (soundRows.length !== expSoundRows) cIssues.push(`soundRows=${soundRows.length}!=${expSoundRows}`);
      if (rows.some(r => r.trackKind !== 'mic' && r.trackKind !== 'sound')) cIssues.push('unexpected trackKind');
      let totalLost = 0, totalFrozen = 0, totalNullDelta = 0;
      for (const row of rows) {
        for (const k of INBOUND_REQUIRED) if (!has(row, k)) cIssues.push(`missing ${k}`);
        if (!aliasPeer(row.peerName) || !aliasPeer(row.peerId)) cIssues.push('peer not aliased');
        if (!(int(row.packetsReceived) && row.packetsReceived > 0)) cIssues.push('packetsReceived');
        if (!(int(row.packetsLost) && row.packetsLost === 0)) cIssues.push(`packetsLost=${row.packetsLost}`);
        totalLost += row.packetsLost || 0;
        if (!(int(row.bytesReceived) && row.bytesReceived > 0)) cIssues.push('bytesReceived');
        if (!(num(row.jitterMs) && row.jitterMs >= 0)) cIssues.push('jitterMs');
        if (!(num(row.jitterBufferDelayAvgMs) && row.jitterBufferDelayAvgMs > 0)) cIssues.push('jitterBufferDelayAvgMs');
        if (!(num(row.jitterBufferDelayCumulativeSeconds) && row.jitterBufferDelayCumulativeSeconds > 0)) cIssues.push('jitterBufferDelay cumulative');
        if (!(int(row.jitterBufferEmittedCount) && row.jitterBufferEmittedCount > 0)) cIssues.push('jitterBufferEmittedCount');
        for (const k of ['concealedSamples', 'silentConcealedSamples', 'concealmentEvents']) if (!(int(row[k]) && row[k] >= 0)) cIssues.push(`${k} type`);
        if (!(row.audioLevel === null || num(row.audioLevel))) cIssues.push('audioLevel type');
        const prevRows = prev?.rtp?.inbound || [];
        const prevRow = prevRows.find(pr => (row.ssrc != null && pr.ssrc != null) ? String(pr.ssrc) === String(row.ssrc) : (pr.peerName === row.peerName && pr.trackKind === row.trackKind)) || null;
        const isNewStream = !!prev && !prevRow;
        const wd = row.windowDelta;
        // A scenario may explicitly allow N frozen inbound rows (e.g. a member
        // muting their mic: the SFU stops forwarding that member's stream, so
        // that one row's packet counter legitimately stops growing). Such a row
        // is bounded by maxFrozenInbound; it must not additionally fail the
        // generic growth checks that apply to the other continuing streams.
        const allowFrozenRow = (p.rtp.maxFrozenInbound ?? 0) > 0 && wd != null && wd.packetsReceived === 0;
        if (wd == null) {
          totalNullDelta++;
          if (!isNewStream && !p.rtp.allowNullDeltaAny) cIssues.push(`windowDelta null on continuing stream (${row.trackKind})`);
          else if (prevRound && !prev && !p.rtp.allowNullDeltaAny) cIssues.push('windowDelta null without previous round');
        } else {
          for (const k of WINDOW_DELTA_REQUIRED) if (!(k in wd)) cIssues.push(`windowDelta.${k} missing`);
          if (wd.packetsLost != null && wd.packetsLost !== 0) cIssues.push(`windowDelta.packetsLost=${wd.packetsLost}`);
          if (!num(wd.packetsReceived) || !num(wd.bytesReceived)) cIssues.push('windowDelta numbers');
          if (wd.packetsReceived === 0) totalFrozen++;
          // New streams after leave/rejoin may legitimately have a null or zero
          // first-window delta; continuing streams must grow unless the scenario
          // explicitly allows frozen rows (e.g. member mic off / sender paused).
          if (p.rtp.requireGrowth && !isNewStream && !allowFrozenRow) {
            if (!(wd.packetsReceived > 0) || !(wd.bytesReceived > 0)) cIssues.push(`windowDelta growth<=0 (${row.trackKind}, pkts=${wd.packetsReceived})`);
          }
        }
        if (prevRow && !p.rtp.allowReset) {
          if (!(row.packetsReceived >= prevRow.packetsReceived)) cIssues.push(`packetsReceived regressed (${row.trackKind})`);
          if (!(row.packetsLost >= prevRow.packetsLost)) cIssues.push('packetsLost regressed');
          if (!(row.concealedSamples >= prevRow.concealedSamples)) cIssues.push('concealedSamples regressed');
          if (!(row.silentConcealedSamples >= prevRow.silentConcealedSamples)) cIssues.push('silentConcealedSamples regressed');
          // a continuing stream that is not deliberately paused/frozen must grow cumulatively
          if (p.rtp.requireGrowth && !allowFrozenRow && !(row.packetsReceived > prevRow.packetsReceived)) cIssues.push(`continuing stream not growing (${row.trackKind})`);
        }
      }
      if (totalLost !== 0) cIssues.push(`inbound packetsLost sum=${totalLost}`);
      if (totalFrozen > (p.rtp.maxFrozenInbound ?? 0)) cIssues.push(`frozen inbound rows=${totalFrozen}>${p.rtp.maxFrozenInbound ?? 0}`);
      if (totalNullDelta > (p.rtp.allowNullDeltaCount ?? 0) && !p.rtp.allowNullDeltaAny) {
        // null deltas are only acceptable for genuinely new streams (leave/rejoin)
        const newCount = rows.filter(row => {
          const prevRows = prev?.rtp?.inbound || [];
          return !!prev && !prevRows.some(pr => (row.ssrc != null && pr.ssrc != null) ? String(pr.ssrc) === String(row.ssrc) : (pr.peerName === row.peerName && pr.trackKind === row.trackKind));
        }).length;
        if (totalNullDelta > newCount) cIssues.push(`null windowDelta rows=${totalNullDelta} > new streams=${newCount}`);
      }
      // outbound audio rows
      for (const tgt of p.audio.outboundTargets) {
        const matches = outs.filter(o => o.senderKind === tgt.senderKind);
        if (!matches.length) { cIssues.push(`outbound ${tgt.senderKind} row missing`); continue; }
        const m = matches[0];
        if (!(int(m.packetsSent) && (tgt.minPackets == null ? m.packetsSent > 0 : m.packetsSent >= tgt.minPackets))) cIssues.push(`outbound ${tgt.senderKind} packetsSent=${m.packetsSent}`);
        if (tgt.requireBytes !== false && !(int(m.bytesSent) && m.bytesSent > 0)) cIssues.push(`outbound ${tgt.senderKind} bytesSent=${m.bytesSent}`);
        if (tgt.targetBitrate != null && m.targetBitrate !== tgt.targetBitrate) cIssues.push(`outbound ${tgt.senderKind} targetBitrate=${m.targetBitrate}!=${tgt.targetBitrate}`);
        if ((tgt.minPackets || 0) > 0 && !(int(m.packetsSent) && m.packetsSent > 0)) cIssues.push(`outbound ${tgt.senderKind} not sending`);
        // window delta: growth expected unless frozen by scenario (e.g. mic off / stopped sound)
        const frozenKind = (p.audio.frozenOutboundKinds || []).includes(tgt.senderKind);
        // Only a previously SENDING row counts as the same sender; a dormant
        // 0-packet row (e.g. sound before the first share) is treated as new.
        const prevOut = (prev?.rtp?.outbound || []).find(po => po.senderKind === tgt.senderKind && (po.packetsSent || 0) > 0) || null;
      if (m.windowDelta != null) {
          if (!num(m.windowDelta.packetsSent) || !num(m.windowDelta.bytesSent)) cIssues.push(`outbound ${tgt.senderKind} windowDelta numbers`);
          if (!frozenKind && tgt.requireGrowth !== false && !(m.windowDelta.packetsSent > 0)) cIssues.push(`outbound ${tgt.senderKind} windowDelta packetsSent=${m.windowDelta.packetsSent}`);
        } else if (!frozenKind && prevOut && tgt.requireGrowth !== false && !p.audio.allowOutboundReset) cIssues.push(`outbound ${tgt.senderKind} windowDelta null`);
        if (prevOut && tgt.requireGrowth !== false && !frozenKind && !p.audio.allowOutboundReset && !(m.packetsSent > prevOut.packetsSent)) cIssues.push(`outbound ${tgt.senderKind} packetsSent not increasing`);
      }
      for (const kind of (p.audio.frozenOutboundKinds || [])) {
        const m = outs.find(o => o.senderKind === kind);
        if (!m) cIssues.push(`frozen outbound ${kind} row missing`);
        else if (!(int(m.packetsSent) && m.packetsSent > 0)) cIssues.push(`frozen outbound ${kind} packetsSent=${m.packetsSent} expected cumulative>0`);
      }
      // any other audio senders with packets must be expected
      for (const o of outs) {
        if (o.senderKind == null) continue;
        const expectedKinds = [...p.audio.outboundTargets.map(x => x.senderKind), ...(p.audio.frozenOutboundKinds || []), ...(p.audio.allowedKinds || [])];
        if (!expectedKinds.includes(o.senderKind) && (o.packetsSent || 0) > 0) cIssues.push(`unexpected sending outbound row ${o.senderKind} (${o.packetsSent} pkts)`);
      }
      expected[name] = {
        inbound: expRoutes, micRows: expMicRows, soundRows: expSoundRows, requiredFields: INBOUND_REQUIRED.length,
        packetsLost: 0, requireGrowth: p.rtp.requireGrowth, maxFrozenInbound: p.rtp.maxFrozenInbound ?? 0,
        outboundTargets: p.audio.outboundTargets, frozenOutboundKinds: p.audio.frozenOutboundKinds,
      };
      actual[name] = {
        inbound: rows.length, micRows: micRows.length, soundRows: soundRows.length, totalLost, frozenInbound: totalFrozen, nullDelta: totalNullDelta,
        sdp: rtp.sdp, candidateAddressRedactionOk: rtp.candidateAddressRedactionOk,
        inboundRows: rows.map(r => ({ kind: r.trackKind, ssrc: r.ssrc ?? null, packets: r.packetsReceived, lost: r.packetsLost, bytes: r.bytesReceived, jitterMs: r.jitterMs, jbAvgMs: r.jitterBufferDelayAvgMs, concealed: r.concealedSamples, silentConcealed: r.silentConcealedSamples, deltaPackets: r.windowDelta?.packetsReceived ?? null })),
        outbound: outs.map(o => ({ sender: o.senderKind, packetsSent: o.packetsSent, bytesSent: o.bytesSent, targetBitrate: o.targetBitrate, deltaPackets: o.windowDelta?.packetsSent ?? null })),
        issues: cIssues,
      };
      if (cIssues.length) issues.push(`${name}: ${cIssues.join(', ')}`);
    }
    await env.check({
      id: `WEB-RTP-${scenario}-${tag}`, category: 'rtp', roundId: round.roundId,
      name: `[${round.phase}] 真实本地 SFU RTP：入站流数=期望路由（含共享 sound 路由）、schema3 字段齐全、packetsLost=0、窗口增量/累计单调、出站 sender（mic/sound）计数与 targetBitrate、left 客户端无 RTP 行`,
      ok: issues.length === 0, expected, actual: { issues, clients: actual }, evidence: ev, severity: 'blocker', required: true,
    });
  }

  // =========================================================================
  // WEB-SIG-<tag>: master RMS windows (>=20 x 150 ms), route signals/measures
  // =========================================================================
  {
    const expected = {}; const actual = {}; const issues = [];
    for (const c of entries) {
      const name = c.name, p = profileFor(name), isPresent = presentSet.has(c.id);
      const s = c.signal || {};
      const cIssues = [];
      if (!isPresent) {
        if ((s.windows || 0) !== 0 || (s.routeSignals || []).length !== 0 || (s.routeMeasures || []).length !== 0) cIssues.push(`left client sampled windows=${s.windows || 0}`);
        expected[name] = { state: 'left', windows: 0 };
        actual[name] = { state: 'left', windows: s.windows || 0, issues: cIssues };
        if (cIssues.length) issues.push(`${name}: ${cIssues.join(', ')}`);
        continue;
      }
      const sg = p.signal;
      if (s.masterError) cIssues.push(`masterError=${s.masterError}`);
      if (s.windowMs !== 150) cIssues.push(`windowMs=${s.windowMs}!=150`);
      if ((s.windows || 0) < (sg.windowsMin ?? 20)) cIssues.push(`windows=${s.windows}<${sg.windowsMin ?? 20}`);
      if ((s.rmsList || []).length !== s.windows) cIssues.push('rmsList length');
      if (sg.silentWindows != null && s.silentWindows !== sg.silentWindows) cIssues.push(`silentWindows=${s.silentWindows} expected ${sg.silentWindows}`);
      if (sg.silentWindowsMin != null && s.silentWindows < sg.silentWindowsMin) cIssues.push(`silentWindows=${s.silentWindows}<${sg.silentWindowsMin}`);
      if (sg.meanRmsMin != null && !(num(s.meanRms) && s.meanRms >= sg.meanRmsMin)) cIssues.push(`meanRms=${s.meanRms}<${sg.meanRmsMin}`);
      if (sg.meanRmsMax != null && !(num(s.meanRms) && s.meanRms < sg.meanRmsMax)) cIssues.push(`meanRms=${s.meanRms}>=${sg.meanRmsMax}`);
      if (sg.peakMax != null && !(num(s.peak) && s.peak > 0 && s.peak < sg.peakMax)) cIssues.push(`peak=${s.peak}>=${sg.peakMax}`);
      if (sg.peakMaxAbs != null && !(num(s.peak) && s.peak <= sg.peakMaxAbs)) cIssues.push(`peak=${s.peak}>${sg.peakMaxAbs}`);
      if (!s.tap || s.tap.finalSource == null) cIssues.push('master tap missing');
      if (s.tap && s.tap.contextState !== p.outputCtxState) cIssues.push(`tap ctx=${s.tap.contextState} expected ${p.outputCtxState}`);
      // routeSignals: count = active routes (mic + sound), aliased, speaking/quiet RMS bounds
      const sigs = s.routeSignals || [];
      if (sigs.length !== p.routeSignals.count) cIssues.push(`routeSignals=${sigs.length}!=${p.routeSignals.count}`);
      for (const sig of sigs) {
        if (!aliasPeer(sig.peerName) || !/^成员\d+-[a-z]+$/.test(sig.routeId || '')) cIssues.push('routeSignal not aliased');
        // Shared-sound routes (kind=sound) intentionally have NO speech-highlight
        // analyser in the app (only voice/mic routes carry the speaking halo), so
        // their routeSignal rms/peak/rmsDb are null and `speaking` is just the
        // sharer's microphone speech flag. Shared-sound level/gain/mute is
        // measured with real track taps (WEB-E2E-06 shared-sound matrix) and the
        // sound route gain/reason is checked in WEB-GRAPH. Apply the numeric and
        // speaking/quiet RMS bounds to voice (mic) routes only; if a sound route
        // does report numbers, they must still be numeric.
        if (sig.kind === 'sound') {
          if (sig.rms != null && !(num(sig.rms) && num(sig.peak) && num(sig.rmsDb))) cIssues.push('sound routeSignal numbers');
          continue;
        }
        // A route that is truly silent (e.g. its member turned their mic off:
        // rms=0, peak=0) has no finite dB value, so rmsDb is null. Numbers are
        // still required; rmsDb may only be null when rms is exactly 0.
        if (!(num(sig.rms) && num(sig.peak) && (num(sig.rmsDb) || sig.rms === 0))) cIssues.push('routeSignal numbers');
        if (sig.speaking === true && !(sig.rms > p.routeSignals.speakingMinRms)) cIssues.push(`speaking signal rms=${sig.rms}<=${p.routeSignals.speakingMinRms}`);
        if (sig.speaking === false && !(sig.rms < p.routeSignals.quietMaxRms)) cIssues.push(`quiet signal rms=${sig.rms}>=${p.routeSignals.quietMaxRms}`);
      }
      // routeMeasures: page-side analyser taps on remote MIC tracks only. The
      // harness taps peers whose mic is open (p.mic true); a member-muted peer
      // (mic off, route kept at 200% for member-mute classification) is
      // intentionally excluded from the track taps and is covered by the
      // group's own direct route measurement instead.
      const measures = s.routeMeasures || [];
      const mutedPeers = new Set((c.graph?.remoteTracks || []).filter(rt => rt.reason === 'member-muted').map(rt => rt.peerName));
      const remotes = presentNames.filter(n => n !== name && !mutedPeers.has(n));
      const mNames = measures.map(m => m.name).sort();
      if (JSON.stringify(mNames) !== JSON.stringify([...remotes].sort())) cIssues.push(`routeMeasures names=${mNames.join(',')} expected ${[...remotes].sort().join(',')}`);
      for (const m of measures) {
        if (!m.ok) { cIssues.push(`routeMeasure ${m.name} failed: ${m.error || 'unknown'}`); continue; }
        const expGain = p.routeMeasures.expectedGain ?? 2;
        if (Math.abs((m.gainValue ?? 0) - expGain) >= (p.routeMeasures.gainTolerance ?? 0.15)) cIssues.push(`routeMeasure ${m.name} gain=${m.gainValue} expected ~${expGain}`);
        if (m.contextState !== p.outputCtxState) cIssues.push(`routeMeasure ${m.name} ctx=${m.contextState}`);
        const isTalker = talkerNames.includes(m.name);
        if (isTalker && p.routeMeasures.talkers && !(m.rms > 0.02)) cIssues.push(`talker ${m.name} rms=${m.rms}<=0.02`);
        if (!isTalker && p.routeMeasures.quiet && !(m.rms < 0.02)) cIssues.push(`quiet ${m.name} rms=${m.rms}>=0.02`);
      }
      expected[name] = {
        windowMs: 150, windows: `>=${sg.windowsMin ?? 20}`, silentWindows: sg.silentWindows ?? sg.silentWindowsMin ?? 'any',
        meanRms: `${sg.meanRmsMin ?? '-'}..${sg.meanRmsMax ?? '-'}`, peakMax: sg.peakMax, routeSignals: p.routeSignals.count,
      };
      actual[name] = {
        windowMs: s.windowMs, windows: s.windows, silentWindows: s.silentWindows, meanRms: s.meanRms, minRms: s.minRms, maxRms: s.maxRms, peak: s.peak,
        tap: s.tap ? { finalSource: s.tap.finalSource, contextState: s.tap.contextState, outputGuardPresent: s.tap.outputGuardPresent } : null,
        routeSignals: sigs.map(x => ({ peer: x.peerName, route: x.routeId, kind: x.kind, speaking: x.speaking, rms: x.rms, peak: x.peak, rmsDb: x.rmsDb })),
        routeMeasures: measures.map(m => ({ name: m.name, ok: m.ok, rms: m.rms, peak: m.peak, gain: m.gainValue, error: m.error || null })),
        issues: cIssues,
      };
      if (cIssues.length) issues.push(`${name}: ${cIssues.join(', ')}`);
    }
    await env.check({
      id: `WEB-SIG-${scenario}-${tag}`, category: 'gain', roundId: round.roundId,
      name: `[${round.phase}] master 输出 20×150ms 真实采样（按期望包络：稳态/故障静默/恢复）、路由信号与角色一致、每路 mic tap gain/context、left 客户端无采样`,
      ok: issues.length === 0, expected, actual: { issues, clients: actual }, evidence: ev, severity: 'blocker', required: true,
    });
  }

  // =========================================================================
  // WEB-LIFE-<tag>: cross-round continuity — route/source/element/audit counters
  // =========================================================================
  {
    const expected = {}; const actual = {}; const issues = [];
    for (const c of entries) {
      const name = c.name, p = profileFor(name);
      const prev = prevById.get(c.id);
      const g = c.graph || {}, cnt = g.counters || {};
      const prevG = prev?.graph || {}, prevCnt = prevG.counters || {};
      const cIssues = [];
      if (!prevRound || !prev) {
        expected[name] = { note: 'first round: no previous counter baseline' };
        actual[name] = { note: 'first round' };
        continue;
      }
      const deltas = {};
      const expDeltas = {};
      for (const k of STEADY_COUNTER_KEYS) {
        deltas[k] = (cnt[k] ?? 0) - (prevCnt[k] ?? 0);
        expDeltas[k] = p.continuity[k] ?? 0;
        if (deltas[k] !== expDeltas[k]) cIssues.push(`${k} delta=${deltas[k]} expected ${expDeltas[k]}`);
        if (p.continuity[k] === undefined && !(k in p.continuity) && k !== 'outputCreateCount' && k !== 'outputCloseCount' && k !== 'auditSourcesCreated' && k !== 'auditSourcesDisconnected') {
          // always-zero expected by default (already compared above)
        }
      }
      expected[name] = { deltas: expDeltas };
      actual[name] = { deltas, prevActiveRoutes: prevG.activeRoutes, activeRoutes: g.activeRoutes, issues: cIssues };
      if (cIssues.length) issues.push(`${name}: ${cIssues.join(', ')}`);
    }
    await env.check({
      id: `WEB-LIFE-${scenario}-${tag}`, category: 'lifecycle', roundId: round.roundId,
      name: `[${round.phase}] 跨轮资源连续性：相对上一轮 route/Source/Element/audit Source 创建/释放/输出上下文增量精确匹配期望（无重建风暴、无重复 Source、动作增量正确）`,
      ok: issues.length === 0, expected, actual: { issues, clients: actual }, evidence: ev, severity: 'blocker', required: true,
    });
  }

  return { roundId: round.roundId, tag };
}

// Convenience: verify all-rounds-steady per-client signal bounds relative to a
// measured baseline map ({ [name]: meanRms }) for "unaffected members" checks.
export function unaffectedBounds(baselineMeanRms, { low = 0.85, high = 1.15 } = {}) {
  const out = {};
  for (const [name, v] of Object.entries(baselineMeanRms || {})) {
    if (num(v)) out[name] = { meanRmsMin: +(v * low).toFixed(4), meanRmsMax: +(v * high).toFixed(4) };
  }
  return out;
}

export default { verifyRound, unaffectedBounds };
