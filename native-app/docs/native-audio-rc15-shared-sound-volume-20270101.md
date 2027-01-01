# 原生音频 rc.15：独立共享声音音量与静音（协议 `kind`、Go 混音、C# 控件、自动测试）

日期：2027-01-01（北京时间）。分支：`test/native-audio-rc14`（基于 rc.14 `1f6edd4`）；候选版本：**0.2.0-rc.15**。本轮实现项目已批准的**原生端独立共享声音音量/静音**功能（此前的已知缺口），并保持 AGC 默认关闭、SFU/服务端协议、限幅/抖动/FEC/DTX/AEC/设备路由行为不变。**本轮未提交、未打标签、未部署，也未生成最终便携 ZIP 或覆盖 `qa/dist/` / 桌面运行时包**；仅在临时目录完成离线构建与审计。

## 0. 结论摘要

| 项 | 结果 |
|---|---|
| 版本 | `0.2.0-rc.15`（`qa/VERSION`） |
| 功能 | 每成员独立的语音（`mic`）与共享声音（`sound`）播放增益 0–200%、默认 100%；共享声音独立静音（保留画面）；Go 混音器按音轨 `kind` 取增益；C# 新增「共享声音」按钮/对话框与成员列表徽标 |
| 协议 | `{"t":"volume","id":…,"kind":"mic"\|"sound","volume":0..200}`；`{"t":"mute","id":…,"kind":"mic"\|"sound","muted":true\|false}`；旧 `{t:"volume",id,volume}`（无 `kind`）仍按 `mic`；确认事件保留旧 `value` 并增加 `kind/volume/muted` |
| Go 测试 | `GOPROXY=off go test -tags soundnative -count=1 ./...` → **PASS**（`ok soundisle 4.216s`，**201 个顶层测试** = rc.14 的 190 + 新增 11）；`go vet` **PASS**；新增 11 项 `-count=5` **PASS**（0.176s） |
| C# 测试 | `python -X utf8 qa/test_volume_routing.py` → `{"checks":120,"failures":0}`；`python -X utf8 qa/test_device_routing.py` → `{"checks":39,"failures":0}` |
| 构建 | `python -X utf8 native/build_native.py --tests --out qa/sandbox/phase4-rc15-tests/SoundIsle-Windows-x64 --no-zip` → 成功（**8.5s**，Go 测试 PASS，18 文件，`VERSION == 0.2.0-rc.15`） |
| 包审计 | `verify_package.py --expect-version 0.2.0-rc.15` → `ok:true`，18 文件；`SoundCore.exe --codec-test` 退出 0；`LoopbackCapture.exe --check-support` 退出 0（`supported build=26300 min=20348`） |
| 未运行 | 真实音频/可见窗口/真实 WinForms 点击/真实双人听感/30 分钟长稳/本地 SFU 冒烟（本轮未改 SFU/采集/播放设备路径） |
| 证据 | `native-app/qa/evidence/audio-native-rc15-20270101/`（含 `protocol-examples.json`、`build-summary-rc15.json`、Go/C# 日志与 JSON） |

## 1. 功能与协议

### 1.1 目标行为

- 每位远端成员有两套**互不影响**的播放增益：语音（`mic`，原 `peerVolume`）与共享系统声音（`sound`，新增 `soundVolume`）；各自 0–200%，默认 100%。
- 共享声音有**独立静音**（`soundMuted`）：静音只把该成员 `sound` 轨增益置 0，画面不受影响，语音增益/静音不受影响。`deaf`（全局「关闭声音」）仍通过 `mutedSink` 同时静音语音与共享声音（监听耳返除外），且不会改写每成员设置。
- 静音是叠加标志：**保留记住的音量**；取消静音后恢复该音量。`volume:0` 与 `muted:true` 是两种状态（都无声，但取消静音后 0% 仍为 0%）。
- 旧的「成员音量」对话框行为不变（0–200%、默认 100%、0% 显示“已静音”），只是发出 `kind:"mic"`；右键成员仍打开该对话框。
- 每成员状态仅本次通话记忆：成员 `left` 只清该成员；离线/离开/重新加入清空所有；房间切换（`move`）保持（与 C# 不清空一致）。

### 1.2 协议（C# → SoundCore 标准输入）

```json
{"t":"volume","id":"peer","kind":"mic","volume":130}
{"t":"volume","id":"peer","kind":"sound","volume":80}
{"t":"mute","id":"peer","kind":"sound","muted":true}
{"t":"mute","id":"peer","kind":"sound","muted":false}
```

- 新消息**必须带 `kind:"mic"|"sound"`**；只有明确的 `"sound"`（大小写不敏感）选择共享声音，缺失/未知 `kind` 一律按 `mic`（旧消息兼容）。
- 旧 rc.14 消息 `{"t":"volume","id":"peer","volume":130}` 不含 `kind`，Go 仍按 `mic` 处理，旧 C#/旧测试语义不变。
- `{"t":"mute",…}` 为 rc.15 新增消息；`kind:"mic"` 的静音在 Go 侧有对称的 `micMuted` 叠加层与测试覆盖，但 **rc.15 C# 没有每成员语音静音 UI**（语音仍用音量 0% 或全局闭耳；C# 不发送 mic mute）。如未来加入 UI 可直接复用协议与核心状态。
- C# `SaveSound` 保存时先发 `volume kind:"sound"`（记住电平，即使当前勾选静音），再发 `mute kind:"sound"`；`SaveVoice` 只发 `volume kind:"mic"`。
- 限制：`volume` 在消息处理与混音器读取时都夹紧到 0–200；缺省 100；空 `id` 忽略。

### 1.3 核心确认事件（SoundCore → C# 标准输出）

旧版只发 `{"t":"volume","id":…,"value":v}`。rc.15 追加字段并保留旧字段：

```json
{"t":"volume","id":"peer","kind":"mic","volume":130,"value":130,"muted":false}
{"t":"volume","id":"peer","kind":"sound","volume":80,"value":80,"muted":true}
{"t":"mute","id":"peer","kind":"sound","muted":true,"volume":80}
```

- `volume`/`value` 是**记住的音量**（不是静音后的 0）；`muted` 是当前叠加状态。旧消费者只读 `t/id/value` 仍可工作（对旧/ `mic` 音量兼容）；rc.14 的 C# 会忽略未知事件。
- C# 的 `volume`/`mute` 事件处理只更新本地字典（`VolumeRouting.ApplyEvent`），**不回发**任何消息，因此确认事件不会形成回路；旧核心发来的 `{t:"volume",id,value}`（无 `kind`）按 `mic` 更新。完整示例与语义见 `qa/evidence/audio-native-rc15-20270101/protocol-examples.json`。

### 1.4 兼容性矩阵

| 组合 | 行为 |
|---|---|
| 旧 C#（rc.14）+ 新 core | 旧消息无 `kind` → 按 `mic`；确认事件多出的字段被旧 C# 忽略；其余行为不变。**语音兼容**。 |
| 新 C# + 新 core（同包） | 完整功能。 |
| 新 C# + 旧 core | **不支持混装**：旧 core 没有 `kind` 字段，会把 `kind:"sound"` 的 volume 当成旧语音音量，并忽略 `mute`；`{"t":"mute"}` 未知消息被忽略。必须使用同包 `SoundIsle.exe` + `SoundCore.exe`。 |
| 旧 rc.14 Go 测试/直接构造 `audioSource{id}` | 无 `kind` 的源按 `mic` 取增益；`peerVolume` 仍是语音 map；旧测试全部保留通过。 |

## 2. Go 实现（`app/client_native_windows.go`、`app/audio_native_windows.go`）

### 2.1 状态与协议

- `op` 增加 `Kind string`、`Muted bool`（小写 JSON `kind`/`muted` 可解码；`muted` 不会落入 settings 的 `Value`/hold，测试覆盖）。
- `nativeCall` 在 `volumeMu` 下新增：`soundVolume map[string]int`、`soundMuted map[string]bool`、`micMuted map[string]bool`；保留 `peerVolume map[string]int` 作为**语音**增益（保持 rc.14 名称与测试/混音直写兼容）。
- 新增 `peerKind`（仅 `"sound"` 为 sound，其余 mic）、`clampPlaybackGain`（0–200）、`peerVolumeLocked`/`peerMutedLocked`/`peerGainLocked`、`clearPeerAudio`/`forgetPeerAudio`、`volumeEvent`/`muteEvent`。
- `handle` 的 `"volume"` 按 `kind` 写入对应 map；`"mute"` 写/删对应静音叠加标志（只存 true，false 时 delete）；两者在释放 `volumeMu` 后 `emit` 确认事件。
- `bye()`（leave/断开/失败/退出）清空所有每成员状态；`receive` 的 `"left"` 只清该成员；`runNative` 初始化四张 map。`detach()`/`move` 不清，与 C# `move` 行为一致。
- `--simulate` 的协议解码/状态路径完全一致（`n.test` 只影响采集/播放与 `audioIn` 不 enqueue）；测试在 `simulate=false/true` 两种模式都跑通 C# JSON → `op` → `handle` → 状态。

### 2.2 混音器（PCM 帧直接验证）

- `audioSource` 新增 `kind`；`audioIn` 设为实际轨道 `kind`（`onTrack` 已区分 `mic`/`sound`）；监听源 `monitor:true` 不设 kind。
- `takeFrameFloatLocked`：`monitor` 固定 100%（原 raw/3 耳返路径）；远端源调用 `sourceGain(id, kind)`，内部在 `volumeMu.RLock` 下用 `peerGainLocked`：`sound` 取 `soundMuted?0:clamp(soundVolume)`，其余（`mic`、空、未知）取 `micMuted?0:clamp(peerVolume)`。夹紧 0–200。
- 静音不丢弃源、不改变 `used`/预缓冲/时序：已有 PCM 帧仍按新增益混音（下一 20ms 帧生效）；全局 `mutedSink` 逻辑保持原样（`enqueue` 丢弃非 monitor、`takeFrameFloatLocked`/`bufferState` 清理非 monitor）。
- 混音浮点求和、软限幅（−6dBFS C1 tanh、上限 0.98）、20ms 帧、`bufferState`、回声参考、耳返与 AEC 参考逻辑**均未改**。
- 为什么用 PCM 单测：`--simulate` 在 `audioIn` 中原本就跳过混音器（`if l.n.test { … continue }`），本轮未改；因此新增测试直接构造/驱动真实 `audioMix.takeFrameFloat` 与 `takeFramePCM`，用合成的 20ms PCM 帧证明实际混音行为，不依赖真实设备。

### 2.3 新增 Go 测试（`app/audio_volume_test.go`，11 个顶层测试）

| 测试 | 覆盖 |
|---|---|
| `TestAudioMixIndependentMicAndSoundGains` | 同成员 mic+sound 两路源、真实 PCM 帧；默认、mic 200%/sound 50%、mic 50%/sound 200%、单路等 5 组；逐样本与数学期望一致；尾帧消费 |
| `TestAudioMixSoundMuteZeroesOnlySound` | `soundMuted` 只零 sound、mic 150% 保持；取消后恢复 100%；经 `handle` 控制路径再验一次 |
| `TestAudioMixMicMuteIsIndependentOfSound` | `micMuted` 只零语音、共享声音仍按自身增益播放 |
| `TestAudioMixGainClampsAndMonitorBypass` | 两 kind 0–200 夹紧（含直接写 map 的越界值）；缺省 100%；监听源忽略增益/静音；热信号 200% 的 sound 源与相同 mic 源经同一软限幅后逐样本一致、限幅计数相同、HardClip=0 |
| `TestAudioMixGlobalDeafStillZeroesBothKinds` | 全局 `deaf` 同时静音/丢弃两 kind、监听仍播放、预缓冲清理；每成员设置不被改写；恢复后按设置混音 |
| `TestNativeVolumeProtocolByKind` | 旧无 kind 消息只改 mic；`kind:"mic"`/`"sound"` 各改各的；夹紧；未知/大写 kind；空 id |
| `TestNativeMuteProtocolAndRestore` | sound 静音/取消恢复记住值；静音中改音量；mic 与 sound 静音独立；全局 deaf 不变；无 kind 默认 mic；空/未知 id |
| `TestNativeVolumeMuteJSONDecoding` | C# 实际小写 JSON → `op` → `handle`；kind/mute 字段、旧消息、`muted` 不污染 settings；在 normal 与 `--simulate` 两模式 |
| `TestVolumeMuteConfirmationEvents` | 捕获真实 `emit` 输出：旧 `value` 保留 + `kind/volume/muted`；静音事件携带记住音量；旧消息确认 kind mic |
| `TestPeerAudioStateClearedOnLeftAndOffline` | `receive("left")` 只清该成员；`bye()` 清空；晚到混音读取回退 100%/未静音；下一会话可复用 |
| `TestPeerAudioStateConcurrentMixAndControl` | 两写线程（volume/mute/deaf）与真实混音读线程并发；样本有界、无 panic，最终已知状态精确；`-count=5` 通过 |

## 3. C# 实现（`native/VolumeRouting.cs`、`native/SoundIsle.cs`、`native/build_native.py`）

### 3.1 纯逻辑 `VolumeRouting.cs`（无 WinForms 依赖，C# 5 兼容）

- 常量：`MinVolume=0`、`MaxVolume=200`、`DefaultVolume=100`、`KindMic="mic"`、`KindSound="sound"`；`Clamp`、`KindOf`（仅 `"sound"` 为 sound，空/其他为 mic）。
- 字典状态：`VolumeOf`、`SetVolume`、`MutedOf`、`SetMuted`、`EffectiveSound`（静音→0，否则记住音量）、`SetSound`、`ForgetPeer`、`ClearAll`。
- 展示/判定：`SoundBadge`、`RosterLabel`（语音部分与 rc.14 完全一致，共享声音作为追加徽标）、`SoundDialogLabel`（0% 与静音分别提示）、`CanAdjustSound(online, hasSelection, isSelf, cast)`。
- JSON 消息：`VolumeMessage`、`MuteMessage`、`SaveVoice`（返回单条 kind mic 消息并写语音字典）、`SaveSound`（写音量+静音并返回 `[volume(kind sound), mute(kind sound)]`）、`ApplyEvent`（只更新本地字典，旧无 kind 事件按 voice）。

### 3.2 `SoundIsle.cs` 界面与事件

- 成员区按钮行改为：`观看所选屏幕`（20–138）、`成员音量`（144–232，原“调整队友音量”，行为不变）、**`共享声音`**（238–328，新）；聊天输入从 x=340 开始，未改动。按钮宽度与字体下的真实渲染未验收。
- 新增 `AdjustSound()`：标题“共享声音 / 昵称”，`TrackBar` 0–200（Ticks 25）显示记住的音量；复选框**“静音共享声音（保留画面）”**；说明“只调整该队友的共享声音，不影响语音音量；静音后仍显示画面。”；保存/取消。取消不写任何状态/不发消息；保存调用 `SaveSound` 后依次 `Post` 两条消息并 `UpdateUI()`。
- `WatchButton()`：`soundButton.Enabled = VolumeRouting.CanAdjustSound(online, r!=null, r!=null&&r.id==own, r!=null&&r.cast)`。C# 成员信息只有 `screen`（是否共享）信号，故仅对**正在共享**的成员启用；停止共享/离线后按钮禁用，已记住的音量/静音仍显示在成员徽标中，下次该成员共享时可再调整。
- 成员列表：`RosterLabel(..., voice, cast, mic, deaf, soundVolume, soundMuted)`；共享中/非默认/静音时追加“· 共享声音 N%”或“· 共享声音 静音”，非共享且默认时完全保持旧文本；自身行不变。
- `Event` 新增 `case "volume": case "mute":`（经 `ApplyEvent` 更新字典，随后统一 `UpdateUI`；不回发）；`joined` 与 `offline` 调 `ClearAll`；`left` 调 `ForgetPeer`。旧核心 `{t:"volume",id,value}` 事件按 voice 更新。
- `AdjustVolume()` 只把保存行改为 `Post(VolumeRouting.SaveVoice(peerVolume,r.id,track.Value))`，对话框尺寸/滑杆/标签/右键入口均未变；发送 JSON 现在显式带 `kind:"mic"`。
- 原 `DeviceRouting.cs` 与设置/设备/AGC 逻辑未改；`build_native.py` 的源码身份列表与 `SoundIsle.exe` csc 输入加入 `native/VolumeRouting.cs`。

### 3.3 C# 纯逻辑测试（`qa/VolumeRoutingTests.cs` + `qa/test_volume_routing.py`）

- 运行器：.NET Framework 4.x `csc`（与构建相同），编译 `VolumeRouting.cs + VolumeRoutingTests.cs`，引用 `System.Web.Extensions`（与 `SoundIsle.Post` 相同的 `JavaScriptSerializer`），临时 exe 运行，解析 JSON 摘要，支持 `--out`。无窗口、无音频设备、不启动 core、不联网。
- **120 项检查全部通过**：每成员每 kind 默认值；0–200 夹紧；kind/legacy 默认；语音/共享声音独立；静音/取消记住之前音量（含静音中改音量、未设置成员默认 100、0% 与静音区别）；`ForgetPeer`/`ClearAll` 离线重置（不影响其他成员/空参安全）；成员标签文本（语音旧文本不变、共享徽标各状态）；对话框标签；按钮启用规则；JavaScriptSerializer 精确 JSON 形状（`{"t":"volume","id":"peer1","kind":"sound","volume":80}`、`{"t":"mute","id":"peer1","kind":"sound","muted":true}` 等）；`SaveSound` 两条消息顺序与状态、`SaveVoice` 显式 kind mic、夹紧；`ApplyEvent` 对 sound/mic/旧无 kind/静音/取消/空 id 的处理与幂等；完整对话框流程模拟（语音 130% + 共享静音 → 取消静音恢复 75% → 核心确认幂等 → 离开重置）。
- 边界：纯逻辑不覆盖 WinForms 事件绑定、控件渲染、真实点击或真实音频；`qa/test_device_routing.py` 的 39 项仍通过。

## 4. 验证命令与实际结果

在 `native-app/`（Go 在 `native-app/app/`）下运行；证据在 `qa/evidence/audio-native-rc15-20270101/`：

| 命令 | 结果 |
|---|---|
| `GOPROXY=off go test -tags soundnative -count=1 ./...` | **PASS**：`ok soundisle 4.216s`；`? soundisle/cmd/cloudtest [no test files]`；`go-test-rc15.log`；`go test -list` **201** 个顶层测试（`go-test-list-rc15.txt`） |
| `go vet -tags soundnative ./...` | **PASS**（退出 0，无输出；`go-vet-rc15.log`） |
| 11 个新增测试 `-count=1 -v` | **PASS**（`verification-volume-tests-rc15.log`） |
| 11 个新增测试 `-count=5` | **PASS**（0.176s；`verification-repeat5-rc15.log`） |
| `python -X utf8 qa/test_volume_routing.py` | `{"checks":120,"failures":0}` 退出 0（`csharp-volume-routing.json/.log`） |
| `python -X utf8 qa/test_device_routing.py` | `{"checks":39,"failures":0}` 退出 0（`csharp-device-routing.json/.log`） |
| `python -X utf8 native/build_native.py --tests --out qa/sandbox/phase4-rc15-tests/SoundIsle-Windows-x64 --no-zip --go … --csc …` | **成功**：8.5s，Go 测试 PASS，18 文件，`VERSION == 0.2.0-rc.15`（`build-rc15.log`、`build-summary-rc15.json`） |
| `python -X utf8 qa/verify_package.py --dir qa/sandbox/phase4-rc15-tests/SoundIsle-Windows-x64 --expect-version 0.2.0-rc.15` | `ok: true`，18 文件，version `0.2.0-rc.15`（`verify-rc15.log`） |
| `SoundCore.exe --codec-test`（临时构建） | 退出 0；x264 60 帧/VP8 60 帧 ok；nvenc/qsv 本机无硬件/会话按预期 unsupported（`selfcheck-codec-rc15.log`） |
| `LoopbackCapture.exe --check-support`（临时构建） | 退出 0：`supported build=26300 min=20348`（`selfcheck-loopback-rc15.log`） |

**过程说明（诚实记录）**：无限制全量 `go test` 两次遇到 `TestPublicAddress` 绑定 UDP 17838 冲突而失败（`listen udp4 :17838: bind: Only one usage of each socket address`）；经查占用进程是 Phase 3 web 测试在另一 worktree 启动的 `SoundIsle-v18-e2e-server`（两次 PID 不同），不是本轮代码问题，也未去终止它。每次均先以 `-skip '^(TestPublicAddress|TestBrowserMedia)$'` 跑通其余全部测试（4.355s / 4.275s；`go-test-rc15-skip-port.log`），等 web 测试服务器退出、17838 释放后重跑无限制全量通过（最终 `go-test-rc15.log`：`ok soundisle 4.216s`；期间一次端口冲突日志保留为 `go-test-rc15-port-conflict.log`），并完成带 `--tests` 的构建（构建内 Go 测试同样 PASS）。`-race` 不可用：本机无 C 编译器/gcc（Windows race 构建需要 cgo），并发安全通过 `-count=5` 与 `volumeMu` 读写代码审查覆盖；`go vet` 通过。

**未运行**：本地 SFU 冒烟（本轮未改 SFU/信令/采集/播放设备；且完整系统声音模式会采集其他应用音频，隐私受限）、真实音频设备/房间、可见窗口或 `SoundIsle.exe` 实际启动、真实点击/双击/右键、30 分钟长稳。`--simulate` 不经过混音器，混音结论来自真实 `audioMix` 的 PCM 帧单测，不等价于真实链路听感。

## 5. 临时构建与产物（不是最终发布包）

- 构建命令如上；输出位于 `native-app/qa/sandbox/phase4-rc15-tests/SoundIsle-Windows-x64/`（`qa/sandbox/` 被 gitignore；未写入 `qa/dist/`、桌面或 `release/`）。另有首次不带 `--tests` 的临时构建 `qa/sandbox/phase4-rc15/`（6.9s），两次源码树同一性一致。
- 构建报告（`qa/sandbox/phase4-rc15-tests/SoundIsle-Windows-x64.build.json`；精简副本 `qa/evidence/audio-native-rc15-20270101/build-summary-rc15.json`）：
  - 版本 `0.2.0-rc.15`；`tests: go test -tags soundnative ./...: PASS`；`elapsed_s 8.47`；`generated_at_utc 2027-01-01T14:25:51Z`（北京时间 22:25:51）。
  - **源码树 SHA-256** `b640e24bbde77e1f479b7e0016b2ad301cd34dec0a0d1f5b2c73ec7746af15f5`（两次构建一致；含新增 `native/VolumeRouting.cs`、`qa/VERSION`、更新后的使用说明/构建脚本，基于 `1f6edd4` 的 dirty 工作树）。
  - `SoundCore.exe`：14,258,688 B，SHA-256 `4448bf7d4a7a133fe784ec46cc9971c1796a24566e19890c4cd3c055c59e5f35`（两次构建一致；因 Go 源码变更与 rc.14 不同属预期）。
  - `SoundIsle.exe`：68,608 B，SHA-256 `204c4f4c1b41993b9de318ea965813d73dd87f8f4aed228b6ef2b4776548cd99`（带 `--tests` 构建；首次构建同尺寸 `0f45d3aa…`；.NET 4.x csc 非确定性，以源码树哈希为准）。
  - `LoopbackCapture.exe`：48,128 B，SHA-256 `398055d80a07ccca445abe6a647ed53cc1caca0ae61cb2ae5cc1c1326ca4f78d`（首次 `838ff082…`；同样是非确定性 csc 重编译）。
- 包审计：18 文件、白名单/许可集不变、`private_key_scan passed`、无额外文件；`VERSION` 文件与审计一致为 `0.2.0-rc.15`。**rc.14 的 ZIP、`qa/dist/`、`release/`、标签、桌面运行时均未触碰。**

## 6. 未验证 / 风险（重要）

1. **真实界面未验收**：新增按钮/对话框、三按钮行宽度（`观看所选屏幕`/`成员音量`/`共享声音`）、成员徽标在 298px 列表中的显示/截断、“静音共享声音（保留画面）”复选框状态与取消行为，仅经 `csc` 编译与纯逻辑测试；没有启动 `SoundIsle.exe` 或真实点击。
2. **真实听感未验收**：没有真人/真声卡验证“静音共享声音后画面继续、取消后恢复音量、语音音量与共享声音互不影响、全局闭耳同时静音”的主观效果；也没有验证真实系统声音采集 + 音量 0–200% 链路（Go 混音测试为合成 PCM 帧）。
3. **fake-engine / 完整链路 soak 仍待补**：`--simulate` 跳过混音；没有跑本地 SFU 双端（含共享声音）冒烟，也没有 30 分钟或 fake-engine 长稳。rc.13/rc.14 的真机设备拔插/重试/AEC/AGC 听感与长稳仍未完成（见 rc.14 验收清单）。
4. **混装风险**：新 C# + 旧 core 会把 `kind:"sound"` 音量误当语音音量（旧 core 忽略 kind/mute）；必须同包。旧 C# + 新 core 兼容语音旧消息与旧事件字段，但旧 C# 不支持共享声音独立控制。
5. **静音时序语义**：共享声音静音会让已缓冲的 sound 帧以 0 增益继续被消费（保持播放时钟与预缓冲），下一 20ms 帧生效；不会丢弃/重建该轨道。这是有意的低风险实现，未在真实音频链路上测量切换瞬态（无爆音/卡顿）。
6. **每成员状态不持久化**：离线的成员状态/重新加入会回 100%/未静音；不跨应用重启保存。
7. **协议范围**：`kind:"mic"` 静音在 Go 侧受支持并有测试，但 C# 无对应 UI；没有新增麦克风发送侧任何行为（麦克风增益/门限/AGC 仍原样，AGC 仍默认关）。
8. **构建可复现性**：`SoundCore.exe` 与源码树哈希可复现；`SoundIsle.exe`/`LoopbackCapture.exe` 因 csc 非确定性每次哈希可能不同（rc.7 起的既有边界）。最终 ZIP/包哈希与标签由 lead 在复核后生成；本轮未生成。

## 7. 版本与回退

- `qa/VERSION` 已更新为 `0.2.0-rc.15`；未创建标签、未推送、未提交；rc.13/rc.14 标签、`qa/dist/previous-*`、`release/SoundIsle-Windows-x64-portable-0.2.0-rc.14.zip` 保留。
- 回退：继续使用 `qa/dist/SoundIsle-Windows-x64-portable-0.2.0-rc.14.zip`（87,658,430 B，SHA-256 `19e55c84…`）或 `release/…rc.14.zip`；不要将有新 UI 的 `SoundIsle.exe` 与旧 `SoundCore.exe` 混装。若已用 rc.15 且需回退，退出应用后整包替换即可；用户数据与 `.team` 不受影响。
- 路线图、后续真机验收项与版本发布说明见 [原生路线图与发布说明（2027-01-01）](native-roadmap-release-notes-20270101.md)。
