# 原生音频 rc.12（0.2.0-rc.12）“重试设备”动作验证摘要

日期：2026-12-30（北京时间）。分支 `test/native-audio-rc12`（基于 rc.11 `ae5eedd`）。完整说明、实现、真机验收清单与风险见 [rc.12 重试设备记录](../../../docs/native-audio-rc12-device-retry-20261230.md)。

## 本目录证据

| 文件 | 内容 |
|---|---|
| `go-test-rc12.log` | `GOPROXY=off go test -tags soundnative -count=1 ./...` 通过（约 3.9 s，182 个顶层测试） |
| `go-vet-rc12.log` | `go vet -tags soundnative ./...` 通过 |
| `retry-tests-rc12.log` | 输出/输入显式回退后重试、退避中重试、retryRoute 命令、列表快照/只读枚举/首选查询测试输出 |
| `retry-repeat5-rc12.log` | 重试/设备/录制专项 `-count=5` 通过（约 4.6 s） |
| `audio-sfu-smoke-rc12-mic-only.json/.log` | 本地 SFU 仅麦克风 4/4（模拟麦克风 30 帧）；不启动 LoopbackCapture，未连生产；当前源码构建的本地 server |
| `build-rc12.log`（已脱敏） | 0.2.0-rc.12 构建（16.5 s，18 文件；Go 测试通过） |
| `verify-rc12.log` | 目录 + ZIP 审计 `ok:true`（18 文件，版本 0.2.0-rc.12） |

## 产物哈希

- ZIP：87,657,496 字节，SHA-256 `095ae7105d2de7d741b67e78e0bdbaae7a2a66ae4e60a8d25ae6bd4e1abfb259`
- 源码树：`c014c2ce287a1fecbd5c4145a5b14440572fbe927913bf9cd4969f3c4d393c8f`
- `SoundCore.exe`：14,252,544 字节，SHA-256 `cc041f4dd16c889e01b7ff99673dfe145411f07accbdc5111214cf3f9cfc30df`
- `SoundIsle.exe`：64,000 字节，SHA-256 `96f6064e0cb5bb391fcf3e5b5b35cde1deac4a6e25c49d9707e96f437360fc64`
- `LoopbackCapture.exe`：48,128 字节，SHA-256 `94bf44779a0d3e5b3a93927d426271273c62cff8d59631916fa604688f4016be`

## 关键结果

- 设置面板标题行新增“重试设备”；点击先 Apply 再发 `retryRoute`；Go 主循环令 `inputRetry/outputRetry` 代际各 +1；两个引擎仅代际变化时 `forceRetry`。
- 输出：显式回退后恢复 endpoint + 重试 → 清除 fallback/失败/退避、释放旧句柄、立即重开所选；首帧提示“已切换到所选输出设备”。退避中重试立即打开默认并提示“已切换到系统默认输出设备”。
- 输入：显式回退后重试 → 清理并重开所选麦克风，首块提示“已切换到所选麦克风”；退避中重试立即打开并送达首块。
- `retryRoute` 不改 gain/gate/agc 等设置；正常 500 ms 轮询仍不会自动跳回（仅显式按钮触发）。
- 离线测试、vet、C# 编译、构建、18 文件包审计、codec/helper 自检、本地 SFU mic-only 4/4 均通过；完整系统声音冒烟因本机 Chrome 通话活跃跳过。

## 未验证 / 风险

“重试设备”按钮未启动窗口实际点击，C# 仅编译/静态检查；真实设备回退后重试、退避中重试、设备仍不可用时提示、耳返重试与按钮界面观感均需真机验收；空闲时重试只清状态不立即打开，输入未运行时按钮不产生额外动作（下次开麦正常打开当前选择）；旧 core 忽略 `retryRoute`（需同包）；真实热插拔列表、AGC 真实听感、默认切换/拔插、真实房间 AEC、WASAPI/立体声/30 分钟长稳仍未验收；详见 rc.12 文档 §5 与 rc.11–rc.9 文档。
