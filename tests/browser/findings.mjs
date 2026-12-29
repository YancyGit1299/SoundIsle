// Important findings rendered into the acceptance report. Numbers come from the
// live `architecture` evidence suite of the same run where available.
const n = (value, digits = 3) => (typeof value === 'number' && Number.isFinite(value) ? value.toFixed(digits) : '—');

export default function buildFindings(suiteResults) {
  const arch = suiteResults.find(s => s.id === 'architecture');
  const m = arch?.evidence?.measurements || {};
  const remote = arch?.evidence?.remoteWebRtcLoopback || {};
  const mt = suiteResults.find(s => s.id === 'multi-talker')?.evidence?.summary || {};
  const fmt = (v, d = 4) => (typeof v === 'number' && Number.isFinite(v) ? v.toFixed(d) : '—');
  return [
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
        '未验证：真实 SFU 远端场景与真实 GUI 声卡输出；两者的媒体管线与 headless 相同，但本环境不能起可见窗口/接生产，报告不宣称已做真机听感验收。',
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
