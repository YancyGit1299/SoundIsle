# 原生端音频质量优化记录（0.2.0-rc.7）

日期：2026-12-30（北京时间）。状态：**候选测试包 0.2.0-rc.7 已构建并通过自动化/本地 SFU 冒烟；尚未进行真人对讲与真实房间声学验收**。本轮按用户优先级完成原生端的混音软限幅、麦克风增益链、回声消除/降噪、自适应抖动、系统声音 96 kbps 与失败重试；FEC/DTX、原生立体声、WASAPI/设备路由深化留待后续。

分支：`test/native-audio-rc7`（基于好版本基线 `a03a39e`）；本轮不修改网页测试版分支与线上 v14，不改 SFU/信令/房间协议、端口或 Nginx。

## 1. 交付概览

| 项 | 结果 |
|---|---|
| 候选版本 | `0.2.0-rc.7` |
| 便携包 | `qa/dist/SoundIsle-Windows-x64-portable-0.2.0-rc.7.zip`，87,630,950 字节，SHA-256 `cdf26b79799890d6407db53f08c1b8d92c1b69e1dfb4ad461a604a29d9fdcfbf` |
| 包内容 | 18 文件（新增 `SPEEXDSP-LICENSE.txt`），目录与 ZIP 审计 `ok:true`；不含 `.team`、私钥、日志或用户数据 |
| `SoundCore.exe` | 14,201,344 字节，SHA-256 `67521405aa896b60df0c949bb54e19d26730121efa51311cb13ec4770beea604` |
| 源码树 SHA-256 | `393c5d3bbaf222207354734ebee8841527f81116d3e923703229c68f56a9182c` |
| Go 测试 | `GOPROXY=off go test -tags soundnative -count=1 ./...` 通过（约 2.4–2.6 s） |
| `go vet` / 构建 | `go vet -tags soundnative ./...` 0；`python -X utf8 native/build_native.py --tests` 成功（14.2 s，离线） |
| 包审计 | `python -X utf8 qa/verify_package.py` → AUDIT OK，目录 18 文件、ZIP 18 文件、版本与 SHA256SUMS 一致 |
| 本地 SFU 冒烟 | rc.7 包 + 本地 server：7/7 PASS；模拟麦克风与系统声音各收到 30 帧；未连接生产 |
| 运行时自检 | 包内 `SoundCore.exe --codec-test`：Opus、AMF、x264、VP8 通过（NVENC/QSV 本机无硬件）；`LoopbackCapture --check-support` 返回 supported build=26300 |

## 2. 混音与母带软限幅（`audio_native_windows.go`）

原实现把多路 PCM16 直接相加后用 `clamp16()` 硬截断。现在：

```text
每路 PCM16 → float32（v/32768）× 成员音量 clamp(0–200%)
  → 浮点求和
  → 母带软限幅：
       |x| ≤ 0.5（−6.02 dBFS）完全透明
       |x| > 0.5：sign(x) · (0.5 + 0.48 · tanh((|x|−0.5)/0.48))
       C1 连续，渐近上限 0.98
  → PCM16（四舍五入；无 clamp16 硬削波路径）
  → waveOut
```

- 生产路径不再存在 `clamp16()`；`HardClip` 仅作防御性计数，应为 0。
- `audioMix.busStats()` 提供 `Frames/Samples/MixPeak/Peak/RMS/LimitedSamples/HardClip` 及 dBFS 换算。
- 实测（Go 单测）：单路 0.244 幅度逐样本透明、limited=0；8 路 30000 幅度 × 200%：MixPeak=14.648、最终 Peak=0.98001（PCM 32113）<0.99、RMS≈0.97、HardClip=0；2 路 × 200% 同样 <0.99。
- 保留原有 10 ms 帧合并、静音清除（monitor 例外）、backlog 上限、约 40 ms 预缓冲、8 槽 waveOut 环形索引与欠载恢复；完整旧测试迁移后继续通过。
- 说明：母带软限幅是记忆无关的安全限幅，不是 look-ahead/真峰值限幅；单路与正常电平透明，极端多路高电平会被软压缩到 0.98 以下，未承诺保留原始动态。

## 3. 麦克风发射链（`audio_mic.go`）

仅用于真实录音的非耳返路径（`--simulate` 跳过 AEC/NS 保持冒烟确定性；monitor 完全旁路）：

```text
waveIn 20 ms PCM16
  → AEC/降噪（echoProcessor；见 §4）
  → 70 Hz 二阶 Butterworth 高通 / DC 去除（Q=0.707，TDF-II）
  → 预增益 0–400%（默认 100%）
  → 软膝压缩：阈值 −18 dBFS，3:1，knee 6 dB，attack τ5 ms，release τ100 ms，无 makeup
  → C1 软限幅：≤0.75 透明，渐近上限 0.9
  → 静音门（检测在 AEC/NS+HPF 后、预增益前；≤−65 dB 恒开；hold 保持 11 帧=220 ms）
  → Opus（mic 32 kbps）
```

- 增益上限统一为 400%，默认 100%（与网页测试版一致；C# 设置滑条与 Go settings clamp 同步）。成员播放音量仍为 0–200%。
- `micChain.statsSnapshot()` 提供 `Frames/Samples/InputPeak/OutputPeak/LimitedSamples/HardClip/CompressedSamples/MaxReductionDB/EchoFrames/EchoErrorFrames/GatedFrames`。
- 实测：增益 100/200/400% → RMS 比 1.0001/1.9998/3.9999；压缩静态曲线与 5 ms/100 ms 包络符合设计；400% + 30000 幅度时 `LimitedSamples=240`（仅初段瞬态）、OutputPeak=0.89999、HardClip=0、稳态 RMS≈0.299（无样本撞 int16 上下限）。
- 门限检测仍保持“增益前、`dBFS` 峰值”语义；但检测点移到 AEC/NS+70 Hz HPF 之后，70 Hz 以下低频不再顶开门限；hold 仍为 11 帧（220 ms），与网页测试版的 80 ms 保持/4 ms 释放不同，后续可再统一。
- 耳返：`monitorFrame = raw/3`，无 AEC/NS/高通/增益/压缩/限幅/门限；record 级测试确认 monitor 完全旁路。
- 延迟：AEC/NS 的 preprocess 固有 1 帧=20 ms；本链不再添加对齐缓冲。相较 rc.6，麦克风发送会增加约 20 ms 处理延迟。

## 4. 回声消除与降噪（`audio_echo.go`，go-speexdsp）

- 采用纯 Go 的 **github.com/androiddrew/go-speexdsp v0.2.0**（BSD-3，SpeexDSP 1.2.1 移植；无 cgo、无 C++ 工具链、无 goroutine/网络/文件访问）。包含 SpeexDSP MDF 回声消除 + 预处理器噪声抑制/残余回声抑制；**不是 WebRTC APM，不含 AEC3/AGC2**。未来若接入 WebRTC APM，只需替换 `echoProcessor` 实现。
- AGC 默认 **关闭**（`SetAGC(true)` 可选）；避免与下游手动增益+压缩+限幅叠加造成泵动。NS 上限 15 dB；残余回声抑制 40 dB（近端静音）/15 dB（近端说话）。
- 参考缓冲：
  - waveOut 实际提交成功后，把最终混音 PCM 帧（限幅后）连同时间戳写入 16 帧环形缓冲；
  - `FrameAt(now)` 补偿 **80 ms** 输出延迟，最近帧有效窗口为 80–230 ms，超出返回全零；
  - AEC 自适应滤波长度 **300 ms**（15×960 样本），覆盖 80–380 ms 的实际输出延迟与房间响应；
  - 80 ms 是因果下界假设：若真实 waveOut 延迟低于 80 ms，参考会晚于回声；若延迟加混响超过 380 ms，会超出滤波范围。真实设备延迟需现场校验，必要时调 `audioEchoReferenceDelay`。
- 处理：`echoProcessor.Process(mic, played)` 每帧 960+960→960；预处理器有 1 帧（20 ms）重叠延迟；输入错误不改变后续状态；`Close()` 幂等；每路采集创建/退出释放，无 goroutine 泄漏。
- 近端保留策略：当参考帧全零（没有播放声音）时，仍调用 AEC 保持远端/回声历史连续，但把原始 mic 送入 linked preprocessor，以避免 MDF 在远讲静默时对近端语音施加 DC notch 导致损伤；参考非零时使用 AEC 输出。该策略在大幅降低回声的同时使无回声近端相关度从 0.873 提升到 0.974。
- 单测实测（确定性合成信号，非真实房间）：
  - ERLE：2–4 s 收敛 **38.37 dB**；双讲后 5–6 s **34.59 dB**；
  - 双讲 4–5 s：近端相关度 0.890，out/near −1.11 dB；
  - 无回声近端：corr 0.974，out/near −1.51 dB，最佳 lag=960 样本（20 ms）；
  - 参考缓冲端到端（真实延迟 120 ms = 80 ms 补偿 + 40 ms 残余 + 50 ms 室响）：ERLE 38.27 dB，双讲 corr 0.892；
  - 性能：AEC+NS 约 **264–306 µs/20 ms 帧 = 单核 1.3–1.5%**；Push+FrameAt ≈0.56 µs/帧；启动 <1 ms；Close 前后 goroutine 2→2。
- **不承诺真实房间达到 38 dB**：上游文档自述真实房间初测约 3.5–3.9 dB；本机未做真实扬声器/麦克风声学测试。外放建议仍优先耳机，真实回声效果需现场验收。
- 保留已知边界：无 AEC3/AGC2、无显式延迟估计、无去混响；真实蓝牙/USB/不同输出延迟可能影响参考对齐。

## 5. 自适应抖动缓冲（`audio_jitter.go`）

- 固定构造 `newAudioJitter(delay)` 保留原有语义和全部旧测试；新增 `newAdaptiveAudioJitter()` 供 `audioIn` 使用。
- 算法：初始 **60 ms**；范围 **60–140 ms**；乱序/迟到/PLC 触发目标延迟 +20 ms（200 ms 上调节流，一次风暴只升一步）；连续 50 个干净播放帧后 −10 ms（200 ms 下降冷却）；上下限封顶/保底；升延迟时 `nextAt += step` 扩展，降延迟时 `nextAt -= step` 追赶；resync/大跳变以当前目标为锚；PLC/lastDur/回绕/重复/长丢包跳过逻辑不改。
- `snapshot()` 暴露 `Adaptive/CurrentDelayMs/TargetDelayMs/MinDelayMs/MaxDelayMs/MinMaxObservedMs/StableFrames/Accepted/Reordered/Late/Duplicates/PLCFrames/Resyncs/DelayUps/DelayDowns`；`audioJitterStats` 增加升降次数。
- 实测：初始 60 ms；乱序风暴仅升一次（60→80）且全部 4 包无丢/无 PLC；spaced 迟到/PLC 逐步升至 140 ms 封顶；420 个干净帧从 140 逐级回落至 60，全部按序无丢包/无额外 PLC；PLC/60 ms 帧请求正确；回绕/重复/长丢包/resync 保持原语义；下降冷却在 2 ms 合成帧边界下精确生效。
- 说明：idle/reset/大跳变后保留当前目标延迟而不回到 60 ms，稳定后经 50 帧逐步回落；听感延迟下降可能先体现为 mixer 队列积压（最多约为此前扩张量 ≤80 ms）。FEC/DTX 本轮未实现。

## 6. 系统共享声音与界面（`audio_system_windows.go`、`client_native_windows.go`、`SoundIsle.cs`）

- 系统共享声音 Opus 从 64 kbps 提升到 **96 kbps**；语音 mic 仍 32 kbps；使用真实 `libopus.dll` 查询编码器 bitrate 的单测确认。当前 helper 仍为 48 kHz 单声道平均降混 + 原生单声道输出；端到端立体声受现有 SFU/SDP 限制（与网页测试版同一发现），本轮不宣称原生立体声。
- 失败自动重试监管循环：共享画面/视频持续；每次重试重新创建编码器并启动新的 `LoopbackCapture.exe`（重新初始化进程回环；该回环按进程树采集、不绑定物理/默认输出端点，因此重试不会“重新检测默认输出设备”，默认输出切换也不会令该采集失效）：
  - 第 1 次后退避 3 s，notice：`系统共享声音中断，3 秒后重试 (1/3)…`
  - 第 2 次 10 s，`(2/3)…`；第 3 次 30 s，`(3/3)…`
  - 某次尝试发布首个 Opus 帧即视为健康：重置重试预算；若为重试后恢复，发 `系统共享声音已恢复`；
  - 初始 + 3 次重试仍失败：`soundWarned=true`，发最终不可用原因（提示重新共享/重新勾选），不再无限重试；停止共享/无观众/离开/bye 立即取消等待并杀掉 helper，不残留进程/goroutine；
  - Win10/不支持进程回环：保持禁用提示，**绝不回退默认设备回环**。
- 测试：12 项注入/纯函数测试覆盖退避序列 3/10/30 s、3 条重试文案、最终文案、耗尽、成功恢复重置预算、等待中取消立即返回、捕获中取消、旧会话不覆盖新会话、`soundWarned` 清零/重新共享、Win10 分支、真实 Opus 编码器码率、增益/成员音量 clamp。未在活跃通话时运行 live helper 捕获。
- 设置 UI：麦克风增益滑条上限 200→**400**（默认 100）；提示“最高 400%；内置压缩/限幅，开启回声消除/降噪”；成员音量仍 0–200。csc 编译与包审计通过。

## 7. 测试与验收

```powershell
# native-app/app
go test -tags soundnative -count=1 ./...
go vet -tags soundnative ./...
# native-app
python -X utf8 native/build_native.py --tests
python -X utf8 qa/verify_package.py
# 本地 SFU（只连 127.0.0.1，不连生产）
python -X utf8 qa/audio_sfu_smoke.py --package-dir qa/dist/SoundIsle-Windows-x64 --server <本地 server.exe> --out qa/evidence/audio-native-rc7-20261230/audio-sfu-smoke-rc7.json
```

- 离线 Go 测试：`ok soundisle 2.436s`（含旧混音/抖动/Opus PLC 测试与新增 AEC、mic、jitter、system 测试）。
- 包审计：目录/ZIP 18 文件、版本 `0.2.0-rc.7`、SHA256SUMS 与 BUILD-INFO 一致。
- 本地 SFU 双链路冒烟：7/7，`mic gotAudio 30 frames`、`sound gotAudio 30 frames`；冒烟后无残留 SoundCore/LoopbackCapture/server 进程。
- AEC/NS 基准：约 1.3–1.5% 单核；参考 Push+FrameAt ≈0.56 µs/帧。
- 证据（本机）：`native-app/qa/evidence/audio-native-rc7-20261230/`（go-test/vet、bench、smoke JSON/log、build/verify log；含本机路径的原始 log 不提交或仅按既有策略精简）。

### 尚未验证 / 不宣称

- 真实双人通话、真实扬声器外放回声、房间混响、耳机/扬声器切换后的主观听感；AEC 38 dB 是合成结果，不是真实房间承诺。
- 真实蓝牙/USB 音频设备延迟/断连后的 AEC 参考对齐、自动恢复；`waveOut` 实际延迟是否 ≥80 ms 未实测。
- Windows 10、NDIS/内核驱动、NVENC/Intel QSV。
- 真实系统声音播放、64→96 kbps 主观音质、系统声音失败重试/设备切换实机过程；本轮按安全约束未在活跃通话时运行 live helper 捕获。
- FEC in-band 解码、DTX、立体声端到端、WASAPI 事件驱动替换、原生自动降采集分辨率、30 分钟长稳。
- 成员音量 0% 对远端路由的诊断语义、网页版相关限制见 [网页音频测试版报告](../../docs/web-audio-quality-beta1-report-20261230.md)。

## 8. 回退与后续

- 回退原生到 rc.6：使用桌面/`release` 中保留的 `0.2.0-rc.6` 包，或 Git 基线标签 `native-rc6-good-20261230` / `good-20261230`；本轮分支 `test/native-audio-rc7` 可独立回退，不影响网页测试版或线上 v14。
- 下一轮原生优先：真实声学/真人对讲验收 → FEC 与 DTX（语音）→ 原生系统声音立体声（需服务端 SDP 配合）→ WASAPI/设备路由与蓝牙/USB 断连恢复 → 30 分钟长稳与性能对比；网页音频测试版仍待上线测试与真机验收。
