// WEB-SOAK-30M — Phase 3 30-minute web soak on the five-client local-SFU
// harness (release gate entry, AUTOMATION-TEST-PLAN §4.6).
//
// Timeline (measured from t0 after harness start / prewarm; setup outside):
//   0:00–15:00  steady baseline: 30 compact rounds @30 s (20×150 ms master),
//               RTP sampled every ~5 s, process-tree/host telemetry every ~10 s,
//               GC/heap/object checkpoints at 0/5/10/15 min; real all-client
//               exports at T0 (R01) and T+15 (R31); full checkBaselineRound at
//               R01/R05/R10/R15/R20/R25/R30/R31, compact steady checks elsewhere
//   15:30–25:00 fixed 10-min perturbation, 20×30 s slots (each action/recovery
//               round is measured; recovery rounds must re-satisfy baseline):
//               join/leave/rejoin → mic on/off → deaf mute/unmute → member
//               volume 200↔100 → synthetic mic switch + restore → AudioContext
//               suspend/resume → autoplay injection + trusted unlock → fake
//               sink failure/restore/reset → fake screen share start/stop →
//               controlled UDP impairment (QA-Q3 downlink delay-jitter-reorder
//               ~20 s via test-only relay, or unverified/blocked if relay hook
//               unavailable)
//   25:00–30:00 steady recovery: 11 rounds @30 s (transition-quiescent,
//               baseline audio, counter non-growth), GC/heap at 25 min; last
//               round at ~30:00 is the T+30 export round (R62) + GC/heap at
//               30 min; then final all-client real leave, GC audit,
//               after-release round (R90), cleanup. (The 5-min recovery window
//               starts when the perturbation stage ends, at least T+25:00.)
// Total watchdog 38 min (measured ~30–31 min + setup/cleanup). No production
// access; all traffic loopback; synthetic WAV + labelled test stand-ins only.
import { runSoakEngine } from '../lib/soak-engine.mjs';
import { DEFAULT_THRESHOLDS, THRESHOLD_PROVENANCE } from '../lib/round-checks.mjs';

const plannedRoundIds = [
  ...Array.from({ length: 62 }, (_, i) => `R${String(i + 1).padStart(2, '0')}`),
  'R90',
];

export default {
  id: 'WEB-SOAK-30M',
  title: 'WEB-SOAK-30M 五客户端本地 SFU 30 分钟网页长稳：15min 稳态（30×30s compact + 5s RTP + 10s 进程/宿主指标 + 每 5min GC/heap + T0/T+15 真实导出）→ 10min 固定扰动（join/leave/rejoin、mic、deaf、成员音量、合成麦切换、AudioContext suspend/resume、autoplay 注入/恢复、fake sink 失效/恢复、fake display 共享、受控 UDP 损伤）→ 5min 恢复稳态（T+30 导出）→ 全员 leave/GC/清理；资源/GC/计数趋势与未验证范围',
  suiteId: 'web.soak',
  tier: 'release',
  wavSeconds: 2400, // 40 min per client → 30-min measured window never reaches EOF; no loop/seam dependency (Chrome EOF/loop probed separately: WEB-SOAK-STIMULUS-PROBE)
  relay: { enabled: true, seed: 20270101 }, // test-only local UDP relay + WS/SDP/ICE candidate rewrite for the whole run; env.relay impairment API for the UDP segment
  faultInjection: [
    { type: 'synthetic-capture-provider', label: 'mic-switch segment: oscillator 440 Hz/0.14 → MediaStreamDestination via real #inDevice change path; restored to fake WAV; NOT a real microphone' },
    { type: 'output-suspend-blocked-resume', label: 'context segment: real outputCtx.suspend() + test-only pending resume stub + suppressed armAudioUnlock; recovered via app recoverOutputAudio' },
    { type: 'play-NotAllowedError', label: 'autoplay segment: single remote anchor real pause() + injected play() NotAllowedError; trusted CDP #unlock click; NOT real autoplay policy' },
    { type: 'setSinkId-NotFoundError', label: 'sink segment: Chrome Fake Audio Output + injected setSinkId NotFoundError + hidden enumerateDevices + synthetic devicechange; restored/reselected/reset; NOT physical hardware' },
    { type: 'fake-getDisplayMedia', label: 'share segment: canvas.captureStream video + synthetic 550 Hz/0.10 oscillator audio; NOT real screen/system sound' },
    { type: 'udp-relay-impairment', label: 'UDP segment: test-only loopback UDP relay; one observer (QA-Q3) downlink delay-jitter-reorder 100 ms base + 0–60 ms jitter + 1.5% reorder, seed 20270101, ~20 s; production SFU/Nginx/NIC untouched; requires relay hook (else unverified/blocked)' },
  ],
  criteria: {
    scenario: 'WEB-SOAK-30M',
    purpose: 'Phase 3 30-minute web soak per AUTOMATION-TEST-PLAN §4.6: steady baseline 15 min → controlled perturbation 10 min with recovery after each segment → recovery steady 5 min → release/cleanup; real diagnostics exports at T0/T+15/T+30; resource/GC/counter trends.',
    topology: '5 isolated headless Chrome + local throwaway --club SFU (loopback) + loopback HTTP/WS front door + test-only per-client loopback UDP relay (disabled-free production; enabled via scenario relay option); 5 open mics (2 talkers + 3 near-silent), all remote members 200%, no sharing except the share segment',
    stagePlan: [
      'baseline 15 min: R01–R30 @30 s cadence (20×150 ms master windows each; RTP every ~5 s; telemetry every ~10 s); R01 T0 export; GC/heap/object checkpoints at 0/5/10/15 min; full checkBaselineRound at R01/R05/R10/R15/R20/R25/R30; compact steady checks on the other rounds; R31 = T+15 export round at +900 s (full checkBaselineRound)',
      'perturbation 10 min: 10 segments budgeted 55–75 s starting at T+15:30 (20 rounds @~30 s: action round + recovery round per segment): join-leave (action round, Q5 left) → join-rejoin (recovery, 200% restored) → mic-off (action round) → mic-on (recovery) → deaf-on (action round) → deaf-off (recovery) → volume-100 (action round) → volume-200 (recovery) → mic-switch (action round, synthetic stand-in) → restore (recovery, fake WAV) → context-suspend (action round, held suspended) → context-resume (recovery) → autoplay-block (action round) → unlock (recovery) → sink-fail (action round) → sink-recover (recovery) → share-start (action round, Q3 watching 5 routes) → share-stop (recovery) → UDP-impair (action round; relay setup adds a few seconds to the preceding gap) → UDP-recovery (recovery); unused segment budget is idle padding; T+25:00/T+30:00 boundaries are "at least" (a slow segment shifts the 5-min recovery window later)',
      'recovery 5 min: R52–R62 @30 s over 5 min starting when perturbation ends (>= T+25:00); R62 = T+30 export round (recoveryStart+300 s, ~30:00–30:20); GC/heap at 25/30 min; steady recovery checks require transition quiescence, baseline audio, counter non-growth; after T+30: all-client real leave → GC audit → R90 after-release → cleanup',
    ],
    timing: { slotMs: 30000, baselineRounds: 30, t15ExportOffsetMs: 900000, perturbationStartMs: 930000, perturbSlotBudgetsMs: [60000, 55000, 55000, 55000, 60000, 55000, 55000, 60000, 60000, 75000], recoveryWindowMs: 300000, t30ExportOffsetMs: 'recoveryStart+300000 (>=1800000)', measuredMinMs: 1800000, watchdogMs: 2280000, expectedRounds: { baseline: 30, t15Export: 1, perturbation: 20, recovery: 11, afterRelease: 1, totalIncludingRelease: 63 } },
    plannedRoundIds,
    checks: 'checkBaselineRound (proven Phase 2 baseline: graph/source/gain/context/transitions/RTP/signal) at R01..R31 full-check rounds; checkSteadyRound on remaining baseline rounds (same hard gates + non-growth); checkActionRound for action states; checkRecoveryRound for every post-action recovery + recovery-stage round (baseline audio/route/RTP re-satisfied with cumulative action counters allowed; transition-quiescent pre→post; counter non-growth between recovery rounds; explicit counter rebaseline only after join/share churn); checkScheduledExports; checkReleaseRound at R90; telemetry/RTP/heap coverage; SAFE-HOST-002 catastrophic host guard; WEB-SOAK-OBJ-001 active-object invariants; WEB-SOAK-MEM-001 memory trend report',
    thresholds: { ...DEFAULT_THRESHOLDS },
    thresholdProvenance: { ...THRESHOLD_PROVENANCE },
    hiddenMetricsPolicy: 'jitter/jitterBufferDelay/concealedSamples/silentConcealedSamples are recorded with window deltas and only sanity-capped; no hard hidden-metric threshold is written until >=3 baseline calibrations (plan §4.3/§4.6). After the controlled UDP segment, cumulative packetsLost may be >0 for the impaired target; recovery requires window packetsLost=0 and continuity restoration.',
    stimulus: 'Deterministic fake-audio.mjs WAVs: 2 talkers (220 Hz/amp 0.30, 330 Hz/amp 0.22 harmonic stack with 50 ms boundary fades), 3 quiet open mics (deterministic noise amp 0.004, sensitivity -65); 2400 s (40 min) per client so the 30-min measured window never reaches EOF and never crosses a loop seam. No real audio; continuous stimulus without artificial periodic silence/holes. Gap/speech-burst stimulus is reserved for Phase 3 damage scenarios (silentConcealedSamples) and is NOT used here.',
    exports: 'real trusted #audioDiagExport click → Chrome download → schema3 validation → sanitized artifact at T0 (R01, all 5), T+15 (R31, all 5), T+30 (R62, all 5) = 15 artifacts; plus automatic first-failure evidence bundles on failure; no per-round export (keeps result size bounded)',
    resources: 'process-tree RSS/private/CPU for 5 Chrome browser+children, SFU, Node every ~10 s (PowerShell Get-CimInstance, no paths/command lines/usernames); host free RAM/CPU every sample; RTP compact aggregates every ~5 s + per-stream detail around UDP segment; GC/heap/DOM/live-object checkpoints at 0/5/10/15/20/25/30 min. RSS/heap growth reported with provenance, no hard threshold until >=3 baselines; unbounded active route/source/context/DOM growth is a hard failure.',
    fakeStandIns: ['synthetic capture provider (mic switch)', 'fake getDisplayMedia canvas+oscillator (share)', 'Chrome Fake Audio Output + injected sink failure', 'injected autoplay play() failure', 'test-only loopback UDP relay impairment'],
    scopeNote: '本地回环 SFU + 5 个隔离 headless Chrome + 合成 WAV + 标注测试替身；headless 使用 --autoplay-policy=no-user-gesture-required、--mute-audio；不是真实设备听感/真实自动播放策略/真实网络/生产房间。自动化通过，真实设备听感待验证。',
    knownBrowserRetention: 'Chrome 159 closed AudioWorklet input AudioContext wrappers may be retained in heap after GC (Phase 2 minimal-page probe); release gate allows retained closed wrappers <= input contexts created and requires 0 non-closed contexts / 0 live route Sources/Gains / 0 output-chain nodes / 0 DOM anchors.',
    watchdog: 'per-slot + overall 38-min watchdog (measured t0→release must be >=30 min; planned ~30.5 min; setup/prewarm outside); on abort/timeout the harness writes first-failure evidence (sanitized bundles + snapshots) before cleanup.',
  },
  unverified: [
    { id: 'real-device-listening', area: '真实耳机/扬声器/蓝牙/USB 设备听感、真实 AEC/AGC/降噪', reason: '合成 WAV + 隔离 headless Chrome + 本地回环 SFU；无真实麦克风/扬声器/蓝牙；自动化通过，真实设备听感待验证。' },
    { id: 'real-autoplay-policy', area: '真实浏览器自动播放策略', reason: 'headless --autoplay-policy=no-user-gesture-required + 注入 NotAllowedError；不是真实自动播放策略验收。' },
    { id: 'physical-output-hardware', area: '真实输出设备热插拔/失效', reason: '仅 Chrome Fake Audio Output + 注入 setSinkId 拒绝/设备列表消失 + 合成 devicechange；未触碰物理设备。' },
    { id: 'real-screen-system-audio', area: '真实整屏/系统声音采集与观看', reason: 'canvas 合成视频 + 合成 oscillator 音轨 + 假 getDisplayMedia；非真实屏幕/系统声音/GPU 编解码。' },
    { id: 'real-microphone-switch', area: '真实 USB/蓝牙/内置麦克风硬件切换', reason: '合成采集提供器 + 真实 #inDevice/replaceTrack 路径；未触碰真实麦克风硬件。' },
    { id: 'real-network-production', area: '真实网络/生产 SFU/固定生产房间', reason: '全部本机回环；未访问生产域名/凭据/房间；productionTouched=false、realListening=false；UDP 损伤为测试专用 loopback relay，非真实丢包/抖动网络。' },
    { id: 'baseline-calibration', area: 'jitter/jitterBufferDelay/concealedSamples 基线包络阈值', reason: '本次长稳提供 1 条 15 分钟稳态基线（30 轮）的实际包络数据；按计划需 ≥3 次基线运行后才写入隐藏指标硬阈值；本次仅记录+宽松 sanity cap，不把历史 concealed 值写死为 0。' },
    { id: 'memory-thresholds', area: 'RSS/private/heap 增长硬阈值', reason: '本次给出 start/peak/end/trend/monotonic 标记与 provenance；未设硬阈值（需 ≥3 次基线标定）；活跃 route/source/context/DOM 增长另按硬失败检查。' },
    { id: 'single-run-30min', area: '>30 分钟长期漂移/多轮基线统计', reason: '本次为单次 30 分钟运行（15min 稳态 + 10min 扰动 + 5min 恢复）；更长时长、跨机器/跨 Chrome 版本行为未验证。' },
    { id: 'chrome-audioworklet-gc-retention', area: 'Chrome 159 已关闭输入 AudioWorklet AudioContext 包装对象堆保留', reason: '已知浏览器行为（Phase 2 最小非应用页面探针证实）；释放门禁允许 ≤ 已创建输入上下文数的 closed 包装保留。' },
  ],
  async run(env) {
    env.log('WEB-SOAK-30M start: 40-min WAVs, 30-min measured timeline, relay enabled via scenario option (UDP segment conditional on env.relay API)');
    const out = await runSoakEngine(env, { mode: 'full', udpPolicy: process.env.WEB_SOAK_UDP_POLICY || 'block', watchdogMs: 38 * 60 * 1000 });
    env.log(`WEB-SOAK-30M engine complete: rounds=${out.timeline.rounds.length}, measuredToRelease=${Math.round(out.measuredMs / 1000)}s, udp=${out.udpBlocked ? 'blocked/unverified' : 'executed'}`);
  },
};
