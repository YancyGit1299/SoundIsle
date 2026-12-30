# 原生音频 rc.9（0.2.0-rc.9）设备恢复验证摘要

日期：2026-12-30（北京时间）。分支 `test/native-audio-rc9`（基于 rc.8 `be83726`）。完整说明、实现细节、真机验收清单与风险见 [rc.9 设备恢复记录](../../../docs/native-audio-rc9-device-recovery-20261230.md)。

## 本目录证据

| 文件 | 内容 |
|---|---|
| `go-test-rc9.log` | `GOPROXY=off go test -tags soundnative -count=1 ./...` 通过（约 3.9 s，175 个顶层测试） |
| `go-vet-rc9.log` | `go vet -tags soundnative ./...` 通过 |
| `device-recovery-tests-rc9.log` | 设备/录制/控制/AEC 专项 `-v` 测试输出（输出/输入恢复、退避、看门狗、回退、重建、AEC 重置、UI 状态） |
| `device-recovery-repeat5-rc9.log` | 设备专项 `-count=5` 通过（约 5.8 s） |
| `winmm-readonly-rc9.log` | 本机只读 WinMM 首选/endpoint 测试 PASS（未跳过；未打开或切换设备） |
| `audio-sfu-smoke-rc9-mic-only.json/.log` | 本地 SFU 仅麦克风 4/4（模拟麦克风 30 帧）；不启动 LoopbackCapture，未连生产 |
| `build-rc9.log`（已脱敏） | 0.2.0-rc.9 构建（16.1 s，18 文件；Go 测试通过） |
| `verify-rc9.log` | 目录 + ZIP 审计 `ok:true`（18 文件，版本 0.2.0-rc.9） |

## 产物哈希

- ZIP：87,653,270 字节，SHA-256 `bd9a6a5ace5bad02ad8a415697c711b86111592fb1115888243d798967f03384`
- 源码树：`a4f9f38bdd97003cef33c900ad8724cc7a4c30834adbd707af94f4cf8143b8e8`
- `SoundCore.exe`：14,243,328 字节，SHA-256 `1bcaa579bfaddd5d459b663fac8cdafb0aa674accc9d9f324f0eea07cf081c19`
- `SoundIsle.exe`：62,976 字节，SHA-256 `5f92346fd8b445e720dd194848d868d11739b95fbbdebf760d0dc76a00daed4b`
- `LoopbackCapture.exe`：48,128 字节，SHA-256 `dbd6809b10949316f0171d38f05c4ceb193f03e3a42a4dc6a2e35e9b5f64850a`

## 关键验证事实

- WinMM 首选设备查询改为只读 endpoint 身份；`DRV_QUERYFUNCTIONINSTANCEIDSIZE` 以 `uintptr` 接收（amd64 为 8 字节 `size_t`/`DWORD_PTR`），避免 4 字节接收导致的栈越界；本机只读测试 PASS。
- 输出/输入均实现默认跟随、显式失效回退默认（不自动切回）、250/500/1000/2000 ms 退避；**退避仅在首帧/首块成功后清零**（已覆盖“打开成功但首写/首 AddBuffer 失败”）。
- 输出队列卡死看门狗 1.5 s、输入无 `WHDR_DONE` 看门狗 1.2 s、5 s 空闲释放、8/4/40 ms 缓冲参数、AEC 80 ms 与抖动 60–140 ms 保持不变。
- 每次输出释放清空 AEC 参考环（`echoReference.Reset`）；重开输入会话重建 micChain/echoProcessor/encoder，旧实例关闭，设置与 PTT 意图保留。
- UI：`micReady/micWaiting/outputWaiting` 可选字段；区分“正在开启…”与“暂不可用，等待设备…”；通话中可切换麦克风/扬声器；回退/恢复/改选提示不会把“正在使用默认”误写成所选设备恢复；健康快照统一在 `state()` 更新，避免直接发布后漏发。
- 离线测试、vet、C# 编译、构建、18 文件包审计、codec/helper 自检、本地 SFU mic-only 4/4 均通过。
- 完整系统声音 SFU 冒烟因本机 Chrome 通话活跃按隐私约束跳过；rc.9 未改系统声音路径（rc.7 完整 7/7 为历史参考）。

## 未验证 / 风险

真实默认输出/麦克风切换、USB/蓝牙拔插、真实 `WHDR_DONE/WHDR_INQUEUE` 异常、真实房间 AEC 收敛与 30 分钟长稳均未真机动态验收（仅有假后端合成时钟测试 + 本机只读查询）。H4 残余（显式 WinMM 序号、首次映射前复用）、H6 设备列表刷新/稳定 endpoint 选择、同值重选不重试、WASAPI、端到端立体声、`IMMNotificationClient` 均未实现或未完成；提示区仅显示最新一条、停止麦克风后提示可能停留；详见 rc.9 文档 §5–§6。
