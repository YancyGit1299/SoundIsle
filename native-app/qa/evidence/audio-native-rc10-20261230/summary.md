# 原生音频 rc.10（0.2.0-rc.10）AGC 选项验证摘要

日期：2026-12-30（北京时间）。分支 `test/native-audio-rc10`（基于 rc.9 `9c38b65`）。完整说明、实现、数值与风险见 [rc.10 AGC 记录](../../../docs/native-audio-rc10-agc-20261230.md)。

## 本目录证据

| 文件 | 内容 |
|---|---|
| `go-test-rc10.log` | `GOPROXY=off go test -tags soundnative -count=1 ./...` 通过（约 3.9 s，177 个顶层测试） |
| `go-vet-rc10.log` | `go vet -tags soundnative ./...` 通过 |
| `agc-tests-rc10.log` | AGC 合成对比、实时切换、设备重开保持、settings 路径等专项输出（含 AGC 关/开数值） |
| `agc-repeat5-rc10.log` | AGC/录制专项 `-count=5` 通过（约 2.1 s） |
| `audio-sfu-smoke-rc10-mic-only.json/.log` | 本地 SFU 仅麦克风 4/4（模拟麦克风 30 帧）；不启动 LoopbackCapture，未连生产；使用当前源码构建的本地 server |
| `build-rc10.log`（已脱敏） | 0.2.0-rc.10 构建（15.9 s，18 文件；Go 测试通过） |
| `verify-rc10.log` | 目录 + ZIP 审计 `ok:true`（18 文件，版本 0.2.0-rc.10） |

## 产物哈希

- ZIP：87,654,801 字节，SHA-256 `039d724ef833990237319f672869404d04da37e64fbde485d41b3c018d06e51e`
- 源码树：`a16491a68199988e29e820a8e46ecc334481fc7742248135aee96fcdfb849127`
- `SoundCore.exe`：14,246,400 字节，SHA-256 `69e5883e7fbe764ab609eb6d7cb78ab5827790fda7c74cf2c07a77c0db9f8f75`
- `SoundIsle.exe`：63,488 字节，SHA-256 `ed375bf66f2690d72d3d2c42e308f675b05cffc4bbd73aea15ee357424d0726c`
- `LoopbackCapture.exe`：48,128 字节，SHA-256 `503c2df99437267b881da496044536ffeb9b57b59f631df283878395d9509f`

## 关键结果

- AGC 默认关闭；关闭时预处理器增益 0.000 dB、合成安静语音稳态漂移 0.24 dB。
- 开启 AGC 后 3 s 合成安静语音：AGC 增益 8.59 dB，稳态电平相对关闭时 +8.54 dB；关闭后增益回到 0 dB。
- 原生记录层：启动时应用当前 AGC；开麦中切换只调用 `SetAGC`，不重建编码器/回声会话；设备失败重开后保持开启；settings 路径写入 `agc` 不影响 gain/gate/hold。
- 离线测试、vet、C# 编译、构建、18 文件包审计、codec/helper 自检、本地 SFU mic-only 4/4 均通过。
- 完整系统声音冒烟因本机 Chrome 通话活跃按隐私约束跳过；rc.10 未改系统声音路径。

## 未验证 / 风险

真实麦克风/房间中的 AGC 底噪与泵动听感、切换瞬态、真实设备恢复（默认切换/USB 蓝牙拔插）、真实房间 AEC、WASAPI/立体声/设备列表刷新/30 分钟长稳均未真机验收；AGC 仅当前会话有效、重启恢复默认关闭。详见 rc.10 文档 §5 与 rc.9 文档 §5–§6。
