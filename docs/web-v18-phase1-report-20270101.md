# SoundIsle 网页音频诊断 v18 · Phase 1 结果报告

日期：2027-01-01（北京时间）。分支：`test/web-audio-v18`。候选版本：`web-v18-schema3`（标签/部署均未创建，**未上线**）。基线：线上 `web-v17-diagnostics1`（`5d9422d`）原样保留，本阶段没有部署、没有重启生产服务、没有进入生产房间。

> **结论：Phase 1（诊断 schema 3 + 统一结果基础设施）自动化通过；真实设备听感待验证。** 自动化通过仅指 Node 单测、隔离 headless Chrome 验收和本地真实 SFU 五客户端 E2E；不代表真实耳机/扬声器/蓝牙/声学回声/真实网络/生产固定房间已验收。

## 1. 负责人批准边界的执行情况

| 边界 | 本阶段执行 |
|---|---|
| 无人共享 = 无共享 WebAudio 节点/共享活轨/共享活跃 route；预建空 `RTCRtpTransceiver` 允许并记录 | 诊断新增 `runtime.liveTracks`、`runtime.dormantSendTransceivers`；E2E 断言 `liveTracks={mic:true,screen:false,sound:false}`、`dormant={mic:false,screen:true,sound:true}`、4 条路由全为 mic。未改 SFU/SDP。 |
| 诊断 schema 3 保留 v17 schema 2 兼容读取；新增字段；不保存原始音频/token/房间码/用户名/IP/密码/私钥/本地隐私路径 | 已实现 schema 3 与读取器 `readDiagnosticsCompat`；`tests/automation-result.test.mjs` 用仓库内真实 v17 诊断文件验证兼容读取；导出前应用内脱敏 + Node 侧二次扫描；见 §3、§4。 |
| 失败分流：不靠重跑变绿；只对 INFRA/FIXTURE 有限重跑；不因单次失败改 SFU/码率/UDP/AEC/AGC/降噪；skip 不算 pass；保留首次失败证据 | 本阶段无产品断言失败；所有失败均为新增 schema 3 的测试契约同步（记录于 §5），未改任何产品音频/网络行为，未用重跑掩盖失败。 |
| 每阶段提交结果/分流/未验证再进入下一阶段 | 本报告为 Phase 1 交付物；Phase 2–5 尚未开始。 |
| 自动化客户端不得进入生产固定 club 房间 | 所有运行只连本机回环；E2E 启动临时本地 SFU + 本地静态/WS 门户 + 5 个隔离 Chrome；无生产域名/凭据/房间。 |

## 2. 本阶段交付

### 2.1 应用内诊断（仅诊断，不改音频行为）

- 版本常量：`web-v18-schema3` / 标签“网页音频诊断版 v18-schema3” / 缓存参数 `20270101-schema3`（`site/index.html`、`site/app.js`、`site/style.css`、`scripts/build_web_release.py` 同步；发布脚本默认值已改为 v18、基线 v17，但**未执行发布构建/部署**）。
- bundle：`schema:3`、`kind:'soundisle-web-audio-diagnostics'`、`version/cacheVersion`；保留全部 v17 字段。
- RTP 规范字段：`silentConcealedSamples`、`concealmentEvents`、`jitterBufferDelayAvgMs`、`jitterMs`、`jitterBufferTargetDelay`、`jitterBufferMinimumDelay`、`insertedSamplesForDeceleration`、`removedSamplesForAcceleration`、`totalProcessingDelay`、`totalSamplesDuration`；`rtp.sdp.{audioLevelOffered,audioLevelNegotiated}`。
- 暂停/恢复配对：`runtime.elementTransitions` 与每条 route 的 `elementTransitions`：`pause`、`resume`、`currentlyPaused`、`firstPauseAt`、`firstResumeAt`、`lastAbnormalAt`、`lastAbnormalReason`；首次起播不计为 resume，pause 后再次 playing 才计 resume；异常覆盖 pause/ended/error/play-failed/track-ended。
- 累计 + 窗口增量：每次完整 bundle 生成 `sampling.{sequence,firstSample,previousCapturedAt,capturedAt,windowMs}`；`rtp.inbound[]/outbound[]` 与 `runtime.routeCounters`、`runtime.elementTransitions` 带 `windowDelta`（首样本为 null）。导出/复制/刷新全部走统一构建链，文本从已脱敏 bundle 生成。
- route 计数：`runtime.routeCounters = {created,replaced,released,active,windowDelta}`，`routesReplaced` 表示以 `replace` 语义释放旧 route（含 track-ended 后的重建）；满足 `created - released = active`。
- 范围/未验证：`productionTouched`（本地自动化必须 false）、`realListening=false`、`unverified[3]`（真实听感/音频电平/RTP 生产房间）。
- 脱敏：`diagnosticsSanitizeBundle` 将 peer 名称/ID/route 别名化为 `成员N`，设备标签别名为 `输入设备N/输出设备N`，设备标识与 IP/候选地址替换为 `<redacted-*>`，本地路径替换，敏感键（token/密码/私钥/房间码/cookie 等）删除；不保存原始音频。`privacy` 记录 `sanitized/peerAliases/deviceAliases/ipRedacted/pathsRedacted/rawAudioStored:false/credentialsRedacted`。
- `audioDiagnostics()`/`audioRouteStats()`/文本摘要同步加入 transition 配对、route 计数、新 RTP 字段、`Δ窗口`、范围与未验证说明；保留 v17 文本标签。
- 未改动：音频节点/路由/增益/限幅、播放恢复、抖动缓冲、输出设备逻辑、SFU、码率、UDP、AEC/AGC/降噪、共享逻辑；只有诊断与测试代码改动。

### 2.2 统一结果库与生成器

- `scripts/automation/lib/result.mjs`：结果信封（schemaVersion 1.0 / kind `soundisle.automation.result`）、断言（pass/fail/skip、`required`）、轮次（累计 + 窗口增量，`enrichRoundDeltas`）、失败分流、门禁（必需 skip/fail → blocked/fail；可选 skip → `unverified`，永不算 pass；无必需断言 → error）、`validateResult`、隐私扫描与 `writeResult` 拒写、诊断兼容读取 `readDiagnosticsCompat`（schema 3 直接读取；schema 2 从 raw 回填 `silentConcealedSamples` 等并列出 `missingFields`，返回结果不带原始 PII/IP）。
- `scripts/automation/run-node-tests.mjs`：跑全部 `tests/*.test.mjs`（Node TAP），映射为统一结果 JSON；默认写给 `tests/browser/results/runs/`，本阶段证据写到 `tests/browser/results/phase1/node-tests.json`。
- `scripts/automation/scan-privacy.mjs`：对机器可读证据复用同一隐私规则 + 本机账户名检查；输出清单 JSON，发现即非零退出。
- `docs/automation/`：三份已批准文档（计划/结果格式/失败分流）+ JSON Schema 更新为实施状态；schema 新增 `required`、`counters.routesReplaced`、`countersDelta`、RTP `windowDelta`/新指标、`elementTransitions` 时间戳/`windowDelta`、兼容读取 `compatMode/missingFields/sanitized` 等。
- 新增测试：`tests/audio-schema3.test.mjs`（3 项：源码契约、脱敏、窗口增量）；`tests/automation-result.test.mjs`（7 项：信封/断言门禁/增量/隐私、schema 3 读取、schema 2 兼容、真实 v17 文件兼容）。旧测试按 schema 3 预期同步。

### 2.3 Chrome 验收与本地 SFU E2E 更新

- `tests/browser/suites/diagnostics.mjs`：新增真实暂停→恢复锚点（配对、首次时间、窗口增量、route 计数窗口增量）、schema 3/范围/隐私/未验证/别名/routeSignals 断言；57 项。
- `tests/browser/suites/defaults.mjs`：版本/缓存/标签更新为 v18-schema3；55 项。
- `scripts/e2e/five-client-sfu.mjs`：schema 3/范围/隐私/空 sender/route 计数/transitions/sampling/新 RTP 字段与窗口增量断言；最终导出前预采样以产生窗口增量；默认输出改为 `v18-five-client-sfu-e2e.json` 与 `v18-diagnostics-e2e-QA-T1.json`（v17 历史文件保留不动）；环境不记录本机 Chrome 路径/房间标题；断言 23 项。
- `tests/browser/findings.mjs`、`README.md`、报告标题同步 v18-schema3 口径（明确仍是 v17→v18 诊断增量，不是新音频修复）。

## 3. 运行结果（干净提交 `639e640` 上的三次运行）

| 套件 | 结果 | 证据 | SHA-256 |
|---|---|---|---|
| Node 回归（Node v24.22.3，7 个测试文件） | **71/71 通过**，0 失败/0 skip；`gate.eligible=true`；`runId=run-20270101T100435Z-commit-web.node-639e6402ea9d`，`git.head=639e6402ea9d…`，`dirty=[]` | [node-tests.json](../tests/browser/results/phase1/node-tests.json) | `432ff7b3871dfd4312146b797f3968e8732e7b20ca336fee85bc0b1700604593` |
| 真实无头 Chrome 验收（Chrome 159.0.8154.113；12 组 + 安全） | **458/458 断言通过**（12/12 组），**安全 14/14**；`git.head=639e640`，`dirty=[]`；耗时约 80.4 s | [summary.md](../tests/browser/results/summary.md) / [summary.json](../tests/browser/results/summary.json) | `9a9cc54d00dbeb2a9444ab33c2902b88de9fee2bbf3d8549f87f90df14bfe837`（md）/ `c9f5d3e6eb9f3a17552f430cc309954ad862f92525a478c847e30e3271ea5fc6`（json） |
| 本机真实 SFU 五客户端 E2E（本地 SFU `cbb6562d…`，13,906,432 字节；web `app.js` `c4cb3107…`；5 个隔离 Chrome + fake WAV） | **23/23 通过**，0 失败；5 客户端各 4 条入站流、`routeCounters.created=4/active=4`、`productionTouched=false`、`realListening=false`、别名化 routeSignals | [v18-five-client-sfu-e2e.json](../tests/browser/results/v18-five-client-sfu-e2e.json)；完整 QA-T1 bundle：[v18-diagnostics-e2e-QA-T1.json](../tests/browser/results/v18-diagnostics-e2e-QA-T1.json) | `5c55ef5f13b17ec927478deb5d60597eb85771f8e523b8c490c551465ffed98a`（E2E）/ `f3df68afae63ccabbf6ea1dc86ec3a811ebe84e3f9029ad3d1e3651981c12e94`（bundle） |
| 机器证据隐私扫描（Node 结果 + E2E 结果 + 诊断 bundle） | **3/3 文件无发现**（无 IPv4、本地路径、账户名、敏感键、Bearer/私钥） | [privacy-scan.json](../tests/browser/results/phase1/privacy-scan.json) | `ede1a3dbf2190d9ce9ba29164ac032c4e8e0e1e3058e415f5a4597937317b321` |

分组明细（Chrome）：architecture 13/13、routing 49/49、volume 44/44、lifecycle 66/66、output 27/27、diagnostics 57/57、bitrate 39/39、gate 50/50、defaults 55/55、rejoin 28/28、multi-talker 15/15、five-mics 15/15；Safety 14/14。

E2E 关键实测（每个客户端各 4 条入站 mic 流）：

- 五个客户端 `sampling.sequence=2`、`firstSample=false`，窗口 7.0–35.3 s，窗口增量包数 1423–7163；`routeCounters={created:4,replaced:0,released:0,active:4,windowDelta:{0,0,0,0}}`；`elementTransitions={pause:0,resume:0,windowDelta:{0,0}}`（基线无暂停）；`productionTouched=false`、`realListening=false`、`privacy.sanitized=true`；SDP `audioLevelOffered=true,audioLevelNegotiated=false`。
- 入站 `packetsLost=0`；`silentConcealedSamples=0`（当前连续谐波/噪声 stimulus 无静音间隙，符合预期）；QA-T2 累计 `concealedSamples=1830`（其余 0），未见丢包。该历史/基线现象按计划在 Phase 3 做基线标定，本阶段不以单值判失败、也不把 `packetsLost=0` 等同于完全无隐藏；已保留原始 bundle 供分析。
- Chrome 导出组真实暂停→恢复：`pause=1,resume=1`、首次暂停/恢复时间戳非空、`windowDelta={pause:1,resume:1}`、route 计数窗口增量为 0；导出文件含别名（`成员N`）、设备标签别名、无原始 IP/路径/昵称；`productionTouched=false`、`realListening=false`、`unverified` 3 项。
- schema 2 兼容：`tests/automation-result.test.mjs` 用仓库内真实 v17 文件 `tests/browser/results/v17-diagnostics-e2e-QA-T1.json` 读取成功，得到 4 条入站流、别名、无原始 peer/IP；`missingFields` 显式包含 schema 3 新字段/routeCounters/transitions/scope/sampling/rtp.sdp；未把兼容读取当 schema 3 pass。

## 4. 关键实现口径与限制

1. **“无人共享”口径**：按批准，仅断言无共享 WebAudio 节点/共享活轨/共享活跃 route；预建空 `RTCRtpTransceiver` 记录为 `dormantSendTransceivers`（基线 screen=true, sound=true），不是共享。严格零 sender 需改 SFU/SDP，未做。
2. **窗口增量依赖多次采样**：第一个 bundle 的 `windowDelta` 为 null；E2E 在测量前预采样一次，Chrome 导出组显式做两次。测试解析时不得把首样本 null 当失败。
3. **`productionTouched`**：应用内按主机名是否为生产站点判定；本地自动化必须为 false。E2E 在 localhost 模拟 club 模式但 `productionTouched=false`。生产固定房间与真实公网仍未验证。
4. **`realListening` 恒为 false**：自动化无真人听感；必须保留“自动化通过，真实设备听感待验证”。
5. **隐私**：诊断导出仅保留别名/合成 fixture 标识（QA-T1 等为测试合成名，不是真实用户名）；设备标签/ID、IP/候选地址、本地路径、token/房间码/密码/私钥等已去除。Chrome 验收 summary 仍含本地回环固定地址/端口与测试说明（如 `127.0.0.1`、Chrome 版本号），属于测试环境说明，不含用户/生产信息；机器 artifacts 扫描无 IPv4。E2E 结果 env 只写 Chrome 版本与文件哈希，不写本机路径。
6. **E2E 结果格式**：本次 E2E 仍是既有 runner 的专用结果形状（23 项断言 + 详细观测），**尚未**套用统一结果 schema v1；按计划在 Phase 2 重构 runner 时统一为 `soundisle.automation.result` 并输出每轮/每场景统一结果。Node runner 已输出统一结果。
7. **版本状态**：`web-v18-schema3` 仅为候选实现；未创建标签、未发布、未改生产 SFU/Nginx/防火墙/UDP 缓冲；线上仍是 v17。

## 5. 失败与分流记录

**最终三次运行均 0 失败。** 开发过程中因 schema 3 预期变化出现的测试契约失败，均为测试侧同步，未改产品音频/SFU/网络行为：

| 现象 | 归类 | 处理 |
|---|---|---|
| 旧 Node 源码契约测试仍匹配 v17 字符串/单行 `onpause` | TEST-CONTRACT（新增诊断字段/格式导致） | 更新源码契约 token 与多行正则；产品 `onpause` 行为未改 |
| E2E 首轮 22/23：本地路由信号断言拿不到 `routeId` | FIXTURE（采集字段漏项） | 在 E2E `routeSignals` 采集补 `routeId` 后重跑；未改断言阈值或产品 |
| Chrome diagnostics 首轮 2 项：仍断言 schema 2、routeSignals 用 QA 名称 | TEST-CONTRACT（schema 3/别名化预期变化） | 更新为 schema 3、成员别名、范围/隐私/transition 断言；重跑 57/57 |
| `tests/audio-schema3.test.mjs` 脱敏测试把文案 `peerAliases` 误当 peerA | TEST-FIXTURE | 精确匹配值/键，非产品脱敏缺陷 |
| schema 2 回填与 `missingFields` 断言：`concealmentEvents` 未从 raw 回填、`rtp.sdp` 未列出 | TEST-CONTRACT（结果库实现补齐） | 修复 `readDiagnosticsCompat` 的 raw 字段表与 missing 列表 |
| `addArtifact` 绝对路径只在 finalize 校验 | TEST-CONTRACT | `createResult`/`addArtifact` 即时校验并报错 |

- 未出现需要 `INFRA`/`FIXTURE` 重跑才能通过的**产品行为断言**；没有针对单次失败的 SFU/码率/UDP/AEC/AGC/降噪调整。
- 观察项（不计失败）：QA-T2 `concealedSamples=1830`、`silentConcealedSamples=0`；基线隐蔽采样本底需在 Phase 3 用至少 3 次基线标定后再定窗口阈值。
- 无 skip 被计为 pass；Node 报告 0 skip。

## 6. 未验证范围（Phase 1）

- **真实设备听感**：真实耳机/扬声器/蓝牙/声学回声/AGC/降噪听感、真实 USB/HDMI 设备热插拔；本机无蓝牙硬件。**自动化通过，真实设备听感待验证。**
- **生产固定 club 房间/真实公网**：未进入生产房间、未使用生产凭据；v18 未部署，线上仍 v17；真实 5 人网络/真实 SFU 生产行为未验证。
- **真实自动播放策略**：Chrome 验收用 `--autoplay-policy=no-user-gesture-required`，`NotAllowedError` 为故障注入；真实浏览器策略未验证。
- **真实屏幕/系统声音采集与共享**：仅合成/替身路径（Phase 2 继续用测试替身）；真实整屏/游戏/系统声音与真实观看未验证。
- **v17 schema 2 文件**：仅兼容读取；schema 3 新增字段在 v17 文件上缺失，不能作为 schema 3 门禁通过依据。
- **Phase 2–5 范围**：五客户端场景矩阵（churn、mic 切换/AudioContext、autoplay、sink、share、route 重建、每轮真实导出）、UDP 损伤 PoC、30 分钟长稳、原生独立共享声音音量/30 分钟 soak/网页-原生互通、发布门禁演练均**尚未执行**；本阶段未宣称完成。
- **E2E 形态**：仅本地 SFU + 合成 WAV + headless Chrome（`--mute-audio`）；不是真人听感/真实网络/生产房间。
- **统一结果**：Node 已接入；Chrome/E2E 旧 runner 尚未接入统一 schema（Phase 2）；本阶段 Chrome summary 是既有 sanitized 格式。

## 7. 复跑命令（本机）

```powershell
# Node 统一结果（当前工作树需干净以获得 dirty=[]）
node scripts/automation/run-node-tests.mjs --out tests/browser/results/phase1/node-tests.json
# 全部 12 组真实无头 Chrome（会改写 summary.*）
node scripts/browser/run-audio-acceptance.mjs --group=all
# 本地真实 SFU 五客户端 E2E（临时本地 SFU；需先构建，见文件头）
node scripts/e2e/five-client-sfu.mjs --server $env:TEMP\SoundIsle-v18-e2e-server.exe --web-dir site
# 隐私扫描
node scripts/automation/scan-privacy.mjs tests/browser/results/phase1/node-tests.json tests/browser/results/v18-five-client-sfu-e2e.json tests/browser/results/v18-diagnostics-e2e-QA-T1.json
```

## 8. 证据清单

- `tests/browser/results/phase1/node-tests.json` — 统一 schema v1 Node 结果（71 项）。
- `tests/browser/results/v18-five-client-sfu-e2e.json` — 本地 SFU 五客户端 E2E 结果（23 项，含每客户端诊断摘要）。
- `tests/browser/results/v18-diagnostics-e2e-QA-T1.json` — 完整 schema 3 脱敏 bundle（含原始 getStats 行，别名/IP 脱敏）。
- `tests/browser/results/summary.json` / `summary.md` — 最新 Chrome 验收汇总（v18-schema3；由干净提交运行生成）。
- `tests/browser/results/phase1/privacy-scan.json` — 隐私扫描结果。
- 历史证据未动：`tests/browser/results/v17-diagnostics-e2e-QA-T1.json`、`five-client-sfu-e2e.json`（v17）保留。

## 9. 下一步（Phase 2 入口）

Phase 2 按计划重构五客户端 runner：统一结果 schema、WEB-E2E-01–07/11 场景矩阵（加入/离开/开麦停麦/静音、麦克风切换与 AudioContext 恢复、自动播放拦截/解锁、输出设备失效/回退、共享屏幕/停止、route 重建与释放、每轮真实按钮导出），并保留首次失败证据与清理验证。进入 Phase 2 前，本报告的结果/分流/未验证范围作为门禁输入。
