// Page-side helper functions for the Phase 2 action scenarios (WEB-E2E-02..06).
//
// Every export here is a SELF-CONTAINED function that gets serialized into a
// headless Chrome page by the five-client harness (`env.eval(client, fn, ...args)`).
// They must never close over Node-side variables: only page globals from
// site/app.js (audioDiagnostics, audioRouteStats, peers, self, tracks, processors,
// senders, ctx, room, watching, ...) and the QA audit preload (`window.__qa`,
// `window.__audit`) may be referenced.
//
// Nothing in this file changes product code: measurements are read-only taps on
// the already-existing analysers/bus; fault injection (autoplay / sink / fake
// display capture / synthetic mic capture) is installed per scenario and always
// labelled "fault-injection" / "synthetic-audio" in the unified result.

// ---------------------------------------------------------------------------
// Master output signal: >= N windows of master RMS/peak from the existing output
// graph (QA zero-gain analyser taps; does not alter app routing). Re-taps after an
// output AudioContext rebuild (leave/rejoin or suspend/resume recreation).
// ---------------------------------------------------------------------------
export async function pfMasterSample({ windows = 20, windowMs = 150, silentThreshold = 0.01 } = {}) {
  const dbg = window.soundIsleAudioDebug || {};
  if (!dbg.outputCtx || typeof __qa === 'undefined') {
    return { error: 'no output AudioContext (client not in room?)', windows: 0, silentWindows: 0 };
  }
  if (__qa._master && __qa._master.ctx !== dbg.outputCtx) __qa.releaseMaster();
  const tap = __qa.tapMaster();
  if (!tap.ok) return { error: tap.error || 'tapMaster failed', windows: 0, silentWindows: 0 };
  // AudioContext clock: while a context is suspended the render thread is halted
  // and currentTime stops advancing. This is the reliable evidence that no audio
  // is being rendered during an output-suspend fault; AnalyserNode buffers may
  // simply retain their last pre-suspend block (so their RMS is recorded but is
  // NOT used as proof of silence).
  const ctxRef = dbg.outputCtx;
  const contextStateAtStart = ctxRef ? ctxRef.state : null;
  const ctxTimeStart = ctxRef ? ctxRef.currentTime : null;
  await __qa.sleep(350); // let the newly tapped analysers fill
  const rmsList = [];
  let peak = 0, minRms = Infinity, maxRms = 0, limiterReductionDbMin = 0, finalSource = tap.finalSource || null;
  for (let i = 0; i < windows; i++) {
    const m = await __qa.measureMaster(windowMs);
    if (!m || m.error) return { error: (m && m.error) || 'measureMaster failed', windows: rmsList.length, silentWindows: 0 };
    const r = Number(m.finalRms ?? m.postRms);
    const p = Number(m.finalPeak ?? m.postPeak);
    if (Number.isFinite(r)) rmsList.push(+r.toFixed(4));
    if (Number.isFinite(p) && p > peak) peak = p;
    if (Number.isFinite(r)) { if (r < minRms) minRms = r; if (r > maxRms) maxRms = r; }
    if (Number.isFinite(m.limiterReductionDbMin) && m.limiterReductionDbMin < limiterReductionDbMin) limiterReductionDbMin = m.limiterReductionDbMin;
    if (m.finalSource) finalSource = m.finalSource;
  }
  const meanRms = rmsList.length ? rmsList.reduce((a, b) => a + b, 0) / rmsList.length : 0;
  const ctxTimeEnd = ctxRef ? ctxRef.currentTime : null;
  const ctxTimeAdvanced = (ctxTimeStart != null && ctxTimeEnd != null) ? Number((ctxTimeEnd - ctxTimeStart).toFixed(4)) : null;
  return {
    requestedWindows: windows, requestedWindowMs: windowMs, windows: rmsList.length,
    windowMs, silentThreshold,
    meanRms: +meanRms.toFixed(4), minRms: +(Number.isFinite(minRms) ? minRms : 0).toFixed(4),
    maxRms: +maxRms.toFixed(4), peak: +peak.toFixed(4),
    silentWindows: rmsList.filter(r => r < silentThreshold).length,
    rmsList, limiterReductionDbMin: +Number(limiterReductionDbMin || 0).toFixed(2),
    finalSource, contextState: ctxRef ? ctxRef.state : null,
    contextStateAtStart, ctxTimeStart, ctxTimeEnd, ctxTimeAdvanced,
    finalIsLimiter: tap.finalIsLimiter ?? null, outputGuardPresent: tap.outputGuardPresent ?? null,
  };
}

// ---------------------------------------------------------------------------
// Comprehensive read-only snapshot used for before/after evidence of each action.
// ---------------------------------------------------------------------------
export function pfSnapshot() {
  const d = audioDiagnostics();
  const s = audioRouteStats();
  const a = __qa.snapshot();
  const anchors = __qa.audioElements();
  const dbg = window.soundIsleAudioDebug || {};
  const selfPeers = self ? peers.get(self.id) : null;

  // NOTE (privacy): raw page identifiers (peer/route/track IDs, device IDs) are
  // kept only inside page-side lookups and never returned to Node evidence.
  const routes = (d.routes || []).map(r => ({
    peerName: r.peerName, kind: r.kind,
    trackPresent: !!r.track, trackReadyState: r.trackReadyState, trackMuted: !!r.trackMuted,
    level: r.level, targetGain: r.targetGain,
    gainNodeValue: r.gainNodeValue == null ? null : +Number(r.gainNodeValue).toFixed(4),
    reason: r.reason, reasons: r.reasons, muteReason: r.muteReason, muteReasons: r.muteReasons || [],
    memberMuted: !!r.memberMuted, userMuted: !!r.userMuted, userDeafened: !!r.userDeafened, shareMuted: !!r.shareMuted,
    effectiveMuted: !!r.effectiveMuted, anchorPaused: r.anchorPaused, anchorMuted: r.anchorMuted, volume: r.volume,
    currentTime: r.currentTime == null ? null : +Number(r.currentTime).toFixed(2),
    playFailures: r.playFailures || 0, playSuccesses: r.playSuccesses || 0, playBlocked: !!r.playBlocked,
    playError: r.playError ? { name: r.playError.name, message: r.playError.message } : null,
    contextState: r.contextState, outputCtxState: r.outputCtxState,
    transitions: r.elementTransitions ? {
      pause: r.elementTransitions.pause, resume: r.elementTransitions.resume,
      pausedSeen: r.elementTransitions.pausedSeen,
      firstPauseAt: r.elementTransitions.firstPauseAt, firstResumeAt: r.elementTransitions.firstResumeAt,
      lastAbnormalReason: r.elementTransitions.lastAbnormalReason,
    } : null,
  }));

  const peersList = [...peers.values()].map(p => ({
    name: p.name, isSelf: p === self, mic: !!p.mic, screen: !!p.screen, sound: !!p.sound, deaf: !!p.deaf,
    speaking: !!p.speaking, talk: p.main?.box?.classList.contains('talk') ?? null,
    level: p.level,
    tracks: {
      mic: p.tracks?.mic ? { readyState: p.tracks.mic.readyState, muted: !!p.tracks.mic.muted } : null,
      screen: p.tracks?.screen ? { readyState: p.tracks.screen.readyState } : null,
      sound: p.tracks?.sound ? { readyState: p.tracks.sound.readyState, muted: !!p.tracks.sound.muted } : null,
    },
    hasRoute: { mic: !!p.audioRoutes?.mic, screen: !!p.audioRoutes?.screen, sound: !!p.audioRoutes?.sound },
    routeGain: {
      mic: p.audioRoutes?.mic?.gain?.gain?.value ?? null,
      sound: p.audioRoutes?.sound?.gain?.gain?.value ?? null,
    },
    routeTargetGain: { mic: p.audioRoutes?.mic?.targetGain ?? null, sound: p.audioRoutes?.sound?.targetGain ?? null },
    share: p.share ? {
      soundMuted: !!p.share.soundMuted, soundLevel: p.share.soundLevel,
      soundButtonHidden: p.share.soundButton?.hidden ?? null,
      soundButtonText: p.share.soundButton?.textContent || '',
      hasSoundRange: !!p.share.soundRange,
      videoConnected: p.share.video?.isConnected ?? null,
      videoPaused: p.share.video?.paused ?? null,
      videoWidth: p.share.video?.videoWidth ?? null,
      hasVideoTrack: !!p.tracks?.screen,
    } : null,
  }));

  // Per-track app source accounting from the QA audit prototype observer.
  // Keys are "<peerName>:<kind>" (raw track ids stay inside the page only).
  const trackSourceMap = {};
  for (const p of peers.values()) {
    for (const kind of ['mic', 'screen', 'sound']) {
      const t = p.tracks ? p.tracks[kind] : null;
      if (!t || !t.id) continue;
      const list = a.sourceDetails.filter(x => x.trackIds.includes(t.id));
      trackSourceMap[`${p.name}:${kind}`] = {
        count: list.length,
        routeSources: list.filter(x => x.hasRouteGain).length,
        otherSources: list.filter(x => !x.hasRouteGain).length,
        live: list.filter(x => x.alive && !x.disconnected).length,
        disconnected: list.filter(x => x.disconnected).length,
      };
    }
  }

  const ownTrackSource = id => {
    if (!id) return null;
    const list = a.sourceDetails.filter(x => x.trackIds.includes(id));
    return { count: list.length, routeSources: list.filter(x => x.hasRouteGain).length, otherSources: list.filter(x => !x.hasRouteGain).length, live: list.filter(x => x.alive && !x.disconnected).length };
  };

  const selfTrack = tracks.mic || null;
  const selfProc = selfTrack ? processors.get(selfTrack) : null;
  const gateCalls = a.addModuleCalls.filter(c => /\/gate\.js$/.test(c.url));
  const dom = {
    audios: document.querySelectorAll('#audios audio').length,
    tiles: document.querySelectorAll('#tiles .tile').length,
    shareBoxes: document.getElementById('shares')?.childElementCount ?? null,
    sharesHidden: document.getElementById('shares')?.hidden ?? null,
    streamButtons: document.querySelectorAll('#streams button').length,
    streamsHidden: document.getElementById('streams')?.hidden ?? null,
    streamButtonTexts: [...document.querySelectorAll('#streams button')].map(b => b.textContent),
    unlockHidden: document.getElementById('unlock')?.hidden ?? null,
    micButtonText: document.getElementById('mic')?.textContent || '',
    deafButtonText: document.getElementById('deaf')?.textContent || '',
    screenButtonText: document.getElementById('screen')?.textContent || '',
    outDeviceHasSelection: !!(document.getElementById('outDevice')?.value),
    speakerSelectHasSelection: !!(document.getElementById('speakerSelect')?.value),
    outDeviceSelectedIsDefault: document.getElementById('outDevice') ? document.getElementById('outDevice').value === '' : null,
    outDeviceOptionCount: document.getElementById('outDevice')?.options?.length ?? null,
    outDeviceOptionTexts: [...(document.getElementById('outDevice')?.options || [])].map(o => o.textContent),
    peopleCount: document.querySelectorAll('#people .person').length,
    hasMemberVolumeRange: !!document.querySelector('#people input[type=range][title^="成员语音音量"]'),
    hasShareVolumeRange: !!document.querySelector('#shares input.shareVolume'),
    toast: { text: document.getElementById('toast')?.textContent || '', hidden: document.getElementById('toast')?.hidden ?? null },
  };

  return {
    at: Date.now(),
    room: room ? { code: 'present', title: 'present', selfName: self?.name || null } : null,
    diag: {
      version: d.version, activeRoutes: d.activeRoutes, activeElements: d.activeElements,
      summary: d.summary?.reason, summaryReasons: d.summary?.reasons,
      unlockRequired: d.unlockRequired, unlockArmed: d.unlockArmed, unlockVisible: d.unlockVisible, deaf: d.deaf,
      deviceChanges: d.deviceChanges,
      inputContextState: typeof ctx === 'undefined' ? null : (ctx ? ctx.state : 'null'),
      outputContextState: d.output.state,
      output: {
        state: d.output.state, createCount: d.output.createCount, closeCount: d.output.closeCount,
        resumeAttempts: d.output.resumeAttempts, resumeFailures: d.output.resumeFailures,
        resumeError: d.output.resumeError ? { name: d.output.resumeError.name, reason: d.output.resumeError.reason } : null,
        sinkSupported: d.output.sinkSupported,
        requestedSinkIsDefault: d.output.requestedSink === '', appliedSinkIsDefault: d.output.appliedSink === '',
        ctxSinkIsDefault: (dbg.outputCtx?.sinkId ?? '') === '',
        sinkError: d.output.sinkError ? { name: d.output.sinkError.name, reason: d.output.sinkError.reason, fallbackAttempted: d.output.sinkError.fallbackAttempted, fallbackSucceeded: d.output.sinkError.fallbackSucceeded } : null,
        sinkErrorsCount: (d.output.sinkErrors || []).length,
        sinkEvents: (d.output.sinkEvents || []).slice(-8).map(e => ({ reason: e.reason, requested: e.requested, ok: e.ok, errorName: e.errorName })),
        stateEvents: (d.output.stateEvents || []).slice(-8).map(e => e.state),
        resumeErrorName: d.output.resumeError?.name || null,
      },
      counters: {
        sourcesCreated: d.sourcesCreated, sourcesReleased: d.sourcesReleased,
        elementsCreated: d.elementsCreated, elementsReleased: d.elementsReleased,
        routesCreated: d.routesCreated, routesReplaced: d.routesReplaced, routesReleased: d.routesReleased,
        activeRoutes: d.activeRoutes, activeElements: d.activeElements,
        activeStreamSources: d.streamSources, mediaElementSources: d.mediaElementSources,
        gains: d.gains,
      },
      recentRoutes: (d.recentRoutes || []).slice(-6).map(x => ({ peerName: x.peerName, kind: x.kind, endReason: x.endReason, reason: x.reason })),
    },
    self: self ? {
      name: self.name,
      mic: !!tracks.mic, micReadyState: tracks.mic?.readyState || null,
      micRawReadyState: selfProc?.raw?.readyState || null,
      processorCount: processors.size,
      hasGate: !!selfProc?.gate, gateIsWorklet: !!selfProc?.gate && selfProc.gate instanceof AudioWorkletNode,
      gateInputs: selfProc?.gate?.numberOfInputs ?? null, gateOutputs: selfProc?.gate?.numberOfOutputs ?? null,
      filterType: selfProc?.filter?.type || null, highpass: selfProc?.filter?.frequency?.value ?? null,
      screenPresent: !!tracks.screen, screenReadyState: tracks.screen?.readyState || null,
      soundPresent: !!tracks.sound, soundReadyState: tracks.sound?.readyState || null,
      senderTracks: { mic: !!(senders?.mic && senders.mic.track), screen: !!(senders?.screen && senders.screen.track), sound: !!(senders?.sound && senders.sound.track) },
      senderTrackMatchesOwn: {
        mic: !!(tracks.mic && senders?.mic?.track && senders.mic.track.id === tracks.mic.id),
        screen: !!(tracks.screen && senders?.screen?.track && senders.screen.track.id === tracks.screen.id),
        sound: !!(tracks.sound && senders?.sound?.track && senders.sound.track.id === tracks.sound.id),
      },
      senderKinds: senders ? Object.keys(senders) : [],
      watchingPeerName: typeof watching === 'undefined' ? null : ((watching && peers.get(watching)?.name) || null),
      inputCtxState: typeof ctx === 'undefined' ? null : (ctx ? ctx.state : 'null'),
      selfMicTrackSources: ownTrackSource(tracks.mic?.id),
      selfScreenTrackSources: ownTrackSource(tracks.screen?.id),
      selfSoundTrackSources: ownTrackSource(tracks.sound?.id),
      selfPeer: selfPeers ? { mic: !!selfPeers.mic, screen: !!selfPeers.screen, sound: !!selfPeers.sound, speaking: !!selfPeers.speaking, talk: selfPeers.main?.box?.classList.contains('talk') ?? null } : null,
    } : null,
    routes, peers: peersList, trackSourceMap,
    anchors: anchors.map(x => ({ paused: x.paused, muted: x.muted, volume: x.volume, currentTime: +Number(x.currentTime || 0).toFixed(2), readyState: x.readyState, connected: x.connected, trackCount: x.trackIds.length })),
    // Same definitions as the in-app diagnostics bundle (runtime.liveTracks /
    // runtime.dormantSendTransceivers): live = self send track present; dormant =
    // pre-negotiated sender exists without a track (allowed empty sender).
    liveTracks: { mic: !!tracks.mic, screen: !!tracks.screen, sound: !!tracks.sound },
    dormantSendTransceivers: { mic: !!(senders?.mic && !senders.mic.track), screen: !!(senders?.screen && !senders.screen.track), sound: !!(senders?.sound && !senders.sound.track) },
    audit: {
      appSourcesCreated: a.appSourcesCreated, appSourcesAlive: a.appSourcesAlive, appSourcesDisconnected: a.appSourcesDisconnected,
      appSourceKinds: a.appSourceKinds,
      nonRouteSources: a.sourceDetails.filter(x => !x.hasRouteGain).length,
      appGainsCreated: a.appGainsCreated, appGainsAlive: a.appGainsAlive, appGainsDisconnected: a.appGainsDisconnected,
      appDestinationsCreated: a.appDestinationsCreated, appDestinationsAlive: a.appDestinationsAlive,
      mediaElementSources: a.counts?.mediaElementSources ?? null,
      contexts: a.contexts.map(c => ({ id: c.id, own: c.own, state: c.state })),
      appContextsAlive: a.appContextsAlive,
      // never echo the absolute loopback URL of the worklet module (privacy: no IPv4 literals in evidence)
      gateCalls: gateCalls.map(c => ({ module: /\/gate\.js(\?|$)/.test(c.url || '') ? 'gate.js' : 'other', ok: c.ok, error: c.error || null, ctxId: c.ctxId, ctxState: c.ctxState, own: c.own })),
      addModuleCalls: a.addModuleCalls.length,
      sinkCalls: a.sinkCalls.slice(-8).map(e => ({ kind: e.kind, sinkNonEmpty: e.sink !== '' && e.sink !== '(undefined)', injected: e.injected, ok: e.ok, error: e.error })),
      playCalls: a.playCalls.slice(-12).map(e => ({ injected: e.injected, result: e.result })),
      playInjectedCount: a.playCalls.filter(e => e.injected).length,
      ctxEvents: a.ctxEvents.slice(-10).map(e => ({ op: e.op, state: e.state })),
      errors: a.errors.slice(-6).map(e => ({ kind: e.kind, message: String(e.message || '').replace(/https?:\/\/[^\s"']+/g, '<url>') })),
    },
    dom,
    extra: {
      toneCount: __qa._tones?.size ?? null,
      toneCtxState: __qa._toneCtx ? __qa._toneCtx.state : null,
      pendingTaps: __qa._taps?.size ?? null,
      masterTap: !!__qa._master,
      sourceDetails: a.sourceDetails.map(x => ({ kind: x.kind, hasRouteGain: x.hasRouteGain, alive: x.alive, disconnected: x.disconnected })),
      appSourceKinds: a.appSourceKinds,
    },
    stats: { activeRoutes: s.activeRoutes, streamSources: s.streamSources, mediaElementSources: s.mediaElementSources, gains: s.gains, audioElements: s.audioElements, sourcesCreated: s.sourcesCreated, sourcesReleased: s.sourcesReleased, routesCreated: s.routesCreated, routesReleased: s.routesReleased },
    dbg: { outputCtxState: dbg.outputCtx ? dbg.outputCtx.state : null },
  };
}

// ---------------------------------------------------------------------------
// Per-route signal measurement (existing route GainNode -> Analyser; read-only).
// items: [{ name: 'QA-T1', kind: 'mic'|'sound', ms: 360 }]
// Uses the same tapTrack/measureTrack pattern as the proven five-client E2E.
// ---------------------------------------------------------------------------
export async function pfMeasureRoutes(items = []) {
  const out = [];
  for (const item of items) {
    const name = item.name, kind = item.kind || 'mic', ms = item.ms || 360;
    let peer = null;
    for (const p of peers.values()) if (p.name === name && p !== self) { peer = p; break; }
    if (!peer) { out.push({ name, kind, ok: false, step: 'peer', error: 'peer not found: ' + name }); continue; }
    const track = peer.tracks?.[kind];
    if (!track) { out.push({ name, kind, ok: false, step: 'track', error: 'track missing: ' + name + ':' + kind }); continue; }
    const trackId = track.id;
    const tap = __qa.tapTrack(trackId);
    if (!tap.ok) { out.push({ name, kind, ok: false, step: 'tap', error: tap.error }); continue; }
    try {
      await __qa.sleep(220);
      const m = await __qa.measureTrack(trackId, ms);
      out.push({
        name, kind, ok: !m.error, error: m.error || null,
        rms: m.rms == null ? null : +Number(m.rms).toFixed(4), peak: m.peak == null ? null : +Number(m.peak).toFixed(4),
        gainValue: m.gainValue == null ? null : +Number(m.gainValue).toFixed(4), contextState: m.contextState || null,
        routeGain: peer.audioRoutes?.[kind]?.gain?.gain?.value ?? null,
        targetGain: peer.audioRoutes?.[kind]?.targetGain ?? null,
      });
    } finally {
      __qa.releaseTap(trackId);
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// Member voice volume through the REAL DOM path: click the member row's
// "调整成员音量" button, then drive the inserted range 0..200 with real input events.
// Verifies gain changes only for that member and keeps member-mute semantics distinct.
// ---------------------------------------------------------------------------
export async function pfMemberVolumeUi({ peerName, values = [200, 100, 0, 200], controls = [], measureMs = 360 } = {}) {
  const sleep = __qa.sleep;
  const rowFor = name => [...document.querySelectorAll('#people .person')].find(x => (x.textContent || '').includes(name));
  const rangeEl = () => document.querySelector('#people input[type=range][title^="成员语音音量"]');
  const peerFor = name => [...peers.values()].find(p => p.name === name && p !== self) || null;
  const targetPeer = peerFor(peerName);
  if (!targetPeer) return { error: 'peer not found: ' + peerName };
  const openRange = async () => {
    let r = rangeEl();
    if (r) return r;
    const row = rowFor(peerName);
    const btn = row?.querySelector('button[title="调整成员音量"]');
    if (!btn) return null;
    btn.click();
    await sleep(90);
    return rangeEl();
  };
  let first = await openRange();
  if (!first) return { error: 'member volume button/range not found for ' + peerName };
  const meta = { peerName, min: first.min, max: first.max, title: first.title, openedByButton: true };
  const steps = [];
  for (const value of values) {
    let range = await openRange();
    if (!range) { steps.push({ value, error: 'range disappeared (row re-rendered?)' }); continue; }
    range.value = String(value);
    range.dispatchEvent(new Event('input', { bubbles: true }));
    await sleep(430);
    const d = audioDiagnostics(), a = __qa.snapshot();
    const pick = name => {
      const p = peerFor(name);
      const rv = d.routes.find(r => r.peerName === name && r.kind === 'mic');
      const trackId = p?.tracks?.mic?.id || null;
      const sources = trackId ? a.sourceDetails.filter(x => x.trackIds.includes(trackId)) : [];
      return {
        name, peerLevel: p?.level ?? null, peerMic: p?.mic ?? null,
        route: rv ? {
          level: rv.level, targetGain: rv.targetGain, gainNodeValue: rv.gainNodeValue == null ? null : +Number(rv.gainNodeValue).toFixed(4),
          reason: rv.reason, muteReason: rv.muteReason, memberMuted: !!rv.memberMuted, userMuted: !!rv.userMuted, effectiveMuted: !!rv.effectiveMuted,
          anchorMuted: rv.anchorMuted, anchorPaused: rv.anchorPaused, volume: rv.volume,
          trackPresent: !!rv.track, sources: sources.length, routeSources: sources.filter(s => s.hasRouteGain).length,
        } : null,
      };
    };
    const targets = [peerName, ...controls];
    const routeState = targets.map(pick);
    // per-route RMS for this member (and controls) through the existing route analysers
    // Inline per-route RMS (same tap/measure pattern as pfMeasureRoutes; inlined
    // because this page function is serialized standalone into the page).
    const rms = [];
    for (const name of targets) {
      const p = peerFor(name);
      const track = p?.tracks?.mic || null;
      if (!track) { rms.push({ name, ok: false, error: 'track missing' }); continue; }
      const tap = __qa.tapTrack(track.id);
      if (!tap.ok) { rms.push({ name, ok: false, error: tap.error }); continue; }
      try {
        await sleep(220);
        const m = await __qa.measureTrack(track.id, measureMs);
        rms.push({ name, ok: !m.error, error: m.error || null, rms: m.rms == null ? null : +Number(m.rms).toFixed(4), peak: m.peak == null ? null : +Number(m.peak).toFixed(4), gainValue: m.gainValue == null ? null : +Number(m.gainValue).toFixed(4) });
      } finally { __qa.releaseTap(track.id); }
    }
    steps.push({
      value, rangeValue: range.value, rangeMin: range.min, rangeMax: range.max,
      rangeStillPresent: !!rangeEl(), rangeTitle: range.title,
      target: routeState[0], controls: routeState.slice(1), rms,
      summary: d.summary.reason,
    });
  }
  // close the slider the same way the app does (blur removes it)
  try { const r = rangeEl(); if (r) { r.blur(); } } catch {}
  await sleep(120);
  return { meta, steps, rangeRemovedAfterBlur: !rangeEl() };
}

// ---------------------------------------------------------------------------
// Shared read-only cleanup of QA-owned tone nodes/taps/master analyser.
// Called before final leave/GC so heap checks only see app objects.
// ---------------------------------------------------------------------------
export function pfReleaseQa() {
  try { __qa.releaseAllTaps(); } catch {}
  try { __qa.releaseMaster(); } catch {}
  try { __qa.stopAllTones(); } catch {}
  return { tones: __qa._tones?.size ?? null, taps: __qa._taps?.size ?? null, master: !!__qa._master, toneCtx: __qa._toneCtx ? __qa._toneCtx.state : null };
}

// Privacy-safe "did this remote member's mic track change after rejoin/mic
// switch?" comparison: raw track ids stay in page state, only booleans return.
export function pfRememberPeerMic({ peerName, slot = 'default' } = {}) {
  const p = [...peers.values()].find(x => x.name === peerName && x !== self);
  window.__qaRemember = window.__qaRemember || {};
  window.__qaRemember[slot] = p && p.tracks && p.tracks.mic ? p.tracks.mic.id : null;
  return { remembered: !!window.__qaRemember[slot], peerName, slot };
}

export function pfComparePeerMic({ peerName, slot = 'default' } = {}) {
  const p = [...peers.values()].find(x => x.name === peerName && x !== self);
  const now = p && p.tracks && p.tracks.mic ? p.tracks.mic.id : null;
  const before = (window.__qaRemember || {})[slot] || null;
  return { peerName, hadBefore: !!before, hasNow: !!now, changed: !!before && !!now && before !== now, same: !!before && !!now && before === now };
}

// Restore every remote member to 200% through the REAL UI (member-row "adjust
// member volume" button + inserted range 200) after a leave/rejoin: rebuilt
// peer objects default to 100% member volume. Falls back to the app's own
// setAudioGain (the harness baseline method) only if the row control is
// missing. Evidence carries only names, levels/gains and the path used.
export async function pfSetRemoteVolume200() {
  const sleep = __qa.sleep;
  const changed = [];
  for (const p of [...peers.values()]) {
    if (p === self || !p.audioRoutes || !p.audioRoutes.mic || !p.audios || !p.audios.mic) continue;
    let row = [...document.querySelectorAll('#people .person')].find(x => (x.textContent || '').includes(p.name));
    const btn = row ? row.querySelector('button[title="调整成员音量"]') : null;
    if (!btn) {
      p.level = 2; setAudioGain(p.audios.mic, 2);
      changed.push({ name: p.name, path: 'app-setAudioGain-fallback' });
      continue;
    }
    btn.click();
    await sleep(70);
    let range = document.querySelector('#people input[type=range][title^="成员语音音量"]');
    if (!range) {
      p.level = 2; setAudioGain(p.audios.mic, 2);
      changed.push({ name: p.name, path: 'app-setAudioGain-fallback' });
      continue;
    }
    range.value = '200';
    range.dispatchEvent(new Event('input', { bubbles: true }));
    await sleep(100);
    try { range.blur(); } catch {}
    await sleep(70);
    changed.push({ name: p.name, path: 'real-member-volume-slider' });
  }
  const start = performance.now();
  let reached = false;
  while (performance.now() - start < 7000) {
    const d = audioDiagnostics();
    if (d.routes.length > 0 && d.routes.every(r => r.kind !== 'mic' || (r.level === 2 && r.targetGain === 2 && r.gainNodeValue != null && Math.abs(r.gainNodeValue - 2) < 0.15))) { reached = true; break; }
    await sleep(80);
  }
  await sleep(250);
  const d = audioDiagnostics();
  return { reached, changed, routes: d.routes.map(r => ({ peer: r.peerName, kind: r.kind, level: r.level, targetGain: r.targetGain, gain: r.gainNodeValue == null ? null : +Number(r.gainNodeValue).toFixed(4), reason: r.reason })) };
}

// Poll a page predicate for up to timeoutMs; returns {ok, waitedMs, last}.
// `predicateSource` is a function serialized from Node by the caller? No: this is a
// page helper taking a predicate function would not survive serialization, so
// scenarios do their own polling loops where needed.
