# SoundIsle 网页音频诊断 v18 · 真实无头 Chrome 验收报告

- 生成时间：2027-01-01T10:31:28.431Z
- 结果文件：`tests/browser/results/summary.json`（同内容最新副本 `tests/browser/results/summary.json`）
- 复跑命令：`node scripts/browser/run-audio-acceptance.mjs --group=all`
- Git：分支 `test/web-audio-v18` @ `10c6280`
- 环境：Node v24.22.3；Chrome Chrome/159.0.8154.113（@d5259508ce2741a8a95a777bc5322901f84ffbf2）；平台 win32 x64
- Chrome 参数：`--headless=new --user-data-dir=<isolated-temp-profile> --mute-audio --autoplay-policy=no-user-gesture-required --use-fake-device-for-media-stream --use-fake-ui-for-media-stream --remote-debugging-port=0 --no-first-run --no-default-browser-check --disable-extensions --disable-background-networking --disable-component-update --disable-sync --disable-default-apps --disable-domain-reliability --disable-client-side-phishing-detection --disable-background-mode --disable-background-timer-throttling --disable-backgrounding-occluded-windows --disable-renderer-backgrounding --no-pings --disable-features=Translate,MediaRouter,OptimizationHints,InterestFeedContentSuggestions,CalculateNativeWinOcclusion --window-size=1280,960 --hide-scrollbars about:blank`
- 隔离 profile：`<isolated-temp-profile>/soundisle-browser-qa-XXXXXX (deleted after run)`（临时目录，运行结束删除）
- 本地静态服务：`http://127.0.0.1:<ephemeral-port>`（仅 127.0.0.1；/ws 为本地信令桩，无 SFU、无生产请求）
- 汇总：**12/12 组通过**，断言 458/458 通过

> 说明：本报告只把“真实 Chrome 中执行”的页面代码、真实 WebAudio/WebRTC/AudioWorklet 行为计为浏览器验收；合成音频、故障注入、合成成员/消息、以及在页面内驱动的内部函数均在对应位置明确标注。**没有**连接生产、SFU、真实蓝牙/USB 设备或真人 30 人。

## 覆盖分类（先看这里）

| 分类 | 本报告中的内容 |
|---|---|
| 真实 Chrome 中执行 | 真实 `site/app.js` / `site/gate.js` 在真实无头 Chrome 159 页面内运行：WebAudio 图、AnalyserNode 信号测量、`<audio srcObject>` 锚点、RTCPeerConnection 真实 sender/getParameters/setParameters、本地 P2P loopback 远端轨道、OfflineAudioContext AudioWorklet、真实 DOM/设置面板。 |
| 合成音频 | WebAudio oscillator→MediaStreamAudioDestinationNode 合成音轨作为远端语音/共享声音；WAV blob 对照；本地 P2P loopback 的合成音源。 |
| 故障注入 | 输出 `setSinkId` 拒绝、`play()` 抛 NotAllowedError、`devicechange`/`enumerateDevices` 设备消失、合成 track muted 事件、`getDisplayMedia` 假共享（若启用）、页面内部函数直接调用（`receive`/`attach`/`removePerson`/`limit` 等）与清除 15s 媒体 watchdog。均标注在对应断言/备注。 |
| 未验证（不宣称） | 真实蓝牙/USB/耳机扬声器与真实设备切换、真人 30 人同时通话、真实 SFU 的应答 SDP/立体声协商/码率实际生效、真实系统共享声音采集、真实用户 Chrome 配置与非无头 GUI 窗口。 |

## 重要发现

### v18-schema3 诊断版：RTP/暂停恢复/route 计数 + 窗口增量 + 脱敏导出；音频行为与 v17 相同

v18 从 v17 线上版本（`test/web-audio-v17`，`5d9422d`）切出，只增加诊断：保留 v17 的统一远端路由与单 MediaStreamSource、说话高亮复用现有 AnalyserNode、成员语音/共享声音独立音量与静音、输入门限/压缩/限幅、AGC/原生行为、SFU、码率与 UDP 缓冲区全部不变。设置面板“导出诊断”/“复制”即时读取 `up`/`down` 的 `getStats()`，输出入站/出站/远端报告/候选对/原始 stats，以及 AudioContext、route 数量、audio 元素暂停计数、设备变化和本机路由实测信号。

**schema 3 新增**：规范字段 `silentConcealedSamples`、`concealmentEvents`、`jitterBufferDelayAvgMs`、`jitterMs`；暂停/恢复配对与首次暂停/首次恢复/最后异常时间（`runtime.elementTransitions` 及每 route）；每次导出与上次导出的窗口增量（`windowDelta`/`sampling`）；route 创建/替换/释放/活跃计数（`routeCounters`）；`productionTouched`、`realListening` 与 `unverified[]` 范围声明。导出前应用内脱敏：成员/设备别名、IP 与本地路径替换、token/房间码/密码/私钥等敏感键删除，不保存原始音频。真实无头 Chrome 中点击“导出诊断”确实经浏览器下载 JSON 并经 Node 解析；按钮恢复原文，toast 说明已脱敏。

真实入站/出站 RTP 行由 `scripts/e2e/five-client-sfu.mjs` 在本地真实 SFU 上另行验证（本地 SFU + 合成 WAV，不是生产固定房间或真人听感）；网页文本中若当前无 RTP 行会明确写“无入站/出站 RTP 数据”。

| 测量 | 结果 |
|---|---|
| 真实点击导出得到的文件 | soundisle-web-v18-schema3-diagnostics-20270101-183103.json（23913 字节） |
| bundle 元数据 | soundisle-web-audio-diagnostics · schema 3 · web-v18-schema3 / 20270101-schema3 |
| 范围/隐私 | productionTouched=false · realListening=false · 已脱敏=true · 未验证项 3 |
| route 计数 / 暂停-恢复配对 | created=2 · replaced=0 · released=1 · active=1 · pause=1 / resume=1 |
| AudioContext / route / 暂停计数 | 输出 running · 输入 running · route 1 · 当前暂停元素 0 · 事件 pause/playing/ended/error=1/2/0/0 |
| 只读的现有 Analyser 路由信号（别名） | [mic] 成员1 · RMS 0.02094 · RMS dB -33.58 · speaking=true |
| 本无 SFU 环境的 RTP 行 | inbound=0 · outbound=0 · raw getStats up=17 / down=1 |

- 本组真实暂停→恢复一次远端 `<audio>` 锚点，断言 pause/resume 配对从 0→1、首次暂停/恢复时间戳、`windowDelta={pause:1,resume:1}`、route 计数窗口增量，以及本地 SFU E2E 的每客户端 4 条入站流与出站字段。schema 2（v17）兼容读取由 `tests/automation-result.test.mjs` 用仓库内真实 v17 诊断文件验证；缺少 schema 3 新字段时明确列为缺失，不能当 pass。
- 本机 SFU 未协商 `ssrc-audio-level` 时 Chrome 的 RTP `audioLevel` 为 0；诊断因此另附 `runtime.routeSignals`，它通过**已存在的**说话高亮 AnalyserNode 只读取样（不新建 Source、不做额外解码），用于区分“RTP 在走但本机路由无声”。该字段不是 RTP 指标，报告中应与 `rtp.inbound[].audioLevel` 分开解读。
- 导出 JSON 已脱敏：成员/设备为别名，IP/候选地址与本地路径替换为 `<redacted-*>`，token/房间码/密码/私钥等敏感键删除；仍请仅发给项目团队。v18 尚未部署到线上；线上仍为 v17-diagnostics1。真实设备听感/生产固定房间不在自动化覆盖内。

### 5 人全开麦断续/机器人音 → 修复重复 SpeechMeter MediaStreamSource，并让 >100% 音量不再走 MediaElementSource

用户反馈（2026-12-31）：Chrome 网页版线上 v14；5 人房间即卡，即使只有 1 人说话；5 人麦全开；有人把队友音量调到 100% 以上；没有人共享屏幕；房间里多人反馈断续和机器人/爆音。代码核对发现，v14 对每个远端 mic 额外调用 `createMediaStreamSource(new MediaStream([track]))` 做说话高亮（`site/performance.js` 的 `speechMeter`），同时该远端轨道仍由 `<audio>` 播放；用户把队友音量调到 >100% 时又走 `outputCtx.createMediaElementSource(<audio>)`（真实 Chrome 159 已证明该路径对 MediaStream 失效/异常）。5 人全开麦意味着每个客户端有 4 条远端 mic，同时被 2 条音频路径消费。

v15-beta1 虽把远端播放统一为 `createMediaStreamSource → Gain → 总线 → 限幅 → 单输出 AudioContext`，但**保留了同一个 `speechMeter`**：每条远端 mic 仍多开一个位于输入 AudioContext 的 MediaStreamSource，等于同一轨道被两个 WebAudio 图重复拉取。v16 将说话高亮改为在**已有**音频图上做被动扇出：远端用路由 Source 上的 Analyser（同 outputCtx），本机用输入处理器 gate/gain 上的 Analyser，并移除本机 fallback meter 对 outgoing track 的二次 MediaStreamSource。>100% 音量继续走 v15 的统一 WebAudio 路线（无 MediaElementSource）。

| 测量 | 结果 |
|---|---|
| v15-beta1 历史对照（routing）：2 条远端路由 → App MediaStreamSource | 3（2 路由 + 1 speechMeter） |
| v18 本次（继承 v16 修复；routing）：2 条远端路由 → App MediaStreamSource | 2（2 路由 + 0 电平表） |
| v15-beta1 历史对照（lifecycle）：30 条远端路由 → App MediaStreamSource | 60（30 路由 + 30 speechMeter） |
| v18 本次（继承 v16 修复；lifecycle）：30 条远端路由 → App MediaStreamSource | 30（仅路由；meterSources=0） |
| v18 本次（five-mics，5 人/4 远端全开麦、全员 200%）：每路远端 App MediaStreamSource | 1（就是路由 Source；旧重复源=0） |
| five-mics：本机 + 4 远端全房间 App MediaStreamSource | 5（4 路由 + 1 本机输入采集） |
| five-mics：真实 master 最终输出（3 个窗口） | 峰值 0.6396（<1.0）；RMS 0.4522（>0.02） |

- 5 人全开麦下，房间内每个客户端都同时受影响的共同因素是重复的远端音频图；本机把某人音量调到 >100% 又额外触发旧 MediaElementSource 路径。说话者最近一次静音后高亮清除、路由仍保留，验证新 Analyser 高亮确实由路由信号驱动而不是仅存在节点。
- `five-mics` 通过真实 `#mic` 点击打开本机假麦克风，并直接注入 4 条合成远端音轨（1 路 amp 0.25 说话 + 3 路 amp 0.0001 开麦近静音），4 路成员音量均设 200%；记录每路轨道的 App Source 数、路由 Source/Analyser、说话高亮、静音后清除与 master 最终输出。
- 边界：本报告为 v18 诊断增强构建；音频图与 v17 相同。本组仍是隔离 headless Chrome + 合成音轨、无 SFU 应答；本地真实 SFU 五客户端 E2E 另行验证，真人 5 人房间/真实声卡听感仍待参与者复验。

### 真实 Chrome 159：`createMediaElementSource` 无法输出 MediaStream 音频 → 改用 `createMediaStreamSource` + 常驻 muted 锚点

开发期对照发现并已由本报告的 `architecture` 证据组在验收命令下重新实测：在真实无头 Chrome 中，凡是 `srcObject` 挂 MediaStream 的 `<audio>`/`<video>`，经 `createMediaElementSource` 接入 WebAudio 后输出恒为静音——即使元素 `paused=false`、`currentTime` 正常前进，即使远端轨道确实在收发（真实本地 RTCPeerConnection loopback 的 inbound-rtp 有包且 audioLevel>0）。本地 WAV/blob 媒体经 `createMediaElementSource` 正常出声，说明不是 WebAudio 或 MediaElementSource 本身失效，而是 MediaStream 源不被该节点承载。

因此原 task-5 设想的“所有远端音频（含默认 100%）走 MediaElementSource、a.volume=1”会让远端语音/共享声音在真实 Chrome 中全部无声，而静态 Node 测试仍会全绿。lead 与 web-app 已据此改道：远端音频用 `createMediaStreamSource(new MediaStream([track])) → 每路 GainNode → 共享 bus → DynamicsCompressor → 母带安全软限幅 WaveShaper（outputGuard，ceiling 0.98）→ 单一输出 AudioContext → setSinkId`，并为每条远端路由保留一个**恒 muted、volume=1** 的 `<audio>` 锚点消费同一 stream，仅用于驱动 Chrome 的 WebRTC 解码器（Chrome 的远端解码器需要 HTMLMediaElement 消费者；没有锚点时 `createMediaStreamSource` 同样静音）。

本报告其余路由/音量/生命周期/诊断断言均针对落盘后的 StreamSource+锚点架构；`routing` 组用 AnalyserNode 直接测量路由 GainNode 的真实 RMS，确认默认 100% 可听、100%→200% 增益约 2 倍、静音时输出≈0。

| 测量 | 结果 |
|---|---|
| 合成 WebAudio 音轨 → `<audio>` 播放 → `MediaElementSource` → analyser RMS | 0.000（元素 currentTime=1.33s，仍在前进） |
| 同一合成音轨在源 AudioContext 内的 RMS（证明音轨本身有信号） | 0.035 |
| 同一合成 MediaStream → 常驻 muted `<audio>` 锚点 + `createMediaStreamSource` → analyser RMS | 0.035 |
| WAV blob → `<audio>` → `MediaElementSource` → analyser RMS（对照：MediaElementSource 正常） | 0.141 |
| 本地 P2P loopback 远端轨道（真实 RTCPeerConnection→Opus→远端 track）→ `<audio>` → `MediaElementSource` RMS | 0.000（inbound 收包 102，audioLevel=0.0504） |
| 同一远端轨道 → 常驻 muted 锚点 + `createMediaStreamSource` → analyser RMS | 0.035 |

- 开发期额外对照（不在本验收命令的 Chrome 参数内）：去掉 `--mute-audio` 后结果完全相同（MediaElementSource 为 0，StreamSource+锚点为 0.0354），因此不是静音标志造成；验收运行仍严格使用要求的 `--mute-audio`。
- 顺序变体（source 早于/晚于 srcObject/play、暂停后再播）、fake mic 流、video+audio 元素同样为 0，且控制台无任何警告——这是静默失败，静态测试与仅看 `currentTime` 的测试都发现不了。
- Chrome 的 WebRTC 解码器需要 HTMLMediaElement 消费者：仅 `createMediaStreamSource` 而无任何 `<audio>` 消费者时远端轨道同样为 0；挂上 muted `<audio>` 锚点后立即可听（本报告 `architecture` 组也覆盖了这一点：先测锚点+StreamSource）。
- 真实 SFU 远端场景已由本地真实 SFU 五客户端 E2E 另行覆盖；真实 GUI 声卡输出与真人听感仍未验证（本环境不能起可见窗口/接生产），报告不宣称已做真机听感验收。

### 测试口径：真实执行 vs 合成 vs 故障注入

本报告所有“真实 Chrome”断言都在由 `scripts/browser/run-audio-acceptance.mjs` 启动的**全新隔离** headless Chrome（`--headless=new`、临时 `--user-data-dir`、`--mute-audio`、允许自动播放、Fake 媒体设备、随机 DevTools 端口）中，对真实 `site/index.html` + `site/app.js` + `site/gate.js` 页面执行。没有连接任何已有 Chrome 调试端口，没有访问生产或 `/stats`，没有启动可见窗口。

远端轨道由 WebAudio oscillator→`MediaStreamAudioDestinationNode` 合成；共享声音也是合成音轨。页面内 `attach`/`removePerson`/`receive`/`limit` 等内部函数被直接调用以注入合成成员和故障；没有真实 SFU 转发。`architecture` 组额外用页面内两个 `RTCPeerConnection` 做本地 loopback 生成**真实远端 track**。

所有故障注入（输出 `setSinkId` 拒绝、`play()` 抛 `NotAllowedError`、设备列表缺失 + 合成 `devicechange`、track `mute` 事件、假 `getDisplayMedia`）均在对应断言/备注中逐条标出；输出设备测试**不是**真实蓝牙/USB 硬件测试。

### 多人同时说话不爆音：8 路高电平合成语音暴露 limiter 过冲，新增 outputGuard 安全软限幅

`multi-talker` 组用 8 条高电平合成远端语音（不同频率，amp 0.30–0.34，成员音量 200% → 每路 Gain=2）同时播放，QA Analyser 分别接 `audioBus` 输出（limiter 前）、`audioLimiter` 输出（limiter 后）与最终进入 destination 的 master 输出节点，实测真实输出峰值/RMS。

加入安全限幅前的一次同场景实测（历史运行）：master limiter（threshold=-6dB、knee=6、ratio=12、attack=2ms、release=180ms）虽已显著介入（输入峰值 4.31 → limiter 后 1.16，−14.3dB 增益衰减），但 limiter 后峰值仍达 1.1626（三个窗口 1.163/1.150/1.150，稳态也过冲），超过满刻度约 16%——WebAudio DynamicsCompressor 不是 brickwall。按 lead 要求未放宽断言，web-app 在 limiter 后、destination 前增加 WaveShaper 安全软限幅 `outputGuard`（≤0.70 透明、渐近上限 0.98、2x oversample）。

修复后本次实测：最终 guard 输出峰值 0.9229（<1.0 且 <0.99）、最终 RMS 0.4422（可听），limiter 后过冲 1.1560 仍保留为证据（由后级 guard 压低 0.2331）；主 limiter 仍显著介入（峰值比 0.272、RMS 比 0.354、reduction -14.10 dB）；整体最终峰值仅为无保护理论相干峰值（≈5.08）的 18.2%。

| 测量 | 结果 |
|---|---|
| 8 路高电平合成语音：无保护理论相干峰值 / 实测 limiter 前峰值 | ≈5.08 / 4.2434（limiter 前 RMS 1.2733） |
| 修复前 limiter 输出峰值 / RMS / 最大衰减（历史运行） | 1.1626 / 0.4448 / −14.32 dB（过冲 >1.0，当时失败） |
| 修复后 limiter 输出峰值（保留为证据） | 1.1560（仍过冲，由后级 guard 处理） |
| 修复后最终 guard 输出峰值 / RMS | **0.9229** / **0.4422**（<1.0、<0.99，RMS>0.02 且 >0.1） |
| guard 降幅 / 整体相对无保护理论峰值 | 0.2331 / 18.2% |

- 实测为 8 条不同频率正弦合成音轨，不是真人 30 人/真实 SFU 混音；但经过真实应用路由、共享 bus、DynamicsCompressor 与 WaveShaper，并由真实 AnalyserNode 在最终输出节点采样。
- 同时验证 `window.soundIsleAudioDebug.outputGuard` 存在、最终进入 destination 的节点确为 WaveShaperNode（不是仅暴露未接线）；limiter 参数不再固定旧值，测试只要求其为真实 DynamicsCompressor 并显著介入。

## 运行安全与隔离检查

| 断言 | 结果 | 实测 | 期望/范围 |
|---|---|---|---|
| ✅ Chrome 以 --headless=new 启动（无可见窗口） | pass |  |  |
| ✅ Chrome 使用 --mute-audio | pass |  |  |
| ✅ Chrome 使用 --autoplay-policy=no-user-gesture-required | pass |  |  |
| ✅ Chrome 使用 --use-fake-device-for-media-stream | pass |  |  |
| ✅ Chrome 使用 --use-fake-ui-for-media-stream | pass |  |  |
| ✅ Chrome 使用 --remote-debugging-port=0（随机端口，不接用户现有调试端口） | pass |  |  |
| ✅ Chrome 使用隔离临时 --user-data-dir | pass | `<isolated OS temp profile, removed after run>` |  |
| ✅ 本地静态服务仅绑定 127.0.0.1 且端口不在 servers.js 桌面端口段 20000–47000 | pass | `59767` |  |
| ✅ 浏览器版本来自本次新启动的 Chrome 且强制 --headless=new | pass | `Chrome/159.0.8154.113` |  |
| ✅ Chrome 页面无未捕获异常（所有测试组） | pass | `[]` |  |
| ✅ 页面未发起任何外部网络请求（仅 127.0.0.1 本地静态服务/WS 与页面内 blob/data） | pass | `[]` |  |
| ✅ 页面未请求 /stats 或 /pc/*（本地服务拒绝记录为空） | pass | `[]` |  |
| ✅ 页面未访问生产域名或用户现有 Chrome 调试端口 | pass | `{"chromePort":59768}` |  |
| ✅ 本地信令桩确实收到真实加入流程（join）+ offer | pass | `{"joinRequests":17,"offers":17}` |  |

## 分组结果

| 分组 | 说明 | 状态 | 断言 | 耗时 |
|---|---|---|---|---|
| [architecture](#architecture) | 证据：MediaElementSource 对 MediaStream 静音 vs MediaStreamSource+锚点可听（合成音轨 + 本地 P2P 远端轨道 + WAV 对照） | ✅ PASS | 13/13 | 5.7s |
| [routing](#routing) | 远端统一 WebAudio 链路：StreamSource→Gain→Bus→Limiter→输出、真实 RMS、默认 100% 经 WebAudio、100→200%、开麦与锚点自愈不中断、语音+共享声音同时 | ✅ PASS | 49/49 | 6.1s |
| [volume](#volume) | 音量 0–200% 与独立静音：成员语音/共享声音各自音量、共享静音按钮、deaf、成员静音分类（真实 GainNode + Analyser RMS + diag） | ✅ PASS | 44/44 | 13.8s |
| [lifecycle](#lifecycle) | 30 个合成成员同时播放；批量/逐个 removePerson 后路由/Source/Gain/DOM 归零；5 轮 150 路由无增长、GC 后堆对象归零、leave 关闭输出/输入 AudioContext | ✅ PASS | 66/66 | 10.6s |
| [output](#output) | 输出设备：setSinkId 拒绝→回退默认/清空选择/toast/诊断/恢复播放；devicechange 设备消失→回退；恢复后重新应用（全部为故障注入，非真实蓝牙/USB） | ✅ PASS | 27/27 | 9.1s |
| [diagnostics](#diagnostics) | 远端音频诊断：NotAllowedError 自动播放拦截、track ended（真实 track.stop）、track mute、输出 context suspended 分类与 UI 展示；常驻 muted 锚点不误报 element-muted | ✅ PASS | 57/57 | 12.3s |
| [bitrate](#bitrate) | 共享声音码率：真实 RTCRtpSender 上 sound=96000 / mic=32000；屏幕档位预算与多人限码率逻辑不变；立体声证据（能力/本端 SDP/声道路径）；共享启动调用 limit(sound) | ✅ PASS | 39/39 | 1.9s |
| [gate](#gate) | 真实 AudioWorklet 说话门限：正常/轻声、低噪不误开、词尾释放、-65 直通、400% 限幅（OfflineAudioContext） | ✅ PASS | 50/50 | 2.3s |
| [defaults](#defaults) | 输入默认值 HTML/JS=100%、高通 65Hz（噪声开）、保存值保留、恢复默认、版本与诊断 UI 标记 | ✅ PASS | 55/55 | 4.6s |
| [rejoin](#rejoin) | 离开→重新加入→再次开麦（2 轮）：新输入 AudioContext 重新 addModule(/gate.js)，speech-gate AudioWorkletNode 成功创建、filter 65Hz、tracks.mic live、无 InvalidStateError、输入/输出 context 关闭 | ✅ PASS | 28/28 | 2.6s |
| [multi-talker](#multi-talker) | 8 路高电平合成远端语音同时播放（amp 0.30–0.34、成员音量 200%）：master limiter 输出峰值<1.0、限幅显著介入、RMS>0.02 可听（真实 Analyser 接 bus 与 limiter 输出） | ✅ PASS | 15/15 | 4.5s |
| [five-mics](#five-mics) | 5 人房间复现（本机开麦 + 4 路远端全开麦、全员 200%）：每路远端仅 1 个路由 Source、无重复 SpeechMeter Source；说话高亮与 200% 播放仍正常 | ✅ PASS | 15/15 | 5.0s |

## architecture

**证据：MediaElementSource 对 MediaStream 静音 vs MediaStreamSource+锚点可听（合成音轨 + 本地 P2P 远端轨道 + WAV 对照）** · 状态：✅ PASS · 耗时 5.7s

- 分类标签：真实 Chrome 中执行（WebAudio/RTCPeerConnection/Opus 本地 loopback）；合成音频（oscillator→MediaStreamDestination；WAV blob）；本地 P2P loopback 远端轨道（真实 RTCPeerConnection，未经 SFU）
- 备注：本组不使用 site/app.js；页面只加载 index.html 的站点文件，脚本在页面内构造 WebAudio 与本地 RTCPeerConnection。
- 备注：本地 P2P loopback 是真实的 RTCPeerConnection + Opus 编解码 + 真实远端 MediaStreamTrack，但未经 SFU、无网络；合成音源为 oscillator。
- 备注：开发期额外对照（--mute-audio 去除后）得到相同结论；本验收命令固定使用 --mute-audio。

| 断言 | 结果 | 实测 | 期望/范围 |
|---|---|---|---|
| ✅ 页面为真实 Chrome Headless 且文档可见 | pass | `true` |  · visibility=visible |
| ✅ 合成音轨源上下文 RMS > 0.02（证明 WebAudio 音轨本身有信号） | pass | `0.0354` | [0.02, +∞] · > 0.02 |
| ✅ 合成 MediaStream → <audio> → MediaElementSource 输出 RMS ≈ 0（Chrome 静音） | pass | `0` | [-∞, 0.0008] · < 0.0008 |
| ✅ 对照：WAV blob → <audio> → MediaElementSource 输出 RMS > 0.08（机制本身正常） | pass | `0.1414` | [0.08, +∞] · > 0.08 |
| ✅ 合成 MediaStream + muted <audio> 锚点 → createMediaStreamSource 输出 RMS > 0.02（可听） | pass | `0.0354` | [0.02, +∞] · > 0.02 |
| ✅ 锚点 + StreamSource RMS 与源音轨 RMS 比例在 0.7–1.3 | pass | `1.0001` | [0.7, 1.3] |
| ✅ MediaStream 元素仍在播放（paused=false，currentTime>0.3s） | pass | `true` |  · currentTime=1.327897 |
| ✅ 本地 P2P loopback 两端连接成功（真实远端 track） | pass | `true` |  · {"pc1":"connected","pc2":"connected"} |
| ✅ 真实远端轨道有 RTP 收包且 audioLevel > 0.01（远端音频确实在流动） | pass | `true` |  · packets=102, audioLevel=0.05044709616382336 |
| ✅ 真实远端轨道 → <audio> → MediaElementSource 输出 RMS ≈ 0（Chrome 静音） | pass | `0` | [-∞, 0.0008] · < 0.0008 |
| ✅ 同一真实远端轨道 + muted 锚点 → createMediaStreamSource 输出 RMS > 0.01（可听） | pass | `0.0354` | [0.01, +∞] · > 0.01 |
| ✅ 远端 MediaElementSource 元素也在播放（currentTime>0.3s） | pass | `true` |  · currentTime=1.966264 |
| ✅ 远端 muted 锚点处于静音且播放中 | pass | `true` |  · {"muted":true,"paused":false} |

<details><summary>证据数据（JSON 摘要，完整见结果 JSON）</summary>

```json
{
  "measurements": {
    "localMediaElementSourceRms": 0,
    "localMediaElementCurrentTime": 1.327897,
    "localToneRms": 0.03535638153521801,
    "localStreamSourceRms": 0.035358507129535525,
    "wavMediaElementSourceRms": 0.1414362970958069,
    "remoteMediaElementSourceRms": 0,
    "remoteStreamSourceRms": 0.03539868158436464,
    "remoteInboundAudioLevel": 0.05044709616382336,
    "remoteInboundPackets": 102
  },
  "localMediaElementSource": {
    "rms": 0,
    "peak": 0,
    "elementPaused": false,
    "elementCurrentTime": 1.327897,
    "elementReadyState": 4
  },
  "localTone": {
    "rms": 0.03535638153521801,
    "peak": 0.04999999701976776
  },
  "localStreamSource": {
    "rms": 0.035358507129535525,
    "peak": 0.049999989569187164,
    "anchorMuted": true,
    "anchorPaused": false,
    "anchorCurrentTime": 0.86712
  },
  "wavMediaElementSource": {
    "rms": 0.1414362970958069,
    "peak": 0.19998779892921448,
    "elementPaused": false,
    "elementCurrentTime": 1.019012
  },
  "remoteWebRtcLoopback": {
    "pcStates": {
      "pc1": "connected",
      "pc2": "connected"
    },
    "remoteTrackReadyState": "live",
    "remoteTrackSettings": {
      "channelCount": 1,
      "deviceId": "1acb5e7d-3839-4456-9852-359b504691d5",
      "latency": 0.01,
      "sampleRate": 48000,
      "sampleSize": 16
    },
    "mediaElementSource": {
      "rms": 0,
      "peak": 0,
      "elementPaused": false,
      "elementCurrentTime": 1.966264,
      "elementReadyState": 4
    },
    "streamSource": {
      "rms": 0.03539868158436464,
      "peak": 0.050537109375,
      "anchorMuted": true,
      "anchorPaused": false,
      "anchorCurrentTime": 0.858318
    },
    "inboundStats": [
      {
        "packetsReceived": 102,
        "bytesReceived": 7948,
        "audioLevel": 0.05044709616382336,
        "channels": null
      }
    ],
    "inboundPackets": 102,
    "inboundAudioLevel": 0.05044709616382336
  },
  "environment": {
    "userAgent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) HeadlessChrome/159.0.0.0 Safari/537.36",
    "headlessUa": true,
    "visibility": "visible"
  }
}
```

</details>

## routing

**远端统一 WebAudio 链路：StreamSource→Gain→Bus→Limiter→输出、真实 RMS、默认 100% 经 WebAudio、100→200%、开麦与锚点自愈不中断、语音+共享声音同时** · 状态：✅ PASS · 耗时 6.1s

- 分类标签：真实 Chrome 中执行（真实 site/app.js 页面 + 真实 WebAudio 节点图 + AnalyserNode 实测 + fake 麦克风设备）；合成音频（WebAudio oscillator→MediaStreamDestination 合成远端音轨）；页面内 attach/receive 注入 + 清除 15s 媒体 watchdog（本地信令桩，无 SFU）；无故障注入
- 备注：“远端音频”全部为页面内合成的 WebAudio 音轨（oscillator→MediaStreamDestination）；真实音源/真实 SFU 不在此组范围。
- 备注：本组用 AnalyserNode 直接接在真实路由 GainNode 上测量信号（默认 100% 时 G=1，实际出声），排除了只检查 currentTime/节点存在却无声的假阳性。

| 断言 | 结果 | 实测 | 期望/范围 |
|---|---|---|---|
| ✅ 2 条远端路由活跃 | pass | `2` | `2` |
| ✅ 2 个 DOM 解码锚点；0 个 MediaElementSource | pass | `2/0` | `2/0` |
| ✅ 活跃 WebAudio source 数=2（StreamSource），MediaElementSource=0 | pass | `2/0` | `2/0` |
| ✅ 活跃 Gain=2；audioRouteStats 同步 | pass | `2/2` | `2/2` |
| ✅ audioRouteStats: activeRoutes/streamSources/mediaElementSources/audioElements/anchors | pass | `2,2,0,2,2` | `2,2,0,2,2` |
| ✅ 输出 AudioContext 单一、running、latencyHint=interactive、createCount=1、closeCount=0 | pass | `true` |  · {"state":"running","latencyHint":"interactive","createCount":1,"closeCount":0,"bus":{"exists":true,"limiter":{"threshold":-6,"knee":6,"ratio":12,"attack":0.0020000000949949026,"release":0.18000000715255737},"guard":{"exists":true,"knee":0.7,"ceiling":0.98,"transparentBelow":0.7,"oversample":"2x","curveSize":8193,"curveLength":8193,"endpoint":0.9211996793746948,"channelCount":2,"channelCountMode":"max"},"busGain":1,"busChannelCount":2,"limiterChannelCount":2,"limiterChannelCountMode":"clamped-max"},"error":null,"sinkSupported":true} |
| ✅ 共享总线/限幅器存在（bus gain=1、limiter ratio=12 且已连接） | pass | `true` |  · {"exists":true,"limiter":{"threshold":-6,"knee":6,"ratio":12,"attack":0.0020000000949949026,"release":0.18000000715255737},"guard":{"exists":true,"knee":0.7,"ceiling":0.98,"transparentBelow":0.7,"oversample":"2x","curveSize":8193,"curveLength":8193,"endpoint":0.9211996793746948,"channelCount":2,"channelCountMode":"max"},"busGain":1,"busChannelCount":2,"limiterChannelCount":2,"limiterChannelCountMode":"clamped-max"} |
| ✅ 默认 100% 下全部路由结论=ok；总体结论=ok | pass | `ok/ok/ok` | `ok/ok/ok` |
| ✅ 默认 100% 未经元素音量直连：level=1、targetGain=1、GainNode≈1、a.volume=1、锚点恒 muted | pass | `true` |  · {"level":1,"targetGain":1,"gainNodeValue":1,"volume":1,"anchorMuted":true} |
| ✅ 共享声音路由同样 level=1/targetGain=1/GainNode≈1/a.volume=1/anchorMuted=true | pass | `true` |  |
| ✅ 语音 路由 chain 标记：StreamSource、无 MediaElementSource、有锚点 | pass | `MediaStreamAudioSourceNode,true,false,true,true` | `MediaStreamAudioSourceNode,true,false,true,true` |
| ✅ 语音 路由 sourceKind=MediaStreamAudioSourceNode | pass | `MediaStreamAudioSourceNode` | `MediaStreamAudioSourceNode` |
| ✅ 语音 锚点播放中：volume=1、muted=true、paused=false、readyState>=2、srcObject/已连接 | pass | `true` |  · {"element":true,"muted":true,"volume":1,"paused":false,"readyState":4,"srcObject":true,"connected":true,"loop":false} |
| ✅ 共享声音 路由 chain 标记：StreamSource、无 MediaElementSource、有锚点 | pass | `MediaStreamAudioSourceNode,true,false,true,true` | `MediaStreamAudioSourceNode,true,false,true,true` |
| ✅ 共享声音 路由 sourceKind=MediaStreamAudioSourceNode | pass | `MediaStreamAudioSourceNode` | `MediaStreamAudioSourceNode` |
| ✅ 共享声音 锚点播放中：volume=1、muted=true、paused=false、readyState>=2、srcObject/已连接 | pass | `true` |  · {"element":true,"muted":true,"volume":1,"paused":false,"readyState":4,"srcObject":true,"connected":true,"loop":false} |
| ✅ 原型观测：活跃路由 MediaStreamSource=2 且都连到 GainNode（不依赖应用自报） | pass | `2/2` | `2/2` |
| ✅ 原型观测：无额外语音电平 MediaStreamSource（App Source=2 路由 + 0 电平表） | pass | `2/0` | `2/0` |
| ✅ 语音说话高亮复用路由 Source 上的 Analyser（同 outputCtx，不新建媒体源）；共享声音无语音表 | pass | `true` |  · [{"peerId":"qa-voice","kind":"mic","hasSpeechAnalyser":true,"analyserCtxSameAsRoute":true,"routeHasOwnSource":true},{"peerId":"qa-share","kind":"sound","hasSpeechAnalyser":false,"analyserCtxSameAsRoute":false,"routeHasOwnSource":true}] |
| ✅ 真实语音路由电平驱动“说话中”高亮：qa-voice speaking=true 且 tile.talk；共享声音不亮 | pass | `true` |  · [{"peerId":"qa-self","mic":false,"speaking":false,"talkClass":false},{"peerId":"qa-voice","mic":true,"speaking":true,"talkClass":true},{"peerId":"qa-share","mic":false,"speaking":false,"talkClass":false}] |
| ✅ 原型观测：应用未调用 createMediaElementSource | pass | `0` | `0` |
| ✅ 原型观测：远端链路未创建 MediaStreamDestination（app-created=0） | pass | `0` | `0` |
| ✅ 语音 真实图路径 = GainNode→GainNode(bus)→DynamicsCompressor→WaveShaper(outputGuard)→destination | pass | `GainNode -> GainNode -> DynamicsCompressorNode -> WaveShaperNode -> AudioDestinationNode` | `GainNode -> GainNode -> DynamicsCompressorNode -> WaveShaperNode -> AudioDestinationNode` |
| ✅ 语音 路由 source 类型=stream、未断开、所属 context=running | pass | `true` |  · {"kind":"stream","disconnected":false,"state":"running"} |
| ✅ 共享声音 真实图路径 = GainNode→GainNode(bus)→DynamicsCompressor→WaveShaper(outputGuard)→destination | pass | `GainNode -> GainNode -> DynamicsCompressorNode -> WaveShaperNode -> AudioDestinationNode` | `GainNode -> GainNode -> DynamicsCompressorNode -> WaveShaperNode -> AudioDestinationNode` |
| ✅ 共享声音 路由 source 类型=stream、未断开、所属 context=running | pass | `true` |  · {"kind":"stream","disconnected":false,"state":"running"} |
| ✅ 2 个真实 DOM 锚点均 muted=true、volume=1、paused=false、已连接、无 loop | pass | `[[true,1,false,true,true,false],[true,1,false,true,true,false]]` | `[[true,1,false,true,true,false],[true,1,false,true,true,false]]` |
| ✅ 语音锚点播放时间前进（>0.25s/0.5s） | pass | `true` |  · 0.25→0.75 |
| ✅ 共享声音锚点播放时间前进（>0.25s/0.5s） | pass | `true` |  · 0.24→0.75 |
| ✅ 成功给真实路由 GainNode 挂 Analyser 探针（2/2，sourceKind=stream） | pass | `true` |  · [{"ok":true,"gainValue":1,"sampleRate":48000,"sourceKind":"stream"},{"ok":true,"gainValue":1,"sampleRate":48000,"sourceKind":"stream"}] |
| ✅ 默认 100% 语音路由真实 RMS > 0.02（合成音轨 amp 0.05 → 期望 ≈0.0354） | pass | `0.0354` | [0.02, +∞] · rms=0.03536043152946566 |
| ✅ 默认 100% 共享声音路由真实 RMS > 0.02 | pass | `0.0354` | [0.02, +∞] · rms=0.03535658854163911 |
| ✅ 100% 时路由 GainNode 实际值≈1（真实 AudioParam） | pass | `true` |  · [1,1] |
| ✅ 两条路由同时播放（同时采样都能读到真实信号） | pass | `true` |  |
| ✅ 真实 fake 麦克风已开麦（processor 就绪、highpass 65Hz、AudioWorklet gate 存在） | pass | `true` |  · {"trackId":"f693ae1c-0592-4256-9cac-e434b6ab6b98","readyState":"live","processorCount":1,"filterType":"highpass","highpass":65,"hasGate":true,"selfAudios":2} |
| ✅ 开麦不产生远端路由/锚点变化：activeRoutes=2、sourcesCreated=2、sourcesReleased=0、routesCreated=2、锚点仍 2 | pass | `true` |  · {"activeRoutes":2,"sourcesCreated":2,"sourcesReleased":0,"routesCreated":2,"activeElements":2,"outputState":"running","summary":"ok","unlockRequired":false,"unlockVisible":false,"playFailures":0,"playBlocked":false,"routes":[{"peerId":"qa-voice","kind":"mic","reason":"ok","anchorPaused":false,"anchorMuted":true,"currentTime":3.385728,"targetGain":1,"gainNodeValue":1},{"peerId":"qa-share","kind":"sound","reason":"ok","anchorPaused":false,"anchorMuted":true,"currentTime":3.385026,"targetGain":1,"gainNodeValue":1}]} |
| ✅ 开麦后远端语音与共享声音锚点仍播放（paused=false、currentTime 前进） | pass | `true` |  · 3.39→3.79 |
| ✅ 开麦后语音真实 RMS 仍 > 0.02（未中断） | pass | `0.0354` | [0.02, +∞] · rms=0.03535918024928433 |
| ✅ 开麦后共享声音真实 RMS 仍 > 0.02（未中断） | pass | `0.0354` | [0.02, +∞] · rms=0.03535509560195826 |
| ✅ 开麦触发 resumeRemotePlayback（play 调用次数增加）且无 play 失败/阻塞 | pass | `true` |  · playCalls 4→10 |
| ✅ 开麦后总体结论=ok、无需解锁、输出仍 running、无未捕获错误 | pass | `true` |  · {"summary":"ok","errors":[]} |
| ✅ 开麦不自建远端锚点（#audios audio 仍=2） | pass | `2` | `2` |
| ✅ 人为 pause 锚点后确实处于 paused=true | pass | `true` |  |
| ✅ muted 锚点暂停后自动自愈：~750ms 内恢复 paused=false、currentTime 前进、play 调用增加 | pass | `true` |  · {"paused":false,"playBefore":10,"playCalls":11,"tBefore":3.799441,"t":4.304416} |
| ✅ 自愈后诊断：voice reason=ok、anchorPaused=false、anchorMuted=true（设计静音不算用户静音） | pass | `true` |  · {"reason":"ok","reasons":["ok"],"anchorPaused":false,"anchorMuted":true,"playSuccesses":6,"pauseEvents":1} |
| ✅ 自愈后两条路由 RMS 仍 > 0.02 | pass | `0.0354` | [0.02, +∞] · voice=0.03536799325302609, sound=0.03535993814473059 |
| ✅ 自愈后共享声音 RMS 仍 > 0.02 | pass | `0.0354` | [0.02, +∞] · > 0.02 |
| ✅ 显式 resumeRemotePlayback() 返回尝试恢复的锚点数=2 | pass | `2` | `2` |
| ✅ 显式 resumeRemotePlayback() 后锚点 paused=false、RMS > 0.02、最终结论 ok、无未捕获错误 | pass | `true` |  · {"summary":"ok","voiceReason":"ok","anchorPaused":false,"errors":[]} |

<details><summary>证据数据（JSON 摘要，完整见结果 JSON）</summary>

```json
{
  "firstSnapshot": {
    "diag": {
      "activeRoutes": 2,
      "activeElements": 2,
      "anchorElements": 2,
      "streamSources": 2,
      "mediaStreamSources": 2,
      "mediaElementSources": 0,
      "activeMediaElementSources": 0,
      "gains": 2,
      "sourcesCreated": 2,
      "sourcesReleased": 0,
      "elementsCreated": 2,
      "routesCreated": 2,
      "routesReleased": 0,
      "output": {
        "state": "running",
        "latencyHint": "interactive",
        "createCount": 1,
        "closeCount": 0,
        "bus": {
          "exists": true,
          "limiter": {
            "threshold": -6,
            "knee": 6,
            "ratio": 12,
            "attack": 0.0020000000949949026,
            "release": 0.18000000715255737
          },
          "guard": {
            "exists": true,
            "knee": 0.7,
            "ceiling": 0.98,
            "transparentBelow": 0.7,
            "oversample": "2x",
            "curveSize": 8193,
            "curveLength": 8193,
            "endpoint": 0.9211996793746948,
            "channelCount": 2,
            "channelCountMode": "max"
          },
          "busGain": 1,
          "busChannelCount": 2,
          "limiterChannelCount": 2,
          "limiterChannelCountMode": "clamped-max"
        },
        "error": null,
        "sinkSupported": true
      },
      "summary": {
        "reason": "ok",
        "reasons": [
          "ok"
        ],
        "counts": {
          "ok": 2
        },
        "conclusion": "远端音频正常播放",
        "text": "远端音频正常播放"
      },
      "unlockRequired": false,
      "unlockVisible": false,
      "routes": [
        {
          "peerId": "qa-voice",
          "kind": "mic",
          "sourceKind": "MediaStreamAudioSourceNode",
          "anchorMuted": true,
          "anchorPaused": false,
          "anchor": {
            "element": true,
            "muted": true,
            "volume": 1,
            "paused": false,
            "readyState": 4,
            "srcObject": true,
            "connected": true,
            "loop": false
          },
          "routeMuted": false,
          "effectiveMuted": false,
          "muted": true,
          "volume": 1,
          "currentTime": 0.242975,
          "readyState": 4,
          "level": 1,
          "targetGain": 1,
          "gainNodeValue": 1,
          "reason": "ok",
          "reasons": [
            "ok"
          ],
          "chain": {
            "sourceKind": "MediaStreamAudioSourceNode",
            "sourceCreated": true,
            "streamSource": true,
            "mediaElementSource": false,
            "gainNode": true,
            "gainConnected": true,
            "anchorElement": true,
            "anchorMuted": true,
            "fallback": false,
            "error": null
          },
          "contextState": "running",
          "outputCtxState": "running",
          "playBlocked": false,
          "playFailures": 0
        },
        {
          "peerId": "qa-share",
          "kind": "sound",
          "sourceKind": "MediaStreamAudioSourceNode",
          "anchorMuted": true,
          "anchorPaused": false,
          "anchor": {
            "element": true,
            "muted": true,
            "volume": 1,
            "paused": false,
            "readyState": 4,
            "srcObject": true,
            "connected": true,
            "loop": false
          },
          "routeMuted": false,
          "effectiveMuted": false,
          "muted": true,
          "volume": 1,
          "currentTime": 0.242325,
          "readyState": 4,
          "level": 1,
          "targetGain": 1,
          "gainNodeValue": 1,
          "reason": "ok",
          "reasons": [
            "ok"
          ],
          "chain": {
            "sourceKind": "MediaStreamAudioSourceNode",
            "sourceCreated": true,
            "streamSource": true,
            "mediaElementSource": false,
            "gainNode": true,
            "gainConnected": true,
            "anchorElement": true,
            "anchorMuted": true,
            "fallback": false,
            "error": null
          },
          "contextState": "running",
          "outputCtxState": "running",
          "playBlocked": false,
          "playFailures": 0
        }
      ]
    },
    "stats": {
      "activeRoutes": 2,
      "streamSources": 2,
      "mediaElementSources": 0,
      "activeMediaElementSources": 0,
      "gains": 2,
      "audioElements": 2,
      "anchors": 2
    },
    "audit": {
      "counts": {
        "audioContexts": 3,
        "mediaElementSources": 0,
        "mediaStreamSources": 2,
        "mediaStreamDestinations": 2,
        "gains": 5,
        "compressors": 1,
        "analysers": 3,
        "oscillators": 2,
        "connect": 14,
        "disconnect": 0
      },
      "appSourcesCreated": 2,
      "appGainsCreated": 3,
      "appDestinationsCreated": 0,
      "appContextsAlive": [
        "running",
        "running"
      ],
      "playCalls": 4
    },
    "meters": [
      {
        "peerId": "qa-voice",
        "kind": "mic",
        "hasSpeechAnalyser": true,
        "analyserCtxSameAsRoute": true,
        "routeHasOwnSource": true
      },
      {
        "peerId": "qa-share",
        "kind": "sound",
        "hasSpeechAnalyser": false,
        "analyserCtxSameAsRoute": false,
        "routeHasOwnSource": true
      }
    ],
    "speaking": [
      {
        "peerId": "qa-self",
        "mic": false,
        "speaking": false,
        "talkClass": false
      },
      {
        "peerId": "qa-voice",
        "mic": true,
        "speaking": true,
        "talkClass": true
      },
      {
        "peerId": "qa-share",
        "mic": false,
        "speaking": false,
        "talkClass": false
      }
    ],
    "graphs": [
      {
        "trackId": "e9cb71a2-877a-4b09-b7d8-1ef214adc403",
        "info": {
          "kind": "stream",
          "trackIds": [
            "e9cb71a2-877a-4b09-b7d8-1ef214adc403"
          ],
          "sourceCreatedAt": 295.5,
          "sourceDisconnected": false,
          "gainValue": 1,
          "gainDisconnected": false,
          "contextState": "running",
          "paths": [
            "GainNode -> GainNode -> DynamicsCompressorNode -> WaveShaperNode -> AudioDestinationNode"
          ]
        }
      },
      {
        "trackId": "f2c74d52-ba6f-4c59-95df-6b2e97a2bcb7",
        "info": {
          "kind": "stream",
          "trackIds": [
            "f2c74d52-ba6f-4c59-95df-6b2e97a2bcb7"
          ],
          "sourceCreatedAt": 298.69999998807907,
          "sourceDisconnected": false,
          "gainValue": 1,
          "gainDisconnected": false,
          "contextState": "running",
          "paths": [
            "GainNode -> GainNode -> DynamicsCompressorNode -> WaveShaperNode -> AudioDestinationNode"
          ]
        }
      }
    ],
    "anchors": [
      {
        "index": 0,
        "paused": false,
        "currentTime": 0.242975,
        "muted": true,
        "volume": 1,
        "readyState": 4,
        "ended": false,
        "loop": false,
        "connected": true,
        "trackIds": [
          "e9cb71a2-877a-4b09-b7d8-1ef214adc403"
        ],
        "trackStates": [
          {
            "id": "e9cb71a2-877a-4b09-b7d8-1ef214adc403",
            "readyState": "live",
            "muted": false,
            "enabled": true
          }
        ]
      },
      {
        "index": 1,
        "paused": false,
        "currentTime": 0.242325,
        "muted": true,
        "volume": 1,
        "readyState": 4,
        "ended": false,
        "loop": false,
        "connected": true,
        "trackIds": [
          "f2c74d52-ba6f-4c59-95df-6b2e97a2bcb7"
        ],
        "trackStates": [
          {
            "id": "f2c74d52-ba6f-4c59-95df-6b2e97a2bcb7",
            "readyState": "live",
            "muted": false,
            "enabled": true
          }
        ]
      }
    ]
  },
  "baseline": {
    "taps": [
      {
        "ok": true,
        "gainValue": 1,
        "sampleRate": 48000,
        "sourceKind": "stream"
      },
      {
        "ok": true,
        "gainValue": 1,
        "sampleRate": 48000,
        "sourceKind": "stream"
      }
    ],
    "rms": [
      {
        "rms": 0.03536043152946566,
        "peak": 0.05000000074505806,
        "gainValue": 1,
        "contextState": "running"
      },
      {
        "rms": 0.03535658854163911,
        "peak": 0.04999999701976776,
        "gainValue": 1,
        "contextState": "running"
      }
    ]
  },
  "openMic": {
    "mic": {
      "trackId": "f693ae1c-0592-4256-9cac-e434b6ab6b98",
      "readyState": "live",
      "processorCount": 1,
      "filterType": "highpass",
      "highpass": 65,
      "hasGate": true,
      "selfAudios": 2
    },
    "diag": {
      "activeRoutes": 2,
      "sourcesCreated": 2,
      "sourcesReleased": 0,
      "routesCreated": 2,
      "activeElements": 2,
      "outputState": "running",
      "summary": "ok",
      "unlockRequired": false,
      "unlockVisible": false,
      "playFailures": 0,
      "playBlocked": false,
      "routes": [
        {
          "peerId": "qa-voice",
          "kind": "mic",
          "reason": "ok",
          "anchorPaused": false,
          "anchorMuted": true,
          "currentTime": 3.385728,
          "targetGain": 1,
          "gainNodeValue": 1
        },
        {
          "peerId": "qa-share",
          "kind": "sound",
          "reason": "ok",
          "anchorPaused": false,
          "anchorMuted": true,
          "currentTime": 3.385026,
          "targetGain": 1,
          "gainNodeValue": 1
        }
      ]
    },
    "rms": [
      {
        "rms": 0.03535918024928433,
        "peak": 0.04999999701976776,
        "gainValue": 1,
        "contextState": "running"
      },
      {
        "rms": 0.03535509560195826,
        "peak": 0.04999999329447746,
        "gainValue": 1,
        "contextState": "running"
      }
    ],
    "before": {
      "paused": false,
      "muted": true,
      "volume": 1,
      "currentTime": 3.385728,
      "readyState": 4,
      "connected": true,
      "srcObject": true,
      "loop": false,
      "trackIds": [
        "e9cb71a2-877a-4b09-b7d8-1ef214adc403"
      ]
    },
    "after": {
      "paused": false,
      "muted": true,
      "volume": 1,
      "currentTime": 3.794666,
      "readyState": 4,
      "connected": true,
      "srcObject": true,
      "loop": false,
      "trackIds": [
        "e9cb71a2-877a-4b09-b7d8-1ef214adc403"
      ]
    },
    "playCalls": 10,
    "errors": []
  },
  "anchorSelfHeal": {
    "justPaused": true,
    "playBefore": 10,
    "tBefore": 3.799441,
    "auto": {
      "paused": false,
      "currentTime": 4.304416,
      "playCalls": 11,
      "diag": {
        "reason": "ok",
        "reasons": [
          "ok"
        ],
        "anchorPaused": false,
        "anchorMuted": true,
        "playSuccesses": 6,
        "pauseEvents": 1
      }
    },
    "explicit": {
      "attempted": 2,
      "paused": false,
      "currentTime": 5.018759,
      "playCalls": 13
    },
    "rms1": [
      {
        "rms": 0.03536799325302609,
        "peak": 0.04999999701976776,
        "gainValue": 1,
        "contextState": "running"
      },
      {
        "rms": 0.03535993814473059,
        "peak": 0.049999989569187164,
        "gainValue": 1,
        "contextState": "running"
      }
    ],
    "rms2": [
      {
        "rms": 0.03536138200956493,
        "peak": 0.04999999701976776,
        "gainValue": 1,
        "contextState": "running"
      },
      {
        "rms": 0.03536032210649464,
        "peak": 0.049999985843896866,
        "gainValue": 1,
        "contextState": "running"
      }
    ],
    "final": {
      "summary": "ok",
      "voiceReason": "ok",
      "anchorPaused": false,
      "errors": []
    }
  }
}
```

</details>

## volume

**音量 0–200% 与独立静音：成员语音/共享声音各自音量、共享静音按钮、deaf、成员静音分类（真实 GainNode + Analyser RMS + diag）** · 状态：✅ PASS · 耗时 13.8s

- 分类标签：真实 Chrome 中执行（真实 app.js 页面、成员音量/共享音量/静音按钮/#deaf 的真实 UI 事件、真实 GainNode 与 Analyser RMS）；合成音频（oscillator→MediaStreamDestination 合成语音/共享声音）；页面内 attach/receive 注入 + 清除 15s 媒体 watchdog（无 SFU）；无故障注入
- 备注：成员音量 0% 时应用以 targetGain=0 物理静音，但 reason 仍为 ok（muteReason 为空）；静音分类（deaf/share-muted/member-muted）另行验证。
- 备注：所有成员/共享声音均为合成音轨；静音/音量通过真实页面 UI 事件或真实 state 消息触发，测量点为真实路由 GainNode 后的 AnalyserNode 与 audioDiagnostics()/audioRouteStats()。
- 备注：共享静音按钮与共享音量滑杆只在“观看共享”状态下挂载；本组调用应用自身的 watch() 进入真实观看状态，再点击真实按钮/滑杆。

| 断言 | 结果 | 实测 | 期望/范围 |
|---|---|---|---|
| ✅ 两条路由 GainNode 探针就绪 | pass | `true` |  · [{"ok":true,"gainValue":1,"sampleRate":48000,"sourceKind":"stream"},{"ok":true,"gainValue":1,"sampleRate":48000,"sourceKind":"stream"}] |
| ✅ 基线：语音 RMS > 0.01（amp 0.02 → 期望 ≈0.0141） | pass | `0.014` | [0.01, +∞] · rms=0.014010282711165332 |
| ✅ 基线：共享声音 RMS > 0.01 | pass | `0.0141` | [0.01, +∞] · rms=0.014143677286788364 |
| ✅ 基线：两条路由 GainNode≈1、targetGain=1、a.volume=1、锚点 muted=true | pass | `true` |  · {"gain":1,"targetGain":1,"anchorMuted":true,"volume":1} |
| ✅ 成员音量滑杆由真实“调整成员音量”按钮创建，范围 0–200 | pass | `true` |  · {"range":true,"min":"0","max":"200"} |
| ✅ 成员音量 200%：level=2、targetGain=2、GainNode≈2（实测诊断值） | pass | `true` |  · {"gain":2,"targetGain":2} |
| ✅ 成员音量 200%：语音 RMS 约为基线 2 倍（真实信号，1.7–2.3×） | pass | `2.019` | [1.7, 2.3] · 0.0140→0.0283 |
| ✅ 成员音量 200% 不影响共享声音音量（sound Gain≈1、RMS≈基线） | pass | `1` | `1` · soundGain=1 |
| ✅ 成员音量 200% 时共享声音 RMS 仍≈基线（0.8–1.2×） | pass | `0.9841` | [0.8, 1.2] · 0.0141→0.0139 |
| ✅ 成员音量 0%：targetGain=0、GainNode≈0、语音 RMS≈0（物理静音） | pass | `true` |  · {"gain":0,"rms":0,"targetGain":0,"reason":"ok"} |
| ✅ 成员音量 0% 时共享声音仍 > 0.01（互不影响） | pass | `0.0141` | [0.01, +∞] · soundRms=0.014142456891318137 |
| ✅ 成员音量回到 100%：targetGain=1、GainNode≈1、语音 RMS≈基线 | pass | `true` |  · {"gain":1,"ratio":1.0089161822726316} |
| ✅ 成员音量变化全程 a.volume=1、锚点 muted=true（不用元素音量） | pass | `true` |  |
| ✅ 共享音量滑杆范围 0–200 | pass | `true` |  · {"range":true,"min":"0","max":"200"} |
| ✅ 共享音量 50%：level=.5、targetGain=.5、GainNode≈.5 | pass | `true` |  · {"gain":0.5} |
| ✅ 共享音量 50%：共享声音 RMS 约为基线 0.5 倍（0.42–0.58×） | pass | `0.4999` | [0.42, 0.58] · 0.0141→0.0071 |
| ✅ 共享音量 50% 不影响语音音量（voice Gain≈1、RMS≈基线） | pass | `1` | [0.95, 1.05] · voiceGain=1 |
| ✅ 共享音量 200%：targetGain=2、GainNode≈2 | pass | `true` |  · {"gain":2} |
| ✅ 共享音量 200%：共享声音 RMS 约为基线 2 倍（1.75–2.25×） | pass | `2` | [1.75, 2.25] · 0.0141→0.0283 |
| ✅ 共享音量回到 100%：GainNode≈1、RMS≈基线 | pass | `true` |  |
| ✅ 独立电平：语音 200% Gain≈2 且共享 50% Gain≈.5 同时成立 | pass | `true` |  · {"voice":2,"sound":0.5} |
| ✅ 独立电平：语音 RMS 约 2× 基线 | pass | `2.0194` | [1.7, 2.3] · 0.0140→0.0283 |
| ✅ 独立电平：共享声音 RMS 约 0.5× 基线 | pass | `0.5` | [0.42, 0.58] · 0.0141→0.0071 |
| ✅ 点击共享静音按钮：sound targetGain=0、GainNode≈0、RMS≈0 | pass | `true` |  · {"gain":0,"rms":0} |
| ✅ 共享静音分类：shareMuted=true、muteReason=share-muted、effectiveMuted=true、reasons 含 share-muted | pass | `true` |  · {"muteReason":"share-muted","reasons":["share-muted"],"reason":"share-muted"} |
| ✅ 共享静音时总体结论=share-muted | pass | `share-muted` | `share-muted` |
| ✅ 共享静音不影响成员语音：voice targetGain=2、GainNode≈2、RMS > 0.02、reason=ok | pass | `true` |  · {"gain":2,"rms":0.028271279390733522,"reason":"ok"} |
| ✅ 共享静音时按钮变为“开启共享声音”，两锚点仍 muted=true、volume=1、paused=false | pass | `true` |  · {"text":"开启共享声音","title":"开启此共享画面的声音","shareMuted":true} |
| ✅ 诊断 UI 展示共享静音结论（share-muted / 共享声音已静音） | pass |  | `share-muted` |
| ✅ 诊断 UI 展示共享静音中文结论 | pass |  | `共享声音已静音` |
| ✅ 取消共享静音后：sound targetGain=.5、GainNode≈.5、RMS 恢复≈0.5× 基线、结论 ok、按钮恢复 | pass | `true` |  · {"gain":0.5,"ratio":0.49993771689762173,"summary":"ok"} |
| ✅ 点击 #deaf：语音/共享 targetGain 均=0、GainNode≈0、RMS≈0 | pass | `true` |  · {"vg":0,"sg":0,"vr":0,"sr":0} |
| ✅ deaf 分类：userMuted=true、muteReason=deaf、reasons 含 user-deafened、reason=user-deafened | pass | `true` |  · {"voice":"user-deafened","sound":"user-deafened","mute":"deaf"} |
| ✅ deaf 时总体结论=user-deafened | pass | `user-deafened` | `user-deafened` |
| ✅ deaf 时锚点仍恒 muted=true、volume=1、paused=false（解码器保持运行） | pass | `true` |  · [{"paused":false,"muted":true,"volume":1,"currentTime":10.302791,"connected":true},{"paused":false,"muted":true,"volume":1,"currentTime":10.302226,"connected":true}] |
| ✅ 诊断 UI 展示用户静音结论（user-deafened） | pass |  | `user-deafened` |
| ✅ 诊断 UI 展示“用户已关闭声音” | pass |  | `用户已关闭声音` |
| ✅ 再次点击 #deaf 恢复：targetGain 恢复为语音 2 / 共享 .5，GainNode 恢复，RMS 回升，结论 ok | pass | `true` |  · {"v":{"level":2,"targetGain":2,"gainNodeValue":2,"reason":"ok","reasons":["ok"],"muteReason":"","muteReasons":[],"effectiveMuted":false,"userMuted":false,"userDeafened":false,"memberMuted":false,"shareMuted":false,"anchorMuted":true,"anchorPaused":false,"volume":1,"rms":0.02829130028820463,"currentTime":11.267702},"s":{"level":0.5,"targetGain":0.5,"gainNodeValue":0.5,"reason":"ok","reasons":["ok"],"muteReason":"","muteReasons":[],"effectiveMuted":false,"userMuted":false,"userDeafened":false,"memberMuted":false,"shareMuted":false,"anchorMuted":true,"anchorPaused":false,"volume":1,"rms":0.007070661090206198,"currentTime":11.267129}} |
| ✅ 成员静音分类：voice memberMuted=true、reason=member-muted、targetGain 仍=2、GainNode≈2、声音仍在（RMS>0.02） | pass | `true` |  · {"reason":"member-muted","targetGain":2,"gain":2,"rms":0.02829625115035492} |
| ✅ 成员静音不影响共享声音（sound reason=ok、targetGain=.5、RMS≈0.5× 基线） | pass | `true` |  · {"reason":"ok","rms":0.007071347656432602} |
| ✅ 成员静音时总体结论=member-muted | pass | `member-muted` | `member-muted` |
| ✅ 诊断 UI 展示成员静音结论（member-muted） | pass |  | `member-muted` |
| ✅ 诊断 UI 展示“成员已静音麦克风” | pass |  | `成员已静音麦克风` |
| ✅ 成员恢复 mic=true 后：结论回到 ok、targetGain 仍=2、GainNode≈2、无未捕获错误 | pass | `true` |  · {"summary":"ok","voice":"ok","errors":[]} |

<details><summary>证据数据（JSON 摘要，完整见结果 JSON）</summary>

```json
{
  "baseline": {
    "rms": [
      {
        "rms": 0.014010282711165332,
        "peak": 0.019999999552965164,
        "gainValue": 1,
        "contextState": "running"
      },
      {
        "rms": 0.014143677286788364,
        "peak": 0.019999997690320015,
        "gainValue": 1,
        "contextState": "running"
      }
    ],
    "summary": "ok",
    "voice": {
      "gain": 1,
      "targetGain": 1,
      "anchorMuted": true,
      "volume": 1
    },
    "sound": {
      "gain": 1,
      "targetGain": 1,
      "anchorMuted": true,
      "volume": 1
    },
    "memberRange": false,
    "shareRange": {
      "found": true,
      "min": "0",
      "max": "200",
      "value": "100"
    }
  },
  "memberVolume": {
    "meta": {
      "range": true,
      "min": "0",
      "max": "200"
    },
    "results": [
      {
        "value": 200,
        "level": 2,
        "targetGain": 2,
        "gainNodeValue": 2,
        "reason": "ok",
        "muteReason": "",
        "anchorMuted": true,
        "anchorVolume": 1,
        "rms": 0.028287436822196112,
        "soundGain": 1,
        "soundRms": 0.013919282774164094,
        "soundTargetGain": 1
      },
      {
        "value": 0,
        "level": 0,
        "targetGain": 0,
        "gainNodeValue": 0,
        "reason": "ok",
        "muteReason": "",
        "anchorMuted": true,
        "anchorVolume": 1,
        "rms": 0,
        "soundGain": 1,
        "soundRms": 0.014142456891318137,
        "soundTargetGain": 1
      },
      {
        "value": 100,
        "level": 1,
        "targetGain": 1,
        "gainNodeValue": 1,
        "reason": "ok",
        "muteReason": "",
        "anchorMuted": true,
        "anchorVolume": 1,
        "rms": 0.01413520094550918,
        "soundGain": 1,
        "soundRms": 0.014142646145491163,
        "soundTargetGain": 1
      }
    ]
  },
  "sharedSound": {
    "meta": {
      "range": true,
      "min": "0",
      "max": "200"
    },
    "volumes": [
      {
        "value": 50,
        "level": 0.5,
        "targetGain": 0.5,
        "gainNodeValue": 0.5,
        "reason": "ok",
        "anchorMuted": true,
        "volume": 1,
        "soundRms": 0.007071004619247884,
        "voiceGain": 1,
        "voiceRms": 0.014136298510904097
      },
      {
        "value": 200,
        "level": 2,
        "targetGain": 2,
        "gainNodeValue": 2,
        "reason": "ok",
        "anchorMuted": true,
        "volume": 1,
        "soundRms": 0.02828666339650052,
        "voiceGain": 1,
        "voiceRms": 0.01413579045375677
      },
      {
        "value": 100,
        "level": 1,
        "targetGain": 1,
        "gainNodeValue": 1,
        "reason": "ok",
        "anchorMuted": true,
        "volume": 1,
        "soundRms": 0.01414271134017669,
        "voiceGain": 1,
        "voiceRms": 0.01414272595681116
      }
    ],
    "independent": {
      "summary": "ok",
      "shares": false,
      "voice": {
        "level": 2,
        "targetGain": 2,
        "gainNodeValue": 2,
        "reason": "ok",
        "muteReason": "",
        "muteReasons": [],
        "effectiveMuted": false,
        "anchorMuted": true,
        "anchorPaused": false,
        "volume": 1,
        "rms": 0.028292425080848185
      },
      "sound": {
        "level": 0.5,
        "targetGain": 0.5,
        "gainNodeValue": 0.5,
        "reason": "ok",
        "muteReason": "",
        "muteReasons": [],
        "effectiveMuted": false,
        "shareMuted": false,
        "anchorMuted": true,
        "anchorPaused": false,
        "volume": 1,
        "rms": 0.0070713945115562175
      },
      "button": {
        "text": "关闭共享声音",
        "title": "关闭此共享画面的声音",
        "shareMuted": false
      }
    },
    "muted": {
      "summary": "share-muted",
      "shares": false,
      "voice": {
        "level": 2,
        "targetGain": 2,
        "gainNodeValue": 2,
        "reason": "ok",
        "muteReason": "",
        "muteReasons": [],
        "effectiveMuted": false,
        "anchorMuted": true,
        "anchorPaused": false,
        "volume": 1,
        "rms": 0.028271279390733522
      },
      "sound": {
        "level": 0.5,
        "targetGain": 0,
        "gainNodeValue": 0,
        "reason": "share-muted",
        "muteReason": "share-muted",
        "muteReasons": [
          "share-muted"
        ],
        "effectiveMuted": true,
        "shareMuted": true,
        "anchorMuted": true,
        "anchorPaused": false,
        "volume": 1,
        "rms": 0
      },
      "button": {
        "text": "开启共享声音",
        "title": "开启此共享画面的声音",
        "shareMuted": true
      }
    },
    "unmuted": {
      "summary": "ok",
      "shares": false,
      "voice": {
        "level": 2,
        "targetGain": 2,
        "gainNodeValue": 2,
        "reason": "ok",
        "muteReason": "",
        "muteReasons": [],
        "effectiveMuted": false,
        "anchorMuted": true,
        "anchorPaused": false,
        "volume": 1,
        "rms": 0.028289792145937014
      },
      "sound": {
        "level": 0.5,
        "targetGain": 0.5,
        "gainNodeValue": 0.5,
        "reason": "ok",
        "muteReason": "",
        "muteReasons": [],
        "effectiveMuted": false,
        "shareMuted": false,
        "anchorMuted": true,
        "anchorPaused": false,
        "volume": 1,
        "rms": 0.007070957731293724
      },
      "button": {
        "text": "关闭共享声音",
        "title": "关闭此共享画面的声音",
        "shareMuted": false
      }
    }
  },
  "globalMute": {
    "before": {
      "summary": "ok",
      "deaf": false,
      "userMuted": false,
      "unlockRequired": false,
      "voice": {
        "level": 2,
        "targetGain": 2,
        "gainNodeValue": 2,
        "reason": "ok",
        "reasons": [
          "ok"
        ],
        "muteReason": "",
        "muteReasons": [],
        "effectiveMuted": false,
        "userMuted": false,
        "userDeafened": false,
        "memberMuted": false,
        "shareMuted": false,
        "anchorMuted": true,
        "anchorPaused": false,
        "volume": 1,
        "rms": 0.028271009312324413,
        "currentTime": 9.002099
      },
      "sound": {
        "level": 0.5,
        "targetGain": 0.5,
        "gainNodeValue": 0.5,
        "reason": "ok",
        "reasons": [
          "ok"
        ],
        "muteReason": "",
        "muteReasons": [],
        "effectiveMuted": false,
        "userMuted": false,
        "userDeafened": false,
        "memberMuted": false,
        "shareMuted": false,
        "anchorMuted": true,
        "anchorPaused": false,
        "volume": 1,
        "rms": 0.007071322554191396,
        "currentTime": 9.001515
      }
    },
    "during": {
      "summary": "user-deafened",
      "deaf": true,
      "userMuted": true,
      "unlockRequired": false,
      "voice": {
        "level": 2,
        "targetGain": 0,
        "gainNodeValue": 0,
        "reason": "user-deafened",
        "reasons": [
          "user-deafened"
        ],
        "muteReason": "deaf",
        "muteReasons": [
          "deaf"
        ],
        "effectiveMuted": true,
        "userMuted": true,
        "userDeafened": true,
        "memberMuted": false,
        "shareMuted": false,
        "anchorMuted": true,
        "anchorPaused": false,
        "volume": 1,
        "rms": 0,
        "currentTime": 9.918817
      },
      "sound": {
        "level": 0.5,
        "targetGain": 0,
        "gainNodeValue": 0,
        "reason": "user-deafened",
        "reasons": [
          "user-deafened"
        ],
        "muteReason": "deaf",
        "muteReasons": [
          "deaf"
        ],
        "effectiveMuted": true,
        "userMuted": true,
        "userDeafened": true,
        "memberMuted": false,
        "shareMuted": false,
        "anchorMuted": true,
        "anchorPaused": false,
        "volume": 1,
        "rms": 0,
        "currentTime": 9.918238
      }
    },
    "restored": {
      "summary": "ok",
      "deaf": false,
      "userMuted": false,
      "unlockRequired": false,
      "voice": {
        "level": 2,
        "targetGain": 2,
        "gainNodeValue": 2,
        "reason": "ok",
        "reasons": [
          "ok"
        ],
        "muteReason": "",
        "muteReasons": [],
        "effectiveMuted": false,
        "userMuted": false,
        "userDeafened": false,
        "memberMuted": false,
        "shareMuted": false,
        "anchorMuted": true,
        "anchorPaused": false,
        "volume": 1,
        "rms": 0.02829130028820463,
        "currentTime": 11.267702
      },
      "sound": {
        "level": 0.5,
        "targetGain": 0.5,
        "gainNodeValue": 0.5,
        "reason": "ok",
        "reasons": [
          "ok"
        ],
        "muteReason": "",
        "muteReasons": [],
        "effectiveMuted": false,
        "userMuted": false,
        "userDeafened": false,
        "memberMuted": false,
        "shareMuted": false,
        "anchorMuted": true,
        "anchorPaused": false,
        "volume": 1,
        "rms": 0.007070661090206198,
        "currentTime": 11.267129
      }
    },
    "memberMuted": {
      "summary": "member-muted",
      "deaf": false,
      "userMuted": false,
      "unlockRequired": false,
      "voice": {
        "level": 2,
        "targetGain": 2,
        "gainNodeValue": 2,
        "reason": "member-muted",
        "reasons": [
          "member-muted"
        ],
        "muteReason": "member-muted",
        "muteReasons": [
          "member-muted"
        ],
        "effectiveMuted": false,
        "userMuted": false,
        "userDeafened": false,
        "memberMuted": true,
        "shareMuted": false,
        "anchorMuted": true,
        "anchorPaused": false,
        "volume": 1,
        "rms": 0.02829625115035492,
        "currentTime": 11.94009
      },
      "sound": {
        "level": 0.5,
        "targetGain": 0.5,
        "gainNodeValue": 0.5,
        "reason": "ok",
        "reasons": [
          "ok"
        ],
        "muteReason": "",
        "muteReasons": [],
        "effectiveMuted": false,
        "userMuted": false,
        "userDeafened": false,
        "memberMuted": false,
        "shareMuted": false,
        "anchorMuted": true,
        "anchorPaused": false,
        "volume": 1,
        "rms": 0.007071347656432602,
        "currentTime": 11.939515
      }
    },
    "restored2": {
      "summary": "ok",
      "deaf": false,
      "userMuted": false,
      "unlockRequired": false,
      "voice": {
        "level": 2,
        "targetGain": 2,
        "gainNodeValue": 2,
        "reason": "ok",
        "reasons": [
          "ok"
        ],
        "muteReason": "",
        "muteReasons": [],
        "effectiveMuted": false,
        "userMuted": false,
        "userDeafened": false,
        "memberMuted": false,
        "shareMuted": false,
        "anchorMuted": true,
        "anchorPaused": false,
        "volume": 1,
        "rms": 0.028290057320243363,
        "currentTime": 13.01691
      },
      "sound": {
        "level": 0.5,
        "targetGain": 0.5,
        "gainNodeValue": 0.5,
        "reason": "ok",
        "reasons": [
          "ok"
        ],
        "muteReason": "",
        "muteReasons": [],
        "effectiveMuted": false,
        "userMuted": false,
        "userDeafened": false,
        "memberMuted": false,
        "shareMuted": false,
        "anchorMuted": true,
        "anchorPaused": false,
        "volume": 1,
        "rms": 0.0070712662254457815,
        "currentTime": 13.01633
      }
    }
  }
}
```

</details>

## lifecycle

**30 个合成成员同时播放；批量/逐个 removePerson 后路由/Source/Gain/DOM 归零；5 轮 150 路由无增长、GC 后堆对象归零、leave 关闭输出/输入 AudioContext** · 状态：✅ PASS · 耗时 10.6s

- 分类标签：真实 Chrome 中执行（真实 app.js 路由、真实 WebAudio 节点、真实 DOM、CDP HeapProfiler/queryObjects 堆计数）；合成音频（30 条 oscillator→MediaStreamDestination 远端音轨/轮）；页面内 receive/attach/removePerson/leave + 清除 15s 媒体 watchdog（无 SFU）；无故障注入
- 备注：每轮 30 个成员为页面内合成音轨 + apply attach(p,"mic",track)；每轮 30 条音轨只有 30 个路由 Source（30 个路由 Gain + 共享总线 Gain），说话高亮复用同一路由 Source 上的 Analyser，不再为 SpeechMeter 另建 MediaStreamSource。v15-beta1 对照组：30 路由时 App Source=60（路由 30 + speechMeter 30）。
- 备注：批量退出使用真实 #leave 按钮 → leave()（closeMedia + removePerson×30 + closeOutputAudio + closeInputAudio）；逐个退出使用真实 removePerson()。
- 备注：GC 堆检查使用 CDP HeapProfiler.collectGarbage + Runtime.queryObjects(prototype) 统计存活 JS 包装对象；不计 QA 自己的合成音轨节点（WeakSet ownNodes 过滤）。
- 备注：未验证：真实 SFU 推流 30 个远端轨道、真人 30 人；本组是 30 条合成轨道 + 真实客户端路由/释放逻辑。

| 断言 | 结果 | 实测 | 期望/范围 |
|---|---|---|---|
| ✅ 30 个合成远端成员同时活跃（activeRoutes） | pass | `30` | `30` |
| ✅ 30 个 DOM 解码锚点（activeElements=30, #audios audio=30） | pass | `30/30` | `30/30` |
| ✅ 30 条 StreamSource、0 个 MediaElementSource、30 个路由 Gain | pass | `30/0/30` | `30/0/30` |
| ✅ audioRouteStats 与 diagnostics 一致（activeRoutes/streamSources/gains/audioElements） | pass | `30,30,30,30` | `30,30,30,30` |
| ✅ 30 条路由全部 ok：锚点 muted=true、音量=1、paused=false、targetGain=1、GainNode≈1、sourceKind=StreamSource | pass | `true` |  · [{"reason":"ok","anchorMuted":true,"anchorPaused":false,"volume":1,"targetGain":1,"gainNodeValue":1,"sourceKind":"MediaStreamAudioSourceNode","chain":{"sourceKind":"MediaStreamAudioSourceNode","sourceCreated":true,"streamSource":true,"mediaElementSource":false,"gainNode":true,"gainConnected":true,"anchorElement":true,"anchorMuted":true,"fallback":false,"error":null}},{"reason":"ok","anchorMuted":true,"anchorPaused":false,"volume":1,"targetGain":1,"gainNodeValue":1,"sourceKind":"MediaStreamAudioSourceNode","chain":{"sourceKind":"MediaStreamAudioSourceNode","sourceCreated":true,"streamSource":true,"mediaElementSource":false,"gainNode":true,"gainConnected":true,"anchorElement":true,"anchorMuted":true,"fallback":false,"error":null}}] |
| ✅ 30 个锚点全部 muted=true、volume=1、paused=false、readyState>=2、connected=true、各 1 条 track | pass | `true` |  · {"count":30,"sample":{"paused":false,"muted":true,"volume":1,"currentTime":0.694211,"readyState":4,"connected":true,"trackCount":1}} |
| ✅ 总体结论=ok，无需解锁 | pass | `ok/false` | `ok/false` |
| ✅ 输出上下文 running、latencyHint=interactive、createCount=1、bus 存在 | pass | `true` |  · {"state":"running","exists":true,"latencyHint":"interactive","createCount":1,"closeCount":0,"busExists":true} |
| ✅ 30 成员时原型观测：route Source=30、活跃=30、全部连接 Gain | pass | `30/30/31` | `30/30/31` |
| ✅ 30 成员时应用自报 sourcesCreated/elementsCreated/routesCreated=30；released=0 | pass | `30/30/30/0/0/0` | `30/30/30/0/0/0` |
| ✅ 30 成员时原型观测：App MediaStreamSource 总数=30（仅路由），无额外语音电平 Source | pass | `30/0` | `30/0` |
| ✅ 30 成员时未创建任何 MediaStreamDestination（远端路径 app-created=0） | pass | `0` | `0` |
| ✅ 30 个锚点 currentTime 全部前进（每个 >0.15s / 0.43s） | pass | `true` |  · min=0.436, max=0.436 |
| ✅ 抽样 3 个成员（首/中/末）路由 Gain 后真实 RMS 均 > 0.005（合成音轨 amp 0.02 → ≈0.0141） | pass | `true` |  · [0.0134,0.0134,0.0134] |
| ✅ 批量移除（leave）后：activeRoutes=0、DOM 锚点=0、streamSources=0、gains=0 | pass | `0/0/0/0` | `0/0/0/0` |
| ✅ 批量移除后应用计数归零：sources/elements/routes Created=Released=30 | pass | `30/30/30/30/30/30` | `30/30/30/30/30/30` |
| ✅ 批量移除后输出 AudioContext 关闭：state=closed、closeCount=1、bus 不存在、debug.outputCtx=null | pass | `true` |  · {"state":"closed","exists":false,"latencyHint":"interactive","createCount":1,"closeCount":1,"busExists":false} |
| ✅ 批量移除后：room 已离开、DOM audio=0、peers=0、summary=idle | pass | `true/0/0/idle` | `true/0/0/idle` |
| ✅ 批量移除后原型观测：route Source 30 个全部 disconnected、活跃=0 | pass | `30/0` | `30/0` |
| ✅ 批量移除后：应用创建的 Source 30（仅 30 条路由；电平表不新建 Source）全部 disconnect | pass | `30/30/0` | `30/30/0` |
| ✅ 批量移除后：应用创建的 Gain 31（30 路由+1 总线）全部 disconnect | pass | `31/31` | `31/31` |
| ✅ 批量移除后无仍在 running 的应用 AudioContext（输出+输入均关闭） | pass | `true` |  · ["closed","closed"] |
| ✅ 音频路由历史最多 12 条（30 次释放不无限增长） | pass | `true` |  · recentRoutes=12 |
| ✅ release 历史 endReason=leave（批量离开） | pass | `true` |  · ["leave"] |
| ✅ GC 后 MediaStreamAudioSourceNode 存活=0（路由 Source 全部回收，电平表未新建 Source） | pass | `0` | `0` · {"appSourcesAlive":0,"appGainsAlive":0,"appContextsAlive":[],"sourceDetailsAlive":0} |
| ✅ GC 后 MediaElementAudioSourceNode 存活=0（应用从未创建） | pass | `0` | `0` |
| ✅ GC 后应用 GainNode 存活=0（30 路由 Gain + 总线均已回收） | pass | `0` | `0` |
| ✅ GC 后应用 AudioContext 存活=0（输出与输入均已关闭并回收） | pass | `0` | `0` · {"audit":{"appSourcesAlive":0,"appGainsAlive":0,"appContextsAlive":[],"sourceDetailsAlive":0},"heap":0} |
| ✅ GC 后 WeakRef/audit 视图：应用 Source/Gain 存活=0、非 closed 上下文=0 | pass | `true` |  · {"appSourcesAlive":0,"appGainsAlive":0,"appContextsAlive":[],"sourceDetailsAlive":0} |
| ✅ 第 2 轮 30 人播放：activeRoutes=30、DOM=30、sourcesCreated=60、output.createCount=2 | pass | `30/30/60/2` | `30/30/60/2` |
| ✅ 第 2 轮离开后归零：activeRoutes=0、DOM=0、streamSources=0、gains=0；Created/Released=60 | pass | `0/0/0/0/60/60` | `0/0/0/0/60/60` |
| ✅ 第 2 轮离开后输出关闭：state=closed、createCount/closeCount=2/2、debug.outputCtx=null | pass | `closed/2/2/true` | `closed/2/2/true` |
| ✅ 第 2 轮离开后：原型观测 Source=60（仅路由）全部 disconnect、Gain=62 全部 disconnect、无非 closed 应用上下文 | pass | `true` |  · {"src":"60/60","gain":"62/62","ctx":["closed","closed"]} |
| ✅ 第 3 轮 30 人播放：activeRoutes=30、DOM=30、sourcesCreated=90、output.createCount=3 | pass | `30/30/90/3` | `30/30/90/3` |
| ✅ 第 3 轮离开后归零：activeRoutes=0、DOM=0、streamSources=0、gains=0；Created/Released=90 | pass | `0/0/0/0/90/90` | `0/0/0/0/90/90` |
| ✅ 第 3 轮离开后输出关闭：state=closed、createCount/closeCount=3/3、debug.outputCtx=null | pass | `closed/3/3/true` | `closed/3/3/true` |
| ✅ 第 3 轮离开后：原型观测 Source=90（仅路由）全部 disconnect、Gain=93 全部 disconnect、无非 closed 应用上下文 | pass | `true` |  · {"src":"90/90","gain":"93/93","ctx":["closed","closed","closed","closed"]} |
| ✅ 第 4 轮 30 人播放：activeRoutes=30、DOM=30、sourcesCreated=120、output.createCount=4 | pass | `30/30/120/4` | `30/30/120/4` |
| ✅ 第 4 轮离开后归零：activeRoutes=0、DOM=0、streamSources=0、gains=0；Created/Released=120 | pass | `0/0/0/0/120/120` | `0/0/0/0/120/120` |
| ✅ 第 4 轮离开后输出关闭：state=closed、createCount/closeCount=4/4、debug.outputCtx=null | pass | `closed/4/4/true` | `closed/4/4/true` |
| ✅ 第 4 轮离开后：原型观测 Source=120（仅路由）全部 disconnect、Gain=124 全部 disconnect、无非 closed 应用上下文 | pass | `true` |  · {"src":"120/120","gain":"124/124","ctx":["closed","closed","closed","closed"]} |
| ✅ 第 5 轮 30 人播放：sourcesCreated=150、output.createCount=5、output.closeCount=4 | pass | `150/5/4` | `150/5/4` |
| ✅ 逐个 removePerson 10 人后：activeRoutes=20、DOM=20、streamSources=20、gains=20 | pass | `20/20/20/20` | `20/20/20/20` |
| ✅ 逐个移除 10 人后累计计数：sourcesCreated 150 / sourcesReleased 130、elementsReleased 130、routesReleased 130 | pass | `150/130/130/130` | `150/130/130/130` |
| ✅ 逐个移除 10 人后剩余 20 条路由仍 ok，未影响其他成员 | pass | `true` |  · {"n":20,"reasons":["ok"]} |
| ✅ 房间内仍有 20 条路由时输出上下文保持 running（不提前关闭） | pass | `true` |  · {"state":"running","exists":true,"latencyHint":"interactive","createCount":5,"closeCount":4,"busExists":true} |
| ✅ 逐个移除 10 人后原型观测：route Source 共 150、已 disconnect 130、活跃 20 | pass | `150/130/20` | `150/130/20` |
| ✅ 逐个移除 10 人后：Gain 155 创建 / 134 已 disconnect（150 路由 Gain 中 130 释放 + 4 个旧总线）；当前 20 路由+总线仍活 | pass | `true` |  · {"created":155,"disconnected":134,"alive":124} |
| ✅ 逐个移除全部 30 人后（仍在房间）：activeRoutes=0、DOM=0、streamSources=0、gains=0 | pass | `0/0/0/0` | `0/0/0/0` |
| ✅ 逐个移除全部后计数：Created=Released=150（sources/routes/elements） | pass | `150/150/150/150/150/150` | `150/150/150/150/150/150` |
| ✅ 全部逐个移除后：总体结论=idle、DOM audio=0、peers 仅剩自己=1、room 仍在 | pass | `idle/0/1/false` | `idle/0/1/false` |
| ✅ 房间内最后一个远端退出后：共享输出上下文可保留 running（与 lead 确认的语义一致），closeCount 仍=4 | pass | `true` |  · {"state":"running","exists":true,"latencyHint":"interactive","createCount":5,"closeCount":4,"busExists":true} |
| ✅ 全部逐个移除后原型观测：route Source 150 全部 disconnect、活跃=0 | pass | `150/0` | `150/0` |
| ✅ 全部逐个移除后：应用创建的 Source 150（仅路由）全部 disconnect；电平表 Source=0；Gain 154/155 disconnect（仅当前总线保留） | pass | `150/150/0/154/155` | `150/150/0/154/155` |
| ✅ 逐个移除全部后：无未捕获错误 | pass | `0` | `0` |
| ✅ 5 轮后 leave：输出关闭（closed）、createCount=closeCount=5、bus 不存在、debug.outputCtx=null | pass | `closed/5/5/false/true` | `closed/5/5/false/true` |
| ✅ 5 轮后最终归零：activeRoutes/DOM/streamSources/gains=0 | pass | `0/0/0/0` | `0/0/0/0` |
| ✅ 5 轮后：应用 Source 150（仅路由）全 disconnect、电平表 Source=0、Gain 155 全 disconnect、无非 closed 应用上下文 | pass | `true` |  · {"src":"150/150","gain":"155/155","ctx":["closed","closed","closed","closed","closed","closed"]} |
| ✅ 最终 GC 后 MediaStreamAudioSourceNode 存活=0 | pass | `0` | `0` · {"audit":{"appSourcesAlive":0,"appGainsAlive":0,"appContextsAlive":[],"sourceDetailsAlive":0,"aliveSources":[],"contexts":[{"id":1,"own":false,"latencyHint":"interactive","state":"collected"},{"id":2,"own":true,"latencyHint":"interactive","state":"collected"},{"id":3,"own":false,"latencyHint":"interactive","state":"collected"},{"id":4,"own":false,"latencyHint":"interactive","state":"collected"},{"id":5,"own":true,"latencyHint":"interactive","state":"collected"},{"id":6,"own":false,"latencyHint":"interactive","state":"collected"},{"id":7,"own":false,"latencyHint":"interactive","state":"collected"},{"id":8,"own":true,"latencyHint":"interactive","state":"collected"},{"id":9,"own":false,"latencyHint":"interactive","state":"collected"},{"id":10,"own":false,"latencyHint":"interactive","state":"collected"},{"id":11,"own":true,"latencyHint":"interactive","state":"collected"},{"id":12,"own":false,"latencyHint":"interactive","state":"collected"},{"id":13,"own":false,"latencyHint":"interactive","state":"collected"},{"id":14,"own":true,"latencyHint":"interactive","state":"collected"},{"id":15,"own":false,"latencyHint":"interactive","state":"collected"}],"voiceMeters":0,"processors":0,"ctxIsNull":true,"outputCtxIsNull":true,"toneCtxIsNull":true,"pendingTaps":0},"round5Tracks":["f34b8cff-3769-4895-98bd-80c8ea3867fd","41c6c0b4-0677-473b-9306-10bf1b192608"]} |
| ✅ 最终 GC 后 MediaElementAudioSourceNode 存活=0 | pass | `0` | `0` |
| ✅ 最终 GC 后应用 GainNode 存活=0 | pass | `0` | `0` |
| ✅ 最终 GC 后应用 AudioContext 存活=0 | pass | `0` | `0` · {"audit":{"appSourcesAlive":0,"appGainsAlive":0,"appContextsAlive":[],"sourceDetailsAlive":0,"aliveSources":[],"contexts":[{"id":1,"own":false,"latencyHint":"interactive","state":"collected"},{"id":2,"own":true,"latencyHint":"interactive","state":"collected"},{"id":3,"own":false,"latencyHint":"interactive","state":"collected"},{"id":4,"own":false,"latencyHint":"interactive","state":"collected"},{"id":5,"own":true,"latencyHint":"interactive","state":"collected"},{"id":6,"own":false,"latencyHint":"interactive","state":"collected"},{"id":7,"own":false,"latencyHint":"interactive","state":"collected"},{"id":8,"own":true,"latencyHint":"interactive","state":"collected"},{"id":9,"own":false,"latencyHint":"interactive","state":"collected"},{"id":10,"own":false,"latencyHint":"interactive","state":"collected"},{"id":11,"own":true,"latencyHint":"interactive","state":"collected"},{"id":12,"own":false,"latencyHint":"interactive","state":"collected"},{"id":13,"own":false,"latencyHint":"interactive","state":"collected"},{"id":14,"own":true,"latencyHint":"interactive","state":"collected"},{"id":15,"own":false,"latencyHint":"interactive","state":"collected"}],"voiceMeters":0,"processors":0,"ctxIsNull":true,"outputCtxIsNull":true,"toneCtxIsNull":true,"pendingTaps":0},"heap":0} |
| ✅ 最终 GC 后 WeakRef 视图：Source/Gain 存活=0、非 closed 上下文=0 | pass | `true` |  · {"appSourcesAlive":0,"appGainsAlive":0,"appContextsAlive":[],"sourceDetailsAlive":0,"aliveSources":[],"contexts":[{"id":1,"own":false,"latencyHint":"interactive","state":"collected"},{"id":2,"own":true,"latencyHint":"interactive","state":"collected"},{"id":3,"own":false,"latencyHint":"interactive","state":"collected"},{"id":4,"own":false,"latencyHint":"interactive","state":"collected"},{"id":5,"own":true,"latencyHint":"interactive","state":"collected"},{"id":6,"own":false,"latencyHint":"interactive","state":"collected"},{"id":7,"own":false,"latencyHint":"interactive","state":"collected"},{"id":8,"own":true,"latencyHint":"interactive","state":"collected"},{"id":9,"own":false,"latencyHint":"interactive","state":"collected"},{"id":10,"own":false,"latencyHint":"interactive","state":"collected"},{"id":11,"own":true,"latencyHint":"interactive","state":"collected"},{"id":12,"own":false,"latencyHint":"interactive","state":"collected"},{"id":13,"own":false,"latencyHint":"interactive","state":"collected"},{"id":14,"own":true,"latencyHint":"interactive","state":"collected"},{"id":15,"own":false,"latencyHint":"interactive","state":"collected"}],"voiceMeters":0,"processors":0,"ctxIsNull":true,"outputCtxIsNull":true,"toneCtxIsNull":true,"pendingTaps":0} |
| ✅ 多轮无增长：每轮离开后 activeRoutes/DOM=0，创建/释放均为 30/轮（30,60,90,120,150），无残留 | pass | `true` |  · [[30,30],[60,60],[90,90],[120,120]] |
| ✅ 多轮无增长：每轮应用 Source 30/轮（仅路由）全 disconnect、Gain 31/轮 全 disconnect、非 closed 上下文=0 | pass | `true` |  · [{"activeRoutes":0,"domAudios":0,"sourcesCreated":30,"sourcesReleased":30,"outputState":"closed","outputCreateCount":1,"outputCloseCount":1,"appSourcesCreated":30,"appSourcesDisconnected":30,"appGainsCreated":31,"appGainsDisconnected":31,"nonClosedContexts":0,"heapMediaStreamSources":0,"heapAppGains":0,"heapAppContexts":0},{"activeRoutes":0,"domAudios":0,"sourcesCreated":60,"sourcesReleased":60,"outputState":"closed","outputCreateCount":2,"outputCloseCount":2,"appSourcesCreated":60,"appSourcesDisconnected":60,"appGainsCreated":62,"appGainsDisconnected":62,"nonClosedContexts":0},{"activeRoutes":0,"domAudios":0,"sourcesCreated":90,"sourcesReleased":90,"outputState":"closed","outputCreateCount":3,"outputCloseCount":3,"appSourcesCreated":90,"appSourcesDisconnected":90,"appGainsCreated":93,"appGainsDisconnected":93,"nonClosedContexts":0},{"activeRoutes":0,"domAudios":0,"sourcesCreated":120,"sourcesReleased":120,"outputState":"closed","outputCreateCount":4,"outputCloseCount":4,"appSourcesCreated":120,"appSourcesDisconnected":120,"appGainsCreated":124,"appGainsDisconnected":124,"nonClosedContexts":0}] |
| ✅ 5 轮共 150 个远端路由加入/退出，无未捕获错误 | pass | `0` | `0` |

<details><summary>证据数据（JSON 摘要，完整见结果 JSON）</summary>

```json
{
  "round1Playing": {
    "diag": {
      "activeRoutes": 30,
      "activeElements": 30,
      "anchorElements": 30,
      "streamSources": 30,
      "mediaElementSources": 0,
      "activeMediaElementSources": 0,
      "gains": 30,
      "sourcesCreated": 30,
      "sourcesReleased": 0,
      "routesCreated": 30,
      "routesReleased": 0,
      "elementsCreated": 30,
      "elementsReleased": 0,
      "output": {
        "state": "running",
        "exists": true,
        "latencyHint": "interactive",
        "createCount": 1,
        "closeCount": 0,
        "busExists": true
      },
      "summary": "ok",
      "unlockRequired": false,
      "recentRoutes": 0,
      "recentEndReasons": [],
      "debugOutputCtxNull": false,
      "roomHidden": false,
      "domAudios": 30,
      "peers": 31
    },
    "stats": {
      "activeRoutes": 30,
      "streamSources": 30,
      "mediaElementSources": 0,
      "gains": 30,
      "audioElements": 30,
      "sourcesCreated": 30,
      "sourcesReleased": 0,
      "routesCreated": 30,
      "routesReleased": 0
    },
    "audit": {
      "counts": {
        "audioContexts": 3,
        "mediaElementSources": 0,
        "mediaStreamSources": 30,
        "mediaStreamDestinations": 30,
        "gains": 61,
        "compressors": 1,
        "analysers": 60,
        "oscillators": 30,
        "connect": 183,
        "disconnect": 0
      },
      "appSourcesCreated": 30,
      "appSourcesReleased": 0,
      "appSourcesAlive": 30,
      "appGainsCreated": 31,
      "appGainsDisconnected": 0,
      "appGainsAlive": 31,
      "appDestinationsCreated": 0,
      "appContextsAlive": [
        "running",
        "running"
      ],
      "routeSources": 30,
      "routeSourcesActive": 30,
      "routeSourcesDisconnected": 0,
      "meterSources": 0,
      "ctxCloseEvents": 0,
      "ctxEvents": [
        {
          "op": "resume",
          "state": "running",
          "at": 74.59999999403954
        },
        {
          "op": "resume",
          "state": "running",
          "at": 74.59999999403954
        },
        {
          "op": "resume",
          "state": "running",
          "at": 258.09999999403954
        },
        {
          "op": "resume",
          "state": "running",
          "at": 278.19999998807907
        }
      ],
      "errors": []
    },
    "anchors": [
      {
        "paused": false,
        "muted": true,
        "volume": 1,
        "currentTime": 0.694211,
        "readyState": 4,
        "connected": true,
        "trackCount": 1
      },
      {
        "paused": false,
        "muted": true,
        "volume": 1,
        "currentTime": 0.693677,
        "readyState": 4,
        "connected": true,
        "trackCount": 1
      },
      {
        "paused": false,
        "muted": true,
        "volume": 1,
        "currentTime": 0.693448,
        "readyState": 4,
        "connected": true,
        "trackCount": 1
      },
      {
        "paused": false,
        "muted": true,
        "volume": 1,
        "currentTime": 0.693247,
        "readyState": 4,
        "connected": true,
        "trackCount": 1
      },
      {
        "paused": false,
        "muted": true,
        "volume": 1,
        "currentTime": 0.693123,
        "readyState": 4,
        "connected": true,
        "trackCount": 1
      },
      {
        "paused": false,
        "muted": true,
        "volume": 1,
        "currentTime": 0.692953,
        "readyState": 4,
        "connected": true,
        "trackCount": 1
      },
      {
        "paused": false,
        "muted": true,
        "volume": 1,
        "currentTime": 0.692753,
        "readyState": 4,
        "connected": true,
        "trackCount": 1
      },
      {
        "paused": false,
        "muted": true,
        "volume": 1,
        "currentTime": 0.692568,
        "readyState": 4,
        "connected": true,
        "trackCount": 1
      },
      {
        "paused": false,
        "muted": true,
        "volume": 1,
        "currentTime": 0.692462,
        "readyState": 4,
        "connected": true,
        "trackCount": 1
      },
      {
        "paused": false,
        "muted": true,
        "volume": 1,
        "currentTime": 0.692358,
        "readyState": 4,
        "connected": true,
        "trackCount": 1
      },
      {
        "paused": false,
        "muted": true,
        "volume": 1,
        "currentTime": 0.692227,
        "readyState": 4,
        "connected": true,
        "trackCount": 1
      },
      {
        "paused": false,
        "muted": true,
        "volume": 1,
        "currentTime": 0.692124,
        "readyState": 4,
        "connected": true,
        "trackCount": 1
      },
      {
        "paused": false,
        "muted": true,
        "volume": 1,
        "currentTime": 0.692024,
        "readyState": 4,
        "connected": true,
        "trackCount": 1
      },
      {
        "paused": false,
        "muted": true,
        "volume": 1,
        "currentTime": 0.691938,
        "readyState": 4,
        "connected": true,
        "trackCount": 1
      },
      {
        "paused": false,
        "muted": true,
        "volume": 1,
        "currentTime": 0.691843,
        "readyState": 4,
        "connected": true,
        "trackCount": 1
      },
      {
        "paused": false,
        "muted": true,
        "volume": 1,
        "currentTime": 0.69169,
        "readyState": 4,
        "connected": true,
        "trackCount": 1
      },
      {
        "paused": false,
        "muted": true,
        "volume": 1,
        "currentTime": 0.691526,
        "readyState": 4,
        "connected": true,
        "trackCount": 1
      },
      {
        "paused": false,
        "muted": true,
        "volume": 1,
        "currentTime": 0.69143,
        "readyState": 4,
        "connected": true,
        "trackCount": 1
      },
      {
        "paused": false,
        "muted": true,
        "volume": 1,
        "currentTime": 0.691268,
        "readyState": 4,
        "connected": true,
        "trackCount": 1
      },
      {
        "paused": false,
        "muted": true,
        "volume": 1,
        "currentTime": 0.691063,
        "readyState": 4,
        "connected": true,
        "trackCount": 1
      },
      {
        "paused": false,
        "muted": true,
        "volume": 1,
        "currentTime": 0.690851,
        "readyState": 4,
        "connected": true,
        "trackCount": 1
      },
      {
        "paused": false,
        "muted": true,
        "volume": 1,
        "currentTime": 0.690649,
        "readyState": 4,
        "connected": true,
        "trackCount": 1
      },
      {
        "paused": false,
        "muted": true,
        "volume": 1,
        "currentTime": 0.69054,
        "readyState": 4,
        "connected": true,
        "trackCount": 1
      },
      {
        "paused": false,
        "muted": true,
        "volume": 1,
        "currentTime": 0.69045,
        "readyState": 4,
        "connected": true,
        "trackCount": 1
      },
      {
        "paused": false,
        "muted": true,
        "volume": 1,
        "currentTime": 0.690357,
        "readyState": 4,
        "connected": true,
        "trackCount": 1
      },
      {
        "paused": false,
        "muted": true,
        "volume": 1,
        "currentTime": 0.690168,
        "readyState": 4,
        "connected": true,
        "trackCount": 1
      },
      {
        "paused": false,
        "muted": true,
        "volume": 1,
        "currentTime": 0.690062,
        "readyState": 4,
        "connected": true,
        "trackCount": 1
      },
      {
        "paused": false,
        "muted": true,
        "volume": 1,
        "currentTime": 0.689971,
        "readyState": 4,
        "connected": true,
        "trackCount": 1
      },
      {
        "paused": false,
        "muted": true,
        "volume": 1,
        "currentTime": 0.68984,
        "readyState": 4,
        "connected": true,
        "trackCount": 1
      },
      {
        "paused": false,
        "muted": true,
        "volume": 1,
        "currentTime": 0.689718,
        "readyState": 4,
        "connected": true,
        "trackCount": 1
      }
    ],
    "routeReasons": [
      {
        "reason": "ok",
        "anchorMuted": true,
        "anchorPaused": false,
        "volume": 1,
        "targetGain": 1,
        "gainNodeValue": 1,
        "sourceKind": "MediaStreamAudioSourceNode",
        "chain": {
          "sourceKind": "MediaStreamAudioSourceNode",
          "sourceCreated": true,
          "streamSource": true,
          "mediaElementSource": false,
          "gainNode": true,
          "gainConnected": true,
          "anchorElement": true,
          "anchorMuted": true,
          "fallback": false,
          "error": null
        }
      },
      {
        "reason": "ok",
        "anchorMuted": true,
        "anchorPaused": false,
        "volume": 1,
        "targetGain": 1,
        "gainNodeValue": 1,
        "sourceKind": "MediaStreamAudioSourceNode",
        "chain": {
          "sourceKind": "MediaStreamAudioSourceNode",
          "sourceCreated": true,
          "streamSource": true,
          "mediaElementSource": false,
          "gainNode": true,
          "gainConnected": true,
          "anchorElement": true,
          "anchorMuted": true,
          "fallback": false,
          "error": null
        }
      },
      {
        "reason": "ok",
        "anchorMuted": true,
        "anchorPaused": false,
        "volume": 1,
        "targetGain": 1,
        "gainNodeValue": 1,
        "sourceKind": "MediaStreamAudioSourceNode",
        "chain": {
          "sourceKind": "MediaStreamAudioSourceNode",
          "sourceCreated": true,
          "streamSource": true,
          "mediaElementSource": false,
          "gainNode": true,
          "gainConnected": true,
          "anchorElement": true,
          "anchorMuted": true,
          "fallback": false,
          "error": null
        }
      },
      {
        "reason": "ok",
        "anchorMuted": true,
        "anchorPaused": false,
        "volume": 1,
        "targetGain": 1,
        "gainNodeValue": 1,
        "sourceKind": "MediaStreamAudioSourceNode",
        "chain": {
          "sourceKind": "MediaStreamAudioSourceNode",
          "sourceCreated": true,
          "streamSource": true,
          "mediaElementSource": false,
          "gainNode": true,
          "gainConnected": true,
          "anchorElement": true,
          "anchorMuted": true,
          "fallback": false,
          "error": null
        }
      },
      {
        "reason": "ok",
        "anchorMuted": true,
        "anchorPaused": false,
        "volume": 1,
        "targetGain": 1,
        "gainNodeValue": 1,
        "sourceKind": "MediaStreamAudioSourceNode",
        "chain": {
          "sourceKind": "MediaStreamAudioSourceNode",
          "sourceCreated": true,
          "streamSource": true,
          "mediaElementSource": false,
          "gainNode": true,
          "gainConnected": true,
          "anchorElement": true,
          "anchorMuted": true,
          "fallback": false,
          "error": null
        }
      },
      {
        "reason": "ok",
        "anchorMuted": true,
        "anchorPaused": false,
        "volume": 1,
        "targetGain": 1,
        "gainNodeValue": 1,
        "sourceKind": "MediaStreamAudioSourceNode",
        "chain": {
          "sourceKind": "MediaStreamAudioSourceNode",
          "sourceCreated": true,
          "streamSource": true,
          "mediaElementSource": false,
          "gainNode": true,
          "gainConnected": true,
          "anchorElement": true,
          "anchorMuted": true,
          "fallback": false,
          "error": null
        }
      },
      {
        "reason": "ok",
        "anchorMuted": true,
        "anchorPaused": false,
        "volume": 1,
        "targetGain": 1,
        "gainNodeValue": 1,
        "sourceKind": "MediaStreamAudioSourceNode",
        "chain": {
          "sourceKind": "MediaStreamAudioSourceNode",
          "sourceCreated": true,
          "streamSource": true,
          "mediaElementSource": false,
          "gainNode": true,
          "gainConnected": true,
          "anchorElement": true,
          "anchorMuted": true,
          "fallback": false,
          "error": null
        }
      },
      {
        "reason": "ok",
        "anchorMuted": true,
        "anchorPaused": false,
        "volume": 1,
        "targetGain": 1,
        "gainNodeValue": 1,
        "sourceKind": "MediaStreamAudioSourceNode",
        "chain": {
          "sourceKind": "MediaStreamAudioSourceNode",
          "sourceCreated": true,
          "streamSource": true,
          "mediaElementSource": false,
          "gainNode": true,
          "gainConnected": true,
          "anchorElement": true,
          "anchorMuted": true,
          "fallback": false,
          "error": null
        }
      },
      {
        "reason": "ok",
        "anchorMuted": true,
        "anchorPaused": false,
        "volume": 1,
        "targetGain": 1,
        "gainNodeValue": 1,
        "sourceKind": "MediaStreamAudioSourceNode",
        "chain": {
          "sourceKind": "MediaStreamAudioSourceNode",
          "sourceCreated": true,
          "streamSource": true,
          "mediaElementSource": false,
          "gainNode": true,
          "gainConnected": true,
          "anchorElement": true,
          "anchorMuted": true,
          "fallback": false,
          "error": null
        }
      },
      {
        "reason": "ok",
        "anchorMuted": true,
        "anchorPaused": false,
        "volume": 1,
        "targetGain": 1,
        "gainNodeValue": 1,
        "sourceKind": "MediaStreamAudioSourceNode",
        "chain": {
          "sourceKind": "MediaStreamAudioSourceNode",
          "sourceCreated": true,
          "streamSource": true,
          "mediaElementSource": false,
          "gainNode": true,
          "gainConnected": true,
          "anchorElement": true,
          "anchorMuted": true,
          "fallback": false,
          "error": null
        }
      },
      {
        "reason": "ok",
        "anchorMuted": true,
        "anchorPaused": false,
        "volume": 1,
        "targetGain": 1,
        "gainNodeValue": 1,
        "sourceKind": "MediaStreamAudioSourceNode",
        "chain": {
          "sourceKind": "MediaStreamAudioSourceNode",
          "sourceCreated": true,
          "streamSource": true,
          "mediaElementSource": false,
          "gainNode": true,
          "gainConnected": true,
          "anchorElement": true,
          "anchorMuted": true,
          "fallback": false,
          "error": null
        }
      },
      {
        "reason": "ok",
        "anchorMuted": true,
        "anchorPaused": false,
        "volume": 1,
        "targetGain": 1,
        "gainNodeValue": 1,
        "sourceKind": "MediaStreamAudioSourceNode",
        "chain": {
          "sourceKind": "MediaStreamAudioSourceNode",
          "sourceCreated": true,
          "streamSource": true,
          "mediaElementSource": false,
          "gainNode": true,
          "gainConnected": true,
          "anchorElement": true,
          "anchorMuted": true,
          "fallback": false,
          "error": null
        }
      },
      {
        "reason": "ok",
        "anchorMuted": true,
        "anchorPaused": false,
        "volume": 1,
        "targetGain": 1,
        "gainNodeValue": 1,
        "sourceKind": "MediaStreamAudioSourceNode",
        "chain": {
          "sourceKind": "MediaStreamAudioSourceNode",
          "sourceCreated": true,
          "streamSource": true,
          "mediaElementSource": false,
          "gainNode": true,
          "gainConnected": true,
          "anchorElement": true,
          "anchorMuted": true,
          "fallback": false,
          "error": null
        }
      },
      {
        "reason": "ok",
        "anchorMuted": true,
        "anchorPaused": false,
        "volume": 1,
        "targetGain": 1,
        "gainNodeValue": 1,
        "sourceKind": "MediaStreamAudioSourceNode",
        "chain": {
          "sourceKind": "MediaStreamAudioSourceNode",
          "sourceCreated": true,
          "streamSource": true,
          "mediaElementSource": false,
          "gainNode": true,
          "gainConnected": true,
          "anchorElement": true,
          "anchorMuted": true,
          "fallback": false,
          "error": null
        }
      },
      {
        "reason": "ok",
        "anchorMuted": true,
        "anchorPaused": false,
        "volume": 1,
        "targetGain": 1,
        "gainNodeValue": 1,
        "sourceKind": "MediaStreamAudioSourceNode",
        "chain": {
          "sourceKind": "MediaStreamAudioSourceNode",
          "sourceCreated": true,
          "streamSource": true,
          "mediaElementSource": false,
          "gainNode": true,
          "gainConnected": true,
          "anchorElement": true,
          "anchorMuted": true,
          "fallback": false,
          "error": null
        }
      },
      {
        "reason": "ok",
        "anchorMuted": true,
        "anchorPaused": false,
        "volume": 1,
        "targetGain": 1,
        "gainNodeValue": 1,
        "sourceKind": "MediaStreamAudioSourceNode",
        "chain": {
          "sourceKind": "MediaStreamAudioSourceNode",
          "sourceCreated": true,
          "streamSource": true,
          "mediaElementSource": false,
          "gainNode": true,
          "gainConnected": true,
          "anchorElement": true,
          "anchorMuted": true,
          "fallback": false,
          "error": null
        }
      },
      {
        "reason": "ok",
        "anchorMuted": true,
        "anchorPaused": false,
        "volume": 1,
        "targetGain": 1,
        "gainNodeValue": 1,
        "sourceKind": "MediaStreamAudioSourceNode",
        "chain": {
          "sourceKind": "MediaStreamAudioSourceNode",
          "sourceCreated": true,
          "streamSource": true,
          "mediaElementSource": false,
          "gainNode": true,
          "gainConnected": true,
          "anchorElement": true,
          "anchorMuted": true,
          "fallback": false,
          "error": null
        }
      },
      {
        "reason": "ok",
        "anchorMuted": true,
        "anchorPaused": false,
        "volume": 1,
        "targetGain": 1,
        "gainNodeValue": 1,
        "sourceKind": "MediaStreamAudioSourceNode",
        "chain": {
          "sourceKind": "MediaStreamAudioSourceNode",
          "sourceCreated": true,
          "streamSource": true,
          "mediaElementSource": false,
          "gainNode": true,
          "gainConnected": true,
          "anchorElement": true,
          "anchorMuted": true,
          "fallback": false,
          "error": null
        }
      },
      {
        "reason": "ok",
        "anchorMuted": true,
        "anchorPaused": false,
        "volume": 1,
        "targetGain": 1,
        "gainNodeValue": 1,
        "sourceKind": "MediaStreamAudioSourceNode",
        "chain": {
          "sourceKind": "MediaStreamAudioSourceNode",
          "sourceCreated": true,
          "streamSource": true,
          "mediaElementSource": false,
          "gainNode": true,
          "gainConnected": true,
          "anchorElement": true,
          "anchorMuted": true,
          "fallback": false,
          "error": null
        }
      },
      {
        "reason": "ok",
        "anchorMuted": true,
        "anchorPaused": false,
        "volume": 1,
        "targetGain": 1,
        "gainNodeValue": 1,
        "sourceKind": "MediaStreamAudioSourceNode",
        "chain": {
          "sourceKind": "MediaStreamAudioSourceNode",
          "sourceCreated": true,
          "streamSource": true,
          "mediaElementSource": false,
          "gainNode": true,
          "gainConnected": true,
          "anchorElement": true,
          "anchorMuted": true,
          "fallback": false,
          "error": null
        }
      },
      {
        "reason": "ok",
        "anchorMuted": true,
        "anchorPaused": false,
        "volume": 1,
        "targetGain": 1,
        "gainNodeValue": 1,
        "sourceKind": "MediaStreamAudioSourceNode",
        "chain": {
          "sourceKind": "MediaStreamAudioSourceNode",
          "sourceCreated": true,
          "streamSource": true,
          "mediaElementSource": false,
          "gainNode": true,
          "gainConnected": true,
          "anchorElement": true,
          "anchorMuted": true,
          "fallback": false,
          "error": null
        }
      },
      {
        "reason": "ok",
        "anchorMuted": true,
        "anchorPaused": false,
        "volume": 1,
        "targetGain": 1,
        "gainNodeValue": 1,
        "sourceKind": "MediaStreamAudioSourceNode",
        "chain": {
          "sourceKind": "MediaStreamAudioSourceNode",
          "sourceCreated": true,
          "streamSource": true,
          "mediaElementSource": false,
          "gainNode": true,
          "gainConnected": true,
          "anchorElement": true,
          "anchorMuted": true,
          "fallback": false,
          "error": null
        }
      },
      {
        "reason": "ok",
        "anchorMuted": true,
        "anchorPaused": false,
        "volume": 1,
        "targetGain": 1,
        "gainNodeValue": 1,
        "sourceKind": "MediaStreamAudioSourceNode",
        "chain": {
          "sourceKind": "MediaStreamAudioSourceNode",
          "sourceCreated": true,
          "streamSource": true,
          "mediaElementSource": false,
          "gainNode": true,
          "gainConnected": true,
          "anchorElement": true,
          "anchorMuted": true,
          "fallback": false,
          "error": null
        }
      },
      {
        "reason": "ok",
        "anchorMuted": true,
        "anchorPaused": false,
        "volume": 1,
        "targetGain": 1,
        "gainNodeValue": 1,
        "sourceKind": "MediaStreamAudioSourceNode",
        "chain": {
          "sourceKind": "MediaStreamAudioSourceNode",
          "sourceCreated": true,
          "streamSource": true,
          "mediaElementSource": false,
          "gainNode": true,
          "gainConnected": true,
          "anchorElement": true,
          "anchorMuted": true,
          "fallback": false,
          "error": null
        }
      },
      {
        "reason": "ok",
        "anchorMuted": true,
        "anchorPaused": false,
        "volume": 1,
        "targetGain": 1,
        "gainNodeValue": 1,
        "sourceKind": "MediaStreamAudioSourceNode",
        "chain": {
          "sourceKind": "MediaStreamAudioSourceNode",
          "sourceCreated": true,
          "streamSource": true,
          "mediaElementSource": false,
          "gainNode": true,
          "gainConnected": true,
          "anchorElement": true,
          "anchorMuted": true,
          "fallback": false,
          "error": null
        }
      },
      {
        "reason": "ok",
        "anchorMuted": true,
        "anchorPaused": false,
        "volume": 1,
        "targetGain": 1,
        "gainNodeValue": 1,
        "sourceKind": "MediaStreamAudioSourceNode",
        "chain": {
          "sourceKind": "MediaStreamAudioSourceNode",
          "sourceCreated": true,
          "streamSource": true,
          "mediaElementSource": false,
          "gainNode": true,
          "gainConnected": true,
          "anchorElement": true,
          "anchorMuted": true,
          "fallback": false,
          "error": null
        }
      },
      {
        "reason": "ok",
        "anchorMuted": true,
        "anchorPaused": false,
        "volume": 1,
        "targetGain": 1,
        "gainNodeValue": 1,
        "sourceKind": "MediaStreamAudioSourceNode",
        "chain": {
          "sourceKind": "MediaStreamAudioSourceNode",
          "sourceCreated": true,
          "streamSource": true,
          "mediaElementSource": false,
          "gainNode": true,
          "gainConnected": true,
          "anchorElement": true,
          "anchorMuted": true,
          "fallback": false,
          "error": null
        }
      },
      {
        "reason": "ok",
        "anchorMuted": true,
        "anchorPaused": false,
        "volume": 1,
        "targetGain": 1,
        "gainNodeValue": 1,
        "sourceKind": "MediaStreamAudioSourceNode",
        "chain": {
          "sourceKind": "MediaStreamAudioSourceNode",
          "sourceCreated": true,
          "streamSource": true,
          "mediaElementSource": false,
          "gainNode": true,
          "gainConnected": true,
          "anchorElement": true,
          "anchorMuted": true,
          "fallback": false,
          "error": null
        }
      },
      {
        "reason": "ok",
        "anchorMuted": true,
        "anchorPaused": false,
        "volume": 1,
        "targetGain": 1,
        "gainNodeValue": 1,
        "sourceKind": "MediaStreamAudioSourceNode",
        "chain": {
          "sourceKind": "MediaStreamAudioSourceNode",
          "sourceCreated": true,
          "streamSource": true,
          "mediaElementSource": false,
          "gainNode": true,
          "gainConnected": true,
          "anchorElement": true,
          "anchorMuted": true,
          "fallback": false,
          "error": null
        }
      },
      {
        "reason": "ok",
        "anchorMuted": true,
        "anchorPaused": false,
        "volume": 1,
        "targetGain": 1,
        "gainNodeValue": 1,
        "sourceKind": "MediaStreamAudioSourceNode",
        "chain": {
          "sourceKind": "MediaStreamAudioSourceNode",
          "sourceCreated": true,
          "streamSource": true,
          "mediaElementSource": false,
          "gainNode": true,
          "gainConnected": true,
          "anchorElement": true,
          "anchorMuted": true,
          "fallback": false,
          "error": null
        }
      }
    ]
  },
  "round1AfterBatchLeave": {
    "diag": {
      "activeRoutes": 0,
      "activeElements": 0,
      "anchorElements": 0,
      "streamSources": 0,
      "mediaElementSources": 0,
      "activeMediaElementSources": 0,
      "gains": 0,
      "sourcesCreated": 30,
      "sourcesReleased": 30,
      "routesCreated": 30,
      "routesReleased": 30,
      "elementsCreated": 30,
      "elementsReleased": 30,
      "output": {
        "state": "closed",
        "exists": false,
        "latencyHint": "interactive",
        "createCount": 1,
        "closeCount": 1,
        "busExists": false
      },
      "summary": "idle",
      "unlockRequired": false,
      "recentRoutes": 12,
      "recentEndReasons": [
        "leave"
      ],
      "debugOutputCtxNull": true,
      "roomHidden": true,
      "domAudios": 0,
      "peers": 0
    },
    "stats": {
      "activeRoutes": 0,
      "streamSources": 0,
      "mediaElementSources": 0,
      "gains": 0,
      "audioElements": 0,
      "sourcesCreated": 30,
      "sourcesReleased": 30,
      "routesCreated": 30,
      "routesReleased": 30
    },
    "audit": {
      "counts": {
        "audioContexts": 3,
        "mediaElementSources": 0,
        "mediaStreamSources": 30,
        "mediaStreamDestinations": 30,
        "gains": 64,
        "compressors": 1,
        "analysers": 63,
        "oscillators": 30,
        "connect": 192,
        "disconnect": 129
      },
      "appSourcesCreated": 30,
      "appSourcesReleased": 30,
      "appSourcesAlive": 30,
      "appGainsCreated": 31,
      "appGainsDisconnected": 31,
      "appGainsAlive": 31,
      "appDestinationsCreated": 0,
      "appContextsAlive": [
        "closed",
        "closed"
      ],
      "routeSources": 30,
      "routeSourcesActive": 0,
      "routeSourcesDisconnected": 30,
      "meterSources": 0,
      "ctxCloseEvents": 2,
      "ctxEvents": [
        {
          "op": "resume",
          "state": "closed",
          "at": 74.59999999403954
        },
        {
          "op": "resume",
          "state": "running",
          "at": 258.09999999403954
        },
        {
          "op": "resume",
          "state": "closed",
          "at": 278.19999998807907
        },
        {
          "op": "close",
          "state": "closed",
          "at": 1807.0999999940395
        },
        {
          "op": "close",
          "state": "closed",
          "at": 1822.5
        }
      ],
      "errors": []
    },
    "anchors": [],
    "routeReasons": []
  },
  "round1HeapAfterGc": {
    "heap": {
      "mediaStreamAudioSourceNodes": 0,
      "mediaElementAudioSourceNodes": 0,
      "appGainNodes": 0,
      "appAudioContexts": 0
    },
    "audit": {
      "appSourcesAlive": 0,
      "appGainsAlive": 0,
      "appContextsAlive": [],
      "sourceDetailsAlive": 0
    }
  },
  "round5Partial": {
    "activeRoutes": 20,
    "activeElements": 20,
    "streamSources": 20,
    "gains": 20,
    "sourcesCreated": 150,
    "sourcesReleased": 130,
    "routesReleased": 130,
    "elementsReleased": 130,
    "output": {
      "state": "running",
      "exists": true,
      "latencyHint": "interactive",
      "createCount": 5,
      "closeCount": 4,
      "busExists": true
    },
    "audit": {
      "counts": {
        "audioContexts": 15,
        "mediaElementSources": 0,
        "mediaStreamSources": 150,
        "mediaStreamDestinations": 150,
        "gains": 308,
        "compressors": 5,
        "analysers": 303,
        "oscillators": 150,
        "connect": 924,
        "disconnect": 538
      },
      "appSourcesCreated": 150,
      "appSourcesReleased": 130,
      "appSourcesAlive": 60,
      "appGainsCreated": 155,
      "appGainsDisconnected": 134,
      "appGainsAlive": 124,
      "appDestinationsCreated": 0,
      "appContextsAlive": [
        "closed",
        "closed",
        "closed",
        "closed",
        "running",
        "running"
      ],
      "routeSources": 150,
      "routeSourcesActive": 20,
      "routeSourcesDisconnected": 130,
      "meterSources": 0,
      "ctxCloseEvents": 12,
      "ctxEvents": [
        {
          "op": "close",
          "state": "closed",
          "at": 6413
        },
        {
          "op": "resume",
          "state": "running",
          "at": 6420.9000000059605
        },
        {
          "op": "resume",
          "state": "running",
          "at": 6420.9000000059605
        },
        {
          "op": "resume",
          "state": "running",
          "at": 6587.199999988079
        },
        {
          "op": "resume",
          "state": "running",
          "at": 6605.5
        }
      ],
      "errors": []
    },
    "routeReasons": [
      {
        "reason": "ok",
        "anchorMuted": true,
        "anchorPaused": false,
        "volume": 1,
        "targetGain": 1,
        "gainNodeValue": 1,
        "sourceKind": "MediaStreamAudioSourceNode",
        "chain": {
          "sourceKind": "MediaStreamAudioSourceNode",
          "sourceCreated": true,
          "streamSource": true,
          "mediaElementSource": false,
          "gainNode": true,
          "gainConnected": true,
          "anchorElement": true,
          "anchorMuted": true,
          "fallback": false,
          "error": null
        }
      },
      {
        "reason": "ok",
        "anchorMuted": true,
        "anchorPaused": false,
        "volume": 1,
        "targetGain": 1,
        "gainNodeValue": 1,
        "sourceKind": "MediaStreamAudioSourceNode",
        "chain": {
          "sourceKind": "MediaStreamAudioSourceNode",
          "sourceCreated": true,
          "streamSource": true,
          "mediaElementSource": false,
          "gainNode": true,
          "gainConnected": true,
          "anchorElement": true,
          "anchorMuted": true,
          "fallback": false,
          "error": null
        }
      },
      {
        "reason": "ok",
        "anchorMuted": true,
        "anchorPaused": false,
        "volume": 1,
        "targetGain": 1,
        "gainNodeValue": 1,
        "sourceKind": "MediaStreamAudioSourceNode",
        "chain": {
          "sourceKind": "MediaStreamAudioSourceNode",
          "sourceCreated": true,
          "streamSource": true,
          "mediaElementSource": false,
          "gainNode": true,
          "gainConnected": true,
          "anchorElement": true,
          "anchorMuted": true,
          "fallback": false,
          "error": null
        }
      },
      {
        "reason": "ok",
        "anchorMuted": true,
        "anchorPaused": false,
        "volume": 1,
        "targetGain": 1,
        "gainNodeValue": 1,
        "sourceKind": "MediaStreamAudioSourceNode",
        "chain": {
          "sourceKind": "MediaStreamAudioSourceNode",
          "sourceCreated": true,
          "streamSource": true,
          "mediaElementSource": false,
          "gainNode": true,
          "gainConnected": true,
          "anchorElement": true,
          "anchorMuted": true,
          "fallback": false,
          "error": null
        }
      },
      {
        "reason": "ok",
        "anchorMuted": true,
        "anchorPaused": false,
        "volume": 1,
        "targetGain": 1,
        "gainNodeValue": 1,
        "sourceKind": "MediaStreamAudioSourceNode",
        "chain": {
          "sourceKind": "MediaStreamAudioSourceNode",
          "sourceCreated": true,
          "streamSource": true,
          "mediaElementSource": false,
          "gainNode": true,
          "gainConnected": true,
          "anchorElement": true,
          "anchorMuted": true,
          "fallback": false,
          "error": null
        }
      },
      {
        "reason": "ok",
        "anchorMuted": true,
        "anchorPaused": false,
        "volume": 1,
        "targetGain": 1,
        "gainNodeValue": 1,
        "sourceKind": "MediaStreamAudioSourceNode",
        "chain": {
          "sourceKind": "MediaStreamAudioSourceNode",
          "sourceCreated": true,
          "streamSource": true,
          "mediaElementSource": false,
          "gainNode": true,
          "gainConnected": true,
          "anchorElement": true,
          "anchorMuted": true,
          "fallback": false,
          "error": null
        }
      },
      {
        "reason": "ok",
        "anchorMuted": true,
        "anchorPaused": false,
        "volume": 1,
        "targetGain": 1,
        "gainNodeValue": 1,
        "sourceKind": "MediaStreamAudioSourceNode",
        "chain": {
          "sourceKind": "MediaStreamAudioSourceNode",
          "sourceCreated": true,
          "streamSource": true,
          "mediaElementSource": false,
          "gainNode": true,
          "gainConnected": true,
          "anchorElement": true,
          "anchorMuted": true,
          "fallback": false,
          "error": null
        }
      },
      {
        "reason": "ok",
        "anchorMuted": true,
        "anchorPaused": false,
        "volume": 1,
        "targetGain": 1,
        "gainNodeValue": 1,
        "sourceKind": "MediaStreamAudioSourceNode",
        "chain": {
          "sourceKind": "MediaStreamAudioSourceNode",
          "sourceCreated": true,
          "streamSource": true,
          "mediaElementSource": false,
          "gainNode": true,
          "gainConnected": true,
          "anchorElement": true,
          "anchorMuted": true,
          "fallback": false,
          "error": null
        }
      },
      {
        "reason": "ok",
        "anchorMuted": true,
        "anchorPaused": false,
        "volume": 1,
        "targetGain": 1,
        "gainNodeValue": 1,
        "sourceKind": "MediaStreamAudioSourceNode",
        "chain": {
          "sourceKind": "MediaStreamAudioSourceNode",
          "sourceCreated": true,
          "streamSource": true,
          "mediaElementSource": false,
          "gainNode": true,
          "gainConnected": true,
          "anchorElement": true,
          "anchorMuted": true,
          "fallback": false,
          "error": null
        }
      },
      {
        "reason": "ok",
        "anchorMuted": true,
        "anchorPaused": false,
        "volume": 1,
        "targetGain": 1,
        "gainNodeValue": 1,
        "sourceKind": "MediaStreamAudioSourceNode",
        "chain": {
          "sourceKind": "MediaStreamAudioSourceNode",
          "sourceCreated": true,
          "streamSource": true,
          "mediaElementSource": false,
          "gainNode": true,
          "gainConnected": true,
          "anchorElement": true,
          "anchorMuted": true,
          "fallback": false,
          "error": null
        }
      },
      {
        "reason": "ok",
        "anchorMuted": true,
        "anchorPaused": false,
        "volume": 1,
        "targetGain": 1,
        "gainNodeValue": 1,
        "sourceKind": "MediaStreamAudioSourceNode",
        "chain": {
          "sourceKind": "MediaStreamAudioSourceNode",
          "sourceCreated": true,
          "streamSource": true,
          "mediaElementSource": false,
          "gainNode": true,
          "gainConnected": true,
          "anchorElement": true,
          "anchorMuted": true,
          "fallback": false,
          "error": null
        }
      },
      {
        "reason": "ok",
        "anchorMuted": true,
        "anchorPaused": false,
        "volume": 1,
        "targetGain": 1,
        "gainNodeValue": 1,
        "sourceKind": "MediaStreamAudioSourceNode",
        "chain": {
          "sourceKind": "MediaStreamAudioSourceNode",
          "sourceCreated": true,
          "streamSource": true,
          "mediaElementSource": false,
          "gainNode": true,
          "gainConnected": true,
          "anchorElement": true,
          "anchorMuted": true,
          "fallback": false,
          "error": null
        }
      },
      {
        "reason": "ok",
        "anchorMuted": true,
        "anchorPaused": false,
        "volume": 1,
        "targetGain": 1,
        "gainNodeValue": 1,
        "sourceKind": "MediaStreamAudioSourceNode",
        "chain": {
          "sourceKind": "MediaStreamAudioSourceNode",
          "sourceCreated": true,
          "streamSource": true,
          "mediaElementSource": false,
          "gainNode": true,
          "gainConnected": true,
          "anchorElement": true,
          "anchorMuted": true,
          "fallback": false,
          "error": null
        }
      },
      {
        "reason": "ok",
        "anchorMuted": true,
        "anchorPaused": false,
        "volume": 1,
        "targetGain": 1,
        "gainNodeValue": 1,
        "sourceKind": "MediaStreamAudioSourceNode",
        "chain": {
          "sourceKind": "MediaStreamAudioSourceNode",
          "sourceCreated": true,
          "streamSource": true,
          "mediaElementSource": false,
          "gainNode": true,
          "gainConnected": true,
          "anchorElement": true,
          "anchorMuted": true,
          "fallback": false,
          "error": null
        }
      },
      {
        "reason": "ok",
        "anchorMuted": true,
        "anchorPaused": false,
        "volume": 1,
        "targetGain": 1,
        "gainNodeValue": 1,
        "sourceKind": "MediaStreamAudioSourceNode",
        "chain": {
          "sourceKind": "MediaStreamAudioSourceNode",
          "sourceCreated": true,
          "streamSource": true,
          "mediaElementSource": false,
          "gainNode": true,
          "gainConnected": true,
          "anchorElement": true,
          "anchorMuted": true,
          "fallback": false,
          "error": null
        }
      },
      {
        "reason": "ok",
        "anchorMuted": true,
        "anchorPaused": false,
        "volume": 1,
        "targetGain": 1,
        "gainNodeValue": 1,
        "sourceKind": "MediaStreamAudioSourceNode",
        "chain": {
          "sourceKind": "MediaStreamAudioSourceNode",
          "sourceCreated": true,
          "streamSource": true,
          "mediaElementSource": false,
          "gainNode": true,
          "gainConnected": true,
          "anchorElement": true,
          "anchorMuted": true,
          "fallback": false,
          "error": null
        }
      },
      {
        "reason": "ok",
        "anchorMuted": true,
        "anchorPaused": false,
        "volume": 1,
        "targetGain": 1,
        "gainNodeValue": 1,
        "sourceKind": "MediaStreamAudioSourceNode",
        "chain": {
          "sourceKind": "MediaStreamAudioSourceNode",
          "sourceCreated": true,
          "streamSource": true,
          "mediaElementSource": false,
          "gainNode": true,
          "gainConnected": true,
          "anchorElement": true,
          "anchorMuted": true,
          "fallback": false,
          "error": null
        }
      },
      {
        "reason": "ok",
        "anchorMuted": true,
        "anchorPaused": false,
        "volume": 1,
        "targetGain": 1,
        "gainNodeValue": 1,
        "sourceKind": "MediaStreamAudioSourceNode",
        "chain": {
          "sourceKind": "MediaStreamAudioSourceNode",
          "sourceCreated": true,
          "streamSource": true,
          "mediaElementSource": false,
          "gainNode": true,
          "gainConnected": true,
          "anchorElement": true,
          "anchorMuted": true,
          "fallback": false,
          "error": null
        }
      },
      {
        "reason": "ok",
        "anchorMuted": true,
        "anchorPaused": false,
        "volume": 1,
        "targetGain": 1,
        "gainNodeValue": 1,
        "sourceKind": "MediaStreamAudioSourceNode",
        "chain": {
          "sourceKind": "MediaStreamAudioSourceNode",
          "sourceCreated": true,
          "streamSource": true,
          "mediaElementSource": false,
          "gainNode": true,
          "gainConnected": true,
          "anchorElement": true,
          "anchorMuted": true,
          "fallback": false,
          "error": null
        }
      },
      {
        "reason": "ok",
        "anchorMuted": true,
        "anchorPaused": false,
        "volume": 1,
        "targetGain": 1,
        "gainNodeValue": 1,
        "sourceKind": "MediaStreamAudioSourceNode",
        "chain": {
          "sourceKind": "MediaStreamAudioSourceNode",
          "sourceCreated": true,
          "streamSource": true,
          "mediaElementSource": false,
          "gainNode": true,
          "gainConnected": true,
          "anchorElement": true,
          "anchorMuted": true,
          "fallback": false,
          "error": null
        }
      }
    ]
  },
  "round5AllRemovedInRoom": {
    "diag": {
      "activeRoutes": 0,
      "activeElements": 0,
      "anchorElements": 0,
      "streamSources": 0,
      "mediaElementSources": 0,
      "activeMediaElementSources": 0,
      "gains": 0,
      "sourcesCreated": 150,
      "sourcesReleased": 150,
      "routesCreated": 150,
      "routesReleased": 150,
      "elementsCreated": 150,
      "elementsReleased": 150,
      "output": {
        "state": "running",
        "exists": true,
        "latencyHint": "interactive",
        "createCount": 5,
        "closeCount": 4,
        "busExists": true
      },
      "summary": "idle",
      "unlockRequired": false,
      "recentRoutes": 12,
      "recentEndReasons": [
        "member-left"
      ],
      "debugOutputCtxNull": false,
      "roomHidden": false,
      "domAudios": 0,
      "peers": 1
    },
    "audit": {
      "counts": {
        "audioContexts": 15,
        "mediaElementSources": 0,
        "mediaStreamSources": 150,
        "mediaStreamDestinations": 150,
        "gains": 308,
        "compressors": 5,
        "analysers": 303,
        "oscillators": 150,
        "connect": 924,
        "disconnect": 618
      },
      "appSourcesCreated": 150,
      "appSourcesReleased": 150,
      "appSourcesAlive": 60,
      "appGainsCreated": 155,
      "appGainsDisconnected": 154,
      "appGainsAlive": 124,
      "appDestinationsCreated": 0,
      "appContextsAlive": [
        "closed",
        "closed",
        "closed",
        "closed",
        "running",
        "running"
      ],
      "routeSources": 150,
      "routeSourcesActive": 0,
      "routeSourcesDisconnected": 150,
      "meterSources": 0,
      "ctxCloseEvents": 12,
      "ctxEvents": [
        {
          "op": "close",
          "state": "closed",
          "at": 6413
        },
        {
          "op": "resume",
          "state": "running",
          "at": 6420.9000000059605
        },
        {
          "op": "resume",
          "state": "running",
          "at": 6420.9000000059605
        },
        {
          "op": "resume",
          "state": "running",
          "at": 6587.199999988079
        },
        {
          "op": "resume",
          "state": "running",
          "at": 6605.5
        }
      ],
      "errors": []
    }
  },
  "finalAfterLeave": {
    "diag": {
      "activeRoutes": 0,
      "activeElements": 0,
      "anchorElements": 0,
      "streamSources": 0,
      "mediaElementSources": 0,
      "activeMediaElementSources": 0,
      "gains": 0,
      "sourcesCreated": 150,
      "sourcesReleased": 150,
      "routesCreated": 150,
      "routesReleased": 150,
      "elementsCreated": 150,
      "elementsReleased": 150,
      "output": {
        "state": "closed",
        "exists": false,
        "latencyHint": "interactive",
        "createCount": 5,
        "closeCount": 5,
        "busExists": false
      },
      "summary": "idle",
      "unlockRequired": false,
      "recentRoutes": 12,
      "recentEndReasons": [
        "member-left"
      ],
      "debugOutputCtxNull": true,
      "roomHidden": true,
      "domAudios": 0,
      "peers": 0
    },
    "audit": {
      "counts": {
        "audioContexts": 15,
        "mediaElementSources": 0,
        "mediaStreamSources": 150,
        "mediaStreamDestinations": 150,
        "gains": 308,
        "compressors": 5,
        "analysers": 303,
        "oscillators": 150,
        "connect": 924,
        "disconnect": 621
      },
      "appSourcesCreated": 150,
      "appSourcesReleased": 150,
      "appSourcesAlive": 60,
      "appGainsCreated": 155,
      "appGainsDisconnected": 155,
      "appGainsAlive": 124,
      "appDestinationsCreated": 0,
      "appContextsAlive": [
        "closed",
        "closed",
        "closed",
        "closed",
        "closed",
        "closed"
      ],
      "routeSources": 150,
      "routeSourcesActive": 0,
      "routeSourcesDisconnected": 150,
      "meterSources": 0,
      "ctxCloseEvents": 14,
      "ctxEvents": [
        {
          "op": "resume",
          "state": "closed",
          "at": 6420.9000000059605
        },
        {
          "op": "resume",
          "state": "running",
          "at": 6587.199999988079
        },
        {
          "op": "resume",
          "state": "closed",
          "at": 6605.5
        },
        {
          "op": "close",
          "state": "closed",
          "at": 7653.4000000059605
        },
        {
          "op": "close",
          "state": "closed",
          "at": 7654
        }
      ],
      "errors": []
    }
  },
  "finalHeapAfterGc": {
    "heap": {
      "mediaStreamAudioSourceNodes": 0,
      "mediaElementAudioSourceNodes": 0,
      "appGainNodes": 0,
      "appAudioContexts": 0
    },
    "audit": {
      "appSourcesAlive": 0,
      "appGainsAlive": 0,
      "appContextsAlive": [],
      "sourceDetailsAlive": 0,
      "aliveSources": [],
      "contexts": [
        {
          "id": 1,
          "own": false,
          "latencyHint": "interactive",
          "state": "collected"
        },
        {
          "id": 2,
          "own": true,
          "latencyHint": "interactive",
          "state": "collected"
        },
        {
          "id": 3,
          "own": false,
          "latencyHint": "interactive",
          "state": "collected"
        },
        {
          "id": 4,
          "own": false,
          "latencyHint": "interactive",
          "state": "collected"
        },
        {
          "id": 5,
          "own": true,
          "latencyHint": "interactive",
          "state": "collected"
        },
        {
          "id": 6,
          "own": false,
          "latencyHint": "interactive",
          "state": "collected"
        },
        {
          "id": 7,
          "own": false,
          "latencyHint": "interactive",
          "state": "collected"
        },
        {
          "id": 8,
          "own": true,
          "latencyHint": "interactive",
          "state": "collected"
        },
        {
          "id": 9,
          "own": false,
          "latencyHint": "interactive",
          "state": "collected"
        },
        {
          "id": 10,
          "own": false,
          "latencyHint": "interactive",
          "state": "collected"
        },
        {
          "id": 11,
          "own": true,
          "latencyHint": "interactive",
          "state": "collected"
        },
        {
          "id": 12,
          "own": false,
          "latencyHint": "interactive",
          "state": "collected"
        },
        {
          "id": 13,
          "own": false,
          "latencyHint": "interactive",
          "state": "collected"
        },
        {
          "id": 14,
          "own": true,
          "latencyHint": "interactive",
          "state": "collected"
        },
        {
          "id": 15,
          "own": false,
          "latencyHint": "interactive",
          "state": "collected"
        }
      ],
      "voiceMeters": 0,
      "processors": 0,
      "ctxIsNull": true,
      "outputCtxIsNull": true,
      "toneCtxIsNull": true,
      "pendingTaps": 0
    }
  },
  "rounds": [
    {
      "round": 1,
      "mode": "batch",
      "playing": {
        "activeRoutes": 30,
        "domAudios": 30,
        "sourcesCreated": 30
      },
      "after": {
        "activeRoutes": 0,
        "domAudios": 0,
        "sourcesCreated": 30,
        "sourcesReleased": 30,
        "outputState": "closed",
        "outputCreateCount": 1,
        "outputCloseCount": 1,
        "appSourcesCreated": 30,
        "appSourcesDisconnected": 30,
        "appGainsCreated": 31,
        "appGainsDisconnected": 31,
        "nonClosedContexts": 0,
        "heapMediaStreamSources": 0,
        "heapAppGains": 0,
        "heapAppContexts": 0
      }
    },
    {
      "round": 2,
      "mode": "batch",
      "playing": {
        "activeRoutes": 30,
        "domAudios": 30,
        "sourcesCreated": 60,
        "outputCreateCount": 2
      },
      "after": {
        "activeRoutes": 0,
        "domAudios": 0,
        "sourcesCreated": 60,
        "sourcesReleased": 60,
        "outputState": "closed",
        "outputCreateCount": 2,
        "outputCloseCount": 2,
        "appSourcesCreated": 60,
        "appSourcesDisconnected": 60,
        "appGainsCreated": 62,
        "appGainsDisconnected": 62,
        "nonClosedContexts": 0
      }
    },
    {
      "round": 3,
      "mode": "batch",
      "playing": {
        "activeRoutes": 30,
        "domAudios": 30,
        "sourcesCreated": 90,
        "outputCreateCount": 3
      },
      "after": {
        "activeRoutes": 0,
        "domAudios": 0,
        "sourcesCreated": 90,
        "sourcesReleased": 90,
        "outputState": "closed",
        "outputCreateCount": 3,
        "outputCloseCount": 3,
        "appSourcesCreated": 90,
        "appSourcesDisconnected": 90,
        "appGainsCreated": 93,
        "appGainsDisconnected": 93,
        "nonClosedContexts": 0
      }
    },
    {
      "round": 4,
      "mode": "batch",
      "playing": {
        "activeRoutes": 30,
        "domAudios": 30,
        "sourcesCreated": 120,
        "outputCreateCount": 4
      },
      "after": {
        "activeRoutes": 0,
        "domAudios": 0,
        "sourcesCreated": 120,
        "sourcesReleased": 120,
        "outputState": "closed",
        "outputCreateCount": 4,
        "outputCloseCount": 4,
        "appSourcesCreated": 120,
        "appSourcesDisconnected": 120,
        "appGainsCreated": 124,
        "appGainsDisconnected": 124,
        "nonClosedContexts": 0
      }
    }
  ]
}
```

</details>

## output

**输出设备：setSinkId 拒绝→回退默认/清空选择/toast/诊断/恢复播放；devicechange 设备消失→回退；恢复后重新应用（全部为故障注入，非真实蓝牙/USB）** · 状态：✅ PASS · 耗时 9.1s

- 分类标签：真实 Chrome 中执行（真实 app.js 输出设备 UI、真实 AudioContext.setSinkId 到 Chrome Fake Audio Output、真实 devicechange 监听、真实 Analyser RMS）；合成音频（oscillator→MediaStreamDestination 远端音轨）；故障注入：setSinkId 拒绝（NotFoundError）、enumerateDevices 隐藏所选设备 + 合成 devicechange 事件；Chrome Fake Audio Output 非真实硬件
- 备注：设备名称/ID 来自 Chrome 的 Fake Audio Output（--use-fake-device-for-media-stream），不是物理蓝牙/USB/耳机；真实硬件热插拔未验证。
- 备注：“setSinkId 拒绝”由页面内 AudioContext.setSinkId 包装器注入 DOMException NotFoundError；“设备消失”由隐藏所选 deviceId 的 enumerateDevices + 合成 devicechange 事件注入，绝不改动系统设备。
- 备注：本组不是真实蓝牙/USB 硬件测试：故障来自 setSinkId 注入与设备列表/devicechange 注入；真实物理设备断连/切换、真实耳机听感均未验证。
- 备注：“真实 setSinkId 到 Chrome Fake Audio Output 1”是真实 Chrome API 行为（本机 headless 环境），但输出设备是 Chrome 的假设备，不是物理声卡。

| 断言 | 结果 | 实测 | 期望/范围 |
|---|---|---|---|
| ✅ 输出设备测试路由探针就绪 | pass | `true` |  · {"ok":true,"gainValue":1,"sampleRate":48000,"sourceKind":"stream"} |
| ✅ 起始：路由在默认输出播放、RMS>0.02、无 sinkError、状态 running | pass | `true` |  · {"rms":0.0212214280836803,"reason":"ok","output":"running"} |
| ✅ 基线（真实 setSinkId 到 Chrome Fake Audio Output 1）：applied=requested=ctx.sinkId=所选设备，下拉同步，sinkError=null | pass | `true` |  · {"applied":"53b7db79abde8c237313b234ef23878689be8db08483531e9e5926889713f33b","ctx":"53b7db79abde8c237313b234ef23878689be8db08483531e9e5926889713f33b","outValue":"53b7db79abde8c237313b234ef23878689be8db08483531e9e5926889713f33b","speaker":"53b7db79abde8c237313b234ef23878689be8db08483531e9e5926889713f33b","error":null} |
| ✅ 基线切换后仍在播放：output running、route ok、RMS>0.02、锚点未暂停 | pass | `true` |  · {"state":"running","reason":"ok","rms":0.021208061524454317} |
| ✅ 回到默认输出：applied/requested 为空、sinkError 清空、仍在播放 | pass | `true` |  |
| ✅ 故障注入触发：setSinkId(所选设备) 被拒绝且回退 setSinkId("") 成功（原型记录） | pass | `true` |  · [{"kind":"context","sink":"53b7db79abde8c237313b234ef23878689be8db08483531e9e5926889713f33b","injected":false,"ok":true,"error":null},{"kind":"context","sink":"","injected":false,"ok":true,"error":null},{"kind":"context","sink":"53b7db79abde8c237313b234ef23878689be8db08483531e9e5926889713f33b","injected":true,"ok":false,"error":"NotFoundError"},{"kind":"context","sink":"","injected":false,"ok":true,"error":null}] |
| ✅ setSinkId 拒绝后回退默认：requestedSink/appliedSink=""、下拉清空、sinkError 保留 | pass | `true` |  · {"output":{"state":"running","requestedSink":"","appliedSink":"","sinkError":{"name":"NotFoundError","message":"QA injected setSinkId failure","reason":"select","sink":"53b7db79abde8c237313b234ef23878689be8db08483531e9e5926889713f33b","at":1798799445545,"fallbackAttempted":true,"fallbackSucceeded":true,"fallbackError":null},"sinkErrors":1,"sinkEvents":[{"reason":"context-create","requested":"","ok":true,"errorName":""},{"reason":"select","requested":"53b7db79abde8c237313b234ef23878689be8db08483531e9e5926889713f33b","ok":true,"errorName":""},{"reason":"select","requested":"","ok":true,"errorName":""},{"reason":"select","requested":"53b7db79abde8c237313b234ef23878689be8db08483531e9e5926889713f33b","ok":false,"errorName":"NotFoundError"},{"reason":"select-fallback","requested":"","ok":true,"errorName":""}],"sinkSupported":true,"createCount":1,"closeCount":0,"ctxSinkId":""},"outValue":"","speaker":""} |
| ✅ 回退后 toast 明确提示“所选扬声器不可用，已切回默认输出”（可见） | pass | `true` |  · {"text":"所选扬声器不可用，已切回默认输出","visible":true} |
| ✅ 回退后恢复播放：output running、锚点 paused=false、RMS>0.02、无 play 失败 | pass | `true` |  · {"state":"running","rms":0.021215321775133304,"paused":false} |
| ✅ 回退后路由诊断：reason=device-failed、reasons 含 device-failed、sinkError 在路由上可见、结论=输出设备失效，已回退默认输出 | pass | `true` |  · {"reason":"device-failed","reasons":["device-failed"],"conclusion":"输出设备失效，已回退默认输出"} |
| ✅ 回退后总体结论=device-failed | pass | `device-failed` | `device-failed` |
| ✅ sink 历史保留：sinkErrors>=1，sinkEvents 含失败(select, NotFoundError)与 fallback 成功记录 | pass | `true` |  · {"sinkErrors":1,"sinkEvents":[{"reason":"select","requested":"53b7db79abde8c237313b234ef23878689be8db08483531e9e5926889713f33b","ok":true,"errorName":""},{"reason":"select","requested":"","ok":true,"errorName":""},{"reason":"select","requested":"53b7db79abde8c237313b234ef23878689be8db08483531e9e5926889713f33b","ok":false,"errorName":"NotFoundError"},{"reason":"select-fallback","requested":"","ok":true,"errorName":""}]} |
| ✅ 诊断 UI 展示 sink 错误（NotFoundError / sink 错误 / 回退默认=成功） | pass |  | `sink 错误` |
| ✅ 诊断 UI 展示回退默认成功 | pass |  | `回退默认=成功` |
| ✅ 诊断 UI 展示 device-failed 结论 | pass |  | `device-failed` |
| ✅ 诊断 UI 展示“输出设备失效，已回退默认输出” | pass |  | `输出设备失效，已回退默认输出` |
| ✅ 清除注入并重新选择设备：applied=requested=ctx.sinkId=所选设备、sinkError 清空、下拉恢复 | pass | `true` |  · {"applied":"53b7db79abde8c237313b234ef23878689be8db08483531e9e5926889713f33b","error":null,"out":"53b7db79abde8c237313b234ef23878689be8db08483531e9e5926889713f33b"} |
| ✅ 恢复后路由结论回到 ok、总体结论 ok、RMS>0.02（播放未中断） | pass | `true` |  · {"reason":"ok","summary":"ok","rms":0.021216862533119493} |
| ✅ 设备消失注入触发（真实 devicechange 监听 + 隐藏所选设备）：deviceChanges 增加、下拉清空、sinkError.reason=devicechange | pass | `true` |  · {"reached":true,"changes":1,"before":0,"error":{"name":"NotFoundError","message":"所选扬声器已从系统断开","reason":"devicechange","sink":"53b7db79abde8c237313b234ef23878689be8db08483531e9e5926889713f33b","at":1798799448948,"fallbackAttempted":false},"out":""} |
| ✅ 设备消失后 toast 提示“所选扬声器已断开，已切回默认输出” | pass | `true` |  · {"text":"所选扬声器已断开，已切回默认输出","visible":true} |
| ✅ 设备消失后恢复播放：output running、锚点未暂停、RMS>0.02、summary=device-failed、路由 device-failed | pass | `true` |  · {"state":"running","rms":0.02121240261373549,"summary":"device-failed","reason":"device-failed"} |
| ✅ 设备消失事件进入 sink 历史：sinkEvents 含 devicechange 失败 + devicechange 恢复（setSinkId("") 成功） | pass | `true` |  · [{"reason":"select","requested":"","ok":true,"errorName":""},{"reason":"select","requested":"53b7db79abde8c237313b234ef23878689be8db08483531e9e5926889713f33b","ok":true,"errorName":""},{"reason":"devicechange","requested":"53b7db79abde8c237313b234ef23878689be8db08483531e9e5926889713f33b","ok":false,"errorName":"NotFoundError"},{"reason":"devicechange","requested":"","ok":true,"errorName":""}] |
| ✅ 诊断 UI 展示设备断开来源（devicechange / 所选扬声器已从系统断开） | pass |  | `devicechange` |
| ✅ 诊断 UI 展示设备断开中文错误 | pass |  | `所选扬声器已从系统断开` |
| ✅ 恢复 enumerateDevices 并再次 devicechange：监听再次触发、输出保持 running、RMS>0.02、锚点未暂停 | pass | `true` |  · {"reached":true,"changes":2,"state":"running","rms":0.02120065635123727} |
| ✅ 设备列表恢复后重新选择设备：applied=ctx.sinkId=所选设备、sinkError 清空、路由/总体结论 ok、RMS>0.02 | pass | `true` |  · {"applied":"53b7db79abde8c237313b234ef23878689be8db08483531e9e5926889713f33b","error":null,"reason":"ok","summary":"ok"} |
| ✅ 全流程无未捕获页面错误 | pass | `0` | `0` |

<details><summary>证据数据（JSON 摘要，完整见结果 JSON）</summary>

```json
{
  "devices": {
    "options": [
      {
        "value": "",
        "text": "默认扬声器"
      },
      {
        "value": "53b7db79abde8c237313b234ef23878689be8db08483531e9e5926889713f33b",
        "text": "Fake Audio Output 1"
      },
      {
        "value": "9c7e881b2eebb17299970493adbf8a5afbb06a054c8734d04b63e647f0536bcf",
        "text": "Fake Audio Output 2"
      }
    ],
    "speakerOptions": [
      {
        "value": "",
        "text": "默认扬声器"
      },
      {
        "value": "53b7db79abde8c237313b234ef23878689be8db08483531e9e5926889713f33b",
        "text": "Fake Audio Output 1"
      },
      {
        "value": "9c7e881b2eebb17299970493adbf8a5afbb06a054c8734d04b63e647f0536bcf",
        "text": "Fake Audio Output 2"
      }
    ],
    "target": {
      "value": "53b7db79abde8c237313b234ef23878689be8db08483531e9e5926889713f33b",
      "text": "Fake Audio Output 1"
    }
  },
  "before": {
    "output": {
      "state": "running",
      "requestedSink": "",
      "appliedSink": "",
      "sinkError": null,
      "sinkErrors": 0,
      "sinkEvents": [
        {
          "reason": "context-create",
          "requested": "",
          "ok": true,
          "errorName": ""
        }
      ],
      "sinkSupported": true,
      "createCount": 1,
      "closeCount": 0,
      "ctxSinkId": ""
    },
    "deviceChanges": 0,
    "summary": "ok",
    "route": {
      "reason": "ok",
      "reasons": [
        "ok"
      ],
      "conclusion": "远端音频正常播放",
      "targetGain": 1,
      "gainNodeValue": 1,
      "anchorMuted": true,
      "anchorPaused": false,
      "playBlocked": false,
      "playFailures": 0,
      "sinkError": null,
      "currentTime": 0.548515
    },
    "rms": 0.0212214280836803,
    "anchors": [
      {
        "paused": false,
        "muted": true,
        "currentTime": 0.933362,
        "connected": true
      }
    ],
    "outValue": "",
    "speakerValue": "",
    "outOptions": [
      "",
      "53b7db79abde8c237313b234ef23878689be8db08483531e9e5926889713f33b",
      "9c7e881b2eebb17299970493adbf8a5afbb06a054c8734d04b63e647f0536bcf"
    ],
    "toast": {
      "text": "",
      "visible": false
    },
    "audit": {
      "sinkCalls": [],
      "playCalls": 2,
      "errors": []
    }
  },
  "realSwitch": {
    "output": {
      "state": "running",
      "requestedSink": "53b7db79abde8c237313b234ef23878689be8db08483531e9e5926889713f33b",
      "appliedSink": "53b7db79abde8c237313b234ef23878689be8db08483531e9e5926889713f33b",
      "sinkError": null,
      "sinkErrors": 0,
      "sinkEvents": [
        {
          "reason": "context-create",
          "requested": "",
          "ok": true,
          "errorName": ""
        },
        {
          "reason": "select",
          "requested": "53b7db79abde8c237313b234ef23878689be8db08483531e9e5926889713f33b",
          "ok": true,
          "errorName": ""
        }
      ],
      "sinkSupported": true,
      "createCount": 1,
      "closeCount": 0,
      "ctxSinkId": "53b7db79abde8c237313b234ef23878689be8db08483531e9e5926889713f33b"
    },
    "deviceChanges": 0,
    "summary": "ok",
    "route": {
      "reason": "ok",
      "reasons": [
        "ok"
      ],
      "conclusion": "远端音频正常播放",
      "targetGain": 1,
      "gainNodeValue": 1,
      "anchorMuted": true,
      "anchorPaused": false,
      "playBlocked": false,
      "playFailures": 0,
      "sinkError": null,
      "currentTime": 1.26459
    },
    "rms": 0.021208061524454317,
    "anchors": [
      {
        "paused": false,
        "muted": true,
        "currentTime": 1.647941,
        "connected": true
      }
    ],
    "outValue": "53b7db79abde8c237313b234ef23878689be8db08483531e9e5926889713f33b",
    "speakerValue": "53b7db79abde8c237313b234ef23878689be8db08483531e9e5926889713f33b",
    "outOptions": [
      "",
      "53b7db79abde8c237313b234ef23878689be8db08483531e9e5926889713f33b",
      "9c7e881b2eebb17299970493adbf8a5afbb06a054c8734d04b63e647f0536bcf"
    ],
    "toast": {
      "text": "",
      "visible": false
    },
    "audit": {
      "sinkCalls": [
        {
          "kind": "context",
          "sink": "53b7db79abde8c237313b234ef23878689be8db08483531e9e5926889713f33b",
          "injected": false,
          "ok": true,
          "error": null
        }
      ],
      "playCalls": 4,
      "errors": []
    }
  },
  "injectedFailure": {
    "output": {
      "state": "running",
      "requestedSink": "",
      "appliedSink": "",
      "sinkError": {
        "name": "NotFoundError",
        "message": "QA injected setSinkId failure",
        "reason": "select",
        "sink": "53b7db79abde8c237313b234ef23878689be8db08483531e9e5926889713f33b",
        "at": 1798799445545,
        "fallbackAttempted": true,
        "fallbackSucceeded": true,
        "fallbackError": null
      },
      "sinkErrors": 1,
      "sinkEvents": [
        {
          "reason": "context-create",
          "requested": "",
          "ok": true,
          "errorName": ""
        },
        {
          "reason": "select",
          "requested": "53b7db79abde8c237313b234ef23878689be8db08483531e9e5926889713f33b",
          "ok": true,
          "errorName": ""
        },
        {
          "reason": "select",
          "requested": "",
          "ok": true,
          "errorName": ""
        },
        {
          "reason": "select",
          "requested": "53b7db79abde8c237313b234ef23878689be8db08483531e9e5926889713f33b",
          "ok": false,
          "errorName": "NotFoundError"
        },
        {
          "reason": "select-fallback",
          "requested": "",
          "ok": true,
          "errorName": ""
        }
      ],
      "sinkSupported": true,
      "createCount": 1,
      "closeCount": 0,
      "ctxSinkId": ""
    },
    "deviceChanges": 0,
    "summary": "device-failed",
    "route": {
      "reason": "device-failed",
      "reasons": [
        "device-failed"
      ],
      "conclusion": "输出设备失效，已回退默认输出",
      "targetGain": 1,
      "gainNodeValue": 1,
      "anchorMuted": true,
      "anchorPaused": false,
      "playBlocked": false,
      "playFailures": 0,
      "sinkError": {
        "name": "NotFoundError",
        "message": "QA injected setSinkId failure",
        "reason": "select",
        "sink": "53b7db79abde8c237313b234ef23878689be8db08483531e9e5926889713f33b",
        "at": 1798799445545,
        "fallbackAttempted": true,
        "fallbackSucceeded": true,
        "fallbackError": null
      },
      "currentTime": 2.822457
    },
    "rms": 0.021215321775133304,
    "anchors": [
      {
        "paused": false,
        "muted": true,
        "currentTime": 3.204584,
        "connected": true
      }
    ],
    "outValue": "",
    "speakerValue": "",
    "outOptions": [
      "",
      "53b7db79abde8c237313b234ef23878689be8db08483531e9e5926889713f33b",
      "9c7e881b2eebb17299970493adbf8a5afbb06a054c8734d04b63e647f0536bcf"
    ],
    "toast": {
      "text": "所选扬声器不可用，已切回默认输出",
      "visible": true
    },
    "audit": {
      "sinkCalls": [
        {
          "kind": "context",
          "sink": "53b7db79abde8c237313b234ef23878689be8db08483531e9e5926889713f33b",
          "injected": false,
          "ok": true,
          "error": null
        },
        {
          "kind": "context",
          "sink": "",
          "injected": false,
          "ok": true,
          "error": null
        },
        {
          "kind": "context",
          "sink": "53b7db79abde8c237313b234ef23878689be8db08483531e9e5926889713f33b",
          "injected": true,
          "ok": false,
          "error": "NotFoundError"
        },
        {
          "kind": "context",
          "sink": "",
          "injected": false,
          "ok": true,
          "error": null
        }
      ],
      "playCalls": 7,
      "errors": []
    },
    "failureReached": true,
    "sinkCallsSince": [
      {
        "kind": "context",
        "sink": "53b7db79abde8c237313b234ef23878689be8db08483531e9e5926889713f33b",
        "injected": false,
        "ok": true,
        "error": null
      },
      {
        "kind": "context",
        "sink": "",
        "injected": false,
        "ok": true,
        "error": null
      },
      {
        "kind": "context",
        "sink": "53b7db79abde8c237313b234ef23878689be8db08483531e9e5926889713f33b",
        "injected": true,
        "ok": false,
        "error": "NotFoundError"
      },
      {
        "kind": "context",
        "sink": "",
        "injected": false,
        "ok": true,
        "error": null
      }
    ]
  },
  "recovered": {
    "output": {
      "state": "running",
      "requestedSink": "53b7db79abde8c237313b234ef23878689be8db08483531e9e5926889713f33b",
      "appliedSink": "53b7db79abde8c237313b234ef23878689be8db08483531e9e5926889713f33b",
      "sinkError": null,
      "sinkErrors": 1,
      "sinkEvents": [
        {
          "reason": "context-create",
          "requested": "",
          "ok": true,
          "errorName": ""
        },
        {
          "reason": "select",
          "requested": "53b7db79abde8c237313b234ef23878689be8db08483531e9e5926889713f33b",
          "ok": true,
          "errorName": ""
        },
        {
          "reason": "select",
          "requested": "",
          "ok": true,
          "errorName": ""
        },
        {
          "reason": "select",
          "requested": "53b7db79abde8c237313b234ef23878689be8db08483531e9e5926889713f33b",
          "ok": false,
          "errorName": "NotFoundError"
        },
        {
          "reason": "select-fallback",
          "requested": "",
          "ok": true,
          "errorName": ""
        },
        {
          "reason": "select",
          "requested": "53b7db79abde8c237313b234ef23878689be8db08483531e9e5926889713f33b",
          "ok": true,
          "errorName": ""
        }
      ],
      "sinkSupported": true,
      "createCount": 1,
      "closeCount": 0,
      "ctxSinkId": "53b7db79abde8c237313b234ef23878689be8db08483531e9e5926889713f33b"
    },
    "deviceChanges": 0,
    "summary": "ok",
    "route": {
      "reason": "ok",
      "reasons": [
        "ok"
      ],
      "conclusion": "远端音频正常播放",
      "targetGain": 1,
      "gainNodeValue": 1,
      "anchorMuted": true,
      "anchorPaused": false,
      "playBlocked": false,
      "playFailures": 0,
      "sinkError": null,
      "currentTime": 3.991227
    },
    "rms": 0.021216862533119493,
    "anchors": [
      {
        "paused": false,
        "muted": true,
        "currentTime": 4.374591,
        "connected": true
      }
    ],
    "outValue": "53b7db79abde8c237313b234ef23878689be8db08483531e9e5926889713f33b",
    "speakerValue": "53b7db79abde8c237313b234ef23878689be8db08483531e9e5926889713f33b",
    "outOptions": [
      "",
      "53b7db79abde8c237313b234ef23878689be8db08483531e9e5926889713f33b",
      "9c7e881b2eebb17299970493adbf8a5afbb06a054c8734d04b63e647f0536bcf"
    ],
    "toast": {
      "text": "所选扬声器不可用，已切回默认输出",
      "visible": true
    },
    "audit": {
      "sinkCalls": [
        {
          "kind": "context",
          "sink": "53b7db79abde8c237313b234ef23878689be8db08483531e9e5926889713f33b",
          "injected": false,
          "ok": true,
          "error": null
        },
        {
          "kind": "context",
          "sink": "",
          "injected": false,
          "ok": true,
          "error": null
        },
        {
          "kind": "context",
          "sink": "53b7db79abde8c237313b234ef23878689be8db08483531e9e5926889713f33b",
          "injected": true,
          "ok": false,
          "error": "NotFoundError"
        },
        {
          "kind": "context",
          "sink": "",
          "injected": false,
          "ok": true,
          "error": null
        },
        {
          "kind": "context",
          "sink": "53b7db79abde8c237313b234ef23878689be8db08483531e9e5926889713f33b",
          "injected": false,
          "ok": true,
          "error": null
        }
      ],
      "playCalls": 9,
      "errors": []
    }
  },
  "beforeVanish": {
    "output": {
      "state": "running",
      "requestedSink": "53b7db79abde8c237313b234ef23878689be8db08483531e9e5926889713f33b",
      "appliedSink": "53b7db79abde8c237313b234ef23878689be8db08483531e9e5926889713f33b",
      "sinkError": null,
      "sinkErrors": 1,
      "sinkEvents": [
        {
          "reason": "context-create",
          "requested": "",
          "ok": true,
          "errorName": ""
        },
        {
          "reason": "select",
          "requested": "53b7db79abde8c237313b234ef23878689be8db08483531e9e5926889713f33b",
          "ok": true,
          "errorName": ""
        },
        {
          "reason": "select",
          "requested": "",
          "ok": true,
          "errorName": ""
        },
        {
          "reason": "select",
          "requested": "53b7db79abde8c237313b234ef23878689be8db08483531e9e5926889713f33b",
          "ok": false,
          "errorName": "NotFoundError"
        },
        {
          "reason": "select-fallback",
          "requested": "",
          "ok": true,
          "errorName": ""
        },
        {
          "reason": "select",
          "requested": "53b7db79abde8c237313b234ef23878689be8db08483531e9e5926889713f33b",
          "ok": true,
          "errorName": ""
        },
        {
          "reason": "select",
          "requested": "",
          "ok": true,
          "errorName": ""
        },
        {
          "reason": "select",
          "requested": "53b7db79abde8c237313b234ef23878689be8db08483531e9e5926889713f33b",
          "ok": true,
          "errorName": ""
        }
      ],
      "sinkSupported": true,
      "createCount": 1,
      "closeCount": 0,
      "ctxSinkId": "53b7db79abde8c237313b234ef23878689be8db08483531e9e5926889713f33b"
    },
    "deviceChanges": 0,
    "summary": "ok",
    "route": {
      "reason": "ok",
      "reasons": [
        "ok"
      ],
      "conclusion": "远端音频正常播放",
      "targetGain": 1,
      "gainNodeValue": 1,
      "anchorMuted": true,
      "anchorPaused": false,
      "playBlocked": false,
      "playFailures": 0,
      "sinkError": null,
      "currentTime": 5.356297
    },
    "rms": 0.021223136856396933,
    "anchors": [
      {
        "paused": false,
        "muted": true,
        "currentTime": 5.738139,
        "connected": true
      }
    ],
    "outValue": "53b7db79abde8c237313b234ef23878689be8db08483531e9e5926889713f33b",
    "speakerValue": "53b7db79abde8c237313b234ef23878689be8db08483531e9e5926889713f33b",
    "outOptions": [
      "",
      "53b7db79abde8c237313b234ef23878689be8db08483531e9e5926889713f33b",
      "9c7e881b2eebb17299970493adbf8a5afbb06a054c8734d04b63e647f0536bcf"
    ],
    "toast": {
      "text": "所选扬声器不可用，已切回默认输出",
      "visible": true
    },
    "audit": {
      "sinkCalls": [
        {
          "kind": "context",
          "sink": "53b7db79abde8c237313b234ef23878689be8db08483531e9e5926889713f33b",
          "injected": false,
          "ok": true,
          "error": null
        },
        {
          "kind": "context",
          "sink": "",
          "injected": false,
          "ok": true,
          "error": null
        },
        {
          "kind": "context",
          "sink": "53b7db79abde8c237313b234ef23878689be8db08483531e9e5926889713f33b",
          "injected": true,
          "ok": false,
          "error": "NotFoundError"
        },
        {
          "kind": "context",
          "sink": "",
          "injected": false,
          "ok": true,
          "error": null
        },
        {
          "kind": "context",
          "sink": "53b7db79abde8c237313b234ef23878689be8db08483531e9e5926889713f33b",
          "injected": false,
          "ok": true,
          "error": null
        },
        {
          "kind": "context",
          "sink": "",
          "injected": false,
          "ok": true,
          "error": null
        },
        {
          "kind": "context",
          "sink": "53b7db79abde8c237313b234ef23878689be8db08483531e9e5926889713f33b",
          "injected": false,
          "ok": true,
          "error": null
        }
      ],
      "playCalls": 13,
      "errors": []
    }
  },
  "vanished": {
    "output": {
      "state": "running",
      "requestedSink": "",
      "appliedSink": "",
      "sinkError": {
        "name": "NotFoundError",
        "message": "所选扬声器已从系统断开",
        "reason": "devicechange",
        "sink": "53b7db79abde8c237313b234ef23878689be8db08483531e9e5926889713f33b",
        "at": 1798799448948,
        "fallbackAttempted": false
      },
      "sinkErrors": 2,
      "sinkEvents": [
        {
          "reason": "context-create",
          "requested": "",
          "ok": true,
          "errorName": ""
        },
        {
          "reason": "select",
          "requested": "53b7db79abde8c237313b234ef23878689be8db08483531e9e5926889713f33b",
          "ok": true,
          "errorName": ""
        },
        {
          "reason": "select",
          "requested": "",
          "ok": true,
          "errorName": ""
        },
        {
          "reason": "select",
          "requested": "53b7db79abde8c237313b234ef23878689be8db08483531e9e5926889713f33b",
          "ok": false,
          "errorName": "NotFoundError"
        },
        {
          "reason": "select-fallback",
          "requested": "",
          "ok": true,
          "errorName": ""
        },
        {
          "reason": "select",
          "requested": "53b7db79abde8c237313b234ef23878689be8db08483531e9e5926889713f33b",
          "ok": true,
          "errorName": ""
        },
        {
          "reason": "select",
          "requested": "",
          "ok": true,
          "errorName": ""
        },
        {
          "reason": "select",
          "requested": "53b7db79abde8c237313b234ef23878689be8db08483531e9e5926889713f33b",
          "ok": true,
          "errorName": ""
        },
        {
          "reason": "devicechange",
          "requested": "53b7db79abde8c237313b234ef23878689be8db08483531e9e5926889713f33b",
          "ok": false,
          "errorName": "NotFoundError"
        },
        {
          "reason": "devicechange",
          "requested": "",
          "ok": true,
          "errorName": ""
        }
      ],
      "sinkSupported": true,
      "createCount": 1,
      "closeCount": 0,
      "ctxSinkId": ""
    },
    "deviceChanges": 1,
    "summary": "device-failed",
    "route": {
      "reason": "device-failed",
      "reasons": [
        "device-failed"
      ],
      "conclusion": "输出设备失效，已回退默认输出",
      "targetGain": 1,
      "gainNodeValue": 1,
      "anchorMuted": true,
      "anchorPaused": false,
      "playBlocked": false,
      "playFailures": 0,
      "sinkError": {
        "name": "NotFoundError",
        "message": "所选扬声器已从系统断开",
        "reason": "devicechange",
        "sink": "53b7db79abde8c237313b234ef23878689be8db08483531e9e5926889713f33b",
        "at": 1798799448948,
        "fallbackAttempted": false
      },
      "currentTime": 6.252219
    },
    "rms": 0.02121240261373549,
    "anchors": [
      {
        "paused": false,
        "muted": true,
        "currentTime": 6.633934,
        "connected": true
      }
    ],
    "outValue": "",
    "speakerValue": "",
    "outOptions": [
      "",
      "9c7e881b2eebb17299970493adbf8a5afbb06a054c8734d04b63e647f0536bcf"
    ],
    "toast": {
      "text": "所选扬声器已断开，已切回默认输出",
      "visible": true
    },
    "audit": {
      "sinkCalls": [
        {
          "kind": "context",
          "sink": "53b7db79abde8c237313b234ef23878689be8db08483531e9e5926889713f33b",
          "injected": false,
          "ok": true,
          "error": null
        },
        {
          "kind": "context",
          "sink": "",
          "injected": false,
          "ok": true,
          "error": null
        },
        {
          "kind": "context",
          "sink": "53b7db79abde8c237313b234ef23878689be8db08483531e9e5926889713f33b",
          "injected": true,
          "ok": false,
          "error": "NotFoundError"
        },
        {
          "kind": "context",
          "sink": "",
          "injected": false,
          "ok": true,
          "error": null
        },
        {
          "kind": "context",
          "sink": "53b7db79abde8c237313b234ef23878689be8db08483531e9e5926889713f33b",
          "injected": false,
          "ok": true,
          "error": null
        },
        {
          "kind": "context",
          "sink": "",
          "injected": false,
          "ok": true,
          "error": null
        },
        {
          "kind": "context",
          "sink": "53b7db79abde8c237313b234ef23878689be8db08483531e9e5926889713f33b",
          "injected": false,
          "ok": true,
          "error": null
        },
        {
          "kind": "context",
          "sink": "",
          "injected": false,
          "ok": true,
          "error": null
        }
      ],
      "playCalls": 16,
      "errors": []
    },
    "vanishReached": true,
    "changesBefore": 0
  },
  "restoredDevice": {
    "output": {
      "state": "running",
      "requestedSink": "",
      "appliedSink": "",
      "sinkError": {
        "name": "NotFoundError",
        "message": "所选扬声器已从系统断开",
        "reason": "devicechange",
        "sink": "53b7db79abde8c237313b234ef23878689be8db08483531e9e5926889713f33b",
        "at": 1798799448948,
        "fallbackAttempted": false
      },
      "sinkErrors": 2,
      "sinkEvents": [
        {
          "reason": "context-create",
          "requested": "",
          "ok": true,
          "errorName": ""
        },
        {
          "reason": "select",
          "requested": "53b7db79abde8c237313b234ef23878689be8db08483531e9e5926889713f33b",
          "ok": true,
          "errorName": ""
        },
        {
          "reason": "select",
          "requested": "",
          "ok": true,
          "errorName": ""
        },
        {
          "reason": "select",
          "requested": "53b7db79abde8c237313b234ef23878689be8db08483531e9e5926889713f33b",
          "ok": false,
          "errorName": "NotFoundError"
        },
        {
          "reason": "select-fallback",
          "requested": "",
          "ok": true,
          "errorName": ""
        },
        {
          "reason": "select",
          "requested": "53b7db79abde8c237313b234ef23878689be8db08483531e9e5926889713f33b",
          "ok": true,
          "errorName": ""
        },
        {
          "reason": "select",
          "requested": "",
          "ok": true,
          "errorName": ""
        },
        {
          "reason": "select",
          "requested": "53b7db79abde8c237313b234ef23878689be8db08483531e9e5926889713f33b",
          "ok": true,
          "errorName": ""
        },
        {
          "reason": "devicechange",
          "requested": "53b7db79abde8c237313b234ef23878689be8db08483531e9e5926889713f33b",
          "ok": false,
          "errorName": "NotFoundError"
        },
        {
          "reason": "devicechange",
          "requested": "",
          "ok": true,
          "errorName": ""
        },
        {
          "reason": "devicechange",
          "requested": "",
          "ok": true,
          "errorName": ""
        }
      ],
      "sinkSupported": true,
      "createCount": 1,
      "closeCount": 0,
      "ctxSinkId": ""
    },
    "deviceChanges": 2,
    "summary": "device-failed",
    "route": {
      "reason": "device-failed",
      "reasons": [
        "device-failed"
      ],
      "conclusion": "输出设备失效，已回退默认输出",
      "targetGain": 1,
      "gainNodeValue": 1,
      "anchorMuted": true,
      "anchorPaused": false,
      "playBlocked": false,
      "playFailures": 0,
      "sinkError": {
        "name": "NotFoundError",
        "message": "所选扬声器已从系统断开",
        "reason": "devicechange",
        "sink": "53b7db79abde8c237313b234ef23878689be8db08483531e9e5926889713f33b",
        "at": 1798799448948,
        "fallbackAttempted": false
      },
      "currentTime": 7.514793
    },
    "rms": 0.02120065635123727,
    "anchors": [
      {
        "paused": false,
        "muted": true,
        "currentTime": 7.897968,
        "connected": true
      }
    ],
    "outValue": "",
    "speakerValue": "",
    "outOptions": [
      "",
      "53b7db79abde8c237313b234ef23878689be8db08483531e9e5926889713f33b",
      "9c7e881b2eebb17299970493adbf8a5afbb06a054c8734d04b63e647f0536bcf"
    ],
    "toast": {
      "text": "所选扬声器已断开，已切回默认输出",
      "visible": true
    },
    "audit": {
      "sinkCalls": [
        {
          "kind": "context",
          "sink": "53b7db79abde8c237313b234ef23878689be8db08483531e9e5926889713f33b",
          "injected": false,
          "ok": true,
          "error": null
        },
        {
          "kind": "context",
          "sink": "",
          "injected": false,
          "ok": true,
          "error": null
        },
        {
          "kind": "context",
          "sink": "53b7db79abde8c237313b234ef23878689be8db08483531e9e5926889713f33b",
          "injected": true,
          "ok": false,
          "error": "NotFoundError"
        },
        {
          "kind": "context",
          "sink": "",
          "injected": false,
          "ok": true,
          "error": null
        },
        {
          "kind": "context",
          "sink": "53b7db79abde8c237313b234ef23878689be8db08483531e9e5926889713f33b",
          "injected": false,
          "ok": true,
          "error": null
        },
        {
          "kind": "context",
          "sink": "",
          "injected": false,
          "ok": true,
          "error": null
        },
        {
          "kind": "context",
          "sink": "53b7db79abde8c237313b234ef23878689be8db08483531e9e5926889713f33b",
          "injected": false,
          "ok": true,
          "error": null
        },
        {
          "kind": "context",
          "sink": "",
          "injected": false,
          "ok": true,
          "error": null
        },
        {
          "kind": "context",
          "sink": "",
          "injected": false,
          "ok": true,
          "error": null
        }
      ],
      "playCalls": 18,
      "errors": []
    },
    "restoreReached": true
  },
  "recoveredAgain": {
    "output": {
      "state": "running",
      "requestedSink": "53b7db79abde8c237313b234ef23878689be8db08483531e9e5926889713f33b",
      "appliedSink": "53b7db79abde8c237313b234ef23878689be8db08483531e9e5926889713f33b",
      "sinkError": null,
      "sinkErrors": 2,
      "sinkEvents": [
        {
          "reason": "context-create",
          "requested": "",
          "ok": true,
          "errorName": ""
        },
        {
          "reason": "select",
          "requested": "53b7db79abde8c237313b234ef23878689be8db08483531e9e5926889713f33b",
          "ok": true,
          "errorName": ""
        },
        {
          "reason": "select",
          "requested": "",
          "ok": true,
          "errorName": ""
        },
        {
          "reason": "select",
          "requested": "53b7db79abde8c237313b234ef23878689be8db08483531e9e5926889713f33b",
          "ok": false,
          "errorName": "NotFoundError"
        },
        {
          "reason": "select-fallback",
          "requested": "",
          "ok": true,
          "errorName": ""
        },
        {
          "reason": "select",
          "requested": "53b7db79abde8c237313b234ef23878689be8db08483531e9e5926889713f33b",
          "ok": true,
          "errorName": ""
        },
        {
          "reason": "select",
          "requested": "",
          "ok": true,
          "errorName": ""
        },
        {
          "reason": "select",
          "requested": "53b7db79abde8c237313b234ef23878689be8db08483531e9e5926889713f33b",
          "ok": true,
          "errorName": ""
        },
        {
          "reason": "devicechange",
          "requested": "53b7db79abde8c237313b234ef23878689be8db08483531e9e5926889713f33b",
          "ok": false,
          "errorName": "NotFoundError"
        },
        {
          "reason": "devicechange",
          "requested": "",
          "ok": true,
          "errorName": ""
        },
        {
          "reason": "devicechange",
          "requested": "",
          "ok": true,
          "errorName": ""
        },
        {
          "reason": "select",
          "requested": "53b7db79abde8c237313b234ef23878689be8db08483531e9e5926889713f33b",
          "ok": true,
          "errorName": ""
        }
      ],
      "sinkSupported": true,
      "createCount": 1,
      "closeCount": 0,
      "ctxSinkId": "53b7db79abde8c237313b234ef23878689be8db08483531e9e5926889713f33b"
    },
    "deviceChanges": 2,
    "summary": "ok",
    "route": {
      "reason": "ok",
      "reasons": [
        "ok"
      ],
      "conclusion": "远端音频正常播放",
      "targetGain": 1,
      "gainNodeValue": 1,
      "anchorMuted": true,
      "anchorPaused": false,
      "playBlocked": false,
      "playFailures": 0,
      "sinkError": null,
      "currentTime": 8.295981
    },
    "rms": 0.021207740362173315,
    "anchors": [
      {
        "paused": false,
        "muted": true,
        "currentTime": 8.676415,
        "connected": true
      }
    ],
    "outValue": "53b7db79abde8c237313b234ef23878689be8db08483531e9e5926889713f33b",
    "speakerValue": "53b7db79abde8c237313b234ef23878689be8db08483531e9e5926889713f33b",
    "outOptions": [
      "",
      "53b7db79abde8c237313b234ef23878689be8db08483531e9e5926889713f33b",
      "9c7e881b2eebb17299970493adbf8a5afbb06a054c8734d04b63e647f0536bcf"
    ],
    "toast": {
      "text": "所选扬声器已断开，已切回默认输出",
      "visible": true
    },
    "audit": {
      "sinkCalls": [
        {
          "kind": "context",
          "sink": "53b7db79abde8c237313b234ef23878689be8db08483531e9e5926889713f33b",
          "injected": false,
          "ok": true,
          "error": null
        },
        {
          "kind": "context",
          "sink": "",
          "injected": false,
          "ok": true,
          "error": null
        },
        {
          "kind": "context",
          "sink": "53b7db79abde8c237313b234ef23878689be8db08483531e9e5926889713f33b",
          "injected": true,
          "ok": false,
          "error": "NotFoundError"
        },
        {
          "kind": "context",
          "sink": "",
          "injected": false,
          "ok": true,
          "error": null
        },
        {
          "kind": "context",
          "sink": "53b7db79abde8c237313b234ef23878689be8db08483531e9e5926889713f33b",
          "injected": false,
          "ok": true,
          "error": null
        },
        {
          "kind": "context",
          "sink": "",
          "injected": false,
          "ok": true,
          "error": null
        },
        {
          "kind": "context",
          "sink": "53b7db79abde8c237313b234ef23878689be8db08483531e9e5926889713f33b",
          "injected": false,
          "ok": true,
          "error": null
        },
        {
          "kind": "context",
          "sink": "",
          "injected": false,
          "ok": true,
          "error": null
        },
        {
          "kind": "context",
          "sink": "",
          "injected": false,
          "ok": true,
          "error": null
        },
        {
          "kind": "context",
          "sink": "53b7db79abde8c237313b234ef23878689be8db08483531e9e5926889713f33b",
          "injected": false,
          "ok": true,
          "error": null
        }
      ],
      "playCalls": 20,
      "errors": []
    }
  },
  "failureSinkCalls": [
    {
      "kind": "context",
      "sink": "53b7db79abde8c237313b234ef23878689be8db08483531e9e5926889713f33b",
      "injected": false,
      "ok": true,
      "error": null
    },
    {
      "kind": "context",
      "sink": "",
      "injected": false,
      "ok": true,
      "error": null
    },
    {
      "kind": "context",
      "sink": "53b7db79abde8c237313b234ef23878689be8db08483531e9e5926889713f33b",
      "injected": true,
      "ok": false,
      "error": "NotFoundError"
    },
    {
      "kind": "context",
      "sink": "",
      "injected": false,
      "ok": true,
      "error": null
    }
  ]
}
```

</details>

## diagnostics

**远端音频诊断：NotAllowedError 自动播放拦截、track ended（真实 track.stop）、track mute、输出 context suspended 分类与 UI 展示；常驻 muted 锚点不误报 element-muted** · 状态：✅ PASS · 耗时 12.3s

- 分类标签：真实 Chrome 中执行（真实 app.js 诊断分类/设置面板 UI、真实 MediaStreamTrack.stop()、真实 outputCtx.suspend()、真实 track mute/unmute 事件监听、真实 Analyser RMS）；合成音频（oscillator→MediaStreamDestination 远端音轨）；故障注入：play() 拒绝 NotAllowedError、track mute/unmute 合成事件、阻塞 outputCtx.resume 以观察 output-suspended
- 备注：play NotAllowedError、track mute/unmute 为注入/合成事件；track.stop() 与 outputCtx.suspend() 是真实浏览器 API；output-suspended 的纯分类通过临时阻塞 outputCtx.resume 并抑制 armAudioUnlock 观察，随后恢复并验证自愈。
- 备注：元素 muted：常驻 muted 锚点是新架构的设计状态，浏览器运行路径不会触发 element-muted；本组在真实 Chrome 中调用应用纯分类函数验证该分支存在，并验证正常锚点不被误报。
- 备注：v18 导出：本组真实点击导出按钮、经 Chrome 下载落盘并解析 schema 3 JSON；无 SFU 应答，因此真实入站 RTP 指标（packetsLost/jitter/jitterBufferDelay/concealedSamples/audioLevel/bytesReceived）由 scripts/e2e/five-client-sfu.mjs 在本地真实 SFU 上覆盖。导出文件已脱敏：不含昵称、peer/设备标识、IP、本地路径、token、房间码、密码、私钥或原始音频；仅发项目团队。
- 备注：未验证：真实自动播放策略（本验收 Chrome 启用 --autoplay-policy=no-user-gesture-required，NotAllowedError 由故障注入产生）、真实设备中断/蓝牙断开导致的 outputCtx interrupted。

| 断言 | 结果 | 实测 | 期望/范围 |
|---|---|---|---|
| ✅ 诊断测试路由探针就绪 | pass | `true` |  · {"ok":true,"gainValue":1,"sampleRate":48000,"sourceKind":"stream"} |
| ✅ 正常状态：route reason=ok、reasons=[ok]、summary=ok，即使锚点设计上恒 muted | pass | `true` |  · {"reason":"ok","reasons":["ok"],"anchorMuted":true,"elementMuted":true} |
| ✅ 常驻 muted 锚点不被误报：anchorMuted=true / elementMuted(原始元素)=true，但 routeMuted=false、无 element-muted 原因 | pass | `true` |  |
| ✅ 正常状态真实 RMS > 0.02（诊断 ok 有信号支撑） | pass | `0.0212` | [0.02, +∞] · rms=0.0212204509525126 |
| ✅ 纯分类函数：elementMuted=true → reason=element-muted（分支存在，浏览器锚点路径按设计排除） | pass | `element-muted` | `element-muted` |
| ✅ 纯分类：element-muted 结论文案 | pass |  | `音频元素处于静音状态` |
| ✅ UI：正常总体结论显示“远端音频正常播放 [ok]” | pass |  | `远端音频正常播放 [ok]` |
| ✅ UI：正常状态不出现 element-muted / autoplay-blocked / track-muted | pass | `true` |  |
| ✅ 正常状态无需解锁，#unlock 隐藏 | pass | `true` |  |
| ✅ track mute（合成 mute 事件）：trackMuted=true、trackEvents.mute>=1、reason=track-muted、reasons=[track-muted]、结论=远端轨道暂时静默（track muted） | pass | `true` |  · {"trackMuted":true,"events":{"mute":1,"unmute":0,"ended":0,"last":"mute","lastAt":1798799453783},"reason":"track-muted","reasons":["track-muted"]} |
| ✅ track mute 时总体结论=track-muted | pass | `track-muted` | `track-muted` |
| ✅ track mute 只影响诊断，不暂停锚点/不丢信号：paused=false、RMS>0.02 | pass | `true` |  · {"paused":false,"rms":0.021210856416438526} |
| ✅ UI 展示 track-muted 结论文案 | pass |  | `track-muted` |
| ✅ UI 展示“远端轨道暂时静默（track muted）” | pass |  | `远端轨道暂时静默` |
| ✅ track unmute 后：trackMuted=false、trackEvents.unmute>=1、reason=ok、summary=ok | pass | `true` |  · {"trackMuted":false,"events":{"mute":1,"unmute":1,"ended":0,"last":"unmute","lastAt":1798799454748},"reason":"ok"} |
| ✅ unmute 后 UI 恢复“远端音频正常播放 [ok]” | pass |  | `远端音频正常播放 [ok]` |
| ✅ 停止前 2 条路由播放中；真实 track.stop() 后 readyState=ended | pass | `true` |  · {"before":{"activeRoutes":2,"activeElements":2,"trackReadyState":"live"},"stopReadyState":"ended"} |
| ✅ track ended 被检测/释放（≤5s 轮询或 ended 事件）：路由数 2→1、锚点 2→1、p.tracks 清空、路由/锚点已移除 | pass | `true` |  · {"activeRoutes":1,"domAudios":1,"summary":"ok","remainingReason":"ok","remainingPeer":"qa-diag","trackCleared":true,"routeRemoved":true,"anchorRemoved":true,"recentCount":1,"recentEndReasons":["track-ended"]} |
| ✅ recentRoutes 保留 track-ended 快照：endReason=track-ended、reason=track-ended、reasons 含 track-ended、结论=远端音频轨道已结束、trackReadyState=ended | pass | `true` |  · {"peerId":"qa-end","kind":"mic","endReason":"track-ended","reason":"track-ended","reasons":["track-ended"],"conclusion":"远端音频轨道已结束","releasedAt":1798799455706,"trackReadyState":"ended"} |
| ✅ 移除结束轨道后剩余主路由仍 ok、总体结论 ok | pass | `true` |  · {"remaining":"ok","summary":"ok"} |
| ✅ UI 展示“最近释放的路由”与 track-ended | pass |  | `最近释放的路由` |
| ✅ UI 展示“结束原因=track-ended” | pass |  | `结束原因=track-ended` |
| ✅ UI 展示“远端音频轨道已结束” | pass |  | `远端音频轨道已结束` |
| ✅ 故障注入生效：play 调用记录出现 injected=true → NotAllowedError | pass | `true` |  · [{"injected":false,"result":"ok"},{"injected":false,"result":"ok"},{"injected":true,"result":"NotAllowedError"}] |
| ✅ 自动播放被拦截：unlockRequired=true、unlockArmed=true、#unlock 可见（hidden=false）、总体结论=autoplay-blocked | pass | `true` |  · {"required":true,"armed":true,"visible":true,"hidden":false,"summary":"autoplay-blocked"} |
| ✅ 路由分类：reason=autoplay-blocked、reasons 含 autoplay-blocked、playBlocked=true、playError.name=NotAllowedError、结论=自动播放被浏览器拦截，请点击“开启声音” | pass | `true` |  · {"reason":"autoplay-blocked","reasons":["autoplay-blocked"],"playError":{"name":"NotAllowedError","message":"QA injected play failure","at":1798799456732}} |
| ✅ 自动播放拦截提示 toast 可见并含“浏览器限制了自动播放”“开启声音” | pass | `true` |  · {"text":"浏览器限制了自动播放，请点击“开启声音”。","visible":true} |
| ✅ 拦截时锚点本身仍 playing（仅 play 调用被注入拒绝），RMS>0.02 | pass | `true` |  · {"paused":false,"rms":0.02120310012448259} |
| ✅ UI 展示 autoplay-blocked 与“自动播放被拦截，请点击“开启声音”” | pass |  | `autoplay-blocked` |
| ✅ UI 展示自动播放拦截中文结论 | pass |  | `自动播放被浏览器拦截，请点击` |
| ✅ UI 展示解锁状态“需要“开启声音”” | pass |  | `需要“开启声音”` |
| ✅ 点击 #unlock 后恢复：unlockRequired=false、#unlock 隐藏、playBlocked=false、playError=null、reason=ok、summary=ok、RMS>0.02 | pass | `true` |  · {"unlock":false,"hidden":true,"route":"ok","summary":"ok","rms":0.021212497097195426} |
| ✅ 解锁后 UI 恢复“远端音频正常播放 [ok]” | pass |  | `远端音频正常播放 [ok]` |
| ✅ 解锁后 UI 不再显示“需要“开启声音”” | pass |  | `without "解锁: 需要“开启声音”"` |
| ✅ 真实 outputCtx.suspend() 成功，期间 state=suspended | pass | `suspended` | `suspended` |
| ✅ 挂起分类：reason=output-suspended、reasons=[output-suspended]、结论=输出音频上下文挂起，等待恢复或解锁、总体结论=output-suspended | pass | `true` |  · {"reason":"output-suspended","reasons":["output-suspended"],"summary":"output-suspended"} |
| ✅ 挂起期间未误报 autoplay-blocked（armAudioUnlock 被测试抑制，unlockRequired=false） | pass | `true` |  · {"armCalls":0,"unlockRequired":false} |
| ✅ UI 读取时（>220ms 解锁检查后）仍保持 output-suspended、unlockRequired=false（证明分类与解锁判定分离） | pass | `true` |  · {"state":"suspended","reason":"output-suspended","reasons":["output-suspended"],"summary":"output-suspended","armCalls":1,"unlockRequired":false,"unlockVisible":false} |
| ✅ UI 展示 output-suspended 结论文案 | pass |  | `output-suspended` |
| ✅ UI 展示“输出音频上下文挂起，等待恢复或解锁” | pass |  | `输出音频上下文挂起` |
| ✅ UI 展示输出上下文状态 suspended | pass |  | `输出上下文: suspended` |
| ✅ 恢复（还原 resume + recoverOutputAudio）：context=running、reason=ok、summary=ok、RMS>0.02、unlockRequired=false | pass | `true` |  · {"state":"running","diagState":"running","summary":"ok","reason":"ok","reasons":["ok"],"rms":0.02121783075249568,"unlockRequired":false,"unlockVisible":false} |
| ✅ 真实 suspend 自愈：~850ms 内自动恢复 running、reason=ok、summary=ok、RMS>0.02、无需解锁 | pass | `true` |  · {"before":"running","after":"running","diagState":"running","reason":"ok","summary":"ok","stateEvents":["running","suspended","running","suspended","running"],"rms":0.02122191429390172,"unlockRequired":false,"unlockVisible":false,"hidden":true} |
| ✅ stateEvents 记录 suspended → running 自愈轨迹 | pass | `true` |  · ["running","suspended","running","suspended","running"] |
| ✅ 诊断全流程无未捕获页面错误 | pass | `0` | `0` |
| ✅ v18 pause→resume 配对：真实 anchor.pause() 后自动恢复，恰好一次 pause/resume（首播不计 resume），当前 paused 元素回到 0 | pass | `true` |  · {"before":{"paused":false,"currentTime":9.358234},"after":{"paused":false,"currentTime":10.508038},"delta":{"pause":1,"resume":1},"beforeT":{"pause":0,"resume":0,"firstPauseAt":null,"firstResumeAt":null,"lastAbnormalAt":1798799456732,"lastAbnormalReason":"play-failed","currentlyPaused":0,"activeRoutePauseCount":0,"activeRouteResumeCount":0,"windowDelta":{"pause":0,"resume":0}},"afterT":{"pause":1,"resume":1,"firstPauseAt":1798799461692,"firstResumeAt":1798799461950,"lastAbnormalAt":1798799461692,"lastAbnormalReason":"pause","currentlyPaused":0,"activeRoutePauseCount":1,"activeRouteResumeCount":1,"windowDelta":{"pause":1,"resume":1}}} |
| ✅ v18 首次暂停/首次恢复/最后异常时间已记录（epoch ms；lastAbnormal 为历史值），两次导出带 sampling 窗口，route 计数对账且暂停期间窗口增量为 0 | pass | `true` |  · {"transitions":{"pause":1,"resume":1,"firstPauseAt":1798799461692,"firstResumeAt":1798799461950,"lastAbnormalAt":1798799461692,"lastAbnormalReason":"pause","currentlyPaused":0,"activeRoutePauseCount":1,"activeRouteResumeCount":1,"windowDelta":{"pause":1,"resume":1}},"firstSample":{"sequence":13,"firstSample":false,"previousCapturedAt":1798799459101,"capturedAt":1798799461690,"windowMs":2589},"secondSample":{"sequence":14,"firstSample":false,"previousCapturedAt":1798799461690,"capturedAt":1798799463096,"windowMs":1406},"routeCounters":{"created":2,"replaced":0,"released":1,"active":1,"windowDelta":{"created":0,"replaced":0,"released":0,"active":0}}} |
| ✅ v18 诊断导出：真实浏览器中点击 #audioDiagExport 后生成并下载 JSON 文件 | pass | `true` |  · {"downloadSetup":"Browser.setDownloadBehavior","downloadName":"soundisle-web-v18-schema3-diagnostics-20270101-183103.json","done":true,"hasDownloaded":true} |
| ✅ v18 bundle 元数据：schema=3、kind=soundisle-web-audio-diagnostics、版本与缓存一致 | pass | `true` |  · {"schema":3,"kind":"soundisle-web-audio-diagnostics","version":"web-v18-schema3","cache":"20270101-schema3","downloadedKind":"soundisle-web-audio-diagnostics"} |
| ✅ v18 诊断带 AudioContext/route/audio 元素暂停统计：输入输出状态、routeCount 与 app.activeRoutes 一致、pause 计数可复算 | pass | `true` |  · {"output":"running","input":"running","runtimeRouteCount":1,"appRoutes":1,"elementEvents":{"pause":1,"playing":2,"ended":0,"error":0},"sumEvents":{"pause":1,"playing":2,"ended":0,"error":0}} |
| ✅ v18 诊断从现有 route AnalyserNode 只读测到本机路由信号（不新建 Source/不改音频图），并写入 runtime.routeSignals 与文本 | pass | `true` |  · {"routeSignals":[{"routeId":"成员1-mic","peerId":"成员1","peerName":"成员1","kind":"mic","speaking":true,"rms":0.02094,"peak":0.03125,"rmsDb":-33.58}],"hasLine":true} |
| ✅ v18 schema 3 范围与隐私脱敏：productionTouched=false、realListening=false、unverified/privacy 完整；无真实昵称、设备ID、IP、本地路径、peer 派生 track ID 或 ICE ufrag | pass | `true` |  · {"scope":{"productionTouched":false,"realListening":false,"unverified":["real-device-listening","rtp-audio-level","production-room"],"privacy":{"sanitized":true,"peerAliases":true,"deviceAliases":true,"ipRedacted":true,"pathsRedacted":true,"rawAudioStored":false,"credentialsRedacted":true}},"devices":["输入设备1","输入设备2","输入设备3","输出设备2","输出设备3","输出设备4"],"routes":["成员1-mic/成员1/track-1"],"rawTrackRows":[],"rawUfragCount":15,"rawCandidates":[{"address":"<redacted-ip>","ip":"<redacted-ip>"},{"address":"<redacted-ip>","ip":"<redacted-ip>"}]} |
| ✅ v18 RTP 采集返回入站/出站/远端报告/候选对/原始 stats 结构且无读取错误 | pass | `true` |  · {"error":null,"keys":["capturedAt","capturedAtIso","inbound","outbound","remoteInbound","candidatePairs","codecs","sdp","error","raw"],"rawUp":17,"rawDown":1} |
| ✅ v18 RTP 行包含约定指标键（若本环境无对应 RTP 流则记录为空数组，真实入站由真实 SFU E2E 覆盖） | pass | `true` |  · {"inbound":0,"outbound":0,"inboundKeys":[],"outboundKeys":[]} |
| ✅ v18 导出的 UI 文本含基础诊断 + RTP 关键摘要（AudioContext/route/pause；本无 SFU 环境无 RTP 行，指标标签由静态测试与真实 SFU E2E 覆盖） | pass | `true` |  · {"stamp":"已生成 soundisle-web-v18-schema3-diagnostics-20270101-183103.json · 于 18:31:03","hasRtp":true,"hasRtpRows":false,"inbound":0,"outbound":0,"tail":"复用现有 AnalyserNode；非 RTP audioLevel）：\n  [mic] 成员1 · RMS=0.01963 · RMS dB=-34.14 · peak=0.03125 · speaking=true\nSDP audioLevel 扩展: offered=true · negotiated=false\n入站音频（远端 → 本机）:\n  （无入站 RTP 数据：可能尚未收到媒体，或浏览器未提供）\n出站音频（本机 → 远端）:\n  （无出站 RTP 数据）\n\n未验证范围（本诊断不代表以下项目已验收）:\n  - 真实设备与人耳听感: 本诊断由网页运行时生成，不包含真实耳机/扬声器、真机蓝牙、声学回声或 AGC/降噪听感验收。\n  - RTP audioLevel: 若 SFU/SDP 未协商 ssrc-audio-level，Chrome 的 audioLevel 可能为 0；请对照 routeSignals 与本机输出 RMS，不能据此判定无声。\n  - 生产房间/真实网络: 本地自动化不得进入生产固定 club 房间；该字段仅表示诊断来源主机，不代表真实网络听感已验证。"} |
| ✅ v18 导出完成后按钮恢复、toast 含隐私提示，已下载 JSON 包含完整 bundle | pass | `true` |  · {"buttonText":"导出诊断","disabled":false,"toast":"声音诊断已生成（已脱敏：不含昵称/设备标识/IP/本地路径；仅发给项目团队）；如未自动下载，请复制文本框","downloadedTextLength":2829} |
| ✅ v18 导出流程无新增页面错误 | pass | `0` | `0` |

<details><summary>证据数据（JSON 摘要，完整见结果 JSON）</summary>

```json
{
  "normal": {
    "route": {
      "reason": "ok",
      "reasons": [
        "ok"
      ],
      "conclusion": "远端音频正常播放",
      "anchorMuted": true,
      "anchorPaused": false,
      "elementMuted": true,
      "muted": true,
      "routeMuted": false,
      "volume": 1,
      "targetGain": 1,
      "gainNodeValue": 1,
      "playError": null
    },
    "summary": {
      "reason": "ok",
      "reasons": [
        "ok"
      ],
      "counts": {
        "ok": 1
      },
      "conclusion": "远端音频正常播放",
      "text": "远端音频正常播放"
    },
    "rms": 0.0212204509525126,
    "classifyPureElementMuted": {
      "reasons": [
        "element-muted"
      ],
      "reason": "element-muted",
      "conclusion": "音频元素处于静音状态"
    },
    "classifyPureOk": {
      "reasons": [
        "ok"
      ],
      "reason": "ok",
      "conclusion": "远端音频正常播放"
    },
    "uiText": "SoundIsle 远端音频诊断 · 网页音频诊断版 v18-schema3 (web-v18-schema3)\n生成时间: 2027-01-01T10:30:53.093Z · 缓存版本: 20270101-schema3\n输出上下文: running · latencyHint=interactive · 采样率=48000 · 创建/关闭=1/0 · resume 尝试/失败=1/0\n输出设备: 选择=默认输出 · 最近应用=默认输出 · setSinkId=支持\n母带安全限幅: WaveShaper · 透明≤0.7 · 渐近上限=0.98 · 端点=0.9212 · oversample=2x\nsink 事件: ✓context-create(默认)\n路由: 活跃 1 · 解码锚点 1 · MediaStreamSource 创建/释放 1/0 · MediaElementSource=0 · 活跃 Gain 1\n解锁: 无需 · autoplayBlocked=false · 用户静音(deaf)=否 · devicechange=0 次\n总体结论: 远端音频正常播放 [ok]\n\n[mic] 成员1 · 结论: 远端音频正常播放 [ok]\n  音量 level=100% → targetGain=1 · GainNode=1 · routeMuted=false · 锚点 anchorMuted=true anchorPaused=false volume=1 readyState=4\n  track: readyState=live · muted=false · ended=false · mute/unmute/ended 事件=0/0/0\n  mute 原因=无（deaf=false share=false member=false；锚点恒 muted，不作为静音依据）· 锚点事件 pause/playing/ended/error=0/1/0/0 · 暂停/恢复配对=0/0 · 首次暂停=— · 首次恢复=— · 最后异常=—\n  output=running · autoplayBlocked=false · sink=默认 · sink错误=无 · play 失败=无（失败/成功 0/2）\n  chain: MediaStreamAudioSourceNode source=true MediaElementSource=false gain=true anchor=true fallback=false · channels: track=2 source=2 gain=2 bus=2 limiter=2\n  reasons: ok\n\n共享声音: sound maxBitrate=96000bps · mic maxBitrate=32000bps · limit(sound) 调用=0 次\n立体声协商: local stereo=false · remote stereo=false · 远端 fmtp=— · track 声道=未知\n立体声限制: 当前 SDP 未协商 Opus stereo=1（服务端/浏览器应答未启用立体声）；浏览器 setCodecPreferences 尝试 stereo=1 被拒绝（InvalidModificationError: Failed to execute 'setCodecPreferences' on 'RTCRtpTransceiver': Invalid codec preferences: Missing codec from codec capabilities.）。网页端保留立体声信号路径，不改 SFU/协议；需服务端在 SDP 中支持 stereo=1 才能让 Chrome 发送真正立体声 Opus。\n输入默认值: 100% · 高通: 降噪开 65Hz / 关 20Hz\n\n===== WebRTC 音频 RTP 统计（2027-01-01T10:30:53.093Z）=====\n诊断范围: schema=3 · productionTouched=false · realListening=false · 已脱敏=true · 采样序号=2（窗口 37ms）\n关键摘要: AudioContext 输出=running · 输入=running · route 数量=1 · audio 元素事件 pause/playing/ended/error=0/1/0/0\n元素暂停/恢复配对: pause=0 · resume=0 · 当前暂停=0 · 首次暂停=— · 首次恢复=— · 最后异常=—\nroute 计数: 创建=1 · 替换=0 · 释放=0 · 活跃=1 · Δ窗口 创建/替换/释放=0/0/0\n本机路由实测信号（复用现有 AnalyserNode；非 RTP audioLevel）：\n  [mic] 成员1 · RMS=0.02128 · RMS dB=-33.44 · peak=0.03125 · speaking=true\nSDP audioLevel 扩展: offered=true · negotiated=false\n入站音频（远端 → 本机）:\n  （无入站 RTP 数据：可能尚未收到媒体，或浏览器未提供）\n出站音频（本机 → 远端）:\n  （无出站 RTP 数据）\n\n未验证范围（本诊断不代表以下项目已验收）:\n  - 真实设备与人耳听感: 本诊断由网页运行时生成，不包含真实耳机/扬声器、真机蓝牙、声学回声或 AGC/降噪听感验收。\n  - RTP audioLevel: 若 SFU/SDP 未协商 ssrc-audio-level，Chrome 的 audioLevel 可能为 0；请对照 routeSignals 与本机输出 RMS，不能据此判定无声。\n  - 生产房间/真实网络: 本地自动化不得进入生产固定 club 房间；该字段仅表示诊断来源主机，不代表真实网络听感已验证。",
    "unlock": {
      "required": false,
      "visible": false,
      "hidden": true
    }
  },
  "trackMute": {
    "before": {
      "reason": "ok",
      "reasons": [
        "ok"
      ],
      "conclusion": "远端音频正常播放",
      "trackMuted": false,
      "trackEvents": {
        "mute": 0,
        "unmute": 0,
        "ended": 0,
        "last": "",
        "lastAt": 0
      },
      "summary": "ok",
      "anchorPaused": false,
      "anchorMuted": true,
      "currentTime": 1.450995
    },
    "muted": {
      "reason": "track-muted",
      "reasons": [
        "track-muted"
      ],
      "conclusion": "远端轨道暂时静默（track muted）",
      "trackMuted": true,
      "trackEvents": {
        "mute": 1,
        "unmute": 0,
        "ended": 0,
        "last": "mute",
        "lastAt": 1798799453783
      },
      "summary": "track-muted",
      "anchorPaused": false,
      "anchorMuted": true,
      "currentTime": 1.698231
    },
    "unmuted": {
      "reason": "ok",
      "reasons": [
        "ok"
      ],
      "conclusion": "远端音频正常播放",
      "trackMuted": false,
      "trackEvents": {
        "mute": 1,
        "unmute": 1,
        "ended": 0,
        "last": "unmute",
        "lastAt": 1798799454748
      },
      "summary": "ok",
      "anchorPaused": false,
      "anchorMuted": true,
      "currentTime": 2.671145
    },
    "rmsMuted": 0.021210856416438526
  },
  "trackEnded": {
    "before": {
      "activeRoutes": 2,
      "activeElements": 2,
      "trackReadyState": "live"
    },
    "stopReadyState": "ended",
    "released": true,
    "after": {
      "activeRoutes": 1,
      "domAudios": 1,
      "summary": "ok",
      "remainingReason": "ok",
      "remainingPeer": "qa-diag",
      "trackCleared": true,
      "routeRemoved": true,
      "anchorRemoved": true,
      "recentCount": 1,
      "recentEndReasons": [
        "track-ended"
      ]
    },
    "latest": {
      "peerId": "qa-end",
      "kind": "mic",
      "endReason": "track-ended",
      "reason": "track-ended",
      "reasons": [
        "track-ended"
      ],
      "conclusion": "远端音频轨道已结束",
      "releasedAt": 1798799455706,
      "trackReadyState": "ended"
    },
    "uiText": "SoundIsle 远端音频诊断 · 网页音频诊断版 v18-schema3 (web-v18-schema3)\n生成时间: 2027-01-01T10:30:56.092Z · 缓存版本: 20270101-schema3\n输出上下文: running · latencyHint=interactive · 采样率=48000 · 创建/关闭=1/0 · resume 尝试/失败=1/0\n输出设备: 选择=默认输出 · 最近应用=默认输出 · setSinkId=支持\n母带安全限幅: WaveShaper · 透明≤0.7 · 渐近上限=0.98 · 端点=0.9212 · oversample=2x\nsink 事件: ✓context-create(默认)\n路由: 活跃 1 · 解码锚点 1 · MediaStreamSource 创建/释放 2/1 · MediaElementSource=0 · 活跃 Gain 1\n解锁: 无需 · autoplayBlocked=false · 用户静音(deaf)=否 · devicechange=0 次\n总体结论: 远端音频正常播放 [ok]\n\n[mic] 成员1 · 结论: 远端音频正常播放 [ok]\n  音量 level=100% → targetGain=1 · GainNode=1 · routeMuted=false · 锚点 anchorMuted=true anchorPaused=false volume=1 readyState=4\n  track: readyState=live · muted=false · ended=false · mute/unmute/ended 事件=1/1/0（最近 unmute）\n  mute 原因=无（deaf=false share=false member=false；锚点恒 muted，不作为静音依据）· 锚点事件 pause/playing/ended/error=0/1/0/0 · 暂停/恢复配对=0/0 · 首次暂停=— · 首次恢复=— · 最后异常=—\n  output=running · autoplayBlocked=false · sink=默认 · sink错误=无 · play 失败=无（失败/成功 0/2）\n  chain: MediaStreamAudioSourceNode source=true MediaElementSource=false gain=true anchor=true fallback=false · channels: track=2 source=2 gain=2 bus=2 limiter=2\n  reasons: ok\n\n最近释放的路由（最多 12 条）:\n  [mic] 成员2 · 结束原因=track-ended · 结论=track-ended（远端音频轨道已结束） · track=ended · 释放于 18:30:55\n\n共享声音: sound maxBitrate=96000bps · mic maxBitrate=32000bps · limit(sound) 调用=0 次\n立体声协商: local stereo=false · remote stereo=false · 远端 fmtp=— · track 声道=未知\n立体声限制: 当前 SDP 未协商 Opus stereo=1（服务端/浏览器应答未启用立体声）；浏览器 setCodecPreferences 尝试 stereo=1 被拒绝（InvalidModificationError: Failed to execute 'setCodecPreferences' on 'RTCRtpTransceiver': Invalid codec preferences: Missing codec from codec capabilities.）。网页端保留立体声信号路径，不改 SFU/协议；需服务端在 SDP 中支持 stereo=1 才能让 Chrome 发送真正立体声 Opus。\n输入默认值: 100% · 高通: 降噪开 65Hz / 关 20Hz\n\n===== WebRTC 音频 RTP 统计（2027-01-01T10:30:56.092Z）=====\n诊断范围: schema=3 · productionTouched=false · realListening=false · 已脱敏=true · 采样序号=7（窗口 111ms）\n关键摘要: AudioContext 输出=running · 输入=running · route 数量=1 · audio 元素事件 pause/playing/ended/error=0/1/0/0\n元素暂停/恢复配对: pause=0 · resume=0 · 当前暂停=0 · 首次暂停=— · 首次恢复=— · 最后异常=—\nroute 计数: 创建=2 · 替换=0 · 释放=1 · 活跃=1 · Δ窗口 创建/替换/释放=0/0/0\n本机路由实测信号（复用现有 AnalyserNode；非 RTP audioLevel）：\n  [mic] 成员1 · RMS=0.02128 · RMS dB=-33.44 · peak=0.03125 · speaking=true\nSDP audioLevel 扩展: offered=true · negotiated=false\n入站音频（远端 → 本机）:\n  （无入站 RTP 数据：可能尚未收到媒体，或浏览器未提供）\n出站音频（本机 → 远端）:\n  （无出站 RTP 数据）\n\n未验证范围（本诊断不代表以下项目已验收）:\n  - 真实设备与人耳听感: 本诊断由网页运行时生成，不包含真实耳机/扬声器、真机蓝牙、声学回声或 AGC/降噪听感验收。\n  - RTP audioLevel: 若 SFU/SDP 未协商 ssrc-audio-level，Chrome 的 audioLevel 可能为 0；请对照 routeSignals 与本机输出 RMS，不能据此判定无声。\n  - 生产房间/真实网络: 本地自动化不得进入生产固定 club 房间；该字段仅表示诊断来源主机，不代表真实网络听感已验证。"
  },
  "autoplay": {
    "injected": {
      "ok": true,
      "name": "NotAllowedError",
      "count": 1
    },
    "blocked": {
      "unlockRequired": true,
      "unlockArmed": true,
      "unlockVisible": true,
      "unlockHidden": false,
      "summary": "autoplay-blocked",
      "route": {
        "reason": "autoplay-blocked",
        "reasons": [
          "autoplay-blocked"
        ],
        "conclusion": "自动播放被浏览器拦截，请点击“开启声音”",
        "playBlocked": true,
        "playError": {
          "name": "NotAllowedError",
          "message": "QA injected play failure",
          "at": 1798799456732
        },
        "playFailures": 1,
        "playSuccesses": 2,
        "anchorPaused": false,
        "anchorMuted": true,
        "autoplayBlocked": true
      },
      "rms": 0.02120310012448259,
      "anchors": [
        {
          "paused": false,
          "muted": true
        }
      ],
      "toast": {
        "text": "浏览器限制了自动播放，请点击“开启声音”。",
        "visible": true
      },
      "playCalls": [
        {
          "injected": false,
          "result": "ok"
        },
        {
          "injected": false,
          "result": "ok"
        },
        {
          "injected": false,
          "result": "ok"
        },
        {
          "injected": true,
          "result": "NotAllowedError"
        }
      ],
      "errors": []
    },
    "unlocked": {
      "unlockRequired": false,
      "unlockArmed": false,
      "unlockVisible": false,
      "unlockHidden": true,
      "summary": "ok",
      "route": {
        "reason": "ok",
        "reasons": [
          "ok"
        ],
        "conclusion": "远端音频正常播放",
        "playBlocked": false,
        "playError": null,
        "playFailures": 1,
        "playSuccesses": 3,
        "anchorPaused": false,
        "anchorMuted": true,
        "autoplayBlocked": false
      },
      "rms": 0.021212497097195426,
      "anchors": [
        {
          "paused": false,
          "muted": true
        }
      ],
      "toast": {
        "text": "浏览器限制了自动播放，请点击“开启声音”。",
        "visible": true
      },
      "playCalls": [
        {
          "injected": false,
          "result": "ok"
        },
        {
          "injected": false,
          "result": "ok"
        },
        {
          "injected": false,
          "result": "ok"
        },
        {
          "injected": true,
          "result": "NotAllowedError"
        },
        {
          "injected": false,
          "result": "ok"
        }
      ],
      "errors": []
    },
    "beforeReason": "ok",
    "uiBlocked": "SoundIsle 远端音频诊断 · 网页音频诊断版 v18-schema3 (web-v18-schema3)\n生成时间: 2027-01-01T10:30:57.424Z · 缓存版本: 20270101-schema3\n输出上下文: running · latencyHint=interactive · 采样率=48000 · 创建/关闭=1/0 · resume 尝试/失败=1/0\n输出设备: 选择=默认输出 · 最近应用=默认输出 · setSinkId=支持\n母带安全限幅: WaveShaper · 透明≤0.7 · 渐近上限=0.98 · 端点=0.9212 · oversample=2x\nsink 事件: ✓context-create(默认)\n路由: 活跃 1 · 解码锚点 1 · MediaStreamSource 创建/释放 2/1 · MediaElementSource=0 · 活跃 Gain 1\n解锁: 需要“开启声音” · autoplayBlocked=true · 用户静音(deaf)=否 · devicechange=0 次\n总体结论: 自动播放被浏览器拦截，请点击“开启声音” [autoplay-blocked]\n\n[mic] 成员1 · 结论: 自动播放被浏览器拦截，请点击“开启声音” [autoplay-blocked]\n  音量 level=100% → targetGain=1 · GainNode=1 · routeMuted=false · 锚点 anchorMuted=true anchorPaused=false volume=1 readyState=4\n  track: readyState=live · muted=false · ended=false · mute/unmute/ended 事件=1/1/0（最近 unmute）\n  mute 原因=无（deaf=false share=false member=false；锚点恒 muted，不作为静音依据）· 锚点事件 pause/playing/ended/error=0/1/0/0 · 暂停/恢复配对=0/0 · 首次暂停=— · 首次恢复=— · 最后异常=2027-01-01T10:30:56.732Z（play-failed）\n  output=running · autoplayBlocked=true · sink=默认 · sink错误=无 · play 失败=NotAllowedError: QA injected play failure（失败/成功 1/2）\n  chain: MediaStreamAudioSourceNode source=true MediaElementSource=false gain=true anchor=true fallback=false · channels: track=2 source=2 gain=2 bus=2 limiter=2\n  reasons: autoplay-blocked\n\n最近释放的路由（最多 12 条）:\n  [mic] 成员2 · 结束原因=track-ended · 结论=track-ended（远端音频轨道已结束） · track=ended · 释放于 18:30:55\n\n共享声音: sound maxBitrate=96000bps · mic maxBitrate=32000bps · limit(sound) 调用=0 次\n立体声协商: local stereo=false · remote stereo=false · 远端 fmtp=— · track 声道=未知\n立体声限制: 当前 SDP 未协商 Opus stereo=1（服务端/浏览器应答未启用立体声）；浏览器 setCodecPreferences 尝试 stereo=1 被拒绝（InvalidModificationError: Failed to execute 'setCodecPreferences' on 'RTCRtpTransceiver': Invalid codec preferences: Missing codec from codec capabilities.）。网页端保留立体声信号路径，不改 SFU/协议；需服务端在 SDP 中支持 stereo=1 才能让 Chrome 发送真正立体声 Opus。\n输入默认值: 100% · 高通: 降噪开 65Hz / 关 20Hz\n\n===== WebRTC 音频 RTP 统计（2027-01-01T10:30:57.424Z）=====\n诊断范围: schema=3 · productionTouched=false · realListening=false · 已脱敏=true · 采样序号=8（窗口 1332ms）\n关键摘要: AudioContext 输出=running · 输入=running · route 数量=1 · audio 元素事件 pause/playing/ended/error=0/1/0/0\n元素暂停/恢复配对: pause=0 · resume=0 · 当前暂停=0 · 首次暂停=— · 首次恢复=— · 最后异常=2027-01-01T10:30:56.732Z（play-failed）\nroute 计数: 创建=2 · 替换=0 · 释放=1 · 活跃=1 · Δ窗口 创建/替换/释放=0/0/0\n本机路由实测信号（复用现有 AnalyserNode；非 RTP audioLevel）：\n  [mic] 成员1 · RMS=0.02135 · RMS dB=-33.41 · peak=0.03125 · speaking=true\nSDP audioLevel 扩展: offered=true · negotiated=false\n入站音频（远端 → 本机）:\n  （无入站 RTP 数据：可能尚未收到媒体，或浏览器未提供）\n出站音频（本机 → 远端）:\n  （无出站 RTP 数据）\n\n未验证范围（本诊断不代表以下项目已验收）:\n  - 真实设备与人耳听感: 本诊断由网页运行时生成，不包含真实耳机/扬声器、真机蓝牙、声学回声或 AGC/降噪听感验收。\n  - RTP audioLevel: 若 SFU/SDP 未协商 ssrc-audio-level，Chrome 的 audioLevel 可能为 0；请对照 routeSignals 与本机输出 RMS，不能据此判定无声。\n  - 生产房间/真实网络: 本地自动化不得进入生产固定 club 房间；该字段仅表示诊断来源主机，不代表真实网络听感已验证。",
    "uiUnlocked": "SoundIsle 远端音频诊断 · 网页音频诊断版 v18-schema3 (web-v18-schema3)\n生成时间: 2027-01-01T10:30:58.592Z · 缓存版本: 20270101-schema3\n输出上下文: running · latencyHint=interactive · 采样率=48000 · 创建/关闭=1/0 · resume 尝试/失败=2/0\n输出设备: 选择=默认输出 · 最近应用=默认输出 · setSinkId=支持\n母带安全限幅: WaveShaper · 透明≤0.7 · 渐近上限=0.98 · 端点=0.9212 · oversample=2x\nsink 事件: ✓context-create(默认)\n路由: 活跃 1 · 解码锚点 1 · MediaStreamSource 创建/释放 2/1 · MediaElementSource=0 · 活跃 Gain 1\n解锁: 无需 · autoplayBlocked=false · 用户静音(deaf)=否 · devicechange=0 次\n总体结论: 远端音频正常播放 [ok]\n\n[mic] 成员1 · 结论: 远端音频正常播放 [ok]\n  音量 level=100% → targetGain=1 · GainNode=1 · routeMuted=false · 锚点 anchorMuted=true anchorPaused=false volume=1 readyState=4\n  track: readyState=live · muted=false · ended=false · mute/unmute/ended 事件=1/1/0（最近 unmute）\n  mute 原因=无（deaf=false share=false member=false；锚点恒 muted，不作为静音依据）· 锚点事件 pause/playing/ended/error=0/1/0/0 · 暂停/恢复配对=0/0 · 首次暂停=— · 首次恢复=— · 最后异常=2027-01-01T10:30:56.732Z（play-failed）\n  output=running · autoplayBlocked=false · sink=默认 · sink错误=无 · play 失败=无（失败/成功 1/3）\n  chain: MediaStreamAudioSourceNode source=true MediaElementSource=false gain=true anchor=true fallback=false · channels: track=2 source=2 gain=2 bus=2 limiter=2\n  reasons: ok\n\n最近释放的路由（最多 12 条）:\n  [mic] 成员2 · 结束原因=track-ended · 结论=track-ended（远端音频轨道已结束） · track=ended · 释放于 18:30:55\n\n共享声音: sound maxBitrate=96000bps · mic maxBitrate=32000bps · limit(sound) 调用=0 次\n立体声协商: local stereo=false · remote stereo=false · 远端 fmtp=— · track 声道=未知\n立体声限制: 当前 SDP 未协商 Opus stereo=1（服务端/浏览器应答未启用立体声）；浏览器 setCodecPreferences 尝试 stereo=1 被拒绝（InvalidModificationError: Failed to execute 'setCodecPreferences' on 'RTCRtpTransceiver': Invalid codec preferences: Missing codec from codec capabilities.）。网页端保留立体声信号路径，不改 SFU/协议；需服务端在 SDP 中支持 stereo=1 才能让 Chrome 发送真正立体声 Opus。\n输入默认值: 100% · 高通: 降噪开 65Hz / 关 20Hz\n\n===== WebRTC 音频 RTP 统计（2027-01-01T10:30:58.592Z）=====\n诊断范围: schema=3 · productionTouched=false · realListening=false · 已脱敏=true · 采样序号=9（窗口 1168ms）\n关键摘要: AudioContext 输出=running · 输入=running · route 数量=1 · audio 元素事件 pause/playing/ended/error=0/1/0/0\n元素暂停/恢复配对: pause=0 · resume=0 · 当前暂停=0 · 首次暂停=— · 首次恢复=— · 最后异常=2027-01-01T10:30:56.732Z（play-failed）\nroute 计数: 创建=2 · 替换=0 · 释放=1 · 活跃=1 · Δ窗口 创建/替换/释放=0/0/0\n本机路由实测信号（复用现有 AnalyserNode；非 RTP audioLevel）：\n  [mic] 成员1 · RMS=0.02151 · RMS dB=-33.35 · peak=0.03125 · speaking=true\nSDP audioLevel 扩展: offered=true · negotiated=false\n入站音频（远端 → 本机）:\n  （无入站 RTP 数据：可能尚未收到媒体，或浏览器未提供）\n出站音频（本机 → 远端）:\n  （无出站 RTP 数据）\n\n未验证范围（本诊断不代表以下项目已验收）:\n  - 真实设备与人耳听感: 本诊断由网页运行时生成，不包含真实耳机/扬声器、真机蓝牙、声学回声或 AGC/降噪听感验收。\n  - RTP audioLevel: 若 SFU/SDP 未协商 ssrc-audio-level，Chrome 的 audioLevel 可能为 0；请对照 routeSignals 与本机输出 RMS，不能据此判定无声。\n  - 生产房间/真实网络: 本地自动化不得进入生产固定 club 房间；该字段仅表示诊断来源主机，不代表真实网络听感已验证。"
  },
  "suspended": {
    "during": {
      "state": "suspended",
      "diagState": "suspended",
      "summary": "output-suspended",
      "route": {
        "reason": "output-suspended",
        "reasons": [
          "output-suspended"
        ],
        "conclusion": "输出音频上下文挂起，等待恢复或解锁",
        "contextState": "suspended"
      },
      "unlockRequired": false,
      "unlockVisible": false,
      "armCalls": 0
    },
    "duringUi": {
      "state": "suspended",
      "reason": "output-suspended",
      "reasons": [
        "output-suspended"
      ],
      "summary": "output-suspended",
      "armCalls": 1,
      "unlockRequired": false,
      "unlockVisible": false
    },
    "recovered": {
      "state": "running",
      "diagState": "running",
      "summary": "ok",
      "reason": "ok",
      "reasons": [
        "ok"
      ],
      "rms": 0.02121783075249568,
      "unlockRequired": false,
      "unlockVisible": false
    },
    "heal": {
      "before": "running",
      "after": "running",
      "diagState": "running",
      "reason": "ok",
      "summary": "ok",
      "stateEvents": [
        "running",
        "suspended",
        "running",
        "suspended",
        "running"
      ],
      "rms": 0.02122191429390172,
      "unlockRequired": false,
      "unlockVisible": false,
      "hidden": true
    },
    "suspendError": null
  },
  "v18Transitions": {
    "beforeAnchor": {
      "paused": false,
      "currentTime": 9.358234
    },
    "afterAnchor": {
      "paused": false,
      "currentTime": 10.508038
    },
    "firstSample": {
      "sequence": 13,
      "firstSample": false,
      "previousCapturedAt": 1798799459101,
      "capturedAt": 1798799461690,
      "windowMs": 2589
    },
    "secondSample": {
      "sequence": 14,
      "firstSample": false,
      "previousCapturedAt": 1798799461690,
      "capturedAt": 1798799463096,
      "windowMs": 1406
    },
    "beforeTransitions": {
      "pause": 0,
      "resume": 0,
      "firstPauseAt": null,
      "firstResumeAt": null,
      "lastAbnormalAt": 1798799456732,
      "lastAbnormalReason": "play-failed",
      "currentlyPaused": 0,
      "activeRoutePauseCount": 0,
      "activeRouteResumeCount": 0,
      "windowDelta": {
        "pause": 0,
        "resume": 0
      }
    },
    "transitions": {
      "pause": 1,
      "resume": 1,
      "firstPauseAt": 1798799461692,
      "firstResumeAt": 1798799461950,
      "lastAbnormalAt": 1798799461692,
      "lastAbnormalReason": "pause",
      "currentlyPaused": 0,
      "activeRoutePauseCount": 1,
      "activeRouteResumeCount": 1,
      "windowDelta": {
        "pause": 1,
        "resume": 1
      }
    },
    "routeCounters": {
      "created": 2,
      "replaced": 0,
      "released": 1,
      "active": 1,
      "windowDelta": {
        "created": 0,
        "replaced": 0,
        "released": 0,
        "active": 0
      }
    },
    "delta": {
      "pause": 1,
      "resume": 1
    },
    "routeCountDelta": {
      "created": 0,
      "replaced": 0,
      "released": 0,
      "active": 0
    }
  },
  "v18DiagnosticsExport": {
    "downloadSetup": "Browser.setDownloadBehavior",
    "downloadName": "soundisle-web-v18-schema3-diagnostics-20270101-183103.json",
    "downloadBytes": 23913,
    "direct": {
      "schema": 3,
      "kind": "soundisle-web-audio-diagnostics",
      "version": "web-v18-schema3",
      "cacheVersion": "20270101-schema3",
      "sampling": {
        "sequence": 16,
        "firstSample": false,
        "previousCapturedAt": 1798799463104,
        "capturedAt": 1798799463357,
        "windowMs": 253
      },
      "productionTouched": false,
      "realListening": false,
      "privacy": {
        "sanitized": true,
        "peerAliases": true,
        "deviceAliases": true,
        "ipRedacted": true,
        "pathsRedacted": true,
        "rawAudioStored": false,
        "credentialsRedacted": true
      },
      "unverified": [
        {
          "id": "real-device-listening",
          "area": "真实设备与人耳听感",
          "reason": "本诊断由网页运行时生成，不包含真实耳机/扬声器、真机蓝牙、声学回声或 AGC/降噪听感验收。"
        },
        {
          "id": "rtp-audio-level",
          "area": "RTP audioLevel",
          "reason": "若 SFU/SDP 未协商 ssrc-audio-level，Chrome 的 audioLevel 可能为 0；请对照 routeSignals 与本机输出 RMS，不能据此判定无声。"
        },
        {
          "id": "production-room",
          "area": "生产房间/真实网络",
          "reason": "本地自动化不得进入生产固定 club 房间；该字段仅表示诊断来源主机，不代表真实网络听感已验证。"
        }
      ],
      "app": {
        "activeRoutes": 1,
        "outputState": "running",
        "summary": "ok"
      },
      "runtime": {
        "routeCount": 1,
        "outputContextState": "running",
        "inputContextState": "running",
        "elementEventTotals": {
          "pause": 1,
          "playing": 2,
          "ended": 0,
          "error": 0
        },
        "elementPauseCount": 1,
        "deviceCount": 6,
        "elementCount": 1,
        "elementTransitions": {
          "pause": 1,
          "resume": 1,
          "firstPauseAt": 1798799461692,
          "firstResumeAt": 1798799461950,
          "lastAbnormalAt": 1798799461692,
          "lastAbnormalReason": "pause",
          "currentlyPaused": 0,
          "activeRoutePauseCount": 1,
          "activeRouteResumeCount": 1,
          "windowDelta": {
            "pause": 0,
            "resume": 0
          }
        },
        "routeCounters": {
          "created": 2,
          "replaced": 0,
          "released": 1,
          "active": 1,
          "windowDelta": {
            "created": 0,
            "replaced": 0,
            "released": 0,
            "active": 0
          }
        },
        "liveTracks": {
          "mic": false,
          "screen": false,
          "sound": false
        },
        "dormantSendTransceivers": {
          "mic": true,
          "screen": true,
          "sound": true
        },
        "deviceLabels": [
          "输入设备1",
          "输入设备2",
          "输入设备3",
          "输出设备2",
          "输出设备3",
          "输出设备4"
        ],
        "routeSignals": [
          {
            "routeId": "成员1-mic",
            "peerId": "成员1",
            "peerName": "成员1",
            "kind": "mic",
            "speaking": true,
            "rms": 0.02094,
            "peak": 0.03125,
            "rmsDb": -33.58
          }
        ]
      },
      "rtp": {
        "error": null,
        "inbound": 0,
        "outbound": 0,
        "remoteInbound": 0,
        "candidatePairs": 0,
        "rawUp": 17,
        "rawDown": 1,
        "sdp": {
          "audioLevelOffered": true,
          "audioLevelNegotiated": false
        },
        "inboundKeys": [],
        "outboundKeys": []
      }
    },
    "downloaded": {
      "schema": 3,
      "kind": "soundisle-web-audio-diagnostics",
      "version": "web-v18-schema3",
      "generatedAt": 1798799463359,
      "activeRoutes": 1,
      "rtpKeys": [
        "capturedAt",
        "capturedAtIso",
        "inbound",
        "outbound",
        "remoteInbound",
        "candidatePairs",
        "codecs",
        "sdp",
        "error",
        "raw"
      ],
      "textLength": 2829,
      "productionTouched": false,
      "realListening": false,
      "unverifiedCount": 3,
      "privacy": {
        "sanitized": true,
        "peerAliases": true,
        "deviceAliases": true,
        "ipRedacted": true,
        "pathsRedacted": true,
        "rawAudioStored": false,
        "credentialsRedacted": true
      },
      "elementTransitions": {
        "pause": 1,
        "resume": 1,
        "firstPauseAt": 1798799461692,
        "firstResumeAt": 1798799461950,
        "lastAbnormalAt": 1798799461692,
        "lastAbnormalReason": "pause",
        "currentlyPaused": 0,
        "activeRoutePauseCount": 1,
        "activeRouteResumeCount": 1,
        "windowDelta": {
          "pause": 0,
          "resume": 0
        }
      },
      "routeCounters": {
        "created": 2,
        "replaced": 0,
        "released": 1,
        "active": 1,
        "windowDelta": {
          "created": 0,
          "replaced": 0,
          "released": 0,
          "active": 0
        }
      },
      "routeAliases": [
        {
          "routeId": "成员1-mic",
          "peerId": "成员1",
          "trackId": "track-1"
        }
      ],
      "inboundTrackIds": [],
      "rawTrackIds": [],
      "rawUfrags": [
        "<redacted-ice-ufrag>",
        "<redacted-ice-ufrag>",
        "<redacted-ice-ufrag>",
        "<redacted-ice-ufrag>",
        "<redacted-ice-ufrag>",
        "<redacted-ice-ufrag>",
        "<redacted-ice-ufrag>",
        "<redacted-ice-ufrag>",
        "<redacted-ice-ufrag>",
        "<redacted-ice-ufrag>",
        "<redacted-ice-ufrag>",
        "<redacted-ice-ufrag>",
        "<redacted-ice-ufrag>",
        "<redacted-ice-ufrag>",
        "<redacted-ice-ufrag>"
      ]
    },
    "ui": {
      "done": true,
      "stamp": "已生成 soundisle-web-v18-schema3-diagnostics-20270101-183103.json · 于 18:31:03",
      "toast": "声音诊断已生成（已脱敏：不含昵称/设备标识/IP/本地路径；仅发给项目团队）；如未自动下载，请复制文本框",
      "buttonText": "导出诊断",
      "buttonDisabled": false,
      "beforeStamp": "更新于 18:31:03 · 已脱敏；复制/导出包含实时 RTP 统计",
      "textLength": 2829
    }
  }
}
```

</details>

## bitrate

**共享声音码率：真实 RTCRtpSender 上 sound=96000 / mic=32000；屏幕档位预算与多人限码率逻辑不变；立体声证据（能力/本端 SDP/声道路径）；共享启动调用 limit(sound)** · 状态：✅ PASS · 耗时 1.9s

- 分类标签：真实 Chrome 中执行（真实 RTCPeerConnection/RTCRtpSender.getParameters/setParameters、真实 SDP、真实音轨声道与 WebAudio 路径）；合成音频（2 声道 MediaStreamDestination 合成共享声音；canvas.captureStream + 合成音轨作为假屏幕共享源）；故障注入：假 getDisplayMedia（不采集真实屏幕/系统声音）；页面内 receive/attach + 清除 15s 媒体 watchdog（无 SFU、无远端应答 SDP）
- 备注：共享启动用假 getDisplayMedia（canvas.captureStream 视频轨 + 合成音频轨）驱动真实 toggle("screen") 代码路径，非真实屏幕/系统声音采集。
- 备注：远端 SFU 未参与：没有远端应答 SDP，因此 stereo.remoteNegotiated=false；实际线上声道/是否真正立体声未验证，未修改 SFU。
- 备注：“真实 RTCRtpSender”验证的是 Chrome 发送端 getParameters/setParameters 的值；服务端是否执行该码率/声道不在本机验收范围。

| 断言 | 结果 | 实测 | 期望/范围 |
|---|---|---|---|
| ✅ joined 后创建了真实 RTCRtpSender（mic/sound/screen 均为 RTCRtpSender） | pass | `true` |  · {"mic":true,"sound":true,"screen":true} |
| ✅ 真实 sender 初始参数可读（encodings 存在） | pass | `true` |  · {"mic":{"encodingCount":1,"maxBitrate":null,"maxFramerate":null,"scaleResolutionDownBy":null,"degradationPreference":null},"sound":{"encodingCount":1,"maxBitrate":null,"maxFramerate":null,"scaleResolutionDownBy":null,"degradationPreference":null},"screen":{"encodingCount":1,"maxBitrate":null,"maxFramerate":null,"scaleResolutionDownBy":1,"degradationPreference":null}} |
| ✅ limit("mic") 在真实 RTCRtpSender 上设置 maxBitrate=32000（先写入 96000 作为对照，被覆盖） | pass | `true` |  · {"raw":96000,"after":32000} |
| ✅ limit("sound") 在真实 RTCRtpSender 上设置 maxBitrate=96000（先写入 64000 作为对照，被覆盖） | pass | `true` |  · {"raw":64000,"after":96000} |
| ✅ limit("mic") 不增加 soundLimitCalls；limit("sound") 每次 +1 | pass | `true` |  · {"before":0,"beforeSound":0,"afterSound":1,"afterSecondSound":2} |
| ✅ audioDiagnostics().sharedAudio 报告 soundMaxBitrate=96000 / micMaxBitrate=32000 | pass | `96000/32000` | `96000/32000` |
| ✅ 屏幕档位 540：真实 sender maxBitrate=700000、maxFramerate=15、scaleResolutionDownBy=1、maintain-framerate | pass | `true` |  · {"q":"540","encodingCount":1,"maxBitrate":700000,"maxFramerate":15,"scaleResolutionDownBy":1,"degradationPreference":"maintain-framerate"} |
| ✅ 屏幕档位 720：真实 sender maxBitrate=1500000、maxFramerate=30、scaleResolutionDownBy=1、maintain-framerate | pass | `true` |  · {"q":"720","encodingCount":1,"maxBitrate":1500000,"maxFramerate":30,"scaleResolutionDownBy":1,"degradationPreference":"maintain-framerate"} |
| ✅ 屏幕档位 1080：真实 sender maxBitrate=3000000、maxFramerate=30、scaleResolutionDownBy=1、maintain-framerate | pass | `true` |  · {"q":"1080","encodingCount":1,"maxBitrate":3000000,"maxFramerate":30,"scaleResolutionDownBy":1,"degradationPreference":"maintain-framerate"} |
| ✅ 屏幕档位 fast：真实 sender maxBitrate=2800000、maxFramerate=60、scaleResolutionDownBy=1、maintain-framerate | pass | `true` |  · {"q":"fast","encodingCount":1,"maxBitrate":2800000,"maxFramerate":60,"scaleResolutionDownBy":1,"degradationPreference":"maintain-framerate"} |
| ✅ 屏幕档位 full：真实 sender maxBitrate=4500000、maxFramerate=60、scaleResolutionDownBy=1、maintain-framerate | pass | `true` |  · {"q":"full","encodingCount":1,"maxBitrate":4500000,"maxFramerate":60,"scaleResolutionDownBy":1,"degradationPreference":"maintain-framerate"} |
| ✅ 屏幕档位 quick：真实 sender maxBitrate=4000000、maxFramerate=90、scaleResolutionDownBy=1、maintain-framerate | pass | `true` |  · {"q":"quick","encodingCount":1,"maxBitrate":4000000,"maxFramerate":90,"scaleResolutionDownBy":1,"degradationPreference":"maintain-framerate"} |
| ✅ 屏幕档位 ultra：真实 sender maxBitrate=7000000、maxFramerate=90、scaleResolutionDownBy=1、maintain-framerate | pass | `true` |  · {"q":"ultra","encodingCount":1,"maxBitrate":7000000,"maxFramerate":90,"scaleResolutionDownBy":1,"degradationPreference":"maintain-framerate"} |
| ✅ 文字场景：degradationPreference=maintain-resolution，maxBitrate=4500000（full）、maxFramerate=60 | pass | `true` |  · {"encodingCount":1,"maxBitrate":4500000,"maxFramerate":60,"scaleResolutionDownBy":1,"degradationPreference":"maintain-resolution"} |
| ✅ 多人限码率：ultra 30 观看 → min(7M, 150M/30)=5,000,000（真实 sender） | pass | `true` |  · {"label":"ultra/30viewers","encodingCount":1,"maxBitrate":5000000,"maxFramerate":90,"scaleResolutionDownBy":1,"degradationPreference":"maintain-framerate"} |
| ✅ ultra 20 观看 → 不被预算限制（7,000,000） | pass | `true` |  · {"label":"ultra/20viewers","encodingCount":1,"maxBitrate":7000000,"maxFramerate":90,"scaleResolutionDownBy":1,"degradationPreference":"maintain-framerate"} |
| ✅ full 降分辨率到 720：min(4.5M,3.5M)=3,500,000，scaleResolutionDownBy=1.5（1080/720） | pass | `true` |  · {"label":"full/scaled720/1viewer","encodingCount":1,"maxBitrate":3500000,"maxFramerate":60,"scaleResolutionDownBy":1.5,"degradationPreference":"maintain-framerate"} |
| ✅ 1080 档降分辨率到 540：min(3M,2M)=2,000,000，scaleResolutionDownBy=2，文字场景 maintain-resolution | pass | `true` |  · {"label":"1080profile/scaled540/text","encodingCount":1,"maxBitrate":2000000,"maxFramerate":30,"scaleResolutionDownBy":2,"degradationPreference":"maintain-resolution"} |
| ✅ 档位恢复 fast 后 sender 回到 2,800,000 / 60fps / maintain-framerate | pass | `true` |  · {"encodingCount":1,"maxBitrate":2800000,"maxFramerate":60,"scaleResolutionDownBy":1,"degradationPreference":"maintain-framerate"} |
| ✅ 屏幕预算纯函数不变：SHARE_EGRESS_BUDGET=150,000,000；各档 b 值与一人观看受限最小相同 | pass | `true` |  · {"540":{"h":540,"f":15,"b":700000,"one":700000},"720":{"h":720,"f":30,"b":1500000,"one":1500000},"1080":{"h":1080,"f":30,"b":3000000,"one":3000000},"fast":{"h":720,"f":60,"b":2800000,"one":2800000},"full":{"h":1080,"f":60,"b":4500000,"one":4500000},"quick":{"h":720,"f":90,"b":4000000,"one":4000000},"ultra":{"h":1080,"f":90,"b":7000000,"one":7000000}} |
| ✅ 屏幕预算纯函数：scaled/fan-out 计算不变（full@720=3.5M, full@540=2M, ultra@720=3.5M, ultra@30=5M, full@30=4.5M, fast@30=2.8M, full@20=4.5M） | pass | `true` |  · {"budget":150000000,"profiles":{"540":{"h":540,"f":15,"b":700000,"one":700000},"720":{"h":720,"f":30,"b":1500000,"one":1500000},"1080":{"h":1080,"f":30,"b":3000000,"one":3000000},"fast":{"h":720,"f":60,"b":2800000,"one":2800000},"full":{"h":1080,"f":60,"b":4500000,"one":4500000},"quick":{"h":720,"f":90,"b":4000000,"one":4000000},"ultra":{"h":1080,"f":90,"b":7000000,"one":7000000}},"scaledFull720":3500000,"scaledFull540":2000000,"scaledUltra720":3500000,"ultra30":5000000,"full30":4500000,"fast30":2800000,"full20":4500000} |
| ✅ 屏幕码率操作无未捕获错误 | pass | `true` |  · {"errors":[]} |
| ✅ RTCRtpSender.getCapabilities("audio")：Opus 报告 channels=2（可取得的本端声道能力证据） | pass | `true` |  · {"mimeType":"audio/opus","channels":2,"clockRate":48000,"sdpFmtpLine":"minptime=10;useinbandfec=1"} |
| ✅ 2 声道合成共享音轨：route trackSettingsChannelCount=2、sharedAudio.stereo.trackChannels=2 | pass | `true` |  · {"track":2,"shared":2} |
| ✅ 远端 WebAudio 路径无单声道降混：source/gain/bus/limiter channelCount 均=2，source/gain channelCountMode=max | pass | `true` |  · {"trackSettingsChannelCount":2,"trackSettingsSampleRate":48000,"sourceChannelCount":2,"sourceChannelCountMode":"max","sourceChannelInterpretation":"speakers","gainChannelCount":2,"gainChannelCountMode":"max","busChannelCount":2,"limiterChannelCount":2,"limiterChannelCountMode":"clamped-max"} |
| ✅ sharedAudio.path 确认：sourceKind=MediaStreamAudioSourceNode、未引入 MediaStreamDestination/单声道节点、锚点 muted、元素 volume=1 | pass | `true` |  · {"sourceKind":"MediaStreamAudioSourceNode","mediaElementSourceUsed":false,"monoNodesIntroduced":false,"remoteUsesMediaStreamDestination":false,"anchorMuted":true,"elementVolume":1,"routeGainChannelCountMode":"max","busChannelCount":2,"limiterChannelCount":2} |
| ✅ 共享音轨发送端参数：maxBitrate=96000；sharedAudio 预算常量 96000/32000 | pass | `true` |  · {"sender":{"active":true,"adaptivePtime":false,"maxBitrate":96000,"networkPriority":"low","priority":"low"},"shared":[96000,32000]} |
| ✅ 本端 Opus SDP 证据可取得：offer 的 opus/48000/2 与 fmtp 已解析 | pass | `true` |  · {"channels":2,"fmtp":"minptime=10;useinbandfec=1","lines":["m=audio 51847 UDP/TLS/RTP/SAVPF 111 63 9 0 8 13 110 126","a=rtpmap:111 opus/48000/2","a=fmtp:111 minptime=10;useinbandfec=1","a=rtpmap:63 red/48000/2","a=fmtp:63 111/111","a=rtpmap:9 G722/8000","a=rtpmap:0 PCMU/8000","a=rtpmap:8 PCMA/8000","a=rtpmap:13 CN/8000","a=rtpmap:110 telephone-event/48000","a=rtpmap:126 telephone-event/8000","m=audio 51851 UDP/TLS/RTP/SAVPF 111 63 9 0 8 13 110 126","a=rtpmap:111 opus/48000/2","a=fmtp:111 minptime=10;useinbandfec=1","a=rtpmap:63 red/48000/2","a=fmtp:63 111/111","a=rtpmap:9 G722/8000","a=rtpmap:0 PCMU/8000","a=rtpmap:8 PCMA/8000","a=rtpmap:13 CN/8000","a=rtpmap:110 telephone-event/48000","a=rtpmap:126 telephone-event/8000"]} |
| ✅ 立体声协商证据：app 记录了本端能力/尝试与本端 SDP（attempt 与 local 均非空） | pass | `true` |  · {"attempt":{"at":1798799464426,"supported":true,"attempted":true,"applied":false,"error":"InvalidModificationError: Failed to execute 'setCodecPreferences' on 'RTCRtpTransceiver': Invalid codec preferences: Missing codec from codec capabilities.","requestedFmtp":"minptime=10;useinbandfec=1;stereo=1"},"local":{"payloadType":"111","channels":2,"fmtp":"minptime=10;useinbandfec=1","stereo":false,"spropStereo":false}} |
| ✅ 无 SFU 远端应答：remoteNegotiated=false、remoteFmtp 为空（不宣称服务端已协商立体声） | pass | `true` |  · {"remote":null,"negotiated":false} |
| ✅ limitation 明确说明未协商 Opus stereo=1 与需服务端支持（不修改 SFU/SDP） | pass | `true` |  · 当前 SDP 未协商 Opus stereo=1（服务端/浏览器应答未启用立体声）；浏览器 setCodecPreferences 尝试 stereo=1 被拒绝（InvalidModificationError: Failed to execute 'setCodecPreferences' on 'RTCRtpTransceiver': Invalid codec preferences: Missing codec from codec capabilities.）。网页端保留立体声信号路径，不改 SFU/协议；需服务端在 SDP 中支持 stereo=1 才能让 Chrome 发送真正立体声 Opus。 |
| ✅ getParameters() 不暴露声道字段（仅 encodings 等）；立体声只能由能力/SDP/声道路径佐证，实际线上声道未验证 | pass | `true` |  · ["codecs","headerExtensions","rtcp","encodings","transactionId"] |
| ✅ 立体声证据采集无未捕获错误 | pass | `0` | `0` |
| ✅ 假屏幕共享启动成功：tracks.screen/tracks.sound 就绪、profile=fast | pass | `true` |  · {"screen":true,"sound":true,"screenProfile":"fast","screenWaiting":true} |
| ✅ 共享启动后 app 调用 limit("sound")：soundLimitCalls 增加，senders.sound maxBitrate=96000 | pass | `true` |  · {"before":2,"after":3,"bitrate":96000} |
| ✅ 共享启动同时应用屏幕档位：senders.screen maxBitrate=2800000、maxFramerate=60（fast/720p60） | pass | `true` |  · {"maxBitrate":2800000,"maxFramerate":60,"scaleResolutionDownBy":1,"degradationPreference":"maintain-framerate"} |
| ✅ 假共享不产生远端音轨路由/锚点（只追加本机共享发送路径）：远端路由仍=1（qa-stereo），#audios audio 仍=1 | pass | `true` |  · {"remoteRoutes":1,"self":{"screen":true,"sound":true,"audios":1}} |
| ✅ 停止共享后清理：tracks.screen/tracks.sound 均停止 | pass | `true` |  · {"screen":false,"sound":false,"selfScreen":false,"selfSound":false} |
| ✅ 共享启动/停止路径无未捕获错误 | pass | `0` | `0` |

<details><summary>证据数据（JSON 摘要，完整见结果 JSON）</summary>

```json
{
  "senders": {
    "sendersPresent": {
      "mic": true,
      "sound": true,
      "screen": true
    },
    "initial": {
      "mic": {
        "encodingCount": 1,
        "maxBitrate": null,
        "maxFramerate": null,
        "scaleResolutionDownBy": null,
        "degradationPreference": null
      },
      "sound": {
        "encodingCount": 1,
        "maxBitrate": null,
        "maxFramerate": null,
        "scaleResolutionDownBy": null,
        "degradationPreference": null
      },
      "screen": {
        "encodingCount": 1,
        "maxBitrate": null,
        "maxFramerate": null,
        "scaleResolutionDownBy": 1,
        "degradationPreference": null
      }
    },
    "afterRaw": {
      "mic": {
        "encodingCount": 1,
        "maxBitrate": 96000,
        "maxFramerate": null,
        "scaleResolutionDownBy": null,
        "degradationPreference": null
      },
      "sound": {
        "encodingCount": 1,
        "maxBitrate": 64000,
        "maxFramerate": null,
        "scaleResolutionDownBy": null,
        "degradationPreference": null
      },
      "screen": {
        "encodingCount": 1,
        "maxBitrate": null,
        "maxFramerate": null,
        "scaleResolutionDownBy": 1,
        "degradationPreference": null
      }
    },
    "afterMicLimit": {
      "mic": {
        "encodingCount": 1,
        "maxBitrate": 32000,
        "maxFramerate": null,
        "scaleResolutionDownBy": null,
        "degradationPreference": null
      },
      "sound": {
        "encodingCount": 1,
        "maxBitrate": 64000,
        "maxFramerate": null,
        "scaleResolutionDownBy": null,
        "degradationPreference": null
      },
      "screen": {
        "encodingCount": 1,
        "maxBitrate": null,
        "maxFramerate": null,
        "scaleResolutionDownBy": 1,
        "degradationPreference": null
      }
    },
    "afterSoundLimit": {
      "mic": {
        "encodingCount": 1,
        "maxBitrate": 32000,
        "maxFramerate": null,
        "scaleResolutionDownBy": null,
        "degradationPreference": null
      },
      "sound": {
        "encodingCount": 1,
        "maxBitrate": 96000,
        "maxFramerate": null,
        "scaleResolutionDownBy": null,
        "degradationPreference": null
      },
      "screen": {
        "encodingCount": 1,
        "maxBitrate": null,
        "maxFramerate": null,
        "scaleResolutionDownBy": 1,
        "degradationPreference": null
      }
    },
    "soundLimitCalls": {
      "before": 0,
      "beforeSound": 0,
      "afterSound": 1,
      "afterSecondSound": 2
    },
    "screenMatrix": [
      {
        "q": "540",
        "encodingCount": 1,
        "maxBitrate": 700000,
        "maxFramerate": 15,
        "scaleResolutionDownBy": 1,
        "degradationPreference": "maintain-framerate"
      },
      {
        "q": "720",
        "encodingCount": 1,
        "maxBitrate": 1500000,
        "maxFramerate": 30,
        "scaleResolutionDownBy": 1,
        "degradationPreference": "maintain-framerate"
      },
      {
        "q": "1080",
        "encodingCount": 1,
        "maxBitrate": 3000000,
        "maxFramerate": 30,
        "scaleResolutionDownBy": 1,
        "degradationPreference": "maintain-framerate"
      },
      {
        "q": "fast",
        "encodingCount": 1,
        "maxBitrate": 2800000,
        "maxFramerate": 60,
        "scaleResolutionDownBy": 1,
        "degradationPreference": "maintain-framerate"
      },
      {
        "q": "full",
        "encodingCount": 1,
        "maxBitrate": 4500000,
        "maxFramerate": 60,
        "scaleResolutionDownBy": 1,
        "degradationPreference": "maintain-framerate"
      },
      {
        "q": "quick",
        "encodingCount": 1,
        "maxBitrate": 4000000,
        "maxFramerate": 90,
        "scaleResolutionDownBy": 1,
        "degradationPreference": "maintain-framerate"
      },
      {
        "q": "ultra",
        "encodingCount": 1,
        "maxBitrate": 7000000,
        "maxFramerate": 90,
        "scaleResolutionDownBy": 1,
        "degradationPreference": "maintain-framerate"
      }
    ],
    "textScene": {
      "encodingCount": 1,
      "maxBitrate": 4500000,
      "maxFramerate": 60,
      "scaleResolutionDownBy": 1,
      "degradationPreference": "maintain-resolution"
    },
    "senderCases": [
      {
        "label": "ultra/30viewers",
        "encodingCount": 1,
        "maxBitrate": 5000000,
        "maxFramerate": 90,
        "scaleResolutionDownBy": 1,
        "degradationPreference": "maintain-framerate"
      },
      {
        "label": "ultra/20viewers",
        "encodingCount": 1,
        "maxBitrate": 7000000,
        "maxFramerate": 90,
        "scaleResolutionDownBy": 1,
        "degradationPreference": "maintain-framerate"
      },
      {
        "label": "full/scaled720/1viewer",
        "encodingCount": 1,
        "maxBitrate": 3500000,
        "maxFramerate": 60,
        "scaleResolutionDownBy": 1.5,
        "degradationPreference": "maintain-framerate"
      },
      {
        "label": "1080profile/scaled540/text",
        "encodingCount": 1,
        "maxBitrate": 2000000,
        "maxFramerate": 30,
        "scaleResolutionDownBy": 2,
        "degradationPreference": "maintain-resolution"
      }
    ],
    "restored": {
      "encodingCount": 1,
      "maxBitrate": 2800000,
      "maxFramerate": 60,
      "scaleResolutionDownBy": 1,
      "degradationPreference": "maintain-framerate"
    },
    "pure": {
      "budget": 150000000,
      "profiles": {
        "540": {
          "h": 540,
          "f": 15,
          "b": 700000,
          "one": 700000
        },
        "720": {
          "h": 720,
          "f": 30,
          "b": 1500000,
          "one": 1500000
        },
        "1080": {
          "h": 1080,
          "f": 30,
          "b": 3000000,
          "one": 3000000
        },
        "fast": {
          "h": 720,
          "f": 60,
          "b": 2800000,
          "one": 2800000
        },
        "full": {
          "h": 1080,
          "f": 60,
          "b": 4500000,
          "one": 4500000
        },
        "quick": {
          "h": 720,
          "f": 90,
          "b": 4000000,
          "one": 4000000
        },
        "ultra": {
          "h": 1080,
          "f": 90,
          "b": 7000000,
          "one": 7000000
        }
      },
      "scaledFull720": 3500000,
      "scaledFull540": 2000000,
      "scaledUltra720": 3500000,
      "ultra30": 5000000,
      "full30": 4500000,
      "fast30": 2800000,
      "full20": 4500000
    }
  },
  "stereo": {
    "caps": [
      {
        "mimeType": "audio/opus",
        "channels": 2,
        "clockRate": 48000,
        "sdpFmtpLine": "minptime=10;useinbandfec=1"
      },
      {
        "mimeType": "audio/red",
        "channels": 2,
        "clockRate": 48000,
        "sdpFmtpLine": ""
      },
      {
        "mimeType": "audio/G722",
        "channels": 1,
        "clockRate": 8000,
        "sdpFmtpLine": ""
      },
      {
        "mimeType": "audio/PCMU",
        "channels": 1,
        "clockRate": 8000,
        "sdpFmtpLine": ""
      },
      {
        "mimeType": "audio/PCMA",
        "channels": 1,
        "clockRate": 8000,
        "sdpFmtpLine": ""
      },
      {
        "mimeType": "audio/CN",
        "channels": 1,
        "clockRate": 8000,
        "sdpFmtpLine": ""
      },
      {
        "mimeType": "audio/telephone-event",
        "channels": 1,
        "clockRate": 48000,
        "sdpFmtpLine": ""
      },
      {
        "mimeType": "audio/telephone-event",
        "channels": 1,
        "clockRate": 8000,
        "sdpFmtpLine": ""
      }
    ],
    "route": {
      "reason": "ok",
      "channels": {
        "trackSettingsChannelCount": 2,
        "trackSettingsSampleRate": 48000,
        "sourceChannelCount": 2,
        "sourceChannelCountMode": "max",
        "sourceChannelInterpretation": "speakers",
        "gainChannelCount": 2,
        "gainChannelCountMode": "max",
        "busChannelCount": 2,
        "limiterChannelCount": 2,
        "limiterChannelCountMode": "clamped-max"
      },
      "anchorMuted": true,
      "anchorPaused": false,
      "volume": 1,
      "targetGain": 0.5,
      "gainNodeValue": 0.5,
      "sourceKind": "MediaStreamAudioSourceNode"
    },
    "shared": {
      "soundMaxBitrate": 96000,
      "micMaxBitrate": 32000,
      "soundLimitCalls": 2,
      "path": {
        "sourceKind": "MediaStreamAudioSourceNode",
        "mediaElementSourceUsed": false,
        "monoNodesIntroduced": false,
        "remoteUsesMediaStreamDestination": false,
        "anchorMuted": true,
        "elementVolume": 1,
        "routeGainChannelCountMode": "max",
        "busChannelCount": 2,
        "limiterChannelCount": 2
      },
      "stereo": {
        "attempt": {
          "at": 1798799464426,
          "supported": true,
          "attempted": true,
          "applied": false,
          "error": "InvalidModificationError: Failed to execute 'setCodecPreferences' on 'RTCRtpTransceiver': Invalid codec preferences: Missing codec from codec capabilities.",
          "requestedFmtp": "minptime=10;useinbandfec=1;stereo=1"
        },
        "local": {
          "payloadType": "111",
          "channels": 2,
          "fmtp": "minptime=10;useinbandfec=1",
          "stereo": false,
          "spropStereo": false
        },
        "remote": null,
        "localOffered": false,
        "remoteNegotiated": false,
        "localFmtp": "minptime=10;useinbandfec=1",
        "remoteFmtp": "",
        "capabilities": [
          {
            "mimeType": "audio/opus",
            "clockRate": 48000,
            "channels": 2,
            "sdpFmtpLine": "minptime=10;useinbandfec=1"
          },
          {
            "mimeType": "audio/red",
            "clockRate": 48000,
            "channels": 2,
            "sdpFmtpLine": ""
          },
          {
            "mimeType": "audio/G722",
            "clockRate": 8000,
            "channels": 1,
            "sdpFmtpLine": ""
          },
          {
            "mimeType": "audio/PCMU",
            "clockRate": 8000,
            "channels": 1,
            "sdpFmtpLine": ""
          },
          {
            "mimeType": "audio/PCMA",
            "clockRate": 8000,
            "channels": 1,
            "sdpFmtpLine": ""
          },
          {
            "mimeType": "audio/CN",
            "clockRate": 8000,
            "channels": 1,
            "sdpFmtpLine": ""
          },
          {
            "mimeType": "audio/telephone-event",
            "clockRate": 48000,
            "channels": 1,
            "sdpFmtpLine": ""
          },
          {
            "mimeType": "audio/telephone-event",
            "clockRate": 8000,
            "channels": 1,
            "sdpFmtpLine": ""
          }
        ],
        "trackChannels": 2
      },
      "limitation": "当前 SDP 未协商 Opus stereo=1（服务端/浏览器应答未启用立体声）；浏览器 setCodecPreferences 尝试 stereo=1 被拒绝（InvalidModificationError: Failed to execute 'setCodecPreferences' on 'RTCRtpTransceiver': Invalid codec preferences: Missing codec from codec capabilities.）。网页端保留立体声信号路径，不改 SFU/协议；需服务端在 SDP 中支持 stereo=1 才能让 Chrome 发送真正立体声 Opus。"
    },
    "sdp": {
      "audioLines": [
        "m=audio 51847 UDP/TLS/RTP/SAVPF 111 63 9 0 8 13 110 126",
        "a=rtpmap:111 opus/48000/2",
        "a=fmtp:111 minptime=10;useinbandfec=1",
        "a=rtpmap:63 red/48000/2",
        "a=fmtp:63 111/111",
        "a=rtpmap:9 G722/8000",
        "a=rtpmap:0 PCMU/8000",
        "a=rtpmap:8 PCMA/8000",
        "a=rtpmap:13 CN/8000",
        "a=rtpmap:110 telephone-event/48000",
        "a=rtpmap:126 telephone-event/8000",
        "m=audio 51851 UDP/TLS/RTP/SAVPF 111 63 9 0 8 13 110 126",
        "a=rtpmap:111 opus/48000/2",
        "a=fmtp:111 minptime=10;useinbandfec=1",
        "a=rtpmap:63 red/48000/2",
        "a=fmtp:63 111/111",
        "a=rtpmap:9 G722/8000",
        "a=rtpmap:0 PCMU/8000",
        "a=rtpmap:8 PCMA/8000",
        "a=rtpmap:13 CN/8000",
        "a=rtpmap:110 telephone-event/48000",
        "a=rtpmap:126 telephone-event/8000"
      ],
      "channels": 2,
      "stereo": false,
      "fmtp": "minptime=10;useinbandfec=1"
    },
    "senderParams": {
      "encodings": [
        {
          "active": true,
          "adaptivePtime": false,
          "maxBitrate": 96000,
          "networkPriority": "low",
          "priority": "low"
        }
      ],
      "topLevelKeys": [
        "codecs",
        "headerExtensions",
        "rtcp",
        "encodings",
        "transactionId"
      ]
    }
  },
  "screenStart": {
    "before": {
      "soundLimitCalls": 2,
      "soundMaxBitrate": 96000,
      "screenMaxBitrate": 2800000
    },
    "after": {
      "soundLimitCalls": 3,
      "sound": {
        "maxBitrate": 96000,
        "maxFramerate": null,
        "scaleResolutionDownBy": null,
        "degradationPreference": null
      },
      "screen": {
        "maxBitrate": 2800000,
        "maxFramerate": 60,
        "scaleResolutionDownBy": 1,
        "degradationPreference": "maintain-framerate"
      },
      "tracks": {
        "screen": true,
        "sound": true,
        "screenProfile": "fast",
        "screenWaiting": true
      },
      "self": {
        "screen": true,
        "sound": true,
        "audios": 1
      },
      "remoteRoutes": 1,
      "routeKind": "sound",
      "screenButton": "停止共享",
      "toast": {
        "text": "",
        "visible": false
      },
      "ready": true
    },
    "afterStop": {
      "screen": false,
      "sound": false,
      "selfScreen": false,
      "selfSound": false
    },
    "capturePatched": true,
    "clickError": null,
    "errors": []
  }
}
```

</details>

## gate

**真实 AudioWorklet 说话门限：正常/轻声、低噪不误开、词尾释放、-65 直通、400% 限幅（OfflineAudioContext）** · 状态：✅ PASS · 耗时 2.3s

- 分类标签：真实 Chrome 中执行（AudioWorklet / OfflineAudioContext / 真实 site/gate.js）；合成信号（正弦语音、确定性白噪、渐变噪声、探针尾音）；无故障注入
- 备注：真实 AudioWorklet：在 OfflineAudioContext 中 addModule("/gate.js") 并创建 speech-gate 节点，输出音频由页面内分析（非 Node vm 模拟）。
- 备注：信号为页面内合成的确定性正弦/白噪；语音结束后的“探针尾音”(-56 dBFS) 用于观测门增益包络（gated/ref，参考运行 threshold=-65）。

| 断言 | 结果 | 实测 | 期望/范围 |
|---|---|---|---|
| ✅ OfflineAudioContext + AudioWorkletNode 可用，site/gate.js 成功加载（无异常） | pass | `true` |  |
| ✅ 正常语音前（-65 底噪）门关闭：输出 RMS≈0 | pass | `0` | [-∞, 0.0002] · < 0.0002 |
| ✅ 正常语音主体门增益≈1（-24 dBFS 语音不被压） | pass | `1` | [0.93, 1.07] · in=0.0631, out=0.0631 |
| ✅ 词尾保持（80 ms 窗口内）门增益≥0.9 | pass | `1` | [0.9, +∞] · holdAvg=1 |
| ✅ 词尾释放 50% 时间 80–120 ms | pass | `103` | [80, 120] · t50=103ms |
| ✅ 词尾释放 10% 时间 80–122 ms | pass | `110` | [80, 122] · t10=110ms |
| ✅ 词尾 1% 残余释放时间 80–140 ms（最终实现 hold 80ms + release τ4ms；1% 尾略长于 10%） | pass | `119` | [80, 140] · t95=100, t50=103, t10=110, t1=119 |
| ✅ 词尾全增益保持结束点 t95 在 80–120 ms | pass | `100` | [80, 120] · t95=100ms |
| ✅ 词尾释放后输出回到静音（增益≈0） | pass | `0` | [-∞, 0.01] · afterReleaseOutRms=0 |
| ✅ 语音开启延迟约 20–26ms（实测 5–60ms 内） | pass | `10` | [5, 60] · openLatency=10ms |
| ✅ 轻声（-42 dBFS，阈值 -48）主体门增益≈1 | pass | `1` | [0.88, 1.12] · outRms=0.00794, inRms=0.00794 |
| ✅ 轻声主体门增益最小值 > 0.75（无中途断续） | pass | `1` | [0.75, +∞] · min=1 |
| ✅ 轻声确实有输出（RMS > 0.005） | pass | `0.0079` | [0.005, +∞] · > 0.005 |
| ✅ 轻声开启延迟 5–60ms | pass | `15` | [5, 60] · openLatency=15ms |
| ✅ 400% 音量下轻声仍开门（检测在增益前）：门增益≈1 | pass | `1` | [0.88, 1.12] · gainAvg=1, min=1 |
| ✅ 400% 轻声输出约 4× 输入（未压缩区） | pass | `4` | [3.5, 4.5] · ratio=4 |
| ✅ 低噪测试样本确实有信号（参考直通 RMS > 5e-4） | pass | `0.001` | [0.0005, +∞] · in=0.001 |
| ✅ -60 dBFS 低噪（阈值 -48）不误开：输出 RMS < 1e-4 | pass | `0` | [-∞, 0.0001] · outRms=0, peak=0 |
| ✅ 低噪 100% 时输出峰值 < 5e-4 | pass | `0` | [-∞, 0.0005] · < 0.0005 |
| ✅ 低噪 400% 时仍不误开：输出 RMS < 3e-4 | pass | `0` | [-∞, 0.0003] · < 0.0003 |
| ✅ 低噪不误开时心跳消息不含 open=true | pass | `false` | `false` |
| ✅ 高噪样本确实有信号（参考直通 RMS > 0.005） | pass | `0.01` | [0.005, +∞] · in=0.00997 |
| ✅ -40 dBFS 高噪从 t=0 起（阈值 -48）不误开：输出 RMS < 1e-4 | pass | `0` | [-∞, 0.0001] · outRms=0, peak=0 |
| ✅ 高噪 100% 时输出峰值 < 5e-4 | pass | `0` | [-∞, 0.0005] · < 0.0005 |
| ✅ 高噪 400% 时仍不误开：输出 RMS < 3e-4 | pass | `0` | [-∞, 0.0003] · < 0.0003 |
| ✅ 高噪不误开时心跳消息不含 open=true | pass | `false` | `false` |
| ✅ 渐变噪声尾段确实有信号（参考直通 RMS > 0.005） | pass | `0.01` | [0.005, +∞] · in=0.01 |
| ✅ -60→-40 dBFS 渐变 500ms 不误开：输出 RMS < 2e-4 | pass | `0` | [-∞, 0.0002] · outRms=0, peak=0 |
| ✅ 渐变噪声测试不含 open=true | pass | `false` | `false` |
| ✅ -65 直通：-30 dBFS 段输出/输入比≈1 | pass | `1` | [0.95, 1.05] · ratio=1 |
| ✅ -65 直通：-20 dBFS 段输出/输入比受软压缩略降 | pass | `0.993` | [0.85, 1.02] · ratio=0.99297 |
| ✅ -65 直通：输入开始后输出几乎立即出现（<5ms） | pass | `-0.04` | [-∞, 5] · onsetLatency=-0.04ms |
| ✅ -65 直通：-60 dBFS 低噪输出/输入比≈1 | pass | `1` | [0.85, 1.15] · ratio=1 |
| ✅ -65 直通：低噪输出 RMS > 5e-4（确实通过） | pass | `0.001` | [0.0005, +∞] · > 0.0005 |
| ✅ -48（有门限）：同样低噪输出 RMS < 1e-4（确实被门挡） | pass | `0` | [-∞, 0.0001] · < 0.0001 |
| ✅ -65 时心跳消息 open 始终为 true | pass | `true` | `true` |
| ✅ 400% 热信号输入峰值≈1（0 dBFS） | pass | `1.0012` | [0.95, 1.05] · inputPeak=1.00119 |
| ✅ 400% + 热信号（-65）：输出峰值 < 0.95 | pass | `0.8964` | [-∞, 0.95] · peak=0.89643 |
| ✅ 400% 限幅渐近上限 ≤ 0.91（最终实现 ceiling 0.90；首版 0.93 已调整） | pass | `0.8964` | [-∞, 0.91] · < 0.91 |
| ✅ 400% 热信号无 ≥0.94 的硬削波样本 | pass | `0` | `0` |
| ✅ 400% 热信号峰值 > 0.85（限幅确实生效而非静音/过度衰减） | pass | `0.8964` | [0.85, +∞] · > 0.85 |
| ✅ 400% 热信号输出 RMS 在 0.2–0.75（压缩+限幅后） | pass | `0.3627` | [0.2, 0.75] · rms=0.36271 |
| ✅ 400% 热信号（-48 门限，门打开）峰值也 < 0.95 | pass | `0.8941` | [-∞, 0.95] · peak=0.89406 |
| ✅ 400% 低电平信号线性增益约 4×（未触限幅） | pass | `4` | [3.6, 4.4] · ratio=4 |
| ✅ 400% 低电平输出峰值 < 0.8（不触发软限幅） | pass | `0.0566` | [-∞, 0.8] · < 0.8 |
| ✅ 滞回：-24 语音主体门开（增益≈1） | pass | `1` | [0.9, +∞] · > 0.9 |
| ✅ 滞回：降到 -50（介于 close -54 与 open -48）仍保持开门 | pass | `1` | [0.8, +∞] · gain=1 |
| ✅ 滞回：降到 -58 后保持+释放结束，门关闭 | pass | `0` | [-∞, 0.1] · gain=0 |
| ✅ 正常语音心跳消息 {db,open}：含 open=true 与 open=false，db 在 -90..0 | pass | `true` |  · count=18 |
| ✅ 高噪心跳 db 反映环境约 -40 dBFS | pass | `-40` | [-46, -35] · db=-40, open=false |

<details><summary>证据数据（JSON 摘要，完整见结果 JSON）</summary>

```json
{
  "engine": {
    "offline": true,
    "sampleRate": 48000,
    "audioWorkletNode": "function",
    "offlineAudioContext": "function",
    "module": "/gate.js",
    "userAgent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) HeadlessChrome/159.0.0.0 Safari/537.36"
  },
  "cases": {
    "normal": {
      "threshold": -48,
      "volume": 100,
      "preSpeechOutRms": 0,
      "speechInRms": 0.0631,
      "speechOutRms": 0.0631,
      "bodyGainAvg": 1,
      "holdGainAvg": 1,
      "t95Ms": 100,
      "t50Ms": 103,
      "t10Ms": 110,
      "t1Ms": 119,
      "afterReleaseGainAvg": 0,
      "afterReleaseOutRms": 0,
      "openLatencyMs": 10,
      "messages": {
        "count": 18,
        "openTrue": true,
        "openFalse": true,
        "allNumeric": true,
        "sample": [
          {
            "db": -65,
            "open": false
          },
          {
            "db": -65,
            "open": false
          },
          {
            "db": -65,
            "open": false
          }
        ],
        "last": [
          {
            "db": -56,
            "open": false
          },
          {
            "db": -90,
            "open": false
          },
          {
            "db": -90,
            "open": false
          }
        ]
      }
    },
    "quiet": {
      "threshold": -48,
      "volume": 100,
      "inRmsBody": 0.00794,
      "outRmsBody": 0.00794,
      "bodyGainAvg": 1,
      "bodyGainMin": 1,
      "openLatencyMs": 15,
      "at400": {
        "outRmsBody": 0.03177,
        "ratioToInput": 4,
        "bodyGainAvg": 1,
        "bodyGainMin": 1
      },
      "messages": {
        "count": 14,
        "openTrue": true
      }
    },
    "lowNoise": {
      "threshold": -48,
      "inRms": 0.001,
      "refRms": 0.001,
      "outRms100": 0,
      "outPeak100": 0,
      "outRms400": 0,
      "outPeak400": 0,
      "openTrue": false,
      "messages": {
        "count": 16,
        "openTrue": false,
        "sample": [
          {
            "db": -60,
            "open": false
          },
          {
            "db": -60,
            "open": false
          }
        ]
      }
    },
    "highNoise": {
      "threshold": -48,
      "inRms": 0.00997,
      "refRms": 0.00997,
      "outRms100": 0,
      "outPeak100": 0,
      "outRms400": 0,
      "openTrue": false,
      "messages": {
        "count": 18,
        "openTrue": false,
        "last": [
          {
            "db": -40,
            "open": false
          },
          {
            "db": -40,
            "open": false
          }
        ]
      }
    },
    "rampNoise": {
      "threshold": -48,
      "inRmsLate": 0.01,
      "refRmsLate": 0.01,
      "outRms": 0,
      "outPeak": 0,
      "openTrue": false,
      "messages": {
        "count": 17,
        "openTrue": false
      }
    },
    "passthrough": {
      "threshold": -65,
      "volume": 100,
      "seg1Ratio": 1,
      "seg1OutRms": 0.03162,
      "seg2Ratio": 0.99297,
      "onsetLatencyMs": -0.04,
      "noisePassRatio": 1,
      "lowNoiseAt65OutRms": 0.00099,
      "lowNoiseAt48OutRms": 0,
      "messages": {
        "count": 10,
        "allOpen": true
      }
    },
    "hot400": {
      "inputPeak": 1.00119,
      "inputRms": 0.70795,
      "atThresholdMinus65": {
        "peak": 0.89643,
        "rms": 0.36271,
        "samplesOver094": 0,
        "longestRunOver092": 0
      },
      "atThresholdMinus48": {
        "peak": 0.89406,
        "rms": 0.36184,
        "samplesOver094": 0
      },
      "quietSignal400": {
        "outRms": 0.04,
        "ref100Rms": 0.01,
        "ratioToRef100": 4,
        "outPeak": 0.05657
      },
      "messages": {
        "count": 11
      }
    },
    "hysteresis": {
      "atBodyGainAvg": 1,
      "stayOpenAtMinus50GainAvg": 1,
      "closedAfterMinus58GainAvg": 0
    }
  }
}
```

</details>

## defaults

**输入默认值 HTML/JS=100%、高通 65Hz（噪声开）、保存值保留、恢复默认、版本与诊断 UI 标记** · 状态：✅ PASS · 耗时 4.6s

- 分类标签：真实 Chrome 中执行（真实页面 DOM/localStorage/处理器/真实 fake 麦克风设备）；合成/假设备（--use-fake-device-for-media-stream 的 fake 麦克风；本地输入链路，不是远端）；无故障注入；含静态文件断言（HTML/JS 源码）

| 断言 | 结果 | 实测 | 期望/范围 |
|---|---|---|---|
| ✅ HTML: #volume 默认 value="100" 且范围 0–400 | pass | `true` |  · <input type="range" min="0" max="400" id="volume" step="1" value="100"> |
| ✅ HTML: #volValue 默认显示 100% | pass | `true` |  |
| ✅ HTML: 诊断区域、复制/导出按钮与 beta 标记节点存在 | pass | `true` |  |
| ✅ JS: 回退常量 inputVolumeDefault=100 / 高通 on:65 off:20 / 码率 mic:32000 sound:96000 | pass | `true` |  |
| ✅ JS: 恢复默认按钮重置为 100% 与 -48 dB | pass | `true` |  |
| ✅ JS: 远端音频不再调用 createMediaElementSource（源码仅注释提及） | pass | `true` |  |
| ✅ 全新 profile 的输入音量 HTML/JS 默认=100 | pass | `100` | `100` |
| ✅ 全新 profile 的音量读数默认=100% | pass | `100%` | `100%` |
| ✅ 输入音量范围 min/max=0/400 | pass | `0/400` | `0/400` |
| ✅ 全新 profile 的 tuning.volume JS 回退=100 | pass | `100` | `100` |
| ✅ 说话阈值默认=-48 dB | pass | `-48` | `-48` |
| ✅ 阈值读数默认=-48 dB | pass | `-48 dB` | `-48 dB` |
| ✅ tuning.threshold 默认=-48 | pass | `-48` | `-48` |
| ✅ 智能降噪默认开启（#noise 与 #homeNoise） | pass | `true` |  |
| ✅ 全新 profile 无已保存输入设置（localStorage 为空） | pass | `true` |  · {"vol":null,"gate":null,"noise":null} |
| ✅ audioDiagnostics().config 报告默认 100% / 高通 65/20 / 码率 96000/32000 | pass | `{"inputVolumeDefault":100,"inputHighpass":{"noiseOn":65,"noiseOff":20},"soundMaxBitrate":96000,"micMaxBitrate":32000,"outputLatencyHint":"interactive"}` | `{"inputVolumeDefault":100,"inputHighpass":{"noiseOn":65,"noiseOff":20},"soundMaxBitrate":96000,"micMaxBitrate":32000,"outputLatencyHint":"interactive"}` |
| ✅ 版本标签 web-v18-schema3 | pass | `web-v18-schema3` | `web-v18-schema3` |
| ✅ beta 文案 网页音频诊断版 v18-schema3 | pass | `网页音频诊断版 v18-schema3` | `网页音频诊断版 v18-schema3` |
| ✅ 缓存/应用版本 20270101-schema3 | pass | `20270101-schema3` | `20270101-schema3` |
| ✅ app.js 引用带缓存版本 20270101-schema3 | pass |  | `20270101-schema3` |
| ✅ performance.js 引用带缓存版本 20270101-schema3 | pass |  | `20270101-schema3` |
| ✅ style.css 引用带缓存版本 20270101-schema3 | pass |  | `20270101-schema3` |
| ✅ 未入房时无远端路由，summary=idle | pass | `idle` | `idle` |
| ✅ 设置面板打开且诊断区域可见 | pass | `true` |  |
| ✅ 标记文案：网页音频诊断版 v18-schema3 · web-v18-schema3 | pass |  | `网页音频诊断版 v18-schema3` |
| ✅ 标记含 web-v18-schema3 | pass |  | `web-v18-schema3` |
| ✅ 诊断文本为可读文本（含标题/输出上下文/总体结论/共享声音/输入默认值） | pass |  | `SoundIsle 远端音频诊断` |
| ✅ 诊断文本含总体结论（无路由 idle） | pass |  | `当前没有远端音频` |
| ✅ 诊断文本含输入默认值 100% | pass |  | `输入默认值: 100%` |
| ✅ 诊断文本含高通 65/20 说明 | pass |  | `降噪开 65Hz / 关 20Hz` |
| ✅ 诊断文本含共享声音信息 | pass |  | `共享声音` |
| ✅ 诊断文本含立体声协商/限制说明 | pass |  | `立体声` |
| ✅ 诊断刷新/复制/导出按钮存在 | pass | `true` |  |
| ✅ 诊断刷新按钮可重新渲染（文本仍非空） | pass | `true` |  · {"after":1499,"before":1499,"beforeStamp":"更新于 18:31:09 · 已脱敏；复制/导出包含实时 RTP 统计","stamp":"更新于 18:31:10 · 已脱敏；复制/导出包含实时 RTP 统计"} |
| ✅ 诊断复制按钮：成功复制或回退为选中文本/明确提示 | pass | `true` |  · {"before":"复制","after":"复制","selectionLength":1498,"toast":"已选中诊断文本，请按 Ctrl+C 复制。"} |
| ✅ 真实 fake 麦克风已开麦并创建输入处理器 | pass | `true` |  |
| ✅ 高通滤波器类型 = highpass | pass | `highpass` | `highpass` |
| ✅ 降噪开启时高通频率 = 65 Hz（getTrack 初始值） | pass | `65` | `65` |
| ✅ 输入链路使用真实 AudioWorkletNode（speech-gate） | pass | `true` |  |
| ✅ 开麦后 tuning 仍为默认 100% / -48 dB | pass | `true` |  |
| ✅ 开麦未创建任何远端 <audio> 锚点（自音频不走远端路由） | pass | `0` | `0` |
| ✅ 关闭智能降噪后高通降到 20 Hz | pass | `20` | `20` · {"checked":false,"home":false,"saved":"0"} |
| ✅ 降噪复选框/主页同步为关闭并持久化 siNoise=0 | pass | `true` |  |
| ✅ 重新开启智能降噪后高通回到 65 Hz | pass | `65` | `65` · {"checked":true,"home":true,"saved":"1"} |
| ✅ 已保存音量 150% 被保留（HTML/JS 默认不覆盖） | pass | `true` |  · {"volume":"150","volValue":"150%","sensitivity":"-40","gateValue":"-40 dB","noise":false,"homeNoise":false,"tuning":{"volume":150,"threshold":-40},"storage":{"vol":"150","gate":"-40","noise":"0"}} |
| ✅ 已保存阈值 -40 dB 被保留 | pass | `true` |  |
| ✅ 已保存降噪关闭被保留 | pass | `true` |  |
| ✅ “恢复默认”把音量/阈值重置为 100% / -48 dB（含 localStorage 与 tuning） | pass | `true` |  · {"volume":"100","volValue":"100%","sensitivity":"-48","gateValue":"-48 dB","tuning":{"volume":100,"threshold":-48},"storage":{"vol":"100","gate":"-48"},"diag":{"inputVolumeDefault":100,"inputHighpass":{"noiseOn":65,"noiseOff":20},"soundMaxBitrate":96000,"micMaxBitrate":32000,"outputLatencyHint":"interactive"}} |
| ✅ JS config 常量不随保存值变化（inputVolumeDefault 始终 100） | pass | `100` | `100` |
| ✅ 已保存降噪关闭时重新开麦，高通初始即为 20 Hz | pass | `20` | `20` · {"frequency":20,"filterType":"highpass","noise":false,"rawNoiseSuppression":false} |
| ✅ 降噪关闭状态 checkbox=false | pass | `false` | `false` |
| ✅ 开麦/关麦不产生远端路由（activeRoutes=0） | pass | `0` | `0` |
| ✅ 开麦/关麦不创建远端音频锚点（#audios audio=0） | pass | `0` | `0` |
| ✅ 输出上下文仍为 none/未创建（无远端音频） | pass | `none` | `none` |
| ✅ 页面运行期间无未捕获错误 | pass | `true` |  · [] |

<details><summary>证据数据（JSON 摘要，完整见结果 JSON）</summary>

```json
{
  "freshState": {
    "volume": "100",
    "volValue": "100%",
    "volMax": "400",
    "volMin": "0",
    "sensitivity": "-48",
    "gateValue": "-48 dB",
    "noise": true,
    "homeNoise": true,
    "storage": {
      "vol": null,
      "gate": null,
      "noise": null
    },
    "tuning": {
      "volume": 100,
      "threshold": -48
    },
    "diag": {
      "version": "web-v18-schema3",
      "betaLabel": "网页音频诊断版 v18-schema3",
      "appVersion": "20270101-schema3",
      "generatedAt": 1798799468601,
      "generatedAtIso": "2027-01-01T10:31:08.601Z",
      "output": {
        "exists": false,
        "state": "none",
        "contextState": "none",
        "closed": false,
        "latencyHint": "interactive",
        "autoplayBlocked": false,
        "sampleRate": null,
        "baseLatency": null,
        "outputLatency": null,
        "sinkSupported": true,
        "sink": "",
        "requestedSink": "",
        "appliedSink": "",
        "sinkId": null,
        "sinkError": null,
        "sinkErrors": [],
        "sinkEvents": [],
        "createCount": 0,
        "closeCount": 0,
        "resumeAttempts": 0,
        "resumeFailures": 0,
        "resumeError": null,
        "stateEvents": [],
        "lastStateChangeAt": null,
        "lastSuspendedAt": null,
        "guard": {
          "exists": false,
          "knee": 0.7,
          "ceiling": 0.98,
          "transparentBelow": 0.7,
          "oversample": "2x",
          "curveSize": 8193,
          "curveLength": 0,
          "endpoint": null,
          "channelCount": null,
          "channelCountMode": null
        },
        "bus": {
          "exists": false,
          "limiter": null,
          "guard": {
            "exists": false,
            "knee": 0.7,
            "ceiling": 0.98,
            "transparentBelow": 0.7,
            "oversample": "2x",
            "curveSize": 8193,
            "curveLength": 0,
            "endpoint": null,
            "channelCount": null,
            "channelCountMode": null
          },
          "busGain": null,
          "busChannelCount": null,
          "limiterChannelCount": null,
          "limiterChannelCountMode": null
        },
        "error": null
      },
      "outputGuard": {
        "exists": false,
        "knee": 0.7,
        "ceiling": 0.98,
        "transparentBelow": 0.7,
        "oversample": "2x",
        "curveSize": 8193,
        "curveLength": 0,
        "endpoint": null,
        "channelCount": null,
        "channelCountMode": null
      },
      "outputContextState": "none",
      "outputCtxState": "none",
      "outputCtx": {
        "exists": false,
        "state": "none",
        "contextState": "none",
        "closed": false,
        "latencyHint": "interactive",
        "autoplayBlocked": false,
        "sampleRate": null,
        "baseLatency": null,
        "outputLatency": null,
        "sinkSupported": true,
        "sink": "",
        "requestedSink": "",
        "appliedSink": "",
        "sinkId": null,
        "sinkError": null,
        "sinkErrors": [],
        "sinkEvents": [],
        "createCount": 0,
        "closeCount": 0,
        "resumeAttempts": 0,
        "resumeFailures": 0,
        "resumeError": null,
        "stateEvents": [],
        "lastStateChangeAt": null,
        "lastSuspendedAt": null,
        "guard": {
          "exists": false,
          "knee": 0.7,
          "ceiling": 0.98,
          "transparentBelow": 0.7,
          "oversample": "2x",
          "curveSize": 8193,
          "curveLength": 0,
          "endpoint": null,
          "channelCount": null,
          "channelCountMode": null
        },
        "bus": {
          "exists": false,
          "limiter": null,
          "guard": {
            "exists": false,
            "knee": 0.7,
            "ceiling": 0.98,
            "transparentBelow": 0.7,
            "oversample": "2x",
            "curveSize": 8193,
            "curveLength": 0,
            "endpoint": null,
            "channelCount": null,
            "channelCountMode": null
          },
          "busGain": null,
          "busChannelCount": null,
          "limiterChannelCount": null,
          "limiterChannelCountMode": null
        },
        "error": null
      },
      "sink": "",
      "requestedSink": "",
      "appliedSink": "",
      "sinkError": null,
      "config": {
        "inputVolumeDefault": 100,
        "inputHighpass": {
          "noiseOn": 65,
          "noiseOff": 20
        },
        "soundMaxBitrate": 96000,
        "micMaxBitrate": 32000,
        "outputLatencyHint": "interactive"
      },
      "activeRoutes": 0,
      "sourcesCreated": 0,
      "sourcesReleased": 0,
      "elementsCreated": 0,
      "elementsReleased": 0,
      "routesCreated": 0,
      "routesReplaced": 0,
      "routesReleased": 0,
      "activeElements": 0,
      "anchorElements": 0,
      "streamSources": 0,
      "mediaStreamSources": 0,
      "activeStreamSources": 0,
      "mediaElementSources": 0,
      "activeMediaElementSources": 0,
      "gains": 0,
      "unlockRequired": false,
      "autoplayBlocked": false,
      "unlockArmed": false,
      "unlockVisible": false,
      "deaf": false,
      "userMuted": false,
      "deviceChanges": 0,
      "lastDeviceChangeAt": 0,
      "outputs": [
        {
          "deviceId": "default",
          "label": "Fake Default Audio Output"
        },
        {
          "deviceId": "53b7db79abde8c237313b234ef23878689be8db08483531e9e5926889713f33b",
          "label": "Fake Audio Output 1"
        },
        {
          "deviceId": "9c7e881b2eebb17299970493adbf8a5afbb06a054c8734d04b63e647f0536bcf",
          "label": "Fake Audio Output 2"
        }
      ],
      "routes": [],
      "recentRoutes": [],
      "sharedAudio": {
        "soundMaxBitrate": 96000,
        "micMaxBitrate": 32000,
        "soundLimitCalls": 0,
        "soundActiveRoutes": 0,
        "stereo": {
          "attempt": null,
          "local": null,
          "remote": null,
          "localOffered": false,
          "remoteNegotiated": false,
          "localFmtp": "",
          "remoteFmtp": "",
          "capabilities": [],
          "stats": null,
          "trackChannels": null,
          "updatedAt": 0
        },
        "limitation": "尚未开始共享声音协商（等待屏幕共享/音频协商）",
        "path": {
          "sourceKind": "MediaStreamAudioSourceNode",
          "mediaElementSourceUsed": false,
          "monoNodesIntroduced": false,
          "remoteUsesMediaStreamDestination": false,
          "anchorMuted": true,
          "elementVolume": 1,
          "routeGainChannelCountMode": "max",
          "busChannelCount": null,
          "limiterChannelCount": null
        }
      },
      "summary": {
        "reason": "idle",
        "reasons": [
          "idle"
        ],
        "conclusion": "当前没有远端音频",
        "counts": {},
        "text": "当前没有远端音频"
      }
    },
    "appScript": "http://127.0.0.1:59767/app.js?v=20270101-schema3",
    "perfScript": "http://127.0.0.1:59767/performance.js?v=20270101-schema3",
    "cssHref": "http://127.0.0.1:59767/style.css?v=20270101-schema3",
    "title": "音岛 SoundIsle · 小队语音"
  },
  "diagnosticsUi": {
    "modalOpen": true,
    "sectionVisible": true,
    "beta": "网页音频诊断版 v18-schema3 · web-v18-schema3",
    "text": "SoundIsle 远端音频诊断 · 网页音频诊断版 v18-schema3 (web-v18-schema3)\n生成时间: 2027-01-01T10:31:08.630Z · 缓存版本: 20270101-schema3\n输出上下文: none（不存在） · latencyHint=interactive · 采样率=— · 创建/关闭=0/0 · resume 尝试/失败=0/0\n输出设备: 选择=默认输出 · 最近应用=默认输出 · setSinkId=支持\n母带安全限幅: — · 透明≤0.7 · 渐近上限=0.98 · 端点=— · oversample=2x\n路由: 活跃 0 · 解码锚点 0 · MediaStreamSource 创建/释放 0/0 · MediaElementSource=0 · 活跃 Gain 0\n解锁: 无需 · autoplayBlocked=false · 用户静音(deaf)=否 · devicechange=0 次\n总体结论: 当前没有远端音频 [idle]\n\n（当前没有远端音频路由）\n\n共享声音: sound maxBitrate=96000bps · mic maxBitrate=32000bps · limit(sound) 调用=0 次\n立体声协商: local stereo=false · remote stereo=false · 远端 fmtp=— · track 声道=未知\n立体声限制: 尚未开始共享声音协商（等待屏幕共享/音频协商）\n输入默认值: 100% · 高通: 降噪开 65Hz / 关 20Hz\n\n===== WebRTC 音频 RTP 统计（2027-01-01T10:31:08.631Z）=====\n诊断范围: schema=3 · productionTouched=false · realListening=false · 已脱敏=true · 采样序号=1（首样本，无窗口增量）\n关键摘要: AudioContext 输出=none · 输入=— · route 数量=0 · audio 元素事件 pause/playing/ended/error=0/0/0/0\n元素暂停/恢复配对: pause=0 · resume=0 · 当前暂停=0 · 首次暂停=— · 首次恢复=— · 最后异常=—\nroute 计数: 创建=0 · 替换=0 · 释放=0 · 活跃=0\n本机路由实测信号（复用现有 AnalyserNode；非 RTP audioLevel）：—\nSDP audioLevel 扩展: offered=false · negotiated=false\n入站音频（远端 → 本机）:\n  （无入站 RTP 数据：可能尚未收到媒体，或浏览器未提供）\n出站音频（本机 → 远端）:\n  （无出站 RTP 数据）\n\n未验证范围（本诊断不代表以下项目已验收）:\n  - 真实设备与人耳听感: 本诊断由网页运行时生成，不包含真实耳机/扬声器、真机蓝牙、声学回声或 AGC/降噪听感验收。\n  - RTP audioLevel: 若 SFU/SDP 未协商 ssrc-audio-level，Chrome 的 audioLevel 可能为 0；请对照 routeSignals 与本机输出 RMS，不能据此判定无声。\n  - 生产房间/真实网络: 本地自动化不得进入生产固定 club 房间；该字段仅表示诊断来源主机，不代表真实网络听感已验证。",
    "buttons": {
      "refresh": true,
      "copy": true,
      "export": true
    },
    "heading": "音视频设置",
    "textLength": 1479,
    "textHead": [
      "SoundIsle 远端音频诊断 · 网页音频诊断版 v18-schema3 (web-v18-schema3)",
      "生成时间: 2027-01-01T10:31:08.630Z · 缓存版本: 20270101-schema3",
      "输出上下文: none（不存在） · latencyHint=interactive · 采样率=— · 创建/关闭=0/0 · resume 尝试/失败=0/0",
      "输出设备: 选择=默认输出 · 最近应用=默认输出 · setSinkId=支持",
      "母带安全限幅: — · 透明≤0.7 · 渐近上限=0.98 · 端点=— · oversample=2x",
      "路由: 活跃 0 · 解码锚点 0 · MediaStreamSource 创建/释放 0/0 · MediaElementSource=0 · 活跃 Gain 0",
      "解锁: 无需 · autoplayBlocked=false · 用户静音(deaf)=否 · devicechange=0 次",
      "总体结论: 当前没有远端音频 [idle]"
    ]
  },
  "micNoiseOn": {
    "trackId": "889e1edf-ed56-412c-b5cb-9341c163aaae",
    "readyState": "live",
    "filterType": "highpass",
    "highpassValue": 65,
    "noiseChecked": true,
    "hasGateNode": true,
    "gateIsWorklet": true,
    "rawSettings": {
      "autoGainControl": false,
      "channelCount": 1,
      "deviceId": "default",
      "echoCancellation": true,
      "groupId": "e63fd709bda02d234c085b6ab4ab4c67552082a0d722eca4b138db1a5463aae1",
      "latency": 0.01,
      "noiseSuppression": true,
      "sampleRate": 48000,
      "sampleSize": 16,
      "voiceIsolation": false
    },
    "tuning": {
      "volume": 100,
      "threshold": -48
    },
    "diagConfig": {
      "inputVolumeDefault": 100,
      "inputHighpass": {
        "noiseOn": 65,
        "noiseOff": 20
      },
      "soundMaxBitrate": 96000,
      "micMaxBitrate": 32000,
      "outputLatencyHint": "interactive"
    },
    "selfAudios": 0
  },
  "savedState": {
    "volume": "150",
    "volValue": "150%",
    "sensitivity": "-40",
    "gateValue": "-40 dB",
    "noise": false,
    "homeNoise": false,
    "tuning": {
      "volume": 150,
      "threshold": -40
    },
    "storage": {
      "vol": "150",
      "gate": "-40",
      "noise": "0"
    }
  }
}
```

</details>

## rejoin

**离开→重新加入→再次开麦（2 轮）：新输入 AudioContext 重新 addModule(/gate.js)，speech-gate AudioWorkletNode 成功创建、filter 65Hz、tracks.mic live、无 InvalidStateError、输入/输出 context 关闭** · 状态：✅ PASS · 耗时 2.6s

- 分类标签：真实 Chrome 中执行（真实 site/app.js、真实 fake 麦克风、真实 AudioWorklet.addModule/AudioWorkletNode、真实 #mic/#leave/#join 按钮）；合成音频（一路合成共享声音音轨用于创建输出 AudioContext 与锚点）；页面内 attachTone + 清除 15s 媒体 watchdog（无 SFU）；无故障注入
- 备注：本组覆盖 lead 指出的回归：closeInputAudio 后 moduleReady 未重置会导致 leave→rejoin→开麦时 new AudioWorkletNode 失败；现由 ensureGateModule 按输入 ctx 重新 addModule，addModule 调用次数=1→2→3 且 ctxId 各不相同。
- 备注：开麦为真实 fake 麦克风（--use-fake-device-for-media-stream）；离开/重新加入走真实 #leave/#join 按钮与本地信令桩；无 SFU。

| 断言 | 结果 | 实测 | 期望/范围 |
|---|---|---|---|
| ✅ 首次入房开麦：tracks.mic live、speech-gate 为真实 AudioWorkletNode、processor/filter 就绪、高通 65Hz | pass | `true` |  · {"opened":true,"track":"b943ca57-31e8-4428-97a6-64402d331389","worklet":true,"highpass":65} |
| ✅ 首次开麦：输入 ctx running、processor=1、自语音电平表=1、输出 running、1 条远端共享路由 | pass | `true` |  · {"ctx":"running","processors":1,"meters":1,"output":"running","routes":1} |
| ✅ 首次开麦：gate.js 的 addModule 调用 1 次、成功、绑定当前输入 ctx；无错误/错误 toast | pass | `true` |  · {"calls":[{"url":"http://127.0.0.1:59767/gate.js","at":435.89999997615814,"ok":true,"error":null,"own":false,"ctxId":1,"ctxCreatedAt":43.69999998807907,"ctxState":"running"}],"errors":[],"toast":{"text":"","hidden":true}} |
| ✅ 首次开麦：addModule 的 URL 指向本地 /gate.js（真实模块路径） | pass | `true` |  · http://127.0.0.1:59767/gate.js |
| ✅ 首次离开：输出 AudioContext 已关闭（state=closed、create/close=1/1、debug.outputCtx=null） | pass | `true` |  · {"state":"closed","create":1,"close":1,"debugNull":true} |
| ✅ 首次离开：输入 AudioContext 已关闭/置空（ctx=null、无非 closed 应用上下文） | pass | `true` |  · {"ctxNull":true,"contexts":["closed","closed"]} |
| ✅ 首次离开：输入处理链释放（processors=0、tracks 清空、voiceMeters=0、DOM 锚点=0、room 已离开） | pass | `true` |  · {"processors":0,"tracks":[],"voiceMeters":0,"dom":0,"room":true} |
| ✅ 首次离开：无未捕获错误 | pass | `0` | `0` |
| ✅ 第 1 次重连后再次开麦：tracks.mic live、speech-gate AudioWorkletNode 创建成功、processor 就绪、高通 65Hz | pass | `true` |  · {"opened":true,"track":"2e5ad02d-1d06-4e70-9743-d6404fd3fecf","live":"live","worklet":true,"highpass":65,"toast":{"text":"","hidden":true}} |
| ✅ 第 1 次重连后：新输入 ctx running、processor=1、voiceMeters=1、无未捕获错误、无 InvalidStateError/错误 toast | pass | `true` |  · {"ctx":"running","processors":1,"meters":1,"errors":[],"toast":{"text":"","hidden":true}} |
| ✅ 第 1 次重连后：gate.js addModule 累计调用 2 次（每次新输入 ctx 都重新加载） | pass | `2` | `2` |
| ✅ 第 1 次重连后：最新 addModule 成功且绑定新的输入 ctx（ctxId=4 与旧 ctxId=1 不同、非 QA 调用） | pass | `true` |  · {"last":{"url":"http://127.0.0.1:59767/gate.js","at":1000,"ok":true,"error":null,"own":false,"ctxId":4,"ctxCreatedAt":833.1999999880791,"ctxState":"running"},"prevCtxId":1,"all":[{"ok":true,"ctxId":1,"at":436},{"ok":true,"ctxId":4,"at":1000}]} |
| ✅ 第 1 次重连后：重连前旧输出 ctx 保持 closed、尚未创建新输出（output.createCount=1、state=closed） | pass | `true` |  · {"state":"closed","create":1,"close":1} |
| ✅ 第 1 次重连后：新开麦 + 远端共享声音同时运行（activeRoutes=1、DOM 锚点=1、output=running、gate 仍为 worklet、无错误） | pass | `true` |  · {"routes":1,"dom":1,"output":"running","outputCreate":2,"gate":true} |
| ✅ 第 1 次重连后离开：输出 AudioContext 已关闭（state=closed、create/close=2/2、debug.outputCtx=null） | pass | `true` |  · {"state":"closed","create":2,"close":2,"debugNull":true} |
| ✅ 第 1 次重连后离开：输入 AudioContext 已关闭/置空（ctx=null、无非 closed 应用上下文） | pass | `true` |  · {"ctxNull":true,"contexts":["closed","closed","closed","closed"]} |
| ✅ 第 1 次重连后离开：输入处理链释放（processors=0、tracks 清空、voiceMeters=0、DOM 锚点=0、room 已离开） | pass | `true` |  · {"processors":0,"tracks":[],"voiceMeters":0,"dom":0,"room":true} |
| ✅ 第 1 次重连后离开：无未捕获错误 | pass | `0` | `0` |
| ✅ 第 2 次重连后再次开麦：tracks.mic live、speech-gate AudioWorkletNode 创建成功、processor 就绪、高通 65Hz | pass | `true` |  · {"opened":true,"track":"3afe3b80-20f4-4e86-9343-144616853fc8","live":"live","worklet":true,"highpass":65,"toast":{"text":"","hidden":true}} |
| ✅ 第 2 次重连后：新输入 ctx running、processor=1、voiceMeters=1、无未捕获错误、无 InvalidStateError/错误 toast | pass | `true` |  · {"ctx":"running","processors":1,"meters":1,"errors":[],"toast":{"text":"","hidden":true}} |
| ✅ 第 2 次重连后：gate.js addModule 累计调用 3 次（每次新输入 ctx 都重新加载） | pass | `3` | `3` |
| ✅ 第 2 次重连后：最新 addModule 成功且绑定新的输入 ctx（ctxId=7 与旧 ctxId=4 不同、非 QA 调用） | pass | `true` |  · {"last":{"url":"http://127.0.0.1:59767/gate.js","at":1764.699999988079,"ok":true,"error":null,"own":false,"ctxId":7,"ctxCreatedAt":1599.2999999821186,"ctxState":"running"},"prevCtxId":4,"all":[{"ok":true,"ctxId":1,"at":436},{"ok":true,"ctxId":4,"at":1000},{"ok":true,"ctxId":7,"at":1765}]} |
| ✅ 第 2 次重连后：重连前旧输出 ctx 保持 closed、尚未创建新输出（output.createCount=2、state=closed） | pass | `true` |  · {"state":"closed","create":2,"close":2} |
| ✅ 第 2 次重连后：新开麦 + 远端共享声音同时运行（activeRoutes=1、DOM 锚点=1、output=running、gate 仍为 worklet、无错误） | pass | `true` |  · {"routes":1,"dom":1,"output":"running","outputCreate":3,"gate":true} |
| ✅ 第 2 次重连后离开：输出 AudioContext 已关闭（state=closed、create/close=3/3、debug.outputCtx=null） | pass | `true` |  · {"state":"closed","create":3,"close":3,"debugNull":true} |
| ✅ 第 2 次重连后离开：输入 AudioContext 已关闭/置空（ctx=null、无非 closed 应用上下文） | pass | `true` |  · {"ctxNull":true,"contexts":["closed","closed","closed","closed","closed","closed"]} |
| ✅ 第 2 次重连后离开：输入处理链释放（processors=0、tracks 清空、voiceMeters=0、DOM 锚点=0、room 已离开） | pass | `true` |  · {"processors":0,"tracks":[],"voiceMeters":0,"dom":0,"room":true} |
| ✅ 第 2 次重连后离开：无未捕获错误 | pass | `0` | `0` |

<details><summary>证据数据（JSON 摘要，完整见结果 JSON）</summary>

```json
{
  "initial": {
    "hasTrack": true,
    "trackId": "b943ca57-31e8-4428-97a6-64402d331389",
    "readyState": "live",
    "hasProcessor": true,
    "hasGate": true,
    "gateIsWorklet": true,
    "gateInputs": 1,
    "gateOutputs": 1,
    "filterType": "highpass",
    "highpass": 65,
    "processors": 1,
    "voiceMeters": 1,
    "inputCtxNull": false,
    "inputCtxState": "running",
    "inputContextId": 1,
    "outputState": "running",
    "outputCreateCount": 1,
    "outputCloseCount": 0,
    "activeRoutes": 1,
    "domAudios": 1,
    "roomHidden": false,
    "tracksKeys": [
      "mic"
    ],
    "micButtonText": "静音",
    "toast": {
      "text": "",
      "hidden": true
    },
    "gateCalls": [
      {
        "url": "http://127.0.0.1:59767/gate.js",
        "at": 435.89999997615814,
        "ok": true,
        "error": null,
        "own": false,
        "ctxId": 1,
        "ctxCreatedAt": 43.69999998807907,
        "ctxState": "running"
      }
    ],
    "addModuleCalls": [
      {
        "url": "http://127.0.0.1:59767/gate.js",
        "at": 435.89999997615814,
        "ok": true,
        "error": null,
        "own": false,
        "ctxId": 1,
        "ctxCreatedAt": 43.69999998807907,
        "ctxState": "running"
      }
    ],
    "appContextsAlive": [
      "running",
      "running"
    ],
    "contexts": [
      {
        "id": 1,
        "own": false,
        "state": "running"
      },
      {
        "id": 2,
        "own": true,
        "state": "running"
      },
      {
        "id": 3,
        "own": false,
        "state": "running"
      }
    ],
    "errors": []
  },
  "leftAfterInitial": {
    "room": true,
    "outputState": "closed",
    "outputCreateCount": 1,
    "outputCloseCount": 1,
    "debugOutputCtxNull": true,
    "inputCtxNull": true,
    "processors": 0,
    "tracksKeys": [],
    "tracksMic": null,
    "tracksSound": null,
    "domAudios": 0,
    "voiceMeters": 0,
    "appContextsAlive": [
      "closed",
      "closed"
    ],
    "nonClosedAppContexts": 0,
    "gateCalls": [
      {
        "url": "http://127.0.0.1:59767/gate.js",
        "at": 435.89999997615814,
        "ok": true,
        "error": null,
        "own": false,
        "ctxId": 1,
        "ctxCreatedAt": 43.69999998807907,
        "ctxState": "running"
      }
    ],
    "errors": []
  },
  "rejoin1Info": {
    "hasTrack": true,
    "trackId": "2e5ad02d-1d06-4e70-9743-d6404fd3fecf",
    "readyState": "live",
    "hasProcessor": true,
    "hasGate": true,
    "gateIsWorklet": true,
    "gateInputs": 1,
    "gateOutputs": 1,
    "filterType": "highpass",
    "highpass": 65,
    "processors": 1,
    "voiceMeters": 1,
    "inputCtxNull": false,
    "inputCtxState": "running",
    "inputContextId": 4,
    "outputState": "closed",
    "outputCreateCount": 1,
    "outputCloseCount": 1,
    "activeRoutes": 0,
    "domAudios": 0,
    "roomHidden": false,
    "tracksKeys": [
      "mic"
    ],
    "micButtonText": "静音",
    "toast": {
      "text": "",
      "hidden": true
    },
    "gateCalls": [
      {
        "url": "http://127.0.0.1:59767/gate.js",
        "at": 435.89999997615814,
        "ok": true,
        "error": null,
        "own": false,
        "ctxId": 1,
        "ctxCreatedAt": 43.69999998807907,
        "ctxState": "running"
      },
      {
        "url": "http://127.0.0.1:59767/gate.js",
        "at": 1000,
        "ok": true,
        "error": null,
        "own": false,
        "ctxId": 4,
        "ctxCreatedAt": 833.1999999880791,
        "ctxState": "running"
      }
    ],
    "addModuleCalls": [
      {
        "url": "http://127.0.0.1:59767/gate.js",
        "at": 435.89999997615814,
        "ok": true,
        "error": null,
        "own": false,
        "ctxId": 1,
        "ctxCreatedAt": 43.69999998807907,
        "ctxState": "running"
      },
      {
        "url": "http://127.0.0.1:59767/gate.js",
        "at": 1000,
        "ok": true,
        "error": null,
        "own": false,
        "ctxId": 4,
        "ctxCreatedAt": 833.1999999880791,
        "ctxState": "running"
      }
    ],
    "appContextsAlive": [
      "closed",
      "closed",
      "running"
    ],
    "contexts": [
      {
        "id": 1,
        "own": false,
        "state": "closed"
      },
      {
        "id": 2,
        "own": true,
        "state": "closed"
      },
      {
        "id": 3,
        "own": false,
        "state": "closed"
      },
      {
        "id": 4,
        "own": false,
        "state": "running"
      }
    ],
    "errors": []
  },
  "leftAfterRejoin1": {
    "room": true,
    "outputState": "closed",
    "outputCreateCount": 2,
    "outputCloseCount": 2,
    "debugOutputCtxNull": true,
    "inputCtxNull": true,
    "processors": 0,
    "tracksKeys": [],
    "tracksMic": null,
    "tracksSound": null,
    "domAudios": 0,
    "voiceMeters": 0,
    "appContextsAlive": [
      "closed",
      "closed",
      "closed",
      "closed"
    ],
    "nonClosedAppContexts": 0,
    "gateCalls": [
      {
        "url": "http://127.0.0.1:59767/gate.js",
        "at": 435.89999997615814,
        "ok": true,
        "error": null,
        "own": false,
        "ctxId": 1,
        "ctxCreatedAt": 43.69999998807907,
        "ctxState": "running"
      },
      {
        "url": "http://127.0.0.1:59767/gate.js",
        "at": 1000,
        "ok": true,
        "error": null,
        "own": false,
        "ctxId": 4,
        "ctxCreatedAt": 833.1999999880791,
        "ctxState": "running"
      }
    ],
    "errors": []
  },
  "rejoin2Info": {
    "hasTrack": true,
    "trackId": "3afe3b80-20f4-4e86-9343-144616853fc8",
    "readyState": "live",
    "hasProcessor": true,
    "hasGate": true,
    "gateIsWorklet": true,
    "gateInputs": 1,
    "gateOutputs": 1,
    "filterType": "highpass",
    "highpass": 65,
    "processors": 1,
    "voiceMeters": 1,
    "inputCtxNull": false,
    "inputCtxState": "running",
    "inputContextId": 7,
    "outputState": "closed",
    "outputCreateCount": 2,
    "outputCloseCount": 2,
    "activeRoutes": 0,
    "domAudios": 0,
    "roomHidden": false,
    "tracksKeys": [
      "mic"
    ],
    "micButtonText": "静音",
    "toast": {
      "text": "",
      "hidden": true
    },
    "gateCalls": [
      {
        "url": "http://127.0.0.1:59767/gate.js",
        "at": 435.89999997615814,
        "ok": true,
        "error": null,
        "own": false,
        "ctxId": 1,
        "ctxCreatedAt": 43.69999998807907,
        "ctxState": "running"
      },
      {
        "url": "http://127.0.0.1:59767/gate.js",
        "at": 1000,
        "ok": true,
        "error": null,
        "own": false,
        "ctxId": 4,
        "ctxCreatedAt": 833.1999999880791,
        "ctxState": "running"
      },
      {
        "url": "http://127.0.0.1:59767/gate.js",
        "at": 1764.699999988079,
        "ok": true,
        "error": null,
        "own": false,
        "ctxId": 7,
        "ctxCreatedAt": 1599.2999999821186,
        "ctxState": "running"
      }
    ],
    "addModuleCalls": [
      {
        "url": "http://127.0.0.1:59767/gate.js",
        "at": 435.89999997615814,
        "ok": true,
        "error": null,
        "own": false,
        "ctxId": 1,
        "ctxCreatedAt": 43.69999998807907,
        "ctxState": "running"
      },
      {
        "url": "http://127.0.0.1:59767/gate.js",
        "at": 1000,
        "ok": true,
        "error": null,
        "own": false,
        "ctxId": 4,
        "ctxCreatedAt": 833.1999999880791,
        "ctxState": "running"
      },
      {
        "url": "http://127.0.0.1:59767/gate.js",
        "at": 1764.699999988079,
        "ok": true,
        "error": null,
        "own": false,
        "ctxId": 7,
        "ctxCreatedAt": 1599.2999999821186,
        "ctxState": "running"
      }
    ],
    "appContextsAlive": [
      "closed",
      "closed",
      "closed",
      "closed",
      "running"
    ],
    "contexts": [
      {
        "id": 1,
        "own": false,
        "state": "closed"
      },
      {
        "id": 2,
        "own": true,
        "state": "closed"
      },
      {
        "id": 3,
        "own": false,
        "state": "closed"
      },
      {
        "id": 4,
        "own": false,
        "state": "closed"
      },
      {
        "id": 5,
        "own": true,
        "state": "closed"
      },
      {
        "id": 6,
        "own": false,
        "state": "closed"
      },
      {
        "id": 7,
        "own": false,
        "state": "running"
      }
    ],
    "errors": []
  },
  "leftAfterRejoin2": {
    "room": true,
    "outputState": "closed",
    "outputCreateCount": 3,
    "outputCloseCount": 3,
    "debugOutputCtxNull": true,
    "inputCtxNull": true,
    "processors": 0,
    "tracksKeys": [],
    "tracksMic": null,
    "tracksSound": null,
    "domAudios": 0,
    "voiceMeters": 0,
    "appContextsAlive": [
      "closed",
      "closed",
      "closed",
      "closed",
      "closed",
      "closed"
    ],
    "nonClosedAppContexts": 0,
    "gateCalls": [
      {
        "url": "http://127.0.0.1:59767/gate.js",
        "at": 435.89999997615814,
        "ok": true,
        "error": null,
        "own": false,
        "ctxId": 1,
        "ctxCreatedAt": 43.69999998807907,
        "ctxState": "running"
      },
      {
        "url": "http://127.0.0.1:59767/gate.js",
        "at": 1000,
        "ok": true,
        "error": null,
        "own": false,
        "ctxId": 4,
        "ctxCreatedAt": 833.1999999880791,
        "ctxState": "running"
      },
      {
        "url": "http://127.0.0.1:59767/gate.js",
        "at": 1764.699999988079,
        "ok": true,
        "error": null,
        "own": false,
        "ctxId": 7,
        "ctxCreatedAt": 1599.2999999821186,
        "ctxState": "running"
      }
    ],
    "errors": []
  }
}
```

</details>

## multi-talker

**8 路高电平合成远端语音同时播放（amp 0.30–0.34、成员音量 200%）：master limiter 输出峰值<1.0、限幅显著介入、RMS>0.02 可听（真实 Analyser 接 bus 与 limiter 输出）** · 状态：✅ PASS · 耗时 4.5s

- 分类标签：真实 Chrome 中执行（真实 app.js 多路路由/共享 bus/DynamicsCompressor、真实 AnalyserNode 同时采样 bus 输入与 limiter 输出）；合成音频（8 条不同频率、高电平 oscillator→MediaStreamDestination 远端音轨）；页面内 attachTone/setAudioGain + 清除 15s 媒体 watchdog（无 SFU）；无故障注入
- 备注：测量点：QA AnalyserNode 分别接 audioBus 输出（limiter 输入，pre）、audioLimiter 输出（limiter 后）与最终进入 outputCtx.destination 的 master 输出节点（post/final；修复后为 outputGuard WaveShaper），各自经 0 增益节点到 destination（静音支路、不改应用路由）；同一时刻采样 2048 点窗口，重复 16ms，窗口 0.8–1.3s。
- 备注：历史对照：加入 outputGuard 之前，同场景 limiter 输出峰值 1.1626（稳态也过冲）→ 最终断言改为测 guard 最终输出，并保留 limiter 后过冲值作为证据；未放宽 <1.0 断言。
- 备注：均为合成音轨（不同频率正弦，幅度 0.30–0.34，成员音量 200%）；不代表真人语音/真实 SFU 混音，但经过真实应用路由、bus 与 DynamicsCompressor。

| 断言 | 结果 | 实测 | 期望/范围 |
|---|---|---|---|
| ✅ QA Analyser 成功接入 master bus 输入与 audioLimiter 输出（零增益支路，不改应用路由） | pass | `true` |  · {"ok":true,"sampleRate":48000,"finalSource":"WaveShaperNode","finalIsLimiter":false,"outputGuardPresent":true,"outputGuardType":"WaveShaperNode","finalNodeIsGuard":true,"limiter":{"threshold":-6,"knee":6,"ratio":12,"attack":0.0020000000949949026,"release":0.18000000715255737}} |
| ✅ 8 条远端路由同时活跃、8 个路由 Gain、8 个 StreamSource、无 MediaElementSource、全部 ok | pass | `true` |  · {"active":8,"gains":8,"sources":8,"summary":"ok","sample":[{"peerId":"qa-mt-0","level":2,"targetGain":2,"gainNodeValue":2,"anchorPaused":false,"anchorMuted":true,"reason":"ok"},{"peerId":"qa-mt-1","level":2,"targetGain":2,"gainNodeValue":2,"anchorPaused":false,"anchorMuted":true,"reason":"ok"}]} |
| ✅ 8 名成员均设置 200% 成员音量（route level=2、targetGain=2、GainNode≈2） | pass | `true` |  · [{"peerId":"qa-mt-0","level":2,"trackId":"e09b3b3d-945e-4e31-9f04-4111a098d77f","routeLevel":2},{"peerId":"qa-mt-1","level":2,"trackId":"03505892-8f39-4268-8472-2a9d9e1c4449","routeLevel":2},{"peerId":"qa-mt-2","level":2,"trackId":"5f916682-a09b-45fc-adb8-cfe2001c84a3","routeLevel":2}] |
| ✅ 无母带保护的理论叠加峰值 > 1.2（8 路 amp 0.30–0.34 × Gain 2，无保护会超过满刻度） | pass | `true` |  · 理论相干峰值≈5.08，实测 limiter 前峰值=4.2434 |
| ✅ limiter 前（bus 输出）确实是高电平混音：实测峰值 > 1.0 且 RMS > 0.5 | pass | `true` |  · prePeak=4.2434（理论≈5.08），preRms=1.2733（理论不相关≈1.27） |
| ✅ 最终安全级已接入 destination：最终输出节点不是 limiter 而是后级 guard（WaveShaper） | pass | `true` |  · {"finalSource":"WaveShaperNode","finalIsLimiter":false,"outputGuardPresent":true,"finalNodeIsGuard":true,"debugKeys":["outputCtx","audioBus","audioLimiter","outputGuard","audioOutputGuard","routes","history","diagnostics","stats","diagnosticsFull"]} |
| ✅ 【硬断言】最终 guard 输出峰值 < 1.0（无硬削波/爆音） | pass | `0.9229` | [-∞, 1] · finalPeak=0.9229；三个采样窗口=[0.923, 0.922, 0.922]；limiter 后峰值=[1.156, 1.156, 1.156] |
| ✅ 【硬断言・更严】最终 guard 输出峰值 < 0.99（验证 ≤0.98 渐近上限生效） | pass | `0.9229` | [-∞, 0.99] · finalPeak=0.92292 |
| ✅ 最终输出确实可听且未被压成静音：RMS > 0.02 | pass | `0.4422` | [0.02, +∞] · finalRms=0.4422 |
| ✅ 最终输出 RMS 仍保有可用响度（> 0.1） | pass | `0.4422` | [0.1, +∞] · finalRms=0.4422 |
| ✅ guard 确实压低了 limiter 过冲：limiter 输出峰值 > 0.99（原过冲仍在证据中）且最终峰值 < limiter 输出峰值 | pass | `true` |  · limiterPeak=1.1560 → finalPeak=0.9229（guard 降低 0.2331） |
| ✅ 主 limiter 确实介入：limiter 输出峰值相对输入下降 ≥ 25%，limiter 输出 RMS 相对输入下降 ≥ 25% | pass | `true` |  · limiterPeakRatio=0.272（4.243→1.156），limiterRmsRatio=0.354（1.273→0.451） |
| ✅ 母带保护整体显著：最终峰值 < 无保护理论相干峰值的 50%，最终 RMS < 无保护理论 RMS 的 75% | pass | `true` |  · finalPeak/theoreticalPeak=0.182（5.08→0.923），finalRms/theoreticalRms=0.348（1.271→0.442） |
| ✅ limiter 实际增益衰减为负（DynamicsCompressor.reduction 最小值 < -1 dB） | pass | `true` |  · minReduction=-14.101414680480957 dB |
| ✅ master limiter 为真实 DynamicsCompressorNode（参数随应用当前配置记录在 evidence；不固定旧调参） | pass | `true` |  · {"limiter":{"threshold":-6,"knee":6,"ratio":12,"attack":0.0020000000949949026,"release":0.18000000715255737},"postSource":"WaveShaperNode","finalIsLimiter":false,"guardDiag":{"present":true,"type":"WaveShaperNode"}} |

<details><summary>证据数据（JSON 摘要，完整见结果 JSON）</summary>

```json
{
  "tap": {
    "ok": true,
    "sampleRate": 48000,
    "finalSource": "WaveShaperNode",
    "finalIsLimiter": false,
    "outputGuardPresent": true,
    "outputGuardType": "WaveShaperNode",
    "finalNodeIsGuard": true,
    "limiter": {
      "threshold": -6,
      "knee": 6,
      "ratio": 12,
      "attack": 0.0020000000949949026,
      "release": 0.18000000715255737
    }
  },
  "setup": {
    "voices": [
      {
        "peerId": "qa-mt-0",
        "freq": 220,
        "amp": 0.32
      },
      {
        "peerId": "qa-mt-1",
        "freq": 247,
        "amp": 0.31
      },
      {
        "peerId": "qa-mt-2",
        "freq": 277,
        "amp": 0.33
      },
      {
        "peerId": "qa-mt-3",
        "freq": 294,
        "amp": 0.3
      },
      {
        "peerId": "qa-mt-4",
        "freq": 330,
        "amp": 0.34
      },
      {
        "peerId": "qa-mt-5",
        "freq": 349,
        "amp": 0.31
      },
      {
        "peerId": "qa-mt-6",
        "freq": 392,
        "amp": 0.33
      },
      {
        "peerId": "qa-mt-7",
        "freq": 440,
        "amp": 0.3
      }
    ],
    "members": [
      {
        "peerId": "qa-mt-0",
        "level": 2,
        "trackId": "e09b3b3d-945e-4e31-9f04-4111a098d77f",
        "routeLevel": 2
      },
      {
        "peerId": "qa-mt-1",
        "level": 2,
        "trackId": "03505892-8f39-4268-8472-2a9d9e1c4449",
        "routeLevel": 2
      },
      {
        "peerId": "qa-mt-2",
        "level": 2,
        "trackId": "5f916682-a09b-45fc-adb8-cfe2001c84a3",
        "routeLevel": 2
      },
      {
        "peerId": "qa-mt-3",
        "level": 2,
        "trackId": "40ba4eed-d43f-4c54-821e-ca38b799b505",
        "routeLevel": 2
      },
      {
        "peerId": "qa-mt-4",
        "level": 2,
        "trackId": "adde53cd-c0f0-4c00-a340-af10afbece0b",
        "routeLevel": 2
      },
      {
        "peerId": "qa-mt-5",
        "level": 2,
        "trackId": "9f144e07-da6f-4981-b2e5-a42212598124",
        "routeLevel": 2
      },
      {
        "peerId": "qa-mt-6",
        "level": 2,
        "trackId": "d2a4766d-243a-4f4c-a407-d58d7e26d8a8",
        "routeLevel": 2
      },
      {
        "peerId": "qa-mt-7",
        "level": 2,
        "trackId": "bf6d80f7-82b3-49be-85d6-56fabf7e952b",
        "routeLevel": 2
      }
    ]
  },
  "diag": {
    "activeRoutes": 8,
    "gains": 8,
    "streamSources": 8,
    "summary": "ok",
    "output": {
      "state": "running",
      "limiter": {
        "threshold": -6,
        "knee": 6,
        "ratio": 12,
        "attack": 0.0020000000949949026,
        "release": 0.18000000715255737
      },
      "busGain": 1,
      "outputKeys": [
        "exists",
        "state",
        "contextState",
        "closed",
        "latencyHint",
        "autoplayBlocked",
        "sampleRate",
        "baseLatency",
        "outputLatency",
        "sinkSupported",
        "sink",
        "requestedSink",
        "appliedSink",
        "sinkId",
        "sinkError",
        "sinkErrors",
        "sinkEvents",
        "createCount",
        "closeCount",
        "resumeAttempts",
        "resumeFailures",
        "resumeError",
        "stateEvents",
        "lastStateChangeAt",
        "lastSuspendedAt",
        "guard",
        "bus",
        "error"
      ],
      "guardDiag": {
        "exists": true,
        "knee": 0.7,
        "ceiling": 0.98,
        "transparentBelow": 0.7,
        "oversample": "2x",
        "curveSize": 8193,
        "curveLength": 8193,
        "endpoint": 0.9211996793746948,
        "channelCount": 2,
        "channelCountMode": "max"
      }
    },
    "debugKeys": [
      "outputCtx",
      "audioBus",
      "audioLimiter",
      "outputGuard",
      "audioOutputGuard",
      "routes",
      "history",
      "diagnostics",
      "stats",
      "diagnosticsFull"
    ],
    "outputGuard": {
      "present": true,
      "type": "WaveShaperNode"
    },
    "routes": [
      {
        "peerId": "qa-mt-0",
        "level": 2,
        "targetGain": 2,
        "gainNodeValue": 2,
        "anchorPaused": false,
        "anchorMuted": true,
        "reason": "ok"
      },
      {
        "peerId": "qa-mt-1",
        "level": 2,
        "targetGain": 2,
        "gainNodeValue": 2,
        "anchorPaused": false,
        "anchorMuted": true,
        "reason": "ok"
      },
      {
        "peerId": "qa-mt-2",
        "level": 2,
        "targetGain": 2,
        "gainNodeValue": 2,
        "anchorPaused": false,
        "anchorMuted": true,
        "reason": "ok"
      },
      {
        "peerId": "qa-mt-3",
        "level": 2,
        "targetGain": 2,
        "gainNodeValue": 2,
        "anchorPaused": false,
        "anchorMuted": true,
        "reason": "ok"
      },
      {
        "peerId": "qa-mt-4",
        "level": 2,
        "targetGain": 2,
        "gainNodeValue": 2,
        "anchorPaused": false,
        "anchorMuted": true,
        "reason": "ok"
      },
      {
        "peerId": "qa-mt-5",
        "level": 2,
        "targetGain": 2,
        "gainNodeValue": 2,
        "anchorPaused": false,
        "anchorMuted": true,
        "reason": "ok"
      },
      {
        "peerId": "qa-mt-6",
        "level": 2,
        "targetGain": 2,
        "gainNodeValue": 2,
        "anchorPaused": false,
        "anchorMuted": true,
        "reason": "ok"
      },
      {
        "peerId": "qa-mt-7",
        "level": 2,
        "targetGain": 2,
        "gainNodeValue": 2,
        "anchorPaused": false,
        "anchorMuted": true,
        "reason": "ok"
      }
    ]
  },
  "windows": {
    "onset": {
      "ms": 1309,
      "samples": 147456,
      "prePeak": 4.243359088897705,
      "preRms": 1.25267640658045,
      "limiterPeak": 1.1560018062591553,
      "limiterRms": 0.44973518133365387,
      "finalPeak": 0.9229196906089783,
      "finalRms": 0.44159083307190095,
      "postPeak": 0.9229196906089783,
      "postRms": 0.44159083307190095,
      "limiterPeakRatio": 0.2724261091369124,
      "limiterRmsRatio": 0.35901943947466747,
      "finalPeakRatio": 0.2174974286347104,
      "finalRmsRatio": 0.3525178815152697,
      "limiterReductionDbMin": -14.101240158081055,
      "prePeakAtMs": 156,
      "finalPeakAtMs": 41,
      "finalSource": "WaveShaperNode",
      "contextState": "running"
    },
    "steady": {
      "ms": 1314,
      "samples": 163840,
      "prePeak": 4.150208473205566,
      "preRms": 1.2732775543369863,
      "limiterPeak": 1.155799388885498,
      "limiterRms": 0.4507822568103127,
      "finalPeak": 0.9215599298477173,
      "finalRms": 0.4421746670564224,
      "postPeak": 0.9215599298477173,
      "postRms": 0.4421746670564224,
      "limiterPeakRatio": 0.2784918869371335,
      "limiterRmsRatio": 0.3540329877605055,
      "finalPeakRatio": 0.2220514790515852,
      "finalRmsRatio": 0.3472728043860547,
      "limiterReductionDbMin": -14.101414680480957,
      "prePeakAtMs": 622,
      "finalPeakAtMs": 0,
      "finalSource": "WaveShaperNode",
      "contextState": "running"
    },
    "later": {
      "ms": 808,
      "samples": 100352,
      "prePeak": 4.150312423706055,
      "preRms": 1.268901043915286,
      "limiterPeak": 1.1557985544204712,
      "limiterRms": 0.4487723663017581,
      "finalPeak": 0.9215576648712158,
      "finalRms": 0.4398877833066428,
      "postPeak": 0.9215576648712158,
      "postRms": 0.4398877833066428,
      "limiterPeakRatio": 0.27848471064941943,
      "limiterRmsRatio": 0.3536701056821882,
      "finalPeakRatio": 0.22204537171886052,
      "finalRmsRatio": 0.3466683122502108,
      "limiterReductionDbMin": -14.072463035583496,
      "prePeakAtMs": 115,
      "finalPeakAtMs": 446,
      "finalSource": "WaveShaperNode",
      "contextState": "running"
    }
  },
  "summary": {
    "voices": 8,
    "amps": [
      0.32,
      0.31,
      0.33,
      0.3,
      0.34,
      0.31,
      0.33,
      0.3
    ],
    "freqs": [
      220,
      247,
      277,
      294,
      330,
      349,
      392,
      440
    ],
    "routeGain": 2,
    "theoreticalCoherentPeak": 5.08,
    "theoreticalUncorrelatedRms": 1.271,
    "prePeak": 4.2434,
    "preRms": 1.2733,
    "limiterPeak": 1.156,
    "limiterRms": 0.4508,
    "finalPeak": 0.9229,
    "finalRms": 0.4422,
    "limiterPeakRatio": 0.272,
    "limiterRmsRatio": 0.354,
    "finalPeakRatio": 0.217,
    "finalRmsRatio": 0.347,
    "guardActive": true,
    "finalSource": "WaveShaperNode",
    "finalIsLimiter": false,
    "outputGuardPresent": true,
    "finalNodeIsGuard": true,
    "limiterReductionDbMin": -14.101414680480957,
    "limiter": {
      "threshold": -6,
      "knee": 6,
      "ratio": 12,
      "attack": 0.0020000000949949026,
      "release": 0.18000000715255737
    },
    "outputGuardDiag": {
      "present": true,
      "type": "WaveShaperNode"
    },
    "windows": [
      {
        "ms": 1309,
        "prePeak": 4.2434,
        "preRms": 1.2527,
        "limiterPeak": 1.156,
        "limiterRms": 0.4497,
        "finalPeak": 0.9229,
        "finalRms": 0.4416,
        "reductionDb": -14.101240158081055
      },
      {
        "ms": 1314,
        "prePeak": 4.1502,
        "preRms": 1.2733,
        "limiterPeak": 1.1558,
        "limiterRms": 0.4508,
        "finalPeak": 0.9216,
        "finalRms": 0.4422,
        "reductionDb": -14.101414680480957
      },
      {
        "ms": 808,
        "prePeak": 4.1503,
        "preRms": 1.2689,
        "limiterPeak": 1.1558,
        "limiterRms": 0.4488,
        "finalPeak": 0.9216,
        "finalRms": 0.4399,
        "reductionDb": -14.072463035583496
      }
    ]
  }
}
```

</details>

## five-mics

**5 人房间复现（本机开麦 + 4 路远端全开麦、全员 200%）：每路远端仅 1 个路由 Source、无重复 SpeechMeter Source；说话高亮与 200% 播放仍正常** · 状态：✅ PASS · 耗时 5.0s

- 分类标签：真实 Chrome 中执行（真实 app.js 统一路由、真实 AnalyserNode、真实 fake 麦克风输入处理器）；合成音频（4 条 WebAudio oscillator→MediaStreamDestination 远端麦克风轨；1 路说话 + 3 路近静音开麦）；页面内 receive/attach + 真实 #mic 点击 + 清除 15s 媒体 watchdog（本地信令桩，无 SFU）；无故障注入
- 备注：复现场景：5 人房间 = 本机 + 4 个远端成员；5 个麦全开；4 路远端均设 200% 音量；仅 1 人说话（amp 0.25），其余 3 路开麦但近静音（amp 0.0001）。
- 备注：根因对照：v15-beta1 同场景会为每个远端 mic 额外调用 createMediaStreamSource 做 SpeechMeter（4 条重复源，且与本机输入/输出跨 AudioContext）；v14 还叠加 createMediaElementSource 用于 >100% 音量。本修复让说话高亮复用路由 Source 的 Analyser，并移除本机 meter 的二次 Source。
- 备注：本组验证的是客户端音频图与真实信号输出；无 SFU 应答，不能替代线上 5 人真实 SFU/网络/声卡验收。

| 断言 | 结果 | 实测 | 期望/范围 |
|---|---|---|---|
| ✅ QA Analyser 成功接入 master bus/limiter/final 输出（零增益支路，不改应用路由） | pass | `true` |  · {"ok":true,"sampleRate":48000,"finalSource":"WaveShaperNode","finalIsLimiter":false,"outputGuardPresent":true,"outputGuardType":"WaveShaperNode","finalNodeIsGuard":true,"limiter":{"threshold":-6,"knee":6,"ratio":12,"attack":0.0020000000949949026,"release":0.18000000715255737}} |
| ✅ 5 人场景：本机开麦 + 4 路远端麦克风全部开麦（route=4，全部 ok，200%） | pass | `true` |  · {"activeRoutes":4,"summary":"ok","peers":[{"id":"qa-five-0","mic":true,"level":2,"gain":null},{"id":"qa-five-1","mic":true,"level":2,"gain":null},{"id":"qa-five-2","mic":true,"level":2,"gain":null},{"id":"qa-five-3","mic":true,"level":2,"gain":null}]} |
| ✅ 本机麦克风与输入处理器已开：5 人中 5 个麦都开着 | pass | `true` |  · {"peerId":"qa-self","micOn":true,"micLive":"live","trackId":"84ff8af6-fe95-4b35-9486-92e59654b3a9","rawTrackId":"a1c5bc44-2ae3-4b6d-814c-db2cc15d9496","speaking":false,"talkClass":false,"stopMeter":true,"processorReady":true} |
| ✅ 【核心回归】4 路远端音轨每路只有 1 个 App MediaStreamSource，且就是路由 Source；旧 speechMeter 重复源=0 | pass | `true` |  · [{"trackId":"6b9add0f-009f-479d-8c31-85cd3e4e7a89","sources":1,"liveSources":1,"routeSources":1,"meterSources":0,"kinds":["stream"]},{"trackId":"fbdcabaa-e2f7-45f0-a887-667b5aa5e770","sources":1,"liveSources":1,"routeSources":1,"meterSources":0,"kinds":["stream"]},{"trackId":"13183178-3102-4cfa-a45e-33d198945123","sources":1,"liveSources":1,"routeSources":1,"meterSources":0,"kinds":["stream"]},{"trackId":"15fd7ab4-f7f5-45af-aae9-caee2e0dae0e","sources":1,"liveSources":1,"routeSources":1,"meterSources":0,"kinds":["stream"]}] |
| ✅ 全房间 App MediaStreamSource 总数=5（4 路由 + 1 本机输入采集），对照 v15-beta1 会多出 4 个远端 SpeechMeter Source | pass | `5` | `5` |
| ✅ 非路由 App Source 仅 1 个：本机麦克风采集输入（不是远端电平表） | pass | `1` | `1` |
| ✅ 本机 outgoing mic track 上无任何二次 MediaStreamSource（自身上榜电平走已有输入节点） | pass | `0` | `0` |
| ✅ 本机输入说话电平表存在且处理器仍为真实 AudioWorklet gate（未破坏输入链） | pass | `true` |  · {"stopMeter":true,"processorReady":true,"speaking":false} |
| ✅ 4 路远端均复用路由 Source 上的 Analyser（同一 outputCtx），且都是 MediaStreamAudioSourceNode；共享总线限幅仍在 | pass | `true` |  · {"peers":[{"id":"qa-five-0","analyser":true,"streamSource":true,"stopMeter":true},{"id":"qa-five-1","analyser":true,"streamSource":true,"stopMeter":true},{"id":"qa-five-2","analyser":true,"streamSource":true,"stopMeter":true},{"id":"qa-five-3","analyser":true,"streamSource":true,"stopMeter":true}],"mediaElementSources":0} |
| ✅ 说话高亮仍工作：说话者 speaking=true 且 tile.talk=true | pass | `true` |  · {"peerId":"qa-five-0","mic":true,"level":2,"speaking":true,"talk":true,"stopMeter":true,"routeLevel":2,"targetGain":2,"gainNodeValue":null,"hasSpeechAnalyser":true,"routeSourceIsStream":true,"anchorPaused":false,"anchorMuted":true,"trackId":"6b9add0f-009f-479d-8c31-85cd3e4e7a89"} |
| ✅ 其余 3 路“开麦但不说话”的远端不被误判为说话（speaking=false / 无 talk） | pass | `true` |  · [{"peerId":"qa-five-1","mic":true,"level":2,"speaking":false,"talk":false,"stopMeter":true,"routeLevel":2,"targetGain":2,"gainNodeValue":null,"hasSpeechAnalyser":true,"routeSourceIsStream":true,"anchorPaused":false,"anchorMuted":true,"trackId":"fbdcabaa-e2f7-45f0-a887-667b5aa5e770"},{"peerId":"qa-five-2","mic":true,"level":2,"speaking":false,"talk":false,"stopMeter":true,"routeLevel":2,"targetGain":2,"gainNodeValue":null,"hasSpeechAnalyser":true,"routeSourceIsStream":true,"anchorPaused":false,"anchorMuted":true,"trackId":"13183178-3102-4cfa-a45e-33d198945123"},{"peerId":"qa-five-3","mic":true,"level":2,"speaking":false,"talk":false,"stopMeter":true,"routeLevel":2,"targetGain":2,"gainNodeValue":null,"hasSpeechAnalyser":true,"routeSourceIsStream":true,"anchorPaused":false,"anchorMuted":true,"trackId":"15fd7ab4-f7f5-45af-aae9-caee2e0dae0e"}] |
| ✅ 说话者静音后高亮清除，且路由仍保留（member mute 语义不变） | pass | `true` |  · {"mic":false,"speaking":false,"talkClass":false,"routeStillActive":true,"activeRoutes":4} |
| ✅ 真实 master 输出可听：3 个窗口最终 RMS 均 > 0.02，说话者 200% 播放未被重复源拖成静音 | pass | `true` |  · RMS=0.4521, 0.452, 0.4522 |
| ✅ 【硬断言】最终输出峰值 < 1.0（无削波/爆音） | pass | `0.6396` | [-∞, 1] · finalPeak=0.6396（理论单路 0.25×2≈0.5）；limiter minReduction=-1.0221409797668457 dB |
| ✅ 无未捕获页面/应用错误 | pass | `0` | `0` |

<details><summary>证据数据（JSON 摘要，完整见结果 JSON）</summary>

```json
{
  "setup": {
    "voices": [
      {
        "peerId": "qa-five-0",
        "toneId": "tone-1",
        "trackId": "6b9add0f-009f-479d-8c31-85cd3e4e7a89",
        "freq": 220,
        "amp": 0.25
      },
      {
        "peerId": "qa-five-1",
        "toneId": "tone-2",
        "trackId": "fbdcabaa-e2f7-45f0-a887-667b5aa5e770",
        "freq": 330,
        "amp": 0.0001
      },
      {
        "peerId": "qa-five-2",
        "toneId": "tone-3",
        "trackId": "13183178-3102-4cfa-a45e-33d198945123",
        "freq": 440,
        "amp": 0.0001
      },
      {
        "peerId": "qa-five-3",
        "toneId": "tone-4",
        "trackId": "15fd7ab4-f7f5-45af-aae9-caee2e0dae0e",
        "freq": 550,
        "amp": 0.0001
      }
    ],
    "self": {
      "peerId": "qa-self",
      "trackId": "84ff8af6-fe95-4b35-9486-92e59654b3a9",
      "rawTrackId": "a1c5bc44-2ae3-4b6d-814c-db2cc15d9496",
      "processorReady": true,
      "gateNode": true
    }
  },
  "tap": {
    "ok": true,
    "sampleRate": 48000,
    "finalSource": "WaveShaperNode",
    "finalIsLimiter": false,
    "outputGuardPresent": true,
    "outputGuardType": "WaveShaperNode",
    "finalNodeIsGuard": true,
    "limiter": {
      "threshold": -6,
      "knee": 6,
      "ratio": 12,
      "attack": 0.0020000000949949026,
      "release": 0.18000000715255737
    }
  },
  "windows": [
    {
      "ms": 911,
      "prePeak": 0.5003,
      "finalPeak": 0.6396,
      "finalRms": 0.4521,
      "limiterReductionDbMin": -1.0221409797668457
    },
    {
      "ms": 907,
      "prePeak": 0.5003,
      "finalPeak": 0.6396,
      "finalRms": 0.452,
      "limiterReductionDbMin": -0.03270334377884865
    },
    {
      "ms": 702,
      "prePeak": 0.5003,
      "finalPeak": 0.6396,
      "finalRms": 0.4522,
      "limiterReductionDbMin": -0.001172006712295115
    }
  ],
  "facts": {
    "diag": {
      "activeRoutes": 4,
      "gains": 4,
      "streamSources": 4,
      "mediaElementSources": 0,
      "summary": "ok",
      "output": "running",
      "routes": [
        {
          "peerId": "qa-five-0",
          "level": 2,
          "targetGain": 2,
          "gainNodeValue": 2,
          "anchorPaused": false,
          "anchorMuted": true,
          "reason": "ok"
        },
        {
          "peerId": "qa-five-1",
          "level": 2,
          "targetGain": 2,
          "gainNodeValue": 2,
          "anchorPaused": false,
          "anchorMuted": true,
          "reason": "ok"
        },
        {
          "peerId": "qa-five-2",
          "level": 2,
          "targetGain": 2,
          "gainNodeValue": 2,
          "anchorPaused": false,
          "anchorMuted": true,
          "reason": "ok"
        },
        {
          "peerId": "qa-five-3",
          "level": 2,
          "targetGain": 2,
          "gainNodeValue": 2,
          "anchorPaused": false,
          "anchorMuted": true,
          "reason": "ok"
        }
      ]
    },
    "peers": [
      {
        "peerId": "qa-five-0",
        "mic": true,
        "level": 2,
        "speaking": true,
        "talk": true,
        "stopMeter": true,
        "routeLevel": 2,
        "targetGain": 2,
        "gainNodeValue": null,
        "hasSpeechAnalyser": true,
        "routeSourceIsStream": true,
        "anchorPaused": false,
        "anchorMuted": true,
        "trackId": "6b9add0f-009f-479d-8c31-85cd3e4e7a89"
      },
      {
        "peerId": "qa-five-1",
        "mic": true,
        "level": 2,
        "speaking": false,
        "talk": false,
        "stopMeter": true,
        "routeLevel": 2,
        "targetGain": 2,
        "gainNodeValue": null,
        "hasSpeechAnalyser": true,
        "routeSourceIsStream": true,
        "anchorPaused": false,
        "anchorMuted": true,
        "trackId": "fbdcabaa-e2f7-45f0-a887-667b5aa5e770"
      },
      {
        "peerId": "qa-five-2",
        "mic": true,
        "level": 2,
        "speaking": false,
        "talk": false,
        "stopMeter": true,
        "routeLevel": 2,
        "targetGain": 2,
        "gainNodeValue": null,
        "hasSpeechAnalyser": true,
        "routeSourceIsStream": true,
        "anchorPaused": false,
        "anchorMuted": true,
        "trackId": "13183178-3102-4cfa-a45e-33d198945123"
      },
      {
        "peerId": "qa-five-3",
        "mic": true,
        "level": 2,
        "speaking": false,
        "talk": false,
        "stopMeter": true,
        "routeLevel": 2,
        "targetGain": 2,
        "gainNodeValue": null,
        "hasSpeechAnalyser": true,
        "routeSourceIsStream": true,
        "anchorPaused": false,
        "anchorMuted": true,
        "trackId": "15fd7ab4-f7f5-45af-aae9-caee2e0dae0e"
      }
    ],
    "self": {
      "peerId": "qa-self",
      "micOn": true,
      "micLive": "live",
      "trackId": "84ff8af6-fe95-4b35-9486-92e59654b3a9",
      "rawTrackId": "a1c5bc44-2ae3-4b6d-814c-db2cc15d9496",
      "speaking": false,
      "talkClass": false,
      "stopMeter": true,
      "processorReady": true
    },
    "remote": [
      {
        "trackId": "6b9add0f-009f-479d-8c31-85cd3e4e7a89",
        "sources": 1,
        "liveSources": 1,
        "routeSources": 1,
        "meterSources": 0,
        "kinds": [
          "stream"
        ]
      },
      {
        "trackId": "fbdcabaa-e2f7-45f0-a887-667b5aa5e770",
        "sources": 1,
        "liveSources": 1,
        "routeSources": 1,
        "meterSources": 0,
        "kinds": [
          "stream"
        ]
      },
      {
        "trackId": "13183178-3102-4cfa-a45e-33d198945123",
        "sources": 1,
        "liveSources": 1,
        "routeSources": 1,
        "meterSources": 0,
        "kinds": [
          "stream"
        ]
      },
      {
        "trackId": "15fd7ab4-f7f5-45af-aae9-caee2e0dae0e",
        "sources": 1,
        "liveSources": 1,
        "routeSources": 1,
        "meterSources": 0,
        "kinds": [
          "stream"
        ]
      }
    ],
    "nonRoute": [
      {
        "kind": "stream",
        "hasRouteGain": false,
        "trackIds": [
          "a1c5bc44-2ae3-4b6d-814c-db2cc15d9496"
        ],
        "alive": true,
        "disconnected": false
      }
    ],
    "selfTrackSources": [],
    "audit": {
      "appSourcesCreated": 5,
      "appSourceKinds": {
        "stream": 5
      },
      "counts": {
        "audioContexts": 3,
        "mediaElementSources": 0,
        "mediaStreamSources": 5,
        "mediaStreamDestinations": 5,
        "gains": 12,
        "compressors": 1,
        "analysers": 12,
        "oscillators": 4,
        "connect": 40,
        "disconnect": 0
      },
      "errors": []
    }
  },
  "mutedTalker": {
    "mic": false,
    "speaking": false,
    "talkClass": false,
    "routeStillActive": true,
    "activeRoutes": 4
  }
}
```

</details>

## 未验证 / 不宣称

- 真实蓝牙/USB/耳机等物理输出设备的热插拔、真实 `setSinkId` 硬件切换与真实设备消失：本报告只做了 API 级故障注入（拒绝/设备列表缺失）与本地 Chrome 的 Fake Audio Output 设备。
- 真人 30 人同时通话、真实 SFU 媒体转发、真实网络抖动/丢包：本报告用 30 条合成音轨 + 本地页面内 `attach`/`removePerson` 验证客户端路由与资源释放；信令是本地桩，页面内两个 RTCPeerConnection 仅用于本地 loopback 证据。
- 真实 SFU 远端应答 SDP、Opus stereo=1 协商与共享声音实际码率/声道：发送端 `RTCRtpSender.getParameters()/setParameters()` 的 maxBitrate 是真实 Chrome sender，但服务端未参与；立体声只验证本端能力/SDP 提议/信号路径不变，不宣称已通过 SFU 发送立体声。
- 真实屏幕/系统声音采集（`getDisplayMedia` 实际选窗/系统音）：如使用共享启动路径，仅用假 `getDisplayMedia` 或直接调用 limit(sound) 验证客户端逻辑。
- 真实用户 Chrome（可见窗口、用户扩展、真实声卡、真实已登录配置）：本报告始终使用 `--headless=new`、临时隔离 `--user-data-dir`、`--mute-audio` 与 Fake 设备；未连接任何已有 Chrome 调试端口。

## 复跑

```powershell
node scripts/browser/run-audio-acceptance.mjs --group=all
# 只跑某组（示例）：
node scripts/browser/run-audio-acceptance.mjs --group=routing,diagnostics
# 查看分组：
node scripts/browser/run-audio-acceptance.mjs --list
```

退出码：`0` 全部通过；`1` 断言失败或页面运行错误；`2` 基础设施错误（Chrome/CDP/静态服务/参数）。

