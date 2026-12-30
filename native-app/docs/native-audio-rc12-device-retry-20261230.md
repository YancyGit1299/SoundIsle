# 原生音频 rc.12：显式“重试设备”动作（取消回退/退避并立即重开）

日期：2026-12-30（北京时间）。分支：`test/native-audio-rc12`（基于 rc.11 `ae5eedd`）；测试版本：**0.2.0-rc.12**。本轮处理 rc.9/rc.11 残留的显式回退可用性问题：设备恢复后不会自动切回，同值重选在 WinForms 中通常不触发选择事件，用户必须先切到“系统默认设备”再选回。设置面板新增顶部 **“重试设备”** 按钮：点击后对当前输入/输出选择立即重新解析、取消等待/退避并重开；成功后在首帧/首块提示当前路线，仍不可用则走既有失败/回退提示。未改 rc.11 设备列表刷新、rc.9 路由恢复策略（500 ms 轮询/看门狗/退避）、rc.10 AGC、混音/抖动/FEC/系统声音或 SFU/信令。

> **后续修正（rc.13，2026-12-30）：** 本文 §5 验收项 1“显式设备拔出→回退→插回→点重试立即回到所选设备”在 rc.12 中**并不成立**：若拔出超过约 2 秒，rc.11 列表刷新已把 UI/核心选择改回“系统默认设备”，rc.12 重试只会重开默认；且 rc.12 重试清空 endpoint 记忆后，若 WinMM 序号被另一设备复用，可能打开/采集错设备。rc.13 已通过 C# pending 显式 endpoint 意图、核心保留 `selEndpoint` 并校验重试目标、`idx:` 不跨刷新匹配等修复，同时让 fallback 默认被 UI 跟随时就地采纳、空闲重试不延迟提示；以 [rc.13 记录](native-audio-rc13-device-intent-safety-20261230.md) 为准。另注意旧 UI + 新 core 混装仍会触发 rc.11 的重复追加问题，必须同包使用。

## 1. 交付与哈希

| 项 | 结果 |
|---|---|
| 版本 | `0.2.0-rc.12` |
| 便携包 | `qa/dist/SoundIsle-Windows-x64-portable-0.2.0-rc.12.zip`，**87,657,496 字节**，SHA-256 `095ae7105d2de7d741b67e78e0bdbaae7a2a66ae4e60a8d25ae6bd4e1abfb259` |
| 源码树 SHA-256 | `c014c2ce287a1fecbd5c4145a5b14440572fbe927913bf9cd4969f3c4d393c8f` |
| `SoundCore.exe` | 14,252,544 字节，SHA-256 `cc041f4dd16c889e01b7ff99673dfe145411f07accbdc5111214cf3f9cfc30df` |
| `SoundIsle.exe` | 64,000 字节，SHA-256 `96f6064e0cb5bb391fcf3e5b5b35cde1deac4a6e25c49d9707e96f437360fc64` |
| `LoopbackCapture.exe` | 48,128 字节，SHA-256 `94bf44779a0d3e5b3a93927d426271273c62cff8d59631916fa604688f4016be` |
| 包内容 | 18 文件（白名单/许可与 rc.7–rc.11 相同）；目录 + ZIP 审计 `ok:true`，`VERSION == 0.2.0-rc.12` |
| 离线测试 | `GOPROXY=off go test -tags soundnative -count=1 ./...` 通过（约 3.9 s，**182 个顶层测试**）；`go vet` 通过 |
| 构建 | `python -X utf8 native/build_native.py --tests` 成功（16.5 s，2026-12-30 08:46:37 北京时间，18 文件） |
| 运行时自检 | `SoundCore.exe --codec-test` 退出 0；`LoopbackCapture.exe --check-support` → `supported build=26300 min=20348` |
| 本地 SFU 冒烟 | 新包 + 当前源码本地 server，`--mic-only` **4/4 PASS**（30 帧；系统声音跳过） |
| 证据 | `native-app/qa/evidence/audio-native-rc12-20261230/` |

## 2. 背景

- rc.9 为避免蓝牙/USB 端点抖动，显式设备失效回退系统默认后**不会自动切回**；rc.11 虽加了设备列表刷新（设备消失会回到系统默认），但设备恢复后用户仍需要先切走再选回，且 WinForms 的 `SelectionChangeCommitted` 对重复点选同一项并不可靠。
- 失败退避期间（250/500/1000/2000 ms）用户也无法“立即再试一次”。
- rc.12 提供唯一的显式重试入口：**设置面板右上角“重试设备”**。它明确表达用户意图，不改变“正常轮询不自动跳回”的防抖策略。

## 3. 实现

### 3.1 命令与代际计数

- `native-app/app/client_native_windows.go`：
  - `nativeCall` 新增 `inputRetry, outputRetry atomic.Int32`（主循环写）。
  - `handle` 新增 `retryRoute`：`inputRetry.Add(1)`、`outputRetry.Add(1)`；不改 gain/gate/agc/选择等任何设置。
- `audioMix.run` 把 `outputRetry.Load()` 传入 `outputEngine.tick`；`record` 把 `inputRetry.Load()` 传入 `inputEngine.supervise`。
- 两个引擎各自保存 `lastRetry`，仅当代际变化时执行 `forceRetry()`；`newInputEngine` 的新会话在 `record` 中用当前 `inputRetry` 初始化 `lastRetry`，所以关麦期间点击的重试不会被下一次正常开麦误当成“额外强制重试”（下一次开麦本身就会重新打开当前选择）。
- 输出引擎常驻；空闲时点击会清状态但不会打开设备，等有 ready 音频时按当前选择打开。

### 3.2 输出引擎 `forceRetry`

`native-app/app/audio_devices_windows.go`：

- 清零 `failures/retryAt`，清除 `failing/hasFallback/fallbackFor`，清空 `selEndpoint`（让当前选择重新解析），设置 `announceSelection=true`。
- 若已有设备句柄则 `releaseDevice()`（调用方为混音 goroutine；同时清空 AEC 参考环、重置 playout governor），清 `waiting`，把 `lastPoll` 置零。
- 回到原 `tick` 流程：立即轮询首选/解析显式 endpoint → 在当前选择有效时打开；若选择仍失效，走既有 `fallbackToDefault`（再次回退并提示）；若打开/写入失败，按新 episode 从 250 ms 重新退避。
- 成功后首帧被接受时，因为 `failing=false` 且 `announceSelection=true`，发“已切换到所选输出设备”或“已切换到系统默认输出设备”，替换旧的默认/失败提示。
- 正常 500 ms 轮询路径完全不调用 `forceRetry`；只有用户显式点击才触发。

### 3.3 输入引擎 `forceRetry`

- 清零 `failures/retryAt`，清除 `failing/hasFallback/fallbackFor` 并清空 `selEndpoint`，设置 `announceSelection=true`。
- 若正在采集/耳返则释放设备（释放旧 mic；下次 `supervise` 打开成功时 `record` 会重建 micChain/AEC/encoder，保留增益/门限/PTT/AGC）。
- `setStatus(false,false)`（UI 显示“正在开启…”而非“暂不可用等待设备…”），清 `waiting`，`lastPoll` 置零。
- 立即 poll + open：当前选择有效则重开；仍失效则走既有 `fallbackToDefault`；打开失败按新 episode 从 250 ms 退避。
- 首块到达（`markReady`）时，因 `failing=false` 且 `announceSelection=true`，发“已切换到所选麦克风”/“已切换到系统默认麦克风”（耳返为对应耳返文案）。
- 重试不会把旧的 AEC/编码器实例复用，也不会跳过正常的管线重建；失败时不会卡在“正在开启…”，会按既有失败状态提示。

### 3.4 C# UI

`native-app/native/SoundIsle.cs`：

- 设置面板标题行新增按钮：`重试设备`，位置 `(380,22,130,36)`，位于“语音与画面”标题与“完成”之间。
- 点击先 `Apply()` 发送当前下拉/开关值，再 `Post(new{t="retryRoute"})`；按钮不会改变任何选择。
- 设置说明：
  - 增益说明行改为“最高 400%；内置压缩/限幅、回声消除/降噪；AGC 默认关，可能抬高底噪”；
  - 耳返提示行改为“戴好耳机后再测试。耳返仅在本机播放，关闭麦克风后可用。设备未自动切回时点‘重试设备’。”
- rc.11 的下拉重建/稳定键保持逻辑、rc.10 的 AGC 复选框与布局均保留；行高/坐标未新增重叠（按钮仅在标题行空位）。

### 3.5 未改动

rc.11 设备列表刷新（2 s 快照/稳定键/H6）、rc.9 首选轮询/看门狗/退避/5 s 空闲/AEC 重置、rc.10 AGC、8 缓冲/4 在途/40 ms 预缓冲、AEC 80 ms、抖动 60–140 ms、FEC/DTX、系统声音 96 kbps/重试、SFU/房间/信令与 18 文件白名单均未改。

## 4. 验证

- `GOPROXY=off go test -tags soundnative -count=1 ./...`：**PASS**（约 3.9 s，**182 个顶层测试**）；`go vet`：**PASS**；`gofmt -l` 无输出。
- 新增/扩展测试：
  - `TestOutputRetryRouteAction`：
    - 显式 fallback 后恢复 endpoint，`retry` 代际变化 → 清除 fallback、重新打开显式设备、提示 `已切换到所选输出设备`；
    - 打开失败退避中（100 ms）重试 → 立即打开、退避清零、提示 `已切换到系统默认输出设备`。
  - `TestInputRetryRouteAction`：
    - 显式麦克风 fallback 后恢复 endpoint，重试 → 重开显式设备、清除 fallback、提示 `已切换到所选麦克风`；
    - 退避中重试 → 立即打开并送达首块、提示 `已切换到系统默认麦克风`。
  - `TestNativeRetryRouteCommand`：`retryRoute` 只令 input/output 重试代际各 +1，不改 gain/gate/agc。
  - 现有 rc.9–rc.11 设备/录制/列表/AEC/AGC 测试全部继续通过。
- 重试/设备专项 `-count=5` 通过（约 4.6 s）。
- C# 独立 `csc /target:winexe /platform:x64 ... SoundIsle.cs` 退出 0；完整构建成功。
- 构建：16.5 s；18 文件；`verify_package.py` 目录+ZIP `ok:true`；`SoundCore --codec-test` 退出 0；`LoopbackCapture --check-support` 支持本机 Win11。
- 本地 SFU：当前源码构建的本地 server + 新包 `--mic-only` **4/4**（30 帧；不启动 LoopbackCapture）；未连接生产。
- 完整系统声音 SFU 冒烟因本机 Chrome 通话活跃**未运行**；rc.12 未改系统声音路径（rc.7 完整 7/7 为历史参考）。

## 5. 未验证 / 风险

- **真实设备重试未验收**：输出/输入引擎的 `forceRetry` 用假设备+合成时钟单测；C# 按钮只经编译/静态检查，未启动窗口实际点击。真机需验证：
  1. 显式输出设备拔出→回退默认→插回→点“重试设备”是否立即回到所选设备并提示；
  2. 显式麦克风同样流程（含耳返，若可用）；
  3. 失败退避中点击“重试设备”是否立即重开而非等 0.25–2 s；
  4. 设备仍不可用时点击，是否给出回退/等待提示而不是卡住；
  5. 按钮在标题行的实际观感/可点击性（未做界面截图检查）。
- **重试语义**：会释放并重开当前选择；显式选择重新解析“当前序号”，若该序号在热插拔后已指向别的设备，则按新映射尝试（用户明确要求重试当前选择）。空闲时重试只清状态，不立即打开设备；输入未运行时重试不会产生额外动作（下一次开麦正常打开当前选择）。
- **提示**：成功后提示“已切换到…”，仍失败会再次回退/等待并提示；提示区仅显示最新一条。若重试后设备仍不可用，可能看到 fallback/默认提示序列。
- **旧包混装**：旧 core 不识别 `retryRoute`（忽略），按钮无效；旧 UI 无按钮。必须同包使用。
- 真实热插拔列表、AGC 真实听感、默认切换/拔插、真实房间 AEC、WASAPI/立体声/30 分钟长稳仍未验收；显式 fallback 仍不自动切回（设计如此，由本按钮或重选完成返回）。

## 6. 版本与回退

- 分支 `test/native-audio-rc12`，标签 `native-0.2.0-rc.12`；rc.11 标签/包与 `qa/dist/previous-0.2.0-rc.11/` 保留。
- 回退 rc.11：`release/SoundIsle-Windows-x64-portable-0.2.0-rc.11.zip`、`qa/dist/previous-0.2.0-rc.11/` 或 Git 标签 `native-0.2.0-rc.11`（无“重试设备”按钮）。
- 更早：rc.10（AGC）、rc.9（设备恢复）、rc.8（FEC/DTX）、rc.7（AEC/NS/限幅/抖动）；网页测试版 `web-v15-audio-beta1` 独立保留。
- 下一阶段：真机验收“重试设备”、列表刷新、AGC 听感与 rc.9 D1–D8；再评估 WASAPI/`IMMNotificationClient`、端到端立体声与 30 分钟长稳；网页测试版仍待部署入口。
