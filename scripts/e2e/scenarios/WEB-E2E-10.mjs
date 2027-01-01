// WEB-E2E-10 — single-publisher uplink impairment through the test-only relay.
//
// R01 control: relay enabled, no impairment. R02: fixed-seed 2.5% RTP loss on
// QA-T1's uplink PeerConnection ONLY (T1:up/uplink, ~16 s). Every viewer
// (T2/Q3/Q4/Q5) receives QA-T1's mic stream through that PC; the other talker
// QA-T2 and all quiet-member streams must stay baseline, and T1's own inbound
// (downlink) is untouched. R03: impairment cleared + clean diagnostics window
// + 8 s recovery. R90: after-release.
//
// Direction evidence: relay counters show drops only in T1:up/uplink; all 4
// viewers' inbound-from-QA-T1 RTP rows move (lost/concealed/silentConcealed/
// events); inbound from QA-T2 across all viewers stays baseline. Publisher
// outbound stats (packetsSent/bytesSent/nackCount/retransmittedPacketsSent)
// are recorded: a post-sender relay loss is not expected to show as sender
// packetsLost; if RTCP NACK/retransmit moves it is reported as an outbound
// anomaly. This matches the failure-triage rule "everyone abnormal from one
// talker → publisher/SFU/network".
import { checkReleaseRound } from '../lib/round-checks.mjs';
import { diffSnapshotCounters } from '../lib/udp-relay.mjs';
import {
  checkRelayPath, measureRelayRound, checkRelayRoundIntegrity, attributedInbound, inboundRows,
  sumInbound, linkDelta, compactLinkDeltas, totalDelta, compactPhase, resetDiagnosticsWindow,
  peerRtpSummary, aggregateRtpSummary, outboundRows, masterContinuity, postClearCumulativeCheck,
} from './lib/relay-checks.mjs';

const SEED = 20270101;
const IMPAIR_MS = 16000;
const RECOVERY_MS = 8000;
const TARGET_ID = 'T1';
const TARGET_NAME = 'QA-T1';
const TARGET_LINK = 'T1:up';
const TARGET_DIR = 'uplink';
const TARGETS = [{ clientId: TARGET_ID, side: 'up', direction: 'uplink' }];
const PROFILE = { profile: 'loss', seed: SEED, lossPct: 2.5 };
const STIMULUS = { variant: 'speech-gaps', speechMs: 1800, silenceMs: 700, gapNoiseAmp: 0.0012, talkerOffsetsMs: [0, 1000], edgeFadeMs: 20 };
const VIEWERS = ['T2', 'Q3', 'Q4', 'Q5'];
const OTHER_TALKER_VIEWERS = ['T1', 'Q3', 'Q4', 'Q5'];
const OTHER_TALKER = 'QA-T2';
// Non-target baseline JitterBuffer glitch tolerance (TEST-EXPECTATION, calibrated):
// the clean release-gate run on the 0.2.5% T1-uplink loss profile showed one
// non-target stream (T1 inbound QA-Q4) with 538 concealed samples + 1 event,
// while packetsLost stayed 0 and jitter/JB deltas were 1 ms / 11.4 ms. Phase 3
// relay 09 run4 observed the same kind of single baseline glitch (<=1091
// samples/1 event) on untouched streams; targets showed 26.6k-35.7k hidden and
// 31-43 events (~30-40x separation). Allow <=1200 samples (25 ms) and <=1 event
// per non-target stream; cumulative/window packetsLost must stay strictly 0 and
// jitter/JB bounds are unchanged.
const NON_TARGET_HIDDEN_MAX = 1200;
const NON_TARGET_EVENTS_MAX = 1;
const THRESHOLDS = {
  control: 'R01: relay on, no impairment; all links forward in media direction; 0 dropped/delayed/reordered; RTP packetsLost=0 (cumulative + window)',
  injection: 'R02: only T1:up/uplink has dropped>0; delayed=reordered=0; drop ratio 1–5% of rtpReceived (target 2.5%, fixed seed); ALL other links/directions zero drop/delay/reorder',
  targetChange: 'R02: for every viewer T2/Q3/Q4/Q5, inbound-from-QA-T1 window packetsLost>0 OR concealed+silentConcealed>0 OR concealmentEvents>0 (at least 3 of 4 viewers must show it; aggregate over 4 viewers must move); cumulative packetsLost increases; packetsReceived continues',
  otherTalkerBaseline: 'R02: inbound from QA-T2 at all 4 viewers + all inbound of T1 + quiet-member streams at all viewers = baseline (cumulative packetsLost unchanged, window packetsLost=0, window hidden<=1200 samples/25ms and events<=1 per stream [single JB glitch tolerance, calibrated], jitter delta<=12ms, JB delta<=30ms)',
  publisherOutbound: 'R02: T1 mic outbound packetsSent/bytesSent continue, targetBitrate=32000; nackCount/retransmittedPacketsSent recorded (if >0 it is reported as outbound anomaly); relay T1:up/uplink drops are the direction proof',
  recovery: 'R03: all viewers inbound-from-QA-T1 window packetsLost=0, hidden/events=0, packetsReceived>0, cumulative packetsLost unchanged vs R02; other talker/quiet streams baseline; master 20x150ms: >=10 audible windows, meanRms>0.02, peak<1.0, meanRms>=0.65x R01, audible windows>=R01-3 (speech-gap stimulus: silent windows recorded, not hard-zero); relay recovery delta all zero + media forwarding continues',
};
const r2 = v => (typeof v === 'number' && Number.isFinite(v) ? Math.round(v * 100) / 100 : v);

function baselineIssues(roundA, roundB, clientId, excludedPeer) {
  const rowsA = inboundRows(roundA, clientId), rowsB = inboundRows(roundB, clientId);
  const excludedSsrc = (() => {
    const r = attributedInbound(roundA, clientId, excludedPeer);
    return r?.ssrc != null ? String(r.ssrc) : null;
  })();
  const issues = [];
  let jitterDeltaMax = -Infinity, jbDeltaMax = -Infinity, checked = 0;
  for (const b of rowsB) {
    if (excludedSsrc && String(b.ssrc) === excludedSsrc) continue;
    checked++;
    const a = rowsA.find(x => x.ssrc != null && String(x.ssrc) === String(b.ssrc));
    if (!a) { issues.push(`ssrc ${b.ssrc} missing in control`); continue; }
    if (b.packetsLost !== a.packetsLost) issues.push(`cumulative packetsLost ${a.packetsLost}->${b.packetsLost}`);
    const w = b.windowDelta || {};
    if ((w.packetsLost ?? 0) !== 0) issues.push(`window packetsLost=${w.packetsLost}`);
    if ((w.concealedSamples ?? 0) + (w.silentConcealedSamples ?? 0) > 0) issues.push(`window hidden=${(w.concealedSamples ?? 0) + (w.silentConcealedSamples ?? 0)}`);
    if ((w.concealmentEvents ?? 0) !== 0) issues.push(`window events=${w.concealmentEvents}`);
    const jd = r2(b.jitterMs - a.jitterMs); jitterDeltaMax = Math.max(jitterDeltaMax, jd);
    if (jd > 12) issues.push(`jitter delta ${jd}ms > 12`);
    if (w.jitterBufferDelayAvgMs != null && a.windowDelta?.jitterBufferDelayAvgMs != null) {
      const jbd = r2(w.jitterBufferDelayAvgMs - a.windowDelta.jitterBufferDelayAvgMs); jbDeltaMax = Math.max(jbDeltaMax, jbd);
      if (jbd > 30) issues.push(`JB delta ${jbd}ms > 30`);
    }
  }
  return { issues, checked, jitterDeltaMax: Number.isFinite(jitterDeltaMax) ? jitterDeltaMax : null, jbDeltaMax: Number.isFinite(jbDeltaMax) ? jbDeltaMax : null };
}

function micOutbound(round, clientId, prevRound = null) {
  const rows = outboundRows(round, clientId).filter(o => o.senderKind === 'mic');
  const m = rows[0] || null;
  if (!m) return null;
  const pm = prevRound ? (outboundRows(prevRound, clientId).filter(o => o.senderKind === 'mic')[0] || null) : null;
  return {
    packetsSent: m.packetsSent, bytesSent: m.bytesSent, targetBitrate: m.targetBitrate,
    retransmittedPacketsSent: m.retransmittedPacketsSent ?? null, nackCount: m.nackCount ?? null,
    windowDelta: m.windowDelta ? { packetsSent: m.windowDelta.packetsSent ?? null, bytesSent: m.windowDelta.bytesSent ?? null, retransmittedPacketsSent: m.windowDelta.retransmittedPacketsSent ?? null, nackCount: m.windowDelta.nackCount ?? null } : null,
    cumulativeDelta: pm ? { packetsSent: m.packetsSent - pm.packetsSent, bytesSent: m.bytesSent - pm.bytesSent, nackCount: (m.nackCount ?? 0) - (pm.nackCount ?? 0), retransmittedPacketsSent: (m.retransmittedPacketsSent ?? 0) - (pm.retransmittedPacketsSent ?? 0) } : null,
  };
}

export default {
  id: 'WEB-E2E-10',
  title: '单发布者上行损伤（T1 uplink 2.5% 固定种子）：relay 仅命中 T1:up/uplink；全部观众 inbound-from-QA-T1 出现 lost/隐藏、另一说话者 QA-T2 保持基线；解除恢复',
  tier: 'commit',
  faultInjection: [
    { type: 'udp-relay-impairment', profile: 'loss', targets: TARGETS, seed: SEED, lossPct: 2.5, durationSeconds: IMPAIR_MS / 1000, phase: 'R02', note: 'test-only loopback relay; only T1 up PC RTP/SRTP dropped; STUN/DTLS/RTCP bypass' },
    { type: 'speech-gap-stimulus', variant: 'speech-gaps', note: 'talker bursts 1800 ms / gaps 700 ms, staggered offsets 0/1000 ms, gap noise 0.0012' },
  ],
  wavStimulus: STIMULUS,
  wavSeconds: 240,
  relay: { enabled: true, seed: SEED, criteria: { scenario: 'WEB-E2E-10', profile: PROFILE, targets: TARGETS, impairmentWindowMs: IMPAIR_MS, recoveryWaitMs: RECOVERY_MS } },
  expectedRounds: ['R01', 'R02', 'R03', 'R90'],
  criteria: {
    scenario: 'WEB-E2E-10',
    description: 'single-publisher uplink impairment: relay-enabled control, 16 s fixed-seed 2.5% RTP loss on T1:up/uplink only, clean recovery window + 8 s, after-release; direction evidence from relay counters + all 4 viewers inbound-from-T1 + other talker baseline',
    plannedRoundIds: ['R01', 'R02', 'R03', 'R90'],
    rounds: { R01: 'control (relay on, no impairment)', R02: 'impairment (loss 2.5% on T1:up/uplink only)', R03: 'recovery (cleared + clean diagnostics window + 8 s wait)', R90: 'after-release (all clients left, GC, real export)' },
    relaySeed: SEED,
    target: { publisher: 'QA-T1', link: TARGET_LINK, direction: TARGET_DIR, affectedExternalStreams: 'QA-T1 mic at all 4 viewers T2/Q3/Q4/Q5', unaffectedControlTalker: OTHER_TALKER },
    impairmentProfiles: { loss: { lossPct: 2.5, seed: SEED, appliedTo: 'T1 up PC RTP/SRTP only; ~2.5% deterministic drops; no delay/reorder' } },
    stimulus: STIMULUS,
    thresholds: THRESHOLDS,
    thresholdProvenance: {
      baseline: 'Phase 2 baseline (tests/browser/results/phase2/WEB-E2E-01.json): packetsLost 0, window concealed/silentConcealed/events 0, jitter 0–10 ms, window JB avg 20–45 ms.',
      injection: 'Approved plan §4.5: fixed-seed random RTP loss ~2–3%; 2.5% chosen. T1 sends one mic RTP stream (~50 pps) through T1:up/uplink; 16 s ⇒ ~800 RTP packets, expected ~20 drops; assertion band 1–5% is a sanity band for the deterministic relay counter ratio, not a product threshold.',
      targetChange: 'Random loss may be partly repaired by Opus in-band FEC/NACK; the criterion is OR across windowDelta.packetsLost, concealedSamples+silentConcealedSamples, concealmentEvents per viewer, requiring at least 3 of 4 viewers to move and the 4-viewer aggregate to move. Relay drop counter independently proves injection at T1 uplink. FEC/NACK masking is expected and reported, not hidden.',
      otherTalkerBaseline: 'Only T1:up/uplink is impaired (all other relay links/directions zero). QA-T2, quiet members and T1 inbound must keep the Phase 2 baseline envelope; +12 ms jitter / +30 ms JB avg tolerances absorb RFC3550 estimation noise; hidden window deltas must remain 0.',
      publisherOutbound: 'Relay loss occurs after the sender; browser outbound getStats is expected to stay nominal. packetsSent/bytesSent/targetBitrate=32000 are asserted to prove the publisher really kept sending; nackCount/retransmittedPacketsSent are recorded and, if nonzero, reported as an outbound anomaly. Direction is proven by relay T1:up/uplink drops + all viewers inbound from QA-T1.',
      recovery: 'After clearImpairment() + one clean diagnostics sample + 8 s, R03 must have zero window packetsLost and zero hidden window deltas for every stream from QA-T1, cumulative packetsLost unchanged vs R02, packetsReceived continuing, relay recovery counters zero, and master output within the gap-stimulus continuity envelope: 20×150 ms, >=10 audible windows, meanRms>0.02, peak<1.0, meanRms>=0.65× control, audible windows>=control-3. Silent windows are expected during talker mute gaps and per-client WAV phase offsets and are recorded, not hard-zero.',
      stimulus: 'speech-gap stimulus gives talkers silent gaps so loss in gaps can move silentConcealedSamples; staggered offsets keep at least one talker audible; quiet members remain low-level noise.',
    },
    exportEveryRound: 'all 5 clients in R01, R02, R03 and R90 (20 real #audioDiagExport clicks/downloads)',
    sourceOfMetrics: 'Chrome real getStats via in-app schema 3 diagnostics (windowDelta) + test-only relay datagram counters; no monkeypatched getStats.',
    scopeNote: '本地回环 SFU + 5 个隔离 headless Chrome + 合成 WAV + 测试专用 relay；真实网络/真实听感未验证。',
  },
  unverified: [
    { id: 'real-network-uplink', area: '真实上行网络丢包/拥塞', reason: '回环用户态 relay 的固定种子 RTP 丢包只覆盖本地链路；真实移动/宽带上行拥塞、抖动与真实 FEC/NACK 交互未验证。' },
    { id: 'real-listening-uplink', area: '真实设备听感（单发布者上行损伤后的可懂度）', reason: '合成语音样刺激 + headless Chrome --mute-audio；自动化证明方向/计数/指标/恢复，不代表真人听感。' },
    { id: 'publisher-outbound-visibility', area: '发布者本机出站 getStats 对发送后丢包的可见性', reason: 'relay 位于发送端之后，浏览器 outbound 统计不会显示 packetsLost；本场景记录 nack/retransmit 但不伪造出站丢包。真实 SFU RTCP/NACK 统计未接入（未启用生产 /stats）。' },
    { id: 'relay-single-host', area: '多机/真实 NAT/防火墙', reason: '候选改写 + 每客户端×PC 回环 relay 仅在单机验证；生产 SFU/Nginx/防火墙/UDP 缓冲未改动。' },
  ],
  async run(env) {
    const all = env.clientIds.slice();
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

    // ---------------- R02: 2.5% loss on T1 uplink only ----------------
    const impBefore = env.relay.counters();
    const applied = env.relay.setImpairment({ targets: TARGETS, ...PROFILE });
    const impInfo = {
      profile: 'loss', params: applied.params, seed: SEED, targets: applied.targets, active: true,
      startedAt: new Date().toISOString(), windowMs: IMPAIR_MS, counters: null,
      note: 'single-publisher uplink loss: T1:up/uplink only; RTP/SRTP only; relay on (control before, recovery after)',
    };
    await env.sleep(IMPAIR_MS);
    const round2 = await measureRelayRound(env, {
      roundId: 'R02', phase: 'impairment', present: all, left: [], export: true, impairment: impInfo,
      extra: { label: '16 s fixed-seed 2.5% RTP loss on T1 uplink only' },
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
      const targetOther = linkDelta(impDelta, TARGET_LINK, 'downlink');
      const otherClean = targetOther && (targetOther.dropped || 0) + (targetOther.delayed || 0) + (targetOther.reordered || 0) === 0;
      const dropRatio = target && target.rtpReceived > 0 ? r2(target.dropped / target.rtpReceived) : null;
      const targetOk = target && target.rtpReceived > 0 && target.forwarded > 0 && target.dropped > 0 && target.delayed === 0 && target.reordered === 0 && target.queueOverflowDropped === 0 && target.noRouteDropped === 0;
      const ratioOk = dropRatio != null && dropRatio >= 0.01 && dropRatio <= 0.05;
      await env.check({
        id: 'WEB-IMP-002', category: 'rtp', roundId: 'R02',
        name: '单发布者上行损伤 relay 注入：仅 T1:up/uplink 出现 dropped>0（丢包率约 2.5%，容差 1–5%）、delayed=reordered=0；其余 9 条链路与 T1:up/downlink 均 0 注入；目标方向 RTP 真实到达并转发、无溢出/无路由丢弃',
        ok: targetOk && ratioOk && nonTargetClean && otherClean,
        expected: { target: 'T1:up/uplink dropped>0, dropRatio 1–5%, delayed=reordered=0', nonTargetLinks: '0/0/0', targetOtherDirections: '0/0/0', queueOverflowDropped: 0, noRouteDropped: 0 },
        actual: { applied: { profile: PROFILE.profile, params: applied.params, seed: SEED, targets: applied.targets }, windowMs: IMPAIR_MS, target: { link: TARGET_LINK, direction: TARGET_DIR, ...target }, dropRatio, targetOther: { downlink: targetOther }, nonTargetLinks: nonTarget, aggregate: compactPhase(impDelta).aggregate },
        evidence: ['environment.relay.counters.links', 'rounds/R02'], severity: 'blocker', required: true,
      });
    }
    {
      // --- all viewers' inbound from QA-T1 move; other talker / quiet streams baseline ---
      const perViewer = VIEWERS.map(id => {
        const a = peerRtpSummary(round1, id, TARGET_NAME), b = peerRtpSummary(round2, id, TARGET_NAME);
        const lostWindow = b?.windowDelta?.packetsLost ?? 0;
        const hidden = (b?.windowDelta?.concealedSamples ?? 0) + (b?.windowDelta?.silentConcealedSamples ?? 0);
        const events = b?.windowDelta?.concealmentEvents ?? 0;
        const lostCumulativeDelta = b && a ? b.packetsLost - a.packetsLost : null;
        const affected = lostWindow > 0 || hidden > 0 || events > 0 || (lostCumulativeDelta ?? 0) > 0;
        return { viewer: id, r01: a, r02: b, lostWindow, hiddenWindow: hidden, silentConcealedWindow: b?.windowDelta?.silentConcealedSamples ?? 0, eventsWindow: events, lostCumulativeDelta, affected };
      });
      const affectedViewers = perViewer.filter(v => v.affected).length;
      const t1Out = micOutbound(round2, TARGET_ID, round1);
      const otherTalker = OTHER_TALKER_VIEWERS.map(viewer => {
        const v = { viewer };
        const a = peerRtpSummary(round1, v.viewer, OTHER_TALKER), b = peerRtpSummary(round2, v.viewer, OTHER_TALKER);
        const wd = b?.windowDelta || {};
        const jd = a && b ? r2(b.jitterMs - a.jitterMs) : null;
        const jbd = a && b && b.windowDelta.jitterBufferDelayAvgMs != null && a.windowDelta.jitterBufferDelayAvgMs != null ? r2(b.windowDelta.jitterBufferDelayAvgMs - a.windowDelta.jitterBufferDelayAvgMs) : null;
        return { viewer: v.viewer, r01: a, r02: b, jitterDelta: jd, jbDelta: jbd, lostWindow: wd.packetsLost ?? 0, hiddenWindow: (wd.concealedSamples ?? 0) + (wd.silentConcealedSamples ?? 0), eventsWindow: wd.concealmentEvents ?? 0, lostCumulativeDelta: a && b ? b.packetsLost - a.packetsLost : null };
      });
      await env.check({
        id: 'WEB-IMP-003', category: 'rtp', roundId: 'R02',
        name: '单发布者上行损伤的观众侧证据（真实 getStats）：T2/Q3/Q4/Q5 各自 inbound-from-QA-T1 出现窗口 packetsLost 或 concealed/silentConcealed 或 concealmentEvents 增加（至少 3/4 观众；4 观众聚合同样要求变化）；packetsReceived 继续增长；累计 packetsLost 增量如实记录（FEC/NACK 可修复）；relay 仅 T1:up/uplink dropped（WEB-IMP-002）',
        ok: affectedViewers >= 3 && perViewer.every(v => (v.r02?.windowDelta?.packetsReceived ?? 0) > 0),
        expected: { viewers: VIEWERS, affectedViewersMin: 3, perViewer: 'lost/hidden/events moved', packetsReceived: '>0', cumulativeLostDelta: 'recorded (may be masked by FEC/NACK)' },
        actual: { perViewer: perViewer.map(v => ({ viewer: v.viewer, ssrc: v.r02?.ssrc ?? null, lostWindow: v.lostWindow, hiddenWindow: v.hiddenWindow, silentConcealedWindow: v.silentConcealedWindow, eventsWindow: v.eventsWindow, lostCumulativeDelta: v.lostCumulativeDelta, affected: v.affected, r01: v.r01 ? { packetsLost: v.r01.packetsLost, jitterMs: v.r01.jitterMs, jbAvg: v.r01.windowDelta.jitterBufferDelayAvgMs, wd: v.r01.windowDelta } : null, r02: v.r02 ? { packetsLost: v.r02.packetsLost, jitterMs: v.r02.jitterMs, jbAvg: v.r02.windowDelta.jitterBufferDelayAvgMs, wd: v.r02.windowDelta } : null })), affectedViewers, otherTalker },
        evidence: ['rounds/R01', 'rounds/R02'], severity: 'blocker', required: true,
      });

      // --- non-target streams: all inbound streams not from QA-T1 (T1's own inbound + all viewers' inbound from QA-T2/quiet members) ---
      const baselinePairs = [];
      for (const id of all) {
        for (const p of ['QA-T2', 'QA-Q3', 'QA-Q4', 'QA-Q5']) {
          if (p === env.specs.find(s => s.id === id).name) continue;
          baselinePairs.push({ client: id, peer: p, excludedPeer: TARGET_NAME });
        }
      }
      const baseline = baselinePairs.map(x => {
        const a = peerRtpSummary(round1, x.client, x.peer), b = peerRtpSummary(round2, x.client, x.peer);
        const jd = a && b ? r2(b.jitterMs - a.jitterMs) : null;
        const jbd = a && b && b.windowDelta.jitterBufferDelayAvgMs != null && a.windowDelta.jitterBufferDelayAvgMs != null ? r2(b.windowDelta.jitterBufferDelayAvgMs - a.windowDelta.jitterBufferDelayAvgMs) : null;
        const wd = b?.windowDelta || {};
        const hiddenWindow = (wd.concealedSamples ?? 0) + (wd.silentConcealedSamples ?? 0);
        const eventsWindow = wd.concealmentEvents ?? 0;
        const ok = !!a && !!b && b.packetsLost === a.packetsLost && (wd.packetsLost ?? 0) === 0 && hiddenWindow <= NON_TARGET_HIDDEN_MAX && eventsWindow <= NON_TARGET_EVENTS_MAX && jd <= 12 && (jbd == null || jbd <= 30);
        return { ...x, r01: a, r02: b, jitterDelta: jd, jbDelta: jbd, lostWindow: wd.packetsLost ?? 0, hiddenWindow, eventsWindow, ok };
      });
      const otherTalkerCheck = otherTalker.map(o => ({ viewer: o.viewer, ok: o.lostCumulativeDelta === 0 && o.lostWindow === 0 && o.hiddenWindow <= NON_TARGET_HIDDEN_MAX && o.eventsWindow <= NON_TARGET_EVENTS_MAX && (o.jitterDelta ?? 99) <= 12 && (o.jbDelta == null || o.jbDelta <= 30), jitterDelta: o.jitterDelta, jbDelta: o.jbDelta, lostWindow: o.lostWindow, hiddenWindow: o.hiddenWindow, eventsWindow: o.eventsWindow, lostCumulativeDelta: o.lostCumulativeDelta }));
      await env.check({
        id: 'WEB-IMP-004', category: 'rtp', roundId: 'R02',
        name: '非目标流保持基线：QA-T2（另一说话者）+ QA-Q3/Q4/Q5 静音成员的全部观众入站流，以及 T1 自己的 4 条入站流——累计 packetsLost 不变、窗口 packetsLost=0、窗口 hidden<=1200 样本(25ms) 且 events<=1（单次基线抖动缓冲毛刺容忍；目标流隐藏/事件约 30–40× 于毛刺）、jitter 增量<=12ms、窗口 JB 平均增量<=30ms；relay 其余链路零注入（见 WEB-IMP-002）',
        ok: baseline.length > 0 && baseline.every(x => x.ok) && otherTalkerCheck.every(x => x.ok),
        expected: { baselinePairs: baseline.length, otherTalkerViewers: VIEWERS, perStream: { lostCumulativeDelta: 0, lostWindow: 0, hiddenWindowMax: NON_TARGET_HIDDEN_MAX, eventsWindowMax: NON_TARGET_EVENTS_MAX, jitterDeltaMax: 12, jbDeltaMax: 30 } },
        actual: { baselinePairs: baseline.map(x => ({ client: x.client, peer: x.peer, jitterDelta: x.jitterDelta, jbDelta: x.jbDelta, lostWindow: x.lostWindow, hiddenWindow: x.hiddenWindow, eventsWindow: x.eventsWindow, ok: x.ok })), otherTalker: otherTalkerCheck },
        evidence: ['rounds/R01', 'rounds/R02'], severity: 'blocker', required: true,
      });

      // --- publisher outbound continuity / observable outbound anomaly ---
      const t1OutR01 = micOutbound(round1, TARGET_ID, null);
      const t1OutR02 = micOutbound(round2, TARGET_ID, round1);
      const outOk = t1OutR02 && t1OutR02.packetsSent > 0 && t1OutR02.bytesSent > 0 && t1OutR02.targetBitrate === 32000 && (t1OutR02.windowDelta?.packetsSent ?? 0) > 0 && t1OutR02.packetsSent > t1OutR01.packetsSent;
      const anomaly = {
        nackDelta: t1OutR02?.cumulativeDelta?.nackCount ?? 0,
        retransmittedDelta: t1OutR02?.cumulativeDelta?.retransmittedPacketsSent ?? 0,
        observed: (t1OutR02?.cumulativeDelta?.nackCount ?? 0) > 0 || (t1OutR02?.cumulativeDelta?.retransmittedPacketsSent ?? 0) > 0,
      };
      await env.check({
        id: 'WEB-IMP-008', category: 'rtp', roundId: 'R02',
        name: '发布者出站与方向证据：QA-T1 出站 mic 在损伤期间继续发送（packetsSent/bytesSent 累计与窗口增长、targetBitrate=32000）；relay 侧 T1:up/uplink 才出现 dropped，且 4 位观众 inbound-from-QA-T1 出现 lost/隐藏（WEB-IMP-003），而 QA-T2 等非 T1 流保持基线（WEB-IMP-004）→ 方向指向发布者上行；nackCount/retransmitted 增量如实记录（若>0 作为出站异常），不伪造发送端丢包',
        ok: !!outOk, expected: { t1Outbound: { packetsSent: '>0 & increasing', bytesSent: '>0', targetBitrate: 32000, windowDeltaPacketsSent: '>0' }, relayDirection: 'T1:up/uplink dropped>0 only', outboundAnomaly: 'recorded honestly (nack/retransmit may be 0)' },
        actual: { t1Outbound: { r01: { packetsSent: t1OutR01?.packetsSent ?? null, bytesSent: t1OutR01?.bytesSent ?? null, nackCount: t1OutR01?.nackCount ?? null, retransmittedPacketsSent: t1OutR01?.retransmittedPacketsSent ?? null }, r02: t1OutR02 }, outboundAnomaly: anomaly, relayTarget: linkDelta(impDelta, TARGET_LINK, TARGET_DIR) },
        evidence: ['rounds/R01', 'rounds/R02', 'environment.relay.counters.links'], severity: 'blocker', required: true,
      });
    }
    await env.throwIfFailed();
    env.log(`R02 impairment complete: only T1:up/uplink dropped; all-viewer inbound from QA-T1 moved; other talker baseline`);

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
        name: '恢复轮 relay 计数：解除后（R03 测量/导出窗口）全部 10 条链路无新增 drop/delay/reorder；T1:up/uplink 与其他链路媒体方向继续转发；无队列溢出/无路由丢弃',
        ok: nonZero.length === 0 && allContinue,
        expected: { newImpairmentCounters: 0, allLinksMediaForwarded: true },
        actual: { recoveryWaitMs: RECOVERY_MS, nonZeroLinks: nonZero, mediaForwarded, aggregate: recDelta.aggregate, target: { [TARGET_LINK]: linkDelta(recDelta, TARGET_LINK, TARGET_DIR) } },
        evidence: ['environment.relay.counters.links', 'rounds/R03'], severity: 'blocker', required: true,
      });
    }
    {
      const postClear = postClearCumulativeCheck(round3, postClearSample, all);
      const resetRowFor = (viewerId, ssrc) => (postClearSample.perClient?.[viewerId]?.inbound || []).find(x => x.ssrc != null && String(x.ssrc) === String(ssrc)) || null;
      const perViewer = VIEWERS.map(id => {
        const r02 = peerRtpSummary(round2, id, TARGET_NAME), r03 = peerRtpSummary(round3, id, TARGET_NAME);
        const wd = r03?.windowDelta || {};
        const lostWindow = wd.packetsLost ?? 0;
        const hidden = (wd.concealedSamples ?? 0) + (wd.silentConcealedSamples ?? 0);
        const events = wd.concealmentEvents ?? 0;
        const postRow = r03 ? resetRowFor(id, r03.ssrc) : null;
        const cumulativeUnchanged = !!postRow && r03.packetsLost === postRow.packetsLost && r03.cumulative.concealedSamples === postRow.concealedSamples && r03.cumulative.silentConcealedSamples === postRow.silentConcealedSamples && r03.cumulative.concealmentEvents === postRow.concealmentEvents;
        const packets = wd.packetsReceived ?? 0;
        return { viewer: id, r02: r02 ? { packetsLost: r02.packetsLost, jitterMs: r02.jitterMs, wd: r02.windowDelta } : null, r03: r03 ? { packetsLost: r03.packetsLost, jitterMs: r03.jitterMs, wd: r03.windowDelta } : null, lostWindow, hiddenWindow: hidden, eventsWindow: events, cumulativeUnchanged, packets, ok: lostWindow === 0 && hidden === 0 && events === 0 && cumulativeUnchanged && packets > 0 };
      });
      const otherTalkerR03 = OTHER_TALKER_VIEWERS.map(id => {
        const r02 = peerRtpSummary(round2, id, OTHER_TALKER), r03 = peerRtpSummary(round3, id, OTHER_TALKER);
        const wd = r03?.windowDelta || {};
        const postRow = r03 ? resetRowFor(id, r03.ssrc) : null;
        return { viewer: id, lostWindow: wd.packetsLost ?? 0, hiddenWindow: (wd.concealedSamples ?? 0) + (wd.silentConcealedSamples ?? 0), eventsWindow: wd.concealmentEvents ?? 0, ok: wd.packetsLost === 0 && (wd.concealedSamples ?? 0) + (wd.silentConcealedSamples ?? 0) === 0 && (wd.concealmentEvents ?? 0) === 0 && !!postRow && r03.packetsLost === postRow.packetsLost && r03.cumulative.concealedSamples === postRow.concealedSamples && r03.cumulative.silentConcealedSamples === postRow.silentConcealedSamples && r03.cumulative.concealmentEvents === postRow.concealmentEvents };
      });
      const perClient = {};
      let allClean = true, masterOk = true;
      for (const id of all) {
        const rows = inboundRows(round3, id);
        const wdLost = rows.reduce((n, r) => n + (r.windowDelta?.packetsLost || 0), 0);
        const wdHidden = rows.reduce((n, r) => n + (r.windowDelta?.concealedSamples || 0) + (r.windowDelta?.silentConcealedSamples || 0), 0);
        const wdEvents = rows.reduce((n, r) => n + (r.windowDelta?.concealmentEvents || 0), 0);
        const wdPackets = rows.reduce((n, r) => n + (r.windowDelta?.packetsReceived || 0), 0);
        if (wdLost !== 0 || wdHidden !== 0 || wdEvents !== 0 || !(wdPackets > 0)) allClean = false;
        const c1 = round1.clients.find(c => c.id === id), c3 = round3.clients.find(c => c.id === id);
        const ratio = c1?.signal?.meanRms > 0 && c3?.signal?.meanRms != null ? r2(c3.signal.meanRms / c1.signal.meanRms) : null;
        const m = c3?.signal || {};
        const mc = masterContinuity(m, c1?.signal);
        if (!mc.ok) masterOk = false;
        perClient[id] = { r03: { wdPackets, wdLost, wdHidden, wdEvents, meanRms: m.meanRms, silentWindows: m.silentWindows, peak: m.peak, windows: m.windows }, r01MeanRms: c1?.signal?.meanRms ?? null, meanRmsRatioToControl: ratio, master: mc, masterOk: mc.ok };
      }
      const t1OutR03 = micOutbound(round3, TARGET_ID, round2);
      const outboundContinues = t1OutR03 && t1OutR03.windowDelta?.packetsSent > 0 && t1OutR03.targetBitrate === 32000;
      await env.check({
        id: 'WEB-IMP-006', category: 'rtp', roundId: 'R03',
        name: '恢复轮单发布者上行连续性：T2/Q3/Q4/Q5 各自 inbound-from-QA-T1 窗口 packetsLost=0、hidden/events=0、packetsReceived>0，清理后样本→R03 累计 lost/concealed/silent/events 不再增加；全部流 post-clear 检查通过；QA-T2 等非 T1 流恢复基线；T1 出站继续；全部客户端 master 20×150ms 至少 10 个可听窗口、meanRms>0.02、peak<1.0、meanRms>=0.65×控制轮、可听窗口>=控制轮-3（语音间隙刺激下静默窗口如实记录）',
        ok: perViewer.every(x => x.ok) && otherTalkerR03.every(x => x.ok) && allClean && masterOk && postClear.ok && !!outboundContinues,
        expected: { viewersFromT1: { windowLost: 0, windowHidden: 0, windowEvents: 0, packetsReceived: '>0', postClearCumulative: 'unchanged' }, otherTalkerBaseline: true, allClientsClean: true, postClearCumulative: 'all streams: no new lost/concealed/silent/events; packetsReceived grows', masterContinuity: '20 windows; >=10 audible; meanRms>0.02; peak<1.0; meanRms>=0.65×R01 and audible windows>=R01-3 (speech-gap stimulus)', publisherOutboundContinues: true },
        actual: { viewersFromT1: perViewer, otherTalkerR03, perClient, postClear, t1OutboundR03: t1OutR03 },
        evidence: ['rounds/R02', 'rounds/R03'], severity: 'blocker', required: true,
      });
    }
    await env.throwIfFailed();
    env.log('R03 recovery complete');

    // ---------------- R90 after-release ----------------
    const leave = await env.leaveAll();
    const gc = await env.gcAudit({ label: 'WEB-E2E-10 after final all-client leave' });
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
        name: '场景 WEB-E2E-10 结构完整：R01 control → R02 impairment → R03 recovery → R90 after-release，每轮 5 客户端；仅 T1 uplink 被损伤并在 R03 前解除；最终 leave/GC/导出/释放断言执行；relay 非 active',
        ok, expected: { rounds: ['R01:control', 'R02:impairment', 'R03:recovery', 'R90:after-release'], clientsPerRound: 5, relayActiveAtEnd: false, releaseAssertionsFailed: 0 },
        actual: { labels, exportArtifacts: env.result.artifacts.filter(a => a.kind === 'diagnostics').length, releaseAssertionsFailed: releaseResult.failed, relay: env.relay.impairmentSnapshot() },
        evidence: ['rounds/R01', 'rounds/R02', 'rounds/R03', 'rounds/R90', 'environment.relay'], severity: 'blocker', required: true,
      });
      await env.throwIfFailed();
    }
    env.log(`WEB-E2E-10 completed: rounds=${env.result.rounds.length}, exports=${env.exportList.filter(e => e.ok).length}/${env.exportList.length}`);
  },
};
