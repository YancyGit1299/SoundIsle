// WEB-E2E-01 — five-client local-SFU baseline.
// 5 open mics (2 talkers + 3 near-silent quiet members), no sharing, every
// remote member at 200%; at least 3 labelled baseline measurement rounds with
// per-client graph/RTP/playback/signal checks, real #audioDiagExport on every
// client in every round, then final real leave + GC audit + after-release round.
import { checkBaselineRound, checkReleaseRound, DEFAULT_THRESHOLDS, THRESHOLD_PROVENANCE } from '../lib/round-checks.mjs';

export default {
  id: 'WEB-E2E-01',
  title: '五客户端本地 SFU 基线：5 麦全开、2 说话 3 近静音、全员 200%、无共享；3 轮测量 + 每轮真实导出 + 最终释放',
  tier: 'commit',
  faultInjection: [],
  expectedRounds: ['R01', 'R02', 'R03', 'R04'],
  criteria: {
    scenario: 'WEB-E2E-01',
    description: 'baseline: 5 open mics, 2 talkers + 3 near-silent quiet members, no sharing, all remote members 200%, >=3 labelled baseline rounds, real button export every round on every client, final all-client leave with GC audit',
    measurementRounds: 3,
    releaseRounds: 1,
    plannedRoundIds: ['R01', 'R02', 'R03', 'R04'],
    exportEveryRound: 'all 5 clients (first, middle and last baseline rounds + after-release round)',
    rounds: 3,
    remoteMemberVolumePct: 200,
    windows: DEFAULT_THRESHOLDS.masterWindows,
    windowMs: DEFAULT_THRESHOLDS.masterWindowMs,
    routeMeasureMs: 800,
    thresholds: { ...DEFAULT_THRESHOLDS },
    thresholdProvenance: { ...THRESHOLD_PROVENANCE },
    stimulus: '2 talkers: sustained harmonic stacks (220 Hz/0.30 amp, 330 Hz/0.22 amp); 3 quiet open mics: deterministic low-level noise (amp 0.004, sensitivity -65); 180 s fake-capture WAV each; browser noise suppression disabled; no microphone sharing.',
    scopeNote: '本地回环 SFU + 5 个隔离 headless Chrome + 合成 WAV；headless 使用 --autoplay-policy=no-user-gesture-required、--mute-audio，不是真实自动播放策略/真实扬声器听感。',
  },
  unverified: [
    { id: 'phase2-baseline-envelope', area: '基线 jitter/jitterBufferDelay/concealedSamples 包络阈值', reason: 'Phase 2 如实记录每轮流值并以 packetsLost=0、字段/单调/窗口连续性为硬判据；jitter/JB 仅设宽松 sanity cap，隐藏指标不硬编码为 0。Phase 3 用至少 3 次基线运行标定包络后再收紧。' },
    { id: 'real-autoplay-policy', area: '真实浏览器自动播放策略（非 injected NotAllowedError / 非允许自动播放启动参数）', reason: '本机 headless Chrome 使用 --autoplay-policy=no-user-gesture-required；WEB-E2E-04 的 NotAllowedError 为测试注入，不代表真实自动播放策略验收。' },
  ],
  async run(env) {
    const all = env.clientIds.slice();
    const talkers = env.specs.filter(s => s.role === 'talker').map(s => s.name);
    const thresholds = DEFAULT_THRESHOLDS;
    const rounds = [];

    // ---- R01..R03: labelled baseline rounds (export all 5 clients each round) ----
    for (let i = 1; i <= 3; i++) {
      const roundId = `R0${i}`;
      const round = await env.measureRound({
        roundId, phase: 'baseline', present: all, left: [], export: true,
        extra: { label: `baseline measurement round ${i}/3`, talkers, expectedSpeakersPerClient: 'talkers in room minus self' },
      });
      await checkBaselineRound(env, round, { present: all, left: [], talkers, thresholds });
      await env.throwIfFailed();
      rounds.push(round);
    }

    // ---- baseline steady-state: no routes/sources/elements leaked or rebuilt across R01..R03 ----
    {
      const expected = { perClient: { routesCreated: 4, routesReplaced: 0, routesReleased: 0, activeRoutes: 4, sourcesCreated: 4, sourcesReleased: 0, elementsCreated: 4, elementsReleased: 0, outputCreateCount: 1, outputCloseCount: 0, stableAcrossRounds: true } };
      const actual = {}; let ok = true;
      for (const id of all) {
        const name = env.specs.find(s => s.id === id).name;
        const snapshots = rounds.map(r => {
          const c = r.clients.find(x => x.id === id);
          const g = c.graph;
          return {
            roundId: r.roundId, activeRoutes: g.activeRoutes, routeSources: g.routeSources,
            routeIds: g.routeIds, domAnchors: g.domAnchors,
            counts: { routesCreated: g.counters.routesCreated, routesReplaced: g.counters.routesReplaced, routesReleased: g.counters.routesReleased, sourcesCreated: g.counters.sourcesCreated, sourcesReleased: g.counters.sourcesReleased, elementsCreated: g.counters.elementsCreated, elementsReleased: g.counters.elementsReleased, outputCreateCount: g.counters.outputCreateCount, outputCloseCount: g.counters.outputCloseCount },
          };
        });
        const first = snapshots[0];
        const issues = [];
        for (const s of snapshots) {
          if (s.activeRoutes !== 4 || s.routeSources !== 4 || s.domAnchors !== 4 || s.routeIds.length !== 4) issues.push(`${s.roundId}: routes/sources/anchors !=4`);
          for (const [k, v] of Object.entries(first.counts)) if (s.counts[k] !== v) issues.push(`${s.roundId}: ${k} changed ${v}->${s.counts[k]}`);
          if (s.counts.routesCreated !== 4 || s.counts.routesReleased !== 0 || s.counts.sourcesCreated !== 4 || s.counts.sourcesReleased !== 0 || s.counts.elementsReleased !== 0 || s.counts.outputCreateCount !== 1 || s.counts.outputCloseCount !== 0) issues.push(`${s.roundId}: unexpected baseline counters`);
        }
        const cOk = issues.length === 0;
        if (!cOk) ok = false;
        actual[name] = { snapshots, issues };
      }
      await env.check({
        id: 'WEB-GRAPH-006', category: 'graph', roundId: 'R03',
        name: '3 个基线轮稳态：每客户端始终 4 路 1 Source、DOM 4 锚点；routes/sources/elements 累计计数不增长（created=4/released=0）、无 replaced、输出上下文只创建 1 次；无隐藏泄漏/重建',
        ok, expected, actual, evidence: ['rounds/R01', 'rounds/R02', 'rounds/R03'], severity: 'blocker', required: true,
      });
      await env.throwIfFailed();
    }

    // ---- coverage: planned rounds and exports ----
    {
      const exportRounds = ['R01', 'R02', 'R03'];
      const missingExports = [];
      for (const rid of exportRounds) {
        const r = env.result.rounds.find(x => x.roundId === rid);
        for (const id of all) {
          const c = r?.clients.find(x => x.id === id);
          if (!c || c.diagnostics?.exported !== true || !c.diagnostics?.file) missingExports.push(`${rid}:${env.specs.find(s => s.id === id).name}`);
        }
      }
      await env.check({
        id: 'WEB-DIAG-011', category: 'diagnostics', roundId: 'R03',
        name: '真实按钮导出覆盖：R01–R03 每轮全部 5 客户端各完成一次真实 #audioDiagExport 点击→下载→解析→脱敏归档（首轮与末轮基线均覆盖）',
        ok: missingExports.length === 0, expected: { exports: 15, rounds: exportRounds, clients: 5 }, actual: { exports: exportRounds.length * all.length, missing: missingExports, artifacts: env.result.artifacts.filter(a => a.kind === 'diagnostics').length },
        evidence: ['rounds/R01', 'rounds/R02', 'rounds/R03'], severity: 'blocker', required: true,
      });
      await env.throwIfFailed();
    }

    // ---- final real leave on all 5 clients, GC audit, after-release round with real exports ----
    const leave = await env.leaveAll();
    const gc = await env.gcAudit({ label: 'WEB-E2E-01 after final all-client leave' });
    const after = await env.measureRound({
      roundId: 'R04', phase: 'after-release', present: [], left: all, export: true, sample: { master: false },
      extra: { label: 'after final all-client leave: release counters, GC audit, real export from closed/idle state' },
    });
    await checkBaselineRound(env, after, { present: [], left: all, talkers, thresholds });
    const releaseResult = await checkReleaseRound(env, after, { present: [], left: all, gc, leave });
    await env.throwIfFailed();

    // ---- scenario contract: labelled rounds as planned ----
    {
      const labels = env.result.rounds.map(r => ({ roundId: r.roundId, phase: r.phase, clients: r.clients.length }));
      const ok = env.result.rounds.length === 4
        && labels.filter(l => l.phase === 'baseline').length === 3
        && labels.filter(l => l.phase === 'after-release').length === 1
        && env.result.rounds.every(r => r.clients.length === 5)
        && releaseResult.failed === 0;
      await env.check({
        id: 'WEB-RUN-002', category: 'lifecycle', roundId: null,
        name: '场景 WEB-E2E-01 结构完整：3 个 baseline 测量轮 + 1 个 after-release 轮，每轮 5 个客户端条目（释放轮标记 left 并保留身份）；最终 leave/GC/导出全部执行',
        ok, expected: { baselineRounds: 3, afterReleaseRounds: 1, clientsPerRound: 5, totalRounds: 4 },
        actual: { labels, exportArtifacts: env.result.artifacts.filter(a => a.kind === 'diagnostics').length, releaseAssertionsFailed: releaseResult.failed },
        evidence: ['rounds/R01', 'rounds/R02', 'rounds/R03', 'rounds/R04'], severity: 'blocker', required: true,
      });
      await env.throwIfFailed();
    }
    env.log(`WEB-E2E-01 completed: rounds=${env.result.rounds.length}, exports=${env.exportList.filter(e => e.ok).length}/${env.exportList.length}`);
  },
};
