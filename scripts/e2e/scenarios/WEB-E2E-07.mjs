// WEB-E2E-07 — route rebuild / release on the real five-client local SFU room.
// One quiet member (QA-Q5) leaves via the real #leave button (trusted click),
// the remaining four clients release QA-Q5's route/anchors/source, then QA-Q5
// rejoins via the real #join button and all five rebuild routes (new tracks).
// A second post-rebuild round proves steady state, then all five leave for
// final release counters + GC audit + port/process cleanup. Real button
// diagnostics exports run before, during and after the churn.
import { checkBaselineRound, checkReleaseRound, DEFAULT_THRESHOLDS, THRESHOLD_PROVENANCE } from '../lib/round-checks.mjs';

const LEAVER = 'Q5';
const LEAVER_NAME = 'QA-Q5';
const REMOVAL_REASONS = ['member-left', 'removed', 'track-ended'];

function entryOf(round, id) { return round.clients.find(c => c.id === id); }
function countersOf(round, id) {
  const g = entryOf(round, id)?.graph || {};
  const c = g.counters || {};
  return {
    routesCreated: c.routesCreated, routesReplaced: c.routesReplaced, routesReleased: c.routesReleased, activeRoutes: g.activeRoutes,
    sourcesCreated: c.sourcesCreated, sourcesReleased: c.sourcesReleased, routeSources: g.routeSources,
    elementsCreated: c.elementsCreated, elementsReleased: c.elementsReleased, outputCreateCount: c.outputCreateCount, outputCloseCount: c.outputCloseCount,
    domAnchors: g.domAnchors, routeIds: g.routeIds || [], remoteTracks: g.remoteTracks || [],
    routeSignals: entryOf(round, id)?.signal?.routeSignals || [],
    liveRouteCounters: entryOf(round, id)?.diagnostics?.live?.routeCounters || null,
  };
}
const canonObj = obj => Object.fromEntries(Object.entries(obj || {}).sort(([a], [b]) => a.localeCompare(b)));
const canonList = arr => [...(arr || [])].map(String).sort();
function aliasMap(round, id) { return canonObj(Object.fromEntries((entryOf(round, id)?.graph?.remoteTracks || []).map(t => [t.peerName, t.trackId]))); }
// Inbound RTP SSRC set (real stream identity). A rejoin creates new SSRCs even
// though the SFU keeps the stable track id "<peerId>-mic" and bundle aliases
// (成员N) may be assigned in a different order per round — so compare SETS,
// never alias-keyed maps.
function ssrcSet(round, id) { return [...new Set((entryOf(round, id)?.rtp?.inbound || []).map(r => r.ssrc).filter(v => v != null))].sort((a, b) => a - b); }

export default {
  id: 'WEB-E2E-07',
  title: 'route 重建与资源释放：成员 QA-Q5 真实 leave→剩余 4 人释放其路由→真实 rejoin→全员重建路由（新轨道）；稳态复核 + 最终全员 leave + GC/进程/端口清理 + 真实导出',
  tier: 'commit',
  faultInjection: [],
  criteria: {
    scenario: 'WEB-E2E-07',
    description: 'route rebuild/release: one participant real-leaves and rejoins (real trusted clicks) -> remote routes released/rebuilt with new tracks; counters reconciled; remaining members keep hearing talkers; final all-client leave -> zero routes/anchors/contexts + GC audit + no leftover Chrome/SFU/proxy/temp/ports; real exports before/after',
    leaver: LEAVER_NAME,
    leaverId: LEAVER,
    plannedRoundIds: ['R01', 'R02', 'R03', 'R04', 'R05'],
    measurementRounds: 4,
    releaseRounds: 1,
    rounds: 5,
    routeRebuildPlan: [
      'R01 baseline: 5 clients, 4 remote mic routes each',
      'action: QA-Q5 trusted-click #leave',
      'R02 action-leave: remaining 4 clients -> 3 routes (created=4, released=1, active=3); QA-Q5 left -> 0 routes, all 4 released, output closed',
      'action: QA-Q5 trusted-click #join; restore remote member volume to 200% on rebuilt routes',
      'R03 action-rejoin: remaining -> 4 routes (created=5, released=1, active=4), new track for QA-Q5; QA-Q5 -> 4 rebuilt routes (created=8, released=4, active=4, output recreated)',
      'R04 after-rebuild: counters/track aliases unchanged from R03 (no duplicate/leaked nodes), RTP window deltas continue',
      'action: all clients trusted-click #leave',
      'R05 after-release: all counters reconciled to zero + GC audit + real exports from released state',
    ],
    remoteMemberVolumePct: 200,
    windows: DEFAULT_THRESHOLDS.masterWindows,
    windowMs: DEFAULT_THRESHOLDS.masterWindowMs,
    routeMeasureMs: 800,
    thresholds: { ...DEFAULT_THRESHOLDS },
    thresholdProvenance: { ...THRESHOLD_PROVENANCE },
    stimulus: 'Default five-client stimulus: QA-T1/QA-T2 talkers (harmonic 220/330 Hz), QA-Q3/Q4/Q5 quiet open mics (noise amp 0.004, sensitivity -65); 180 s fake-capture WAVs; remote member volume 200% (re-applied after rejoin because rebuilt peer objects start at 100%).',
  },
  unverified: [
    { id: 'phase2-baseline-envelope', area: '基线 jitter/jitterBufferDelay/concealedSamples 包络阈值', reason: 'Phase 2 如实记录每轮流值；jitter/JB 仅宽松 sanity cap，隐藏指标不硬编码为 0；Phase 3 标定后再收紧。' },
    { id: 'route-rebuild-trigger-scope', area: '真实 track-ended 事件（MediaStreamTrack.stop）与 switchSquad 触发的 route replace', reason: '本场景用真实 remot peer leave/rejoin（removePerson → member-left）触发释放与重建，并验证新轨道别名与计数；track-ended 的 ' + 'replace 语义与 switchSquad 场景不在本场景范围内（Chrome 单机套件/其他场景覆盖）。' },
    { id: 'real-autoplay-policy', area: '真实浏览器自动播放策略', reason: 'headless 使用 --autoplay-policy=no-user-gesture-required；本场景未做自动播放注入。' },
  ],
  async run(env) {
    const all = env.clientIds.slice();
    const leaver = env.client(LEAVER);
    const remaining = all.filter(id => id !== LEAVER);
    const talkers = env.specs.filter(s => s.role === 'talker').map(s => s.name);
    const thresholds = DEFAULT_THRESHOLDS;
    const rounds = {};
    const ev = id => [`rounds/${id}`];

    // ================= R01 baseline =================
    rounds.R01 = await env.measureRound({ roundId: 'R01', phase: 'baseline', present: all, left: [], export: true, extra: { label: 'pre-churn baseline', talkers } });
    await checkBaselineRound(env, rounds.R01, { present: all, left: [], talkers, thresholds });
    await env.throwIfFailed();

    // ================= action: QA-Q5 real leave =================
    env.log('action: QA-Q5 clicks #leave (trusted click)');
    const leaveAction = await env.leaveClient(leaver);
    await env.waitForAll((leaverName) => {
      const d = audioDiagnostics();
      const remotes = [...peers.values()].filter(p => p !== self);
      return peers.size === 4 && remotes.length === 3 && !remotes.some(p => p.name === leaverName)
        && d.activeRoutes === 3 && d.routes.length === 3 && document.querySelectorAll('#audios audio').length === 3
        && d.routes.every(r => r.anchorPaused === false && r.reason === 'ok') && remotes.every(p => p.audioRoutes?.mic?.src && p.audios?.mic && !p.audios.mic.paused)
        && d.routesCreated === 4 && d.routesReleased === 1 && d.routesReplaced === 0;
    }, { clients: remaining, label: 'remaining clients released leaver route (3 routes, created=4, released=1)', timeoutMs: 15000, args: [LEAVER_NAME] });
    await env.waitFor(leaver, () => !room && !self && audioDiagnostics().activeRoutes === 0 && document.querySelectorAll('#audios audio').length === 0 && audioDiagnostics().output.state === 'closed', { label: 'leaver fully released: 0 routes/anchors, output closed', timeoutMs: 12000 });
    env.log('all remaining clients show 3 routes; QA-Q5 shows 0 routes/anchors and closed output');

    // ================= R02 action-leave =================
    rounds.R02 = await env.measureRound({ roundId: 'R02', phase: 'action-leave', present: remaining, left: [LEAVER], export: true, extra: { label: 'after QA-Q5 left: 4 remaining clients (3 routes) + QA-Q5 left (0 routes)', talkers } });
    await checkBaselineRound(env, rounds.R02, { present: remaining, left: [LEAVER], talkers, thresholds });

    // WEB-LIFE-002: remaining clients released the leaver route cleanly
    {
      const expected = { perRemainingClient: { routesCreated: 4, routesReplaced: 0, routesReleased: 1, activeRoutes: 3, sourcesCreated: 4, sourcesReleased: 1, routeSources: 3, elementsCreated: 4, elementsReleased: 1, outputCreateCount: 1, outputCloseCount: 0, domAnchors: 3, removedRouteReason: REMOVAL_REASONS } };
      const actual = {}; let ok = true;
      for (const id of remaining) {
        const c = countersOf(rounds.R02, id);
        const entries = entryOf(rounds.R02, id);
        const name = entries.name;
        const removed = (entries.graph?.recentRoutes || []).filter(r => r.peerName === LEAVER_NAME);
        const lastRemoved = removed[removed.length - 1] || null;
        const issues = [];
        if (c.routesCreated !== 4 || c.routesReplaced !== 0 || c.routesReleased !== 1 || c.activeRoutes !== 3) issues.push('route counters');
        if (c.sourcesCreated !== 4 || c.sourcesReleased !== 1 || c.routeSources !== 3) issues.push('source counters');
        if (c.elementsCreated !== 4 || c.elementsReleased !== 1) issues.push('element counters');
        if (c.outputCreateCount !== 1 || c.outputCloseCount !== 0) issues.push('output context counters');
        if (c.domAnchors !== 3 || c.routeSignals.length !== 3 || c.remoteTracks.length !== 3) issues.push('anchors/signals/tracks != 3');
        if (!lastRemoved || !REMOVAL_REASONS.includes(lastRemoved.endReason)) issues.push(`removed route endReason=${lastRemoved?.endReason || 'missing'}`);
        if (!c.liveRouteCounters || c.liveRouteCounters.created !== 4 || c.liveRouteCounters.released !== 1 || c.liveRouteCounters.active !== 3) issues.push('diagnostics routeCounters');
        const cOk = issues.length === 0;
        if (!cOk) ok = false;
        actual[name] = { counters: { routes: `${c.routesCreated}/${c.routesReplaced}/${c.routesReleased}/${c.activeRoutes}`, sources: `${c.sourcesCreated}/${c.sourcesReleased}/${c.routeSources}`, elements: `${c.elementsCreated}/${c.elementsReleased}`, output: `${c.outputCreateCount}/${c.outputCloseCount}` }, domAnchors: c.domAnchors, removedRoute: lastRemoved, issues };
      }
      await env.check({ id: 'WEB-LIFE-002', category: 'lifecycle', roundId: 'R02', name: 'QA-Q5 真实离开后：剩余 4 客户端各释放其 1 条路由与 Source/锚点（created=4/replaced=0/released=1/active=3；sources 4/1；elements 4/1；output 仍为 1/0），释放历史记录 member-left 类原因', ok, expected, actual, evidence: ev('R02'), severity: 'blocker', required: true });
      await env.throwIfFailed();
    }

    // WEB-LIFE-003: leaving client fully released its own routes/contexts
    {
      const c = countersOf(rounds.R02, LEAVER);
      const e = entryOf(rounds.R02, LEAVER);
      const issues = [];
      if (c.routesCreated !== 4 || c.routesReleased !== 4 || c.routesReplaced !== 0 || c.activeRoutes !== 0) issues.push('route counters');
      if (c.sourcesCreated !== 4 || c.sourcesReleased !== 4 || c.routeSources !== 0) issues.push('source counters');
      if (c.elementsCreated !== 4 || c.elementsReleased !== 4) issues.push('element counters');
      if (c.outputCreateCount !== 1 || c.outputCloseCount !== 1) issues.push('output context counters');
      if (c.domAnchors !== 0 || c.routeSignals.length !== 0 || c.remoteTracks.length !== 0) issues.push('anchors/signals/tracks not zero');
      const endReasons = (e.graph?.recentRoutes || []).map(r => r.endReason);
      if (!endReasons.includes('leave')) issues.push('recentRoutes missing leave');
      if (e.extra?.session?.inRoom !== false || e.extra?.session?.hasSelf !== false || e.extra?.session?.peerCount !== 0) issues.push('session still in room');
      if (e.playback?.outputState !== 'closed' || e.playback?.inputContextState !== null || e.playback?.outputContextState !== null) issues.push('contexts not closed');
      const ok = issues.length === 0;
      await env.check({ id: 'WEB-LIFE-003', category: 'release', roundId: 'R02', name: 'QA-Q5 真实 leave 后自身完全释放：4 条路由/Source/锚点全部释放（created=4/released=4/active=0；sources 4/4；elements 4/4），输出上下文 1/1 关闭、输入上下文关闭、无残留路由/锚点，释放历史含 leave', ok, expected: { routes: '4/0/4/0', sources: '4/4', elements: '4/4', output: '1/1', activeRoutes: 0, domAnchors: 0 }, actual: { counters: { routes: `${c.routesCreated}/${c.routesReplaced}/${c.routesReleased}/${c.activeRoutes}`, sources: `${c.sourcesCreated}/${c.sourcesReleased}`, elements: `${c.elementsCreated}/${c.elementsReleased}`, output: `${c.outputCreateCount}/${c.outputCloseCount}` }, domAnchors: c.domAnchors, endReasons, session: e.extra?.session, playback: { outputState: e.playback?.outputState, inputContextState: e.playback?.inputContextState, outputContextState: e.playback?.outputContextState }, issues }, evidence: ev('R02'), severity: 'blocker', required: true });
      await env.throwIfFailed();
    }

    // ================= action: QA-Q5 real rejoin =================
    env.log('action: QA-Q5 clicks #join (trusted click) and remote volume is restored to 200% on rebuilt routes');
    const rejoinAction = await env.rejoinClient(leaver);
    await env.waitForAll((leaverName) => {
      const d = audioDiagnostics();
      const remotes = [...peers.values()].filter(p => p !== self);
      return peers.size === 5 && remotes.length === 4 && remotes.some(p => p.name === leaverName && p.tracks?.mic?.readyState === 'live' && p.audioRoutes?.mic?.src && p.audios?.mic && !p.audios.mic.paused)
        && d.activeRoutes === 4 && d.routes.length === 4 && document.querySelectorAll('#audios audio').length === 4
        && d.routes.every(r => r.reason === 'ok' && r.anchorPaused === false) && d.output.state === 'running'
        && d.routesCreated === 5 && d.routesReleased === 1 && d.routesReplaced === 0;
    }, { clients: remaining, label: 'remaining clients rebuilt leaver route (4 routes, created=5, released=1, replaced=0)', timeoutMs: 25000, args: [LEAVER_NAME] });
    await env.waitFor(leaver, () => {
      const d = audioDiagnostics();
      return !!room && !!self && peers.size === 5 && d.activeRoutes === 4 && d.routes.length === 4
        && document.querySelectorAll('#audios audio').length === 4 && d.output.state === 'running'
        && d.routes.every(r => r.reason === 'ok' && r.anchorPaused === false)
        && d.routesCreated === 8 && d.routesReleased === 4 && d.routesReplaced === 0;
    }, { label: 'leaver rejoined: room/self, 4 rebuilt routes (created=8, released=4), running output', timeoutMs: 25000 });
    const volumeAfterRejoin = await env.setRemoteVolumeAll(200);
    await env.sleep(700);
    try {
      await env.waitForAll((talkers) => [...peers.values()].filter(p => p !== self).every(p => p.speaking === talkers.includes(p.name)), { label: 'talking halo restored after rejoin', timeoutMs: 10000, args: [talkers] });
    } catch { env.log('WARNING: talking halo did not settle after rejoin; signal assertions will judge'); }
    env.log('remaining clients + QA-Q5 rebuilt routes; 200% re-applied on all rebuilt peer routes');

    // ================= R03 action-rejoin =================
    rounds.R03 = await env.measureRound({ roundId: 'R03', phase: 'action-rejoin', present: all, left: [], export: true, extra: { label: 'after QA-Q5 rejoined: all 5 clients, rebuilt routes with new tracks', talkers, volumeAfterRejoin } });
    await checkBaselineRound(env, rounds.R03, { present: all, left: [], talkers, thresholds });

    // WEB-LIFE-004: remaining clients rebuilt exactly one route with a new track, counters reconciled
    {
      const expected = { perRemainingClient: { routesCreated: 5, routesReplaced: 0, routesReleased: 1, activeRoutes: 4, sourcesCreated: 5, sourcesReleased: 1, routeSources: 4, elementsCreated: 5, elementsReleased: 1, outputCreateCount: 1, outputCloseCount: 0, domAnchors: 4, inboundStreams: '4/3/4 in R01/R02/R03', newInboundSsrcInR03: 1, r02SsrcsCarriedIntoR03: 3, sourcesPerTrack: 1 } };
      const actual = {}; let ok = true;
      for (const id of remaining) {
        const c = countersOf(rounds.R03, id);
        const name = entryOf(rounds.R03, id).name;
        const s01 = ssrcSet(rounds.R01, id), s02 = ssrcSet(rounds.R02, id), s03 = ssrcSet(rounds.R03, id);
        const newInR03 = s03.filter(x => !s01.includes(x));
        const carriedFromR02 = s03.filter(x => s02.includes(x));
        const missingFromR02 = s02.filter(x => !s03.includes(x));
        const issues = [];
        if (c.routesCreated !== 5 || c.routesReplaced !== 0 || c.routesReleased !== 1 || c.activeRoutes !== 4) issues.push('route counters');
        if (c.sourcesCreated !== 5 || c.sourcesReleased !== 1 || c.routeSources !== 4) issues.push('source counters');
        if (c.elementsCreated !== 5 || c.elementsReleased !== 1) issues.push('element counters');
        if (c.outputCreateCount !== 1 || c.outputCloseCount !== 0) issues.push('output context counters');
        if (c.domAnchors !== 4 || c.routeSignals.length !== 4 || c.remoteTracks.length !== 4) issues.push('anchors/signals/tracks != 4');
        if (new Set(c.routeIds).size !== 4) issues.push('duplicate routeIds');
        if (new Set(c.remoteTracks.map(t => t.trackId)).size !== 4) issues.push('duplicate track aliases');
        if (c.remoteTracks.some(t => t.sources !== 1 || t.routeSources !== 1 || t.meterSources !== 0)) issues.push('rebuilt route source count != 1');
        if (s01.length !== 4 || s02.length !== 3 || s03.length !== 4) issues.push(`inbound stream counts ${s01.length}/${s02.length}/${s03.length} != 4/3/4`);
        if (s02.some(x => !s01.includes(x))) issues.push('R02 has an SSRC not present in R01');
        if (newInR03.length !== 1) issues.push(`new SSRC in R03 = ${newInR03.length} (expected exactly 1 for the rejoined leaver)`);
        if (carriedFromR02.length !== 3 || missingFromR02.length !== 0) issues.push(`R02 streams carried=${carriedFromR02.length}, missing=${missingFromR02.length}`);
        if (!c.liveRouteCounters || c.liveRouteCounters.created !== 5 || c.liveRouteCounters.released !== 1 || c.liveRouteCounters.active !== 4) issues.push('diagnostics routeCounters');
        const cOk = issues.length === 0;
        if (!cOk) ok = false;
        actual[name] = { counters: { routes: `${c.routesCreated}/${c.routesReplaced}/${c.routesReleased}/${c.activeRoutes}`, sources: `${c.sourcesCreated}/${c.sourcesReleased}/${c.routeSources}`, elements: `${c.elementsCreated}/${c.elementsReleased}`, output: `${c.outputCreateCount}/${c.outputCloseCount}` }, domAnchors: c.domAnchors, inboundSsrcSets: { R01: s01, R02: s02, R03: s03 }, newInR03, carriedFromR02, missingFromR02, issues };
      }
      await env.check({ id: 'WEB-LIFE-004', category: 'lifecycle', roundId: 'R03', name: 'QA-Q5 重新加入后：剩余 4 客户端仅重建其 1 条路由（created=5/released=1/active=4；Q5 入站 RTP SSRC 为新流、其余 3 个 peer SSRC 不变），重建后的路由仍 1 Source/无 meter，Source/Element/锚点 4 路一致，无重复 routeId/轨道', ok, expected, actual, evidence: [...ev('R01'), ...ev('R02'), ...ev('R03')], severity: 'blocker', required: true });
      await env.throwIfFailed();
    }

    // WEB-LIFE-005: rejoined client recreated all 4 routes/contexts with new tracks and reconciled counters
    {
      const c = countersOf(rounds.R03, LEAVER);
      const e = entryOf(rounds.R03, LEAVER);
      const s01 = ssrcSet(rounds.R01, LEAVER), s03 = ssrcSet(rounds.R03, LEAVER);
      const overlapSsrc = s01.filter(x => s03.includes(x));
      const issues = [];
      if (c.routesCreated !== 8 || c.routesReplaced !== 0 || c.routesReleased !== 4 || c.activeRoutes !== 4) issues.push('route counters');
      if (c.sourcesCreated !== 8 || c.sourcesReleased !== 4 || c.routeSources !== 4) issues.push('source counters');
      if (c.elementsCreated !== 8 || c.elementsReleased !== 4) issues.push('element counters');
      if (c.outputCreateCount !== 2 || c.outputCloseCount !== 1) issues.push('output context counters');
      if (c.domAnchors !== 4 || c.routeSignals.length !== 4 || c.remoteTracks.length !== 4) issues.push('anchors/signals/tracks != 4');
      if (new Set(c.routeIds).size !== 4) issues.push('duplicate routeIds');
      if (new Set(c.remoteTracks.map(t => t.trackId)).size !== 4) issues.push('duplicate track aliases');
      if (s01.length !== 4 || s03.length !== 4) issues.push(`inbound stream counts R01=${s01.length} R03=${s03.length} (expected 4/4)`);
      if (overlapSsrc.length !== 0) issues.push(`stale inbound SSRC overlap R01∩R03=${overlapSsrc.length} (expected 0 new streams)`);
      if (s03.filter(x => !s01.includes(x)).length !== 4) issues.push('not all 4 R03 SSRCs are new');
      if (e.playback?.inputContextState !== 'running' || e.playback?.outputState !== 'running') issues.push('contexts not running');
      const ok = issues.length === 0;
      await env.check({ id: 'WEB-LIFE-005', category: 'lifecycle', roundId: 'R03', name: 'QA-Q5 重新加入后自身：4 条路由全部重建为新的入站 RTP 流（R03 的 4 个 SSRC 与 R01 完全不同，无旧 SSRC 残留）；累计 created=8/released=4/active=4、sources 8/4、elements 8/4、输出上下文 create/close=2/1 且 running，无重复 routeId/轨道/锚点', ok, expected: { routes: '8/0/4/4', sources: '8/4', elements: '8/4', output: '2/1', newInboundSsrc: 4, activeRoutes: 4, domAnchors: 4 }, actual: { counters: { routes: `${c.routesCreated}/${c.routesReplaced}/${c.routesReleased}/${c.activeRoutes}`, sources: `${c.sourcesCreated}/${c.sourcesReleased}`, elements: `${c.elementsCreated}/${c.elementsReleased}`, output: `${c.outputCreateCount}/${c.outputCloseCount}` }, domAnchors: c.domAnchors, inboundSsrcSets: { R01: s01, R03: s03, overlap: overlapSsrc }, playback: { inputContextState: e.playback?.inputContextState, outputState: e.playback?.outputState }, issues }, evidence: [...ev('R01'), ...ev('R03')], severity: 'blocker', required: true });
      await env.throwIfFailed();
    }

    // WEB-LIFE-006: speech continues among remaining clients during and after churn
    {
      const checks = [];
      for (const round of [rounds.R02, rounds.R03]) {
        for (const c of round.clients) {
          if (c.extra?.present !== true) continue;
          const s = c.signal || {};
          const talkerMeasures = (s.routeMeasures || []).filter(m => talkers.includes(m.name));
          const quietMeasures = (s.routeMeasures || []).filter(m => !talkers.includes(m.name));
          checks.push({
            roundId: round.roundId, client: c.name,
            masterOk: !s.masterError && (s.windows || 0) >= thresholds.masterWindows && s.silentWindows === 0 && s.meanRms > thresholds.masterMeanRmsMin && s.peak < thresholds.masterPeakMax,
            windows: s.windows, silentWindows: s.silentWindows, meanRms: s.meanRms, peak: s.peak,
            talkersAudible: talkerMeasures.length > 0 && talkerMeasures.every(m => m.ok && m.rms > thresholds.talkerRouteRmsMin),
            quietNearSilent: quietMeasures.every(m => m.ok && m.rms < thresholds.quietRouteRmsMax),
            talkerRms: talkerMeasures.map(m => m.rms),
          });
        }
      }
      // R02 specifically: every remaining client still hears at least one talker at 200% while QA-Q5 is gone.
      const remainingR02 = checks.filter(x => x.roundId === 'R02');
      const ok = checks.length === 9 && checks.every(x => x.masterOk && x.talkersAudible && x.quietNearSilent) && remainingR02.length === 4 && remainingR02.every(x => x.talkersAudible);
      await env.check({ id: 'WEB-LIFE-006', category: 'gain', roundId: 'R03', name: 'churn 期间语音持续：QA-Q5 离开后的 4 个剩余客户端与重新加入后的 5 个客户端，master 均 20/20 窗口无静默、meanRms>0.02、peak<1，说话者路由 RMS>0.02、近静音路由 RMS<0.02', ok, expected: { evaluations: 9, masterOk: true, talkersAudible: true, quietNearSilent: true, remainingClientsDuringLeave: 4 }, actual: { count: checks.length, evaluations: checks }, evidence: [...ev('R02'), ...ev('R03')], severity: 'blocker', required: true });
      await env.throwIfFailed();
    }

    // ================= R04 after-rebuild steady state =================
    rounds.R04 = await env.measureRound({ roundId: 'R04', phase: 'after-rebuild', present: all, left: [], export: true, extra: { label: 'post-rebuild steady state: no further created/released, same track aliases, RTP window deltas continue', talkers } });
    await checkBaselineRound(env, rounds.R04, { present: all, left: [], talkers, thresholds });
    {
      const expected = { perClient: { countersUnchangedFromR03: true, trackAliasesUnchangedFromR03: true, routeIdsUnchangedFromR03: true, inboundSsrcUnchangedFromR03: true, noDuplicateTracksOrRoutes: true } };
      const actual = {}; let ok = true;
      for (const id of all) {
        const c3 = countersOf(rounds.R03, id), c4 = countersOf(rounds.R04, id);
        const name = entryOf(rounds.R04, id).name;
        const issues = [];
        for (const k of ['routesCreated', 'routesReplaced', 'routesReleased', 'activeRoutes', 'sourcesCreated', 'sourcesReleased', 'routeSources', 'elementsCreated', 'elementsReleased', 'outputCreateCount', 'outputCloseCount', 'domAnchors']) if (c3[k] !== c4[k]) issues.push(`${k} ${c3[k]}->${c4[k]}`);
        if (JSON.stringify(aliasMap(rounds.R03, id)) !== JSON.stringify(aliasMap(rounds.R04, id))) issues.push('track aliases changed');
        if (JSON.stringify(canonList(c3.routeIds)) !== JSON.stringify(canonList(c4.routeIds))) issues.push('routeIds changed');
        const ssrc3 = ssrcSet(rounds.R03, id), ssrc4 = ssrcSet(rounds.R04, id);
        if (JSON.stringify(ssrc3) !== JSON.stringify(ssrc4)) issues.push('inbound SSRC set changed');
        if (new Set(c4.routeIds).size !== 4 || new Set(c4.remoteTracks.map(t => t.trackId)).size !== 4) issues.push('duplicate ids');
        if (c4.domAnchors !== 4 || c4.remoteTracks.length !== 4 || c4.routeSignals.length !== 4) issues.push('anchors/tracks/signals != 4');
        const cOk = issues.length === 0;
        if (!cOk) ok = false;
        actual[name] = { rounds: { R03: { routes: `${c3.routesCreated}/${c3.routesReleased}/${c3.activeRoutes}`, sources: `${c3.sourcesCreated}/${c3.sourcesReleased}`, elements: `${c3.elementsCreated}/${c3.elementsReleased}`, output: `${c3.outputCreateCount}/${c3.outputCloseCount}` }, R04: { routes: `${c4.routesCreated}/${c4.routesReleased}/${c4.activeRoutes}`, sources: `${c4.sourcesCreated}/${c4.sourcesReleased}`, elements: `${c4.elementsCreated}/${c4.elementsReleased}`, output: `${c4.outputCreateCount}/${c4.outputCloseCount}` } }, trackAliases: aliasMap(rounds.R04, id), inboundSsrc: ssrc4, issues };
      }
      await env.check({ id: 'WEB-LIFE-007', category: 'resource', roundId: 'R04', name: '重建后稳态（R03→R04）：计数（route/source/element/output）不再增长、轨道别名/routeId/入站 SSRC 集合不变（无重建风暴/重复/泄漏节点），每客户端仍 4 路 1 Source/4 锚点，RTP 窗口增量持续（由 WEB-RTP-002 覆盖）', ok, expected, actual, evidence: [...ev('R03'), ...ev('R04')], severity: 'blocker', required: true });
    }
    await env.throwIfFailed();

    // ================= final all-client leave + GC + R05 after-release =================
    env.log('action: all five clients click #leave (trusted clicks)');
    const leaveAll = await env.leaveAll();
    const gc = await env.gcAudit({ label: 'WEB-E2E-07 after final all-client leave' });
    rounds.R05 = await env.measureRound({ roundId: 'R05', phase: 'after-release', present: [], left: all, export: true, sample: { master: false }, extra: { label: 'after final all-client leave: release counters, GC audit, real exports from released state' } });
    await checkBaselineRound(env, rounds.R05, { present: [], left: all, talkers, thresholds });
    const release = await checkReleaseRound(env, rounds.R05, { present: [], left: all, gc, leave: leaveAll });
    await env.throwIfFailed();

    // WEB-LIFE-008: release history retains member-left from the churn + leave from the final exit; final counters reconciled
    {
      const expected = { remainingClients: { endReasonsInclude: ['member-left-or-removed', 'leave'] }, leaver: { endReasonsInclude: ['leave'] }, allCountersZeroed: true };
      const actual = {}; let ok = true;
      for (const id of all) {
        const c = countersOf(rounds.R05, id);
        const reasons = [...new Set((entryOf(rounds.R05, id).graph?.recentRoutes || []).map(r => r.endReason))];
        const issues = [];
        if (id === LEAVER) { if (!reasons.includes('leave')) issues.push('leaver history missing leave'); }
        else { if (!reasons.includes('leave')) issues.push('history missing leave'); if (!reasons.some(r => REMOVAL_REASONS.includes(r))) issues.push('history missing member-left/removed'); }
        if (c.activeRoutes !== 0 || c.domAnchors !== 0 || c.routeSources !== 0 || c.routeSignals.length !== 0) issues.push('residue remains');
        if (c.routesCreated !== c.routesReleased || c.sourcesCreated !== c.sourcesReleased || c.elementsCreated !== c.elementsReleased) issues.push('counters not reconciled');
        const cOk = issues.length === 0;
        if (!cOk) ok = false;
        actual[entryOf(rounds.R05, id).name] = { endReasons: reasons, counters: { routes: `${c.routesCreated}/${c.routesReleased}/${c.activeRoutes}`, sources: `${c.sourcesCreated}/${c.sourcesReleased}`, elements: `${c.elementsCreated}/${c.elementsReleased}`, output: `${c.outputCreateCount}/${c.outputCloseCount}` }, recentRoutes: (entryOf(rounds.R05, id).graph?.recentRoutes || []).slice(-6), issues };
      }
      await env.check({ id: 'WEB-LIFE-008', category: 'release', roundId: 'R05', name: '最终全员 leave 后释放历史保留 churn 证据（剩余客户端含 member-left/removed 与 leave；QA-Q5 含 leave），全部客户端 route/Source/Element 计数对账为 0，无路由/锚点/信号残留', ok, expected, actual, evidence: [...ev('R02'), ...ev('R05')], severity: 'blocker', required: true });
    }

    // ================= scenario structure =================
    {
      const labels = env.result.rounds.map(r => ({ roundId: r.roundId, phase: r.phase, clients: r.clients.length }));
      const ok = env.result.rounds.length === 5
        && ['baseline', 'action-leave', 'action-rejoin', 'after-rebuild', 'after-release'].every((p, i) => labels[i]?.phase === p)
        && labels.map(l => l.clients).join(',') === '5,5,5,5,5'
        && release.failed === 0
        && env.exportList.filter(e => e.ok).length === 25;
      await env.check({ id: 'WEB-RUN-002', category: 'lifecycle', roundId: null, name: '场景 WEB-E2E-07 结构完整：R01 baseline(5)→R02 action-leave(4 active+1 left)→R03 action-rejoin(5)→R04 after-rebuild(5)→R05 after-release(5 left)；每轮真实导出 5 客户端（共 25 次）', ok, expected: { rounds: ['R01:baseline', 'R02:action-leave', 'R03:action-rejoin', 'R04:after-rebuild', 'R05:after-release'], exports: 25, releaseAssertionsFailed: 0 }, actual: { labels, exportsOk: env.exportList.filter(e => e.ok).length, exportsTotal: env.exportList.length, releaseAssertionsFailed: release.failed, leaveAction: { left: leaveAction.left, wasInRoom: leaveAction.wasInRoom }, rejoinAction: { rejoined: rejoinAction.rejoined, activeRoutes: rejoinAction.activeRoutes } }, evidence: ['rounds/R01', 'rounds/R02', 'rounds/R03', 'rounds/R04', 'rounds/R05'], severity: 'blocker', required: true });
      await env.throwIfFailed();
    }
    env.log(`WEB-E2E-07 completed: rounds=${env.result.rounds.length}, exports=${env.exportList.filter(e => e.ok).length}/${env.exportList.length}`);
  },
};
