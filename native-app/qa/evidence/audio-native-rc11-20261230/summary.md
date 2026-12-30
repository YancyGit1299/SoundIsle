# 原生音频 rc.11（0.2.0-rc.11）设备列表刷新与选择保持验证摘要

日期：2026-12-30（北京时间）。分支 `test/native-audio-rc11`（基于 rc.10 `c5dafe2`）。完整说明、实现、H6 修复、真机验收清单与风险见 [rc.11 设备列表刷新记录](../../../docs/native-audio-rc11-device-list-refresh-20261230.md)。

## 本目录证据

| 文件 | 内容 |
|---|---|
| `go-test-rc11.log` | `GOPROXY=off go test -tags soundnative -count=1 ./...` 通过（约 3.9 s，179 个顶层测试） |
| `go-vet-rc11.log` | `go vet -tags soundnative ./...` 通过 |
| `device-list-tests-rc11.log` | 快照/事件/变化检测、只读设备列表与只读首选 endpoint 测试输出 |
| `device-list-repeat5-rc11.log` | 列表/设备/录制专项 `-count=5` 通过（约 5.9 s） |
| `audio-sfu-smoke-rc11-mic-only.json/.log` | 本地 SFU 仅麦克风 4/4（模拟麦克风 30 帧）；不启动 LoopbackCapture，未连生产；使用当前源码构建的本地 server |
| `build-rc11.log`（已脱敏） | 0.2.0-rc.11 构建（16.3 s，18 文件；Go 测试通过） |
| `verify-rc11.log` | 目录 + ZIP 审计 `ok:true`（18 文件，版本 0.2.0-rc.11） |

## 产物哈希

- ZIP：87,656,830 字节，SHA-256 `10528b347e0e0f91f119eb23f277eefdc4015c5b39af01c0b20cca6fef394b32`
- 源码树：`31b17ed21621eb4b7fd63edfa88d372670c041d76a0504c09021396ce2f804a4`
- `SoundCore.exe`：14,249,984 字节，SHA-256 `7c19c97929afbbf0f81231933c7cfeb32716749603925f2d28072991f6281ec0`
- `SoundIsle.exe`：64,000 字节，SHA-256 `cc8255831c6b0b23bc3fe0323cd0db3ecea4aca1fcfff501d7f82874de774690`
- `LoopbackCapture.exe`：48,128 字节，SHA-256 `5fefbac340d7ec852e583310a0c8ab4323a6002baa794c806adfbbffe6adad8c`

## 关键结果

- Go 主循环约每 2 秒只读枚举 WinMM 设备并生成 `deviceSnapshot`；名称或稳定 endpoint 键变化才重发 `devices`（新增可选 `inputKeys/outputKeys`，旧字段不变）。
- 快照单测覆盖输入/输出名称、键、长度变化检测；本机只读设备列表测试通过（名称/键并行、默认空键、具体设备键非空、`ep:` 键与 endpoint 查询一致），未打开或切换真实设备。
- C# 的 `devices` 处理改为清空重建，并用上一次事件的稳定键在新列表中保留当前显式选择；设备消失时选择回到系统默认。H6 的重复追加/强制归零修复。
- 离线测试、vet、C# 编译、构建、18 文件包审计、codec/helper 自检、本地 SFU mic-only 4/4 均通过。
- 完整系统声音冒烟因本机 Chrome 通话活跃按隐私约束跳过；rc.11 未改系统声音路径。

## 未验证 / 风险

真实 USB/蓝牙热插拔界面刷新、序号移动时选择保持、设置面板打开时刷新、核心 500 ms 轮询与 2 s 列表刷新竞态均未真机验收；C# 选择逻辑只经编译/静态检查。列表延迟约 2 s、endpoint 不可解析时回退 `idx:` 键、旧 UI + 新 core 混装仍会重复追加（需同包）、显式回退不自动切回、AGC 真实听感、WASAPI/立体声/30 分钟长稳仍未完成；详见 rc.11 文档 §5 与 rc.10/rc.9 文档。
