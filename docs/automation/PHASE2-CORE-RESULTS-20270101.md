# Phase 2 核心结果：五客户端本地 SFU Harness 与 WEB-E2E-01/07/11

日期：2027-01-01（北京时间）。分支 `test/web-audio-v18`，运行 HEAD `bff27392dbaa36fb01609d3971fcb019b268fa0a`（工作树包含本阶段未提交的新 harness/场景/结果/文档，`git.dirty` 已如实记录；发布门禁需 lead 提交后在干净 commit 复跑）。负责人：phase2-core（lead 复核/提交）。02–06 由 phase2-actions 实现并单独报告；本文件只覆盖 core 交付。

> **结论：Phase 2 全部 8 个场景在健康宿主上全部通过：01 61/61、02 77/77、03 57/57、04 54/54、05 79/79、06 56/56、07 78/78、11 45/45（合计 507/507，226 个真实按钮导出 artifact）；Node 81/81；全量隐私扫描 238 文件 0 发现。其中 01/07/11 由 phase2-core 实现并运行，02–06 由 phase2-actions 实现并运行（详见 §2.1）；自动化通过不代表真实设备听感/真实网络/生产房间通过（`realListening=false`、`productionTouched=false`）。**

## 1. 交付物

| 文件 | 说明 |
|---|---|
| `scripts/e2e/lib/five-client-harness.mjs` | 可复用 harness：隔离 `--club` SFU + 回环前门 + 5 隔离 Chrome；统一 schema v1 结果；`measureRound`；真实按钮导出/复制（CDP trusted click + Chrome 下载 + 解析 + 脱敏归档）；首次失败证据（清理前）；时间相关 SFU stderr 分类；宿主 RAM/CPU 门禁；GC/端口/进程/临时目录清理。 |
| `scripts/e2e/lib/fake-audio.mjs` | 确定性 180s PCM16 mono 48k WAV（谐波说话 + 低幅噪声近静音开麦）。 |
| `scripts/e2e/lib/diagnostics-contract.mjs` | 纯函数导出契约（schema 3 元数据/字段/文本/v17 字段兼容/隐私新规/实时 `diagnosticsFull()` + raw `getStats()` 交叉核对）。 |
| `scripts/e2e/lib/round-checks.mjs` | `checkBaselineRound`（WEB-GRAPH-001..005、WEB-PLAY-001、WEB-RTP-001..003、WEB-SIG-001..002）、`checkReleaseRound`（WEB-RES-002..004）、阈值及标定来源。 |
| `scripts/e2e/scenarios/WEB-E2E-01.mjs` | 基线：R01–R03 baseline（每轮 5 客户端测量+真实导出）+ 稳态检查 + 最终 leave/GC + R04 after-release（真实导出）。 |
| `scripts/e2e/scenarios/WEB-E2E-07.mjs` | QA-Q5 真实 leave→释放→真实 rejoin→重建（R01–R05）；新入站 SSRC 集合证明重建；25 次真实导出。 |
| `scripts/e2e/scenarios/WEB-E2E-11.mjs` | 5 客户端真实导出契约（R01）+ 真实复制/文本（5 客户端）+ 最终 leave/GC + R02 after-release 再导出；10 次真实导出、5 次真实复制。 |
| `scripts/e2e/five-client-scenarios.mjs` | CLI/runner：自动发现 `scenarios/WEB-E2E-*.mjs`；每场景独立 harness；宿主预热门禁；聚合 `summary.json`。 |
| `scripts/e2e/aggregate-phase2-results.mjs` | 独立聚合器：扫描目录内已完成统一结果（可 `--only`）生成隐私安全 `summary*.json`（供分块运行后汇总结论）。 |
| `scripts/e2e/chrome-audioworklet-gc-probe.mjs` | 最小非应用 Chrome 探针：证明 Chrome 159 对已关闭 AudioWorklet 输入 AudioContext 包装对象的堆保留（见 §5）。 |
| `tests/five-client-harness.test.mjs` | 7 个纯函数 Node 测试（WAV 确定性、别名/清洗、GC 判据、契约常量、阈值来源）；原 74 项保持通过，合计 81/81。 |
| `docs/automation/PHASE2-FIVE-CLIENT-HARNESS-20270101.md` | Harness API、场景扩展约定、阈值/失败分流/宿主门禁/已知 Chrome 行为说明。 |

Phase 1 证据/报告、旧 `scripts/e2e/five-client-sfu.mjs`、`site/*`、结果库/测试均未改写（仅 lead 自身提交 `fa8d44b/10c6280/bff2739` 修改的产品/结果库/测试已包含在 HEAD 中）。

## 2. 运行命令与结果（健康宿主：game 已退出，free RAM 6.1–7.0GB，CPU 34–43%）

```powershell
$node = "$env:USERPROFILE\.dsh\dsh-runtimes\dsh-primary-runtime\dependencies\node\bin\node.exe"
& $node scripts/e2e/five-client-scenarios.mjs --scenario WEB-E2E-07 --min-free-mem-mb 900 --max-cpu-pct 92
& $node scripts/e2e/five-client-scenarios.mjs --scenario WEB-E2E-11 --min-free-mem-mb 900 --max-cpu-pct 92
& $node scripts/e2e/five-client-scenarios.mjs --scenario WEB-E2E-01            # 19:03:19 运行（健康窗口）
& $node scripts/automation/run-node-tests.mjs --out tests/browser/results/phase2/node-tests.json
& $node scripts/e2e/aggregate-phase2-results.mjs --only WEB-E2E-01,WEB-E2E-07,WEB-E2E-11 --out tests/browser/results/phase2/summary-core.json
& $node scripts/automation/scan-privacy.mjs <results+artifacts+node-tests+probe> --out tests/browser/results/phase2/privacy-scan.json
```

| 运行 | 结果 | 关键数据 | 证据（SHA-256 见 §4） |
|---|---|---|---|
| WEB-E2E-01 | **PASS 61/61**，0 fail / 0 skip，4 轮（R01–R03 baseline + R04 after-release），20 次真实导出，94.9s | git `bff2739` dirty 7；host start 1389MB/9%/CPU 65（`highLoadObserved=true` 但全部音频断言通过）；SFU stderr 仅 2 行启动探测 TLS EOF（`startupProbe=2, leaveTeardown=0, unexpected=0`） | `tests/browser/results/phase2/WEB-E2E-01.json` |
| WEB-E2E-07 | **PASS 78/78**，0 fail / 0 skip，5 轮（R01 baseline → R02 action-leave → R03 action-rejoin → R04 after-rebuild → R05 after-release），25 次真实导出，110.3s | host start 6094MB/39.5%/CPU 42；R02 其余 4 人 routes 4/0/1/3、sources 4/1/3、elements 4/1、output 1/0，Q5 left 0 路由且 created/released=4/4；R03 其余 4 人 created/released=5/1/active 4、恰好 1 个新入站 SSRC 且 3 个 R02 流延续；Q5 R03 created/released=8/4/active 4、4/4 新 SSRC、输出 create/close=2/1；R04 计数/routeId/轨道别名/SSRC 集合不变；R05 全员归零 + GC + 25 次导出 | `tests/browser/results/phase2/WEB-E2E-07.json` |
| WEB-E2E-11 | **PASS 45/45**，0 fail / 0 skip，2 轮（R01 baseline + R02 after-release），10 次真实导出、5/5 真实复制（含剪贴板回读），53.8s | host start 6943MB/45%/CPU 43；5 客户端 #audioDiagExport 真实受信任点击→下载→解析；schema 3/kind/version/cache、必需字段+文本段、v17 字段超集 + `readDiagnosticsCompat`（schema3 missing=0；真实 v17 文件 compatMode=true）、与 live `diagnosticsFull()`/raw `getStats()` 交叉核对、按钮恢复+隐私 toast、隐私（别名/track-N/ICE ufrag/设备/候选/无 QA 名称/IP/路径/敏感键）、`productionTouched=false`/`realListening=false`；5 客户端 #audioDiagCopy 文本含同一构建链核心数据（route 数量=4、4 条入站流、packetsLost=0、Δ窗口、transitions/route 计数/脱敏范围行）；R02 release 后再次导出 0 路由/closed 状态仍合规 | `tests/browser/results/phase2/WEB-E2E-11.json` |
| Node 回归 | **81/81 PASS**（原 74 + 新 7），0 fail / 0 skip，`gate.eligible=true`（最终树复跑于 22:17，含 parseLogMs 修复后） | git `bff2739` dirty 9；25,375 字节，SHA-256 `b5f0211505821b4ea64e31f59ea39eb5da9fb9744dc3663142796ef671fd93cf` | `tests/browser/results/phase2/node-tests.json` |
| 聚合（core） | **3/3 pass，184/184** | `WEB-E2E-01=pass, WEB-E2E-07=pass, WEB-E2E-11=pass` | `tests/browser/results/phase2/summary-core.json` |
| 隐私扫描 | **PASS 238 文件，0 findings**（全量 8 场景结果 + summary + summary-core + node-tests + Chrome 探针 + 226 个脱敏诊断 artifact；core 阶段 61 文件子集亦通过） | 规则同 `result.mjs privacyFindings` + 本机账户名 | `tests/browser/results/phase2/privacy-scan.json` |

说明：`summary.json` 是最近一次 runner 调用的聚合（当前为 11 单场景）；`summary-core.json` 是 01/07/11 的跨调用聚合。02–06 由 actions 运行后可用 `aggregate-phase2-results.mjs`（不带 `--only`）生成全量聚合（或由 lead 最终生成）。

### 2.1 全量聚合（8 场景；02–06 由 phase2-actions 实现/运行，本文件仅汇总其最终通过结果）

`node scripts/e2e/aggregate-phase2-results.mjs --out tests/browser/results/phase2/summary.json` 于 22:15 后汇总全部 8 个已落盘统一结果：**8/8 pass，507/507 assertions，0 fail / 0 skip，226 个 diagnostics artifact**；`summary.json` 字节 12,781，SHA-256 `1560ca0944935776bd173d3a4f9844c5dab67177abc3e1991a6d3c951b0fdd54`。

| 场景 | 状态/断言 | 轮次 | 真实导出 | 耗时 | 结果 SHA-256（前 16 位） | 负责 |
|---|---|---:|---:|---:|---|---|
| WEB-E2E-01 | pass 61/61 | 4 | 20 | 94.9s | `1db35a6e5680708b` | core |
| WEB-E2E-02 | pass 77/77 | 9 | 44 | 219.8s | `4b9efc137103c2f2` | actions |
| WEB-E2E-03 | pass 57/57 | 6 | 32 | 173.2s | `e640756208ea0eab` | actions |
| WEB-E2E-04 | pass 54/54 | 6 | 30 | 140.3s | `2068af674e408533` | actions |
| WEB-E2E-05 | pass 79/79 | 7 | 35 | 159.8s | `8d6293ecdbd96b24` | actions |
| WEB-E2E-06 | pass 56/56 | 6 | 30 | 168.2s | `74bbaee7cc50daa8` | actions |
| WEB-E2E-07 | pass 78/78 | 5 | 25 | 110.3s | `e0fdb5f4d4abe173` | core |
| WEB-E2E-11 | pass 45/45 | 2 | 10 | 53.8s | `35d7a99df3b666e7` | core |

全量隐私扫描（Node 最终复跑后重扫）：`tests/browser/results/phase2/*.json`（除扫描输出本身）+ `diagnostics/*.json` 共 **238 文件**，`ok=true`、0 findings；`privacy-scan.json` 43,655 字节，SHA-256 `f05e37de8a5b7ecb7eb899be69177ec8d889af95f0e856213e87f2fc5e4a608b`。`diagnostics/` 仅保留 8 个最终通过场景 artifact 清单引用的 226 个文件（开发期未引用的 24 个 failure-* 与 `_debug` 已清理）。`logs/WEB-E2E-04-run1-interrupted.log` 是 lead 叫停时中断运行的日志（已检查无 IPv4/Windows 路径/用户名，非机器证据；是否提交由 lead 决定）。

## 3. 关键断言覆盖（01/07/11）

- **每轮每客户端**（`checkBaselineRound`）：`WEB-GRAPH-001` 每远端轨 1 个活跃路由 Source、无 meter/重复、Analyser 同上下文复用；`WEB-GRAPH-002` 房间 Source 计数（路由 4 + 本机采集 1）、无 MediaElementSource/远端 MediaStreamDestination/自家轨二次 Source；`WEB-GRAPH-003` 无共享活轨/节点+`dormantSendTransceivers`（mic=false, screen/sound=true）；`WEB-GRAPH-004` route/DOM 锚点/created-released=active/诊断 routeCounters 对账；`WEB-GRAPH-005` 全员 200%（targetGain=2、GainNode≈2、锚点 muted+playing）；`WEB-PLAY-001` 输入/输出 running、元素全 playing、transitions pause/resume/currentlyPaused=0、无 playFailure/sinkError；`WEB-RTP-001` 4 入站流字段/别名/`packetsLost=0`/窗口增量增长；`WEB-RTP-002` 跨轮累计单调、延续流窗口增量非空（新流首样本 null 允许、下一轮必须非空）；`WEB-RTP-003` jitter/JB sanity、隐藏指标如实记录（不硬编码 0：最终 01 的 5 客户端累计 concealedSamples 9,914–14,837、07 为 0–1,624、11 为 0–652，全部 packetsLost=0、silentConcealedSamples=0、master 输出 20/20 窗口正常；Phase 3 标定前不设隐藏阈值）、出站 mic 32kbps/空 sender 0 包；`WEB-SIG-001` master ≥20×150ms、silentWindows=0、meanRms>0.02、peak<1.0（最终运行 mean≈0.28、peak≈0.55–0.57）；`WEB-SIG-002` 说话者路由 RMS>0.02 / 静音路由<0.02 / speaking 计数匹配 / 别名 routeSignals / 每路 gain≈2。每轮真实按钮导出由 `WEB-DIAG-010` 通用门禁覆盖（契约/交叉核对/隐私/按钮恢复）。
- **07 专属**：`WEB-LIFE-002`（剩余客户端释放 Q5 路由）、`WEB-LIFE-003`（Q5 自身 4/4 释放+上下文关闭）、`WEB-LIFE-004/005`（重建：计数+新 SSRC 集合）、`WEB-LIFE-006`（churn 期间 9 次客户端评估 master/路由信号全部达标）、`WEB-LIFE-007`（R04 稳态无增长/别名与 SSRC 不变）、`WEB-LIFE-008`（最终历史保留 member-left 与 leave、计数归零）、`WEB-RUN-002`。
- **11 专属**：`WEB-DIAG-001`（真实点击/文件名/字节/SHA/artifact）、`002`（元数据/范围/sampling/unverified）、`003`（必需字段/文本段/UI 文本=下载文本/实时状态）、`004`（v17 字段超集+compat 读取+v17 文件仍可读且列出缺失字段）、`005`（route/RTP/raw getStats 交叉核对）、`006`（按钮恢复/stamp/toast/弹窗）、`007`（原始下载 bundle 隐私：无 IPv4/IPv6/路径/敏感键/原始名；track-ID 全 `track-N`、ICE ufrag 全 `<redacted-ice-ufrag>`；Node 归档二次清洗 0 处）、`008`（复制/文本核心数据）、`009`（剪贴板回读可选，本次 5/5 通过）、`012`（release 后再导出）。
- **自动断言（所有场景）**：`WEB-ERR-001`（全部动作/导出/诊断读取之后无未预期页面异常/console error/audit error）、`WEB-ERR-002`（无代理错误）、`WEB-ERR-003`（SFU 未提前退出；stderr 仅允许启动窗口 TLS EOF 与 `#leave` 窗口内 Pion closed-pipe，中途 ICE 错误仍失败；只存计数）、`SAFE-001`（页面/WS 仅回环前门，无外部/生产域名、无 `/stats`、无 `/pc/*`）、`SAFE-002`（启动前端口空闲/隔离 Chrome/`--club`+回环+临时 state）、`SAFE-003`（清理后端口/自有进程/profile/调试端口/temp 全部释放）、`WEB-RES-001`（最终 GC 释放审计）。
- **释放判据**：最终全员 leave 后：0 个非 closed 应用 AudioContext；0 个 `MediaStreamAudioSourceNode`/`GainNode`/`WaveShaper`/`DynamicsCompressor`/`AudioDestination` 堆包装；0 DOM 锚点/路由/routeSignals；输出上下文 closed；`appSourcesAlive/appGainsAlive=0`；Chrome 159 保留的 closed AudioWorklet 输入上下文包装 + worklet/输入 destination/analyser ≤ 已创建输入上下文数（01 每人 1；07 Q5 为 2、其余 1），全部为 closed。`cleanup.gcAudit.aliveAppContexts` 只计非 closed，保留项单列 `retainedClosedWorkletContexts/retainedInputDestinations`。

## 4. 证据清单与哈希

| 文件 | 字节 | SHA-256 |
|---|---:|---|
| `tests/browser/results/phase2/WEB-E2E-01.json` | 950,986 | `1db35a6e5680708b485987c83d361a8bc48a4bb28026e0159e56579f66538d8c` |
| `tests/browser/results/phase2/WEB-E2E-07.json` | 1,170,524 | `e0fdb5f4d4abe173b503c09012e60d3cc9181fe4664e67e646e867095f5c8e69` |
| `tests/browser/results/phase2/WEB-E2E-11.json` | 504,567 | `35d7a99df3b666e7c97628a3dc1dfef7c619f0927fca65a68c9d7bfe779dd029` |
| `tests/browser/results/phase2/summary-core.json` | — | `e26721d33033cc840feb23898786d370b16025ed6135eeb5af8cd54e2e65c210`（首版；若重跑聚合器则更新） |
| `tests/browser/results/phase2/summary.json` | 12,781 | `1560ca0944935776bd173d3a4f9844c5dab67177abc3e1991a6d3c951b0fdd54`（全量 8 场景聚合，507/507） |
| `tests/browser/results/phase2/node-tests.json` | 25,375 | `b5f0211505821b4ea64e31f59ea39eb5da9fb9744dc3663142796ef671fd93cf`（81/81，最终树） |
| `tests/browser/results/phase2/privacy-scan.json` | 43,655 | `f05e37de8a5b7ecb7eb899be69177ec8d889af95f0e856213e87f2fc5e4a608b`（238 文件 0 发现） |
| `tests/browser/results/phase2/chrome-audioworklet-gc-probe.json` | 3,786 | `528ae6a8cbe831a916f010e72c8b34fb796b4838473a56663dba7f3a6ffa875b` |
| `tests/browser/results/phase2/diagnostics/WEB-E2E-01-R0{1..4}-QA-*.json` | 20 个 | 脱敏 schema 3 bundle（R01–R03 80KB±，R04 约 32KB） |
| `tests/browser/results/phase2/diagnostics/WEB-E2E-07-R0{1..5}-QA-*.json` | 25 个 | 脱敏 schema 3 bundle（R02/R05 含 left 客户端 0 路由导出） |
| `tests/browser/results/phase2/diagnostics/WEB-E2E-11-R0{1..2}-QA-*.json` | 10 个 | 脱敏 schema 3 bundle（R02 0 路由/closed） |

所有结果 JSON 的 `runId`、`git.head`（`bff27392dbaa…`）、`git.dirty` 与 `environment.host`（start/end/ highLoadObserved/gate）已内嵌；失败运行均已由后续通过运行覆盖/删除（最终三场景 `failureEvidence=null`、`triage=null`）。

## 5. 已知 Chrome 行为（非产品泄漏，已用最小页面探针证明）

`scripts/e2e/chrome-audioworklet-gc-probe.mjs` 在**无应用代码、无 audit-preload、无 SFU**的最小回环页面：`OscillatorNode→destination` 与 `→MediaStreamDestination` 上下文 close+GC 后 `AudioContext=0`；承载 `AudioWorkletNode` 的上下文 close+GC 后仍保留 `AudioContext=1、AudioWorkletNode=1、MediaStreamDestination=1、Analyser=1`。因此释放门禁按 §3 判据：输出/路由链、非 closed 上下文、DOM/路由全部 0；仅允许 ≤ 输入上下文数的 closed AudioWorklet 包装保留。该项写入 `criteria.knownBrowserRetention`、`unverified: chrome-audioworklet-gc-retention` 与 `cleanup.gcAudit`；未修改产品输入处理/AudioWorklet/Chrome。

## 6. 失败与分流（本阶段开发过程，最终运行 0 失败）

| 现象 | 归类 | 处理 |
|---|---|---|
| 首轮 01：`WEB-DIAG-010` requiredFields `windowDelta.jitterBufferDelayAvgMs` 缺失 | TEST-CONTRACT（首样本窗口 emitted delta=0 时允许 null，结果格式 §7.4） | 契约/RTP 检查允许该窗口均值为 null；非产品/导出缺陷 |
| 01：`WEB-ERR-003` SFU stderr `TLS handshake error ... EOF`、`ice ERROR ... closed pipe` | FIXTURE/已知噪声 | TLS EOF 仅允许 SFU 启动探测窗口；closed-pipe 仅允许记录的 `#leave` 窗口（时间相关窄分类，中途 ICE 错误仍失败）；仅存计数 |
| 01：`WEB-RES-001` heap `appAudioContexts=1` | 已知 Chrome 159 AudioWorklet 保留 | 最小非应用页面探针证明；释放判据改为 0 非 closed + 0 路由/输出链/DOM/路由残留 + 保留 closed worklet ≤ 输入上下文数 |
| 01：`WEB-RES-004` 最后离开客户端无 `endReason=leave` | TEST-EXPECTATION | 顺序 `leaveAll` 时最后离开者只剩 `member-left`；接受 `{leave,member-left,removed,track-ended}` 且至少一个客户端有 `leave` |
| 07 R02：`WEB-LIFE-002` 剩余客户端 `recentRoutes` 匹配不到 Q5 / `routeSignals` 取错字段 | TEST-FIXTURE（harness/场景字段） | `graph.recentRoutes` 改用页面原始历史（fixture 名 QA-*，别名版仍在 diagnostics）并修正 `countersOf` 取 `signal.routeSignals` |
| 07 R03：`WEB-GRAPH-001` 旧/新 Source 记录同 track id；`WEB-LIFE-004` 按别名映射 SSRC | TEST-FIXTURE（harness/场景） | 每轨 Source 只统计活跃记录（1 live；历史单列），重建用 SSRC 集合（R02→R03 3 延续+1 新；Q5 4 新；R04 不变） |
| 07/11 多次 SIG/RTP 失败（19:41–19:01 期间） | **INFRA/HOST-LOAD** | 共享机 `DeltaForceClient-Win64-Shipping`（3.4–4.7GB）+ 内存压缩导致 free RAM 105–560MB/CPU 76–90%：Chrome fake-WAV 输入静音、halo 超时、concealment/jitter 暴涨；未放宽音频断言，未杀用户游戏；健康宿主（free 6.1–7.0GB/CPU ≤43%）重跑全部通过。宿主快照写入 `environment.host`，gate 在启动前拦截低内存（默认 free<900MB 或 CPU>85%；`--min-free-mem-mb/--max-cpu-pct/--no-host-gate` 可调；门禁不启动进程、不覆盖旧结果） |
| 隐私 fallback：`environment.sfuStderrObservations.expectedMatched` 曾保存原始 stderr 行含 loopback IPv4 | TEST-FIXTURE | 仅存 `expectedPatternCounts`（模式+计数）；原始 stderr 不进入结果/artifact；修复后 01/07/11 均通过 `writeResult` 与本机隐私扫描 |
| 11 离线核验时 R01 归档显示 created=10/replaced=2/released=6 | 污染证据（非当前运行） | 该归档来自 18:41 宿主饥饿期间 01 发生连接恢复的失败运行（已被 19:03 通过运行覆盖）；健康宿主 R01 created=4/released=0/active=4 |

**未发现需要修改产品音频/SFU/网络/诊断逻辑的缺陷**（以上均为测试期望/harness/宿主问题或已批准口径）。未修改 `site/*`、`scripts/automation/lib/result.mjs`、SFU、Nginx、码率/UDP/AEC/AGC/降噪、Phase 1 证据/报告、旧 `five-client-sfu.mjs` 行为。

**02–06 备注（phase2-actions 提供）**：听众 master RMS（监听 2 位说话者经非线性 limiter 混音）存在约 ±20% 的 run-to-run 波动；02 动作轮用 R01 基线的 0.72–1.38× 作为接受区间，03 合成轮上界 1.25×（T1/T2 ±15%；R01 基线阈值不变），04/05/06 本次以 ±15% 听众区间通过，未来 R01 基线偏低时可能偏紧（属测试期望标定问题，非产品失败；若复跑触及，按 TRIAGE-EXPECTATION 记录基线数据后复核，不放宽结构/安全断言）。

## 7. 未验证范围（与结果内 `unverified[]` 一致）

- 真实耳机/扬声器/蓝牙/声学回声/AGC/降噪听感、真实 USB/HDMI 热插拔：**自动化通过，真实设备听感待验证**。
- 真实自动播放策略（headless `--autoplay-policy=no-user-gesture-required`；04 的 NotAllowedError 为注入）；真实网络/生产固定 club 房间（`productionTouched=false`）。
- 基线 jitter/jitterBufferDelay/concealedSamples 包络阈值：仅记录+宽 sanity cap；Phase 3 用 ≥3 次基线标定后再收紧（不把 Phase 1 历史 concealed 值写死为 0）。
- Chrome 159 关闭 AudioWorklet 输入上下文包装对象堆保留（§5）；真实桌面剪贴板跨应用粘贴（仅 headless clipboard 回读）。
- 02–06（动作/恢复/故障/共享）由 phase2-actions 实现/运行；原生/互通/UDP relay/30 分钟长稳不在本阶段 core 范围。

## 8. 复跑与交接

```powershell
# 健康宿主（建议 free RAM ≥1.5GB、CPU <70%；默认门禁 free≥900MB/CPU≤85%）
node scripts/e2e/five-client-scenarios.mjs --scenario WEB-E2E-01
node scripts/e2e/five-client-scenarios.mjs --scenario WEB-E2E-07
node scripts/e2e/five-client-scenarios.mjs --scenario WEB-E2E-11
node scripts/e2e/five-client-scenarios.mjs --all        # 自动发现 01–07,11（含 actions 场景）
# 跨调用聚合（可 --only）与隐私扫描
node scripts/e2e/aggregate-phase2-results.mjs --out tests/browser/results/phase2/summary.json
node scripts/automation/scan-privacy.mjs tests/browser/results/phase2/*.json tests/browser/results/phase2/diagnostics/*.json --out tests/browser/results/phase2/privacy-scan.json
```

交接：**全部 8 个场景结果已落盘并通过全量聚合（8/8、507/507）与全量隐私扫描（238 文件、0 findings）；全量 `summary.json` 已由 `aggregate-phase2-results.mjs` 生成，226 个 diagnostics artifact 与 8 个结果一一对应（无未引用失败证据）。** lead 提交本阶段文件后，发布门禁应在干净 commit 上以 `--tier release` 复跑 01–07、11；当前结果绑定 `bff2739` + 未提交工作树（dirty 已记录），不可直接作为干净发布门禁证据。`logs/WEB-E2E-04-run1-interrupted.log` 为叫停事故时的中断运行日志（已查无 IP/路径/用户名；非机器证据，提交与否由 lead 决定）。跨调用复跑/聚合与隐私扫描命令见 §2、§8。
