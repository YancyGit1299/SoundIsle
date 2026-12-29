# 系统共享声音原型（Win11 进程回环）

本目录是「系统共享声音」任务的可运行原型，验证在 Windows 11 上用 **进程回环（process loopback）** 捕获系统正在播放的声音、并**排除 SoundCore.exe 自身播放的队友语音**，从而关闭共享声音的回声来源。

- 结论、实测数据、Win10 策略与集成方案：**[../docs/system-audio-spike.md](../docs/system-audio-spike.md)**
- 本目录不修改主应用（`app/`、`native/`）或线上内容；只新增 `native-app/audio-spike/**` 与上述文档。

## 结论（一句话）

C# COM interop helper（`LoopbackCapture.exe`，48 KB，.NET Framework 4.x，无驱动/无第三方依赖）通过
`ActivateAudioInterfaceAsync` + `VAD\Process_Loopback` + `AUDIOCLIENT_ACTIVATION_TYPE_PROCESS_LOOPBACK`
以 `--exclude <SoundCore PID>` 捕获系统音频，按 **48 kHz / 16-bit / 单声道 / 20 ms（960 样本，1920 字节）**
帧写到 stdout，Go 核心可直接 `io.ReadFull` 读取并送入现有 Opus `sound` 轨道。
在本机（Windows 11 Pro 26H2，Build 26300）实测：排除指定进程有效、20 ms 帧稳定、采集 CPU 多数约 0.3–2% 单核（多轮最高约 3.2%）、
tone 开始到首帧可读约 54–72 ms。**未用真实 SoundCore.exe 通话验证**（用同名的独立测试进程 + WASAPI/winmm 两种播放路径验证，见文档）。

## 目录

| 路径 | 说明 |
| --- | --- |
| `src/AudioInterop.cs` | 共享 COM/P/Invoke 互操作（IAudioClient、进程回环激活、端点枚举、IAgileObject 等） |
| `src/LoopbackCapture.cs` | 采集 helper：include/exclude 进程树、20 ms 帧、WAV/raw/stdout、帧日志、统计 JSON、错误码 |
| `src/TonePlayer.cs` | 低音量测试音：WASAPI 指定非默认端点（默认）或 winmm waveOut（模拟 SoundCore 播放路径）；幅度上限 4000 |
| `bridge/main.go` | Go 消费端原型：启动 helper、读 1920 字节帧、写 WAV、关 stdin 优雅停止（验证 PCM→Go 通路） |
| `tools/analyze.py` | 纯标准库 WAV 分析：电平、频谱、逐 20 ms 帧目标频点幅度、最长连续 run、onset 延迟 |
| `tools/run_spike.py` | 一键端到端矩阵（8 个采集场景 + 12 个错误场景 + Go bridge 测试） |
| `bin/` | 构建产物：`LoopbackCapture.exe`、`TonePlayer.exe`、`FrameBridge.exe`（截图/语音验证用） |
| `out/` | 最近一次完整运行的证据：`summary.json`、每个场景的 WAV / stats / frames.jsonl / analysis.json、`probe.json`、`baseline.*` |

## 构建

需要 .NET Framework 4.x 的 `csc.exe`（Windows 自带）；`FrameBridge` 可选，需要 Go（本机为 1.27.5，未加入 PATH 时用 `-GoExe` 指定）。

```powershell
# 在仓库根目录执行；仅 C# 两个工具
powershell -NoProfile -ExecutionPolicy Bypass -File native-app\audio-spike\build.ps1

# 连同 Go FrameBridge 一起构建（go.exe 不在 PATH 时）
powershell -NoProfile -ExecutionPolicy Bypass -File native-app\audio-spike\build.ps1 -GoExe C:\path\to\go.exe
```

产物：`bin/LoopbackCapture.exe`、`bin/TonePlayer.exe`、`bin/FrameBridge.exe`。
`LoopbackCapture.exe` 是独立可分发文件：主应用集成时放到 `SoundCore.exe` 同目录（`native/runtime/` + 发布包）即可。

## 一键验证

```powershell
# 在仓库根目录执行（约 75 秒；会播放低音量、非默认端点上的短测试音）
python native-app\audio-spike\tools\run_spike.py
```

脚本会：

1. 把 `bin/*.exe` **复制到 `%TEMP%\soundisle-audio-spike`** 后运行（只读源文件，不写 `bin/`）。
   原因：在受限命令环境（如本任务的 agent shell）里，位于工作区内的 exe 只能看到约 61 个进程，
   无法校验目标 PID；复制到 `%TEMP%` 后可获得正常进程视图。正常桌面启动不受此影响。
2. 用 `--probe` 记录 OS 与端点；确认测试音端点是非默认的 HDMI 端点（默认是 HyperX 耳机）。
3. 先采集 2 s 基线（无测试音），在 19 个候选高频点中挑选两个最安静的频点（本次为 6100 Hz 与 3500 Hz），
   避免正在播放的系统声音（用户通话/音乐）掩盖测试音。
4. 依次运行 8 个场景，每个场景用 1000 幅度（峰值 −30.31 dBFS）的 3.2 s 正弦，capture 6.4 s：
   - include 单音 440 Hz（可听 WAV、延迟/CPU 基准）；
   - exclude SoundCore 替身 PID / 按名称 `SoundCore.exe` / 按 `waveout`（winmm）播放的 SoundCore 替身；
   - include waveOut SoundCore 替身（正向对照）；
   - exclude 无关进程（两音都应被捕获）；
   - include SoundCore 替身（仅其音）；
   - include 另一测试音（仅另一音）。
   「SoundCore 替身」= 把 `TonePlayer.exe` 复制并命名为 `SoundCore.exe` 的**独立测试进程**，不是真实核心；
   `--api waveout --waveout-device 1` 与真实 SoundCore 播放队友语音的 winmm waveOut 路径一致。
5. 运行 Go `FrameBridge`：include 一个测试音 → 读 150 帧（3000 ms）→ 关闭 stdin → 验证 helper `stdin-eof` 退出与 WAV。
6. 运行 12 个错误/边界检查；结果写入 `out/summary.json`，退出码 0 表示全部通过。

## 手动运行（便于复现/集成调试）

```powershell
# 1) 查看 OS 与端点（不发声、不采集）
.\native-app\audio-spike\bin\LoopbackCapture.exe --probe

# 2) 检查进程回环是否受支持（0=支持，2=不支持/旧系统）
.\native-app\audio-spike\bin\LoopbackCapture.exe --check-support

# 3) 采集“除 SoundCore 自己以外的系统声音”，20 ms 单声道帧写到 stdout（给 Go 用）
.\native-app\audio-spike\bin\LoopbackCapture.exe --exclude <SoundCore PID> --stdout --stdin-stop --quiet
#    或先落 WAV + 统计（排除 PID 4 仅作示例，实际用 SoundCore PID）
.\native-app\audio-spike\bin\LoopbackCapture.exe --exclude <PID> --seconds 6 --out out\sys.wav --stats out\sys.json --frame-log out\sys.jsonl

# 4) 播放低音量测试音（先 --probe 确认非默认端点；本机 waveOut 0=HyperX 默认耳机，1=AMD HDMI）
.\native-app\audio-spike\bin\TonePlayer.exe --freq 440 --amp 900 --seconds 2.5 --endpoint nondefault --out out\tone.json
.\native-app\audio-spike\bin\TonePlayer.exe --api waveout --waveout-device 1 --freq 6100 --amp 1000 --seconds 3 --out out\tone.json

# 5) Go 消费端原型（--helper 指向 temp 副本或 SoundCore 同目录的 helper）
.\native-app\audio-spike\bin\FrameBridge.exe --helper <LoopbackCapture.exe> --include-pid <TonePlayer PID> ^
    --wav out\bridge.wav --max-frames 150 --stats out\bridge_helper.json

# 6) 分析任意 WAV（支持多个目标频点与最长连续 run；--tone-json/--frame-log 可算 onset）
python native-app\audio-spike\tools\analyze.py --wav out\demo_include_440.wav --freq 440 --threshold 300
```

> 把本目录 `bin/` 里的 exe 直接放在工作区外（例如 `%TEMP%` 或安装目录）运行最稳妥；DSH 受限 shell 下工作区内 exe 的进程视图异常见文档「限制与注意事项」。

## LoopbackCapture 接口速查

```
LoopbackCapture --include <pid|name> | --exclude <pid|name> [选项]
  --seconds <n>        采集时长（0 表示直到 Ctrl+C / --stdin-stop）
  --out <file.wav>     48 kHz 单声道 s16le WAV（只含完整的 20 ms 帧）
  --raw <file.pcm>     48 kHz 单声道 s16le 原始 PCM
  --stdout             48 kHz 单声道 s16le 20 ms 帧（1920 字节/帧）写 stdout；诊断只走 stderr
  --frame-ms <n>       帧长，默认 20（48000*n/1000 个样本；集成保持 20）
  --stats <file.json>  结束时写统计（激活/初始化耗时、帧数、节奏、CPU、电平、stop_reason 等）
  --frame-log <file>   每帧一行 JSON（序号、相对时间、epoch_ms、间隔、peak、rms）用于延迟分析
  --stdin-stop         stdin 到 EOF 时停止（给 Go 集成用）
  --quiet              不输出 stderr 诊断
  --simulate-build <n> 仅测试用：模拟 OS Build（验证 Win10 分支，不做真实激活）
  --probe              输出 OS/端点 JSON（不采集）
  --check-support      0=支持进程回环，2=不支持
```

退出码：`0` 正常；`2` 参数错误/系统不支持；`3` 激活或 Initialize/Start 失败；`4` 目标进程不存在/名称不唯一；
`5` 采集中运行错误；`6` 输出文件 I/O 错误；`9` 未预期异常。
stdout 在 `--stdout` 模式下只有 PCM 二进制；所有诊断/错误在 stderr（UTF-8）。

## 安全与边界

- 测试音幅度默认 900–1000（约 −31 dBFS 峰值），`--amp` 硬上限 4000（约 −18.3 dBFS）；单次 ≤ 3.2 s。
- 测试音**只播放到非默认端点**（本机为 AMD HDMI「2 - G4Q E」，默认端点是 HyperX 耳机，Chrome 的系统音频共享采集的是默认端点），
  不会把测试音送入用户当前 Chrome/音岛通话。`TonePlayer --api waveout` 拒绝默认端点。
- 不安装驱动、不改系统安全设置、不查询线上 `/stats`、不改主应用或线上内容；测试期间主机上没有运行真实 SoundCore.exe。
- 采集 helper 只写显式指定的输出文件；不做网络访问；`--exclude` 采用进程树排除，需由 SoundCore 传入自己的 PID。

## 已知限制（详见文档）

- 仅本机 Win11 实测；未在真实 Win10、非管理员/被拒绝权限、无输出设备、音频服务重启、长时间运行等条件下验证。
- 「排除 SoundCore.exe」用同进程名+同播放 API（winmm waveOut）的独立测试进程验证，**不是真实 SoundCore 通话**；集成后需双账号复验。
- 输出为 48 kHz 单声道 16-bit；立体声/更高音质需改协议与 Opus 声道数（当前与现有 mic/sound 轨道单声道编码一致）。
- 系统声音只在「有人观看共享」时才有意义；服务器只向观看该共享画面的观众转发 `sound` 轨道（现状如此）。
- 进程回环的 Windows 版本门槛按官方文档取 Build 20348；消费版 Win10 不支持无回声方案，策略为明确禁用而非回退默认设备回环。
