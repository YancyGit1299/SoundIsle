# Phase 2 五客户端本地 SFU Harness API 与场景扩展说明

日期：2027-01-01。分支 `test/web-audio-v18`（lead 负责复核/提交）。范围：Phase 2 的网页五客户端本地 SFU 场景基础设施与 `WEB-E2E-01/07/11`。不涉及 Phase 3 长稳/UDP relay、Phase 4 原生/互通。

## 1. 文件与职责

| 文件 | 职责 |
|---|---|
| `scripts/e2e/lib/five-client-harness.mjs` | 可复用 harness：隔离本地 SFU（`--club`）+ 回环 HTTP/WS 前门 + 5 个隔离 headless Chrome、统一结果 schema v1、轮次测量、真实按钮导出/下载/解析、首次失败证据（清理前落盘）、清理与端口/进程检查、安全断言。 |
| `scripts/e2e/lib/fake-audio.mjs` | 确定性 WAV（16-bit PCM mono 48 kHz；谐波说话 + 低幅噪声近静音开麦）。 |
| `scripts/e2e/lib/diagnostics-contract.mjs` | 纯函数导出契约：schema 3 元数据/必需字段/文本段/v17 字段兼容/隐私（含 track-N/ICE ufrag 新规则）/实时 `diagnosticsFull()` 与 raw `getStats()` 交叉核对。 |
| `scripts/e2e/lib/round-checks.mjs` | 可复用断言：`checkBaselineRound`（稳定/基线轮）、`checkReleaseRound`（最终全员 leave 轮）、`DEFAULT_THRESHOLDS`、`THRESHOLD_PROVENANCE`。 |
| `scripts/e2e/scenarios/WEB-E2E-*.mjs` | 场景模块（默认导出 `{ id, title, tier?, faultInjection?, criteria?, unverified?, run(env) }`）。`01/07/11` 由 phase2-core 维护；`02..06` 由 phase2-actions 新增。 |
| `scripts/e2e/five-client-scenarios.mjs` | CLI/runner：自动发现 `scripts/e2e/scenarios/WEB-E2E-*.mjs`，顺序执行，每场景独立 harness，最后写 `tests/browser/results/phase2/summary.json`。 |
| `scripts/e2e/chrome-audioworklet-gc-probe.mjs` | 最小非应用页面探针，记录 Chrome 159 对已关闭 AudioWorklet 上下文包装对象的堆保留行为（见 §5）。 |
| `scripts/e2e/aggregate-phase2-results.mjs` | 独立聚合器（可 `--only`）：扫描目录内已完成统一结果，生成隐私安全 `summary*.json`；分块运行后由 lead/集成者生成全量聚合。 |
| `tests/five-client-harness.test.mjs` | 7 个纯函数 Node 测试（WAV/别名清洗/GC 判据/契约常量/阈值来源）；与既有 74 项合计 81/81。 |

**扩展约定**：新增 `WEB-E2E-02..06` 只需在 `scripts/e2e/scenarios/` 放 `WEB-E2E-0N.mjs` 默认导出，无需改 harness/runner/registry（自动发现、按 `id` 排序）；辅助页面函数放 `scripts/e2e/scenarios/lib/`（actions 已有）。不要编辑 `five-client-harness.mjs`/`round-checks.mjs`/`diagnostics-contract.mjs`/runner（由 phase2-core 维护；需要扩展先协调）。不得编辑 `site/*`、`scripts/automation/lib/result.mjs`、Phase 1 证据/报告、`scripts/e2e/five-client-sfu.mjs`。

## 2. CLI 与复跑命令

```powershell
# 列出场景（含自动发现的其他 agent 场景）
node scripts/e2e/five-client-scenarios.mjs --list
# 运行指定场景（可重复/逗号分隔）
node scripts/e2e/five-client-scenarios.mjs --scenario WEB-E2E-01
node scripts/e2e/five-client-scenarios.mjs --scenario WEB-E2E-07
node scripts/e2e/five-client-scenarios.mjs --scenario WEB-E2E-11
# 运行全部可用场景（02..06 落地后自动包含；顺序按 id）
node scripts/e2e/five-client-scenarios.mjs --all
# 可选参数：--server <local-sfu.exe>（默认 %TEMP%\SoundIsle-v18-e2e-server.exe）
#           --web-dir <dir>（默认 site） --out-dir <dir>（默认 tests/browser/results/phase2）
#           --tier commit|release|diagnostic（默认场景 tier；干净提交发布门禁用 --tier release）
#           --chrome <chrome.exe> --keep-temp --summary-out <file>
#           --min-free-mem-mb 900  --max-cpu-pct 85  --no-host-gate
```

退出码：`0` 全部 selected 场景 pass；`1` 有产品/行为断言失败（`fail`）；`2` infra/runner/场景加载错误（`error`）。每个场景结束后无论通过/失败都调用 `env.finish()`，写统一结果 `<outDir>/<scenarioId>.json` 并清理。结果/摘要已通过 `writeResult`/`privacyFindings`；**不要**把本机绝对路径、`127.0.0.1`、用户名写进结果或 artifacts（harness 用 `loopback`/相对 artifact 路径）。

**宿主资源门禁（共享开发机）**：`start()` 在生成 WAV/临时目录/启动 Chrome/SFU **之前**记录 `environment.host.start`（free RAM MB/%、CPU load %）；若 free RAM < `--min-free-mem-mb`（默认 900）或 CPU > `--max-cpu-pct`（默认 85），抛 `HostStarvedError`，runner 只在 `summary.json` 记一条 `status=error` 的 `INFRA/HOST-LOAD` 条目（`hostStarved` 数值 + `SAFE-HOST-001` 标签），**不启动任何进程、不清理、不覆盖已有场景结果文件**，退出码 2；`--no-host-gate` 可显式关闭（结果内仍记录 `environment.host.highLoadObserved` 与 `triage.openQuestions` 的 HOST-LOAD 提示）。实测共享机上外部游戏进程占用 ~3.4GB + 内存压缩，free RAM 105–330MB / CPU 76–90% 时，headless Chrome 的 fake-WAV 输入会静音、jitter/concealment 暴涨——这是宿主资源饥饿而非产品缺陷；**不因宿主负载放宽音频/结构断言**，等宿主空闲重跑并保留首次证据。

## 3. Harness API（`createE2EHarness` / runner 注入的 `env`）

客户端引用（所有方法通用）：数字索引 `0..4`、id `'T1'/'Q3'`、名称 `'QA-T1'`、或 `env.clients[i]`。

| API | 说明 |
|---|---|
| `env.specs`, `env.clients`, `env.clientIds`, `env.talkerNames`, `env.client(ref)` | 客户端 fixture / handle（`{id,name,role,spec,page,chrome,downloadDir}`）。 |
| `env.eval(ref, fn, ...args)` | 在页面执行自包含函数（参数 JSON 序列化；不可闭包 Node 变量）。 |
| `env.waitFor(ref, fn, {label, timeoutMs, args})` | 轮询页面条件，超时抛错；`env.waitForAll(fn, {clients, label, timeoutMs, args})`；`env.waitUntil(nodeFn, {...})`。 |
| `env.click(ref, selector, {timeoutMs, delayAfterMs})` | **受信任 CDP 鼠标点击**（`Input.dispatchMouseEvent` mouseMoved/Pressed/Released，元素中心；等可见+可用；失败抛错）。用于 `#unlock`、`#leave`、`#join`、`#audioDiagExport`、`#audioDiagCopy` 等。 |
| `env.page(ref)` / `env.cdp(ref)` | 原始 `CDPSession` / browser CDP（需要自定义 Raw CDP 时用）；`env.sleep(ms)`/`env.delay(ms)`。 |
| `await env.check({id, category, name, ok, expected, actual, severity?, required?, roundId?, evidence?, detail?})` | 记录断言（`recordAssertion`）；不自动附加 roundId（默认 evidence=`rounds/<roundId>`）。**失败时立即**捕获首次失败证据（清理前），设置 `failed`；返回断言对象。用 `await env.throwIfFailed()` 中止后续动作。 |
| `env.recordSkipCheck({...})` | 记录 optional skip（`required:false`，进入 `unverified[]`，永不算 pass）。 |
| `env.measureRound({roundId, phase, present?, left?, export?, exportClients?, sample?, expectedRoutes?, extra?})` | 轮次测量（见 §3.1）；返回 round 对象（已 `recordRound`），并在有导出时自动记录 `WEB-DIAG-010` 通用导出门禁、写 artifacts。失败时记录 `WEB-MEAS-001`/`WEB-DIAG-010` 并抛 `AbortScenario`。 |
| `env.exportClientDiagnostics(ref, {roundId='manual', expectRoutes?, timeoutMs?})` | 真实 `#settings`→`#audioDiagExport` 受信任点击→等待 UI 完成→Chrome 下载→解析→脱敏 artifact→契约校验。返回 `{ok,error,file,artifactSha256,downloadName,downloadBytes,downloadSha256,contract,ui,direct,rawGetStats,rawBundle,archivedBundle,sampling,click}`；不因契约失败抛错（由断言决定）。 |
| `env.copyClientDiagnostics(ref, {expectRoutes})` | 真实 `#audioDiagCopy` 点击→文本区/选区/可选剪贴板读取→恢复/关闭弹窗；返回 `{ok,copied,fallbackToast,toast,text,textLength,selectionLength,clipboardText,clipboardError,buttonRestored,modalClosed,textRouteCount,textInboundStreams,textHasCoreSections,textMatchesExpectedRoutes}`。 |
| `env.leaveClient(ref,{timeoutMs})` / `env.rejoinClient(ref,{timeoutMs})` | 受信任 `#leave`/`#join`；leave 等 0 路由/锚点+上下文关闭；rejoin 等 room/self+路由重建+输出 running。返回动作/状态摘要。 |
| `env.leaveAll({timeoutMs})` | 对仍在房间的客户端逐个真实 leave；返回 `{clients, allLeft, leftCount}`。 |
| `env.setRemoteVolumeAll(percent, {clients})` | 当前远端路由设为指定成员音量（route level + `setAudioGain`；基线 setup 方式；真实滑杆由 02 覆盖）。用于 rejoin 后恢复 200%（新 peer 默认 100%）。 |
| `env.gcAudit({label})` | 逐客户端并行多轮 `HeapProfiler.collectGarbage` + `Runtime.queryObjects(prototype)` + `__qa` WeakRef 审计；结果存 `cleanup.gcAudit`（含 Chrome AudioWorklet 保留说明）。 |
| `env.getExport(roundId, ref)` | 取某轮某客户端导出结果（含 `contract`/`rawBundle`）。 |
| `env.setExpectedErrors({pageExceptionPatterns, consoleErrorPatterns, auditErrorPatterns, proxyErrorPatterns, sfuStderrPatterns, note})` | 故障注入场景允许的预期错误 regex 列表；默认严格（仅允许 SFU 自检 TCP 探测产生的 TLS EOF 行）。 |
| `env.finish({status?, triage?})` | runner 在 finally 调用（场景不要调用）：最终异常/网络/SFU 观测→(失败时先抓证据)→清理→自动断言→`enrichRoundDeltas`→`finalizeResult`→`writeResult`。 |

### 3.1 `measureRound` 参数与返回

- `roundId`（必填，如 `R01`）、`phase`（必填，如 `baseline`/`action-leave`/`after-release`）。
- `present` / `left`：客户端引用数组；`present` 默认全部 5，`left` 默认补集；同一客户端不能既 present 又 left。`left` 客户端的条目仍保留身份并断言 0 路由/锚点/上下文。
- `export`：`true`（默认，全部 5 客户端）/`false`/`'present'`/客户端引用数组；`exportClients` 等价指定列表。每客户端一个真实按钮导出，并行执行；artifact 路径 `<outDir>/diagnostics/<scenarioId>-<roundId>-<clientName>.json`（`addArtifact` 相对路径 `diagnostics/...`）。
- `sample`：`{master:true, masterWindows:20, masterWindowMs:150, masterFillMs:350, quietThreshold:0.01, routeMeasureMs:800}` 可覆盖；`master:false` 跳过 master 采样（如全员已离开的释放轮）。
- `expectedRoutes`：数字 / `{[clientId]: n}` / `(clientId)=>n`；默认 present 的 `present.length-1`，left 为 0。共享声音场景（06）若共享期间有 sound 路由，请按实际路由数传 `expectedRoutes`。
- `extra`：场景备注，写入 `round.extra.notes`（保留键 `present/left/exportClients/sample` 不覆盖）。
- 返回 round：`{roundId, phase, startedAt, finishedAt, impairment:{profile:'none'}, clients[], extra}`；每个 client 条目含：
  - `graph`：`activeRoutes`, `routeIds`（`route-<hash>` 安全别名）, `remoteTracks[]`（`peerId`=`成员-<hash>`、`trackId`=`track-<hash>`、`sources/routeSources/meterSources/liveSources` **只统计当前活跃 Source**；`routeAnalyserReused/sourceKind/targetGain/gainNodeValue/anchorPaused/anchorMuted/reason`）, `routeSources/inputCaptureSources/speechMeterSources/otherSources`, `appSourcesCreated/Alive/Disconnected`, `mediaElementSources`, `mediaDestinationsForRemote`, `activeGains`, `activeAnalysers`, `activeAudioElements`, `domAnchors`, `selfTrackSources`, `screenNodes`, `sharedSoundNodes`, `liveTracks`, `dormantSendTransceivers`, `counters`（route/source/element/output + audit 计数）, `recentRoutes`（`peerName` 为合成 fixture 名 `QA-*`、`kind/endReason/reason`；来自页面 `audioDiagnostics().recentRoutes` 原始历史，便于归属 leave/member-left；脱敏别名版本在 `diagnostics.live`/bundle 中）, `recentRouteCount`。
  - `rtp`：`sdp`, `error`, `capturedAt`, `inbound[]`（规范化含 `jitterMs`, `jitterBufferDelayCumulativeSeconds`+`jitterBufferDelay`, `jitterBufferDelayAvgMs`, `silentConcealedSamples`, `concealmentEvents`, 新 RTP 字段, `windowDelta`）, `outbound[]`（含 `senderKind/mid/ssrc/packetsSent/bytesSent/targetBitrate/windowDelta`）, `remoteInboundCount`, 候选/原始计数与 `candidateAddressRedactionOk`。
  - `playback`：`inputContextState`, `outputContextState`, `outputState`, `elementEvents`, `elementTransitions`（含 `windowDelta`/`activeRoutePauseCount`）, `routePauseCount`, `playFailures`, `sinkError`, `deviceChanges`, `unlockRequired`, `anchors{total,paused,playing,muted}`。
  - `signal`：master `windowMs/windows/silentWindows/meanRms/minRms/maxRms/peak/rmsList/tap`；`routeSignals`（诊断 bundle 别名值）；`routeMeasures[]`（`name` 为 fixture 名、`rms/peak/gainValue/contextState`、`trackId` 安全别名）；`masterError`。
  - `diagnostics`：导出摘要（`exported/schema/kind/version/cacheVersion/bytes/sha256/file/downloadName/...`）+ `live`（当轮 `diagnosticsFull()` 的别名化投影：`selfName/productionTouched/realListening/privacy/unverified/sampling/routeCounters/elementTransitions/liveTracks/dormantSendTransceivers/elements/routeSignals/routes`）。
  - `extra`：`status`（`active`/`left`）, `present`, `expectedRemotes`, `session`, `page`, `routeMeasures`, `master`, `recentRoutes`。
- `round.extra`：`{present, left, exportClients, sample, notes}`。

### 3.2 自动断言（runner/harness 记录，所有场景共享）

- `WEB-DIAG-010`：每轮导出门禁（真实点击/文件名/下载可解析/schema 3 元数据/必需字段+文本/v17 兼容/隐私/按钮恢复/实时交叉核对）；由 `measureRound` 在导出后记录。
- `WEB-ERR-001/002/003`：**所有动作/导出/诊断读取之后**的页面异常+console error+audit error、代理错误、SFU 是否持续运行/stderr；在 `finish()` 记录（失败先在清理前抓证据）。
- `SAFE-001`：页面/WS 请求仅回环前门、无外部/生产域名、无 `/stats` 或 `/pc/*`（分析 CDP 请求+WS URL+代理记录）。
- `SAFE-002`：启动前端口空闲、隔离 Chrome profile+随机调试端口、SFU `--club`+回环广告+临时 state、下载行为已配置。
- `SAFE-003`：清理后自有 Chrome/SFU/前门/调试端口/临时目录全部停止/删除、测试端口空闲（含 UDP 17838 绑定探测）。
- `WEB-RES-001`：最终 GC 释放审计（见 §5）。

`checkBaselineRound` 记录：`WEB-GRAPH-001..005`（每轨 1 Source/无 meter/analyser 复用；Source 计数；无共享；route/锚点/计数对账；200% 增益/锚点）；`WEB-PLAY-001`（上下文/播放/transitions/sink）；`WEB-RTP-001..003`（字段/`packetsLost=0`/窗口增量/跨轮单调/出站 mic）；`WEB-SIG-001..002`（master 20×150ms、路由信号/角色）。`checkReleaseRound` 记录 `WEB-RES-002..004`（计数归零/GC/全员 left 状态）。基线默认 200%、无共享、无暂停；动作轮若改变了这些状态，请只用 `checkBaselineRound` 检查稳定/恢复轮，动作轮用场景自定义断言。

## 4. 阈值、基线标定与诚实边界

- `DEFAULT_THRESHOLDS` 与 `THRESHOLD_PROVENANCE` 写入每个场景 `criteria.thresholds/thresholdProvenance`（阈值不只存在代码里）。
- 硬基线判据：结构/图/上下文/无残留/导出；每远端轨 1 Source、meter 0、paused 0、output/input running、20/20 窗口无静默、peak<1.0、meanRms>0.02、说话者路由 RMS>0.02、近静音路由<0.02、`packetsLost=0`、RTP 字段/类型/单调/窗口增长、出站 mic bitrate=32000。
- **不硬编码隐藏指标为 0**：`jitterMs`/`jitterBufferDelayAvgMs` 仅宽松 sanity cap（1000ms/5000ms，仅防坏统计；共享开发机 CPU 争用时曾观测 jitterBufferDelayAvgMs≈660ms、concealedSamples 355k、silentConcealedSamples 290k 而 packetsLost=0、master 仍可听）；`concealedSamples`/`silentConcealedSamples`/`concealmentEvents` 逐轮逐流记录，作为 Phase 3 标定输入（Phase 1 曾观测 packetsLost=0 但 concealedSamples=1830）。收紧阈值需 `TRIAGE-EXPECTATION` + 至少 3 次基线标定。
- 首轮窗口增量：`env.start()` 在加入/200% 后为每客户端 seed 一次 `diagnosticsFull()`；R01 的 `windowDelta` 必须非空。重进产生的新流首样本 `windowDelta=null` 允许（`WEB-RTP-002` 仅对延续流要求正增量）；下一轮必须非空。首样本 null 不当作失败。
- 候选页面在设置弹窗打开时可能异步刷新脱敏诊断（`renderAudioDiagnostics` 现为异步完整构建），导出 `previousCapturedAt` 可能晚于点击前 `direct` 采样；交叉核对只要求序号前进、`previousCapturedAt >= direct.capturedAt`、`windowDelta` 非空且增量非负（不再要求严格 `direct+1`）。
- 本轮全部为**合成音频 + 本地回环 SFU + 隔离 headless Chrome**：`scope.productionTouched=false`、`realListening=false`、`syntheticAudio=true`；真实设备听感、真实自动播放策略、真实网络/生产房间列入 `unverified[]`。自动化通过 ≠ 真实听感通过。

## 5. 已知 Chrome 行为与释放判据（重要，避免误判为应用泄漏）

`WEB-RES-001`/`WEB-RES-003` 的 GC 审计基于 `HeapProfiler.collectGarbage` + `Runtime.queryObjects(prototype)` + `__qa` WeakRef。

实测（`artifacts/chrome-audioworklet-gc-probe.json`，由 `scripts/e2e/chrome-audioworklet-gc-probe.mjs` 在**无应用代码、无 audit-preload、无 SFU**的最小页面生成）：

- 纯 `OscillatorNode → destination` 或 `→ MediaStreamDestination` 的 AudioContext，`close()`+丢引用后 GC：`AudioContext`/节点包装对象 = **0**。
- 曾承载 `AudioWorkletNode` 的 AudioContext，`close()`+丢引用后 GC：`AudioContext=1`、`AudioWorkletNode=1`、`MediaStreamDestinationNode=1`、`AnalyserNode=1`（每上下文一份，重复创建会累积）。这是 Chrome 159 的 JS 包装对象堆保留行为；应用侧 `inputContextState=null`、`audioDiagnostics().output.state='closed'`、无运行期引用。

因此释放门禁（`assessGcAudit`）要求：**0 个非 closed 应用 AudioContext；0 个存活 route `MediaStreamAudioSourceNode`/`GainNode`；0 个 `WaveShaperNode`/`DynamicsCompressorNode`/`AudioDestinationNode`（输出链已释放）；0 个 DOM 锚点/路由/routeSignals；`appSourcesAlive/appGainsAlive=0`；** 同时记录 `retainedClosedWorkletContexts`/`retainedWorkletNodes`/`retainedInputDestinations`（Chrome 保留的已关闭输入 MediaStreamDestination 包装对象）并断言均 `<= workletBackedInputContextsCreated`（每客户端创建过的输入上下文数）、所有保留上下文为 `closed`。`cleanup.gcAudit.aliveAppContexts` 只统计非 closed；保留的 closed worklet 包装对象单列 `retainedClosedWorkletContexts` / `retainedInputDestinations`。该保留行为写入 `criteria.knownBrowserRetention`、`unverified: chrome-audioworklet-gc-retention` 与清理审计，**不**被当作应用可达状态泄漏，也不隐藏。

## 6. 首次失败证据与清理

- 断言失败（`env.check` 返回 fail）立即写 `diagnostics/failure-<scenario>-<runStamp>-evidence.json` + 每客户端 `diagnostics/failure-...-<clientId>.json`（完整 schema 3 bundle 脱敏副本 + 当轮/实时快照 + 断言、导出、代理/SFU/页面异常、Chrome stderr 尾部）**先于清理**；`throwIfFailed()` 触发 `AbortScenario` 跳过后续动作，runner 仍调用 `finish()` 完成清理并写最终统一结果。
- 未捕获异常：runner 调 `env.finish({status:'error'})`；`finish` 在清理前捕获证据，自动断言记录失败；状态 `error`，退出码 2。
- 失败自动分流（`triage.buckets`，按断言 ID 前缀与分流文档 §3）：`SAFE-*/WEB-ERR-*/WEB-RUN-*/WEB-MEAS-*`→`TRIAGE-INFRA`；`WEB-GRAPH-*`→`TRIAGE-GRAPH`；`WEB-LIFE-*/WEB-RES-*`→`TRIAGE-LIFECYCLE`；`WEB-PLAY-*/WEB-SIG-*`→`TRIAGE-PLAYBACK`；`WEB-RTP-*`→`TRIAGE-RTP`；`WEB-DIAG-*`→`TRIAGE-DIAG`。自动初分类 `confidence=low`，负责人复核。
- 宿主负载：`environment.host = {start:{freeMemMB,totalMemMB,freeMemPct,cpuLoadPct,capturedAt}, end:{...}, highLoadObserved, gate:{enabled,minFreeMemMB,maxCpuLoadPct,passed}}`；`triage.openQuestions` 在 start freeMemPct<15% 或 CPU>70% 时提示按 `TRIAGE-INFRA/HOST-LOAD` 复核。共享机外部游戏/后台程序造成的音频静音、halo 超时、隐藏/抖动暴涨不计为产品失败，也不因此放宽断言。
- 清理：只关闭本 harness 启动的 Chrome（`launchChrome.close()`，随机调试端口 + 临时 profile）与自有 SFU PID（`taskkill /T /F`）、关闭回环前门、删除本次临时目录（state/WAV/downloads）；启动前检查 17839/TCP、18080/TCP、17838/UDP 空闲，否则拒绝运行（不杀既有进程）；清理后再次探测端口/调试端口/profile/temp，并记录 `cleanup`。SFU `--club` 既有实现监听通配地址（未改 SFU）；`VOICE_IP` 仅回环、前门仅回环、所有浏览器/WS 连接走回环。
- SFU stderr 采用**时间相关**窄分类（`WEB-ERR-003`，只存计数/模式标签，不保存原始行）：`http: TLS handshake error from …: EOF` 只在 SFU 启动/就绪探测时间窗内允许（harness 自己的 loopback TCP 就绪探测）；`ice ERROR: … Failed to write packet: io: read/write on closed pipe` 只在已记录的 `#leave` 窗口内允许（Pion/SFU 在离开客户端刚关闭 PeerConnection 时的清理日志；01 中观测于 18:38:23 最后一次 leave 期间，全部轮次已通过、SFU 仍运行）。任何其它 stderr（包括轮次中途 ICE/传输错误）都使 `WEB-ERR-003` 失败。分类计数见 `environment.sfuStderrObservations.classification`。

## 7. 场景实现摘要

- **WEB-E2E-01**（`scripts/e2e/scenarios/WEB-E2E-01.mjs`）：R01–R03 `baseline`（每轮 5 客户端测量 + 真实导出）+ `WEB-GRAPH-006` 基线稳态；最终 `leaveAll`→`gcAudit`→R04 `after-release`（全员 left，真实导出）+ `checkBaselineRound`+`checkReleaseRound`；覆盖 `WEB-DIAG-011`（15 次基线导出）与 `WEB-RUN-002`。
- **WEB-E2E-07**：R01 `baseline`；真实受信任 `#leave` QA-Q5；R02 `action-leave`（4 active + 1 left，`WEB-LIFE-002/003`）；真实 `#join` + 恢复 200%；R03 `action-rejoin`（`WEB-LIFE-004/005` 用新入站 RTP SSRC 证明 Q5 的流/路由重建；新 peer 默认 100%，故恢复 200%）；`WEB-LIFE-006` churn 语音持续；R04 `after-rebuild`（`WEB-LIFE-007` 稳态/无重复/routeId+轨道别名+SSRC 集合不变）；最终 `leaveAll`+GC；R05 `after-release`（`checkReleaseRound` + `WEB-LIFE-008` 历史/归零）；25 次真实导出。
- 07 的“重建”证据口径：SFU 输出 track id 固定为 `<peerId>-mic`，重进后不变，因此 **不能** 用 track id 变化证明重建；且同一 track id 的审计历史会同时有旧（已 disconnect）与新（live）两个 Source 记录。`remoteTracks[].sources` 只计活跃记录（必须=1），归属/重建用 **入站 RTP SSRC 集合**：R02 剩 3 个 R02→R03 全部延续 + 1 个新 SSRC（重进的 Q5）；Q5 自身 R03 的 4 个 SSRC 与 R01 交集为空；R04 的 SSRC 集合与 R03 相同。新流首样本 `windowDelta=null` 由 `WEB-RTP-002` 允许，下一轮必须非空。
- `WEB-RES-004` 释放历史：顺序 `leaveAll()` 时，最后离开的客户端（如 QA-Q5）的远端路由已被更早离开的成员以 `member-left` 释放，自身 #leave 时已无路由可释放，因此不强制每个客户端都有 `endReason=leave`；要求历史非空、原因均属 `{leave, member-left, removed, track-ended}`，且至少一个客户端记录了 `leave`（同时仍要求全员 `left`、0 路由/锚点、输出 closed、home UI 恢复）。
- **WEB-E2E-11**：R01 真实导出 5 客户端 + `WEB-DIAG-001..007`（文件名/元数据/字段文本/v17 兼容+compat 读取/实时 RTP+raw getStats 交叉核对/按钮恢复+toast/隐私）；真实 `#audioDiagCopy` 5 客户端 + `WEB-DIAG-008`（核心数据一致）+ 可选 `WEB-DIAG-009`（剪贴板回验，headless 不可读时 skip→unverified）；最终 leave+GC；R02 `after-release` 再导出 5 + `WEB-DIAG-012`；`WEB-RUN-002`。

## 8. 结果与证据位置

统一结果：`tests/browser/results/phase2/WEB-E2E-01.json`、`WEB-E2E-07.json`、`WEB-E2E-11.json`；聚合 `tests/browser/results/phase2/summary.json`；脱敏诊断 bundle：`tests/browser/results/phase2/diagnostics/WEB-E2E-*-R0*-QA-*.json`；失败证据（若发生）：`diagnostics/failure-*`；Chrome worklet GC 探针：`tests/browser/results/phase2/chrome-audioworklet-gc-probe.json`。Phase 1 历史证据（`tests/browser/results/phase1/`、`v17-*`、`v18-*`、`five-client-sfu-e2e.json`）未被本 harness 改写；旧 `scripts/e2e/five-client-sfu.mjs` 保持原样可运行。

**最新运行（2027-01-01 19:03–19:13 北京时间，健康宿主 free 6.1–7.0GB / CPU 34–43%，HEAD `bff2739` + 未提交工作树）**：

- `WEB-E2E-01` **PASS 61/61**，4 轮（R01–R03 baseline + R04 after-release），20 次真实导出，94.9s；`summary-core.json` / `node-tests.json`（81/81）/ `privacy-scan.json`（61 文件 0 发现）均通过；详见 [Phase 2 core 结果报告](PHASE2-CORE-RESULTS-20270101.md)。
- `WEB-E2E-07` **PASS 78/78**，5 轮（baseline → action-leave → action-rejoin → after-rebuild → after-release），25 次真实导出，110.3s。
- `WEB-E2E-11` **PASS 45/45**，2 轮（baseline 5 导出 + 5 复制 → after-release 5 导出），10 次真实导出、5/5 真实复制（含剪贴板回读），53.8s。
- 聚合（core）：`summary-core.json` = 3/3 pass，184/184；跨调用聚合用 `node scripts/e2e/aggregate-phase2-results.mjs`（可 `--only`），全量待 02–06 完成后生成。当前 `summary.json` 为最近一次 runner 调用（11 单场景），不是全量。
- 02–06 由 phase2-actions 实现/运行；其场景文件在 `scripts/e2e/scenarios/WEB-E2E-0{2,3,4,5,6}.mjs` 及 `scenarios/lib/`，自动被本 runner 发现，不需要改本 harness。全量 8 场景最终聚合（22:15 后）：`WEB-E2E-02` 77/77（9 轮、44 导出）、`03` 57/57（6 轮、32 导出）、`04` 54/54（6 轮、30 导出）、`05` 79/79（7 轮、35 导出）、`06` 56/56（6 轮、30 导出）；连同 01/07/11 共 **8/8 pass、507/507、226 个 diagnostics artifact**；全量隐私扫描 238 文件 0 findings；`summary.json` SHA-256 `1560ca0944935776bd173d3a4f9844c5dab67177abc3e1991a6d3c951b0fdd54`。
- 已知 02–06 标定备注：听众 master RMS 随 R01 基线有约 ±20% 波动；02 动作轮用 R01 的 0.72–1.38×、03 上界 1.25×、04/05/06 ±15% 听众区间；本次全部通过，未来 R01 偏低时可能偏紧（TRIAGE-EXPECTATION 标定问题，不改产品/不放宽结构断言）。
- 22:10 修复：`parseLogMs` 不再以 `^` 锚定行首（Pion 行形如 `ice ERROR: 2027/…`），close-pipe 仅在记录的 `#leave` 窗口内允许（前置 3s/后置 3s 容差，Go 秒级时间戳）；`WEB-ERR-003` 现可正确把真实 leave 的 Pion 清理日志归为 `leaveTeardown`，中途 ICE 错误仍失败。`environment.sfuStderrObservations` 只存模式计数/分类，不含原始 stderr 行。
