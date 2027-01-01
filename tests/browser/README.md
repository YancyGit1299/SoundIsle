# SoundIsle Web 音频诊断 v18 · 真实无头 Chrome 验收

本目录是从 `test/web-audio-v15`、`test/web-audio-v16` 延续、为 `test/web-audio-v18`（`web-v18-schema3`）维护的**可复跑真实浏览器验收**：在真实、隔离的 headless Chrome 中加载真实 `site/index.html` + `site/app.js` + `site/gate.js`，用 WebAudio 合成远端音轨、真实 RTCRtpSender、真实 AudioWorklet 与故障注入验证网页音频改动。v18 只增加内置 RTP/运行态诊断和“导出诊断”JSON，不改变音频行为。

> 结论先行：真实 Chrome 159 中 `<audio srcObject=MediaStream>` 经 `createMediaElementSource` 接入 WebAudio 后输出恒为静音（WAV 对照正常，真实本地 P2P 远端轨道也静音）。因此应用采用 `createMediaStreamSource → 每路 Gain → 共享 bus → DynamicsCompressor → 单输出 AudioContext → setSinkId` + 每路一个恒 muted 的 `<audio>` 解码锚点。v16 修复 5 人全开麦断续：说话高亮不再为每条远端 mic 另建 MediaStreamSource，而是复用路由 Source 上的 Analyser；本机输入表也复用 gate/gain，不再二次拉取 outgoing track。v18 保持该音频图不变，新增用现有 Analyser 只读测量路由信号、`up`/`down` 的 RTP 指标、AudioContext/route/暂停统计和真实 JSON 导出。证据由 `architecture`、`routing`、`lifecycle`、`five-mics`、`diagnostics` 组在每次验收中重新实测，见 `results/summary.md` 与 `results/summary.json`；真实入站 RTP 另由 `scripts/e2e/five-client-sfu.mjs` 覆盖。

## 复跑

环境（本机）：

- Node.js 24+（需内置 `fetch`/`WebSocket`，无需 npm 依赖；本机若 `node` 不在 PATH，使用你的 Node 24 可执行文件路径）
- Chrome（默认 `C:\Program Files\Google\Chrome\Application\chrome.exe`；可用 `--chrome=<path>` 或 `CHROME_PATH` 覆盖）

```powershell
# 全量验收（12 组；约 90–110 秒）
node scripts/browser/run-audio-acceptance.mjs --group=all

# 只跑某组 / 查看有哪些组
node scripts/browser/run-audio-acceptance.mjs --group=routing,diagnostics
node scripts/browser/run-audio-acceptance.mjs --list

# 其它参数：--chrome=<path> --json=<raw json 输出> --report=<raw md 输出> --timeout=<每组超时 ms>
```

退出码：`0` 全部通过；`1` 有断言失败或页面运行错误；`2` 基础设施错误（Chrome/CDP/静态服务/参数）或每组无断言。

### 真实 SFU 五客户端 E2E（v18 诊断）

浏览器组没有 SFU 应答，不能产出真实入站 RTP。v18 的完整 RTP 指标由独立 E2E 验证：本地临时启动真实 SoundIsle SFU（club 模式）+ 本地 HTTP/WS 门户 + 5 个隔离 Chrome + 各自 fake-audio WAV（2 人说话、3 人开麦近静音），全员 200%，并调用每个客户端的 `window.soundIsleAudioDebug.diagnosticsFull()` 检查 4 条真实入站音频流、peer 映射与所有要求字段；QA-T1 的完整 bundle（含原始 `getStats()` 行）另存为 `tests/browser/results/v18-diagnostics-e2e-QA-T1.json`。

```powershell
# 前提：本地 SFU 可执行文件由当前原生源码构建（见 scripts/e2e/five-client-sfu.mjs 文件头）
node scripts/e2e/five-client-sfu.mjs `
  --server $env:TEMP\SoundIsle-v18-e2e-server.exe `
  --web-dir release/web-v18-schema3/web `
  --out tests/browser/results/v18-five-client-sfu-e2e.json `
  --diagnostics-out tests/browser/results/v18-diagnostics-e2e-QA-T1.json
```

脚本只监听/连接 `127.0.0.1`，不会进入生产固定房间；使用合成 WAV 与 Chrome fake 设备。Phase 1 结果、失败分流与未验证范围见 `docs/web-v18-phase1-report-20270101.md`；历史 v17 验收见 `docs/web-v17-diagnostics-report-20270101.md`。

## 运行方式与隔离保证

- 由 `scripts/browser/lib/static-server.mjs` 用 Node 内置 `http` 起**仅 127.0.0.1** 的静态服务，端口随机且避开 20000–47000（避免触发 `servers.js` 的桌面 `/pc/*` 流程）；`/stats`、`/pc/*` 被明确拒绝并记录；`/ws` 是本地最小 WebSocket 信令桩，不是 SFU。
- `scripts/browser/lib/cdp.mjs` 用 `--remote-debugging-port=0` 启动**全新** Chrome 并读取临时 profile 里的 `DevToolsActivePort`；**绝不连接已有 Chrome 调试端口**。固定参数：`--headless=new`、临时 `--user-data-dir`、`--mute-audio`、`--autoplay-policy=no-user-gesture-required`、`--use-fake-device-for-media-stream`、`--use-fake-ui-for-media-stream`。无可见窗口；运行结束 `taskkill /T` 只杀本次进程树并删除临时 profile。
- 页面只加载本地站点；CDP `Network` 记录所有请求，`safety` 断言无外部请求、无 `/stats`/`/pc/*`、未接用户调试端口。本地 P2P loopback 是页面内两个 `RTCPeerConnection`（真实 Opus 收发），不经网络/SFU。
- 无 SFU 应答，因此页面 15s 媒体 watchdog 在 `joinRoom()` 中被清除（并每 3s 续清）；`offer` 会真实发出并被本地桩记录，但不会收到 answer。这是测试夹具行为，不是应用改动。
- v18 导出组会临时设置 Chrome `Browser.setDownloadBehavior` 到 OS 临时目录 `soundisle-diag-download-*`，读取并解析下载的 JSON 后立即删除该目录；不使用用户下载目录。

## 分组

| 组 | 内容 |
|---|---|
| `architecture` | 证据组：真实 Chrome 里 `MediaElementSource` 对 MediaStream 静音 vs `MediaStreamSource`+muted 锚点可听；合成音轨、WAV 对照、真实本地 P2P loopback 远端轨道。 |
| `routing` | 远端统一链路（真实图路径 `GainNode→GainNode(bus)→DynamicsCompressor→WaveShaper(outputGuard)→destination`）、默认 100% 经 WebAudio 且真实 RMS>0、`a.volume=1`、锚点恒 muted、语音+共享声音同时播放、开麦 `resumeRemotePlayback` 不中断、muted 锚点 pause 自愈。 |
| `volume` | 成员音量/共享音量通过真实 UI 滑杆 100→200→0%：读 `gainNodeValue`/`targetGain` + Analyser RMS 实测约 2×/0.5×/0；共享静音按钮、`#deaf`、成员 `mic:false` 分类独立；全程元素 volume=1。 |
| `lifecycle` | 30 个合成成员同时播放（真实锚点 currentTime 前进、抽样 RMS）；批量 `#leave` 与逐个 `removePerson`；5 轮 150 路由；原型计数 + CDP `queryObjects`/GC 堆检查归零；`#leave` 关闭输出/输入 AudioContext；房间内最后一个远端退出时释放全部路由节点但共享输出上下文可保留（与 lead 确认语义）。 |
| `output` | 输出设备：真实 `setSinkId` 到 Chrome **Fake Audio Output 1**（基线）；故障注入 `setSinkId` 拒绝 → 回退默认/清空两个下拉/toast/`sinkError`/`device-failed`/恢复播放；清除注入后重新选择恢复；隐藏设备 + 合成 `devicechange` 设备消失 → 回退/恢复。**非真实蓝牙/USB 硬件测试。** |
| `diagnostics` | `audioDiagnostics()` 分类 + 设置面板 UI：`ok`、注入 `play()` NotAllowedError → `autoplay-blocked` + `#unlock` + 恢复、真实 `track.stop()` → `track-ended`（recentRoutes/UI）、合成 track mute/unmute → `track-muted`、真实 `outputCtx.suspend()`（阻塞 resume 观察 `output-suspended` + 恢复；另测真实 suspend 自愈）、常驻 muted 锚点**不误报** `element-muted`（纯分类函数分支存在）。**v18 追加**：真实暂停→恢复远端 `<audio>` 锚点，校验恰好一次 pause/resume（首播不计 resume）、首次时间戳与窗口增量；真实点击 `#audioDiagExport`，经 Chrome 下载落到临时目录并由 Node 读取解析 JSON；断言 schema=3 / kind / version、范围与未验证字段、脱敏别名（成员/设备/route/track 别名、`<redacted-ice-ufrag>`、IP/路径/敏感键清理）、route 数量与 `app.activeRoutes` 一致、route 计数对账（track-ended 不算 replaced）、AudioContext 输入/输出状态、element pause 事件与计数、只读 `routeSignals`、原始 stats 行、UI 按钮恢复与脱敏 toast。设置面板的实时文本也由脱敏 bundle 异步生成（刷新/复制不回落原始文本）。本组无 SFU 应答，真实入站/出站 RTP 行由真实 SFU E2E 验证。 |
| `bitrate` | 真实 `RTCRtpSender.getParameters()/setParameters()`：mic=32000、sound=96000；屏幕 7 档 maxBitrate/maxFramerate、文字 scene、scaled/多人 fan-out 通过真实 sender；纯函数预算（`SHARE_EGRESS_BUDGET=150M`）不变；2 声道合成共享声音路径无单声道节点；立体声能力/本端 SDP/尝试失败（Chrome 拒绝改 fmtp）/无远端应答 limitation；假 `getDisplayMedia` 启动真实共享路径 → `limit('sound')` 96000。 |
| `gate` | 真实 `AudioWorklet`（OfflineAudioContext）：`site/gate.js` `speech-gate`；正常/轻声（-42dBFS）开门、低噪(-60)/高噪(-40, t=0)/渐变(-60→-40/500ms)不误开、词尾 hold+release（4ms RMS 包络：t95/t50/t10/t1，实测约 100/103/110/119ms）、-65 直通（含低噪通过 vs -48 静音）、400% 热信号峰值<0.95、低电平 4× 线性、滞回、`{db,open}` 心跳。 |
| `defaults` | HTML/JS 默认输入音量 100%、阈值 -48、降噪开；真实 fake 麦克风开麦后高通 65Hz，关降噪→20Hz，开→65Hz；保存值（150%/-40dB/noise off）保留、恢复默认 100%/-48；版本 20270101-schema3 / v18-schema3 / 刷新·复制·导出 UI 标记；“恢复默认”与 localStorage。 |
| `rejoin` | 真回归：初始入房开麦 → 离开（输入/输出 AudioContext 关闭、processors/tracks/电平表/DOM 清空）→ 重新加入 → 再次开麦 ×2 轮。验证 `ensureGateModule` 绑定输入 ctx：每轮新的输入 ctx 都重新 `addModule(/gate.js)`（累计 1→2→3 次、ctxId 各不相同且均成功），`speech-gate` 为真实 `AudioWorkletNode`、filter 65Hz、tracks.mic live、无 `InvalidStateError`/未捕获错误；新开麦 + 远端共享声音同时运行。 |
| `five-mics` | **5 人全开麦卡顿回归**：本机真实 fake 麦克风开麦 + 4 路远端合成 mic（全部 mic=true、成员音量 200%；1 路 amp 0.25 说话 + 3 路 amp 0.0001 开麦近静音），在真实 `#mic` 点击与 `receive`/`attach` 后检查：每路远端音轨只有 **1 个** App MediaStreamSource（即路由 Source，旧 speechMeter 重复源=0）；全房间仅 5 个 Source（4 路由 + 1 本机输入采集）；本机 outgoing track 无二次 Source；4 路远端路由均有同 outputCtx 的 Analyser；说话高亮/静音清除；真实 master 最终峰值 <1.0 且 RMS>0.02。 |
| `multi-talker` | 8 路高电平合成远端语音（不同频率，amp 0.30–0.34，成员音量 200% → route Gain 2）同时播放；QA Analyser 分别接 `audioBus` 输出（limiter 前）、`audioLimiter` 输出（limiter 后）与**最终进入 destination 的 master 输出节点**（`outputGuard` 安全 WaveShaper；无 guard 时自动回退为 limiter），经零增益支路，不改路由；三个窗口约 0.8–1.3s 真实采样。**硬断言**：最终 guard 输出峰值 `< 1.0` 且 `< 0.99`（无硬削波/爆音）、最终 RMS >0.02 且 >0.1 可听、guard 确实把 limiter 过冲压到 1.0 以下、主 limiter 显著介入（limiter 输入→输出峰值/RMS 比均 <0.75、`DynamicsCompressor.reduction` < -1 dB）、整体最终峰值 < 无保护理论峰值 50%。历史证据：加 guard 前同场景 limiter 输出峰值 1.1626（稳态过冲），修复后保留 limiter 后过冲值作为对照。 |

## 结果文件

- **原始本机结果（gitignore，含临时 profile 路径/本机用户名）**：`results/audio-acceptance-<时间>.json`、`results/report-<时间>.md`、`results/latest.json`、`results/latest-report.md`。
- **脱敏摘要（可提交）**：`results/summary.json`、`results/summary.md`（由同一次运行自动生成；去掉本机临时路径/绝对 node 路径/本地 profile 路径）。
- 原始 JSON 包含：环境与 Chrome 参数、安全断言、每组断言（含 actual/expected）、完整证据（真实图路径、RMS、diagnostic 快照、堆计数、SDP 片段等）、findings、limitations。

## 统计口径与已知边界

- 应用计数（`sourcesCreated/Released`、`elementsCreated/Released`、`routesCreated/Released`）为**跨轮累计**；`activeRoutes/streamSources/gains/activeElements` 为当前活跃。`sourcesCreated` 只计远端路由的 MediaStreamAudioSourceNode；**v16 起语音说话高亮复用路由 Source/输入处理器上的 Analyser，不再产生额外 App Source**，原型审计的 `meterSources` 应为 0（仅 `five-mics` 因本机开麦采集有 1 个输入 Source）。v15-beta1 历史对照：routing 2 路由=3 个 App Source，lifecycle 30 路由=60 个 App Source（30 路由+30 speechMeter）。
- 生命周期 GC 堆检查：停止合成音轨、释放探针后 `HeapProfiler.collectGarbage`（多轮）+ `Runtime.queryObjects(prototype)`；`GainNode` 计数过滤 QA 自有节点（`__audit.ownNodes`）。round 5 曾暴露 `p.stopMeter` 闭包被 `#people` 旧 DOM 行持有导致 speechMeter Source 未回收；v15-beta1 已修（`removePerson` 置空 `p.stopMeter`/清空 peer 映射）。v16 起 SpeechMeter 不再新建 Source，只断开自己的 Analyser；GC 断言仍要求路由 Source/Gain 归零。
- 成员音量 0% 通过 `targetGain=0` 物理静音，但诊断 `reason` 仍为 `ok`（`muteReason` 为空）；静音分类由 deaf/share-muted/member-muted 覆盖。这是当前实现语义，已在结果中标注。
- `rejoin` 的模块加载证据来自真实 `AudioWorklet.addModule` 原型观测（每次调用记录 URL、成功/失败、所属输入 AudioContext 的创建序号）；重连前旧 `moduleReady` 缓存失效问题由该组覆盖（修复后 1→2→3 次、ctxId 各不相同）。
- 跨组隔离：同一 Chrome profile/origin 的 `localStorage` 会跨测试组保留；`defaults` 组末尾会留下 `siNoise=0`（高通 20Hz）。`rejoin` 在开始前清理 `siNoise/siVolumeV2/siGate` 并重载页面，再验证默认降噪开（65Hz）；否则全量运行时会把 defaults 的状态带进来（已实测仅此组受影响）。其它 app 组不依赖输入默认值。
- `multi-talker` 的“爆音”判据为 limiter 输出绝对峰值 `< 1.0`（另加 `< 0.999` 边界检查），不把 `DynamicsCompressor` 参数存在当作通过；如未来 limiter 调参或增加安全限幅，重新运行即可得到新峰值。
- 常驻 muted 锚点：`anchorMuted=true`（设计状态）永不算作用户静音；`element-muted` 仅在纯分类函数分支中验证（浏览器运行路径按设计不会触发）。
- 输出设备：Chrome 的 Fake Audio Output 仅用于真实 `setSinkId` 基线；失败/设备消失为注入。真实物理设备、蓝牙/USB 热插拔未验证。
- 立体声：无 SFU 远端应答；`configureSoundTransceiver` 试图给 Opus fmtp 加 `stereo=1` 被 Chrome `setCodecPreferences` 拒绝（`InvalidModificationError`），应用回退原能力并记录；本端 offer `opus/48000/2` fmtp 无 `stereo=1`；`remoteNegotiated=false`。**不宣称服务端/线上立体声已生效**；未修改 SFU。
- 共享声音/屏幕码率是发送端 `RTCRtpSender` 参数；真实服务端是否执行、线上实际码率未验证。
- 自动播放：验收 Chrome 强制允许自动播放；`NotAllowedError` 由 `HTMLMediaElement.play` 注入。真实浏览器策略未验证。
- 无 SFU：30 成员为合成音轨 + 页面内 `attach`/`receive`/`removePerson`；信令为本地桩。页面内真实本地 P2P loopback 仅用于 `architecture` 证据（真实远端 track）。

## 维护（接口变动时）

- 应用接口依赖（落盘版本 `site/app.js`）：`audioDiagnostics()`、`audioRouteStats()`、`attach/removePerson/replace/receive/watch/leave`、`setOutputDevice/recoverOutputAudio/handleDeviceChange`、`limit`、`resumeRemotePlayback`、`ensureBoostedAudio`、`setAudioGain`、`classifyRemoteAudio`、`parseOpusSdp`、`screenBitrate`、`profiles`、`SHARE_EGRESS_BUDGET`、`window.soundIsleAudioDebug`（含 `outputCtx/audioBus/audioLimiter/outputGuard`）、`#audioDiag*`/`#audioBeta`、`#unlock`、`#audios`、`#people`、`#shares`、`#deaf`、`#mic`、`#screen`、`#outDevice`、`#speakerSelect`、`#volume`、`#noise`、`#defaults`。
- 页面内原型审计（`scripts/browser/lib/audit-preload.js`）只观察真实 API（`AudioContext`、`create*Source/Gain/Compressor/Destination`、`connect/disconnect`、`setSinkId`、`play`、`resume/suspend/close`），默认不改变应用行为；仅当测试显式设置 `__audit.sinkBehavior` / `playBehavior` 时做故障注入。合成音轨 helper 使用自有 AudioContext，并以 `ownNodes` 标记，避免污染应用堆计数。
- 页面内直接调用 `receive`/`attach` 等是夹具手段（无 SFU）；真实 UI 事件（按钮/滑杆/表单）尽量优先。

## 可选环境探针

`scripts/browser/probe-capabilities.mjs`（不计入通过/失败）启动一次隔离 headless Chrome，打印 autoplay/Fake 设备/`setSinkId`/合成音轨/`MediaElementSource` 行为，便于新环境诊断。临时开发探针 `_probe-*.mjs` 已删除。
