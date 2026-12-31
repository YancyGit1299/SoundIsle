# 网页端音频质量测试版（web-v15-audio-beta1）分析与验收报告

> **后续更新（2026-12-31）**：用户在“5 人全开麦”场景反馈断续/机器人音。复查发现 v15-beta1 的统一播放路由本身可用，但仍保留了为每条远端 mic 另开 `createMediaStreamSource` 的 `speechMeter`，在本场景下形成重复 WebAudio 消费源；v14 另叠加 >100% 音量的 `createMediaElementSource` 路径。该问题已在 **web-v16-audio-fix1** 修复（复用路由/输入节点上的 Analyser，不再新建远端 MediaStreamSource；>100% 音量继续走统一 WebAudio 路由）。本文保留 v15-beta1 的历史分析、验收与边界；**当前修复结论、验证和部署说明以 [v16 报告](web-audio-v16-stutter-fix-report-20261231.md) 为准**。线上 v14 未被 v15 文档操作修改。

日期：2026-12-30（北京时间）。状态：**测试版已完成、已打 Git 标签，尚未替换线上 v14**。本轮按用户要求先做网页端，把网页端 P0/P1 合入同一个测试版一次性验收；Windows 原生端本轮不并入。用户给出的优先级为：原生混音限幅 → 原生 AEC → 设备路由 → 远端诊断 → 系统声音质量 → 自适应抖动缓冲；本轮先完成其中所有**网页端**项，原生项留待下一轮。

## 0. 结论摘要

- **版本基线**：已为当前好版本补建并推送 annotated tag：`web-v14-good-20261230`、`native-rc6-good-20261230`、`good-20261230`。本轮网页改动在独立分支 `test/web-audio-v15`，不覆盖 `main` 和 v14。
- **交付**：统一远端音频路由/释放/设备恢复/诊断；输入门限、压缩/限幅与默认 100% 增益；共享声音 96 kbps；全部合并在一个测试版 `web-v15-audio-beta1`。
- **验收**：Node 回归 **59/59**；真实无头 Chrome 159 验收 **11 组 427/427 断言 + 14/14 安全断言**，退出码 0。
- **关键收益**：默认 100% 可听、200% 实际约 2×、静音真正归零；8 路高电平远端语音最终输出峰值 **0.9216**（<0.99，不再超过满刻度）；30 个合成成员/5 轮 150 路由后节点与上下文可全部回收；离开→重进→再开麦正常；输出设备失效会回退默认并恢复播放。
- **重要边界**：真实蓝牙/USB/耳机声卡切换、真人 30 人、真实 SFU 转发、真实系统声音采集、真实房间回声都未在本次自动化中验收；共享声音立体声端到端未协商成功（现有 SFU/SDP 不含 `stereo=1`），需服务端单独支持，未修改服务器。

## 1. Git 版本管理

仓库：<https://github.com/YancyGit1299/SoundIsle>

| 引用 | 提交 | 用途 |
|---|---|---|
| `web-v14-good-20261230` | `2906d97` | 用户认可的网页 v14 好版本（`share-quality8`） |
| `native-rc6-good-20261230` | `a03a39e` | 原生 `0.2.0-rc.6` 好版本 |
| `good-20261230` | `a03a39e` | 网页 v14 + 原生 rc.6 整体好基线 |
| `test/web-audio-v15` | 见分支最新提交 | 本轮网页音频测试分支 |
| `web-v15-audio-beta1` | 本报告与测试版最终提交 | 整合测试标签，不覆盖 v14 |

分支上的代码提交（同一测试版内的逻辑拆分，不是多个测试版）：

1. `d35d3c8` `feat(web): rebuild speech gate with hysteresis and limiting`：`site/gate.js` + `tests/gate.test.mjs`。
2. `f49c2ae` `feat(web): unify remote audio routing and diagnostics`：`site/app.js`、`site/index.html`、`site/style.css`、`tests/audio-playback.test.mjs`、`tests/audio-diagnostics.test.mjs`、`tests/screen-share.test.mjs`（缓存版本）。
3. `2709767` `test(web): add headless Chrome audio acceptance harness`：`scripts/browser/**`、`tests/browser/**`（测试脚本、README、findings、结果 `.gitignore`）。
4. 后续文档/发布包/最终脱敏结果提交与标签 `web-v15-audio-beta1`。

基线标签与分支都已推送到 `origin`；`main` 在验收通过前保持在 `a03a39e`。仓库不含原始本机日志、临时 Chrome profile、用户截图、`.team` 或大 ZIP。

## 2. 哪些项目值得测（分析与结论）

| 优先级 | 候选 | 为什么值得/不值得 | 本轮处理 |
|---|---|---|---|
| P0 | 远端音频统一路由与节点释放 | 直接对应“连接正常但无声”和长时进出房间泄漏；默认 100% 也走统一链路后，静音、设备与释放必须一起验证。仅查源码的测试会漏掉真实无声 | **已做**：真实 Chrome 信号级 RMS、静音增益、30 路、5 轮 150 路由、GC 堆回收 |
| P0 | 输出设备统一与失效恢复 | 设备切换/蓝牙失效是无声高发区；必须回退默认并恢复已有播放 | **已做**：真实 Chrome Fake Audio Output 切换 + 故障注入 `/devicechange`；真实物理蓝牙/USB 留现场 |
| P0 | 远端音频诊断 | 没有诊断无法区分自动播放、轨道结束、用户静音、设备失效、上下文挂起 | **已做**：可复制诊断文本 + 分类函数 + 设置面板；真实 suspend/track.stop/注入 NotAllowedError |
| P1 | 说话门限、输入压缩/限幅、默认增益 | 对应词尾截断、轻声断续、高增益削波和音量泵动；同时需要避免 2× 增益掩盖问题 | **已做**：真实 AudioWorklet 离线渲染测试 + Node 量化测试；默认 100%，65 Hz 高通 |
| P1 | 共享声音 96 kbps 与立体声保留 | 64 kbps 单声道过闷；96 kbps 码率上限是低风险改动。立体声还受浏览器 SDP 与 SFU 协商限制，不能靠本地改参数假装成功 | **码率已完成**；立体声路径保留并取证，端到端受服务器限制 |
| 补充 | 多人同时说话爆音 | 用户总目标之一；主压缩器不一定是 brickwall，必须测最终输出峰值 | **已做**：8 路远端语音 × 200%，发现压后过冲 1.16，增加安全限幅后最终峰值 0.9216 |
| 补充 | 离房重进后再次开麦 | 本轮新加“离房关闭输入上下文”，需要验证 AudioWorklet 模块在新上下文重新加载 | **已做**：发现并修复 `moduleReady` 跨上下文缓存问题，rejoin 回归 28/28 |
| 后续 | 原生混音软限幅、AEC3/NS/AGC2、自适应抖动、FEC/DTX、系统声音立体声 | 用户已给出完整优先级；需单独真机与多人测试，混入网页测试版会污染归因 | 网页验收通过后下一轮优先做 |
| 后续 | 网页 v14 采集分辨率“恢复一次后卡住”的校验漏洞 | 用户先前反馈过；属于屏幕共享状态机，与本轮音频无关 | 单独修复并加测试，不混入本测试版 |
| 不重复 | 再次上调屏幕共享码率、H.264→VP8 自动回退、强制 90fps | 之前已证明会卡顿或破坏偏好；90fps 本机采集链仅约 71–73fps | 保持 v14 采集策略不变，本轮不改屏幕采集/恢复逻辑 |

## 3. 测试版范围与音频处理链

### 3.1 网页远端音频（`site/app.js`）

实际链路（每个远端语音或共享声音一条 route）：

```text
远端 MediaStream
  ├─ 常驻 muted <audio> 锚点（autoplay/playsInline、volume=1、loop=false）
  │    └─ 仅驱动 Chrome 的 WebRTC 解码器，不直接出声
  └─ MediaStreamAudioSourceNode
       → 每路 GainNode（0–200%，deaf/共享静音/音量 0 时目标增益 0）
       → 共享 bus GainNode
       → DynamicsCompressor（主 limiter：threshold -6 dB，knee 6 dB，ratio 12:1，attack 2 ms，release 180 ms）
       → WaveShaper outputGuard（≤0.70 完全透明；C1 tanh 软膝；渐近 0.98；2× oversample；8193 点曲线）
       → 单个输出 AudioContext（latencyHint:'interactive'）→ 统一 setSinkId → 系统输出
```

- **不使用** `MediaStreamAudioDestinationNode`，不恢复旧“人声增强”二次转流；也**不使用** `createMediaElementSource` 承载远端流（真实 Chrome 159 对 MediaStream 会输出静音，见 §4.1）。
- 默认 100% 也走同一 WebAudio 链路；`<audio>` 锚点始终 muted，`volume=1`，不作为用户静音状态。静音/取消静音全部落到 route GainNode；`onpause` 自愈对 muted 锚点也恢复播放，防止解码停掉。
- `deaf`、共享声音静音、成员音量 0、共享音量 0 分别通过 targetGain/路由增益生效；成员语音与共享声音独立调节，互不影响。
- 成员退出、换轨、离开房间、切换小队时释放：`MediaStreamAudioSourceNode`、每路 `GainNode`、track/element 监听、`audioGains` WeakMap、路由表、`#audios` 锚点与 DOM 行；`speechMeter` 的闭包也清理。仍留房时最后一条远端路由释放后保留共享输出上下文；`leave()`/`pagehide` 关闭输出与输入 AudioContext。
- 输出设备：`outputCtx.setSinkId` 统一控制；`devicechange` 时刷新设备、若所选设备消失则清空选择/提示/记录 `NotFoundError`，回退默认并恢复全部锚点；`setSinkId` 拒绝时先尝试 `setSinkId('')`，保留 `sinkError`/事件历史；上下文 `suspended`/`interrupted` 自愈，必要时显示“开启声音”解锁按钮。
- 共享声音：`AUDIO_BITRATES={mic:32000,sound:96000}`；启动共享后调用 `limit('screen')` 与 `limit('sound')`；远端路径保留多声道（不引入单声道节点）。立体声证据：本地 Opus 能力 `channels=2`、轨道/图节点 2 声道；但本端 `setCodecPreferences` 追加 `stereo=1` 被 Chrome 159 以 `InvalidModificationError` 拒绝并安全回退，Offer SDP 仍为 `opus/48000/2` + `minptime=10;useinbandfec=1`（无 `stereo=1`）。因此本测试版**保留立体声路径但不宣称端到端立体声**；需要服务端 SDP 支持 `stereo=1` 才能让 Chrome 真正发送立体声 Opus（未修改 SFU/协议）。
- 输入侧：输入音量默认 **100%**（HTML、JS 回退、恢复默认；已有保存值保留；范围仍 0–400%）；降噪开启时高通 **65 Hz**、关闭时 20 Hz；默认关闭 AGC，浏览器降噪/回声消除由 `getUserMedia` 约束负责。

### 3.2 说话门限 Worklet（`site/gate.js`）

```text
原始输入（预增益前 20 ms RMS，dBFS）
  → 30 ms 启动噪声校准（门关闭，阈值 ≤ -65 除外）
  → 噪声底估计（关闭且非确认语音时更新；上升 τ80 ms、下降 τ220 ms，夹在 -90..-20 dBFS）
  → 开门阈值 = max(用户阈值, min(噪声底 + 8 dB, -12 dBFS))
     关门阈值 = 开门阈值 - 6 dB
  → 先确认 8 ms，再以 attack τ2 ms 开门；低于关门阈值后保持 80 ms，再以 τ4 ms 释放
  → 预增益（volume 0–400%，默认 100%）
  → 软拐点压缩（-18 dBFS，3:1，knee 6 dB，attack τ5 ms，release τ100 ms，无 makeup）
  → 软限幅（|y|≤0.80 透明，有理软膝渐近上限 0.90）
  → WebRTC 发布
```

- 门限与 `{db,open}` 在**预增益前**判定，所以输入音量从 100% 调到 400% 不会改变门限灵敏度或触发更多噪声；`volume=0` 输出静音但门状态仍按原始输入检测。
- 阈值 `-65 dB` 为旁路（门常开），但仍保留增益、压缩与限幅。
- 已知能量门限边界：安静环境中瞬时 ≥12 dB 的宽带阶跃噪声可能短暂开门；起点高噪、渐变高噪与稳定低噪均被抑制。真实麦克风/房间仍需现场听感确认。

### 3.3 诊断

`audioDiagnostics()` / `audioRouteStats()`（并暴露 `window.soundIsleAudioDebug`）提供：活跃/累计路由、Source/Gain/锚点计数、输出上下文状态/创建关闭次数、sink 请求/应用/错误历史、自动播放解锁状态、每路 readyState/paused/muted、锚点 paused、track readyState/mute/ended、元素与轨道事件计数、play/resume 错误、targetGain/GainNode 值、mute 原因、声道信息、链类型、分类结论与最多 12 条释放历史。设置面板有“远端音频诊断”可刷新/复制；原因码覆盖 `ok/idle/autoplay-blocked/track-ended/track-missing/play-failed/output-closed/output-suspended/output-interrupted/device-failed/user-deafened/share-muted/member-muted/track-muted/chain-failed/paused/loading`。锚点恒 muted 不会被误判为用户静音或元素静音。

## 4. 测试中发现并修复的关键问题

1. **Chrome 159：`MediaElementSource` 对 MediaStream 输出恒静音**。真实无头 Chrome 实测：合成音轨经 `<audio>`→`createMediaElementSource` 的 analyser RMS 为 0.000（元素 `currentTime` 仍前进）；WAV 对照 0.1415；本地 RTCPeerConnection loopback 的真实远端轨道同样 0.000（收到 103 包、`audioLevel≈0.0504`）；改 `createMediaStreamSource`+常驻 muted 锚点后 RMS≈0.0354。故放弃 MediaElementSource 方案，采用 StreamSource+锚点；这是本轮最重要的真实浏览器发现。
2. **离房重进后开麦可能找不到 `speech-gate`**：新增关闭输入 AudioContext 后，原先全局 `moduleReady` 缓存了旧上下文的 `addModule` Promise。改为 `ensureGateModule(ac)` 按上下文缓存/重新加载（失败清缓存可重试），离房同步清理；rejoin 实测 addModule 累计 1→2→3 次、三个不同 ctx 全部成功。
3. **speechMeter Source 泄漏**：生命周期测试暴露旧 `#people` DOM 行仍持有 `p.stopMeter` 闭包，导致 30 个输入 meter Source 在 GC 后残留。`removePerson` 置空 `stopMeter`、清空 peer 映射/DOM 后，最终 GC 的 MediaStreamAudioSourceNode/GainNode/AudioContext 存活均为 0。
4. **多人高增益过冲**：8 路远端语音（amp 0.30–0.34，成员音量 200%）实测主 limiter 前峰值约 4.57–4.88/RMS 1.27，主 limiter 后仍达 **1.16–1.20**（`DynamicsCompressor` 不是 brickwall）。增加 `outputGuard` WaveShaper 后最终输出峰值 **0.9216**、RMS 0.4409（最终干净提交复跑），仍可听且无硬削波。
5. **立体声协商限制**：`setCodecPreferences` 追加 `stereo=1` 被 Chrome 159 拒绝（`InvalidModificationError: Missing codec from codec capabilities`）；已回退原能力并记录 `attempt.applied=false` 与 limitation。路径本身保持 2 声道；未改 SFU，不把本地声道保留当作端到端立体声成功。

## 5. 验收结果

### 5.1 Node 回归

```powershell
node --check site/app.js
node --check site/gate.js
node --check site/performance.js
node --test tests/audio-playback.test.mjs tests/audio-diagnostics.test.mjs tests/gate.test.mjs tests/screen-share.test.mjs tests/capture-switch-logic.test.mjs
```

- 5 个测试文件 **59/59 通过**（含新增 gate 14 项、audio-diagnostics、重写的 audio-playback；原屏幕共享 13 项与采集切换 8 项继续通过）。
- `node --check` 全部通过。

### 5.2 真实无头 Chrome 159（真实浏览器执行 + 合成音频/故障注入）

```powershell
node scripts/browser/run-audio-acceptance.mjs --group=all
```

- 最终运行：`2026-12-30 07:43:20`（北京时间，由 Lead 在干净提交 `1f3aa26` 上复跑确认；工作区干净、无其他代码改动），11 组 **427/427 断言**、安全 **14/14**、退出码 0。
- 结果：`tests/browser/results/summary.json`、`summary.md`（脱敏）；原始本机结果由 `results/.gitignore` 忽略（含临时 profile 路径）。
- 环境：Chrome 159.0.8154.113，`--headless=new`，独立临时 profile，`--mute-audio`，允许自动播放，fake 媒体设备；本地 127.0.0.1 静态服务 + 本地 `/ws` 信令桩；未连接用户 Chrome、未访问生产/SFU/`/stats`。

| 分组 | 断言 | 关键实测 |
|---|---:|---|
| architecture | 13/13 | MediaElementSource+MediaStream RMS=0；StreamSource+muted 锚点=0.0354；WAV 对照 0.1415；本地 P2P loopback 远端轨道 0.0354 |
| routing | 46/46 | 默认 100% 语音/共享声音 RMS≈0.0353；真实图路径含 bus→limiter→WaveShaper→destination；开麦前后 RMS 不中断、锚点 pause 后约 750ms 自愈 |
| volume | 44/44 | 成员 200% → 1.999×、共享 50% → 0.5066×、互不影响；共享静音 RMS=0 且语音仍 2×；deaf 两路 RMS=0 且锚点仍播放；成员 0% 物理静音（reason 仍 ok，见限制） |
| lifecycle | 65/65 | 30 成员同播；5 轮 150 路由：Source 300/300、Gain 155/155、创建=释放 150/150；最终 GC 四类对象存活均 0；离房输出/输入 ctx closed |
| output | 27/27 | 真实切换 Fake Audio Output 1 成功；注入 setSinkId 拒绝→回退默认/清空下拉/toast/device-failed/RMS 仍在；设备消失+devicechange→回退并恢复 |
| diagnostics | 45/45 | 正常/ok、轨道真实 stop→track-ended、合成 mute→track-muted、注入 NotAllowedError→autoplay-blocked+解锁恢复、真实 suspend→output-suspended→自愈；UI/复制/刷新 |
| bitrate | 39/39 | RTCRtpSender：sound=96000、mic=32000；7 档屏幕码率/帧率/fan-out/文字场景不变；2 声道路径无单声道节点；本端 SDP 无 stereo=1，limitation 明确 |
| gate | 50/50 | 词尾 t95/t50/t10/t1=100/103/110/119 ms；轻声 -42 dBFS 开门；低噪 -60/高噪 -40(t=0)/渐变均不误开；-65 直通；400% 热峰 0.8964（<0.95） |
| defaults | 55/55 | HTML/JS 默认 100%/-48 dB/降噪开；fake 麦克风 65→20→65 Hz；保存值保留；恢复默认；缓存/标签/诊断 UI |
| rejoin | 28/28 | leave→rejoin→开麦 ×2：addModule 1→2→3 次、ctxId 1/4/7、AudioWorkletNode/65Hz live、无 InvalidStateError；开麦+远端共享同时运行 |
| multi-talker | 15/15 | 8 路 × 200%：bus 前峰值 4.572/RMS 1.2717 → limiter 后峰值 1.1836/RMS 0.4485（保留过冲证据）→ **guard 后峰值 0.9216/RMS 0.4409**；limiter reduction −14.14 dB |

### 5.3 分类口径

- **真实 Chrome 中执行**：真实 `site/app.js`/`site/gate.js` 页面、WebAudio 图、AnalyserNode 信号测量、真实锚点播放/自愈、真实 `RTCRtpSender` 参数、真实本地 RTCPeerConnection loopback、真实 AudioWorklet、真实 `track.stop()`、真实 `outputCtx.suspend()`、真实 UI 控件。
- **合成音频**：WebAudio oscillator→MediaStreamDestination 作为远端音轨；WAV 对照；合成共享声音；fake 麦克风。
- **故障注入**：`setSinkId` 拒绝；`play()` 抛 NotAllowedError；隐藏设备 + 合成 `devicechange`；合成 track mute/unmute；假 `getDisplayMedia`；直接调用页面内部 `receive/attach/removePerson/limit`；清除 15s 媒体 watchdog（无 SFU）。这些已在报告中标注，**不是真实设备/真人测试**。

## 6. 未验证与已知限制

- **真实蓝牙/USB/耳机/声卡热插拔**：未验证。本机系统输出仅有 HyperX Cloud III（默认）与 AMD HDMI，未做真实 `setSinkId` 硬件切换；自动化使用 Chrome Fake Audio Output 与 API 故障注入。真实设备重连后若选择被清空，会回落到当前/默认输出，需要用户重新选择设备。
- **真实回声测试**：网页端依赖浏览器 `echoCancellation:true`；本次无法在 headless 中做声学回声测量，未做“扬声器外放时队友是否听到回声”的真机验收；原生 AEC/NS/AGC 尚未开始。
- **真人多人/网络**：30 成员与 8 路说话均为合成音轨；真人 30 人、真实 SFU 转发、真实网络抖动/丢包未验证。多人不爆音的结论限于客户端最终输出峰值 <0.99。
- **真实 SFU/码率执行**：96000/32000 仅验证真实 sender `maxBitrate`；服务端是否实际执行、真实系统声音采集和线上实际编码码率未测量。未改 SFU/Nginx/端口，未访问生产 `/stats`。
- **立体声**：端到端未成功；当前 SFU/SDP 未协商 `stereo=1`，客户端尝试被 Chrome 拒绝并安全回退。需要服务端改动与单独验证，不能宣称“共享声音已立体声”。
- **真实自动播放策略/其他浏览器**：测试使用允许自动播放参数，NotAllowedError 为注入；Firefox/Safari 未验证；Chrome 后续版本行为可能影响 StreamSource+锚点方案。
- **诊断语义**：成员/共享音量调到 0% 时 `targetGain=0`、RMS=0，但当前 `reason` 仍为 `ok`（`muteReason` 为空）；deaf/share-muted/member-muted 有独立分类。由“用户音量 0”导致的无声请同时看 `targetGain`/`level`，或后续补一个 `volume-zero` 原因。
- **Gate 限制**：能量型门限无法识别安静环境里突然出现的宽带阶跃噪声；语音恰在开麦后 30 ms 校准窗口内开始会被当作底噪；真实麦克风/房间需听感验收。
- **采集分辨率问题**：用户先前反馈的“720p 恢复一次后卡住”的校验漏洞不在本次音频测试版内，留待单独修复。

## 7. 测试版包与部署/回退

- 分支：`test/web-audio-v15`；标签：`web-v15-audio-beta1`；基线 `main` 不变。
- 包目录：`release/web-v15-audio-beta1/`；压缩包：`release/SoundIsle-Web-v15-audio-beta1.tgz`（68,326 字节，SHA-256 `c201c0806f39acd9e039d0aad8a0930053dadd77c00bc13d75787ec159d029f2`）。
- 包内网页文件与 `site/` 逐字节一致；关键哈希：`app.js` `5c3dfb5d…`、`gate.js` `f21bf0ad…`、`index.html` `1343f561…`、`style.css` `91b0f30d…`。`SHA256SUMS` 11 项已验证；不含 `.team`、私钥、日志、截图、ZIP 或本机用户信息。
- 独立测试部署（不覆盖线上、不重载 Nginx、不重启后端）：
  ```bash
  cd web-v15-audio-beta1
  bash install-beta.sh
  # 目标：https://wwryuyin.online/beta/audio-v15/ （仅新增静态子目录）
  ```
  客户端已把 `gate.js` 改为相对 `app.js` 解析，支持子路径。邀请链接/`servers.js` 仍按同源生产接口工作；测试版没有改后端协议。
- 正式替换脚本 `update-web.sh` 仅作备用：会备份线上根目录、校验、替换、`nginx -t` 并只重载 Nginx；**未执行**，未获确认不要运行。本机当前没有服务器 SSH 凭据，因此测试版尚未自动上线，线上仍是 v14 `share-quality8`。
- 回退：Git 标签 `web-v14-good-20261230`，或服务器已有备份 `/root/wwryuyin.online.before-recover-v8-20261230-043907`；测试版独立子目录可直接删除，不影响线上根目录。

## 8. 下一步建议

1. **先做网页测试版真机验收**：两名真人、真实蓝牙/USB/耳机、真实 SFU；重点听：远端语音是否清楚/不断、开麦不吞远端声、设备切换/断连后恢复、8 人以上高声时无爆音、共享声音 96 kbps 是否更清晰。测试版可从子路径上线或按包部署；需要部署访问方式时再提供。
2. **网页端后续**：真实立体声（需 SFU/SDP 支持 `stereo=1`，单独方案与回滚）；成员音量 0 的分类补强；门限真实麦克风调参；先前采集分辨率恢复校验漏洞修复。
3. **原生端下一轮**（按用户优先级）：混音浮点+软限幅/总线统计 → AEC/NS/AGC（评估可用的纯 Go/可编译方案）→ 设备路由/WASAPI 评估 → 系统声音 96–128 kbps/立体声与失败重试 → 自适应抖动/FEC/DTX。原生端改动另开分支、另打测试标签，不混入本网页测试版。
