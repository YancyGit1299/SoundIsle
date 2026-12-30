# 原生音频 rc.11：设备列表热刷新、稳定 endpoint 选择保持与 H6 修复

日期：2026-12-30（北京时间）。分支：`test/native-audio-rc11`（基于 rc.10 `c5dafe2`）；测试版本：**0.2.0-rc.11**。本轮在 rc.10 AGC 选项基础上实现 rc.8 评估中 M2 的设备列表刷新（H6）与 H4 残余的部分处理：主循环约每 2 秒只读枚举 WinMM 设备，设备增删/名称或 endpoint 变化时重发可选字段 `inputKeys`/`outputKeys`；C# 清空并重建下拉框、按稳定 endpoint 键保留当前显式选择，修复原先 `Items.AddRange` 重复追加与强制重置为 0 的 H6 行为。未改路由恢复策略（仍 500 ms 首选轮询/看门狗/退避）、AGC、SFU/信令、混音/抖动/FEC/系统声音或 18 文件包白名单。

> **后续修正（rc.13）：** `idx:` 回退键不具备跨重排稳定性；rc.13 起 C# 只对 `ep:` 端点键做跨刷新匹配，并保留上次显式选择意图以支持设备重现后“重试设备”选回。本文“不会静默错路由”的表述仅适用于 endpoint 可解析（`ep:`）的场景；序号复用安全与重试身份校验见 [rc.13 记录](native-audio-rc13-device-intent-safety-20261230.md)。

## 1. 交付与哈希

| 项 | 结果 |
|---|---|
| 版本 | `0.2.0-rc.11` |
| 便携包 | `qa/dist/SoundIsle-Windows-x64-portable-0.2.0-rc.11.zip`，**87,656,830 字节**，SHA-256 `10528b347e0e0f91f119eb23f277eefdc4015c5b39af01c0b20cca6fef394b32` |
| 源码树 SHA-256 | `31b17ed21621eb4b7fd63edfa88d372670c041d76a0504c09021396ce2f804a4` |
| `SoundCore.exe` | 14,249,984 字节，SHA-256 `7c19c97929afbbf0f81231933c7cfeb32716749603925f2d28072991f6281ec0` |
| `SoundIsle.exe` | 64,000 字节，SHA-256 `cc8255831c6b0b23bc3fe0323cd0db3ecea4aca1fcfff501d7f82874de774690` |
| `LoopbackCapture.exe` | 48,128 字节，SHA-256 `5fefbac340d7ec852e583310a0c8ab4323a6002baa794c806adfbbffe6adad8c` |
| 包内容 | 18 文件（白名单/许可与 rc.7–rc.10 相同）；目录 + ZIP 审计 `ok:true`，`VERSION == 0.2.0-rc.11` |
| 离线测试 | `GOPROXY=off go test -tags soundnative -count=1 ./...` 通过（约 3.9 s，**179 个顶层测试**）；`go vet` 通过 |
| 构建 | `python -X utf8 native/build_native.py --tests` 成功（16.3 s，2026-12-30 08:42:30 北京时间，18 文件） |
| 运行时自检 | `SoundCore.exe --codec-test` 退出 0；`LoopbackCapture.exe --check-support` → `supported build=26300 min=20348` |
| 本地 SFU 冒烟 | 新包 + 当前源码本地 server，`--mic-only` **4/4 PASS**（30 帧；系统声音跳过） |
| 证据 | `native-app/qa/evidence/audio-native-rc11-20261230/` |

## 2. 背景：H6 与 H4 残余

- rc.8 评估发现 **H6**：C# 的 `devices` 处理使用 `Items.AddRange` 且不清空，收到重复事件会累积重复项并把选择强制设为 0。此前 core 只在启动时发一次 `devices`，所以问题处于潜伏状态；若直接按 M2 增加热刷新会立刻触发。
- **H4 残余**：显式设备仍以 WinMM 设备序号发给核心；热插拔可能改变序号。rc.9 的引擎已能在映射为空/变化时回退系统默认，但不会自动找新序号；设备列表也不更新，用户看不到新设备。
- rc.11 把“列表展示/选择”和“路由恢复”分开：
  - **路由恢复**（rc.9）保持每 500 ms 只读首选 endpoint + 看门狗 + 退避，不依赖设备列表。
  - **设备列表**每约 2 秒只读枚举一次；名称或稳定键变化才重发 `devices`，仅用于设置面板展示与保留选择。
- 稳定的选择键：默认项 `""`；具体设备优先 `ep:<Core Audio endpoint id>`，无法解析 endpoint 时退回 `idx:<WinMM index>`。端点键随插拔重排尽量跟随同一物理设备；`idx:` 回退不具备跨重排稳定性，属于已知限制。

## 3. 实现

### 3.1 Go：快照与 2 秒刷新

`native-app/app/audio_devices_windows.go` 新增：

- `deviceSnapshot{inputs, outputs, inputKeys, outputKeys}`：保留历史 `["系统默认设备", ...]` 名称数组，另附并行键数组。
- `deviceKeys(input, names)`：对具体设备调用既有只读 `endpointForDevice`（`DRV_QUERYFUNCTIONINSTANCEIDSIZE/ID`）；默认项空键；返回 `ep:` 或 `idx:` 键。不打开设备、不改默认。
- `currentDeviceSnapshot()`：调用 `waveNames(true/false)` 与 `deviceKeys` 生成快照。
- `snapshot.event()`：发出 `{"t":"devices","inputs":[...],"outputs":[...],"inputKeys":[...],"outputKeys":[...]}`；新字段可选，旧 UI 忽略。`snapshot.same(other)` 比较名称与键，只有真实变化才发事件。
- `audioDeviceListRefreshInterval = 2 * time.Second`。

`native-app/app/client_native_windows.go`：

- 启动时用 `currentDeviceSnapshot()` 发初始 `devices`（替代原先裸 `waveNames`），记录快照与 `lastDeviceList`。
- 35 ms 主循环每 ≥2 s 调 `currentDeviceSnapshot()`；`same` 为假时更新快照并 `emit(devices.event())`。与 500 ms 路由恢复轮询、35 ms 控制事件互相独立；设备无变化时不发事件。
- 列表枚举只在主循环进行，不在混音/采集 goroutine；读操作不影响持有 waveOut/waveIn 的句柄。

### 3.2 C#：清空重建 + 按稳定键保持选择（H6 修复）

`native-app/native/SoundIsle.cs`：

- 新增 `object[] inputKeys/outputKeys` 保存上一次设备事件的键数组。
- `case "devices":` 改为块：
  1. 读取当前 `input/output.SelectedIndex`，用**上一次**键数组取当前选中键（默认项键为 `""`）。
  2. `Items.Clear()` 后 `Items.AddRange` 重建两个下拉框（不再累积重复项）。
  3. 若事件带 `inputKeys/outputKeys`：在新键数组中查找旧选中键；找到则选到新序号（插拔导致序号移动时仍指向同一 endpoint）；找不到（设备消失）则选 0（系统默认设备）。并保存新键数组。
  4. 若旧 core 不带键：保留旧序号（越界则 0），兼容旧 core。
  5. 设置 `SelectedIndex` 后调用一次 `Apply()`：如果序号变化，核心收到新的显式序号（或 -1 默认）；`inputEngine/outputEngine.selectionChanged` 会清理旧失败/回退状态并按新选择打开；若没变化则 settings 值不变、无副作用。
- 注意：`Apply()` 还会带上当前 gain/gate/agc/hold，因此列表刷新不会重置 AGC 或其它设置。
- 缺陷修复含义：H6 不仅不再重复追加/强制归零，还在设备消失时把选择同步回“系统默认设备”，让核心的 `selectionChanged` 有机会直接切到默认，而不是保留一个已不存在的显式序号。

### 3.3 与 rc.9 路由恢复的协作

- 显式设备消失：列表刷新（≤约 2 s）发现旧键不在新键数组 → C# 选 0 并发送 `-1`；核心选择变更 → 释放旧设备、打开默认。即使列表刷新尚未到达，rc.9 引擎也会在 500 ms 映射轮询中发现映射失效并回退默认；随后 C# 的 `-1` 会让它确认默认选择（提示可能从“将使用系统默认”变为“已切换到系统默认…”）。
- 显式设备因插入其它设备而序号移动：若列表先到，C# 把选择改到新序号并发送，引擎直接按新序号打开同一 endpoint；若引擎 500 ms 轮询先发现旧序号映射变化，可能先进入默认回退，随后 C# 新序号到达会清除回退并打开正确设备。两种顺序都不会把音频静默路由到错误设备；可能有一条短暂的失败/回退提示。
- 默认项（-1）始终保留在索引 0；设备增删不会影响默认选择的语义，核心仍以 WinMM 首选 endpoint 跟随系统默认。

### 3.4 未改动

rc.9 的 WinMM 首选 endpoint 轮询/看门狗/退避/5 s 空闲释放/AEC 参考清理、rc.10 的默认关闭 AGC、8 缓冲/4 在途/40 ms 预缓冲、AEC 80 ms、抖动 60–140 ms、FEC/DTX、系统声音 96 kbps/重试、SFU/房间/信令与 18 文件白名单均未改。

## 4. 验证

- `GOPROXY=off go test -tags soundnative -count=1 ./...`：**PASS**（约 3.9 s，**179 个顶层测试**）；`go vet`：**PASS**；`gofmt -l` 无输出。
- 新增测试（`audio_devices_windows_test.go`）：
  - `TestDeviceSnapshotEventAndEquality`：`devices` 事件包含 inputs/outputs/inputKeys/outputKeys；相同快照不触发；输入/输出名称、输入/输出键、任一方向长度变化都能被检测。
  - `TestWinMMDeviceListReadOnly`：本机只读枚举名称与键数组长度一致；默认项名称为“系统默认设备”、键为空；每个具体设备键非空；`ep:` 键与 `endpointForDevice` 查询一致。不打开/切换真实设备。
  - `TestWinMMPreferredReadOnly` 继续通过。
- 列表/设备/录制专项 `-count=5` 通过（约 5.9 s）。
- C# 独立 `csc /target:winexe /platform:x64 ... SoundIsle.cs` 退出 0；完整构建成功。
- 构建：16.3 s；18 文件；`verify_package.py` 目录+ZIP `ok:true`；`SoundCore --codec-test` 退出 0；`LoopbackCapture --check-support` 支持本机 Win11。
- 本地 SFU：当前源码构建的本地 server + 新包，`--mic-only` **4/4**（30 帧；不启动 LoopbackCapture）；未连接生产。
- 完整系统声音 SFU 冒烟因本机 Chrome 通话活跃**未运行**；rc.11 未改系统声音路径（rc.7 完整 7/7 为历史参考）。

## 5. 未验证 / 风险

- **真实热插拔 UI 未验收**：`TestWinMMDeviceListReadOnly` 只证明当前枚举/键一致；`deviceSnapshot` 单测只证明变化检测；C# 的“清空重建 + 键匹配”逻辑只经过编译与静态检查，未用真实设备插入/拔出、蓝牙连接断开或在设置面板打开时刷新做界面验证。需要用户真机清单：
  1. 启动后插入/拔出 USB 麦克风或音频设备，约 2 s 内看设置下拉是否出现/消失设备且无重复项；
  2. 选中一个显式设备时插入另一个设备改变序号，确认选择保持同一设备（可能短暂出现回退提示）；
  3. 选中显式设备时拔掉它，确认列表回到“系统默认设备”、音频切到默认；
  4. 设置面板打开/进行中选择时刷新是否关闭下拉、是否可接受。
- **列表延迟**：约 2 s 轮询，不是即时通知；`IMMNotificationClient`/WASAPI 仍未接入。
- **键回退**：endpoint 无法解析时使用 `idx:N`，不具备跨重排稳定性；系统/驱动持续无法解析 endpoint 时列表仍能显示但不能稳定保持物理设备。
- **序号竞态**：核心选择仍以 WinMM 序号传递（见 §3.3），列表刷新与 500 ms 路由轮询竞争时可能短暂回退/提示；不会静默错路由，但不算无缝。
- **同包要求**：旧 UI + 新 core 收到刷新仍会用旧 `AddRange` 重复追加；必须整包替换 `SoundIsle.exe` + `SoundCore.exe`。
- **旧 core 兼容**：新 UI 对无键事件保留旧序号；旧 core 不发热刷新，行为与之前一致。
- 显式回退后不自动切回、同值重选不重试（设备消失后再出现会重新出现在列表，可直接选择）、提示区仅最新一条等 rc.9 限制仍在；AGC 真实听感、真实默认切换/USB 蓝牙拔插、真实房间 AEC、WASAPI/立体声/30 分钟长稳仍未验收。

## 6. 版本与回退

- 分支 `test/native-audio-rc11`，标签 `native-0.2.0-rc.11`；rc.10 标签/包与 `qa/dist/previous-0.2.0-rc.10/` 保留。
- 回退 rc.10：`release/SoundIsle-Windows-x64-portable-0.2.0-rc.10.zip`、`qa/dist/previous-0.2.0-rc.10/` 或 Git 标签 `native-0.2.0-rc.10`（含默认关闭 AGC；无设备列表刷新）。
- 更早：rc.9（设备恢复）、rc.8（FEC/DTX）、rc.7（AEC/NS/限幅/抖动）；网页测试版 `web-v15-audio-beta1` 仍独立保留。
- 下一阶段：先做 §5 的设备列表真机验收与 rc.9/rc.10 真机对比；再考虑 `IMMNotificationClient`/WASAPI、端到端立体声、30 分钟长稳与网页测试版上线。
