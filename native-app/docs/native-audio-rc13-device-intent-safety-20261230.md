# 原生音频 rc.13：保留显式设备意图、重试身份校验与列表刷新收尾

日期：2026-12-30（北京时间）。分支：`test/native-audio-rc13`（基于 rc.12 `567f2b9`）；测试版本：**0.2.0-rc.13**。本轮针对 rc.10–rc.12 独立审查发现的中风险语义问题做修正：设备消失后列表刷新会重置选择，导致 rc.12“重试设备”无法一键恢复原设备；重试清空 endpoint 记忆后，WinMM 序号被别的设备复用可能误开/误采。另修正 `idx:` 键跨刷新匹配、fallback 默认被 UI 跟随时的二次重开、空闲重试的延迟提示，并补充 QA 完整系统声音冒烟的隐私说明与警告。未改 AGC、混音/抖动/FEC、系统声音、SFU/信令或 18 文件白名单。

## 1. 交付与哈希

| 项 | 结果 |
|---|---|
| 版本 | `0.2.0-rc.13` |
| 便携包 | `qa/dist/SoundIsle-Windows-x64-portable-0.2.0-rc.13.zip`，**87,658,322 字节**，SHA-256 `b2831e7529e6bd2277f96f8126171c246947e1ee00f0086a80374990a82eea88` |
| 源码树 SHA-256 | `b2bae7a7813422e6a51c461323428836ec80a9f91c2c88e60495f26d06d7ca6a` |
| `SoundCore.exe` | 14,253,056 字节，SHA-256 `f54cb5ad09d4be43acf69f3553f04108b7bdadb88c304272322a32cd8e0f083d` |
| `SoundIsle.exe` | 64,512 字节，SHA-256 `c205a3804075ded7363cf2fbe086f5481f5e8ca972373fe16dce23a308ef2f06` |
| `LoopbackCapture.exe` | 48,128 字节，SHA-256 `dade40e1c91440b617703b1bf8f8ceeb3226cadcc434f84b26fc34b86429a36a` |
| 包内容 | 18 文件（白名单/许可与 rc.7–rc.12 相同）；目录 + ZIP 审计 `ok:true`，`VERSION == 0.2.0-rc.13` |
| 离线测试 | `GOPROXY=off go test -tags soundnative -count=1 ./...` 通过（约 3.9 s，**188 个顶层测试**）；`go vet` 通过 |
| 构建 | `python -X utf8 native/build_native.py --tests` 成功（16.2 s，2026-12-30 08:59:29 北京时间，18 文件） |
| 运行时自检 | `SoundCore.exe --codec-test` 退出 0；`LoopbackCapture.exe --check-support` → `supported build=26300 min=20348` |
| 本地 SFU 冒烟 | 新包 + 当前源码本地 server，`--mic-only` **4/4 PASS**（30 帧；系统声音跳过） |
| 证据 | `native-app/qa/evidence/audio-native-rc13-20261230/` |

## 2. 审查发现与修正

### 2.1 列表刷新后“重试设备”无法恢复原设备（中）

- 原行为：显式设备 X 消失后，rc.11 列表刷新先把 UI/核心选择改回“系统默认设备”；X 插回后点“重试设备”只会重开当前选择（默认），不会回到 X。rc.12 文档中“拔出→插回→重试恢复所选设备”的验收口径因此不成立。
- 修正（`native-app/native/SoundIsle.cs`）：
  - 新增 `pendingInKey/pendingOutKey` 记住用户**上次明确选择**的稳定显式 endpoint 键（仅 `ep:` 键；`idx:` 不记）。用户手动选择默认项或选择非稳定键时清空。
  - 设备列表刷新把选择自动重置到默认时**不清空** pending 意图（不是用户手动改选）。
  - “重试设备”按钮：若 pending 键已重新出现在当前设备列表，先 `SelectedIndex = KeyIndex(...)` 选回该显式设备，再 `Apply()`，最后发送 `retryRoute`。若 pending 键不存在，则只重试当前选择（默认）。
  - 仍不自动切回：设备重新出现时 UI 仍保持默认，只有用户点击“重试设备”（或手动选择）才切换。
- 语义边界：
  - 拔出时间短（列表尚未重置）时，当前选择仍为显式设备，点重试按当前选择重开。
  - 拔出超过约 2 s（列表已重置）后插回，点重试可一键恢复上次显式设备（若其稳定 endpoint 键可解析）。
  - 旧 core 无 `inputKeys/outputKeys`、或设备只得到 `idx:` 回退键时无法跨列表恢复，按钮只重试当前选择；需在刷新后的列表手动重选。
  - 若用户已手动改选默认/其他设备，pending 意图随之更新，重试不会擅自回到更早设备。

### 2.2 重试可能打开序号被复用的另一台设备（中输入误采/隐私风险）

- 原行为：`fallbackToDefault` 与 `forceRetry` 清空 `selEndpoint`；重试时 `resolveExplicit` 接受当前序号映射的新 endpoint。如果 X 消失后 Y 占用了同一 WinMM 序号（或热插拔重排），重试会打开/采集 Y，并提示“已切换到所选…”。
- 修正（`native-app/app/audio_devices_windows.go`）：
  - **`selEndpoint` 在 fallback 与 forceRetry 期间保留**，作为已验证的显式设备身份；只有用户真正改选（`selectionChanged`）才清空重新解析。
  - 重试时 `resolveExplicit` 要求当前序号 endpoint 仍等于保留的 `selEndpoint`；若序号已被 Y 占用，判为无效 → 再次回退系统默认（并提示），**不会打开/采集 Y**。
  - 设备若以新序号重新出现，由 C# 按稳定 endpoint 键选中新序号并 `Apply`（`selectionChanged` 清空旧身份后按新序号解析），或由用户手动重选；identity 校验仍保证不会接受错设备。
- 测试：`TestOutputRetryRejectsReusedExplicitIndex`、`TestInputRetryRejectsReusedExplicitIndex` 验证重试只重开默认、绝不打开被复用序号；`TestRetryAfterListResetRestoresExplicitSelection` 覆盖“列表重置→设备重现→选回 X→重试恢复”的引擎边界流程。

### 2.3 其他修正

- **`idx:` 键不跨列表匹配**（C# devices 处理）：只有 `ep:` 端点键才用于跨刷新保留/恢复；`idx:` 键或旧 core 无键时，设备变化后回到默认（避免把 `idx:1` 匹配到重排后另一台设备）。旧 core 无键仍保留旧序号的原兼容路径。
- **跟随 fallback 默认不二次重开**：当显式设备消失、引擎已在回退默认上正常播放/采集，UI 列表随后把选择改回“系统默认设备”时，`selectionChanged(-1)` 现在直接就地采纳当前默认设备，不释放句柄、不重建 AEC/micChain、不重置参考环；输出/输入首帧/首块仍发“已切换到系统默认…”确认。测试：`TestFallbackDefaultSelectionReusesHandle`（输出）与 `TestInputFallbackDefaultSelectionReusesHandle`。
- **空闲重试不延迟提示**：输出引擎 `forceRetry(ready)` 只在有 ready 音频时设置 `announceSelection`；空闲时点重试只清状态，不会在很久以后开始播放时冒出“已切换到…”。测试：`TestOutputRetryIdleDoesNotDeferSelectionNotice`。
- **重试即时反馈**：`retryRoute` 处理立即发一条 `notice`“已请求重试所选设备”；引擎实际重开/回退/失败后再用路线/失败提示覆盖。输入未运行时点击仍只更新代际（下一次开麦正常打开），但用户至少能看到已收到请求。
- **QA 冒烟隐私说明修正**（`qa/audio_sfu_smoke.py`、`qa/README.md`）：完整模式使用进程排除回环（排除 SoundCore），会采到其他应用（包括正在进行的通话）的音频，**不是静默/私密采集**；脚本增加完整模式 WARNING，文档更正此前“捕获默认渲染端点/静音帧”的过时描述。`--mic-only` 才适合通话活跃时使用；rc.10–rc.13 证据均只跑 `--mic-only`。
- **注释/文档**：`audio_echo.go` Process 注释改为“由 `newEchoProcessorWithAGC(true)` 或 `SetAGC(true)` 启用，默认关”；`native-app/README.md` 将重试“同一 tick”改为“重新解析后在下一次可播放/采集时打开”；rc.12 文档补充其局限与 rc.13 修正；使用说明同步新语义。

## 3. 保留的既有行为

- 正常 500 ms 首选轮询仍不自动跳回显式设备；只有用户点“重试设备”或改选才触发。回退默认后不会自动切回；同值重选仍不触发选择事件（由“重试设备”替代）。
- 显式映射仍失效时点重试 → 再次回退默认并提示。**映射有效但 open/写入/无 `WHDR_DONE` 失败时**，重试后按所选显式设备退避（250/500/1000/2000 ms），不会自动回退默认，期间可能无声；需改选默认或等设备恢复（使用说明与文档已明确）。
- AGC 默认关闭与实时切换/重开保持、设备列表 2 s 刷新、H6 修复、rc.9 的 500 ms 轮询/看门狗/退避/5 s 空闲/AEC 参考清理、8 缓冲/4 在途/40 ms 预缓冲、AEC 80 ms、抖动 60–140 ms、FEC/DTX、系统声音 96 kbps/重试、SFU/信令与 18 文件白名单均未改。

## 4. 验证

- `GOPROXY=off go test -tags soundnative -count=1 ./...`：**PASS**（约 3.9 s，**188 个顶层测试**）；`go vet`：**PASS**；`gofmt -l` 无输出。
- 新增/更新测试：
  - `TestOutputRetryRejectsReusedExplicitIndex`、`TestInputRetryRejectsReusedExplicitIndex`：序号被另一设备复用，重试不打开该设备，再次回退默认并提示。
  - `TestRetryAfterListResetRestoresExplicitSelection`（输出/输入）：列表重置为默认后设备重现，重试选回并打开原设备；通知序列完整。
  - `TestFallbackDefaultSelectionReusesHandle`、`TestInputFallbackDefaultSelectionReusesHandle`：UI 跟随默认时就地采纳，不释放/不重开/不重建。
  - `TestOutputRetryIdleDoesNotDeferSelectionNotice`：空闲重试不产生延迟的“已切换到…”提示。
  - `TestInputExplicitMappingFallback/mapping_changed` 更新为“默认跟随不重开”的新语义；其余 rc.9–rc.12 测试继续通过。
- 重试/设备/录制专项 `-count=5` 通过（约 4.6 s）。
- C# 独立 `csc /target:winexe /platform:x64 ... SoundIsle.cs` 退出 0；完整构建成功。
- 构建：16.2 s；18 文件；`verify_package.py` 目录+ZIP `ok:true`；`SoundCore --codec-test` 退出 0；`LoopbackCapture --check-support` 支持本机 Win11。
- 本地 SFU：当前源码构建的本地 server + 新包 `--mic-only` **4/4**（30 帧；不启动 LoopbackCapture）；未连接生产。
- 完整系统声音 SFU 冒烟因完整模式会采到其他应用（含活跃 Chrome 通话）音频而**未运行**；`--mic-only` 不启动 helper。rc.13 未改系统声音路径（rc.7 完整 7/7 为历史参考）。

## 5. 未验证 / 风险

- **C# pending 意图与重试按钮逻辑仍只经编译/静态检查**，没有真实窗口点击或自动化 UI 测试；真实设备“拔出 >2 s → 列表回默认 → 插回 → 点重试一键选回”的端到端行为尚未真机验收。若设备重现后按键/回车等操作未触发 `SelectionChangeCommitted` 记忆逻辑，可能影响 pending 更新；关键路径是用户手动选择，已按 WinForms 事件处理。
- **真实 USB/蓝牙热插拔与序号复用**未动态验收；序号复用安全由假设备测试覆盖，需真机确认驱动返回的 endpoint/序号行为。
- **显式 open/write/readd 失败时重试不会自动回退默认**，可能从默认有声变为退避静音；已在使用说明/本文档明确，未改策略。
- **`idx:` 回退键**不跨列表保持；endpoint 无法解析时无法一键恢复，需手动重选。
- **旧 UI + 新 core 混装**仍会触发 rc.11 的重复追加/强制归零问题（需整包替换）；旧 core + 新 UI 按钮无效（旧 core 忽略 `retryRoute`），且旧 core 无键时按旧序号保留。
- **QA 完整系统声音冒烟**仍未运行；隐私警告/文档已修正，但“无通话/无隐私音频窗口下完整 7/7”验证仍待补。
- AGC 真实听感、真实房间 AEC、默认切换、30 分钟长稳、WASAPI、端到端立体声与设备列表真实界面仍未验收（详见 rc.9–rc.12 文档 §5）。

## 6. 版本与回退

- 分支 `test/native-audio-rc13`，标签 `native-0.2.0-rc.13`；rc.12 标签/包与 `qa/dist/previous-0.2.0-rc.12/` 保留。
- 回退 rc.12：`release/SoundIsle-Windows-x64-portable-0.2.0-rc.12.zip`、`qa/dist/previous-0.2.0-rc.12/` 或 Git 标签 `native-0.2.0-rc.12`（无 pending 意图/identity 校验，重试仍可能恢复失败或误开复用序号）。
- 更早：rc.11（列表刷新）、rc.10（AGC）、rc.9（设备恢复）、rc.8（FEC/DTX）、rc.7（AEC/NS/限幅/抖动）；网页测试版 `web-v15-audio-beta1` 独立保留。
- 下一阶段：真机验证 rc.13 的“拔插+列表重置+重试恢复”和“序号复用不误开”；补无通话窗口的完整系统声音冒烟；再评估 WASAPI/`IMMNotificationClient`、端到端立体声与 30 分钟长稳；网页测试版仍待部署入口。
