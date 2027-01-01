# SoundIsle 自动化测试失败分流规则（提案 v1）

日期：2027-01-01。状态：**规则已获项目负责人接受，Phase 1 起按此执行**。配套：[测试计划](AUTOMATION-TEST-PLAN-20270101.md)、[结果格式](AUTOMATION-RESULT-FORMAT-20270101.md)、[结果 schema](automation-result.v1.schema.json)。

## 1. 目的与红线

本规则用于自动化失败后的**定位、分级、责任人与下一步**，不是“让测试变绿”的修复手册。

- **先保留首次失败证据，再分类**：结果 JSON、首次失败的诊断 JSON/文本、QA audit、relay 注入计数、本地 SFU stderr/退出码与 `/stats`、原生 stdout/日志、环境与包哈希。失败后不要立刻清理或重跑覆盖现场。
- **失败不等于已定位**：本文件只把现象收敛到 bucket；根因需要对应负责人用证据确认。证据不足时写 `confidence=low` / 待补证据，不能猜。
- **未经证据与批准不改音频行为**：不得凭一个失败修改 SFU、码率、UDP 缓冲、AEC、AGC、降噪、播放恢复、抖动缓冲或输出设备逻辑；不得重新部署 v16/v15。
- **只有 INFRA / ERROR 允许限定重跑**；断言失败不得“重跑到绿”。任何测试期望/阈值调整必须走信号 `TRIAGE-EXPECTATION`，附基线与复核记录，不得为了让失败消失而放宽门禁。
- **不得把 skip 记为通过**：无硬件/隐私跳过的项目进“未验证”，不算功能通过；必测项缺失导致发布门禁不通过。

## 2. 证据采集顺序

1. **锁定被测对象**：结果 `git.head`/`dirty`、网页包哈希/版本、原生包/二进制哈希、本地 SFU 哈希、Chrome 版本、测试脚本提交；发布门禁必须 `dirty=[]`。对象不一致 → `TRIAGE-INFRA`。
2. **检查本地-only/安全断言**：是否访问外部网络、生产域名、固定生产房间或生产团队凭据；自动运行出现 `productionTouched=true` → 立即 stop-the-line（安全违规，不进入普通失败分流）。
3. **检查夹具/注入是否真的发生**：relay counters、fake WAV 参数、autoplay/sink 注入记录、fake display/mic 替身标记、`scope.faultInjection[]`；注入未生效导致“未看到预期损坏/指标不变” → `TRIAGE-FIXTURE`，不是产品通过/失败。
4. **保留首轮数据**：在收敛前保存失败轮的诊断 bundle、`rounds` 快照、客户端/服务端日志、进程/端口状态；后续重跑另存 runId，不覆盖首轮。
5. **按证据分流**：用 §4 决策顺序 + §5 bucket 表；先定主 bucket，次要失败逐条列出。

## 3. 自动初分类与人工确认

runner 可按断言 ID 前缀给出**建议 bucket**（写入 `triage.buckets[].bucket`，`confidence` 初始 `low/medium`）；负责人复核后改为 `high` 或改判。

| 断言/现象前缀 | 建议 bucket |
|---|---|
| `SAFE-*` 失败、Chrome/SFU/代理启动失败、端口占用、watchdog、无结果 JSON、未知异常 | `TRIAGE-INFRA` |
| relay 未注入/计数为 0、fake WAV 端部静音、注入器未命中、基线阈值未标定 | `TRIAGE-FIXTURE` |
| 同一断言首次 fail、复跑又 pass、无代码变更 | `TRIAGE-FLAKY` |
| `WEB-GRAPH-*`（第二 Source、meterSources>0、MediaElementSource、Analyser 未复用） | `TRIAGE-GRAPH` |
| `WEB-SHARE-*`（无共享却有共享活轨/节点/路由，或共享破坏语音/串音/独立静音失效） | `TRIAGE-SHARE` |
| `WEB-LIFE-*`、`WEB-RES-*`（route 数量、重构、释放、DOM/GC/进程残留） | `TRIAGE-LIFECYCLE` |
| `WEB-PLAY-*`（单客户端暂停/恢复、输出上下文、playFailure/sinkError、音频元素状态） | `TRIAGE-PLAYBACK` |
| `WEB-GAIN-*`（只在 >100% 或共享/语音增益/静音矩阵失效、削波/限幅异常而 RTP 正常） | `TRIAGE-GAIN` |
| `WEB-RTP-*`、`WEB-IMP-*`（丢包/抖动/隐藏/bytes/targetBitrate 异常，按 §4 再分方向） | `TRIAGE-RTP` |
| `WEB-DIAG-*`（按钮、下载、schema、字段、文本、隐私提示失败） | `TRIAGE-DIAG` |
| `NATIVE-ROUTE-*`（route 创建/替换/释放、设备失败/默认回退/重试/序号复用） | `TRIAGE-NATIVE-ROUTE` |
| `NATIVE-AUDIO-*`（Opus/FEC/DTX） | `TRIAGE-NATIVE-AUDIO` |
| `NATIVE-JITTER-*`（远端 jitter/PLC/FEC/underrun） | `TRIAGE-NATIVE-AUDIO` |
| `NATIVE-FPS-*`（采集/编码/发送/接收分段统计） | `TRIAGE-NATIVE-FPS` |
| `INTEROP-*`（web↔native 单向/双向、SFU 统计、观看/退出） | `TRIAGE-INTEROP` |
| 需求列出但产品当前无实现（如原生独立共享声音音量） | `TRIAGE-FEATURE-GAP` |
| 测试期望/阈值与文档/基线不符 | `TRIAGE-EXPECTATION`（需复核） |

最终以证据与 §4/§5 为准；自动标签不是结论，也不改变 `gate.eligible`。

## 4. 证据决策顺序（先边界，后组件）

### Step 1：先确认“是不是可靠复现/可靠性问题”

- 是否有 `status=error`/超时/启动失败/端口冲突/Chrome 崩溃/SFU 非预期退出？→ 先按 `TRIAGE-INFRA` 修环境或夹具，保留首次日志；只有证明是产品导致进程崩溃才转产品 bucket。
- 断言是否只在某一轮、某一次出现？同 commit、同环境复跑是否稳定？首次失败必留；若复跑通过 → `TRIAGE-FLAKY`，不得直接放行发布，需定位（环境/时序/阈值/真实随机问题）。
- 注入是否被 relay/fixture 证实？relay counters=0、WAV 无静音段而期待 `silentConcealedSamples` 增长、fake 注入未命中 → `TRIAGE-FIXTURE`。

### Step 2：按影响范围分边界

记录并比较：**所有客户端 vs 单一客户端；所有说话者 vs 单一发布者；所有轮/阶段 vs 仅某动作/仅损伤/仅恢复；仅 100% vs 仅 >100%；仅共享/仅故障；原生↔web 方向**。

| 观察 | 首查方向（按用户既定决策规则） |
|---|---|
| 所有客户端同时异常 | 发布者出站、SFU 入站/转发、网络/relay、公共输入；查询各发布者 `bytesSent/packetsSent/targetBitrate`、SFU `/stats` 与 stderr、relay counters |
| 只有一名观众异常 | 该观众下行/抖动缓冲、播放/暂停状态、输出设备；对照其诊断与其余客户端基线 |
| 只有一名发布者相关异常（其他发布者正常、所有观众看到该发布者差） | 该发布者上行/采集/编码/SFU 入站；检查其出站与各观众对它的入站 |
| RTP 统计正常但仍卡/无声 | WebAudio 图（重复 Source/额外 Destination/DelayNode）、audio 元素暂停/恢复、输出设备、Bluetooth（未自动化，列未验证）；检查 routeSignals、元素事件、output context |
| 只在 >100% 音量时异常 | 成员/共享 Gain、总线、limiter、outputGuard；比较 100% 与 200% 的峰值/RMS/静默窗口 |
| 只在共享屏幕时语音异常（或无人共享却出现共享节点） | 共享/语音节点隔离、独立 Gain/静音、共享启动/结束释放；仍在共享时看每个远端 mic 轨是否仍 1 Source |
| 一次 fault 动作后不恢复（autoplay/sink/suspend/mic switch） | 对应恢复路径；先确认故障注入已解除且动作确实执行；再查元素暂停/恢复、上下文、Sink 错误、输入处理器重建 |
| 原生↔web 互通异常 | 按“native 发送 → SFU 转发 → web 接收”和反向分段；用 SFU `/stats`、native stdout、web diagnostics 定位哪一段计数不增长 |
| 仅诊断导出/字段失败 | 诊断功能/夹具；在音频断言仍通过时不要把诊断失败改判成音频问题，也不要把音频通过当作导出通过 |
| 无共享但有 `dormantSendTransceivers`；无 `DelayNode` 等 | 若按已确认口径只是空预协商 sender，**不是失败**（记录为 info）；严格零 sender 属 `TRIAGE-FEATURE-GAP`/设计变更，另行批准 |

### Step 3：按证据字段复核（避免误判）

- **不能只看 `packetsLost`**：其增量=0 但 `concealedSamples`/`silentConcealedSamples` 增长、`jitterBufferDelayAvgMs` 上升时，仍可能是抖动/迟到/丢包隐藏。v17 历史本地运行已出现 `packetsLost=0`、`concealedSamples` 为 576/661/649 的情况。
- **`jitterBufferDelay` 是累计秒数**：比较窗口增量/平均 ms，不能把累计秒数直接当单次延迟；以结果规范字段 `jitterBufferDelayAvgMs` + 原始累计为准。
- **`audioLevel=0`**：若 SDP 未协商 `ssrc-audio-level`（结果 `sdp.audioLevelNegotiated=false`），为 0 不是无声证据；以 `routeSignals`（现有 Analyser 只读）和实际输出 RMS 补证。不要把该字段失败判成发布者/SFU 故障。
- **`silentConcealedSamples`**：只在静音段发生隐藏时增长；测试音频无静音段时持续为 0 不能证明正常/不能证明失败；检查 stimulus/阶段。v17 schema 2 缺失该规范字段时属 `TRIAGE-DIAG`/诊断缺口，不得从 raw 里“手工证明通过”却报告规范检查通过。
- **`packetsLost` 与恢复**：NACK/FEC 可能修复丢包；损伤测试以 relay counters + 多指标方向/增量 + 恢复判据为准。基线无注入却出现新的持续丢包/隐藏/超出标定包络 → 进入 RTP 调查。
- **`playing` ≠ resume**：必须用 schema 3 `elementTransitions.pause/resume` 与当前 paused 数；旧字段 `playing` 含首次起播，不能冒充恢复次数。
- **`scope` 与 skip**：合成/故障注入通过不能写真实设备/听感通过；必需 skip 不得通过门禁；`--mic-only` 的 skip 不能算系统声音通过。

## 5. 分流 Bucket 表

每个失败记录至少含：`bucket`、`severity`、`owner`、`assertionIds`、`runId/roundId`、`evidence[]`、`nextAction`、`confidence`。Bucket 定义、必备证据与禁止事项：

### `TRIAGE-INFRA`
- **定义**：测试环境/基础设施故障，未得到有效产品观测：Chrome/SFU/代理/native 启动失败、端口冲突、watchdog/超时、结果写不出、CDP 异常、磁盘/权限问题。
- **必备证据**：错误栈/退出码、进程与端口快照、环境/版本、同 commit 重跑记录（仅限 error）。
- **下一步**：环境负责人修复并重跑同一 commit；保留首轮 error 结果；连续复现则升级基础环境问题。
- **禁止**：把环境 error 当产品通过或产品失败；反复重跑到绿后删除首轮。
- **发布影响**：阻断（required 套件为 error/未完成）。

### `TRIAGE-FIXTURE`
- **定义**：测试夹具/注入/阈值标定错误：relay 计数为 0、注入未命中、WAV 行为与预期不符、假设备替身未生效、基线阈值未标定或明显不合理。
- **必备证据**：relay counters/注入日志、stimulus 参数与波形属性、基线对照轮、夹具代码/配置路径。
- **下一步**：测试负责人修夹具/重新标定；用相同 commit 复跑并保留原结果；涉及基线阈值须记录旧/新值与依据。
- **禁止**：用“夹具问题”解释断言失败而不给注入/基线证据；悄悄改阈值以免除产品问题。
- **发布影响**：阻断，直到有效测试完成。

### `TRIAGE-FLAKY`
- **定义**：同一 commit/环境同一断言时过时不过，且尚未确定是测试时序/环境抖动还是间歇性产品缺陷。
- **必备证据**：至少首轮 fail + 复跑结果（保留所有 run）、差异、round 指标、系统负载/GC/进程状态；不得只保留成功轮。
- **下一步**：测试负责人 + 对应产品 owner 联合定位；必要时增加重复/压力与诊断；定位前不得作为稳定通过。
- **禁止**：通过重跑删除失败、把 flaky 计为 pass、用“已知抖动”结案。
- **发布影响**：阻断发布，除非负责人书面接受具体风险并在发布报告列出（默认不放行）。

### `TRIAGE-GRAPH`
- **定义**：每条远端轨不是唯一播放源、出现重复 `speechMeter`/额外 Source/MediaElementSource、Analyser 未复用、播放链重复或 WebAudio 入站重复缓冲。
- **必备证据**：`graph.remoteTracks[].sources`、QA 原型明细/堆栈、trackId↔Source 映射、是否自定义 Delay/队列（静态/运行态）。
- **下一步**：Web 图负责人定位；先证明是否为 app 行为（区分 QA 自己的探针，`ownNodes` 过滤）；修复需另批准并重跑全门禁。
- **禁止**：用提高阈值/忽略 speechMeter 源过关；把重复源归咎于 SFU/网络。
- **发布影响**：blocker。

### `TRIAGE-SHARE`
- **定义**：无人共享时出现共享音频/视频活轨或 WebAudio 节点/路由；共享期间破坏语音（Source/路由重复、语音静音/断续）；共享声音与成员语音 Gain/静音不独立；停止共享未释放。
- **必备证据**：共享阶段/无共享对照轮的 `liveTracks`、`screenNodes/sharedSoundNodes`、`remoteTracks`、Gain/静音矩阵、屏幕/共享轨结束前后快照、`dormantSendTransceivers` 与真实 track 的区分。
- **下一步**：Web 共享/音频 owner；若只是空预协商 sender 且与确认口径一致，标 info 不判失败；若要求严格零 sender，转 `TRIAGE-FEATURE-GAP` 并评审 SFU 协商。
- **发布影响**：blocker（真实共享失效或音频回归）。

### `TRIAGE-LIFECYCLE`
- **定义**：route 数量不符/未重建、`Created/Released` 不对账、离开后 DOM/锚点/节点/上下文残留、GC 存活非零、重复动作后活跃计数增长、未清理进程/端口/临时目录。
- **必备证据**：每轮 counters/active 差值、final after-release、GC/原型查询结果、DOM/context/process 列表、`cleanup` 记录。
- **下一步**：Web 生命周期 owner（或测试清理 owner 若仅是测试进程）；先复现最小动作序列；修复必须带 Node/Chrome/E2E/GC 回归。
- **禁止**：只断言“页面没了”而不检查 WebAudio 对象；把测试自己持有的对象计入 app 泄漏。
- **发布影响**：blocker。

### `TRIAGE-PLAYBACK`
- **定义**：单客户端/单观众声音异常、元素 paused/无法恢复、输出 AudioContext suspended/closed/interrupted（非注入阶段）、sinkError/playFailed 导致无声、暂停/恢复计数与预期不符；RTP/routeSignals 正常但本机无输出。
- **必备证据**：该客户端 elementTransitions/current paused、playFailures/sinkError、output state、deviceChanges、routeSignals、master RMS/peak/silentWindows；与正常客户端对照；注入动作确认已解除。
- **下一步**：Web 播放/输出设备 owner；区分真实设备（需真人/硬件）与模拟注入场景。
- **禁止**：在未确认 RTP/图正常前改抖动缓冲或 SFU；把自动播放注入场景通过写成“真实 autoplay 策略通过”。
- **发布影响**：blocker（基线/恢复失败）；若只影响未验证真实硬件范围，转未验证而非自动通过。

### `TRIAGE-GAIN`
- **定义**：只在 >100% 时出现削波/爆音/静默/失声，或语音/共享独立 Gain/静音矩阵失效、limiter/outputGuard/bus 行为异常；RTP/图正常。
- **必备证据**：100% vs 200% 轮 RMS/峰值/静默窗口、targetGain/gainNodeValue、limiter/guard 诊断、共享/语音静音矩阵、routeSignals。
- **下一步**：Web 增益/限幅 owner；确认是否诊断证明问题后再改链。
- **发布影响**：blocker（若基线/恢复或独立静音失效）；仅在 200% 且预期容差内可记录为非阻断观察，但需负责人确认。

### `TRIAGE-RTP`
- **定义**：RTP 指标异常（丢包/抖动/缓冲延迟/隐藏/bytes/码率）或损伤注入结果不符合预期；按 Step 2 再分“全部/单观众/单发布者/SFU/网络”。
- **必备证据**：受影响/未受影响客户端的入站与出站指标（累计+窗口增量）、SFU `/stats`（users/sources/outputs/packetsIn/out/dropped/upstream loss/jitter/RTT）、relay counters、SDP 扩展/`audioLevel`、恢复阶段与基线；损伤配置/种子。
- **下一步**：
  - 基线无注入异常 → Web RTP/播放 owner + SFU 观察（**先取证，不改 SFU/码率/UDP**）；
  - 损伤注入且方向符合 relay 计数 → 先确认是否在预期容差/恢复内；超出则测试/夹具或产品恢复问题按证据细分；
  - 单发布会话/单观众与方向一致 → 按发布者上行/SFU 入站/观众下行分别定位。
- **禁止**：只看 `packetsLost`、把 `audioLevel=0` 当唯一证据、没有 SFU/relay 证据就改服务器；把损伤预期结果误判为产品缺陷。
- **发布影响**：blocker（基线/恢复异常或注入验证失败）；需按发布标准修复或证明并获批准。

### `TRIAGE-DIAG`
- **定义**：导出按钮/下载/JSON 解析失败、schema/版本/字段缺失（含 `silentConcealedSamples`、pause/resume 等）、文本段缺失、字段与实际状态不一致、v17 能力回归。
- **必备证据**：按钮/下载记录、文件 SHA/字节、解析错误、缺失字段列表、实际 bundle/文本、浏览器控制台/下载目录；区分 schema 2 v17 兼容文件与 schema 3 要求。
- **下一步**：诊断 owner；保持 v17 导出能力与字段；修复后跑导出契约测试。
- **发布影响**：blocker（发布门禁明确要求诊断导出）。

### `TRIAGE-NATIVE-ROUTE`
- **定义**：原生 route 创建/替换/释放、设备失效/默认回退/重试/endpoint 序号复用/设备列表刷新失败。
- **必备证据**：Go/C# 失败测试、fake backend 序列/时钟、原生 stdout controls/notice/retry、真实或测试设备状态、进程/句柄残留；区分真实设备/驱动与假后端。
- **下一步**：原生设备/核心 owner；真实硬件项列真人验收，不用自动化替代。
- **发布影响**：blocker（自动化覆盖的 route/设备逻辑）；真实硬件未测列未验证。

### `TRIAGE-NATIVE-AUDIO`
- **定义**：原生 Opus/FEC/DTX、jitter/PLC/FEC、播放 underrun/遥测失败。
- **必备证据**：Go 测试输出、真实 libopus 测试数据、jitter/PLC/FEC 场景、underrun/queue 遥测（如已实现）、本地 SFU/互通中的实际编解码计数；注明合成 vs 真实网络/设备。
- **下一步**：原生音频 owner；需要新遥测/测试模式时先补测试可观测性（不改生产音频默认）。
- **禁止**：用纯状态机测试宣称真实播放无 underrun；用 mic-only/短时冒烟宣称完整系统声音已验证。
- **发布影响**：blocker（自动化覆盖范围）；真实听感/硬件列为未验证。

### `TRIAGE-NATIVE-FPS`
- **定义**：原生采集/编码/发送/接收 fps 分段统计不符、screen 共享接收失败、四段对账差异。
- **必备证据**：capture/encode/send/receive 分段、目标/实测/窗口、lavfi 或真实窗口模式、Chrome 解码/接收计数、丢帧/编码器回退提示。
- **下一步**：原生视频/QA owner；区分 lavfi 合成、可见合成窗、真实整屏/游戏；received 必须有自动断言。
- **发布影响**：blocker（自动化覆盖范围）；真实整屏/游戏/多观看者列未验证/真人。

### `TRIAGE-INTEROP`
- **定义**：网页-原生同一本地 SFU 房间双向互通失败：任一端未入/未连接、mic/screen/sound 未收到、SFU stats 不增长、静音/退出异常。
- **必备证据**：native stdout（join/connected/controls/gotAudio）、web diagnostics（peers/routes/inbound stats）、SFU `/stats`、信令/频道、退出清理、双方版本/包哈希；按方向分段定位。
- **下一步**：互通/两端 owner 联合；先在本地最小互通 smoke 定位，不在生产房间调试；不要因一端失败直接改 SFU/码率。
- **发布影响**：blocker（发布标准明确要求）。

### `TRIAGE-FEATURE-GAP`
- **定义**：需求所列功能尚未实现，自动化断言正确地失败（当前已知：原生无独立共享声音音量；若负责人要求严格零预协商 sender，当前 SFU/协商也不支持）。
- **必备证据**：源码/UI 证据、需求条目、失败断言；测试不得被改成 skip 来假装通过。
- **下一步**：立功能变更单（单独设计/实现/评审/回归），经批准后实施；在实现前发布报告必须列“未实现/未验证”，不可包装为测试环境问题。
- **发布影响**：若属发布必需需求 → 阻断；否则书面列为未验证/未实现。

### `TRIAGE-EXPECTATION`
- **定义**：测试期望/阈值/文档与实际设计或已标定基线不一致。
- **必备证据**：设计/需求引用、基线标定数据（至少 3 次）、旧/新阈值差异与统计理由、复核人。
- **下一步**：测试 owner + 产品 owner 复核后修改测试/文档，保留变更记录；结构/安全不变式不能因“阈值不合适”被放宽。
- **发布影响**：修正前阻断该门禁；不得直接把失败改绿。

### `TRIAGE-UNVERIFIED`（不是失败 bucket）
- 真实 USB/蓝牙/3.5mm/HDMI 拔插与切换、真实耳机/扬声器听感、真实扬声器 AEC/NS、AGC/降噪听感、真实系统声音回环、真实整屏/游戏采集、真实公网/生产 5 人房间；自动化本地测试无法真实覆盖。
- 无真人/硬件时：写入 `unverified[]` 与发布报告；用原文“**自动化通过，真实设备听感待验证**”；不得写“真机已验收/听感通过”。有相应硬件但未测，也列未验证而不是 pass。
- 蓝牙当前本机无硬件；USB/HDMI 有硬件但真实拔插/声学仍需现场；完整系统声音回环需隐私放行窗口。

## 6. 严重级别与发布阻断

| 级别 | 示例 | 发布处理 |
|---|---|---|
| `blocker` | 重复 Source/meter、route/资源泄漏、导出失败、基线无声/削波、必须门禁失败或 skip、互通失败、安全违规、诊断字段缺失导致无法验证 | **禁止发布**；修复并全量重跑 |
| `major` | 单客户端恢复失败、受控损伤后不恢复、RTP 持续异常、必要故障注入响应错误、原生 route/编码/underrun 自动覆盖失败 | 默认禁止发布；如属未验证真实硬件范围则转未验证并明确声明（须负责人确认） |
| `minor` | 非阻断提示/次要统计偏差、不影响音频或导出 | 记录、排期；不自动算通过门禁 |
| `info` | 已知空预协商 sender、`audioLevel` 未协商为 0、历史观察值 | 写报告/口径说明，不判失败 |

- 任一 required 套件 `fail`/`error`/`blocked` 或必需断言 `skip` → `gate.eligible=false`，发布汇总为不可发布。
- 全部 required 自动化通过但无真人抽查 → 可以进入发布判断，但报告必须显式列未验证与原文声明；由项目负责人最终确认。
- 同一次运行有多个失败：逐条记录；主 blocker 置顶；不要用一个“主因”吞掉其他断言失败。

## 7. 重跑与证据保留

- 仅 `TRIAGE-INFRA` / 必要夹具修复后的 `TRIAGE-FIXTURE` 允许重跑；同 commit 重跑结果必须保留首轮并另起 `runId`；连续 2 次环境复现即升级 infra。
- 断言失败原则上不自动重跑；为判断 flaky 可做限定重复（如 3 次），所有结果保存并标 `TRIAGE-FLAKY`，不得只保留成功一次。
- 重跑前确认故障注入/本地 SFU/Chrome 已清理；不能用重跑掩盖端口/进程残留。
- 产物保存：失败诊断完整 JSON（脱敏后证据/原始本地留存）、首轮结果、日志/截图、relay/SFU stats；发布前不删除未结案失败记录。

## 8. 失败单模板

```text
ID: FAIL-<日期>-<序号>        runId / roundId / phase:
commit / package hashes:        environment:
断言 ID / 名称 / expected / actual:
首次失败时间 / 复跑记录:
主 bucket:                     次要 bucket:
severity:                      confidence:
影响范围: 全部客户端 / 单观众 / 单发布者 / 仅 >100% / 仅共享 / 仅原生 / 仅 web / 仅互通 / 仅诊断
证据链接: 结果 JSON / diagnostics / relay counters / SFU stats/stderr / 原生 stdout / 日志截图
直接结论（只写证据支持的）:
待排除假设:
负责人 / owner:
下一步任务（含是否需代码改动/评审）:
发布影响: blocked / needs risk decision / unverified scope
```

## 9. 典型样例

| 现象 | bucket / 下一步 |
|---|---|
| 所有 5 客户端基线 packetsLost>0，jitter/concealed 增长；无 relay 注入；发布者出站异常；SFU dropped/upstream loss 上升 | `TRIAGE-RTP`；先查发布者/SFU/网络；未获批准不改 SFU/码率/UDP；保留全部客户端诊断与 SFU stats |
| 仅 QA-Q4 输出静默，其 RTP 正常、routeSignals 有值，但 elementTransitions.pause>0 且未恢复 | `TRIAGE-PLAYBACK`；检查该观众暂停/恢复、输出设备/上下文；不要改 SFU |
| 只有 200% 轮出现 peak>1/静默；100% 正常 | `TRIAGE-GAIN`；检查 Gain/limiter/guard 与元素暂停；无证据不改总线/限幅 |
| 无人共享却出现 `sound` Source 或 `liveTracks.sound=true` | `TRIAGE-SHARE`/`GRAPH`；确认是否真实共享活轨/节点；仅有预协商空 sender 则在确认口径下记 info |
| 共享开始后某远端 mic 轨 sources=2 | 主 `TRIAGE-GRAPH`（单播放链失败），次 `TRIAGE-SHARE`；检查共享/高亮路径 |
| relay 显示 2% 丢包注入生效，目标流 concealed/silentConcealed 增加，无页错，解除后 10 秒恢复基线 | 预期损伤结果（非产品失败）；记录到 RTP/恢复断言；若指示的阈值不符再按 `TRIAGE-FIXTURE`/`TRIAGE-RTP` 复核 |
| 基线运行 `silentConcealedSamples` 字段缺失，其他音频断言通过 | `TRIAGE-DIAG`；不得把未采集当 0 通过；补 schema 3 后重测 |
| native 独立共享声音音量测试因无控件失败 | `TRIAGE-FEATURE-GAP`；先实现功能并评审，不能改成 skip |
| `audio_sfu_smoke --mic-only` 报 4/4 但系统声音项 skip | 不判失败但**不能算系统声音通过**；系统声音未验证写入报告；需要完整模式须隐私放行 |
| 原生长稳 `--simulate` 通过但无真实播放/under-run/设备 route | 自动化通过范围仅限模拟；真实设备 route/播放/听感列未验证；如需自动覆盖，批 fake 设备测试模式 |

## 10. 责任与升级

- **测试/夹具**：测试脚本、relay、结果/格式、清理与环境；`TRIAGE-INFRA`、`FIXTURE`、`FLAKY`（联合）与 `EXPECTATION` 复核。
- **Web 音频/播放**：图/生命周期/播放恢复/增益；`TRIAGE-GRAPH`、`LIFECYCLE`、`PLAYBACK`、`GAIN`。
- **Web 诊断**：`TRIAGE-DIAG`。
- **原生设备/核心**：`TRIAGE-NATIVE-ROUTE`；原生音频/视频按 `NATIVE-AUDIO`/`NATIVE-FPS`。
- **互通**：两端 + 集成 owner 联合（`TRIAGE-INTEROP`）。
- **项目负责人**：决定是否批准改动、是否带未验证声明发布、是否接受特定 flaky 风险；**不批准无证据的 SFU/码率/UDP/AEC/AGC/降噪/恢复逻辑修改**。
- 安全违规（连接生产/使用生产凭据/外部网络）立即停止并上报，不按普通失败处理。

## 11. 已批准口径（与计划 §8 对应）

1. **已确认**：无人共享 = 无共享 WebAudio 节点/共享活轨/共享活跃 route；预建空 `RTCRtpTransceiver` 保留并记录为 `dormantSendTransceivers`，不改 SFU/SDP。严格零 sender 属于后续设计变更。
2. **已批准**：原生共享声音独立音量在 Phase 4 实现（Go mic/sound 独立增益、C# 控件、独立静音、JSON `kind`）；实现前的相关失败按 `TRIAGE-FEATURE-GAP`，不得改成 skip 过关。
3. **已批准**：原生 30 分钟使用仅测试环境 fake device/engine 注入覆盖播放/混音/underrun/设备 route 状态，不改变生产行为；真实硬件/听感仍列未验证。
4. **已确认**：真实自动播放策略、真实屏幕/系统声音采集、真实设备/声学/听感、真实网络和生产固定房间听感不在无头/本地 SFU 自动化的真实覆盖内；不得将注入/合成结果写成真实通过。
5. **已确认**：Phase 1–5 顺序执行；每阶段先提交结果、分流和未验证范围；任何自动化运行不得进入生产固定 club 房间。

---

## 最终 bucket 规范与重跑规则（2027-01-02，覆盖前文旧表）

正式 bucket（`triage.buckets[].bucket` 写入规范名）：

| bucket | 含义 |
|---|---|
| `INFRA` | 宿主/端口/进程/环境/启动失败、watchdog、外部干扰 |
| `FIXTURE` | 测试夹具/替身/注入未生效或未命中、fixture 文件/路径/临时环境问题 |
| `FLAKY` | 无代码/夹具变化、同条件复跑结果不一致（须保留首失败并记录复跑） |
| `GRAPH` | 音频图/Source/meter/Analyser 复用/路由链结构 |
| `SHARE` | 共享屏幕/共享声音节点、独立增益/静音、语音连续性 |
| `LIFECYCLE` | join/leave/rejoin、route 重建/释放、GC/DOM/进程/端口残留 |
| `PLAYBACK` | 播放/暂停/恢复、输出上下文、playFailure/sinkError、auto-play 解锁 |
| `GAIN` | 成员/共享声音增益、静音、削波/限幅 |
| `RTP` | packetsLost/jitter/JB/concealed/bytes/bitrate/方向性/relay 损伤 |
| `DIAG` | 诊断导出按钮/下载/schema 3/v17 兼容/文本/隐私提示/契约 |
| `NATIVE-DEVICE` | 原生设备失败/默认回退/重试/endpoint 复用/route 创建替换释放 |
| `NATIVE-AUDIO` | 原生 Opus/FEC/DTX/jitter/PLC/underrun/混音增益/静音/HardClip |
| `NATIVE-VIDEO` | 原生屏幕采集/编码/发送/接收/fps |
| `INTEROP` | 网页↔原生（含 5 客户端混合）拓扑/双向音频/屏幕声音/静音/退出 |
| `FEATURE-GAP` | 需求要求但当前产品未实现的功能缺口 |
| `EXPECTATION` | 测试期望/阈值/契约假设与真实语义或文档不符（须基线/校准证据，不得为变绿放宽） |

- 兼容别名（写入时规范化）：`TEST-EXPECTATION→EXPECTATION`、`NATIVE-ROUTE→NATIVE-DEVICE`、`NATIVE-FPS→NATIVE-VIDEO`、`ERROR→INFRA`；旧的 `TRIAGE-` 前缀在读取时兼容，新结果写入 canonical 名称。
- **只有 `INFRA` 或 `FIXTURE` 允许限定次数重跑**；`FLAKY` 必须保留首次失败与复跑证据；断言失败（GRAPH/SHARE/LIFECYCLE/PLAYBACK/GAIN/RTP/DIAG/NATIVE-*/INTEROP/EXPECTATION）不得以重跑掩盖。
- 处理顺序：① 保存首次失败证据；② 判断测试基础设施/测试替身/客户端链路/真实统计；③ 仅 INFRA/FIXTURE 可限定重跑；④ 断言失败不得重跑到绿；⑤ 没有诊断证据不修改 SFU/码率/UDP/AEC/AGC/降噪；⑥ 产品缺陷与测试契约缺陷分开提交。
