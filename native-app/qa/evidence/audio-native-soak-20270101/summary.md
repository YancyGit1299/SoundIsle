# phase 4b 证据摘要 — fake device/engine 注入与 NATIVE-SOAK-30M（rc.15，2027-01-01）

候选版本 `0.2.0-rc.15`；分支 `test/native-audio-rc14`（基于 `33cfef9`）；本轮**未提交、未推送、未改 `qa/dist/` / `release/` / 桌面运行时 / 最终包 / 生产配置**。详细设计、故障矩阵、断言与未验证范围见 [`../../docs/native-soak-rc15-20270101.md`](../../docs/native-soak-rc15-20270101.md)。raw 运行日志（含本机路径）在 gitignore 的 `qa/sandbox/phase4-soak/runs/`，不提交。

## 范围（诚实边界）

- **SFU/信令/RTP 部分**：2× rc.15 `SoundCore.exe --simulate`（仅模拟麦克风，不启动 `LoopbackCapture`）加入本地临时 `--club` SFU（UDP 17838 / TCP 17839 / loopback `/stats` 18081）；覆盖信令、WebRTC 建立、RTP/Opus 收发的真实进程长稳。**`--simulate` 跳过混音器**。
- **fake-engine 部分**：`TestNativeSoakFakeEngine`（`SOUNDISLE_SOAK_SECONDS` 门控）用 fake 实时 waveOut/waveIn 驱动真实 `audioMix.run`/`outputEngine`/`playoutGovernor`/`takeFramePCM`/软限幅/`record`/`inputEngine`/`micChain`/SpeexDSP AEC(AGC 关)/libopus，真实 Opus 环回源（mic 500 Hz / sound 750 Hz）与耳返 1600 Hz；覆盖混音/独立增益/静音/全局 deaf/耳返/欠载/预缓冲/设备路由/回退/退避/14 项故障注入。
- **未覆盖**：真实声卡/麦克风/扬声器、真实听感、真实 USB/蓝牙热插拔、真实网络丢包/抖动、真实系统声音采集与回声排除、WinForms 点击/渲染、AEC/AGC 听感、端到端立体声、Win10/NVIDIA/QSV。真实听感仍未验证。
- 生产代码只新增 nil 默认的只读遥测/测试钩子（`outputHooks.telemetry`、`captureHooks.observe`、`audioMix.testHooks`、`recordHooks.observe`），成品二进制无 fake 模式/测试 CLI/测试环境变量；AGC 仍默认关；生产默认与策略未改。

## 结果

| 项 | 结果 | 证据 |
|---|---|---|
| Go 离线测试（跳过端口绑定测试）`go test -tags soundnative -count=1 -skip '^(TestPublicAddress|TestBrowserMedia)$' ./...` | **PASS**：`ok soundisle 4.0s`；顶层测试 **205** = 既有 201 + 新增 4 | `go-test-offline-skip-port.log`、`go-test-list.txt` |
| Go 新增 helper/引擎测试 `-count=5` | **PASS**（1.47s，含 3 个新 helper 测试 + 既有 output/input/record/mix 测试） | 文档 §5；log 在 sandbox |
| `go vet -tags soundnative ./...` | **PASS**（退出 0） | `go-vet.log` |
| C# `qa/test_volume_routing.py` | **120/120** | `csharp-volume-routing.json/.log` |
| C# `qa/test_device_routing.py` | **39/39** | `csharp-device-routing.json/.log` |
| 临时 rc.15 构建（`--no-zip`，非最终包） | 成功 4.1s，18 文件；源码树 `498ade54…`；`SoundCore.exe` 14,266,368 B `e6c2a8bb…`；`qa/sandbox/phase4-soak-rc15-final/SoundIsle-Windows-x64/` | `build-summary-rc15-soak.json` |
| `verify_package.py --expect-version 0.2.0-rc.15` | `ok:true`，18 文件 | `verify-package.log` |
| 临时包自检 | `SoundCore.exe --codec-test` 退出 0；`LoopbackCapture.exe --check-support` 退出 0 | `selfcheck-codec.log`、`selfcheck-loopback.log` |
| fake-engine 短验证 120s（离线、无端口） | **PASS**：实测 122.00s；14/14 故障；57 checks；0 失败；5610 帧；HardClip=0 | `short-validation-fake-engine-120s.json` |
| fake-engine 短验证 60s（离线、无端口；短模式 4s 状态/0.96s settle） | **PASS**：14/14 故障；全部检查通过 | sandbox 日志（driver run） |
| driver `--fake-only --seconds 60`（离线、无端口；进程采样/清理） | **PASS**：11/11 检查；fake 进程 62.56s；RSS 66.65→67.13MB、句柄 137→155、CPU 平均 5.38%；临时目录已删；连续两次通过 | `short-validation-fake-only-driver-60s.json` |
| fake-engine 中长验证 900s（离线、无端口；完整模式 15 个 60s 周期） | **PASS**：实测 902.02s；14/14 故障（60.9–186.8s，之后 713s 干净尾段）；91 项频带检查（88 clean 全过、3 故障窗口跳过、0 失败）；`underrun=2`/`routeReset=5`/`prebufferResume=8`；bus 43857 帧、HardClip=0；源各 ~44.7k 帧 0 decodeFails；goroutine 2→7→3；RSS 67.16→59.61MB、句柄 149→161、CPU 平均 ~5%、30/30 存活样本 | `offline-full-schedule-900s-summary.json`、`offline-full-schedule-900s-telemetry.json` |
| **NATIVE-SOAK-30M（独占本地 SFU 窗口）** | *(待 lead 宣布窗口后运行并填写：实际墙钟、SFU `/stats`/RTP/事件、fake-engine 14 故障全量遥测、进程 RSS/句柄/CPU、清理/端口复核、无限制全量 Go 测试)* | `native-soak-30m-summary.json`、`fake-engine-telemetry.json` |

## fake-engine 120s 关键数值（真实路径 + fake 设备）

- 混音增益/静音/耳返（fake sink 实际收到的限幅后 PCM 频带功率比 vs baseline，理论值 4 / 0.25 / 0 / 1）：`mic200/sound50` **[3.999, 0.250, 1.006]**；`sound 静音` **[1.000, 0.000, 1.006]**；`mic 静音/sound200` **[0.000, 3.999, 1.007]**；`全局 deaf` **[0.000, 0.000, 1.118]**（耳返 1600 Hz 仍播放）；`restored` **[1.001, 1.000, 1.000]**；`final_clean_tail` **[1.001, 1.000, 1.014]**。
- bus：`frames=5610`、`peak=-14.48 dBFS`、`rms=-23.15 dBFS`、`HardClip=0`、`LimitedSamples=0`；`bus.Frames - sink.SubmitOK = 2` 恰等于写失败 2。
- 输出状态：`underrun=2`（全源暂停 + 空闲释放，均在注入窗口内）、`routeReset=5`（在故障窗口内）、`prebufferResume=8`、`prebufferWaitTicks=15`、`primeTimeout=0`、`queuedMax=4`（cap 4）、`failureEpisodes/recoveryEpisodes=5/5`（显式 fallback 当次跨快照；重跑可为 4/4，断言接受 4–5 并以通知精确计数为准）、`fallbackEpisodes=1`、`selectionChanges=2`；endpoints `EP-SPK1/EP-SPK2/EP-USB/EP-SPK3`。
- 输入状态：mic `failureEpisodes=3`、`maxFailures=1`、endpoints `EP-MIC/EP-MIC2/EP-MIC3`；monitor `failureEpisodes=1`、`maxFailures=1`。
- 流水线：`encOpen=echoOpen=chainNew=5`、`encClose=echoClose=5`、`echoErrors=0`、`encEncode=echoProcess=5282`；源 `mic enqueued/encoded/decoded=5719/5719/5719`、`sound=5786/5786/5786`、`decodeFails=0`。
- 资源：goroutine 基线 2 → 运行峰值 7 → 关停后 3（仅常驻 `audioMix.run`）；关停 GC 后 Go heap 0.81MB；源缓冲高水位 7680 样本（生产 trim 6720+960 上界）；sink `Releases=8`、`OpenFailures=2`、`WriteFailures=2`。
- 通知精确计数：output `retrying=4`/`recovered=4`/`fallback=1`/`default_active=1`/`selected=1`/`default_selected=1`；mic `retrying=3`/`recovered=3`；monitor `retrying=1`/`recovered=1`；无意外通知/AEC 回退通知。

## fake-engine 900s 完整模式（15 个 60s 周期）关键数值

- 故障在一次 baseline 窗口内可连续注入（同一时刻一个）：14 项集中 60.9–186.8s，随后 713s 无故障；`underrun=2` 与 `routeReset=5` 全部落在注入窗口；干净尾段无欠载/路由重置。
- 频带检查 91 项：baseline 15（3 项故障窗口跳过、12 通过），其余 5 状态各 15 全过，final 1 项通过；0 失败。
- bus `frames=43857`、`peak=-14.43 dBFS`、`rms=-22.74 dBFS`、`limitedSamples=0`、`HardClip=0`；sink `SubmitAttempts=43857 / SubmitOK=43855`（差 2 = 写失败）、`OpenFailures=2`、`Releases=8`、`WriteFailures=2`、`MaxQueue=4`。
- 流水线 `encOpen=echoOpen=chainNew=5`、`encClose=echoClose=5`、`echoErrors=0`、`encEncode=echoProcess=40029`；源 mic/sound 各 `enqueued=encoded=decoded=44667/44761`、`decodeFails=0`；队列最大 4、源缓冲高水位 7680。
- goroutine 基线 2、运行期恒 7、关停后 3；GC 后 Go heap 0.89MB（运行期 0.65–3.39MB）；driver 采样 fake 进程 RSS 67.16→59.61MB（max 67.16）、句柄 149→161、CPU 平均约 5%、30/30 样本存活。

## 关键实现文件

- `app/audio_native_windows.go`、`app/audio_devices_windows.go`：最小 nil 钩子（无生产行为变化）。
- 新增 `app/audio_soak_test.go`、`app/audio_soak_fakes_test.go`、`app/audio_soak_faults_test.go`（测试文件，不进 `SoundCore.exe`）。
- 新增 `qa/native_soak.py`（`--fake-only` 离线 / 完整模式独占窗口；只读 `netstat -ano` 端口检查，不探测/不绑定/不杀未知进程；脱敏输出）。
- 文档：`docs/native-soak-rc15-20270101.md`、`qa/README.md`、`README.md`、`qa/evidence/README.md`。

## 过程说明（诚实记录）

- 端口绑定测试 `TestPublicAddress`（UDP 17838）与 `TestBrowserMedia`（浏览器测试）在离线阶段按 lead 独占端口要求跳过；全量无限制运行在独占窗口清理后补跑并记录。
- 短验证中修复的均为 **harness 问题**（非产品缺陷）：短模式状态索引未递增；合成源初版使用 DTX=1 导致纯音能量非平稳（改用 real libopus general-audio 且 DTX 关；生产 VoIP DTX/FEC 仍由 `record()` 与 SFU `--simulate` 覆盖）；driver 句柄基线取到启动瞬间、`evaluate_resources` 变量误用、fake 墙钟未赋值；`output_route_states_observed` 对“显式 fallback 在同一 tick 内恢复”的 episode 快照数要求过严（改为 4–5 + 精确通知计数）。详见 `../../docs/native-soak-rc15-20270101.md` §5。
- 22:49:45 指向 17839 的外部 TCP 探测**不是本 agent**：本 agent 在窗口前从未运行 driver 完整模式或任何 connect/bind/端口探测；端口检查仅在获得窗口后由 driver 以只读 `netstat -ano` 进行。
