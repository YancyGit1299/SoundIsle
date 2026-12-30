# 原生音频 rc.10：可选 SpeexDSP AGC（默认关闭）与实时切换

日期：2026-12-30（北京时间）。分支：`test/native-audio-rc10`（基于 rc.9 `9c38b65`）；测试版本：**0.2.0-rc.10**。本轮在 rc.9 设备恢复基础上，把此前已有接口但未接入应用的 **SpeexDSP AGC** 做成用户可切换的实验选项（默认关闭），并验证默认关闭无行为变化、开启后合成语音增益、实时切换与设备重开后的保持。未改 SFU/信令、混音、AEC/NS、抖动、FEC/DTX、系统声音、设备恢复策略或包文件白名单。

## 1. 交付与哈希

| 项 | 结果 |
|---|---|
| 版本 | `0.2.0-rc.10` |
| 便携包 | `qa/dist/SoundIsle-Windows-x64-portable-0.2.0-rc.10.zip`，**87,654,801 字节**，SHA-256 `039d724ef833990237319f672869404d04da37e64fbde485d41b3c018d06e51e` |
| 源码树 SHA-256 | `a16491a68199988e29e820a8e46ecc334481fc7742248135aee96fcdfb849127` |
| `SoundCore.exe` | 14,246,400 字节，SHA-256 `69e5883e7fbe764ab609eb6d7cb78ab5827790fda7c74cf2c07a77c0db9f8f75` |
| `SoundIsle.exe` | 63,488 字节，SHA-256 `ed375bf66f2690d72d3d2c42e308f675b05cffc4bbd73aea15ee357424d0726c` |
| `LoopbackCapture.exe` | 48,128 字节，SHA-256 `503c2df99437267b881da496044536ffeb9b57b59f631df283878395d9509f` |
| 包内容 | 18 文件（与 rc.7–rc.9 相同白名单，含 `SPEEXDSP-LICENSE.txt`、`THIRD_PARTY.txt`）；目录 + ZIP 审计 `ok:true`，`VERSION == 0.2.0-rc.10` |
| 离线测试 | `GOPROXY=off go test -tags soundnative -count=1 ./...` 通过（约 3.9 s，**177 个顶层测试**）；`go vet` 通过 |
| 构建 | `python -X utf8 native/build_native.py --tests` 成功（15.9 s，2026-12-30 08:38:34 北京时间，18 文件） |
| 运行时自检 | 包内 `SoundCore.exe --codec-test` 退出 0；`LoopbackCapture.exe --check-support` → `supported build=26300 min=20348` |
| 本地 SFU 冒烟 | 新包 + 当前源码本地 127.0.0.1 SFU，`--mic-only` **4/4 PASS**（模拟麦克风 30 帧）；完整系统声音捕获因本机 Chrome 通话活跃按隐私约束跳过（rc.10 未改系统声音路径；rc.7 完整 7/7） |
| 证据 | `native-app/qa/evidence/audio-native-rc10-20261230/`（本地日志与脱敏摘要） |

## 2. 背景与取舍

- rc.7 接入 SpeexDSP 1.2.1 时已有 `Config.AGC` 与 `echoProcessor.SetAGC()`，但应用为了不让 Speex AGC 与自有 **预增益（0–400%）+ −18dBFS/3:1 压缩 + 0.9 软限幅** 叠加造成泵动/抬高底噪，默认保持关闭；此前目标中的“AGC”仅停留在可调用接口与单元测试。
- rc.10 将该能力变成用户可见的 **“自动增益 AGC（实验，默认关）”** 复选框：
  - 默认关闭：构造 `newEchoProcessorWithAGC(false)`，与 rc.9 路径一致；关闭状态下 `SetAGC(false)` 是 no-op，不重建预处理器。
  - 开启：AGC 在 AEC/NS 之后、70Hz 高通/预增益/压缩/限幅之前运行（由 SpeexDSP 预处理器完成），缓慢提升小音量；仍保留用户手动增益与压缩/限幅，因此说明中明确可能抬高底噪/泵动。
  - 仅作用于麦克风发送链；耳返仍是 raw/3 直通，`--simulate` 不创建 AEC/AGC，系统声音不使用它。
- 之所以默认关而不是默认开：真实房间/真实麦克风尚未验收，AGC 对底噪、呼吸声、环境声的放大无法用合成测试保证；默认关可保证 rc.9 已有行为不被改变，需要时用户可主动对比开启效果。

## 3. 实现

### 3.1 DSP

- `native-app/app/audio_echo.go`：
  - 新增 `newEchoProcessorWithAGC(agc bool)`，在创建 `echo.Canceller` 时用同一 AGC 设置创建 `preprocess.Preprocessor`，并把 `agc` 字段置为真实状态；`newEchoProcessor()` 等价于 `newEchoProcessorWithAGC(false)`，保持旧 API/测试语义。
  - `SetAGC(enabled)` 保留原有行为：同一 canceller、重建预处理器（噪声估计重新适应）、同值 no-op；用于通话中实时切换。
  - `AGC` 在 SpeexDSP 预处理器中作用于 AEC/NS 之后；SpeexDSP 负责目标增益与慢速升降，应用不额外增加 AGC 参数或 UI 幅度控制。
- `native-app/app/audio_native_windows.go`：
  - `record` 创建回声处理器时读取 `n.agc.Load()`（默认 false）。
  - 对实现了可选 `agcSetter`（`SetAGC(bool) error`）的会话，在 setup 后同步当前设置（对生产构造器为同值 no-op；也便于测试注入）；录制循环每个捕获帧检查设置变化，变化时调用 `SetAGC`，失败只提示一次并保持原设置。
  - 实时切换不会重建 `echoProcessor`/编码器/micChain，也不会重置 AEC canceller；只重置预处理器噪声估计（`SetAGC` 的既有语义）。
  - 设备自动重开时 `setup()` 用当前 `n.agc` 新建处理器，因此勾选在重开/重连后保持；关麦/离开仍按原有生命周期关闭并释放。
- `native-app/app/client_native_windows.go`：`op` 增加 `AGC bool`；`nativeCall.agc atomic.Bool`；`settings` 消息写入 `n.agc`（不影响同一消息的 gain/gate/input/output/hold）。
- `native-app/native/SoundIsle.cs`：
  - 设置面板新增复选框“自动增益 AGC（实验，默认关）”，位于麦克风增益/门限标签右侧、按住右 Ctrl 选项上方；`Apply()` 发送 `agc=agc.Checked`；`CheckedChanged` 立即 `Apply()`，因此通话中勾选/取消会在下一个捕获帧生效。
  - 提示文案补充“AGC 为实验选项”和“AGC 默认关，可能抬高底噪”；设置面板布局其余不变。

### 3.2 兼容性

- 旧版 core 不认识 `agc` 字段会忽略；旧版 UI 不发 `agc` 时 Go 侧默认 false。发布包内 `SoundIsle.exe` 与 `SoundCore.exe` 必须同包使用。
- 未改 `controls` 字段、设备恢复协议或 SFU/房间/信令；未改 18 文件白名单、许可与包结构。
- `--simulate` 冒烟不经过 AEC/AGC；本地 SFU 仅麦克风冒烟验证控制/数据通路未回归。

## 4. 验证

### 4.1 自动化与实测数值

- `GOPROXY=off go test -tags soundnative -count=1 ./...`：**PASS**（约 3.9 s，177 个顶层测试）；`go vet`：**PASS**；`gofmt -l` 无输出。
- 新增/更新的 AGC 专项测试（`audio_echo_test.go`、`audio_devices_windows_test.go`、`audio_system_test.go`）：
  - `TestEchoProcessorAGCDefaultOff`：默认/关闭 AGC 时预处理器报告增益 **0.000 dB**，安静信号两窗口漂移 **0.24 dB**（阈值 ≤1.5 dB）；`newEchoProcessorWithAGC(true)` 后 3 s 合成安静语音（约 −37 dBFS + 0.002 噪声）增益 **8.59 dB**，相对 AGC 关闭的稳态电平 **+8.54 dB**，开启后自身电平提升 **+2.95 dB**；`SetAGC(false)` 后增益回到 0 dB，同值 no-op、关闭后错误路径等旧断言继续通过。
  - `TestRecordAppliesInitialAndLiveAGCToggle`：启动时 `n.agc=true` 会应用到回声会话；开麦中把 `n.agc` 依次切到 false、true 时，下一次捕获帧调用 `SetAGC`，且 `encOpen`/`echoOpen` 仍为 1（不重建编码器/AEC）；取消后旧会话正常关闭。
  - `TestRecordRebuildsPipelineOnDeviceFailureAndPreservesSettings`（已扩展）：`n.agc=true` 时首会话应用 AGC；模拟输入设备失败后重建，第二会话再次以 true 应用；gain/gate/hold 及 AGC 均保持。
  - `TestNativeSettingsAGC`：AGC 默认 false；settings 消息可置 true/false，且不影响同条消息的 volume/gate/hold；`TestNativeGainAndMemberVolumeClamp` 继续通过。
  - AGC 专项 `-count=5` 通过（约 2.1 s）。
- C# 独立编译 `csc /target:winexe /platform:x64 ... SoundIsle.cs` 退出 0；完整构建也成功。
- 构建：15.9 s；18 文件；`verify_package.py` 目录+ZIP `ok:true`；`SoundCore --codec-test` 退出 0；`LoopbackCapture --check-support` 支持本机 Win11。
- 本地 SFU：`--mic-only` **4/4**（两个 headless 客户端、模拟麦克风开启、观看端解码 30 帧、系统声音跳过）；当前源码构建的本地 server，未连接生产。
- 完整系统声音 SFU 冒烟因本机 Chrome 通话活跃**未运行**；rc.10 未改系统声音/helper（rc.7 完整 7/7 为历史参考）。

> 上述合成测试证明 SpeexDSP AGC 在受控安静语音下确实提升电平且默认关闭时不改变链路；**不代表**真实麦克风、真实噪声环境或真实房间的主观听感。

## 5. 未验证 / 风险

- **真实听感未验收**：AGC 在真实麦克风/房间的噪声提升、泵动、呼吸声/键盘声放大、与手动增益/压缩/限幅叠加的主观效果均未测试；建议耳机环境先关闭/开启对比，并记录设备类型与现象。
- **默认关**：如果用户希望默认自动增益，需要真机对比后再决定是否调整默认值；当前保守默认不改变 rc.9 行为。
- **实时切换瞬态**：`SetAGC` 切换会重建预处理器，约短时重新适应噪声估计；合成测试未覆盖切换瞬间的主观听感。
- **UI 状态不持久化**：勾选状态仅当前应用会话有效，重启/重新打开应用恢复默认关闭；与现有增益/门限等设置不落盘的行为一致。
- **旧包/旧 core 混装**：旧 core 忽略 `agc`；必须使用同包 `SoundIsle.exe` + `SoundCore.exe`。
- 设备恢复的真实动态验收（默认切换/USB/蓝牙拔插）、WASAPI、端到端立体声、设备列表刷新/稳定 endpoint、30 分钟长稳仍未完成（详见 rc.9 文档 §5–§6）；本轮未改这些模块。

## 6. 版本与回退

- 分支 `test/native-audio-rc10`，标签 `native-0.2.0-rc.10`；rc.9 标签/包与 `qa/dist/previous-0.2.0-rc.9/` 保留。
- 回退 rc.9：`release/SoundIsle-Windows-x64-portable-0.2.0-rc.9.zip`、`qa/dist/previous-0.2.0-rc.9/` 或 Git 标签 `native-0.2.0-rc.9`（87,653,270 B，SHA-256 `bd9a6a5a…`；不含 AGC 选项）。
- 基线更早版本：`native-0.2.0-rc.8`（FEC/DTX）、`native-0.2.0-rc.7`（AEC/NS/限幅/抖动）、`native-rc6-good-20261230`/`good-20261230`（`a03a39e`）；网页测试版 `web-v15-audio-beta1` 仍独立保留。
- 下一阶段建议：先用真实麦克风做 AGC 关/开对比；继续完成 rc.9 真机 D1–D8 验收；再评估 WASAPI、设备列表刷新/稳定 ID（H6）、立体声与 30 分钟长稳。
