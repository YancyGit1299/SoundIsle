# rc.15 证据摘要 — 独立共享声音音量/静音（2027-01-01）

候选版本 `0.2.0-rc.15`；分支 `test/native-audio-rc14`（基于 `1f6edd4`）；本轮**未提交、未打标签、未部署、未生成最终 ZIP/未改 `qa/dist/`**。仅临时目录构建与离线测试。详见 `../../docs/native-audio-rc15-shared-sound-volume-20270101.md` 与 `../../docs/native-roadmap-release-notes-20270101.md`。

## 结果

| 项 | 结果 | 证据 |
|---|---|---|
| Go 全量测试 `GOPROXY=off go test -tags soundnative -count=1 ./...` | PASS，最终 `ok soundisle 4.216s`，**201 个顶层测试**（190 + 新增 11）；端口冲突期间 `-skip` 版本 PASS（4.275s） | `go-test-rc15.log`、`go-test-rc15-skip-port.log`、`go-test-list-rc15.txt` |
| Go vet | PASS（退出 0，无输出） | `go-vet-rc15.log` |
| 11 个新增测试 `-v -count=1` | PASS（含子测试） | `verification-volume-tests-rc15.log` |
| 11 个新增测试 `-count=5` | PASS（0.176s） | `verification-repeat5-rc15.log` |
| C# 纯逻辑 `qa/test_volume_routing.py` | `{"checks":120,"failures":0}` | `csharp-volume-routing.json`、`.log` |
| C# 回归 `qa/test_device_routing.py` | `{"checks":39,"failures":0}` | `csharp-device-routing.json`、`.log` |
| 离线构建 `python -X utf8 native/build_native.py --tests --no-zip --out qa/sandbox/phase4-rc15-tests/SoundIsle-Windows-x64` | 成功 8.5s（report elapsed 8.47s），Go 测试 PASS，18 文件 | `build-rc15.log`、`build-summary-rc15.json` |
| 包审计 `verify_package.py --expect-version 0.2.0-rc.15` | `ok:true`，18 文件，version `0.2.0-rc.15` | `verify-rc15.log` |
| `SoundCore.exe --codec-test`（临时构建） | 退出 0（x264 60 帧、VP8 60 帧 ok；nvenc/qsv 本机无硬件按预期 unsupported） | `selfcheck-codec-rc15.log` |
| `LoopbackCapture.exe --check-support`（临时构建） | 退出 0：`supported build=26300 min=20348` | `selfcheck-loopback-rc15.log` |

## 构建身份（临时构建）

- 源码树 SHA-256：`b640e24bbde77e1f479b7e0016b2ad301cd34dec0a0d1f5b2c73ec7746af15f5`（两次临时构建一致；含 `native/VolumeRouting.cs`、`qa/VERSION`、更新后的 `使用说明.txt`/`build_native.py`；基于 `1f6edd4` dirty 工作树）。
- `SoundCore.exe`：14,258,688 B，`4448bf7d4a7a133fe784ec46cc9971c1796a24566e19890c4cd3c055c59e5f35`（两次一致）。
- `SoundIsle.exe`：68,608 B，`204c4f4c1b41993b9de318ea965813d73dd87f8f4aed228b6ef2b4776548cd99`（带 `--tests` 的构建；首次无测试构建为同尺寸 `0f45d3aa…`；csc 非确定性，以源码树哈希为准）。
- `LoopbackCapture.exe`：48,128 B，`398055d80a07ccca445abe6a647ed53cc1caca0ae61cb2ae5cc1c1326ca4f78d`（首次 `838ff082…`）。
- 临时构建目录（均被 gitignore，不是发布包）：`qa/sandbox/phase4-rc15-tests/SoundIsle-Windows-x64/`（带 `--tests`，规范）、`qa/sandbox/phase4-rc15/SoundIsle-Windows-x64/`（首次无测试，6.9s）。`qa/dist/` 与 `release/`、桌面运行时未触碰。

## 协议/功能要点（本证据对应代码）

- 请求：`{"t":"volume","id":"peer","kind":"mic"|"sound","volume":0..200}`；`{"t":"mute","id":"peer","kind":"mic"|"sound","muted":true|false}`；旧 `{"t":"volume","id":"peer","volume":130}`（无 kind）仍按语音。
- 确认事件：`{"t":"volume","id","kind","volume","value","muted"}`（`value` 为兼容字段；`volume`/`value` 为记住电平，`muted` 为叠加状态）；`{"t":"mute","id","kind","muted","volume"}`。
- 混音：`mic` 取 `peerVolume`（`micMuted` 叠加），`sound` 取 `soundVolume`（`soundMuted` 叠加），各自 0–200%，默认 100%；`monitor` 固定 100%；全局 `deaf` 仍同时静音两者。完整示例见 `protocol-examples.json`。
- 状态清理：`left` 只清该成员；`bye()` 清全部；`move` 保留（与 C# 一致）。
- 兼容：旧 C# + 新 core 语音兼容；**新 C# + 旧 core 不安全**（旧 core 把 sound 当语音并忽略 mute），必须同包；`kind:"mic"` 静音只有协议/核心支持，无 C# UI。

## 新增/修改文件

- Go：`app/client_native_windows.go`、`app/audio_native_windows.go`；新增 `app/audio_volume_test.go`（11 个顶层测试）。
- C#：新增 `native/VolumeRouting.cs`；`native/SoundIsle.cs`；`native/build_native.py`。
- 测试/QA：新增 `qa/VolumeRoutingTests.cs`（120 检查）、`qa/test_volume_routing.py`；`qa/VERSION` → `0.2.0-rc.15`；`qa/package/使用说明.txt`；`qa/README.md`、`qa/evidence/README.md`。
- 文档：`docs/native-audio-rc15-shared-sound-volume-20270101.md`、`docs/native-roadmap-release-notes-20270101.md`、`docs/build-and-package.md`（§20 + 顶部状态）、`README.md`。
- 未改：SFU/服务端协议、Nginx、设备路由/AEC/AGC 逻辑、限幅/抖动/FEC/DTX、`DeviceRouting.cs`、打包白名单（18 文件）、rc.14 ZIP/标签。

## 过程说明与未验证

- 无限制全量 Go 测试两次失败：`TestPublicAddress` 绑定 UDP 17838 时端口被 Phase 3 web 测试在另一 worktree 启动的 `SoundIsle-v18-e2e-server` 占用（`listen udp4 :17838: bind: Only one usage of each socket address`；两次 PID 不同）。未终止该进程；每次均先以 `-skip '^(TestPublicAddress|TestBrowserMedia)$'` 跑通其余全部（4.355s / 4.275s），待服务器释放端口后重跑无限制全量通过（4.225s / 最终 4.216s），随后完成 `--tests` 构建；失败日志保留为 `go-test-rc15-port-conflict.log`。这是环境/并行测试冲突，不是本轮代码失败。
- `-race` 未运行：本机无 gcc/C 编译器（Windows race 需要 cgo）。并发安全由 `volumeMu` 读写审查 + 并发测试 `-count=5` 覆盖。
- 未运行：真实音频设备/真实房间、可见窗口或启动 `SoundIsle.exe`、真实 WinForms 点击/渲染、真实双人听感、本地 SFU 冒烟（含共享声音）、fake-engine soak、30 分钟长稳。`--simulate` 不经过混音器；混音由真实 `audioMix` 的合成 PCM 帧单测证明，不等价于真实链路听感。
- rc.13/rc.14 真机设备拔插/重试/AEC/AGC 听感/长稳仍未完成（见 `../../docs/native-rc14-real-device-acceptance-20270101.md`）；最终打包/标签/部署由 lead 复核后执行。
