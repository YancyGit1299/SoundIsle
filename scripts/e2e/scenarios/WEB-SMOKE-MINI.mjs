// WEB-SMOKE-MINI — fast (~2–4 min) Phase 3 web smoke on the five-client
// local-SFU harness: baseline + full fixed perturbation sequence (join/leave/
// rejoin, mic on/off, deaf mute/unmute, member volume 200↔100, synthetic mic
// switch, AudioContext suspend/resume, injected autoplay block + trusted
// unlock, injected sink failure/recovery, fake display share start/stop,
// controlled UDP relay impairment when relay is available) + exports + release.
//
// Same assertion families as WEB-SOAK-30M, scaled in time (2 baseline rounds,
// shorter RTP/GC cadence, short UDP segment, no 30-min clock). Not a substitute
// for WEB-SOAK-30M. Test-only stand-ins are labelled in criteria/scopes:
// synthetic capture provider (fake mic switch), outputCtx suspend + blocked
// resume stub, injected play() NotAllowedError, injected setSinkId
// NotFoundError + hidden enumerateDevices, fake getDisplayMedia (canvas +
// oscillator), test-only loopback UDP relay. No product/SFU/site changes; no
// real devices/network/production access.
import { runSoakEngine } from '../lib/soak-engine.mjs';
import { DEFAULT_THRESHOLDS, THRESHOLD_PROVENANCE } from '../lib/round-checks.mjs';

export default {
  id: 'WEB-SMOKE-MINI',
  title: 'WEB-SMOKE-MINI 五客户端本地 SFU 快速冒烟：2 基线轮 + 固定扰动全序列（join/leave/rejoin、mic、deaf、成员音量、合成麦切换、AudioContext suspend/resume、autoplay 注入、fake sink 失效、fake display 共享、受控 UDP 损伤）+ 恢复轮 + T0/baseline-end/final 真实导出 + 全员 leave/GC/清理（约 2–4 分钟，不替代 30 分钟长稳）',
  suiteId: 'web.soak',
  tier: 'commit',
  wavSeconds: 360, // 6 min per client: mini (~2–4 min) never reaches EOF; no loop dependency
  relay: { enabled: true, seed: 20270101 }, // test-only per-client loopback UDP relay + WS candidate rewrite; env.relay exposes setImpairment/clearImpairment/counters
  faultInjection: [
    { type: 'synthetic-capture-provider', label: 'fake mic switch: oscillator 440 Hz/0.14 → MediaStreamDestination via real #inDevice change path; NOT a real microphone' },
    { type: 'output-suspend-blocked-resume', label: 'real outputCtx.suspend() + test-only stubbed pending resume + suppressed armAudioUnlock; recovered via app recoverOutputAudio' },
    { type: 'play-NotAllowedError', label: 'single remote anchor real pause() + injected play() NotAllowedError; trusted CDP #unlock click; NOT real browser autoplay policy' },
    { type: 'setSinkId-NotFoundError', label: 'Chrome Fake Audio Output + injected setSinkId NotFoundError / hidden enumerateDevices + synthetic devicechange; NOT physical hardware' },
    { type: 'fake-getDisplayMedia', label: 'canvas.captureStream video + synthetic 550 Hz/0.10 oscillator audio; NOT real screen/system sound' },
    { type: 'udp-relay-impairment', label: 'test-only loopback UDP relay: QA-Q3 downlink delay-jitter-reorder (100 ms base + 0–60 ms jitter + 1.5% reorder, seed 20270101, ~8 s); production SFU/Nginx/NIC untouched; skipped/unverified if relay hook unavailable' },
  ],
  criteria: {
    scenario: 'WEB-SMOKE-MINI',
    purpose: 'Fast per-commit smoke: baseline → all 10 perturbation segments with post-action recovery to baseline → real exports → all-client leave + GC + cleanup. Same assertion families as WEB-SOAK-30M scaled in time; NOT a substitute for WEB-SOAK-30M.',
    topology: '5 isolated headless Chrome + local throwaway --club SFU (loopback) + loopback HTTP/WS front door + test-only per-client loopback UDP relay (when enabled); 5 open mics (2 talkers + 3 near-silent), all remote members 200%, no sharing except the share segment',
    stagePlan: [
      'baseline: 2 back-to-back rounds with SCALED read-only sampling (6×150ms master windows, 300ms route measure per client, 150ms fill), real T0 + baseline-end exports, full checkBaselineRound both rounds (thresholds masterWindows=6 for mini)',
      'perturbation: fixed sequence join/leave/rejoin → mic on/off → deaf mute/unmute → member volume 200↔100 (real slider) → synthetic mic switch + restore to fake WAV → AudioContext suspend/resume → injected autoplay block + trusted unlock → injected sink failure/restore/reset → fake screen share start/stop → controlled UDP impairment (QA-Q3 downlink delay-jitter-reorder ~13 s active incl. during-round; executed only if env.relay impairment API is available, otherwise recorded unverified/blocked). Join and UDP action states are measured as rounds; share action state is asserted via helper returns; other action states are asserted from live page state, then each segment gets a recovery round.',
      'recovery: every segment is followed by a recovery round (scaled 6×150ms master, transition-quiescent, route/counter non-growth) + final steady export round; then all-client real leave + GC audit + after-release round',
    ],
    cadence: { mini: true, roundEveryMs: 'per segment action/recovery (no 30 s grid; scaled in time)', rtpEveryMs: 2000, telemetryEveryMs: 3000, heapCheckpoints: ['gc-00m', 'gc-baseline', 'gc-final'], masterWindows: 6, masterWindowMs: 150, routeMeasureMs: 300, samplingNote: 'Mini scales 20×150ms → 6×150ms master windows and 800ms → 300ms route measures per client so the whole smoke stays ~2–4 min while keeping the same meanRms/silentWindows/peak and per-route RMS/gain assertions; WEB-SOAK-30M always uses the full 20×150ms / 800ms sampling.' },
    exports: 'real #audioDiagExport click on every client at T0 (R01), baseline-end (R02) and final steady round; recovery/action rounds do not export',
    checks: 'checkBaselineRound (baseline, thresholds.masterWindows=6 for mini), checkSteadyRound / checkActionRound (action states), checkRecoveryRound (post-perturbation baseline re-satisfaction with cumulative action counters allowed), checkScheduledExports, release via checkReleaseRound; telemetry/RTP/heap coverage + host catastrophic guard + memory trend report',
    thresholds: { ...DEFAULT_THRESHOLDS, masterWindows: 6, samplingNote: 'mini-only scaled read-only sampling (master 6×150ms, route measure 300ms); all audio thresholds (silentWindows=0, meanRms>0.02, peak<1.0, route RMS roles, packetsLost=0) are unchanged' },
    thresholdProvenance: { ...THRESHOLD_PROVENANCE },
    stimulus: 'Deterministic fake-audio.mjs WAVs: 2 talkers (220 Hz/0.30, 330 Hz/0.22 harmonic stack; 50 ms boundary fades), 3 quiet open mics (noise 0.004, sensitivity -65); 360 s (6 min) per client so the mini never hits EOF; no real audio; no artificial silence/holes; synthetic stand-ins only for mic-switch/share/fault injection as labelled.',
    fakeStandIns: ['synthetic capture provider (mic switch)', 'fake getDisplayMedia canvas+oscillator (share)', 'Chrome Fake Audio Output + injected sink failure', 'injected autoplay play() failure', 'test-only loopback UDP relay impairment'],
    scopeNote: '本地回环 SFU + 5 个隔离 headless Chrome + 合成 WAV + 标注的测试替身；headless 使用 --autoplay-policy=no-user-gesture-required、--mute-audio；不是真实设备听感/真实自动播放策略/真实网络/生产房间。',
    knownBrowserRetention: 'Chrome 159 closed AudioWorklet input AudioContext wrappers may be retained in heap after GC (see Phase 2 probe); release gate allows retained closed wrappers <= input contexts created and requires 0 non-closed contexts / 0 live route Sources/Gains / 0 output-chain nodes / 0 DOM anchors.',
  },
  unverified: [
    { id: 'mini-not-soak', area: '30-minute steady-state / long-term drift', reason: 'WEB-SMOKE-MINI is a ~2–4 min scaled smoke; it does not replace WEB-SOAK-30M or establish long-run resource/GC trends.' },
    { id: 'real-device-listening', area: '真实耳机/扬声器/蓝牙/USB 设备听感、真实 AEC/AGC/降噪', reason: '合成 WAV + 隔离 headless Chrome + 本地回环 SFU；无真实麦克风/扬声器/蓝牙；自动化通过，真实设备听感待验证。' },
    { id: 'real-autoplay-policy', area: '真实浏览器自动播放策略', reason: 'headless --autoplay-policy=no-user-gesture-required + 注入 NotAllowedError；不是真实自动播放策略验收。' },
    { id: 'physical-output-hardware', area: '真实输出设备热插拔/失效', reason: '仅 Chrome Fake Audio Output + 注入 setSinkId 拒绝/设备列表消失 + 合成 devicechange；未触碰物理设备。' },
    { id: 'real-screen-system-audio', area: '真实整屏/系统声音采集与观看', reason: 'canvas 合成视频 + 合成 oscillator 音轨 + 假 getDisplayMedia；非真实屏幕/系统声音/GPU 编解码。' },
    { id: 'real-microphone-switch', area: '真实 USB/蓝牙/内置麦克风硬件切换', reason: '合成采集提供器 + 真实 #inDevice/replaceTrack 路径；未触碰真实麦克风硬件。' },
    { id: 'real-network-production', area: '真实网络/生产 SFU/固定生产房间', reason: '全部本机回环；未访问生产域名/凭据/房间；productionTouched=false、realListening=false；UDP 损伤为测试专用 loopback relay。' },
    { id: 'memory-thresholds', area: 'RSS/heap 增长硬阈值', reason: '按计划需 ≥3 次基线标定后才写入 criteria；本次仅报告实际值/趋势/单调标记，不设硬阈值；活跃 route/source/context/DOM 增长另按硬失败检查。' },
    { id: 'chrome-audioworklet-gc-retention', area: 'Chrome 159 已关闭输入 AudioWorklet AudioContext 包装对象堆保留', reason: '已知浏览器行为（Phase 2 最小非应用页面探针证实）；释放门禁允许 ≤ 已创建输入上下文数的 closed 包装保留。' },
  ],
  async run(env) {
    env.log('WEB-SMOKE-MINI start (relay enabled via scenario option; UDP segment conditional on env.relay API)');
    const out = await runSoakEngine(env, { mode: 'mini', udpPolicy: process.env.WEB_SOAK_UDP_POLICY || 'unverified' });
    env.log(`WEB-SMOKE-MINI engine complete: rounds=${out.timeline.rounds.length}, measured=${Math.round(out.measuredMs / 1000)}s, udp=${out.udpBlocked ? 'blocked/unverified' : 'executed'}`);
  },
};
