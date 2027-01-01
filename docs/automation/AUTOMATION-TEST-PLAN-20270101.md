# SoundIsle 自动化优先测试计划（提案 v1）

日期：2027-01-01（北京时间）。状态：**已获批准并进入执行（Phase 1 起）；线上保持 `web-v17-diagnostics1` 未重新部署，AGC 默认关闭；不重新部署 v16/v15**。Phase 1 实施与结果见 [Phase 1 报告](../web-v18-phase1-report-20270101.md)。

> **批准与执行更新（2027-01-01 17:46 之后）**：项目负责人已确认按审计结果进入 **Phase 1–5**，并确认以下边界：①无人共享 = 无共享 WebAudio 节点/共享活轨/共享活跃 route；预建空 `RTCRtpTransceiver` 保留为 `dormantSendTransceivers`，暂不改 SFU/SDP；②原生共享声音独立音量批准实现（Go mic/sound 独立增益、C# 控件、独立静音、JSON `kind`、互不影响、自动化测试）；③批准 30 分钟自动化测试：网页五客户端本地 SFU（join/leave/静音/开麦/route 重建循环 + 导出 + 资源释放），原生可用仅测试环境 fake device/engine 注入；真人每个发布候选最多一次约 10 分钟单真人抽查，无真人/硬件时报告写“自动化通过，真实设备听感待验证”；④批准先做测试专用 WS/SDP/ICE 候选改写 + 本机 UDP relay PoC（延迟/丢包/乱序/抖动，自动清理；不稳定再评估 netem 或本地测试 SFU 钩子）；⑤批准诊断 schema 3 并保留 v17 schema 2 兼容读取，字段含 silentConcealedSamples、jitterBufferDelayAvgMs、暂停/恢复配对与首次/最后异常时间、累计+窗口增量、route 建/替/释、productionTouched/realListening/unverified；不保存原始音频、token、房间码、用户名、IP、密码、私钥或本地隐私路径；⑥接受失败分流规则；⑦按 Phase 1→5 顺序、每阶段先提交结果/分流/未验证再进入下一阶段。**原 §8 决策点已由上述批准解决，以下文字保留为设计背景。**

配套文件：

- [自动化测试结果格式（提案 v1）](AUTOMATION-RESULT-FORMAT-20270101.md) 与可校验 schema：[automation-result.v1.schema.json](automation-result.v1.schema.json)
- [失败分流规则（提案 v1）](AUTOMATION-FAILURE-TRIAGE-20270101.md)

## 1. 目标与原则

1. **自动化优先、最小真人**：每个代码提交只跑自动化，不组织真人测试。自动化全部通过后，每个发布候选只安排**一次约 10 分钟**的真人抽查；真实 USB / 蓝牙 / 声学回声 / 人耳听感按设备类型各测一次，不按提交重复。
2. **本地 SFU-only**：所有自动化（含互通、损伤、长稳）只连本机临时 SFU（`127.0.0.1`，随机/专用临时端口与 state 目录）。**禁止自动化客户端未经同意进入生产固定 club 房间**；测试进程不得读取生产 `.team`/邀请凭据。新 harness 必须带显式本地-only 安全断言（无外部网络/域名、无 `/stats` 或 `/pc/*` 生产探测、非用户 Chrome profile）。
3. **不随便改音频行为**：本轮及自动化建设阶段不修改 SFU、码率、UDP 缓冲、AEC、AGC、降噪、播放恢复、抖动缓冲或输出设备逻辑。只有诊断证据证明问题并另行批准后，才允许改对应逻辑；任何此类修复必须重跑全部门禁。
   - **新改动必带回归**：任何阶段一旦修改产品代码，必须同时补/更新 Node、无头 Chrome、本地 SFU、资源释放回归测试；没有相应回归测试的改动不合并、不发布。
4. **WebAudio 只做播放/增益/路由**：每条远端轨只有一条播放链；说话高亮复用已有 AnalyserNode；成员语音和共享声音使用独立 Gain 与静音状态；无人共享时不创建共享音频/屏幕 WebAudio 节点或活轨；**不在 WebAudio 层重复实现 NetEq**；诊断导出能力保留。
5. **诚实报告**：自动化结果只证明自动化范围。无真人/硬件时，发布报告必须写明“**自动化通过，真实设备听感待验证**”，不得把合成、故障注入、本地 SFU 或模拟设备写成真实听感通过。
6. **先计划后实现**：本文件、结果格式和失败分流规则经确认后，才进入测试/诊断代码改动。

## 2. 现状基线（2027-01-01 只读审计）

### 2.1 已有的自动化

| 资产 | 现状 | 边界 |
|---|---|---|
| Node 回归 | 5 个测试文件、61 个 `test()`，2027-01-01 已跑 61/61 | 源码/纯函数/虚拟时间；没有统一机器可读结果文件 |
| 无头 Chrome 音频验收 | 12 组 **455/455 + 安全 14/14**（Chrome 159，干净提交 `34b5ab7`，约 78 秒） | 单个隔离 Chrome + 无 SFU 信令桩；故障注入为单机合成，不是五客户端真实 SFU |
| 五客户端本地 SFU E2E | **22/22**（约 60 秒；5 个隔离 Chrome、本地真实 SFU、2 说话/3 开麦近静音、全员 200%） | **单轮 happy path**；只在末尾测一次；只覆盖 mic，无动作/故障/损伤/长稳；导出由 `diagnosticsFull()` 写文件，未在真实 SFU 中点击导出按钮 |
| 原生 Go | 190 个顶层测试（18 个 `*_test.go`），必须带 `-tags soundnative` | 含 9 个环境门控 Skip；音频/设备多数为 fake backend + 合成时钟 |
| 原生 C# | 39 个 Check（设备路由纯逻辑） | 不启动 WinForms 控件、不打开真实设备 |
| 原生本地 SFU 冒烟 | 两个 `SoundCore --simulate`，`--mic-only` 记录 4/4 | **4/4 中 1 条是“系统声音跳过”**；实际功能断言 3 条；无浏览器、无真实输入/输出引擎、跳过 AEC/NS；rc.8–rc.14 完整系统声音冒烟因隐私未跑（rc.7 历史 7/7） |
| 网页-原生互通 | 无 | native↔native 和 web↔web 都不是互通 |

### 2.2 关键缺口（与本次要求的差距）

**网页侧：**

- **五客户端真实 SFU 没有动作矩阵**：反复 join/leave/rejoin、开麦/停麦、静音/取消静音、mic 切换、AudioContext suspend/resume、autoplay 拦截、`setSinkId` 失效、屏幕共享、route 重建与释放，目前要么只在单机合成组里，要么完全没有。
- **没有真实 UDP 延迟/丢包/乱序注入**；现有 packetsLost=0、jitter 最大 10 ms、concealedSamples 偶发非零都是本地环回自然现象，不是受控实验。
- **没有 30 分钟长稳**；E2E fake WAV 固定 60 秒，循环行为与端部 50 ms 淡出尚未验证，不能直接把时长参数改成 1800 秒。
- **诊断字段缺口**：`silentConcealedSamples`（以及 `concealmentEvents`、`jitterBufferTargetDelay/MinimumDelay` 等）只在 raw stats 中，规范字段/文本/断言未包含；**没有 pause→resume 配对计数**（`playing` 含首次起播，不能直接当恢复次数）；没有当前 paused 元素总数；`jitterBufferDelay` 为累计秒数，需要窗口增量与平均 ms。
- **每轮检查未实现**：当前 E2E 只在末尾做一次快照；错误快照早于诊断采集；SFU stderr/退出码未纳入“无传输错误”断言；E2E 没有本地-only 安全断言。
- **无“无共享节点”/“禁止自定义 NetEq”专门不变式**：现有实现确实无共享音轨/节点，但需要测试固定住。
- **无网页-原生互通**。

**原生侧：**

- **独立“成员语音 / 共享声音音量”当前是功能缺失**：Go 仅按成员 id 维护一个 0–200% 音量，`audioSource` 无 `mic/sound` kind；C# 只有“队友音量”单滑块，没有共享声音滑块。要满足本项，需先实现功能（Go 按 kind 混音增益 + C# 控件/协议/事件），再补测试；这不是单纯测试缺口。
- route 创建/替换/释放测试主要在假 backend/单元层；`newLink`/`bye`/`move`/`shareOff` 等整链路清理、真实 waveIn/waveOut 替换释放未自动验证；输出切换只清 AEC 参考环，不重建输入侧 echo filter（rc.9 已知）。
- fake mic 与本地 SFU 只到 native↔native、单向 30 帧计数；无 WAV/fake 设备、无 Chrome、无电平/内容/音量断言；`--mic-only` 不建输入/输出引擎、`audioMix.run()` 直接返回，所以不覆盖设备恢复/混音/真实播放。
- 设备失效/回退/重试/序号复用：Go fake backend 与 C# 纯逻辑覆盖较好，但**没有经真实 `SoundCore.exe` 的设备引擎测试**，也没有 WinForms 控件/点击级验证。
- Opus/FEC/DTX 与 jitter/PLC/FEC/乱序测试扎实（真实 libopus + 合成语音/注入丢包）；**播放 underrun 只有 `playoutGovernor` 纯状态机**，没有真实输出欠载、计数或遥测。
- 屏幕 fps 四段中 capture/encode/send 有 lavfi/合成窗口测试，**received 没有自动断言**；真实窗口采集需可见桌面；无统一四段统计报告/长稳。
- **网页-原生互通缺失**；没有 native + 浏览器的同房测试。
- **没有 30 分钟原生长稳脚本**；`--simulate` 无法覆盖真实播放/混音/设备 route/AEC。

**已知口径问题（需在实现中纠正）：**

- 五客户端 E2E 的三个 quiet 客户端设 `sensitivity=-65`（门限直通），并关闭浏览器噪声抑制；它是有效的近静音路由测试，但不能宣称“三路 quiet 的输入门限在工作”。
- 原生 `--mic-only` 的 4/4 包含一条 skip，**skip 不能算功能通过**；190 个 Go 测试含 9 个默认 skip，报告必须区分“执行/PASS/FAIL/SKIP”。
- 无人共享时当前代码在 `begin()` 预创建 `mic/screen/sound` 三个 `RTCRtpTransceiver`；其中 `sound` 是**无 track 的空 sender**，不是共享 WebAudio 节点/活轨（`packetsSent=0`、无共享音轨/路由）。SFU 当前要求 offer 恰有 3 个 m-line；严格“空 sender 也不能有”需要改协议/协商，见 §8 决策点。

## 3. 测试分层与发布门禁

### 3.1 分层与触发时机

| 层级 | 内容 | 何时跑 | 目标时长 |
|---|---|---|---|
| L0 Node | 静态/纯函数/门限/格式/导出兼容 | 每次提交 | 约 3 秒 |
| L1 无头 Chrome 全组 | 12 组现有音频组（含故障注入/导出/GC） | 每次提交 | 约 80 秒 |
| L2 五客户端本地 SFU 场景套件 | 本文 §4.2 的短场景（含动作、故障、共享、损伤、导出、释放） | 每次提交 | 约 5–8 分钟 |
| L2N 原生快速套件 | Go（`-tags soundnative`）、C# 39 项、原生本地 SFU 冒烟、互操作烟测 | 每次提交（原生/互通相关必跑；发布必跑全量） | 约 1–2 分钟 |
| L3 发布门禁 | L0+L1+L2+L2N 全量 + 30 分钟网页长稳 + 30 分钟原生长稳 + 互通 + 包校验 | **每个发布候选/标签；必须绑定候选 commit** | 约 40–45 分钟 |
| 人工抽查 | 约 10 分钟线上单真人抽查 | 仅自动化全绿后的每个发布候选一次；不随每次提交 | 约 10 分钟 |

- 30 分钟长稳可以 nightly 预先跑，但**发布用的结果必须绑定同一 commit/包哈希**；代码或配置变化后需要重跑受影响的 L3 项。
- L0/L1/L2 任一失败即停止，不进入长稳/真人；**不能用“重跑直到绿”掩盖确定性失败**（重试规则见失败分流文档）。

### 3.2 发布门禁矩阵（全部为 required）

| 门禁 | 必须满足 | 证据/备注 |
|---|---|---|
| Node 回归 | 全部 pass，无跳过必需断言 | 结果 schema v1；禁止把 skip 计为 pass |
| 无头 Chrome 全部音频组 | 12 组全部 pass + 安全断言 | 结果绑定干净 commit；原始本机路径不提交 |
| 五客户端本地 SFU E2E | 基线 + churn + mic/context + autoplay + sink + share + rebuild/release + export 全部 pass | §4.2 场景矩阵；本地 SFU-only |
| 故障注入 | autoplay 拦截、sinkId 失败/设备消失、AudioContext suspend/resume、**真实 UDP 延迟/丢包/乱序** | 注入方式/替身/真实 API 在结果中逐项标注 |
| 30 分钟自动化长稳（网页） | 30 分钟持续 5 客户端本地 SFU；无结构/资源/连续性回归，导出可用 | 按 §4.6；先完成 WAV/relay 原型与基线标定 |
| 诊断导出 | 每个短场景每轮真实按钮导出并解析；长稳 T0/中段/末段/失败时导出 | 保留 v17 复制/导出能力；schema 3 向后兼容 v17 字段 |
| 资源释放 | route/source/gain/analyser/anchor/context/screen/sound 全释放；GC/进程/端口清理 | §4.7；浏览器与原生都需 |
| 原生自动化 | Go（实际执行子集全 pass）、C# 39、原生本地 SFU 冒烟（含明确 skip 记账）、原生 30 分钟长稳 | 未实现/硬件限制项不得计 pass |
| 网页与原生互通 | native ↔ web 同一本地 SFU 房间、双向真实 Opus 音频、屏幕/可选共享声音按范围 | §5.4 新驱动；当前为空缺 |
| 包/哈希 | 网页/原生发布包审计、`SHA256SUMS`、线上文件一致性 | 沿用现有 verify/发布流程 |

**真人抽查不是提交门禁**；如果自动化全部通过但真人/硬件未做，发布报告必须保留 §6 的未验证声明，是否带声明发布由项目负责人确认。

## 4. 网页端自动化设计

### 4.1 架构与复用

- 保留现有 12 组无头 Chrome 作为快速单机/API/故障层；保留 Node 纯函数与 gate 层。
- 把当前单轮 `scripts/e2e/five-client-sfu.mjs` 抽成可复用五客户端 runner（启动本地 SFU/隔离 Chrome/本地 WS+HTTP 代理/清理/safety/结果生成），在其上增加场景脚本；所有场景输出统一 schema v1 结果。
- **继续不连接生产**：只读本地 `release` 或 `site` 文件、临时本地 SFU（`--club`、回环）、临时 team 凭据；代理/信令显式断言无外部网络、无生产域名、无 `/stats`/`/pc/*` 请求，拒绝非回环目标。
- 复用 `audit-preload` 的原型观测（Source/Gain/Analyser/MediaElementSource/上下文/play/setSinkId/GC），补充：
  - 按用途标记 Source（路由 / 输入采集 / speechMeter / 其他）；
  - 统计当前/累计 route、source、gain、analyser、audio 元素、screen/sound 活轨/节点；
  - 记录 pause→resume 转换（测试侧可由状态变化 + 诊断字段共同计算）；
  - 为 mic 切换/假显示共享提供**测试捕获提供器**（替身明确标注，不改 app 生产逻辑）。
- 新 harness 统一在诊断采集**之后**再取页面/应用异常快照，并检查本地 SFU 进程退出码/stderr 与代理错误，修复现有 E2E 的检查时序与覆盖缺口。

### 4.2 五客户端本地 SFU 场景矩阵

所有场景默认 5 个隔离无头 Chrome、本地 SFU、5 人同房间、全员远端成员 200%（除非场景另有说明）。`轮` 的定义见 §4.3。

| ID | 场景 | 关键操作/条件 | 新增或强化的检查 |
|---|---|---|---|
| WEB-E2E-01 | 基线：5 人全开麦，2 说话 3 近静音，无人共享，200% | 沿用两路谐波说话 + 三路低幅噪声（WAV 含静音间隙的变体见 §4.5）；至少 3 个基线轮 | 每轮九项检查；真实 SFU 入站/出站字段；4 条远端 mic 各 1 Source；无重复 meter；无 screen/sound 活轨/节点；至少首/末轮真实按钮导出；最终 leave 释放 |
| WEB-E2E-02 | 反复加入/离开、开麦/停麦、静音/取消静音 | 至少 3 轮：一名成员离开→重新加入；发布者关麦→开麦；听者 `#deaf` 开/关；共享静音/成员静音语义（按 UI 可用项）；成员音量 200→100→0→200（真实滑杆） | 每动作前后快照；route 数量/重建、source 创建/释放增量、其余成员输出连续；不把成员静音当本地增益变化；诊断导出与最终释放 |
| WEB-E2E-03 | 麦克风切换 + AudioContext 恢复 | 测试捕获提供器切换第二输入（真实 live 合成轨；替身标注）；输出 `AudioContext.suspend()`、阻塞 resume 观察、恢复；输入上下文重建；至少 2 次循环 | 旧轨/旧 processing 节点释放、新轨 `replaceTrack`、无路线/远端 Source 重建风暴、input/output 状态恢复；真实远端流量在恢复后继续；导出/暂停恢复计数 |
| WEB-E2E-04 | 自动播放被拦截与解锁 | 单客户端一远端锚点 `play()` 注入 `NotAllowedError`；确认阻断 UI 与 `unlock`；真实用户手势/点击解锁；另一轮多锚点 | 注入期间其余客户端不受影响；暂停/恢复转换准确；解锁后输出 RMS/峰值恢复、无重复 Source；诊断字段/导出；真实自动播放策略另列未验证/后补 |
| WEB-E2E-05 | 输出设备失效与恢复 | Fake Audio Output 基线；单客户端 `setSinkId` 拒绝/设备列表消失 + devicechange；回退默认；恢复设备后重选 | `sinkError/deviceChanges/playFailures`、输出上下文状态、回退输出有 RMS、无 Source 重建重复、其余客户端不受影响；导出；明确非物理设备 |
| WEB-E2E-06 | 一人共享屏幕后继续语音 | 一人经真实 `#screen` 路径以测试显示捕获（canvas/假 display + 合成 audio track）共享；本地 SFU 转发；远端口径观看/语音；停止共享；可重复 2 次 | 语音 4 条 mic 路由/Source/连续性不回归；共享声音路由单独 Gain/静音；共享轨结束释放；**无人共享阶段无共享音轨/节点**；共享时本地音频 Source 计数正确；导出 |
| WEB-E2E-07 | route 重建与资源释放 | 真实远端 track 结束/移除/重进、切换小队或 leave/rejoin 强制重建；结束后全客户端 leave；GC/原型/进程/端口清理 | `routesCreated/Released`、`sourcesCreated/Released`、active 归零；无旧路由/锚点/节点/上下文残留；GC 后 Source/Gain/Context 存活为 0；无残留 Chrome/SFU/代理/临时目录/端口；导出 |
| WEB-E2E-08 | 受控 UDP 延迟/抖动/乱序（全链路） | 测试专用 UDP relay；先运行 relay 未启用损伤的对照，再启用延迟+抖动+乱序 profile；分轮伤害/恢复 | 注入计数>0；受控期间 jitter/jitterBuffer 平均/乱序/隐藏指标按方向变化；结构/连接/无页错；解除后新窗口恢复连续性；不能用假 `getStats` |
| WEB-E2E-09 | 单观众下行丢包 | 仅一个客户端 downlink 丢包 profile；其余 4 客户端正常 | relay 计数证明只命中目标；目标 inbound lost/concealed/silentConcealed 增加；其余客户端不受影响；恢复后目标连续性恢复；导出对比（对应“只有一名观众异常”规则） |
| WEB-E2E-10 | 单发布者上行损伤 | 仅一名说话者 uplink 丢包/延迟；其余发布者正常 | 发布者出站计数异常、各观众对同一 talker 的 inbound 异常；用于验证“所有人异常 → 发布者/SFU/网络”分流；恢复后正常 |
| WEB-E2E-11 | 诊断导出契约（真实按钮/下载） | 在真实 SFU 场景对所有客户端点击“导出诊断”，Chrome 下载到临时目录，Node 解析；含复制/文本检查 | 文件命名、SHA、schema 3、v17 字段向后兼容、必需字段/文本段齐全、按钮恢复、隐私 toast；与实际 getStats/route 数交叉核对；失败证据首次失败保留 |

- 场景均包含本地-only 安全断言、诊断采集后的最终异常检查、清理验证；失败时保留首次现场（见分流文档）。
- 共享屏幕场景只使用测试显示捕获替身；真实整屏/系统声音采集、真实 5 人观看属于未验证/真人范围，不计入自动化通过声明。

### 4.3 “每轮”检查定义

**轮** = 一个有明确开始/结束和阶段标签的测量周期。短场景每轮包含：

1. **结构/图**：`routes`/`remoteTracks`、每条远端 mic/sound 轨仅 1 个路由 `MediaStreamAudioSourceNode`、`speechMeterSources=0`、`mediaElementSources=0`、`mediaDestinationsForRemote=0`、高亮 Analyser 复用、无共享时无共享活轨/节点、独立 Gain/静音矩阵；累计 `Created/Released` 与当前 active 对账。
2. **RTP**：入站逐流 `packetsReceived/packetsLost/bytesReceived/jitterMs/jitterBufferDelayAvgMs/jitterBufferDelayCumulativeSeconds/jitterBufferEmittedCount/concealedSamples/silentConcealedSamples/concealmentEvents/audioLevel`，出站逐 sender `packetsSent/bytesSent/retransmittedPacketsSent/nackCount/targetBitrate`；记录**累计值并提供与上一轮的窗口增量**，不能只读累计单值；同时记录 SDP 是否协商 `audioLevel`。
3. **AudioContext / 播放**：输入/输出状态、route 的 context 状态；`elementEvents`（pause/playing/ended/error）、**`elementTransitions.pause/resume`**、当前 paused 元素总数、`playFailures`、`sinkError`、设备变化；恢复类场景校验期望的 pause→resume 配对与当前状态。
4. **route/资源**：route 数量、Route/Element/Source 累计创建/释放、当前 active；DOM 锚点/视频/共享节点计数。
5. **信号**：每客户端 master 输出在轮内抽样（短场景至少 20×150 ms；长稳按窗口汇总）的 `meanRms`、`peak`、`silentWindows`；每路 `routeSignals`（现有 Analyser 只读）作为补充，不把 RTP `audioLevel=0` 当作无声。
6. **诊断导出**：短场景每轮对每个客户端真实点击导出并解析（见 WEB-E2E-11）；长稳按 §4.6 的降低频率执行。

**判定基准**：

- 结构/图/上下文/无页错/无残留/导出为硬门禁；基线条件（无注入）要求每个远端轨 1 Source、meter 0、当前 paused=0、output/input running、20/20 窗口无静默、peak<1.0、meanRms>0.02。
- 基线 RTP 的 `packetsLost=0` 为硬判据；`jitter/jitterBufferDelay/concealedSamples/silentConcealedSamples` 必须先做至少 3 次基线标定，采用“本机基线包络 + 趋势/窗口增量”判定，不把单次历史值（如 v17 跑出的 concealed 576/661/649）写死成 0，也不把“packetsLost=0”等同于 RTP 完全正常。
- 损伤场景用**方向/增量/恢复**判定：relay 实际注入计数、目标流的指标变化、未受影响的流保持基线、解除后新窗口恢复标准基线；不能要求损伤期间零丢包/零隐藏。强度/种子固定可复现。
- 指标单位取规范字段（见结果格式），`jitterBufferDelay` 必须同时保留累计秒和平均 ms/窗口增量，避免把累计秒误读为单次延迟。

### 4.4 诊断 schema 3（实施阶段，保持 v17 导出能力）

为满足每轮检查，需要扩展诊断（仅诊断、无音频行为改动；版本号/新发布由确认后决定，建议 schema 3、保留 schema 2 读取兼容）：

- `rtp.inbound[]` 新增/规范化：`silentConcealedSamples`、`concealmentEvents`、`jitterBufferTargetDelay`、`jitterBufferMinimumDelay`、`insertedSamplesForDeceleration`、`removedSamplesForAcceleration`、`totalProcessingDelay`、`totalSamplesDuration`（已有 `concealedSamples`、`jitterBufferDelay`、`jitterBufferEmittedCount` 等保留）。
- `runtime` 新增明确计数：`elementTransitions = { pause, resume, currentlyPaused }`（初始首次起播不算 resume；pause 后再次 playing 才算恢复），保留原有 `elementEventTotals`；`selfMedia = { mic, screen, sound }` 活轨/节点概览，便于区分预协商空 sender 与真实共享媒体。
- 提供/保留窗口快照/增量辅助（或由测试按累计值计算并记录），文本摘要加入 `silentConcealedSamples`、暂停/恢复转换、是否协商 audioLevel；`audioLevel=0` 时注明可能未协商扩展，不据此报告无声。
- 复制/导出按钮、下载文件名与现有 v17 字段保持可用；新增字段不删除 v17 字段，schema 2 旧文件可被结果生成器读取（缺失字段标记 `notCollected`，不能算 pass）。

**Phase 1 实现注记（2027-01-01）**：`selfMedia` 概览落地字段名为 `runtime.liveTracks = {mic, screen, sound}`；预协商空 sender 记录为 `runtime.dormantSendTransceivers`；`runtime.routeCounters = {created, replaced, released, active}`（含 `windowDelta`）；暂停/恢复与时间戳在 `runtime.elementTransitions` 与每条路由的 `elementTransitions`；每次完整 bundle 生成 `sampling` 并给 RTP/route/transition 填 `windowDelta`。清单、兼容读取与隐私规则以 [结果格式 §7.10](AUTOMATION-RESULT-FORMAT-20270101.md) 为准。

### 4.5 真实 UDP 损伤方案（测试专用，不改生产 SFU）

**首选方案（需先做原型验证）：**

- 把现有 E2E 的本地 WS 代理升级为**可解析应用层 JSON 的测试信令代理**；在 SFU→浏览器 answer SDP 与浏览器→SFU `ice` 消息两方向把候选改写为每客户端专属的本机 UDP relay 地址/端口；每客户端/每 PeerConnection 一个 relay；ICE/DTLS/STUN 透传，ICE 建立后按 RTP/SRTP 包施加延迟、丢包、乱序。
- 只改候选地址/端口，不改 ICE 凭据/DTLS 指纹；relay 记录逐包计数（forwarded/dropped/delayed/reordered）与注入配置，供断言和分流。不得 monkeypatch `getStats` 或用假统计。
- 先验证音频-only：本地 SFU 是单 UDP mux，SRTP 加密后 relay 不能按 SSRC 区分音视频；同一 PeerConnection 的音视频会一起受损。屏幕共享场景不做音频损伤，或另设单独阶段并明确限制。
- 需要先做小型 PoC 验证 Pion ICE/DTLS 经候选改写 + 用户态 relay 的连接稳定性、Windows 回环吞吐与时序精度；**未通过 PoC 不进入正式门禁**。
- 备选：WSL2/虚拟机/Linux CI 上的 `tc netem`（不改产品 SFU/代码，但需要管理员/网络拓扑，确定性/环境依赖更高）；或经批准后在本地测试 SFU 构建中加测试专用网络损伤钩子（生产 SFU 不带该钩子）。任何备选都不得改变生产 SFU/线上行为。

**建议损伤 profile（首轮标定用，具体数值可确认后固定并写入 criteria）：**

| Profile | 施加方式 | 期望证据/断言 |
|---|---|---|
| `delay+jitter+reorder` | 单向基础延迟约 80–120 ms + 每包额外 0–80 ms 抖动 + 少量相邻包重排；固定随机种子；持续约 15–20 秒后解除 | relay counters 延迟/重排 >0；受影响流入 `jitter`/`jitterBufferDelayAvgMs`（及目标/最小延迟）较基线上升；乱序可能不表现为 `packetsLost>0`；结构/上下文保持；恢复后新窗口 RMS/静默窗口回到基线 |
| `loss` | 随机丢包约 2–3%（外加固定种子）；持续约 15–20 秒后解除 | relay 丢包计数>0；受影响流 `packetsLost` 增量、`concealmentEvents/concealedSamples` 或 `silentConcealedSamples` 变化；FEC/NACK 可能掩盖一部分，所以不能只断言 lost>0；恢复后无持续新丢包、连续性恢复 |
| `combined` | 延迟+抖动+2% 丢包；发布前门禁的混合 profile | 上述联合证据；不出现 route/context/导出故障 |
| 单观众下行 / 单发布者上行 | 同上但只对指定客户端/发送者链路；见 WEB-E2E-09/10 | 非目标客户端/非目标说话者保持基线，验证决策树的方向性 |

- 测试音频需含**静音间隙/语音样片段**，否则 `silentConcealedSamples` 可能永远为 0（连续谐波无法证明它）；同时保留现有谐波/噪声 stimulus 作为电平可重复的基线刺激，新增 concealment 专用 stimulus 并注明用途。
- WAV 持续 30 分钟：先验证 Chrome fake capture 对文件结束/循环/端部淡出的行为；必要时生成 ≥35 分钟无缝 WAV（或按测试需要提供多段），不能在 30 分钟测试中出现人为周期静音。

### 4.6 30 分钟自动化长稳（网页）

- **入口**：发布门禁专用 `web.soak`/`WEB-SOAK-30M`；先在候选 release 包上跑，绑定 commit/包哈希；每次提交跑 2–3 分钟迷你版（`WEB-SMOKE-MINI`）覆盖动作/恢复/释放，不替代 30 分钟发布门禁。
- **拓扑**：5 个隔离 Chrome + 本地 SFU + 本地代理/relay，纯本地；默认 5 人开麦、2 说话/3 近静音、全员 200%。
- **30 分钟阶段（不含约 60 秒启动预热）**：
  1. **稳态基线 15 分钟**：无动作/无损伤；每 30 秒采集 compact round（每 5 秒取 RTP，每 10 秒进程指标），每 5 分钟一次 GC/堆对象检查；真实按钮导出在 T0、T+15、T+30 及失败时（每个客户端）。
  2. **受控扰动 10 分钟**：固定序列覆盖 join/leave/rejoin、开麦/停麦、静音/取消静音、成员 200↔100、mic 切换、AudioContext suspend/resume、autoplay 注入与恢复、sink 失败与恢复、共享开始/停止、受控 UDP 损伤段；每段后恢复期必须重新满足基线性判据。
  3. **恢复后稳态 5 分钟**：确认指标/缓冲/连续性回到基线，然后全员 leave、GC、清理、退出检查。
- **门禁**：每轮结构/资源/上下文/无页错/无残留；稳态和恢复阶段的 RMS/峰值/静默窗口达标；活跃 route/source/gain/analyser/anchor/context 数不随时间增长（正常稳态应恒定）；累计 RTP 单调、窗口增量无持续恶化；GC 后无残留 Source/Gain/Context/旧处理器；诊断导出可用；进程/端口/临时目录清理。内存/CPU 必须记录并报告；RSS/堆趋势阈值在 3 次基线标定后写入 `criteria`（超标按资源泄漏分流，不能用“过一会儿会降”忽略）。
- **退出/失败**：阶段级超时 + 总体 watchdog（约 35–40 分钟）；失败先落盘首次证据再清理；清理不依赖成功状态。

### 4.7 资源释放与不变式

- 现有单机 `lifecycle`/`rejoin` 继续保留；五客户端每个场景结束都执行 leave→等待→GC→原型计数/DOM/清理检查。
- 原生与网页测试均记录进程树、端口、临时目录；chrome/SFU/代理/本地 native process 均需结束；测试结束检查 17838/UDP、17839/TCP、18080 等无占用（或使用随机空闲端口，不占用固定端口）。
- 新增长期不变式测试：
  - 静态 + 运行态禁止 WebAudio `createDelay/DelayNode/ScriptProcessorNode` 实现入站缓冲；远端路由不得出现额外 `MediaStreamDestination`；单条远端轨一 Source、Analyser 只读复用。
  - 无人共享时无共享音轨/节点/路由；共享时语音与共享声音 Gain/静音独立；共享停止后共享轨/路由释放，语音继续。
  - 预协商空 sender 明确记录为 `dormantSendTransceivers`（不计入共享节点）；是否进一步要求为零见 §8。

## 5. 原生端自动化设计

### 5.1 保留并工程化现有套件

- **Go**：`go test -tags soundnative -count=1 ./...`（约 190 顶层测试；9 个环境门控 skip 必须记账；测试结果映射到结果 schema）；`go vet`；`--codec-test` 与 `LoopbackCapture --check-support/--probe`。
- **C#**：`qa/test_device_routing.py` 39 项，纳入 L2N 与发布门禁；纯逻辑与真实 WinForms 分开报告。
- **本地 SFU 冒烟**：`qa/audio_sfu_smoke.py --mic-only`（隐私安全；原生↔原生，3 功能断言 + 1 明确 skip）；无通话/无隐私音频时才能做完整系统声音模式，必须人工放行窗口与明确记录；不能把 skip 当 PASS。
- **QA 工具**：`native/qa.py`、`qa/capture/bench_gdigrab.py`、`run_window_capture_live.py`、`qa/verify_package.py` 区分“默认套件 / 可选 live / 可见桌面 / 需隐私放行”，在结果中强制标注。

### 5.2 用户要求的原生覆盖与新增/补强

| 用户要求 | 现状 | 计划（先批准后改代码） |
|---|---|---|
| 音频 route 创建、替换、释放 | 假 output/input backend 与重建测试；真实引擎/整链路清理未测 | 补 `newLink`/`bye`/`move`/`shareOff`/停止共享声音/重复 route churn 的清理测试；fake backend 层先做，输出/输入重建保留 AEC/设置；加 goroutine/句柄/子进程残留检查；真实设备项留真人/硬件 |
| 成员语音与共享声音独立音量 | **缺失功能**：只有成员级音量，无共享声音 Gain | 先实现 Go 按 kind 的独立增益（mic/sound 独立 0–200%，沿用成员音量默认），再补混音单元测试、设置协议/C# 控件事件测试、真实混音路径 fake sink 测试与文档；**列为独立功能变更，需负责人批准** |
| fake 麦克风发送与接收 | `--simulate` 500Hz → native↔native 本地 SFU 30 帧；无浏览器/内容/电平 | 保留并扩展为 native↔native 与 §5.4 互通；记录帧数、间隔、是否欠载/丢帧；验证模拟 mic 不触碰真实设备；互操作中增加 web↔native 双向 |
| 设备失效和默认回退模拟 | Go fake backend 较全；正确性/顺序/看门狗已有测试；无真实引擎 | 纳入统一结果；补 fake 引擎经 `record()`/`newLink` 的失败/恢复测试；真实 USB/HDMI 拔插只真人 |
| 重试设备与 endpoint 序号复用 | Go 测试 + C# 39 项纯逻辑；无真实 WinForms/真实 SoundCore 设备引擎 | 保留；补真实 `SoundCore.exe` fake device 测试钩子（如批准）与 WinForms 事件级测试；真实点击/硬件项列未验证 |
| Opus 编码、FEC、DTX | 真实 libopus 测试，覆盖 FEC/DTX/静音不 DTX/单丢包 FEC vs PLC | 保留；纳入统一结果与发布门禁；在本地 SFU/互通中验证实际编码生效（不只看 CTL） |
| 远端 jitter、PLC、FEC、播放 underrun | jitter/PLC/FEC 单元测试扎实；underrun 仅纯状态机，无遥测/真实输出 | 新增 playback underrun/empty tick/prebuffer 计数或测试事件（仅遥测）；用 fake output sink/真实/虚拟设备验证；补真实 RTP 丢包/抖动下本地 SFU 指标；真实硬件听感不自动声明 |
| 屏幕采集、编码、发送、接收 fps 分段统计 | capture/encode/send 有 lavfi/合成窗口测试；received 无自动断言 | 补 received 事件断言与统一四段统计结果（window/目标/实测）；用 lavfi 屏幕→本地 SFU→headless Chrome 观看做自动化四段对账；真实整屏/游戏/真实窗口保留可见桌面/真人范围 |
| 网页-原生互通 | 缺失 | 新建驱动（§5.4）；本地 SFU + 真实 `SoundCore.exe --simulate` + headless Chrome；默认只音频、`sound=false`；可选 lavfi 屏幕视频；断言双向 gotAudio/inbound stats、SFU `/stats`、/静音/退出清理 |

### 5.3 原生 30 分钟长稳（范围与限制）

- 新增 `NATIVE-SOAK-30M`（本地 SFU + native 播放/发送模拟 + 可选 1 个 headless Chrome）；目标：30 分钟无崩溃/无非预期重连/SFU `dropped=0`、RTP 丢包/jitter 无持续增长、内存/句柄无单调增长、退出无残留进程。
- **当前 `SoundCore --simulate` 的限制必须写进报告**：不创建 inputEngine/outputEngine、`audioMix.run()` 直接返回、跳过 AEC/NS；它只能覆盖信令/SFU/Opus 编解码/jitter/FEC/PLC 解码/lavfi 视频；**不能证明真实播放/混音 underrun、设备 route 重建、真实 AEC/AGC**。
- 为把长稳覆盖到真实播放/混音，建议批准新增**仅测试用的 fake native 设备/混音可观测模式**（不改变生产默认路径；fake input/output 引擎、loopback fake 源、underrun/queue 遥测事件），并在 L2N/L3 使用；在此之前，报告必须将“真实设备 route/播放 underrun/AEC 听感”列为未验证。
- 隐私：完整系统声音/进程回环采集会采到其他应用，自动长稳默认只用 fake/`--mic-only`；需要完整回环时用明确人工放行窗口并记录隐私范围，不能静默运行。

### 5.4 网页-原生互通测试设计（新增，当前为空缺）

**拓扑**：本地临时 SFU（`--club`，回环）+ 1 个真实 `SoundCore.exe --simulate` 原生客户端 + 1–2 个隔离无头 Chrome（fake WAV）+ 本地 HTTP/WS 代理；全部使用临时本地 team 凭据，不连接生产。

**步骤**：

1. 构建/启动本地 SFU（与现有 E2E/原生 smoke 相同来源）；`VOICE_IP=127.0.0.1`，临时 `STATE_DIRECTORY`；可选本地 `/stats`（仅回环）供 SFU 统计断言。
2. 原生客户端：临时复制原生包，放入本地 `team.json`→`SoundIsle.team`；运行 `SoundCore.exe --simulate`；通过 stdin 发 join（同一频道）、`mic` 开模拟麦；需要屏幕时 `share`（lavfi 合成画面，`sound=false`）。
3. 网页客户端：本地代理服务 v17/候选发布包；隔离 Chrome + fake WAV 入同一频道；通过真实页面开麦/观看。
4. 断言：
   - 原生 stdout：连接 `connected`、模拟 mic/控件状态、收到网页说话者 `gotAudio{kind:"mic"}` 且帧数/时间达到阈值；如启用 screen，收到视频/或通过观看路径确认；
   - 网页 CDP：成员列表含 `QA-Native`、原生 mic 路由存在、至少 1 个入站 RTP 流有增长、`routeSignals`/RMS 可听；若观看屏幕，`video` 帧/解码计数增长；
   - SFU 本地 `/stats`（若启用）：两端同时在线、对应 source/output 的 packetsIn/packetsSent 增长、dropped 无异常增长、loss/jitter/RTT 在基线范围；
   - 双向、静音、退出清理、无外部网络/无生产凭据；结果写入统一 schema。
5. **范围**：默认 `--mic-only`/音频互通；原生屏幕/系统声音、真实设备采集与真实 chrome 观看硬件行为另行标注；`--simulate` 屏幕是 lavfi 合成而非真实游戏/屏幕；互通不能替代真实听感。
6. **待原型确认**：`hello.club=true` 在正式发布包的行为、同一频道 UI 选择、原生 stdout 事件与 web 观看调用、本地 SFU `/stats` 路径；新驱动实现前必须先做最小互通 smoke。

## 6. 真人抽查与报告口径

- **时机**：L0–L3 全部自动化通过后，每个发布候选只安排一次约 **10 分钟**的真人抽查；每次提交不组织真人测试。
- **最低范围**：一名真人用户进入线上房间（<https://wwryuyin.online>，当前将随新版本更新）；验证麦克风、扬声器、成员音量、共享声音；成员音量/共享声音需要一个远端源时，可由同一测试者用第二台自己控制的设备承担（仍是一名真人、不组织多人测试），否则该项标记未验证。
- **设备类型一次**：真实 USB、蓝牙、声学回声（扬声器/耳机 AEC）、AGC 听感等按设备类型各测一次；结果记录到“真机/听感”台账，设备或相关代码变化时才需重测；AGC 在听感确认前保持默认关闭，不因自动化通过改变默认值。
- **未做真人/无硬件**：发布报告必须包含原文声明“**自动化通过，真实设备听感待验证**”，并列出具体未验证范围（如真实 USB/蓝牙/声学 AEC/AGC、真实系统声音、真实整屏游戏采集、真实网络、生产房间 5 人听感）；不得用“Nodes 通过/本地 E2E 通过”写成“真人听感通过”。
- **当前本机硬件事实**：Win11 Build 26300；有 HyperX Cloud III USB 麦克风/耳机、AMD HDMI/Realtek 输出；**无蓝牙硬件**。蓝牙及真实拔插/声学需额外硬件或现场操作。

## 7. 实施顺序（批准后）

1. **Phase 1 — 诊断与结果基础设施（仅诊断/测试）**：schema 3 字段（`silentConcealedSamples` 等 + pause/resume 转换 + selfMedia 概览）；统一结果生成器/schema 校验/失败分流初版；为现有 Node/Chrome/E2E 输出兼容结果文件。
2. **Phase 2 — 五客户端真实 SFU 场景矩阵**：重构 E2E runner；实现 WEB-E2E-01–07、11（动作、fault、share、重建、释放、每轮导出）；补测试捕获提供器、网络本地-only 断言、错误时序、GC/进程清理。
3. **Phase 3 — 真实 UDP 损伤与长稳**：UDP relay/SDP+ICE 候选改写 PoC；WEB-E2E-08–10；WAV 静音间隙/长时长方案与基线标定；WEB-SMOKE-MINI + WEB-SOAK-30M；30 分钟证据与资源趋势。
4. **Phase 4 — 原生缺口与互通**：独立共享声音音量（先功能实现与评审）；route 生命周期/under-run 遥测/fps received；原生 30 分钟 soak 范围（决定 fake 设备测试模式）；网页-原生互通驱动与本地 SFU 双向烟测；统一结果纳入原生 Go/C#/SFU。
5. **Phase 5 — 发布门禁演练**：干净提交上跑完整 L3；生成干净浏览器摘要、E2E/互通/长稳证据；包审计；自动化全绿后再安排一次真人抽查；发布报告如实列未验证项。

**约束**：Phase 1–4 不主动改播放恢复、抖动缓冲、输出设备、SFU、码率、UDP、AEC、AGC、降噪；测试发现的真实产品缺陷另开失败单和证据，经批准才修复；任何修复重跑全部门禁。唯一已知需要先批准的功能缺口是原生共享声音独立音量。

## 8. 原待确认决策点（已由 2027-01-01 批准解决，保留设计背景）

1. **“无人共享时不创建 screen/video/共享声音节点”的口径**：当前没有共享音轨/WebAudio 节点/路由，但在 `begin()` 预建 `mic/screen/sound` 三个空 `RTCRtpTransceiver`（`sound` 空 sender 0 包）；SFU 当前要求 offer 恰有 3 个 m-line。建议自动化把“节点”定义为 **WebAudio 节点 + 共享活轨/路由**，空预协商 sender 作为 `dormantSendTransceivers` 记录且不计为共享节点；若要求连空 sender 都为零，需要单独立项评审 SFU/协商改动（本轮不做）。
2. **原生独立共享声音音量**：当前功能缺失。是否批准在批准计划后实现（Go 按 kind 独立增益 + C# 控件/协议 + 测试）？否则该项原生自动化无法达到 pass，只能列为功能未实现/未验证。
3. **30 分钟长稳范围与原生 fake 设备测试模式**：网页 30 分钟纳入必跑（建议）；原生 30 分钟 `--simulate` 只能覆盖 SFU/编解码/jitter/视频，若要求覆盖真实播放/混音 underrun/设备 route，需要批准仅测试用的 fake native device/engine 注入与遥测，否则这些项保留“未验证”。
4. **UDP 损伤实现路线**：首选“测试专用 WS/SDP+ICE 候选改写 + 本机每客户端 UDP relay”，实施前先做 PoC；备选 WSL/Linux `tc netem` 或经批准后本地测试 SFU 损伤钩子。三者都不改生产 SFU/线上；若 PoC 不可行请指定备选。
5. **诊断版本与发布**：是否批准 schema 3 诊断扩展作为下一网页候选（保留 v17 导出能力与字段），以及具体版本/标签名；自动化门禁通过、真人抽查未做时，是否允许带“自动化通过，真实设备听感待验证”声明发布（本计划默认允许但必须显式声明，最终由负责人定）。

## 9. 附：现状审计关键依据（只读）

- Web：`scripts/e2e/five-client-sfu.mjs`（当前单轮 22 断言、fake WAV 60 秒、末尾一次测量、`diagnosticsFull()` 写文件）；`tests/browser/suites/*` 12 组单机；`site/app.js` 预协商 `addTransceiver`（约 1711–1733 行）、诊断字段（约 1096–1173 行）；`tests/browser/results/summary.json`（455/455 + 14/14）；v17 E2E bundle（`silentConcealedSamples` 仅在 raw）。
- Native：`native-app/app/audio_devices_windows_test.go`（fake backend route/设备恢复/underflow 相关）、`audio_native_windows.go`（音量按成员、test 跳过 mixer/引擎、`--simulate`）、`native-app/native/SoundIsle.cs`（无共享声音控件）、`qa/audio_sfu_smoke.py`（native↔native、`--mic-only` 跳过 1 条）、`qa/test_device_routing.py`（39 项纯逻辑）；rc.14 证据 `qa/evidence/audio-native-rc14-20261230/`。
- 详细事实与缺口来自本次只读审计，未运行新的耗时测试、未修改源码；先前 2027-01-01 的 v17 测试结果仍是当前线上基线；本计划不把历史 v16 的 15/15 文档指向当作当前 E2E 结果（该结果文件已被 v17 22/22 覆盖，历史在 Git `c0efbdb`）。
