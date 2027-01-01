# QA 证据索引

所有日志/JSON 均为小文本，随仓库保留；大的便携 ZIP 与视频产物在 `qa/dist/`、`qa/capture/results/`（已 gitignore）。

## `audio-native-soak-20270101/` — phase 4b：测试专用 fake device/engine 注入与 NATIVE-SOAK-30M（rc.15）

- 生产代码仅新增 nil 默认的只读遥测/测试钩子（`outputHooks.telemetry`、`captureHooks.observe`、`audioMix.testHooks`、`recordHooks.observe`），成品无 fake 模式/测试 CLI/测试环境变量；AGC 仍默认关，生产默认/策略/SFU/协议未改。新增测试文件 `app/audio_soak_*_test.go`（不进 `SoundCore.exe`）与 `qa/native_soak.py`；详见 `../../docs/native-soak-rc15-20270101.md` 与 `summary.md`。
- **fake-engine 离线验证**：`short-validation-fake-engine-120s.json`（真实 `audioMix`/`outputEngine`/`record`/`inputEngine`/AEC/libopus + fake 实时设备 + 真实 Opus 环回源；14/14 故障、57 checks、0 失败、`HardClip=0`；频带比 4/0.25/0/1 等）；`short-validation-fake-only-driver-60s.json`（driver 进程采样/清理验证，RSS/句柄稳定）；`offline-full-schedule-900s-summary.json` + `offline-full-schedule-900s-telemetry.json`（完整模式 15 个 60s 周期、14 故障、91 频带检查、713s 干净尾段，实测 902s）。
- **NATIVE-SOAK-30M clean run（HEAD `13063fb`，本地 2027-01-02 00:32:10–01:02:14）PASS**：`native-soak-30m-summary.json`（726,773 B；driver 脱敏摘要：2× `--simulate` 本地 SFU 仅 mic 客户端 + fake-engine 并行；1800s 窗口、181 个 `/stats` 与 181 个进程样本、46/46 检查）——SFU 2 用户/2 mic 源/2 outputs 全程稳定、RTP in/out 各 Δ=180,000 包（3,136,140 B）、`queueDrops=0`/`outputDropped=0`/`outputTotalLost=0`/`upstreamPacketsLost=0`、goroutines 109 稳定；进程 RSS/句柄有界（server 66.9→28.3MB/212→270，clientA 65.41→48.02MB/321→404，clientB 65.34→57.34MB/339→404，fake 66.79→62.02MB/137→167）；cleanup ownPidsExited、tempRemoved、ports free。`fake-engine-telemetry.json`（581,366 B；14/14 故障、181 频带检查 0 失败、88,137 帧、`HardClip=0`、goroutine 2→7→3、GC heap 1.22MB、源各 ~89.7k 帧 0 decodeFails）；`native-soak-30m-driver.txt`；`clean-full-validation-60s-summary.json`（soak 前 60s 完整驱动验证 PASS）。(`short-validation-*`、`offline-full-schedule-900s-*` 为更早离线验证。)
- **clean gate（soak 清理后、端口窗口内；每步后 17838/17839/18081 free）**：`go-test-full.txt` + `go-test-list-full.txt`（完整无限制 Go 测试 PASS `ok soundisle 4.196s`，**205** 顶层测试）；`csharp-volume-routing.json`（**120/120**）、`csharp-device-routing.json`（**39/39**）、`csharp-regressions.txt`；`native-sfu-smoke-mic-only.json/.txt`（clean 包 + clean 构建服务器 `3e01be77…`：**3 项功能 PASS + 1 项显式 skip**——系统声音采集/helper 有意跳过、**未验证**，skip 不算 pass；首两次因 `%TEMP%` 子进程写入限制失败，TEMP/TMP 重定向到 sandbox 后 PASS）；`clean-post-gate-summary.json`、`post-run-process-check.txt`（无残留进程）；`clean-package-provenance.json`（commit `13063fb`、dirty=false、源码树 `498ade54…`、`SoundCore.exe e6c2a8bb…`、verify `ok:true`）、`verify-package-clean.txt`。离线回归另有 `go-test-offline-skip-port.txt`（跳过端口绑定测试；205 通过）、`go-vet.txt`、`go-test-list.txt`、`build-summary-rc15-soak.json`、`verify-package.txt`、`selfcheck-codec.txt`/`selfcheck-loopback.txt`。
- 未验证：真实音频设备/听感、真实 USB/蓝牙热插拔、真实网络丢包、真实系统共享声音采集与回声、WinForms 真实点击、AEC/AGC 听感、端到端立体声、Win10/NVIDIA/QSV。raw 运行日志（含本机路径）仅保留在 gitignore 的 `qa/sandbox/phase4-soak/runs/`。

## `audio-native-rc15-20270101/` — 当前候选 `0.2.0-rc.15` 的独立共享声音音量/静音验证

- rc.15 新增每成员独立的共享声音音量（0–200%，默认 100%）与静音（保留画面、不影响语音），协议 `{"t":"volume","id","kind":"mic"|"sound","volume"}` 与 `{"t":"mute","id","kind","muted"}`；旧无 kind 音量仍按语音；确认事件保留 `value` 并增加 `kind/volume/muted`。Go 混音按 `audioSource.kind` 取独立增益；C# 新增 `VolumeRouting.cs`、共享声音按钮/对话框与成员徽标。**候选，仅临时目录构建验证（未写 `qa/dist/`、无最终 ZIP/标签）**。
- `go-test-rc15.log`、`go-vet-rc15.log`：离线全量测试/vet 通过（**201 个顶层测试**，最终 `ok soundisle 4.216s`；`go-test-list-rc15.txt` 为测试清单）；`verification-volume-tests-rc15.log`：11 个新增测试 `-v`；`verification-repeat5-rc15.log`：新增 11 项 `-count=5` 通过（0.176s）；`go-test-rc15-skip-port.log`：端口冲突期间跳过两个绑定 17838 的旧测试后的通过记录（4.275s）。
- `csharp-volume-routing.log/.json`：`checks=120, failures=0`（纯逻辑，无窗口/无音频设备/不联网；`JavaScriptSerializer` 校验精确 JSON）；`csharp-device-routing.log/.json`：`checks=39, failures=0`（rc.14 回归）。
- `protocol-examples.json`：请求/确认事件/旧事件兼容/状态语义示例；`build-summary-rc15.json`：临时构建版本、源码树 `b640e24b…` 与产物哈希；`build-rc15.log`（`--tests` 构建）、`verify-rc15.log`（18 文件 `ok:true`，`VERSION == 0.2.0-rc.15`）、`selfcheck-codec-rc15.log`/`selfcheck-loopback-rc15.log`：自检通过。
- 未做：真实音频/可见窗口/真实点击/SFU 冒烟/30 分钟长稳；`--simulate` 不经过混音器（混音由真实 PCM 帧单测覆盖）。全量 Go 测试两次因 Phase 3 web 测试的 `SoundIsle-v18-e2e-server` 占用 UDP 17838 失败，每次均先跑通 `-skip` 版本，服务器释放后重跑无限制全量通过。实现、协议、数值与风险见 `../../docs/native-audio-rc15-shared-sound-volume-20270101.md` 与 `../../docs/native-roadmap-release-notes-20270101.md`。

## `audio-native-rc14-20261230/` — rc.14 的验证加强（历史）

- rc.14 与 rc.13 音频/设备行为相同；新增 C# 设备路由纯逻辑/39 项无窗口单测、C# 小写 JSON（`agc`/`retryRoute`）解码测试、AGC 全发送链测量；`SoundIsle.exe` 现由 `SoundIsle.cs`+`DeviceRouting.cs` 编译。构建于 2026-12-30 09:03（18 文件，ZIP 87,658,430 B，sha256 `19e55c84…`，源码树 `e824c5d0…`）。
- `go-test-rc14.log`、`go-vet-rc14.log`：离线测试/vet 通过（190 个顶层测试）；`verification-tests-rc14.log`：AGC 处理器/全发送链（语音 +8.54 dB、噪声 +10.79 dB）、JSON 协议解码、settings/retryRoute 输出；`verification-repeat5-rc14.log`：新增/重点测试 `-count=5` 通过。
- `csharp-device-routing.log/.json`：`checks=39, failures=0`（纯逻辑，无窗口/无音频设备）；`qa/test_device_routing.py` 可复现。
- `audio-sfu-smoke-rc14-mic-only.json/.log`：本地 SFU 仅麦克风 4/4（不启动 LoopbackCapture；当前源码构建的本地 server）；完整系统声音冒烟因本机活跃 Chrome 通话按隐私约束未运行（rc.7 完整 7/7；rc.14 未改系统声音路径）。
- `build-rc14.log`（已脱敏）、`verify-rc14.log`：构建/包审计通过。实现、数值、单测范围与风险见 `../../docs/native-audio-rc14-verification-hardening-20261230.md`。

## `audio-native-rc13-20261230/` — rc.13 的设备意图/重试安全验证（历史）

- rc.13 在 rc.12 基础上修正设备意图与重试安全：C# 保留上次显式 endpoint 意图跨列表重置；引擎保留 `selEndpoint` 并拒绝复用序号的错设备；`idx:` 键不跨刷新；fallback 默认就地采纳；空闲重试不延迟提示；QA 完整系统声音冒烟补隐私警告。构建于 2026-12-30 08:59（18 文件，ZIP 87,658,322 B，sha256 `b2831e75…`，源码树 `b2bae7a7…`）。
- `go-test-rc13.log`、`go-vet-rc13.log`：离线测试/vet 通过（188 个顶层测试）；`retry-safety-tests-rc13.log`：重试、序号复用拒绝、列表重置恢复、默认就地采纳、空闲重试、设备列表/只读 WinMM 专项输出；`retry-safety-repeat5-rc13.log`：重试/设备/录制专项 `-count=5` 通过。
- `audio-sfu-smoke-rc13-mic-only.json/.log`：本地 SFU 仅麦克风 4/4（不启动 LoopbackCapture；当前源码构建的本地 server）；完整系统声音冒烟因完整模式会采到其他应用（含活跃 Chrome 通话）音频而未运行（rc.7 完整 7/7 为历史参考；`--mic-only` 合法）。
- `build-rc13.log`（已脱敏）、`verify-rc13.log`：构建/包审计通过。实现、真实设备验收清单与残余风险见 `../../docs/native-audio-rc13-device-intent-safety-20261230.md`。

## `audio-native-rc12-20261230/` — rc.12 的“重试设备”验证（历史）

- rc.12 在 rc.11 基础上新增设置面板“重试设备”：`retryRoute` 令输入/输出重试代际 +1，两个引擎仅代际变化时清除回退/失败/退避并立即重开当前选择；构建于 2026-12-30 08:46（18 文件，ZIP 87,657,496 B，sha256 `095ae710…`，源码树 `c014c2ce…`）。
- `go-test-rc12.log`、`go-vet-rc12.log`：离线测试/vet 通过（182 个顶层测试）；`retry-tests-rc12.log`：输出/输入显式回退后重试、退避中重试、retryRoute 命令、设备列表/首选只读测试输出；`retry-repeat5-rc12.log`：重试/设备/录制专项 `-count=5` 通过。
- `audio-sfu-smoke-rc12-mic-only.json/.log`：本地 SFU 仅麦克风 4/4（不启动 LoopbackCapture；当前源码构建的本地 server）；完整系统声音冒烟因本机活跃 Chrome 通话按隐私约束未运行（rc.7 完整 7/7；rc.12 未改系统声音路径）。
- `build-rc12.log`（已脱敏）、`verify-rc12.log`：构建/包审计通过。实现、真机验收清单与风险见 `../../docs/native-audio-rc12-device-retry-20261230.md`。

## `audio-native-rc11-20261230/` — rc.11 的设备列表刷新验证（历史）

- rc.11 在 rc.10 基础上新增约 2 秒只读设备列表刷新、稳定 endpoint 键 `inputKeys/outputKeys` 与 C# 清空重建/按旧键保留选择，修复 H6；构建于 2026-12-30 08:42（18 文件，ZIP 87,656,830 B，sha256 `10528b34…`，源码树 `31b17ed2…`）。
- `go-test-rc11.log`、`go-vet-rc11.log`：离线测试/vet 通过（179 个顶层测试）；`device-list-tests-rc11.log`：快照事件/变化检测与只读设备列表/首选查询输出；`device-list-repeat5-rc11.log`：列表/设备/录制专项 `-count=5` 通过。
- `audio-sfu-smoke-rc11-mic-only.json/.log`：本地 SFU 仅麦克风 4/4（不启动 LoopbackCapture；当前源码构建的本地 server）；完整系统声音冒烟因本机活跃 Chrome 通话按隐私约束未运行（rc.7 完整 7/7；rc.11 未改系统声音路径）。
- `build-rc11.log`（已脱敏）、`verify-rc11.log`：构建/包审计通过。实现、真实热插拔验收清单与残余风险见 `../../docs/native-audio-rc11-device-list-refresh-20261230.md`。

## `audio-native-rc10-20261230/` — rc.10 的可选 AGC 验证（历史）

- rc.10 在 rc.9 基础上新增默认关闭的实验选项“自动增益 AGC（SpeexDSP）”，支持开麦中实时切换、设备自动重开后保持；构建于 2026-12-30 08:38（18 文件，ZIP 87,654,801 B，sha256 `039d724e…`，源码树 `a16491a6…`）。
- `go-test-rc10.log`、`go-vet-rc10.log`：离线测试/vet 通过（177 个顶层测试）；`agc-tests-rc10.log`：AGC 关/开合成对比（关：增益 0.000 dB、漂移 0.24 dB；开：增益 8.59 dB、相对关闭 +8.54 dB）、实时切换、重开保持、settings 路径输出；`agc-repeat5-rc10.log`：AGC/录制专项 `-count=5` 通过。
- `audio-sfu-smoke-rc10-mic-only.json/.log`：本地 SFU 仅麦克风 4/4（不启动 LoopbackCapture；当前源码构建的本地 server）；完整系统声音冒烟因本机活跃 Chrome 通话按隐私约束未运行（rc.7 完整 7/7；rc.10 未改系统声音路径）。
- `build-rc10.log`（已脱敏）、`verify-rc10.log`：构建/包审计通过。实现、数值与风险见 `../../docs/native-audio-rc10-agc-20261230.md`。

## `audio-native-rc9-20261230/` — rc.9 的设备恢复验证（历史）

- rc.9 在 rc.8 基础上实现 WinMM-only 设备路由自动恢复（默认输出/麦克风跟随、队列/无 DONE 看门狗、250 ms–2 s 有界退避、显式设备失效回退默认、AEC 参考清理、UI 状态区分）；构建于 2026-12-30 08:34（18 文件，ZIP 87,653,270 B，sha256 `bd9a6a5a…`，源码树 `a4f9f38b…`）。
- `go-test-rc9.log`、`go-vet-rc9.log`：离线测试/vet 通过；`device-recovery-tests-rc9.log`：输出/输入恢复、退避、看门狗、回退、重开重建、AEC 参考重置、UI 状态等专项输出；`device-recovery-repeat5-rc9.log`：设备专项 `-count=5` 通过。
- `winmm-readonly-rc9.log`：本机只读 WinMM 首选/endpoint 测试 PASS（未跳过；未打开或切换设备）。
- `audio-sfu-smoke-rc9-mic-only.json/.log`：本地 SFU 仅麦克风 4/4（不启动 LoopbackCapture）；完整系统声音冒烟因本机活跃 Chrome 通话按隐私约束未运行（rc.7 完整 7/7；rc.9 未改系统声音路径）。
- `build-rc9.log`（已脱敏）、`verify-rc9.log`：构建/包审计通过。实现、真机 D1–D8 清单与残余风险见 `../../docs/native-audio-rc9-device-recovery-20261230.md`。

## `audio-native-rc8-20261230/` — rc.8 的 FEC/DTX 验证（历史）

- rc.8 在 rc.7 基础上加入 Opus in-band FEC 接收恢复与语音 DTX；构建于 2026-12-30 08:0x（18 文件，ZIP 87,631,493 B，sha256 `e8a5e2d7…`，源码树 `85e9134b…`）。
- `go-test-rc8.log`、`go-vet-rc8.log`：离线测试/vet 通过；`fec-dtx-tests-rc8.log`：真实 libopus FEC vs PLC、DTX 静音→语音、系统声音不解 DTX、jitter 回绕等关键输出。
- `audio-sfu-smoke-rc8-mic-only.json/.log`：本地 SFU 仅麦克风 4/4（不启动 LoopbackCapture）；完整系统声音冒烟因本机活跃 Chrome 通话按隐私约束未运行（rc.7 完整 7/7；rc.8 该路径仅改注释）。
- `build-rc8.log`（已脱敏）、`verify-rc8.log`：构建/包审计通过。FEC/DTX 细节与限制见 `../../docs/native-audio-rc8-fec-dtx-20261230.md`。

## `final-rc.7-licenses/` — rc.7 的许可与打包核对（rc.8 沿用同一许可集）

- rc.7（2026-12-30 07:56 构建，18 文件，ZIP 87,630,950 B，sha256 `cdf26b79…`，源码树 `393c5d3b…`）首次包含 `SPEEXDSP-LICENSE.txt`（7,725 B，`46157a78…`）和更新后的 `THIRD_PARTY.txt`（43,980 B，`1535acc6…`，原 34,325 B 前缀不变 + go-speexdsp v0.2.0 附录）。
- `verify.log` / `verify-report.json`：`verify_package.py` 对目录+ZIP 均 `ok:true`（18 文件，含 `SPEEXDSP-LICENSE.txt`）。
- `license-packaging-checks.txt`：rc.7 关键哈希；`THIRD_PARTY.txt` 组成；4 个 go-speexdsp 许可/声明文本与 `licenses/go-speexdsp/` 逐字节一致、同时包含于 `THIRD_PARTY.txt` 与 `SPEEXDSP-LICENSE.txt`；旧 34,325 B 前缀哈希保持 `06d40801…`；codec/`--check-support` 结果。
- `codec-test.log`：包内 `SoundCore.exe --codec-test` 退出 0。
- rc.7 的音频实测/构建记录见 `audio-native-rc7-20261230/`（由 lead/native-core 生成）；rc.4–rc.6 的语音/视频修复见 `audio-fix-20261230/`、`video-latency-20261230/` 及 `../../docs/native-audio-video-fixes-20261230.md`。
- 历史包（rc.1–rc.6）**不含** go-speexdsp 许可文件；rc.7 起包含。`native-app/licenses/README.md` §1 曾把 `THIRD_PARTY.md`/`speexdsp-COPYING.txt` 两行哈希列写反，native-aec 已修正（现 2,166 B `75095753…` / 1,773 B `2654a426…`）；仅文档改动，rc.7 包内容与哈希不受影响、无需重建。

## `final-rc.3/` — rc.3 历史证据（含 AMF lowlatency 修复 + 系统声音集成 + LoopbackCapture.exe）

| 文件 | 说明 |
| --- | --- |
| `build.log` | `python -X utf8 native/build_native.py --tests` 完整输出（Go 测试 PASS、LoopbackCapture.exe、ZIP 哈希、源码树 `1cb74175…`、`SoundCore.exe` `59cee3e2…`） |
| `verify.log` | `verify_package.py` 对目录+ZIP 的审计输出（17 文件，`ok:true`；ZIP sha `187e2d2e…`） |
| `extracted-verify.log` | 用 PowerShell `Expand-Archive` 解压 rc.3 ZIP 后，对解压目录的审计（`ok:true`） |
| `amf-test.log` | `go test -tags soundnative -run '^TestAMFRateControlArgs$' -v .` → PASS（锁定 `h264_amf -usage lowlatency ... -rc cbr`） |
| `codec-test.log` | 包内 `SoundCore.exe --codec-test`：Opus/AMF/x264/VP8 通过；NVENC/QSV 本机无硬件 |
| `helper-check-support.txt` | 包内 `LoopbackCapture.exe --check-support`（退出 0：`supported build=26300 min=20348`）与 `--probe`（Win11、进程回环受支持） |
| `install.log` / `uninstall.log` | rc.3 沙箱安装/卸载（`-NoUninstallEntry`；未写注册表；保留用户数据、备份 `.team`） |
| `reproducibility.json` | 固定 `SOURCE_DATE_EPOCH` 的两次干净构建：SoundCore 两次一致 `59cee3e2…`；SoundIsle 与 LoopbackCapture（csc）不一致 |

## `live-window-tests-20261230/` — 2026-12-30 05:33–05:36 放行短测（lead/用户确认“可以，现在跑”）

完整 mp4/PNG/日志在 `qa/capture/results/gdigrab-20261230-053309/`、`window-live-20261230-053542/`（x264）、`window-live-20261230-053551/`（AMF）；本目录是摘要与关键文件副本。

| 文件 | 说明 |
| --- | --- |
| `bench-summary.md` / `bench-summary.json` / `bench-run.log` | gdigrab 基准 60/90fps × 可见/遮挡（`--seconds 4 --warmup 0.7`）；60fps 可见/遮挡有效，90fps 仅部分数据且不可用（详见 docs §6.3） |
| `bench-fps60-visible.json` / `bench-fps60-occluded.json` | 60fps 可见/遮挡单场景数据（win painted 60.05/60.11；out 239/234；唯一帧 239/240 与 234/240；遮挡窗经 WindowFromPoint 确认置顶） |
| `bench-fps60-visible-frame.png` / `bench-fps60-occluded-frame.png` | 抓取中间帧证据（合成窗内容，非用户窗口） |
| `bench-fps90-visible.json` | 90fps 可见：合成窗 90.11fps，但 ffmpeg 输出 289 帧/4s≈71fps、x264 近静态、动作分析超时（错误记录在 `motion.error`） |
| `bench-fps90-occluded.json` | 90fps 遮挡未测：外部窗口 0x130410 在目标中心置顶，脚本拒绝测量并失败 |
| `live-x264.log` / `live-x264-go-test.log` / `live-x264-summary.json` / `live-x264-target-*.json` | `TestWindowCaptureLive` x264：PASS（3.51s），207 编码帧，capture 65/60/59 fps，未抢焦点 |
| `live-amf.log` / `live-amf-go-test.log` / `live-amf-summary.json` / `live-amf-target-*.json` | `TestWindowCaptureLive` AMF：PASS（3.53s），203 编码帧，capture 65/60/60 fps，未抢焦点 |

## `final-rc.2/` — AMF 修复前的 rc.2 历史证据

`0.2.0-rc.2`（source tree `70e0543f…`，ZIP sha `c01abb76…`）：build/verify/extracted-verify/codec-test/helper-check-support/install/uninstall/reproducibility。其在 `qa/dist/previous-0.2.0-rc.2/` 有对应旧包与报告。

## `pre-audio-rc.1/` — 系统声音集成前的 rc.1 历史证据

- `verify.log` / `codec-test.log` / `verify-extracted.log`：rc.1 审计与 codec 自检（ZIP sha `464ce6a0…`）。
- `reproducibility.json`：rc.1 两次干净构建（SoundCore 一致；SoundIsle 不一致）。
- `install-uninstall/*.log`：完整的安装/卸载分支证据——`-DryRun`、安装、`-DryRun` 卸载、真实卸载、无标记目录拒绝、重新安装 + `-RemoveUserData`、无注册表键。rc.2/rc.3 只重测了安装+卸载；其余分支逻辑未变，证据来自此目录。
- `helper-optional-tests/`：旧“可选 helper”阶段的自检脚本与日志（当时编译为 `LoopbackCapture.exe` 或 `SystemAudioCapture.exe` 的命名试验）。**当前构建已改为必需的 `LoopbackCapture.exe`，旧脚本仅作历史记录，不再对应当前 CLI。**

## 根目录其他日志

| 文件 | 说明 |
| --- | --- |
| `offline-archive-fallback.log` | 隔离测试：从本地 ffmpeg.zip + opus.zip 抽取 5 个运行时文件，哈希全部匹配固定值 |
| `offline-missing-runtime.log` | 缺少运行时且未给本地归档时的清晰报错（不联网） |
| `bench-gdigrab-dryrun.log` | gdigrab 基线 `--dry-run` 输出（未启动窗口） |
| `window-live-dryrun.log` | 生产窗口采集 harness `--dry-run` 输出（未启动窗口） |

## 说明

- 05:33 放行前，所有这些工具仅做无窗口自检与 dry-run；05:33–05:36 的放行短测只抓取固定标题的合成窗口（`SoundIsle QA Synthetic 60fps/90fps` 与遮挡窗），未抓取 Chrome、音岛窗口或桌面；两轮 live 测试结束后均确认无 SyntheticWindow/ffmpeg/SoundCore 残留进程。
- 90fps gdigrab 结果受限且受外部窗口干扰（见 docs §6.3/§8），不要作为 90fps 可用性的依据。
