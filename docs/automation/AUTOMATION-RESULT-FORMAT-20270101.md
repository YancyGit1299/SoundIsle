# SoundIsle 自动化测试结果格式（提案 v1）

日期：2027-01-01。状态：**方案已获项目负责人批准（Phase 1–5）；Phase 1 已实现结果库与 Node runner（`scripts/automation/lib/result.mjs`、`scripts/automation/run-node-tests.mjs`），并已产出首份统一结果 JSON；Chrome/E2E 旧 runner 的适配在后续 Phase 接入。** 机器可读 schema：[automation-result.v1.schema.json](automation-result.v1.schema.json)。配套：[测试计划](AUTOMATION-TEST-PLAN-20270101.md)、[失败分流规则](AUTOMATION-FAILURE-TRIAGE-20270101.md)。

> **已确认的边界（2027-01-01）**：无人共享 = 无共享 WebAudio 节点/共享活轨/共享活跃 route；预建空 `RTCRtpTransceiver` 保留为 `dormantSendTransceivers`，不改 SFU/SDP。诊断 schema 3 保留 v17 schema 2 兼容读取；新增字段与脱敏要求见 §7.10。自动化只连本地 SFU；不可在没有真人/硬件时宣称真实听感通过。

## 1. 目标

1. **一个信封覆盖所有自动化**：Node、无头 Chrome、五客户端本地 SFU、30 分钟长稳、原生 Go/C#、原生 SFU 冒烟、网页-原生互通、资源清理都写入同一种结果，便于发布门禁聚合。
2. **机器可审计**：断言有稳定 ID、期望/实际、状态、严重级别和证据引用；轮次保留客户端级指标快照，长稳可看趋势。
3. **诚实范围**：每个结果必须声明真实/合成/故障注入/本地 SFU 范围、明确未验证项；**自动化结果永远不宣称 `realListening=true`**。真人抽查单独记录。
4. **失败可分流**：失败断言可直接关联分流文档中的 bucket/owner/nextAction；基础设施错误与产品失败分开。
5. **向后兼容 v17**：新 runner 读取 v17 schema 2 诊断文件或 schema 3 文件；缺失的新增字段记为未采集，不能当作 pass。v17 的复制/导出按钮与字段能力保留。

## 2. 文件与命名

- 机器结果：`tests/browser/results/runs/<runId>.json`（web/e2e/soak/interop）或 `native-app/qa/evidence/runs/<runId>.json`（native），schema 为本文 v1。
- `runId` 建议：`<UTC时间>-<suite>-<scenario>-<短commit>`，例如 `20270102T030000Z-web-e2e-WEB-E2E-01-34b5ab7`。
- 人读报告：`<runId>.md`，由结果 JSON 生成；发布汇总见 §8。
- 诊断原始 JSON、日志、截图：按 `artifacts[]` 引用；提交到 Git 的副本必须脱敏非回环候选地址、本机临时路径、token/凭据；原始本机结果可 `.gitignore`，摘要提交。
- 历史 v17 `summary.json`/`five-client-sfu-e2e.json` 保留；新 runner 在迁移期可并写统一结果与旧格式，切换后旧入口仍可用。

## 3. 顶层信封（`soundisle.automation.result`，schemaVersion `"1.0"`）

| 字段 | 必填 | 说明 |
|---|---|---|
| `schemaVersion` | 是 | 固定 `"1.0"`；破坏性变更升 `"2.0"` |
| `kind` | 是 | 固定 `"soundisle.automation.result"` |
| `runId` | 是 | 唯一运行标识 |
| `suiteId` | 是 | `web.node` / `web.chrome` / `web.e2e` / `web.soak` / `native.go` / `native.cs` / `native.sfu-smoke` / `native.soak` / `interop.web-native` 等 |
| `scenarioId` | 否 | 稳定场景 ID，如 `WEB-E2E-01`、`NATIVE-JITTER-01`、`INTEROP-01` |
| `title` | 是 | 人类可读标题 |
| `tier` | 是 | `commit`（每次提交）、`release`（发布门禁）、`diagnostic`（只诊断不定门禁） |
| `startedAt` / `finishedAt` | 是 | ISO 8601 带时区；`durationMs` 为整数毫秒 |
| `status` | 是 | `pass` / `fail` / `error` / `blocked` / `skipped`（见 §6） |
| `git` | 是 | `branch`、`head`、`dirty[]`；原生可加 `nativeHead`；发布门禁要求相关仓库 `dirty=[]` |
| `environment` | 是 | OS、Node、Chrome 版本、本地 SFU/native 二进制哈希、网页包版本/哈希、硬件、时区、损伤配置等 |
| `scope` | 是 | 结果真实性标签，见 §4 |
| `criteria` | 是 | 场景参数、轮次数、时长、阈值与阈值标定来源；**阈值不能只存在代码里** |
| `assertions` | 是 | 所有断言/检查的扁平列表（可含 `roundId`），见 §5 |
| `rounds` | 是 | 轮次快照（可为空数组：纯单元测试/静态测试）；见 §7 |
| `summary` | 是 | 断言/客户端/轮次计数；必须由生成器从 `assertions/rounds` 计算，不能手填 |
| `cleanup` | 否 | 资源释放与进程/端口/临时目录清理结果 |
| `artifacts` | 是 | 文件引用（诊断 JSON、报告、日志等） |
| `unverified` | 是 | 本次未覆盖/不可自动验证的范围；无则空数组；不能省略 |
| `gate` | 是 | `{required, eligible, blockers[]}`；见 §6 |
| `triage` | 否 | 失败时的分流结论；通过运行可为 `null` |
| 其他 | 否 | 允许额外字段；关键扩展建议放 `criteria`/`client.extra` 而不是改语义 |

示例见 §10。JSON Schema 允许各 payload 有额外字段，便于场景专用证据，但核心字段名称与单位必须遵守。

## 4. 范围/真实性标签（`scope`）

| 字段 | 含义 |
|---|---|
| `evidenceLevels[]` | 可多选：`unit`、`real-browser`、`real-native`、`local-sfu`、`real-network`、`synthetic-audio`、`fault-injection`、`soak` |
| `productionTouched` | schema 强制 `false`：自动化不得访问生产固定 club 房间/生产服务；若为 true 属违规/非本计划结果 |
| `realListening` | schema 强制 `false`：自动化结果不包含人耳听感；真人抽查另记 |
| `syntheticAudio` | 是否使用合成/假 WAV/模拟麦克风音频 |
| `realMicrophone` / `realSpeaker` / `realBluetooth` / `realNetwork` | 是否使用真实硬件/公网；自动化本地测试应为 false |
| `faultInjection[]` | 实际启用的注入：如 `udp-loss`、`udp-delay`、`udp-reorder`、`play-NotAllowedError`、`setSinkId-NotFoundError`、`devicechange-hidden`、`fake-getDisplayMedia`、`fake-mic-switch` 等；每个场景必须照实填写 |
| `notes` | 例如“quiet 组关闭 NS 且门限=-65 直通，仅用于近静音路由”。 |

**报告生成规则**：`realListening=false` 的自动化结果不得生成“听感通过”结论；没有真人抽查时必须输出“自动化通过，真实设备听感待验证”（见 §8）。

## 5. 断言（`assertions[]`）

每个断言：

```json
{
  "id": "WEB-GRAPH-001",
  "category": "graph",
  "name": "每条远端音轨仅 1 个 MediaStreamAudioSourceNode，无 speechMeter 重复源",
  "status": "pass",
  "severity": "blocker",
  "expected": {"remoteTracks": 4, "sourcesPerTrack": 1, "speechMeterSources": 0},
  "actual": {"remoteTracks": 4, "sourcesPerTrack": [1, 1, 1, 1], "speechMeterSources": 0},
  "roundId": "R03",
  "evidence": ["rounds/R03/clients/QA-T1/graph", "artifacts/diag-...json"]
}
```

- `id` 稳定、可跨运行搜索；建议前缀：`WEB-GRAPH-*`、`WEB-RTP-*`、`WEB-PLAY-*`、`WEB-LIFE-*`、`WEB-SHARE-*`、`WEB-IMP-*`、`WEB-DIAG-*`、`WEB-RES-*`、`WEB-SOAK-*`、`NATIVE-ROUTE-*`、`NATIVE-VOLUME-*`、`NATIVE-AUDIO-*`、`NATIVE-JITTER-*`、`NATIVE-FPS-*`、`INTEROP-*`、`SAFE-*`。ID 不复用含义；新断言加新 ID。
- `category`：`static`、`graph`、`source-count`、`rtp`、`playback`、`gain`、`lifecycle`、`release`、`share`、`fault`、`diagnostics`、`resource`、`soak`、`native-route`、`native-volume`、`native-audio`、`native-jitter`、`native-fps`、`interop`、`safety`。
- `status`：`pass` / `fail` / `skip`。**skip 永远不计为 pass**；`summary.assertionsSkipped` 单列。必需门禁断言 skip → `gate.eligible=false`，并在 `blockers` 写明 ID/原因。可选 live/硬件项 skip → 写入 `unverified[]`，不能写成已验证。
- `required`：默认 `true`。`required:true` 的 skip 使套件 `status=blocked`、`gate.eligible=false`；`required:false` 的 skip 不计通过，结果库自动加入 `unverified[]`（`assertion:<id>`），用于隐私/硬件门控的可选检查。
- `severity`：`blocker`（结构/资源/导出/发布门禁失败）、`major`（功能/恢复/互通失败）、`minor`（提示/统计偏差但不影响音频）、`info`。发布门禁任何 `blocker`/`major` fail 均不允许发布。
- `expected`/`actual` 允许对象/数组/标量；所有数值带单位或在字段名中带单位（见 §7）。
- `roundId` 使同一检查可跨轮追踪；静态/单元断言可为 `null`。
- 每条断言必须可被独立重跑/由 `evidence` 定位；不得只写“声音异常”。
- 当前 Node runner 的 74 项断言均由 TAP 结果映射为 `NODE-<hash>`（见 `scripts/automation/run-node-tests.mjs`）；Chrome/E2E 的断言 ID 在 Phase 2 场景矩阵中统一为 `WEB-*`。

## 6. 状态、退出码与 `gate`

| 状态 | 含义 | 统一 runner 退出码 |
|---|---|---:|
| `pass` | 所有必需断言实际执行且 pass（无必需 skip） | 0 |
| `fail` | 至少一个必需断言 fail（产品/行为失败） | 1 |
| `error` | 基础设施/夹具错误：Chrome/SFU/原生进程启动失败、端口冲突、relay 未按配置工作、结果无法生成、非产品异常 | 2 |
| `blocked` | 必需前提缺失，无法执行（如缺少二进制/依赖/权限）；不算通过 | 3 |
| `skipped` | 非必需运行被跳过（如仅硬件项）；不得标记为 pass | 3 |

迁移期旧 runner 可保留原有退出码，但写入结果时必须映射到这些状态；新 runner 采用统一退出码。

`gate`：

```json
{
  "required": true,
  "eligible": false,
  "blockers": ["WEB-RTP-005 fail", "WEB-SOAK-001 skipped: 30min soak not run"]
}
```

- `required=true` 的套件只有 `status=pass` 且无必需 skip 才可 `eligible=true`；失败、错误、阻塞、超时、缺少本地-only 安全断言都使 `eligible=false`。
- `eligible` 是**单套件**资格；发布资格由发布汇总脚本聚合所有 required 套件 + 真人状态决定，不靠单个套件自宣。
- 结果生成器不得自动“忽略失败断言”；`triage` 解释失败不等于修复失败。

## 7. 轮次与客户端指标（web 主格式）

### 7.1 轮次对象

```json
{
  "roundId": "R03",
  "phase": "baseline",
  "startedAt": "2027-01-02T03:00:05+08:00",
  "finishedAt": "2027-01-02T03:00:20+08:00",
  "impairment": {"profile": "none"},
  "clients": [{"id": "QA-T1", "name": "QA-T1", "role": "talker"}],
  "extra": {}
}
```

- `phase`：`warmup`、`baseline`、`action-*`、`impairment`、`recovery`、`churn`、`soak`、`after-release` 等；失败分流按 phase/round 定位。
- `impairment` 记录实际配置与 relay 计数（如 `{profile:"loss",seed:...,dropPct:2,counters:{forwarded,dropped,delayed,reordered}}`）。
- 每轮每个活跃客户端一个条目；失效/退出客户端在 `extra.status` 标记并保留身份，避免“消失即忽略”。

### 7.2 客户端对象

| 字段 | 来源/单位 | 说明 |
|---|---|---|
| `id` / `name` / `role` | 测试定义 | 如 `QA-T1` / `talker`、`quiet`、`viewer`、`native-source`；`type` 为 `web`/`native`/`process` |
| `graph` | QA audit 原型观测 + app 累计计数 | 见 §7.3 |
| `rtp` | Chrome/原生 RTP stats（经诊断 bundle/原生事件） | 见 §7.4；必须保留窗口增量或可由相邻轮计算的累计值 |
| `playback` | 诊断 bundle / QA 观测 | 见 §7.5 |
| `signal` | 测试 Analyser / 原生 mixer 统计 | 见 §7.6；**不是**诊断 bundle 自带字段（v17 只带 routeSignals） |
| `diagnostics` | 实际按钮导出/解析 + 文本检查 | 见 §7.7 |
| `native` | 原生日志/遥测 | 可选；见 §7.8 |
| `extra` | 场景专用 | 共享/静音矩阵、fault 状态、原始事件计数等 |

### 7.3 `graph`（结构与资源）

```json
{
  "activeRoutes": 4,
  "routeIds": ["<peer>-mic", "..."],
  "remoteTracks": [
    {"peerId":"...", "peerName":"QA-T2", "kind":"mic", "trackId":"...", "sources":1, "meterSources":0, "routeAnalyserReused":true, "sourceKind":"MediaStreamAudioSourceNode"}
  ],
  "routeSources": 4,
  "inputCaptureSources": 1,
  "speechMeterSources": 0,
  "otherSources": 0,
  "mediaElementSources": 0,
  "mediaDestinationsForRemote": 0,
  "activeGains": 4,
  "activeAnalysers": 4,
  "activeAudioElements": 4,
  "liveTracks": {"mic": true, "screen": false, "sound": false},
  "screenNodes": 0,
  "sharedSoundNodes": 0,
  "dormantSendTransceivers": {"mic": false, "sound": true, "screen": true},
  "counters": {
    "sourcesCreated": 5, "sourcesReleased": 0,
    "routesCreated": 4, "routesReplaced": 0, "routesReleased": 0,
    "elementsCreated": 4, "elementsReleased": 0,
    "outputCreateCount": 1, "outputCloseCount": 0
  },
  "countersDelta": {"created": 0, "replaced": 0, "released": 0, "active": 0}
}
```

- **应用 Source 分类**：routes（远端 mic/sound 路由）、input capture（本机输入）、speechMeter（独立电平源；必须 0）、other（必须 0）。`appSourcesActive = routeSources + inputCaptureSources + speechMeterSources + otherSources`；E2E 基线为 4+1=5。
- 每条远端 mic/sound 轨 `sources===1`、`meterSources===0`、`routeAnalyserReused===true`；同轨出现第二个 Source 即 fail，不因“是 Analyser 分支”豁免。
- `mediaDestinationsForRemote=0`、`mediaElementSources=0`：禁止把远端轨二次送入 MediaStreamDestination / MediaElementSource；`createDelay`/`DelayNode` 等入站缓冲另由静态/运行态不变式覆盖。
- `liveTracks`/`screenNodes`/`sharedSoundNodes` 区分预协商空 sender 与实际共享：无共享时 `liveTracks.screen/sound=false`、`screenNodes=sharedSoundNodes=0`、无 sound 路由；`dormantSendTransceivers` 是**信息字段**，是否严格禁止见计划 §8。
- `counters` 为跨轮累计，`countersDelta` 为与上一轮的差值（首轮可为 null）；route 计数满足 `created - released = active`；结束时 `active*=0`、`Released` 对账、GC 后对象为 0，详见 `cleanup`。**已确认口径**：预建空 `mic/screen/sound` `RTCRtpTransceiver` 允许保留为 `dormantSendTransceivers`；它们不是共享 WebAudio 节点/共享活轨/共享活跃 route，不计为共享节点。

### 7.4 `rtp` 规范指标（避免单位误读）

```json
{
  "sdp": {"audioLevelOffered": true, "audioLevelNegotiated": false},
  "inbound": [{
    "peerName": "QA-T2", "trackKind": "mic",
    "packetsReceived": 1890, "packetsLost": 0, "bytesReceived": 130887,
    "jitterMs": 4.2, "jitterBufferDelayCumulativeSeconds": 900.5,
    "jitterBufferDelayAvgMs": 34.4, "jitterBufferEmittedCount": 26100,
    "concealedSamples": 576, "silentConcealedSamples": 0, "concealmentEvents": 12,
    "audioLevel": 0, "fecPacketsReceived": 0, "fecPacketsDiscarded": 0
  }],
  "outbound": [{
    "senderKind": "mic", "mid": "0", "packetsSent": 547, "bytesSent": 43226,
    "retransmittedPacketsSent": 0, "nackCount": 0, "targetBitrate": 32000
  }],
  "error": null
}
```

**映射与单位（Chrome inbound-rtp → 结果）：**

| 结果字段 | 原始/诊断字段 | 单位/公式 |
|---|---|---|
| `packetsReceived` / `packetsLost` / `bytesReceived` | 同名 Chrome 字段 | 累计整数（轮间差值记录在测试断言/`extra.delta`） |
| `jitterMs` | `jitter`（秒） | `×1000` |
| `jitterBufferDelayCumulativeSeconds` | `jitterBufferDelay` | 秒（Chrome 累计） |
| `jitterBufferEmittedCount` | 同名 | 采样数 |
| `jitterBufferDelayAvgMs` | `jitterBufferDelay / jitterBufferEmittedCount` | `×1000`，分母为 0 时 null |
| `concealedSamples` | 同名 | 累计采样数 |
| `silentConcealedSamples` | 同名（**schema 3 新增规范字段**；v17 raw 中已有） | 累计采样数 |
| `concealmentEvents` | 同名（schema 3） | 累计次数 |
| `audioLevel` | 同名 | Chrome 原始 0..1；**未协商扩展时可能为 0/null**，单字段不能判定无声 |
| `fecPacketsReceived` / `fecPacketsDiscarded` | 同名 | 累计包数 |
| `outbound.packetsSent` / `bytesSent` / `retransmittedPacketsSent` / `nackCount` | 同名 | 累计 |
| `outbound.targetBitrate` | 同名 | bps（mic 应为 32000，sound 96000，按现有约束） |
| `sdp.audioLevelOffered/Negotiated` | 本地 offer / 远端 answer SDP 搜索 `ssrc-audio-level` | 布尔；为 false 时报告必须解释 `audioLevel` 限制 |
| 其他 raw 字段 | `jitterBufferTargetDelay`、`jitterBufferMinimumDelay`、`insertedSamplesForDeceleration`、`removedSamplesForAcceleration`、`totalProcessingDelay` 等 | schema 3 建议规范字段；原始对象保留在诊断 artifacts |

- 每轮断言须同时检查字段存在/类型、累计单调性、窗口增量/趋势；基线无损伤要求 `packetsLost=0`；jitter/concealed/silentConcealed/jbDelay 的通过阈值来自 `criteria.thresholds` 的基线标定，不把偶发历史值写死为 0。
- 损伤轮：分别断言 relay 注入计数、目标流变化、非目标流保持基线、解除后恢复；FEC/NACK 可修复丢包，不能只靠 `packetsLost>0` 证明损伤生效。
- `bytesSent/bytesReceived` 必须来自真实 SFU/Chrome RTP stats，不来自测试台账累加；可附原生/SFU `/stats` 交叉核对。

### 7.5 `playback`

```json
{
  "inputContextState": "running",
  "outputContextState": "running",
  "elementEvents": {"pause": 0, "playing": 4, "ended": 0, "error": 0},
  "elementTransitions": {"pause": 0, "resume": 0, "currentlyPaused": 0},
  "routePauseCount": 0,
  "routeResumeCount": 0,
  "playFailures": 0,
  "sinkError": null,
  "deviceChanges": 0
}
```

- `elementEvents` 沿用 app 事件累计；**`elementTransitions` 是 schema 3 明确新增**：仅统计 pause=false→true 与 pause 后恢复 true→false；首次起播不算 resume；当前 paused 元素单独计数。恢复类故障必须能证明“暂停发生 → 恢复成功/次数”，不能拿 `playing` 初值冒充。
- `outputContextState`/`inputContextState` 必须为 `running`（除预期 suspend 阶段外）；`playFailures`、`sinkError`、`deviceChanges` 在故障/恢复场景按预期解释；`playError`/sink 错误类型记录在 `extra`。
- AudioContext `resumeAttempts/resumeFailures/stateEvents` 可放 `extra.context`；与 audio 元素 pause/resume 分开，不混用。

### 7.6 `signal`（输出测量）

| 字段 | 含义 |
|---|---|
| `windowMs` / `windows` | 每窗口时长与数量（基线短场景建议 150 ms × 20） |
| `silentWindows` | RMS 低于阈值的窗口数（阈值写入 `criteria`，例如 0.01） |
| `meanRms`、`minRms`、`maxRms`、`peak` | 最终 master 输出（或测试约定输出点）的实测值 |
| `routeSignals[]` | 从既有说话高亮 Analyser 只读采样的每路 peer/kind/rms/peak/speaking；**非 RTP audioLevel** |

- `signal` 由测试侧 QA 采样，来自真实 Analyser/输出；v17 诊断只能提供 routeSignals，不能提供 master RMS，因此结果生成器需合并测试观测并注明来源。
- 基线/稳态/恢复期：`silentWindows=0`、`meanRms>0.02`、`peak<1.0`（阈值可由 `criteria` 明确更严值）；损伤期间允许按 profile 降级，但必须记录并验证恢复；不允许把损伤期结果混入基线结论。

### 7.7 `diagnostics`

```json
{
  "exported": true, "schema": 3, "bytes": 281234,
  "sha256": "...", "file": "artifacts/WEB-E2E-01-R03-QA-T1.json",
  "requiredFieldsComplete": true, "textSectionsComplete": true
}
```

- `exported=true` 必须由**真实按钮点击 + Chrome 下载落盘 + Node 解析**得到；不是仅调用内部 `diagnosticsFull()`。
- 校验文件可解析、schema/kind/version、必需字段（含 `silentConcealedSamples`）、文本段、route/context 与实时快照一致、按钮恢复和隐私提示；v17 schema 2 文件也可解析但缺少的新字段在 v3 门禁算 fail/blocked。
- 短场景每轮每客户端导出；30 分钟长稳采用降低频率（T0/中段/末段/失败时，每客户端）并在 `criteria` 明示；缺导出则 `diagnostics.exported=false`，发布门禁不通过。
- 原始完整诊断可能较大，仅保存到运行 artifacts；提交版脱敏并在 `artifacts[].redacted=true` 标注。

### 7.8 原生与互通的可选块

- `client.native` / `client.extra` 建议：
  - `route`: `{created, replaced, released, active, retries, fallback}`；
  - `audio`: `{codec:"opus", sampleRate, channels, fec, dtx, framesSent, framesReceived}`；
  - `jitter`: `{currentMs, maxMs, plcFrames, fecRecovered, underruns, emptyTicks, queueDepth}`；
  - `fps`: `{windowMs, capture, encode, send, receive, target}`（四段分段统计，received 也必须有自动断言）；
  - `devices`: `{selectedInput, selectedOutput, fallbackUsed, endpointKey, error}`。
- 原生单元测试没有 rounds 时可 `rounds=[]`；每个 Go 顶层测试/C# Check/冒烟断言映射为 `assertions[]`，环境门控 skip 必须 `status="skip"` + `unverified`/blockers，不能计入 pass。
- 互通结果同时包含 web 与 native 客户端（`type` 区分）；`INTEROP-*` 断言至少覆盖 native→web 与 web→native 音频、SFU 统计、退出清理；`scope.syntheticAudio=true`、`realListening=false`、`productionTouched=false`。

### 7.9 `cleanup`

```json
{
  "chromeClosed": true, "nativeProcessesStopped": true, "sfuStopped": true,
  "proxyStopped": true, "tempDirsRemoved": true, "portsFree": true,
  "gcAudit": {"aliveRouteSources": 0, "aliveGains": 0, "aliveAppContexts": 0}
}
```

- 所有角色适用的字段必填；失败/超时后也必须先尽力清理并记录；清理失败作为 blocker/error 分流。
- 端口检查用测试实际分配的空闲端口，不假设固定端口可用；不得杀掉用户 Chrome/其他进程。

### 7.10 诊断 schema 3、兼容读取与隐私（已批准并实施）

**应用内诊断 bundle（`soundisle-web-audio-diagnostics`，schema 3，已实现）新增：**

- RTP 规范字段：`silentConcealedSamples`、`concealmentEvents`、`jitterBufferDelayAvgMs`、`jitterMs`、`jitterBufferTargetDelay`、`jitterBufferMinimumDelay`、`insertedSamplesForDeceleration`、`removedSamplesForAcceleration`、`totalProcessingDelay`、`totalSamplesDuration`，以及 `rtp.sdp.{audioLevelOffered,audioLevelNegotiated}`。
- 音频元素暂停/恢复配对：`runtime.elementTransitions` 与每条 route 的 `elementTransitions`：`pause`、`resume`、`currentlyPaused`、`firstPauseAt`、`firstResumeAt`、`lastAbnormalAt`、`lastAbnormalReason`（epoch ms；首次播放不算恢复，暂停后再次 playing 才算；异常含 pause/ended/error/play-failed/track-ended）。**`lastAbnormal*` 是“历史上最后一次异常事件”**（健康 pause→resume 后仍保留 `lastAbnormalReason='pause'`），不得单独当作“当前未解决故障”；判断当前健康须用 `currentlyPaused`、`activeRoutePauseCount/ResumeCount` 或 `lastPauseAt/lastResumeAt` 比较。测试对单次暂停要求 `pause/resume` 精确 +1、首播 `resume=0`、`firstResumeAt>=firstPauseAt`。
- 每轮累计值与窗口增量：每次完整 bundle 生成时计算 `sampling`（sequence、firstSample、previousCapturedAt、capturedAt、windowMs）；`rtp.inbound[].windowDelta` / `rtp.outbound[].windowDelta` 给窗口增量；`runtime.routeCounters.windowDelta` 与 `runtime.elementTransitions.windowDelta` 给对应窗口增量；首样本/无前样本为 null。
- route 计数：`runtime.routeCounters = {created, replaced, released, active}`；`routesReplaced` **只统计真正的替换**（同一 peer+kind 已有旧 route、因新 track attach 而以 `replace` 释放，随后创建新 route）；track-ended/移除/成员离开/self-audio 的释放记为 `removed`/`track-ended` 等，不计入 `replaced`。满足 `created - released = active`（测试断言）；基线 `replaced=0`。
- 范围与未验证：`productionTouched`（按来源主机判断；本地自动化必须 false）、`realListening`（运行态诊断恒 false）、`unverified[]`（真实设备/听感、RTP audioLevel 限制、生产房间/真实网络），以及 `privacy` 脱敏元数据。
- 每客户端 route 计数和事件汇总仍在 `app`/`runtime` 保留 v17 字段；`dormantSendTransceivers` 与 `liveTracks` 用于验证“无人共享”的口径。`dormantSendTransceivers[k] = sender 存在 && sender.track 为空 && liveTracks[k]==false`：已开始共享但等待首个观众（liveTracks 为 true、sender.track 暂无）不算 dormant。

**隐私规则（导出/复制/刷新均脱敏，已实现）：**

- peer 名称与 peer/route id 一律替换为 `成员1…N`，**以 peerId 为主键**（同名昵称的不同 peer 不会合并为同一别名；name 仅在无 id 时回退）；同一 peer 的 name/id/route 同步映射；route id 形如 `成员N-mic`。设备标签替换为 `输入设备N`/`输出设备N`，设备/ sink 标识替换为 `<redacted-device-id>`。
- **track 标识全部别名化**：`app.routes[].track.id`、`app.recentRoutes[].track.id`、`runtime.selfTrack.id`、`runtime.elements[].trackIds[]`、`rtp.inbound[].trackIdentifier`、`rtp.raw.up/down[].trackIdentifier` 中的原始值统一映射为 `track-1…N`（同一原始 id 跨字段一致）；不能从 track id 还原 peer id。**ICE `usernameFragment`/`iceLocalUsernameFragment`/`iceRemoteUsernameFragment` 替换为 `<redacted-ice-ufrag>`**（临时凭据）。
- `address`/`ip`/`relatedAddress` 等候选地址全部替换为 `<redacted-ip>`（含回环）；JSON 中其他字符串的 IPv4/IPv6 与本地路径也做清理；Windows 盘符路径（含带空格路径）、`/Users|/home|/root|/tmp` 路径替换为 `<redacted-path>`。
- 删除/屏蔽 token、access、invite、authorization、password、secret、privateKey、room、roomCode、roomId、cookie、headers 等敏感键；不采集原始音频、不包含房间码或房间标题、不包含本地隐私路径、密码/私钥。
- 导出、复制、**实时刷新文本**全部由脱敏后的 bundle 生成（`renderAudioDiagnostics` 使用 `buildAudioDiagnosticsBundle`；不再用原始 `audioDiagnosticsText()`）；复制/导出构建失败时**绝不回退复制未脱敏文本**，只提示失败。UI 的“导出诊断”toast 说明“已脱敏：不含昵称/设备标识/IP/本地路径；仅发给项目团队”。本地未导出的实时 debug 对象仍可用于测试，但不作为保存结果。
- 提交到 Git 的浏览器/E2E 结果与诊断副本还必须通过结果库 `privacyFindings`/`writeResult` 的二次扫描：拒绝 IPv4/IPv6、本地路径、Bearer/私钥、扩展敏感键（含 `secret`/`headers`/非空 `access`/`invite`/`room`），以及未别名化的 track id（`trackIdentifier`/`trackId`/`trackIds` 仅允许 `track-…`/`<redacted-track-id>`）、route id（仅允许 `成员N-kind`/`route-…`/`<redacted-route-id>`）、原始 hex/UUID `peerId`/`selfId` 和未脱敏 ICE ufrag。Node/Chrome/E2E 汇总不得包含本机 profile/temp 路径。

**v17 schema 2 兼容读取（已实现于 `scripts/automation/lib/result.mjs#readDiagnosticsCompat`）：**

- 接受 schema 2 与 schema 3；**peer name/id、routeId、trackIdentifier 一律在规范化时别名**（schema 3 已脱敏文件保留 `成员N`/`track-N`；schema 2 或未脱敏输入按 peerId 主键重新生成别名；schema 3 若 `privacy.sanitized!==true` 则 `missingFields` 明列 `scope.privacy.sanitized`，并在规范化时强制别名）；`silentConcealedSamples`/`concealmentEvents` 等可从 raw inbound 行回填并标 `fieldSources=raw-fallback`，`jitterBufferDelayAvgMs` 可由累计值/emitted count 推导；规范化输出新增 `jitter`、`totalSamplesReceived`、`totalAudioEnergy`。
- schema 2/不完整文件缺失的 schema 3 字段列入 `missingFields`（完整清单）：`runtime.elementTransitions.*`（含 `firstPauseAt/firstResumeAt/lastAbnormalAt/lastAbnormalReason/windowDelta`）、`runtime.routeCounters.{created,replaced,released,active,windowDelta}`、`runtime.liveTracks.*`、`runtime.dormantSendTransceivers.*`、`rtp.sdp.*`、入站 `jitterBufferTargetDelay/jitterBufferMinimumDelay/insertedSamplesForDeceleration/removedSamplesForAcceleration/totalProcessingDelay/totalSamplesDuration/totalSamplesReceived/totalAudioEnergy` 等数值字段、入站 `windowDelta` 及其必需子字段、出站 `retransmittedPacketsSent/targetBitrate/windowDelta`、`scope.*`、`sampling.*`。结果门禁需要 schema 3 字段时不得用 schema 2 兼容数据宣称 pass。
- 已用仓库中真实 v17 五客户端诊断文件（`tests/browser/results/v17-diagnostics-e2e-QA-T1.json`）验证兼容读取：得到 4 条入站流、别名、无原始 peer/IP 泄漏；缺失字段显式列出（测试见 `tests/automation-result.test.mjs`）。

## 8. 结果状态、发布汇总与真人抽查

### 8.1 判定规则

- 单套件 `status` 由断言/基础设施状态自动决定：**任一断言 fail（含可选断言）→ `fail`**；必需 skip→`blocked`；无必需断言（含只跑可选断言）→ `error`；基础设施/watchdog 显式 → `error`；全部必需 pass→`pass`。
- `required:true` 的断言 `skip` → `status=blocked`、`gate.eligible=false`（skip 永不计 pass）；`required:false` 的 skip 自动写入 `unverified[]`，不计入通过；无必需断言运行记 `error`。
- `summary.assertionsTotal = passed + failed + skipped`；`summary.clients`/`rounds` 从实际 rounds/clients 数据计数；`validateResult` 重算并校验 `summary` 与 assertions/rounds 一致、`gate.eligible` 与 computed blockers 一致（篡改 gate、伪造 `eligible=true`、额外/缺失 blocker 均报错）；`writeResult` 先校验再隐私扫描。
- 轮次窗口增量：`enrichRoundDeltas` 对后续轮中缺失或显式为 null 的 `windowDelta` 重新计算（首轮保持 null）；累计计数倒退（如重连重置）时输出 `windowDelta=null` + `windowReset=true`（graph 用 `countersReset`），不会给出误导性负增量。
- 发布汇总器只接受 `schemaVersion + git/package 哈希匹配候选`、且 `dirty=[]`、`gate.eligible=true` 的新结果；**缺任何 required 套件、全部/部分被 skip、状态 error/blocked 均不得发布**。
- “历史通过”不可复用：必须绑定当前候选 commit 与包哈希；测试/诊断/环境代码变化后重新跑对应门禁。

### 8.2 发布汇总（Markdown 最少内容）

1. 候选 commit、网页版本/包哈希、原生包哈希、日期、结论（可发布/不可发布）。
2. **门禁表**：每项 required 套件、runId、状态、断言 pass/fail/skip、耗时、证据链接；任何阻断项置顶。
3. 自动化环境与范围：Chrome 版本、本地 SFU 哈希、真实/合成/故障注入标签、本地-only 证据。
4. 关键指标摘要与异常观察（如 concealedSamples 非零、audioLevel 未协商）。
5. 失败与分流（无失败则写无）；任何未关闭 blocker。
6. **未验证范围**：逐项列出（例如“真实 USB/蓝牙/声学 AEC/AGC 听感”“真实系统声音回环”“真实整屏游戏采集”“真实公网/生产 5 人听感”等）；无真人/无硬件时必须有原文 **“自动化通过，真实设备听感待验证”**。每个发布候选最多一次约 10 分钟单真人抽查；没有真人或真实硬件时允许自动结果记录为通过，但报告不得省略该声明；
7. 真人抽查记录（若做）：日期、测试者、约 10 分钟、设备类型、抽查项（麦/扬声器/成员音量/共享声音）、结果、问题；没有则写“尚未进行，按发布规则列为未验证”，不得编造。
8. 附件：结果 JSON、诊断/日志、测试命令、已知限制与回退版本。

### 8.3 真人抽查（独立于自动化结果）

真人抽查不是 `assertions` 自动判 pass，不能用自动化 `scope.realListening=false` 冒充。记录至少：

```
日期/时间、测试者、约 10 分钟、线上版本/标签、房间、设备（USB/蓝牙/3.5mm/HDMI/内置）、
抽查项：麦克风、扬声器、成员音量（需要远端源时由同一人第二台设备提供或注明未测）、共享声音；
结果：通过/问题描述；未做项与原因；
结论措辞：仅覆盖本次实际抽查范围；自动化通过≠真实听感通过。
```

- USB / 蓝牙 / 声学/AGC 等可按设备类型各测一次并复用台账；设备或相关代码变化后重测对应项。
- AGC 在真人听感确认前保持默认关闭；自动化通过不改变该默认值。
- 无真人或缺少真实硬件时：结果仍可记录自动化全通过，但发布报告必须写未验证；**是否允许带未验证声明发布由项目负责人确认**（默认允许但绝不省略声明）。

## 9. 版本、迁移与校验

- schema v1 为提案；字段新增需向后兼容（旧 runner 可缺省新字段但对应门禁断言不得通过）；删除/改单位/改语义需升主版本并同时更新 schema、生成器和 validator。
- 本提案附带 JSON Schema；CI 必须校验每个结果符合当前 schema，并检查 `summary` 自洽、`gate.required` 套件齐全、`git.dirty` 为空、`productionTouched=false`。
- **Phase 1 已实现**：`scripts/automation/lib/result.mjs`（create/record/finalize/validate/gate/privacy/enrichRoundDeltas/readDiagnosticsCompat/writeResult）与 `scripts/automation/run-node-tests.mjs`（Node TAP→统一结果）；`tests/automation-result.test.mjs` 7 项、`tests/audio-schema3.test.mjs` 3 项通过。Chrome/E2E 旧 runner 在 Phase 2/5 接入统一结果；v17 诊断导出为 schema 3 的兼容子集。
- v17 现有结果/诊断文件不重写历史；新 runner 生成映射摘要，旧字段保留追溯。v17 的复制/导出能力与诊断字段是 schema 3 的兼容子集。

## 10. 示例（缩写；仅说明结构，不是一次实际运行）

```json
{
  "schemaVersion": "1.0",
  "kind": "soundisle.automation.result",
  "runId": "20270102T030000Z-web-e2e-WEB-E2E-01-34b5ab7",
  "suiteId": "web.e2e",
  "scenarioId": "WEB-E2E-01",
  "title": "五客户端本地 SFU 基线：5 麦全开、2 说话、3 近静音、全员 200%、无共享",
  "tier": "release",
  "startedAt": "2027-01-02T03:00:00+08:00",
  "finishedAt": "2027-01-02T03:01:30+08:00",
  "durationMs": 90000,
  "status": "pass",
  "git": {"branch": "test/web-audio-v18", "head": "5d9422d", "dirty": []},
  "environment": {"platform": "Windows 11 26300", "chrome": "159.0.8154.113", "sfu": {"local": true, "sha256": "..."}, "webPackage": {"version": "web-v18-schema3"}},
  "scope": {
    "evidenceLevels": ["real-browser", "local-sfu", "synthetic-audio"],
    "productionTouched": false, "realListening": false,
    "syntheticAudio": true, "realMicrophone": false, "realSpeaker": false,
    "realBluetooth": false, "realNetwork": false, "faultInjection": ["fake-wav", "fake-mic-capture"]
  },
  "criteria": {"clients": 5, "talkers": 2, "quiet": 3, "remoteMemberVolumePct": 200, "windows": 20, "windowMs": 150, "thresholds": {"meanRms": 0.02, "peakMax": 1.0, "silentWindows": 0}},
  "assertions": [
    {"id": "SAFE-001", "category": "safety", "name": "仅本机回环/本地 SFU，无生产域名或外部请求", "status": "pass", "severity": "blocker", "roundId": null},
    {"id": "WEB-GRAPH-001", "category": "graph", "name": "每条远端音轨仅 1 个路由 Source，无 speechMeter 重复源", "status": "pass", "severity": "blocker", "roundId": "R01"},
    {"id": "WEB-RTP-001", "category": "rtp", "name": "每客户端 4 条入站流，字段齐全，基线 packetsLost=0", "status": "pass", "severity": "blocker", "roundId": "R01"},
    {"id": "WEB-DIAG-001", "category": "diagnostics", "name": "真实按钮导出 JSON 可解析，schema 3，必需字段与文本完整", "status": "pass", "severity": "blocker", "roundId": "R01"}
  ],
  "rounds": [
    {
      "roundId": "R01", "phase": "baseline", "startedAt": "2027-01-02T03:00:05+08:00", "finishedAt": "2027-01-02T03:00:20+08:00",
      "impairment": {"profile": "none"},
      "extra": {"sampling": {"sequence": 2, "firstSample": false, "previousCapturedAt": 1798790400000, "capturedAt": 1798790409000, "windowMs": 9000}},
      "clients": [
        {
          "id": "QA-T1", "name": "QA-T1", "role": "talker", "type": "web",
          "graph": {"activeRoutes": 4, "routeSources": 4, "inputCaptureSources": 1, "speechMeterSources": 0, "otherSources": 0, "mediaElementSources": 0, "mediaDestinationsForRemote": 0, "liveTracks": {"mic": true, "screen": false, "sound": false}, "screenNodes": 0, "sharedSoundNodes": 0, "dormantSendTransceivers": {"mic": false, "screen": true, "sound": true}, "counters": {"sourcesCreated": 5, "sourcesReleased": 0, "routesCreated": 4, "routesReplaced": 0, "routesReleased": 0, "elementsCreated": 4, "elementsReleased": 0, "outputCreateCount": 1, "outputCloseCount": 0}, "countersDelta": null},
          "rtp": {"sdp": {"audioLevelOffered": true, "audioLevelNegotiated": false}, "inbound": [{"peerName": "成员1", "trackKind": "mic", "packetsReceived": 453, "packetsLost": 0, "bytesReceived": 29554, "jitterMs": 10.0, "jitterBufferDelayCumulativeSeconds": 13536, "jitterBufferDelayAvgMs": 31.54, "jitterBufferEmittedCount": 429120, "concealedSamples": 0, "silentConcealedSamples": 0, "concealmentEvents": 0, "audioLevel": 0, "windowDelta": {"packetsReceived": 200, "packetsLost": 0, "bytesReceived": 13000, "jitterBufferDelayAvgMs": 32.1, "concealedSamples": 0, "silentConcealedSamples": 0, "concealmentEvents": 0}}], "outbound": [{"senderKind": "mic", "packetsSent": 547, "bytesSent": 43226, "targetBitrate": 32000, "windowDelta": {"packetsSent": 240, "bytesSent": 19000}}]},
          "playback": {"inputContextState": "running", "outputContextState": "running", "elementEvents": {"pause": 0, "playing": 4, "ended": 0, "error": 0}, "elementTransitions": {"pause": 0, "resume": 0, "currentlyPaused": 0, "firstPauseAt": null, "firstResumeAt": null, "lastAbnormalAt": null, "lastAbnormalReason": "", "windowDelta": null}, "playFailures": 0},
          "signal": {"windowMs": 150, "windows": 20, "silentWindows": 0, "meanRms": 0.2801, "peak": 0.5532},
          "diagnostics": {"exported": true, "schema": 3, "bytes": 281234, "file": "artifacts/WEB-E2E-01-R01-QA-T1.json", "requiredFieldsComplete": true, "textSectionsComplete": true}
        }
      ]
    }
  ],
  "summary": {"assertionsTotal": 4, "assertionsPassed": 4, "assertionsFailed": 0, "assertionsSkipped": 0, "clients": 1, "rounds": 1},
  "cleanup": {"chromeClosed": true, "sfuStopped": true, "proxyStopped": true, "tempDirsRemoved": true, "portsFree": true},
  "artifacts": [{"kind": "diagnostics", "path": "artifacts/WEB-E2E-01-R01-QA-T1.json", "redacted": true}],
  "unverified": [{"id": "U-REAL-LISTEN", "area": "真实耳机/扬声器听感、真实 USB/蓝牙/声学回声、真实 AGC/降噪", "reason": "本运行使用 headless Chrome + fake 音频 + 本地 SFU；真实设备听感待验证"}],
  "gate": {"required": true, "eligible": true, "blockers": []}
}
```

> 示例中只列 1 个 round / 1 个客户端以节省篇幅；实际基线运行必须 5 客户端、全部 rounds；断言/摘要由生成器按真实数据填充。示例数值仅说明单位与结构，不作为固定阈值；历史观测中的 `concealedSamples` 可为非零（如 576/661/649）。真实运行如导出字段缺失，`WEB-DIAG-*` 必须 fail，不能照示例写 pass。

---

## 11. 最终执行要求补丁（2027-01-02，权威）

本节覆盖前文与之冲突的部分；实现见 `scripts/automation/lib/result.mjs`（commit `93dcf02`）与 `docs/automation/ZERO-HUMAN-TEST-POLICY-20270102.md`。

### 11.1 统一信封必填字段（最终）

除既有字段外，所有新写出的结果必须包含：

| 字段 | 值/说明 |
|---|---|
| `package` | 对象或 `null`；发布门禁结果应写候选包版本/SHA-256/构建提交（web 包与原生 ZIP） |
| `productionTouched` | 强制 `false` |
| `productionRoomTouched` | 强制 `false` |
| `realListening` | 强制 `false` |
| `humanTest` | 强制 `false`（零真人测试） |
| `humanListening` | `{status:"unverified", humanTest:false, realListening:false, productionTouched:false, productionRoomTouched:false, note}` |
| `triage` | 必须存在；无分流时为 `null`；否则 `{performed:true, buckets:[...]}`，bucket 用规范列表 |
| `gate.required/eligible/blockers` | 保持既有单套件自动化资格语义 |
| `gate.automatedPass` | 布尔；等于 `status==="pass" && blockers.length===0` |
| `gate.automatedStatus` | `"automated-pass"` 或 `"automated-fail"` |
| `gate.humanListening` | 恒为 `"unverified"`；自动化通过永不等于真人听感通过 |
| `scope.humanTest` / `scope.productionRoomTouched` | 可选但若存在必须为 `false`；新结果默认写入 `false` |

校验器会拒绝任何 `humanTest`/`realListening`/`productionTouched`/`productionRoomTouched` 非 false、`humanListening.status!=="unverified"` 或 `gate.humanListening` 非 unverified 的篡改。

### 11.2 判定与 gate

- 自动化全绿且无 required skip：`status="pass"`、`gate.eligible=true`、`gate.automatedStatus="automated-pass"`；同时 `humanListening=`{`status:"unverified"`}。
- `skip` 永不计入 pass：required skip → `blocked`；optional skip → 计入 `summary.assertionsSkipped` 并写入 `unverified[]`（如 `assertion:NATIVE-LIVE-001`）。
- 断言失败不得靠重跑变绿；只有 `INFRA`/`FIXTURE` 允许限定次数重跑并保留首失败证据；产品缺陷与测试契约缺陷分开提交。
- 发布汇总必须同时检查：结果 schema、`git.head`/`dirty=[]`、`package` 哈希、`gate.automatedStatus="automated-pass"`、全部 required 套件、隐私扫描 0 findings；**human-listening 独立保持 unverified，不参与自动化 gate 的通过判定**。

### 11.3 失败分流 bucket（规范列表）

`INFRA, FIXTURE, FLAKY, GRAPH, SHARE, LIFECYCLE, PLAYBACK, GAIN, RTP, DIAG, NATIVE-DEVICE, NATIVE-AUDIO, NATIVE-VIDEO, INTEROP, FEATURE-GAP, EXPECTATION`。旧名 `TEST-EXPECTATION→EXPECTATION`、`NATIVE-ROUTE→NATIVE-DEVICE`、`NATIVE-FPS→NATIVE-VIDEO`、`ERROR→INFRA` 在写入时规范化；legacy `TRIAGE-*` 前缀兼容读取。

### 11.4 统一信封覆盖范围

Node、无头 Chrome、网页 E2E、UDP relay（PoC 与 08/09/10）、网页长稳、原生 Go、原生 C#、原生 SFU 冒烟、原生 fake-engine 长稳、网页↔原生互通（含 5 客户端混合）与包审计均输出/由适配器生成统一信封；原始专用输出保留为 artifact/证据，不删除。Phase 1–5 已验收的 clean-gate 结果通过 `docs/automation/UNIFIED-RESULT-ENVELOPES-20270102.md` 的适配器转为最终信封（不重写原始证据；标注 derivedFrom）。
