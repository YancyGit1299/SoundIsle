# 音岛 SoundIsle Windows 原生应用端

本目录是 Windows 原生应用端的源码工作区，目标是让需要共享游戏画面的 Windows 用户使用原生采集和硬件编码发布屏幕，同时保留现有浏览器共享作为回退。观众端和手机端不需要安装。

## 实际架构

当前真正可运行的原生路径由两个程序组成：

- `native/SoundIsle.cs` → `SoundIsle.exe`：C# WinForms 界面，负责小队、成员、聊天、麦克风、观看、共享来源选择、档位和编码器设置。
- `app/*.go` → `SoundCore.exe`（`-tags soundnative`）：Go 核心，负责信令、WebRTC 发布/观看、FFmpeg 屏幕或窗口采集编码、麦克风/耳返和共享声音。

两者通过标准输入/输出上的 JSON 行协议通信。`app/web` 是旧的浏览器包装资源，**不是当前 WinForms 界面**；本轮不把网页直接嵌入原生应用。

共享链路：

`WinForms 共享对话框 → SoundCore → FFmpeg（ddagrab 整屏 / gdigrab 指定窗口）→ AMF/NVENC/QSV/x264/VP8 → Pion WebRTC → 现有 SFU → 浏览器观众`

房间、成员、聊天和音频继续复用现有 SFU 协议；不修改服务端转发、Nginx 或端口，不增加服务器转码。

## 当前状态（候选包 0.2.0-rc.8）

已实现并有本机证据：

- **窗口/整屏原生采集**：修复 `startVideo()` 未传递 `source` 的问题；窗口走 `gdigrab`，整屏走 `ddagrab`；AMF 窗口路径改为 `gdigrab → hwupload → vpp_amf`，不再对 GDI 软件帧误用 `hwdownload`。真实 60fps 合成窗口经生产参数链验证：x264 207 帧、AMF 203 帧，capture 事件约 60fps，目标窗口不抢焦点。
- **档位对齐**：720p60 2.8Mbps、1080p60 4.5Mbps、720p90 4Mbps、1080p90 7Mbps、720p30 1.5Mbps；目标帧率固定。
- **编码器回退可见**：显式选择硬件/软件编码器发生回退时发送中文 `notice`，共享状态标“（回退）”；服务器不支持 H.264 时提示已用 VP8。自动模式按既有硬件优先级回退。
- **采集统计**：独立事件区分采集（FFmpeg `showinfo`）、编码（`-progress`）和发送到 Pion 的帧率；界面显示实际编码器、整屏/窗口来源、采集/编码/发送 fps。
- **系统共享声音**：Win11 上用 `LoopbackCapture.exe` 进程回环，`--exclude <SoundCore PID>` 排除音岛自身播放的队友语音；48kHz 单声道 20ms 帧 → **96kbps Opus** → 现有 `sound` 轨道。共享且有观众时才启动；失败时按 3s/10s/30s 自动重启 helper（保持画面），超过 3 次才提示最终不可用；取消/停止立即终止重试。Win10 不支持进程回环时禁用并明确提示，绝不回退默认设备回环。
- **远端语音播放（rc.4/rc.7/rc.8）**：每路远端音频独立自适应抖动/重排缓冲（初始 60ms，乱序/迟到/PLC 时升至最高 140ms，稳定后回落）；**孤立单包丢失优先用下一包 Opus 带内 FEC 恢复，连续/尾部丢包用 PLC**；语音启用 DTX（静音时 1 字节 TOC 包保持 RTP 时序，系统声音不启用）；混音只消费完整 20ms 帧；waveOut 增至 8 缓冲并加入约 40ms 预缓冲/欠载恢复。本地 SFU 冒烟通过。
- **AMF 码率控制**：`-usage lowlatency` 替代 `ultralowlatency` 后，合成测试由超标约 12%–14% 收敛到目标 -1.1%～-0.7%；见验证文档。
- **构建与打包**：一条命令离线构建 `SoundCore.exe`、`SoundIsle.exe`、`LoopbackCapture.exe` 并生成 18 文件便携包、安装/卸载脚本、校验和与构建报告。Go 依赖已 vendor，`GOPROXY=off` 可重复离线构建。
- **原生观看端大关键帧修复（rc.6）**：Pion `samplebuilder` 的包上限从 96 提高到 2048，修复 1080p 关键帧超过 96 个 RTP 包时被截断造成的发黑/花屏；回归测试用 151 包大帧验证。新增默认关闭的本机观看诊断（`VIDEO-DIAG` 标记或 `SOUNDISLE_VIDEO_LOG=1`），记录延迟、队列、丢帧和解码错误，不录屏、不上传。
- **混音软限幅（rc.7）**：多路远端语音改为浮点混音 + −6dBFS 阈值软限幅（C1 tanh，上限 0.98），替换 `clamp16` 硬削波；`audioMix.busStats()` 输出 Peak/RMS/LimitedSamples/HardClip。8 路×200% 实测最终 Peak=0.98001、HardClip=0。
- **麦克风发射链（rc.7）**：AEC/NS → 70Hz 高通 → 预增益 0–400%（默认 100%）→ −18dBFS/3:1 软膝压缩 → 0.9 上限软限幅 → 原静音门 → Opus；耳返仍 raw/3 旁路；统计 Peak/受限/削波/压缩量。
- **回声消除/降噪（rc.7）**：接入纯 Go `go-speexdsp v0.2.0`（SpeexDSP 1.2.1 AEC + NS + 残余回声抑制，AGC 默认关；**不是 WebRTC AEC3/AGC2**）；输出参考缓冲补偿 80ms，300ms 自适应滤波；合成测试 ERLE 约 38dB、无回声近端相关度 0.974；AEC+NS 约 1.3–1.5% 单核。真实房间效果未验收。
- **FEC/DTX（rc.8）**：真实 libopus 1.6.1 测试中，单包丢失时 FEC 恢复帧 MSE 为 PLC 的 17.0%（有 LBRR 的 84 个位置相关度 0.930 vs 0.691）；下一包只播一次、解码顺序正确；语音 DTX 静音平均 4.67 B/帧（语音 74.5 B/帧），100/100 帧经自适应抖动正常播放、0 PLC；系统声音仍 96kbps 非 DTX。详见 [rc.8 FEC/DTX 记录](docs/native-audio-rc8-fec-dtx-20261230.md)。
- **本地链路验证**：Go 单测、真实 loopback helper 集成测试、真实 gdigrab 窗口测试、两路 headless SoundCore + 本地 SFU 的麦克风/系统声音冒烟，以及真实 1080p60 共享下的原生观看观察均完成；详细数据见 [原生语音/视频修复记录](docs/native-audio-video-fixes-20261230.md)。

尚未完成、下一轮优先：

- **原生端自动采集策略尚未迁移**：当前窗口/整屏共享是手动选档和固定目标 fps；尚未实现网页端的“40fps 底线、低采集时降采集分辨率、稳定后逐级恢复、25 秒切换冷却”。原生 1080p 遇到采集/编码不足时目前不会自动降到 720p，需要先手选档位。
- **90fps 档目前不可用**：合成窗口自身能画 90fps，但本机 gdigrab + x264 只到约 71–73fps；仍保留为实验档，待 WGC 或更优采集路径再验收。
- **真实游戏/真实通话尚未验收**：本机三角洲和魔兽安装不完整；系统声音用 `SoundCore.exe` 替身进程验证了进程排除，尚未在真实双人通话中验证回声排除。
- **原生观看端 1080p60**：大关键帧截断已修复并通过本机实看；但“2 秒以上延迟”在本机诊断中未复现，仍需在高动态真实游戏、不同网络和不同发送端下继续验证。网页端语音卡顿属于独立的网页/发送端问题，不受原生端修复影响。
- NVENC、Intel QSV、Windows 10、真实安装器的 HKCU 卸载项/设置应用、代码签名：本机无对应硬件或按约束未执行。

完整结果与证据见 [MVP 验证记录](docs/mvp-verification-20261230.md)、[原生语音/视频修复记录](docs/native-audio-video-fixes-20261230.md)、[原生音频质量 rc.7 记录](docs/native-audio-quality-rc7-20261230.md) 与 [rc.8 FEC/DTX 记录](docs/native-audio-rc8-fec-dtx-20261230.md)。

## 交付包与构建

当前候选包：

- `qa/dist/SoundIsle-Windows-x64-portable-0.2.0-rc.8.zip`（87,631,493 字节，SHA-256 `e8a5e2d7597a96ae41ff202756256a1379e6840a3aaee3b6289da4fe54a1655e`）
- 构建报告记录源码树 SHA-256 `85e9134be5aebf12a0de17e950107e9f05fbc197057da0c8c60ddc1cb31b3376`；`SoundCore.exe` 为 14,203,904 字节、SHA-256 `d13df40fe7263b16d6a878c0fdd98636318cfd772fbdb38d6ee50b3adab906d4`。
- 解压后顶层 `SoundIsle/`，包含三个可执行文件、FFmpeg/FFplay、libopus、许可证、使用说明、安装与卸载脚本。**不包含任何 `.team`**；把房主提供的 `SoundIsle.team` 放到解压目录后再启动。

在 `native-app` 下离线构建（约 15 秒，要求 Go 1.27.5、.NET Framework 4.x csc；FFmpeg/libopus 放在 `native/runtime`）：

```powershell
python -X utf8 native/build_native.py --tests
```

产物在 `qa/dist/`；版本见 `qa/VERSION`。`native/runtime`、`qa/dist`、`qa/capture/results` 和音频原型输出不提交 Git；`SoundCore.exe` 两次构建字节一致，`SoundIsle.exe`/`LoopbackCapture.exe` 因 .NET 4.x csc 非确定性构建每次哈希可能不同，以构建报告的源码树哈希和逐文件 SHA256 为准。构建、安装、卸载和回退细节见 [构建与打包说明](docs/build-and-package.md)。

## 本机限制

- 当前只有 Windows 11、AMD RX 7900 XT；无 NVIDIA/Intel 硬件、无 Windows 10、无完整游戏。
- 60fps 窗口采集在合成 640×360 窗口上接近 60fps；真实 1080p 高动态游戏窗口未验证。
- 系统声音当前仅 Win11（Build 20348+）；Win10 禁用且提示。真实通话回声/真实扬声器外放、音频设备切换、蓝牙、30 分钟长稳未验证。
- 原生自动降采集分辨率/恢复尚未实现；40fps 底线与切换频率策略仍只存在于网页端。
- 远端语音缓冲为自适应 60–140ms，另有约 40ms 预缓冲；麦克风新增 AEC preprocess 约 20ms 固有延迟。真实双人通话的可懂度、回声消除、设备延迟对齐与长稳仍需现场验收。
- 系统声音仍为 48kHz 单声道平均降混 + 单声道输出；立体声端到端受现有 SFU/SDP 限制；WASAPI 事件驱动与蓝牙/USB 自动恢复尚未实现。
- **设备路由高风险缺口（已评估，未修复，计划 rc.9）**：麦克风断开/默认麦克风切换不会自动重开（可能“开麦但无声”或继续采旧麦克风）；默认输出切换不跟随；旧默认被拔时可能长期静默；显式设备 WinMM 索引在热插拔后可能变化。评估与修复路线见 [设备路由与 WASAPI 评估](docs/native-device-routing-evaluation-20261230.md)；使用说明已明确无声时的临时处理（重新开麦/重新共享/切换设备）。
- FEC/DTX 实测为确定性合成语音/模拟单丢包，真实网络丢包与真实通话听感未验收；完整系统声音 SFU 冒烟在 rc.8 因活跃通话按隐私约束跳过（rc.7 完整 7/7；rc.8 仅改注释），后续无通话时补跑。

## 相关文档

- [MVP 验证记录](docs/mvp-verification-20261230.md)
- [原生语音/视频修复记录](docs/native-audio-video-fixes-20261230.md)
- [原生音频质量 rc.7 记录](docs/native-audio-quality-rc7-20261230.md)
- [原生音频 rc.8 FEC/DTX 记录](docs/native-audio-rc8-fec-dtx-20261230.md)
- [原生设备路由与 WASAPI 评估](docs/native-device-routing-evaluation-20261230.md)
- [系统共享声音原型记录](docs/system-audio-spike.md)
- [构建与打包说明](docs/build-and-package.md)
- [QA 与窗口采集工具](qa/README.md)
- [网页端共享策略与限制](../docs/optimization-audit.md)
- [历史执行说明](../docs/native-capture-agent-brief.md)（其中“通过 Chrome 打开本地界面、同步 app/web”的描述已过时，以本 README 和实际代码为准）
