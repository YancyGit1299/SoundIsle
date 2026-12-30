# 原生 Windows 设备路由与 WASAPI 替换可行性评估（rc.7 基线 → rc.8 / rc.9）

> 任务：`task-13`（原生 Windows 设备路由/WASAPI 替换评估）
> 日期：2026-12-30（北京时间）
> 分支/基线：`test/native-audio-rc8` @ `aabcadf`（即 `native-0.2.0-rc.7`；评估时该分支无新提交）
> **行号基线**：文中全部 `文件:行号` 引用按 `aabcadf`（rc.7 基线）给出。评估期间工作树被并行任务加入了 FEC/DTX 改动与系统声音文案修正（不是本任务所为）；设备路由相关逻辑未变，但部分文件行号已偏移。请以“函数/符号名”定位；当前工作树的关键符号行号见 §1.4。
> 性质：**只读评估**。除本文件外未修改任何源码、`go.mod`、`vendor`、`release`、构建脚本；未启动可见窗口、未播放声音、未运行真实麦克风/系统声音采集、未访问生产 `/stats`；未 commit/push/reset/checkout。
> 结论状态：现状与高风险问题已核实；rc.8 最小路线已给出实测依据；WASAPI 结论为“**可行，但不应在 rc.8 直接替换**”。
> **后续状态（2026-12-30 08:34 构建）：** rc.9（`test/native-audio-rc9`）已按本文 §6.3/§8.2 M1 实现 WinMM-only 设备恢复：只读首选 endpoint 轮询、输出默认跟随/显式回退/写失败与队列看门狗/有界退避、输入默认跟随/无 `WHDR_DONE` 或 AddBuffer 失败重开、重开重建管线、AEC 参考清理与 UI 状态提示；H1–H4 的动态逻辑已落地并有假后端状态机测试。**WASAPI、设备列表刷新/稳定 endpoint 选择（H6）、端到端立体声与真实蓝牙/USB 动态验收仍未完成**；同值重选不重试、回退不自动切回等限制保留。rc.9 实现、测试与真机 D1–D8 清单见 [native-audio-rc9-device-recovery-20261230.md](native-audio-rc9-device-recovery-20261230.md)。本文主体保留 rc.7 基线评估内容。

---

## 0. 结论速览

| 问题 | 结论 |
|---|---|
| 默认输出切换是否跟随？ | **不跟随**。用户选“系统默认设备”时 `n.output == -1`，混音循环只比较选择值（`audio_native_windows.go:521`）；OS 默认切换后 `dev` 仍为 -1，不会重开。连续播放时一直留在旧端点；只有显式切换、5 s 空闲释放后再次出声、或 `waveOutWrite` 报错才可能换。 |
| 默认麦克风切换是否跟随？ | **不跟随**。录音只在开始时 `newDevice(true, n.input.Load())` 一次（`audio_native_windows.go:626`）；C# 在开麦时还禁用了输入下拉（`SoundIsle.cs:227`）。旧麦克风仍存在时会继续采集旧设备，存在隐私/误采风险。 |
| 麦克风断开能否自动恢复？ | **不能**。`waveInAddBuffer` 失败会返回“输入设备已断开”（`659-665`），上层收尾只做 `micOff` + 提示（`577-593`）；若驱动不再回 `WHDR_DONE`，录制循环会 4 ms 空转但 UI 仍显示开麦（静默卡死）。 |
| 输出拔出能否自动恢复？ | 仅靠 `waveOutWrite` 返回失败 + 8 s 固定重试（`537`、`558-563`）；无设备事件、无队列卡死 watchdog。旧默认被拔且驱动仍接受写入时，可能长期静默；**需真机确认**，但逻辑缺口确定。 |
| 空闲 5 s 释放？ | 保留，但只在 `!ready && queued == 0`（`521`）时释放 waveOut；默认切换恰在 5 s 内或持续播放时不会触发换设备；麦克风不随空闲释放。 |
| rc.7 的“系统声音重试重新检测当前默认输出设备”？ | **说法不准确，应修正**。进程回环按进程树采集，微软示例明确“not tied to a specific audio endpoint”；`LoopbackCapture` 采集路径不调用 `GetDefaultAudioEndpoint`，重试只是重新启动 helper。默认输出切换不会令它失效；重试负责的是 helper 退出/启动失败。 |
| 最小改动能否完全不引入 C# `IMMNotificationClient`？ | **可以（建议 rc.8 采用）**。`DRV_QUERYFUNCTIONINSTANCEID(-1)` 返回空串，**不可用**；但 `waveOutMessage/waveInMessage(WAVE_MAPPER, DRVM_MAPPER_PREFERRED_GET, ...)` 可不打开设备返回首选设备号（本机实测输出/输入均返回 0，映射到当前默认 endpoint），再配合 watchdog/回退即可做 WinMM-only 默认跟随与自动恢复。 |
| WASAPI 何时做？ | **rc.8 先做轻量 WinMM 设备层与自动恢复；rc.9 再做 WASAPI，先输出后输入**，并重新标定 AEC 参考延迟。不要直接整链路替换。 |
| WASAPI 实现路线？ | 首选复用仓库已证明可用的 **C# COM helper**（零新第三方依赖、离线可编译）；纯 Go 可选 `go-wca`（MIT，纯 Go，但需补 go.mod/go.sum/vendor，且需处理 COM 回调）；**不建议 cgo/malgo**。 |
| 高风险问题 | H1 麦克风断开无恢复/静默卡死（确认）；H2 默认输出不跟随 + 可能持续静默（逻辑确认，静默分支待真机）；H3 默认麦克风切换仍采旧麦克风（确认）；详见 §4。已单列并消息告知 lead；本任务未改代码。 |

---

## 1. 范围、方法与本机事实

### 1.1 审计方法与证据等级

- **静态阅读**：`native-app/app/audio_native_windows.go`、`client_native_windows.go`、`audio_system_windows.go`、`audio_mic.go`、`audio_echo.go`、`audio_jitter.go` 及相关测试；`native-app/native/SoundIsle.cs`；`native-app/audio-spike/src/AudioInterop.cs`、`LoopbackCapture.cs`、`TonePlayer.cs`；`native-app/native/build_native.py`；rc.7 文档与 system-audio spike 文档。
- **只读系统探针**：`native-app/native/runtime/LoopbackCapture.exe --probe`、`--check-support`；用内存中的 WinMM P/Invoke 调 `waveOutGetNumDevs/GetDevCapsW`、`waveInGetNumDevs/GetDevCapsW`、`waveOutMessage/waveInMessage`（仅查询/枚举，不打开设备、不播放、不采集）；`Get-PnpDevice` 读取端点/设备信息。
- **安全单测**：只运行与设备状态机/重试策略相关的纯 Go 用例（不打开设备、不 spawn helper），结果 `ok soundisle 0.414s`（详见 §9.1）。
- **公开资料**：WASAPI/MMDevice/WinMM 的 Microsoft Learn 文档、进程回环官方示例、Go 库仓库与许可证（见 §11）。
- **未做（受任务约束）**：切换系统默认设备、拔插 HyperX、启动真实麦克风/系统声音采集、播放声音、启动可见窗口、运行 live helper、连接生产、修改源码或构建。因此“默认切换后轮询是否即时变化”“旧默认拔出后的 waveOut 实际返回值”等**动态行为仍需真机验收**，本文明确标注。

证据标记：**实测**＝本机只读探针/单测；**代码**＝当前源码逻辑确认；**文档**＝官方文档；**待验**＝需真机/独立窗口。

### 1.2 本机环境（实测）

| 项 | 结果 |
|---|---|
| OS | Windows 11 Pro 26H2，`10.0.26300.10251`；Build 26300 ≥ 20348，进程回环支持（`--check-support`：`supported build=26300 min=20348`） |
| 默认渲染端点 | `耳机 (HyperX Cloud III)`，endpoint `{0.0.0.00000000}.{d4c04bcb-1e25-4a13-b872-48c4723057a0}`；state=1；未静音；音量 0.65 |
| 非默认渲染端点 | `2 - G4Q E (2- AMD High Definition Audio Device)`，endpoint `{0.0.0.00000000}.{ff4e479c-058d-4913-b6c1-e890c77d323e}`；state=1；未静音；音量 0.59 |
| 采集端点 | 仅 `麦克风 (HyperX Cloud III)`，endpoint `{0.0.1.00000000}.{0c70d120-2f5a-4a27-b3a2-7ee6b1910c5f}` |
| PnP / 总线 | HyperX Cloud III 实际为 **USB 接入**：`USB\VID_03F0&PID_089D&MI_00\...`；AMD HDMI 为 HDAUDIO；Realtek 仅板载控制器，无独立活动端点。**无蓝牙音频端点、无第二个可插拔 USB 音频设备**。 |
| 进程状态 | 探针时无 `SoundCore.exe` / `SoundIsle.exe` / `LoopbackCapture.exe` 在运行（`Get-Process` 无结果）。 |

> **本机限制更正**：任务描述为“HyperX（默认）与 AMD HDMI，无蓝牙/USB 外设”。实测 HyperX Cloud III 本身就是 USB 音频设备，而且是**唯一默认输出 + 唯一麦克风**；因此拔掉它会同时移除默认输出和唯一输入，不能作为“不打断通话”的验证手段。除它以外没有第二只 USB/蓝牙耳机可做热插拔。无蓝牙端点，蓝牙重连场景必须在带蓝牙设备的测试机/测试窗口验收。

### 1.3 WinMM 只读探针结果（实测）

**设备枚举与 endpoint 映射**（`waveOutGetNumDevs()` = 2，`waveInGetNumDevs()` = 1；`DRV_QUERYFUNCTIONINSTANCEID` 对具体设备号可返回值）：

| WinMM 设备 | 名称（`GetDevCapsW`） | 映射到的 endpoint |
|---|---|---|
| `waveOut 0` | 耳机 (HyperX Cloud III) | `{0.0.0.00000000}.{d4c04bcb-...}`（当前默认输出） |
| `waveOut 1` | 2 - G4Q E (2- AMD High Definiti…（WinMM 名称截断） | `{0.0.0.00000000}.{ff4e479c-...}`（AMD HDMI） |
| `waveOut WAVE_MAPPER (-1)` | `Microsoft 声音映射器` | `DRV_QUERYFUNCTIONINSTANCEID` 返回 **空串**（rc=0、cb=2） |
| `waveIn 0` | 麦克风 (HyperX Cloud III) | `{0.0.1.00000000}.{0c70d120-...}`（当前默认输入） |
| `waveIn WAVE_MAPPER (-1)` | `Microsoft 声音映射器` | `DRV_QUERYFUNCTIONINSTANCEID` 返回 **空串**（rc=0、cb=2） |

**默认设备探测**（均使用 `WAVE_MAPPER` = `0xFFFFFFFF`，系统拦截、不打开设备）：

| 调用 | 结果（本机） |
|---|---|
| `waveOutMessage(WAVE_MAPPER, DRVM_MAPPER_PREFERRED_GET(0x2015), &id, &flags)` | rc=0，`deviceId=0`，`flags=0` |
| `waveInMessage(WAVE_MAPPER, DRVM_MAPPER_PREFERRED_GET(0x2015), &id, &flags)` | rc=0，`deviceId=0`，`flags=0` |
| `waveOutMessage(WAVE_MAPPER, DRVM_MAPPER_CONSOLEVOICECOM_GET(0x2017), &id, &flags)` | rc=0，`deviceId=0`，`flags=0` |
| `waveInMessage(WAVE_MAPPER, DRVM_MAPPER_CONSOLEVOICECOM_GET(0x2017), &id, &flags)` | rc=0，`deviceId=0`，`flags=0` |

- `0` 分别映射到当前默认输出（HyperX）和当前默认输入（HyperX 麦克风），与 `--probe` 的 `default_render_endpoint` 一致。**注意**：本机没有单独的“默认通信设备”，所以 `PREFERRED_GET` 与 `CONSOLEVOICECOM_GET` 相同；若用户在设置中分开默认设备/默认通信设备，两者可能不同。
- `DRVM_MAPPER_PREFERRED_GET` / `DRVM_MAPPER_CONSOLEVOICECOM_GET` 的定义来自 `mmddk.h`（`DRVM_MAPPER=0x2000`，+21 / +23）；`waveOutMessage` 文档说明这两个消息由系统拦截、可在不打开设备时查询首选设备 ID；`Accessing the Preferred Device ID` 说明首选设备就是用户在控制面板选定的默认设备。参见 §11 引用。
- **未验证**：本次只读约束下没有改系统默认设备，因此“默认切换后 `PREFERRED_GET` 是否立即变化、以及变化后的 deviceId 是否直接等于新的 waveOut 索引”仍需在独立窗口/测试机验收；文档语义和本机当前值支持该路线，但必须列入 rc.8 真机清单（§9）。
- 另有 `DRV_QUERYFUNCTIONINSTANCEID` 对 `WAVE_MAPPER(-1)` 返回空串的实测结果，说明 **lead 提出的“直接对 -1 轮询 endpoint id”不可行**；可行的是先 `PREFERRED_GET` 拿 deviceId，再对该 deviceId 调 `DRV_QUERYFUNCTIONINSTANCEID` 拿稳定 endpoint id。

### 1.4 行号基线与评估期间的并行改动（重要）

- 本文行号按 **`aabcadf`（rc.7 基线）**。评估期间（非本任务）工作树出现以下并行改动；截至本文完成时 `git diff --stat` 为：`audio_native_windows.go` +164/-…、`audio_jitter.go` +110、`audio_jitter_test.go` +379、`audio_system_windows.go` +6/-2、rc.7 文档 2 行、两份使用说明各 2 行；并新增 `audio_fec_test.go`。
- 这些改动是 **FEC/DTX 与系统声音文案修正**，**不包含**默认设备跟随、输入/输出断开恢复等设备路由逻辑；因此本文关于设备路由的全部缺口与建议仍然成立，只是行号偏移。若后续继续改动，请以符号名为准。
- 当前工作树（截至本文完成）关键符号行号：

| 符号/位置 | rc.7 基线 (`aabcadf`) | 当前工作树 |
|---|---|---|
| `waveNames` | `audio_native_windows.go:41` | `:55` |
| `newDevice` | `:95` | `:109` |
| `audioMix.enqueue` | `:290` | `:391` |
| `publishEchoRef` / `echoFrameAt` | `:406` / `:416` | `:507` / `:517` |
| `bufferState` | `:430` | `:531` |
| `audioMix.run` | `:506` | `:607`（释放判断原 `:521` → 现 `:622`；发布 echoRef 原 `:564` → 现 `:665`） |
| `startInput` | `:568` | `:669` |
| `record` | `:595` | `:696`（`newDevice` 原 `:626` → 现 `:727`；`flags`/`submit` 原 `:659-666` → 现 `:760-765`） |
| `audioIn` | `:712` | `:818` |
| `systemSoundRetryDelays` | `audio_system_windows.go:27-31` | `:29-33`（数组声明 `:33`） |
| `runSystemSoundLoop` / `startSystemSound` / `captureSystemSound` | `:131` / `:192` / `:245` | `:133` / `:194` / `:247`（helper 启动原 `:255` → `:257`） |
| `audio_jitter.go` 的 `noteInstability` / `noteStable` | `:278` / `:310` | `:303` / `:335` |
| `audio_jitter.go` 自适应常量 | `:14-35` | `:14-35`（未变） |
| `SoundIsle.cs`、`AudioInterop.cs`、`LoopbackCapture.cs`、`client_native_windows.go` | 未在并行改动中 | 行号与基线一致 |

- 并行 FEC/DTX 的具体内容（供了解，不属于本文建议的设备层改动）：`encodeVoice` 开启 in-band FEC、DTX、10% 期望丢包；新增 `unpackFEC`/`sendVoicePacket`/`decodeJitterFrame`；`audio_jitter.go` 新增 `audioJitterFEC`、`commitFEC`、FEC 统计与 `enableFEC`；`audioIn` 改用 `decodeJitterFrame`。这些不应改变本文关于“保持 20 ms 帧、不要因设备事件改抖动参数、重开时重置 AEC/参考”的结论；rc.8 设备层实现时应避开这些已改动区域，避免冲突。
- 系统声音文案：基线 rc.7 文档 `:96` 及 `audio_system_windows.go:27-31` 注释中的“重试重新检测默认输出设备”已在**工作树**被并行修正（当前 rc.7 文档 `:96` 已改为“重新初始化进程回环…不绑定物理/默认输出端点”；`audio_system_windows.go` 注释同步；两份使用说明同步）。本任务未改这些文件；§3.9/H5 保留发现记录并标注“已并行修正”。

---

## 2. 现有数据流与关键参数（代码事实）

```text
麦克风路径（每路采集成一个 record goroutine）：
  waveInOpen(48 kHz / mono / s16, WAVE_MAPPER 或指定索引)   audio_native_windows.go:101-102, 625-631
    8 × 20 ms 缓冲；4 ms tick 轮询 WHDR_DONE                :107-128, :632-637, :659-666
  AEC/NS（echoProcessor；参考帧来自 echoReference）        audio_echo.go；audio_native:694-698
  → 70 Hz HPF → 预增益 0–400% → 压缩 → 软限幅 → 静音门     audio_mic.go:7-16, 195-292
  → Opus 32 kbps → "mic" track                             audio_native:703-707

远端/系统声音播放路径：
  RTP → Opus decode → 自适应抖动缓冲 60–140 ms             audio_jitter.go:14-35；audio_native:757-804
  → audioMix.enqueue（每源 backlog 上限）                  audio_native:290-304
  → 8 ms tick：预缓冲/总量控制 → 20 ms 混音帧              :506-567
  → 软限幅（0.98 上限）→ PCM16                              :350-393
  → waveOut 8 槽环形缓冲，最多 4 块在途                    :75-83, :544-563
  → 成功后把该帧 + 时间戳推入 echoReference                 :564, :402-423

系统共享声音路径（独立于上面）：
  LoopbackCapture.exe --exclude <SoundCore pid> --stdout   audio_system_windows.go:255
  → 进程回环 WASAPI（不绑定物理/默认端点）                  LoopbackCapture.cs:574-616
  → 48 kHz 单声道 20 ms PCM → Opus 96 kbps → "sound" track audio_system_windows.go:314-344
  → 失败时 3 s / 10 s / 30 s 重试                           :27-31, :131-179
```

| 关键项 | 当前值 | 位置 |
|---|---|---|
| 应用音频帧 | 20 ms / 960 样本 @ 48 kHz 单声道 s16 | `audio_native_windows.go:75-76, 101` |
| 输出 waveOut 环形缓冲 | 8 槽 × 20 ms；`waveMaxQueued=4`；预缓冲 2 帧（约 40 ms）；欠载 3 tick；单帧启动兜底 10 tick（约 80 ms） | `:75-83, :146-154, :472-504, :544-566` |
| 输出混音 tick | 8 ms | `:515` |
| 输出空闲释放 | 5 s（仅当 `!ready && queued==0`） | `:82, :521-526` |
| 打开失败重试 | 固定 8 s（仅 Open 失败；需 `ready` 才尝试） | `:527, :531-540` |
| 输入缓冲/tick | 8 × 20 ms；4 ms tick 只做 `flags & WHDR_DONE` 检查 | `:107-128, :632-637, :659-666` |
| 输入断开 | 仅 `waveInAddBuffer` 失败时返回错误；无超时/重连 | `:663-665` |
| AEC 参考 | 80 ms 固定补偿；最近帧有效 80–230 ms；300 ms 自适应滤波；16 帧环形 | `audio_echo.go:136-153, 242-260`；rc.7 文档 §4 |
| 自适应抖动 | 60–140 ms，5 ms tick；乱序/迟到/PLC 上升 20 ms（200 ms 冷却），50 个干净帧下降 10 ms（200 ms 冷却） | `audio_jitter.go:14-35`；`audio_native:757` |
| 设备列表 | 仅启动时 `waveNames(true/false)` 一次；C# 收到 `devices` 后填充下拉 | `client_native_windows.go:474`；`SoundIsle.cs:236-237` |
| 选择协议 | C# `SelectedIndex - 1`；0 → `-1` = WAVE_MAPPER；显式设备直接用 WinMM 索引 | `SoundIsle.cs:105`；`audio_native:102, 331-332` |
| 系统声音重试 | 初始 + 3 次（3/10/30 s）；首帧健康则重置预算；耗尽置 `soundWarned` | `audio_system_windows.go:27-31, 131-179, 219-228` |
| 系统声音能力门槛 | 进程回环 Build ≥ 20348；Win10 不回退默认设备回环 | `LoopbackCapture.cs:171-181, 507-513`；`audio_system_windows.go:41-48` |

---

## 3. 现有行为与缺口（按场景，附代码行号）

### 3.1 设备枚举、显示与选择

- `waveNames(input)` 用 `waveOutGetNumDevs/waveInGetNumDevs` + `GetDevCapsW` 列出 `系统默认设备` + 最多 64 个设备名（`audio_native_windows.go:41-60`）；`runNative` **只在启动时**调用一次并发出 `devices`（`client_native_windows.go:472-474`）。
- C# 收到 `devices` 后 `input.Items.AddRange(...)`、`output.Items.AddRange(...)`，并把两者 `SelectedIndex=0` 后 `Apply()`（`SoundIsle.cs:236-237`）；`Apply()` 把 `SelectedIndex-1` 发给 Go（`:105`）。`input.SelectionChangeCommitted`/`output.SelectionChangeCommitted` 立即 `Apply()`（`:333`）；点“完成”也会 `Apply()`（`:309-313`）。
- 运行中开麦/耳返时禁用麦克风下拉，但输出下拉在非耳返时仍可用（`SoundIsle.cs:226-227`）；Go 侧 `settings` 只把值写入原子变量（`client_native_windows.go:326-333`），输入不会因设置变化自动重开。
- **缺口**：
  - 设备列表永远停留在启动时快照；插拔 USB/蓝牙后无法显示新增/移除，索引可能失效或指向别的设备。
  - 设备身份是 WinMM 索引；热插拔后索引重排，显式选择可能路由到错误设备（麦克风尤其涉及隐私）。
  - 若 rc.8 简单重发 `devices`，C# 第 237 行只 `AddRange` 不清空、且把选中项重置为 0，会产生重复项并丢失选择；必须改为“先清空、按稳定 ID 恢复选择”。
- `LoopbackCapture.exe --probe` 虽已有 WASAPI 端点枚举实现（`AudioInterop.cs:674-737`，`LoopbackCapture.cs:461-499`），但只用于诊断/测试；生产设备下拉仍是 WinMM 名称，不包含 endpoint ID 或默认角色信息。

### 3.2 默认设备与指定设备语义

- 输出：`dev = m.n.output.Load()`；`-1` 经 `uintptr(uint32(id))` 传给 `waveOutOpen` 即 `WAVE_MAPPER`；显式设备传其 WinMM 索引（`audio_native_windows.go:102, 532-534`）。`waveOutOpen` 的 `fdwOpen=0`，未使用 `WAVE_MAPPED_DEFAULT_COMMUNICATION_DEVICE`，所以当前跟随的是 **WinMM 首选/默认设备**（本机与 WASAPI `eConsole` 默认一致，见 §1.3）。
- 输入：同样 `-1` = WAVE_MAPPER，显式索引直接传入（`:626`）。
- `WAVE_MAPPER` 只在 **`waveOutOpen/waveInOpen` 打开时**解析成具体设备；已经打开的句柄不会随系统默认切换迁移。官方 `waveOutOpen` 文档：`WAVE_MAPPER` 选择能播放该格式的波形设备；首选设备文档：未显式指定设备时由首选设备接管。
- **默认设备与“默认通信设备”的区别**：Windows 有 Console/Communications/Multimedia 三种角色（[Device Roles](https://learn.microsoft.com/en-us/windows/win32/coreaudio/device-roles)）。`waveOutOpen` 文档提供 `WAVE_MAPPED_DEFAULT_COMMUNICATION_DEVICE` 标志，仅在 `WAVE_MAPPER` 时有效，用于打开默认通信设备；当前代码没传这个标志，所以即使用户在系统里单独设置了“默认通信设备”，本应用仍跟随一般首选设备。rc.8 建议**保持现状语义**以免意外改变路由；是否改为通信设备是产品决策（§10）。
- 支持现状的一个细节：`DRV_QUERYFUNCTIONINSTANCEID` 对 WAVE_MAPPER 自身为空，不能直接拿 `-1` 做 endpoint 识别；但 `DRVM_MAPPER_PREFERRED_GET` 能返回当前首选 deviceId（§1.3），这是 rc.8 最小轮询路线的基础。

### 3.3 显式输出切换

- 混音循环每个 8 ms tick 检查：`d != nil && (dev != m.n.output.Load() || ...)`，条件成立就 `d.release()`、`d=nil`、`gov.reset()`（`audio_native_windows.go:521-526`）；下一轮若 `ready` 且过退避，就用新 `n.output` 打开（`:531-543`）。所以在没有退避阻塞时，**显式切换输出是生效的**；会直接丢弃旧句柄队列（最多 4×20 ms + 驱动队列）。
- 若当前处于打开失败后的 8 s `retry` 内，用户改选另一设备仍会被 `now.Before(retry)` 挡住（`:527`），最多白等 8 s；默认变化/选择变化没有“立即唤醒重试”。
- 播放启停依赖 `ready`（来源至少有一整帧）；切换后 `gov.reset()` 会重新等待 2 帧预缓冲或 80 ms 兜底（`audio_native:462-466, 483-499`）；极端情况下会出现短暂停顿/一次欠载。
- 当前代码没有针对显式设备切换的提示（成功/失败都没有专门 notice）；失败重试时每 8 s 重复同一条“请检查扬声器，或在设置中切换输出设备”。

### 3.4 默认输出切换（核心缺口）

- 选择 `系统默认设备` 时 `n.output == -1`，`dev` 也是 -1；`dev != n.output` 永远为假（`audio_native_windows.go:521`）。因此 `OnDefaultDeviceChanged` 类事件即使存在也不会触发任何动作（当前也没有监听）。
- **连续播放期间**：即使用户把系统默认从 HyperX 切到 AMD HDMI，应用仍继续向打开时绑定的 HyperX 写数据；不会静音，但声音停留在旧端点，用户会认为“切换没生效”。
- **空闲/重启**：只有满足 `!ready && queued==0 && now-last > 5s` 时才释放（`:521-526`）；释放后下次有音频才重新打开，此时 WAVE_MAPPER 才会解析到新默认。若默认切换发生在最后一次出声后的 5 s 内，而新音频在 5 s 内到达，则不会释放、也不会换。只有超过 5 s 的静音间隔或显式点选才能“自然”跟随。
- **旧默认被拔/失效**：若 `waveOutWrite` 返回非 0，会在 `:558-563` 释放并重试；但若驱动对已拔出端点仍返回成功、或 header 停在 `WHDR_INQUEUE`，`queued >= waveMaxQueued` 会让循环一直 `continue`（`:547`），既不重开也不再提交，形成**无报错静默**；`note` 也不会发出。该分支需真机确认（§9），但代码没有任何队列进度 watchdog，风险确定。
- 没有 `IMMNotificationClient`，也没有对 `DRVM_MAPPER_PREFERRED_GET` 的轮询；系统默认切换无法在旧端点仍可用时被感知。

### 3.5 输出拔出/断连与蓝牙/USB 重连

- 写失败路径：`d.submit(pos)` 返回 false → `d.release()`、`d=nil`、`gov.reset()`（`audio_native_windows.go:558-563`）；下一 tick 若 `ready` 则尝试 `newDevice`；若 Open 失败则发一次 notice 并设 `retry=now+8s`（`:534-539`）。成功后没有“已恢复”提示；`retry` 状态下不能立刻响应新设备/改选。
- 队列卡死路径：`queued()` 只统计 `WAVEHDR.flags & 16`（`WHDR_INQUEUE`，`:146-154`）；一旦卡在 4 块，`:547` 永远跳过，且因 `ready` 为真不满足 5 s 空闲释放（`:521`），可能永久静默。无 watchdog、无回调（`waveOutOpen` `fdwOpen=0` = CALLBACK_NULL，`:102`），无法感知 `WOM_DONE` 或设备丢失。
- 蓝牙/USB：Windows 断开后移除/重新添加 endpoint；当前应用不会收到通知，也不会刷新列表。若写失败则按上两段处理；若重连后 WinMM 设备索引变化，旧显式索引可能失败或落到不同设备。默认模式下重连后只有在旧句柄被释放且再次打开时才会使用新默认（WAVE_MAPPER）。AEC/抖动细节见 §7。
- 本机特殊点：默认输出和唯一麦克风同属 HyperX USB；拔出 HyperX 会同时触发输出与麦克风失效，且没有第二只可替代麦克风；只能验证输出回退到 AMD HDMI 后“无可用麦克风”的状态（需独立测试窗口）。

### 3.6 空闲 5 s 释放

- 条件：`d != nil && (dev != output || (!ready && queued == 0 && now.Sub(last) > 5s))`（`audio_native_windows.go:521-526`）。`last` 只在成功提交一帧后更新（`:530`）；`queued` 来自 `WHDR_INQUEUE`。
- 效果：静音约 5 s 后释放 waveOut 句柄（停止占用音频端点，省资源/让设备可被独占应用释放）。只释放输出；**麦克风不会因静音/PTT 关闭而释放**，`record` 持续开着 waveIn（`:595-711`），直到用户关麦、离开或设备失效。这有利于“取消静音首字不丢”，但也意味着开麦即持续占用麦克风与指示灯。
- 与默认切换的关系：释放后下一次 `newDevice(false, n.output.Load())` 若仍是 -1，会用 WAVE_MAPPER 重新解析当前默认，因此**空闲 5 s 后默认切换可自愈**；但 5 s 内的切换与连续播放不会。
- 释放/重开会清空 `gov` 预缓冲状态并重置 `pos`（`:521-543`），旧 `echoRef` 不做显式清理；超过 80+150 ms 后 `FrameAt` 自然返回零（`audio_echo.go:242-260`），短切换时可能残留旧设备参考帧（见 §7）。

### 3.7 8 s 重试与提示

- 仅在 `newDevice`（Open）失败时设 `retry = now + 8s`（`audio_native_windows.go:534-539`）；`now.Before(retry)` 阻止重新打开（`:527`）。重试循环还要求 `ready`（`:527`）——没有音频来源时不会尝试打开；因此“设备已恢复但暂时没有声音”时不会提前打开，等第一帧音频到达才打开。
- 每次失败尝试（且此时有 `ready` 音频）都 `note("请检查扬声器，或在设置中切换输出设备")`（`:536`）：约 8 s 一次，无上限、无“已恢复”提示、无去重；该提示会覆盖 C# 提示区（`SoundIsle.cs:269` 的 notice 直接 `Tell`）。
- 固定 8 s 不是指数退避；在 8 s 窗口内即使用户重新选择设备或插入新设备也不会立即重试。用户可见的恢复延迟最多约 8 s + 重开/预缓冲时间。
- 输入侧没有对应的重试定时器；失败直接结束录音（§3.8）。

### 3.8 麦克风：默认/显式选择与断开

- 打开：`record` 开始时 `newDevice(true, n.input.Load())`（`audio_native_windows.go:625-631`）；`dev` 是 `record` 的局部变量，循环中不重新读取 `n.input`（`:648-711`）。
- 默认输入切换：`-1` 在打开时解析；之后系统默认输入变化完全不被感知。若旧麦克风仍存在，应用会继续采集旧麦克风；而 C# 在开麦时禁用了输入下拉（`SoundIsle.cs:227`），用户无法在设置里改，通常也不会意识到——**隐私/误采风险**（H3）。
- 断开：`dev.heads[index].flags&1 == 0` 时直接 `continue`（`:659-661`）；有完成缓冲时复制、然后 `dev.submit(index)`；若 `submit` 失败返回 `errors.New("输入设备已断开")`（`:663-665`）。`record` 返回后，`startInput` 的收尾在非 monitor 分支调用 `micOff()`（`n.stopMic` 置 nil、`micEnabled=false`）并把错误作为 notice（`audio_native_windows.go:577-593`）。没有重试、没有自动换到新默认/其他麦克风；必须用户手动再点“开启麦克风”。
- 静默卡死变体：若设备拔出后驱动不再把 `WHDR_DONE` 置位，`flags&1==0` 会一直成立，循环每 4 ms 空转，不产生帧、不回报错误、level 也不更新；UI 上 `stopMic != nil` 且 `micEnabled` 仍为 true，显示为开麦（H1）。
- 耳返（monitor）：与录音共用 `record`/`waveIn`（`audio_native_windows.go:568-594, 682-686`）；`monitor` 时只做 `raw/3`（`audio_mic.go:294-303`）；同样没有设备切换/断开恢复。C# 在耳返（testing）时禁用输入下拉（`SoundIsle.cs:227`），且 `monitor.Enabled=!live`（`:226`）。
- AEC/处理链生命周期：每个 record goroutine 创建 `echoProcessor`/`micChain` 并在退出时关闭（`audio_native_windows.go:599-621`）；设备若需重开，必须重新创建链/AEC 并保留增益、门限、PTT 语义；当前没有这条路径。

### 3.9 系统共享声音（rc.7）与 retry 文案纠正

- 生产路径：`captureSystemSound` 用 `LoopbackCapture --exclude <自己的 PID> --stdout --stdin-stop --quiet`（`audio_system_windows.go:255`），读取固定 20 ms 48 kHz 单声道 PCM（`:314-344`）；`LoopbackCapture` 通过 `ActivateAudioInterfaceAsync(VAD\Process_Loopback)` + `IAudioClient` 事件驱动采集（`LoopbackCapture.cs:574-616, 630-634, 666-766`），并按进程树排除 SoundCore 自身。
- **进程回环不绑定物理/默认端点**：微软 [Application loopback 官方示例](https://learn.microsoft.com/en-us/samples/microsoft/windows-classic-samples/applicationloopbackaudio-sample/) 明确写明：捕获“is not tied to a specific audio endpoint, eliminating the need to create a separate IAudioClient to capture from each physical audio endpoint”；[AUDIOCLIENT_ACTIVATION_TYPE](https://learn.microsoft.com/en-us/windows/win32/api/audioclientactivationparams/ne-audioclientactivationparams-audioclient_activation_type) 只定义进程包含/排除。`LoopbackCapture.cs` 的采集路径没有 `GetDefaultAudioEndpoint` 调用；`--probe` 才调用 `Endpoints.ListRender`（`LoopbackCapture.cs:461-499`、`AudioInterop.cs:674-737`）。SoundCore 传给 helper 的参数只有 exclude PID（`audio_system_windows.go:255`），没有设备 ID/默认端点参数。
- 因此 **rc.7 文档 `native-audio-quality-rc7-20261230.md:96` “每次重试重新创建编码器并启动新的 LoopbackCapture.exe（重新检测当前默认输出设备）” 应改为**：“重试只重启 helper / 重新激活进程回环流；进程回环不绑定默认输出设备，默认端点变化不需要重启 helper；重试用于 helper 退出/初始化失败，而不是设备切换”。同文档 `:128-129` 的“未验证默认设备切换”也宜与新语义一致。
- **状态更新**：在本文评估期间，工作树中该表述已由并行任务修正（当前 rc.7 文档 `:96` 已改为“重新初始化进程回环…不绑定物理/默认输出端点”；`audio_system_windows.go:27-31` 基线注释同步改为“not tied to a specific physical/default audio endpoint”；`native/使用说明.txt` 与 `qa/package/使用说明.txt` 已同步）。本任务未修改这些文件；此处保留为问题记录。
- 现有 retry 行为（`audio_system_windows.go:131-179`）：失败后退避 3 s、10 s、30 s；每次启动新 helper；发过首帧即视为健康并重置 `failures=0`；耗尽后经 `finishSystemSound` 置 `soundWarned` 并提示（`:219-228`）；停止共享/离开会取消并杀 helper（`stopSystemSound`；`captureSystemSound` 的 ctx 处理）。这套逻辑只解决 helper 失败，不订阅设备变化、不检测“helper 存活但不再出帧”（`io.ReadFull` 会一直阻塞，无帧超时 watchdog）；这是另一个可后续补的健壮性缺口，不属于默认路由。
- 进程回环排除仍依赖 SoundCore PID 存在与正确 `--exclude`；rc.7 已有 `pid-unverified` 风险与失败关闭设计，延续 `system-audio-spike.md` §3.3。

### 3.10 现有测试覆盖与空白

| 已有测试 | 覆盖 | 与设备路由的关系 |
|---|---|---|
| `TestWaveBufferRingCoversAllDeviceSlots`（`audio_mix_test.go:144-160`） | 8 槽环形索引覆盖 | 纯索引；不打开设备 |
| `TestDeviceQueuedCountsInFlightBlocks`（`:225-233`） | `queued()` 统计 `WHDR_INQUEUE` | 手工伪造 header flags；不验证队列卡死处理 |
| `TestPlayoutGovernor*`（`:187-252`） | 预缓冲/欠载/单帧超时 | 纯状态机 |
| `TestAudioMixBufferStateNeedsPrebuffer` 等 | 混音/缓冲/限幅/AEC 参考 | 不涉及设备 |
| `TestSystemSoundRetryPolicy`、`TestSystemSoundLoop*`（`audio_system_test.go:23-90` 等） | 3/10/30 s 退避、恢复、取消 | 注入 capture，不启动 helper（live 用例默认 skip） |
| `TestSystemAudioCaptureLoopLive`（`:458-464`） | 真实 helper 读帧 | 仅 `SOUNDISLE_AUDIO_LIVE=1` 时运行；本次未运行 |
| `TestEchoReference*`、`TestEchoProcessor*`、`TestAudioJitter*` | 参考延迟/抖动/PLC | 合成数据，不打开设备 |

**空白**：没有 `waveNames`、`newDevice`、`audioMix.run` 设备打开/释放、5 s 空闲释放、8 s 重试、输入断开、默认切换、热插拔、蓝牙/USB、显式设备回退、系统声音默认切换的自动化测试；`audioMix.run` 在 `n.test` 直接返回（`audio_native_windows.go:507-509`），`record` 在 `n.test` 跳过设备（`:625-631`）。因此 rc.8 需要先把设备策略抽成可注入/可单测的状态机，否则只能靠真机。

---

## 4. 高风险问题单列（会直接导致无声/隐私/错误路由）

> 以下均为只读发现，**未改代码**；已通过消息告知 lead。未发现会直接导致进程崩溃的路径（COM 部分未在生产启用；C# 控件空引用不在本文范围）。按“是否已确认”标注。

### H1（确认）麦克风断开后不会自动恢复，可能“开麦但无声”

- 证据：`audio_native_windows.go:626` 只开一次；`:659-665` 只在 `submit` 失败时返回错误；`:577-593` 的 `micOff` + notice；`:632-637` 4 ms 空转；`:703-707` 仍按 `micEnabled` 发送。`audio_native_windows.go` 测试路径 `n.test` 跳过设备（`:625-631`），现有测试未覆盖。
- 影响：USB/蓝牙麦克风断开或驱动失效后，用户看到“麦克风已开启”但对方听不到；必须手动关/开麦才能重试。若用户正在说话或 PTT 中，直接造成单向无声；比“显式报错并关麦”更糟的是静默卡死分支连提示都没有。
- rc.8 处理：输入看门狗（无 DONE 超时回收）+ AddBuffer 失败转为退避重开 + 默认/显式回退 + 恢复提示；区分“用户想开麦”与“实际已开”。详见 §8。

### H2（逻辑确认，静默分支待真机）默认输出不跟随；旧默认移除后可能长期静默

- 证据：`audio_native_windows.go:521` 只比较 `dev` 与 `n.output`；`:547` 在 `queued >= waveMaxQueued` 时永久 continue；`:558-563` 只在 `waveOutWrite` 返回非 0 时回收；无 watchdog、无设备事件；`waveOutOpen` 用 `CALLBACK_NULL`（`:102`），不消费 `WOM_DONE`。
- 影响：
  1. 默认输出从 HyperX 切到 AMD HDMI（旧设备仍可用）时，正在播放的语音一直走旧端点，不跟随系统；
  2. 若旧默认被拔出且驱动继续接受写入/不回 DONE，播放无报错、无提示、永久静默，直到 5 s 静音释放或其他错误碰巧发生（连续语音下不会触发空闲释放）。
- rc.8 处理：轮询默认端点 ID 变化 → 由混音 goroutine 安全释放/重开；队列无进展 watchdog；默认 endpoint 映射失效即回收；显式设备失效回退默认。并加真机验收（§9）。

### H3（确认）默认麦克风切换后继续采旧麦克风（隐私/误采）

- 证据：`:625-631` 只打开一次；`C#` 开麦时禁用输入下拉（`SoundIsle.cs:227`）；系统默认输入变化无监听、无轮询、无重开。
- 影响：用户把系统默认麦克风切到耳机/外置麦后，应用仍用旧麦克风采集并发送，用户难以察觉；与 H1 共同构成“默认输入不跟随”。
- rc.8 处理：与 H1 共用输入轮询/重开；默认输入 endpoint 变化时重开；重开时重置 AEC/NS/chain；若无法重开，应显式提示而非静默继续旧设备。

### H4（代码确认；索引重排程度待真机）显式设备使用易变 WinMM 索引，热插拔后可能指向错误设备

- 证据：`waveNames` 一次返回索引列表（`audio_native_windows.go:41-60`）；C# 发 `SelectedIndex-1`（`SoundIsle.cs:105`）；无刷新、无稳定 ID。`DRV_QUERYFUNCTIONINSTANCEID` 可提供稳定 endpoint ID（本机实测）。
- 影响：拔插 USB/蓝牙后列表顺序变化，旧索引可能映射到另一设备（输出错放/麦克风错采）；或打开失败进入 8 s 重试。至少是 UX 缺陷，最坏是隐私问题。
- rc.8 处理：选择/展示改用 endpoint ID（或最小先做“索引失效检测 + 回退默认”）；列表刷新保留选择；`devices` 事件不得重复追加。

### H5（确认，文档/验收口径）rc.7 系统声音“重试重新检测默认输出设备”不准确

- 证据：进程回环官方说明不绑定端点；`LoopbackCapture.cs` 采集路径无 `GetDefaultAudioEndpoint`；`audio_system_windows.go:255` 只传 PID。
- 影响：会导致错误的验收预期（以为默认切换后 helper 会失败/重试，或重试会修好设备切换）；对排障有误导。rc.8 应同步修改代码注释/文案/rc.7 文档相关表述。详见 §3.9。
- **状态**：评估期间工作树已由并行任务修正文案（见 §1.4/§3.9）；本任务未改。残留建议：`native-app/audio-spike/README.md`、`system-audio-spike.md` 若还有“重试重检默认设备”类似表述，一并检查；验收用例按 §9.3 D11 断言。

### H6（条件确认，rc.8 集成必避）设备事件重发时 C# 会重复项并重置选择

- 证据：`SoundIsle.cs:237` 仅 `Items.AddRange`，随后 `input.SelectedIndex=output.SelectedIndex=0; Apply();`。
- 触发：只要 rc.8 新增任何重复发送 `devices`（如轮询到增删设备后重发）就触发。当前只发一次（`client_native_windows.go:474`），所以是“接入新功能时的集成 bug”。
- rc.8 处理：先 `Items.Clear()`，保存/按稳定 ID 恢复选择；首轮初始化才默认选 0；不要无脑 `Apply()` 覆盖用户选择。

---

## 5. WASAPI 替换可行性

### 5.1 现有能力 → WASAPI 对应关系

| 现有能力 | WinMM 现实现 | WASAPI 对应 | 评估 |
|---|---|---|---|
| 枚举/默认设备 | `waveOutGetNumDevs/GetDevCapsW`；`WAVE_MAPPER` 开时解析 | `IMMDeviceEnumerator::EnumAudioEndpoints` / `GetDefaultAudioEndpoint(flow, role)`；`IMMNotificationClient` 通知 | endpoint ID 稳定；角色明确（eConsole/eCommunications/eMultimedia）。WinMM 备选：`DRVM_MAPPER_PREFERRED_GET` + `DRV_QUERYFUNCTIONINSTANCEID`（§6） |
| 输出打开/格式 | `waveOutOpen(48k mono s16, id)`（`audio_native:101-102`） | `IMMDevice::Activate(IID_IAudioClient)` → `Initialize(shared, flags, 0, 0, fmt, NULL)` → `GetBufferSize` → `GetService(IAudioRenderClient)` → `SetEventHandle` → `Start` | 共享模式事件驱动；格式用 `GetMixFormat` 或请求 48k 并加 `AUTOCONVERTPCM | SRC_DEFAULT_QUALITY`（本仓库 helper 已有用法） |
| 输出缓冲/写入 | 8 个 `WAVEHDR`、最多 4 在途、轮询 `WHDR_INQUEUE`（`:544-563`）；`CALLBACK_NULL` | 事件句柄（`AUDCLNT_STREAMFLAGS_EVENTCALLBACK`）+ `GetCurrentPadding`/`GetBuffer`/`ReleaseBuffer`；`AUDCLNT_E_DEVICE_INVALIDATED` | 需重写缓冲策略与状态机；不能再轮询 `WHDR_INQUEUE` |
| 输入打开/读取 | `waveInOpen` + 8×`waveInPrepareHeader/AddBuffer` + `waveInStart`（`:95-128`） | `IAudioClient`（eCapture）+ `IAudioCaptureClient::GetNextPacketSize/GetBuffer/ReleaseBuffer`；事件驱动 | 事件包常为 10 ms；需累积到 960 样本再进 20 ms DSP；处理 `SILENT`/`DATA_DISCONTINUITY` |
| 设备失效/默认切换 | 只依赖 `waveOutWrite`/`AddBuffer` 返回；无通知 | `AUDCLNT_E_DEVICE_INVALIDATED`/`RESOURCES_INVALIDATED` HRESULT + `IMMNotificationClient` 事件 | WASAPI 报错更明确，但仍要自建恢复状态机，不能只靠 HRESULT |
| AEC 参考 | 在 `waveOutWrite` 成功后 Push（`audio_native:564`），固定 80 ms（`audio_echo.go:140`） | 需在“实际提交给渲染客户端”的时间点取参考，或按实测延迟标定；渲染端事件/缓冲会改变延迟 | **最大回归风险**；必须重新标定 80 ms，见 §7 |
| 系统声音 | 已经用进程回环 WASAPI helper（`LoopbackCapture.cs`） | 保持现状 | 与输出/输入替换解耦，不要混改 |

### 5.2 共享/独占、事件/定时、10/20 ms

**共享 vs 独占**（官方依据：[IAudioClient::Initialize](https://learn.microsoft.com/en-us/windows/win32/api/audioclient/nf-audioclient-iaudioclient-initialize)、[Exclusive-Mode Streams](https://learn.microsoft.com/en-us/windows/win32/coreaudio/exclusive-mode-streams)）

| 维度 | 共享模式（推荐） | 独占模式（不推荐作为默认） |
|---|---|---|
| 设备占用 | 与其他应用混合；系统音量/音频会话仍有效 | 独占端点；系统提示音、其他应用被静音；用户可在设备属性禁用独占 |
| 延迟 | 默认引擎周期（Win10+ 通常约 10 ms；可用 `IAudioClient3` 请求更小周期）；实际延迟受缓冲/驱动影响 | 可更低，但依赖驱动/硬件与系统负载 |
| 格式 | 引擎 mix format（常为 48 kHz 立体声 float）；可 `AUTOCONVERTPCM` 或自行转换 | 需 `IsFormatSupported` 协商，失败/对齐错误多 |
| 与进程回环/通话并存 | 好 | 差；可能干扰其他音频和系统声音共享 |
| 结论 | rc.9 采用共享 + 事件驱动 | 仅作为未来诊断/低延迟实验选项，不作为默认；且要考虑“用户关闭独占”的回退 |

**事件驱动 vs 定时轮询**

- 官方：`AUDCLNT_STREAMFLAGS_EVENTCALLBACK` 使客户端在缓冲区就绪时被事件唤醒；共享模式事件流初始化时 `hnsPeriodicity` 与 `hnsBufferDuration` 都必须为 0，`Initialize` 按引擎调度周期分配缓冲（`IAudioClient::Initialize` Remarks）；`GetDevicePeriod` 的默认周期是共享模式默认调度周期；Win10 默认应用使用约 10 ms 缓冲，若要更小需 `IAudioClient3`（[Low Latency Audio](https://learn.microsoft.com/en-us/windows-hardware/drivers/audio/low-latency-audio)、[GetSharedModeEnginePeriod](https://learn.microsoft.com/en-us/windows/win32/api/audioclient/nf-audioclient-iaudioclient3-getsharedmodeengineperiod)）。
- 现有仓库证据：
  - `TonePlayer.cs:251-260, 295-343` 是共享模式渲染的**定时轮询**实现：100 ms 缓冲（`:253`）、每 2 ms 查 `GetCurrentPadding` + `Sleep(2)`（`:295-305`），仅用于测试音，**不适合作为通话输出**（延迟过大、轮询）。
  - `LoopbackCapture.cs:580-583, 630-634, 666-766` 是**事件驱动**采集：`EVENTCALLBACK|LOOPBACK|AUTOCONVERTPCM|SRC_DEFAULT_QUALITY`，`SetEventHandle` 后 `WaitOne(2)`，再排空 `GetNextPacketSize/GetBuffer/ReleaseBuffer`。该模式在本机已跑通 48 kHz 立体声 s16（float32 回退）→单声道 20 ms 帧。
  - C# COM 声明已覆盖 `IAudioClient`/`IAudioCaptureClient`/`IAudioRenderClient`/`IMMDeviceEnumerator`（`AudioInterop.cs:347-377, 413-421`）；渲染端 `ActivateRenderClient`、采集/回环激活均已有（`:785-801, 511-565`）。
- **10/20 ms 建议**：
  - 保持应用 DSP/AEC/混音/Opus 的 **20 ms/960 样本**帧不变；不要把 AEC/抖动改成 10 ms。
  - 共享事件模式下的引擎事件常按 **10 ms**（取决于设备/驱动/格式；`GetDevicePeriod`/`IAudioClient3` 可查）；采集允许包大小为 10 ms 或其他值，累积到 960 样本再送出；渲染可每次写 20 ms，但**用当前 padding 控制预填量**（建议目标约 40 ms = 2×20 ms，最多 ~80 ms；启动预缓冲 40 ms 与现有 waveOut 逻辑对齐）。
  - 共享事件模式 `Initialize` 的 `hnsBufferDuration`/`hnsPeriodicity` 传 0；实际容量由 `GetBufferSize` 得到。若选择定时模式才考虑显式请求 40–60 ms 缓冲；不要同时假定“请求 40 ms 事件缓冲”合法。
  - **不要硬编码 10 ms** 依赖；用 `GetDevicePeriod`（或 `IAudioClient3`）读取，并允许设备/系统差异。`20 ms` 是应用层承诺，不是 WASAPI 周期承诺。
  - 独占事件模式要求 `hnsBufferDuration == hnsPeriodicity != 0` 且双缓冲（官方 `Initialize` Remarks）；仅在确有低延迟硬需求时考虑。

**格式/重采样**

- 现有 `waveIn/waveOut` 都请求 48 kHz 单声道 16-bit（`audio_native_windows.go:101`），WinMM 负责与设备 mix format 的转换；WASAPI 共享模式需要按 `GetMixFormat` 或请求 48k + `AUTOCONVERTPCM | SRC_DEFAULT_QUALITY`。`LoopbackCapture` 已在进程回环上使用这两个标志（`:580-583`），先试 PCM16 失败再试 float32（`:590-615`）；`TonePlayer` 也在渲染使用（`:252-260`）。
- 采集若拿到立体声/float32，需要下混/转换到单声道 s16；参考现有 LoopbackCapture 下混/转换代码（`:699-757`）或 `AUTOCONVERTPCM`。若设备 mix 为 44.1 kHz，必须重采样或依赖引擎转换；不能假设 48 kHz。
- marker：`AUTOCONVERTPCM` 的官方说明是“在传入格式与音频引擎 mix format 之间插入通道矩阵/采样率转换”（[AUDCLNT_STREAMFLAGS_XXX](https://learn.microsoft.com/en-us/windows/win32/coreaudio/audclnt-streamflags-xxx-constants)）；实际支持依赖 Windows 版本/驱动，需 `IsFormatSupported`/初始化失败回退。

**错误与恢复**

- WASAPI 的错误更明确：`AUDCLNT_E_DEVICE_INVALIDATED`、`AUDCLNT_E_RESOURCES_INVALIDATED`、`AUDCLNT_E_SERVICE_NOT_RUNNING`（见 `Initialize`/`GetBuffer` 文档）。但 `GetBuffer` 返回 `AUDCLNT_E_BUFFER_ERROR`、服务重启、stream invalidated 等仍需回收 `IAudioClient`、重新激活/初始化；不能复用已失效客户端。`Initialize` 失败后同一客户端再 `Initialize` 可能返回 `E_ALREADY_INITIALIZED`，应释放并重新 `IMMDevice::Activate`（官方 Remarks）。
- 回调/事件线程与阻塞：捕获 `GetBuffer`/`ReleaseBuffer` 应在同一线程配对（官方）；渲染 `GetBuffer`/`ReleaseBuffer` 也要求同一线程；不要把阻塞的打开/恢复操作放在音频回调/事件处理线程。若用 IMMNotificationClient，回调必须非阻塞（§6.4）。
- 可考虑 MMCSS（`AvSetMmThreadCharacteristics("Audio"/"Pro Audio")`）用于音频服务线程；官方低延迟文档推荐；当前 Go/WinMM 路径没有 MMCSS，在 rc.9 评估时加入，但需避免新增调度风险。

### 5.3 实现路线对比（纯 Go COM / 第三方库 / cgo / C# helper）

| 路线 | 组成/许可证 | 离线与构建影响 | 代码量/维护风险 | 适配判断 |
|---|---|---|---|---|
| **A. Go 自写 syscall COM** | 无新依赖；只新增本项目代码 | 保持 `CGO_ENABLED=0`、`GOPROXY=off`；无需 vendor 变更 | 估计 800–1500 LOC（COM vtable、`CoInitializeEx`/MTA、事件、`PROPVARIANT`、`IMMNotificationClient` 回调对象/Go 函数指针、生命周期与 GC pinning）；COM 回调死锁/内存安全调试难 | 仅当“不能多进程、不能引入第三方、且团队有 COM 经验”时考虑；rc.9 不优先 |
| **B. `go-wca`（纯 Go）** | `github.com/moutend/go-wca` MIT；依赖 `github.com/go-ole/go-ole v1.2.6`（MIT）；无 cgo | **当前 `native-app/app/vendor` 与模块缓存没有这两个模块**；build 用 `GOPROXY=off`（`build_native.py:227-237`），新增必须联网获取后 `go mod vendor` 并更新 go.mod/go.sum/vendor/modules.txt（build 未显式 `-mod=vendor`，但有 vendor 目录时会自动使用；需保证一致） | 绑定已覆盖 `IAudioClient/2/3`、`IAudioCaptureClient`、`IAudioRenderClient`、`IMMDeviceEnumerator`、`IMMNotificationClient`、事件驱动等（pkg.go.dev API）；比自写 COM 少很多；但上游最新发布 `v0.3.0`（2023-03-04），仓库 2024-07 仍有 push、132 stars/11 open issues；另有 2026-07 新建的维护 fork `degubites/go-wca`（0 stars，尚未验证）；回调仍要自己保证非阻塞/生命周期 | **单进程纯 Go 的首选备选**；若选它，先做隔离 spike 验证 `IMMNotificationClient` 回调与事件渲染；许可需加入 THIRD_PARTY 声明 |
| **C. `malgo`（cgo/miniaudio）** | `github.com/gen2brain/malgo`（Unlicense）；miniaudio 为 public domain 或 MIT-0；WASAPI 后端 | **要求 cgo**；`build_native.py:232` 固定 `CGO_ENABLED=0`，本机 PATH 无 gcc（查找无结果）；要引入 C 编译器/MinGW、改构建与发布矩阵，离线构建复杂 | 绑定现成，设备枚举/回调较方便；但把 C 代码与工具链带入原本纯 Go+csc 的构建；miniaudio 抽象不直接暴露 IMMNotificationClient/WASAPI 细节，AEC 需要精确延迟/格式控制时受限 | **不推荐**：为 20 ms 通话链路引入 cgo/编译器不划算，违背现有离线/可复现构建约束 |
| **D. `oto/v3` 等纯 Go 播放库** | `github.com/ebitengine/oto/v3`（Apache-2.0，Windows 纯 Go/purego） | 需 vendor；但仅默认设备播放，无采集/设备选择/通知 | 只适合替代“播放到默认设备”，不能解决路由/输入/设备 ID；`ListDevices` 类能力不足 | 不满足需求，不采用 |
| **E. 现有 C# COM helper** | 复用仓库 `AudioInterop.cs` 的 COM 声明与已验证的 WASAPI 捕获/渲染；无新第三方许可；.NET Framework 4.x `csc`（`build_native.py:18-20, 114-131`） | **零新依赖/零 cgo**；需要新增/扩展 C# 源、构建清单、打包白名单与 SHA256SUMS（`build_native.py:91-111, 114-131`）；可能新增一个 helper 进程（或扩展现有 helper 模式） | 进程隔离、COM 编组由 CLR 处理；现有 LoopbackCapture 已在本机跑通事件采集，TonePlayer 跑通 WASAPI 渲染（定时）；需要新写事件驱动渲染/设备选择/通知/管道协议，估计 400–800 LOC C# + 150–250 LOC Go；多进程 IPC 延迟与生命周期需验证 | **rc.9 首选**（尤其先做输出）：COM 风险最低、与现有构建兼容；代价是多进程/管道与 AEC 标定 |
| **F. WinMM-only 轮询 + watchdog（rc.8）** | 只用现有 winmm 调用；无新库/新进程 | 保持 `CGO_ENABLED=0`、现有包结构 | 约 150–300 LOC（含映射、轮询、状态、看门狗）+ 测试；风险集中在 waveIn/waveOut 句柄生命周期与回调路径 | **rc.8 先做**：满足默认跟随/自动恢复的最小改动；但不提供端点推送、不解决长期 WASAPI 延迟/AEC 架构 |

补充：
- `cyberxnomad/wasapi` 等小众纯 Go 封装存在（Apache-2.0），但成熟度/维护证据不足；不建议作为 rc.9 基础。
- 仓库已启用的 `go-speexdsp` 是 BSD-3、纯 Go；AEC 不依赖 WASAPI。`LoopbackCapture` 的 WASAPI 采集代码已经包含在本仓库中，可作为 COM vtable 顺序、事件驱动和 `AUTOCONVERTPCM` 的参考实现（`AudioInterop.cs:347-377, 413-421, 451-598`；`LoopbackCapture.cs:572-766`）。
- 离线仓库事实：`native-app/app/vendor` 存在且被 git 跟踪（1,562 个文件；`vendor/modules.txt`）；本机 Go 路径为 `C:\Users\Administrator\Documents\Codex\2026-12-27\new-chat-3\work\go\bin\go.exe`（`go1.27.5 windows/amd64`，不在 PATH）；模块缓存 `/pkg/mod` 中查无 `go-wca`/`go-ole`。因此选 go-wca 不是“改一行 require”那么简单，必须安排 vendor 更新与离线验证。

### 5.4 可行性结论

- **功能可行**：本仓库在相同主机上已经用 C# 成功初始化和运行 WASAPI 采集（进程回环，事件驱动）与渲染（TonePlayer，共享定时），说明 COM 激活/格式协商/端点枚举在本机可用（见 `system-audio-spike.md` 与代码）。WASAPI 能解决默认设备跟随、端点身份、明确失效 HRESULT 等现状缺口。
- **但不能“仅替换 API”**：AEC 的 80 ms 参考延迟、8 缓冲/4 在途节奏、预缓冲/欠载恢复、echoRef 生命周期都绑定当前 waveOut 实现（§7）；WASAPI 会改变真实输出延迟和缓冲结构，必须先做 AEC 标定与声学回归。
- **推荐**：rc.9 用 **C# helper** 落地 WASAPI（输出优先；输入随后），把 Go 混音/AEC/抖动保持原样；`go-wca` 作为“必须单进程”的备选；不建议 cgo/malgo。只有在 rc.8 设备层完成并验证后，才启动 rc.9。

---

## 6. 设备热插拔 / 默认设备变化检测

### 6.1 方案对比

| 方案 | 能否感知默认切换 | 能否感知插拔 | 成本/风险 | 结论 |
|---|---|---|---|---|
| **WinMM `WAVE_MAPPER` 名称轮询** | **不能**：实测 `waveOutGetDevCapsW(-1)` 返回 `Microsoft 声音映射器`，是 mapper 而非当前默认设备名；`waveIn` 同理 | 不能直接（名称不变、只显示 mapper） | 看似最轻，但会误判 | **不采用**；只能作为“当前默认名”明示的 fallback（不推荐） |
| **WinMM 枚举轮询**（`GetNumDevs/GetDevCapsW`） | 不能（仅列表） | 能（数量/名称变化） | 极轻；无事件，索引会重排 | 可作为**设备列表刷新/显式设备失效**的辅助；不用于默认检测 |
| **WinMM 首选设备轮询**（`DRVM_MAPPER_PREFERRED_GET` + `DRV_QUERYFUNCTIONINSTANCEID`） | **能**（系统拦截，返回首选 deviceId；本机实测当前值正确；动态变化待真机） | 间接：默认变化/首选 deviceId 失效/映射变化；显式设备需另查映射 | 轻；仅 winmm 查询，不开设备；约 500 ms 延迟；无推送 | **rc.8 最小路线推荐**；需真机验收动态切换与蓝牙重连 |
| **`WM_DEVICECHANGE`/`DBT_DEVNODES_CHANGED` 窗口消息** | 不能直接区分角色/端点（只是设备节点变化，需再查 MMDevice/WinMM） | 粗粒度能（可能很多无关设备消息） | 需要窗口/消息循环；C# UI 已有窗口，但 SoundCore 是控制台进程；需额外线程与过滤 | 不推荐作为主方案；可作为未来 UI 快速刷新的补充 |
| **WMI（`Win32_SoundDevice` 等）** | 不能（适配器/设备级，非 audio endpoint role；无默认角色语义） | 可轮询/事件但慢、重 | 慢、权限/提供程序差异、与 Core Audio 语义不一致 | 不采用 |
| **`IMMNotificationClient`（COM）** | **能**：`OnDefaultDeviceChanged(flow, role, id)`，含 eConsole/eCommunications 区分；另可获 add/remove/state/property | **能**：`OnDeviceAdded/Removed/OnDeviceStateChanged` | 需 COM 回调对象；回调必须非阻塞，不能注册/反注册或释放最终引用；MTA/生命周期/C# 或 Go 回调实现；最小 C# watcher 约 150–250 LOC + 构建打包 | **rc.9/后续增强首选**；rc.8 非必需；若轮询延迟或端点事件不足再上 |
| **`GetDefaultAudioEndpoint` 轮询** | 能（每次查询当前默认；需 COM）；按 role 精确 | 不能直接；需枚举配合 | 需 COM，通常已在 C#/Go 实现；1 s 轮询简单 | rc.9 与 IMMNotificationClient 搭配（事件+低频对账）；rc.8 用 WinMM 版本即可 |

### 6.2 WinMM 首选设备轮询——实测与 API 细节

- 常量：`WAVE_MAPPER = 0xFFFFFFFF`；`DRVM_MAPPER = 0x2000`；`DRVM_MAPPER_PREFERRED_GET = DRVM_MAPPER+21 = 0x2015`；`DRVM_MAPPER_CONSOLEVOICECOM_GET = DRVM_MAPPER+23 = 0x2017`；`DRV_QUERYFUNCTIONINSTANCEID = DRV_RESERVED+17 = 0x0811`；`DRV_QUERYFUNCTIONINSTANCEIDSIZE = 0x0812`；`DRV_RESERVED = 0x0800`。
- 调用方式（C# 探针已验证；Go 可同样）：
  - `waveOutMessage((HWAVEOUT)WAVE_MAPPER, 0x2015, &deviceId, &flags)`，`waveInMessage((HWAVEIN)WAVE_MAPPER, 0x2015, &deviceId, &flags)`；要求 `rc==0`、`deviceId>=0`（文档：无可用首选设备时写 `-1`）；`flags` 的 `DRVM_MAPPER_PREFERRED_FLAGS_PREFERREDONLY` 可忽略或记录。
  - 对返回的 `deviceId` 用 `DRV_QUERYFUNCTIONINSTANCEID` 取 endpoint ID（先 `...SIZE` 取含 NUL 字节数，再 `...ID`；具体设备号可用；`WAVE_MAPPER` 本身返回空串）。
  - 比较 **endpoint ID** 而非仅 deviceId，可避免“索引复用但硬件已换”的误判；若 endpoint 变为空/查询失败 → 视为首选不可用。
  - 当前首选输出以 `waveOut` 的 preferred 查询为准；输入以 `waveIn` 的 preferred 查询为准。若未来改用默认通信设备，应改用 `0x2017` 并给 `waveOutOpen/waveInOpen` 传 `WAVE_MAPPED_DEFAULT_COMMUNICATION_DEVICE`；rc.8 保持 `0x2015` + 现有 `fdwOpen=0`。
- 本机实测：两路均 `deviceId=0`、`flags=0`；`0` 分别映射到默认 HyperX 输出/输入 endpoint；与 `--probe` 默认一致。**未实测默认切换后的变化**（只读约束），需纳入验收。
- **限制/注意**：
  - 无推送：检测延迟 = 轮询周期（建议 500 ms；最多 1 s）。对于“通话中切换默认设备”的用户体感，1 s 内可接受；若要求更即时，用 IMMNotificationClient（rc.9）。
  - `WaveMapper` 仍可能在首选设备不支持请求格式时映射到其他可播放设备；当前固定格式 48 kHz mono s16 兼容性高，但极少数设备可能有偏差。本机首选 deviceId 映射与当前实际打开一致。
  - 这是 WinMM 旧消息（Win2000+，Win11 仍可用）；需在目标 Windows 10/11 上做回归。`DRV_QUERYFUNCTIONINSTANCEID` 在部分实现中作为首个 WinMM 调用可能失败；应用启动已调用 `waveNames` 枚举，建议映射前确保已做过枚举（本机探针顺序如此）。
  - 轮询只读、无需设备句柄；不要用它替代“插拔列表刷新”；列表刷新仍用 `GetNumDevs/GetDevCapsW` 或（rc.9）`EnumAudioEndpoints`。

### 6.3 rc.8 推荐的最小 WinMM-only 设计

**目标**：不引入 `IMMNotificationClient`/COM，只改 Go 设备策略与少量 UI 状态，解决 H1/H2/H3（和基本 H4 回退）。

1. **新增只读查询 helper**（Go，`audio_native_windows.go` 或新 `audio_devices_windows.go`）：
   - `winmmPreferred(flow) (deviceID int32, endpointID string, ok bool)`：调 `waveOutMessage/waveInMessage`（proc 名称按输入/输出选择；`wm` 已建立，可 `wm.NewProc("waveOutMessage")`/`waveInMessage`），再映射 endpoint ID；错误返回 `ok=false`。
   - 增加 `endpointForDevice(input bool, id uint32) string`（`DRV_QUERYFUNCTIONINSTANCEIDSIZE/ID`）。
   - 保留 `waveNames` 供 UI；轮询与枚举都只读、无锁/无阻塞。
2. **输出侧（由 `audioMix.run` 这个唯一持有 waveOut 句柄的 goroutine 执行）**：
   - 状态：`dev/pos/queued`、`openedEndpoint`、`desired`（n.output）、`retryAt/retryDelay`、`lastProgressAt`、`lastPreferredEndpoint`、`lastPreferredPollAt`。
   - 每 500 ms 轮询 `winmmPreferred(false)`：
     - 若 `desired == -1`（系统默认）且 endpoint 变化（或变为不可用）→ 安全 `release()`，置 `d=nil`，`gov.reset()`，使下一 tick/下一次可播放时重开；重开仍传 `-1`（WAVE_MAPPER）用当前默认。若暂无可用默认，记录状态并等待。
     - 若 `desired >= 0`（显式）：轮询 `desired` 的 endpoint 映射；若映射为空/与打开时不一致 → 认为显式设备失效，回退默认：`desired=-1`（或内部 `effective=-1`）、notice“所选输出设备不可用，已切到系统默认设备”、重开；若映射正常但首选变化，不打扰显式选择。
   - **看门狗**（同 goroutine，每 tick）：
     - 写失败：`submit` false → 回收 + 退避；
     - 队列卡死：记录 `queued` 变化/成功提交时间；若 `queued >= waveMaxQueued` 或 `queued > 0` 连续 ≥ 1.5 s 无进展 → 回收。阈值应远大于正常 4×20 ms + 驱动缓冲（建议 1.5–2 s，且可配）；仅作最后防线，默认变化/映射失效应更早触发。
     - 显式 endpoint 映射失效：同轮询处理。
   - **退避**：替换固定 8 s：建议 250 ms → 500 ms → 1 s → 2 s（封顶 2 s；或 200/400/800/1600），成功提交首帧后重置；用户改选/首选 endpoint 变化时立即清零等待；失败期间也继续轮询。仅发一次“输出设备不可用，正在重试…”；恢复后发“输出设备已恢复”一次（避免每 8 s 刷屏）。
   - **5 s 空闲释放保留**：条件不变；空闲期间继续低频轮询但不需要立即开设备；下次有 `ready` 帧时用当前 `desired/默认` 打开。若 `desired` 显式失效，按上述回退。
   - 注意：`dev` 为 nil 时也会轮询；打开仍要求 `ready`（与原懒打开一致），但不再被固定 8 s 挡住。
3. **输入侧（由 `record` 这个唯一持有 waveIn 句柄的 goroutine 执行，或由 supervisor 重启 record）**：
   - 状态：`lastDoneAt`、`lastPreferredPollAt`、`lastPreferredEndpoint`、`retryAt/retryDelay`、`openedEndpoint`、`chain/echoProc` 可重建。
   - 每 500 ms 轮询 `winmmPreferred(true)`：
     - `n.input == -1` 且 endpoint 变化 → 触发重开（新默认）；显式且映射失效 → 回退默认并 notice；显式仍有效 → 不动。
   - **无 DONE 超时**：初始化/每次成功取出并提交缓冲后更新 `lastDoneAt`；若 `now-lastDoneAt > 1.0–1.5 s`（远端远大于 8×20 ms；建议 1.2 s）且 ctx 未取消 → 释放旧句柄、重建（waveInOpen + Start），重新启动 AEC/NS/chain；不把 `micOff` 当成最终状态。阈值考虑系统挂起/负载，别低于 ~1 s。
   - **AddBuffer 失败**：不再 `return error` 结束；改为回收 + 退避重开，与原逻辑一致地保留“用户想开麦”；若重试耗尽/设备持续不存在，明确提示（“麦克风不可用，正在等待设备…”），待设备/默认变化或用户操作再试；不要静默假装正常。
   - **重开时**：`index=0`、`reportedEchoFallback=false`、重建 `micChain`/`echoProcessor`（关闭旧实例，释放 Speex 状态），保留 `gain/threshold` 与 PTT/`hold` 意图；`lastDoneAt` 重置；输入 level 可归零/保持；`micEnabled` 按当前 hold/rightCtrl 重新计算。若设备重开期间用户关麦（ctx 取消），立即停止，不重开。
   - **状态可见性**：`controls` 增加轻量“等待设备/已回退”状态（或至少 notice + 正确的按钮/状态文案）；不能继续显示“麦克风已开启”却无采集（H1 的 UI 面）。最小做法：增加 `micWaiting`/`route` 字段，C# 在 `volume`/提示中显示“麦克风暂不可用，等待设备…”；或 `micEnabled` 在无设备时置 false 并相应调整 C# 文案。**不要只依赖 `stopMic != nil` 判定健康**。
   - monitor 与 mic 共用同一重开逻辑；monitor 不重建 AEC（本来没有）。
4. **显式设备回退策略**：
   - 输出显式失效 → 默认；输入显式失效 → 默认麦克风。是否在设备恢复后自动回到用户原选择，建议 rc.8 先不自动回（避免反复），或仅在无通话时恢复；无论哪种都要有提示并同步 UI。若保留用户选择意图，需在 UI 显示“已暂用默认设备”并允许用户重选。
   - 回退后 `n.output/n.input` 与实际生效值可能不同；建议增加 `route` 事件（或 controls 扩展）让 C# 同步选择/提示，避免“下拉选着旧设备、实际走默认”的困惑。最小 rc.8 可先只做 notice，但 UI 状态应列为 M2 收尾。
5. **设备列表刷新（WinMM-only，可选但建议）**：
   - 低频（1 s）对比 `waveOutGetNumDevs`/`waveInGetNumDevs` + 名称列表；有变化时重新发出设备列表（新事件或带 revision 的 `devices`），C# 清空重建并用稳定 ID 恢复选择；若暂时不做列表刷新，至少显式失效回退/提示能兜底。
   - **不要**用 `WAVE_MAPPER` 的 `GetDevCaps` 名称来判断默认（本机实测是“Microsoft 声音映射器”）。
6. **不做的部分（rc.8）**：
   - 不替换 waveOut/waveIn；不改 AEC 80 ms、300 ms、stale、jitter 参数；不改 8 槽/4 在途/40 ms 预缓冲；不引入 C# COM 通知/新依赖/新 helper。这样回归面限于设备生命周期、重开和状态提示。

**最小改动量级**：`audio_native_windows.go` 设备查询/看门狗/状态机约 150–300 LOC；C# 状态/列表同步约 30–80 LOC；纯策略/解析测试约 150–300 LOC；1 个新文件不是必须。以 1 人计约 **2–4 人日实现 + 1–2 人日单测/验证**；真正的动态默认切换/拔插验收另需独立窗口/测试机 1 天左右（§9）。

### 6.4 若后续启用 `IMMNotificationClient` 的最小接线（rc.9 建议）

- 何时：需要**推送/即时**默认变化、端点增删/属性变化、或 WASAPI 端点 ID 管理时；或 rc.8 轮询在真机上发现 500 ms–1 s 延迟不可接受/不可靠。
- 选项：
  - **C# helper（推荐）**：复用 `AudioInterop.cs` 的 `IMMDeviceEnumerator` 声明（`:413-421`），补 `[ComImport] IMMNotificationClient` 与回调类；`RegisterEndpointNotificationCallback`（`AudioInterop.cs:419` 已声明，但目前无实现/无调用）注册；回调只过滤 `eRender/eCapture` + 关心的 role（`eConsole`，或 `eCommunications`），非阻塞地入队/写 JSON 行；独立 MTA 线程 + 消息/等待；退出时先 `UnregisterEndpointNotificationCallback` 再释放；保持对象引用（官方：注册/反注册不会 AddRef/Release，客户端须自己保活）。
  - **Go 侧**：`go-wca` 已暴露 `IMMNotificationClient`（§5.3）但不是 rc.8 最小路径；自行实现 COM 回调对象成本高。
- 官方约束（[IMMNotificationClient](https://learn.microsoft.com/en-us/windows/win32/api/mmdeviceapi/nn-mmdeviceapi-immnotificationclient)、[Device Events](https://learn.microsoft.com/en-us/windows/win32/coreaudio/device-events)）：
  - 接口方法必须**非阻塞**，不得在回调里等待同步对象；不得在回调里注册/反注册；不得在回调里释放 MMDevice API 对象的最终引用（避免死锁/未定义行为）。
  - 回调提供 endpoint ID 字符串；视为不透明，用 `GetDevice`/比较既有 `GetId`，不要解析字符串格式。
  - `OnDefaultDeviceChanged` 分 `flow` 与 `role`；默认输出/输入变化会按角色触发（Win Vista 一次三回调；未来版本可能只变一个 role）；处理时要按角色过滤，避免重复动作。
- 最小 C# watcher 结构：MTA 线程 → 创建 `MMDeviceEnumerator` → 注册回调对象 → 立即发一次 `GetDefaultAudioEndpoint(eRender,eConsole)`/`(eCapture,eConsole)` + 活动端点快照 → 回调只把事件写 stdout（JSON line）→ 退出时反注册。Go 仍负责实际设备打开/恢复；事件只作为“提示/唤醒”，状态仍以重新查询为准（event + reconcile）。约 150–250 LOC C# + 构建/打包项；不改变 Go 的 WinMM 主路径，除非 rc.9 已切 WASAPI。

### 6.5 角色与产品语义（待决策）

- 当前 `WAVE_MAPPER` + `fdwOpen=0` 是“一般首选设备”，本机与 `eConsole` 默认一致；`DRVM_MAPPER_PREFERRED_GET` 对应它。对语音通话，`eCommunications`（默认通信设备）语义更贴近 VoIP，但会与用户当前在系统里看到/设置的“默认设备”可能不同，也改变现有行为。**建议 rc.8 保持现有语义**，只做自动跟随；若产品决定改为通信设备，rc.8 可同时用 `DRVM_MAPPER_CONSOLEVOICECOM_GET` 轮询并在 `waveOutOpen/waveInOpen` 加 `WAVE_MAPPED_DEFAULT_COMMUNICATION_DEVICE`；rc.9 则改 `GetDefaultAudioEndpoint(..., eCommunications)`。需 lead 明确。

---

## 7. 对 AEC 80 ms、自适应抖动、waveOut 8 缓冲的影响与回归风险

### 7.1 AEC 80 ms 参考延迟

**现状设计**（`audio_echo.go:25-51, 136-153`）：

- 音频帧 20 ms；waveOut 路径：8 槽 × 20 ms 缓冲、最多 4 块在途、40 ms 预缓冲、8 ms 混音 tick；`audio_echo.go` 注释估计“麦克风听到一帧约在 Push 后 80–160 ms（含驱动延迟）”。
- `audioEchoReferenceDelay = 80 ms` 是**因果下界**：`FrameAt(t)` 返回不晚于 `t-80ms` 的最新已提交帧；300 ms 自适应滤波覆盖 `(真实输出延迟 - 80 ms) + 房间响应`；若真实延迟小于 80 ms，参考晚于回声，AEC 无法用因果滤波器消除；参考帧过期窗口 150 ms（80–230 ms 有效），16 帧环（约 320 ms）。
- 参考帧只在 `waveOutWrite` 成功后被 Push（`audio_native:550-564`），时间戳是 Go 提交时刻，不是实际物理出声时刻；真实延迟是否 ≥80 ms **rc.7 未实测**（rc.7 文档 §7“尚未验证”）。
- 设备切换/重开时 `echoRef` 未清理；短切换（显式切换、队列释放/重开）可能残留旧设备帧最多 230 ms；切换期间 AEC 可能对齐到旧参考。当前影响有限，但 rc.8 更频繁的重开（默认切换、看门狗）会放大。

**rc.8（保持 waveOut）风险**：

- 不改变 80 ms 常量、8 缓冲、预缓冲/在途上限时，AEC 标称行为不变；**仅设备重开/切换**会引入短时参考错位。建议：
  - 重开前后**清空 `echoReference`**（新增 `Reset`，在安全释放时调用），或给参考帧带设备 generation，只接受当前 generation；
  - 输入重开时重建 `echoProcessor`（本身就会重建），避免旧回声路径状态；
  - 保持 `publishEchoRef` 只在提交成功后（现状正确）。
- 若不重置参考环，AEC 300 ms 滤波仍可能适应旧数据造成短时回声/近端损伤；需要纳入测试。重开瞬间 80 ms 固定补偿不变，因为仍是 waveOut 路径。

**rc.9（WASAPI）风险与标定**：

- 共享 WASAPI 事件驱动的真实延迟由“Go 交给 helper/客户端的时间 + helper/客户端缓冲 + 引擎周期 + 驱动/硬件延迟”构成。若按推荐 40 ms 目标预填 + 10 ms 引擎周期，实际可能 **< 80 ms**，继续用 80 ms 参考会太旧 → AEC 失效/回声增大；若 helper/管道缓冲过大，实际可能 >160 ms，虽在 300 ms 滤波范围内但余量变小。**不能直接沿用 80 ms**。
- 正确做法（rc.9 开工前）：
  1. 明确“参考时间戳”定义：最可靠是 helper 在真正 `IAudioRenderClient::ReleaseBuffer` 提交帧时回传/记录 QPC 时间；若在 Go 写管道时 Push，则需把管道+helper 缓冲计入时间戳/延迟。若用 C# helper，建议协议带每帧/每批的 `qpc`/提交时间，或至少固定/可测缓冲并在标定时补偿。
  2. 用 `GetStreamLatency`/`GetDevicePeriod` 作为起始估计；真实声学延迟需在测试窗口用“输出测试音→麦克风/回环”测量；对耳机/扬声器分别测。
  3. 把 `audioEchoReferenceDelay` 做成可配置常量/参数；先从**不低于实测最低延迟**的保守值开始（如 30–40 ms，按实测），300 ms 滤波覆盖剩余；A/B 对照 80 ms 与实测值，检查 ERLE、双讲、近端相关度、真实房间回声。
  4. 在 rc.9 输出替换前完成标定，不把“WASAPI 换完再调 AEC”留到发布后。
- 其它 AEC 回归点：设备切换后 AEC 重收敛（若重建处理器）、格式/增益变化（共享模式浮点/立体声下混）、管线额外延迟（20 ms 预处理器）、房间/蓝牙延迟 >380 ms 超出滤波范围（rc.7 已知边界）。蓝牙耳机的 AEC 参考尤其要实测；当前 80 ms 假设不覆盖高延迟蓝牙。

### 7.2 自适应抖动缓冲

- 现状：`newAdaptiveAudioJitter` 60–140 ms，5 ms tick；受**网络**乱序/迟到/PLC 驱动，不读取设备状态（`audio_jitter.go:14-35, 278-334`；工作树并行加入 FEC 后对应 `noteInstability/noteStable` 在 `:303/:335`，FEC 仅影响丢包恢复，不读设备状态）；解码入 `audioMix` 后与输出设备解耦（`audio_native:748-804`）。
- 并行 FEC/DTX 说明（工作树，非本任务）：语音编码开启 in-band FEC/DTX；静音期 DTX 产生 1 字节 TOC-only 包并照常发送以保持 RTP 连续；`audioIn` 通过 `decodeJitterFrame` 走 Play/FEC/PLC。FEC 是网络丢包恢复，与设备切换/默认端点无关；rc.8 设备层不应改这些路径。设备重开导致 mixer 暂时积压时，FEC/抖动只会按各自既有规则处理，不会因设备事件主动改变抖动目标。
- rc.8 影响：基本无直接改变；但设备重开/退避会造成 `audioMix` 一段时间不消费，来源 PCM 达到上限后被裁剪（`audio_native:300-303`），重开后从头/较新的音频恢复，可能丢失一段或出现短暂停顿；抖动缓冲本身不会因此改变 target。**不要因设备切换去改抖动参数**。若 watchdog 频繁触发，应修设备恢复而非调大抖动。
- 回归风险：重开时 `audioMix` 的 `takeFramePCM` 若只消耗部分源，可能保留半帧；现状已有测试；保持 20 ms 帧/半帧逻辑（`audio_native:307-347`），不要在新调度下按 10 ms 切帧。
- rc.9 影响：事件驱动/helper 的额外阻塞不能放在 `audioIn`/jitter tick 路径；`audioIn` 的 RTP 读 goroutine 与播放 tick 已分离（`:722-746, 752-805`），维持该结构。输出侧恢复（打开/重连）如果阻塞在播放消费路径，会让 `audioMix` 堆积并裁剪；把恢复放在 mixer goroutine 的非实时分支或独立 supervisor，并保留 20 ms 帧完整入队/出队语义。若 WASAPI 事件周期导致 mixer 抽取节奏变化，保持“仅在有完整帧时输出、欠载预缓冲”的策略，避免抖动缓冲被输出端反压。

### 7.3 waveOut 8 缓冲 / 4 在途 / 预缓冲

- 现状作用：8 槽环形（320 ms 容量）、最多 4 块在途（约 80 ms 队列）、启动/欠载后需 2 帧（40 ms）预缓冲，10 tick（约 80 ms）单帧兜底；`queued()` 轮询 `WHDR_INQUEUE`；`playoutGovernor` 独立纯状态机（`audio_native:430-504`）。这些参数是 rc.6/rc.7 修复欠载与回声参考延迟假设的一部分（rc.7 文档 §2；`audio_native_video_fixes` 记录）。
- rc.8 保持：**不要动 8/4/40 ms/80 ms/5 s**；新增的 watchdog/轮询只做回收/重开，不改稳态节拍。队列卡死阈值（1.5 s）与正常 80 ms 窗口要拉开；`playoutGovernor` 逻辑可复用。
- rc.9 替换：
  - WASAPI 没有 `WAVEHDR`+`WHDR_INQUEUE`；用事件+paddding：每次事件后按 `GetBufferSize - padding` 可用空间填 20 ms 帧，目标保持 ~2 帧（40 ms）padding；启动同样先等 2 帧预缓冲；欠载判定可保留 `playoutGovernor` 的 emptyTicks/prime timeout 语义（由 padding/事件驱动）。
  - 现有 8 槽环形可以保留为“生成 PCM 的暂存/参考环”，但不要把它当“8 个 WAVEHDR 对应 8 个 WASAPI 缓冲”；WASAPI 共享事件默认用引擎周期（常 10 ms）和单缓冲，`GetBufferSize` 决定容量。不要因保留 320 ms 容量而默认预填 320 ms，否则延迟/回声参考全变。
  - 事件丢失的恢复：`GetBuffer` 返回 `AUDCLNT_E_BUFFER_ERROR` 可等待下一周期；连续失败/设备失效则 Stop/Reset/释放并重新激活（据官方文档）。
  - 参考帧 Push 点、时间戳与 AEC 重新标定（§7.1）与缓冲策略是一体；先定义再编码。
- 回归测试建议：将设备 I/O 抽成接口，用 fake 时钟/fake backend 测“启动预缓冲、欠载恢复、队列卡死、写失败、默认切换、显式回退、5 s 空闲、退避序列”；保留现有 `TestPlayoutGovernor*` 断言。WASAPI 阶段再加“padding 目标/事件节拍/格式转换/设备失效”测试与真机延迟测量。

---

## 8. 推荐分阶段路线与工作量

### 8.1 结论：rc.8 先做轻量设备层，rc.9 再做 WASAPI

**理由**：

1. 当前用户最痛的是“切换默认设备/拔掉耳机/断蓝牙后无声或走错设备”，这些不需要换音频内核就能解决（WinMM-only 轮询 + watchdog）；rc.8 修复面小、可回退、可直接真机验收。
2. WASAPI 替换会改变 AEC 参考延迟、缓冲结构和进程模型；需要额外硬件（蓝牙/USB）与声学验收。当前本机只有一只 USB HyperX（默认输出+唯一麦克风）与 AMD HDMI，无法安全覆盖热插拔/默认切换与蓝牙，直接把 rc.8 做成 WASAPI 会让“修复设备恢复”本身变成“大重构 + 无法真机验收”。
3. 仓库已经证明 C# WASAPI 采集/渲染可用；rc.9 可在 rc.8 的设备事件/UI/测试基础上增量实现，风险更可控。

### 8.2 rc.8：WinMM-only 设备路由与自动恢复（P0）

**建议范围（M1，必须）**：

- WinMM preferred 轮询 + endpoint ID 映射（`0x2015`/`0x0811`/`0x0812`）。
- 输出：默认跟随；队列卡死/写失败 watchdog；指数/有界退避替代 8 s；显式失效回退默认；5 s 空闲释放保留；恢复提示一次。
- 输入：默认跟随；无 DONE 超时重开；AddBuffer 失败不终止在跑意图；重开重置 AEC/NS/chain，保留增益/门限/PTT；显式失效回退默认；状态提示。
- 系统声音：文案/注释修正已由并行改动落在工作树（rc.7 文档、`audio_system_windows.go` 注释、两份使用说明）；本任务未改，rc.8 发布前复核即可；不改 retry 逻辑；默认切换不触发 helper 重启。
- 测试：抽纯策略/注入设备 backend；覆盖上述状态转换；`--simulate` 冒烟保持可用；不改变协议兼容性（新增字段可选）。

**建议收尾（M2，强烈建议，另行小版本也可）**：

- 设备列表刷新：轮询 `GetNumDevs/GetDevCaps` 增删变化；C# 清空重建、按稳定 ID 保留选择；修复 H6；必要时加稳定 endpoint ID（与 M1 同步做更干净）。
- UI 状态：`micWaiting`/`route`/输出回退显示；恢复提示；显式设备不可用回退的同步。
- 可选：极低频对账（即使默认值未变，也检查映射是否有效）；记录诊断字段（当前输出/输入 endpoint、重试次数、上次切换原因）在本地日志/controls，方便验收。

**明确不做**：不改 `audioOutFrameSamples`、`audioEchoReferenceDelay`、300 ms 滤波、jitter 参数、8/4/40 ms/80 ms、5 s；不引入 WASAPI/cgo/go-wca/C# com 通知；不改系统声音 retry 时序；不改服务端/协议。工作树已有的 FEC/DTX 改动属于并行任务，rc.8 设备层实现应尽量不触碰 `encodeVoice`/`audioIn`/`audio_jitter.go` 的 FEC 分支，避免与并行工作冲突；保持 20 ms 帧与现有抖动语义。设备恢复若需重建 AEC，只重建 `echoProcessor`/`micChain`，不要重置抖动缓冲的 learned target。

**rc.8 验收标准（摘要，详见 §9）**：

- 默认输出从 HyperX 切到 AMD HDMI（旧端点仍在）时，持续播放的应用在 1 个轮询周期 + 预缓冲内跟着切，旧端点停止；回到 HyperX 同理。
- 默认麦克风切换后约 1 s 内切到新麦克风（或明确提示无法切换，不继续静默采旧麦）；开麦中拔插 USB/蓝牙麦克风能自动恢复，UI 不出现“看似开麦实则无数据”的静默状态超过阈值。
- 输出写失败/队列卡死/旧默认被拔后能在有界时间内回退到当前默认/恢复；重试间隔有界，不刷屏；显式设备失效回退默认且提示。
- 不破坏 AEC 80 ms/300 ms、抖动、混音软限幅和既有单测；本地 `--simulate` 冒烟不回归。

**工作量/优先级**：M1 约 2–4 人日实现 + 1–2 人日单测/只读验证；M2 约 1–2 人日。优先级 P0。可测试性高（WinMM 查询/看门狗状态机可注入；动态部分需独立窗口）。若必须二选一，M1 先上，M2 紧随。

### 8.3 rc.9：WASAPI 分步替换（P1/P2）

**建议顺序**：

1. **rc.9a 输出（渲染）先换**：C# `AudioRender` helper（或扩展现有 helper 模式）以共享事件驱动写 48 kHz 单声道/立体声；Go 混音结果通过管道送给 helper；设备选择用 endpoint ID；使用 rc.8 的恢复状态机；保留 waveOut 作为可回退实现（启动开关/环境变量或构建标签，默认先小范围灰度）。
   - 同步补 `IMMNotificationClient`（C#）以即时感知设备变化；默认选择改 `GetDefaultAudioEndpoint(eRender, eConsole)`，并明确是否切 `eCommunications`。
   - 完成 AEC 参考延迟重新标定（§7.1）；先保留 waveOut 回退直到真机验收通过。
   - 可选：保留 20 ms 帧与 40 ms 预填；AEC/抖动代码不改，只改输出传输与参考时间戳。
2. **rc.9b/rc.10 输入（采集）再换**：共享事件驱动捕获，`AUTOCONVERTPCM` 或格式转换；10 ms 包累积为 960 样本；事件看门狗与自动重开；AEC/NS 链不变，但重开要重建；验证蓝牙 HFP/麦克风切换。
3. **最后移除 WinMM 路径**：只有当 rc.9a/9b 在目标硬件矩阵（Win10/11、HyperX、AMD HDMI、至少一个蓝牙/USB 备用设备、30 分钟长稳、AEC 真实房间）通过后，才删除或默认关闭 waveOut/waveIn 回退。

**工作量估算**（1 人，含实现+基本单测，不含长稳/硬件矩阵）：
- rc.9a（C# helper + Go 集成 + 通知 + AEC 标定）：约 4–7 人日；QA（真机/声学/长稳）约 2–3 人日。
- rc.9b（输入 WASAPI）：约 4–6 人日；QA 约 2 人日。
- 若改用 `go-wca` 纯 Go 替代 C# helper：输出部分约 6–10 人日（含 vendor、COM 回调、渲染状态机）；输入再加 4–8 人日；不确定性与维护风险更高。
- 若自写 Go COM：再上浮，且不建议作为 rc.9 首选。

**可测试性**：rc.9a 可用独立测试 helper/探针 + 测试音到非默认 HDMI（不打断主通话）；AEC 需真实声学窗口；rc.9b 需要真实麦克风测试与蓝牙设备。可在 `--simulate`/本地 SFU 上验证协议与管道，不触真实设备。

**Go/No-Go**：若 rc.8 的动态验收没有可用测试窗口/设备，不应直接上 rc.9；若 rc.9a 无法完成 AEC 延迟标定与真实声学验证，不应默认启用 WASAPI 输出；保持 WinMM 路径并继续 rc.8 的稳定性改进是更安全的交付。

### 8.4 优先级/估算总表

| 项 | 优先级 | 估算（人日） | 主要风险 | 可测试性 |
|---|---|---|---|---|
| rc.8 M1：WinMM preferred 轮询 + 输出/输入恢复 + watchdog + 退避/提示 | **P0** | 2–4 实现 + 1–2 验证 | waveIn/waveOut 句柄生命周期、重开时 AEC/UI 状态 | 高：注入测试 + 只读探针；动态切换需窗口 |
| rc.8 M2：设备列表刷新/稳定 ID/UI 同步 | P1 | 1–2 | C# 重发事件重复/选择丢失（H6） | 高：快照/解析/UI 逻辑测试 |
| rc.8 文案/文档修正（系统声音 retry 语义） | **P0** | 已并行完成（<0.5），发布前复核 | 无技术风险 | 高：文案审查 |
| rc.9a：WASAPI 输出 + AEC 重新标定 | P1 | 4–7 + 2–3 QA | AEC 参考延迟、helper IPC、设备切换 | 中：需测试机/声学窗口 |
| rc.9b：WASAPI 输入 | P2 | 4–6 + 2 QA | 格式/增益/AEC 重开、蓝牙 HFP | 中：需真实麦克风/蓝牙 |
| 可选 IMMNotificationClient | P2 | 0.5–1 | COM 回调/生命周期 | 中：可先用 C# `--probe`/watcher 验 |

---

## 9. 验证方案：不打断当前通话的做法与真机验收清单

### 9.1 本次已执行的只读验证（均不打开音频设备、不播放/采集）

- `LoopbackCapture.exe --probe`：得到默认/非默认渲染 endpoint、音量/静音、OS Build；`--check-support` → `supported build=26300 min=20348`。
- 内存 WinMM P/Invoke：`waveOutGetNumDevs`=2、`waveInGetNumDevs`=1；设备名/能力（`WAVEOUTCAPS` 84 B、`WAVEINCAPS` 80 B）；`waveOutGetDevCapsW(-1)` = `Microsoft 声音映射器`；`DRV_QUERYFUNCTIONINSTANCEID` 映射（表见 §1.3）；`DRV_QUERYFUNCTIONINSTANCEID(-1)` = 空串；`DRVM_MAPPER_PREFERRED_GET` / `DRVM_MAPPER_CONSOLEVOICECOM_GET` 返回 deviceId=0。
- `Get-PnpDevice` 确认 HyperX USB、AMD HDMI、唯一麦克风、无蓝牙/第二 USB 设备。
- 纯 Go 测试（不触设备）：`TestWaveBufferRingCoversAllDeviceSlots|TestDeviceQueuedCountsInFlightBlocks|TestPlayoutGovernor|TestAudioMixBufferStateNeedsPrebuffer|TestEchoReference|TestSystemSoundRetryPolicy|TestSystemSoundLoopBackoffAndExhaustion|TestSystemSoundLoopCancelDuringRetryWait|TestSystemSoundLoopRecoveryResetsBackoff` → `ok soundisle 0.414s`；并行 FEC/DTX 改动进入工作树后复跑 → `ok soundisle 0.419s`。两次都只在白名单内跑纯状态机/重试/参考延迟用例，不打开设备、不触发 helper。
- 未运行：`LoopbackCapture` 真实采集、TonePlayer、SoundCore.exe、`--simulate` SFU 冒烟、live helper 测试、生产 `/stats`。

### 9.2 现在/不打断通话即可做的验证（rc.8 开发时也可做）

1. **只读探针**：`LoopbackCapture --probe`、`--check-support`；WinMM 枚举/首选查询（不打开设备）。可在用户正常通话时反复运行；只读，不改默认、不播放。
2. **被动轮询观察**：实现 WinMM preferred 轮询后，先只把结果写本地诊断（不动作），让用户正常使用若干分钟/切换无关音频；确认查询稳定、无异常 deviceId、无 CPU/句柄增长。**不要**为了验证去切换默认/拔 HyperX。
3. **注入/纯逻辑单测**：用 fake `deviceBackend`/fake clock/fake preference 事件测试：
   - 默认 endpoint 变化 → 输出 release/reopen（仅在 desired=-1 时）；显式选择不变；
   - 显式 endpoint 失效 → 回退默认 + 提示；恢复/重选；
   - 写失败、queued 卡死、5 s 空闲、退避序列、恢复提示一次；
   - 输入无 DONE 超时、AddBuffer 失败、默认输入变化、显式失效回退、重开时 AEC/chain 重建、PTT/gain 保留、ctx 取消不重开；
   - C# 设备列表清空/按 ID 恢复/不重复；
   - 系统声音辅助逻辑（不改）回归。
4. **`--simulate` + 本地 SFU 冒烟**：现有 `--simulate` 让 `audioMix.run` 直接返回（`audio_native:507-509`）、`record` 用合成音并跳过设备（`:625-631`），不打开 waveOut/waveIn；配合 127.0.0.1 本地 server 可验证协议/控制状态/回归。注意 `--simulate` 仍会调用 `systemAudioSupport()`（当前实现会跑 `LoopbackCapture --check-support`，仅检查 Build，不采集）与 `waveNames`（只读），不会采集/播放；仍应在无人依赖的测试会话中运行，不连生产。
5. **C# 编译与包审计**：`csc`/`--tests`/包校验（只读输出到测试目录）可按现有构建流程执行；不会触达用户通话，但会占用构建资源；本次未运行。
6. **不做的操作**：不要在用户通话/共享屏幕时切换系统默认设备、拔插 HyperX、启动真实 `LoopbackCapture --exclude`、TonePlayer、真实 `SoundCore` 录音/播放；这些都会打断或污染当前通话。

### 9.3 必须另找测试窗口/测试机的验收清单

**原则**：真实默认切换/拔插/蓝牙测试必须在**无用户通话**的窗口，或独立测试机上做；不得在本机当前 HyperX 通话/Chrome 共享音频时执行。测试前确认无 `SoundCore/SoundIsle/LoopbackCapture` 残留，不连接生产；测试后确认进程/设备状态恢复。可用低音量/静音测试、非默认 HDMI、或测试账号本地 SFU；不要向用户正在使用的通话注入声音。

| ID | 场景 | 前置/步骤 | 期望（rc.8 目标） | 本机可行性 |
|---|---|---|---|---|
| D1 | 枚举/身份 | 启动；`--probe`；WinMM 枚举+映射；检查列表 | 列表含默认 + HyperX + AMD HDMI；endpoint 映射与下拉一致；无重复；默认标识正确 | 本机只读可做（已做探针）；UI 需测试窗口 |
| D2 | 显式输出切换 | 通话/播放中选 AMD HDMI；再切回默认 | 约 1 个 tick/预缓冲内切换，旧端点停止；无崩溃；提示合理；显式选择不被默认变化影响 | 测试窗口（会改变本应用声音去向） |
| D3 | 默认输出切换（旧端点仍可用） | 持续播放时，系统默认 HyperX→AMD HDMI→HyperX | 应用在 ≤1 个轮询周期+预缓冲内跟随；旧端点停止；不静默；AEC 不恶化 | **必须独立窗口/测试机**；本机通话中不可做 |
| D4 | 默认输出拔出/回退 | 播放中拔 HyperX USB（本机会同时失去唯一麦克风） | 输出回退到 AMD HDMI（或有界重试/明确提示）；无永久静默；重插 HyperX 后恢复/可重选；麦克风侧按 D7 处理 | **必须独立窗口/测试机**；本机当前通话中不可做 |
| D5 | 显式输出移除/回退 | 显式选 AMD HDMI 后拔 HDMI（或禁用） | 回退默认 + 提示一次；重插后可重选/恢复；不指向错误设备 | 独立窗口；HDMI 可用（但会改变本应用输出） |
| D6 | 蓝牙输出/输入重连 | 需备用蓝牙耳机/音箱；连接→设默认→播放；断开/重连/切换 | 默认跟随；断开后回退/重试；重连后列表更新、可恢复；AEC 无异常；无崩溃 | **本机无蓝牙设备，必须外接测试机/设备** |
| D7 | 输入默认/断开/重连 | 开麦中切默认输入；拔 USB/蓝牙麦克风；重插 | 约 1 s 内跟随/恢复；不静默卡死；UI 显示等待/恢复；AEC/NS 重建后收敛；PTT/增益保持；显式失效回退默认并提示 | 独立窗口/测试机；本机切默认/拔 HyperX 会中断唯一麦克风 |
| D8 | 输入无 DONE / 写失败注入 | fake backend 模拟无完成、AddBuffer 失败、ctx 取消 | 看门狗在阈值内回收/重开；退避有界；不重复提示；取消后不重开 | 纯单测即可（无需硬件） |
| D9 | 输出队列卡死/写失败注入 | fake backend 模拟 queued 恒为 4、写失败、Open 失败、首选映射失效 | 1.5–2 s 看门狗回收；退避 250/500/1/2 s；选择/默认变化立即唤醒；恢复提示一次 | 纯单测即可 |
| D10 | 设备列表刷新/UI | 增删设备（备用只读设备或测试机）；观察列表 | 不重复；按稳定 ID 保留选择；移除项不残留选中；默认标识正确 | 需备用设备/测试机；本机无第二可插拔设备 |
| D11 | 系统声音语义 | 共享中切默认输出；观察 helper 是否运行/声音是否继续；再强制结束 helper | 默认切换不要求 helper 重启、不因此断流（按进程回环语义）；helper 异常退出仍按 3/10/30 s 重试；画面不断；无自回声 | 测试窗口；本机当前通话/共享中不可做 |
| D12 | AEC / 抖动 / 缓冲 | 独立窗口：耳机/扬声器、双讲、默认/显式切换、蓝牙；记录 ERLE/近端/echo/欠载；WASAPI 时测真实延迟 | 80 ms 假设在 waveOut 下不回归；rc.9 标定后 ERLE 不降；双讲/近端不损伤；抖动 60–140 ms 不被设备事件带偏 | 需声学测试窗口/设备；本机通话中不可做 |
| D13 | 长稳/生命周期 | 30–60 分钟；反复切换/拔插（测试机）；观察 CPU/内存/helper/句柄；退出 | 无泄漏、无残留 helper、无句柄递增；切换/重连后稳定；退出清理 | 测试机/窗口 |
| D14 | Win10/其他硬件 | Build 20348 以下 / 其他驱动/耳机 | WinMM rc.8 在 Win10 可用；WASAPI 格式/周期兼容；系统声音 Win10 仍禁用（不回退默认回环） | 额外测试机；本机 Win11 26300 |

### 9.4 AEC 标定与回归（rc.9 前必须完成）

1. 在独立窗口/测试机上，用测试音/语音同时采集“应用提交输出”与“真实麦克风/回环”；测 `waveOut` 基线（80 ms 假设）与 WASAPI（不同缓冲/事件周期）的实际延迟。
2. 记录：提交时间戳（Go 写入 helper/客户端）、实际渲染 QPC/设备位置、麦克风采集 QPC、声学/回环到达时间；计算“提交→麦克风听到”的最小/典型/最大延迟（含房间）。
3. 依据实测将 `audioEchoReferenceDelay` 调到不高于实际最小延迟的保守值（示例：WASAPI 实测 30–50 ms 则从 30–40 ms 起测；不要继续用 80 ms 而不测）；验证 300 ms 滤波仍覆盖“最大延迟 - 补偿 + 房间尾”。
4. 回归指标：合成测试（现有 `TestEchoProcessor*`/`TestEchoReference*`）保持通过；真实房间：ERLE、双讲近端相关/电平、无近端时底噪、切换后重收敛时间、回声残留；对比 rc.7 不劣化。
5. 若无法完成标定/声学验收，不默认切 WASAPI 输出；保留 WinMM 路径。

### 9.5 本机限制总结（需 lead/测试安排）

- 本机只有 HyperX（USB，默认输出 + 唯一麦克风）和 AMD HDMI（非默认输出）；无蓝牙端点、无备用 USB 音频设备。**不能**在本机当前通话中验证：默认输出切换、拔插默认设备、输入断开、蓝牙重连、真实声学。
- 可立即做：只读探针/枚举/首选查询、纯单测/注入测试、被动观察、C# 编译/审计、`--simulate` 本地 SFU 冒烟（在不影响通话的测试会话）。
- 真机验收至少需要：① 一个独立测试窗口（同一台机器，用户不依赖该音频）；或 ② 一台带蓝牙/备用 USB 耳机的测试机；③ 能实际切系统默认/拔插的权限。测试期间不要连生产、不要共享真实通话音频。

---

## 10. 待 lead 决策 / 未决问题

1. **默认设备角色**：保持当前 `WAVE_MAPPER` 的一般首选（本机 = eConsole 默认），还是改用默认通信设备（`eCommunications` + `WAVE_MAPPED_DEFAULT_COMMUNICATION_DEVICE` / `GetDefaultAudioEndpoint(..., eCommunications)`）？本文建议 rc.8 保持现状、rc.9 前决定。
2. **rc.8 是否完全 WinMM-only（推荐）**，还是顺带引入 `IMMNotificationClient`？本文建议 rc.8 先 WinMM-only；IMM 留给 rc.9。若要求 <100 ms 通知或完整端点增删事件，需提前排期（C# watcher/打包）。
3. **rc.9 实现形态**：是否接受新增/扩展 C# WASAPI I/O helper（首选）？若要求单进程，是否接受引入 `go-wca`+`go-ole` 并更新 vendor（需要离线获取/审计）？两条路线都要先做 AEC 标定。
4. **显式设备失效的回退与恢复策略**：回退默认后是否自动回到原显式设备？UI 如何显示？建议 rc.8 最小：回退默认 + 提示 + 允许用户重选；自动恢复可后续。
5. **UI 状态字段**：是否允许为 `controls` 增加 `micWaiting`/`route` 等轻量字段并同步 C# 文案，避免“开麦但无设备”显示为健康。
6. **验收资源**：默认切换/蓝牙/拔插的真机验收安排（独立窗口或测试机）；若短期无法安排，明确 rc.8 只交付 WinMM-only 代码 + 注入/只读验证，动态项标记未验证，不宣称已修复。
7. **系统声音文案**：rc.7 文档/代码注释/提示是否由 lead 统一修正（本文已给出准确表述）；rc.8 不应再写“重新检测默认输出设备”。

---

## 11. 参考与依据

### 11.1 仓库内文件（行号以本评估时 HEAD `aabcadf` 为准）

- `native-app/app/audio_native_windows.go`（设备枚举/打开、mixer、record、echoRef 发布）
- `native-app/app/audio_echo.go`（80 ms 参考、300 ms 滤波、`FrameAt`）
- `native-app/app/audio_jitter.go`（自适应抖动 60–140 ms）
- `native-app/app/audio_mic.go`（麦克风链/耳返）
- `native-app/app/audio_system_windows.go`（系统声音 retry、helper 捕获）
- `native-app/app/client_native_windows.go`（settings、devices、share 状态）
- `native-app/app/audio_mix_test.go`、`audio_system_test.go`、`audio_echo_test.go`、`audio_jitter_test.go`
- `native-app/native/SoundIsle.cs`（下拉、Apply、设置启用、事件）
- `native-app/audio-spike/src/AudioInterop.cs`、`LoopbackCapture.cs`、`TonePlayer.cs`（现有 WASAPI COM 参考实现）
- `native-app/native/build_native.py`（离线构建环境、helper 源解析/包白名单）
- `native-app/docs/native-audio-quality-rc7-20261230.md:96, 127-130`（基线 :96 为系统声音重试旧表述；工作树已并行修正为“重新初始化进程回环、不绑定端点”；:127-130 为 rc.7 未验证项，仍可参考）
- `native-app/docs/system-audio-spike.md`（进程回环证据与安全测试设计）

### 11.2 外部资料（访问日期 2026-12-30）

- [IMMNotificationClient（mmdeviceapi.h）](https://learn.microsoft.com/en-us/windows/win32/api/mmdeviceapi/nn-mmdeviceapi-immnotificationclient)
- [Device Events（Core Audio APIs）](https://learn.microsoft.com/en-us/windows/win32/coreaudio/device-events)
- [IMMNotificationClient::OnDefaultDeviceChanged](https://learn.microsoft.com/en-us/windows/win32/api/mmdeviceapi/nf-mmdeviceapi-immnotificationclient-ondefaultdevicechanged)
- [IMMDeviceEnumerator::RegisterEndpointNotificationCallback](https://learn.microsoft.com/en-us/windows/win32/api/mmdeviceapi/nf-mmdeviceapi-immdeviceenumerator-registerendpointnotificationcallback)
- [Device Roles](https://learn.microsoft.com/en-us/windows/win32/coreaudio/device-roles)
- [Device Roles for Legacy Windows Multimedia Applications](https://learn.microsoft.com/en-us/windows/win32/coreaudio/device-roles-for-legacy-windows-multimedia-applications)（`waveOutXxx/waveInXxx` 无角色选择、`DRV_QUERYFUNCTIONINSTANCEID` 映射方法）
- [waveOutOpen](https://learn.microsoft.com/en-us/windows/win32/api/mmeapi/nf-mmeapi-waveoutopen)（`WAVE_MAPPER`、`WAVE_MAPPED_DEFAULT_COMMUNICATION_DEVICE`）
- [waveOutGetDevCaps](https://learn.microsoft.com/en-us/windows/win32/api/mmeapi/nf-mmeapi-waveoutgetdevcaps)
- [waveOutMessage](https://learn.microsoft.com/en-us/windows/win32/api/mmeapi/nf-mmeapi-waveoutmessage)（`DRV_QUERYFUNCTIONINSTANCEID`、`DRVM_MAPPER_PREFERRED_GET`、`DRVM_MAPPER_CONSOLEVOICECOM_GET`）
- [Accessing the Preferred Device ID](https://learn.microsoft.com/en-us/windows-hardware/drivers/audio/accessing-the-preferred-device-id)（首选设备 ID）
- [DRVM_MAPPER_PREFERRED_GET（WDK）](https://learn.microsoft.com/en-us/windows-hardware/drivers/audio/drvm-mapper-preferred-get)
- [IAudioClient::Initialize](https://learn.microsoft.com/en-us/windows/win32/api/audioclient/nf-audioclient-iaudioclient-initialize)（共享/独占、事件模式 0/0、`AUDCLNT_E_DEVICE_INVALIDATED`）
- [IAudioClient::SetEventHandle](https://learn.microsoft.com/en-us/windows/win32/api/audioclient/nf-audioclient-iaudioclient-seteventhandle)
- [IAudioClient::GetDevicePeriod](https://learn.microsoft.com/en-us/windows/win32/api/audioclient/nf-audioclient-iaudioclient-getdeviceperiod)
- [IAudioClient3::GetSharedModeEnginePeriod](https://learn.microsoft.com/en-us/windows/win32/api/audioclient/nf-audioclient-iaudioclient3-getsharedmodeengineperiod)
- [AUDCLNT_STREAMFLAGS_XXX Constants](https://learn.microsoft.com/en-us/windows/win32/coreaudio/audclnt-streamflags-xxx-constants)（`EVENTCALLBACK`、`AUTOCONVERTPCM`、`SRC_DEFAULT_QUALITY`）
- [Exclusive-Mode Streams](https://learn.microsoft.com/en-us/windows/win32/coreaudio/exclusive-mode-streams)
- [Low Latency Audio](https://learn.microsoft.com/en-us/windows-hardware/drivers/audio/low-latency-audio)（Win10 共享模式默认约 10 ms、`IAudioClient3`）
- [IAudioRenderClient::GetBuffer](https://learn.microsoft.com/en-us/windows/win32/api/audioclient/nf-audioclient-iaudiorenderclient-getbuffer)
- [IAudioCaptureClient::GetBuffer](https://learn.microsoft.com/en-us/windows/win32/api/audioclient/nf-audioclient-iaudiocaptureclient-getbuffer)
- [AUDIOCLIENT_ACTIVATION_TYPE](https://learn.microsoft.com/en-us/windows/win32/api/audioclientactivationparams/ne-audioclientactivationparams-audioclient_activation_type)
- [Application loopback audio capture（微软示例）](https://learn.microsoft.com/en-us/samples/microsoft/windows-classic-samples/applicationloopbackaudio-sample/)（捕获不绑定特定音频端点）
- [moutend/go-wca](https://github.com/moutend/go-wca) / [pkg.go.dev wca](https://pkg.go.dev/github.com/moutend/go-wca/pkg/wca)（MIT；纯 Go；版本/API）
- [go-wca LICENSE](https://raw.githubusercontent.com/moutend/go-wca/master/LICENSE)、[go-wca go.mod](https://raw.githubusercontent.com/moutend/go-wca/develop/go.mod)（`go-ole v1.2.6`）
- [gen2brain/malgo](https://github.com/gen2brain/malgo) / [README](https://raw.githubusercontent.com/gen2brain/malgo/master/README.md) / [LICENSE](https://raw.githubusercontent.com/gen2brain/malgo/master/LICENSE)（cgo；miniaudio；Unlicense）
- [ebitengine/oto](https://github.com/ebitengine/oto) / [LICENSE](https://raw.githubusercontent.com/ebitengine/oto/main/LICENSE)（Apache-2.0；Windows 纯 Go 播放）
- [mingw-w64 mmddk.h](https://raw.githubusercontent.com/mingw-w64/mingw-w64/master/mingw-w64-headers/include/mmddk.h)（`DRVM_MAPPER_PREFERRED_GET` 常量）

---

## 附录 A：rc.8 最小改动速查（实现提示，不是已改代码）

### A.1 WinMM 查询常量/调用

```text
WAVE_MAPPER                        = 0xFFFFFFFF
DRVM_MAPPER_PREFERRED_GET          = 0x2015   // DRVM_MAPPER(0x2000)+21
DRVM_MAPPER_CONSOLEVOICECOM_GET    = 0x2017   // DRVM_MAPPER+23
DRV_QUERYFUNCTIONINSTANCEID        = 0x0811   // DRV_RESERVED(0x0800)+17
DRV_QUERYFUNCTIONINSTANCEIDSIZE    = 0x0812   // DRV_RESERVED+18
DRVM_MAPPER_PREFERRED_FLAGS_PREFERREDONLY = 0x1

// 查询首选设备（不打开设备；hwo/hwi = WAVE_MAPPER 强转）
waveOutMessage(0xFFFFFFFF, 0x2015, &deviceID, &flags)
waveInMessage (0xFFFFFFFF, 0x2015, &deviceID, &flags)
// deviceID < 0 或 rc != 0 → 无可用首选设备
// 再对 deviceID 调 0x0812/0x0811 取 endpoint ID；用 endpoint ID 做稳定比较
```

> 注意：Go 的 `wm` 已是 `windows.NewLazySystemDLL("winmm.dll")`（`audio_native_windows.go:20`）；`Call` 返回值与 `uint32` 指针需按 `unsafe.Pointer` 传入；`waveOutMessage` 的 hwo 为设备号强转，不是已打开句柄。调用要在拥有设备的 goroutine 或独立只读 goroutine，释放/打开只在属主 goroutine。

### A.2 看门狗阈值（建议起始值，需真机微调）

| 项 | 建议起点 | 说明 |
|---|---|---|
| 首选轮询间隔 | 500 ms | 只读消息；变更检测 ≤ 1 s；不要每 8 ms 调 |
| 输出队列无进展 | 1.5 s（建议 1.5–2 s） | 正常 4×20 ms + 驱动缓冲远小于此；卡在 `queued>=4` 或 `queued>0` 不变时回收 |
| 输入无 DONE | 1.2 s（建议 1.0–1.5 s） | 8×20 ms 缓冲，期间 4 ms tick 应多次完成；超时→重开 |
| 输出重试退避 | 250 / 500 / 1000 / 2000 ms（封顶 2 s） | 成功提交首帧或选择/首选变化重置；替换固定 8 s |
| 输入重试退避 | 250 / 500 / 1000 / 2000 ms（封顶 2 s） | 同上；ctx 取消立即退出 |
| 5 s 空闲释放 | 保持 5 s | 不改现有语义；释放后下次 `ready` 懒打开 |
| 恢复提示 | 每失败 episode 一次 + 恢复一次 | 避免每 8 s 刷屏；与 UI 状态联动 |

### A.3 最小行为矩阵（建议写进单测）

| 输入状态 | 事件 | 期望（输出） | 期望（输入） |
|---|---|---|---|
| 选择=默认 | 首选 endpoint 变化 | release/reopen；旧端点停止 | 重开；新 AEC/chain；PTT/增益保留；恢复提示 |
| 选择=默认 | 首选 endpoint 不可用/无默认 | release；等待/退避；提示一次；不静默 | 同左；不显示健康开麦 |
| 选择=显式 | 默认变化 | 不动 | 不动 |
| 选择=显式 | 显式 endpoint 失效/映射空/变化 | 回退默认 + 提示；UI 同步 | 回退默认麦克风 + 提示；重开 |
| 打开失败 | Open 失败 | 退避（不再固定 8 s）；轮询继续；选择/默认变化立刻重试 | 退避；ctx 取消立即退出 |
| 运行中 | 写失败 / AddBuffer 失败 | 回收+退避；不崩 | 回收+退避；不 micOff 结束意图 |
| 运行中 | queued 卡死 | ≥1.5 s 回收 | — |
| 运行中 | 无 DONE | — | ≥1.2 s 回收/重开 |
| 空闲 | 5 s 无 ready、无队列 | release（原逻辑）；下次 ready 时打开当前默认/选择 | 不因输出空闲释放麦克风（保持现状） |
| 用户关麦/退出 | ctx 取消 | 停止重开；清理句柄 | 停止重开；清理句柄/链/echoProc |

---

## 附录 B：本次只读证据/限制备忘

- 本次没有改变系统默认设备；因此 §6.2 的 `DRVM_MAPPER_PREFERRED_GET` 只验证了“当前首选 = 0 = 当前默认 endpoint”，**没有验证切换后的动态值**。rc.8 验收必须包含 D3/D4/D7；若验收发现 WinMM preferred 与 WASAPI eConsole 默认不一致，再引入 IMMNotificationClient（§6.4）或采用 rc.9 的 `GetDefaultAudioEndpoint`。
- 本次没有运行真实 `SoundCore.exe`/`LoopbackCapture` 采集；系统声音 retry 结论基于代码 + 微软进程回环示例；D11 需在独立窗口实测。
- 本次没有触发真实 waveOut 拔出路径；H2 的“永久静默”依赖驱动行为，需 D4 真机验证；无论结果如何，watchdog 都建议加。
- 本次源码未改；文档是唯一由本任务新增的文件。评估期间工作树已出现并行改动（FEC/DTX、系统声音文案修正）；它们不是本任务所为，也不改变设备路由结论；本文全部行号按 `aabcadf` 基线，当前工作树符号定位见 §1.4。
- 本机动态默认切换/拔插/蓝牙/声学仍未验证；rc.8 上线前必须完成 §9.3 的 D3/D4/D7（以及可用时的 D6/D12）。如资源不足，应在交付说明中明确“WinMM-only 轮询与恢复代码已实现，但动态真机项尚未验收”，不要把未验证项表述为已通过。
- 系统声音文案修正已在工作树并行完成（rc.7 文档 :96、`audio_system_windows.go` 注释、两份使用说明）；本任务未改这些文件；本文 §3.9/H5 保留发现记录。
