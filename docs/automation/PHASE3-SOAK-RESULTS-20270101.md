# SoundIsle 网页音频诊断 v18 · Phase 3 网页长稳结果（WEB-SMOKE-MINI / WEB-SOAK-30M）

日期：2027-01-01 至 2027-01-02（北京时间）。分支：`test/web-audio-v18`；基线提交 `2b6ca50`（Phase 1+2）。候选 `web-v18-schema3` **未部署**，线上仍为 v17；本阶段未触碰生产 SFU/Nginx/部署/生产房间/生产凭据，全部流量为本机回环。最终 30 分钟长稳结果（§2）在 lead 复核提交 **`69cf255`**（`test(soak): add WEB-SMOKE-MINI and WEB-SOAK-30M harness, evidence and docs`）的干净工作树上取得：`result.git.head=69cf255e39764f549b1be23d595b3ad3d0b490a8`、`result.git.dirty=[]`；mini run10 与长稳 run1 在 `2b6ca50` + 同一组未提交文件（其后提交为 `69cf255`）上取得。**发布门禁仍需在最终复核/后续提交后的干净 commit 上以 `--tier release` 重跑全部场景（含本长稳）。**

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
| 证据 `tests/browser/results/phase3/` | `WEB-SMOKE-MINI.json`（run10）、`WEB-SOAK-30M.json`（clean run2，HEAD `69cf255`/`dirty=[]`）、`WEB-SOAK-STIMULUS-PROBE.json` + `soak-stimulus-probe-series.json`、`diagnostics/WEB-SMOKE-MINI-*`、`diagnostics/WEB-SOAK-30M-*`（T0/T+15/T+30 真实导出，脱敏）、`node-tests.json`、`privacy-scan.json`、`cleanup-verification-mini.json`、`cleanup-verification-soak.json`、`summary-smoke-mini.json`、`summary-soak.json`、`logs/`（`mini10-stats.json`、`soak-stats.json`、`soak-run1-failed-stats.json`、`privacy-scan-logs.json` 与运行日志）；历史失败运行（mini run1–run9、长稳 run1）的 first-failure 证据保留在 `diagnostics/failure-WEB-SMOKE-MINI-*` / `diagnostics/failure-WEB-SOAK-30M-*`，见 §8。**注意：`.gitignore` 含 `*.log`，运行日志需 `git add -f` 才会入库（见 §10）。** |

**未修改**：`site/*`、`scripts/automation/lib/result.mjs`、`scripts/e2e/lib/round-checks.mjs`、`scripts/e2e/lib/diagnostics-contract.mjs`、`scripts/e2e/lib/five-client-harness.mjs`、`scripts/e2e/lib/fake-audio.mjs`、`scripts/e2e/scenarios/WEB-E2E-{01..07,11}.mjs`、`scenarios/lib/*`、`five-client-sfu.mjs`、SFU/Go 代码、Nginx、生产 UDP/码率/AEC/AGC/降噪。`five-client-harness.mjs`、`fake-audio.mjs`、`udp-relay.mjs`、`signal-proxy.mjs`、`WEB-E2E-08/09/10` 的改动由 **phase3-relay** 完成（测试专用、默认关闭的 relay option）；本任务只通过场景导出 `relay:{enabled:true, seed:20270101}` 与 `env.relay.*` 使用。Phase 1/2 结果与报告未改写。

## 2. 最终结果（当前工作树；健康宿主）

**最终结果：`WEB-SOAK-30M` 干净重跑（run2，HEAD `69cf255`）PASS — 379/379 断言通过，0 失败，0 跳过；63 轮、15 个真实导出、0 first-failure artifact；`gate.eligible=true`；`productionTouched=false`、`realListening=false`、`syntheticAudio=true`。**

- **运行时间（北京时间）**：runner `startedAt` **2027-01-01 23:57:09.938**；40-min WAV 生成 23:57:09–23:57:51（42 s）；SFU/relay/前门/5 Chrome 就绪 23:57:51–23:58:01；**t0 = 2027-01-01 23:58:01.822**（`t0Iso 2027-01-01T15:58:01.822Z`）；**结果 `finishedAt` 2027-01-02 00:28:50.794**；`durationMs=1,900,856`（31.7 min）。
- **实测长稳时长**：t0→before-leave 1,826.5 s；**t0→after-release 轮结束 1,835.8 s（实测 30.6 min；`full30MinMeasured=true`，`WEB-SOAK-TIMELINE-001` 要求 ≥1,800 s 通过）**；engine ended 1,841.2 s；runtime 1,900.9 s。T+15 导出轮 R31 在 t0+900.0 s；T+30 导出轮 R62 在 t0+1,803.4 s（恢复窗口起点+300 s）；R63 after-release 在 t0+1,835.76 s。
- **干净性与范围**：`result.git={branch:"test/web-audio-v18", head:"69cf255e39764f549b1be23d595b3ad3d0b490a8", dirty:[]}`。启动前独立核对：HEAD=`69cf255`、`git status --porcelain` 为空、17838/UDP、17839/TCP、18080/TCP 空闲、0 SoundIsle/Chrome、宿主 free 4,880 MB / CPU 14%；运行期间未编辑任何仓库文件，日志先落盘仓库外、结束后才复制入 `logs/`。`productionTouched=false`、`realListening=false`、`syntheticAudio=true`。
- **覆盖**：10/10 扰动段 `executed`（join、mic、deaf、volume、micswitch、context、autoplay、sink、share、udp）；15/15 真实导出（T0 5 + T+15 5 + T+30 5，1,214,162 B，契约 0 失败）；7 个 GC/heap 检查点（0/5/10/15/20/25/30 min）`ok=true`、0 issues；366 个 5 s RTP 样本（Q5 因 leave/rejoin 为 362）；184 个 10 s 遥测样本、0 采集错误；`SAFE-HOST-002` 无持续饥饿。
- **运行期无外部干扰**：`SAFE-001` pass（50/50 页面请求均回环、0 external、0 forbidden、0 productionDomainHits）；`WEB-ERR-001/002/003` pass（0 page exception/console/audit error；SFU stderr 仅启动就绪探测 2 条 TLS EOF，`unexpected=0`）；无游戏进程；宿主 free RAM min 2,644 MB、CPU busy mean 14.5% / max 22.4%。
- **清理**：cleanup 全 true（chromeClosed、chromeProfilesRemoved、chromeDebugPortsClosed、sfuStopped、proxyStopped、ownProcessesStopped、tempDirsRemoved、portsFree + relayStopped、relayPortsFree；relay 10 链路关闭、10 个临时 UDP 端口释放、relayErrors=0）；独立只读复核 `cleanup-verification-soak.json` `ok=true`（0 SFU/Chrome 进程、17839/18080 TCP 与 17838 UDP 空闲、自 23:57:00 起 0 个新 `soundisle-*` 临时目录）。
- **数据/隐私**：15 个真实诊断导出全部脱敏、schema 3 契约通过（15/15，0 contractFailures；共 1,214,162 B）；`privacy-scan.json` PASS（103 个 JSON 文件、0 findings）；13 个 UTF-16LE 运行日志另行文本扫描 0 findings（`logs/privacy-scan-logs.json`）。
- **历史运行**：同一场景 run1（23:33:26 启动，t0 23:34:19）在 R34 中止（224/227，runtime 1,080.4 s），原因为外部对 17839/18080 的 HTTP 访问（WEB-ERR-003 + SAFE-001）与测试侧 `allowNoInputCapture` 名称解析 bug（详见 §8）；首败证据、失败结果在提交 `69cf255` 中保留，**不作为通过结果**。修正测试名解析后在干净提交上完成 run2（本结果）。
- **结论**：本地回环 + 合成刺激 + 标注替身条件下，30 分钟网页长稳自动化通过，未发现需要修改的产品/SFU/WebAudio/relay 缺陷；**真实设备听感与真实网络/生产环境待验证**（见 §9）。

## 3. 30 分钟阶段设计与实际时序

**拓扑**：5 个隔离 headless Chrome（`--use-file-for-fake-audio-capture=<40min WAV>`、独立临时 profile、随机调试端口）+ 本地临时 `--club` SFU（回环 `VOICE_IP`、临时 state，固定 17839/TCP + 17838/UDP）+ 回环 HTTP/WS 前门（18080）+ 测试专用 per-client loopback UDP relay（10 个临时 UDP 端口，WS/SDP/ICE 候选改写；生产 SFU/Nginx/NIC 未改）。5 人同房间：QA-T1/QA-T2 说话者（220 Hz/amp 0.30、330 Hz/amp 0.22 谐波栈），QA-Q3/Q4/Q5 近静音开麦（确定性噪声 amp 0.004、sensitivity -65），全员远端成员 200%，除共享段外无共享。

**测量时钟**：`t0` 在 harness `start()` 完成（WAV 生成、SFU/前门/relay、5 Chrome、加入、200% 设置、seed 诊断样本、~0.7 s 稳定）之后；setup/prewarm 不计入 30 min。**实测 t0 → 最终释放（after-release 轮结束）** 与 watchdog 见 §2 与 §6。

| 阶段 | 计划 | 实际执行 |
|---|---|---|
| 稳态基线 15 min | R01–R30 每 30 s 一轮（t0+0…+870 s）；每轮 20×150 ms master、每 ~5 s RTP、每 ~10 s 进程/宿主遥测；R01（T0）全 5 客户端真实导出；GC/heap/对象检查点 0/5/10/15 min（gc-00m/gc-05m/gc-10m/gc-15m）。R01/R05/R10/R15/R20/R25/R30 用 Phase 2 的完整 `checkBaselineRound`，其余 23 轮用 `checkSteadyRound`（同样的硬门禁 + 非增长）。 | R01–R31 于 t0+1.211 s…900.000 s；R01→R31 共 30 个间隔：R01→R02 28.79 s（T0 导出轮），其余 29,991–30,004 ms，最大 30.004 s、>45 s 0 次；8 个完整 `checkBaselineRound`（R01/R05/R10/R15/R20/R25/R30/R31）+23 个 `checkSteadyRound` 全部通过；gc-00m（t0+~0 s）/gc-05m（+291 s，R10 后）/gc-10m（+591 s，R20 后）/gc-15m（+891 s，R30 后）均 `ok=true`；R01 T0 真实导出 5/5（391,017 B）。 |
| T+15 导出轮 | t0+900 s：R31 全 5 客户端真实导出 + 完整 `checkBaselineRound` | R31 于 **t0+900.000 s**（23:58:01.822+900 s = 00:13:01.822）执行，t0→R31 测量完成 921.85 s；22.0 s 内完成 5 客户端真实导出 + 完整基线轮；T+15 导出 5/5、391,889 B。 |
| 受控扰动 10 min | 10 段、20 个轮（动作轮 + 恢复轮），每段预算 55–75 s，自 t0+15:30 起：join/leave/rejoin → mic on/off → deaf mute/unmute → member volume 200↔100（真实滑杆）→ 合成麦切换 + 恢复 fake WAV → AudioContext suspend/resume → autoplay 注入 + 可信 #unlock → 注入 sink 失效/恢复/重置默认 → 假 display 共享开始/停止 → 受控 UDP 损伤（QA-Q3 下行 delay-jitter-reorder，relay 计数）。每段动作态有图/RTP/音频断言，恢复轮必须重新满足基线。 | 10/10 段全部 `executed`；动作轮偏移：join +930.4 s（R32 Q5 leave→R33 rejoin 恢复）、mic +990.0 s（R34 QA-T1 真实 #mic off→R35）、deaf +1045 s（R36→R37）、volume +1102 s（R38 真实滑杆 200→100→R39）、micswitch +1155 s（R40 合成麦切换→R41 恢复 fake WAV）、context +1215 s（R42 QA-Q3 输出 suspend→R43）、autoplay +1271 s（R44 注入 NotAllowedError→R45 可信 #unlock）、sink +1326 s（R46 注入 setSinkId NotFoundError→R47 fallback）、share +1388 s（R48 假 display 共享开始→R49 停止）、udp +1454 s（R50 注入 delay-jitter-reorder→R51 恢复）；20 轮间隔 21,662–43,550 ms（最大 43.550 s，>45 s 0 次）；阶段 930.4→1,503.4 s（572.98 s）。UDP 注入窗口 36.07 s（含注入前/后 RTP 采样与 20 s 损伤）。各段动作/恢复断言全通过。 |
| 恢复稳态 5 min | 扰动结束后（≥T+25:00）R52–R62 每 30 s 一轮；恢复轮要求 transition-quiescent（轮前→轮后无新增 pause/resume/元素事件）、currentlyPaused=0、4 路由/200%、master 20×150 ms 基线、窗口丢包=0、恢复轮间 active 对象/计数不增长；T+30 导出轮（recoveryStart+300 s）+ gc-30m。 | 恢复期 t0+1,503.4→1,826.5 s（323.10 s）；R52–R62 共 11 轮，10 个间隔 29,993–30,002 ms；T+30 导出轮 R62 于 **t0+1,803.381 s**（00:28:05–00:28:27），5/5 真实导出（431,256 B）+ 完整恢复轮断言；gc-25m（R51 后，+1,502 s）与 gc-30m（R62 后，+1,825 s）均 `ok=true`；恢复轮全部通过（含 R51 UDP 恢复轮、R62 基线 200%/窗口丢包 0/无新增 pause/resume）。 |
| 释放 | QA tone/tap 清理、测试替身卸载、relay 损伤清除、全员真实 `#leave` → `gcAudit`（HeapProfiler + queryObjects + WeakRef）→ after-release 轮（实际 R63；scenario 计划元数据仍写 R90，见 §8）→ `checkReleaseRound`（计数归零/GC/全员 left/历史合法）→ harness 清理与 SAFE-003 端口/进程/临时目录断言。 | R63 after-release 于 t0+1,835.757 s（00:28:37）执行、16 ms 完成；`beforeLeave` t0+1,826.469 s；释放/GC 审计严格 `WEB-RES-001/002/003/004` 全部通过（释放后 0 active route、0 DOM 锚点、0 非 closed 应用上下文、0 route Source/Gain；仅按已知 Chrome 行为保留已关闭输入 AudioWorklet 包装并计数）；全员 left、历史合法；`SAFE-003` 端口/进程/临时目录复查通过（preflight post 均空闲）；独立 `cleanup-verification-soak.json` `ok=true`；引擎结束 t0+1,841.2 s，结果 00:28:50.794 写出。 |

**为什么不是固定 30 s 槽的简单 20 段**：`measureRound` 对 5 个客户端串行采样（每客户端 20×150 ms master + 路由测量），一轮约 18–22 s；因此每段采用「动作轮 + 恢复轮相隔 30 s、段预算 55–75 s」的 30 分钟节奏，UDP 段前需 ~9 s 的注入前后 RTP 细节采样，出现个别 ~38–40 s 轮间隔（全部记录在 `soak.rounds` 与 `WEB-SOAK-TIMELINE-001`）。**实测 30 分钟长稳实际运行 ≥ 30 min**，不提前结束；T+30 导出轮以扰动实际结束时刻 + 5 min 恢复窗口为准（实际 T+30 = t0+1,803.4 s ≈ 30:03）。

**WEB-SMOKE-MINI 实际时序（run10 PASS，`WEB-SMOKE-MINI.json`）**：`t0=23:30:00.590`；基线 17.9 s（R01 7.8 s 含 5 导出 + R02 7.7 s 含 5 导出 + gc-baseline 1.2 s）；扰动 10 段共 141.2 s（R03 join-leave 5.5 s、R04–R12 恢复轮 6.8–6.9 s/轮、R13 UDP 动作轮 6.9 s、R14 UDP 恢复轮 6.9 s；段开始偏移：join +38.4 s、mic +46.2 s、deaf +53.8 s、volume +71.8 s、micswitch +80.2 s、context +88.0 s、autoplay +96.2 s、sink +106.8 s、share +118.4 s、udp +134.3 s）；R15 最终稳态 + 5 导出 7.7 s；gc-final 1.3 s；R16 after-release 18 ms；**measured t0→leave 150.1 s，t0→after-release 155.8 s，engine ended 157.2 s，总 runtime 177.7 s**（含 ~24 s setup 与 8 s 清理）。16 轮、15 个真实导出 artifact（1.21 MB）、123/123 断言、0 skip、gate.eligible=true；`productionTouched=false`、`realListening=false`；cleanup 全 true（chrome/profiles/debugPorts/sfu/proxy/temp/ports），独立只读清理复核 `cleanup-verification-mini.json` ok=true（0 SFU/Chrome 进程、0 新临时目录、17839/17838/18080 空闲）。**Mini UDP 段实测**：relay 目标 `Q3:down`/downlink 注入窗口 `received=2042, rtpReceived=1994, delayed=1994, reordered=497, dropped=0`；非目标链路注入 0；清除后目标新窗口 `delayed=reordered=dropped=0`。端到端 RTP：Q3 注入前→注入窗口 `jitterBufferDelayAvgMs 30.02→53.70 ms`、`jitterMax 10→19 ms`、`concealedSamples +30,846`、`concealmentEvents +18`、`packetsReceived +578`、窗口 `packetsLost +1`（R14 自校正回累计 0），非目标 4 客户端窗口 `packetsLost=0` 且各收 607–612 包。**Mini 遥测（52 样本）**：Chrome 5 树合计 RSS 4208 MB（启动/含初始页面与音频上下文）→ 峰值 4655 MB → 结束时 2435 MB（离开后页面释放）；SFU RSS 39.5→28.5 MB；Node-only（用原始序列重算：node 含子进程值 − Chrome − SFU）约 209→169 MB；宿主 free RAM 5858→4904 MB（min 4904，freePctMin 31.8%）、CPU busy mean 21.3% / max 42.0%；无持续饥饿（SAFE-HOST-002 pass）。

**WEB-SOAK-30M 实际时序（run2 clean rerun PASS，`WEB-SOAK-30M.json`；全为 +08:00）**：runner 启动 23:57:09.938；WAV 生成 23:57:09–23:57:51（42 s）；SFU/relay/前门/5 Chrome 就绪 23:57:51–23:58:01；**t0 = 23:58:01.822**；R01（T0 导出）t0+1.211 s（23:58:03.0）；基线至 R31（T+15 导出）t0+900.000 s（00:13:01.8–00:13:23.7）；扰动 R32–R51 t0+930.395–1,481.079 s（00:13:32.2–00:22:43.1；UDP R50 注入 00:22:09–00:22:36，t0+1,447–1,474 s；阶段测量窗口 930.395→1,503.370 s）；恢复 R52–R62 t0+1,503.381–1,803.381 s（00:23:05.2–00:28:05.2；R62 T+30 导出 00:28:05–00:28:27）；gc-30m t0+1,825 s；全员 leave/GC 审计/R63 after-release t0+1,835.757 s（00:28:37.6，16 ms）；cleanup 23:57:09–00:28:50 内完成（00:28:49 日志 cleanup 全 true）；**结果写出 00:28:50.794，runtime 1,900.9 s（31.7 min）**；结构时长：基线 921.85 s、扰动 572.98 s、恢复 323.10 s、最终释放 9.31 s；t0→before-leave 1,826.5 s、t0→after-release 1,835.8 s（实测 30.6 min）。63 轮（R01–R62 + R63）、15 个真实导出（1,214,162 B）、379/379 断言、0 skip、gate.eligible=true；`productionTouched=false`、`realListening=false`；cleanup 全 true（含 relay 10 链路/10 端口）；独立清理复核 `cleanup-verification-soak.json` ok=true。**无外部端口探测、无游戏进程**；startHost free 5,273 MB/CPU 13%，运行期 free min 2,644 MB、CPU busy mean 14.5%/max 22.4%。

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
- **释放与清理**：after-release 轮（实际 R63；元数据说明见 §8）+ `checkReleaseRound`（释放计数归零、0 非 closed 上下文、0 存活 route Source/Gain/输出链节点、0 DOM 锚点/路由、GC 审计、全员 left、历史合法、至少一个 `leave` 原因）；harness `SAFE-001/002/003`（仅回环、隔离 profile、清理后端口/进程/临时目录）与 `WEB-ERR-*`；独立只读 `phase3-cleanup-check.mjs` 复核进程/端口/临时目录。
- **宿主门禁**：runner 启动前 `--min-free-mem-mb 900 --max-cpu-pct 92`（run2 启动时 `startHost` free 5,273 MB / 34.2% / CPU 13%，gate passed；启动前外部核对 free 4,880 MB / CPU 14%）；运行期 `SAFE-HOST-002` 仅灾难性守卫（连续 ≥3 采样 free<150 MB 或 CPU>97% 才判 INFRA/HOST-LOAD），**未因宿主负载放宽任何音频/结构断言**。
- **Mini 缩放**：`WEB-SMOKE-MINI` 使用 6×150 ms master、300 ms route measure、2 s RTP、3 s 遥测、3 个 GC 点；`DEFAULT_THRESHOLDS.masterWindows` 以 6 覆盖（音频阈值 silentWindows=0、meanRms>0.02、peak<1.0、路由角色 RMS、packetsLost=0 全部不变）。30 min 长稳始终使用完整 20×150 ms / 800 ms / 5 s / 10 s / 7 个 GC 点。

## 6. 资源、GC、RTP 与计数趋势

### 6.1 时间线、覆盖与门禁

- 63 轮 = 基线 R01–R31（含 T+15 导出轮）+ 扰动 R32–R51（10 段 × 动作+恢复）+ 恢复 R52–R62（含 T+30 导出轮）+ R63 after-release。`WEB-SOAK-TIMELINE-001` pass：基线 30 个间隔最大 30,004 ms（>45 s 0 次）、扰动 20 轮间隔 21,662–43,550 ms（最大 43.550 s，>45 s 0 次）、恢复 10 个间隔 29,993–30,002 ms；T+15=900.000 s、T+30=1,803.381 s（恢复起点+300.000 s）、`measuredToRelease`=1,835.775 s（≥1,800 s）、`full30MinMeasured=true`；38 min watchdog 未触发（实际 31.7 min）。`WEB-SOAK-COVERAGE-001` pass：10/10 段 executed、0 blocked、0 missing。
- 检查：8 个完整 `checkBaselineRound` + 23 个 `checkSteadyRound` + 10 个动作轮 + 11 个恢复轮（含 T+30 导出轮）+ R63 after-release 全部通过；`WEB-SOAK-RTP-001/ACT-RTP-001/REC-RTP-001` 各轮通过；`WEB-ERR-001/002/003/004`、`SAFE-001/002/003`、`SAFE-HOST-002`、`WEB-RES-001/002/003/004` 全部 pass；379/379 断言、0 skip。

### 6.2 GC / heap / 活跃对象检查点（7 点 × 5 客户端；`WEB-SOAK-OBJ-001` 全 pass）

| 检查点 | t0+ | heapUsed 合计 | DOM 合计 | T1 app（ctx 状态 / worklet / analyser） | Q5 app（ctx 状态 / worklet / analyser） | 关键事件 |
|---|---|---|---|---|---|---|
| gc-00m | ~0 s | 8.13 MB | 23,102 | running+running / 1 / 5 | running+running / 1 / 5 | 基线（R01 前） |
| gc-05m | 291 s | 9.90 MB | 23,122 | running+running / 1 / 5 | running+running / 1 / 5 | R10 后 |
| gc-10m | 591 s | 9.98 MB | 23,122 | running+running / 1 / 5 | running+running / 1 / 5 | R20 后 |
| gc-15m | 891 s | 10.15 MB | 23,122 | running+running / 1 / 5 | running+running / 1 / 5 | R30 后 |
| gc-20m | 1,198 s | 10.50 MB | 23,120 | running+running / **4** / **8** | **closed/collected/running/running（包装 4，live=3）** / **2** / **6** | T1 mic off/on + 合成麦切换；Q5 leave/rejoin 后输入/输出重建（R41 后） |
| gc-25m | 1,502 s | 10.62 MB | 23,268 | running+running / 4 / 8 | closed/collected/running/running / 2 / 6 | share 段后 Q3 DOM +146（#shares 隐藏 UI，有界）；R51 后 |
| gc-30m | 1,825 s | 10.84 MB | 23,270 | running+running / 4 / 8 | closed/collected/running/running / 2 / 6 | R62 后（leave/GC 前） |

- **不变量**：所有检查点/所有客户端 routes=4、DOM 锚点=4、MediaStreamAudioSourceNode=5、app GainNode=5、history 最大 4（Q5，≤12）；T2/Q3/Q4 全程 ctx running+running / worklet 1 / analyser 5。硬上界：running app AudioContext=2、closed app AudioContext≤2、AudioContext 包装≤4、Source≤routes+1=5、app AudioWorkletNode≤6、app GainNode≤routes+3=7、app AnalyserNode≤routes+4=8、DOM 锚点≤routes=4；QA 只读 tap/tone 的 `ownNodes` 不计入检查点（释放审计计全部）。**7/7 检查点 0 issues。** T1 的 4 worklets/8 analysers 来自 mic off/on 与合成麦切换留下的有限旧输入处理器包装；Q5 的 closed/collected 包装来自真实 leave/rejoin 的输入/输出上下文重建——均为有界保留，释放后由 `WEB-RES-001/003` 严格审计通过。
- **堆趋势（报告项，不设硬阈值，需 ≥3 次基线）**：5 客户端 heapUsed 合计 8.13→10.84 MB（+2.71 MB；斜率 +0.071 MB/min；6 个区间单调标记 `suspected=false`，increaseRatio 1/6）；单客户端 1.62–1.63→2.12–2.25 MB（T1 +0.62 MB，斜率 +0.017 MB/min；T2/Q3 +0.54；Q4 +0.51；Q5 +0.50）。DOM 合计 23,102→23,270（+168，+0.7%；非单调）：Q3 +151（其中 +146 为 gc-25m 一次性隐藏共享 UI）、T1 +5、T2/Q4/Q5 各 +4～+5；无持续 DOM 增长。

### 6.3 进程 / 宿主资源趋势（184 个 10 s 样本，0 采集错误）

| 组 | RSS 起→止（峰值 / 最小） | private 起→止（峰值） | 斜率 / 单调标记 | 说明 |
|---|---|---|---|---|
| Chrome 5 树 | 5,669.08→1,605.10 MB（峰 5,883.24 @t0+10 s；min 1,084.76） | 4,497.30→4,672.61 MB（峰 4,672.61，min 3,242.32） | RSS −24.31 MB/min（r²=0.084）；private +30.52 MB/min（r²=0.738）；monotonic=false（rss/private） | 40-min WAV 载入后 RSS 峰值 ~5.88 GB，随后工作集被裁剪至 ~1.5 GB；private 更稳定，30.5 min 净增 +175.31 MB（+3.9%）。private 在 Q5 leave 时由 4,455 降至 ~3,616 MB（释放 Q5 音频/渲染内存），随后随 Q5 重进、share UI、UDP/输出上下文重建回升：扰动末 4,123、恢复末 4,360、final-release 单样本 4,673 MB（leave/GC 审计窗口）。**未设硬阈值，记录为观察项；不构成失败。** 进程数 81→55（max 97） |
| SFU（2 进程） | 38.32→18.07 MB（峰 39.30；min 16.79） | 63.33→65.73 MB（峰 68.95） | RSS −0.17 MB/min；private +0.03 MB/min；monotonic=false | 稳定，无增长 |
| Node 遥测进程（1 进程，node-only） | 265.11→94.87 MB（峰 266.48；min 38.29） | 298.05→155.30 MB（峰 299.03） | RSS +1.48 MB/min；private +2.26 MB/min；monotonic=false | clean run 使用修正后的 `includeDescendants:false` 分组，**不含** Chrome/SFU 子进程；无重复计入（如含子进程会多算 ~4–5 GB）；整体下降/波动，无增长 |
| 宿主 | free RAM（首个 10 s 样本）2,715→末尾 5,640 MB（min 2,644；max 6,551；freePctMin 17.15%；total 15,417 MB） | — | CPU busy mean 14.52% / max 22.43% / end 22.17% | `SAFE-HOST-002` pass：free<150 MB 连续最大 0、CPU>97% 连续最大 0，无持续饥饿；启动 `startHost` free 5,273 MB / CPU 13%，gate passed |

- 分段 Chrome 5 树：baseline（93 样本）RSS 5,669→1,469 MB、private 4,497→4,455 MB；perturbation（57）RSS 1,485→1,483 MB（峰 1,907）、private 3,616→4,123 MB（峰 4,164）；recovery（32）RSS 1,490→1,437 MB、private 4,122→4,360 MB；final-release（1）RSS 1,605 MB、private 4,673 MB。`WEB-SOAK-MEM-001`（趋势/provenance 报告）pass。

### 6.4 真实 RTP 趋势（366 个 5 s 样本；Q5 362 个）

| 客户端 | packetsReceived 起→止（Δ） | packetsSent Δ | 最大累计 lost / 结束值 | 观测 max jitter / max jbAvg | 结束 concealed（其中 silent） | concealmentEvents | zeroRx 窗口 |
|---|---|---|---|---|---|---|---|
| QA-T1 | 724→322,983（+322,259） | +92,235 | 0 / 0 | 11 ms / 50.46 ms | 4,318（360） | 1→6 | 0 |
| QA-T2 | 732→321,452（+320,720） | +92,642 | 0 / 0 | 11 ms / 50.60 ms | 1,020,667（993,292） | 2→9 | 0 |
| QA-Q3 | 691→321,414（+320,723） | +92,639 | **2 / 0**（UDP 迟到自校正） | 20 ms / 162.67 ms | 1,048,133（992,812） | 2→23 | 0 |
| QA-Q4 | 625→321,383（+320,758） | +92,606 | 0 / 0 | 11 ms / 52.50 ms | 1,020,006（992,812） | 1→9 | 0 |
| QA-Q5 | 566→176,967（+176,401） | +44,364 | 0 / 0 | 11 ms / 44.89 ms | 1,015,411（992,812） | 1→3 | 0 |

- **硬判据**：所有稳态基线轮与恢复轮窗口 `packetsLost=0`；累计 lost 除 Q3 在 UDP 段由 2 自校正回 0 外单调；`zeroRxWindows=0`；每客户端 4 条入站流 schema 3 字段齐全；RTP 样本 0 错误；`WEB-SOAK-TELEMETRY-001` pass。
- **33 条 RTP `anomaly` 均为记录项**（按设计 jitter/JB/concealed 只记录 + 宽松 sanity cap，隐藏指标硬阈值待 ≥3 次基线标定）：① 启动 t≈25 s：5 客户端各一次性 concealed +2,682…+4,959、events +5…+6（≈55–100 ms，`packetsLost=0`、无静默窗）；② **T1 真实 mic off（t≈990–1,010 s）**：T2/Q3/Q4/Q5 每次 5 s 采样 `silentConcealedSamples +240,000`（=5 s×48 kHz，整窗无 T1 音频），累计各 +992,812 silent（≈20.68 s），T1 自身仅 +2,398（events +5，路由/启动）；③ 恢复后微小再 priming：t≈1,035 s T2/Q4/Q5 各 +436、events +1；t≈1,180 s T1/T2/Q3/Q4 各 +872、events +1（≈9–18 ms）；④ **UDP 窗口 t≈1,450 s Q3**：`packetsLost+2`、`concealedSamples+30,739`、`concealmentEvents+16`；Q3 其余非 silent concealed（+53,222 − 30,739 = +22,483）分布在 output suspend、autoplay 注入/恢复等计划动作窗。**这些均发生在明确动作段，轮次断言与恢复窗口断言全部通过，未出现非计划丢包或基线漂移。**

### 6.5 受控 UDP 损伤段（QA-Q3 downlink，seed 20270101）

- **Relay 计数**（`Q3:down`/downlink，`delay-jitter-reorder`：base 100 ms、jitter 0–60 ms、reorder 1.5%、hold 40 ms、loss 0）：注入窗口 `received=5,597, rtpReceived=5,466, forwarded=5,568, delayed=5,466, reordered=1,422, dropped=0, queueOverflowDropped=0, noRouteDropped=0`；**非目标链路注入 0**；清除后目标新窗口 `received=1,244, rtpReceived=1,215, forwarded=1,244, delayed=0, reordered=0, dropped=0`；`relayErrors=0`。
- **端到端 RTP（Q3 → 4 条入站流）**：注入前 `jitterMax 0–10 ms`、`jitterBufferDelayAvgMs 25.00–34.97 ms`、每流 150–155 包、concealed/events=0；注入窗口 `jitterMax 15–18 ms`（整体 10→18）、`jbAvg 88.40–111.85 ms`（均值 29.99→100.32 ms）、每流 295–298 包、`packetsLost=0`、concealed +6,387…+8,710/流、events +2…+6（合计 concealed +30,739、events +16、窗口仍 lost=0）；非目标 4 客户端窗口 `packetsLost=0`（各收 1,216–1,219 包）。清除后新窗口 `jitterMax` 回落 0–10 ms（Q3）、concealed/events=0（`q3After` 各流 lost=0）；**Q3 的 `jitterBufferDelayAvgMs` 为流生命周期累计均值，清除后仍约 148.9–150.4 ms（缓慢衰减，非瞬时值）；该指标不设硬阈值**。R51 恢复轮（窗口丢包=0、基线图/增益/信号）通过；`WEB-SOAK-ACT-UDP-001/002/003`、`WEB-SOAK-REC-RTP-001` 等通过。

### 6.6 小结

- 内存/进程：Chrome private 30.5 min 净增 +175 MB（+3.9%），RSS 峰值后回落；SFU、Node 稳定/下降；宿主健康；无持续饥饿。
- 活跃对象与 DOM：路由/Source/锚点/上下文/对象全部在硬上界内，DOM 仅一次性 +168（含共享 UI +146），无持续增长；heap +2.71 MB 仅记录。
- RTP：稳态/恢复窗口零丢包、零 zeroRx、4 流完整；累计 lost 仅 Q3 在 UDP 段 +2 后自校正 0；concealed 主要是计划内 mic off（4 听众各 ~992,812 silent）、UDP（+30,739/16 events）与动作窗小量 re-prime；隐藏指标观测包络为 max jitter 20 ms（Q3/UDP）、max jbAvg 162.7 ms（Q3/UDP），留待 ≥3 次基线标定。

## 7. 真实导出与隐私

**真实导出：15/15 通过**（`WEB-SOAK-EXPORT-001`：`exports=15, okExports=15, issues=[]`；结果 `artifacts` 共 15 个、全部为 `diagnostics`、0 failure artifact）。T0（R01）、T+15（R31）、T+30（R62）各 5 客户端经真实受信任 `#audioDiagExport` 点击 → Chrome 下载 → 解析 → schema-3 契约校验 → 脱敏后落盘：

| 批次 | 轮 | 单文件大小 | 合计 |
|---|---|---|---|
| T0 | R01 | 77,419–78,413 B | 391,017 B |
| T+15 | R31 | 77,581–78,607 B | 391,889 B |
| T+30 | R62 | 82,000–93,024 B（Q5 最大） | 431,256 B |

- 15 个文件名：`diagnostics/WEB-SOAK-30M-R{01,31,62}-QA-{T1,T2,Q3,Q4,Q5}.json`，合计 **1,214,162 B**；每个文件的字节数与 SHA-256 记录在结果 `WEB-SOAK-EXPORT-001.actual.rows`（15 行、`exported=true`、`contractFailures=[]`），本文不重复列 15 个哈希。T+30 文件更大（82–93 KB）与累积诊断样本/历史条目及 Q3 共享 UI 状态一致。
- 历史证据保留：mini run10 的 15 个真实导出（1,212,198 B，1.21 MB）；mini run1–run9 first-failure 证据 54 文件/10.05 MB；长稳 run1 first-failure 证据 6 文件/2.01 MB；clean run2 无 failure artifact。

**隐私与范围**：

- `SAFE-001` pass：页面 50 个请求全部命中回环前门（路径仅 `/`、`/app.js`、`/isle.svg`、`/logo.svg`、`/performance.js`、`/servers.js`、`/style.css`、`/ws`）；`external=[]`、`forbidden=[]`、`productionDomainHits=0`、`forbiddenPageEndpoints=0`；5 个 WS 连接、51 个 proxy 请求、5 个 upgrade 全部回环；页面未请求 `/stats` 或 `/pc/*`。
- `productionTouched=false`、`realListening=false`、`syntheticAudio=true`：全部为本地回环（本地 SFU + 回环前门 + 测试专用 loopback UDP relay）、5 个隔离 headless Chrome、确定性合成 WAV 与明确标注的测试替身；未访问生产域名/凭据/房间/生产 SFU/Nginx。
- **脱敏扫描**：`privacy-scan.json` PASS — 103 个 JSON 文件（最终结果/摘要/cleanup/node-tests/probe/mini+soak 导出与首败证据/统计）0 findings；13 个 UTF-16LE 运行日志（mini run1–10、长稳 run1、clean run2、stimulus probe）另行文本扫描 IPv4 字面量、绝对路径/用户名、Bearer token，0 findings，记录于 `logs/privacy-scan-logs.json`（JSON 扫描器只接受 JSON，故日志单独文本扫描并保留逐文件字节数/计数）。遥测只采集 PID/父 PID/进程名/RSS/private/CPU 时间，不采集命令行/可执行路径/用户名；诊断 artifact 沿用既有脱敏契约。

## 8. 失败、分流与场景/夹具修正（无产品改动）

**结论：本阶段未发现产品/SFU/WebAudio/relay 行为缺陷；未修改任何产品代码或音频阈值。** 长稳开发/复跑中的所有失败均为**测试侧断言/遥测器假设或测试编排**问题，修正后逐步通过。mini 共跑 10 次（run1–run10，其中 run10 PASS），每次失败/error 都在清理前落盘 first-failure 证据（`diagnostics/failure-WEB-SMOKE-MINI-*`，保留为过程证据）。30 分钟长稳 run1 在 R34 中止（外部端口访问 + 1 个测试名解析 bug，见下）；修正后在干净 commit `69cf255` 上完成 **run2 PASS 379/379**，最终结果见 §2/§6。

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

- after-release 轮在运行前审查修正为 `present:[], left:[ALL]`（否则 release 轮条目会被标 active、`WEB-RES-004` 失败）；未耗费长稳时间。
- **after-release round-id 元数据不一致（仅元数据/文档，不影响断言）**：scenario `plannedRoundIds` 与 `soak-helpers.test.mjs` 沿用早期计划写成 R01–R62 + `R90`（共 63 个），引擎实际按计数器把 after-release 轮命名为 **R63**；clean run2 的 `rounds` 为 R01–R63，`WEB-SOAK-TIMELINE-001`、`WEB-SOAK-COVERAGE-001`、`checkReleaseRound` 均按实际轮次/阶段通过。结果 `criteria.plannedRoundIds` 仍记录 `R90`。本报告统一按实际 **R63** 描述；为避免 clean-run 证据与代码版本不一致，本次未改动 scenario/测试（如需可后续把 `plannedRoundIds` 与测试断言改为 R63，属纯元数据修正，预计 Node 回归仍 99/99）。
- `checkRecoveryRound` 恢复轮放宽了 3 个不属于硬基线的累计量：`activeRoutePauseCount` 是累计 per-route 计数（autoplay 后 1/1；suspend 实际不暂停 HTML 锚点，见 §5）；`appSourcesAlive`（mic off/on 后新输入源可能短暂多 1）；`auditSourcesCreated`（同上）。均改由 GC 检查点/释放审计严格约束 live 对象。
- 遥测器 `node` 进程组在 mini run10 中发现把 Node 的子进程（5 Chrome 树+SFU）重复计入（node ≈ Chrome+SFU+Node ≈ 4.4 GB）。已修正 `aggregateTree(..., {includeDescendants:false})` 供 Node 组使用（Chrome 5 树与 SFU 组不受影响），该修正包含在提交 `69cf255` 中。mini run10 与长稳 run1 在修正前启动，结果中 `node` 组为“node+子进程树”口径，报告用原始序列重算 node-only 近似值；**长稳 run2（clean rerun，HEAD `69cf255`）已使用修正后的 node-only 分组（count=1），其 `node` 组 RSS/private 即 Node 遥测进程本身（见 §6），无需再扣减；`soak-result-stats.mjs` 的 `nodeOnlyCorrected` 仅用于旧结果（run2 为 null）。**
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

**30 分钟长稳 run2（clean rerun，最终结果；HEAD `69cf255`，`git.dirty=[]`）**

- 命令于 **23:57:09.938** 启动（`startedAt 2027-01-01T15:57:09.938Z`）；5×2400 s WAV 生成 23:57:09–23:57:51；SFU/relay/前门/5 Chrome 就绪后 **t0 = 23:58:01.822**；R01（T0 导出）t0+1.211 s；R31（T+15 导出）t0+900.000 s；扰动 R32–R51 t0+930.395–1,481.079 s（UDP R50 注入 00:22:09–00:22:36）；恢复 R52–R62 t0+1,503.381–1,803.381 s（R62 T+30 导出 00:28:05–00:28:27）；gc-30m t0+1,825 s；R63 after-release t0+1,835.757 s；**结果写出 2027-01-02T00:28:50.794+08:00**；`durationMs=1,900,856`（31.7 min）；`measuredToRelease=1,835,775 ms`（30.6 min）。
- **PASS：379/379 断言通过，0 失败，0 跳过；63 轮；15/15 真实导出；0 first-failure artifact；`gate.eligible=true`；`productionTouched=false`；`realListening=false`；`syntheticAudio=true`。** 10/10 扰动段 `executed`；7 个 GC/heap 检查点 `ok=true`（0 issues）；`WEB-SOAK-OBJ-001` 在全部检查点通过；UDP 段与 `WEB-SOAK-REC-RTP-001` 通过；`WEB-SOAK-TIMELINE-001` 通过（max gap baseline 30.004 s / perturbation 43.550 s / recovery 30.002 s，>45 s 0 次；T+15=900.000 s、T+30=1,803.381 s、measuredToRelease=1,835.775 s ≥ 1,800 s）。
- **运行期间无外部端口访问、无游戏进程**：`SAFE-001` pass（50/50 页面请求均回环、0 external、0 forbidden、0 productionDomainHits）；`WEB-ERR-001` pass（0 page exceptions/console/audit errors）；`WEB-ERR-002` pass（0 proxy errors）；`WEB-ERR-003` pass（SFU stderr 仅 2 条启动就绪探测 TLS EOF，`startupProbe=2`、`unexpected=0`）；`SAFE-HOST-002` pass（宿主 free RAM min 2,644 MB / CPU busy max 22.4%，无持续饥饿；启动时 free 5,273 MB / CPU 13%）。与 run1 的 23:50:50 外部 HTTP 探测（VALORANT/SGuard 启动后、宿主 free 降至 1,878 MB）形成对照，确认 run1 的 WEB-ERR-003/SAFE-001 属外部/宿主干扰，与产品无关。
- 清理：cleanup 全 true（含 relay 10 链路停止/端口释放、10 个 relay 端口空闲、relayErrors=0）；独立只读 `cleanup-verification-soak.json` `ok=true`（0 SFU/Chrome、17839/18080/17838 空闲、0 新临时目录）；`since=2027-01-01T23:57:00+08:00`。
- 结论：run1 修正的 `allowNoInputCapture` 名称→id 解析在干净提交的 R34 上实测通过；本轮未再修改任何测试断言/产品代码，无产品/SFU/WebAudio/relay 缺陷需要修复。最终数值、趋势与证据见 §2/§3/§6/§7/§10。

## 9. 未验证范围

- **真实设备听感**：真实耳机/扬声器/蓝牙（本机无蓝牙硬件）/USB 麦克风与输出、真实声学回声、真实 AEC/AGC/降噪听感。**自动化通过，真实设备听感待验证。**
- **真实自动播放策略**：headless `--autoplay-policy=no-user-gesture-required` + 注入 `play()` NotAllowedError；不是真实浏览器自动播放策略验收（注入不静音 WebAudio 路由，已如实记录；真实挂起静音由 AudioContext suspend 覆盖）。
- **物理输出设备**：Chrome Fake Audio Output + 注入 `setSinkId` NotFoundError / 设备列表消失 / 合成 devicechange；真实 USB/HDMI/蓝牙拔插与物理 fallback 未验证。
- **真实屏幕/系统声音**：canvas 合成视频 + 合成 550 Hz 音轨 + 假 `getDisplayMedia`；真实整屏/游戏/系统声音采集、GPU 编解码、真实观看体验未验证。
- **真实麦克风硬件切换**：合成采集提供器 + 真实 `#inDevice`/`replaceTrack`/输入上下文重建路径；真实 USB/蓝牙/内置麦克风硬件切换未验证。
- **真实网络/生产房间**：全部本机回环；UDP 损伤为测试专用 loopback relay（非真实丢包/抖动/乱序网络）；未访问生产域名/凭据/房间；`productionTouched=false`、`realListening=false`。
- **隐藏 RTP 指标硬阈值**：本次 15 min 稳态基线提供一轮实际包络（jitter/JB/concealed 逐轮记录）；按计划需 ≥3 次基线标定后才写入阈值。恢复/稳态硬判据仍是 packetsLost 窗口=0/累计单调/连续性/字段齐全。
- **内存/堆阈值**：RSS/private/heap 趋势与单调标记已报告并保留 provenance；未设硬阈值（需 ≥3 次基线）；活跃 route/source/context/DOM 增长为硬失败。
- **单次完整运行**：一次完整 30 min 运行（run2，15+10+5；run1 在 R34 前中止不完整）；更长时长、跨机器、跨 Chrome 版本、重复基线包络统计未覆盖。
- **Chrome 159 已知堆保留**：已关闭输入 AudioWorklet AudioContext 包装对象在 GC 后保留（Phase 2 最小非应用页面探针证实）；释放门禁允许 ≤ 已创建输入上下文数的 closed 包装保留，0 非 closed 上下文/0 路由 Source/Gain/输出链/DOM。
- **relay/Phase 3 其他场景**：WEB-E2E-08/09/10 由 phase3-relay 单独实现与报告；本报告只使用其测试专用 relay 的 `env.relay` 做本长稳的单观众下行损伤段；真实 `tc netem`/生产网络未涉及。
- **发布门禁**：最终 run2 在干净提交 `69cf255` 上取得（`git.dirty=[]`），clean-commit 条件已满足；但发布门禁仍需在 lead 最终复核/后续提交后的干净 commit 上以 `--tier release` 重跑**全部**场景（含本长稳），本报告仅覆盖 WEB-SMOKE-MINI/WEB-SOAK-30M 与 stimulus 探针，不替代其他场景、Phase 4 互通或原生长稳。

## 10. 证据、命令、运行时间与哈希

**clean run2 时间戳（+08:00）**：runner `startedAt` **2027-01-01 23:57:09.938**；WAV 生成 23:57:09–23:57:51（42 s）；SFU/relay/前门/5 Chrome 就绪 23:57:51–23:58:01；**t0 = 2027-01-01 23:58:01.822**；R01（T0 导出）t0+1.211 s；R31（T+15 导出）t0+900.000 s；R32（扰动起点）t0+930.395 s；R50（UDP 动作轮）t0+1,454.028 s；R51（UDP 恢复轮）t0+1,481.079 s；R52（恢复起点）t0+1,503.381 s；R62（T+30 导出）t0+1,803.381 s；R63（after-release）t0+1,835.757 s；**结果写出 2027-01-02 00:28:50.794**；`durationMs=1,900,856`（31.7 min）；`measuredBeforeLeaveMs=1,826,469`；`measuredToReleaseMs=1,835,775`（30.6 min）；`endedAtMs=1,841,203`；`git.head=69cf255e39764f549b1be23d595b3ad3d0b490a8`、`git.dirty=[]`。

**结果与证据哈希（本任务；均已脱敏）**

| 文件（相对 `tests/browser/results/phase3/`） | 字节 | SHA-256 |
|---|---|---|
| `WEB-SOAK-30M.json`（clean run2，PASS 379/379，head=69cf255，dirty=[]） | 13,842,894 | `740cd8c136b0ff762a56dc2cf12b1523f9ee4b7ff29f5f69b5bb4918a80f5524` |
| `summary-soak.json` | 9,150 | `840e15d587dbfb2169b73a5c528fe8433dc826bad0e2ee5e424c8a879cb10706` |
| `logs/WEB-SOAK-30M-clean-69cf255.log`（clean run 原始日志，UTF-16LE） | 37,748 | `b7cac564a3769b7005044fd4af921939644f2c9c926dda02529dd527f5c09b2d` |
| `logs/soak-stats.json`（提取器输出，报告 §2/§3/§6/§7 数值来源） | 155,040 | `7fffa5d4cd01325198fce041dbf5cdb745e94209e27ba5969e1334cdc78d3c4e` |
| `cleanup-verification-soak.json`（独立只读清理复核，`ok=true`） | 972 | `985386149aff18ccafc1196a715ac14f07be961da65e43ffc0bd1ff16c791bd9` |
| `node-tests.json`（全量 Node 回归 99/99 pass，0 failed/skipped；gate.eligible=true） | 31,173 | `57d77c72eaf5102281f81e797b9eed41bdbb7baa04db8c6b1dca6392d479d595` |
| `privacy-scan.json`（103 个 JSON 文件，0 findings） | 20,458 | `9afaf7b7e5289f7b420d31c0e000f8468b6385fb38e022252a02d186bae2fc50` |
| `logs/privacy-scan-logs.json`（13 个 UTF-16LE 日志文本扫描，0 findings） | 2,254 | `c66f96da5af97bb4c8a0f756e09f0151aeccca75038cb4cbd6d52a067075e434` |
| `WEB-SMOKE-MINI.json`（run10 PASS 123/123；pre-fix 运行，hash 未变） | 3,687,766 | `6270ce80dbdbcbd7d53a6d3e04bf372e84954ebefa1cee3f8a222613305c5a0a` |
| `summary-smoke-mini.json` | 8,997 | `53d3196154921e3bf4011cd4881f64ed0b6d881b85de2370f0de5eb83f0b4e0e` |
| `cleanup-verification-mini.json`（`ok=true`） | 974 | `63a054c93655fa026ba2b57339c838af47a1be746391afc34f4691d1bfa33f19` |
| `WEB-SOAK-STIMULUS-PROBE.json`（PASS 9/9） | 66,822 | `1f79d163b27bc58ae4ac3d0f2b83d8aa8d2c8db78d3f775d18881972a4eb2043` |
| `soak-stimulus-probe-series.json` | 48,451 | `b1074abbfff1780fafff5c151a5af12525a9c77f865f1b3ddfe42a8937bb08cb` |
| `logs/mini10-stats.json`（mini run10 提取器输出） | 90,858 | `e418d93aa21dd62bd70e7bdf6ee0f309344285a76ab308e193bd464de06ca992` |
| `logs/soak-run1-failed-stats.json`（失败 run1 提取器输出，保留） | 107,840 | `6c2b384f1ef0d650a24776124cbfa592d83c6062ecf89c7a543a3d5c9f47d557` |

**run1 历史值（保留在提交 `69cf255` 中；当前工作树的 `WEB-SOAK-30M.json` 已被 run2 覆盖）**：run1 结果 7,638,950 B、SHA-256 `aaff38543f70e9e63013143855d0b451ef0696304c1bacd530af8a4867002a77`；run1 summary 10,202 B、SHA-256 `bd0d0e35542a2babf665ecd93f5d3d0ab9068ce1de589c93aaede9e7789f1c25`；run1 首败日志 `logs/WEB-SOAK-30M.log`（28,872 B），首败证据 `diagnostics/failure-WEB-SOAK-30M-20270101T153327Z-*`（6 文件/2,108,901 B）。历史 `node-tests.json`（99/99，31,173 B，SHA-256 前缀 `36452015…`）被本次重跑结果覆盖为 31,173 B、`57d77c72…`（同 99/99，仅因代码/测试文件变更后重跑）。

**证据规模（磁盘现状）**：`diagnostics/` 共 194 文件/24,728,619 B（含 relay 的 E2E-08/09/10 诊断）；本任务相关 90 文件/15,070,638 B = clean soak 导出 15 文件/1,214,162 B + mini 导出 15 文件/1,212,198 B + mini first-failure 54 文件/10,535,377 B + soak run1 first-failure 6 文件/2,108,901 B；`logs/` 32 文件/817,759 B。clean run2 成功结果内部 `artifacts` 仅 15 个诊断导出（15 diagnostics、0 failure）。

**实际命令（clean run2 与收尾；Node 为 `C:\Users\Administrator\.dsh\dsh-runtimes\dsh-primary-runtime\dependencies\node\bin\node.exe`，不在 PATH）**

```powershell
# 1) 启动前核对：HEAD=69cf255、git status 为空、端口/进程空闲、宿主 quiet
git rev-parse HEAD; git status --porcelain

# 2) clean run2（日志先落盘仓库外；结束时结果 git.dirty=[]）
$env:SOAK_LOG = Join-Path $env:TEMP 'WEB-SOAK-30M-clean-69cf255.log'
node scripts/e2e/five-client-scenarios.mjs --scenario WEB-SOAK-30M --out-dir tests/browser/results/phase3 --min-free-mem-mb 900 --max-cpu-pct 92 --summary-out tests/browser/results/phase3/summary-soak.json 2>&1 | Tee-Object -FilePath $env:SOAK_LOG

# 3) 运行结束后（无 harness 运行时）复制日志、只读清理复核、提取统计
Copy-Item $env:SOAK_LOG tests/browser/results/phase3/logs/WEB-SOAK-30M-clean-69cf255.log
node scripts/e2e/phase3-cleanup-check.mjs --since 2027-01-01T23:57:00+08:00 --out tests/browser/results/phase3/cleanup-verification-soak.json --label WEB-SOAK-30M
node scripts/e2e/soak-result-stats.mjs tests/browser/results/phase3/WEB-SOAK-30M.json --out tests/browser/results/phase3/logs/soak-stats.json

# 4) 全量 Node 回归与隐私扫描（离线）
node scripts/automation/run-node-tests.mjs --out tests/browser/results/phase3/node-tests.json
node scripts/automation/scan-privacy.mjs <103 个 JSON 证据/统计文件> --out tests/browser/results/phase3/privacy-scan.json
```

- 清理复核细节（`cleanup-verification-soak.json`）：`ok=true`；`noSfuProcesses=true`（0）、`noChromeProcesses=true`（0）、`ports.tcp17839Busy=false`、`tcp18080Busy=false`、`udp17838Busy=false`、`newTempDirsSince=0`；只读、不杀进程/不删文件。该脚本的端口探测是**非连接 bind 探测**（不 `connect()` 17839），本次在无 harness 运行的收尾后执行；脚本内 `ports.query` 记录为 `node connect/listen probe only (PowerShell endpoint query failed)`（Node 子进程调用 PowerShell 端点查询未成功），与早先 mini 复核相同；另在外部 PowerShell 直接执行 `Get-NetTCPConnection -State Listen -LocalPort 17839,18080` 与 `Get-NetUDPEndpoint -LocalPort 17838` 确认无监听、且 0 个 SoundIsle/Chrome 进程。SAFE-003 在 harness 内复核 preflight/post 端口均空闲。
- Node 回归：`node tests: 99/99 passed, 0 failed, 0 skipped`（含 `tests/soak-helpers.test.mjs` 9 个纯函数/元数据测试；新增 `aggregateTree(..., {includeDescendants:false})` 断言后仍 99 项）；`status: pass; gate.eligible=true`。
- 隐私扫描：`privacy-scan.json` 覆盖 103 个 JSON 文件（`WEB-SOAK-30M.json`、`summary-soak.json`、`cleanup-verification-soak.json`、`node-tests.json`、`WEB-SMOKE-MINI.json`、`summary-smoke-mini.json`、`cleanup-verification-mini.json`、`WEB-SOAK-STIMULUS-PROBE.json`、`soak-stimulus-probe-series.json`、90 个 mini/soak 诊断与首败 JSON、`logs/{mini10-stats,soak-stats,soak-run1-failed-stats,privacy-scan-logs}.json`），0 findings；13 个 `.log` 为 UTF-16LE 文本，单独文本扫描 0 findings（`logs/privacy-scan-logs.json`）。
- **入库提醒**：`.gitignore` 的 `*.log` 使运行日志默认不入库；clean run2 日志、mini 日志、长稳 run1 日志、stimulus probe 日志与 relay 日志需 `git add -f`。当前工作树中本任务新增未跟踪文件：`cleanup-verification-soak.json`、`diagnostics/WEB-SOAK-30M-R62-*`（5）、`logs/soak-stats.json`、`logs/privacy-scan-logs.json`、`logs/WEB-SOAK-30M-clean-69cf255.log`（ignored）；已修改：`WEB-SOAK-30M.json`、`diagnostics/WEB-SOAK-30M-R01/R31-*`（10）、`summary-soak.json`、`node-tests.json`、`privacy-scan.json`、本报告。**未修改产品代码、site、SFU/Go、Nginx、阈值或 Phase 2 证据。**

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

# 结果摘要提取（时间线/RTP/UDP/heap/遥测，报告数值来源；只读）
node scripts/e2e/soak-result-stats.mjs tests/browser/results/phase3/WEB-SOAK-30M.json --out tests/browser/results/phase3/logs/soak-stats.json

# 清理后只读复核（--since 传本次运行开始时间；clean run2 用 2027-01-01T23:57:00+08:00）
node scripts/e2e/phase3-cleanup-check.mjs --since 2027-01-01T23:57:00+08:00 --out tests/browser/results/phase3/cleanup-verification-soak.json --label WEB-SOAK-30M

# 纯函数测试 / 全量 Node 回归 / 隐私扫描
node --test --test-reporter=spec tests/soak-helpers.test.mjs
node scripts/automation/run-node-tests.mjs --out tests/browser/results/phase3/node-tests.json
node scripts/automation/scan-privacy.mjs <phase3 json evidence...> --out tests/browser/results/phase3/privacy-scan.json
```

**clean run2 的日志落盘**：为避免运行期间修改仓库、保证结果里的开始快照为 `dirty=[]`，日志先写入仓库外临时文件（`$env:TEMP\WEB-SOAK-30M-clean-69cf255.log`），运行结束后才复制到 `tests/browser/results/phase3/logs/WEB-SOAK-30M-clean-69cf255.log`。`*.log` 被 `.gitignore` 忽略，运行日志（含 mini run1–10、长稳 run1/run2、stimulus probe；以及 relay 的 E2E-08/09/10 日志）需由 lead 用 `git add -f` 才会入库；纯 JSON 证据与正文校验不受影响。clean run2 结果写入时的 git 快照为 `head=69cf255`、`dirty=[]`（日志在结果写出之后才复制，运行期间无仓库写入）。

**端口约束**：预构建本地 SFU `--club` 固定监听 17839/TCP、17838/UDP，harness 前门默认 18080；harness `ports` 选项只改 preflight/代理目标，不会重配 SFU，故不可用于端口隔离。所有 harness 运行必须**独占默认端口**并与 relay/互通/原生运行串行；启动前 preflight 会拒绝被占用的端口（不杀既有进程）。本任务期间曾因与 relay 的窗口消息交叉发生一次 preflight 冲突（relay 的 08 run2 失败，无产品影响；随后 relay 重跑通过），见 §8。

*本报告由 phase3-soak 撰写；结果与代码/证据由 lead 复核提交。所有自动化结论仅覆盖本地回环 + 合成刺激 + 标注替身；真实设备听感与真实网络/生产环境仍未验证。*
