# 系统共享声音：Windows 11 进程回环原型与集成方案

> 任务：共享任务板 `task-2`（系统共享声音：Win11 无回声回环原型与集成方案）
> 日期：2026-12-30（本机实测运行时间 05:14:01，Asia/Shanghai）
> 范围：仅新增 `native-app/audio-spike/**` 与本文件；**未修改** `native-app/app/**`、`native-app/native/**`、构建脚本、发布包或线上内容。
> 原型代码与一键复现：`native-app/audio-spike/`（见 [README](../audio-spike/README.md)）；证据：`native-app/audio-spike/out/summary.json`。

---

## 0. 结论速览

| 问题 | 结论 | 依据（本机实测） |
| --- | --- | --- |
| 能否捕获 48 kHz 系统声音并输出 20 ms PCM 帧？ | **能**。48 kHz 单声道 s16le，每帧 960 样本 / 1920 字节；WAV、raw、stdout 三种输出。 | 8/8 采集场景全部通过；WAV 频谱与目标频点幅度吻合；见 §5.3、§5.4 |
| 能否排除指定进程（SoundCore 自身播放的语音）？ | **能，按进程树排除有效**。SoundCore 替身（同名独立测试进程，WASAPI 及 winmm waveOut 两种播放路径）的声音被排除，另一进程的声音正常捕获；include 正向对照可捕获 SoundCore 替身。 | `pair_exclude_soundcore_pid` / `_name` / `_waveout` 中 6100 Hz 幅度 110–262（阈值 450、0 帧连续），同时 3500 Hz 幅度 1080–1192、连续 157–158 帧；见 §5.3 |
| 20 ms 帧节奏/延迟/CPU？ | 实测帧间隔均值 20.005–20.067 ms、p95 20.74–21.20 ms、max 22.0–33.4 ms；tone `Start()`→首个 20 ms 帧可读 **54.2–72.0 ms**（多轮 54–80 ms）；采集 helper 占单核约 **0.3–2%**（多轮最高约 3.2%；进程合计约 1.6–3.4%，个别轮次 5.1%）；激活 7.6–12.3 ms。 | §5.4；CPU 为 `GetProcessTimes` 15.625 ms 粒度粗测 |
| Win10 怎么办？ | **禁用并明确提示**，不回退到默认设备回环（会捕获 SoundCore 自己的播放 → 回声）。门槛：Build ≥ 20348（Windows 11 / Server 2022）；消费版 Win10（19045）不支持。 | 官方文档 + 本机 `--simulate-build 19045` 分支验证；真 Win10 未实测；见 §6 |
| 选哪条实现路线？ | **C# COM interop helper（`LoopbackCapture.exe`，.NET Framework 4.x，无驱动/无第三方依赖）+ stdout 20 ms PCM 帧 → Go 读帧 → 现有 Opus `sound` 轨道**。 | §1、§7；Go 消费端原型 `FrameBridge` 已跑通（见 §5.4） |
| 是否已实现「Win11 进程回环排除」？ | **是**，并在本机完成正反两向 + 按 PID/按名称 + WASAPI/winmm 验证。 | §3、§5 |
| 主应用是否已接入？ | **否**（按任务要求不留下半成品开关）。本文件 §7 给出可直接落地的接口、生命周期与代码骨架。 | 当前 `client_native_windows.go` 仍提示「暂不发送系统声音」 |

**一句话集成结论**：`newLink` 已经创建并协商了 `sound` 转播器，服务端与 Web 端也已支持 `sound` 轨道；原生端只缺「保存 `l.sound` + 启动 helper 读 20 ms 帧 + Opus 编码写入 + 发送 `sound` 状态位 + 生命周期/错误处理」。`LoopbackCapture.exe` 随 `SoundCore.exe` 同目录分发，以 `--exclude <SoundCore PID> --stdout --stdin-stop --quiet` 启动，即可实现 Win11 无回声系统声音共享。

---

## 1. 路线选择与理由

| 候选路线 | 评估 | 结论 |
| --- | --- | --- |
| **A. C# COM interop helper + stdout 20 ms PCM 帧 → Go**（`LoopbackCapture.exe`） | 用 .NET Framework 4.x `csc` 直接编译（本机与用户机均自带，`SoundIsle.exe` 已依赖）；COM 编组、`PROPVARIANT`、`IAgileObject`、`IAudioClient`/`IAudioCaptureClient` 由 CLR 处理，可控且可单测；进程崩溃隔离；可独立验证并作为 48 KB 单文件分发；Go 只读固定 1920 字节帧 + 现有 libopus 编码路径。 | **采用** |
| B. Go 直接调用 WASAPI/COM（syscall vtable） | 无 cgo；但需手写 `IActivateAudioInterfaceAsyncOperation`、`IAgileObject` 回调对象（Go 函数指针作 COM vtable）、`PROPVARIANT`（x64 布局）、`IAudioClient`/`IAudioCaptureClient` 全部 vtable 槽位，且要在 MTA 线程上等待回调；实现/维护/排错成本高，失败模式难定位。 | 不采用（作为长期可选优化，不值得为 v1 承担） |
| C. 捆绑 FFmpeg 采集（dshow / wasapi） | 已验证捆绑 FFmpeg 9.1 **没有 wasapi demuxer**，也没有进程回环输入；dshow 只能采默认设备整体，无法排除 SoundCore，会产生回声。 | 不可行 |
| D. 经典默认设备回环（`AUDCLNT_STREAMFLAGS_LOOPBACK` + 默认渲染端点） | 实现简单但**必然包含 SoundCore 播放的队友语音**，回传即回声；Win10 无进程排除。 | 仅作为「若进程回环失败」的退路；本次不需要，也不建议接入 |
| E. 虚拟声卡/驱动（VB-Cable 等） | 需要安装驱动、改路由，任务禁止；用户机器无现成虚拟声卡。 | 不采用 |

**为什么选 A**：任务核心是「进程排除」而非普通回环，只有 `ActivateAudioInterfaceAsync` + `AUDIOCLIENT_ACTIVATION_TYPE_PROCESS_LOOPBACK` 能做到。C# 是把这套 COM 接口写稳的最短路径；PCM 帧协议把 Go 侧复杂度压到「`io.ReadFull` 1920 字节 + libopus」。独立 helper 也便于将失败（无权限、无设备、旧系统、PID 失效）明确映射成退出码与中文提示。

**与现有 Go 编码的契合**：现有 `audio_native_windows.go` 已经用 `libopus.dll` 做 48 kHz 单声道 20 ms Opus 编码（`encodeVoice` / `encodePCM` / `sample`），`newLink` 已经为 `sound` 创建 `TrackLocalStaticSample`。原型输出的 20 ms 单声道 s16le 帧刚好是现有 `opus_encode(pcm, 960, ...)` 的输入，不需要改编码器就能先跑通。

---

## 2. 架构与数据流

### 2.1 组件图

```
用户正在播放的声音（Chrome/音乐/游戏…）          SoundCore.exe 自己播放的队友语音/耳返
        │ WASAPI render（任意端点）                    │ winmm waveOut → WASAPI（默认/选定端点）
        ▼                                              ▼
   Windows 音频引擎 ◄──── 进程回环虚拟设备 VAD\Process_Loopback ────┘
        │  内核按进程树过滤：exclude = SoundCore PID 的整棵进程树
        ▼
┌─────────────────────────────────────────────────────────────────────┐
│ LoopbackCapture.exe（C# .NET Framework 4.x，MTA，48 KB，无依赖）      │
│  ActivateAudioInterfaceAsync(PROCESS_LOOPBACK, exclude PID)          │
│  IAudioClient.Initialize(LOOPBACK|EVENTCALLBACK|AUTOCONVERTPCM|…)   │
│  48 kHz / stereo 16-bit → 下混 mono 16-bit → 960 样本 = 20 ms 帧    │
│  outputs: stdout(1920B/帧) | --out WAV | --raw | --stats | --frame-log│
└───────────────┬──────────────────────────────┬──────────────────────┘
                │ stdout（纯 PCM 帧）           │ stderr（诊断/错误） stdin（EOF=stop）
                ▼                              ▼
┌─────────────────────────────────────────────────────────────────────┐
│ SoundCore.exe（Go）  [原型：FrameBridge.exe]                         │
│  io.ReadFull(stdout, 1920B) → []int16(960) → libopus 20 ms 包        │
│  → l.sound.WriteSample(20ms)                                        │
└───────────────┬─────────────────────────────────────────────────────┘
                ▼
   Pion WebRTC "sound" 转播器（newLink 已创建）→ SFU slot 2（现有映射）
        ├─► Web 观众：<audio> 已支持 sound 轨道、独立静音/音量（app.js）
        └─► 原生观众：audioIn 已按 kind=="sound" 只播放所观看队友的声音
```

### 2.2 现有代码中「已经就绪」的部分（集成只需补发送端）

| 位置 | 现状 |
| --- | --- |
| `native-app/app/client_native_windows.go` `newLink` | 已按 `mic, screen, sound` 顺序创建 3 个转播器；`l.video`/`l.mic` 已保存，**`sound` 的 track 未保存**（加 `l.sound = track` 即可）。 |
| `client_native_windows.go` `handle` 的 `share` 分支 | 接收 `f.Sound` 并置 `n.sound`，但随即提示「当前原生版暂不发送系统声音」；无采集循环。 |
| `client_native_windows.go` `state()` | 只发 `screen/mic/deaf`，**没有 `sound` 字段**；服务端 `u.Sound = m.Screen && m.Sound` 依赖它，Web 端声音按钮也依赖 `p.sound`。 |
| `client_native_windows.go` `audioIn` | 已处理 `kind=="sound"`：仅当 `id == l.watchID` 时解码并混音播放（原生观众侧已支持）。 |
| `sfu.go` `publish` | 已按转播器序号把第 3 个槽位映射为 `sound`，Opus 音频；进 `Source` 与统计。 |
| `sfu.go` `sync` | 非 mic 轨道（`screen` 与 `sound`）只发给「观看该发布者共享画面」的观众；即系统声音与屏幕共享绑定。 |
| `main.go` `case "state"` | `u.Sound = m.Screen && m.Sound`；`Person` 带 `sound` 标志。 |
| `web/app.js` | Web 发送端已采集 `getDisplayMedia({audio:true})` 的音频轨作为 `sound`；`maxBitrate` 对 `sound` 为 **64000**；接收端已创建 `<audio>`、支持共享声音静音按钮/全局闭耳/音量；`app.js:349-355, 604`。 |
| `SoundIsle.cs` 共享对话框 | 已有「共享系统声音」复选框与提示文案；`controls`/`state` 事件尚未处理声音状态。 |

**因此服务端与接收端不需要为接入改动**；需要改的是：helper 分发、Go 发送端（读帧/编码/生命周期/状态位）、C# 的文案与状态（Win10 禁用/提示、可选状态显示）。

### 2.3 运行模型

- `SoundCore.exe` 以子进程方式启动 `LoopbackCapture.exe`（同目录）。helper 是 SoundCore 的**子进程**，因此：
  - 继承 SoundCore 已有的 Job Object（`JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE`）：SoundCore 崩溃/退出时内核自动结束 helper；
  - 且「exclude SoundCore PID 的进程树」会把 helper 自己也排除——helper 不播放音频，无影响。
- helper 主线程 `[MTAThread]`，事件驱动采集（WASAPI 事件 → `GetNextPacketSize`/`GetBuffer` 全部排空 → 累积到 960 样本发一帧）。
- 停止：SoundCore 关闭 helper 的 stdin（`--stdin-stop`）→ helper 在 ≤1 帧内停止并释放 COM/音频流；helper 同时监听 stdout 写失败（消费者消失）自动退出。
- 采集与 Opus 编码在 Go 的独立 goroutine 中，不阻塞现有 `record`/`video`/信令循环。

---

## 3. 实现要点（API / COM / 协议）

源码：`native-app/audio-spike/src/AudioInterop.cs`、`LoopbackCapture.cs`、`TonePlayer.cs`、`bridge/main.go`。

### 3.1 进程回环激活（关键 API）

```csharp
// 1) 激活参数：ActivationType=1(PROCESS_LOOPBACK); TargetProcessId; Mode: 0=include, 1=exclude
//    AUDIOCLIENT_ACTIVATION_PARAMS（x64 共 12 字节）：
//    offset 0: ActivationType(int32)=1
//    offset 4: TargetProcessId(uint32)
//    offset 8: ProcessLoopbackMode(int32)   // PROCESS_LOOPBACK_MODE_EXCLUDE_TARGET_PROCESS_TREE=1
// 2) 以 PROPVARIANT{ vt=VT_BLOB(65), blob={cbSize=12, pBlobData=&params} } 传入
// 3) ActivateAudioInterfaceAsync(L"VAD\\Process_Loopback", IID_IAudioClient, &propvariant, handler, &op)
// 4) handler 在 MTA 线程回调 ActivateCompleted(op) -> op.GetActivateResult(&hr, &punk)
```

实际实现（`AudioInterop.cs`）：

- **完成回调必须敏捷（agile）且调用线程必须是 MTA**。托管类只实现 `IActivateAudioInterfaceCompletionHandler` 时，本机 `ActivateAudioInterfaceAsync` 返回 **`0x8000000E E_ILLEGAL_METHOD_CALL`**；让回调类同时实现标记接口
  `IAgileObject`（`{94EA2B94-E9CC-49E0-C0FF-EE64CA8F5B90}`）并在 `[MTAThread]` 的 `Main` 调用后解决。修复后激活耗时 **7.6–12.3 ms**，`Thread.CurrentThread.GetApartmentState()` 实测为 `MTA`。
- **`IAudioClient::GetMixFormat` 对进程回环返回 `E_NOTIMPL`**：不能走设备混音格式；helper 直接使用硬编码格式：
  `WAVE_FORMAT_PCM, 2ch, 48000 Hz, 16-bit`（`nBlockAlign=4`, `nAvgBytesPerSec=192000`），
  `Initialize(AUDCLNT_SHAREMODE_SHARED, LOOPBACK | EVENTCALLBACK | AUTOCONVERTPCM | SRC_DEFAULT_QUALITY, 0, 0, fmt, NULL)`。
  若 PCM16 初始化失败，自动回退尝试 `IEEE float 32-bit / 48 kHz / 2ch`（本机 PCM16 直接成功，回退未触发）；两者都失败时返回两个 HRESULT。
- **事件驱动 + 全部排空**：`SetEventHandle` 后 `Start()`；每 2 ms 等待事件（或超时），循环 `GetNextPacketSize` → `GetBuffer` → 处理 → `ReleaseBuffer`，直到无包。`SILENT` 标志（0x2）时按零处理。
- **下混**：`mono = (L + R + 舍入) / 2`（`s>=0 ? (s+1)>>1 : (s-1)>>1`；float 分支为 `round((L+R)/2*32768)` 并钳位）。
- **帧组装**：任意大小的 WASAPI 包（本机固定 480 帧 = 10 ms）累积到 960 样本发一帧；尾部不足 20 ms 的样本丢弃并计入 `dropped_tail_samples`。
- **参数细节**：x64 `PROPVARIANT` 为 24 字节（`vt` 在 0，`blob.cbSize` 在 8，`blob.pBlobData` 在 16）。激活期间保持参数与 `IAsyncOperation` 存活。
- **release**：`Stop()` → 关闭事件 → `Marshal.ReleaseComObject`（CaptureClient / AudioClient，进程退出回收）→ 关闭文件并回填 WAV 头。

> 参考：Microsoft `Windows-classic-samples/Samples/ApplicationLoopback`（`LoopbackCapture.cpp`）与 `AUDIOCLIENT_ACTIVATION_TYPE` 文档（最低 Build 20348）；该示例使用 44.1 kHz + AUTOCONVERTPCM，本原型直接请求 48 kHz 成功。社区报告（native-audio-node issue #1）指出 `IAgileObject` 缺失导致 `0x8000000E`、`GetMixFormat` 返回 `E_NOTIMPL`，与本机观察一致。

### 3.2 20 ms 帧协议与 CLI

`LoopbackCapture --include <pid|name> | --exclude <pid|name> [选项]`：

| 选项 | 说明 |
| --- | --- |
| `--seconds <n>` | 采集时长；0 表示直到 Ctrl+C / `--stdin-stop`（集成用 0 + stdin-stop） |
| `--out <wav>` | 48 kHz 单声道 s16le WAV；仅含完整 20 ms 帧 |
| `--raw <pcm>` | 48 kHz 单声道 s16le 原始 PCM |
| `--stdout` | 向 stdout 写 **1920 字节/帧** 的 20 ms 单声道 s16le；stdout 不混入任何文本 |
| `--frame-ms <n>` | 默认 20（960 样本）；集成保持 20 |
| `--stats <json>` | 结束时写统计（激活/初始化、帧数、节奏、CPU、电平、stop_reason、error 等） |
| `--frame-log <jsonl>` | 每帧一行：`i, t_ms, epoch_ms, interval_ms, peak, rms, silent`（延迟分析用） |
| `--stdin-stop` | stdin 到 EOF 即停止（Go 集成） |
| `--quiet` | 关闭 stderr 诊断 |
| `--probe` | 输出 OS/端点 JSON（不采集） |
| `--check-support` | 0=支持，2=不支持（Build < 20348） |
| `--simulate-build <n>` | **仅测试钩子**：模拟 Build 验证 Win10 分支（不做真实激活） |

- 退出码：`0` 正常；`2` 参数错误/系统不支持/`--simulate-build` 命中旧系统；`3` 激活、Initialize、Start 等初始化失败；`4` 目标进程不存在/名称不唯一；`5` 采集中运行错误；`6` 输出文件 I/O 错误；`9` 未预期异常。
- stderr 为 UTF-8 中文提示（含 `hr=0x…` 与含义）；`--stdout` 时 stdout 只有 PCM。
- **静音也连续出帧**：include 一个空闲进程 2 s → 99 帧 / 1980 ms，峰值 2 LSB（−84.29 dBFS）、RMS 0.65（−94.05 dBFS），帧间隔均值 19.985 ms、p95 20.781 ms。即 helper 在无声音时仍持续按 20 ms 输出近零帧（WASAPI 以数据包发送零点，`packets_silent=0`），Go 端无需补静音，也不会出现时间戳跳变。
- **out 目录体积**：每帧 1920 B，约 96 KB/s 原始 PCM（未压缩）；Opus 64 kbps 后约 8 KB/s。

### 3.3 目标 PID 校验：一个必须知道的安全坑

**内核不会校验 `TargetProcessId` 是否存在。** 本机实测（初始探索，正常进程视图下）：

| 命令 | 结果 |
| --- | --- |
| `--exclude 999999 --seconds 2` | **退出码 0**，98 帧，捕获到全部系统声音（peak −12.22 dBFS）——即「排除了一个不存在的 PID」= 什么都没排除，**静默回声风险** |
| `--include 999999 --seconds 2` | 退出码 0，99 帧近似静音（peak 2 LSB） |

因此 helper 做**失败关闭（fail-closed）**：

- 数字 PID 先用 `Process.GetProcesses()` 枚举确认存在；不存在 → 退出码 4 并提示「目标进程不存在或无法访问（PID n）；请确认 SoundCore.exe 仍在运行后再开启系统声音」。实测 `--exclude 999999` → 退出码 4。
- 按名称（`--exclude SoundCore.exe`）只接受**唯一**匹配；多个同名进程 → 退出码 4 并列出 PID（实测 `--include chrome` → 列出 14 个 Chrome PID）。
- **受限进程视图的回退**：在 DSH 受限命令环境中直接运行**工作区路径**的 exe 时，`Process` API 只能看到约 61 个进程（System PID 4 与 explorer 均不可见），而复制到 `%TEMP%` 的正常 exe 能看到约 435 个。此环境下合法的 PID 也会「查不到」；helper 只在「连 System/explorer 都不可见」时降级为 `pid-unverified` 并继续激活（否则正常桌面会把合法 PID 误判为不存在）。所以：
  - 正常桌面（用户双击/安装运行、SoundCore 以正常方式启动）→ PID 校验生效、失败关闭；
  - 在受限 shell 里用工作区 exe 做实验 → 校验会被跳过（早期探索中 `--exclude 999999` 从工作区 exe 运行真的捕获了全部声音）；`tools/run_spike.py` 因此先把 exe 复制到 `%TEMP%\soundisle-audio-spike` 再运行。
  - **集成规则**：SoundCore 永远传自己的 `os.Getpid()`（必然存在、可验证），不要在生产路径依赖按名称查找；若在 DSH 里做端到端集成测试，建议从资源管理器或非工作区目录运行，或检查 helper 的 `target.resolved_from` 不为 `pid-unverified`。

### 3.4 测试音的安全设计（为何不会干扰用户当前通话）

测试时用户正在 Chrome 中「共享屏幕和音频」（Chrome 窗口标题即 `wwryuyin.online 正在共享您的屏幕和音频。`），因此测试音若走默认输出端点，会被 Chrome 的系统音频回环送入当前通话。实际约束与做法：

- `--probe` 确认：默认渲染端点 = **耳机 (HyperX Cloud III)**（volume 0.65，未静音）；另一个活动端点是 **`2 - G4Q E`（AMD High Definition Audio，HDMI）**（volume 0.59，未静音）。Chrome 的系统音频共享采集默认端点，所以测试音**只播放到非默认的 HDMI 端点**，不进入 Chrome 的回环。
- `TonePlayer` 默认 `--endpoint nondefault`；`--api waveout`（模拟 SoundCore）时拒绝默认端点（按名称匹配默认端点即报错）；`--amp` 硬上限 4000（−18.3 dBFS），实际用 900–1000（−31.2 ～ −30.3 dBFS）；单次 2.4–3.2 s；10–15 ms 淡入淡出。
- 因为系统本身在播放声音（用户通话/媒体），`--exclude` 模式捕获结果里必然混有**实时系统音频**（实测峰值可达 −0.47 dBFS、RMS −16 dBFS；在不同轮次从 −30 dBFS 到 −0.5 dBFS 波动）。所以判定「某进程声音是否被排除」不能看整体静音，而是：
  1. 先采 2 s 基线（不含测试音），在 19 个 2300–6100 Hz 候选点中选两个最安静且相隔 ≥400 Hz 的频点（本次 **Tone A=6100 Hz（SoundCore 替身）、Tone B=3500 Hz（其他应用）**；基线所选点最大幅度 166.47）；
  2. 以 20 ms 帧为单位做 Hann 窗相干检测，阈值 **450**（约 0.45×测试音幅度）；要求「存在」= 最长连续超阈 run ≥20 帧且该频点最大帧幅度 ≥0.5×amp；「不存在」= 最长连续 run ≤3 帧且最大帧幅度 <0.5×amp。
  3. 探索期间还观察到 2900/3700 Hz 等频点会被背景音乐/语音短时占满（例如某次 2900 Hz 最大帧幅度达 1559，且早于测试音开始）——因此用「最长连续 run」而不是首帧/总帧数判定的设计是必要的（见 §5.3 说明）。
- 其他安全边界：未安装驱动、未改系统安全/音量设置、未查询线上 `/stats`、未启动真实音岛通话、未向用户 Chrome 注入声音；测试期间主机上没有真实 `SoundCore.exe` 进程。测试结束后已终止 sleeper 与测试音进程。

### 3.5 错误映射

`Hr.Describe` 将常见 HRESULT 映射为中文提示（节选）：`0x8000000E` E_ILLEGAL_METHOD_CALL（回调不敏捷/非 MTA）、`0x80070005` 拒绝访问、`0x80070057` 参数无效、`0x80004001` 未实现/旧系统、`0x80004005` 音频引擎未指定错误、`0x80070490` 找不到输出设备、`0x800706BA` 音频服务不可用、`0x88890008` AUDCLNT_E_UNSUPPORTED_FORMAT、`0x8889000E` AUDCLNT_E_SERVICE_NOT_RUNNING、`0x88890004`/`0x8889001A`/`0x88890020` 设备失效等。失败时 stderr 同时带 `hr=0x…` 原文便于排障。`TonePlayer` 的错误：未知端点（退出码 3）、非法频率/幅度/时长/API（退出码 2）、初始化/Start 失败（退出码 3，带 HRESULT）。

---

## 4. 构建、运行与证据

### 4.1 构建（可重复）

```powershell
# 仓库根目录；本机 go.exe 未在 PATH，故显式 -GoExe（只构建 C# 时不需要）
powershell -NoProfile -ExecutionPolicy Bypass -File native-app\audio-spike\build.ps1 `
  -GoExe 'C:\Users\Administrator\Documents\Codex\2026-12-27\new-chat-3\work\go\bin\go.exe'
```

产物（本次运行，SHA-256）：

| 文件 | 大小 | SHA-256 |
| --- | --- | --- |
| `bin/LoopbackCapture.exe` | 48,128 B | `d6a964b2e14eeb1479fe1d40d6e9c410acaec90afda88234a8cd8a1a8ebb4930` |
| `bin/TonePlayer.exe` | 37,888 B | `877499782b37c64510160c2e38213059ca14d098ec3b8dcd6a66dbe53ef68b55` |
| `bin/FrameBridge.exe` | 3,049,472 B | `af766540973153593da2079df1c4e0e883ad2d07e1a12233193bab959316f204` |

编译器：`C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe`（/platform:x64 /optimize+ /codepage:65001）；Go 1.27.5（`CGO_ENABLED=0`，仅 stdlib）。`LoopbackCapture.exe`/`TonePlayer.exe` 只依赖 .NET Framework 4.x（`SoundIsle.exe` 已要求），不需要额外运行库。

### 4.2 一键验证

```powershell
python native-app\audio-spike\tools\run_spike.py
```

本次结果：**scenarios 8/8，error checks 12/12，bridge pass，OVERALL PASS**；`out/summary.json`（88,973 B）为完整机器可读证据。运行约 75 s。脚本 `stage()` 会把 exe 复制到 `%TEMP%\soundisle-audio-spike`（见 §3.3 的受限视图说明）；`SoundCore.exe` 替身放在 `%TEMP%\soundisle-audio-spike\fixtures\SoundCore.exe`，是 `TonePlayer.exe` 的副本，**不是真实 SoundCore**（结果与文档均如此标注）。

### 4.3 输出与证据文件（`native-app/audio-spike/out/`）

| 文件 | 用途 |
| --- | --- |
| `summary.json` | 全量结果：probe、baseline、settings、8 场景（含逐频点判定、stats、analysis）、bridge、idle、12 个错误检查 |
| `demo_include_440.wav`（478 KB） | **可听演示**：include 单音 440 Hz、amp 900、2.5 s，干净无背景声（可直接播放） |
| `pair_exclude_soundcore_pid.wav` 等 7 个 `pair_*.wav` | 双音场景原始采集（含实时系统音频 + 被捕获的测试音；可分析） |
| `*_stats.json` / `*_frames.jsonl` / `*_analysis.json` | 每场景的 helper 统计、逐帧时序、独立分析结果 |
| `baseline.wav` / `baseline_analysis.json` | 无测试音 2 s 基线（频点挑选依据） |
| `bridge_include.wav` / `bridge_helper_stats.json` / `bridge_include_analysis.json` | Go 消费端原型验证 |
| `probe.json` | OS Build、端点、默认端点、音量/静音状态 |

### 4.4 手动复现（最小命令集）

```powershell
# 探测
.\native-app\audio-spike\bin\LoopbackCapture.exe --probe
# 支持性检查（0/2）
.\native-app\audio-spike\bin\LoopbackCapture.exe --check-support

# 干净 include：先起 440Hz（延迟 1.4s 播放），再采其 PID
$tone = Start-Process .\native-app\audio-spike\bin\TonePlayer.exe -PassThru -ArgumentList '--freq','440','--amp','900','--seconds','2.5','--endpoint','nondefault','--start-delay-ms','1400','--out','out\tone.json'
.\native-app\audio-spike\bin\LoopbackCapture.exe --include $tone.Id --seconds 5 --out out\inc440.wav --stats out\inc440.json --frame-log out\inc440.jsonl
python native-app\audio-spike\tools\analyze.py --wav out\inc440.wav --freq 440 --threshold 300 --tone-json out\tone.json --frame-log out\inc440.jsonl

# 排除 SoundCore 替身（双音）：Tone A 6100Hz 通过 winmm waveOut，Tone B 3500Hz 通过 WASAPI；替换真实 SoundCore 时传其 PID
# （完整自动化见 tools/run_spike.py；手工步骤略）
```

> 若在 DSH 受限 shell 中复现，请先把 `bin\*.exe` 复制到 `%TEMP%` 再执行（`run_spike.py` 已自动处理）。

---

## 5. 实测结果

### 5.1 环境与安全设置

| 项 | 值 |
| --- | --- |
| 主机 | Windows 11 专业版 26H2，`10.0.26300.10251`（`RtlGetVersion`；注册表 `ProductName`/`CurrentVersion` 在该版本仍写 Windows 10/6.3，不可靠） |
| 进程回环支持 | Build 26300 ≥ 20348 → 是；`--check-support` 输出 `supported build=26300 min=20348` |
| 端点 | 默认：`耳机 (HyperX Cloud III)`，未静音，音量 65%；非默认：`2 - G4Q E (AMD High Definition Audio Device)`（HDMI），未静音，音量 59% |
| 工具链 | Go 1.27.5 windows/amd64；.NET Framework 4.x csc；Python 3.12.10 |
| 测试期间系统状态 | 用户 Chrome 正在共享屏幕和音频（`wwryuyin.online 正在共享您的屏幕和音频。`）；无真实 `SoundCore.exe`/`SoundIsle.exe` 运行；未加入任何线上通话 |
| 未做 | 未查 `/stats`、未安装驱动、未改系统安全设置/音量、未改主应用或线上内容、未向 Chrome 注入测试音 |

### 5.2 基线（无测试音 2 s，`--exclude` sleeper）

- 选中频点：**A=6100 Hz，B=3500 Hz**；所选点在基线上的最大帧幅度 **166.47**（6100 Hz max 128.30 / p95 78.91；3500 Hz max 166.47 / p95 87.98 —— 见 `baseline_analysis.json`；不同轮次背景不同，选点会变化）。基线本身 98 帧 / 1960 ms，峰值 −1.39 dBFS、RMS −20.98 dBFS，可见测试时系统音频相当响，选安静频点与频点判定是必要的。
- 测试音：**amp 1000 → 峰值 −30.31 dBFS**，时长 3.2 s，1.6 s 后开始；capture 6.4 s；判定阈值 **450**。
- 基线说明：系统正在播放声音（用户通话/媒体），故 `--exclude` 场景的 WAV 必然含背景声；测试音的判定只看目标频点、且用最长连续 run，不看整体 RMS。

### 5.3 进程排除矩阵（本次完整运行；A=6100 Hz 代表 SoundCore 替身，B=3500 Hz 代表其他应用）

所有测试音都通过非默认 HDMI 端点播放；`--api wasapi` 为 TonePlayer 默认路径，`--api waveout --waveout-device 1` 模拟真实 SoundCore 的 winmm waveOut 播放。表中数字为「该频点最大帧幅度 / 最长连续超阈帧数（共超阈帧数）」。

| # | 场景 | 捕获目标 | 预期 | A 6100 Hz | B 3500 Hz | 结果 |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | `demo_include_440` | include TonePlayer（440 Hz, amp 900） | 仅 440 Hz | 0 / 0 (0) | 0 / 0 (0) | PASS（440：max 901、run 123） |
| 2 | `pair_exclude_soundcore_pid` | exclude SoundCore 替身 PID（WASAPI，6100 Hz） | 仅 B | **126 / 0 (0)** | **1080 / 158 (158)** | PASS |
| 3 | `pair_exclude_soundcore_name` | exclude `SoundCore.exe`（按名称，解析到目标 PID） | 仅 B | **110 / 0 (0)** | **1083 / 157 (157)** | PASS |
| 4 | `pair_exclude_soundcore_waveout` | exclude SoundCore 替身 PID（**winmm waveOut**） | 仅 B | **262 / 0 (0)** | **1192 / 158 (158)** | PASS |
| 5 | `pair_include_soundcore_waveout` | include SoundCore 替身（waveOut） | 仅 A | **1001 / 158 (158)** | 0 / 0 (0) | PASS（正向对照：waveOut 声音可被捕获） |
| 6 | `pair_exclude_unrelated` | exclude 无关 sleeper（python） | A、B 均出现 | **1212 / 158 (158)** | **1149 / 156 (156)** | PASS（证明排除只作用于目标树） |
| 7 | `pair_include_soundcore` | include SoundCore 替身（WASAPI） | 仅 A | **1001 / 158 (158)** | 0 / 0 (0) | PASS |
| 8 | `pair_include_other` | include TonePlayer B | 仅 B | 8 / 0 (0) | **1001 / 158 (158)** | PASS |

关键读数（阈值 450，测试音幅度 1000）：

- **排除有效**：场景 2/3/4 中，SoundCore 替身播放的 6100 Hz 最大帧幅度仅 110–262（低于阈值，连续 0 帧），而同一 WAV 中其他应用 3500 Hz 为 1080–1192、连续 157–158 帧。SoundCore 替身以 WASAPI（场景 2/3）和 winmm waveOut（场景 4，与真实 SoundCore 播放路径一致）播放都被排除。
- **不是「把什么都排除了」**：场景 5/7 include SoundCore 替身时 6100 Hz 为 1001、连续 158 帧；场景 6 排除无关进程时两音都出现（1212 / 1149）；场景 8 include 另一应用时 3500 Hz 为 1001，6100 Hz 仅 8。由此确认 6100 Hz 的「缺席」确实来自排除，而非该进程没有发声或 waveOut 不可捕获。
- **按名称排除**（场景 3）：helper 日志显示 `target=exclude SoundCore pid=45928`，`resolved_from: "name"`，与 Tone A 进程 PID 一致；若存在多个同名进程会报错退出（实测 `--include chrome` 列出 13 个 PID）。
- **判定的稳健性说明**：探索轮次中出现过背景音在 2900/3700 Hz 短时超过阈值（例如某次 WAV 的最大帧幅度 1559、158 等，早于测试音开始），导致「首帧/总超阈帧数」误判；最终改为最长连续 run 判定，并在 8 个场景里全部干净分离。本文件表格数据来自最终一轮（`summary.json` 生成于 2026-12-30 05:14:01）。
- **可听演示**：`out/demo_include_440.wav` 为 include 模式单音：频谱主峰 **440.0 Hz**（幅度 683.44；相邻峰 0.74），峰值 902（−31.20 dBFS），RMS −37.31 dBFS，123 帧连续（2.44 s），无背景声，可直接播放验证。

### 5.4 20 ms 帧节奏、延迟与 CPU

定义：

- **帧间隔**：helper 每凑满 960 样本发出帧时的相邻发出间隔（来自 `frame-log` 的 `epoch_ms`）。理想 20 ms；受引擎 10 ms 包、调度与 2 ms 等待粒度影响。
- **onset** = 测试音 `start_epoch_ms`（TonePlayer 调用 `Start()` 前）→ 捕获侧含该测试音的首个 20 ms 帧的 `epoch_ms`（取最长连续 run 的首帧）。包含播放端启动+音频引擎缓冲、采集端引擎缓冲、20 ms 帧组装；**不含** Opus 编码、RTP/网络、浏览器 jitter buffer。
- **tone Stop → 末帧**：`tone.end_epoch_ms`（wasapi 为停止前排空后；waveout 为 `WHDR_DONE`）与最长 run 末帧 `epoch_ms` 之差；正数表示末帧在 Stop 之后到达，负数表示略早于 Stop（≤ 一帧量级）。

| 场景 | 帧数 / 音频时长 | 帧间隔 min / mean / p95 / max (ms) | 采集 CPU（单核%） | 进程总 CPU% | onset (ms) | tone Stop→末帧 (ms) |
| --- | --- | --- | --- | --- | --- | --- |
| demo_include_440 | 249 / 4.98 s | 18.475 / 20.005 / 20.928 / 22.047 | 0.31% | 1.55% | **64.88** | +2.28 |
| pair_exclude_soundcore_pid | 318 / 6.36 s | 18.063 / 20.017 / 20.846 / 24.927 | 1.95% | 2.67% | 65.96 | +14.76 |
| pair_exclude_soundcore_name | 317 / 6.34 s | 18.030 / 20.033 / 21.195 / 30.965 | 1.46% | 2.91% | 71.71 | −3.69 |
| pair_exclude_soundcore_waveout | 318 / 6.36 s | 18.415 / 20.005 / 20.741 / 22.112 | 1.95% | 3.39% | 71.98 | +14.38 |
| pair_include_soundcore_waveout | 318 / 6.36 s | 13.278 / 20.038 / 20.902 / 33.358 | 0.73% | 1.94% | 54.16 | −8.59 |
| pair_exclude_unrelated | 317 / 6.34 s | 18.605 / 20.067 / 21.041 / 30.277 | 1.95% | 3.16% | 55.12 | −35.17 |
| pair_include_soundcore | 319 / 6.38 s | 18.720 / 20.012 / 20.798 / 25.758 | 1.71% | 3.16% | 59.74 | −0.55 |
| pair_include_other | 318 / 6.36 s | 16.815 / 20.027 / 20.744 / 29.911 | 1.22% | 2.18% | 65.57 | +13.67 |

补充：

- **激活/初始化**：激活 7.61–12.28 ms，`Initialize` 0.70–1.27 ms（每场景 `stats.activation_ms` / `initialize_ms`）；`--stdout` 的 Go bridge 首帧到达（含进程启动+激活+帧组装）为 104.75 ms。
- **CPU 口径**：`capture_cpu_ms` = 采集循环开始前/结束后的 `GetProcessTimes`（user+kernel）差 ÷ 采集墙钟；进程总 CPU 为进程启动到退出总 CPU ÷ 进程墙钟。`GetProcessTimes` 粒度 15.625 ms，故 6.4 s 场景以 15.625 ms 为步进（0.31% = 15.63 ms；1.95% = 125 ms），属于**粗略数据**；早期 2 s 冒烟（`--exclude` 含背景声）为 1.56%（31.25 ms），idle 与 bridge 采集 CPU 记录为 0 ms（<0.5%）。本最终轮：采集 helper 单核 **0.31–1.95%**、进程合计 **1.55–3.39%**；前一完整轮在更响的背景声下出现过采集 2.69–3.17%、进程 5.06% 的读数，因此多轮范围为采集约 **0.3–3.2%**、进程约 **1.6–5.1%**（多数 1–2% / 2–3.4%）。未含 Opus 编码与 WebRTC 发送（这部分现有 mic 路径已存在，增量很小）。
- **延迟**：8 场景 onset **54.16–71.98 ms**（中位约 65 ms）；多轮重复为 54–80 ms。早期 include 小样为 58–74 ms。带背景声的 exclude 场景同样落在此范围。该数值是「测试音开始播放→20 ms 帧可读」的端到端采集延迟，实际听到/看到还叠加 Opus 打包（≤20 ms 一包）、网络与浏览器 jitter buffer（未测）。
- **帧节奏**：均值 20.005–20.067 ms；p95 20.74–21.20 ms；偶发 max 22–33 ms（Windows 调度/后台负载；6.4 s 内 1–2 次）。未观察到累计漂移或丢帧（帧数 × 20 ms ≈ 采集时长 − 不足一帧的尾部）；`dropped_tail_samples` 为 0 或 480（10 ms）。
- **Go 消费端（`FrameBridge`）**：`--include <TonePlayer(3500 Hz)> --max-frames 150` → 收到 **150 帧 / 3000 ms**，WAV 数据 **288,000 B**（+44 B 头），无半帧；到达间隔均值 **20.01 ms**、p95 20.78、max 22.68、min 18.35；首帧 104.75 ms；请求停止后 0 帧；关闭 stdin 后 helper 退出码 0、`stop_reason=stdin-eof`、`dropped_tail_samples=0`；WAV 分析：3500 Hz 最大幅度 1000.68、连续 118 帧，6100 Hz 仅 7.66、0 帧。证明 `stdout → Go` 帧边界、WAV 输出、优雅停止全链路可用（Opus 未在该原型中接入，由现有编码器承担）。
- **idle（include 空闲 sleeper）**：99 帧 / 1980 ms；峰值 2 LSB（−84.29 dBFS）、RMS 0.65（−94.05 dBFS）；间隔均值 19.985 ms / p95 20.781 / max 20.876；采集 CPU 0 ms（<0.5%）。连续近零帧可直接送 Opus（或 Go 端按电平做 VAD/静音优化）。

### 5.5 错误与边界（12/12 通过；`summary.json.errors`）

| 检查 | 命令/条件 | 退出码（预期） | 实际 stderr（UTF-8） |
| --- | --- | --- | --- |
| 缺目标 | `--seconds 1` | 2 | `必须指定 --include <pid|name> 或 --exclude <pid|name>` |
| 同时 include/exclude | `--include 4 --exclude 4 --seconds 1` | 2 | `--include 与 --exclude 只能指定一个` |
| PID 0 | `--include 0 --seconds 1` | 2 | `目标 PID 无效：0` |
| **失效 PID** | `--exclude 999999 --seconds 1` | 4 | `目标进程不存在或无法访问（PID 999999）；请确认 SoundCore.exe 仍在运行后再开启系统声音` |
| Win10 分支模拟 | `--exclude 4 --seconds 1 --simulate-build 19045` | 2 | `当前 Windows Build 19045 不支持进程回环（需要 Windows 11 / Build 20348+）。请关闭“共享系统声音”，避免把队友语音回传成回声。` |
| 名称不唯一 | `--include chrome --seconds 1` | 4 | `找到多个 chrome 进程（PID …）；请改用 PID 精确指定` |
| 未知参数 | `--bogus` | 2 | `未知参数 --bogus（用 --help 查看用法）` |
| 支持性 | `--check-support` | 0 | `supported build=26300 min=20348` |
| 支持性（Win10 模拟） | `--check-support --simulate-build 19045` | 2 | `unsupported build=19045 min=20348` |
| 测试音幅度上限 | `TonePlayer --freq 440 --amp 9000 --seconds 0.2` | 2 | `--amp 超过安全上限 4000（约 -18.3 dBFS）；本工具有意限制测试音音量` |
| 测试音未知端点 | `TonePlayer … --endpoint NoSuchEndpointXYZ` | 3 | `未找到匹配的音频输出端点：NoSuchEndpointXYZ` |
| 测试音非法频率 | `TonePlayer --freq 10 …` | 2 | `--freq 必须在 20..8000 Hz` |

**说明与未覆盖**：`--simulate-build` 只验证 `LoopbackCapture` 的旧系统分支与 `--check-support`，不做真实 Win10 激活。无可用输出设备、音频服务停止、权限拒绝（如被安全软件拦截）、设备在采集中被拔出/切换、helper 文件缺失等错误路径在代码中均有非零退出与中文 HRESULT 提示，但本机无法在不影响用户当前通话的前提下安全模拟，**未实测**。无设备场景对进程回环未必报错（虚拟设备与物理端点解耦，`--probe` 显示端点仅用于测试音）；这一点未验证。

### 5.6 证据边界：SoundCore 替身 vs 真实 SoundCore

- **没有运行真实 `SoundCore.exe` 来验证排除**：真实核心要与信令/SFU/通话状态配合才会渲染队友语音，在用户正在通话的机器上启动真实核心/伪造通话风险高且会干扰用户。因此使用**独立测试进程**：把 `TonePlayer.exe` 复制命名为 **`SoundCore.exe`**，分别通过 WASAPI（场景 2/3/7）与 **winmm waveOut**（场景 4/5；与真实 SoundCore 播放队友语音/耳返的 API 相同）播放低音量测试音；排除按「PID」与「按进程名」两种方式都验证。
- **进程回环过滤粒度是进程树**：helper 的 exclude 目标是 SoundCore PID 的整棵树；真实 SoundCore 播队友语音、耳返、以及其子进程（若有）播放的音频都会一起被排除；其他应用（Chrome、音乐、游戏）被捕获。SoundIsle.exe（C# UI）不在 SoundCore 的子树内，但它不播放常规音频；若未来 UI 发出提示音会被捕获（可接受/可在集成时评估是否把父进程也排除）。
- 真实环境还应验证：双账号通话中，Web 观众听到系统声音且听不到自己/其他队友的回声；对方说话时本地不回环；系统声音与画面同步；Win10 禁用提示。这些需要在集成后的真实通话里完成（见 §7.11 验收清单）。

---

## 6. Win10 策略

**策略：Win10（Build < 20348）禁用「共享系统声音」，明确告知用户原因；绝不静默降级为默认设备回环（那会把 SoundCore 自己播放的队友语音回传给观众，产生回声）。**

依据与实现：

1. **门槛**：`AUDIOCLIENT_ACTIVATION_TYPE_PROCESS_LOOPBACK` 的官方最低支持为 **Windows 10 Build 20348**（即 Windows Server 2022；Windows 11 为 22000+）。消费版 Win10 22H2 为 19045，低于门槛。helper 用 `RtlGetVersion` 读取真实 Build（不依赖会过期的注册表 `CurrentVersion`），`Build >= 20348` 才允许进程回环；`--check-support` 返回 0/2；`--simulate-build 19045` 已验证拒绝路径（exit 2 + 中文提示）。**未在真实 Win10 上实测**（本机为 Win11 26300）。
2. **产品行为**：
   - 共享对话框中 Win10 上「共享系统声音」应**置灰**并注明（如「需要 Windows 11；Windows 10 不支持排除本机语音」），或保持可选但 Go 端在 `share` 时拒绝 `sound=true`、置 `n.sound=false`、屏幕共享照常继续，并弹出明确提示：`Windows 10 不支持无回声的系统声音共享；请在 Windows 11 上使用，或关闭“共享系统声音”`（具体用词由 lead 定，语义必须是「已禁用/未开启」而非「已开启」）。
   - 不启动 helper、不采集、不发送 `sound` 轨、状态位为 false；观众端不显示错误的声音开启状态。
   - 不得在 Win10 上用 `AUDIO` 默认设备回环「凑合」——它包含 SoundCore 播放的队友语音，会造成回声；若未来产品坚持支持，只能作为**显式勾选并警告「可能包含本机队友语音/回声」**的高级选项，或引入虚拟声卡路由（需驱动，超出本次约束），且不属于本次交付。
3. **未来可选（未实现）**：若要 Win10 也支持无回声，可评估「把 SoundCore 播放改到独立虚拟端点，再采另一端点」的方案（需虚拟声卡/驱动或额外路由），成本与合规风险高；建议产品文案直接说明系统声音共享为 Windows 11 功能。
4. **检测建议**：Go 启动时调用 `LoopbackCapture.exe --check-support`（或等价注册表 Build 检查）缓存结果；启动时向 C# 发 `capabilities` 事件（`systemSound: true/false`）用于控件置灰；在 `share` 时**再次**校验（防止 helper 缺失/被替换）并兜底拒绝。

---

## 7. 与现有 Go `sound` 轨道、C# 控制通道的集成接口建议

> 以下为给 lead 的落地方案；本任务**没有**修改主应用代码。行号随主代码演进可能变化，以符号名为准。

### 7.1 目标与已就绪部分

发送端仅需补四处：**保存 `l.sound`**、**采集循环（helper 子进程 + 读 20 ms 帧 + Opus 编码）**、**`state` 里的 `sound` 位**、**生命周期/错误处理**；C# 端补**能力/状态与文案**。服务端与接收端无需改动（§2.2）。

### 7.2 分发与打包

- 将 `LoopbackCapture.exe`（48 KB，本次 SHA-256 见 §4.1）与 `SoundCore.exe` 同目录分发：放入 `native-app/native/runtime/`，并由 `native/build_native.py` 纳入允许清单、复制到发布目录、写入 `SHA256SUMS`（lead 的构建脚本范围；目前脚本说明称不改 `audio-spike`，因此需要把构建好的 helper 作为 runtime 输入预置，或让构建脚本从 `audio-spike/bin/` 复制——由 lead 决定，建议固定 SHA-256 校验）。
- 源码归档：`native-app/audio-spike/src/*.cs` 已随仓库；`LoopbackCapture.exe` 无第三方代码，只有本项目代码 + Windows API；无需额外许可证。
- SoundCore 启动后定位：`filepath.Join(homeDir, "LoopbackCapture.exe")`（`homeDir` 已是 `SoundCore.exe` 所在目录，现有 `audioLibrary()` 用同样方式找 `libopus.dll`）。缺失时 `systemAudioSupported()` 返回 false，按「不可用」提示而不是崩溃。

### 7.3 Go 端改动骨架（`client_native_windows.go` + 新文件 `audio_system_windows.go`）

**(1) 保存 `sound` 轨（`newLink` 现有循环内）**

```go
for _, k := range []string{"mic", "screen", "sound"} {
    ...
    if k == "screen" {
        l.video = track
    } else if k == "mic" {
        l.mic = track
    } else if k == "sound" {
        l.sound = track   // 新增
    }
    ...
}
```

`link` 结构体加 `sound *webrtc.TrackLocalStaticSample`。

**(2) 发送 `sound` 状态位（必需！否则服务端 `u.Sound` 恒 false、Web 不显示声音按钮）**

```go
func (n *nativeCall) state() {
    if n.joined {
        n.signal(M{"t": "state", "screen": n.sharing, "mic": n.micEnabled.Load(),
            "deaf": n.muted, "sound": n.sound})   // 新增 sound
    }
    emit(M{"t": "controls", "mic": n.stopMic != nil, "active": n.micEnabled.Load(),
        "deaf": n.muted, "screen": n.sharing, "monitor": n.stopMonitor != nil,
        "watch": n.watching, "sound": n.sound, "soundOn": n.soundOn.Load()}) // 新增可选状态
}
```

`n.sound` 仅在「已请求且实际启用」时为 true；采集失败/系统不支持时置 false，使服务端 `u.Sound = m.Screen && m.Sound` 与 Web 端一致。

**(2b) `nativeCall` 新增字段**：`stopSound context.CancelFunc`（非 nil 表示采集协程在跑）、`soundOn atomic.Bool`（可选，供 `controls` 显示；与 `n.sound` 的区别是它反映 helper 是否实际在运行）。`limitedBuffer` 可用带上限的 `bytes.Buffer`（如 8 KB）。若觉得 `n.sound`/`soundOn` 双状态冗余，可只保留 `n.sound` 并在 `startSound` 失败时置 false，但 `controls` 推荐暴露实际运行态。

**(3) 新文件 `audio_system_windows.go`（`//go:build windows && soundnative`）**

```go
type systemAudio struct {
    cmd    *exec.Cmd
    stdin  io.WriteCloser
    cancel context.CancelFunc
    done   chan struct{}
    err    error
}

// 支持性：helper 存在且 --check-support 退出 0（Build >= 20348）。
func systemAudioSupported() bool {
    exe := filepath.Join(homeDir, "LoopbackCapture.exe")
    if _, err := os.Stat(exe); err != nil { return false }
    return exec.Command(exe, "--check-support").Run() == nil
}

func encodeSound() uintptr { // 与 encodeVoice 同风格，独立编码器实例
    if !audioLibrary() { return 0 }
    var e int32
    enc, _, _ := oCreate.Call(48000, 1, 2049, uintptr(unsafe.Pointer(&e))) // OPUS_APPLICATION_AUDIO
    if enc != 0 {
        oCtl.Call(enc, 4002, 64000) // OPUS_SET_BITRATE：64 kbps，与 Web 发送端上限一致
        oCtl.Call(4010, 5)          // complexity
        oCtl.Call(4012, 0)          // inband FEC off（音乐/系统声音不需要）
        oCtl.Call(4014, 0)          // expected packet loss 0
        oCtl.Call(4016, 0)          // DTX off
    }
    return enc
}

// startSound 启动 helper 并异步读帧；就绪后 n.stopSound != nil。
func (n *nativeCall) startSound(l *link) {
    if l == nil || l.sound == nil || n.stopSound != nil || !n.sound { return }
    exe := filepath.Join(homeDir, "LoopbackCapture.exe")
    cmd := exec.Command(exe, "--exclude", strconv.Itoa(os.Getpid()),
        "--stdout", "--stdin-stop", "--quiet")
    stdin, e := cmd.StdinPipe()
    if e != nil { n.sound = false; note("无法启动系统声音采集"); return }
    stdout, e := cmd.StdoutPipe()
    if e != nil { n.sound = false; note("无法启动系统声音采集"); return }
    var errBuf limitedBuffer // 例如最多 8 KB；仅用于失败提示
    cmd.Stderr = &errBuf
    if e := cmd.Start(); e != nil {
        n.sound = false
        note("无法启动系统声音采集，请确认 LoopbackCapture.exe 已随应用安装")
        return
    }
    ctx, cancel := context.WithCancel(context.Background())
    n.stopSound = cancel
    n.soundOn.Store(true)
    go func() {
        err := n.systemAudioLoop(ctx, l, cmd, stdin, stdout, &errBuf)
        n.post(func() {
            cancel()
            n.stopSound = nil
            n.soundOn.Store(false)
            if ctx.Err() == nil { // 非用户主动停止：采集中断
                n.sound = false
                if err != nil { note("系统声音采集已停止：" + err.Error()) }
                n.state()
            }
        })
        _ = err
    }()
}

// stopSoundNow：幂等；只取消 ctx，读循环发现取消后关闭 stdin（helper 收到 EOF 停止）。
func (n *nativeCall) stopSoundNow() {
    if n.stopSound != nil { n.stopSound() }
    n.soundOn.Store(false)
}

func (n *nativeCall) systemAudioLoop(ctx context.Context, l *link, cmd *exec.Cmd,
    stdin io.WriteCloser, stdout io.ReadCloser, errBuf *limitedBuffer) error {
    defer stdout.Close()
    go func() { <-ctx.Done(); stdin.Close() }() // 停止信号 → 关 stdin
    enc := encodeSound()
    if enc == 0 { stdin.Close(); _ = cmd.Wait(); return errors.New("缺少 libopus.dll") }
    defer oFree.Call(enc)
    var frame [1920]byte // 960 × int16
    var packet [1500]byte
    var readErr error
    for {
        if _, e := io.ReadFull(stdout, frame[:]); e != nil {
            if e != io.EOF && e != io.ErrUnexpectedEOF { readErr = e }
            break
        }
        if ctx.Err() != nil { break }
        pcm := unsafe.Slice((*int16)(unsafe.Pointer(&frame[0])), 960) // x64 小端，s16le
        if data := encodePCM(enc, pcm, packet[:]); len(data) > 0 {
            if e := sample(l.sound, data, 20*time.Millisecond); e != nil { readErr = e; break }
        }
    }
    stdin.Close()
    done := make(chan error, 1)
    go func() { done <- cmd.Wait() }()
    select {
    case <-done:
    case <-time.After(time.Second):
        _ = cmd.Process.Kill()
        <-done
    }
    if readErr == nil && ctx.Err() == nil { readErr = errors.New("采集助手提前退出") }
    return readErr
}
```

要点：

- **编码器 64 kbps `OPUS_APPLICATION_AUDIO`**：与 Web 发送端 `maxBitrate=64000` 一致；最小实现也可先复用 `encodeVoice()`（32 kbps VOIP），但音乐/系统声音音质明显次一档。`encodePCM(enc, pcm, packet[:])` 直接复用现有函数（960 样本 = 20 ms）。
- 帧 → `[]int16` 用 `unsafe.Slice` 零拷贝（本机 x64 小端；与现有 `unsafe` 用法一致），或 `binary.LittleEndian` 逐样本转换（更保守、略慢）。
- 读循环读满 1920 字节才输出；`io.ErrUnexpectedEOF` 视为正常结束（helper 被终止等）。
- 不要把 mic 的 `gain`/`threshold`/`micEnabled`/hold-to-talk 逻辑套到系统声音；`deaf` 只静音本地播放（`mutedSink`），不影响发送系统声音。
- 若需要电平显示：可每 8 帧（160 ms）按 `peak` 发 `{"t":"soundLevel","value":...}`（可选；C# 尚未使用）。

**(4) 生命周期接入点**

| 时机 | 动作 |
| --- | --- |
| `handle` `share` 开始且 `f.Sound=true`，OS 支持 | 先校验 `systemAudioSupported()`；不支持 → `n.sound=false`、`note("Windows 10 …")`、屏幕共享继续；支持 → `n.sound=true`，在 `n.sharing=true` 后 `n.startSound(n.media)`（或等首个观众，见下） |
| `usage` 观众数 ≥1 | 若 `n.sound && n.stopSound == nil && n.media != nil` → `n.startSound(n.media)`（与视频「有人观看才采集」一致；可省资源、避免无人观看仍采集系统声音） |
| `usage` 观众数 <1 | 除 `n.stopVideo()` 外调用 `n.stopSoundNow()`（若采用 viewer-gated） |
| `share` 再次收到（停止共享） | `n.shareOff()` 内 `n.stopSoundNow()`（见下） |
| `shareOff()` | 增加 `n.stopSoundNow()`；设 `n.sharing=false`、`viewerCount=0` |
| `detach()` / `bye()` / `leave` | 已调用 `shareOff()` → 已停声；`detach` 里 `n.sound=false` 保持不变；`stopSoundNow` 幂等 |
| `move` 换频道 | 现有流程 `detach()`→`begin()`；`detach`/`shareOff` 会停声并 `n.sound=false`；与现有「移动后屏幕共享不恢复」一致（若要恢复共享需一并重建 sound） |
| 采集中断（helper 退出/音频服务重启/设备失效） | `systemAudioLoop` 返回；`n.sound=false`；`note` 一次；`state()` 更新；不自动重启（避免静默循环）；可选：用户再次开始共享时重试 |
| Win10 / 不支持 | 不启动 helper；`n.sound=false`；明确提示；`sound` 状态位为 false |
| `n.sound=false` 但共享仍在 | 观众端不显示/不播放声音；屏幕共享不受影响 |

建议默认 **viewer-gated（有人观看才采集）**：与现有视频采集/`usage` 逻辑一致，且系统声音采集有隐私影响；代价是第一个观众加入到声音开始约 0.1 s 启动延迟（helper 激活 ~10 ms + 首帧 ~100 ms，可接受）。若 lead 希望「开始共享即采集」，把 `startSound` 放在 `share` 开始处并在 `shareOff`/`detach` 停即可，其余相同。

**(5) `share` 分支参考改法**

```go
case "share":
    if n.media == nil { return }
    if n.sharing {
        n.shareOff() // 内部停声、停视频、n.sharing=false
    } else {
        n.quality = f.Quality
        n.capture = f.Source
        if n.capture == "" { n.capture = "screen" }
        wantSound := f.Sound
        if wantSound && !systemAudioSupported() {
            wantSound = false
            note("Windows 10 不支持无回声的系统声音共享；请在 Windows 11 上使用，或关闭“共享系统声音”")
        }
        n.sound = wantSound
        n.sharing = true
        if n.sound { n.startSound(n.media) } // 若采用 viewer-gated，则改为在 usage 中启动
    }
    n.state()
```

### 7.4 C# 控制通道与 UI 建议（lead 范围）

1. **共享对话框**（`SoundIsle.cs` 约 139–141 行）：文案改为「共享系统声音（Windows 11，自动排除本机语音）」（或等价表述）；说明文字改为「Windows 10 暂不支持无回声的系统声音共享；需 Windows 11。分享屏幕时生效。」。
2. **能力探测**：Go 启动时 `emit(M{"t":"capabilities","systemSound": systemAudioSupported()})`；C# 在 `Event` 里处理并保存 `soundCapable`，Win10/不支持时 `sound.Enabled=false`（可保留说明），并避免把 `sound=true` 发给 Go。Go 端仍必须兜底校验（防绕过/helper 缺失）。
3. **状态反馈**：`controls` 事件增加 `sound`/`soundOn`；C# `Event` 的 `case "controls"` 读取；可在 `RefreshShareStats()` 中显示「系统声音」/「系统声音不可用」或在共享对话框禁用。现有 `stat` 标签显示采集/编码 fps，可附加 `· 系统声音`（不强制）。
4. **错误提示**：`note` 已能展示；确保 Win10 提示在用户点「开始共享」时出现一次（若勾选系统声音）；不要用 silent fallback。
5. **停止共享**：现有停止路径发送 `{"t":"share",..., "sound":false}` 且 `shareOff` 会停声；确保 UI 在 `controls.screen=false` 时清除声音状态显示。

> 最小可行集成 = Go 端保存 `l.sound` + 启动 helper + 读帧编码 + `state.sound` + `shareOff` 停声 + Win10 提示；C# 文案/置灰为体验完善（但 Win10「不能静默」建议至少做到 Go 明确提示 + 不启用）。

### 7.5 事件与状态机（建议）

```
IDLE ──share(sound=true, supported)──► STARTING ──helper Started──► CAPTURING ──stop share/leave/0 viewers──► STOPPING ──EOF+Wait──► IDLE
  │                                      │                            │
  │                                      └─Start 失败/校验失败──► IDLE（n.sound=false, note）
  └─share(sound=true, unsupported)──► IDLE（n.sound=false, note；屏幕共享继续）
CAPTURING ──helper 退出/音频流错误──► IDLE（n.sound=false, note，不自动重启）
```

幂等性：`startSound` 在 `n.stopSound != nil` 时直接返回；`stopSoundNow` 多次调用安全（cancel 幂等、stdin.Close 幂等）。快速开始/停止：`cancel` 后读循环立刻关 stdin，helper 在 ≤1 帧退出；旧协程的收尾 `n.post` 只有在 `ctx.Err()==nil`（非主动停止）时才 `n.sound=false`/`note`，避免把新会话状态误清（如需更严谨，可给每次启动分配 generation id 并在收尾比较）。**停止必须在 `n.media.close()` 之前**：现有 `detach()` 先 `shareOff()`（将含 `stopSoundNow`）再 `media.close()`；`share` 停止路径同样先 `shareOff()`。`sample(l.sound, …)` 在关闭后写会返回错误→读循环退出，不会崩溃。

### 7.6 资源释放与崩溃安全

| 资源 | 处理 |
| --- | --- |
| helper 进程 | 正常停止：关 stdin → helper 退出（≤1 帧）→ `Wait`；超时 1 s → `Kill` 兜底；`--stdout` 读端关闭也会令 helper 写失败退出 |
| SoundCore 崩溃 | helper 为子进程，继承现有 Job Object（`KILL_ON_JOB_CLOSE`）→ 内核自动结束；即使没有 Job，stdin 管道关闭也会让 helper 退出（`--stdin-stop` 读线程读到 EOF） |
| Go 协程/管道 | `stdout.Close()`、`stdin.Close()`、`cmd.Wait()` 全部在循环收尾执行；`n.stopSound = nil` 在 `post` 收尾时清；不重复启动 |
| Opus 编码器 | `defer oFree.Call(enc)`（独立于 mic 编码器）；`encodePCM` 使用栈/局部缓冲；每 20 ms 一包，无堆积 |
| 音频流 | helper 退出时 `Stop()`/释放 COM/关闭事件；进程退出兜底 |
| 日志/内存 | helper `--quiet`，stderr 仅错误时少量；Go 侧 stderr 用有限缓冲（如 8 KB），防止异常输出撑内存 |

### 7.7 编解码与带宽

- 帧 = 960 样本（20 ms）单声道 s16le → 每帧 1 个 Opus 包，`media.Sample{Duration: 20*time.Millisecond}`，与现有 mic 完全一致；`l.sound` 是 `TrackLocalStaticSample`，由 Pion 生成 RTP 时间戳/序列号。
- 建议 `opus_encoder_create(48000, 1, OPUS_APPLICATION_AUDIO(2049), &err)`，`bitrate=64000`（Web 发送端 `sound` 上限 64 kbps）；复杂度 5；VBR 默认开；FEC/DTX 关。最小改动可复用 `encodeVoice()`（VOIP、32 kbps、FEC/丢包率设置）——可工作，但音乐/视频声音保真度较低。
- 立体声：helper 目前下混为单声道（Opus 单声道 48 kHz）。当前 mic 也是单声道，观众端统一按单声道 Opus 解码；音乐失去立体声分离。若未来需要立体声：helper 可直接输出双声道 1920×2 字节帧（保持 20 ms/帧但 2ch），Go 用 `opus_encoder_create(48000, 2, …)`，并将 `sound` 转播器的 `Channels` 设为 2（现有 `newLink` 中 mic/sound 都写 `Channels: 2` 但实际发单声道；需确认浏览器 SDP 协商行为与现有 mic 一致）。**v1 建议保持单声道**，与现有轨道一致、风险最低。
- 带宽：Opus 64 kbps ≈ 8 KB/s；服务端 `sfu_stats.go` 已按 slot 统计 `uploaded/forwarded`；`sound` 在 `slotOrder` 已有顺序（0/1/2），无需改。
- 接收端：Web 已为 `sound` 建 `<audio>` 并按 `p.share.soundMuted`/`deaf` 静音（`app.js:349-355`）；原生 `audioIn` 仅播 `id == l.watchID` 的 sound，混音时应用 `peerVolume`。这些现有行为在集成后自然生效，但**需在真实通话中验证**（音画同步、回声、音量）。

### 7.8 服务端 / 接收端核对

- **服务器无需改**：`sfu.go:214` 按转播器顺序把 `sound` 归为第 3 槽；`sync()` 对 `slot != "mic"` 只在观看者 `watch == p.ID && p.Screen` 时转发（即观众共享画面时收到系统声音，单独听声音不成立）；`main.go:264` `u.Sound = m.Screen && m.Sound` 由客户端 `state` 驱动。
- **必须改原生 `state` 的 `sound` 字段**（见 §7.3(2)），否则 Web 端 `p.sound` 恒 false，不显示声音开关/「开启共享声音」按钮，虽然声音轨可能仍被接收（取决于轨道到达与静音状态），状态不一致。
- **原生观众**：`audioIn` 已在 `kind=="sound"` 时仅播放所观看队友；`onTrack` 对 `mic`/`sound` 都走 `audioIn`；无需改。
- **Web 发送端**（已在）：`getDisplayMedia({audio:true})` 的音频轨作为 `sound` 转播器；说明浏览器端已具备无回声能力（Chrome 的系统音频采集 + 用户可关闭），原生端接入后行为对齐。
- 兼容性：`sound` 转播器沿用现有 `Opus, ClockRate 48000, Channels 2` 能力声明；Opus 单声道负载在现有 mic 轨道已验证可被浏览器/原生解码，sound 同理。若担心，可把 `Channels` 改 1（但 mic 同结构，建议保持一致，避免只改 sound 引起 SDP 差异；需实测）。

### 7.9 失败模式与降级

| 失败 | 行为 | 用户可见 |
| --- | --- | --- |
| OS Build < 20348 / Win10 | 不启动 helper；`n.sound=false`；屏幕共享继续 | 明确提示「Windows 10 不支持无回声系统声音…」；控件置灰（若实现 capabilities） |
| helper 缺失/损坏/被杀软拦截 | `systemAudioSupported` 或 `cmd.Start` 失败；`n.sound=false`；屏幕共享继续 | `note("无法启动系统声音采集，请确认 LoopbackCapture.exe …")` |
| 目标 PID 失效（SoundCore 自身 PID 不会） | helper 退出码 4；不激活、不采集（fail-closed） | `note("系统声音采集已停止：…")`（正常集成不应发生） |
| 音频服务停止/设备失效 | helper `GetBuffer`/事件错误 → 退出码 5 或激活失败 3；Go 读循环 EOF → 收尾 | `note` 一次，sound 关闭；不自动重启；屏幕共享继续 |
| 观众清零 | 停视频 + `stopSoundNow`（viewer-gated） | 状态「无人观看，采集已暂停」保持 |
| 停止共享/离开/切频道 | `shareOff`/`detach` → 停声；`n.sound=false` | 正常 |
| 快速开关/重复 share | 幂等 start/stop；旧会话收尾不清新状态（可选 generation 防护） | 无异常 |
| 多开 SoundCore | 每个实例传自身 PID；互不干扰（各自排除自己的树） | — |
| 观众 `deaf` | 仅影响本地播放；发布端仍发送 | 观众自行静音，符合现有 Web 行为 |

### 7.10 集成验收清单（建议 lead 按此验证）

- [ ] 构建打包：`LoopbackCapture.exe` 进入 runtime 与发布包、SHA256SUMS/报告；`SoundCore.exe` 运行时能定位它；缺失时 App 不崩、提示明确。
- [ ] 双账号通话（Native 发布 + Web/另一 Native 观看）：共享屏幕并勾选系统声音 → 观众**听到系统声音**（播放音乐/视频验证），且**听不到发布者本机由 SoundCore 播放的队友语音**（关键回声验收：让另一队友持续说话，检查观众端无重复/回授）；`p.sound` 为 true、Web 声音开关可见且可静音；原生观众 `watch` 后能听到且只听到所观看者的系统声音。
- [ ] 状态/UI：`controls.sound/soundOn`、`controls.screen`、`usage`、共享统计正常；停止共享/离开/换频道后 helper 进程确实退出（任务管理器/`Get-Process LoopbackCapture` 确认无残留），观众端声音停止。
- [ ] 边界：无人观看 → 不采集（若 viewer-gated）；观众加入 → 自动开始；观众离开 → 停止；快速开关共享 5 次无残留/崩溃；SoundCore 结束（正常退出与杀进程）后 helper 自动消失（Job Object）。
- [ ] Win10（虚拟机/旧机）：勾选系统声音 → 明确提示且不启动 helper/不发送声音；不出现回声；屏幕共享正常。
- [ ] 长稳：30 分钟以上共享/切换曲目/设备切换；CPU、内存、helper 句柄稳定；音频无爆音/断流（未在本次原型覆盖）。
- [ ] 回归：mic、耳返、屏幕共享、观看、编码器回退等现有功能不受影响（`go test -tags soundnative ./...` 由 lead 侧执行，本任务未改主代码故未运行）。

---

## 8. 限制、未验证项与后续工作

### 8.1 本机已实测

- Win11 Build 26300：进程回环激活、48 kHz PCM16（含 2 s 冒烟、多轮 4–6.4 s 场景）；include/exclude 进程树；按 PID 与按名称（唯一匹配）；WASAPI 与 winmm waveOut 两种播放路径；20 ms 帧输出（WAV/raw/stdout/Go 消费）；帧节奏、激活/初始化耗时、CPU、onset 与尾部；连续静音帧；失效 PID fail-closed、参数/端点/幅度/频率错误、模拟 Win10 分支；Go `FrameBridge` 150 帧 + stdin-stop 优雅退出；未修改主应用。

### 8.2 未验证 / 无法验证（诚实清单）

1. **真实 SoundCore.exe 在真实通话中播放队友语音时被排除**——未测（用同名独立进程 + 同播放 API 替代）；真实场景还涉及 SoundCore 的 waveOut 设备选择、耳返、混音线程等；集成后必须双账号复验。
2. **真实 Windows 10**——未测；仅模拟 Build 分支。官方文档最低 Build 20348；社区对 Win10 2004+ 行为有不同说法，未证实；策略按文档保守处理。
3. **非管理员/权限拒绝**（当前以管理员运行）——未测；HRESULT 0x80070005 映射与退出码已实现。
4. **无输出设备 / 音频服务停止 / 设备拔出或切换 / 蓝牙端点变化**——未测；进程回环虚拟设备与端点解耦，具体行为未验证。
5. **长稳与高负载**：最长单次 6.4 s；未做 30 分钟以上、休眠唤醒、频繁切换输出、多人同时共享声音的负载测试；未观察内存/句柄泄漏（仅短测）。
6. **A/V 同步与端到端延迟**：未测 Opus→RTP→浏览器 jitter buffer；屏幕共享（FFmpeg/D3D）与系统声音路径不同，音画同步需实测；onset 54–80 ms 仅为「播放→20 ms 帧可读」。
7. **音质**：单声道下混、64 kbps 配置建议未在真实音乐上主观评测；`OPUS_APPLICATION_AUDIO` 参数为建议值，未跑编码质量对比；现有 `encodeVoice` 直接复用也可行但音质较低。
8. **立体声/多声道**：未实现；设备混音 >2 声道时只取 L/R 下混（WASAPI 转 2ch 由 AUTOCONVERTPCM 完成，未测多声道源）。
9. **真实 SoundIsle.exe 界面联动**：本任务未修改/未运行 C# UI 集成；Win10 置灰、状态显示、`capabilities` 均为建议，待 lead 实现与 UI 验证。
10. **代码签名/杀软误报**：新 helper 为未签名 .NET exe（与 SoundIsle.exe 同类），未做 SmartScreen/杀软兼容性测试；发布前建议按现有发布流程签名或至少做一次干净机扫描。
11. **多实例与并发**：未测多个 SoundCore 同时共享系统声音；按 PID 排除逻辑上互不干扰，未实测。
12. **静音端点行为**：测试端点未静音（HDMI，59% 音量）；「端点静音时进程回环是否仍捕获」未测。
13. **权限/隐私**：捕获的是除 SoundCore 外全部系统声音（通知、其他通话、音乐），需产品侧告知用户；仅建议在观看共享时采集。
14. **DSH 受限 shell 的本机异常**：工作区 exe 进程视图受限（§3.3）是任务环境特性；从正常桌面/安装目录运行不受影响，但若 lead 在 DSH shell 中做端到端测试需注意。

### 8.3 后续工作（优先级）

**P0（集成必需）**
- Go：保存 `l.sound`、helper 启动/读帧/Opus 编码、`state.sound`、`shareOff`/viewer-gated 生命周期、错误提示（§7.3）。
- 打包：`LoopbackCapture.exe` 进 runtime + `build_native.py` 允许清单/SHA256SUMS/发布包；helper 缺失降级。
- Win10：至少 Go 端明确拒绝 + 不采集 + 提示；C# 文案/置灰。

**P1（上线前验证）**
- 真实双账号通话验收（声音可听、无回声、状态/开关/停止/原生观众）；Win10 真机；30 分钟长稳；快速开关/异常退出/helper 残留；A/V 同步观察。
- 音质：64 kbps `OPUS_APPLICATION_AUDIO` 主观对比；若音乐场景重要，评估立体声（helper 输出 2ch、Opus 2ch、转播器 Channels）。

**P2（可选优化）**
- Go 直接 WASAPI（去掉 helper）——仅在有性能/分发诉求时；或 helper 事件驱动/轮询优化（当前已 ~1% CPU）。
- 采集中断重试/指数退避、设备/端点变化监听、电平/VAD（静音帧优化）、按应用选择（include 多进程）、Win10 显式警告模式、音画同步延迟补偿。

---

## 9. 复现与证据索引

| 内容 | 路径 |
| --- | --- |
| 原型源码（C# / Go） | `native-app/audio-spike/src/`、`native-app/audio-spike/bridge/` |
| 构建脚本 | `native-app/audio-spike/build.ps1`（产物在 `bin/`） |
| 端到端脚本 | `native-app/audio-spike/tools/run_spike.py` |
| 分析与判定 | `native-app/audio-spike/tools/analyze.py`、`out/summary.json` |
| 最终运行结果 | `out/summary.json`（2026-12-30 05:14:01；8/8 + 12/12 + bridge pass） |
| 可听 WAV | `out/demo_include_440.wav`（440 Hz、−31.2 dBFS、2.5 s，include 模式干净音） |
| 双音/排除原始 WAV | `out/pair_*.wav`（含实时系统音频；分析见对应 `*_analysis.json`） |
| Go 消费端验证 | `out/bridge_include.wav`、`out/bridge_helper_stats.json`、`out/summary.json.bridge` |
| 本文件 | `native-app/docs/system-audio-spike.md` |

**快速核验命令**：

```powershell
# 汇总关键判定（不重新播放）
python -c "import json; s=json.load(open(r'native-app/audio-spike/out/summary.json',encoding='utf-8')); print([(x['name'],x['pass']) for x in s['scenarios']]); print('bridge', s['bridge']['pass'], 'errors', sum(e['pass'] for e in s['errors']), '/', len(s['errors']))"
# 重新完整跑（约 75 秒；低音量、非默认端点、短时测试音）
python native-app\audio-spike\tools\run_spike.py
```

**可复现性说明**：测试音频点由基线动态选择（本次 A=6100/B=3500 Hz；不同轮次可能选到其他安静频点，属正常）；测试音幅值/阈值/时序固定（amp 1000、阈值 450、3.2 s、1.6 s 预延迟、capture 6.4 s；demo 440 Hz amp 900/2.5 s）。测试依赖用户机器当前是否有其他音频播放：有背景声时 exclude 场景整体 RMS/峰值会更高，但目标频点 `max/run` 判定稳定；include 场景不含背景声。

---

### 附：关键数据来源与外部参考

- 本机证据：`native-app/audio-spike/out/summary.json`、`probe.json`、`baseline_analysis.json`、各 `*_stats.json` / `*_analysis.json` / `*_frames.jsonl`（本次均由 `tools/run_spike.py` 生成）。
- 官方参考（外部，仅用于确认 API 语义）：
  - Microsoft Learn `AUDIOCLIENT_ACTIVATION_TYPE`（最低 Windows 10 Build 20348）与 `ActivateAudioInterfaceAsync`；
  - Microsoft `Windows-classic-samples/Samples/ApplicationLoopback`（`LoopbackCapture.cpp`：PROPVARIANT/VT_BLOB、`VAD\Process_Loopback`、`AUDCLNT_STREAMFLAGS_LOOPBACK | EVENTCALLBACK | AUTOCONVERTPCM`、排空包循环）；
  - 社区实践（native-audio-node issue #1）：完成回调需 `IAgileObject` + MTA（否则 `0x8000000E`）；进程回环 `GetMixFormat` 返回 `E_NOTIMPL`，需硬编码格式 + AUTOCONVERTPCM。
