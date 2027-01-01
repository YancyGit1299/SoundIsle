// WEB-E2E-08 — controlled UDP delay + jitter + reorder (full chain) through the
// test-only signaling-candidate rewrite + loopback relay.
//
// Topology: 5 isolated headless Chrome + local --club SFU (loopback) + 10
// test-only UDP hairpin relays (one per client x up/down PeerConnection).
// R01 control: relay enabled, no impairment (real relay path + candidate pair
// proof). R02 impairment: fixed-seed delay+jitter+reorder on the full chain
// QA-T1 uplink (publisher -> SFU) and QA-Q3 downlink (SFU -> viewer) for 16 s
// (only RTP/SRTP; STUN/DTLS/RTCP bypass). R03 recovery: impairment cleared,
// 8 s wait, then criteria checked against R01/R02. R90 after-release.
//
// Stimulus: deterministic speech-like talker bursts with silent gaps
// (1800 ms speech / 700 ms near-silent gap, staggered offsets 0/1000 ms) so
// silentConcealedSamples can move while at least one talker remains audible.
import { checkReleaseRound } from '../lib/round-checks.mjs';
import { diffSnapshotCounters } from '../lib/udp-relay.mjs';
import {
  checkRelayPath, measureRelayRound, checkRelayRoundIntegrity, attributedInbound, inboundRows,
  sumInbound, linkDelta, compactLinkDeltas, totalDelta, compactPhase, resetDiagnosticsWindow, masterContinuity,
} from './lib/relay-checks.mjs';

const SEED = 20270101;
const IMPAIR_MS = 16000;
const RECOVERY_MS = 8000;
const TARGETS = [
  { clientId: 'T1', side: 'up', direction: 'uplink' },
  { clientId: 'Q3', side: 'down', direction: 'downlink' },
];
const TARGET_LINKS = ['T1:up', 'Q3:down'];
const PROFILE = { profile: 'delay-jitter-reorder', seed: SEED, baseDelayMs: 100, jitterMaxMs: 60, reorderPct: 1.5, reorderHoldMs: 40 };
const STIMULUS = { variant: 'speech-gaps', speechMs: 1800, silenceMs: 700, gapNoiseAmp: 0.0012, talkerOffsetsMs: [0, 1000], edgeFadeMs: 20 };
const THRESHOLDS = {
  control: 'R01: relay enabled, no impairment; every link forwards in its media direction; 0 dropped/delayed/reordered; RTP packetsLost=0 (cumulative and window delta)',
  impairmentChange: 'Q3 aggregate jitterMs average >= R01 + 8 ms and max >= R01 + 5 ms; Q3 windowDelta jitterBufferDelayAvgMs average >= R01 + 25 ms; every Q3 inbound stream shows jitterMs >= R01 + 8 ms or windowDelta JB avg >= R01 + 15 ms; each other viewer inbound from QA-T1 shows jitterMs >= R01 + 8 ms or JB avg >= R01 + 15 ms',
  unaffectedBaseline: 'non-target streams: cumulative packetsLost unchanged, windowDelta.packetsLost=0, jitterMs <= R01 + 12 ms, windowDelta JB avg <= R01 + 30 ms',
  recovery: 'Q3 aggregate jitterMs average returns to control (<= R01 + 5 ms and < R02) and window JB avg drops at least 8 ms vs R02 with zero window concealed/silentConcealed/events; all clients windowDelta.packetsLost <= 0 (no new loss; Chrome may report -1 when late/reordered packets are reclassified, allowed down to -5) and packetsReceived delta>0; master 20x150ms: >=10 audible windows, meanRms>0.02, peak<1.0, meanRms >= 0.65x R01, audible windows >= R01-3 (speech-gap stimulus: silent windows recorded, not hard-zero); relay recovery delta has 0 dropped/delayed/reordered and media forwarding continues',
};
const avg = nums => (nums.length ? nums.reduce((a, b) => a + b, 0) / nums.length : null);
const r2 = v => (typeof v === 'number' && Number.isFinite(v) ? Math.round(v * 100) / 100 : v);

function peerSummary(round, clientId, peerName) {
  const row = attributedInbound(round, clientId, peerName);
  if (!row) return null;
  const w = row.windowDelta || {};
  return {
    peerName, ssrc: row.ssrc,
    packetsReceived: row.packetsReceived, packetsLost: row.packetsLost,
    jitterMs: row.jitterMs,
    jitterBufferDelayAvgMs: row.jitterBufferDelayAvgMs,
    windowDelta: {
      packetsReceived: w.packetsReceived ?? null, packetsLost: w.packetsLost ?? null, bytesReceived: w.bytesReceived ?? null,
      jitterBufferDelayAvgMs: typeof w.jitterBufferDelayAvgMs === 'number' ? w.jitterBufferDelayAvgMs : null,
      concealedSamples: w.concealedSamples ?? 0, silentConcealedSamples: w.silentConcealedSamples ?? 0, concealmentEvents: w.concealmentEvents ?? 0,
    },
    cumulative: { concealedSamples: row.concealedSamples, silentConcealedSamples: row.silentConcealedSamples, concealmentEvents: row.concealmentEvents },
  };
}

function aggregateSummary(round, clientId) {
  const rows = inboundRows(round, clientId);
  const s = sumInbound(rows);
  const jb = s.windowDelta.jitterBufferDelayAvgMs;
  return {
    streams: rows.length,
    packetsReceived: s.packetsReceived, packetsLost: s.packetsLost,
    jitterMs: { perStream: s.jitterMs, avg: r2(avg(s.jitterMs)), max: r2(s.jitterMs.length ? Math.max(...s.jitterMs) : null) },
    jbWindowAvgMs: { perStream: jb, avg: r2(avg(jb)), max: r2(jb.length ? Math.max(...jb) : null) },
    currentJbAvgMs: r2(avg(s.jitterBufferDelayAvgMs)),
    windowDelta: {
      packetsReceived: s.windowDelta.packetsReceived, packetsLost: s.windowDelta.packetsLost, bytesReceived: s.windowDelta.bytesReceived,
      concealedSamples: s.windowDelta.concealedSamples, silentConcealedSamples: s.windowDelta.silentConcealedSamples, concealmentEvents: s.windowDelta.concealmentEvents,
    },
    cumulative: { concealedSamples: s.concealedSamples, silentConcealedSamples: s.silentConcealedSamples, concealmentEvents: s.concealmentEvents },
  };
}

function selfTransition(own, other) {
  // true if the peer's jitter or windowDelta JB average rose meaningfully vs control
  if (!own || !other) return { ok: false, detail: 'missing row' };
  const jitterUp = r2(own.jitterMs - other.jitterMs);
  const jbUp = own.windowDelta.jitterBufferDelayAvgMs != null && other.windowDelta.jitterBufferDelayAvgMs != null
    ? r2(own.windowDelta.jitterBufferDelayAvgMs - other.windowDelta.jitterBufferDelayAvgMs) : null;
  return { ok: jitterUp >= 8 || (jbUp != null && jbUp >= 15), jitterDelta: jitterUp, jbDelta: jbUp };
}

export default {
  id: 'WEB-E2E-08',
  title: '受控 UDP 延迟+抖动+乱序（全链路 T1 上行 + Q3 下行）：relay 候选改写路径控制轮 → 16s 固定种子损伤 → 解除恢复；真实 RTP 与 relay 计数证据',
  tier: 'commit',
  faultInjection: [
    { type: 'udp-relay-impairment', profile: 'delay-jitter-reorder', targets: TARGETS, seed: SEED, durationSeconds: IMPAIR_MS / 1000, phase: 'R02', note: 'test-only loopback relay; only RTP/SRTP impaired; STUN/DTLS/RTCP bypass' },
    { type: 'speech-gap-stimulus', variant: 'speech-gaps', note: 'talker bursts 1800 ms / gaps 700 ms, staggered offsets 0/1000 ms, gap noise 0.0012' },
  ],
  wavStimulus: STIMULUS,
  wavSeconds: 240,
  relay: { enabled: true, seed: SEED, criteria: { scenario: 'WEB-E2E-08', profile: PROFILE, targets: TARGETS, impairmentWindowMs: IMPAIR_MS, recoveryWaitMs: RECOVERY_MS } },
  expectedRounds: ['R01', 'R02', 'R03', 'R90'],
  criteria: {
    scenario: 'WEB-E2E-08',
    description: 'full-chain controlled UDP delay+jitter+reorder: relay-enabled control round, 16 s fixed-seed impairment on T1 uplink + Q3 downlink, 8 s recovery; real getStats + real relay counters; no fake stats, no production changes',
    plannedRoundIds: ['R01', 'R02', 'R03', 'R90'],
    rounds: { R01: 'control (relay on, no impairment)', R02: 'impairment (delay-jitter-reorder on T1:up uplink + Q3:down downlink)', R03: 'recovery (impairment cleared + 8 s wait)', R90: 'after-release (all clients left, GC audit, real export)' },
    relaySeed: SEED,
    impairmentProfiles: {
      'delay-jitter-reorder': { baseDelayMs: 100, jitterMaxMs: 60, reorderPct: 1.5, reorderHoldMs: 40, lossPct: 0, appliedTo: 'T1:up/uplink and Q3:down/downlink only; RTP/SRTP only; STUN/DTLS/RTCP bypass' },
    },
    stimulus: STIMULUS,
    thresholds: THRESHOLDS,
    thresholdProvenance: {
      baseline: 'Phase 2 baseline evidence (tests/browser/results/phase2/WEB-E2E-01.json): jitterMs 0–10 ms, windowDelta jitterBufferDelayAvgMs ~20–45 ms, packetsLost 0.',
      impairmentChange: 'Phase 3 calibration run on this loopback host (delay 100 ms + jitter 0–60 ms + 1.5% reorder hold 40 ms, 16 s): Q3 aggregate jitterMs avg 5→16 ms (+11), max 10→18 ms (+8), windowDelta JB avg 27.5→166.84 ms (+139), per-stream JB deltas +106–218 ms; viewer inbound-from-T1 jitter +12–16 ms / JB +105–115 ms. Thresholds are a lower bound for a real effect (avg +8 ms, max +5 ms, JB +25 ms), not a product expectation. Relay counters independently prove injection.',
      unaffectedBaseline: 'Non-target streams should not be touched by relay (counters zero) and must stay within the Phase 2 baseline envelope; tolerances +12 ms jitter / +30 ms JB avg allow normal RFC3550 estimation noise.',
      recovery: 'Three calibration runs after clear + clean diagnostics window + 8 s: Q3 jitter avg returned exactly to control every time (R02→R03: 15.25→5 vs control 5; 18.25→10 vs control 10; 15.5→7.5 vs control 7.5). windowDelta JB avg fell 167.22→144.36 (-22.86), 166.39→147.33 (-19.06), 158.90→146.55 (-12.35) ms: Chrome jitter-buffer target decays slowly and full return to the ~28–31 ms control was NOT reached in 8 s; this residual is recorded honestly. Window concealed/silentConcealed/events were 0 in R03; windowDelta.packetsLost was 0 or -1 (late/reordered packets reclassified; no new loss); master meanRms ratios 0.91–1.15× control with 14–20 audible windows. Criteria (lower bounds with margin): jitter avg <= R01+5 ms and < R02; JB avg <= R02-8 ms; Q3 window hidden/events=0; window packetsLost <=0 and >=-5 for all clients; packetsReceived>0; master 20×150 ms with >=10 audible windows, meanRms>0.02, peak<1.0, meanRms>=0.65× control, audible windows>=control-3. Silent windows are expected during talker mute gaps and per-client WAV phase offsets and are recorded, not hard-zero.',
      stimulus: 'speech-gap stimulus (1800 ms speech-like burst / 700 ms near-silent gap; T1 offset 0, T2 offset 1000 ms) keeps at least one talker audible while giving loss/reorder silent samples; master continuity thresholds are unchanged from Phase 2; talker speaking-count is not asserted because gaps are intentional.',
    },
    exportEveryRound: 'all 5 clients in R01, R02, R03 and R90 (20 real #audioDiagExport clicks/downloads)',
    sourceOfMetrics: 'Chrome real getStats via in-app schema 3 diagnostics (windowDelta) + test-only relay datagram counters; no monkeypatched getStats.',
    scopeNote: '本地回环 SFU + 5 个隔离 headless Chrome + 合成 WAV + 测试专用 relay；真实网络/真实听感未验证。',
  },
  unverified: [
    { id: 'real-network-impairment', area: '真实广域网/无线网络损伤', reason: '本场景仅在回环上用用户态 relay 注入固定种子 RTP 延迟/抖动/乱序；真实运营商/无线/跨地域网络与真实丢包分布未验证。' },
    { id: 'real-listening-impairment', area: '真实设备听感与主观可懂度', reason: '合成语音样刺激 + headless Chrome --mute-audio，不存在真实耳机/扬声器听感；自动化证明链路/指标/恢复，不代表真人听感。' },
    { id: 'udp-impairment-single-mux', area: '音视频同 PC 同时受损', reason: '本地 SFU 为单 UDP mux + SRTP；relay 按 RTP 包损伤，无法区分音视频 SSRC。本场景无人共享屏幕；若共享，同一 PeerConnection 的视频 RTP 也会被同样损伤（未触发）。' },
    { id: 'relay-single-host', area: '多机/真实 NAT 与 TURN', reason: '候选改写与 relay 只在单机回环验证（每客户端×PC 一个 UDP hairpin，远端端口=relay 端口）；真实 NAT/TURN/防火墙未验证，未修改生产 SFU/Nginx/防火墙/UDP 缓冲。' },
  ],
  async run(env) {
    const all = env.clientIds.slice();
    const q3Peers = ['QA-T1', 'QA-T2', 'QA-Q4', 'QA-Q5'];
    const otherViewers = ['T2', 'Q4', 'Q5'];
    const rounds = {};

    // ---------------- R01 control: relay enabled, no impairment ----------------
    // Start the control window from a clean steady-state diagnostics sample
    // (the harness seed was taken right after setup).
    await resetDiagnosticsWindow(env, all);
    await env.sleep(600);
    const snapStart = env.relay.counters();
    const round1 = await measureRelayRound(env, {
      roundId: 'R01', phase: 'control', present: all, left: [], export: true,
      impairment: { profile: 'none', active: false, note: 'relay enabled, no impairment (control phase)' },
      extra: { label: 'relay-enabled control: candidate rewrite + loopback relay path, no impairment' },
    });
    rounds.R01 = round1;
    const snapControl = env.relay.counters();
    const controlDelta = diffSnapshotCounters(snapStart, snapControl);

    await checkRelayRoundIntegrity(env, { round: round1, present: all, phase: 'control', allowLossRegression: true });
    const pathEvidence = await checkRelayPath(env, { roundId: 'R01', label: 'R01 control' });
    {
      const links = snapControl.links || {};
      const perLink = {};
      let mediaOk = true, learnedOk = true, clean = true;
      for (const [id, link] of Object.entries(links)) {
        const isUp = link.side === 'up';
        const d = controlDelta.links?.[id] || {};
        const media = isUp ? d.uplink?.forwarded || 0 : d.downlink?.forwarded || 0;
        const c = link.counters;
        const linkClean = c.uplink.dropped + c.downlink.dropped + c.uplink.delayed + c.downlink.delayed + c.uplink.reordered + c.downlink.reordered === 0
          && d.uplink?.dropped + d.downlink?.dropped + d.uplink?.delayed + d.downlink?.delayed + d.uplink?.reordered + d.downlink?.reordered === 0;
        const learned = link.browserEndpoint?.learned === true && link.browserEndpoint?.loopback === true;
        if (!(media > 0)) mediaOk = false;
        if (!learned) learnedOk = false;
        if (!linkClean) clean = false;
        perLink[id] = { mediaDirection: isUp ? 'uplink' : 'downlink', mediaForwardedInControl: media, browserEndpoint: { port: link.browserEndpoint?.port ?? null, loopback: link.browserEndpoint?.loopback ?? null, learned: !!link.browserEndpoint?.learned }, dropped: c.uplink.dropped + c.downlink.dropped, delayed: c.uplink.delayed + c.downlink.delayed, reordered: c.uplink.reordered + c.downlink.reordered };
      }
      const r01Lost = {};
      let lostOk = true;
      for (const id of all) {
        const rows = inboundRows(round1, id);
        const cumulativeLost = rows.reduce((n, r) => n + (r.packetsLost || 0), 0);
        const windowLost = rows.reduce((n, r) => n + (r.windowDelta?.packetsLost || 0), 0);
        r01Lost[id] = { cumulativeLost, windowLost, streams: rows.length };
        if (cumulativeLost !== 0 || windowLost !== 0) lostOk = false;
      }
      await env.check({
        id: 'WEB-IMP-000', category: 'rtp', roundId: 'R01',
        name: '控制轮：relay 已启用但未损伤——10 条链路媒体方向均转发真实包、浏览器源端点均已学习且为回环；全链路 dropped/delayed/reordered=0；R01 入站 RTP packetsLost=0（累计与窗口增量）',
        ok: mediaOk && learnedOk && clean && lostOk,
        expected: { allLinksMediaForwarded: true, browserEndpointLoopbackLearned: true, relayImpairmentCounters: 0, r01PacketsLost: 0 },
        actual: { perLink, relayTotals: totalDelta(controlDelta), r01Lost, candidateRewrite: pathEvidence.candidateRewrite },
        evidence: ['environment.relay.counters', 'rounds/R01'], severity: 'blocker', required: true,
      });
    }
    await env.throwIfFailed();
    env.log(`R01 control complete: relay media forwarding verified; candidate pairs use relay ports`);

    // ---------------- R02 impairment: delay+jitter+reorder on T1 uplink + Q3 downlink ----------------
    const impBefore = env.relay.counters();
    const applied = env.relay.setImpairment({ targets: TARGETS, ...PROFILE });
    const impInfo = {
      profile: 'delay-jitter-reorder', params: applied.params, seed: SEED, targets: applied.targets, active: true,
      startedAt: new Date().toISOString(), windowMs: IMPAIR_MS, counters: null,
      note: 'full-chain: T1:up uplink + Q3:down downlink; RTP/SRTP only; relay on (control round before, recovery after)',
    };
    await env.sleep(IMPAIR_MS);
    const round2 = await measureRelayRound(env, {
      roundId: 'R02', phase: 'impairment', present: all, left: [], export: true, impairment: impInfo,
      extra: { label: '16 s fixed-seed delay+jitter+reorder on T1 uplink + Q3 downlink; RTP only' },
    });
    rounds.R02 = round2;
    const impEnd = env.relay.counters();
    const impDelta = diffSnapshotCounters(impBefore, impEnd);
    Object.assign(impInfo, { counters: compactPhase(impDelta), endedAt: new Date().toISOString(), appliedAt: applied.appliedAt || null });
    // Clear immediately after the impairment round finishes so the recovery
    // window has no impairment tail; queued delayed packets are flushed by
    // clearImpairment(). R02 checks below only read captured snapshots.
    env.relay.clearImpairment();
    const clearedSnap = env.relay.counters();

    await checkRelayRoundIntegrity(env, { round: round2, present: all, prevRound: round1, phase: 'impairment', allowLossRegression: true });
    {
      const t1up = linkDelta(impDelta, 'T1:up', 'uplink');
      const q3down = linkDelta(impDelta, 'Q3:down', 'downlink');
      const nonTargetLinks = Object.keys(impDelta.links || {}).filter(id => !TARGET_LINKS.includes(id));
      const nonTarget = compactLinkDeltas(impDelta, { onlyLinks: nonTargetLinks });
      let nonTargetClean = true;
      for (const dirs of Object.values(nonTarget)) for (const c of Object.values(dirs)) if ((c.dropped || 0) + (c.delayed || 0) + (c.reordered || 0) > 0) nonTargetClean = false;
      const t1Other = linkDelta(impDelta, 'T1:up', 'downlink');
      const q3Other = linkDelta(impDelta, 'Q3:down', 'uplink');
      const otherClean = [t1Other, q3Other].every(c => c && (c.dropped || 0) + (c.delayed || 0) + (c.reordered || 0) === 0);
      const targetOk = [t1up, q3down].every(c => c && c.rtpReceived > 0 && c.forwarded > 0 && c.delayed > 0 && c.reordered > 0 && c.dropped === 0 && c.queueOverflowDropped === 0 && c.noRouteDropped === 0);
      const bypassOk = (impDelta.aggregate.uplink.bypassStun + impDelta.aggregate.downlink.bypassStun) > 0;
      await env.check({
        id: 'WEB-IMP-002', category: 'rtp', roundId: 'R02',
        name: '损伤轮 relay 注入计数：仅 T1:up/uplink 与 Q3:down/downlink 出现 delayed>0 且 reordered>0、dropped=0；其余 8 条链路与目标链路的反向均 0 注入；目标方向 RTP 真实到达并转发、无队列溢出/无路由丢弃；STUN 透传计数>0',
        ok: targetOk && nonTargetClean && otherClean && bypassOk,
        expected: { 'T1:up/uplink': 'delayed>0,reordered>0,dropped=0', 'Q3:down/downlink': 'delayed>0,reordered>0,dropped=0', nonTargetLinks: '0/0/0', targetOtherDirections: '0/0/0', queueOverflowDropped: 0, noRouteDropped: 0, bypassStun: '>0' },
        actual: { applied: { profile: PROFILE.profile, params: applied.params, seed: SEED, targets: applied.targets }, windowMs: IMPAIR_MS, target: { 'T1:up/uplink': t1up, 'Q3:down/downlink': q3down }, targetOtherDirections: { 'T1:up/downlink': t1Other, 'Q3:down/uplink': q3Other }, nonTargetLinks: nonTarget, aggregate: compactPhase(impDelta).aggregate },
        evidence: ['environment.relay.counters.links', 'rounds/R02'], severity: 'blocker', required: true,
      });
    }
    {
      // --- RTP effect on affected streams: Q3 (both legs on its downlink; T1 also has uplink impaired) + other viewers' inbound from T1 ---
      const q3 = { r01: aggregateSummary(round1, 'Q3'), r02: aggregateSummary(round2, 'Q3') };
      const q3PerPeer = q3Peers.map(p => ({ peer: p, r01: peerSummary(round1, 'Q3', p), r02: peerSummary(round2, 'Q3', p) }));
      const q3Streams = q3PerPeer.map(x => ({ peer: x.peer, jitterDelta: r2(x.r02.jitterMs - x.r01.jitterMs), jbDelta: x.r02.windowDelta.jitterBufferDelayAvgMs != null && x.r01.windowDelta.jitterBufferDelayAvgMs != null ? r2(x.r02.windowDelta.jitterBufferDelayAvgMs - x.r01.windowDelta.jitterBufferDelayAvgMs) : null, lostDelta: x.r02.windowDelta.packetsLost, concealedDelta: x.r02.windowDelta.concealedSamples, silentConcealedDelta: x.r02.windowDelta.silentConcealedSamples, eventsDelta: x.r02.windowDelta.concealmentEvents }));
      const q3AggOk = q3.r02.jitterMs.avg >= q3.r01.jitterMs.avg + 8 && q3.r02.jitterMs.max >= q3.r01.jitterMs.max + 5
        && q3.r02.jbWindowAvgMs.avg != null && q3.r01.jbWindowAvgMs.avg != null && q3.r02.jbWindowAvgMs.avg >= q3.r01.jbWindowAvgMs.avg + 25;
      const q3StreamsOk = q3Streams.every(s => s.jitterDelta >= 8 || (s.jbDelta != null && s.jbDelta >= 15));
      const viewerUplink = otherViewers.map(id => {
        const peer = 'QA-T1';
        const a = peerSummary(round1, id, peer), b = peerSummary(round2, id, peer);
        return { viewer: id, r01: a, r02: b, effect: selfTransition(b, a) };
      });
      const viewerUpOk = viewerUplink.every(v => v.effect.ok);
      const q3T1 = peerSummary(round2, 'Q3', 'QA-T1');
      await env.check({
        id: 'WEB-IMP-003', category: 'rtp', roundId: 'R02',
        name: '损伤轮目标流 RTP 变化（真实 getStats）：Q3 四条入站流 aggregate jitter 平均 >= 控制轮+8ms、最大 >= 控制轮+5ms 且窗口 jitterBufferDelayAvgMs 平均 >= 控制轮+25ms、每条流至少有 jitter+8ms 或 JB+15ms；其余 3 位观众 inbound from QA-T1 也出现 jitter+8ms 或 JB+15ms（T1 上行链路证据）',
        ok: q3AggOk && q3StreamsOk && viewerUpOk,
        expected: { q3Aggregate: 'jitter avg >= R01+8ms, max >= R01+5ms; JB window avg >= R01+25ms (calibrated lower bounds)', q3PerStream: 'each jitterDelta>=8ms or jbDelta>=15ms', viewerUplinkFromT1: 'T2,Q4,Q5 each jitterDelta>=8ms or jbDelta>=15ms' },
        actual: { q3: q3, q3Streams, viewerUplinkFromT1: viewerUplink, q3FromT1R02: q3T1 },
        evidence: ['rounds/R01', 'rounds/R02'], severity: 'blocker', required: true,
      });
      // --- RTP effect on non-target streams: cumulative loss unchanged, window loss 0, jitter/JB within tolerance ---
      const baselinePairs = [];
      for (const id of ['T1']) for (const p of ['QA-T2', 'QA-Q3', 'QA-Q4', 'QA-Q5']) baselinePairs.push({ client: id, peer: p, affected: false });
      for (const id of otherViewers) for (const p of ['QA-T2', 'QA-Q3', 'QA-Q4', 'QA-Q5']) { if (p === env.specs.find(s => s.id === id).name) continue; baselinePairs.push({ client: id, peer: p, affected: false }); }
      const unaffected = baselinePairs.map(x => {
        const a = peerSummary(round1, x.client, x.peer), b = peerSummary(round2, x.client, x.peer);
        const jitterDelta = a && b ? r2(b.jitterMs - a.jitterMs) : null;
        const jbDelta = a && b && b.windowDelta.jitterBufferDelayAvgMs != null && a.windowDelta.jitterBufferDelayAvgMs != null ? r2(b.windowDelta.jitterBufferDelayAvgMs - a.windowDelta.jitterBufferDelayAvgMs) : null;
        const lostCumulativeDelta = a && b ? b.packetsLost - a.packetsLost : null;
        const wdLost = b?.windowDelta?.packetsLost ?? null;
        const ok = !!a && !!b && lostCumulativeDelta === 0 && wdLost === 0 && jitterDelta <= 12 && (jbDelta == null || jbDelta <= 30);
        return { ...x, r01: a, r02: b, jitterDelta, jbDelta, lostCumulativeDelta, wdLost, ok };
      });
      await env.check({
        id: 'WEB-IMP-004', category: 'rtp', roundId: 'R02',
        name: '损伤轮非目标流保持基线：T1 的全部 4 条入站流 + T2/Q4/Q5 的非 T1 入站流，累计 packetsLost 不变、窗口 packetsLost=0、jitter 增量<=12ms、窗口 JB 平均增量<=30ms；relay 对非目标链路零注入（见 WEB-IMP-002）',
        ok: unaffected.length > 0 && unaffected.every(x => x.ok),
        expected: { pairs: unaffected.length, lostCumulativeDelta: 0, wdPacketsLost: 0, jitterDeltaMax: 12, jbDeltaMax: 30 },
        actual: { pairs: unaffected.map(x => ({ client: x.client, peer: x.peer, jitterDelta: x.jitterDelta, jbDelta: x.jbDelta, lostCumulativeDelta: x.lostCumulativeDelta, wdLost: x.wdLost, ok: x.ok, r02: x.r02 ? { jitterMs: x.r02.jitterMs, jbAvg: x.r02.windowDelta.jitterBufferDelayAvgMs, lost: x.r02.packetsLost, wd: x.r02.windowDelta } : null })) },
        evidence: ['rounds/R01', 'rounds/R02'], severity: 'blocker', required: true,
      });
    }
    await env.throwIfFailed();
    env.log(`R02 impairment complete: relay delayed/reordered verified; Q3 + T1-uplink RTP changes recorded`);

    // ---------------- R03 recovery: impairment already cleared; reset window + wait 8 s ----------------
    const recInfo = {
      profile: 'none', active: false, clearedFrom: 'delay-jitter-reorder', clearedAt: new Date().toISOString(), recoveryWaitMs: RECOVERY_MS,
      note: 'impairment cleared (clearImpairment flushes queued delayed packets); 8 s recovery wait before R03', counters: null,
    };
    await resetDiagnosticsWindow(env, all);
    await env.sleep(RECOVERY_MS);
    const round3 = await measureRelayRound(env, {
      roundId: 'R03', phase: 'recovery', present: all, left: [], export: true, impairment: recInfo,
      extra: { label: 'impairment cleared + 8 s recovery; new measurement window' },
    });
    rounds.R03 = round3;
    const recEnd = env.relay.counters();
    const recDelta = diffSnapshotCounters(clearedSnap, recEnd);
    Object.assign(recInfo, { counters: compactPhase(recDelta), endedAt: new Date().toISOString() });

    await checkRelayRoundIntegrity(env, { round: round3, present: all, prevRound: round2, phase: 'recovery', allowLossRegression: true });
    {
      const nonZero = [];
      for (const [linkId, dirs] of Object.entries(recDelta.links || {})) for (const [dir, c] of Object.entries(dirs)) {
        if ((c.dropped || 0) + (c.delayed || 0) + (c.reordered || 0) > 0) nonZero.push(`${linkId}/${dir}`);
      }
      const mediaForwarded = {};
      let allContinue = true;
      for (const [id, link] of Object.entries(recEnd.links || {})) {
        const isUp = link.side === 'up';
        const f = isUp ? recDelta.links?.[id]?.uplink?.forwarded : recDelta.links?.[id]?.downlink?.forwarded;
        mediaForwarded[id] = f || 0;
        if (!(f > 0)) allContinue = false;
      }
      await env.check({
        id: 'WEB-IMP-005', category: 'rtp', roundId: 'R03',
        name: '恢复轮 relay 计数：解除后（含 R03 测量/导出窗口）全部 10 条链路无新增 drop/delay/reorder；目标链路 T1:up/uplink、Q3:down/downlink 及其余链路媒体方向继续转发真实包；无队列溢出/无路由丢弃',
        ok: nonZero.length === 0 && allContinue,
        expected: { newImpairmentCounters: 0, allLinksMediaForwarded: true },
        actual: { recoveryWaitMs: RECOVERY_MS, nonZeroLinks: nonZero, mediaForwarded, aggregate: recDelta.aggregate, target: { 'T1:up/uplink': linkDelta(recDelta, 'T1:up', 'uplink'), 'Q3:down/downlink': linkDelta(recDelta, 'Q3:down', 'downlink') } },
        evidence: ['environment.relay.counters.links', 'rounds/R03'], severity: 'blocker', required: true,
      });
    }
    {
      const q3 = { r01: aggregateSummary(round1, 'Q3'), r02: aggregateSummary(round2, 'Q3'), r03: aggregateSummary(round3, 'Q3') };
      // Calibrated recovery criteria (3 calibration runs; see thresholdProvenance):
      // jitter returns to control, JB average drops >=8 ms vs R02 (slow Chrome
      // jitter-buffer target decay; full control return not expected in 8 s),
      // and R03 has no new concealment.
      const q3RecoverOk = q3.r03.jitterMs.avg <= q3.r01.jitterMs.avg + 5
        && q3.r03.jitterMs.avg <= q3.r02.jitterMs.avg
        && q3.r03.jbWindowAvgMs.avg != null && q3.r02.jbWindowAvgMs.avg != null && q3.r03.jbWindowAvgMs.avg <= q3.r02.jbWindowAvgMs.avg - 8
        && q3.r03.windowDelta.concealedSamples === 0 && q3.r03.windowDelta.silentConcealedSamples === 0 && q3.r03.windowDelta.concealmentEvents === 0;
      const perClient = {};
      let lossOk = true, growthOk = true, masterOk = true;
      for (const id of all) {
        const rows = inboundRows(round3, id);
        const wdLost = rows.reduce((n, r) => n + (r.windowDelta?.packetsLost || 0), 0);
        const wdPackets = rows.reduce((n, r) => n + (r.windowDelta?.packetsReceived || 0), 0);
        const wdConcealed = rows.reduce((n, r) => n + (r.windowDelta?.concealedSamples || 0) + (r.windowDelta?.silentConcealedSamples || 0), 0);
        const c1 = round1.clients.find(c => c.id === id), c3 = round3.clients.find(c => c.id === id);
        const ratio = c1?.signal?.meanRms > 0 && c3?.signal?.meanRms != null ? r2(c3.signal.meanRms / c1.signal.meanRms) : null;
        const m = c3?.signal || {};
        // Reordering: Chrome's RFC3550 lost estimate can drop by a few packets
        // when late packets arrive; no positive loss delta is allowed.
        if (!(wdLost <= 0 && wdLost >= -5)) lossOk = false;
        if (!(wdPackets > 0)) growthOk = false;
        const mc = masterContinuity(m, c1?.signal);
        if (!mc.ok) masterOk = false;
        perClient[id] = { r03: { wdPackets, wdLost, wdConcealed, meanRms: m.meanRms, silentWindows: m.silentWindows, peak: m.peak, windows: m.windows }, r01MeanRms: c1?.signal?.meanRms ?? null, meanRmsRatioToControl: ratio, master: mc, masterOk: mc.ok };
      }
      await env.check({
        id: 'WEB-IMP-006', category: 'rtp', roundId: 'R03',
        name: '恢复轮目标/连续性恢复：Q3 aggregate jitter 平均回到控制轮（<= R01+5ms 且 < R02）且窗口 JB 平均较 R02 至少下降 8ms、窗口 concealed/silentConcealed/events=0（Chrome 抖动缓冲目标在 8s 内仅部分回落，残余如实记录）；全部客户端窗口 packetsLost <= 0（无新增丢失；乱序迟到包回补允许 -1 左右，下限 -5）、packetsReceived 增量>0；master 20×150ms 至少 10 个可听窗口、meanRms>0.02、peak<1.0、meanRms>=0.65×控制轮、可听窗口>=控制轮-3（语音间隙刺激下静默窗口如实记录）；每客户端 4 路由/上下文/连接正常（见 WEB-IMP-010..013）',
        ok: q3RecoverOk && lossOk && growthOk && masterOk,
        expected: { q3: 'jitter avg <= R01+5ms and < R02; JB window avg <= R02-8ms; R03 hidden/events=0', allClients: 'windowDelta.packetsLost <= 0 and >= -5 (no new loss; late-packet reclassification allowed); packetsReceived>0', masterContinuity: '20 windows; >=10 audible; meanRms>0.02; peak<1.0; meanRms>=0.65×R01 and audible windows>=R01-3 (speech-gap stimulus)' },
        actual: { q3, perClient },
        evidence: ['rounds/R01', 'rounds/R02', 'rounds/R03'], severity: 'blocker', required: true,
      });
    }
    await env.throwIfFailed();
    env.log(`R03 recovery complete: impairment cleared; RTP back toward control; master continuity holds`);

    // ---------------- R90 after-release: leave all, GC, export from closed state ----------------
    const leave = await env.leaveAll();
    const gc = await env.gcAudit({ label: 'WEB-E2E-08 after final all-client leave' });
    const round90 = await env.measureRound({
      roundId: 'R90', phase: 'after-release', present: [], left: all, export: true, sample: { master: false },
      impairment: { profile: 'none', active: false, note: 'after all-client leave; relay forwards no media' },
      extra: { label: 'after final all-client leave: release counters, GC audit, real export from closed/idle state' },
    });
    rounds.R90 = round90;
    const releaseResult = await checkReleaseRound(env, round90, { present: [], left: all, gc, leave });
    await env.throwIfFailed();

    // ---------------- coverage / scenario structure ----------------
    {
      const exportRounds = ['R01', 'R02', 'R03', 'R90'];
      const missing = [];
      for (const rid of exportRounds) {
        const r = env.result.rounds.find(x => x.roundId === rid);
        for (const id of all) {
          const c = r?.clients.find(x => x.id === id);
          if (!c || c.diagnostics?.exported !== true || !c.diagnostics?.file) missing.push(`${rid}:${env.specs.find(s => s.id === id).name}`);
        }
      }
      await env.check({
        id: 'WEB-IMP-007', category: 'diagnostics', roundId: 'R90',
        name: '真实导出覆盖：R01 控制轮、R02 损伤轮、R03 恢复轮、R90 释放轮，每轮全部 5 客户端各完成真实 #audioDiagExport 点击→下载→解析→脱敏归档（20 次；每轮自动 WEB-DIAG-010 校验）',
        ok: missing.length === 0, expected: { exports: 20, rounds: exportRounds, clients: 5 }, actual: { exports: env.exportList.filter(e => e.ok).length, totalExports: env.exportList.length, missing, diagnosticsArtifacts: env.result.artifacts.filter(a => a.kind === 'diagnostics').length },
        evidence: ['rounds/R01', 'rounds/R02', 'rounds/R03', 'rounds/R90'], severity: 'blocker', required: true,
      });
      const labels = env.result.rounds.map(r => ({ roundId: r.roundId, phase: r.phase, clients: r.clients.length, impairment: r.impairment?.profile ?? null }));
      const ok = env.result.rounds.length === 4
        && labels.map(l => l.roundId).join(',') === 'R01,R02,R03,R90'
        && labels.filter(l => l.phase === 'control').length === 1
        && labels.filter(l => l.phase === 'impairment').length === 1
        && labels.filter(l => l.phase === 'recovery').length === 1
        && labels.filter(l => l.phase === 'after-release').length === 1
        && env.result.rounds.every(r => r.clients.length === 5)
        && releaseResult.failed === 0
        && env.relay.isActive() === false;
      await env.check({
        id: 'WEB-RUN-002', category: 'lifecycle', roundId: null,
        name: '场景 WEB-E2E-08 结构完整：R01 control → R02 impairment → R03 recovery → R90 after-release，每轮 5 客户端；损伤在 R02 前启用、R03 前解除；最终 leave/GC/导出/释放断言执行；relay 非 active',
        ok, expected: { rounds: ['R01:control', 'R02:impairment', 'R03:recovery', 'R90:after-release'], clientsPerRound: 5, relayActiveAtEnd: false, releaseAssertionsFailed: 0 },
        actual: { labels, exportArtifacts: env.result.artifacts.filter(a => a.kind === 'diagnostics').length, releaseAssertionsFailed: releaseResult.failed, relay: env.relay.impairmentSnapshot(), cleanup: 'asserted by SAFE-003/WEB-ERR-004/WEB-RES-001 after scenario finish' },
        evidence: ['rounds/R01', 'rounds/R02', 'rounds/R03', 'rounds/R90', 'environment.relay'], severity: 'blocker', required: true,
      });
      await env.throwIfFailed();
    }
    env.log(`WEB-E2E-08 completed: rounds=${env.result.rounds.length}, exports=${env.exportList.filter(e => e.ok).length}/${env.exportList.length}, relay links=${env.relay.linkList().length}`);
  },
};
