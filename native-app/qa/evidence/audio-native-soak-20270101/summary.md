# phase 4b 证据摘要 — fake device/engine 注入与 NATIVE-SOAK-30M（rc.15，2027-01-01/02）

候选版本 `0.2.0-rc.15`；**代码已由 lead 提交于 commit `13063fb`**；**clean 30 分钟长稳基于该 commit 重新构建的 clean 包运行通过**（native-app tracked dirty=false，`git status --porcelain -- native-app` 运行前后为空）；本证据/文档更新已由 lead 复核并随本次提交落库；未推送、未打标签、未改 `qa/dist/` / `release/` / 桌面运行时 / 最终包 / 生产配置。详细设计、故障矩阵、断言与未验证范围见 [`../../docs/native-soak-rc15-20270101.md`](../../docs/native-soak-rc15-20270101.md)。raw 运行日志（含本机路径）在 gitignore 的 `qa/sandbox/phase4-soak/runs/`，不提交。

## 范围（诚实边界）

- **SFU/信令/RTP 部分**：2× rc.15 `SoundCore.exe --simulate`（仅模拟麦克风，不启动 `LoopbackCapture`）加入本地临时 `--club` SFU（UDP 17838 / TCP 17839 / loopback `/stats` 18081）；覆盖信令、WebRTC 建立、RTP/Opus 收发的真实进程长稳。**`--simulate` 跳过混音器**。
- **fake-engine 部分**：`TestNativeSoakFakeEngine`（`SOUNDISLE_SOAK_SECONDS` 门控）用 fake 实时 waveOut/waveIn 驱动真实 `audioMix.run`/`outputEngine`/`playoutGovernor`/`takeFramePCM`/软限幅/`record`/`inputEngine`/`micChain`/SpeexDSP AEC(AGC 关)/libopus，真实 Opus 环回源（mic 500 Hz / sound 750 Hz）与耳返 1600 Hz；覆盖混音/独立增益/静音/全局 deaf/耳返/欠载/预缓冲/设备路由/回退/退避/14 项故障注入。
- **未覆盖**：真实声卡/麦克风/扬声器、真实听感、真实 USB/蓝牙热插拔、真实网络丢包/抖动、真实系统声音采集与回声排除、WinForms 点击/渲染、AEC/AGC 听感、端到端立体声、Win10/NVIDIA/QSV。真实听感仍未验证。
- 生产代码只新增 nil 默认的只读遥测/测试钩子（`outputHooks.telemetry`、`captureHooks.observe`、`audioMix.testHooks`、`recordHooks.observe`），成品二进制无 fake 模式/测试 CLI/测试环境变量；AGC 仍默认关；生产默认与策略未改。

## 结果

| 项 | 结果 | 证据 |
|---|---|---|
| Go 离线测试（跳过端口绑定测试）`go test -tags soundnative -count=1 -skip '^(TestPublicAddress|TestBrowserMedia)$' ./...` | **PASS**：`ok soundisle 4.0s`；顶层测试 **205** = 既有 201 + 新增 4 | `go-test-offline-skip-port.txt`、`go-test-list.txt` |
| Go **clean gate 完整无限制** `go test -tags soundnative -count=1 ./...`（clean HEAD 13063fb，端口窗口内） | **PASS**：`ok soundisle 4.196s`；顶层测试 **205**（含 17838 端口绑定旧测试） | `go-test-full.txt`、`go-test-list-full.txt` |
| Go 新增 helper/引擎测试 `-count=5` | **PASS**（1.47s） | sandbox 日志 |
| `go vet -tags soundnative ./...` | **PASS**（退出 0） | `go-vet.log` |
| C# `qa/test_volume_routing.py` | **120/120**（clean gate 重跑） | `csharp-volume-routing.json`、`csharp-regressions.txt` |
| C# `qa/test_device_routing.py` | **39/39**（clean gate 重跑） | `csharp-device-routing.json`、`csharp-regressions.txt` |
| clean rc.15 临时包（commit 13063fb，`--no-zip`） | `qa/sandbox/phase5-rc15-clean/SoundIsle-Windows-x64/`；18 文件；commit `13063fb3926…`、dirty=false；源码树 `498ade54…`；`SoundCore.exe` 14,266,368 B `e6c2a8bb…`、`SoundIsle.exe` `e90e4502…`、`LoopbackCapture.exe` `bcedcde6…`；`verify_package.py` `ok:true` | `clean-package-provenance.json` |
| 临时包自检 | `SoundCore.exe --codec-test` 退出 0；`LoopbackCapture.exe --check-support` 退出 0 | `selfcheck-codec.log`、`selfcheck-loopback.log` |
| fake-engine 短验证 120s（离线、无端口） | **PASS**：122.00s；14/14 故障；57 checks；0 失败；5610 帧；HardClip=0 | `short-validation-fake-engine-120s.json` |
| driver `--fake-only --seconds 60`（离线、无端口） | **PASS**：11/11；fake 进程 62.56s；RSS 66.65→67.13MB、句柄 137→155、CPU 5.38%；临时目录已删；连续两次通过 | `short-validation-fake-only-driver-60s.json` |
| fake-engine 900s 完整模式（离线、无端口；15 个 60s 周期） | **PASS**：902.02s；14/14 故障（60.9–186.8s，后 713s 干净尾段）；91 频带检查（88 clean 全过、3 故障窗口跳过）；`underrun=2`/`routeReset=5`；bus 43857 帧、HardClip=0；goroutine 2→7→3；RSS 67.16→59.61MB；句柄 149→161；30/30 存活 | `offline-full-schedule-900s-summary.json`、`offline-full-schedule-900s-telemetry.json` |
| 60s clean 完整驱动验证（clean 包；SFU + fake engine） | **PASS**（exit 0）：2 客户端连接+gotAudio、2 mic 源/2 output、RTP in/out +6002 包、queueDrops/lost=0、goroutines 109、fake 14/14、HardClip=0、清理后端口 free | `clean-full-validation-60s-summary.json` |
| **NATIVE-SOAK-30M clean run（独占本地 SFU 窗口，HEAD 13063fb）** | **PASS**：driver `ok:true`，**46/46 checks**；本地 2027-01-02 00:32:10–01:02:14；SFU 窗口 **1800.0s**；fake-engine **1802.01s**（进程墙钟 1802.516s）；SFU 2 客户端/2 mic 源/2 output 全程稳定，RTP in/out 各 Δ=**180,000** 包（3,136,140 B），queueDrops=0、dropped=0、totalLost=0、upstream packetsLost=0、goroutines 109 稳定；fake 14/14 故障、181 频带检查（178 clean 全过、3 故障窗口跳过、0 失败）、HardClip=0、88,137 帧、源各 ~89.7k 帧 0 decodeFails；进程 181/181 存活、RSS/句柄有界；清理后 own PIDs 退出、临时目录删除、端口 free | `native-soak-30m-summary.json`、`fake-engine-telemetry.json`、`native-soak-30m-driver.txt`、`clean-post-gate-summary.json` |
| `qa/audio_sfu_smoke.py --mic-only`（clean 包 + clean HEAD 重建服务器 `3e01be77…`） | **3 项功能 PASS + 1 项显式 skip**：两客户端入会、模拟麦克风、观众解码 30 帧 mic；**系统声音采集/helper 有意跳过、未验证（skip 不算 pass）**。首两次尝试因 `%TEMP%` 子进程写入限制失败（exit 2，无 team.json）；TEMP/TMP 重定向到 gitignore 的 `qa/sandbox/phase4-soak/tmp-smoke` 后 PASS | `native-sfu-smoke-mic-only.json/.txt`、`clean-post-gate-summary.json` |
| clean gate 端口复核 | 每步后（go test / C# / smoke：`udp/17838 free`、`tcp/17839 free`、`tcp/18081 free`）；无残留 SoundCore/LoopbackCapture/native-soak.test/SoundIsle-local-server 进程 | `clean-post-gate-summary.json`、`post-run-process-check.txt` |

## NATIVE-SOAK-30M clean run 关键数值（HEAD 13063fb，clean 包）

- 时间：本地 `2027-01-02 00:32:10` → `01:02:14`（UTC `2027-01-01T16:32:10Z` → `17:02:14Z`）；SFU 窗口 1800.0s；fake-engine 1802.01s（进程墙钟 1802.516s）；60s 验证在 soak 前 00:30:56–00:32:05 PASS。
- SFU：`clientA/B connection = [connecting, connected]`（各恰一次）、`gotAudio = [{frames:30, kind:mic}]`、notices=[]、bad=[]；181 `/stats` 样本；始终 2 用户/2 个 `mic` 源/2 outputs；`packetsIn Δ=180,000`、`packetsSent Δ=180,000`、bytesIn/bytesSent Δ 各 3,136,140；单调；`maxQueueDrops=0`、`maxOutputDropped=0`、`maxOutputTotalLost=0`、`maxUpstreamPacketsLost=0`；goroutines 首/末/最大=109；181/181 存活样本。
- 进程资源（181 样本，10s）：server RSS 66.9→28.3MB（max 67.93）、handles 212→270、CPU avg 1.52%；clientA 65.41→48.02MB（max 66.95）、321→404、3.06%；clientB 65.34→57.34MB（max 67.27）、339→404、3.03%；fakeEngine 66.79→62.02MB（max 67.54）、137→167、5.67%。
- fake-engine：full 模式；14/14 故障（60.9–186.8s）；频带：baseline 30（27 过/3 跳过）、mic200_sound50 30、sound_muted 30、mic_muted_sound200 30、deaf_global 30、restored 30、final_clean_tail 1，全部 clean 通过；`underrun=2`、`routeReset=6`（均在注入窗口）、`prebufferResume=9`、`emptyTicks=671`、`prebufferWaitTicks=19`、`primeTimeout=0`、`queuedMax=4`、failure/recovery 5/5、fallback=1、selectionChanges=2、endpoints EP-SPK1/EP-SPK2/EP-USB/EP-SPK3。
- 通知精确计数：output retrying 4/recovered 4/fallback 1/defaultActive 1/selected 1/defaultSelected 1；mic 3/3；monitor 1/1；无意外通知/AEC 回退。
- bus：frames **88,137**、Peak -14.42 dBFS、RMS -22.74 dBFS、limitedSamples=0、**HardClip=0**；sink attempts 88,137 / accepted 88,135（差 2 = 写失败）、openFailures=2、releases=8、maxQueue=4；echo 参考重置 ≥6。
- 流水线/源：`encOpen=echoOpen=chainNew=5`、`encClose=echoClose=5`、`echoErrors=0`、`encEncode=echoProcess=80,429`；mic `enqueued=encoded=decoded=89,743`、sound `89,814`，`decodeFails=0`。
- 运行期资源：goroutine 2→7→3（仅常驻 `audioMix.run`）；GC heap 1.22MB；源缓冲高水位 7680；最终输出默认 EP-SPK3 打开/健康，mic EP-MIC3 ready，monitor EP-MON ready，AGC off、gains 100/100。
- 清理：`ownPidsExited=true`、`residualPids=[]`、`tempRemoved=true`、ports `{udp/17838:free, tcp/17839:free, tcp/18081:free}`。

## fake-engine 短验证/离线关键数值（committed 13063fb 及后续 clean 验证）

- 120s：频带 `mic200/sound50=[3.999,0.250,1.006]`、`sound_muted=[1.000,0.000,1.006]`、`mic_muted_sound200=[0.000,3.999,1.007]`、`deaf=[0.000,0.000,1.118]`、`restored=[1.001,1.000,1.000]`、final `[1.001,1.000,1.014]`；bus 5610 帧、HardClip=0；14/14 故障；57 checks。
- 900s 完整模式（离线）：14/14 故障、91 频带检查、`underrun=2`/`routeReset=5`、bus 43857 帧、HardClip=0、源各 ~44.7k 帧 0 decodeFails、goroutine 2→7→3、RSS 67.16→59.61MB、handles 149→161、CPU ~5%、30/30 存活。
- 短验证中修复的均为 harness 问题（非产品缺陷）：短模式状态索引未递增；合成源初版 DTX=1 导致纯音能量非平稳（改 real libopus general-audio 且 DTX 关；生产 VoIP DTX/FEC 由 `record()` 与 SFU `--simulate` 覆盖）；driver 句柄基线、变量误用、fake 墙钟、`output_route_states_observed` episode 快照数过严（改 4–5 + 精确通知计数）、netstat 本地代码页解码。详见文档 §5。

## 关键实现文件

- `app/audio_native_windows.go`、`app/audio_devices_windows.go`：最小 nil 钩子（无生产行为变化）。
- 新增 `app/audio_soak_test.go`、`app/audio_soak_fakes_test.go`、`app/audio_soak_faults_test.go`（测试文件，不进 `SoundCore.exe`）。
- 新增 `qa/native_soak.py`（`--fake-only` 离线 / 完整模式独占窗口；只读 `netstat -ano` 端口检查，不探测/不绑定/不杀未知进程；脱敏输出）。
- 文档：`docs/native-soak-rc15-20270101.md`、`qa/README.md`、`README.md`、`qa/evidence/README.md`。

## 过程说明（诚实记录）

- 端口绑定测试 `TestPublicAddress`（UDP 17838）与 `TestBrowserMedia` 在离线阶段按 lead 独占端口要求跳过；clean gate 的完整无限制运行两者均执行并通过（`ok soundisle 4.196s`）。
- `audio_sfu_smoke.py` 的临时目录在 `%TEMP%`，本会话子进程无法在该处写入状态（server exit 2 / 无 team.json）；重定向 TEMP/TMP 到工作区 gitignore 的 `qa/sandbox/phase4-soak/tmp-smoke` 后 PASS。属已知沙箱/环境限制，不是产品缺陷；首失败与重试日志均保留。
- 22:49:45 指向 17839 的外部 TCP 探测**不是本 agent**：本 agent 在获得 GO 前从未运行 driver 完整模式或任何 connect/bind/端口探测；端口检查仅在窗口内以只读 `netstat -ano` 进行。
- clean run 全程未修改 repo 文件（除最终证据复制/文档 §6 更新在 lead 指示后进行）；raw 日志不提交。
