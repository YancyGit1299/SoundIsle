// Shared helpers for the Phase 3 UDP-impairment scenarios (WEB-E2E-08/09/10)
// and the standalone relay PoC probe. Everything here is test-only and
// privacy-safe: no raw candidates/IPs are returned or persisted.

// Self-contained page function (serialized by env.eval): reads REAL getStats
// candidate pairs for the app's two PeerConnections (`up` = publisher, `down` =
// viewer) and reports only ports/booleans/state so Node can prove the selected
// path goes through the relay endpoint.
export async function pageCandidatePairProbe() {
  const pcInfo = async pc => {
    if (!pc) return { error: 'missing-peer-connection' };
    const stats = await pc.getStats();
    const rows = new Map();
    stats.forEach(r => rows.set(r.id, r));
    let pairId = null;
    for (const r of rows.values()) if (r.type === 'transport' && r.selectedCandidatePairId) pairId = r.selectedCandidatePairId;
    let pair = pairId ? rows.get(pairId) : null;
    if (!pair) { for (const r of rows.values()) if (r.type === 'candidate-pair' && r.state === 'succeeded' && r.nominated) { pair = r; break; } }
    if (!pair) { for (const r of rows.values()) if (r.type === 'candidate-pair' && r.state === 'succeeded') { pair = r; break; } }
    if (!pair) return { error: 'no-selected-candidate-pair', connectionState: pc.connectionState, iceConnectionState: pc.iceConnectionState };
    const local = rows.get(pair.localCandidateId) || null;
    const remote = rows.get(pair.remoteCandidateId) || null;
    const isLoop = a => a === '127.0.0.1' || a === '::1';
    const candidateRows = [];
    for (const r of rows.values()) {
      if (r.type !== 'local-candidate' && r.type !== 'remote-candidate') continue;
      candidateRows.push({
        id: r.id, type: r.type, port: typeof r.port === 'number' ? r.port : null,
        addressIsLoopback: isLoop(r.address), protocol: r.protocol ?? null, candidateType: r.candidateType ?? null,
        relatedPort: typeof r.relatedPort === 'number' ? r.relatedPort : null,
      });
    }
    return {
      connectionState: pc.connectionState, iceConnectionState: pc.iceConnectionState, iceGatheringState: pc.iceGatheringState,
      pairState: pair.state, nominated: !!pair.nominated,
      pairIds: { local: pair.localCandidateId ?? null, remote: pair.remoteCandidateId ?? null },
      localPort: local && typeof local.port === 'number' ? local.port : null,
      remotePort: remote && typeof remote.port === 'number' ? remote.port : null,
      localAddressIsLoopback: isLoop(local && local.address),
      remoteAddressIsLoopback: isLoop(remote && remote.address),
      localCandidateType: (local && local.candidateType) || null,
      protocol: (remote && remote.protocol) || (local && local.protocol) || null,
      remoteCandidateType: (remote && remote.candidateType) || null,
      bytesSent: pair.bytesSent ?? null, bytesReceived: pair.bytesReceived ?? null,
      requestsSent: pair.requestsSent ?? null, responsesReceived: pair.responsesReceived ?? null,
      candidateRows,
    };
  };
  const out = { upState: null, downState: null, up: null, down: null };
  try { out.up = await pcInfo(up); } catch (e) { out.up = { error: String((e && e.message) || e) }; }
  try { out.down = await pcInfo(down); } catch (e) { out.down = { error: String((e && e.message) || e) }; }
  out.upState = up && up.connectionState || null;
  out.downState = down && down.connectionState || null;
  return out;
}

// Collect real getStats candidate-pair evidence for all clients and compare
// against the relay ports the proxy advertised. Returns privacy-safe evidence.
export async function collectRelayPathEvidence(env, clients = env.clientIds) {
  const relay = env.relay;
  if (!relay) throw new Error('relay is not enabled on this harness');
  const rewrite = env.signalProxy?.statsSnapshot?.() || null;
  const perClient = [];
  for (const ref of clients) {
    const c = env.client(ref);
    let probe;
    try { probe = await env.eval(c, pageCandidatePairProbe); } catch (e) { probe = { error: String(e?.message || e) }; }
    const upLink = relay.link(c, 'up');
    const downLink = relay.link(c, 'down');
    const checks = side => {
      const p = probe?.[side] || {};
      const link = side === 'up' ? upLink : downLink;
      return {
        connectionState: p.connectionState ?? null,
        pairState: p.pairState ?? null,
        selectedPairFound: !p.error,
        remotePort: p.remotePort ?? null,
        relayPort: link.port,
        remotePortMatchesRelay: p.remotePort === link.port,
        localPort: p.localPort ?? null,
        relayLearnedBrowserPort: link.browserEndpoint?.port ?? null,
        localPortMatchesRelayLearned: link.browserEndpoint?.port != null && p.localPort === link.browserEndpoint.port,
        remoteAddressIsLoopback: p.remoteAddressIsLoopback ?? null,
        localAddressIsLoopback: p.localAddressIsLoopback ?? null,
        remoteCandidateType: p.remoteCandidateType ?? null,
        protocol: p.protocol ?? null,
        requestsSent: p.requestsSent ?? null,
        responsesReceived: p.responsesReceived ?? null,
        error: p.error || null,
      };
    };
    const up = checks('up');
    const down = checks('down');
    perClient.push({
      clientId: c.id, name: c.name, clientRef: c.id,
      upState: probe?.upState ?? null, downState: probe?.downState ?? null,
      up, down,
      ok: up.selectedPairFound && down.selectedPairFound && up.remotePortMatchesRelay && down.remotePortMatchesRelay
        && up.connectionState === 'connected' && down.connectionState === 'connected',
    });
  }
  return {
    perClient,
    allOk: perClient.every(x => x.ok),
    candidateRewrite: rewrite ? {
      clientOfferRewrites: rewrite.clientOfferRewrites, clientAnswerRewrites: rewrite.clientAnswerRewrites, clientIceRewrites: rewrite.clientIceRewrites,
      sfuAnswerRewrites: rewrite.sfuAnswerRewrites, sfuOfferRewrites: rewrite.sfuOfferRewrites, sfuIceRewrites: rewrite.sfuIceRewrites,
      candidateLinesRewritten: rewrite.candidateLinesRewritten, candidateObjectsRewritten: rewrite.candidateObjectsRewritten,
      bindings: rewrite.bindings, unmappedCandidateFrames: rewrite.unmappedCandidateFrames, errors: rewrite.errors.length,
      controlFrames: rewrite.controlFrames, fragmentReassemblies: rewrite.fragmentReassemblies,
      clientJsonFrames: rewrite.clientJsonFrames, serverJsonFrames: rewrite.serverJsonFrames,
    } : null,
  };
}

// Single assertion proving the candidate rewrite took effect on the real
// selected ICE candidate pairs (not derived from relay counters).
export async function checkRelayPath(env, { roundId, label = 'control phase' } = {}) {
  const evidence = await collectRelayPathEvidence(env);
  const rw = evidence.candidateRewrite || {};
  const rewriteOk = (rw.candidateLinesRewritten || 0) > 0 || (rw.candidateObjectsRewritten || 0) > 0;
  const sfuSdpOk = (rw.sfuAnswerRewrites || 0) > 0 && (rw.sfuOfferRewrites || 0) > 0;
  const clientIceOk = (rw.clientIceRewrites || 0) > 0;
  const ok = evidence.allOk && rewriteOk && sfuSdpOk && clientIceOk && (rw.errors || []).length === 0;
  await env.check({
    id: 'WEB-IMP-001', category: 'rtp', roundId: roundId || null,
    name: '候选改写生效（真实 getStats 选中候选对）：每个客户端 up/down PeerConnection 选中候选对的远端端口 = 对应 relay 端口且地址为回环、连接 connected；SFU answer/offer 与客户端 ice 候选均被改写；无未映射候选帧/改写错误',
    ok,
    expected: {
      perClient: 'up/down selected candidate-pair remotePort == relayPort, remoteAddressIsLoopback=true, connectionState=connected',
      sfuAnswerRewrites: '>0', sfuOfferRewrites: '>0', clientIceRewrites: '>0', unmappedCandidateFrames: 0, rewriteErrors: 0,
    },
    actual: {
      label,
      perClient: evidence.perClient,
      candidateRewrite: rw,
      relayLinkPorts: env.relay.linkList().map(l => ({ id: l.id, port: l.port })),
    },
    evidence: roundId ? [`rounds/${roundId}`, 'environment.relay', 'environment.relay.counters.candidateRewrite'] : ['environment.relay', 'environment.relay.counters.candidateRewrite'],
    severity: 'blocker', required: true,
  });
  return evidence;
}

// ---- round/RTP extraction helpers (privacy-safe: only passed-through fields) ----
export function roundClient(round, ref) {
  const id = typeof ref === 'object' && ref ? ref.id : String(ref);
  return (round.clients || []).find(c => c.id === id || c.name === id) || null;
}

export function inboundRows(round, ref) {
  return roundClient(round, ref)?.rtp?.inbound || [];
}

export function inboundForPeer(round, clientRef, peerName) {
  return inboundRows(round, clientRef).find(r => r.peerName === peerName) || null;
}

export function outboundRows(round, ref) {
  return roundClient(round, ref)?.rtp?.outbound || [];
}

export function sumInbound(rows, { includeWindowDelta = true } = {}) {
  const sum = {
    streams: rows.length,
    packetsReceived: 0, packetsLost: 0, bytesReceived: 0,
    concealedSamples: 0, silentConcealedSamples: 0, concealmentEvents: 0,
    jitterMs: [], jitterBufferDelayAvgMs: [],
    windowDelta: { packetsReceived: 0, packetsLost: 0, bytesReceived: 0, concealedSamples: 0, silentConcealedSamples: 0, concealmentEvents: 0, jitterBufferDelayAvgMs: [], jitterBufferDelay: 0, jitterBufferEmittedCount: 0 },
  };
  for (const r of rows) {
    sum.packetsReceived += r.packetsReceived || 0;
    sum.packetsLost += r.packetsLost || 0;
    sum.bytesReceived += r.bytesReceived || 0;
    sum.concealedSamples += r.concealedSamples || 0;
    sum.silentConcealedSamples += r.silentConcealedSamples || 0;
    sum.concealmentEvents += r.concealmentEvents || 0;
    if (typeof r.jitterMs === 'number') sum.jitterMs.push(r.jitterMs);
    if (typeof r.jitterBufferDelayAvgMs === 'number') sum.jitterBufferDelayAvgMs.push(r.jitterBufferDelayAvgMs);
    if (includeWindowDelta && r.windowDelta) {
      const w = r.windowDelta;
      for (const k of ['packetsReceived', 'packetsLost', 'bytesReceived', 'concealedSamples', 'silentConcealedSamples', 'concealmentEvents', 'jitterBufferDelay', 'jitterBufferEmittedCount']) {
        const v = w[k];
        if (typeof v === 'number') sum.windowDelta[k] += v;
      }
      if (typeof w.jitterBufferDelayAvgMs === 'number') sum.windowDelta.jitterBufferDelayAvgMs.push(w.jitterBufferDelayAvgMs);
    }
  }
  return sum;
}

export function singleInboundSummary(row) {
  if (!row) return null;
  const w = row.windowDelta || {};
  return {
    peerName: row.peerName, trackKind: row.trackKind,
    packetsReceived: row.packetsReceived, packetsLost: row.packetsLost, bytesReceived: row.bytesReceived,
    jitterMs: row.jitterMs, jitterBufferDelayAvgMs: row.jitterBufferDelayAvgMs,
    jitterBufferDelay: row.jitterBufferDelay, jitterBufferEmittedCount: row.jitterBufferEmittedCount,
    concealedSamples: row.concealedSamples, silentConcealedSamples: row.silentConcealedSamples, concealmentEvents: row.concealmentEvents,
    jitterBufferTargetDelay: row.jitterBufferTargetDelay ?? null, jitterBufferMinimumDelay: row.jitterBufferMinimumDelay ?? null,
    windowDelta: {
      packetsReceived: w.packetsReceived ?? null, packetsLost: w.packetsLost ?? null, bytesReceived: w.bytesReceived ?? null,
      jitterBufferDelay: w.jitterBufferDelay ?? null, jitterBufferEmittedCount: w.jitterBufferEmittedCount ?? null,
      jitterBufferDelayAvgMs: w.jitterBufferDelayAvgMs ?? null,
      concealedSamples: w.concealedSamples ?? null, silentConcealedSamples: w.silentConcealedSamples ?? null, concealmentEvents: w.concealmentEvents ?? null,
    },
  };
}

// Extract relay link/direction delta counters for a phase from two snapshots.
export function linkDelta(delta, linkId, direction) {
  return delta?.links?.[linkId]?.[direction] || null;
}

export function totalDelta(delta, keys = ['received', 'forwarded', 'dropped', 'delayed', 'reordered', 'bypassStun', 'bypassDtls', 'bypassRtcp']) {
  const out = {};
  for (const k of keys) out[k] = (delta?.aggregate?.uplink?.[k] || 0) + (delta?.aggregate?.downlink?.[k] || 0);
  return out;
}

export function compactLinkDeltas(delta, { onlyLinks = null } = {}) {
  const out = {};
  for (const [linkId, dirs] of Object.entries(delta?.links || {})) {
    if (onlyLinks && !onlyLinks.includes(linkId)) continue;
    out[linkId] = {};
    for (const dir of ['uplink', 'downlink']) {
      const c = dirs[dir] || {};
      out[linkId][dir] = {
        received: c.received || 0, forwarded: c.forwarded || 0, dropped: c.dropped || 0, delayed: c.delayed || 0, reordered: c.reordered || 0,
        bypassStun: c.bypassStun || 0, bypassDtls: c.bypassDtls || 0, bypassRtcp: c.bypassRtcp || 0,
      };
    }
  }
  return out;
}

export function compactPhase(delta) {
  return { aggregate: totalDelta(delta), links: compactLinkDeltas(delta) };
}

const r2 = v => (typeof v === 'number' && Number.isFinite(v) ? Math.round(v * 100) / 100 : v);
export const avgOf = nums => (nums.length ? nums.reduce((a, b) => a + b, 0) / nums.length : null);

// Per-peer RTP summary attributed via the real ssrc map (round rows use aliases).
export function peerRtpSummary(round, clientId, peerName) {
  const row = attributedInbound(round, clientId, peerName);
  if (!row) return null;
  const w = row.windowDelta || {};
  return {
    peerName, ssrc: row.ssrc,
    packetsReceived: row.packetsReceived, packetsLost: row.packetsLost,
    jitterMs: row.jitterMs, jitterBufferDelayAvgMs: row.jitterBufferDelayAvgMs,
    windowDelta: {
      packetsReceived: w.packetsReceived ?? null, packetsLost: w.packetsLost ?? null, bytesReceived: w.bytesReceived ?? null,
      jitterBufferDelayAvgMs: typeof w.jitterBufferDelayAvgMs === 'number' ? w.jitterBufferDelayAvgMs : null,
      concealedSamples: w.concealedSamples ?? 0, silentConcealedSamples: w.silentConcealedSamples ?? 0, concealmentEvents: w.concealmentEvents ?? 0,
    },
    cumulative: { concealedSamples: row.concealedSamples, silentConcealedSamples: row.silentConcealedSamples, concealmentEvents: row.concealmentEvents },
  };
}

export function aggregateRtpSummary(round, clientId) {
  const rows = inboundRows(round, clientId);
  const s = sumInbound(rows);
  const jb = s.windowDelta.jitterBufferDelayAvgMs;
  return {
    streams: rows.length,
    packetsReceived: s.packetsReceived, packetsLost: s.packetsLost,
    jitterMs: { perStream: s.jitterMs, avg: r2(avgOf(s.jitterMs)), max: r2(s.jitterMs.length ? Math.max(...s.jitterMs) : null) },
    jbWindowAvgMs: { perStream: jb, avg: r2(avgOf(jb)), max: r2(jb.length ? Math.max(...jb) : null) },
    currentJbAvgMs: r2(avgOf(s.jitterBufferDelayAvgMs)),
    windowDelta: {
      packetsReceived: s.windowDelta.packetsReceived, packetsLost: s.windowDelta.packetsLost, bytesReceived: s.windowDelta.bytesReceived,
      concealedSamples: s.windowDelta.concealedSamples, silentConcealedSamples: s.windowDelta.silentConcealedSamples, concealmentEvents: s.windowDelta.concealmentEvents,
    },
    cumulative: { concealedSamples: s.concealedSamples, silentConcealedSamples: s.silentConcealedSamples, concealmentEvents: s.concealmentEvents },
  };
}

// Did an RTP row change between rounds? (loss/concealment or jitter/JB)
export function rtpChange(before, after) {
  if (!before || !after) return { ok: false, missing: true };
  const lostCumulativeDelta = after.packetsLost - before.packetsLost;
  const lostWindowDelta = after.windowDelta?.packetsLost ?? 0;
  const concealedWindowDelta = (after.windowDelta?.concealedSamples ?? 0) + (after.windowDelta?.silentConcealedSamples ?? 0);
  const eventsWindowDelta = after.windowDelta?.concealmentEvents ?? 0;
  const jitterDelta = r2(after.jitterMs - before.jitterMs);
  const jbDelta = after.windowDelta?.jitterBufferDelayAvgMs != null && before.windowDelta?.jitterBufferDelayAvgMs != null
    ? r2(after.windowDelta.jitterBufferDelayAvgMs - before.windowDelta.jitterBufferDelayAvgMs) : null;
  const lossObserved = lostCumulativeDelta > 0 || lostWindowDelta > 0 || concealedWindowDelta > 0 || eventsWindowDelta > 0;
  const jitterObserved = jitterDelta >= 8 || (jbDelta != null && jbDelta >= 15);
  return { ok: true, lossObserved, jitterObserved, lostCumulativeDelta, lostWindowDelta, concealedWindowDelta, eventsWindowDelta, jitterDelta, jbDelta };
}

export function lostDeltaOf(summary) {
  return {
    lostWindow: summary?.windowDelta?.packetsLost ?? 0,
    concealedWindow: (summary?.windowDelta?.concealedSamples ?? 0) + (summary?.windowDelta?.silentConcealedSamples ?? 0),
    silentConcealedWindow: summary?.windowDelta?.silentConcealedSamples ?? 0,
    eventsWindow: summary?.windowDelta?.concealmentEvents ?? 0,
  };
}

// Master-continuity assessment for the speech-gap stimulus: talker mute gaps
// (and per-client WAV start phase) legitimately produce silent 150 ms windows,
// so continuity means audible meanRms, peak<1.0, at least half the windows
// audible, and a recovery round within the control round's envelope.
export function masterContinuity(signal, controlSignal = null) {
  const windows = signal?.windows ?? 0;
  const silent = signal?.silentWindows ?? 0;
  const nonSilent = windows - silent;
  const controlNonSilent = controlSignal ? (controlSignal.windows ?? 0) - (controlSignal.silentWindows ?? 0) : null;
  const ratio = controlSignal?.meanRms > 0 && typeof signal?.meanRms === 'number' ? r2(signal.meanRms / controlSignal.meanRms) : null;
  const ok = windows >= 20 && nonSilent >= 10 && (signal?.meanRms ?? 0) > 0.02 && (signal?.peak ?? 0) > 0 && (signal?.peak ?? 1) < 1.0
    && (ratio == null || ratio >= 0.65) && (controlNonSilent == null || nonSilent >= Math.max(10, controlNonSilent - 3));
  return { ok, windows, silentWindows: silent, nonSilent, controlNonSilent, meanRms: signal?.meanRms ?? null, controlMeanRms: controlSignal?.meanRms ?? null, meanRmsRatioToControl: ratio, peak: signal?.peak ?? null };
}

// ---- real peer -> inbound SSRC attribution (round RTP rows use privacy aliases) ----
// Round data intentionally carries aliased peer names (成员N); to assert "all
// viewers' inbound from QA-T1" we map fixture peers to their real inbound SSRC
// via the page's own peers map + real getStats(trackIdentifier -> ssrc). Only
// fixture names + SSRC numbers are returned (no raw track ids/peer ids).
export async function pagePeerSsrcMap() {
  const out = {};
  const trackToName = {};
  for (const p of peers.values()) {
    if (p === self || !p.tracks || !p.tracks.mic) continue;
    out[p.name] = { ssrc: null, pc: null };
    if (p.tracks.mic.id) trackToName[p.tracks.mic.id] = p.name;
  }
  for (const [pcName, pc] of [['up', up], ['down', down]]) {
    if (!pc) continue;
    let stats = null;
    try { stats = await pc.getStats(); } catch { continue; }
    stats.forEach(r => {
      if (r.type !== 'inbound-rtp' || r.kind !== 'audio') return;
      const name = trackToName[r.trackIdentifier];
      if (name && out[name]) { out[name].ssrc = r.ssrc ?? null; out[name].pc = pcName; }
    });
  }
  return out;
}

// measureRound wrapper: measure/export as usual, then attach the real peer ->
// SSRC attribution map to round.extra.rtpAttribution (mutable extra object is
// the same object stored by recordRound).
export async function measureRelayRound(env, opts) {
  const presentRefs = opts.present !== undefined ? opts.present : env.clientIds;
  const round = await env.measureRound(opts);
  const attribution = {};
  for (const ref of presentRefs) {
    const c = env.client(ref);
    try { attribution[c.id] = await env.eval(c, pagePeerSsrcMap); } catch (e) { attribution[c.id] = { error: String(e?.message || e) }; }
  }
  round.extra.rtpAttribution = attribution;
  return round;
}

// Advance the in-app diagnostics sampling window AFTER the impairment has been
// cleared and queued relay packets flushed, so the recovery round's
// windowDelta starts from a clean post-impairment sample (the R02 export sample
// was taken while the impairment was still active). Real diagnosticsFull() call;
// no export, no fake stats.
export async function resetDiagnosticsWindow(env, clients = env.clientIds) {
  const perClient = {};
  for (const ref of clients) {
    const c = env.client(ref);
    const s = await env.eval(c, async () => {
      const b = await window.soundIsleAudioDebug.diagnosticsFull();
      return {
        sequence: b.sampling?.sequence ?? null, capturedAt: b.sampling?.capturedAt ?? null,
        inbound: (b.rtp?.inbound || []).map(r => ({
          ssrc: r.ssrc ?? null, packetsReceived: r.packetsReceived, packetsLost: r.packetsLost,
          concealedSamples: r.concealedSamples, silentConcealedSamples: r.silentConcealedSamples, concealmentEvents: r.concealmentEvents,
        })),
      };
    });
    perClient[c.id] = s;
  }
  return { sampledAt: new Date().toISOString(), perClient };
}

// After the clean post-clear diagnostics sample, no stream may accumulate new
// loss or concealment during the recovery window (cumulative values at R03 must
// equal the post-clear sample; packetsReceived must keep growing).
export function postClearCumulativeCheck(round, postClearSample, presentIds, { maxResidualConcealedSamples = 0, maxResidualEvents = 0 } = {}) {
  const issues = [];
  const perClient = {};
  for (const id of presentIds) {
    const rows = inboundRows(round, id);
    const reset = postClearSample?.perClient?.[id]?.inbound || [];
    const clientIssues = [];
    const deltas = [];
    for (const row of rows) {
      const r = reset.find(x => x.ssrc != null && String(x.ssrc) === String(row.ssrc));
      if (!r) { clientIssues.push(`ssrc ${row.ssrc}: missing in post-clear sample`); continue; }
      if (!(row.packetsReceived > r.packetsReceived)) clientIssues.push(`ssrc ${row.ssrc}: packetsReceived did not grow after clear`);
      const d = {
        ssrc: row.ssrc,
        packetsLost: row.packetsLost - r.packetsLost,
        concealedSamples: row.concealedSamples - r.concealedSamples,
        silentConcealedSamples: row.silentConcealedSamples - r.silentConcealedSamples,
        concealmentEvents: row.concealmentEvents - r.concealmentEvents,
      };
      deltas.push(d);
      if (d.packetsLost !== 0) clientIssues.push(`ssrc ${row.ssrc}: packetsLost increased by ${d.packetsLost} after clear`);
      if (d.concealedSamples + d.silentConcealedSamples > maxResidualConcealedSamples) clientIssues.push(`ssrc ${row.ssrc}: residual concealed samples ${d.concealedSamples + d.silentConcealedSamples} > ${maxResidualConcealedSamples} after clear`);
      if (d.concealmentEvents > maxResidualEvents) clientIssues.push(`ssrc ${row.ssrc}: residual concealmentEvents ${d.concealmentEvents} > ${maxResidualEvents} after clear`);
      if (d.concealedSamples < 0 || d.silentConcealedSamples < 0 || d.concealmentEvents < 0) clientIssues.push(`ssrc ${row.ssrc}: cumulative concealment regressed after clear`);
    }
    if (clientIssues.length) issues.push(...clientIssues.map(x => `${id}: ${x}`));
    perClient[id] = { streams: rows.length, deltasAfterClear: deltas, issues: clientIssues };
  }
  return { ok: issues.length === 0, issues, perClient, tolerance: { maxResidualConcealedSamples, maxResidualEvents } };
}

export function attributedInbound(round, clientRef, peerName) {
  const id = envClientId(round, clientRef);
  const map = round?.extra?.rtpAttribution?.[id] || {};
  const info = map[peerName];
  const rows = inboundRows(round, id);
  if (info && info.ssrc != null) {
    const row = rows.find(r => r.ssrc != null && String(r.ssrc) === String(info.ssrc));
    if (row) return row;
  }
  // Fallback: raw fixture name in the row (only if the round was not aliased).
  return rows.find(r => r.peerName === peerName) || null;
}

function envClientId(round, ref) {
  if (ref && typeof ref === 'object' && ref.id) return ref.id;
  const s = String(ref);
  const c = (round.clients || []).find(x => x.id === s || x.name === s);
  return c ? c.id : s;
}

export function attributionIssues(round, presentIds) {
  const issues = [];
  for (const id of presentIds) {
    const map = round?.extra?.rtpAttribution?.[id];
    if (!map || map.error) { issues.push(`${id}: attribution missing${map?.error ? ` (${map.error})` : ''}`); continue; }
    const expectedPeers = presentIds.filter(x => x !== id);
    const rows = inboundRows(round, id);
    for (const pid of expectedPeers) {
      const pname = round.clients.find(c => c.id === pid)?.name || pid;
      if (!map[pname] || map[pname].ssrc == null) issues.push(`${id}: no ssrc for ${pname}`);
      else if (!rows.some(r => r.ssrc != null && String(r.ssrc) === String(map[pname].ssrc))) issues.push(`${id}: ssrc for ${pname} not in inbound rows`);
    }
  }
  return issues;
}

// ---- reusable round integrity checks (relay/impairment scenarios) ----
// These mirror the Phase 2 structural/context/RTP/signal invariants that MUST
// still hold while packets are impaired, but deliberately do NOT assert
// packetsLost=0, zero concealment, or exact talker speaking counts (those are
// expected to move under impairment / speech-gap stimulus). Impairment-specific
// assertions (WEB-IMP-002..) live in the scenarios.
const REQUIRED_INBOUND_FIELDS = [
  'peerName', 'peerId', 'trackKind', 'ssrc', 'packetsReceived', 'packetsLost', 'bytesReceived',
  'jitterMs', 'jitterBufferDelayCumulativeSeconds', 'jitterBufferDelayAvgMs', 'jitterBufferEmittedCount',
  'concealedSamples', 'silentConcealedSamples', 'concealmentEvents', 'jitterBufferTargetDelay',
  'jitterBufferMinimumDelay', 'insertedSamplesForDeceleration', 'removedSamplesForAcceleration',
  'totalProcessingDelay', 'totalSamplesDuration', 'totalSamplesReceived', 'audioLevel',
  'fecPacketsReceived', 'fecPacketsDiscarded', 'windowDelta',
];

export async function checkRelayRoundIntegrity(env, { round, present, prevRound = null, phase = round.phase, allowLossRegression = false } = {}) {
  const presentIds = (present || env.clientIds).map(r => env.client(r).id);
  const talkerNames = env.talkerNames;
  const entries = presentIds.map(id => roundClient(round, id)).filter(Boolean);
  const ev = [`rounds/${round.roundId}`];
  const th = { gainTolerance: 0.15, masterWindows: 20, masterWindowMs: 150, masterQuietRms: 0.01, masterMeanRmsMin: 0.02, masterPeakMax: 1.0, talkerRouteRmsMin: 0.02, quietRouteRmsMax: 0.02, jitterMsMax: 1000, jitterBufferDelayAvgMsMax: 5000 };
  const out = { passed: 0, failed: 0 };

  // ---- WEB-IMP-010: graph / sources / sharing / 200% gain / counters unchanged ----
  {
    let ok = true; const actual = {}; const expected = {};
    for (const c of entries) {
      const g = c.graph || {};
      const tracks = g.remoteTracks || [];
      const expNames = presentIds.filter(id => id !== c.id).map(id => env.specs.find(s => s.id === id).name).sort();
      const issues = [];
      if (g.activeRoutes !== 4) issues.push(`activeRoutes=${g.activeRoutes}`);
      if ((g.routeIds || []).length !== 4 || new Set(g.routeIds || []).size !== 4) issues.push('routeIds!=4 unique');
      if (JSON.stringify(tracks.map(t => t.peerName).sort()) !== JSON.stringify(expNames)) issues.push('remoteTrack names mismatch');
      for (const t of tracks) {
        if (!(t.sources === 1 && t.routeSources === 1 && t.meterSources === 0 && t.liveSources === 1 && t.routeAnalyserReused === true && t.sourceKind === 'MediaStreamAudioSourceNode')) issues.push(`${t.peerName}: source invariant`);
        if (!(t.level === 2 && t.targetGain === 2 && Math.abs((t.gainNodeValue ?? 0) - 2) < th.gainTolerance && t.reason === 'ok' && t.anchorPaused === false && t.anchorMuted === true && (t.playFailures || 0) === 0)) issues.push(`${t.peerName}: gain/anchor invariant`);
      }
      if (g.routeSources !== 4 || g.inputCaptureSources !== 1 || g.speechMeterSources !== 0 || g.otherSources !== 0) issues.push('source counts');
      if (g.mediaElementSources !== 0 || g.mediaDestinationsForRemote !== 0) issues.push('media element/destination');
      if (g.domAnchors !== 4 || g.activeAudioElements !== 4) issues.push(`domAnchors=${g.domAnchors}`);
      if (!(g.liveTracks && g.liveTracks.mic === true && g.liveTracks.screen === false && g.liveTracks.sound === false)) issues.push('liveTracks');
      if (g.screenNodes !== 0 || g.sharedSoundNodes !== 0) issues.push('sharing nodes');
      if (JSON.stringify(g.dormantSendTransceivers) !== JSON.stringify({ mic: false, screen: true, sound: true })) issues.push('dormant senders');
      const cnt = g.counters || {};
      if (!(cnt.routesCreated === 4 && cnt.routesReplaced === 0 && cnt.routesReleased === 0 && cnt.sourcesCreated === 4 && cnt.sourcesReleased === 0 && cnt.elementsCreated === 4 && cnt.elementsReleased === 0 && cnt.outputCreateCount === 1 && cnt.outputCloseCount === 0)) issues.push('route/source/element counters changed (rebuild/leak)');
      if (issues.length) ok = false;
      expected[c.name] = { routes: 4, sourcesPerTrack: 1, meterSources: 0, gain: 2, sharing: 'none', countersUnchanged: { routesCreated: 4, released: 0, replaced: 0, outputCreate: 1, outputClose: 0 } };
      actual[c.name] = { activeRoutes: g.activeRoutes, routeIds: (g.routeIds || []).length, remoteTracks: tracks.map(t => ({ peer: t.peerName, sources: t.sources, meterSources: t.meterSources, gain: t.gainNodeValue, reason: t.reason })), domAnchors: g.domAnchors, counters: { routes: `${cnt.routesCreated}/${cnt.routesReleased}/${cnt.routesReplaced}`, sources: `${cnt.sourcesCreated}/${cnt.sourcesReleased}`, elements: `${cnt.elementsCreated}/${cnt.elementsReleased}`, output: `${cnt.outputCreateCount}/${cnt.outputCloseCount}` }, issues };
    }
    await env.check({ id: 'WEB-IMP-010', category: 'graph', roundId: round.roundId, name: `${phase}: 损伤/恢复期间图与路由结构不变：每客户端 4 路由、每远端轨恰 1 Source/复用 Analyser、无共享/meter/MediaElementSource、4 DOM 锚点、200% 增益、路由计数不重建（routesCreated=4/released=0/replaced=0/outputCreate=1/close=0）`, ok, expected, actual, evidence: ev, severity: 'blocker', required: true });
    out[ok ? 'passed' : 'failed']++;
  }

  // ---- WEB-IMP-011: contexts / playback / connection state ----
  {
    let ok = true; const actual = {}; const expected = {};
    for (const c of entries) {
      const pb = c.playback || {}, tr = pb.elementTransitions || {}, ee = pb.elementEvents || {}, anchors = pb.anchors || {};
      const sess = c.extra?.session || {};
      const checks = {
        inputRunning: pb.inputContextState === 'running', outputRunning: pb.outputState === 'running', outputCtxRunning: pb.outputContextState === 'running',
        eventsOk: ee.playing === 4 && ee.pause === 0 && ee.ended === 0 && ee.error === 0,
        transitionsZero: tr.pause === 0 && tr.resume === 0 && tr.currentlyPaused === 0 && (tr.activeRoutePauseCount ?? 0) === 0,
        noPlayFailures: (pb.playFailures || 0) === 0, noSinkError: pb.sinkError == null, noUnlock: pb.unlockRequired === false,
        deviceChangesZero: (pb.deviceChanges || 0) === 0,
        anchorsOk: anchors.total === 4 && anchors.paused === 0 && anchors.playing === 4 && anchors.muted === 4,
        rtpErrorNull: (c.rtp?.error ?? null) === null,
        connected: sess.upState === 'connected' && sess.downState === 'connected',
        roomPeers: sess.inRoom === true && sess.peerCount === 5 && sess.selfMicLive === true && sess.selfProcessor === true,
      };
      const cOk = Object.values(checks).every(Boolean);
      if (!cOk) ok = false;
      expected[c.name] = { inputContextState: 'running', outputState: 'running', transitions: { pause: 0, resume: 0 }, playFailures: 0, anchors: 4, upDown: 'connected' };
      actual[c.name] = { inputContextState: pb.inputContextState, outputState: pb.outputState, outputContextState: pb.outputContextState, elementEvents: ee, elementTransitions: tr, playFailures: pb.playFailures, sinkError: pb.sinkError, anchors, session: { upState: sess.upState, downState: sess.downState, peerCount: sess.peerCount, inRoom: sess.inRoom, selfMicLive: sess.selfMicLive, selfProcessor: sess.selfProcessor }, checks };
    }
    await env.check({ id: 'WEB-IMP-011', category: 'playback', roundId: round.roundId, name: `${phase}: 音频上下文/播放/连接在损伤期间不受损：输入输出 running、元素全部 playing、pause/resume/currentPaused=0、无 playFailure/sinkError/deviceChange/unlock；up/down 均 connected、5 人在房、麦克风采集/处理在线`, ok, expected, actual, evidence: ev, severity: 'blocker', required: true });
    out[ok ? 'passed' : 'failed']++;
  }

  // ---- WEB-IMP-012: RTP fields/types, cumulative monotonic, window deltas, outbound ----
  {
    let ok = true; const actual = {}; const expected = {};
    const attrIssues = attributionIssues(round, presentIds);
    if (attrIssues.length) ok = false;
    for (const c of entries) {
      const rows = c.rtp?.inbound || [];
      const outs = c.rtp?.outbound || [];
      const prev = prevRound ? roundClient(prevRound, c.id) : null;
      const issues = [];
      if ((c.rtp?.error ?? null) !== null) issues.push('rtp.error!=null');
      if (!c.rtp?.sdp || typeof c.rtp.sdp.audioLevelOffered !== 'boolean' || typeof c.rtp.sdp.audioLevelNegotiated !== 'boolean') issues.push('rtp.sdp missing');
      if (rows.length !== 4) issues.push(`inbound.length=${rows.length}!=4`);
      const map = round.extra?.rtpAttribution?.[c.id] || {};
      const mappedSsrs = new Set();
      for (const p of presentIds) {
        if (p === c.id) continue;
        const pname = env.specs.find(s => s.id === p).name;
        const info = map[pname];
        if (info && info.ssrc != null) mappedSsrs.add(String(info.ssrc));
        else issues.push(`attribution missing for ${pname}`);
      }
      for (const row of rows) {
        for (const k of REQUIRED_INBOUND_FIELDS) if (!(k in row)) issues.push(`missing ${k}`);
        if (!/^成员\d+$/.test(String(row.peerName || '')) || !/^成员\d+$/.test(String(row.peerId || ''))) issues.push('peer alias');
        if (row.trackKind !== 'mic') issues.push('trackKind!=mic');
        if (row.ssrc == null || !mappedSsrs.has(String(row.ssrc))) issues.push(`ssrc ${row.ssrc} not attributed to a fixture peer`);
        if (!(Number.isInteger(row.packetsReceived) && row.packetsReceived > 0)) issues.push('packetsReceived');
        if (!(Number.isInteger(row.packetsLost) && row.packetsLost >= 0)) issues.push(`packetsLost=${row.packetsLost}`);
        if (!(Number.isInteger(row.bytesReceived) && row.bytesReceived > 0)) issues.push('bytesReceived');
        if (!(typeof row.jitterMs === 'number' && row.jitterMs >= 0 && row.jitterMs <= th.jitterMsMax)) issues.push(`jitterMs=${row.jitterMs}`);
        if (!(row.jitterBufferDelayAvgMs === null || (typeof row.jitterBufferDelayAvgMs === 'number' && row.jitterBufferDelayAvgMs > 0 && row.jitterBufferDelayAvgMs <= th.jitterBufferDelayAvgMsMax))) issues.push(`jitterBufferDelayAvgMs=${row.jitterBufferDelayAvgMs}`);
        if (!(typeof row.jitterBufferDelayCumulativeSeconds === 'number' && row.jitterBufferDelayCumulativeSeconds > 0)) issues.push('jitterBufferDelay cumulative');
        const wd = row.windowDelta;
        if (!wd) issues.push('windowDelta null');
        else {
          for (const k of ['packetsReceived', 'bytesReceived', 'concealedSamples', 'silentConcealedSamples', 'concealmentEvents']) {
            if (!(typeof wd[k] === 'number' && Number.isFinite(wd[k]) && wd[k] >= 0)) issues.push(`windowDelta.${k}`);
          }
          // packetsLost is an RFC3550 estimate: under reordering/late packets
          // Chrome may reclassify previously-lost packets as received, so the
          // window delta can be slightly negative. Only delay/jitter/reorder
          // scenarios opt into that; loss scenarios still require >= 0.
          if (!(typeof wd.packetsLost === 'number' && Number.isFinite(wd.packetsLost) && (allowLossRegression ? wd.packetsLost >= -5 : wd.packetsLost >= 0))) issues.push('windowDelta.packetsLost');
          if (!(wd.jitterBufferDelayAvgMs === null || (typeof wd.jitterBufferDelayAvgMs === 'number' && wd.jitterBufferDelayAvgMs > 0))) issues.push('windowDelta.jitterBufferDelayAvgMs');
          if (!(wd.packetsReceived > 0) || !(wd.bytesReceived > 0)) issues.push('windowDelta growth<=0');
        }
        if (prev) {
          const prevRow = (prev.rtp?.inbound || []).find(p => (row.ssrc != null && p.ssrc != null) ? String(p.ssrc) === String(row.ssrc) : (p.peerName === row.peerName && p.trackKind === row.trackKind));
          if (!prevRow) issues.push('stream not in previous round');
          else {
            if (!(row.packetsReceived > prevRow.packetsReceived)) issues.push('packetsReceived not increasing');
            if (!(row.bytesReceived > prevRow.bytesReceived)) issues.push('bytesReceived not increasing');
            for (const k of ['packetsLost', 'concealedSamples', 'silentConcealedSamples', 'concealmentEvents', 'jitterBufferEmittedCount']) {
              if (allowLossRegression && k === 'packetsLost') continue;
              if (typeof prevRow[k] === 'number' && row[k] < prevRow[k]) issues.push(`${k} regressed`);
            }
          }
        }
      }
      const mic = outs.filter(o => o.senderKind === 'mic');
      if (!mic.length) issues.push('outbound mic row missing');
      else {
        const m = mic[0];
        if (!(Number.isInteger(m.packetsSent) && m.packetsSent > 0)) issues.push('mic packetsSent');
        if (!(Number.isInteger(m.bytesSent) && m.bytesSent > 0)) issues.push('mic bytesSent');
        if (m.targetBitrate !== 32000) issues.push(`mic targetBitrate=${m.targetBitrate}`);
        if (!m.windowDelta || !(m.windowDelta.packetsSent > 0)) issues.push('mic windowDelta packetsSent<=0');
        const prevM = prev ? (prev.rtp?.outbound || []).find(o => o.senderKind === 'mic') : null;
        if (prevM && !(m.packetsSent > prevM.packetsSent)) issues.push('mic packetsSent not increasing');
      }
      for (const o of outs) {
        if (o.senderKind !== 'mic' && o.senderKind != null && (o.packetsSent || 0) !== 0) issues.push(`dormant sender ${o.senderKind} sent ${o.packetsSent}`);
        if (!o.windowDelta) issues.push(`outbound ${o.senderKind} windowDelta null`);
      }
      const cOk = issues.length === 0;
      if (!cOk) ok = false;
      expected[c.name] = { inboundStreams: 4, requiredFields: true, cumulativeMonotonic: allowLossRegression ? 'packetsLost may regress under reordering; concealed/silent/events monotonic' : true, windowDelta: `non-null; packetsReceived/bytesReceived>0; packetsLost ${allowLossRegression ? '>= -5 (late packets reclassified)' : '>= 0'}; jitter/JB sanity caps; outbound mic 32kbps`, attribution: '4 fixture peers -> real SSRCs' };
      actual[c.name] = {
        inbound: rows.map(r => ({ ssrc: r.ssrc, peer: r.peerName, packetsReceived: r.packetsReceived, packetsLost: r.packetsLost, jitterMs: r.jitterMs, jitterBufferDelayAvgMs: r.jitterBufferDelayAvgMs, concealedSamples: r.concealedSamples, silentConcealedSamples: r.silentConcealedSamples, concealmentEvents: r.concealmentEvents, windowDelta: r.windowDelta })),
        outbound: outs.map(o => ({ sender: o.senderKind, packetsSent: o.packetsSent, bytesSent: o.bytesSent, targetBitrate: o.targetBitrate, retransmitted: o.retransmittedPacketsSent, nack: o.nackCount, delta: o.windowDelta })),
        attribution: map, issues,
      };
    }
    await env.check({ id: 'WEB-IMP-012', category: 'rtp', roundId: round.roundId, name: `${phase}: RTP 字段/类型/真实 SSRC 归属/累计单调/窗口增量/出站对账保持有效（不要求 packetsLost=0 或零隐藏；不伪造 getStats）；每客户端 4 条入站流按真实 getStats trackIdentifier→ssrc 归属到 fixture 成员；${allowLossRegression ? '乱序场景允许 packetsLost 估计回退（窗口增量 >= -5），concealed/silent/events 仍单调' : '丢失场景要求 packetsLost 非负/不回退'}`, ok: ok && attrIssues.length === 0, expected, actual: { perClient: actual, attributionIssues: attrIssues, allowLossRegression }, evidence: ev, severity: 'blocker', required: true });
    out[ok ? 'passed' : 'failed']++;
  }

  // ---- WEB-IMP-013: master output continuity + route signals recorded ----
  {
    let ok = true; const actual = {}; const expected = {};
    for (const c of entries) {
      const s = c.signal || {};
      const issues = [];
      if (s.masterError) issues.push(`masterError=${s.masterError}`);
      if (s.windowMs !== th.masterWindowMs) issues.push(`windowMs=${s.windowMs}`);
      if (!((s.windows || 0) >= th.masterWindows && (s.rmsList || []).length === s.windows)) issues.push(`windows=${s.windows}`);
      const nonSilent = (s.windows || 0) - (s.silentWindows || 0);
      // Speech-gap stimulus: talker gaps / WAV start phase legitimately produce
      // silent 150 ms windows; continuity requires >= half the windows audible.
      if (!(nonSilent >= 10)) issues.push(`audible windows ${nonSilent}/${s.windows} < 10`);
      if (!(typeof s.meanRms === 'number' && s.meanRms > th.masterMeanRmsMin)) issues.push(`meanRms=${s.meanRms}`);
      if (!(typeof s.peak === 'number' && s.peak > 0 && s.peak < th.masterPeakMax)) issues.push(`peak=${s.peak}`);
      if (!s.tap || s.tap.finalSource == null) issues.push('master tap missing');
      const sigs = s.routeSignals || [];
      if (sigs.length !== 4) issues.push(`routeSignals.length=${sigs.length}`);
      for (const sig of sigs) {
        if (!/^成员\d+$/.test(String(sig.peerName || ''))) issues.push('routeSignal alias');
        if (sig.kind !== 'mic') issues.push('routeSignal kind');
        // Under impairment a route's short sampling snapshot can be exactly 0
        // (rms=0 -> rmsDb=null per app semantics); allow null rmsDb only then.
        if (!(typeof sig.rms === 'number' && typeof sig.peak === 'number' && (typeof sig.rmsDb === 'number' || (sig.rms === 0 && sig.rmsDb === null)))) issues.push('routeSignal numbers');
      }
      const measures = s.routeMeasures || [];
      const expNames = presentIds.filter(id => id !== c.id).map(id => env.specs.find(x => x.id === id).name).sort();
      if (JSON.stringify(measures.map(m => m.name).sort()) !== JSON.stringify(expNames)) issues.push('routeMeasures names mismatch');
      let talkerAudible = 0, quietHigh = 0;
      for (const m of measures) {
        if (!m.ok) { issues.push(`routeMeasure ${m.name} failed`); continue; }
        if (Math.abs((m.gainValue ?? 0) - 2) >= th.gainTolerance) issues.push(`routeMeasure ${m.name} gain`);
        if (m.contextState !== 'running') issues.push(`routeMeasure ${m.name} ctx`);
        if (talkerNames.includes(m.name) && m.rms > th.talkerRouteRmsMin) talkerAudible++;
        if (!talkerNames.includes(m.name) && m.rms >= th.quietRouteRmsMax) quietHigh++;
      }
      // Speech-gap stimulus: an 800 ms tap always overlaps a talker burst; require
      // at least one talker route audible and quiet open mics near-silent.
      if (talkerAudible < 1) issues.push('no talker route measure > 0.02');
      if (quietHigh > 0) issues.push(`${quietHigh} quiet route measure(s) >= 0.02`);
      if (issues.length) ok = false;
      expected[c.name] = { masterWindows: 20, audibleWindowsMin: 10, silentWindows: 'recorded (talker gaps expected; not hard-zero)', meanRms: '>0.02', peak: '<1.0', routeSignals: 4, talkerAudibleMin: 1, quietRouteMax: '<0.02 (speech-gap stimulus; speaking-count not asserted)' };
      actual[c.name] = { windows: s.windows, silentWindows: s.silentWindows, nonSilentWindows: nonSilent, meanRms: s.meanRms, minRms: s.minRms, maxRms: s.maxRms, peak: s.peak, routeSignals: sigs.map(x => ({ peer: x.peerName, speaking: x.speaking, rms: x.rms })), routeMeasures: measures.map(m => ({ name: m.name, ok: m.ok, rms: m.rms, gain: m.gainValue, error: m.error || null })), talkerAudible, quietHigh, issues };
    }
    await env.check({ id: 'WEB-IMP-013', category: 'gain', roundId: round.roundId, name: `${phase}: master 输出连续性（语音间隙刺激）：20×150ms 中至少 10 个可听窗口、meanRms>0.02、peak<1.0（静默窗口如实记录，不因 talker 间隙/相位差硬判失败；QA 只读 Analyser，不改图）；routeSignals 4 条别名化；routeMeasures 全 ok/gain≈2/ctx running，至少 1 位说话者路由 RMS>0.02、安静开麦<0.02；不强制 speaking 计数`, ok, expected, actual, evidence: ev, severity: 'blocker', required: true });
    out[ok ? 'passed' : 'failed']++;
  }

  return out;
}

export default {
  pageCandidatePairProbe, collectRelayPathEvidence, checkRelayPath,
  roundClient, inboundRows, inboundForPeer, outboundRows, sumInbound, singleInboundSummary,
  linkDelta, totalDelta, compactLinkDeltas, compactPhase,
  pagePeerSsrcMap, measureRelayRound, attributedInbound, attributionIssues, checkRelayRoundIntegrity,
  resetDiagnosticsWindow,
  peerRtpSummary, aggregateRtpSummary, rtpChange, lostDeltaOf, avgOf,
  masterContinuity, postClearCumulativeCheck,
};
