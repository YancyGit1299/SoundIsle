# SoundIsle 网页音频诊断 v18 · Phase 1 结果报告

日期：2027-01-01（北京时间）。分支：`test/web-audio-v18`。候选版本：`web-v18-schema3`（标签/部署均未创建，**未上线**）。基线：线上 `web-v17-diagnostics1`（`5d9422d`）原样保留，本阶段没有部署、没有重启生产服务、没有进入生产房间。

> **结论：Phase 1（诊断 schema 3 + 统一结果基础设施）自动化通过；真实设备听感待验证。** 自动化通过仅指 Node 单测、隔离 headless Chrome 验收和本地真实 SFU 五客户端 E2E；不代表真实耳机/扬声器/蓝牙/声学回声/真实网络/生产固定房间已验收。

**提交与复审：** 初始实现 `639e640`（证据 `f44ef59`/`52cd9b3`）。独立复审（web-qa 只读审阅）发现并修复了真实的导出隐私与门禁缺口，修正提交 `fa8d44b`、`10c6280`。本报告的最终证据**全部在 `10c6280` 的隔离干净克隆中重跑**（`git.head=10c6280`、`git.branch=test/web-audio-v18`、`dirty=[]`），没有沿用复审前的隐私数据或测试数字。复审期间 Phase 2 场景开发并行进行，但 Phase 2 结果不采用复审前运行，须在修正后的代码上重跑（见 §10）。

## 1. 负责人批准边界的执行情况

| 边界 | 本阶段执行 |
|---|---|
| 无人共享 = 无共享 WebAudio 节点/共享活轨/共享活跃 route；预建空 `RTCRtpTransceiver` 允许并记录 | 诊断新增 `runtime.liveTracks`、`runtime.dormantSendTransceivers`；E2E 断言 `liveTracks={mic:true,screen:false,sound:false}`、`dormant={mic:false,screen:true,sound:true}`、4 条路由全为 mic。`dormant` 仅在 sender 无 track 且非 live 时成立（共享中等待观众不算 dormant）。未改 SFU/SDP。 |
| 诊断 schema 3 保留 v17 schema 2 兼容读取；新增字段；不保存原始音频/token/房间码/用户名/IP/密码/私钥/本地隐私路径 | 已实现 schema 3 与 `readDiagnosticsCompat`；真实 v17 文件验证兼容读取；导出/复制/刷新均脱敏；track ID、route ID、peer ID、ICE ufrag、IP、路径、敏感键均已清理/别名化；机器证据经 `privacyFindings` 二次扫描；见 §2、§4、§8。 |
| 失败分流：不靠重跑变绿；只对 INFRA/FIXTURE 有限重跑；不因单次失败改 SFU/码率/UDP/AEC/AGC/降噪；skip 不算 pass；保留首次失败证据 | 本阶段无产品行为断言最终失败；见 §5、§8。未改任何产品音频/网络行为；没有 skip 计 pass；没有针对单次失败的 SFU/码率/UDP/AEC/AGC/降噪调整。 |
| 每阶段提交结果/分流/未验证再进入下一阶段 | Phase 1 初始报告后启动 Phase 2 开发；独立复审在 Phase 2 结果定稿前完成并重跑 Phase 1 证据；Phase 2 结果不采用复审前运行。本报告为 Phase 1 最终交付。 |
| 自动化客户端不得进入生产固定 club 房间 | 所有运行只连本机回环；E2E 启动临时本地 SFU + 本地静态/WS 门户 + 5 个隔离 Chrome；无生产域名/凭据/房间。 |

## 2. 本阶段交付

### 2.1 应用内诊断（仅诊断，不改音频行为）

- 版本常量：`web-v18-schema3` / 标签“网页音频诊断版 v18-schema3” / 缓存参数 `20270101-schema3`（`site/index.html`、`site/app.js`、`site/style.css`、`scripts/build_web_release.py` 同步；发布脚本默认值已改为 v18、基线 v17，但**未执行发布构建/部署**）。
- bundle：`schema:3`、`kind:'soundisle-web-audio-diagnostics'`、`version/cacheVersion`；保留全部 v17 字段。
- RTP 规范字段：`silentConcealedSamples`、`concealmentEvents`、`jitterBufferDelayAvgMs`、`jitterMs`、`jitterBufferTargetDelay`、`jitterBufferMinimumDelay`、`insertedSamplesForDeceleration`、`removedSamplesForAcceleration`、`totalProcessingDelay`、`totalSamplesDuration`；`rtp.sdp.{audioLevelOffered,audioLevelNegotiated}`。
- 暂停/恢复配对：`runtime.elementTransitions` 与每条 route 的 `elementTransitions`：`pause`、`resume`、`currentlyPaused`、`firstPauseAt`、`firstResumeAt`、`lastAbnormalAt`、`lastAbnormalReason`；首次起播不计 resume，pause 后再次 playing 才计 resume，单次暂停精确 `pause=1,resume=1`；异常覆盖 pause/ended/error/play-failed/track-ended。**`lastAbnormal*` 是历史最后一次异常事件**（健康恢复后仍保留，pause 本身也算异常事件）；当前健康看 `currentlyPaused`/活跃 route 配对/`lastPauseAt` vs `lastResumeAt`，不单独用 `lastAbnormal*` 判故障。
- 累计 + 窗口增量：每次完整 bundle 生成 `sampling.{sequence,firstSample,previousCapturedAt,capturedAt,windowMs}`；`rtp.inbound[]/outbound[]` 与 `runtime.routeCounters`、`runtime.elementTransitions` 带 `windowDelta`（首样本为 null）。导出、复制、**设置面板实时文本刷新**全部走统一构建链，文本从已脱敏 bundle 生成；构建失败时绝不回退复制原始文本。
- route 计数：`runtime.routeCounters = {created,replaced,released,active,windowDelta}`；`routesReplaced` **只统计真正的替换**（已有旧 route、因新 track attach 而以 `replace` 释放并创建新 route）；track-ended/移除/成员离开/self-audio 释放不计 `replaced`；满足 `created - released = active`。基线 E2E `replaced=0`；Chrome 诊断组 track-ended 释放后 `replaced=0`。
- 范围/未验证：`productionTouched`（本地自动化必须 false）、`realListening=false`、`unverified[3]`（真实听感/音频电平限制/生产房间）。
- 脱敏：`diagnosticsSanitizeBundle` 以 **peerId 为主键**将 peer 名称/ID/route 别名化为 `成员N` / `成员N-kind`（同名昵称的不同 peer 不合并；name 仅在无 id 时回退）；设备标签别名 `输入设备N/输出设备N`，设备/sink 标识 `<redacted-device-id>`；**track ID 全字段一致别名化为 `track-N`**（route.track.id、recentRoutes、selfTrack.id、elements.trackIds、inbound/raw trackIdentifier）；**ICE usernameFragment/iceLocal/iceRemoteUsernameFragment → `<redacted-ice-ufrag>`**；候选 address/ip/related* → `<redacted-ip>`；IPv4/IPv6 与本地路径（含空格路径）清理为 `<redacted-*>`；敏感键（token/access/invite/authorization/password/secret/privateKey/room*/cookie/headers 等）删除；不保存原始音频。`privacy` 记录 `sanitized/peerAliases/deviceAliases/ipRedacted/pathsRedacted/rawAudioStored:false/credentialsRedacted`。
- `audioDiagnostics()`/`audioRouteStats()`/文本摘要同步加入 transition 配对、route 计数、新 RTP 字段、`Δ窗口`、范围与未验证说明；保留 v17 文本标签。
- 未改动：音频节点/路由/增益/限幅、播放恢复、抖动缓冲、输出设备逻辑、SFU、码率、UDP、AEC/AGC/降噪、共享逻辑；只有诊断与测试代码改动。

### 2.2 统一结果库与生成器

- `scripts/automation/lib/result.mjs`：结果信封、断言（pass/fail/skip、`required`）、轮次（累计 + 窗口增量）、失败分流、门禁、校验、隐私扫描/拒写、schema 2/3 兼容读取。
  - 门禁：任一断言 fail（含可选）→ `fail`；必需 skip → `blocked`；**无必需断言（含只跑可选断言）→ `error`**；可选 skip 自动进 `unverified`，永不算 pass；`pass` 与 fail/必需 skip 互斥。`validateResult` 重算并校验 `summary`、rounds/clients 计数、`gate.eligible` 与 blockers（伪造 `eligible=true`、篡改 blockers 均报错）；`writeResult` 先校验再隐私扫描。
  - 窗口增量：`enrichRoundDeltas` 对后续轮缺失或**显式 `windowDelta:null` 占位**重新计算（首轮保持 null）；累计值倒退（重连重置）输出 `windowDelta:null` + `windowReset=true` / `countersReset=true`，不给误导性负增量。
  - 兼容读取：schema 3 直接读；schema 2 从 raw 回填 `silentConcealedSamples` 等并标 `fieldSources=raw-fallback`；**peer/route/track 一律别名**（schema 2 raw 不清洗也不泄漏；schema 3 若 `privacy.sanitized!==true` 在 missingFields 明列 `scope.privacy.sanitized` 并强制别名）；缺失字段完整清单化（transitions 时间戳/routeCounters 各字段/liveTracks/dormant/sdp/新 RTP 字段/入站/出站 windowDelta/scope/sampling 等）；空闲/未发送 sender 的 `targetBitrate=null` 不误报缺失。
  - 隐私：`privacyFindings` 覆盖 IPv4/IPv6、本地路径、Bearer/私钥、扩展敏感键、未别名化的 track/route ID、原始 hex/UUID `peerId`/`selfId`、未脱敏 ICE ufrag；`sanitizeErrorText` 处理带空格路径与 IPv6。
- `scripts/automation/run-node-tests.mjs`：跑全部 `tests/*.test.mjs`（Node TAP），映射统一结果 JSON；若 `node --test` 退出码 1 却未解析到失败断言，则记 `NODE-RUN-002` fail，不会误报 pass。
- `scripts/automation/scan-privacy.mjs`：机器证据复用同一隐私规则 + 本机账户名检查；支持 `--out` 写 UTF-8 无 BOM；发现即非零退出。
- `docs/automation/`：三份已批准文档 + JSON Schema 更新为实施状态；结果格式 §7.10/§8 已同步复审口径（隐私、route 计数、lastAbnormal、门禁、missingFields、reset）。
- 新增测试：`tests/audio-schema3.test.mjs` 3 项（源码契约、脱敏含同名/track/ICE、窗口增量）；`tests/automation-result.test.mjs` **10 项**（信封、断言/门禁、增量/reset/null 占位、隐私、schema 3 读取、schema 2 兼容、真实 v17 文件、gate/summary 篡改、缺失字段完整性等）。旧测试按 schema 3 预期同步；Node 总数 **74**。

### 2.3 Chrome 验收与本地 SFU E2E 更新

- `tests/browser/suites/diagnostics.mjs`：真实暂停→恢复锚点断言精确一次配对（首播 resume=0、`firstResumeAt>=firstPauseAt`、`lastAbnormal*` 历史值、窗口增量为 0）；真实按钮导出并解析 schema 3；断言 `track-N`/路由别名、`<redacted-ice-ufrag>`、无原始 hex/UUID、无 IP/路径/敏感键；导出文件 `windowDelta`/`routeCounters` 作为证据保存；57 项。
- `tests/browser/suites/defaults.mjs`：版本/缓存/标签 v18-schema3；设置面板异步脱敏文本等待渲染完成，刷新后检查时间戳更新；55 项。
- `scripts/e2e/five-client-sfu.mjs`：schema 3 范围/隐私/空 sender/route 计数/transitions/sampling/新 RTP 字段与窗口增量断言（23 项）；E2E 结果不再保存 raw selfId/trackId/routeId 等页面标识（selfId 仅 `'self'`，远端只用合成名与计数；routeMeasures 不写 trackId）；完整 bundle 另存并校验无原始 track/route/peer ID、IP、路径、ufrag；默认输出 `v18-five-client-sfu-e2e.json` 与 `v18-diagnostics-e2e-QA-T1.json`，v17 历史文件保留。
- `tests/browser/findings.mjs`、`README.md`、报告标题同步 v18-schema3 口径（v17→v18 诊断增量，不是新音频修复）。

## 3. 运行结果（`10c6280` 干净克隆中的最终三次运行）

| 套件 | 结果 | 证据 | SHA-256 |
|---|---|---|---|
| Node 回归（Node v24.22.3，7 个测试文件，74 项） | **74/74 通过**，0 失败/0 skip；`gate.eligible=true`；`runId=run-20270101T103004Z-commit-web.node-10c62808cb14`；`git.branch=test/web-audio-v18`，`git.head=10c62808cb14…`，`dirty=[]` | [node-tests.json](../tests/browser/results/phase1/node-tests.json) | `959c5de3dfc6385de6fe4b87d1a37f31f4c8038a7292ba2842e4e9db5de27017` |
| 真实无头 Chrome 验收（Chrome 159.0.8154.113；12 组 + 安全） | **458/458 断言通过**（12/12 组），**安全 14/14**；`git.branch=test/web-audio-v18`，`git.head=10c6280`，`dirty=[]`；耗时约 82.1 s | [summary.md](../tests/browser/results/summary.md) / [summary.json](../tests/browser/results/summary.json) | `73590288b499cc22375f8713e932682c6c570cf8066288ed56814328e6dbbfab`（md）/ `c9e287ba3439110fb85daf0f388ef1e1229fc28d9004a47cef2b99edfe146348`（json） |
| 本机真实 SFU 五客户端 E2E（本地 SFU `cbb6562d…`，13,906,432 字节；web `app.js` `c4931c87…`；5 个隔离 Chrome + fake WAV） | **23/23 通过**，0 失败；5 客户端各 4 条入站流、`routeCounters.created=4/active=4/replaced=0`、`productionTouched=false`、`realListening=false`、route/track 别名、`<redacted-ice-ufrag>`、无 raw track/route/peer ID | [v18-five-client-sfu-e2e.json](../tests/browser/results/v18-five-client-sfu-e2e.json)；完整 QA-T1 bundle：[v18-diagnostics-e2e-QA-T1.json](../tests/browser/results/v18-diagnostics-e2e-QA-T1.json) | `73628d7c08b852aff9ab69effba37dce887247f576a0f733fe3996ae5809c647`（E2E，169,746 B）/ `64241de1c16c7d51de095f6a6a24b952245006d40e90c42753d2c7f028358145`（bundle，85,276 B） |
| 机器证据隐私扫描（Node 结果 + E2E 结果 + 诊断 bundle） | **3/3 文件无发现**（新规则：IPv4/IPv6、本地路径、账户名、敏感键、Bearer/私钥、raw track/route/peer ID、ICE ufrag） | [privacy-scan.json](../tests/browser/results/phase1/privacy-scan.json) | `32fc6cd64be1381605716d38d1790d1533eca0d0189bcfe6ddd9a43daa0aa23e` |

分组明细（Chrome）：architecture 13/13、routing 49/49、volume 44/44、lifecycle 66/66、output 27/27、diagnostics 57/57、bitrate 39/39、gate 50/50、defaults 55/55、rejoin 28/28、multi-talker 15/15、five-mics 15/15；Safety 14/14。

E2E 关键实测（每个客户端各 4 条入站 mic 流）：

- 五个客户端 `sampling.sequence=2`、`firstSample=false`，窗口 7.1–35.4 s，窗口增量包数 1437–7179；`routeCounters={created:4,replaced:0,released:0,active:4,windowDelta:{0,0,0,0}}`；`elementTransitions={pause:0,resume:0,windowDelta:{0,0}}`（基线无暂停）；`productionTouched=false`、`realListening=false`、`privacy.sanitized=true`；SDP `audioLevelOffered=true,audioLevelNegotiated=false`。
- 入站 `packetsLost=0`；`silentConcealedSamples=0`（当前连续谐波/噪声 stimulus 无静音间隙，符合预期）；本次累计 `concealedSamples`：QA-Q3=1722、QA-Q5=569，其余 0（此前一次运行曾见 QA-T2=1830，数值随运行波动）。说明不能只看 `packetsLost`；该基线段按计划在 Phase 3 做至少 3 次标定，本阶段不以单值判失败、不把 `packetsLost=0` 等同完全无隐藏；原始 bundle 保留供分析。
- Chrome 诊断组真实暂停→恢复：连续两次 `diagnosticsFull()` 采样 `elementTransitions` 精确 `pause=1,resume=1`、`windowDelta={pause:1,resume:1}`、首播未计 resume、`firstResumeAt>=firstPauseAt`、当前 paused=0、`lastAbnormalReason='pause'`（历史值）；随后真实导出的 bundle 累计 `pause=1,resume=1` 但自身 `windowDelta={0,0}`（该窗口内无新暂停），`routeCounters={created:2,replaced:0,released:1,active:1,windowDelta:{0,0,0,0}}`（track-ended 释放不计 replaced）；`track=track-1`、`ufrag=<redacted-ice-ufrag>`、无原始 IP/路径/昵称；`productionTouched=false`、`realListening=false`、`unverified` 3 项；真实下载 23,913 B。
- schema 2 兼容：`tests/automation-result.test.mjs` 用仓库内真实 v17 文件 `tests/browser/results/v17-diagnostics-e2e-QA-T1.json` 读取成功，得到 4 条入站流、成员/route/track 别名、无原始 peer/IP/track ID；`missingFields` 显式列出 schema 3 新字段，未把兼容读取当 schema 3 pass；新 sanitized schema 3 bundle 读取 `missingFields=[]`。

## 4. 关键实现口径与限制

1. **“无人共享”口径**：按批准，仅断言无共享 WebAudio 节点/共享活轨/共享活跃 route；预建空 `RTCRtpTransceiver` 记录为 `dormantSendTransceivers`（基线 screen=true, sound=true），不是共享。`dormant[k]` 还要求 `liveTracks[k]==false`，共享中等待观众不算 dormant。严格零 sender 需改 SFU/SDP，未做。
2. **窗口增量依赖多次采样**：第一个 bundle 的 `windowDelta` 为 null；E2E 在测量前预采样一次，Chrome 导出组显式做两次。测试解析时不得把首样本 null 当失败；`windowReset`/`countersReset` 表示累计值重置，不是正常负增量。
3. **`productionTouched`**：应用内按主机名是否为生产站点判定；本地自动化必须 false。E2E 在 localhost 模拟 club 模式但 `productionTouched=false`。生产固定房间与真实公网仍未验证。
4. **`realListening` 恒为 false**：自动化无真人听感；必须保留“自动化通过，真实设备听感待验证”。
5. **隐私**：诊断导出/复制/刷新仅保留别名/合成 fixture 标识（QA-T1 等为测试合成名，不是真实用户名）；peer/route/track 标识、设备标签/ID、IP/候选地址、ICE ufrag、本地路径、token/房间码/密码/私钥均已被清理/别名化。Chrome 验收 summary 仍含本地回环固定地址/端口与测试说明（如 `127.0.0.1`、Chrome 版本号），属于测试环境说明，不含用户/生产信息；机器 artifacts 扫描无 IPv4/IPv6/raw ID。E2E 结果 env 只写 Chrome 版本与文件哈希，不写本机路径；E2E 结果不再保存 raw selfId/trackId/routeId。
6. **E2E 结果格式**：本次 E2E 仍是既有 runner 的专用结果形状（23 项断言 + 详细观测），**尚未**套用统一结果 schema v1；按计划在 Phase 2 重构 runner 时统一为 `soundisle.automation.result` 并输出每轮/每场景统一结果。Node runner 已输出统一结果。
7. **版本状态**：`web-v18-schema3` 仅为候选实现；未创建标签、未发布、未改生产 SFU/Nginx/防火墙/UDP 缓冲；线上仍是 v17。
8. **证据生成方式**：最终证据在 `10c6280` 的隔离干净克隆（分支 `test/web-audio-v18`）中生成；Node/Chrome 结果均记录 `head=10c6280`、`dirty=[]`；E2E 记录 app.js/server 哈希。克隆中的结果文件复制回工作树，哈希见 §3。

## 5. 失败与分流记录

**最终三次运行均 0 失败。** 开发/复审过程中出现的失败均为测试契约同步或采集夹具修正，未改产品音频/SFU/网络行为：

| 现象 | 归类 | 处理 |
|---|---|---|
| 旧 Node 源码契约测试仍匹配 v17 字符串/单行 `onpause` | TEST-CONTRACT（新增诊断字段/格式导致） | 更新源码契约 token 与多行正则；产品 `onpause` 行为未改 |
| E2E 首轮 22/23：本地路由信号断言拿不到 `routeId` | FIXTURE（采集字段漏项） | 在 E2E `routeSignals` 采集补 `routeId` 后重跑；未改断言阈值或产品 |
| Chrome diagnostics 首轮 2 项：仍断言 schema 2、routeSignals 用 QA 名称 | TEST-CONTRACT（schema 3/别名化预期变化） | 更新为 schema 3、成员别名、范围/隐私/transition 断言；重跑 57/57 |
| 复审后 E2E 22/23：要求 compact 入站行带 `trackIdentifier` 验证别名，但 diagCapture 未采集该字段 | FIXTURE（证据采集漏项） | 在 diagCapture inbound 增加 `trackIdentifier` 后重跑 23/23；产品数无问题 |
| Chrome diagnostics 复审后 1 项：断言 `firstSample===true`，但 `readDiagUi()` 打开设置面板会触发脱敏文本异步构建、消耗首样本 | TEST-CONTRACT（实时文本改走脱敏 bundle 的预期变化） | 改为校验序列连续、`secondSample.firstSample=false` 与窗口；首样本 null 语义由单测/E2E 覆盖 |
| `tests/audio-schema3.test.mjs` 脱敏测试把文案 `peerAliases` 误当 peerA；同名 peer 别名验证暴露 nameMap 优先级 bug | TEST-FIXTURE + 真实隐私缺陷 | 修复别名以 peerId 为主键，routeSignals/inbound/peers 名称统一从 idMap 取；新增同名 peer 测试 |
| schema 2 回填与 `missingFields` 断言：`concealmentEvents` 未从 raw 回填、`rtp.sdp` 未列出 | TEST-CONTRACT（结果库实现补齐） | 修复 `readDiagnosticsCompat` raw 字段表与 missing 列表；后续复审进一步补全 |
| `addArtifact` 绝对路径只在 finalize 校验 | TEST-CONTRACT | `createResult`/`addArtifact` 即时校验并报错 |
| 复审发现：导出仍含 peer 派生 track ID/UUID、ICE ufrag；schema 2 兼容输出 raw routeId/trackIdentifier；刷新/复制失败回退未脱敏文本；`validateResult` 可被篡改 gate；`missingFields` 不全；`routesReplaced` 把 track-ended 计入；`windowDelta:null` 占位不计算；`dormant` 误报等待观众的共享；`run-node-tests` 退出码 1 无失败行可误报 pass | 真实隐私/门禁/语义缺陷（全部在 Phase 1 核心内，已修） | 见 §8 修正清单；修复后 Node 74/74、Chrome 458/458、E2E 23/23，证据已重跑 |

- 未出现需要 `INFRA`/`FIXTURE` 重跑才能通过的**产品行为断言**；没有针对单次失败的 SFU/码率/UDP/AEC/AGC/降噪调整。
- 观察项（不计失败）：`concealedSamples` 累计在个别客户端非零（本次 QA-Q3=1722、QA-Q5=569；历史见过 QA-T2=1830），`silentConcealedSamples=0`，`packetsLost=0`；基线隐蔽采样本底需在 Phase 3 用至少 3 次基线标定后再定窗口阈值。
- 无 skip 被计为 pass；Node 报告 0 skip。

## 6. 未验证范围（Phase 1）

- **真实设备听感**：真实耳机/扬声器/蓝牙/声学回声/AGC/降噪听感、真实 USB/HDMI 设备热插拔；本机无蓝牙硬件。**自动化通过，真实设备听感待验证。**
- **生产固定 club 房间/真实公网**：未进入生产房间、未使用生产凭据；v18 未部署，线上仍 v17；真实 5 人网络/真实 SFU 生产行为未验证。
- **真实自动播放策略**：Chrome 验收用 `--autoplay-policy=no-user-gesture-required`，`NotAllowedError` 为故障注入；真实浏览器策略未验证。
- **真实屏幕/系统声音采集与共享**：仅合成/替身路径（Phase 2 继续用测试替身）；真实整屏/游戏/系统声音与真实观看未验证。
- **v17 schema 2 文件**：仅兼容读取；schema 3 新增字段在 v17 文件上缺失，不能作为 schema 3 门禁通过依据。
- **旧版 Chrome/非 Chrome 的 stats 可用性**：schema 3 完整性门禁在 Chrome 159 上验证；其他浏览器/旧版本可能缺少部分规范 stats，需按 missingFields 显式降级，本阶段未验证。
- **Phase 2–5 范围**：五客户端场景矩阵（churn、mic 切换/AudioContext、autoplay、sink、share、route 重建、每轮真实导出）、UDP 损伤 PoC、30 分钟长稳、原生独立共享声音音量/30 分钟 soak/网页-原生互通、发布门禁演练均**不在本报告完成范围内**；Phase 2 已启动，结果另行提交。
- **E2E 形态**：仅本地 SFU + 合成 WAV + headless Chrome（`--mute-audio`）；不是真人听感/真实网络/生产房间。
- **统一结果**：Node 已接入；Chrome/E2E 旧 runner 尚未接入统一 schema（Phase 2）；本阶段 Chrome summary 是既有 sanitized 格式，E2E 是 legacy 专用形状。
- **隐私扫描范围**：`scan-privacy.mjs` 覆盖机器可读证据；Chrome summary.md 为说明性报告，仍包含回环固定地址/测试名与 `127.0.0.1` 说明，不含用户/生产数据。

## 7. 复跑命令（本机）

```powershell
# 在干净提交/干净克隆中执行，以获得 dirty=[]
node scripts/automation/run-node-tests.mjs --out tests/browser/results/phase1/node-tests.json
node scripts/browser/run-audio-acceptance.mjs --group=all
node scripts/e2e/five-client-sfu.mjs --server $env:TEMP\SoundIsle-v18-e2e-server.exe --web-dir site
node scripts/automation/scan-privacy.mjs tests/browser/results/phase1/node-tests.json tests/browser/results/v18-five-client-sfu-e2e.json tests/browser/results/v18-diagnostics-e2e-QA-T1.json --out tests/browser/results/phase1/privacy-scan.json
```

## 8. 独立复审发现与修正（Phase 1 复审）

独立审阅（只读，未改文件）重点核对 schema 3 字段/暂停恢复/隐私/兼容/门禁。确认并修复：

**P0 隐私**
1. v18 bundle 仍保留 peer 派生 track ID（`app.routes[].track.id`、`runtime.selfTrack.id`、`runtime.elements[].trackIds`、`rtp.inbound[].trackIdentifier`、raw rows）与 ICE ufrag；16 个 hex 值可直接还原 peer id。→ 全字段统一 `track-N` 别名、ufrag `<redacted-ice-ufrag>`；Chrome/E2E 断言 raw track/ufrag 不存在。
2. schema 2 兼容输出保留 raw `routeId` 与 `trackIdentifier`。→ 兼容读取器同样按 peerId/route/track 生成别名；真实 v17 文件测试断言无 hex/UUID/peer id 泄漏。
3. 同名昵称导致不同 peer 合并成同一别名。→ 别名以 peerId 为主键；新增同名 peer 测试与 E2E 独立成员断言。
4. 设置面板刷新/复制失败路径使用未脱敏原始文本，可覆盖脱敏文本。→ `renderAudioDiagnostics` 异步走脱敏 bundle；复制失败不复制未脱敏文本；保留中文提示。

**P1 门禁/兼容/语义**
5. `validateResult`/`writeResult` 不校验 gate/summary，篡改 `eligible=true` 可写出。→ 重算校验 gate/summary/clients/rounds/blockers，新增篡改测试。
6. `missingFields` 不完整（新 RTP 字段、transitions 时间戳、routeCounters 字段、liveTracks、sdp 等缺失也不报）。→ 完整 schema 3 清单；缺字段 fixture 测试；真实 v18 bundle 读取 `missingFields=[]`。
7. `routesReplaced` 把 track-ended/移除算作 replace。→ 仅真实替换计数；track-ended 用 `removed`；E2E/Chrome 断言 `replaced=0` 且 `created-released=active`；待 Phase 2 churn 再验证真实替换。
8. `windowDelta:null` 占位不计算后续轮增量；计数倒退无保护。→ 后续轮 null 占位重算；累计倒退输出 null + `windowReset`/`countersReset`；新增测试。
9. `dormantSendTransceivers` 误把“共享已开启但等待观众”报 dormant。→ 结合 `liveTracks`；E2E 基线仍 dormant screen/sound=true。
10. `run-node-tests` 在 `node --test` 退出码 1 但未解析失败行时可能算 pass；无必需/仅可选断言结果状态不明确。→ 退出码不一致记 fail；仅可选断言 → error；verify tests。
11. 隐私规则与 app sanitizer 不一致（缺 secret/headers/access/invite/room、IPv6、带空格路径、track/route/peer ID、ICE ufrag）。→ 扩展 `privacyFindings`、`sanitizeErrorText`、app cleanString，与测试同步；E2E 结果移除 raw selfId/trackId/routeId。

**P2 文档/测试口径**
12. `lastAbnormal*` 为历史值，恢复后仍保留，不能当当前故障；首次播放不计 resume。→ 文档明确；Chrome 断言精确一次 pause/resume、首播 resume=0、`firstResumeAt>=firstPauseAt`，并区分“连续采样窗口增量 1/1”与“导出文件自身窗口增量 0/0”。
13. 隐私扫描把“文案/合成名”误判与真实泄漏混在一起。→ 规则按类型/别名格式收敛，真实 v18 bundle 三文件扫描 0 发现；Chrome 说明文本仍含回环说明（非机器 artifacts）。

修正后重跑结果见 §3；未改音频/SFU/码率/UDP/AEC/AGC/降噪/共享行为。

## 9. 证据清单

- `tests/browser/results/phase1/node-tests.json` — 统一 schema v1 Node 结果（74 项；head 10c6280，dirty=[]）。
- `tests/browser/results/v18-five-client-sfu-e2e.json` — 本地 SFU 五客户端 E2E 结果（23 项；无 raw 页面标识）。
- `tests/browser/results/v18-diagnostics-e2e-QA-T1.json` — 完整 schema 3 脱敏 bundle（track/route/peer 别名、ufrag/IP/路径清理，保留 raw getStats 行）。
- `tests/browser/results/summary.json` / `summary.md` — 最新 Chrome 全量验收汇总（v18-schema3；head 10c6280，dirty=[]）。
- `tests/browser/results/phase1/privacy-scan.json` — 机器证据隐私扫描（3/3 无发现）。
- 历史证据未动：`tests/browser/results/v17-diagnostics-e2e-QA-T1.json`、`five-client-sfu-e2e.json`（v17）。

## 10. 下一步（Phase 2 入口）

Phase 2 按计划重构五客户端 runner：统一结果 schema、WEB-E2E-01–07/11 场景矩阵（加入/离开/开麦停麦/静音、麦克风切换与 AudioContext 恢复、自动播放拦截/解锁、输出设备失效/回退、共享屏幕/停止、route 重建与释放、每轮真实按钮导出），并保留首次失败证据与清理验证。Phase 2 代码与结果必须基于包含 `fa8d44b`/`10c6280` 修正的提交运行；复审前运行不采用。Phase 2 结果、分流与未验证范围另行提交后，才进入 Phase 3。

---

> **零真人测试口径（2027-01-02 最终执行要求，适用于本报告）**
>
> - `humanTest=false`；`realListening=false`；`productionTouched=false`；`productionRoomTouched=false`
> - **自动化通过，真实设备听感待验证**（真实设备听感未验证）；自动化通过不得描述为真人听感通过
> - 真实 WAN、NAT、TURN、蓝牙、USB、AEC、AGC、系统声音采集和物理输出设备未验证
> - 真人测试不属于发布门禁（详见 `docs/automation/ZERO-HUMAN-TEST-POLICY-20270102.md`）
