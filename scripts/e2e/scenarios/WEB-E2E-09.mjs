// WEB-E2E-09 — single-viewer downlink loss through the test-only relay.
//
// R01 control: relay enabled, no impairment. R02: fixed-seed 2.5% RTP loss on
// QA-Q3's downlink PeerConnection ONLY (Q3:down/downlink, ~16 s); Q3 receives
// all 4 remote mic streams through that PC, so all of Q3's inbound streams are
// the target; the other 4 clients' links are untouched. R03: impairment cleared
// (queued packets flushed) + clean diagnostics window + 8 s recovery. R90:
// after-release. Direction evidence: relay counters only show drops in
// Q3:down/downlink; Q3's inbound packetsLost/concealment move; the other 4
// clients stay baseline; recovery restores zero new loss + master continuity.
import { checkReleaseRound } from '../lib/round-checks.mjs';
import { diffSnapshotCounters } from '../lib/udp-relay.mjs';
import {
  checkRelayPath, measureRelayRound, checkRelayRoundIntegrity, attributedInbound, inboundRows,
  sumInbound, linkDelta, compactLinkDeltas, totalDelta, compactPhase, resetDiagnosticsWindow,
  peerRtpSummary, aggregateRtpSummary, masterContinuity, postClearCumulativeCheck,
} from './lib/relay-checks.mjs';

const SEED = 20270101;
const IMPAIR_MS = 16000;
const RECOVERY_MS = 8000;
// Recovery tail tolerance calibrated by repeated runs: after clear + clean
// sample, at most 1200 concealed samples (25 ms) and 1 concealment event per
// stream are accepted as residual R02/FEC jitter-buffer tail / single baseline
// glitch; no new packetsLost. (run2 tail: 186 samples + 1 event; run4 baseline
// non-target glitch: 1 event / up to 1091 samples on every stream.)
const RESIDUAL_CONCEALED_MAX = 1200;
const RESIDUAL_EVENTS_MAX = 1;
const NON_TARGET_HIDDEN_MAX = 1200;
const NON_TARGET_EVENTS_MAX = 1;
const TARGET_ID = 'Q3';
const TARGET_LINK = 'Q3:down';
const TARGET_DIR = 'downlink';
const TARGETS = [{ clientId: TARGET_ID, side: 'down', direction: 'downlink' }];
const PROFILE = { profile: 'loss', seed: SEED, lossPct: 2.5 };
const STIMULUS = { variant: 'speech-gaps', speechMs: 1800, silenceMs: 700, gapNoiseAmp: 0.0012, talkerOffsetsMs: [0, 1000], edgeFadeMs: 20 };
const THRESHOLDS = {
  control: 'R01: relay on, no impairment; all links forward in media direction; 0 dropped/delayed/reordered; RTP packetsLost=0 (cumulative + window)',
  injection: 'R02: only Q3:down/downlink has dropped>0; delayed=reordered=0; drop ratio 1–5% of rtpReceived (target 2.5%, fixed seed); all other links/directions zero drop/delay/reorder',
  targetChange: 'R02 Q3 (all 4 inbound streams): windowDelta.packetsLost > 0 OR concealedSamples+silentConcealedSamples > 0 OR concealmentEvents > 0 (and at least 2 of 4 streams affected); cumulative packetsLost increases; packetsReceived continues',
  nonTargetBaseline: 'R02 non-target 4 clients (all streams): cumulative packetsLost unchanged, windowDelta.packetsLost=0, jitterMs <= R01+12 ms, window JB avg <= R01+30 ms; window hidden <=1200 samples (25ms) and events <=1 per stream (single baseline jitter-buffer glitch allowed; target had 26.6k–35.7k hidden samples and 31–43 events in calibration, so the target/non-target separation is unambiguous)',
  recovery: 'R03: all clients windowDelta.packetsLost=0 and packetsReceived>0; Q3 window hidden <=1200 samples and events <=1 (residual tail/single glitch after clear; no new loss); post-clear sample->R03 cumulative packetsLost unchanged, concealed/silent increase <=1200 samples, events <=1; master 20x150ms: >=10 audible windows, meanRms>0.02, peak<1.0, meanRms>=0.65x R01, audible windows>=R01-3 (speech-gap stimulus: silent windows recorded, not hard-zero); relay recovery delta all zero + media forwarding continues',
};
const r2 = v => (typeof v === 'number' && Number.isFinite(v) ? Math.round(v * 100) / 100 : v);

function lossStats(summary) {
  if (!summary) return null;
  return {
    streams: summary.streams,
    windowPacketsReceived: summary.windowDelta.packetsReceived,
    windowPacketsLost: summary.windowDelta.packetsLost,
    windowConcealedSamples: summary.windowDelta.concealedSamples,
    windowSilentConcealedSamples: summary.windowDelta.silentConcealedSamples,
    windowConcealmentEvents: summary.windowDelta.concealmentEvents,
    windowHiddenTotal: summary.windowDelta.concealedSamples + summary.windowDelta.silentConcealedSamples,
    cumulativePacketsLost: summary.packetsLost,
    cumulativeConcealedSamples: summary.cumulative.concealedSamples,
    cumulativeSilentConcealedSamples: summary.cumulative.silentConcealedSamples,
    cumulativeConcealmentEvents: summary.cumulative.concealmentEvents,
  };
}

// Compare one client's complete inbound set between two rounds for the
// "unaffected baseline" criterion.
function baselineIssues(roundA, roundB, clientId) {
  const rowsA = inboundRows(roundA, clientId), rowsB = inboundRows(roundB, clientId);
  const issues = [];
  let jitterDeltaMax = -Infinity, jbDeltaMax = -Infinity;
  for (const b of rowsB) {
    const a = rowsA.find(x => x.ssrc != null && String(x.ssrc) === String(b.ssrc));
    if (!a) { issues.push(`ssrc ${b.ssrc} missing in control`); continue; }
    if (b.packetsLost !== a.packetsLost) issues.push(`cumulative packetsLost ${a.packetsLost}->${b.packetsLost}`);
    const w = b.windowDelta || {};
    if ((w.packetsLost ?? 0) !== 0) issues.push(`window packetsLost=${w.packetsLost}`);
    const hidden = (w.concealedSamples ?? 0) + (w.silentConcealedSamples ?? 0);
    if (hidden > NON_TARGET_HIDDEN_MAX) issues.push(`window hidden=${hidden} > ${NON_TARGET_HIDDEN_MAX}`);
    if ((w.concealmentEvents ?? 0) > NON_TARGET_EVENTS_MAX) issues.push(`window events=${w.concealmentEvents} > ${NON_TARGET_EVENTS_MAX}`);
    const jd = r2(b.jitterMs - a.jitterMs); jitterDeltaMax = Math.max(jitterDeltaMax, jd);
    if (jd > 12) issues.push(`jitter delta ${jd}ms > 12`);
    if (w.jitterBufferDelayAvgMs != null && a.windowDelta?.jitterBufferDelayAvgMs != null) {
      const jbd = r2(w.jitterBufferDelayAvgMs - a.windowDelta.jitterBufferDelayAvgMs); jbDeltaMax = Math.max(jbDeltaMax, jbd);
      if (jbd > 30) issues.push(`JB delta ${jbd}ms > 30`);
    }
  }
  return { issues, jitterDeltaMax: Number.isFinite(jitterDeltaMax) ? jitterDeltaMax : null, jbDeltaMax: Number.isFinite(jbDeltaMax) ? jbDeltaMax : null, streams: rowsB.length };
}

export default {
  id: 'WEB-E2E-09',
  title: '单观众下行丢包（Q3 downlink 2.5% 固定种子）：relay 仅命中 Q3:down/downlink；目标 inbound lost/隐藏变化、其余 4 客户端保持基线；解除恢复',
  tier: 'commit',
  faultInjection: [
    { type: 'udp-relay-impairment', profile: 'loss', targets: TARGETS, seed: SEED, lossPct: 2.5, durationSeconds: IMPAIR_MS / 1000, phase: 'R02', note: 'test-only loopback relay; only Q3 down PC RTP/SRTP dropped; STUN/DTLS/RTCP bypass' },
    { type: 'speech-gap-stimulus', variant: 'speech-gaps', note: 'talker bursts 1800 ms / gaps 700 ms, staggered offsets 0/1000 ms, gap noise 0.0012' },
  ],
  wavStimulus: STIMULUS,
  wavSeconds: 240,
  relay: { enabled: true, seed: SEED, criteria: { scenario: 'WEB-E2E-09', profile: PROFILE, targets: TARGETS, impairmentWindowMs: IMPAIR_MS, recoveryWaitMs: RECOVERY_MS } },
  expectedRounds: ['R01', 'R02', 'R03', 'R90'],
  criteria: {
    scenario: 'WEB-E2E-09',
    description: 'single-viewer downlink loss: relay-enabled control, 16 s fixed-seed 2.5% RTP loss on Q3:down/downlink only, clean recovery window + 8 s, after-release; real getStats + real relay counters',
    plannedRoundIds: ['R01', 'R02', 'R03', 'R90'],
    rounds: { R01: 'control (relay on, no impairment)', R02: 'impairment (loss 2.5% on Q3:down/downlink only)', R03: 'recovery (cleared + clean diagnostics window + 8 s wait)', R90: 'after-release (all clients left, GC, real export)' },
    relaySeed: SEED,
    target: { clientId: TARGET_ID, link: TARGET_LINK, direction: TARGET_DIR, affectedInboundStreams: 'all 4 remote mic streams arrive on Q3 down PC (QA-T1, QA-T2, QA-Q4, QA-Q5)' },
    impairmentProfiles: { loss: { lossPct: 2.5, seed: SEED, appliedTo: 'Q3 down PC RTP/SRTP only; ~2.5% deterministic drops; no delay/reorder' } },
    stimulus: STIMULUS,
    thresholds: THRESHOLDS,
    thresholdProvenance: {
      baseline: 'Phase 2 baseline (tests/browser/results/phase2/WEB-E2E-01.json): packetsLost 0, window concealed/silentConcealed/events 0, jitter 0–10 ms, window JB avg 20–45 ms.',
      injection: 'Approved plan §4.5: fixed-seed random RTP loss ~2–3%; 2.5% chosen. Relay rtpReceived includes all 4 streams (~800 pps? actual ~200 pps over 16 s), so the observed drop ratio is a deterministic consequence of the seed; assertion band 1–5% is a sanity band, not a product threshold.',
      targetChange: 'Random loss can be partly repaired by Opus in-band FEC/NACK; therefore the criterion is OR across windowDelta.packetsLost, concealedSamples+silentConcealedSamples, concealmentEvents, with at least 2 of 4 streams showing an effect. Relay drop counter independently proves injection. Thresholds calibrated on this loopback host; FEC/NACK masking is expected and reported, not hidden.',
      nonTargetBaseline: 'Only Q3:down is impaired (relay counters for every other link/direction stay zero). The other 4 clients must keep the Phase 2 baseline envelope: cumulative/window packetsLost=0, jitter Δ<=12 ms, JB Δ<=30 ms. Phase 2 already documented occasional concealment with packetsLost=0, so a single baseline jitter-buffer glitch per stream (<=1 event, <=1200 hidden samples = 25 ms) is tolerated; calibration run4 showed exactly 1 event / 290–1091 samples on each non-target stream while target streams showed 31–43 events / 26.6k–35.7k hidden samples with 31–40 lost packets. The target/non-target separation is ~30–40×, and relay non-target drops are 0.',
      recovery: 'Calibration: run1 after clear + clean sample + 8 s had zero window loss and zero hidden deltas; run2 showed a small residual tail on one Q3 stream (+186 concealed samples = 3.9 ms, +1 concealment event, packetsLost unchanged) inside the first clean window despite zero relay drops/delays after clear. This is an R02/FEC jitter-buffer tail, not new loss (run4 also showed single baseline glitch events up to 1091 samples on untouched streams). Criteria: R03 window packetsLost=0 for every stream; Q3 window hidden <=1200 samples (25 ms) and events <=1; post-clear sample→R03 cumulative packetsLost unchanged, concealed/silent increase <=1200 samples, events <=1; packetsReceived grows; relay recovery counters zero; master within gap-stimulus continuity envelope (20×150 ms, >=10 audible windows, meanRms>0.02, peak<1.0, meanRms>=0.65× control, audible windows>=control-3). Silent windows are expected during talker mute gaps and per-client WAV phase offsets and are recorded, not hard-zero.',
      stimulus: 'speech-gap stimulus gives talkers silent gaps so loss in gaps can move silentConcealedSamples; staggered offsets keep at least one talker audible; quiet members remain low-level noise.',
    },
    exportEveryRound: 'all 5 clients in R01, R02, R03 and R90 (20 real #audioDiagExport clicks/downloads)',
    sourceOfMetrics: 'Chrome real getStats via in-app schema 3 diagnostics (windowDelta) + test-only relay datagram counters; no monkeypatched getStats.',
    scopeNote: '本地回环 SFU + 5 个隔离 headless Chrome + 合成 WAV + 测试专用 relay；真实网络/真实听感未验证。',
  },
  unverified: [
    { id: 'real-network-loss', area: '真实网络随机丢包与 FEC/NACK 行为', reason: '回环用户态 relay 的固定种子 RTP 丢包只覆盖本地链路；真实 Wi-Fi/蜂窝丢包突发、抖动与真实 FEC/NACK 交互未验证。' },
    { id: 'real-listening-loss', area: '真实设备听感（丢包/隐藏后的可懂度）', reason: '合成语音样刺激 + headless Chrome --mute-audio；自动化证明 relay 计数、RTP 指标方向与恢复，不代表真人听感。' },
    { id: 'loss-fec-nack-masking', area: 'FEC/NACK 掩盖后的主观损伤', reason: 'Opus in-band FEC 与 NACK 可能修复一部分丢包，因此不把 packetsLost>0 作为唯一证据；本场景同时要求 relay drop 计数与至少 2 条目标流的多指标变化。' },
    { id: 'relay-single-host', area: '多机/真实 NAT/防火墙', reason: '候选改写 + 每客户端×PC 回环 relay 仅在单机验证；生产 SFU/Nginx/防火墙/UDP 缓冲未改动。' },
  ],
  async run(env) {
    const all = env.clientIds.slice();
    const nonTargets = all.filter(id => id !== TARGET_ID);
    const rounds = {};

    // ---------------- R01 control ----------------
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

    await checkRelayRoundIntegrity(env, { round: round1, present: all, phase: 'control' });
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
        if (!(media > 0)) mediaOk = false;
        if (!(link.browserEndpoint?.learned === true && link.browserEndpoint?.loopback === true)) learnedOk = false;
        if (c.uplink.dropped + c.downlink.dropped + c.uplink.delayed + c.downlink.delayed + c.uplink.reordered + c.downlink.reordered !== 0) clean = false;
        perLink[id] = { mediaDirection: isUp ? 'uplink' : 'downlink', mediaForwardedInControl: media, browserEndpoint: { port: link.browserEndpoint?.port ?? null, loopback: link.browserEndpoint?.loopback ?? null, learned: !!link.browserEndpoint?.learned }, counters: { dropped: c.uplink.dropped + c.downlink.dropped, delayed: c.uplink.delayed + c.downlink.delayed, reordered: c.uplink.reordered + c.downlink.reordered } };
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
        name: '控制轮：relay 已启用但未损伤——10 条链路媒体方向均转发真实包、源端点已学习且为回环；全链路 dropped/delayed/reordered=0；R01 入站 RTP packetsLost=0（累计与窗口）',
        ok: mediaOk && learnedOk && clean && lostOk,
        expected: { allLinksMediaForwarded: true, browserEndpointLoopbackLearned: true, relayImpairmentCounters: 0, r01PacketsLost: 0 },
        actual: { perLink, relayTotals: totalDelta(controlDelta), r01Lost, candidateRewrite: pathEvidence.candidateRewrite },
        evidence: ['environment.relay.counters', 'rounds/R01'], severity: 'blocker', required: true,
      });
    }
    await env.throwIfFailed();
    env.log('R01 control complete');

    // ---------------- R02: 2.5% loss on Q3 downlink only ----------------
    const impBefore = env.relay.counters();
    const applied = env.relay.setImpairment({ targets: TARGETS, ...PROFILE });
    const impInfo = {
      profile: 'loss', params: applied.params, seed: SEED, targets: applied.targets, active: true,
      startedAt: new Date().toISOString(), windowMs: IMPAIR_MS, counters: null,
      note: 'single-viewer downlink loss: Q3:down/downlink only; RTP/SRTP only; relay on (control before, recovery after)',
    };
    await env.sleep(IMPAIR_MS);
    const round2 = await measureRelayRound(env, {
      roundId: 'R02', phase: 'impairment', present: all, left: [], export: true, impairment: impInfo,
      extra: { label: '16 s fixed-seed 2.5% RTP loss on Q3 downlink only' },
    });
    rounds.R02 = round2;
    const impEnd = env.relay.counters();
    const impDelta = diffSnapshotCounters(impBefore, impEnd);
    Object.assign(impInfo, { counters: compactPhase(impDelta), endedAt: new Date().toISOString(), appliedAt: applied.appliedAt || null });
    env.relay.clearImpairment();
    const clearedSnap = env.relay.counters();

    await checkRelayRoundIntegrity(env, { round: round2, present: all, prevRound: round1, phase: 'impairment' });
    {
      const target = linkDelta(impDelta, TARGET_LINK, TARGET_DIR);
      const nonTargetLinks = Object.keys(impDelta.links || {}).filter(id => id !== TARGET_LINK);
      const nonTarget = compactLinkDeltas(impDelta, { onlyLinks: nonTargetLinks });
      let nonTargetClean = true;
      for (const dirs of Object.values(nonTarget)) for (const c of Object.values(dirs)) if ((c.dropped || 0) + (c.delayed || 0) + (c.reordered || 0) > 0) nonTargetClean = false;
      const targetOther = linkDelta(impDelta, TARGET_LINK, 'uplink');
      const otherClean = targetOther && (targetOther.dropped || 0) + (targetOther.delayed || 0) + (targetOther.reordered || 0) === 0;
      const dropRatio = target && target.rtpReceived > 0 ? r2(target.dropped / target.rtpReceived) : null;
      const targetOk = target && target.rtpReceived > 0 && target.forwarded > 0 && target.dropped > 0 && target.delayed === 0 && target.reordered === 0 && target.queueOverflowDropped === 0 && target.noRouteDropped === 0;
      const ratioOk = dropRatio != null && dropRatio >= 0.01 && dropRatio <= 0.05;
      await env.check({
        id: 'WEB-IMP-002', category: 'rtp', roundId: 'R02',
        name: '单观众下行丢包 relay 注入：仅 Q3:down/downlink 出现 dropped>0（丢包率约 2.5%，容差 1–5%）、delayed=reordered=0；其余 9 条链路与 Q3:down/uplink 均 0 注入；目标方向 RTP 真实到达并转发、无溢出/无路由丢弃',
        ok: targetOk && ratioOk && nonTargetClean && otherClean,
        expected: { target: 'Q3:down/downlink dropped>0, dropRatio 1–5%, delayed=reordered=0', nonTargetLinks: '0/0/0', targetOtherDirections: '0/0/0', queueOverflowDropped: 0, noRouteDropped: 0 },
        actual: { applied: { profile: PROFILE.profile, params: applied.params, seed: SEED, targets: applied.targets }, windowMs: IMPAIR_MS, target: { link: TARGET_LINK, direction: TARGET_DIR, ...target }, dropRatio, targetOther: { uplink: targetOther }, nonTargetLinks: nonTarget, aggregate: compactPhase(impDelta).aggregate },
        evidence: ['environment.relay.counters.links', 'rounds/R02'], severity: 'blocker', required: true,
      });
    }
    {
      // --- target Q3: loss/concealment moved vs control ---
      const q3 = { r01: aggregateRtpSummary(round1, TARGET_ID), r02: aggregateRtpSummary(round2, TARGET_ID) };
      const q3Peers = ['QA-T1', 'QA-T2', 'QA-Q4', 'QA-Q5'];
      const perStream = q3Peers.map(p => {
        const a = peerRtpSummary(round1, TARGET_ID, p), b = peerRtpSummary(round2, TARGET_ID, p);
        const lostWindow = b?.windowDelta?.packetsLost ?? 0;
        const hidden = (b?.windowDelta?.concealedSamples ?? 0) + (b?.windowDelta?.silentConcealedSamples ?? 0);
        const events = b?.windowDelta?.concealmentEvents ?? 0;
        const lostCum = b && a ? b.packetsLost - a.packetsLost : null;
        const affected = lostWindow > 0 || hidden > 0 || events > 0 || (lostCum ?? 0) > 0;
        return { peer: p, r01: a, r02: b, lostWindow, hiddenWindow: hidden, silentConcealedWindow: b?.windowDelta?.silentConcealedSamples ?? 0, eventsWindow: events, lostCumulativeDelta: lostCum, affected };
      });
      const affectedStreams = perStream.filter(x => x.affected).length;
      const targetLoss = q3.r02.windowDelta.packetsLost > 0 || q3.r02.windowDelta.concealedSamples + q3.r02.windowDelta.silentConcealedSamples > 0 || q3.r02.windowDelta.concealmentEvents > 0;
      const targetAggregateChange = targetLoss && affectedStreams >= 2;
      await env.check({
        id: 'WEB-IMP-003', category: 'rtp', roundId: 'R02',
        name: '目标 Q3 入站 RTP 损伤证据（真实 getStats）：4 条入站流窗口 packetsLost 或 concealed/silentConcealed 或 concealmentEvents 增加；4 条中至少 2 条受影响；packetsReceived 继续增长；累计 packetsLost 是否增加如实记录（FEC/NACK 可修复，不把 packetsLost>0 当唯一证据；relay dropped 计数独立证明注入）',
        ok: targetAggregateChange && q3.r02.windowDelta.packetsReceived > 0,
        expected: { target: 'Q3 all 4 inbound streams', affectedStreamsMin: 2, windowLossOrHidden: '>0', windowPacketsReceived: '>0', cumulativeLostDelta: 'recorded (may be masked by FEC/NACK)' },
        actual: {
          q3: { r01: { ...q3.r01, jitterMs: q3.r01.jitterMs, jbWindowAvgMs: q3.r01.jbWindowAvgMs }, r02: { ...q3.r02, jitterMs: q3.r02.jitterMs, jbWindowAvgMs: q3.r02.jbWindowAvgMs } },
          targetWindow: { packetsLost: q3.r02.windowDelta.packetsLost, concealedSamples: q3.r02.windowDelta.concealedSamples, silentConcealedSamples: q3.r02.windowDelta.silentConcealedSamples, concealmentEvents: q3.r02.windowDelta.concealmentEvents },
          perStream: perStream.map(s => ({ peer: s.peer, ssrc: s.r02?.ssrc ?? null, lostWindow: s.lostWindow, hiddenWindow: s.hiddenWindow, silentConcealedWindow: s.silentConcealedWindow, eventsWindow: s.eventsWindow, lostCumulativeDelta: s.lostCumulativeDelta, affected: s.affected, r01: s.r01 ? { jitterMs: s.r01.jitterMs, jbAvg: s.r01.windowDelta.jitterBufferDelayAvgMs, lost: s.r01.packetsLost, wd: s.r01.windowDelta } : null, r02: s.r02 ? { jitterMs: s.r02.jitterMs, jbAvg: s.r02.windowDelta.jitterBufferDelayAvgMs, lost: s.r02.packetsLost, wd: s.r02.windowDelta } : null })),
          affectedStreams,
        },
        evidence: ['rounds/R01', 'rounds/R02'], severity: 'blocker', required: true,
      });

      // --- non-target 4 clients stay baseline ---
      const nonTargetChecks = nonTargets.map(id => ({ clientId: id, ...baselineIssues(round1, round2, id) }));
      await env.check({
        id: 'WEB-IMP-004', category: 'rtp', roundId: 'R02',
        name: '非目标 4 客户端（T1/T2/Q4/Q5）全部入站流保持基线：累计 packetsLost 不变、窗口 packetsLost=0、jitter 增量<=12ms、窗口 JB 平均增量<=30ms；窗口隐藏 <=1200 样本(25ms) 且 events <=1（允许单次基线抖动缓冲毛刺；校准中目标流为 26.6k–35.7k 隐藏/31–43 事件，分离度约 30–40×）；relay 对其链路零注入（见 WEB-IMP-002）',
        ok: nonTargetChecks.every(x => x.issues.length === 0),
        expected: { clients: nonTargets, perStream: { cumulativePacketsLostDelta: 0, windowPacketsLost: 0, windowHiddenMax: NON_TARGET_HIDDEN_MAX, windowEventsMax: NON_TARGET_EVENTS_MAX, jitterDeltaMax: 12, jbDeltaMax: 30 } },
        actual: { clients: nonTargetChecks, r02PerClient: nonTargets.map(id => ({ clientId: id, streams: inboundRows(round2, id).map(r => ({ ssrc: r.ssrc, packetsLost: r.packetsLost, jitterMs: r.jitterMs, windowDelta: r.windowDelta })) })) },
        evidence: ['rounds/R01', 'rounds/R02'], severity: 'blocker', required: true,
      });
    }
    await env.throwIfFailed();
    env.log(`R02 impairment complete: relay drops only in ${TARGET_LINK}/${TARGET_DIR}; Q3 RTP loss/concealment moved; other 4 clients baseline`);

    // ---------------- R03 recovery ----------------
    const recInfo = {
      profile: 'none', active: false, clearedFrom: 'loss', clearedAt: new Date().toISOString(), recoveryWaitMs: RECOVERY_MS,
      note: 'impairment cleared; clean diagnostics window reset; 8 s recovery wait before R03', counters: null,
    };
    const postClearSample = await resetDiagnosticsWindow(env, all);
    await env.sleep(RECOVERY_MS);
    const round3 = await measureRelayRound(env, {
      roundId: 'R03', phase: 'recovery', present: all, left: [], export: true, impairment: recInfo,
      extra: { label: 'loss cleared + clean diagnostics window + 8 s recovery' },
    });
    rounds.R03 = round3;
    const recEnd = env.relay.counters();
    const recDelta = diffSnapshotCounters(clearedSnap, recEnd);
    Object.assign(recInfo, { counters: compactPhase(recDelta), endedAt: new Date().toISOString() });

    await checkRelayRoundIntegrity(env, { round: round3, present: all, prevRound: round2, phase: 'recovery' });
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
        name: '恢复轮 relay 计数：解除后（R03 测量/导出窗口）全部 10 条链路无新增 drop/delay/reorder；目标 Q3:down/downlink 和其他链路媒体方向继续转发；无队列溢出/无路由丢弃',
        ok: nonZero.length === 0 && allContinue,
        expected: { newImpairmentCounters: 0, allLinksMediaForwarded: true },
        actual: { recoveryWaitMs: RECOVERY_MS, nonZeroLinks: nonZero, mediaForwarded, aggregate: recDelta.aggregate, target: { [TARGET_LINK]: linkDelta(recDelta, TARGET_LINK, TARGET_DIR) } },
        evidence: ['environment.relay.counters.links', 'rounds/R03'], severity: 'blocker', required: true,
      });
    }
    {
      const q3 = { r01: aggregateRtpSummary(round1, TARGET_ID), r02: aggregateRtpSummary(round2, TARGET_ID), r03: aggregateRtpSummary(round3, TARGET_ID) };
      const postClear = postClearCumulativeCheck(round3, postClearSample, all, { maxResidualConcealedSamples: RESIDUAL_CONCEALED_MAX, maxResidualEvents: RESIDUAL_EVENTS_MAX });
      const perClient = {};
      let cleanOk = true, growthOk = true, masterOk = true;
      for (const id of all) {
        const rows = inboundRows(round3, id);
        const wdLost = rows.reduce((n, r) => n + (r.windowDelta?.packetsLost || 0), 0);
        const wdHidden = rows.reduce((n, r) => n + (r.windowDelta?.concealedSamples || 0) + (r.windowDelta?.silentConcealedSamples || 0), 0);
        const wdEvents = rows.reduce((n, r) => n + (r.windowDelta?.concealmentEvents || 0), 0);
        const wdPackets = rows.reduce((n, r) => n + (r.windowDelta?.packetsReceived || 0), 0);
        if (wdLost !== 0 || wdHidden > RESIDUAL_CONCEALED_MAX || wdEvents > RESIDUAL_EVENTS_MAX) cleanOk = false;
        if (!(wdPackets > 0)) growthOk = false;
        const c1 = round1.clients.find(c => c.id === id), c3 = round3.clients.find(c => c.id === id);
        const ratio = c1?.signal?.meanRms > 0 && c3?.signal?.meanRms != null ? r2(c3.signal.meanRms / c1.signal.meanRms) : null;
        const m = c3?.signal || {};
        const mc = masterContinuity(m, c1?.signal);
        if (!mc.ok) masterOk = false;
        perClient[id] = { r03: { wdPackets, wdLost, wdHidden, wdEvents, meanRms: m.meanRms, silentWindows: m.silentWindows, peak: m.peak, windows: m.windows }, r01MeanRms: c1?.signal?.meanRms ?? null, meanRmsRatioToControl: ratio, master: mc, masterOk: mc.ok };
      }
      // Compare R03 cumulative values with the clean post-clear diagnostics sample
      // (R02 round data was captured before the R02 export tail; the post-clear
      // sample is the true end-of-impairment cumulative value).
      const q3CumulativeLost = { r02Round: q3.r02.packetsLost, r03: q3.r03.packetsLost, postClear: (postClearSample.perClient[TARGET_ID]?.inbound || []).reduce((n, r) => n + (r.packetsLost || 0), 0) };
      const cumOk = postClear.ok;
      const r03Clean = q3.r03.windowDelta.packetsLost === 0 && q3.r03.windowDelta.packetsReceived > 0;
      await env.check({
        id: 'WEB-IMP-006', category: 'rtp', roundId: 'R03',
        name: '恢复轮连续性：全部 5 客户端窗口 packetsLost=0、packetsReceived>0；Q3 窗口隐藏 <=1200 样本(25ms)、事件 <=1（解除后残余尾部/单次基线毛刺；无新丢包）；清理后诊断样本→R03 全部流累计 packetsLost 不变、concealed/silent 增量 <=1200 样本、events 增量 <=1，且 packetsReceived 继续增长；全部客户端 master 20×150ms 至少 10 个可听窗口、meanRms>0.02、peak<1.0、meanRms>=0.65×控制轮、可听窗口>=控制轮-3（语音间隙刺激下静默窗口如实记录）；4 路由/上下文/连接正常（WEB-IMP-010..013）',
        ok: cleanOk && growthOk && masterOk && cumOk && r03Clean,
        expected: { allClients: { windowPacketsLost: 0, windowPacketsReceived: '>0' }, q3WindowHidden: `<=${RESIDUAL_CONCEALED_MAX} samples and <=${RESIDUAL_EVENTS_MAX} event (tail tolerance)`, postClearCumulative: `no new packetsLost; concealed/silent increase <=${RESIDUAL_CONCEALED_MAX}, events <=${RESIDUAL_EVENTS_MAX}; packetsReceived grows`, masterContinuity: '20 windows; >=10 audible; meanRms>0.02; peak<1.0; meanRms>=0.65×R01 and audible windows>=R01-3 (speech-gap stimulus)' },
        actual: { q3: { r01: { windowDelta: q3.r01.windowDelta, cumulative: q3.r01.cumulative, packetsLost: q3.r01.packetsLost }, r02: { windowDelta: q3.r02.windowDelta, cumulative: q3.r02.cumulative, packetsLost: q3.r02.packetsLost }, r03: { windowDelta: q3.r03.windowDelta, cumulative: q3.r03.cumulative, packetsLost: q3.r03.packetsLost }, jitterMs: { r01: q3.r01.jitterMs, r02: q3.r02.jitterMs, r03: q3.r03.jitterMs }, jbWindowAvgMs: { r01: q3.r01.jbWindowAvgMs, r02: q3.r02.jbWindowAvgMs, r03: q3.r03.jbWindowAvgMs } }, q3CumulativeLost, postClear, perClient },
        evidence: ['rounds/R01', 'rounds/R02', 'rounds/R03'], severity: 'blocker', required: true,
      });
    }
    await env.throwIfFailed();
    env.log('R03 recovery complete');

    // ---------------- R90 after-release ----------------
    const leave = await env.leaveAll();
    const gc = await env.gcAudit({ label: 'WEB-E2E-09 after final all-client leave' });
    const round90 = await env.measureRound({
      roundId: 'R90', phase: 'after-release', present: [], left: all, export: true, sample: { master: false },
      impairment: { profile: 'none', active: false, note: 'after all-client leave; relay forwards no media' },
      extra: { label: 'after final all-client leave: release counters, GC audit, real export from closed/idle state' },
    });
    rounds.R90 = round90;
    const releaseResult = await checkReleaseRound(env, round90, { present: [], left: all, gc, leave });
    await env.throwIfFailed();

    // ---------------- coverage / structure ----------------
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
        && labels.filter(l => l.phase === 'control').length === 1 && labels.filter(l => l.phase === 'impairment').length === 1
        && labels.filter(l => l.phase === 'recovery').length === 1 && labels.filter(l => l.phase === 'after-release').length === 1
        && env.result.rounds.every(r => r.clients.length === 5)
        && releaseResult.failed === 0 && env.relay.isActive() === false;
      await env.check({
        id: 'WEB-RUN-002', category: 'lifecycle', roundId: null,
        name: '场景 WEB-E2E-09 结构完整：R01 control → R02 impairment → R03 recovery → R90 after-release，每轮 5 客户端；仅 Q3 downlink 被损伤并在 R03 前解除；最终 leave/GC/导出/释放断言执行；relay 非 active',
        ok, expected: { rounds: ['R01:control', 'R02:impairment', 'R03:recovery', 'R90:after-release'], clientsPerRound: 5, relayActiveAtEnd: false, releaseAssertionsFailed: 0 },
        actual: { labels, exportArtifacts: env.result.artifacts.filter(a => a.kind === 'diagnostics').length, releaseAssertionsFailed: releaseResult.failed, relay: env.relay.impairmentSnapshot() },
        evidence: ['rounds/R01', 'rounds/R02', 'rounds/R03', 'rounds/R90', 'environment.relay'], severity: 'blocker', required: true,
      });
      await env.throwIfFailed();
    }
    env.log(`WEB-E2E-09 completed: rounds=${env.result.rounds.length}, exports=${env.exportList.filter(e => e.ok).length}/${env.exportList.length}`);
  },
};
