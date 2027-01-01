# 原生端路线图与发布说明（2027-01-01）

适用范围：`native-app/` Windows 原生端（`SoundIsle.exe` + `SoundCore.exe` + `LoopbackCapture.exe`）。当前候选版本：**`0.2.0-rc.15`**（`qa/VERSION`；分支 `test/native-audio-rc14`，基于 rc.14 `1f6edd4`）。本轮**未提交/未打标签/未部署/未生成最终 ZIP**，仅在临时目录完成构建与审计，最终打包由 lead 复核后执行。最新详细验证记录见 [rc.15 独立共享声音音量记录](native-audio-rc15-shared-sound-volume-20270101.md)；rc.14 真机清单仍适用且未完成，见 [rc.14 真机验收清单](native-rc14-real-device-acceptance-20270101.md)。

## 1. 本轮发布说明：0.2.0-rc.15（候选）

### 1.1 新增功能：独立共享声音音量与静音（已批准缺口）

- **谁能用**：观看/收听队友共享时，在成员列表选中**正在共享**的队友，点成员区新增的 **「共享声音」** 按钮。
- **对话框**：0–200% 滑杆（默认 100%）+ 复选框 **「静音共享声音（保留画面）」** + 保存/取消；按队友记忆音量与静音。取消勾选/再次保存会恢复之前记住的音量（静音不覆盖记忆值）。0% 与静音是两种状态。
- **独立语义**：共享声音增益/静音与同一队友的**语音**音量完全独立；静音不关闭画面、不影响语音、不触发全局「关闭声音」；全局「关闭声音」仍同时静音语音与共享声音（耳返测试不受影响）；限幅、20ms 帧、抖动/FEC/DTX、AEC/NS、AGC（默认关）、设备路由/重试/列表逻辑均未改。
- **展示**：成员列表在共享/非默认/静音时追加“· 共享声音 N%”或“· 共享声音 静音”；语音部分保持 rc.14 文本；「共享声音」按钮仅对正在共享的队友启用，停止共享/离线后状态仍显示在徽标中，下次共享可调整。
- **旧功能保留**：原「成员音量」对话框（0–200%、默认 100%、0% 显示已静音、右键打开）行为不变，仅改为显式发送 `kind:"mic"`。
- **清理**：成员离线/离开只清该成员；本人离线/离开/重新加入清空全部；每次会话从未设置成员默认 100%、未静音；不跨应用重启持久化。

### 1.2 协议（C# → core；详细示例见证据 `protocol-examples.json`）

```json
{"t":"volume","id":"peer","kind":"mic","volume":130}
{"t":"volume","id":"peer","kind":"sound","volume":80}
{"t":"mute","id":"peer","kind":"sound","muted":true}
{"t":"mute","id":"peer","kind":"sound","muted":false}
```

- `kind` 对新 `volume`/`mute` 必填（`"mic"`/`"sound"`）；缺失/未知 `kind` 按 `"mic"`；旧的 `{"t":"volume","id","volume"}`（无 kind）仍按语音处理。
- 范围 0–200、默认 100；空 id 忽略。`mute` 为叠加标志，取消后恢复记住音量；`volume:0` 为真实 0%。
- 核心确认事件：`volume` 保留旧 `{t,id,value}` 并追加 `kind/volume/muted`（`volume`/`value` 为记住电平）；新 `mute` 事件为 `{t:"mute",id,kind,muted,volume}`。C# 用这些事件更新本地状态且**不回发**（无回路）；旧核心 `{t:"volume",id,value}` 仍按语音处理。
- **兼容性**：旧 C# + 新 core 语音兼容；新 C# + 新 core（同包）完整支持；**新 C# + 旧 core 不兼容共享声音控制**（旧 core 会把 sound 音量当语音并忽略 mute）。必须同包使用。SFU/服务端协议、端口、Nginx 均未改。

### 1.3 实现文件

- Go：`app/client_native_windows.go`（`op.Kind/Muted`、每成员 `peerVolume`/`soundVolume`/`soundMuted`/`micMuted`、`volume`/`mute` 处理、确认事件、离线/离开清理）、`app/audio_native_windows.go`（`audioSource.kind`、`sourceGain`、按 kind 混音、`audioIn` 传 kind）；新增 `app/audio_volume_test.go`。
- C#：新增 `native/VolumeRouting.cs`（纯状态/格式化/JSON 消息/事件应用）；`native/SoundIsle.cs`（共享声音按钮/对话框/成员徽标/事件处理/清理/语音消息显式 kind）；`native/build_native.py`（源码身份与 csc 输入加入 `VolumeRouting.cs`）。
- 测试/QA：`qa/VolumeRoutingTests.cs`、`qa/test_volume_routing.py`（120 项）；`qa/VERSION` → `0.2.0-rc.15`；`qa/package/使用说明.txt` 用户说明；`qa/README.md`；本文件与 rc.15 记录；证据 `qa/evidence/audio-native-rc15-20270101/`。
- 未改：`audioMix` 限幅/帧/预缓冲/回声参考、抖动/FEC/DTX、AEC/NS/AGC、设备路由/列表/重试、`DeviceRouting.cs`、SFU/信令、打包白名单（18 文件）。

### 1.4 自动化验证（实际结果）

| 检查 | 结果 |
|---|---|
| Go 全量 `-tags soundnative -count=1 ./...` | PASS：`ok soundisle 4.216s`，**201 个顶层测试**（rc.14 的 190 + 新增 11） |
| `go vet -tags soundnative ./...` | PASS（退出 0） |
| 新增 11 个 Go 测试 `-count=5` | PASS（0.176s） |
| C# `qa/test_volume_routing.py` | **120/120** 通过（无窗口/无音频设备/不联网；用与 `Post` 相同的 `JavaScriptSerializer` 校验精确 JSON） |
| C# `qa/test_device_routing.py`（回归） | **39/39** 通过 |
| 离线构建 `--tests --no-zip --out <临时>` | 成功 8.5s；18 文件；`VERSION == 0.2.0-rc.15`；`verify_package.py` `ok:true` |
| 运行时自检（临时构建） | `SoundCore --codec-test` 退出 0；`LoopbackCapture --check-support` → `supported build=26300 min=20348` |

证据与哈希：源码树 `b640e24bbde77e1f479b7e0016b2ad301cd34dec0a0d1f5b2c73ec7746af15f5`；临时构建 `SoundCore.exe` 14,258,688 B `4448bf7d…`、`SoundIsle.exe` 68,608 B `204c4f4c…`（csc 非确定性，以源码树哈希为准）、`LoopbackCapture.exe` 48,128 B `398055d8…`。见 `qa/evidence/audio-native-rc15-20270101/`。**未运行**：真实 WinForms 点击/渲染、真实音频/双人听感、本地 SFU 冒烟、30 分钟长稳、fake-engine soak。全量 Go 测试曾两次因 Phase 3 web 测试的 `SoundIsle-v18-e2e-server` 占用 UDP 17838 失败（环境冲突）；每次均先跑通除两个端口绑定测试外的其余测试，服务器释放后无限制全量重跑通过（最终 `ok soundisle 4.216s`）；详见 rc.15 记录 §4。

## 2. 版本历史摘要

| 版本 | 主题 | 状态 |
|---|---|---|
| rc.7 | 浮点混音+软限幅；SpeexDSP AEC/NS；AGC 实验默认关；自适应抖动；系统声音 96 kbps | 已交付，真机听感/长稳未验收 |
| rc.8 | Opus 带内 FEC、语音 DTX、设备路由评估 | 已交付 |
| rc.9 | WinMM 设备自动恢复（500ms 轮询、退避、输出看门狗、AEC 参考清理、UI 状态） | 已交付；真机拔插未验收 |
| rc.10 | 可选 SpeexDSP AGC（实验，默认关，开麦中切换） | 已交付；听感未验收，默认关 |
| rc.11 | 设备列表约 2s 热刷新、稳定 endpoint 选择、重复追加修复 | 已交付；真机刷新未验收 |
| rc.12 | 设置面板“重试设备” | 已交付；真机未验收 |
| rc.13 | 设备意图跨列表保留、重试身份校验/拒绝序号复用 | 已交付；真机未验收 |
| rc.14 | 验证加强（`DeviceRouting.cs` 39 项 C# 单测、JSON 解码、AGC 全链测量）；无音频行为变化 | 已打包审计，`qa/dist` 保留 |
| **rc.15** | **独立共享声音音量/静音（`kind` 协议、Go 混音、C# 控件、Go 11 项 + C# 120 项测试）** | **候选；仅临时构建验证，待 lead 最终打包/真机验收** |

## 3. 路线图（按优先级）

### P0 — rc.15 最终打包与真机验收（当前）

1. （lead）复核本轮改动、提交并构建最终 `0.2.0-rc.15` 包（`--tests`，临时构建到 `qa/dist/` 由 lead 决定；保留 rc.14 ZIP/标签）。
2. 真机/真人验收 rc.15 共享声音：
   - 启动同包 rc.15 → 加入测试小队 → 另一人共享屏幕并勾选系统声音 → 观看者先在「成员音量」把语音设为 50%/200%，确认共享声音不受影响；再用「共享声音」设 50% / 200% / 0%，确认只影响系统声音。
   - 勾选「静音共享声音（保留画面）」保存：画面继续、该成员语音继续、全局「开启声音」状态不变；取消勾选保存后恢复之前记住的音量（含静音期间改过音量的情况）。
   - 全局「关闭声音」：语音与共享声音一起静音，耳返测试仍可听；再次开启后恢复各自设置。
   - 成员停止共享/离开/自己离线再重进：状态恢复默认（100%、未静音）；成员列表徽标显示“共享声音 N%/静音”，检查文本是否截断。
   - 对照：原「成员音量」对话框、右键入口行为与 rc.14 相同；AGC 仍默认关闭。
   - 同包/混装对照（可选）：新 UI + 旧 core 预期不安全（共享声音滑块会改到语音），验证后明确禁止混装。
3. 补跑 fake-engine/本地 SFU 双端冒烟（无活跃通话/无隐私音频窗口；`--mic-only` 或经确认的完整模式），覆盖共享声音音量/静音与真实解码链；本机 30 分钟长稳（含共享声音）由 lead 安排。
4. rc.13/rc.14 真机清单（USB/蓝牙拔插、重试设备、AEC、AGC 听感、30 分钟）仍待现场人员/额外硬件（本机无蓝牙）。

### P1 — 下一批功能/质量

- **原生自动采集策略迁移**：40fps 底线、低采集时降采集分辨率、稳定后逐级恢复、25 秒切换冷却；原生目前仍手动选档/固定目标 fps。
- **90fps 档**：本机 gdigrab+x264 仅约 71–73fps；依赖 WGC 或更优采集路径再验收。
- **WASAPI 事件驱动 / `IMMNotificationClient`**、端到端立体声（需服务端 SDP/链路支持，需另立批准；当前不改 SFU）、真实长稳与诊断导出。
- **可选**：为 `kind:"mic"` 静音增加 UI（核心协议/状态已支持并有测试）；每成员音量/静音跨重启持久化；共享声音静音切换瞬态的实测与可选淡入淡出（不得影响现有 limiter/时序）。

### 约束（持续有效）

- 不修改 SFU/服务端转发/端口/Nginx；不加服务器转码；AGC 默认关闭；不把网页端/旧包/生产房间作为测试环境；不破坏 rc.14 旧消息语义；所有 UI/音频行为变更须有自动化证据与未验证清单。

## 4. 未验证范围（截至 2027-01-01，rc.15）

- **真实 WinForms 界面**：按钮/对话框/复选框/滑块/取消/右键、成员徽标渲染与截断、三按钮行布局；本轮只编译 + 纯逻辑测试，无真实点击。
- **真实听感**：共享声音音量 0–200%、独立静音（保留画面）、取消恢复、与语音/全局闭耳的主观独立性与切换瞬态；真实系统声音采集链。
- **真实链路/长稳**：本地 SFU 冒烟（含共享声音）、fake-engine soak、30 分钟通话/共享长稳。
- **rc.9–rc.14 遗留**：真实 USB/蓝牙拔插、默认设备切换、重试设备、真实房间 AEC、AGC 听感与长稳；本机无蓝牙/Win10/NVIDIA/QSV、无完整游戏。
- **混装**：新 C# + 旧 core 的共享声音控制不安全（旧 core 会把 sound 当语音）；仅保证旧 C# + 新 core 的语音兼容与同包完整功能。
- **构建**：最终 ZIP/包哈希/标签/部署未生成；`SoundIsle.exe`/`LoopbackCapture.exe` 哈希非确定；`-race` 因本机无 C 编译器未运行（并发以 `-count=5` + 代码审查覆盖）。
