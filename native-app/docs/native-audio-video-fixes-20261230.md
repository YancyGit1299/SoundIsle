# 原生端语音播放与视频花屏修复记录（0.2.0-rc.6）

日期：2026-12-30（北京时间）。本文记录 rc.4 的远端语音播放修复和 rc.6 的原生观看端大关键帧修复；当前候选包为 **0.2.0-rc.6**。rc.3 的初始 MVP 验证记录见 [mvp-verification-20261230.md](mvp-verification-20261230.md)。

## 1. 远端语音播放（rc.4）

### 现象与根因

用户反馈原生端听队友说话“一卡一卡”；同时网页端也出现过同类现象，后者单独按网页/发送端问题排查。原生端旧实现的问题：

- `audioIn` 没有抖动缓冲：乱序/重复包直接丢弃，gap 2–3 才做 PLC，更大 gap 不补；
- 混音按 `min(len,960)` 消费并零填，10ms/40ms/60ms Opus 帧或半帧会被切断或错位；
- waveOut 稳态只有约 1–2 块（20–40ms）在途，启动与欠载后没有预缓冲，Go/系统调度抖动容易造成 underrun；
- PLC 请求长度和时钟推进不一致，可能一次丢包注入远长于 20ms 的隐藏音频。

### 改动

- 新增 `app/audio_jitter.go`：每路远端音频独立 100ms、5ms tick 的重排/抖动缓冲；处理序列号回绕、重复/迟到、乱序、开始阶段包重锚定；PLC 严格按上一帧样本数请求（10/20/60/120ms 均有测试）。
- `audioMix` 只在源数据凑满完整 20ms 时消费；未满帧保留到下一次，不再零填。
- waveOut 缓冲改为 8 块、最多 4 块在途；启动/空队列恢复时要求约 40ms 预缓冲，80ms 超时兜底；输入与输出共用同一环形索引，修正 8 缓冲下仍按 6 取模会造成的开麦空洞。
- `--simulate` 的 `gotAudio` 事件增加 `kind`（`mic`/`sound`），本地 SFU 冒烟扩展为“模拟麦克风 + 系统声音”双链路。

### 验证

- `go test -tags soundnative -count=1 ./...`、`go vet -tags soundnative ./...` 通过。覆盖乱序、单包/长丢包、PLC 长度、可变帧长、序列号回绕、开始重锚定、pending 清理、半帧对齐、预缓冲、waveOut 队列计数、真实 libopus PLC 帧长等。
- 本地 SFU（不连接生产）+ 两路 headless `SoundCore --simulate`：麦克风、系统声音各收到 30 帧（`gotAudio` 分 kind），7 项检查全部通过；脚本在 `qa/audio_sfu_smoke.py`，证据 JSON 在 `qa/evidence/audio-fix-20261230/`。
- 真实双人通话中系统声音回声排除、真实设备长时间播放舒适度仍属于现场验收范围；本修复增加了约 100ms 抖动预算和约 40ms 预缓冲，播放延迟会比旧实现略高。

## 2. 原生观看端大关键帧花屏（rc.6）

### 现象与根因

原生客户端观看 1080p60 时，FFplay 窗口出现大面积发黑/缺块；同一路网页观看正常。诊断日志显示 Pion 丢包 0、NACK 0、队列长期偏低，因此问题在本地取帧重组而非网络。

`receiveVideo` 使用 Pion `samplebuilder.New(96, ...)`。`maxLate` 是重组前允许缓冲的 RTP 包数；1080p 关键帧经常超过 96 包，`samplebuilder` 会在关键帧尚未收齐时强制丢弃/切分，导致 H.264 解码缺块。回归测试用一个 180KB IDR（FU-A 拆成 151 个 RTP 包）复现：

- `maxLate=96`：只输出 1 个样本、共 6 字节，完整 IDR 丢失；
- `maxLate=2048`：180,005 字节 IDR 完整还原，加上 6 字节 AUD 共输出 180,011 字节。

### 改动

- 将 `videoSampleBufferPackets` 提高到 **2048**，保留 `WithMaxTimeDelay(130ms)` 的时间约束（大帧不被截断，长时间缺失仍会限时回收）。
- 新增 `app/video_diag.go` 本机观看诊断，默认关闭；只有存在 `VIDEO-DIAG` 标记文件或设置 `SOUNDISLE_VIDEO_LOG=1` 时才启用。记录接收帧数/字节、RTP 时间差、写 FFplay 管道阻塞、Pion 视频丢包/抖动、FFplay 媒体时钟/丢帧/队列和解码错误行。**不录制画面或声音，不上传，不查询线上 `/stats`**。
- 诊断日志中的 `video-large-frame` 可在真实 1080p 流中标记超过 100KB 的大帧，便于确认是否命中旧 96 包上限。

### 实机观察（本机，诊断版 rc.6）

- 一路 1080p60 共享，连续约 61 秒：3088 帧，约 55fps；FFplay 媒体时钟与墙钟差稳定在 **0.23–0.24 秒**；Pion 丢包 0、NACK 0、抖动 <0.5ms；FFplay 解码错误/告警 0 条；`fd` 启动后为 29，之后至 61 秒不再增长。
- 期间遇到一个 **127,140 字节（约 106 个 RTP 包）**的大帧；旧 96 包上限会截断，rc.6 未产生解码错误。抓取的 7 张对局/选牌/商店画面未见此前的大块发黑；原始截图和诊断日志含本机画面/路径信息，只保留在本机 `qa/evidence/video-latency-20261230/`，不提交 Git。
- 另一次 rc.5-diag 约 175 秒的日志中延迟也稳定在约 0.26 秒、Pion 丢包 0；当时仍使用 96 包上限并出现了花屏。之前口头反馈的“2 秒以上延迟”在这两段本机日志中未复现，仍需真实高动态游戏和不同网络下继续验证，不能据此宣称所有 1080p60 延迟问题都已解决。

### 验证

- `TestSampleBuilderLargeFrameNeedsMoreThan96Packets` 锁定 151 包大帧的回归；`TestRTPDeltaMillisHandlesWrap`、`TestSplitDiagLinesHandlesCRLFStatus` 覆盖诊断辅助。
- `python -X utf8 native/build_native.py --tests` 构建通过；`qa/verify_package.py` 对目录与 ZIP 审计通过。
- 本地 SFU 音频冒烟在 rc.6 上重新通过 7 项检查；最终实际系统音量/语音听感仍需用户现场确认。

## 3. 交付与限制

- 当前包：`qa/dist/SoundIsle-Windows-x64-portable-0.2.0-rc.6.zip`，87,496,221 字节，SHA-256 `5ef004794dc5626a07b6548f8f2b6a0b8996086595a3e125c647be9b27e94449`。
- 源码树 SHA-256：`3e3dc9967f35024b12b99be228672e2f46ceeaf915418112d09c98d34b60e7e2`。
- 原生自动降采集分辨率/恢复策略仍未迁移；Win10、NVIDIA/Intel、真实 1080p60 游戏、5 观众 10 分钟、真实双人通话回声排除和代码签名仍未验收。
- 本机 `SoundIsle.exe` 的桌面目录额外放有 `VIDEO-DIAG` 标记用于诊断；通用发布包不包含该标记，诊断默认关闭。
