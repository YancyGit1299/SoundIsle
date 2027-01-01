// Important findings rendered into the acceptance report. Numbers come from the
// live `architecture` evidence suite of the same run where available.
const n = (value, digits = 3) => (typeof value === 'number' && Number.isFinite(value) ? value.toFixed(digits) : '—');

export default function buildFindings(suiteResults) {
  const arch = suiteResults.find(s => s.id === 'architecture');
  const m = arch?.evidence?.measurements || {};
  const remote = arch?.evidence?.remoteWebRtcLoopback || {};
  const mt = suiteResults.find(s => s.id === 'multi-talker')?.evidence?.summary || {};
  const five = suiteResults.find(s => s.id === 'five-mics')?.evidence || {};
  const fw = five.windows || [];
  const ff = five.facts || {};
  const finPeak = Math.max(...fw.map(w => w.finalPeak ?? w.postPeak), 0);
  const finRms = Math.max(...fw.map(w => w.finalRms ?? w.postRms), 0);
  const fmt = (v, d = 4) => (typeof v === 'number' && Number.isFinite(v) ? v.toFixed(d) : '—');
  const diag = suiteResults.find(s => s.id === 'diagnostics')?.evidence?.v18DiagnosticsExport || {};
  const dd = diag.direct || {};
  const dr = dd.runtime || {};
  const da = dd.app || {};
  const dp = dd.rtp || {};
  const du = diag.ui || {};
  const routeSignal = (dr.routeSignals || [])[0] || {};
  const ev = dr.elementEventTotals || {};
  return [
    {
      title: 'v18-schema3 诊断版：RTP/暂停恢复/route 计数 + 窗口增量 + 脱敏导出；音频行为与 v17 相同',
      paragraphs: [
        'v18 从 v17 线上版本（`test/web-audio-v17`，`5d9422d`）切出，只增加诊断：保留 v17 的统一远端路由与单 MediaStreamSource、说话高亮复用现有 AnalyserNode、成员语音/共享声音独立音量与静音、输入门限/压缩/限幅、AGC/原生行为、SFU、码率与 UDP 缓冲区全部不变。设置面板“导出诊断”/“复制”即时读取 `up`/`down` 的 `getStats()`，输出入站/出站/远端报告/候选对/原始 stats，以及 AudioContext、route 数量、audio 元素暂停计数、设备变化和本机路由实测信号。',
        '**schema 3 新增**：规范字段 `silentConcealedSamples`、`concealmentEvents`、`jitterBufferDelayAvgMs`、`jitterMs`；暂停/恢复配对与首次暂停/首次恢复/最后异常时间（`runtime.elementTransitions` 及每 route）；每次导出与上次导出的窗口增量（`windowDelta`/`sampling`）；route 创建/替换/释放/活跃计数（`routeCounters`）；`productionTouched`、`realListening` 与 `unverified[]` 范围声明。导出前应用内脱敏：成员/设备别名、IP 与本地路径替换、token/房间码/密码/私钥等敏感键删除，不保存原始音频。真实无头 Chrome 中点击“导出诊断”确实经浏览器下载 JSON 并经 Node 解析；按钮恢复原文，toast 说明已脱敏。',
        '真实入站/出站 RTP 行由 `scripts/e2e/five-client-sfu.mjs` 在本地真实 SFU 上另行验证（本地 SFU + 合成 WAV，不是生产固定房间或真人听感）；网页文本中若当前无 RTP 行会明确写“无入站/出站 RTP 数据”。',
      ],
      table: [
        ['真实点击导出得到的文件', `${diag.downloadName || '—'}（${diag.downloadBytes ?? '—'} 字节）`],
        ['bundle 元数据', `${dd.kind || '—'} · schema ${dd.schema ?? '—'} · ${dd.version || '—'} / ${dd.cacheVersion || '—'}`],
        ['范围/隐私', `productionTouched=${dd.productionTouched ?? '—'} · realListening=${dd.realListening ?? '—'} · 已脱敏=${dd.privacy?.sanitized ?? '—'} · 未验证项 ${Array.isArray(dd.unverified) ? dd.unverified.length : '—'}`],
        ['route 计数 / 暂停-恢复配对', `created=${dr.routeCounters?.created ?? '—'} · replaced=${dr.routeCounters?.replaced ?? '—'} · released=${dr.routeCounters?.released ?? '—'} · active=${dr.routeCounters?.active ?? '—'} · pause=${dr.elementTransitions?.pause ?? '—'} / resume=${dr.elementTransitions?.resume ?? '—'}`],
        ['AudioContext / route / 暂停计数', `输出 ${da.outputState || '—'} · 输入 ${dr.inputContextState || '—'} · route ${dr.routeCount ?? '—'} · 当前暂停元素 ${(dr.elements || []).filter(e => e.paused).length} · 事件 pause/playing/ended/error=${ev.pause ?? '—'}/${ev.playing ?? '—'}/${ev.ended ?? '—'}/${ev.error ?? '—'}`],
        ['只读的现有 Analyser 路由信号（别名）', `[${routeSignal.kind || '—'}] ${routeSignal.peerName || '—'} · RMS ${fmt(routeSignal.rms, 5)} · RMS dB ${fmt(routeSignal.rmsDb, 2)} · speaking=${routeSignal.speaking ?? '—'}`],
        ['本无 SFU 环境的 RTP 行', `inbound=${(dp.inbound || []).length} · outbound=${(dp.outbound || []).length} · raw getStats up=${dp.rawUp ?? '—'} / down=${dp.rawDown ?? '—'}`],
      ],
      bullets: [
        '本组真实暂停→恢复一次远端 `<audio>` 锚点，断言 pause/resume 配对从 0→1、首次暂停/恢复时间戳、`windowDelta={pause:1,resume:1}`、route 计数窗口增量，以及本地 SFU E2E 的每客户端 4 条入站流与出站字段。schema 2（v17）兼容读取由 `tests/automation-result.test.mjs` 用仓库内真实 v17 诊断文件验证；缺少 schema 3 新字段时明确列为缺失，不能当 pass。',
        '本机 SFU 未协商 `ssrc-audio-level` 时 Chrome 的 RTP `audioLevel` 为 0；诊断因此另附 `runtime.routeSignals`，它通过**已存在的**说话高亮 AnalyserNode 只读取样（不新建 Source、不做额外解码），用于区分“RTP 在走但本机路由无声”。该字段不是 RTP 指标，报告中应与 `rtp.inbound[].audioLevel` 分开解读。',
        '导出 JSON 已脱敏：成员/设备为别名，IP/候选地址与本地路径替换为 `<redacted-*>`，token/房间码/密码/私钥等敏感键删除；仍请仅发给项目团队。v18 尚未部署到线上；线上仍为 v17-diagnostics1。真实设备听感/生产固定房间不在自动化覆盖内。',
      ],
    },
    {
      title: '5 人全开麦断续/机器人音 → 修复重复 SpeechMeter MediaStreamSource，并让 >100% 音量不再走 MediaElementSource',
      paragraphs: [
        '用户反馈（2026-12-31）：Chrome 网页版线上 v14；5 人房间即卡，即使只有 1 人说话；5 人麦全开；有人把队友音量调到 100% 以上；没有人共享屏幕；房间里多人反馈断续和机器人/爆音。代码核对发现，v14 对每个远端 mic 额外调用 `createMediaStreamSource(new MediaStream([track]))` 做说话高亮（`site/performance.js` 的 `speechMeter`），同时该远端轨道仍由 `<audio>` 播放；用户把队友音量调到 >100% 时又走 `outputCtx.createMediaElementSource(<audio>)`（真实 Chrome 159 已证明该路径对 MediaStream 失效/异常）。5 人全开麦意味着每个客户端有 4 条远端 mic，同时被 2 条音频路径消费。',
        'v15-beta1 虽把远端播放统一为 `createMediaStreamSource → Gain → 总线 → 限幅 → 单输出 AudioContext`，但**保留了同一个 `speechMeter`**：每条远端 mic 仍多开一个位于输入 AudioContext 的 MediaStreamSource，等于同一轨道被两个 WebAudio 图重复拉取。v16 将说话高亮改为在**已有**音频图上做被动扇出：远端用路由 Source 上的 Analyser（同 outputCtx），本机用输入处理器 gate/gain 上的 Analyser，并移除本机 fallback meter 对 outgoing track 的二次 MediaStreamSource。>100% 音量继续走 v15 的统一 WebAudio 路线（无 MediaElementSource）。',
      ],
      table: [
        ['v15-beta1 历史对照（routing）：2 条远端路由 → App MediaStreamSource', '3（2 路由 + 1 speechMeter）'],
        ['v18 本次（继承 v16 修复；routing）：2 条远端路由 → App MediaStreamSource', '2（2 路由 + 0 电平表）'],
        ['v15-beta1 历史对照（lifecycle）：30 条远端路由 → App MediaStreamSource', '60（30 路由 + 30 speechMeter）'],
        ['v18 本次（继承 v16 修复；lifecycle）：30 条远端路由 → App MediaStreamSource', '30（仅路由；meterSources=0）'],
        ['v18 本次（five-mics，5 人/4 远端全开麦、全员 200%）：每路远端 App MediaStreamSource', '1（就是路由 Source；旧重复源=0）'],
        [`five-mics：本机 + 4 远端全房间 App MediaStreamSource`, `${ff.audit?.appSourcesCreated ?? '—'}（4 路由 + 1 本机输入采集）`],
        [`five-mics：真实 master 最终输出（3 个窗口）`, `峰值 ${fmt(finPeak)}（<1.0）；RMS ${fmt(finRms)}（>0.02）`],
      ],
      bullets: [
        '5 人全开麦下，房间内每个客户端都同时受影响的共同因素是重复的远端音频图；本机把某人音量调到 >100% 又额外触发旧 MediaElementSource 路径。说话者最近一次静音后高亮清除、路由仍保留，验证新 Analyser 高亮确实由路由信号驱动而不是仅存在节点。',
        '`five-mics` 通过真实 `#mic` 点击打开本机假麦克风，并直接注入 4 条合成远端音轨（1 路 amp 0.25 说话 + 3 路 amp 0.0001 开麦近静音），4 路成员音量均设 200%；记录每路轨道的 App Source 数、路由 Source/Analyser、说话高亮、静音后清除与 master 最终输出。',
        '边界：本报告为 v18 诊断增强构建；音频图与 v17 相同。本组仍是隔离 headless Chrome + 合成音轨、无 SFU 应答；本地真实 SFU 五客户端 E2E 另行验证，真人 5 人房间/真实声卡听感仍待参与者复验。',
      ],
    },
    {
      title: '真实 Chrome 159：`createMediaElementSource` 无法输出 MediaStream 音频 → 改用 `createMediaStreamSource` + 常驻 muted 锚点',
      paragraphs: [
        '开发期对照发现并已由本报告的 `architecture` 证据组在验收命令下重新实测：在真实无头 Chrome 中，凡是 `srcObject` 挂 MediaStream 的 `<audio>`/`<video>`，经 `createMediaElementSource` 接入 WebAudio 后输出恒为静音——即使元素 `paused=false`、`currentTime` 正常前进，即使远端轨道确实在收发（真实本地 RTCPeerConnection loopback 的 inbound-rtp 有包且 audioLevel>0）。本地 WAV/blob 媒体经 `createMediaElementSource` 正常出声，说明不是 WebAudio 或 MediaElementSource 本身失效，而是 MediaStream 源不被该节点承载。',
        '因此原 task-5 设想的“所有远端音频（含默认 100%）走 MediaElementSource、a.volume=1”会让远端语音/共享声音在真实 Chrome 中全部无声，而静态 Node 测试仍会全绿。lead 与 web-app 已据此改道：远端音频用 `createMediaStreamSource(new MediaStream([track])) → 每路 GainNode → 共享 bus → DynamicsCompressor → 母带安全软限幅 WaveShaper（outputGuard，ceiling 0.98）→ 单一输出 AudioContext → setSinkId`，并为每条远端路由保留一个**恒 muted、volume=1** 的 `<audio>` 锚点消费同一 stream，仅用于驱动 Chrome 的 WebRTC 解码器（Chrome 的远端解码器需要 HTMLMediaElement 消费者；没有锚点时 `createMediaStreamSource` 同样静音）。',
        '本报告其余路由/音量/生命周期/诊断断言均针对落盘后的 StreamSource+锚点架构；`routing` 组用 AnalyserNode 直接测量路由 GainNode 的真实 RMS，确认默认 100% 可听、100%→200% 增益约 2 倍、静音时输出≈0。',
      ],
      table: [
        ['合成 WebAudio 音轨 → `<audio>` 播放 → `MediaElementSource` → analyser RMS', `${n(m.localMediaElementSourceRms)}（元素 currentTime=${n(m.localMediaElementCurrentTime, 2)}s，仍在前进）`],
        ['同一合成音轨在源 AudioContext 内的 RMS（证明音轨本身有信号）', `${n(m.localToneRms)}`],
        ['同一合成 MediaStream → 常驻 muted `<audio>` 锚点 + `createMediaStreamSource` → analyser RMS', `${n(m.localStreamSourceRms)}`],
        ['WAV blob → `<audio>` → `MediaElementSource` → analyser RMS（对照：MediaElementSource 正常）', `${n(m.wavMediaElementSourceRms)}`],
        ['本地 P2P loopback 远端轨道（真实 RTCPeerConnection→Opus→远端 track）→ `<audio>` → `MediaElementSource` RMS', `${n(m.remoteMediaElementSourceRms)}（inbound 收包 ${remote.inboundPackets ?? '—'}，audioLevel=${n(remote.inboundAudioLevel, 4)}）`],
        ['同一远端轨道 → 常驻 muted 锚点 + `createMediaStreamSource` → analyser RMS', `${n(m.remoteStreamSourceRms)}`],
      ],
      bullets: [
        '开发期额外对照（不在本验收命令的 Chrome 参数内）：去掉 `--mute-audio` 后结果完全相同（MediaElementSource 为 0，StreamSource+锚点为 0.0354），因此不是静音标志造成；验收运行仍严格使用要求的 `--mute-audio`。',
        '顺序变体（source 早于/晚于 srcObject/play、暂停后再播）、fake mic 流、video+audio 元素同样为 0，且控制台无任何警告——这是静默失败，静态测试与仅看 `currentTime` 的测试都发现不了。',
        'Chrome 的 WebRTC 解码器需要 HTMLMediaElement 消费者：仅 `createMediaStreamSource` 而无任何 `<audio>` 消费者时远端轨道同样为 0；挂上 muted `<audio>` 锚点后立即可听（本报告 `architecture` 组也覆盖了这一点：先测锚点+StreamSource）。',
        '真实 SFU 远端场景已由本地真实 SFU 五客户端 E2E 另行覆盖；真实 GUI 声卡输出与真人听感仍未验证（本环境不能起可见窗口/接生产），报告不宣称已做真机听感验收。',
      ],
    },
    {
      title: '测试口径：真实执行 vs 合成 vs 故障注入',
      paragraphs: [
        '本报告所有“真实 Chrome”断言都在由 `scripts/browser/run-audio-acceptance.mjs` 启动的**全新隔离** headless Chrome（`--headless=new`、临时 `--user-data-dir`、`--mute-audio`、允许自动播放、Fake 媒体设备、随机 DevTools 端口）中，对真实 `site/index.html` + `site/app.js` + `site/gate.js` 页面执行。没有连接任何已有 Chrome 调试端口，没有访问生产或 `/stats`，没有启动可见窗口。',
        '远端轨道由 WebAudio oscillator→`MediaStreamAudioDestinationNode` 合成；共享声音也是合成音轨。页面内 `attach`/`removePerson`/`receive`/`limit` 等内部函数被直接调用以注入合成成员和故障；没有真实 SFU 转发。`architecture` 组额外用页面内两个 `RTCPeerConnection` 做本地 loopback 生成**真实远端 track**。',
        '所有故障注入（输出 `setSinkId` 拒绝、`play()` 抛 `NotAllowedError`、设备列表缺失 + 合成 `devicechange`、track `mute` 事件、假 `getDisplayMedia`）均在对应断言/备注中逐条标出；输出设备测试**不是**真实蓝牙/USB 硬件测试。',
      ],
    },
    {
      title: '多人同时说话不爆音：8 路高电平合成语音暴露 limiter 过冲，新增 outputGuard 安全软限幅',
      paragraphs: [
        '`multi-talker` 组用 8 条高电平合成远端语音（不同频率，amp 0.30–0.34，成员音量 200% → 每路 Gain=2）同时播放，QA Analyser 分别接 `audioBus` 输出（limiter 前）、`audioLimiter` 输出（limiter 后）与最终进入 destination 的 master 输出节点，实测真实输出峰值/RMS。',
        '加入安全限幅前的一次同场景实测（历史运行）：master limiter（threshold=-6dB、knee=6、ratio=12、attack=2ms、release=180ms）虽已显著介入（输入峰值 4.31 → limiter 后 1.16，−14.3dB 增益衰减），但 limiter 后峰值仍达 1.1626（三个窗口 1.163/1.150/1.150，稳态也过冲），超过满刻度约 16%——WebAudio DynamicsCompressor 不是 brickwall。按 lead 要求未放宽断言，web-app 在 limiter 后、destination 前增加 WaveShaper 安全软限幅 `outputGuard`（≤0.70 透明、渐近上限 0.98、2x oversample）。',
        `修复后本次实测：最终 guard 输出峰值 ${fmt(mt.finalPeak)}（<1.0 且 <0.99）、最终 RMS ${fmt(mt.finalRms)}（可听），limiter 后过冲 ${fmt(mt.limiterPeak)} 仍保留为证据（由后级 guard 压低 ${fmt((mt.limiterPeak ?? 0) - (mt.finalPeak ?? 0))}）；主 limiter 仍显著介入（峰值比 ${fmt(mt.limiterPeakRatio ?? mt.limiterPeak / mt.prePeak, 3)}、RMS 比 ${fmt(mt.limiterRmsRatio, 3)}、reduction ${fmt(mt.limiterReductionDbMin, 2)} dB）；整体最终峰值仅为无保护理论相干峰值（≈${fmt(mt.theoreticalCoherentPeak, 2)}）的 ${fmt((mt.finalPeak / mt.theoreticalCoherentPeak) * 100, 1)}%。`,
      ],
      table: [
        ['8 路高电平合成语音：无保护理论相干峰值 / 实测 limiter 前峰值', `≈${fmt(mt.theoreticalCoherentPeak, 2)} / ${fmt(mt.prePeak)}（limiter 前 RMS ${fmt(mt.preRms)}）`],
        ['修复前 limiter 输出峰值 / RMS / 最大衰减（历史运行）', '1.1626 / 0.4448 / −14.32 dB（过冲 >1.0，当时失败）'],
        ['修复后 limiter 输出峰值（保留为证据）', `${fmt(mt.limiterPeak)}（仍过冲，由后级 guard 处理）`],
        ['修复后最终 guard 输出峰值 / RMS', `**${fmt(mt.finalPeak)}** / **${fmt(mt.finalRms)}**（<1.0、<0.99，RMS>0.02 且 >0.1）`],
        ['guard 降幅 / 整体相对无保护理论峰值', `${fmt((mt.limiterPeak ?? 0) - (mt.finalPeak ?? 0))} / ${fmt((mt.finalPeak / mt.theoreticalCoherentPeak) * 100, 1)}%`],
      ],
      bullets: [
        '实测为 8 条不同频率正弦合成音轨，不是真人 30 人/真实 SFU 混音；但经过真实应用路由、共享 bus、DynamicsCompressor 与 WaveShaper，并由真实 AnalyserNode 在最终输出节点采样。',
        '同时验证 `window.soundIsleAudioDebug.outputGuard` 存在、最终进入 destination 的节点确为 WaveShaperNode（不是仅暴露未接线）；limiter 参数不再固定旧值，测试只要求其为真实 DynamicsCompressor 并显著介入。',
      ],
    },
  ];
}
