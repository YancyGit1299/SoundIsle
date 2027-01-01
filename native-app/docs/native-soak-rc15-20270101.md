# 原生端 rc.15：测试专用 fake device/engine 注入、播控遥测与 NATIVE-SOAK-30M

日期：2027-01-01/02（北京时间）。分支：`test/native-audio-rc14`（基于 rc.15 候选 `33cfef9`）；候选版本：**0.2.0-rc.15**。本文记录 phase 4b 的测试专用 fake 设备/引擎注入、播控遥测、fake-engine 实时长稳与 `NATIVE-SOAK-30M` 驱动/证据。**代码/离线证据已由 lead 提交于 `13063fb`；clean 30 分钟长稳基于该 commit 重新构建的 clean rc.15 包运行通过（2027-01-02 00:32:10–01:02:14），本文件 §6 与证据随本次提交落库。** 全程不改生产默认行为、不修改 SFU/Nginx/服务端、不打开真实音频设备、不播放声音、不采集真实麦克风/系统声音；真实听感/真实设备仍未验证。

## 0. 结论摘要

| 项 | 结果 |
|---|---|
| 生产行为 | 未改默认值：AGC 仍默认关；抖动/FEC/DTX/AEC/限幅/预缓冲/设备路由/重试/回退策略/协议均未改；`--simulate` 仍跳过混音器 |
| 测试专用注入 | `outputHooks.telemetry`、`captureHooks.observe`（引擎只读快照，生产 nil→不构造）；`audioMix.testHooks`（fake 输出后端/遥测/通知/回声参考重置回调，生产 nil→走原 `winmmOutputIO` 路径）；`recordHooks.observe`。成品二进制无 fake 模式/测试 CLI 开关/测试环境变量入口 |
| fake-engine harness | 新增 `app/audio_soak_test.go`、`audio_soak_fakes_test.go`、`audio_soak_faults_test.go`（`windows && soundnative` 测试文件；不进 `SoundCore.exe`）；`TestNativeSoakFakeEngine` 由 `SOUNDISLE_SOAK_SECONDS` 门控；驱动真实 `audioMix.run`/`outputEngine`/`playoutGovernor`/`record`/`inputEngine`/`micChain`/SpeexDSP AEC(AGC 关)/libopus，使用 fake 实时 waveOut/waveIn、真实 Opus 编解码环回源与合成 PCM 音调 |
| 混音/增益验证 | 真实 Opus 源 500 Hz(mic)/750 Hz(sound) + monitor 1600 Hz；在 fake sink 实际收到（经限幅后）的 PCM 上用 Goertzel 频带能量比值验证：`mic 200%/sound 50%` = **[3.999, 0.250, 1.006]**（理论 4/0.25/1）；`sound 静音` = **[1.000, 0.000, 1.006]**；`mic 静音/sound 200%` = **[0.000, 3.999, 1.007]**；`全局 deaf` = **[0.000, 0.000, 1.118]**（耳返 1600 Hz 仍播放）；恢复/最终 = **[1.001, 1.000, 1.000]** / **[1.001, 1.000, 1.014]** |
| 注入故障 | 14 项：输出写失败(2 次触发退避升级)、队列卡死看门狗(≥1.25s)、默认输出消失+新默认、显式设备 fallback+默认就地采纳、打开失败 250/500ms 退避；输入 AddBuffer 失败重建、默认麦克风切换、无 WHDR_DONE 看门狗、麦克风消失、耳返 no-DONE；全源欠载/空 tick/prebuffer 恢复、仅 mic 源停顿独立性、积压突发上限、5s 空闲释放 |
| 短时验证（离线、无端口） | fake-engine 120s：**PASS**（实测 122.00s，14/14 故障，57 checks，0 失败；5610 帧/120s ≈46.8fps 含故障暂停；HardClip=0）；fake-engine 60s：**PASS**（62.02s，14/14）；driver `--fake-only --seconds 60`：**PASS**（进程 RSS/句柄/CPU 采样、清理验证；RSS 66.7→67.1MB，句柄启动后 137→155 稳定） |
| 离线回归（committed `13063fb`） | `go test -tags soundnative -count=1 -skip '^(TestPublicAddress|TestBrowserMedia)$' ./...` → **PASS**（`ok soundisle 4.0s`，**205 个顶层测试** = 既有 201 + 新增 4）；`go vet` PASS；C# `qa/test_volume_routing.py` **120/120**、`qa/test_device_routing.py` **39/39**；临时 rc.15 构建（`--no-zip`）成功、`verify_package.py` 18 文件 `ok:true`；`SoundCore --codec-test`、`LoopbackCapture --check-support` 退出 0。端口绑定测试离线阶段跳过；clean gate 完整无限制运行见 §6 |
| clean gate（soak 清理后，端口仍属本窗口） | 完整无限制 `go test -tags soundnative -count=1 ./...` → **PASS** `ok soundisle 4.196s`，**205 个顶层测试**（含两个端口绑定旧测试）；C# **120/120** + **39/39**；`qa/audio_sfu_smoke.py --mic-only` → **3 项功能 PASS + 1 项显式 skip**（系统声音采集未验证；首两次因 `%TEMP%` 子进程写入限制失败，TEMP 重定向到 sandbox 后 PASS）；每步后只读 netstat 复核 17838/17839/18081 全 free；HEAD `13063fb`，运行前后 `git status --porcelain -- native-app` 为空 |
| src/artifacts | clean rc.15 包：`qa/sandbox/phase5-rc15-clean/SoundIsle-Windows-x64/`（commit `13063fb392663e460f8f91c144fa765e821e2a09`、`native_app_tracked_dirty=false`、18 文件、verify `ok:true`、`--no-zip` 临时构建）；源码树 SHA-256 `498ade5494e56c4b601d84c23f160e9ab57114142b570ffef47f56b5f065c6d3`；`SoundCore.exe` 14,266,368 B `e6c2a8bbe7a516fd139a8940ae949dc1c3c90b84adcc0375dbb86160642f4d7d`、`SoundIsle.exe` 68,608 B `e90e4502…`、`LoopbackCapture.exe` 48,128 B `bcedcde6…`。未触碰 `qa/dist`/`release`/桌面/最终 ZIP（最终打包由 lead 复核后执行） |
| NATIVE-SOAK-30M | **PASS**（clean HEAD `13063fb`；本地 2027-01-02 00:32:10–01:02:14；窗口 1800.0s；driver **46/46** checks；SFU 2 客户端/2 mic 源/2 outputs，RTP in/out 各 +180,000 包、queueDrops/dropped/lost=0、goroutines 109 稳定；fake-engine 14/14 故障、181 频带检查 0 失败、88,137 帧、HardClip=0；进程 181/181 存活、RSS/句柄有界；清理后端口 free；详见 §6） |
| 未验证 | 真实声卡/麦克风/扬声器、真实双人听感、真实 USB/蓝牙热插拔、真实网络丢包/抖动、真实系统共享声音采集与回声排除、WinForms 点击/渲染、AEC/AGC 听感、端到端立体声、Win10/NVIDIA/QSV |

## 1. 范围与诚实边界

`NATIVE-SOAK-30M` 由两部分在**同一 30 分钟墙钟窗口**内并行组成，覆盖不同层：

1. **SFU/信令/RTP 部分**（`SoundCore.exe --simulate` ×2 + 本地 `--club` SFU）：验证本地 SFU 上的真实 WebSocket 信令、TURN/ICE/DTLS/SRTP、Pion 收发的 RTP、libopus 编解码解码/抖动/FEC 路径、`gotAudio` 事件与进程资源趋势。**`--simulate` 跳过混音器**（`audioIn` 中 `if l.n.test { … continue }` 未改），不打开真实麦克风/扬声器，也不启动 `LoopbackCapture`（仅模拟麦克风，隐私安全）。它不验证播放混音、waveOut 欠载或设备路由。
2. **fake-engine 部分**（Go 测试进程 `TestNativeSoakFakeEngine`）：在真实 `audioMix.run`/`outputEngine`/`playoutGovernor`/`takeFramePCM`/软限幅/`publishEchoRef`/`resetEchoRef` 与 `record`/`inputEngine`/`micChain`/SpeexDSP AEC(AGC 关)/libopus 代码上，替换**设备驱动层**为实时 fake waveOut/waveIn，并用真实 Opus 编解码环回的合成源（mic 500 Hz、共享声音 750 Hz）与耳返 1600 Hz 音调驱动；注入输出写失败、队列卡死、打开失败、默认设备消失/切换、显式设备 fallback、输入 AddBuffer 失败/无 DONE/设备消失、耳返 no-DONE、全源欠载、源停顿、积压突发与空闲释放。它验证混音/增益/静音/耳返/欠载/预缓冲/设备路由/回退/退避状态；**不验证真实设备、真实听感或真实系统声音采集**。

明确未覆盖：真实音频设备/驱动、真实麦克风/扬声器与听感、真实 USB/蓝牙热插拔、真实网络延迟/丢包/抖动、真实系统共享声音（`LoopbackCapture` 进程回环）采集与回声排除、WinForms 真实点击/渲染、AEC/AGC 主观质量、端到端立体声、Win10/NVIDIA/QSV。`--simulate` 客户端为 mic-only，不启动系统声音 helper。

## 2. 测试专用 seam（生产安全）

改动仅限 `native-app/app/audio_devices_windows.go` 与 `native-app/app/audio_native_windows.go` 的**可选 nil 钩子**；不改变任何生产默认值/策略/协议，成品二进制不暴露 fake 模式、测试 CLI 参数或测试环境变量。

| seam | 生产默认 | 作用 |
|---|---|---|
| `outputHooks.telemetry func(outputTickSnapshot)` + `outputEngine.observe()` | nil；`tick()` 调 `step()` 后仅当非 nil 才构造快照 | 只读快照：ready/primed/queued、waitingPrime/emptyTicks/primeTicks、deviceOpen/sel/fallback/failing/failures/retryPending/waiting/openedEndpoint/lastQueued。生产 nil 时不调用 `queued()` 额外读取，行为不变 |
| `captureHooks.observe func(inputTickSnapshot)` + `inputEngine.observeState()` | nil | 只读快照：deviceOpen/sel/fallback/failing/failures/retryPending/ready/waiting/openedEndpoint/preferred/LastDoneAge；仅 `supervise()` 包装器在非 nil 时构造 |
| `audioMix.testHooks *audioMixTestHooks` | nil | 仅当非 nil：`run()` 用 `testHooks.outputIO` 替换 `winmmOutputIO{}`、接 `telemetry/notice/refReset`；否则走原 `winmmOutputIO{}`、`note`、`m.resetEchoRef` |
| `recordHooks.observe func(inputTickSnapshot)` | nil | 测试可通过既有 `recordHooks` 收到输入引擎快照；生产 `n.inputHooks` 始终 nil |

说明：`outputEngine.tick` 被拆为 `tick`（包装）+ `step`（原实现）；`inputEngine.supervise` 被拆为 `supervise`（包装）+ `step`（原实现）。当遥测钩子为 nil 时只多一次 nil 判断，无额外设备调用/状态变化。既有全部 Go 测试保持通过。

**没有**新增 fake CLI flag、没有 `--fake-engine`、没有测试环境变量读取于生产路径（`SOUNDISLE_SOAK_SECONDS` 只在 `audio_soak_test.go` 的测试函数里读取，不会编入 `SoundCore.exe`）。**未改** `--simulate`、AGC 默认关、抖动/FEC/DTX/AEC/限幅/预缓冲/设备路由/回退/重试策略、协议、`qa/dist`/`release/`/桌面运行时。

## 3. fake-engine soak harness

### 3.1 真实路径与 fake 驱动

- **真实**：`audioMix.run` 8 ms tick、`outputEngine` 全状态机（默认跟随/显式 fallback/看门狗/退避/空闲释放）、`playoutGovernor`（3 个空 tick 欠载、2 帧预缓冲、80 ms prime 超时）、8 槽环/4 在途上限、`takeFrameFloatLocked`/`takeFramePCM`、软限幅、`bufferState`、`publishEchoRef`/`resetEchoRef`、`record()` 4 ms tick、`inputEngine`、`micChain`（高通/预增益/压缩/限幅/静音门）、SpeexDSP AEC/NS（`newEchoProcessorWithAGC(false)`，AGC 关）、真实 libopus 声码/系统声音编码器配置（`record` 用 `encodeVoice`，32 kbps VoIP + FEC + 10% loss + DTX=1）。
- **fake**：`soakOutputIO`/`soakOutputDevice` 按 20 ms 块实时完成、`queued()/slotBusy()/submitFrame()/release()`、`failWrites`、`failOpens`、`stall`、preferred/endpoints；`soakCaptureIO`/`soakCaptureDevice` 每 20 ms 产生 960 样本 PCM、`noDone`、`failReaddOnce`、preferred 变化；`soakOpenAttempt` 记录打开/失败时间以验证 250/500 ms 退避。
- **合成源**：mic 500 Hz（幅度 2200，32 kbps general-audio 模式）、共享声音 750 Hz（2200，96 kbps system-sound 模式）、耳返 1600 Hz（2400，原始捕获经真实 `monitorFrame` ×1/3 → 800）。两个远程源每 20 ms 经**真实 libopus 编码→解码**（DTX 关以保持纯音能量平稳；生产语音编码器 VoIP/DTX/FEC 由 `record()` 与两个 `--simulate` 客户端覆盖）再 `audioMix.enqueue`。耳返由真实 `inputEngine` 读取 fake 捕获后调用真实 `monitorFrame` 入混音。
- **用户控制**：通过真实 `nativeCall.handle` 的 `volume`/`mute`/`deaf`/`settings` 路径下发（按 kind 独立增益/静音、全局 deaf、输出设备选择）；每状态在混音器读取处（`sourceGain`/`mutedSink`）校验，并用输出 PCM 频带比值断言实际效果。
- **真实 Opus 发射链**：`record()` 在 fake 捕获上运行真实编码器（每会话重建）、AEC/NS、`micChain`，编码后写入一个未绑定的本地 `TrackLocalStaticSample`（不建立网络/PeerConnection，仅走 `WriteSample` 打包路径），因此不占端口、不发声；用于验证设备失败后的流水线重建、AEC 错误回退检测、AGC 保持关闭。

### 3.2 增益/静音/耳返场景循环与频带断言

每周期 6 个状态（完整模式每状态 10s、settle 2s；短模式总场景 40% 时长上限 30s，状态 = 场景/6、settle = 24% 状态时长且 0.7–2s）。每状态在 settle 后到状态结束之间对 fake sink 实际收到的**最终限幅 PCM** 做 Hann 窗 Goertzel，比较相对首个干净 baseline 的功率比：

| 状态 | mic 500 Hz | sound 750 Hz | monitor 1600 Hz | 理论比值 |
|---|---|---|---|---|
| baseline | 100% | 100% | raw/3 | 1 / 1 / 1 |
| mic200_sound50 | 200% | 50% | raw/3 | 4 / 0.25 / 1 |
| sound_muted | 100% | 静音 | raw/3 | 1 / 0 / 1 |
| mic_muted_sound200 | 静音 | 200% | raw/3 | 0 / 4 / 1 |
| deaf_global | 全局静音 | 全局静音 | raw/3（耳返不受 deaf 影响） | 0 / 0 / 1 |
| restored | 100% | 100% | raw/3 | 1 / 1 / 1 |

实际短时结果（120s）：`[3.999, 0.250, 1.006]`、`[1.000, 0.000, 1.006]`、`[0.000, 3.999, 1.007]`、`[0.000, 0.000, 1.118]`、`[1.001, 1.000, 1.000]`、最终 `[1.001, 1.000, 1.014]`；`sourceGain`/`mutedSink` 逐状态一致。门限对 1× 用 0.55–1.8、2× 用 2.4–6.5、50% 用 0.10–0.45、静音用 <0.03；deaf 状态 monitor 略高（1.118）系耳返频带在无 mic/sound 叠加时的测量归一差异，仍在门限内。

### 3.3 故障注入（14 项）

完整模式：每周期 60s = 6 状态 ×10s；故障只在 `cycle>=1` 的 baseline 状态窗口（窗口起点 +0.9s 起）注入，同一时刻只跑一个；一个故障完成且窗口仍允许启动（不超过 `stateLen-1.5s`）时立即接下一个，因此 14 项通常在 cycle 1–3 的 baseline 窗口内连续完成（900s 离线完整模式实测：60.9–186.8s 完成全部 14 项），其后为无故障干净尾段（该次约 713s）。短模式（`seconds<600`）：场景跑完后按顺序注入全部 14 项，每项 350ms 间隔，故障超时受剩余时长约束；`all_planned_faults_executed` 要求 14 项全部执行并用例通过（因此短验证应给足 ≥60s；120s/60s 均通过）。

| # | 故障 | 期望与断言 |
|---|---|---|
| 1 | `output_write_failure_backoff` | 连续两次写失败：`writeFailures +2`、设备释放 +2、通知 `输出设备不可用，正在重试…` ×1 与 `输出设备已恢复` ×1（同一 episode）、回声参考重置 +2、失败 episode 记录；第二次失败使退避从 250ms 升到 500ms |
| 2 | `output_queue_stall_watchdog` | fake 驱动冻结完成但保持 queued>0；≥1.25s 后看门狗触发（正常约 1.5s），无写失败，释放/重开/+1 回声参考重置，通知 retrying×1 + recovered×1，恢复后继续出帧 |
| 3 | `output_default_disappears_and_changes` | 默认输出 `prefOK=false`：释放、`failing/waiting`、retrying 通知 ×1；0.7s 后以新 endpoint `EP-SPK2` 恢复：recovered ×1、`openedEndpoint=EP-SPK2`、无 fallback 通知、0 打开失败、回声参考重置 |
| 4 | `output_explicit_fallback_and_adopt` | 选显式设备 `EP-USB` → 新端点映射消失 → fallback 默认（`输出设备不可用，将使用系统默认设备` ×1 + `正在使用系统默认输出设备播放` ×1）；再切回“系统默认”时引擎就地采纳（**不额外 open/release**）：总 opens +2、releases +2、`已切换到所选输出设备` ×1、`已切换到系统默认输出设备` ×1、无 retrying/recovered、fallback episode 与 selection changes 记录 |
| 5 | `output_open_failures_backoff` | 默认变化后前两次 open 失败、第三次成功：打开尝试序列 fail,fail,ok；间隔 ≥200ms（250ms 退避）与 ≥420ms（500ms 退避）；openFailures +2、releases +1、retrying×1/recovered×1、`EP-SPK3` 生效 |
| 6 | `input_addbuffer_failure_pipeline_rebuild` | 捕获 `waveInAddBuffer` 失败：retrying×1/recovered×1、release +1、**1 次重开**、micChain/echo/Opus 全部重建（encOpen/echoOpen/chainNew/encClose/echoClose 各 +1）、无 AEC 回退、`micReady` 恢复 |
| 7 | `input_default_change_follow` | 默认麦克风 endpoint 变化：正常 release+reopen（opens +1）、流水线重建（encOpen +1）、openedEndpoint `EP-MIC2`、**无故障/恢复通知**、无 failure episode |
| 8 | `input_no_done_watchdog` | 无 WHDR_DONE >1.2s：释放时间 ≥1.1s（实测约 1.2–1.6s）、release +1/open +1、流水线重建、retrying×1/recovered×1、retry/backoff tick 记录、无 AEC 回退 |
| 9 | `input_device_disappears_and_changes` | 默认麦克风 `prefOK=false`：释放、 waiting/failing、retrying ×1；0.6s 后新默认 `EP-MIC3`：recovered ×1、`EP-MIC2/EP-MIC3` 均出现、无 fallback 通知、0 打开失败 |
| 10 | `monitor_no_done_watchdog` | 耳返 no-DONE：监控引擎释放/退避/重开，`耳返暂不可用，等待设备…` ×1 + `耳返已恢复` ×1、monitor failure episode、释放后监控帧重新入混音 |
| 11 | `underrun_empty_ticks_prebuffer_recovery` | 暂停 mic/sound 源并丢弃 monitor 入混音（耳返设备保持健康）：空 tick ≥3、`underrun` 事件 +1、`prebufferWaitTicks` +≥1、`prebufferResume` +1、**无 routeReset/无空闲释放/无失败通知/无流水线重建**、prime 超时 0、恢复后 sink 接收 ≥30 帧 |
| 12 | `source_starvation_independence` | 仅暂停 mic 源：500 Hz 功率比 <0.08；750 Hz 与 1600 Hz 保持 0.5–1.9；恢复后 500 Hz 回到 0.5–2.0；**无欠载/无 routeReset/无失败 episode**，sink 持续收帧 |
| 13 | `backlog_burst_bounded` | 暂停两源后各连发 6 帧真实 Opus 帧再恢复：源缓冲高水位 ≤7680 样本（生产 6720 trim + 960 一帧）且 ≥1920；sink 持续收帧；无 retry/routeReset/failure episode |
| 14 | `idle_release_then_resume` | 全源静音 >5s：≥4.5s 后空闲释放（releases +1、回声参考重置、**无失败通知/无 failure episode**），期间出现空缓冲 underrun（由故障窗口覆盖）；恢复后重新 open、prebufferResume +1、sink 恢复收帧 |

### 3.4 遥测、断言与泄漏/边界检查

- **输出遥测**（每 8 ms tick 聚合）：ticks、emptyTicks、queuedZeroTicks/Sum/Max、waitingPrimeTicks、prebufferWaitTicks、`underrun`（空缓冲导致 waitingPrime 上升，需 EmptyTicks≥3 且 ready=false/queued=0）与 `routeReset`（设备释放/失败导致 waitingPrime 重置）分类计数、prebufferResume/primeTimeout、设备开/关 transitions、failure/recovery/fallback episodes、selection changes、endpoints；路由事件史（上限 4000）。
- **输入遥测**（每 4 ms supervise tick，mic 与 monitor 两路）：ready/waiting/failing/retryPending ticks、maxFailures、failure/recovery episodes、deviceOpen 变化、endpoints。
- **通知**：按来源（output/mic/monitor）记录并精确断言数量；允许集合之外的通知、AEC 回退通知、`retryRoute` 通知都算失败。
- **欠载归因**：`underrun`/`routeReset` 事件必须落在注入故障窗口内；干净尾段出现任何欠载/路由重置即失败（短 120s：2 次 underrun 均为注入的全源暂停与空闲释放；5 次 routeReset 全部位于写失败/fallback/打开失败等注入窗口）。
- **混音总线**：`HardClip==0`；`Peak` 在 (0.05, 0.98]；`bus.Frames - sink.SubmitOK ∈ [0,10]`（差值恰为写失败丢弃帧）；`sink` 写失败数 == 尝试-接受；`sink.MaxQueue ≤ 4`；`source buffer` 高水位 ≤7680 样本。
- **流水线/资源**：mic 流水线 open==close（关停后）、echoOpen==encOpen==chainNew、`echoErrors==0`、`echoProcess==encEncode`；流水线目标 5 次打开（初始 + 4 次重建）；goroutine 基线 2 → 运行峰值 7 → 关停后 3（仅 `audioMix.run` 在生产中无停止 API，按进程生命周期常驻）；GC 后 Go heap 在 ~0.8–4.5MB 波动；driver 另采进程 RSS/句柄/CPU。
- **采样**：每 `SOUNDISLE_SOAK_SAMPLE_MS`（默认 10s）记录运行期 goroutine/heap/GC、bus/sink 计数、输出/输入路由状态、各源缓冲样本数、实时增益/静音/有效增益；`event` 列表（欠载/路由/通知）与 `faults` 时间线写入 JSON。
- **阶段时长**：实测墙钟 = 主窗口 + 尾段测量（约 2s）；`wall_clock_duration` 断言 ≥ 请求时长 −0.25s；driver 验证 fake 进程墙钟 ≥ 请求时长 −1s。

### 3.5 运行方式

```powershell
# 在 native-app/app 下构建测试二进制（离线）：
go test -c -tags soundnative -o ..\qa\sandbox\phase4-soak\native-soak.test.exe .

# 短验证（120s，无端口）：
$env:SOUNDISLE_SOAK_SECONDS='120'; $env:SOUNDISLE_SOAK_OUT='..\qa\sandbox\phase4-soak\fake-short-120s.json'; $env:SOUNDISLE_SOAK_SAMPLE_MS='5000'
.\..\qa\sandbox\phase4-soak\native-soak.test.exe -test.run=^TestNativeSoakFakeEngine$ -test.v -test.timeout=10m

# 30 分钟（只在独占 SFU 窗口内由 qa/native_soak.py 与 SFU 部分并行启动；约 1800s + 尾段）
# clean 完整驱动验证（60s；先验证 SFU+fake-engine 全链路；端口窗口内）：
python -X utf8 qa/native_soak.py --seconds 60 --sample-interval 5 \
    --package-dir qa/sandbox/phase5-rc15-clean/SoundIsle-Windows-x64 \
    --workdir qa/sandbox/phase4-soak/runs/clean-full-validation-60s \
    --out qa/sandbox/phase4-soak/clean-full-validation-60s.json
# clean 30 分钟（运行期输出先写 sandbox；结束后再复制到 evidence，保持 native tree 干净）：
python -X utf8 qa/native_soak.py --seconds 1800 --sample-interval 10 \
    --package-dir qa/sandbox/phase5-rc15-clean/SoundIsle-Windows-x64 \
    --workdir qa/sandbox/phase4-soak/runs/clean-native-soak-30m \
    --out qa/sandbox/phase4-soak/runs/clean-native-soak-30m-evidence/native-soak-30m-summary.json \
    --evidence-dir qa/sandbox/phase4-soak/runs/clean-native-soak-30m-evidence
```

`SOUNDISLE_SOAK_SECONDS` 未设置时 `go test ./...` 直接 skip（保持常规套件约 4s）。`SOUNDISLE_SOAK_OUT` 写入 JSON（测试结束用临时文件+rename 原子写）。120s 证据：`qa/evidence/audio-native-soak-20270101/short-validation-fake-engine-120s.json`。

## 4. NATIVE-SOAK-30M 驱动（`qa/native_soak.py`）

- 仅管理自己启动的进程：本地 SFU（由 `native-app/app` 以 `go build -trimpath` 构建的无 `soundnative` 服务器，参数 `--club`）、两个临时客户端目录中的 rc.15 `SoundCore.exe --simulate`、Go soak 测试进程、以及 driver 自身构建的测试二进制。启动前用只读 `netstat -ano` 检查 UDP 17838/TCP 17839/loopback /stats（默认 18081）是否空闲；**不探测/不连接/不绑定端口，不结束任何未知进程**；若被占用直接拒绝运行并报告。
- 本地 SFU：`VOICE_IP=127.0.0.1`、隔离 `STATE_DIRECTORY`、`VOICE_STATS_ADDR=127.0.0.1:18081`；`team.json` 仅存临时目录；客户端 `LOCALAPPDATA` 隔离；不读写用户配置、不连接生产。
- SFU 部分：A/B 加入同一频道 → 都开 `mic` → 互相收到 `gotAudio{kind:"mic"}` → 等 `/stats` 稳定为 2 用户、2 个 `mic` 源、≥2 个 output → 启动 fake-engine → 以此刻为 T0 运行 `--seconds`（30 分钟）。每 10s 采样式：
  - 对 server/clientA/clientB/fakeEngine 采 WorkingSet/Private bytes/句柄数/CPU 时间（相邻样本算 CPU%），进程存活检查；
  - GET loopback `/stats`，**脱敏**（去 peer ID/昵称/地址）后只保留 userCount、sources/outputs、每源 slot/watchers/age/packetsIn/bytesIn/upstream{received,lost,bytes,jitter,nack/pli/fir,rtt}、每输出 queue/capacity/dropped/packetsSent/bytesSent/nack/pli/fir/rr/fractionLost/totalLost/jitter/viewerRtt 与 totals；
  - 客户端事件分类（connection 状态、notices、gotAudio、controls、offline/error/level 计数），任何 `failed/disconnected/closed`、offline、error、致命 notice 或提前退出立即记为首个失败证据并停止窗口（不缩短后假装通过）。
  - 硬断言：窗口完整；两客户端各 `connected` 恰一次且无坏状态；`gotAudio mic`；无 notices；开启后 mic 保持 true 且出现 active=true；SFU userCount 恒 2、sources==2、outputs≥2、slots==mic,mic；`queueDrops`、输出 `dropped`、输出 `totalLost`、上行 `packetsLost` 均恒为 0；RTP packetsIn/packetsSent 增量 ≥ 40 包/秒×时长 且字节增长、计数单调；SFU goroutines 有界（≤首样本+25）；进程 RSS/句柄增长有界（启动 5s 后基线 +250MB/+100 句柄，且绝对值上限）。
  - 结束时快照事件后再发 `leave`（有意离开不计为失败）；只终止自己的 PID；等待 fake-engine 自行结束（超时则只杀自己的进程）；清理临时客户端/服务器状态目录；用 netstat 复核端口空闲；检查残留 PID、临时目录删除。
- fake-engine 部分：driver 用当前源码构建 soak 测试二进制，以 `SOUNDISLE_SOAK_SECONDS=<seconds>`、`SOUNDISLE_SOAK_OUT=<run>/fake-telemetry.json` 启动；读取并独立复核其 JSON：`ok`、实测时长、14/14 故障、短模式标记（≥600s 时必须 full 模式）、goroutine 基线/关停后、HardClip、检查失败列表；raw 遥测（脱敏）复制到 `--evidence-dir`。
- 输出：脱敏 `--out` 摘要 JSON（无本地路径/用户名/peer ID；失败信息也做路径/用户名 scrub）；raw 日志留在被 gitignore 的 `qa/sandbox/phase4-soak/runs/.../logs/`（含本机路径，不提交）。`--fake-only` 模式只运行 fake-engine 部分（不构建/不启动 SFU、不检查/触碰端口），用于离线短验证。

短驱动验证（离线、fake-only、60s）：`qa/native_soak.py --fake-only --seconds 60` → **exit 0**，11 项检查全过；fake 进程墙钟 62.56s、RSS 66.65→67.13MB、句柄 137→155、CPU 平均 5.38%、临时目录已删；证据 `short-validation-fake-only-driver-60s.json`。

## 5. 离线回归与短验证证据

- `go test -tags soundnative -count=1 -skip '^(TestPublicAddress|TestBrowserMedia)$' ./...`：`ok soundisle 4.0s`；顶层测试 **205**（201 既有 + `TestNativeSoakFakeEngine`、`TestSoakBandMeterMeasuresSyntheticTones`、`TestSoakTelemetryClassifiesEvents`、`TestOutputEngineTelemetryObserver`）。`TestPublicAddress`/`TestBrowserMedia` 会绑定 17838 或启动浏览器测试，按 lead 的独占窗口要求离线阶段跳过；完整无限制运行见 §6。
- `go vet -tags soundnative ./...`：PASS。
- C#：`qa/test_volume_routing.py` → 120/120；`qa/test_device_routing.py` → 39/39。
- 临时构建：`python -X utf8 native/build_native.py --no-zip --out qa/sandbox/phase4-soak-rc15-final/SoundIsle-Windows-x64` → 4.1s，18 文件；源码树 `498ade54…`；`SoundCore.exe` 14,266,368 B `e6c2a8bb…`；`verify_package.py --expect-version 0.2.0-rc.15` → `ok:true`；`SoundCore --codec-test` 退出 0；`LoopbackCapture --check-support` 退出 0。未写 `qa/dist`/`release`/桌面运行时；当时未提交，代码/离线证据随后由 lead 提交于 `13063fb`；clean 包见下一行与 §6。
- clean 构建（commit `13063fb`）：`python -X utf8 native/build_native.py --no-zip --out qa/sandbox/phase5-rc15-clean/SoundIsle-Windows-x64` → 9.7s，18 文件，`verify_package.py` `ok:true`；`BUILD-INFO.json` 记录 commit `13063fb392663e460f8f91c144fa765e821e2a09`、`native_app_tracked_dirty=false`、源码树 `498ade54…`；`SoundCore.exe` `e6c2a8bb…`（与既有构建一致）、`SoundIsle.exe` `e90e4502…`、`LoopbackCapture.exe` `bcedcde6…`。clean 60s 完整驱动验证（SFU + fake-engine）**PASS**（exit 0：2 客户端连接+gotAudio、2 mic 源/2 outputs、RTP in/out +6002 包、queueDrops/dropped/lost=0、goroutines 109、fake 14/14、HardClip=0、清理后端口 free）。证据 `clean-package-provenance.json`、`clean-full-validation-60s-summary.json`、`verify-package-clean.log`。
- clean gate（soak 后）：完整无限制 `go test -tags soundnative -count=1 ./...` → `ok soundisle 4.196s`，205 顶层测试；C# 120/120 + 39/39；`qa/audio_sfu_smoke.py --mic-only` → 3 项功能 PASS + 1 项显式 skip（系统声音采集/helper 有意跳过，未验证，skip 不算 pass）；`clean-post-gate-summary.json`、`go-test-full.log`、`native-sfu-smoke-mic-only.json/.log`。smoke 首两次因 `%TEMP%` 子进程写入限制（server exit 2、无 team.json）失败，TEMP/TMP 重定向到 gitignore 的 `qa/sandbox/phase4-soak/tmp-smoke` 后 PASS（已知沙箱限制，非产品缺陷；首失败与重试日志保留）。
- fake-engine 120s（§3）：实测 122.00s，14/14 故障，57 项检查，0 失败；`bus.frames=5610`、`sink.SubmitOK=5608`（差 2 = 写失败）、`HardClip=0`、`LimitedSamples=0`、`Peak=-14.48 dBFS`、`RMS=-23.15 dBFS`；输出计数 `underrun=2`、`routeReset=5`、`prebufferResume=8`、`prebufferWaitTicks=15`、`primeTimeout=0`、`queuedMax=4`、`failureEpisodes/recoveryEpisodes=5/5`（当次显式 fallback 恰好跨 tick；重跑可为 4/4，断言接受 4–5 并以通知精确计数为准）、`fallbackEpisodes=1`、`selectionChanges=2`；输入 `mic failureEpisodes=3/maxFailures=1`、`monitor 1/1`；流水线 `encOpen=echoOpen=chainNew=5`、`encClose=echoClose=5`、`echoErrors=0`、`encEncode=echoProcess=5282`；源 `mic 5719/5719/0`、`sound 5786/5786/0`（enqueued/encoded/decoded/decodeFails）；goroutine 2→7→3；Go heap 关停 GC 后 0.81MB；源缓冲高水位 7680。
- fake-engine 60s：同样 14/14 故障、全部检查通过；`TestNativeSoakFakeEngine` 在短模式（state 4s、settle 0.96s）下频带/故障断言全部通过，证明 60s 完整驱动验证可用。
- fake-engine 900s 离线完整模式（`--fake-only --seconds 900`，15 个 60s 周期，短模式=false）：**PASS**，实测 902.02s；14/14 故障（集中 60.9–186.8s，之后 713s 无故障尾段）；91 项频带检查中 88 项 clean 全过、3 项故障窗口 baseline 跳过、0 失败；`underrun=2`（均在注入窗口）、`routeReset=5`、`prebufferResume=8`、`prebufferWaitTicks=13`、`primeTimeout=0`、`failureEpisodes/recoveryEpisodes=5/5`、`fallbackEpisodes=1`；bus `frames=43857`、`Peak=-14.43 dBFS`、`RMS=-22.74 dBFS`、`HardClip=0`；sink `SubmitAttempts=43857/SubmitOK=43855`（差 2 = 写失败）、`Releases=8`、`MaxQueue=4`；流水线 `encOpen=echoOpen=chainNew=5`、`encClose=echoClose=5`、`echoErrors=0`、`encEncode=echoProcess=40029`；源 mic/sound 各 44,667/44,761 帧 enqueued=encoded=decoded、0 decodeFails；goroutine 2→7→3、运行期恒为 7；GC 后 Go heap 0.89MB（运行期 0.65–3.39MB）；driver 采样 fake 进程 RSS 67.16→59.61MB（max 67.16）、句柄 149→161、30/30 存活样本；证据 `offline-full-schedule-900s-summary.json` / `offline-full-schedule-900s-telemetry.json`。
- 驱动 `--fake-only --seconds 60`：见 §4，11/11 检查通过。

**已修复的 harness 问题（诚实记录，非产品缺陷）**：
1. 短模式场景状态索引未递增（只重复 baseline）→ 修复后 6 状态依次通过；
2. 初版合成 mic 源使用生产 VoIP 编码（DTX=1）导致纯音能量在时间上非平稳（频带比 1.0–2.2 波动）→ 两个合成源改用 real libopus general-audio 模式并关闭 DTX（mic 仍 32 kbps、sound 96 kbps）；生产 VoIP DTX/FEC 编码由 `record()`（真实 `encodeVoice`）和 SFU `--simulate` 覆盖；
3. driver 将 fake 进程启动早期（~3 个句柄）当基线导致句柄增长误报 → 基线改为启动 5s 后首个样本（仍报告 first/baseline/last/max）；
4. `output_route_states_observed` 曾要求失败 episode 快照数≥5；显式 fallback 在同一 8ms tick 内完成恢复时 `Failing=true` 未被采样（通知/释放/参考重置均发生且故障 Verify 通过）→ 断言改为观察到的 episode 4–5，且以精确通知计数（retrying 4 次、fallback/defaultActive/selected/defaultSelected 各 1 次）为准；重跑 120s/60s 均通过；
5. driver `evaluate_resources` 变量误用（字符串 append）与 fake 进程墙钟未赋值 → 已修复并重验。

## 6. NATIVE-SOAK-30M 结果（独占本地 SFU 窗口，clean HEAD `13063fb`）

**clean run**：本地 2027-01-02 00:32:10 → 01:02:14（UTC `2027-01-01T16:32:10Z` → `17:02:14Z`）；clean rc.15 包 `qa/sandbox/phase5-rc15-clean/SoundIsle-Windows-x64/`（commit `13063fb3926…`、`native_app_tracked_dirty=false`、源码树 `498ade54…`、`SoundCore.exe` 14,266,368 B `e6c2a8bb…`、`SoundIsle.exe` `e90e4502…`、`LoopbackCapture.exe` `bcedcde6…`、18 文件 verify `ok:true`）；运行前后 `git status --porcelain -- native-app` 为空。soak 前先跑 60s clean 完整驱动验证（00:30:56–00:32:05）：**PASS**（2 客户端连接+gotAudio、2 个 mic 源/2 outputs、RTP in/out +6002 包、queueDrops/dropped/lost=0、goroutines 109、fake 14/14、HardClip=0、清理后端口 free）。

- **NATIVE-SOAK-30M**：driver `ok:true`，**46/46 检查通过**，`failures=[]`；SFU 窗口实测 **1800.0s**；fake-engine 实测 **1802.01s**（进程墙钟 1802.516s，exit 0）。
- **SFU 部分**（2× `SoundCore.exe --simulate`，mic-only，不启动 `LoopbackCapture`）：两客户端各 `connecting→connected` 恰一次、`gotAudio{kind:"mic",frames:30}` 各一次、notices=[]、bad=[]；181 个 `/stats` 样本（10s）；全程 2 用户 / 2 个 `mic` 源 / 2 outputs；`packetsIn Δ=180,000`、`packetsSent Δ=180,000`（各 3,136,140 字节，单调递增）；`queueDrops=0`、output `dropped=0`、output `totalLost=0`、upstream `packetsLost=0`；SFU goroutines 首/末/最大均为 **109**；181/181 进程存活样本。
- **进程资源**（181 样本，10s；RSS=WorkingSet，启动 5s 后基线）：server 66.9→28.3MB（max 67.93）、handles 212→270、CPU avg 1.52%；clientA 65.41→48.02MB（max 66.95）、321→404、3.06%；clientB 65.34→57.34MB（max 67.27）、339→404、3.03%；fakeEngine 66.79→62.02MB（max 67.54）、137→167、5.67%。
- **fake-engine 部分**（真实 `audioMix.run`/`outputEngine`/`inputEngine`/`record`/AEC(AGC 关)/libopus + fake 设备）：full 模式（shortMode=false）；**14/14** 故障（60.9–186.8s，其后约 1613s 无故障）；频带检查 181 项：baseline 30（27 通过 + 3 故障窗口跳过）、其余 5 状态各 30 全过、final 1 通过，**0 失败**；`underrun=2`（全源暂停 + 空闲释放，均在注入窗口内）、`routeReset=6`（均在注入窗口内）、`prebufferResume=9`、`emptyTicks=671`、`prebufferWaitTicks=19`、`primeTimeout=0`、`queuedMax=4`；failure/recovery episodes 5/5、fallbackEpisodes=1、selectionChanges=2、endpoints `EP-SPK1/EP-SPK2/EP-USB/EP-SPK3`；通知精确计数（output retrying 4/recovered 4/fallback 1/defaultActive 1/selected 1/defaultSelected 1；mic 3/3；monitor 1/1；无意外/AEC 回退通知）；bus frames **88,137**、Peak -14.42 dBFS、RMS -22.74 dBFS、limitedSamples=0、**HardClip=0**；sink attempts 88,137 / accepted 88,135（差 2 = 写失败）、openFailures=2、releases=8、maxQueue=4；echo 参考重置 ≥6；流水线 `encOpen=echoOpen=chainNew=5`、`encClose=echoClose=5`、`echoErrors=0`、`encEncode=echoProcess=80,429`；源 mic 89,743 / sound 89,814 `enqueued=encoded=decoded`、`decodeFails=0`；goroutine 2→7→3（仅常驻 `audioMix.run`）、GC heap 1.22MB、源缓冲高水位 7680；最终默认输出 `EP-SPK3` 打开/健康、mic `EP-MIC3` ready、monitor `EP-MON` ready、AGC off、gains 100/100。
- **清理**：自启动进程全部退出（`residualPids=[]`）、临时目录删除、netstat 复核 `udp/17838 free, tcp/17839 free, tcp/18081 free`；无残留 SoundCore/LoopbackCapture/native-soak.test/SoundIsle-local-server 进程。
- **clean gate**（soak 清理后、端口仍属本窗口；每步后只读 netstat 复核 17838/17839/18081 全 free）：
  - 完整无限制 `go test -tags soundnative -count=1 ./...`：**PASS** `ok soundisle 4.196s`，**205 个顶层测试**（= 既有 201 + 新增 4；含两个端口绑定旧测试）。
  - C# `qa/test_volume_routing.py` **120/120**、`qa/test_device_routing.py` **39/39**。
  - `qa/audio_sfu_smoke.py --mic-only`（clean 包 + clean HEAD 重建服务器 sha256 `3e01be77…`）：**3 项功能 PASS + 1 项显式 skip**（两客户端入会、模拟麦克风、观众解码 30 帧 mic；系统声音采集/helper 有意跳过，**未验证**，skip 不算 pass）。首两次尝试因 smoke 的临时状态位于 `%TEMP%`、本会话子进程不可写该处而退出 2（已知沙箱限制；同一服务器在 `STATE_DIRECTORY` 位于工作区时正常，driver 完整运行即如此）；把 TEMP/TMP 重定向到 gitignore 的 `qa/sandbox/phase4-soak/tmp-smoke` 后 PASS。首失败与重试日志均保留在 sandbox。
  - 运行前后 `git status --porcelain -- native-app` 均为空；HEAD `13063fb392663e460f8f91c144fa765e821e2a09`。
- 证据：`qa/evidence/audio-native-soak-20270101/native-soak-30m-summary.json`（driver 脱敏摘要，含 181 个进程样本与 181 个 `/stats` 样本、46 项检查、资源汇总、清理）、`fake-engine-telemetry.json`（完整 fake-engine 遥测）、`native-soak-30m-driver.log`、`clean-post-gate-summary.json`、`native-sfu-smoke-mic-only.json/.log`、`go-test-full.log`、`go-test-list-full.txt`、`csharp-*.json/.log`、`clean-package-provenance.json`、`clean-full-validation-60s-summary.json`、`post-run-process-check.txt`。
- 边界：无生产/SFU/Nginx/协议/默认值改动；无真实设备、真实听感、真实系统声音采集；`--simulate` 不经过混音器；本地 loopback、mic-only；clean 包为 commit `13063fb` 的临时 `--no-zip` 构建（非最终发布包）。

## 7. 未验证 / 风险

- 真实设备与真实听感：fake engine 只证明代码路径/混音/增益/静音/欠载/路由状态；不证明真实声卡播放质量、真实麦克风 AEC/NS/AGC 效果、真实蓝牙/USB 热插拔、真实默认设备切换瞬态、真机 30 分钟稳定性。
- SFU `--simulate` 为本地 loopback、mic-only、无系统共享声音；不覆盖真实网络丢包/抖动/NAT/防火墙、SFU 生产部署、共享声音轨道（`sound`）SFU 转发、`--simulate` 不经过混音器的既有边界。
- 合成源为纯音（500/750/1600 Hz），非语音/音乐；Opus 频带比值验证增益/静音/路由，不等价于真实听感。
- `record()` 的 AEC 参考来自 fake 播控环回（真实回声参考缓冲 + 真实 1600/500/750 Hz 合成播放）；不是真实房间回声路径；AEC 合成测试既有结论仍适用（ERLE 约 38 dB 等），真实房间未验收。
- 真实 UI（共享声音按钮/对话框/徽标/设备设置/重试按钮）未点击/未渲染验收。
- `audioMix.run` 无生产停止 API（既有设计），测试进程关停后保留 1 个 mix 协程直到进程退出；driver 以独立进程结束它。
- 成品二进制包含 inert nil 钩子字段（非测试模式）；源码树/二进制哈希已在 §0/§5 记录。

## 8. 产物与命令

- 代码（已提交于 `13063fb`）：`app/audio_native_windows.go`、`app/audio_devices_windows.go`（最小 nil 钩子）；新增 `app/audio_soak_test.go`、`app/audio_soak_fakes_test.go`、`app/audio_soak_faults_test.go`；新增 `qa/native_soak.py`；文档 `docs/native-soak-rc15-20270101.md`、`qa/README.md`、`qa/evidence/README.md`、`README.md`。
- 证据：`qa/evidence/audio-native-soak-20270101/`——`summary.md`、`native-soak-30m-summary.json`（726,773 B）、`fake-engine-telemetry.json`（581,366 B）、`native-soak-30m-driver.txt`、`clean-post-gate-summary.json`、`native-sfu-smoke-mic-only.json/.txt`、`go-test-full.txt`、`go-test-list-full.txt`、`csharp-*.json` + `csharp-regressions.txt`、`clean-package-provenance.json`、`clean-full-validation-60s-summary.json`、`verify-package-clean.txt`、`post-run-process-check.txt`、`short-validation-*.json`、`offline-full-schedule-900s-*.json`、`go-test-offline-skip-port.txt`、`go-test-list.txt`、`go-vet.txt`、`build-summary-rc15-soak.json`、`verify-package.txt`、`selfcheck-codec.txt`/`selfcheck-loopback.txt`。`.log` 文件（同名）按仓库 `.gitignore` 仅留在 sandbox/工作树；可提交副本为 `.txt`。所有已复制证据已扫描无本地路径/用户名；raw 运行日志（含本机路径）仅留在 gitignore 的 `qa/sandbox/phase4-soak/runs/`，不提交。
- clean 包（临时、非最终发布包）：`qa/sandbox/phase5-rc15-clean/SoundIsle-Windows-x64/`（gitignore；最终 ZIP/标签/打包由 lead 复核后执行）。
- 复跑命令见 §3.5、§4 与 `qa/README.md`（完整模式仅在 lead 宣布独占本地 SFU 端口窗口后运行）。
- 复跑命令见 §3.5、§4 与 `qa/README.md`（完整模式仅在 lead 宣布独占本地 SFU 端口窗口后运行）。
