# 原生应用端 MVP 验证记录（0.2.0-rc.3 基线，后续修复至 rc.6）

日期：2026-12-30（北京时间）。本文记录当前交付候选包实际验证过的内容、证据位置和未验证边界，不把单项测试外推为真实游戏或真实通话验收。

> **后续修复：** 本文主体记录 0.2.0-rc.3 初始 MVP 的验证。之后在 rc.4 修复了原生端远端语音播放（抖动/乱序/丢包补偿、帧对齐、waveOut 预缓冲），在 rc.6 修复了原生观看端大关键帧（>96 个 RTP 包）被截断造成的发黑/花屏，并加入默认关闭的本机观看诊断。当前候选包为 `0.2.0-rc.6`（87,496,221 字节，SHA-256 `5ef004794dc5626a07b6548f8f2b6a0b8996086595a3e125c647be9b27e94449`），详情见 [native-audio-video-fixes-20261230.md](native-audio-video-fixes-20261230.md)。下文的 rc.3 哈希、构建记录和限制保留作历史基线。

## 环境

- Windows 11 Pro 26H2，Build 26300，x64。
- AMD Radeon RX 7900 XT；NVENC、Intel QSV 无对应硬件。
- 本机三角洲和魔兽世界安装不完整，无法执行真实游戏 10 分钟 / 5 观众验收。
- 没有 Windows 10、NVIDIA、Intel 测试机。
- Go 1.27.5、.NET Framework 4.x `csc.exe`、随包 FFmpeg 9.1、libopus 1.6.1.4。

## rc.3 最终产物（历史基线）

- 便携 ZIP：`native-app/qa/dist/SoundIsle-Windows-x64-portable-0.2.0-rc.3.zip`，87,477,662 字节，SHA-256 `187e2d2e3a8fc7f072756757897d7a9ed0445d3a02709a01011bc5ea04e4a443`。
- 17 个文件：`SoundCore.exe`、`SoundIsle.exe`、`LoopbackCapture.exe`、`ffmpeg.exe`、`ffplay.exe`、`libopus.dll`、许可证/说明、安装/卸载脚本、`VERSION`、`BUILD-INFO.json`、`SHA256SUMS`。
- `SoundCore.exe`：14,008,320 字节，SHA-256 `59cee3e28e940ca386ff20fcd879ed4a2a96a35d96715cb9306a95697ae02e18`。
- `SoundIsle.exe`：62,464 字节，SHA-256 `ca9ca6998e8a22199d57be732a38e9f0db5713571019c021511915fc625a6aba`。
- `LoopbackCapture.exe`：48,128 字节，SHA-256 `ace29ae29f3078de167b15b4c9df9a5ef792dddab468532f82e0a9eec93b9132`。
- 源码树 SHA-256：`1cb74175394ec217e0b194c79a62e60fac2f79effa8eb4750a3d17cdedeb3720`（`native-app` 未纳入 Git 前由构建报告记录）。
- `.NET Framework 4.x csc` 不支持 `/deterministic`，`SoundIsle.exe`/`LoopbackCapture.exe` 每次编译哈希可能变化；`SoundCore.exe` 两次干净构建字节一致。包内以 `source.tree_sha256` 和逐文件哈希标识。
- 构建：`python -X utf8 native/build_native.py --tests`，约 13 秒，离线（`GOPROXY=off`、`GOTOOLCHAIN=local`），Go 单测通过；包审计、ZIP 解压复审计、包内 `--check-support`、`--codec-test` 均通过。没有写入线上服务器或修改服务端。

## 窗口采集

### 真实生产路径 `TestWindowCaptureLive`

用右上角外的非激活 640×360 合成 60fps 窗口、固定标题 `SoundIsle QA Synthetic 60fps`，走 `SoundCore` 生产参数链 `window:<title> → gdigrab → showinfo → encoder`；测试窗口在 9 秒后自动退出，目标未抢前台焦点。

| 编码器 | 结果 | 编码帧 | capture 事件 fps | 说明 |
|---|---|---:|---|---|
| x264 | PASS | 207 | 65 / 60 / 59 | source 为 `window:SoundIsle QA Synthetic 60fps`、codec=h264 |
| AMF | PASS | 203 | 65 / 60 / 60 | 走 `gdigrab → format=bgra,hwupload → vpp_amf` |

直接证据：`qa/capture/results/window-live-20261230-053542/`、`qa/capture/results/window-live-20261230-053551/`；汇总副本在 `qa/evidence/live-window-tests-20261230/`。

### gdigrab 独立基线

4 秒采集，合成窗口自身 60fps/90fps；测试窗口未抢焦点：

| 目标 | 场景 | 合成窗绘制 fps | FFmpeg 输出帧 / 墙钟 fps | progress / showinfo fps | FFmpeg CPU（单核） |
|---|---|---:|---|---|---:|
| 60 | 可见 | 60.05 | 239 / 58.71 | 60.95 / 59.87 | 11.5% |
| 60 | 被遮挡 | 60.11 | 234 / 57.62 | 59.54 / 58.74 | 23.1% |
| 90 | 可见 | 90.11 | 289 / 71.00 | 72.88 / 72.13 | 23.0% |

- 60fps 在可见和遮挡下都接近 60（约 58–60fps）；遮挡时仍能抓到窗口内容，但编码 CPU 上升，吞吐略降。
- **90fps 档不能据此宣称可用**：合成窗自身能画 90fps，但 gdigrab + x264 只到约 71–73fps，瓶颈在编码前；90fps 遮挡场景因外部窗口置顶未完成测量。90fps 仍为实验档，待 WGC 或更优采集路径再验收。
- 本轮短测期间观测到系统前台窗口被其他窗口改变，但合成测试窗口自身没有成为前台；真实游戏与用户操作下的焦点行为仍需实测。
- 直接证据：`qa/capture/results/gdigrab-20261230-053309/`；汇总副本在 `qa/evidence/live-window-tests-20261230/`。

### AMF 码率控制修复

旧 `h264_amf -usage ultralowlatency -rc cbr` 在合成测试中持续超过目标约 12%–14%。最终改用 `-usage lowlatency`（其余 CBR、maxrate/bufsize、GOP、每秒 IDR、Constrained Baseline 保持）：

| 档位 | 目标 | 改前平均 | 改后平均 | 改后偏差 |
|---|---:|---:|---:|---:|
| 720p60 | 2800k | 3159.6k | 2773.0k | -1.0% |
| 1080p60 | 4500k | 5025.9k | 4468.4k | -0.7% |
| 720p90 | 4000k | 4567.4k | 3970.3k | -0.7% |
| 1080p90 | 7000k | 7889.5k | 6921.1k | -1.1% |
| amfcpu 720p60 | 2800k | 3143.2k | 2774.7k | -0.9% |

测试为 lavfi 合成源、本机 RX 7900 XT，**未做真实游戏/窗口长时间码率验收，也未做高动态画质/PSNR 对比**；首秒仍有启动突发，约 3 秒收敛。其他 AMD 显卡/驱动未测。

## 系统共享声音

### 回环原型

独立 helper `LoopbackCapture.exe` 使用 `ActivateAudioInterfaceAsync` + `VAD\Process_Loopback`，支持按进程树排除。矩阵 8/8 场景、12/12 错误检查通过：

- 用名为 `SoundCore.exe` 的独立替身进程（WASAPI 与 winmm `waveOut` 两条播放路径）和另一测试音同时播放：
  - `--exclude` SoundCore 替身（PID / 名称 / waveOut）时，SoundCore 音的 6100 Hz 最大幅度仅 110–262、连续超阈 0 帧；同一 WAV 中另一测试音的 3500 Hz 为 1080–1192、连续 157–158 帧。
  - include 正向对照中，SoundCore 音的 6100 Hz 为 1001、连续 158 帧。
- 输出 48 kHz 单声道 s16le、20ms（960 样本 / 1920 字节）；帧间隔均值约 20.0ms，p95 20.7–21.2ms；tone 开始到首帧约 54–80ms；采集 CPU 约 0.3%–3.2% 单核。
- 安全：内核不校验 target PID，helper 已 fail-closed（不存在的 PID 退出码 4）；SoundCore 必须传 `os.Getpid()`，不要按名称查找。Win10 模拟 Build 19045 拒绝并无回声回退；真 Win10 未测。
- **未用真实 SoundCore.exe 在真实双人通话中验收回声排除**；替身进程验证的是机制与播放 API 路径。真实通话仍是必须的验收项。
- 证据：`qa/evidence/system-audio/summary.json`（原型完整输出在 `audio-spike/out/`，含音频文件，未提交）、`audio-spike/README.md`、`docs/system-audio-spike.md`。

### 主流程集成与本地 SFU 冒烟

- `LoopbackCapture.exe --exclude <SoundCore PID> --stdout --stdin-stop --quiet` 在“共享中 + 勾选系统声音 + 有观众”时启动；无人观看、停止共享、离开房间或进程退出时停止。
- Go 读取固定 20ms 帧，使用独立 64kbps Opus 编码器（`OPUS_APPLICATION_AUDIO`）写入已有 `sound` 轨道；不改变服务端 SFU 协议，不增加转码。
- `state.sound` 和本地 `controls.sound` 对外反映实际采集状态；`LoopbackCapture.exe --check-support` 为 0 时 C# 才启用共享声音勾选框，Win10 或不支持时置灰并提示，画面继续。
- 本地 SFU 冒烟（两路 headless `SoundCore --simulate`、临时本地服务器、不连接生产、不播 audible tone）通过：
  1. 两客户端加入并连接；
  2. A 以 `screen` + `sound=true` 开始共享；
  3. B 观看 A 后 A 的 `LoopbackCapture` 启动，`controls.sound=true`；
  4. B 收到并解码 `sound` 轨道音频帧（`gotAudio frames=30`）；
  5. 期间 A 的系统声音状态保持 active。
- 复现：`python -X utf8 native-app/qa/audio_sfu_smoke.py --server <本地服务器二进制>`；证据 `qa/evidence/audio-sfu-smoke/result.json`。该测试用静音 20ms 帧验证了“helper → Go → Opus → sound 轨道 → SFU → 观众”链路，**不证明真实系统声音内容、真实双人通话回声排除或音画同步**。

## 界面与构建

- WinForms 界面增加 720p90 档位、显式编码器回退提示、采集/编码/发送 fps、来源（整屏/窗口）、回退标记和系统声音状态；本机构建通过，`SoundIsle.exe` 启动时能接收 `capabilities{systemSound}`。
- **未对 C# 界面完成自动点击级端到端验收**（加入房间、共享对话框、系统声音勾选和真实画面显示）；本轮端到端仅覆盖 headless Go 客户端 + 本地 SFU，界面靠编译和代码路径审查。
- 便携包、按用户安装/卸载脚本和包审计已通过沙箱验证；不写 HKLM、真实 HKCU 卸载项/设置应用未实测、无代码签名。

## 未验证 / 后续优先级

1. **真实游戏与真实显示器**：三角洲行动、魔兽世界各至少一次真实窗口共享、60fps、10 分钟、5 观众；本机游戏安装不完整，未做。
2. **原生端自动采集策略**：目前窗口/整屏为手动选档和固定目标 fps；尚未把网页端的“40fps 底线、低采集降分辨率、稳定后恢复、收集切换冷却”迁移到原生采集。原生 1080p 遇CPU/编码不足时不会自动降到 720p，需先手选档位。这是下一优先项。
3. **90fps**：本机 gdigrab 仅约 71–73fps，90fps 档仍为实验；需 WGC 或更强采集路径后再验收。
4. **真实双人通话系统声音**：需验证真实 SoundCore 播放队友语音被排除、真实游戏/系统声音被捕获；当前是替身进程 + 本地静音帧链路。
5. **硬件/系统矩阵**：Win10、NVIDIA NVENC、Intel QSV、非管理员/权限拒绝、音频设备切换、蓝牙、30 分钟长稳、代码签名和真实安装器。
6. **AMF 真实内容码率/画质**：合成源已收敛，真实游戏高动态内容与首秒突发仍需测试。

## 相关证据

- 构建、包、安装/卸载：`qa/evidence/final-rc.3/`、`docs/build-and-package.md`
- 后续音频/视频修复与 rc.6 观察：`docs/native-audio-video-fixes-20261230.md`、`qa/evidence/audio-fix-20261230/`、本机（未提交）`qa/evidence/video-latency-20261230/`
- 窗口采集：`qa/capture/results/window-live-20261230-053542/`、`...-053551/`、`qa/capture/results/gdigrab-20261230-053309/`、`qa/evidence/live-window-tests-20261230/`
- 系统声音：`qa/evidence/system-audio/summary.json`、`docs/system-audio-spike.md`、`qa/evidence/audio-sfu-smoke/result.json`
- AMF 码率对比：`docs/build-and-package.md` 与 capture 任务报告（实验原始数据在临时目录，未提交）
