# 原生音频 rc.14：验证加强（C# 设备路由单测、JSON 协议解码、AGC 全发送链测量）

日期：2026-12-30（北京时间）。分支：`test/native-audio-rc14`（基于 rc.13 `e8adb9e`）；测试版本：**0.2.0-rc.14**。本轮**不改变音频行为/策略**，只做可自动验证性与证据补强：

1. 把 rc.11–rc.13 中只能“编译/静态检查”的 C# 设备列表选择、pending 意图与重试目标逻辑抽成纯函数 `native/DeviceRouting.cs`，`SoundIsle.cs` 调用它；新增无窗口、无硬件的 C# 控制台测试（39 项检查）及 Python 运行器。
2. 新增 Go 侧 JSON 协议解码测试：用 `SoundIsle.cs` 实际发送的小写 JSON（`agc`、`retryRoute`）走 `encoding/json` → `op` → `handle`，补上此前只直接构造 `op` 的缺口。
3. 新增 AGC 全发送链测量：同一合成安静语音/纯噪声经过真实 SpeexDSP AGC（开/关）+ `micChain`（高通、100% 预增益、压缩、限幅、静音门）后，量化用户实际听到的发送电平与底噪代价。
4. 重新构建/审计/发布 rc.14 包（`SoundIsle.exe` 现由 `SoundIsle.cs` + `DeviceRouting.cs` 编译；`SoundCore.exe` 字节与 rc.13 相同）。QA 完整系统声音冒烟仍因会采到活跃 Chrome 通话音频而未运行。

未改 SFU/信令、混音/限幅、AEC/NS、AGC 参数、抖动/FEC/DTX、设备恢复/列表/重试策略、系统声音或 18 文件白名单。

## 1. 交付与哈希

| 项 | 结果 |
|---|---|
| 版本 | `0.2.0-rc.14` |
| 便携包 | `qa/dist/SoundIsle-Windows-x64-portable-0.2.0-rc.14.zip`，**87,658,430 字节**，SHA-256 `19e55c84c395c7edf49d6d94c12db17ba963e7eebc95fe3c413d854223c6acb9` |
| 源码树 SHA-256 | `e824c5d0cbaf6c90f79d1e2aa5d73deaf8b3a0d7913ef7622ac05a002adce08d` |
| `SoundCore.exe` | 14,253,056 字节，SHA-256 `f54cb5ad09d4be43acf69f3553f04108b7bdadb88c304272322a32cd8e0f083d`（与 rc.13 相同） |
| `SoundIsle.exe` | 64,512 字节，SHA-256 `fdc1a1d294bf978c7646382f9972be28e13459187b2b7c7527ef1b437f522150` |
| `LoopbackCapture.exe` | 48,128 字节，SHA-256 `e5c8d070d22a805aa080035d2f8e9767359fd119e608bd15790f3e64f6184967` |
| 包内容 | 18 文件（白名单/许可与 rc.7–rc.13 相同）；目录 + ZIP 审计 `ok:true`，`VERSION == 0.2.0-rc.14` |
| Go 测试 | `GOPROXY=off go test -tags soundnative -count=1 ./...` 通过（约 4.2 s，**190 个顶层测试**）；`go vet` 通过 |
| C# 逻辑测试 | `python -X utf8 qa/test_device_routing.py` → `{"checks":39,"failures":0}`，退出 0 |
| 构建 | `python -X utf8 native/build_native.py --tests` 成功（15.9 s，2026-12-30 09:03:55 北京时间，18 文件） |
| 运行时自检 | `SoundCore.exe --codec-test` 退出 0；`LoopbackCapture.exe --check-support` → `supported build=26300 min=20348` |
| 本地 SFU 冒烟 | 新包 + 当前源码本地 server，`--mic-only` **4/4 PASS**（30 帧；系统声音跳过） |
| 证据 | `native-app/qa/evidence/audio-native-rc14-20261230/` |

## 2. C# 设备路由纯逻辑与自动测试

### 2.1 抽取

新增 `native-app/native/DeviceRouting.cs`（无 WinForms 依赖、C# 5 兼容），包含：

- `IsStableKey(key)`：仅 `ep:` 前缀视为可跨列表保持的稳定键。
- `KeyIndex(keys, key)`：在当前键数组中找稳定 key；`idx:`/空/null/缺失返回 -1。
- `ResolveSelection(oldKeys, oldIndex, newKeys, newCount)`：
  - `newKeys == null`（旧 core 无键）：旧序号仍有效则保留，否则 0；列表空返回 -1。
  - 新 core：旧选择为稳定 `ep:` key 时在新列表定位（序号可移动）；缺失、`idx:`、默认或旧键缺失均回 0。**`idx:` 永不跨刷新匹配**。
- `IntentKey(keys, selectedIndex)`：记住用户明确选择的稳定 key；选择默认/`idx:`/越界返回空。
- `RetryTarget(currentKeys, pendingKey)`：在刷新后的列表中定位 remembered 稳定设备；不存在/非稳定返回 -1。

`SoundIsle.cs` 的 devices 处理、选择事件记忆和“重试设备”按钮全部改为调用这些函数；UI 行为与 rc.13 等价（清空重建、按键保留选择、默认时找回 pending、Apply/retryRoute 时序不变）。`native/build_native.py` 的源码身份列表与 csc 输入加入 `DeviceRouting.cs`。

### 2.2 C# 测试

- `native-app/qa/DeviceRoutingTests.cs`：无窗口控制台测试，覆盖 39 项检查：
  - 稳定键随设备移动（ep:a/b 换位、不保留旧序号）；
  - 设备消失回默认、初始/无选择回默认、空列表返回 -1；
  - `idx:` 即使值相同也不跨刷新匹配；
  - 旧 core 无键保留旧序号、越界回默认；
  - `KeyIndex`/`IsStableKey` 的稳定/非稳定/null 边界；
  - `IntentKey`：显式稳定键记忆，默认/idx:/越界清空；
  - `RetryTarget`：设备重现后找到新序号，缺失/idx:/空返回 -1；
  - 组合场景：拔出 → 列表回默认但 pending 保留 → 插回后 retry 找到新序号；不点重试则保持默认。
- `native-app/qa/test_device_routing.py`：用 .NET Framework 4.x csc 编译 `DeviceRouting.cs + DeviceRoutingTests.cs` 到临时 exe 并运行，解析 `{"checks":39,"failures":0}`，可 `--out` 写 JSON；不启动窗口、不打开音频设备、不联网。
- 结果：**39/39 通过**，证据 `csharp-device-routing.log` / `.json`。
- 边界：这验证的是纯选择/意图算法，不覆盖 WinForms 事件绑定、实际控件渲染或用户点击；真实界面/热插拔仍需真机验收。

## 3. JSON 协议解码测试

`native-app/app/audio_system_test.go` 新增 `TestNativeControlJSONDecoding`：

- 用 C# 实际写出的字段大小写解码：
  `{"t":"settings","volume":250,"gate":-35,"input":2,"output":-1,"agc":true,"value":true}`
  → `op` 字段全部正确 → 经真实 `handle` 后 `gain=250/threshold=-35/input=2/output=-1/hold=true/agc=true`。
- `{"t":"retryRoute"}` → `op.T=retryRoute` → `handle` 令 `inputRetry/outputRetry` 各 +1。
- 补上此前 `TestNativeSettingsAGC`/`TestNativeRetryRouteCommand` 直接构造 `op`、未覆盖 C#→JSON→Go 字段名的空白；不启动 UI。

## 4. AGC 全发送链测量

`TestAGCFullTransmitChainSpeechAndNoise`（`audio_mic_test.go`）：

- 同一 3 s 合成安静语音（约 −37 dBFS + 0.002 噪声）和纯噪声，分别经过真实 `newEchoProcessorWithAGC(false/true)` + `micChain`（高通、100% 预增益、压缩、限幅、静音门 −48 dB；纯噪声测试用门 −65 保持开启），测量 2.4–2.8 s 输出 RMS 与峰值。
- 结果（合成、非真实麦克风）：
  - AGC 关：语音后段 RMS **230.24**，峰值 **1542**；
  - AGC 开：语音后段 RMS **615.20**，峰值 **3805**，AGC 增益 **8.59 dB**；
  - 全链 AGC 开 vs 关：语音后段 **+8.54 dB**（自身 0.4–0.8 s → 2.4–2.8 s 提升 **+2.96 dB**）；
  - 纯噪声（门 −65）：AGC 开 vs 关后段 **+10.79 dB**（AGC 增益 10.80 dB；峰值 74 → 172）；
  - 均未触顶/硬削波（峰值远低于 32767）。
- 结论：AGC 在完整链路上保留了约 8.5 dB 的小音量提升，但**同样放大约 10.8 dB 的底噪**；这解释了为何保持默认关闭、只作为实验选项，并建议真实麦克风环境先关/开对比后再决定是否启用。
- 注意：该测试不代表真实房间/真实麦克风听感；无 AGC 参数/默认值改动。

## 5. 验证与其他改动

- `GOPROXY=off go test -tags soundnative -count=1 ./...`：**PASS**（约 4.2 s，190 个顶层测试）；`go vet`：**PASS**；`gofmt -l` 无输出。
- 新增/重点测试 `-count=5` 通过（约 1.9 s）。
- C# 独立 csc 编译（`DeviceRouting.cs + SoundIsle.cs`）退出 0；构建脚本通过 `py_compile`；完整构建 15.9 s、18 文件。
- 包审计 `verify_package.py` 目录+ZIP `ok:true`；`SoundCore --codec-test` 退出 0；`LoopbackCapture --check-support` 支持本机 Win11。
- 本地 SFU：当前源码构建的本地 server + 新包 `--mic-only` **4/4**（30 帧；不启动 LoopbackCapture）；未连接生产。
- 完整系统声音 SFU 冒烟因完整模式会采到其他应用（含活跃 Chrome 通话）音频而**未运行**；`--mic-only` 合法。
- 音频/设备行为与 rc.13 相同；本版因 `SoundIsle.exe` 重新编译（含 `DeviceRouting.cs`）而重建发布包。使用说明版本标签更新为 rc.14。

## 6. 未验证 / 风险

- C# 测试只覆盖纯逻辑；WinForms 控件事件（`SelectionChangeCommitted`、按钮点击、`Items` 清空重建）仍未实际点击/自动化，真实设备“拔出>2s→列表回默认→插回→重试恢复”仍待真机验收。
- AGC 全链数值来自合成信号；真实麦克风/房间的底噪、泵动、切换瞬态与主观听感未验收，默认关闭不变。
- 真实 USB/蓝牙热插拔、序号复用、默认切换、真实房间 AEC、30 分钟长稳、WASAPI、端到端立体声未验收；完整系统声音 SFU 冒烟仍待无通话窗口补跑。
- 旧 UI + 新 core 混装仍会触发 rc.11 的重复追加（需同包）；旧 core + 新 UI 时按钮无效、无键保留旧序号。
- 其他残余同 rc.13 文档 §5（显式映射有效但打开/写入/采集失败时重试不退避回默认、`idx:` 不跨列表恢复、提示区仅最新一条等）。

## 7. 版本与回退

- 分支 `test/native-audio-rc14`，标签 `native-0.2.0-rc.14`；rc.13 标签/包与 `qa/dist/previous-0.2.0-rc.13/` 保留。
- 回退 rc.13：`release/SoundIsle-Windows-x64-portable-0.2.0-rc.13.zip`、`qa/dist/previous-0.2.0-rc.13/` 或 Git 标签 `native-0.2.0-rc.13`（功能相同，无 `DeviceRouting.cs` 抽取/C# 单测/AGC 全链测试）。
- 更早：rc.12–rc.7 与网页测试版 `web-v15-audio-beta1` 均保留。
- 下一阶段：真机验收 rc.13/rc.14 设备恢复/重试/列表刷新与 AGC 听感；无通话窗口补完整系统声音冒烟；再评估 WASAPI/`IMMNotificationClient`、端到端立体声与 30 分钟长稳；网页测试版仍待部署入口。
