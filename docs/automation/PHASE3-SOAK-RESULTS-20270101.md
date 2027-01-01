# SoundIsle 网页音频诊断 v18 · Phase 3 网页长稳结果（WEB-SMOKE-MINI / WEB-SOAK-30M）

日期：2027-01-01（北京时间）。分支：`test/web-audio-v18`；基线提交 `2b6ca50`（Phase 1+2）。候选 `web-v18-schema3` **未部署**，线上仍为 v17；本阶段未触碰生产 SFU/Nginx/部署/生产房间/生产凭据，全部流量为本机回环。结果在 `2b6ca50` + 未提交工作树（含本任务新增文件与 phase3-relay 的测试专用 relay/harness hook）上取得，**发布门禁需在 lead 复核提交后的干净 commit 上以 `--tier release` 重跑**。

> 自动化通过，真实设备听感待验证。本报告的长稳覆盖范围仅为：本地真实 SFU + 5 个隔离 headless Chrome + 确定性合成 WAV + 明确标注的测试替身 + 测试专用 loopback UDP relay；不代表真实耳机/扬声器/蓝牙/USB 设备、真实 AEC/AGC/降噪、真实自动播放策略、物理输出设备热插拔、真实整屏/系统声音采集、真实网络或生产房间已验收。

## 1. 交付与改动范围

| 交付 | 说明 |
|---|---|
| `scripts/e2e/lib/soak-metrics.mjs` | Phase 3 长稳遥测：进程树 RSS/private/CPU（5 Chrome 浏览器+子进程、SFU、Node；PowerShell `Get-CimInstance`，不采集命令行/路径/用户名）、宿主 free RAM/CPU；5 s RTP 采样器（原始 `down.getStats()/up.getStats()`，不调用 `diagnosticsFull`，不干扰轮次窗口）；5 min GC/heap/对象检查点；纯函数趋势/单调增长/进程树聚合（`slopePerMinute`、`detectMonotonicGrowth`、`parseProcessTable`、`aggregateTree`、`summarizeTelemetry`）。 |
| `scripts/e2e/lib/soak-checks.mjs` | 长稳检查（复用 `round-checks.mjs` 的 `DEFAULT_THRESHOLDS`/`THRESHOLD_PROVENANCE`，未改其文件）：`checkSteadyRound`（每个 30 s 稳态轮的 5 组 compact 断言：图/源/增益、播放/上下文/transitions、真实 RTP、master 信号+路由角色、非增长/计数/history）、`checkActionRound`（动作态图/源对账 + RTP 字段/窗口/单调）、`checkRecoveryRound`（恢复轮重新满足基线：图/源/200%、上下文/当前暂停=0、恢复轮内无新增 pause/resume 或元素事件、真实 sink/deviceChanges、RTP 窗口丢包=0、累计单调、master/路由角色、恢复轮间 active 对象/计数不增长）、`checkScheduledExports`。 |
| `scripts/e2e/lib/soak-engine.mjs` | 共享引擎：基线→固定扰动序列→恢复→全员 leave/GC/after-release；复用 Phase 2 的 `scenarios/lib/{envx,page-fns,action-fns}.mjs`（只读 import）执行真实 UI/动作与标注替身；真实诊断导出；UDP 损伤段（relay `setImpairment/clearImpairment/counters` + `diffSnapshotCounters`）；阶段/轮次时间线；watchdog 与首次失败证据；`result.soak` 遥测/趋势/覆盖；`WEB-SOAK-*` 收尾断言。 |
| `scripts/e2e/scenarios/WEB-SMOKE-MINI.mjs` | 快速冒烟（约 2–4 分钟）：2 基线轮 + 全量固定扰动序列（每段动作态断言 + 恢复轮；join/UDP 具动作轮）+ T0/baseline-end/final 真实导出 + 全员 leave/GC/清理。缩放只读采样（6×150 ms master、300 ms route measure），所有音频/结构阈值不变。**不替代 30 分钟长稳**。 |
| `scripts/e2e/scenarios/WEB-SOAK-30M.mjs` | 30 分钟长稳（release gate 条目，`tier=release`）：15 min 稳态 → 10 min 固定扰动 → 5 min 恢复稳态 → 释放；40 min WAV 刺激；T0/T+15/T+30 真实导出；资源/GC/计数趋势；38 min watchdog。 |
| `scripts/e2e/soak-stimulus-probe.mjs` | Stimulus EOF/loop 实证探针：8 s WAV 跑 ~30 s，50 ms master RMS + 1 s RTP 采样；输出统一结果 `WEB-SOAK-STIMULUS-PROBE.json` + 序列 artifact。 |
| `scripts/e2e/phase3-cleanup-check.mjs` | 只读清理后检查：无 SoundIsle/Chrome 进程、17839/TCP、18080/TCP、17838/UDP 空闲、无新的 `soundisle-*` 临时目录；写 `cleanup-verification.json`。 |
| `scripts/e2e/soak-result-stats.mjs` | 结果摘要提取器（报告 §2/§6/§7 数值来源）：时间线/间隔/阶段时长、覆盖、RTP/UDP 证据、heap 对象检查点、遥测趋势与 node-only 重算、gate/triage/unverified；只读、隐私安全。 |
| `scripts/e2e/five-client-scenarios.mjs` | **仅一行**：自动发现正则从 `^WEB-E2E-\d+\.mjs$` 扩为 `^(?:WEB-E2E-\d+|WEB-SMOKE-MINI|WEB-SOAK-30M)\.mjs$`（lead 批准；runner 行为不变）。 |
| `tests/soak-helpers.test.mjs` | 9 个纯函数/元数据测试（趋势/单调/进程表/进程树/遥测汇总/宿主饥饿判定/场景元数据与 40 min 刺激、轮次计划、relay 选项）。 |
| 证据 `tests/browser/results/phase3/` | `WEB-SMOKE-MINI.json`、`WEB-SOAK-30M.json`、`WEB-SOAK-STIMULUS-PROBE.json` + `soak-stimulus-probe-series.json`、`diagnostics/WEB-SMOKE-MINI-*`、`diagnostics/WEB-SOAK-30M-*`（T0/T+15/T+30 真实导出，脱敏）、`node-tests.json`、`privacy-scan.json`、`cleanup-verification*.json`、`summary-smoke-mini.json`、`logs/`（脱敏运行日志）；历史失败运行（mini run1/run2）的 first-failure 证据保留在 `diagnostics/failure-WEB-SMOKE-MINI-*`，见 §8。 |

**未修改**：`site/*`、`scripts/automation/lib/result.mjs`、`scripts/e2e/lib/round-checks.mjs`、`scripts/e2e/lib/diagnostics-contract.mjs`、`scripts/e2e/lib/five-client-harness.mjs`、`scripts/e2e/lib/fake-audio.mjs`、`scripts/e2e/scenarios/WEB-E2E-{01..07,11}.mjs`、`scenarios/lib/*`、`five-client-sfu.mjs`、SFU/Go 代码、Nginx、生产 UDP/码率/AEC/AGC/降噪。`five-client-harness.mjs`、`fake-audio.mjs`、`udp-relay.mjs`、`signal-proxy.mjs`、`WEB-E2E-08/09/10` 的改动由 **phase3-relay** 完成（测试专用、默认关闭的 relay option）；本任务只通过场景导出 `relay:{enabled:true, seed:20270101}` 与 `env.relay.*` 使用。Phase 1/2 结果与报告未改写。

## 2. 最终结果（当前工作树；健康宿主）

{{RESULT_SUMMARY}}

## 3. 30 分钟阶段设计与实际时序

**拓扑**：5 个隔离 headless Chrome（`--use-file-for-fake-audio-capture=<40min WAV>`、独立临时 profile、随机调试端口）+ 本地临时 `--club` SFU（回环 `VOICE_IP`、临时 state，固定 17839/TCP + 17838/UDP）+ 回环 HTTP/WS 前门（18080）+ 测试专用 per-client loopback UDP relay（10 个临时 UDP 端口，WS/SDP/ICE 候选改写；生产 SFU/Nginx/NIC 未改）。5 人同房间：QA-T1/QA-T2 说话者（220 Hz/amp 0.30、330 Hz/amp 0.22 谐波栈），QA-Q3/Q4/Q5 近静音开麦（确定性噪声 amp 0.004、sensitivity -65），全员远端成员 200%，除共享段外无共享。

**测量时钟**：`t0` 在 harness `start()` 完成（WAV 生成、SFU/前门/relay、5 Chrome、加入、200% 设置、seed 诊断样本、~0.7 s 稳定）之后；setup/prewarm 不计入 30 min。**实测 t0 → 最终释放（after-release 轮结束）** 与 watchdog 见 §2 与 §6。

| 阶段 | 计划 | 实际执行 |
|---|---|---|
| 稳态基线 15 min | R01–R30 每 30 s 一轮（t0+0…+870 s）；每轮 20×150 ms master、每 ~5 s RTP、每 ~10 s 进程/宿主遥测；R01（T0）全 5 客户端真实导出；GC/heap/对象检查点 0/5/10/15 min（gc-00m/gc-05m/gc-10m/gc-15m）。R01/R05/R10/R15/R20/R25/R30 用 Phase 2 的完整 `checkBaselineRound`，其余 23 轮用 `checkSteadyRound`（同样的硬门禁 + 非增长）。 | {{STAGE_BASELINE}} |
| T+15 导出轮 | t0+900 s：R31 全 5 客户端真实导出 + 完整 `checkBaselineRound` | {{STAGE_T15}} |
| 受控扰动 10 min | 10 段、20 个轮（动作轮 + 恢复轮），每段预算 55–75 s，自 t0+15:30 起：join/leave/rejoin → mic on/off → deaf mute/unmute → member volume 200↔100（真实滑杆）→ 合成麦切换 + 恢复 fake WAV → AudioContext suspend/resume → autoplay 注入 + 可信 #unlock → 注入 sink 失效/恢复/重置默认 → 假 display 共享开始/停止 → 受控 UDP 损伤（QA-Q3 下行 delay-jitter-reorder，relay 计数）。每段动作态有图/RTP/音频断言，恢复轮必须重新满足基线。 | {{STAGE_PERTURB}} |
| 恢复稳态 5 min | 扰动结束后（≥T+25:00）R52–R62 每 30 s 一轮；恢复轮要求 transition-quiescent（轮前→轮后无新增 pause/resume/元素事件）、currentlyPaused=0、4 路由/200%、master 20×150 ms 基线、窗口丢包=0、恢复轮间 active 对象/计数不增长；T+30 导出轮（recoveryStart+300 s）+ gc-30m。 | {{STAGE_RECOVERY}} |
| 释放 | QA tone/tap 清理、测试替身卸载、relay 损伤清除、全员真实 `#leave` → `gcAudit`（HeapProfiler + queryObjects + WeakRef）→ R90 after-release 轮 → `checkReleaseRound`（计数归零/GC/全员 left/历史合法）→ harness 清理与 SAFE-003 端口/进程/临时目录断言。 | {{STAGE_RELEASE}} |

**为什么不是固定 30 s 槽的简单 20 段**：`measureRound` 对 5 个客户端串行采样（每客户端 20×150 ms master + 路由测量），一轮约 18–22 s；因此每段采用「动作轮 + 恢复轮相隔 30 s、段预算 55–75 s」的 60 分钟内节奏，UDP 段前需 ~9 s 的注入前后 RTP 细节采样，出现个别 ~38–40 s 轮间隔（全部记录在 `soak.rounds` 与 `WEB-SOAK-TIMELINE-001`）。**实测 30 分钟长稳实际运行 ≥ 30 min**，不提前结束；T+30 导出轮以扰动实际结束时刻 + 5 min 恢复窗口为准（约 30:00–30:20 起）。

**WEB-SMOKE-MINI 实际时序（run10 PASS，`WEB-SMOKE-MINI.json`）**：`t0=23:30:00.590`；基线 17.9 s（R01 7.8 s 含 5 导出 + R02 7.7 s 含 5 导出 + gc-baseline 1.2 s）；扰动 10 段共 141.2 s（R03 join-leave 5.5 s、R04–R12 恢复轮 6.8–6.9 s/轮、R13 UDP 动作轮 6.9 s、R14 UDP 恢复轮 6.9 s；段开始偏移：join +38.4 s、mic +46.2 s、deaf +53.8 s、volume +71.8 s、micswitch +80.2 s、context +88.0 s、autoplay +96.2 s、sink +106.8 s、share +118.4 s、udp +134.3 s）；R15 最终稳态 + 5 导出 7.7 s；gc-final 1.3 s；R16 after-release 18 ms；**measured t0→leave 150.1 s，t0→after-release 155.8 s，engine ended 157.2 s，总 runtime 177.7 s**（含 ~24 s setup 与 8 s 清理）。16 轮、15 个真实导出 artifact（1.21 MB）、123/123 断言、0 skip、gate.eligible=true；`productionTouched=false`、`realListening=false`；cleanup 全 true（chrome/profiles/debugPorts/sfu/proxy/temp/ports），独立只读清理复核 `cleanup-verification-mini.json` ok=true（0 SFU/Chrome 进程、0 新临时目录、17839/17838/18080 空闲）。**Mini UDP 段实测**：relay 目标 `Q3:down`/downlink 注入窗口 `received=2042, rtpReceived=1994, delayed=1994, reordered=497, dropped=0`；非目标链路注入 0；清除后目标新窗口 `delayed=reordered=dropped=0`。端到端 RTP：Q3 注入前→注入窗口 `jitterBufferDelayAvgMs 30.02→53.70 ms`、`jitterMax 10→19 ms`、`concealedSamples +30,846`、`concealmentEvents +18`、`packetsReceived +578`、窗口 `packetsLost +1`（R14 自校正回累计 0），非目标 4 客户端窗口 `packetsLost=0` 且各收 607–612 包。**Mini 遥测（52 样本）**：Chrome 5 树合计 RSS 4208 MB（启动/含初始页面与音频上下文）→ 峰值 4655 MB → 结束时 2435 MB（离开后页面释放）；SFU RSS 39.5→28.5 MB；Node-only（用原始序列重算：node 含子进程值 − Chrome − SFU）约 209→169 MB；宿主 free RAM 5858→4904 MB（min 4904，freePctMin 31.8%）、CPU busy mean 21.3% / max 42.0%；无持续饥饿（SAFE-HOST-002 pass）。

## 4. 刺激与 Chrome fake-capture EOF/循环实证

**长时间刺激**：`fake-audio.mjs` 生成 16-bit PCM mono 48 kHz 确定性 WAV；**WEB-SOAK-30M 导出 `wavSeconds: 2400`（40 min/客户端）**，使 30 min 测量窗口（含 setup/prewarm 余量）永不触及 EOF/循环接缝；`WEB-SMOKE-MINI` 用 360 s（6 min）以保证迷你运行不触及 EOF。5 个 WAV 共约 1.0–1.15 GB 临时磁盘，位于 harness 临时目录并在清理时删除（内存中逐个生成，单文件 ~230 MB，实测生成 ~18 s/说话者文件）。连续刺激：2 个说话者持续谐波栈（文件边界 50 ms 淡入/淡出）+ 3 个近静音噪声开麦；**不含**人工周期性静音/空洞；gaps/speech-burst 刺激仅预留给 Phase 3 损伤场景的 `silentConcealedSamples`，本长稳未使用。无真实音频；合成/替身在 criteria/scopes 中逐项标注。

**Chrome `--use-file-for-fake-audio-capture` EOF/循环探针（`WEB-SOAK-STIMULUS-PROBE`，8 s WAV 跑 30,001 ms）**：结果 **PASS 9/9**（`WEB-SOAK-STIMULUS-PROBE.json`，SHA-256 见 §10；完整 50 ms RMS + 1 s RTP 序列 `soak-stimulus-probe-series.json`）。实证结论（非假设）：

- **Chrome 在 EOF 处循环播放该 WAV**（分类 `loops-at-eof`）：EOF 前 1.5–7 s 平均 master RMS **0.2776**，EOF 后平均 **0.2782**；EOF 后无任何持续低于 0.01 静音（最长 0 ms）；真实 RTP 持续增长：QA-T1 出站 `packetsSent` 558（t≈7.1 s）→ 708（t≈10.1 s）→ 863（t≈13.2 s）→ 1689（t≈29.5 s）；入站 `packetsReceived` 1916→2528→3151→6460，`packetsLost=0`。
- 但 harness WAV 的 **50 ms 边界淡入/淡出**在每次循环边界产生一次短暂衰减：**周期 8 s**，出现在探针时间第 **4、12、20、28 s**（循环相位相对探针起点有偏移，不能假设边界就在 k×8 s——第一版按 k×8 s 对齐的 seam 统计显示 dip≈0.995，被每秒 min-RMS 表揭穿并修正）；dip 处 50 ms min-RMS **0.0706–0.0758**（约为中位 min-RMS 0.278 的 0.25–0.27×），该秒平均 RMS 0.2676–0.2689（约为中位平均 0.279 的 0.956–0.961×）。dip 高于 0.01 quiet 阈值（不会产生 silentWindows>0），但属于人工周期性衰减；因此 **30 min 长稳不依赖短 WAV 循环**，改用 40 min WAV 完全避开 EOF/接缝。
- 首轮探针曾因探针断言（`caveat` 字符串匹配）失败一次并产出失败证据；修正断言后重跑 PASS（旧失败 artifact 已清理，见 §8）。探针 8 s WAV 在 `t≈0.6 s` 起有 1 个初始 0 min-RMS 采样（起播暖机），不纳入循环 dip 判定。

**结论**：选择 40 min 连续 WAV 作为 30 min 长稳刺激；探针只用于刻画 Chrome EOF/循环行为，长稳不依赖循环。若未来复用短 WAV 循环，应知悉每文件长度一次的 50 ms 淡入/淡出衰减（dip 约 −0.5 个 50 ms 窗口到 0.07 级瞬时 RMS，未造成 150 ms 静默窗）。

## 5. 检查、阈值与恢复语义

- **稳态基线轮**：R01/R05/R10/R15/R20/R25/R30/R31 使用 Phase 2 的完整 `checkBaselineRound`（17 项：每远端轨 1 路由 Source、Source 计数、无共享节点、route/DOM/counter 对账、200% 增益与锚点、上下文/播放/transitions=0、RTP schema/packetsLost=0/窗口增长/跨轮单调/出站 32 kbps、master 20×150 ms、路由角色 RMS）；其余 23 个基线轮使用 `checkSteadyRound` 的 5 组 compact 断言，包含同样的硬门禁 + 与上一稳态轮的非增长/计数不变/history≤12。**没有放宽任何 Phase 2 阈值**；`jitter/jitterBufferDelay/concealed/silentConcealed` 仍只记录 + 宽松 sanity cap（jitter≤1000 ms、JB 平均≤5000 ms），隐藏指标硬阈值按计划留待 ≥3 次基线标定。
- **动作轮**（全 10 段各 1 轮；mini 的 join/UDP 动作轮 + 其余段页面态断言）：`checkActionRound` 校验动作态图/源/计数对账、每轨仍恰 1 Source（无重复/meter/MediaElement/远端 Destination）、RTP 入站行数=活跃音频路由数、schema 3 字段、延续流窗口增长、累计单调不回退；动作造成的丢包/隐藏/暂停如实记录（不要求动作期间为 0）。每段另有专门断言（真实 UI 结果、动作态音频/静默/上下文、relay 计数、RTP 变化、非目标隔离等）。
- **恢复轮**（每段后 1 轮 + 5 min 恢复期 10 轮；T+30 导出轮也是恢复轮）：`checkRecoveryRound` 验证图/源/200% 增益、输入/输出 running、4 锚点 playing+muted、**currentlyPaused=0**、**恢复轮内（轮前 preState → 轮后）无新增累计 pause/resume 或元素事件**、pause=resume 配对、真实 `sinkError=null`/默认输出/`deviceChanges` 如实（sink 注入前=0、之后>0）、summary=ok、RTP schema/窗口 packetsLost=0/累计单调、master 20×150 ms 基线、路由角色 RMS、恢复轮之间 active 路由/源/增益/DOM/锚点不变、route/source/element/output 计数不增长（仅 join 与 share 段后允许一次显式 counter rebaseline 并记录）、history≤12。**允许的累计动作副作用**（不当失败）：Q3→T1 的累计 `playFailures=1`（autoplay 注入）、Q3 的累计 pause/resume=1/1（autoplay）或 0/0（suspend 不会暂停 HTML 锚点，见下）、Q5 重建输出上下文后的累计 output create/close 与 closed worklet 包装保留、Q3 共享声音路由累计 +1 created/+1 released、目标在 UDP 损伤段后可能出现的累计 packetsLost（恢复窗口必须为 0 且不得回退）、`activeRoutePauseCount/activeRouteResumeCount` 为累计 per-route 计数（autoplay 后为 1/1；恢复轮只要求 currentlyPaused=0 且轮内无新增）。
- **关键真实语义修正（测试侧，均来自 Phase 2 既有证据）**：输出 `AudioContext.suspend()` 会冻结渲染（suspend 期间 master 全零、静默窗=20），但 **HTML 媒体元素锚点保持 playing（anchorsPaused=0）、unlockRequired=false、unlockVisible=false**，`summary/routeReason=output-suspended`，元素 pause/resume 计数不变；因此 suspend 动作轮要求 `meanRms≈0` 全静默、其余客户端基线，恢复轮 `summary=ok`、路由 ok、锚点 0 paused。该语义已用离线回放 Phase 2 `WEB-E2E-03` 证据核对。
- **UDP 损伤段**（relay 可用时）：QA-Q3 下行 `delay-jitter-reorder`（base 100 ms、jitter 0–60 ms、reorder 1.5%、hold 40 ms、seed 20270101；固定种子）。断言：relay 计数目标 `delayed>0 && reordered>0 && forwarded>0`，所有非目标链路 `delayed+dropped+reordered=0`，清除后目标新窗口 `delayed=dropped=reordered=0`；目标 RTP 注入窗口相对注入前基线 `jitterBufferDelayAvgMs` 升高（>1.3×+2 ms）或有 concealment/丢包增量，目标入站包持续增长；非目标 4 客户端损伤窗口 `packetsLost` 增量=0 且正常收包；动作轮 Q3 可听（静默窗记录、不要求 0），其余客户端基线可听；恢复轮窗口丢包=0、基线恢复。**relay 不可用时不静默跳过**：`WEB-SOAK-UDP-001` 记 `skip`（full 策略下 required→结果 `blocked`；mini 策略下 optional→进入 `unverified[]` 并注明未覆盖），同时写 `unverified: controlled-udp-impairment`，该段绝不当作通过。本次 relay 可用并执行（见 §2/§6）。
- **导出**：T0（R01）、T+15（R31）、T+30（R62）各 5 客户端真实受信任 `#audioDiagExport` 点击 → Chrome 下载 → 解析 → 契约校验（`WEB-DIAG-010`）→ 脱敏 artifact；`checkScheduledExports` 显式核对 15 个 artifact 与契约。无逐轮导出（控制结果体积）；失败时 harness 自动在清理前抓取 first-failure 证据（每客户端完整 bundle + 快照 + 断言/导出/错误）。
- **释放与清理**：R90 after-release 轮 + `checkReleaseRound`（释放计数归零、0 非 closed 上下文、0 存活 route Source/Gain/输出链节点、0 DOM 锚点/路由、GC 审计、全员 left、历史合法、至少一个 `leave` 原因）；harness `SAFE-001/002/003`（仅回环、隔离 profile、清理后端口/进程/临时目录）与 `WEB-ERR-*`；独立只读 `phase3-cleanup-check.mjs` 复核进程/端口/临时目录。
- **宿主门禁**：runner 启动前 `--min-free-mem-mb 900 --max-cpu-pct 92`（实测启动 free 7.5 GB / CPU ~30%）；运行期 `SAFE-HOST-002` 仅灾难性守卫（连续 ≥3 采样 free<150 MB 或 CPU>97% 才判 INFRA/HOST-LOAD），**未因宿主负载放宽任何音频/结构断言**。
- **Mini 缩放**：`WEB-SMOKE-MINI` 使用 6×150 ms master、300 ms route measure、2 s RTP、3 s 遥测、3 个 GC 点；`DEFAULT_THRESHOLDS.masterWindows` 以 6 覆盖（音频阈值 silentWindows=0、meanRms>0.02、peak<1.0、路由角色 RMS、packetsLost=0 全部不变）。30 min 长稳始终使用完整 20×150 ms / 800 ms / 5 s / 10 s / 7 个 GC 点。

## 6. 资源、GC、RTP 与计数趋势

{{TRENDS}}

## 7. 真实导出与隐私

{{EXPORTS_PRIVACY}}

## 8. 失败、分流与场景/夹具修正（无产品改动）

**结论：本阶段未发现产品/SFU/WebAudio/relay 行为缺陷；未修改任何产品代码或音频阈值。** 长稳开发/复跑中的所有失败均为**测试侧断言/遥测器假设或测试编排**问题，修正后逐步通过。mini 共跑 10 次（run1–run10，其中 run10 PASS），每次失败/error 都在清理前落盘 first-failure 证据（`diagnostics/failure-WEB-SMOKE-MINI-*`，保留为过程证据）。30 分钟长稳见 §2/§6 最终结果。

| 运行 | 结果 | 失败/错误点 | 根因（测试侧） | 修正 |
|---|---|---|---|---|
| mini run1 | FAIL 39/42，R04（118.2s） | REC-GRAPH/SIG/STEADY | ① round.graph.remoteTracks.peerId 是 `成员-<hash>`（非 `成员N`）却按 `成员N` 校验；② 把 speaking 数硬编码 2/2（实际听者 T1/T2 各只听到 1 个远端说话者，Q3–Q5 听到 2 个），且拿 routeSignals 的隐私别名去匹配 fixture 名；③ 把 `audit.counts.analysers`（累计 QA tap 创建数）与 `activeGains`（含输出链 guard；Q5 rejoin 后 10）当活跃对象硬上限 | 改用 fixture 名 QA-* + peerId 别名校验；按 remoteTracks/talker 角色计算 speakers/quiet；`activeAnalysers` 仅记录，Gain/Context 等 live 计数改由 HeapProfiler 检查点约束 |
| mini run2 | ERROR 39/40，R04（60.1s） | REC-GRAPH，随后 `aliasRoute is not defined` | run2 进程加载的是 aliasAnyPeer 补丁前的模块；`signalIssuesFor` 中漏定义 `aliasRoute` | 补 `aliasRoute` 与 `aliasAnyPeer`（`成员N`/`成员-*`）；离线回放 Phase 2 真实轮验证 |
| mini run3 | FAIL 48/49，R05（72.1s） | REC-STEADY | `auditSourcesCreated 6→7`：真实 mic off/on 会释放旧 raw 输入源并创建新输入源（+1 created/+1 disconnected），无路由/输出/存活图增长 | 恢复轮不再比较 audit 级 source 创建计数（route/source/element/output 计数仍恒定；live source 节点由 GC 检查点 ≤routes+1 约束） |
| mini run4 | FAIL 89/90，R11（132.1s） | REC-PLAY | 要求 sink 恢复后**所有**客户端 `deviceChanges>0`；实际只有被注入的 QA-T2 收到合成 devicechange 事件（其余 4 客户端保持 0） | 仅要求注入客户端 QA-T2 累计 >0，其余为 0（全部记录） |
| mini run5 | ERROR 90/91，R11 后 shareStop（149.9s） | shareStop waitForAll 超时 → 自动 GC 审计被 QA tone/fake display 残留污染 | 我的停止等待要求 `#shares input.shareVolume` 从 DOM 移除；应用实际隐藏 `#shares` 容器并移除按钮/路由/活轨，detached input 可留在隐藏容器（Phase 2 E2E-06 的 post-stop 等待用 `#shares.hidden===true`，不要求 input 移除）。错误路径未卸载 QA 替身 | 按 E2E-06 语义重写 shareStop 等待；引擎 error path 增加 best-effort 测试替身清理（`pfUninstallSynthMic`/`pfUninstallFakeDisplay`/`pfReleaseQa`），不掩盖原始错误 |
| mini run6 | FAIL 101/102，R13 后（161.1s） | UDP-002 | 嵌套路径求和 bug：`sum(rows,'window.packets')` 用 `r['window.packets']` 恒为 0 → `q3DuringPackets=0`；实际 UDP 效果显著（jbAvg 33.74→58.54 ms、concealed +6440..+8093/流、events +2..+6、relay delayed 2002/reordered 532/dropped 0、非目标 lost 0） | 改为按 `window.*` 路径逐层取值；UDP-001 注入/非目标/清除当时已 PASS |
| mini run7 | FAIL 106/107，R14（164.4s） | REC-RTP | 要求累计 `packetsLost` 单调不回退；WebRTC `packetsLost` 在延迟包迟到时会自校正下降（QA-Q3 1→0；窗口 lost=0，jbAvg 由 33.7 升后衰减） | 恢复/动作轮允许累计 lost 迟到自校正（>=0），恢复**窗口** lost 必须=0；concealed/silentConcealed 仍单调；基线稳态仍要求累计与窗口均 0 |
| mini run8 | FAIL 106/107，R14（164.6s） | REC-RTP | 上一补丁误改到 `checkSteadyRound` 的调用点（两处调用模式相同），恢复轮仍 `allowLost=false`；R14 GRAPH/PLAY 已通过 | 精确交换：steady 严格累计 0；recovery `allowLost:true` + 窗口 lost=0 |
| mini run9 | FAIL 121/122，收尾（175.5s） | WEB-SOAK-OBJ-001 | heap `countLiveObjects` 把 QA 只读 tap/tone 的 AnalyserNode 也计入（gc-baseline 19 = 5 app + 14 QA；gc-final 90–113 = app 5–6 + ~100 QA）；且 app AudioWorkletNode 上限 2 过紧（T1 经 mic off/on + mic switch 后有限的旧输入处理器包装=4；Q5 rejoin=2；Phase 2 E2E-02 释放后 T1 仍有 2 worklets/2 analysers，属 Chrome/输入重建行为）。**其余全部通过（含 R14/R15/R16 release、15 导出、timeline、cleanup）** | 检查点分析改为仅计 app 对象（过滤 `__audit.ownNodes` 的 QA 节点）；app 上界按实测定标：worklets≤6、analysers≤routes+4、gains≤routes+3；running contexts=2、closed≤2、wrappers≤4、sources≤routes+1 不变；释放审计 WEB-RES-001/003 维持严格并 PASSED |
| mini run10 | **PASS 123/123**（177.7s，16 轮，15 导出） | — | — | 全部修复后通过；cleanup 验证通过；见 §2 |

**30 分钟长稳开发中/运行中的测试侧修正（未影响产品）**：

- R90 after-release 轮在运行前审查修正为 `present:[], left:[ALL]`（否则 release 轮条目会被标 active、`WEB-RES-004` 失败）；未耗费长稳时间。
- `checkRecoveryRound` 恢复轮放宽了 3 个不属于硬基线的累计量：`activeRoutePauseCount` 是累计 per-route 计数（autoplay 后 1/1；suspend 实际不暂停 HTML 锚点，见 §5）；`appSourcesAlive`（mic off/on 后新输入源可能短暂多 1）；`auditSourcesCreated`（同上）。均改由 GC 检查点/释放审计严格约束 live 对象。
- 遥测器 `node` 进程组在 mini run10 中发现把 Node 的子进程（5 Chrome 树+SFU）重复计入（node ≈ Chrome+SFU+Node ≈ 4.4 GB）。已修正 `aggregateTree(..., {includeDescendants:false})` 供 Node 组使用；Chrome 5 树与 SFU 组不受影响。mini run10 与本次 30 分钟长稳进程在修正前启动，结果中 `node` 组仍为“node+子进程树”口径；报告/§6 用原始序列重算 node-only 近似值并明确标注，**Chrome/SFU/宿主指标为正确口径**；修正后代码供后续运行使用。`soak-result-stats.mjs` 输出 `nodeOnlyCorrected`（node − Σchrome − sfu）。
- Stimulus 探针首轮：WEB-STIM-002 断言错误地用 `caveat.includes('2400')` 匹配；数据与分类正确，修正断言后重跑 PASS（旧失败 artifact 已清理）。
- **外部端口探针事件（测试基础设施）**：22:49:38/22:49:55 我对 `phase3-cleanup-check.mjs` 的 dry-run（`connect()` 到 17839）落在 phase3-relay 的 08 run7 运行中，使 SFU 记录 `http: TLS handshake error ... EOF`，该轮 WEB-ERR-003 失败（其余 35/36 通过）。确认根因后立即停止所有端口探测；脚本移除 connect 探测（改为非连接 bind 探测 + PowerShell 端点查询，且只在无 harness 运行时使用）；relay 重跑 08 run8 PASS。纯外部探测/测试基础设施事件，不是产品/SFU/relay 缺陷。
- **端口窗口竞态**：22:35 与 22:56 两次启动与 relay 交叉（我的 mini / relay 的 08 run2、09 run3 同时起跑），被 preflight 正确拒绝（不杀既有进程、无残留）；后续以 lead 仲裁的独占窗口串行执行。
- **relay 侧失败**（08/09 的 calibration 阈值/残差容忍、09 final 等）由 phase3-relay 在其报告中说明；与本长稳共用端口期间均按独占窗口执行，未影响本结果。

**30 分钟长稳 run1（失败；保留为过程证据，随后在干净窗口重跑）**

- 运行：命令启动 23:33:26；40-min WAV 生成 42 s；`t0=23:34:19`；**23:51:27 在 R34（mic-off 动作轮，t0+~1070 s）中止**；34 轮、10 个真实导出、224/227 断言通过、0 skip、runtime 1080.4 s；cleanup 全 true（chrome/sfu/proxy/temp/ports）。
- 失败 3 项：① `WEB-SOAK-ACT-GRAPH-001 @R34`：我的 `allowNoInputCapture` 以 fixture 名 `QA-T1` 传入、检查器按 client id `T1` 比较 → 误报 `inputCaptureSources 0!=1`（QA-T1 真实 mic-off，输入采集源=0 是正确行为；R34 的 RTP/音乐/静音等其余断言均通过）；② `WEB-ERR-003`：SFU 在 **23:50:50** 记录未预期 stderr `http: TLS handshake error from <ip>:52361: client sent an HTTP request to an HTTPS server`（有普通 HTTP 请求打到 SFU TLS 端口 17839）；③ `SAFE-001`：前门记录一条 `GET /` 的 `Host` 非回环（`proxy-non-loopback-host`）。②③ 是**外部对 17839/18080 的 HTTP 探测/访问**，不是本 soak 进程行为（运行期间我未运行任何端口探测/清理检查/测试；relay 已宣布全部完成；interop 文件最后写入 23:06）。
- **时间关联（INFRA/HOST-LOAD 证据）**：`VALORANT-Win64-Shipping` 于 **23:49:02** 启动（~2.9–3.1 GB WS），`SGuard64` 于 23:49:10 启动；soak 遥测（102 样本）显示宿主 free RAM 6378→**1878 MB min**（freePctMin 12.18%）、CPU busy mean 27.3%/max 66.5%；Chrome 5 树 RSS 启动 ~5139 MB（40-min WAV 在内存中）后被系统内存压力裁剪（min 439 MB）。这与 Phase 2 记录的共享机游戏/内存压缩导致 INFRA/HOST-LOAD 的情形一致；23:50:50 的 HTTP 探测发生在游戏/反作弊启动 ~1.7 min 后，疑似游戏/反作弊或本机其他应用对本地端口的探测（无法从证据确证具体进程；非本任务/relay/interop）。
- 该轮**音频/RTP/图检查在 R34 前均通过**（基线 R01–R30 含 8 个完整 `checkBaselineRound`、gc-05m/10m/15m app-only OBJ、R31 T+15 真实导出、R32 join-leave 动作轮与 R33 重进恢复轮全部通过；R34 仅上述测试名解析问题），未观察到产品/音频/relay 缺陷。
- 分流：`TRIAGE-INFRA`（外部端口访问 + 宿主游戏负载 + 测试名解析）；first-failure 证据（`diagnostics/failure-WEB-SOAK-30M-20270101T153327Z-*`，含 5 客户端 bundle，1.66 MB 总 evidence）、失败结果 `WEB-SOAK-30M.json`（7,638,950 B，SHA-256 `aaff38543f70e9e6…`）与 `logs/soak-run1-failed-stats.json`、`logs/WEB-SOAK-30M.log` 保留。修正 `allowNoInputCapture` 名称→id 解析并离线回放 Phase 2 `WEB-E2E-02` R04 轮验证（`QA-T1` 与 `T1` 均可通过；不传时按预期报 `inputCaptureSources 0!=1`）。随后在宿主恢复/干净独占窗口重跑，最终结果见 §2（本节 run1 不作为通过结果）。

## 9. 未验证范围

- **真实设备听感**：真实耳机/扬声器/蓝牙（本机无蓝牙硬件）/USB 麦克风与输出、真实声学回声、真实 AEC/AGC/降噪听感。**自动化通过，真实设备听感待验证。**
- **真实自动播放策略**：headless `--autoplay-policy=no-user-gesture-required` + 注入 `play()` NotAllowedError；不是真实浏览器自动播放策略验收（注入不静音 WebAudio 路由，已如实记录；真实挂起静音由 AudioContext suspend 覆盖）。
- **物理输出设备**：Chrome Fake Audio Output + 注入 `setSinkId` NotFoundError / 设备列表消失 / 合成 devicechange；真实 USB/HDMI/蓝牙拔插与物理 fallback 未验证。
- **真实屏幕/系统声音**：canvas 合成视频 + 合成 550 Hz 音轨 + 假 `getDisplayMedia`；真实整屏/游戏/系统声音采集、GPU 编解码、真实观看体验未验证。
- **真实麦克风硬件切换**：合成采集提供器 + 真实 `#inDevice`/`replaceTrack`/输入上下文重建路径；真实 USB/蓝牙/内置麦克风硬件切换未验证。
- **真实网络/生产房间**：全部本机回环；UDP 损伤为测试专用 loopback relay（非真实丢包/抖动/乱序网络）；未访问生产域名/凭据/房间；`productionTouched=false`、`realListening=false`。
- **隐藏 RTP 指标硬阈值**：本次 15 min 稳态基线提供一轮实际包络（jitter/JB/concealed 逐轮记录）；按计划需 ≥3 次基线标定后才写入阈值。恢复/稳态硬判据仍是 packetsLost 窗口=0/累计单调/连续性/字段齐全。
- **内存/堆阈值**：RSS/private/heap 趋势与单调标记已报告并保留 provenance；未设硬阈值（需 ≥3 次基线）；活跃 route/source/context/DOM 增长为硬失败。
- **单次运行**：一次 30 min 运行（15+10+5）；更长时长、跨机器、跨 Chrome 版本、重复基线包络统计未覆盖。
- **Chrome 159 已知堆保留**：已关闭输入 AudioWorklet AudioContext 包装对象在 GC 后保留（Phase 2 最小非应用页面探针证实）；释放门禁允许 ≤ 已创建输入上下文数的 closed 包装保留，0 非 closed 上下文/0 路由 Source/Gain/输出链/DOM。
- **relay/Phase 3 其他场景**：WEB-E2E-08/09/10 由 phase3-relay 单独实现与报告；本报告只使用其测试专用 relay 的 `env.relay` 做本长稳的单观众下行损伤段；真实 `tc netem`/生产网络未涉及。
- **发布门禁**：本结果在未提交工作树上取得，`git.dirty` 如实记录；Phase 5 需在干净提交上以 `--tier release` 重跑全部场景（含本长稳）。

## 10. 证据、命令、运行时间与哈希

{{EVIDENCE}}

## 11. 复跑说明

```powershell
# 场景列表（应显示 WEB-SMOKE-MINI / WEB-SOAK-30M + WEB-E2E-*）
node scripts/e2e/five-client-scenarios.mjs --list

# 快速冒烟（约 2–4 分钟，独占默认端口）
node scripts/e2e/five-client-scenarios.mjs --scenario WEB-SMOKE-MINI --out-dir tests/browser/results/phase3 --min-free-mem-mb 900 --max-cpu-pct 92

# 30 分钟长稳（独占默认端口；40-min WAV 生成 ~1 min + 测量 ~30.5–31 min + 清理）
node scripts/e2e/five-client-scenarios.mjs --scenario WEB-SOAK-30M --out-dir tests/browser/results/phase3 --min-free-mem-mb 900 --max-cpu-pct 92 --summary-out tests/browser/results/phase3/summary-soak.json

# Stimulus EOF/loop 探针（~50 s）
node scripts/e2e/soak-stimulus-probe.mjs

# 清理后只读复核（--since 传本次运行开始时间）
node scripts/e2e/phase3-cleanup-check.mjs --since 2027-01-01T23:00:00+08:00 --out tests/browser/results/phase3/cleanup-verification-soak.json --label WEB-SOAK-30M

# 纯函数测试 / 全量 Node 回归 / 隐私扫描
node --test --test-reporter=spec tests/soak-helpers.test.mjs
node scripts/automation/run-node-tests.mjs --out tests/browser/results/phase3/node-tests.json
node scripts/automation/scan-privacy.mjs <phase3 json evidence...> --out tests/browser/results/phase3/privacy-scan.json
```

**端口约束**：预构建本地 SFU `--club` 固定监听 17839/TCP、17838/UDP，harness 前门默认 18080；harness `ports` 选项只改 preflight/代理目标，不会重配 SFU，故不可用于端口隔离。所有 harness 运行必须**独占默认端口**并与 relay/互通/原生运行串行；启动前 preflight 会拒绝被占用的端口（不杀既有进程）。本任务期间曾因与 relay 的窗口消息交叉发生一次 preflight 冲突（relay 的 08 run2 失败，无产品影响；随后 relay 重跑通过），见 §8。

*本报告由 phase3-soak 撰写；结果与代码/证据由 lead 复核提交。所有自动化结论仅覆盖本地回环 + 合成刺激 + 标注替身；真实设备听感与真实网络/生产环境仍未验证。*
