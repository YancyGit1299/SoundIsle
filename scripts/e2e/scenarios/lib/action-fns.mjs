// Page-side action + fault-injection helpers for WEB-E2E-03..06.
//
// Each export is a self-contained page function (serialized standalone into the
// page by the harness `env.eval`), so it must not reference module-level Node
// variables or other exports in this file. Only page globals from site/app.js
// (audioDiagnostics, peers, self, tracks, processors, senders, ctx, room,
// watching, recoverOutputAudio, restoreRemotePlayback, ...) and the QA audit
// preload (window.__qa / window.__audit / window.__qa...) are used.
//
// All fault injection here is TEST-ONLY and clearly labelled in the unified
// result scope.faultInjection:
//   - fake-mic-switch: navigator.mediaDevices.getUserMedia returns a synthetic
//     oscillator -> MediaStreamDestination track (stand-in for a second mic).
//   - output-suspend-blocked-resume: real outputCtx.suspend() + temporarily
//     stubbed resume() + suppressed armAudioUnlock (diagnostics-suite pattern).
//   - play-NotAllowedError: __qa.rejectNextPlay (single anchor) / page-level
//     HTMLMediaElement.play wrapper for MULTIPLE anchors (audit helper supports
//     one target only).
//   - setSinkId-NotFoundError + devicechange-hidden: __qa.setSinkBehavior and
//     enumerateDevices hiding the selected fake output + synthetic devicechange.
//   - fake-getDisplayMedia: getDisplayMedia returns a canvas.captureStream() video
//     track + synthetic oscillator audio track.

// ===========================================================================
// WEB-E2E-03: microphone switch via the real input-device change path with a
// synthetic capture provider; output context suspend / blocked resume recovery;
// input AudioContext rebuild via real leave/rejoin.
// ===========================================================================

// Install a one-shot synthetic capture provider on navigator.mediaDevices.
// The real `#inDevice` change handler still calls getUserMedia via the app's
// getTrack(); our provider hands back a live oscillator -> MediaStreamDestination
// track instead of the fake WAV microphone. Never touches a real microphone.
export async function pfInstallSynthMic() {
  const md = navigator.mediaDevices;
  if (window.__qaSynthMic) return { installed: true, existing: true, calls: window.__qaSynthMic.calls.length };
  const orig = md.getUserMedia.bind(md);
  const state = window.__qaSynthMic = { orig, next: null, active: true, calls: [], tones: [], installedAt: Date.now() };
  md.getUserMedia = async function (constraints) {
    if (!state.active || !state.next) return orig(constraints);
    const cfg = state.next;
    state.next = null;
    const tone = await __qa.makeTone({ freq: cfg.freq, amp: cfg.amp, channelCount: 1, tag: cfg.tag });
    // Fixture timing: the app's input speech gate calibrates the ambient noise
    // floor during the first 30ms of a new processor. A steady synthetic tone
    // present from t=0 can be learnt as "room noise" (floor≈-20dB -> open
    // threshold capped at -12dB) and then never opens. Start the tone silent so
    // the gate calibrates silence, then step the tone in after 400ms (well past
    // the 30ms calibration): the gate then opens normally at the -48dB user
    // threshold. This is test-fixture timing only; no app change.
    const onsetDelayMs = 400;
    try {
      const node = window.__qa && __qa._tones && __qa._tones.get(tone.id);
      if (node && node.gain && node.gain.gain) {
        node.gain.gain.cancelScheduledValues(0);
        node.gain.gain.value = 0;
        setTimeout(() => { try { node.gain.gain.value = cfg.amp; } catch {} }, onsetDelayMs);
      }
    } catch {}
    state.tones.push(tone.id);
    state.calls.push({
      tag: cfg.tag, freq: cfg.freq, amp: cfg.amp, toneId: tone.id, trackId: tone.trackId, at: Date.now(),
      requestedDeviceId: (constraints && constraints.audio && constraints.audio.deviceId) || null,
      onsetDelayMs,
      note: 'test capture provider: oscillator->MediaStreamDestination stand-in, not a real microphone; tone held silent for 400ms so the app speech gate calibrates silence before the steady tone starts',
    });
    return new MediaStream([__qa.trackOf(tone.id)]);
  };
  return { installed: true, existing: false, calls: 0 };
}

export function pfUninstallSynthMic() {
  const state = window.__qaSynthMic;
  if (!state) return { installed: false };
  navigator.mediaDevices.getUserMedia = state.orig;
  // Release the synthetic capture nodes created by this provider so the final
  // GC audit only sees real app objects (+ the documented closed-input-context
  // retention). Each synthetic tone = oscillator + gain + analyser monitor +
  // MediaStreamDestination in the shared QA tone context.
  let releasedTones = 0;
  for (const tid of state.tones || []) {
    try {
      const t = window.__qa && __qa._tones && __qa._tones.get(tid);
      if (t) {
        try { t.osc.disconnect(); } catch {}
        try { t.gain.disconnect(); } catch {}
        try { t.monitor.disconnect(); } catch {}
        try { t.dest.disconnect(); } catch {}
      }
      if (window.__qa && typeof __qa.stopTone === 'function' && __qa.stopTone(tid)) releasedTones++;
    } catch {}
  }
  delete window.__qaSynthMic;
  return { installed: true, calls: state.calls.length, tones: state.tones.length, releasedTones };
}

// Trigger one real mic-switch cycle: pick an alternate input device in the
// real #inDevice select (Fake Audio Input 2 when present) and dispatch `change`,
// which runs the app's own onchange -> toggle('mic', true) -> getTrack() ->
// replaceTrack path. The capture itself comes from the synthetic provider.
export async function pfMicSwitchCycle({ freq = 440, amp = 0.14, tag = 'qa-mic-1', timeoutMs = 12000 } = {}) {
  const sleep = __qa.sleep;
  const md = navigator.mediaDevices;
  const state = window.__qaSynthMic;
  if (!state) return { error: 'synth mic provider not installed' };
  const dbg = window.soundIsleAudioDebug || {};
  const oldOutgoing = tracks.mic || null;
  const oldOutgoingId = oldOutgoing ? oldOutgoing.id : null;
  const oldProc = oldOutgoing ? processors.get(oldOutgoing) : null;
  const oldRaw = oldProc ? oldProc.raw : null;
  const oldRawId = oldRaw ? oldRaw.id : null;
  const oldSenderTrackId = senders.mic && senders.mic.track ? senders.mic.track.id : null;
  const a0 = __qa.snapshot();
  const before = {
    outgoingReadyState: oldOutgoing ? oldOutgoing.readyState : null,
    rawReadyState: oldRaw ? oldRaw.readyState : null,
    senderHasTrack: !!oldSenderTrackId,
    inputCtx: ctx ? ctx.state : null, outputCtx: dbg.outputCtx ? dbg.outputCtx.state : null,
    processorCount: processors.size, appSourcesCreated: a0.appSourcesCreated,
    addModuleCalls: a0.addModuleCalls.length,
    gateCalls: a0.addModuleCalls.filter(c => /\/gate\.js$/.test(c.url)).map(c => ({ ok: c.ok, ctxId: c.ctxId, ctxState: c.ctxState })),
    anchors: __qa.audioElements().length,
  };
  // Pick an alternate real input device option (Fake Audio Input 2 / 1); if the
  // list only has the default, re-select default and still fire the handler.
  const sel = document.getElementById('inDevice');
  const values = [...sel.options].map(o => o.value);
  const alt = values.find(v => v && v !== sel.value) || '';
  const hadAlternate = values.some(v => v && v !== sel.value);
  const micSel = document.getElementById('micSelect');
  state.next = { freq, amp, tag };
  sel.value = alt;
  if (micSel) micSel.value = alt;
  sel.dispatchEvent(new Event('change', { bubbles: true })); // real input-device change path
  const start = performance.now();
  let reached = false;
  while (performance.now() - start < timeoutMs) {
    const t = tracks.mic, p = t ? processors.get(t) : null;
    if (t && t.id !== oldOutgoingId && t.readyState === 'live' && p && p.raw && p.raw.readyState === 'live'
      && processors.size === 1 && senders.mic && senders.mic.track && senders.mic.track.id === t.id) { reached = true; break; }
    await sleep(70);
  }
  await sleep(380);
  const a1 = __qa.snapshot();
  const d1 = audioDiagnostics();
  const nowOutgoing = tracks.mic || null;
  const nowProc = nowOutgoing ? processors.get(nowOutgoing) : null;
  const nowRaw = nowProc ? nowProc.raw : null;
  const gateCalls = a1.addModuleCalls.filter(c => /\/gate\.js$/.test(c.url));
  return {
    reached, tag, freq, amp, waitedMs: Math.round(performance.now() - start),
    hadAlternateDevice: hadAlternate, selectedAlternateDevice: !!alt, deviceOptionCount: values.length,
    // raw tone/track ids stay in page state only; evidence lists synthetic-provider call metadata
    synthCalls: state.calls.map(c => ({ tag: c.tag, freq: c.freq, amp: c.amp, requestedDeviceIdPresent: !!c.requestedDeviceId, onsetDelayMs: c.onsetDelayMs ?? null, note: c.note, at: c.at })),
    before,
    old: {
      outgoingReadyState: oldOutgoing ? oldOutgoing.readyState : null,
      rawReadyState: oldRaw ? oldRaw.readyState : null,
      processorStillPresent: oldOutgoing ? processors.has(oldOutgoing) : null,
      rawSources: oldRawId ? a1.sourceDetails.filter(x => x.trackIds.includes(oldRawId)).map(x => ({ kind: x.kind, hasRouteGain: x.hasRouteGain, alive: x.alive, disconnected: x.disconnected })) : [],
      outgoingSources: oldOutgoingId ? a1.sourceDetails.filter(x => x.trackIds.includes(oldOutgoingId)).length : null,
    },
    now: {
      outgoingReadyState: nowOutgoing ? nowOutgoing.readyState : null,
      rawReadyState: nowRaw ? nowRaw.readyState : null,
      rawTrackIdMatchesSynth: !!nowRaw && state.calls.some(c => c.trackId === nowRaw.id),
      outgoingReplaced: !!oldOutgoingId && !!nowOutgoing && nowOutgoing.id !== oldOutgoingId,
      senderHasTrack: !!(senders.mic && senders.mic.track),
      senderTrackChanged: !!oldSenderTrackId && !!(senders.mic && senders.mic.track) && senders.mic.track.id !== oldSenderTrackId,
      senderTrackMatchesOutgoing: !!nowOutgoing && !!senders.mic && !!senders.mic.track && senders.mic.track.id === nowOutgoing.id,
      processorCount: processors.size,
      processorsUseSynthTracks: [...processors.values()].every(p => !!p.raw && state.calls.some(c => c.trackId === p.raw.id)),
      gateIsWorklet: !!nowProc && !!nowProc.gate && nowProc.gate instanceof AudioWorkletNode,
      gateInputs: nowProc && nowProc.gate ? nowProc.gate.numberOfInputs : null,
      gateOutputs: nowProc && nowProc.gate ? nowProc.gate.numberOfOutputs : null,
      filterType: nowProc && nowProc.filter ? nowProc.filter.type : null,
      highpass: nowProc && nowProc.filter ? nowProc.filter.frequency.value : null,
      inputCtx: ctx ? ctx.state : null, outputCtx: dbg.outputCtx ? dbg.outputCtx.state : null,
      micTrackSources: nowOutgoing ? a1.sourceDetails.filter(x => x.trackIds.includes(nowOutgoing.id)).length : null,
      activeRoutes: d1.activeRoutes, routesCreated: d1.routesCreated, routesReleased: d1.routesReleased,
    },
    counters: {
      appSourcesCreated: a1.appSourcesCreated, appSourcesAlive: a1.appSourcesAlive, appSourcesDisconnected: a1.appSourcesDisconnected,
      nonRouteSources: a1.sourceDetails.filter(x => !x.hasRouteGain).length,
      addModuleCalls: a1.addModuleCalls.length,
      gateCalls: gateCalls.map(c => ({ ok: c.ok, error: c.error || null, ctxId: c.ctxId, ctxState: c.ctxState })),
      contexts: a1.contexts.map(c => ({ id: c.id, own: c.own, state: c.state })),
    },
    after: { inputCtx: ctx ? ctx.state : null, outputCtx: dbg.outputCtx ? dbg.outputCtx.state : null, appSourcesCreated: a1.appSourcesCreated },
    toast: { text: document.getElementById('toast') ? document.getElementById('toast').textContent : '', hidden: document.getElementById('toast') ? document.getElementById('toast').hidden : null },
    errors: a1.errors,
  };
}

// Real outputCtx.suspend() + blocked resume (pending or rejecting stub) and recovery.
// Follows the proven diagnostics-suite pattern: suppress armAudioUnlock while
// observing so the pure output-suspended classification is visible; restore and
// call recoverOutputAudio('qa-suspend').
export async function pfSuspendCycle({ mode = 'pending', waitMs = 6000 } = {}) {
  const sleep = __qa.sleep;
  const dbg = window.soundIsleAudioDebug || {};
  const ac = dbg.outputCtx;
  if (!ac) return { error: 'no outputCtx' };
  const realResume = ac.resume.bind(ac);
  const hadArm = Object.prototype.hasOwnProperty.call(window, 'armAudioUnlock');
  const realArm = window.armAudioUnlock;
  let armCalls = 0;
  try { window.armAudioUnlock = () => { armCalls++; }; } catch {}
  const d0 = audioDiagnostics();
  const before = {
    state: ac.state, resumeAttempts: d0.output.resumeAttempts, resumeFailures: d0.output.resumeFailures,
    transitions: d0.routes.map(r => ({ peerName: r.peerName, pause: r.elementTransitions ? r.elementTransitions.pause : null, resume: r.elementTransitions ? r.elementTransitions.resume : null })),
    anchorsPaused: __qa.audioElements().filter(a => a.paused).length,
    appSourcesCreated: __qa.snapshot().appSourcesCreated, routesCreated: d0.routesCreated, activeRoutes: d0.activeRoutes,
    summary: d0.summary.reason,
  };
  ac.resume = mode === 'reject'
    ? () => Promise.reject(new DOMException('QA injected resume failure', 'NotAllowedError'))
    : () => new Promise(() => {});
  let suspendError = null;
  try { await ac.suspend(); } catch (e) { suspendError = (e && e.name) + ': ' + (e && e.message); }
  await sleep(300); // onstatechange -> resume (stubbed) -> 220ms unlock check (suppressed)
  const d1 = audioDiagnostics();
  const rv = d1.routes[0] || null;
  const during = {
    state: ac.state, diagState: d1.output.state, summary: d1.summary.reason, summaryReasons: d1.summary.reasons,
    routeReason: rv ? rv.reason : null, routeReasons: rv ? rv.reasons : null, routeContextState: rv ? rv.contextState : null,
    unlockRequired: d1.unlockRequired, unlockVisible: d1.unlockVisible, unlockHidden: document.getElementById('unlock') ? document.getElementById('unlock').hidden : null,
    armCalls, resumeAttempts: d1.output.resumeAttempts, resumeFailures: d1.output.resumeFailures,
    resumeError: d1.output.resumeError ? { name: d1.output.resumeError.name, reason: d1.output.resumeError.reason } : null,
    stateEvents: d1.output.stateEvents.map(e => e.state),
    anchorsPaused: __qa.audioElements().filter(a => a.paused).length,
    appSourcesCreated: __qa.snapshot().appSourcesCreated, routesCreated: d1.routesCreated, activeRoutes: d1.activeRoutes,
  };
  // restore stubs, then recover through the app's own recovery path
  ac.resume = realResume;
  try { if (hadArm) window.armAudioUnlock = realArm; else delete window.armAudioUnlock; } catch { try { window.armAudioUnlock = realArm; } catch {} }
  let recoverOk = false;
  try { recoverOk = await recoverOutputAudio('qa-suspend'); } catch (e) { recoverOk = 'error:' + (e && e.name); }
  const start = performance.now();
  while (performance.now() - start < waitMs) {
    const s = audioDiagnostics();
    if (ac.state === 'running' && s.output.state === 'running' && s.routes.every(r => r.reason === 'ok')) break;
    await sleep(80);
  }
  await sleep(700);
  const d2 = audioDiagnostics();
  const a2 = __qa.snapshot();
  const after = {
    state: ac.state, diagState: d2.output.state, summary: d2.summary.reason, summaryReasons: d2.summary.reasons,
    routeReasons: [...new Set(d2.routes.map(r => r.reason))], routeContextStates: [...new Set(d2.routes.map(r => r.contextState))],
    unlockRequired: d2.unlockRequired, unlockVisible: d2.unlockVisible, unlockHidden: document.getElementById('unlock') ? document.getElementById('unlock').hidden : null,
    resumeAttempts: d2.output.resumeAttempts, resumeFailures: d2.output.resumeFailures,
    resumeError: d2.output.resumeError ? { name: d2.output.resumeError.name } : null,
    stateEvents: d2.output.stateEvents.map(e => e.state),
    anchorsPaused: __qa.audioElements().filter(a => a.paused).length,
    appSourcesCreated: a2.appSourcesCreated, routesCreated: d2.routesCreated, activeRoutes: d2.activeRoutes,
    transitions: d2.routes.map(r => ({ peerName: r.peerName, pause: r.elementTransitions ? r.elementTransitions.pause : null, resume: r.elementTransitions ? r.elementTransitions.resume : null })),
    sourcesPerTrack: d2.routes.map(r => ({ name: r.peerName, sources: r.track && r.track.id ? a2.sourceDetails.filter(x => x.trackIds.includes(r.track.id)).length : null })),
    errors: a2.errors,
  };
  return {
    mode, before, during, after, suspendError, recoverOk: recoverOk === true,
    armCalls, restore: { armRestored: window.armAudioUnlock === realArm, resumeRestored: ac.resume === realResume },
    errors: a2.errors,
    toast: { text: document.getElementById('toast') ? document.getElementById('toast').textContent : '', hidden: document.getElementById('toast') ? document.getElementById('toast').hidden : null },
  };
}

// ===========================================================================
// WEB-E2E-04: autoplay blocked (injected NotAllowedError) + trusted unlock click.
// ===========================================================================

export function pfArmGestureLog() {
  if (window.__qaGestureLog) return { armed: true, existing: true };
  const log = window.__qaGestureLog = { events: [], installedAt: Date.now() };
  const rec = e => {
    let targetId = e.target && e.target.id ? e.target.id : null;
    if (!targetId && e.target && e.target.closest) { const u = e.target.closest('#unlock'); if (u) targetId = 'unlock'; }
    log.events.push({ type: e.type, isTrusted: !!e.isTrusted, targetId, at: Date.now() });
  };
  document.addEventListener('pointerdown', rec, { capture: true });
  document.addEventListener('mousedown', rec, { capture: true });
  document.addEventListener('click', rec, { capture: true });
  return { armed: true, existing: false };
}

export function pfResetGestureLog() {
  if (window.__qaGestureLog) { window.__qaGestureLog.events = []; window.__qaGestureLog.installedAt = Date.now(); return true; }
  return false;
}

export function pfReadGestureLog() {
  const log = window.__qaGestureLog;
  if (!log) return { error: 'gesture log not armed' };
  return {
    events: log.events.slice(-24),
    trustedPointerdownOnUnlock: log.events.some(e => e.type === 'pointerdown' && e.isTrusted === true && e.targetId === 'unlock'),
    trustedClickOnUnlock: log.events.some(e => e.type === 'click' && e.isTrusted === true && e.targetId === 'unlock'),
    anyTrustedPointer: log.events.some(e => e.isTrusted === true),
    syntheticOnly: log.events.length > 0 && log.events.every(e => e.isTrusted === false),
    eventsCount: log.events.length,
  };
}

// Single remote decode anchor: pause the real element (so audio genuinely stops
// for that route), then inject play() NotAllowedError for the next attempts and
// trigger a real play attempt through the app's recovery path.
export async function pfBlockAutoplaySingle({ peerName = 'QA-T2', count = 12 } = {}) {
  const sleep = __qa.sleep;
  const p = [...peers.values()].find(x => x.name === peerName && x !== self);
  if (!p) return { error: 'peer not found: ' + peerName };
  const trackId = p.tracks && p.tracks.mic ? p.tracks.mic.id : null;
  const anchor = p.audios ? p.audios.mic : null;
  if (!trackId || !anchor) return { error: 'track/anchor missing for ' + peerName };
  const d0 = audioDiagnostics();
  const r0 = d0.routes.find(r => r.peerName === peerName) || {};
  const a0 = __qa.snapshot();
  const before = {
    paused: anchor.paused, currentTime: +Number(anchor.currentTime || 0).toFixed(2),
    reason: r0.reason, playFailures: r0.playFailures || 0, playBlocked: !!r0.playBlocked,
    transitions: r0.elementTransitions ? { pause: r0.elementTransitions.pause, resume: r0.elementTransitions.resume } : null,
    unlockRequired: d0.unlockRequired, unlockHidden: document.getElementById('unlock') ? document.getElementById('unlock').hidden : null,
    appSourcesCreated: a0.appSourcesCreated, routesCreated: d0.routesCreated, activeRoutes: d0.activeRoutes,
  };
  const t = document.getElementById('toast');
  if (t) { t.hidden = true; t.textContent = ''; }
  const injected = __qa.rejectNextPlay(trackId, { name: 'NotAllowedError', count });
  anchor.pause(); // real anchor pause: the next play() would genuinely be blocked
  await sleep(40);
  restoreRemotePlayback('qa-autoplay'); // real app play attempt for every route
  await sleep(560);
  const d1 = audioDiagnostics();
  const rv = d1.routes.find(r => r.peerName === peerName) || {};
  const a1 = __qa.snapshot();
  const locked = d1.routes.filter(r => r.playBlocked || r.reason === 'autoplay-blocked').map(r => r.peerName);
  const rem = (window.__audit && window.__audit.playBehavior && window.__audit.playBehavior.remaining) || 0;
  return {
    peerName, injected, remaining: rem,
    before,
    blocked: {
      paused: anchor.paused, currentTime: +Number(anchor.currentTime || 0).toFixed(2),
      unlockRequired: d1.unlockRequired, unlockArmed: d1.unlockArmed, unlockVisible: d1.unlockVisible,
      unlockHidden: document.getElementById('unlock') ? document.getElementById('unlock').hidden : null,
      unlockText: document.getElementById('unlock') ? document.getElementById('unlock').textContent : '',
      toast: { text: document.getElementById('toast') ? document.getElementById('toast').textContent : '', hidden: document.getElementById('toast') ? document.getElementById('toast').hidden : null },
      summary: d1.summary.reason, summaryReasons: d1.summary.reasons,
      route: {
        reason: rv.reason, reasons: rv.reasons, conclusion: rv.conclusion, playBlocked: !!rv.playBlocked,
        playError: rv.playError ? { name: rv.playError.name, message: rv.playError.message } : null,
        playFailures: rv.playFailures || 0, playSuccesses: rv.playSuccesses || 0,
        transitions: rv.elementTransitions ? { pause: rv.elementTransitions.pause, resume: rv.elementTransitions.resume } : null,
        pausedSeen: rv.elementTransitions ? rv.elementTransitions.pausedSeen : null,
      },
      playCalls: a1.playCalls.slice(-14).map(c => ({ injected: c.injected, result: c.result })),
      injectedCalls: a1.playCalls.filter(c => c.injected).length,
      lockedRoutes: locked,
      appSourcesCreated: a1.appSourcesCreated, routesCreated: d1.routesCreated, activeRoutes: d1.activeRoutes,
      anchorsPaused: __qa.audioElements().filter(x => x.paused).length,
      transitionsTotal: d1.routes.reduce((n, r) => n + ((r.elementTransitions && r.elementTransitions.pause) || 0), 0),
      errors: a1.errors,
    },
  };
}

// Multiple anchors: audit.rejectNextPlay only targets one element, so this
// scenario-level wrapper injects NotAllowedError for every listed remote mic
// anchor while passing all other play() calls through to the audited original.
export async function pfBlockAutoplayMulti({ peerNames = ['QA-T1', 'QA-T2'], targetState = null } = {}) {
  const sleep = __qa.sleep;
  const found = peerNames.map(n => [...peers.values()].find(x => x.name === n && x !== self));
  if (found.some(p => !p || !p.tracks || !p.tracks.mic || !p.audios || !p.audios.mic)) return { error: 'peer/track/anchor missing' };
  const targetsInternal = found.map(p => ({ name: p.name, trackId: p.tracks.mic.id }));
  const targetIds = new Set(targetsInternal.map(t => t.trackId));
  const d0 = audioDiagnostics();
  const a0 = __qa.snapshot();
  const before = {
    unlockRequired: d0.unlockRequired, unlockHidden: document.getElementById('unlock') ? document.getElementById('unlock').hidden : null,
    routes: d0.routes.map(r => ({ peerName: r.peerName, reason: r.reason, playFailures: r.playFailures || 0, transitions: r.elementTransitions ? { pause: r.elementTransitions.pause, resume: r.elementTransitions.resume } : null, paused: r.anchorPaused })),
    appSourcesCreated: a0.appSourcesCreated, routesCreated: d0.routesCreated, activeRoutes: d0.activeRoutes,
    anchorsPaused: __qa.audioElements().filter(x => x.paused).length,
  };
  const t = document.getElementById('toast');
  if (t) { t.hidden = true; t.textContent = ''; }
  let blocker = window.__qaPlayBlocker;
  if (!blocker) {
    blocker = window.__qaPlayBlocker = { orig: null, targets: new Set(), attempts: 0, injected: 0, log: [] };
    blocker.orig = HTMLMediaElement.prototype.play;
    HTMLMediaElement.prototype.play = function () {
      try {
        const ids = (this.srcObject && this.srcObject.getAudioTracks ? this.srcObject.getAudioTracks() : []).map(x => x.id);
        const hit = ids.find(id => blocker.targets.has(id));
        if (hit) {
          blocker.attempts++; blocker.injected++;
          blocker.log.push({ peerIndex: [...blocker.targets].indexOf(hit), at: Date.now(), name: 'NotAllowedError' });
          return Promise.reject(new DOMException('QA injected multi-anchor play failure', 'NotAllowedError'));
        }
      } catch {}
      return blocker.orig.apply(this, arguments);
    };
  }
  blocker.targets = targetIds;
  blocker.attempts = 0; blocker.injected = 0; blocker.log = [];
  for (const p of found) p.audios.mic.pause();
  await sleep(40);
  restoreRemotePlayback('qa-autoplay-multi');
  await sleep(620);
  const d1 = audioDiagnostics();
  const a1 = __qa.snapshot();
  const t2 = document.getElementById('toast');
  return {
    peerNames, targetNames: targetsInternal.map(t => t.name), targetCount: targetsInternal.length,
    before,
    blocked: {
      unlockRequired: d1.unlockRequired, unlockArmed: d1.unlockArmed, unlockVisible: d1.unlockVisible,
      unlockHidden: document.getElementById('unlock') ? document.getElementById('unlock').hidden : null,
      unlockText: document.getElementById('unlock') ? document.getElementById('unlock').textContent : '',
      toast: { text: t2 ? t2.textContent : '', hidden: t2 ? t2.hidden : null },
      summary: d1.summary.reason, summaryReasons: d1.summary.reasons,
      routes: d1.routes.map(r => ({
        peerName: r.peerName, reason: r.reason, reasons: r.reasons,
        playBlocked: !!r.playBlocked, playError: r.playError ? { name: r.playError.name } : null,
        playFailures: r.playFailures || 0,
        transitions: r.elementTransitions ? { pause: r.elementTransitions.pause, resume: r.elementTransitions.resume } : null,
        pausedSeen: r.elementTransitions ? r.elementTransitions.pausedSeen : null,
        paused: r.anchorPaused,
      })),
      blockedPeers: d1.routes.filter(r => r.playBlocked || r.reason === 'autoplay-blocked').map(r => r.peerName),
      blocker: { attempts: blocker.attempts, injected: blocker.injected, log: blocker.log.slice(-10), targetCount: blocker.targets.size },
      playCalls: a1.playCalls.slice(-10).map(c => ({ injected: c.injected, result: c.result })),
      appSourcesCreated: a1.appSourcesCreated, routesCreated: d1.routesCreated, activeRoutes: d1.activeRoutes,
      anchorsPaused: __qa.audioElements().filter(x => x.paused).length,
      errors: a1.errors,
    },
    injection: { mechanism: 'scenario-level HTMLMediaElement.play wrapper for multiple anchors (audit __qa.rejectNextPlay supports a single target only)', targetCount: targetsInternal.length, targets: targetsInternal.map(t => t.name) },
  };
}

// Remove every play() injection (both the QA audit single-target behaviour and
// the multi-anchor wrapper) before the trusted unlock gesture.
export function pfClearPlayInjection() {
  let clearedPlayBehavior = false, clearedBlocker = false, blockerStats = null;
  try { __qa.clearPlayBehavior(); clearedPlayBehavior = true; } catch {}
  const b = window.__qaPlayBlocker;
  if (b) {
    HTMLMediaElement.prototype.play = b.orig;
    blockerStats = { attempts: b.attempts, injected: b.injected, log: b.log.slice(-10) };
    delete window.__qaPlayBlocker;
    clearedBlocker = true;
  }
  return { clearedPlayBehavior, clearedBlocker, blockerStats };
}

// ===========================================================================
// WEB-E2E-05: output sink baseline / injected setSinkId rejection / device
// disappearance + synthetic devicechange / restore + reselect.
// ===========================================================================

export function pfSinkState() {
  const d = audioDiagnostics();
  const dbg = window.soundIsleAudioDebug || {};
  const a = __qa.snapshot();
  const t = document.getElementById('toast');
  const target = window.__qaSinkTarget || null;
  const out = d.output;
  const outEl = document.getElementById('outDevice');
  const spkEl = document.getElementById('speakerSelect');
  const ctxSink = dbg.outputCtx ? dbg.outputCtx.sinkId : null;
  const err = out.sinkError;
  return {
    at: Date.now(), targetPicked: !!target,
    output: {
      state: out.state, sinkSupported: out.sinkSupported,
      appliedIsTarget: !!target && out.appliedSink === target, requestedIsTarget: !!target && out.requestedSink === target,
      appliedIsDefault: out.appliedSink === '', requestedIsDefault: out.requestedSink === '',
      ctxSinkIsTarget: !!target && ctxSink === target, ctxSinkIsDefault: (ctxSink ?? '') === '',
      sinkError: err ? { name: err.name, reason: err.reason, fallbackAttempted: err.fallbackAttempted, fallbackSucceeded: err.fallbackSucceeded, message: err.message, sinkIsTarget: !!target && err.sink === target } : null,
      sinkErrorsCount: out.sinkErrors.length,
      sinkEvents: out.sinkEvents.slice(-8).map(e => ({ reason: e.reason, ok: e.ok, errorName: e.errorName, requestedIsTarget: !!target && e.requested === target, requestedIsDefault: !e.requested })),
      createCount: out.createCount, closeCount: out.closeCount,
    },
    deviceChanges: d.deviceChanges,
    outValueIsTarget: !!target && !!outEl && outEl.value === target, outValueIsDefault: !!outEl && outEl.value === '',
    speakerValueIsTarget: !!target && !!spkEl && spkEl.value === target, speakerValueIsDefault: !!spkEl && spkEl.value === '',
    outOptionCount: outEl ? outEl.options.length : null,
    targetStillListed: !!target && !!outEl && [...outEl.options].some(o => o.value === target),
    routes: d.routes.map(r => ({ peerName: r.peerName, kind: r.kind, reason: r.reason, reasons: r.reasons, targetGain: r.targetGain, gainNodeValue: r.gainNodeValue == null ? null : +Number(r.gainNodeValue).toFixed(4), anchorPaused: r.anchorPaused, playBlocked: !!r.playBlocked, playFailures: r.playFailures || 0, sinkErrorName: r.sinkError ? r.sinkError.name : null, currentTime: +Number(r.currentTime || 0).toFixed(2) })),
    summary: d.summary.reason,
    unlockRequired: d.unlockRequired,
    counters: { sourcesCreated: d.sourcesCreated, sourcesReleased: d.sourcesReleased, routesCreated: d.routesCreated, routesReleased: d.routesReleased, activeRoutes: d.activeRoutes, activeElements: d.activeElements },
    audit: { sinkCalls: a.sinkCalls.slice(-8).map(e => ({ kind: e.kind, injected: e.injected, ok: e.ok, error: e.error, sinkNonEmpty: e.sink !== '' && e.sink !== '(undefined)' })), playCalls: a.playCalls.slice(-8).map(e => ({ injected: e.injected, result: e.result })), errors: a.errors },
    toast: { text: t ? t.textContent : '', hidden: t ? t.hidden : null },
  };
}

// Pick a non-default output from the real select (Chrome Fake Audio Output 1 in
// headless; NOT physical hardware) and keep its raw deviceId inside the page
// only (`window.__qaSinkTarget`). Evidence returns booleans/labels, never the id.
export async function pfSinkPickTarget() {
  const out = document.getElementById('outDevice');
  const opts = [...out.options].filter(o => o.value);
  const fake = opts.find(o => /Fake Audio Output/i.test(o.textContent || ''));
  const pick = fake || opts[0];
  if (!pick) return { ok: false, optionCount: out.options.length, nonDefaultCount: 0, isHeadlessFakeOutput: false };
  window.__qaSinkTarget = pick.value;
  return {
    ok: true,
    optionCount: out.options.length,
    nonDefaultCount: opts.length,
    sinkSupported: audioDiagnostics().output.sinkSupported,
    isHeadlessFakeOutput: opts.some(o => /Fake Audio Output/i.test(o.textContent || '')),
    pickedFakeAudioOutput: !!fake,
  };
}

export async function pfSinkClearToast() {
  const t = document.getElementById('toast');
  if (t) { t.hidden = true; t.textContent = ''; }
  return true;
}

export async function pfSinkChoose({ which = 'target', timeoutMs = 8000 } = {}) {
  const sleep = __qa.sleep;
  const target = which === 'target' ? (window.__qaSinkTarget || '') : '';
  if (which === 'target' && !target) return { error: 'no sink target picked' };
  const el = document.getElementById('outDevice');
  el.value = target;
  el.dispatchEvent(new Event('change', { bubbles: true }));
  const start = performance.now();
  let reached = false;
  while (performance.now() - start < timeoutMs) {
    const o = audioDiagnostics().output;
    if (which === 'target') { if (o.appliedSink === target && o.requestedSink === target && !o.sinkError) { reached = true; break; } }
    else if (o.requestedSink === '' && o.appliedSink === '') { reached = true; break; }
    await sleep(60);
  }
  await sleep(320);
  return { reached, which, waitedMs: Math.round(performance.now() - start) };
}

export async function pfSinkReject({ timeoutMs = 9000 } = {}) {
  const sleep = __qa.sleep;
  const target = window.__qaSinkTarget || '';
  if (!target) return { error: 'no sink target picked' };
  const before = __qa.snapshot().sinkCalls.length;
  const t = document.getElementById('toast');
  if (t) { t.hidden = true; t.textContent = ''; }
  __qa.setSinkBehavior({ rejectNonEmpty: true });
  const el = document.getElementById('outDevice');
  el.value = target;
  el.dispatchEvent(new Event('change', { bubbles: true }));
  const start = performance.now();
  let reached = false;
  while (performance.now() - start < timeoutMs) {
    const d = audioDiagnostics();
    const e = d.output.sinkError;
    if (e && e.reason === 'select' && e.name === 'NotFoundError' && el.value === '' && d.output.appliedSink === '' && d.output.requestedSink === '') { reached = true; break; }
    await sleep(60);
  }
  await sleep(420);
  const a = __qa.snapshot();
  return { reached, waitedMs: Math.round(performance.now() - start), sinkCallsSince: a.sinkCalls.slice(before).map(e => ({ kind: e.kind, injected: e.injected, ok: e.ok, error: e.error, sinkNonEmpty: e.sink !== '' && e.sink !== '(undefined)' })) };
}

export async function pfSinkVanish({ timeoutMs = 9000 } = {}) {
  const sleep = __qa.sleep;
  const target = window.__qaSinkTarget || '';
  if (!target) return { error: 'no sink target picked' };
  const d0 = audioDiagnostics();
  const before = {
    outValueIsTarget: document.getElementById('outDevice').value === target,
    appliedIsTarget: d0.output.appliedSink === target, requestedIsTarget: d0.output.requestedSink === target,
    deviceChanges: d0.deviceChanges,
  };
  const orig = MediaDevices.prototype.enumerateDevices;
  window.__qaOrigEnumerate = orig;
  MediaDevices.prototype.enumerateDevices = async function () {
    const list = await orig.call(this);
    return list.filter(d => d.deviceId !== target);
  };
  const t = document.getElementById('toast');
  if (t) { t.hidden = true; t.textContent = ''; }
  navigator.mediaDevices.dispatchEvent(new Event('devicechange')); // synthetic event; no system device touched
  const start = performance.now();
  let reached = false;
  while (performance.now() - start < timeoutMs) {
    const d = audioDiagnostics();
    if (d.deviceChanges > before.deviceChanges && d.output.sinkError && d.output.sinkError.reason === 'devicechange' && document.getElementById('outDevice').value === '' && d.output.requestedSink === '') { reached = true; break; }
    await sleep(60);
  }
  await sleep(450);
  return { reached, waitedMs: Math.round(performance.now() - start), before, deviceChangesAfter: audioDiagnostics().deviceChanges };
}

export async function pfSinkRestoreAndReselect({ timeoutMs = 10000 } = {}) {
  const sleep = __qa.sleep;
  const target = window.__qaSinkTarget || '';
  if (!target) return { error: 'no sink target picked' };
  const changesBefore = audioDiagnostics().deviceChanges;
  const orig = window.__qaOrigEnumerate;
  if (orig) { MediaDevices.prototype.enumerateDevices = orig; delete window.__qaOrigEnumerate; }
  __qa.setSinkBehavior(null);
  navigator.mediaDevices.dispatchEvent(new Event('devicechange')); // synthetic: device list restored
  const start = performance.now();
  let restoredReached = false;
  while (performance.now() - start < timeoutMs) {
    if (audioDiagnostics().deviceChanges > changesBefore) { restoredReached = true; break; }
    await sleep(60);
  }
  await sleep(520);
  const el = document.getElementById('outDevice');
  el.value = target;
  el.dispatchEvent(new Event('change', { bubbles: true }));
  const start2 = performance.now();
  let reselectReached = false;
  while (performance.now() - start2 < timeoutMs) {
    const o = audioDiagnostics().output;
    if (o.appliedSink === target && o.requestedSink === target && !o.sinkError && o.state === 'running') { reselectReached = true; break; }
    await sleep(60);
  }
  await sleep(380);
  return { restoredReached, reselectReached, changesBefore, changesAfter: audioDiagnostics().deviceChanges, waitedMs: Math.round(performance.now() - start + performance.now() - start2) };
}

// Remove all sink/enumerate injection and return the output to the default sink.
export async function pfSinkReset() {
  const sleep = __qa.sleep;
  __qa.setSinkBehavior(null);
  if (window.__qaOrigEnumerate) { MediaDevices.prototype.enumerateDevices = window.__qaOrigEnumerate; delete window.__qaOrigEnumerate; }
  const el = document.getElementById('outDevice');
  el.value = '';
  el.dispatchEvent(new Event('change', { bubbles: true }));
  await sleep(600);
  const o = audioDiagnostics().output;
  return { outValueIsDefault: el.value === '', appliedIsDefault: o.appliedSink === '', requestedIsDefault: o.requestedSink === '', sinkErrorName: o.sinkError ? o.sinkError.name : null };
}

// ===========================================================================
// WEB-E2E-06: one member shares a screen through the real #screen path with a
// test display-capture stand-in (canvas video + synthetic oscillator sound).
// A remote member watches through the real #streams "观看" button so the sound
// route is attached; the share is stopped through the real #screen button.
// ===========================================================================

export async function pfInstallFakeDisplay() {
  const md = navigator.mediaDevices;
  if (window.__qaFakeDisplay) return { installed: true, existing: true };
  const state = window.__qaFakeDisplay = { orig: md.getDisplayMedia.bind(md), active: false, fixture: null, calls: 0 };
  md.getDisplayMedia = async function (constraints) {
    if (!state.active) return state.orig(constraints);
    state.active = false; // one-shot for the next real #screen click
    state.calls++;
    // Video: canvas.captureStream(15) test pattern (clearly a synthetic stand-in).
    const canvas = document.createElement('canvas');
    canvas.width = 640; canvas.height = 360;
    const g = canvas.getContext('2d');
    let frame = 0;
    const draw = () => {
      frame++;
      g.fillStyle = 'rgb(' + (30 + (frame * 7) % 180) + ',50,110)';
      g.fillRect(0, 0, 640, 360);
      g.fillStyle = '#ffffff';
      g.font = '26px sans-serif';
      g.fillText('QA synthetic share pattern ' + frame, 24, 64);
    };
    draw();
    const timer = setInterval(draw, 66);
    const videoTrack = canvas.captureStream(15).getVideoTracks()[0];
    // Sound: oscillator -> MediaStreamDestination synthetic audio track.
    const tone = await __qa.makeTone({ freq: 550, amp: 0.10, channelCount: 2, tag: 'qa-share-sound' });
    const audioTrack = __qa.trackOf(tone.id);
    state.fixture = {
      canvas, videoTrack, audioTrack, toneId: tone.id, videoTrackId: videoTrack.id, audioTrackId: audioTrack.id,
      timer, frames: () => frame,
      note: 'test display-capture stand-in: canvas.captureStream() video + oscillator/MediaStreamDestination audio; not a real screen or system sound',
    };
    return new MediaStream([videoTrack, audioTrack]);
  };
  return { installed: true, existing: false };
}

export function pfUninstallFakeDisplay() {
  const state = window.__qaFakeDisplay;
  if (!state) return { installed: false };
  navigator.mediaDevices.getDisplayMedia = state.orig;
  const fixture = state.fixture;
  if (fixture) {
    try { clearInterval(fixture.timer); } catch {}
    try { fixture.videoTrack.stop(); } catch {}
  }
  delete window.__qaFakeDisplay;
  return { installed: true, calls: state.calls };
}

// Set the real share options through the real UI (540p/15 + motion scene +
// pause-when-unused). The video codec is NOT switched here: the screen
// transceiver is pre-negotiated when the peer connection is created at room
// join (server hello.h264=true; default preference "h264"), and the UI itself
// documents that a codecMode change applies on the next room entry. We record
// the codec actually negotiated for the screen sender instead of pretending a
// post-join codec switch took effect.
export function pfPrepareShareUi() {
  const out = { codecMode: null, negotiatedVideoCodec: null, quality: null, shareScene: null, pauseUnused: null };
  const setSelect = (id, value) => {
    const el = document.getElementById(id);
    if (!el) return null;
    el.value = value;
    el.dispatchEvent(new Event('change', { bubbles: true }));
    return el.value;
  };
  const cm = document.getElementById('codecMode');
  out.codecMode = cm ? cm.value : null;
  try {
    const cs = senders.screen?.getParameters?.().codecs || [];
    out.negotiatedVideoCodec = cs[0]?.mimeType || null;
  } catch {}
  out.quality = setSelect('quality', '540');
  out.shareScene = setSelect('shareScene', 'motion');
  const pu = document.getElementById('pauseUnused');
  if (pu) { pu.checked = true; pu.dispatchEvent(new Event('change', { bubbles: true })); out.pauseUnused = pu.checked; }
  out.codecNote = 'codec preference is chosen at room join; changing #codecMode only affects the next room entry, so the share uses the already-negotiated screen sender codec recorded in negotiatedVideoCodec';
  return out;
}

export async function pfStartFakeShare({ timeoutMs = 14000 } = {}) {
  const sleep = __qa.sleep;
  const st = window.__qaFakeDisplay;
  if (!st) return { error: 'fake display provider not installed' };
  st.active = true;
  const btn = document.getElementById('screen');
  const toast = document.getElementById('toast');
  if (toast) { toast.hidden = true; toast.textContent = ''; }
  btn.click(); // real #screen path: toggle('screen') -> getDisplayMedia (stand-in) -> tuneCapture -> replace
  const start = performance.now();
  let reached = false;
  while (performance.now() - start < timeoutMs) {
    const f = st.fixture;
    const screen = tracks.screen, sound = tracks.sound;
    if (f && screen && sound && screen.id === f.videoTrackId && sound.id === f.audioTrackId && screen.readyState === 'live' && sound.readyState === 'live') { reached = true; break; }
    await sleep(90);
  }
  await sleep(450);
  const d = audioDiagnostics();
  const dbg = window.soundIsleAudioDebug || {};
  const f = st.fixture;
  const a = __qa.snapshot();
  const t = document.getElementById('toast');
  return {
    reached, waitedMs: Math.round(performance.now() - start), calls: st.calls,
    fixture: f ? { synthetic: true, source: 'canvas.captureStream video + oscillator->MediaStreamDestination audio', canvasWidth: f.canvas.width, canvasHeight: f.canvas.height, framesDrawn: f.frames(), timerActive: !!f.timer } : null,
    self: {
      screenPresent: !!tracks.screen, screenReadyState: tracks.screen ? tracks.screen.readyState : null,
      soundPresent: !!tracks.sound, soundReadyState: tracks.sound ? tracks.sound.readyState : null,
      tracksAreFixture: !!(f && tracks.screen && tracks.sound && tracks.screen.id === f.videoTrackId && tracks.sound.id === f.audioTrackId),
      screenWaiting: tracks.screen ? !!tracks.screen.waiting : null,
      senderScreenHasTrack: !!(senders.screen && senders.screen.track),
      senderSoundHasTrack: !!(senders.sound && senders.sound.track),
      senderScreenMatchesOwn: !!(tracks.screen && senders.screen && senders.screen.track && senders.screen.track.id === tracks.screen.id),
      senderSoundMatchesOwn: !!(tracks.sound && senders.sound && senders.sound.track && senders.sound.track.id === tracks.sound.id),
      liveTracks: { mic: !!tracks.mic, screen: !!tracks.screen, sound: !!tracks.sound },
      screenButtonText: document.getElementById('screen') ? document.getElementById('screen').textContent : '',
      screenButtonClass: document.getElementById('screen') ? document.getElementById('screen').className : '',
      shareStatsHidden: document.getElementById('shareStats') ? document.getElementById('shareStats').hidden : null,
      screenTrackSources: tracks.screen ? a.sourceDetails.filter(x => x.trackIds.includes(tracks.screen.id)).length : null,
      soundTrackSources: tracks.sound ? a.sourceDetails.filter(x => x.trackIds.includes(tracks.sound.id)).length : null,
      inputCtxState: ctx ? ctx.state : null, outputCtxState: dbg.outputCtx ? dbg.outputCtx.state : null,
    },
    diag: { activeRoutes: d.activeRoutes, summary: d.summary.reason, routesCreated: d.routesCreated, soundRoutes: d.routes.filter(r => r.kind === 'sound').length },
    toast: { text: t ? t.textContent : '', hidden: t ? t.hidden : null },
    errors: a.errors,
  };
}

// Remote viewer: click the real "观看 · <sharer>" button in #streams, which calls
// watch(id) and sends the SFU watch subscription; wait for the screen video +
// shared sound route to attach.
export async function pfWatchShare({ sharerName = 'QA-T1', timeoutMs = 16000 } = {}) {
  const sleep = __qa.sleep;
  const findPeer = () => [...peers.values()].find(p => p.name === sharerName && p !== self) || null;
  let p = findPeer();
  if (!p) return { error: 'sharer peer not found: ' + sharerName };
  const start = performance.now();
  let buttonFound = false;
  while (performance.now() - start < timeoutMs) {
    const btn = [...document.querySelectorAll('#streams button')].find(b => (b.textContent || '').includes(sharerName));
    if (btn) { buttonFound = true; btn.click(); break; }
    await sleep(80);
  }
  if (!buttonFound) return { error: 'watch button not found for ' + sharerName, waitedMs: Math.round(performance.now() - start) };
  const afterClick = performance.now();
  let reached = false;
  while (performance.now() - afterClick < timeoutMs) {
    p = findPeer();
    const snd = p ? p.tracks && p.tracks.sound : null;
    const vid = p ? p.tracks && p.tracks.screen : null;
    const route = p && p.audioRoutes ? p.audioRoutes.sound : null;
    if (p && p.screen && snd && vid && snd.readyState === 'live' && vid.readyState === 'live' && route && route.element && !route.element.paused && route.gain) { reached = true; break; }
    await sleep(90);
  }
  await sleep(600);
  p = findPeer();
  const d = audioDiagnostics();
  const a = __qa.snapshot();
  const sndRoute = d.routes.find(r => r.kind === 'sound' && r.peerName === sharerName) || null;
  const vidTrack = p && p.tracks ? p.tracks.screen : null;
  const sndTrack = p && p.tracks ? p.tracks.sound : null;
  const video = p && p.share ? p.share.video : null;
  const streamsBtn = [...document.querySelectorAll('#streams button')].map(b => ({ text: b.textContent, on: b.classList.contains('on') }));
  let videoFrames = null;
  try {
    if (down) {
      const stats = await down.getStats();
      for (const s of stats.values()) {
        if (s.type === 'inbound-rtp' && s.kind === 'video') videoFrames = { framesDecoded: s.framesDecoded ?? null, framesReceived: s.framesReceived ?? null, bytesReceived: s.bytesReceived ?? null, packetsReceived: s.packetsReceived ?? null, frameWidth: s.frameWidth ?? null, frameHeight: s.frameHeight ?? null };
      }
    }
  } catch {}
  return {
    sharerName, reached, buttonFound, waitedMs: Math.round(performance.now() - start),
    watchingSharer: !!(p && typeof watching !== 'undefined' && watching === p.id),
    tracks: {
      screenPresent: !!vidTrack, screenReadyState: vidTrack ? vidTrack.readyState : null,
      soundPresent: !!sndTrack, soundReadyState: sndTrack ? sndTrack.readyState : null,
    },
    soundRoute: sndRoute ? {
      peerName: sndRoute.peerName, kind: sndRoute.kind, level: sndRoute.level, targetGain: sndRoute.targetGain,
      gainNodeValue: sndRoute.gainNodeValue == null ? null : +Number(sndRoute.gainNodeValue).toFixed(4),
      reason: sndRoute.reason, shareMuted: !!sndRoute.shareMuted, muteReason: sndRoute.muteReason,
      anchorPaused: sndRoute.anchorPaused, anchorMuted: sndRoute.anchorMuted, trackPresent: !!sndRoute.track,
    } : null,
    shareBox: p && p.share ? { soundMuted: !!p.share.soundMuted, soundLevel: p.share.soundLevel, hasSoundButton: !!p.share.soundButton, soundButtonText: p.share.soundButton ? p.share.soundButton.textContent : '', soundButtonHidden: p.share.soundButton ? p.share.soundButton.hidden : null, hasSoundRange: !!p.share.soundRange, rangeValue: p.share.soundRange ? p.share.soundRange.value : null, videoConnected: video ? video.isConnected : null, videoWidth: video ? video.videoWidth : null, videoHeight: video ? video.videoHeight : null, videoReadyState: video ? video.readyState : null } : null,
    videoFrames,
    dom: { shareBoxes: document.getElementById('shares').childElementCount, sharesHidden: document.getElementById('shares').hidden, streamButtons: streamsBtn, audioElements: document.querySelectorAll('#audios audio').length, anchors: __qa.audioElements().length },
    diag: { activeRoutes: d.activeRoutes, summary: d.summary.reason, routeKinds: d.routes.map(r => r.kind), soundRoutes: d.routes.filter(r => r.kind === 'sound').length, sourcesCreated: d.sourcesCreated, routesCreated: d.routesCreated, routesReleased: d.routesReleased },
    sourceCounts: {
      appSourcesCreated: a.appSourcesCreated,
      nonRouteSources: a.sourceDetails.filter(x => !x.hasRouteGain).length,
      appDestinationsCreated: a.appDestinationsCreated,
      soundTrackSources: sndTrack ? a.sourceDetails.filter(x => x.trackIds.includes(sndTrack.id)).map(x => ({ kind: x.kind, hasRouteGain: x.hasRouteGain, alive: x.alive, disconnected: x.disconnected })) : [],
      screenTrackSources: vidTrack ? a.sourceDetails.filter(x => x.trackIds.includes(vidTrack.id)).length : null,
    },
    errors: a.errors,
  };
}

// Shared-sound volume + mute through the real watched-share UI on the viewer.
// Verifies the shared-sound gain/mute matrix is independent from member voice.
export async function pfShareSoundControls({ sharerName = 'QA-T1', voiceNames = ['QA-T1', 'QA-T2'], measureMs = 360 } = {}) {
  const sleep = __qa.sleep;
  const p = [...peers.values()].find(x => x.name === sharerName && x !== self);
  if (!p || !p.share || !p.share.soundButton || !p.share.soundRange) return { error: 'watched share sound controls not mounted for ' + sharerName };
  const routeFor = name => audioDiagnostics().routes.find(r => r.peerName === name && r.kind === (name === sharerName ? 'sound' : 'mic')) || null;
  const measure = async names => {
    const out = [];
    for (const name of names) {
      const peer = [...peers.values()].find(x => x.name === name && x !== self);
      const kind = name === sharerName ? 'sound' : 'mic';
      const tr = peer && peer.tracks ? peer.tracks[kind] : null;
      if (!tr) { out.push({ name, kind, ok: false, error: 'track missing' }); continue; }
      const tap = __qa.tapTrack(tr.id);
      if (!tap.ok) { out.push({ name, kind, ok: false, error: tap.error }); continue; }
      try {
        await sleep(220);
        const m = await __qa.measureTrack(tr.id, measureMs);
        out.push({ name, kind, ok: !m.error, rms: m.rms == null ? null : +Number(m.rms).toFixed(4), peak: m.peak == null ? null : +Number(m.peak).toFixed(4), gainValue: m.gainValue == null ? null : +Number(m.gainValue).toFixed(4) });
      } finally { __qa.releaseTap(tr.id); }
    }
    return out;
  };
  const snap = async () => {
    const d = audioDiagnostics();
    const pick = name => {
      const kind = name === sharerName ? 'sound' : 'mic';
      const r = d.routes.find(x => x.peerName === name && x.kind === kind);
      return r ? { name, kind, level: r.level, targetGain: r.targetGain, gainNodeValue: r.gainNodeValue == null ? null : +Number(r.gainNodeValue).toFixed(4), reason: r.reason, reasons: r.reasons, shareMuted: !!r.shareMuted, muteReason: r.muteReason, effectiveMuted: !!r.effectiveMuted, anchorPaused: r.anchorPaused, anchorMuted: r.anchorMuted } : null;
    };
    const names = [sharerName, ...voiceNames];
    return {
      summary: d.summary.reason, summaryReasons: d.summary.reasons,
      routes: names.map(pick),
      rms: await measure(names),
      share: { soundMuted: !!p.share.soundMuted, soundLevel: p.share.soundLevel, buttonText: p.share.soundButton.textContent, buttonHidden: p.share.soundButton.hidden, rangeValue: p.share.soundRange.value, rangeHidden: p.share.soundRange.hidden },
      activeRoutes: d.activeRoutes, routesCreated: d.routesCreated, routesReleased: d.routesReleased, sourcesCreated: d.sourcesCreated, sourcesReleased: d.sourcesReleased,
    };
  };
  const steps = [];
  steps.push({ step: 'before', value: p.share.soundRange.value, ...(await snap()) });
  // real range input 100 -> 50
  p.share.soundRange.value = '50';
  p.share.soundRange.dispatchEvent(new Event('input', { bubbles: true }));
  await sleep(520);
  steps.push({ step: 'volume50', value: p.share.soundRange.value, ...(await snap()) });
  // real shared-sound mute button
  p.share.soundButton.click();
  await sleep(560);
  steps.push({ step: 'muted', value: p.share.soundRange.value, ...(await snap()) });
  // unmute
  p.share.soundButton.click();
  await sleep(560);
  steps.push({ step: 'unmuted', value: p.share.soundRange.value, ...(await snap()) });
  // restore 100
  p.share.soundRange.value = '100';
  p.share.soundRange.dispatchEvent(new Event('input', { bubbles: true }));
  await sleep(520);
  steps.push({ step: 'restored100', value: p.share.soundRange.value, ...(await snap()) });
  return { sharerName, voiceNames, steps, errors: __qa.snapshot().errors };
}

export async function pfStopShare({ sharerName = 'QA-T1', timeoutMs = 14000 } = {}) {
  const sleep = __qa.sleep;
  const btn = document.getElementById('screen');
  if (!btn) return { error: 'screen button missing' };
  const fxBefore = window.__qaFakeDisplay && window.__qaFakeDisplay.fixture;
  const before = {
    screenText: btn.textContent, liveTracks: { mic: !!tracks.mic, screen: !!tracks.screen, sound: !!tracks.sound },
    tracksAreFixture: !!(fxBefore && tracks.screen && tracks.sound && tracks.screen.id === fxBefore.videoTrackId && tracks.sound.id === fxBefore.audioTrackId),
    senderScreenHasTrack: !!(senders.screen && senders.screen.track), senderSoundHasTrack: !!(senders.sound && senders.sound.track),
  };
  btn.click(); // real "停止共享" path -> toggle('screen') -> replace('screen', null) (+ sound)
  const start = performance.now();
  let reached = false;
  while (performance.now() - start < timeoutMs) {
    if (!tracks.screen && !tracks.sound && btn.textContent.includes('共享屏幕') && senders.screen && !senders.screen.track && senders.sound && !senders.sound.track) { reached = true; break; }
    await sleep(90);
  }
  await sleep(500);
  const a = __qa.snapshot();
  const d = audioDiagnostics();
  const fx = window.__qaFakeDisplay && window.__qaFakeDisplay.fixture;
  if (fx) { try { clearInterval(fx.timer); } catch {} }
  // Direct proof that the sound sender stopped: after replaceTrack(null), sample
  // the sound sender's own outbound-rtp stats twice, 500ms apart. Chrome keeps
  // the outbound-rtp row (often with active:true) and reports frozen cumulative
  // packetsSent; only a still-sending sender increases packetsSent. This is
  // independent of the diagnostics sampling boundary (a round measured right
  // after the stop can still show the last pre-stop packets in its windowDelta).
  let soundOutbound = null;
  try {
    const snd = senders.sound;
    if (snd && typeof snd.getStats === 'function') {
      const read = async () => {
        let pkts = null, bytes = null, active = null;
        for (const s of (await snd.getStats()).values()) {
          if (s.type === 'outbound-rtp' && s.kind === 'audio') { pkts = s.packetsSent ?? null; bytes = s.bytesSent ?? null; active = s.active ?? null; }
        }
        return { packetsSent: pkts, bytesSent: bytes, active };
      };
      const first = await read();
      await sleep(500);
      const second = await read();
      const bothAbsent = first.packetsSent == null && second.packetsSent == null;
      const deltaPackets = (first.packetsSent != null && second.packetsSent != null) ? second.packetsSent - first.packetsSent : null;
      soundOutbound = {
        available: true, first, second, deltaPackets,
        stopped: bothAbsent || (deltaPackets != null && deltaPackets === 0),
        note: 'two samples of senders.sound outbound-rtp 500ms apart AFTER stop; stopped=true when the row is gone or packetsSent is frozen (delta 0)',
      };
    } else soundOutbound = { available: false, stopped: null };
  } catch (e) { soundOutbound = { available: false, error: String((e && e.message) || e), stopped: null }; }
  return {
    reached, waitedMs: Math.round(performance.now() - start), sharerName, before,
    after: {
      liveTracks: { mic: !!tracks.mic, screen: !!tracks.screen, sound: !!tracks.sound },
      screenText: btn.textContent,
      fixture: fx ? { videoTrackReadyState: fx.videoTrack.readyState, audioTrackReadyState: fx.audioTrack.readyState, timerCleared: true } : null,
      senderScreenHasTrack: !!(senders.screen && senders.screen.track),
      senderSoundHasTrack: !!(senders.sound && senders.sound.track),
      dormantSendTransceivers: { mic: !!(senders.mic && !senders.mic.track), screen: !!(senders.screen && !senders.screen.track), sound: !!(senders.sound && !senders.sound.track) },
      appSourcesCreated: a.appSourcesCreated, appSourcesAlive: a.appSourcesAlive,
      appSourcesDisconnected: a.appSourcesDisconnected,
      activeRoutes: d.activeRoutes, routeKinds: d.routes.map(r => r.kind), summary: d.summary.reason,
      selfShareButtonClass: btn.className, shareStatsHidden: document.getElementById('shareStats') ? document.getElementById('shareStats').hidden : null,
      errors: a.errors,
    },
    soundOutbound,
  };
}

// Shared-sound volume + mute matrix through the real watched-share UI on the
// viewer. `items` always include the shared sound route, the sharer's own mic
// route and each voiceName's mic route, so shared-sound gain/mute independence
// from member voice is verified on the same snapshot. Raw track ids stay in the
// page; evidence carries only names/kinds, gains and RMS.
export async function pfShareSoundMatrix({ sharerName = 'QA-T1', voiceNames = [], measureMs = 360 } = {}) {
  const sleep = __qa.sleep;
  const findPeer = name => [...peers.values()].find(x => x.name === name && x !== self) || null;
  const sharer = findPeer(sharerName);
  if (!sharer || !sharer.share || !sharer.share.soundButton || !sharer.share.soundRange) return { error: 'watched share sound controls not mounted for ' + sharerName };
  const items = [{ name: sharerName, kind: 'sound' }, { name: sharerName, kind: 'mic' }, ...voiceNames.map(n => ({ name: n, kind: 'mic' }))];
  const measureRun = async () => {
    const out = [];
    for (const it of items) {
      const peer = findPeer(it.name);
      const tr = peer && peer.tracks ? peer.tracks[it.kind] : null;
      if (!tr) { out.push({ name: it.name, kind: it.kind, ok: false, error: 'track missing' }); continue; }
      const tap = __qa.tapTrack(tr.id);
      if (!tap.ok) { out.push({ name: it.name, kind: it.kind, ok: false, error: tap.error }); continue; }
      try {
        await sleep(200);
        const m = await __qa.measureTrack(tr.id, measureMs);
        out.push({ name: it.name, kind: it.kind, ok: !m.error, error: m.error || null, rms: m.rms == null ? null : +Number(m.rms).toFixed(4), peak: m.peak == null ? null : +Number(m.peak).toFixed(4), gainValue: m.gainValue == null ? null : +Number(m.gainValue).toFixed(4) });
      } finally { __qa.releaseTap(tr.id); }
    }
    return out;
  };
  const snap = async () => {
    const d = audioDiagnostics();
    const routes = items.map(it => {
      const r = d.routes.find(x => x.peerName === it.name && x.kind === it.kind);
      return r ? { name: it.name, kind: it.kind, level: r.level, targetGain: r.targetGain, gainNodeValue: r.gainNodeValue == null ? null : +Number(r.gainNodeValue).toFixed(4), reason: r.reason, reasons: r.reasons, shareMuted: !!r.shareMuted, muteReason: r.muteReason, effectiveMuted: !!r.effectiveMuted, anchorPaused: r.anchorPaused, anchorMuted: r.anchorMuted } : null;
    });
    return {
      summary: d.summary.reason, summaryReasons: d.summary.reasons, routes,
      rms: await measureRun(),
      share: { soundMuted: !!sharer.share.soundMuted, soundLevel: sharer.share.soundLevel, buttonText: sharer.share.soundButton.textContent, buttonHidden: sharer.share.soundButton.hidden, rangeValue: sharer.share.soundRange.value, rangeHidden: sharer.share.soundRange.hidden },
      activeRoutes: d.activeRoutes, routesCreated: d.routesCreated, routesReleased: d.routesReleased, sourcesCreated: d.sourcesCreated, sourcesReleased: d.sourcesReleased,
    };
  };
  const steps = [];
  const range = sharer.share.soundRange;
  steps.push({ step: 'before', rangeValue: range.value, ...(await snap()) });
  range.value = '50';
  range.dispatchEvent(new Event('input', { bubbles: true }));
  await sleep(520);
  steps.push({ step: 'volume50', rangeValue: range.value, ...(await snap()) });
  sharer.share.soundButton.click();
  await sleep(560);
  steps.push({ step: 'muted', rangeValue: range.value, ...(await snap()) });
  sharer.share.soundButton.click();
  await sleep(560);
  steps.push({ step: 'unmuted', rangeValue: range.value, ...(await snap()) });
  range.value = '100';
  range.dispatchEvent(new Event('input', { bubbles: true }));
  await sleep(520);
  steps.push({ step: 'restored100', rangeValue: range.value, ...(await snap()) });
  return { sharerName, items, steps, errors: __qa.snapshot().errors };
}

// ===========================================================================
// Split output-suspend helpers (WEB-E2E-03): block (hold suspended) so the
// scenario can measure master RMS + run a real diagnostics export while the
// output context is genuinely suspended, then recover with the app's own
// recoverOutputAudio path. Same proven pattern as pfSuspendCycle/diagnostics.
// ===========================================================================
export async function pfSuspendBlock({ mode = 'pending' } = {}) {
  const sleep = __qa.sleep;
  const dbg = window.soundIsleAudioDebug || {};
  const ac = dbg.outputCtx;
  if (!ac) return { error: 'no outputCtx' };
  if (window.__qaSuspendHold) return { error: 'suspend block already held in this page' };
  const realResume = ac.resume.bind(ac);
  const hadArm = Object.prototype.hasOwnProperty.call(window, 'armAudioUnlock');
  const realArm = window.armAudioUnlock;
  let armCalls = 0;
  try { window.armAudioUnlock = () => { armCalls++; }; } catch {}
  const d0 = audioDiagnostics();
  const before = {
    state: ac.state, resumeAttempts: d0.output.resumeAttempts, resumeFailures: d0.output.resumeFailures,
    anchorsPaused: __qa.audioElements().filter(a => a.paused).length,
    appSourcesCreated: __qa.snapshot().appSourcesCreated, routesCreated: d0.routesCreated, activeRoutes: d0.activeRoutes,
    transitions: d0.routes.map(r => ({ peerName: r.peerName, pause: r.elementTransitions ? r.elementTransitions.pause : null, resume: r.elementTransitions ? r.elementTransitions.resume : null })),
    appSourcesDisconnected: __qa.snapshot().appSourcesDisconnected,
  };
  ac.resume = mode === 'reject'
    ? () => Promise.reject(new DOMException('QA injected resume failure', 'NotAllowedError'))
    : () => new Promise(() => {});
  let suspendError = null;
  try { await ac.suspend(); } catch (e) { suspendError = (e && e.name) + ': ' + (e && e.message); }
  await sleep(320); // onstatechange -> stubbed resume -> 220ms unlock check (armAudioUnlock suppressed)
  const d1 = audioDiagnostics();
  const rv = d1.routes[0] || null;
  const a1 = __qa.snapshot();
  window.__qaSuspendHold = { ac, realResume, realArm, hadArm, armCalls, mode, heldAt: Date.now(), before };
  const t = document.getElementById('toast');
  return {
    held: ac.state === 'suspended', mode, suspendError, armCalls,
    before,
    during: {
      state: ac.state, diagState: d1.output.state, summary: d1.summary.reason, summaryReasons: d1.summary.reasons,
      routeReason: rv ? rv.reason : null, routeReasons: rv ? rv.reasons : null, routeContextState: rv ? rv.contextState : null,
      unlockRequired: d1.unlockRequired, unlockVisible: d1.unlockVisible, unlockHidden: document.getElementById('unlock') ? document.getElementById('unlock').hidden : null,
      armCalls, resumeAttempts: d1.output.resumeAttempts, resumeFailures: d1.output.resumeFailures,
      resumeError: d1.output.resumeError ? { name: d1.output.resumeError.name, reason: d1.output.resumeError.reason } : null,
      stateEvents: d1.output.stateEvents.map(e => e.state),
      anchorsPaused: __qa.audioElements().filter(a => a.paused).length,
      appSourcesCreated: a1.appSourcesCreated, routesCreated: d1.routesCreated, activeRoutes: d1.activeRoutes,
      routeSignalsCount: d1.routes.length,
      transitions: d1.routes.map(r => ({ peerName: r.peerName, pause: r.elementTransitions ? r.elementTransitions.pause : null, resume: r.elementTransitions ? r.elementTransitions.resume : null })),
      toast: { text: t ? t.textContent : '', hidden: t ? t.hidden : null },
    },
  };
}

export async function pfResumeAfterSuspend({ waitMs = 8000 } = {}) {
  const sleep = __qa.sleep;
  const hold = window.__qaSuspendHold;
  if (!hold) return { error: 'no held suspend state' };
  const { ac, realResume, realArm, hadArm } = hold;
  ac.resume = realResume;
  try { if (hadArm) window.armAudioUnlock = realArm; else delete window.armAudioUnlock; } catch { try { window.armAudioUnlock = realArm; } catch {} }
  delete window.__qaSuspendHold;
  let recoverOk = false;
  try { recoverOk = await recoverOutputAudio('qa-suspend'); } catch (e) { recoverOk = 'error:' + (e && e.name); }
  const start = performance.now();
  while (performance.now() - start < waitMs) {
    const s = audioDiagnostics();
    if (ac.state === 'running' && s.output.state === 'running' && s.routes.every(r => r.reason === 'ok')) break;
    await sleep(80);
  }
  await sleep(700);
  const d2 = audioDiagnostics();
  const a2 = __qa.snapshot();
  const t = document.getElementById('toast');
  // Drop the QA master tap that was created while the context was suspended:
  // the next round's collector expects to create its own tap (and needs its
  // finalSource metadata, which an "existing tap" reuse would omit).
  try { __qa.releaseMaster(); } catch {}
  return {
    recovered: ac.state === 'running' && d2.output.state === 'running',
    recoverOk: recoverOk === true,
    after: {
      state: ac.state, diagState: d2.output.state, summary: d2.summary.reason, summaryReasons: d2.summary.reasons,
      routeReasons: [...new Set(d2.routes.map(r => r.reason))], routeContextStates: [...new Set(d2.routes.map(r => r.contextState))],
      unlockRequired: d2.unlockRequired, unlockVisible: d2.unlockVisible, unlockHidden: document.getElementById('unlock') ? document.getElementById('unlock').hidden : null,
      resumeAttempts: d2.output.resumeAttempts, resumeFailures: d2.output.resumeFailures,
      resumeError: d2.output.resumeError ? { name: d2.output.resumeError.name } : null,
      stateEvents: d2.output.stateEvents.map(e => e.state),
      anchorsPaused: __qa.audioElements().filter(a => a.paused).length,
      appSourcesCreated: a2.appSourcesCreated, routesCreated: d2.routesCreated, activeRoutes: d2.activeRoutes,
      transitions: d2.routes.map(r => ({ peerName: r.peerName, pause: r.elementTransitions ? r.elementTransitions.pause : null, resume: r.elementTransitions ? r.elementTransitions.resume : null })),
      sourcesPerTrack: d2.routes.map(r => ({ name: r.peerName, sources: r.track && r.track.id ? a2.sourceDetails.filter(x => x.trackIds.includes(r.track.id)).length : null })),
      toast: { text: t ? t.textContent : '', hidden: t ? t.hidden : null },
      errors: a2.errors,
    },
    restore: { armRestored: window.armAudioUnlock === realArm, resumeRestored: ac.resume === realResume },
  };
}

// Real SFU audio outbound rows + video send/receive counters (used by WEB-E2E-06
// to show the screen video track is encoded/sent by the sharer and decoded by
// the watching client, alongside the audio-only rows in the round snapshot).
export async function pfVideoStats() {
  const out = { up: [], down: [], upError: null, downError: null };
  try {
    if (up && typeof up.getStats === 'function') {
      const stats = await up.getStats();
      for (const s of stats.values()) {
        if (s.type === 'outbound-rtp' && s.kind === 'video') {
          const codec = s.codecId ? stats.get(s.codecId) : null;
          out.up.push({ bytesSent: s.bytesSent ?? null, packetsSent: s.packetsSent ?? null, framesEncoded: s.framesEncoded ?? null, framesSent: s.framesSent ?? null, frameWidth: s.frameWidth ?? null, frameHeight: s.frameHeight ?? null, targetBitrate: s.targetBitrate ?? null, codecMime: codec?.mimeType || null });
        }
        if (s.type === 'outbound-rtp' && s.kind === 'audio') out.up.push({ audio: true, senderKind: s.mid ?? null, bytesSent: s.bytesSent ?? null, packetsSent: s.packetsSent ?? null, targetBitrate: s.targetBitrate ?? null });
      }
    }
  } catch (e) { out.upError = String(e && e.message || e); }
  try {
    if (down && typeof down.getStats === 'function') {
      const stats = await down.getStats();
      for (const s of stats.values()) {
        if (s.type === 'inbound-rtp' && s.kind === 'video') {
          const codec = s.codecId ? stats.get(s.codecId) : null;
          out.down.push({ bytesReceived: s.bytesReceived ?? null, packetsReceived: s.packetsReceived ?? null, framesDecoded: s.framesDecoded ?? null, framesReceived: s.framesReceived ?? null, frameWidth: s.frameWidth ?? null, frameHeight: s.frameHeight ?? null, packetsLost: s.packetsLost ?? null, codecMime: codec?.mimeType || null });
        }
      }
    }
  } catch (e) { out.downError = String(e && e.message || e); }
  return out;
}
