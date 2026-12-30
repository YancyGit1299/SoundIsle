# 原生音频 rc.9：设备路由自动恢复（WinMM-only）、看门狗与 AEC 参考清理

日期：2026-12-30（北京时间）。分支：`test/native-audio-rc9`（基于 rc.8 `be83726`）；测试版本：**0.2.0-rc.9**。本轮在 rc.7/rc.8 音频链之上实现 [rc.8 设备路由评估](native-device-routing-evaluation-20261230.md) 中 H1–H4 的 WinMM-only 恢复方案（M1），并补充 AEC 参考帧清理与 UI 状态区分；**不修改** SFU/信令/端口、音频帧参数、AEC 80 ms 参考延迟、自适应抖动 60–140 ms、FEC/DTX、系统声音 96 kbps 与重试时序。WASAPI、端到端立体声、设备列表刷新（H6）与稳定 endpoint 选择仍为后续事项。

## 1. 交付与哈希

| 项 | 结果 |
|---|---|
| 版本 | `0.2.0-rc.9` |
| 便携包 | `qa/dist/SoundIsle-Windows-x64-portable-0.2.0-rc.9.zip`，**87,653,270 字节**，SHA-256 `bd9a6a5ace5bad02ad8a415697c711b86111592fb1115888243d798967f03384` |
| 源码树 SHA-256 | `a4f9f38bdd97003cef33c900ad8724cc7a4c30834adbd707af94f4cf8143b8e8` |
| `SoundCore.exe` | 14,243,328 字节，SHA-256 `1bcaa579bfaddd5d459b663fac8cdafb0aa674accc9d9f324f0eea07cf081c19` |
| `SoundIsle.exe` | 62,976 字节，SHA-256 `5f92346fd8b445e720dd194848d868d11739b95fbbdebf760d0dc76a00daed4b` |
| `LoopbackCapture.exe` | 48,128 字节，SHA-256 `dbd6809b10949316f0171d38f05c4ceb193f03e3a42a4dc6a2e35e9b5f64850a` |
| 包内容 | 18 文件（与 rc.7/rc.8 相同白名单，含 `SPEEXDSP-LICENSE.txt`、`THIRD_PARTY.txt`）；目录 + ZIP 审计 `ok:true`，`VERSION == 0.2.0-rc.9` |
| 离线测试 | `GOPROXY=off go test -tags soundnative -count=1 ./...` 通过（约 3.9 s，175 个顶层测试）；`go vet` 通过 |
| 设备专项 | `audio_devices_windows_test.go` 含 36 个顶层测试（另有子测试）；设备/录制/控制专项 `-count=5` 通过（约 5.8 s） |
| 构建 | `python -X utf8 native/build_native.py --tests` 成功（16.1 s，18 文件） |
| 运行时自检 | 包内 `SoundCore.exe --codec-test` 退出 0；`LoopbackCapture.exe --check-support` → `supported build=26300 min=20348` |
| 本地 SFU 冒烟 | 新包 + 本机 127.0.0.1 SFU，`--mic-only` **4/4 PASS**（模拟麦克风 30 帧）；完整系统声音捕获因本机 Chrome 通话活跃按隐私约束跳过（rc.9 未改系统声音路径；rc.7 完整 7/7） |
| 证据 | `native-app/qa/evidence/audio-native-rc9-20261230/`（本地日志与脱敏摘要） |

说明：`SoundIsle.exe`/`LoopbackCapture.exe` 使用 .NET 4.x csc，重复构建哈希可能变化；以构建报告中的源码树哈希与包内 `SHA256SUMS` 为准。`SoundCore.exe` 两次构建字节一致。

## 2. 本轮解决的缺口

rc.8 评估确认的问题及本轮处理：

| 编号 | rc.8 评估缺口 | rc.9 处理 |
|---|---|---|
| H1 | 麦克风断开不恢复；驱动不再返回 `WHDR_DONE` 时空转、UI 仍显示开麦 | 输入引擎：无 `WHDR_DONE` > 1.2 s 或 `waveInAddBuffer` 失败 → 释放并重开；同一开麦意图下按退避重试；UI 区分“正在开启/暂不可用等待设备”；`micEnabled` 仅在实际采到块后置位 |
| H2 | 默认输出切换不跟随；旧默认被拔后可能长期静默 | 输出引擎：每 500 ms 读取 WinMM 首选 endpoint；默认变化/不可用即释放重开；写入失败或队列 ≥1.5 s 无进展视为失效并回收；有界退避；AEC 参考帧在释放时清空 |
| H3 | 默认麦克风切换后继续采旧麦；开麦时输入下拉被禁用 | 默认端点变化即释放旧麦并重开；显式选择只验证自身 endpoint；通话中可切换麦克风/扬声器；检测到映射变化/失效回退系统默认并提示 |
| H4 | 显式设备使用易变 WinMM 索引，热插拔后可能指向其他设备 | 首次非空 endpoint 记为所选身份；之后为空或变化即视为所选设备失效 → 回退默认；不会静默采/播错误端点；索引复用发生在首次映射前等残余风险保留（见 §6） |
| H5 | 系统声音重试文案误称“重新检测默认输出设备” | rc.8 已纠正；rc.9 未改系统声音重试逻辑 |

**不夸大**：以上动态行为的自动化证据来自注入设备后端/合成时钟的状态机测试与本机只读 WinMM 查询；真实默认设备切换、USB/蓝牙拔插、真实驱动 `WHDR_DONE/WHDR_INQUEUE` 异常与真实 AEC 房间效果**尚未在真机动态验收**（见 §5、§6）。

## 3. 实现

### 3.1 WinMM 首选设备与 endpoint 查询（只读）

新增 `native-app/app/audio_devices_windows.go`：

- 首选设备：`waveOutMessage/waveInMessage(WAVE_MAPPER, DRVM_MAPPER_PREFERRED_GET=0x2015, &deviceID, &flags)`；返回 `rc==0` 且 `deviceID>=0` 才视为可用。
- 稳定身份：对具体设备号调用 `DRV_QUERYFUNCTIONINSTANCEIDSIZE=0x0812` 与 `DRV_QUERYFUNCTIONINSTANCEID=0x0811`，得到 Core Audio endpoint ID；比较 **endpoint** 而非设备号。
- **amd64 安全**：`DRV_QUERYFUNCTIONINSTANCEIDSIZE` 写入的是 `size_t`/`DWORD_PTR` 字节数（8 字节）；代码用 `uintptr` 接收并校验 `2..4096` 且为偶数，按该字节数分配/传入缓冲区。不能用 `uint32` 接收（会越界覆盖相邻栈，低 32 位看似正确、测试也可能通过）。
- `WAVE_MAPPER` 本身不能作为身份：其 `DRV_QUERYFUNCTIONINSTANCEID` 返回空串、`GetDevCaps` 名称是“Microsoft 声音映射器”（rc.8 评估实测）。查询前用 `sync.Once` 先做一次设备枚举，避免个别实现把 `DRV_QUERYFUNCTIONINSTANCEID` 当作首个 WinMM 调用时失败。
- 查询完全只读：不打开设备、不修改系统默认、不阻塞音频循环。输出在 `audioMix.run`（唯一持有 `waveOut` 句柄的 goroutine）每 500 ms 查询；输入在 `record`（唯一持有 `waveIn` 句柄的 goroutine）每 500 ms 查询。所有打开/释放/重开都只在各自属主 goroutine 内执行。
- 本机只读集成测试 `TestWinMMPreferredReadOnly`：验证 `WAVE_MAPPER` 映射为空、首选设备号在有效范围、endpoint 非空且与设备号映射一致、连续查询稳定；在 Windows 11 Build 26300 上 **PASS（未跳过）**。它只证明静态当前首选可用，不证明默认切换后的动态值。

### 3.2 输出引擎（`outputEngine`）

- **默认选择（`-1`）**：首选 endpoint 变化或不可用时释放旧句柄并按当前默认重开；正常切换不弹失败提示。旧端点被拔时即使首选查询暂时仍指向旧设备，写入失败/队列卡死 watchdog 也会回收。
- **显式选择**：首次非空 endpoint 记为 `selEndpoint`；后续为空或变化 → 回退系统默认并提示“所选输出设备不可用，将使用系统默认设备”；**不会自动切回**显式设备（避免蓝牙/USB 抖动反复切换）。用户切回默认后再选回显式设备才会清除回退。
- **写失败/队列卡死**：`ready` 且 `queued>0` 连续 ≥1.5 s 没有进展（含卡在 4 块）→ 释放句柄、重置 playout governor 并重开；`submitFrame` 失败立即走同一路径。
- **有界退避**：250 ms → 500 ms → 1 s → 2 s（封顶 2 s）；**只有首帧被驱动接受后**才清零并重置退避（打开成功不算成功）；用户改选或首选 endpoint 变化会立即唤醒等待。
- **提示**：每个失败 episode 一条失败提示 + 一条恢复提示；回退 episode 在默认路线真正接受首帧后提示“所选输出设备不可用，正在使用系统默认输出设备播放”（重复原因，避免被最新一条提示覆盖后丢失原因）。用户改选成功后提示“已切换到所选输出设备/已切换到系统默认输出设备”。
- **保留**：8 个缓冲、最多 4 块在途、40 ms 预缓冲、8 ms mixer tick、5 s 空闲释放、欠载恢复与原来的帧/限幅/参考时间戳逻辑不变。
- **空闲与陈旧失败**：无 `ready` 音频持续超过 5 s 时释放输出设备并清掉陈旧的失败 episode/退避（`outputWaiting` 不残留）；下一次有声音再按当前状态懒打开。
- **AEC 参考清理**：`echoReference` 新增线程安全 `Reset()`；输出引擎每次释放 `waveOut` 句柄（默认切换、显式回退、写失败、队列看门狗、空闲释放、用户切换）都会清空参考帧，避免旧端点最多约 230 ms 的参考帧被新端点声学消除误用。输出重开时 AEC 参考从新端点的提交帧重新积累。

### 3.3 输入引擎（`inputEngine`）

- **默认选择（`-1`）**：首选麦克风 endpoint 变化 → 释放旧麦并自动重开新默认；正常切换不弹失败提示。显式选择不受默认变化影响。
- **显式失效**：映射为空/变化 → 回退默认并提示“所选麦克风不可用，将使用系统默认麦克风”；默认真正采到块后提示“所选麦克风不可用，正在使用系统默认麦克风”（耳返为对应“耳返正在使用…”）。
- **断开/卡死恢复**：`waveIn` 无 `WHDR_DONE` 超过 1.2 s，或 `waveInAddBuffer` 失败 → 释放并重开；**不结束开麦意图**；按 250/500/1000/2000 ms 退避；同样只在**首块真正采到**（`markReady`）后清零退避与宣告恢复；用户改选/首选变化立即唤醒。
- **重开重建**：每次新设备会话（`supervise` 报告 opened）由 `record` 重建 `micChain`、关闭旧 `echoProcessor`/旧 Opus encoder 并新建、环形索引从 0 开始；`gain`/静音门限/PTT hold 从原子量读取，完整保留；暂停/PTT 未按下期间仍运行 AEC/NS 链但不发送。
- **耳返**：同样自动重开与退避；不创建 Opus encoder/AEC/micChain，仍为 raw/3 直通；使用耳返专属提示。
- **UI 状态**：`micReady` = 自本次打开后已实际采到块；`micWaiting` = 失败 episode 或首选设备缺失（需提示“暂不可用，等待设备…”）；两者皆 false 且意图开启 = 正常打开中（“正在开启…”）。取消/关麦/停耳返/离开由 `inputGen` 与上下文取消保证旧 goroutine 不会清掉新会话状态，也不泄漏句柄。
- **失败边界**：重开后若 `setup()`（创建 encoder/AEC）失败，`record` 会退出并提示错误，不继续“假开麦”；这是原有 fail-fast 行为，非设备重试范围。驱动持续返回静音块（硬件静音、麦克风物理遮挡）无法用 `WHDR_DONE` 检测，属于已知边界。

### 3.4 UI 与 controls 协议

- `controls` 新增可选字段：`micReady`、`micWaiting`、`outputWaiting`；旧字段 `mic/active/deaf/screen/monitor/watch/sound` 语义不变。旧 UI 忽略新字段；新 UI 对缺字段的旧 core 回退到原文本逻辑（但需使用同包 `SoundIsle.exe` + `SoundCore.exe`）。
- 设置面板文案：
  - 麦克风：关闭→“麦克风已关闭”；正常打开中→“正在开启麦克风…”；失败/无设备→“麦克风暂不可用，等待设备…”；就绪但 PTT 未按→“按住右 Ctrl 说话”；就绪→“麦克风已开启”。
  - 耳返：正常打开→“正在开启耳返…”；失败→“耳返暂不可用，等待设备…”；就绪→“本地耳返中”。
  - 输出没有常驻状态标签，使用 `notice` 提示失败/恢复/回退/改选；`outputWaiting` 作为可选 controls 字段供后续持久化 UI 使用。
- 通话/开麦期间可直接切换麦克风与扬声器（耳返测试时两项禁用）；切换成功由 native 发“已切换到所选…/系统默认…”。选择相同值不会产生变更事件，因此不会触发重新打开/强制重试。
- 提示区仍只显示最新一条 `notice`（现有 UI 行为）；设备提示可能在停止麦克风/挂断后停留到下一次提示或重新加入，不表示当前仍在回退路线。需要重新确认设备时以设置面板的下拉选择和最新提示为准。

### 3.5 未改动

`audioOutFrameSamples=960`（20 ms）、`waveBufferCount=8`、`waveMaxQueued=4`、`wavePrebufferSamples=2`、`audioDeviceIdle=5 s`、AEC `audioEchoReferenceDelay=80 ms`/300 ms 滤波、自适应抖动 60–140 ms、FEC/DTX、语音 32 kbps/系统声音 96 kbps、系统声音 3/10/30 s 重试与 18 文件白名单均未改。没有修改 SFU、房间、信令/控制协议语义或线上服务。

## 4. 验证记录

### 4.1 自动化

- `GOPROXY=off go test -tags soundnative -count=1 ./...`：**PASS**（`ok soundisle 3.9s`；175 个顶层测试）。
- `go vet -tags soundnative ./...`：**PASS**。
- 设备/录制/控制专项：`TestOutput*`、`TestInput*`、`TestRecord*`、`TestStartInput*`、`TestControls*`、`TestAudioRetryDelay*`、`TestMicTransmitOn*`、`TestDeviceRecoveryPolicy*`、`TestWinMMPreferredReadOnly*`、`TestHealthSnapshot*`；`-count=5` 重复 **5 次全部 PASS**（约 5.8 s）。
- AEC：`TestEchoReferenceReset`、`TestAudioMixEchoReferenceRoundTrip`（含 `resetEchoRef()` 与后续 Push 可用性）；
- C#：`csc /target:winexe /platform:x64 ... SoundIsle.cs` 独立编译 **退出 0**；完整构建也成功。
- 构建：16.1 s；18 文件；`verify_package.py` 目录与 ZIP `ok:true`；`SoundCore --codec-test` 退出 0；`LoopbackCapture --check-support` 支持本机 Win11。
- 本地 SFU：`qa/audio_sfu_smoke.py --mic-only` **4/4**（两个 headless 客户端加入、模拟麦克风开启、观看端解码 30 帧、系统声音跳过）；未连接生产。
- 完整系统声音 SFU 冒烟因本机 Chrome 通话活跃按隐私约束**未运行**；rc.9 未改 `audio_system_windows.go`/helper，rc.7 完整冒烟 7/7 可作历史参考，仍应在无通话窗口补跑。

新增/加强的关键测试（均在 `native-app/app/audio_devices_windows_test.go`，除注明外）：

- 输出：默认跟随失败 endpoint、显式选择不受默认影响、显式映射变化/空映射回退（提示一次 + 回退恢复文案 + 重新选择确认）、打开失败退避序列（250/500/1000/2000）、**打开成功但首写失败仍保持升级退避**、选择/首选变化唤醒退避、队列卡死看门狗（4 块与小 backlog）、5 s 空闲释放/懒重开、首选缺失等待与恢复、播放中默认消失回收、空闲回退后改选默认清 waiting、AEC 参考在默认切换/空闲释放/写失败/看门狗/回退时重置、空闲清除陈旧失败 episode。
- 输入：默认跟随、显式不受默认影响、显式回退（含重选确认与耳返文案）、打开失败退避、**打开成功但首 AddBuffer 失败仍保持升级退避**、无 `WHDR_DONE` 看门狗、AddBuffer 失败重开、耳返专属提示、取消后不再重开、`record` 重开时旧 encoder/echo 关闭并按顺序新建/设置保留/首索引归零、耳返不建 AEC/编码器、`startInput` 的 opening→waiting→ready 状态与首条通知顺序、`micTransmitOn` PTT/ready 语义。
- 策略/协议：`TestControlsExposeOptionalCaptureHealth`、`TestHealthSnapshotTracksDirectStatePublishes`（直接 `state()` 后 tick 仍能发现下一次变化）、`TestDeviceRecoveryPolicyConstants`（阈值、缓冲、AEC/抖动常量未变）。
- 只读真实 WinMM：`TestWinMMPreferredReadOnly` 在本机 PASS（未跳过；未打开/切换真实设备）。

### 4.2 证据文件

`native-app/qa/evidence/audio-native-rc9-20261230/`：

- `go-test-rc9.log`、`go-vet-rc9.log`
- `device-recovery-tests-rc9.log`（专项 `-v`）、`device-recovery-repeat5-rc9.log`
- `winmm-readonly-rc9.log`
- `audio-sfu-smoke-rc9-mic-only.json/.log`
- `build-rc9.log`（已脱敏）、`verify-rc9.log`
- `summary.md`（摘要；Git 跟踪 JSON/摘要，原始 `.log` 按仓库规则忽略）

## 5. 尚未验证（真机清单）

以下**不能**由注入测试替代，需要真实设备窗口：

1. **默认输出切换（D1）**：本机 HyperX（USB 默认）↔ AMD HDMI；播放队友语音时在系统声音设置中切换默认输出，确认约 0.5–1 s 内声音转到新设备、旧端点停止、无静音；再切回。
2. **默认输出拔出/恢复（D2）**：播放中拔出默认输出或禁用端点；确认提示、回收、默认回退/恢复与 watchdog 生效，不是仅“写失败”。
3. **默认麦克风切换（D3）**：开麦中切换系统默认麦克风，确认旧麦释放、新麦在约 1 s 内开始采集、UI 提示与恢复、AEC 重新收敛。
4. **USB/蓝牙拔插（D4）**：HyperX 麦克风+输出同时拔出再插回；开启中自动重开、重开重建管线、增益/门限/PTT 保留；有蓝牙耳机时验证 HFP/音乐端点切换。
5. **显式设备失效/重选（D5）**：在设置中选显式设备后拔掉；确认回退默认提示、不自动切回；按“先选系统默认再选回原设备”恢复。
6. **声学 AEC（D6）**：外放/HDMI 音箱低音量测试回声；输出设备切换瞬间是否出现瞬态回声/近端损伤；耳机与 30 分钟长稳。
7. **Windows 10（D7）**：Win10 21H2+ 上 `DRV_QUERYFUNCTIONINSTANCEID`/首选查询与设备恢复是否可用；不支持时应表现为持续“等待设备”，不能静默错误路由。当前仅 Win11 Build 26300 本机只读验证。
8. **旧包混装（D8）**：不要用旧 `SoundCore.exe` 配新 `SoundIsle.exe`；旧 core 不识别新字段，通话中放开输入下拉不会重开输入。应整包替换。

## 6. 已知风险与边界

- **检测延迟**：首选轮询 500 ms + 主循环状态/操作延迟；默认切换可能约 0.5–1 s 才生效。输入 `WHDR_DONE` 看门狗 1.2 s、输出队列看门狗 1.5 s；不是即时事件通知。
- **H4 残余**：显式选择仍按 WinMM 设备序号；若索引在首次映射前已复用（极短窗口）或系统持续返回同一 endpoint 但设备实际换成同型号新设备，无法识别；设备列表不刷新（H6 未做），也不提供稳定 endpoint 选择器。
- **同一值重选**：显式回退后，重复选同一项不产生选择变更事件，不会自动重试/清除回退；必须先选“系统默认设备”再选回显式设备。C# 的 `SelectionChangeCommitted` 对同值也可能不触发；重启应用会回到默认选择。已在测试注释/使用说明披露。
- **回退不自动切回**：显式设备 endpoint 恢复后不会自动回到它（避免蓝牙/USB 抖动）；只有用户改选或重启选择才切换。
- **endpoint 映射失败**：若系统/驱动不支持 `DRV_QUERYFUNCTIONINSTANCEID` 或首选 endpoint 持续解析失败，两个引擎会拒绝盲目打开 `WAVE_MAPPER`，表现为持续“等待设备/正在重试”，不会静默用错误设备；本机未覆盖该分支。
- **提示持久性**：`Tell` 只显示最新一条；回退恢复文案已含原因并可被改选确认替换，但停止麦克风/挂断后提示可能仍停留到下一次提示；`outputWaiting` 当前仅作为可选字段，C# 未做常驻输出状态标签。
- **AEC**：参考清理是并发安全的并有测试，但输出切换时未重建输入侧 `echoProcessor` 的滤波状态；新端点的真实 80 ms 参考延迟/收敛瞬态、真实房间回声只能真机声学验收（rc.7 合成 ERLE 38 dB 不是真实房间承诺）。
- **未实施范围**：WASAPI 事件驱动/独占模式、`IMMNotificationClient`、端到端立体声、H6 设备列表热刷新、稳定 endpoint ID 选择协议、真实 30 分钟/游戏长稳；系统声音仍 48 kHz 单声道降混。
- **UI/旧包混装**：新 UI 用 `statusKnown` 兼容旧 core，但通话中放开输入下拉只对新 core 的恢复引擎安全；发布包必须整体替换。
- **H1 的静音边界**：无 `WHDR_DONE`/AddBuffer 失败可检测；驱动仍按时返回静音缓冲（硬件静音、物理遮挡、耳机麦克风静音键）不会触发重开，只能从电平/用户反馈发现。

## 7. 版本与回退

- 分支 `test/native-audio-rc9`，标签 `native-0.2.0-rc.9`；rc.8 标签/包与 `qa/dist/previous-0.2.0-rc.8/` 保留。
- 回退到 rc.8：`release/SoundIsle-Windows-x64-portable-0.2.0-rc.8.zip`、`qa/dist/previous-0.2.0-rc.8/` 或 Git 标签 `native-0.2.0-rc.8`（87,631,493 B，sha256 `e8a5e2d7…`；含 FEC/DTX，但不含 rc.9 设备恢复）。
- 回退更早基线：`native-0.2.0-rc.7`（`aabcadf`）或 `native-rc6-good-20261230`/`good-20261230`（`a03a39e`）。网页测试版 `web-v15-audio-beta1` 独立保留，仍待上线验收；线上网页仍为 v14。
- 下一阶段建议：先做 §5 的真机验收（至少 D1–D4、D6）；据结果再决定 WASAPI 输出（重新标定 80 ms 参考）、设备列表刷新/稳定 ID（H6）、立体声；H5 系统声音重试已修正，补一次无通话窗口的完整系统声音 SFU 冒烟。
