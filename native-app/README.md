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

## 当前状态（MVP 候选包 0.2.0-rc.3）

已实现并有本机证据：

- **窗口/整屏原生采集**：修复 `startVideo()` 未传递 `source` 的问题；窗口走 `gdigrab`，整屏走 `ddagrab`；AMF 窗口路径改为 `gdigrab → hwupload → vpp_amf`，不再对 GDI 软件帧误用 `hwdownload`。真实 60fps 合成窗口经生产参数链验证：x264 207 帧、AMF 203 帧，capture 事件约 60fps，目标窗口不抢焦点。
- **档位对齐**：720p60 2.8Mbps、1080p60 4.5Mbps、720p90 4Mbps、1080p90 7Mbps、720p30 1.5Mbps；目标帧率固定。
- **编码器回退可见**：显式选择硬件/软件编码器发生回退时发送中文 `notice`，共享状态标“（回退）”；服务器不支持 H.264 时提示已用 VP8。自动模式按既有硬件优先级回退。
- **采集统计**：独立事件区分采集（FFmpeg `showinfo`）、编码（`-progress`）和发送到 Pion 的帧率；界面显示实际编码器、整屏/窗口来源、采集/编码/发送 fps。
- **系统共享声音**：Win11 上用 `LoopbackCapture.exe` 进程回环，`--exclude <SoundCore PID>` 排除音岛自身播放的队友语音；48kHz 单声道 20ms 帧 → 64kbps Opus → 现有 `sound` 轨道。共享且有观众时才启动。Win10 不支持进程回环时禁用并明确提示，绝不回退默认设备回环。
- **AMF 码率控制**：`-usage lowlatency` 替代 `ultralowlatency` 后，合成测试由超标约 12%–14% 收敛到目标 -1.1%～-0.7%；见验证文档。
- **构建与打包**：一条命令离线构建 `SoundCore.exe`、`SoundIsle.exe`、`LoopbackCapture.exe` 并生成 17 文件便携包、安装/卸载脚本、校验和与构建报告。
- **本地链路验证**：Go 单测、真实 loopback helper 集成测试、真实 gdigrab 窗口测试和两路 headless SoundCore + 本地 SFU 的系统声音冒烟均通过。

尚未完成、下一轮优先：

- **原生端自动采集策略尚未迁移**：当前窗口/整屏共享是手动选档和固定目标 fps；尚未实现网页端的“40fps 底线、低采集时降采集分辨率、稳定后逐级恢复、25 秒切换冷却”。原生 1080p 遇到采集/编码不足时目前不会自动降到 720p，需要先手选档位。
- **90fps 档目前不可用**：合成窗口自身能画 90fps，但本机 gdigrab + x264 只到约 71–73fps；仍保留为实验档，待 WGC 或更优采集路径再验收。
- **真实游戏/真实通话尚未验收**：本机三角洲和魔兽安装不完整；系统声音用 `SoundCore.exe` 替身进程验证了进程排除，尚未在真实双人通话中验证回声排除。
- NVENC、Intel QSV、Windows 10、真实安装器的 HKCU 卸载项/设置应用、代码签名：本机无对应硬件或按约束未执行。

完整结果与证据见 [MVP 验证记录](docs/mvp-verification-20261230.md)。

## 交付包与构建

当前候选包：

- `qa/dist/SoundIsle-Windows-x64-portable-0.2.0-rc.3.zip`（87,477,662 字节，SHA-256 `187e2d2e3a8fc7f072756757897d7a9ed0445d3a02709a01011bc5ea04e4a443`）
- 解压后顶层 `SoundIsle/`，包含三个可执行文件、FFmpeg/FFplay、libopus、许可证、使用说明、安装与卸载脚本。**不包含任何 `.team`**；把房主提供的 `SoundIsle.team` 放到解压目录后再启动。

在 `native-app` 下离线构建（约 15 秒，要求 Go 1.27.5、.NET Framework 4.x csc；FFmpeg/libopus 放在 `native/runtime`）：

```powershell
python -X utf8 native/build_native.py --tests
```

产物在 `qa/dist/`；版本见 `qa/VERSION`。`native/runtime`、`qa/dist`、`qa/capture/results` 和音频原型输出不提交 Git；`SoundCore.exe` 两次构建字节一致，`SoundIsle.exe`/`LoopbackCapture.exe` 因 .NET 4.x csc 非确定性构建每次哈希可能不同，以构建报告的源码树哈希和逐文件 SHA256 为准。构建、安装、卸载和回退细节见 [构建与打包说明](docs/build-and-package.md)。

## 本机限制

- 当前只有 Windows 11、AMD RX 7900 XT；无 NVIDIA/Intel 硬件、无 Windows 10、无完整游戏。
- 60fps 窗口采集在合成 640×360 窗口上接近 60fps；真实 1080p 高动态游戏窗口未验证。
- 系统声音当前仅 Win11（Build 20348+）；Win10 禁用且提示。真实通话回声排除、音频设备切换、蓝牙、30 分钟长稳未验证。
- 原生自动降采集分辨率/恢复尚未实现；40fps 底线与切换频率策略仍只存在于网页端。

## 相关文档

- [MVP 验证记录](docs/mvp-verification-20261230.md)
- [系统共享声音原型记录](docs/system-audio-spike.md)
- [构建与打包说明](docs/build-and-package.md)
- [QA 与窗口采集工具](qa/README.md)
- [网页端共享策略与限制](../docs/optimization-audit.md)
- [历史执行说明](../docs/native-capture-agent-brief.md)（其中“通过 Chrome 打开本地界面、同步 app/web”的描述已过时，以本 README 和实际代码为准）
