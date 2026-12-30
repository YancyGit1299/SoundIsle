# 原生音频 rc.14（0.2.0-rc.14）验证加强摘要

日期：2026-12-30（北京时间）。分支 `test/native-audio-rc14`（基于 rc.13 `e8adb9e`）。完整说明、C# 单测范围、AGC 全链数值与风险见 [rc.14 验证加强记录](../../../docs/native-audio-rc14-verification-hardening-20261230.md)。

## 本目录证据

| 文件 | 内容 |
|---|---|
| `go-test-rc14.log` | `GOPROXY=off go test -tags soundnative -count=1 ./...` 通过（约 4.2 s，190 个顶层测试） |
| `go-vet-rc14.log` | `go vet -tags soundnative ./...` 通过 |
| `verification-tests-rc14.log` | AGC 处理器与全发送链、JSON 协议解码、settings/retryRoute 等专项输出（含全链数值） |
| `verification-repeat5-rc14.log` | 新增/重点验证测试 `-count=5` 通过（约 1.9 s） |
| `csharp-device-routing.log` / `.json` | 纯 C# 设备选择/意图/重试逻辑测试：`checks=39, failures=0`（无窗口、无音频设备） |
| `audio-sfu-smoke-rc14-mic-only.json/.log` | 本地 SFU 仅麦克风 4/4（30 帧）；不启动 LoopbackCapture，未连生产；当前源码构建的本地 server |
| `build-rc14.log`（已脱敏） | 0.2.0-rc.14 构建（15.9 s，18 文件；Go 测试通过） |
| `verify-rc14.log` | 目录 + ZIP 审计 `ok:true`（18 文件，版本 0.2.0-rc.14） |

## 产物哈希

- ZIP：87,658,430 字节，SHA-256 `19e55c84c395c7edf49d6d94c12db17ba963e7eebc95fe3c413d854223c6acb9`
- 源码树：`e824c5d0cbaf6c90f79d1e2aa5d73deaf8b3a0d7913ef7622ac05a002adce08d`
- `SoundCore.exe`：14,253,056 字节，SHA-256 `f54cb5ad09d4be43acf69f3553f04108b7bdadb88c304272322a32cd8e0f083d`（与 rc.13 相同）
- `SoundIsle.exe`：64,512 字节，SHA-256 `fdc1a1d294bf978c7646382f9972be28e13459187b2b7c7527ef1b437f522150`
- `LoopbackCapture.exe`：48,128 字节，SHA-256 `e5c8d070d22a805aa080035d2f8e9767359fd119e608bd15790f3e64f6184967`

## 关键结果

- C# 设备路由逻辑抽为 `native/DeviceRouting.cs`；`SoundIsle.cs` 调用同一纯函数；`qa/test_device_routing.py` 编译并运行 `qa/DeviceRoutingTests.cs`，**39 项检查全部通过**（稳定键移动、设备消失回默认、`idx:` 不跨刷新、旧 core 保留序号、pending 意图、重试目标、完整拔出/回插/重试场景）。
- Go JSON 协议解码测试：C# 实际小写字段（`agc`、`retryRoute`）经 `encoding/json` → `op` → `handle` 正确生效，补齐协议层空白。
- AGC 全发送链（3 s 合成安静语音/纯噪声，真实 SpeexDSP + micChain）：
  - 关：语音后段 RMS 230.24，峰值 1542；开：RMS 615.20，峰值 3805，AGC 增益 8.59 dB；
  - 语音开 vs 关 +8.54 dB（自身早→晚 +2.96 dB）；纯噪声（门 −65）开 vs 关 +10.79 dB（增益 10.80 dB，峰值 74 → 172）；无削波。
  - 说明 AGC 提升小音量同时放大底噪，默认关闭合理；非真实麦克风结论。
- 离线测试（190 个顶层测试）、vet、C# 编译、C# 39 项逻辑测试、构建、18 文件包审计、codec/helper 自检、本地 SFU mic-only 4/4 均通过。
- rc.14 无音频/设备行为变更；因 `SoundIsle.exe` 重新编译（含 `DeviceRouting.cs`）重建发布包。完整系统声音冒烟因隐私未运行。

## 未验证 / 风险

C# 纯逻辑测试不覆盖 WinForms 事件/控件/实际点击；真实设备拔插/重试/列表刷新、AGC 真实听感、默认切换、真实房间 AEC、30 分钟长稳、WASAPI/立体声仍未验收；完整系统声音冒烟仍待无通话窗口补跑；旧 UI+新 core 需同包；其他残余同 rc.13 文档 §5。
