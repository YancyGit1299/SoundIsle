# SoundIsle 网页音频诊断 v18 · Phase 2 结果报告（五客户端本地 SFU 场景矩阵）

日期：2027-01-01（北京时间）。分支：`test/web-audio-v18`。候选版本：`web-v18-schema3`（**未创建标签、未部署**）；线上仍为 v17，本阶段未触碰生产 SFU/Nginx/部署/生产房间。

> **结论：Phase 2（WEB-E2E-01–07、11 五客户端本地 SFU 场景矩阵）自动化通过（8/8 场景、507/507 断言、45 轮、226 次真实诊断导出）；真实设备听感待验证。** 自动化通过仅指本地真实 SFU + 隔离 headless Chrome + 合成 WAV/测试替身；不代表真实耳机/扬声器/蓝牙/声学回声/真实网络/生产固定房间已验收。

**基线与提交说明：** 本阶段在 Phase 1 复审修正提交 `bff2739` 之上开发；最终 8 个场景结果均在当前工作树（`git.head=bff27392dbaa…`，`dirty` 9 个 Phase 2 新增路径）上取得，结果内如实记录。本报告与 Phase 2 代码/证据随后由 lead 提交；**发布门禁（Phase 5）必须在干净 commit 上以 `--tier release` 重新运行全部场景**。Phase 2 **未修改** `site/*`、结果库、SFU、生产服务、码率、UDP/AEC/AGC/降噪；所有新增/修改限定在测试 harness、场景脚本、测试、文档与结果证据。

## 1. 本阶段交付

| 交付 | 说明 |
|---|---|
| `scripts/e2e/lib/five-client-harness.mjs` | 可复用五客户端 harness：隔离 `--club` SFU + 回环前门 + 5 个隔离 headless Chrome；统一 schema v1 结果；每轮测量（Graph/RTP/Context/Transitions/Route 计数/Master RMS/routeSignals）；真实 `#audioDiagExport`/`#audioDiagCopy` 按钮（CDP trusted click、Chrome 下载、解析、脱敏校验）；首失败证据（清理前落盘）；宿主 RAM/CPU 启动前门禁；SFU stderr 时间窗分类；GC/端口/进程/临时目录清理。 |
| `scripts/e2e/lib/fake-audio.mjs` | 确定性 180s PCM16 mono 48k WAV（谐波说话者 + 低幅噪声近静音开麦）。 |
| `scripts/e2e/lib/diagnostics-contract.mjs` | 纯函数导出契约：schema 3 元数据/必需字段/文本段/v17 字段兼容/隐私别名/track-N/ICE ufrag/设备/IP/路径、实时 `diagnosticsFull()` + raw `getStats()` 交叉核对。 |
| `scripts/e2e/lib/round-checks.mjs` | 每轮通用检查（WEB-GRAPH/PLAY/RTP/SIG）+ 释放检查（WEB-RES）；阈值与标定来源。 |
| `scripts/e2e/scenarios/WEB-E2E-01,02,03,04,05,06,07,11.mjs` | 8 个场景（见 §3）；01–07/11；02–06 由 phase2-actions 实现，`scenarios/lib/` 为页面/动作/轮次验证辅助。 |
| `scripts/e2e/five-client-scenarios.mjs` | CLI/runner：自动发现场景、每场景独立 harness、宿主前门禁、聚合 summary；`--scenario`/`--all`/`--list`、`--min-free-mem-mb`/`--max-cpu-pct`/`--no-host-gate`。 |
| `scripts/e2e/aggregate-phase2-results.mjs` | 独立聚合器：扫描已完成结果生成隐私安全 `summary*.json`。 |
| `scripts/e2e/chrome-audioworklet-gc-probe.mjs` | 最小非应用页面探针，证明 Chrome 159 对已关闭 AudioWorklet 输入 AudioContext 包装对象的堆保留（见 §4）。 |
| `tests/five-client-harness.test.mjs` | 7 个纯函数 Node 测试（WAV 确定性、别名、清理、GC 判据、契约常量、阈值来源）；Node 总数 81。 |
| `docs/automation/PHASE2-FIVE-CLIENT-HARNESS-20270101.md`、`PHASE2-CORE-RESULTS-20270101.md` | Harness API、场景扩展约定、阈值/失败分流/宿主门禁/Chrome 行为说明；core 场景详细结果与证据哈希。 |

## 2. 最终运行结果（当前工作树；健康宿主）

`Node 24.22.3`，Chrome 159.0.8154.113，本地临时 `--club` SFU（`cbb6562d…`），5 个隔离 headless Chrome，合成 WAV。8 个场景按 `--scenario` 逐个独占端口运行（host free RAM 6–8 GB，CPU 10–43%）；每个场景内每轮对每个在场客户端真实点击导出。

| 场景 | 结果 | 轮数 | 真实导出 | 耗时 | 结果 SHA-256（前 16 位） | 关键覆盖 |
|---|---|---:|---:|---:|---|---|
| WEB-E2E-01 基线 | **PASS 61/61** | 4（R01–R03 baseline + R04 after-release） | 20 | 94.9s | `1db35a6e5680708b` | 5 麦全开、2 说话 3 近静音、无共享、全员 200%；每轮 Graph/RTP/Context/Transitions/Route 计数/Master RMS/routeSignals；每轮真实导出；最终释放/GC |
| WEB-E2E-02 动作矩阵 | **PASS 77/77** | 9（R01–R08 + R90） | 44 | 219.8s | `4b9efc137103c2f2` | Q5 真实 leave→rejoin、T1 `#mic` 开/关（成员静音语义）、Q4 `#deaf` 开/关、真实成员音量滑杆 200→100→0→200、侧录 200% 恢复、最终 GC/释放 |
| WEB-E2E-03 恢复矩阵 | **PASS 57/57** | 6（R01–R05 + R90） | 32（含 2 次 suspend 期间导出） | 173.2s | `e640756208ea0eab` | 2 次真实 `#inDevice` 路径 + 合成采集替身（440/660Hz，延迟 400ms 起音避开 gate 校准）；旧 track/processor 释放、`replaceTrack`、输入 ctx 复用、观察方 0 路由重建；2 次真实输出 `AudioContext.suspend()`（pending/reject resume，时钟冻结、期间真实导出、恢复 RMS）；2 次 Q5 leave→rejoin 重建输入 ctx + `gate.js` addModule、观察方仅重建 1 路 |
| WEB-E2E-04 自动播放故障 | **PASS 54/54** | 6（R01–R05 + R90） | 30 | 140.3s | `2068af674e408533` | 单/多锚点注入 `play()` NotAllowedError → `autoplay-blocked`、`#unlock` 可见、trusted CDP 点击解锁、pause/resume 1/1 与 3/3、其它客户端不受影响、无重建、恢复 RMS；注入拦截不静默 WebAudio 路由的事实如实记录（真实静音由 03 suspend 覆盖） |
| WEB-E2E-05 输出设备故障 | **PASS 79/79** | 7（R01–R06 + R90） | 35 | 159.8s | `8d6293ecdbd96b24` | Chrome Fake Audio Output 真实 `setSinkId` 基线；注入 NotFoundError 拒绝→回退默认（可听、toast/sinkEvents/sinkError）；恢复/重选；隐藏设备 + 合成 `devicechange`→回退；恢复/重选；重置默认；GC/释放。明确非物理设备 |
| WEB-E2E-06 共享屏幕/声音 | **PASS 56/56** | 6（R01–R05 + R90） | 30 | 168.2s | `74bbaee7cc50daa8` | 2 次真实 `#screen` 路径 + 测试显示捕获（canvas + 合成音轨）；远处真实 watch；发送端视频编码帧 / 观看端解码帧；共享声音路由 100→50→静音→取消→100（仅共享声音变，语音独立）；停止共享 sender 停止证明、路由 5→4、轨/节点/状态清理；无共享阶段无共享活轨；最终 GC/释放 |
| WEB-E2E-07 路由重建/释放 | **PASS 78/78** | 5（R01–R05） | 25 | 110.3s | `e0fdb5f4d4abe173` | QA-Q5 真实 leave（其余 4 客户端 routes 4/0/1/3、sources 4/1、elements 4/1）→ rejoin（routes 5/1/4、恰 1 新入站 SSRC + 其余 3 流延续；Q5 4/4 新 SSRC；输出 create/close 2/1）→ 稳定（无增长/别名一致）→ 全员 leave + GC + 25 次导出 |
| WEB-E2E-11 导出契约 | **PASS 45/45** | 2（R01 + R02 after-release） | 10 + 5 次真实复制 | 53.8s | `35d7a99df3b666e7` | 5 客户端真实点击导出→下载→解析；schema 3/kind/version/cache、必需字段+文本段、v17 字段超集 + `readDiagnosticsCompat`（schema3 missing=0、真实 v17 文件 compatMode=true）、live/raw 交叉核对、按钮恢复、隐私 toast、隐私别名/track-N/ICE ufrag、5/5 复制（含剪贴板读回）、释放后再导出 0 路由/closed |

**合计：8/8 场景 PASS，507/507 断言（0 fail / 0 skip），45 轮，226 个真实 schema 3 诊断 artifact，0 fallback。** 每个结果 `gate.eligible=true`、`productionTouched=false`、`realListening=false`、含 `unverified[]`、`git.head=bff27392dbaa…`、`git.dirty` 如实列出未提交 Phase 2 文件。

**其他验证：**
- Node 回归 **81/81 PASS**（原 74 + 新增 harness 7），见 `tests/browser/results/phase2/node-tests.json`（SHA-256 `b5f0211505821b4e…`，25,375 B）。
- 聚合 `summary.json`：8/8、507/507（SHA-256 `1560ca0944935776bd173d3a4f9844c5dab67177abc3e1991a6d3c951b0fdd54`，12,781 B）；`summary-core.json` 3/3、184/184。
- 隐私扫描：**238 个文件 0 发现**（8 结果 + 226 诊断 artifact + node-tests + probe + 聚合等；新规则覆盖 IPv4/IPv6、本地路径、账户名、敏感键、Bearer/私钥、raw peer/route/track ID、ICE ufrag）；`privacy-scan.json` SHA-256 `f05e37de8a5b7ecb…`（43,655 B）。
- 诊断 artifact 全部 `WEB-E2E-<id>-<round>-QA-<client>.json` 命名；原始下载的现场文件不单独保存；历史中断日志 `logs/WEB-E2E-04-run1-interrupted.log`（19:12 用户游戏/音频事件导致的中断，已扫描无 IPv4/路径/用户名）作为过程证据保留。

## 3. 场景与断言覆盖要点

- **每轮每客户端（checkBaselineRound / verifyRound）**：`WEB-GRAPH-001` 每远端音轨恰 1 个活跃路由 Source、无重复/无 speechMeter Source、Analyser 同上下文复用；`WEB-GRAPH-002` 整房 Source 计数（路由 + 1 本机采集；无 MediaElementSource/远端 MediaDestination/自家轨二次 Source）；`WEB-GRAPH-003` 无共享时无共享活轨/节点，空 sender 记 `dormantSendTransceivers`；`WEB-GRAPH-004` route/DOM 锚点/created-released=active 对账；`WEB-GRAPH-005` 全员 200%（targetGain=2、GainNode≈2、锚点 muted+playing）；`WEB-PLAY-001` 输入/输出 running、元素全部 playing、transitions 0/0、无 playFailure/sinkError；`WEB-RTP-001..003` 入站逐流 schema 3 字段、别名、packetsLost=0、窗口增量增长、出站 mic 32kbps/空 sender 0 包、jitter/JB 记录与 sanity；`WEB-SIG-001/002` 20×150ms master RMS、0 静默窗口、peak<1.0、说话者/近静音路由 RMS 与 speaking 计数、别名 routeSignals；`WEB-DIAG-010` 每轮真实按钮导出契约（元数据、必需字段、文本、实时/raw 交叉、隐私、按钮恢复、toast）。
- **释放判据**：最终全员 leave 后 0 个非 closed 应用 AudioContext、0 个存活 route Source/Gain/WaveShaper/Compressor/AudioDestination、0 DOM 锚点/路由/routeSignals；`appSourcesAlive/appGainsAlive=0`；宿主端口/进程/临时目录清理。Chrome 159 对已关闭 AudioWorklet 输入上下文包装对象的堆保留由最小非应用探针证明（`Oscillator→destination` 无 worklet 时 GC 后 0；带 AudioWorkletNode 的 closed ctx 保留 AudioContext=1/WorkletNode=1/MediaStreamDestination=1/Analyser=1）。因此释放门禁允许“已关闭的 worklet 输入上下文包装对象 + 输入 destination ≤ 已创建输入上下文数”，同时坚持 0 非 closed 上下文与 0 路由/输出链/DOM 残留；`knownBrowserRetention` 与 `unverified: chrome-audioworklet-gc-retention` 写入结果。
- **07 重建证明**：不以 SFU 的稳定 `<peerId>-mic` track id 变化为判据，而用入站 RTP SSRC 集合：R02→R03 其余 4 客户端保留 3 个原 SSRC + 恰 1 个新 SSRC；Q5 重进后 4 个 SSRC 与 R01 全不同；R04 无新 SSRC；计数与别名独立验证。
- **11 导出契约**：真实 `/audioDiagExport` 点击 + Chrome 下载 + 解析；真实 `/audioDiagCopy` 复制与剪贴板读回；`readDiagnosticsCompat` 对 schema3 结果 `missingFields=[]`，对真实 v17 文件 `compatMode=true` 且列出缺失字段；原始下载 bundle 无 QA 名/IP/路径/敏感键/raw track/route/peer ID/ufrag。每场景导出还对 `productionTouched=false/realListening=false` 与 unverified 做断言。

## 4. 失败、分流与场景/夹具修正（均无产品行为改动）

最终 8 场景 0 失败。开发/复跑过程中的失败均为以下类别，未改 `site/*`、结果库、SFU、码率、UDP/AEC/AGC/降噪：

| 类别 | 现象 | 处理 |
|---|---|---|
| **INFRA/HOST-LOAD** | 共享机运行 `DeltaForceClient-Win64-Shipping`（3.4–4.7GB）+ Memory Compression，使 free RAM 105–560MB、CPU 76–96%；出现 fake-WAV talker 静音、halo 超时、concealment/jitter 暴增、R01 语音全静默 | 未放宽音频断言、未杀用户游戏/音频设置；增加宿主启动前门禁（默认 free<900MB 或 CPU>85% 不启动，不覆盖旧结果）与结果内 `environment.host`；等待宿主恢复后全部重跑通过。03 的 R01 静默经失败 bundle 证明为合成音尚未安装前的 fake-WAV 被饿死；07/11 多次 SIG/RTP 失败同因 |
| **TEST-CONTRACT / 导出契约** | 首样本窗口 emitted=0 时 `windowDelta.jitterBufferDelayAvgMs` 为 null；v17 字段超集/缺失字段；按钮恢复/剪贴板文本 | 契约按结果格式 §7.4 允许该窗口均值 null；非产品/导出缺陷 |
| **FIXTURE / harness** | SFU stderr 启动 TLS EOF、leave 时 Pion `ice ERROR: … closed pipe`；`parseLogMs` 正则 `^` 锚定导致带前缀日志时间戳解析为 null，误报 02；曾把含 loopback IPv4 的原始 stderr 行写入 `environment.sfuStderrObservations.expectedMatched` 导致隐私校验拒绝 | 只存模式计数，原始 stderr 不入结果；TLS EOF 仅启动探测窗、Pion closed-pipe 仅记录到的 `#leave` 窗口（整秒时间戳，±3s）；去掉 `^` 锚定；中途 ICE 错误仍失败；修复后 01/07/11/02 均通过且 `writeResult` 隐私校验通过 |
| **Chrome 159 已知保留** | GC 后 `appAudioContexts=1`/输入 destination/analyser 残留 | 最小非应用页面探针证明是 AudioWorklet 包装保留；释放门禁改为 0 非 closed + 0 路由/输出链/DOM + closed worklet 包装 ≤ 输入上下文数；未改产品输入链/AudioWorklet |
| **TEST-EXPECTATION** | 顺序 leave 时最后离开者无 `leave` endReason（仅 `member-left`）；自轨 trackSourceMap 计为 0；`p.audioRoutes.mic.reason` 不存在（分类 reason 在 `audioDiagnostics().routes`）；成员静音时 routeMeasures 仅 tap `p.mic` 的轨；`rmsDb=null` 当 rms=0；04 R05 pauseDelta 期望 2（新暂停在 R04）；06 停止共享后 sound outbound 行保留 active 但 packets 冻结；03 合成音 t=0 被 gate 30ms 噪声底校准学成环境噪声 → 门锁死；suspend 后未释放 master tap | 均改为场景/夹具真实语义：最后 leaver 接受 `{leave,member-left,removed,track-ended}` 且至少 1 个 leave；自轨/成员静音轨按实际 tap 规则过滤；用 `audioDiagnostics()` 分类 reason；停止共享用两次 post-stop sender 采样证明 packets 冻结/行消失；合成音延迟 400ms 起音（保持 gate 真实行为，记录 `onsetDelayMs=400` 与原因）；suspend 后 `releaseMaster()`。无产品阈值/行为改动 |
| **07 重建/释放判据** | 稳定 track id 复用导致“活跃 Source=1”误计旧记录；按别名映射 SSRC 导致错误；recentRoutes 需 fixture 名 | 活跃 Source 仅计 live 记录；重建用入站 SSRC 集合；`graph.recentRoutes` 用含 QA-* 的释放历史（别名版仍在 diagnostics） |
| **阈值标定（测试包络，非产品）** | 监听者 Q3/Q4/Q5 同时听两位 talker，非线性 limiter 使 master RMS 在合成轮/动作轮可 ~±20% 波动；03 synth 轮上限 ±25%；T1/T2 保持 ±15%；R01 基线包络不变 | 02 动作轮 Q3/Q4/Q5 用 0.72–1.38× R01、03 synth 轮 1.25× 上限并写入 criteria/provenance；可听下限、0 静默窗口、peak<1.0、重建/资源/导出断言均未放宽。residual：04/05/06 用 ±15%，未来 R01 偏低时可能需标定（TRIAGE-EXPECTATION），不视为产品缺陷 |

**未发现产品行为缺陷**；8 个场景最终全部通过。两场真实浏览器全量验收（Phase 1 Chrome 458/458 + Node 74/74）与本阶段 Node 81/81 均通过。

## 5. 未验证范围（Phase 2）

- **真实设备听感**：真实耳机/扬声器/蓝牙/声学回声/AGC/降噪听感；真实 USB/HDMI 热插拔。**自动化通过，真实设备听感待验证。**
- **真实自动播放策略**：04 为 headless `--autoplay-policy=no-user-gesture-required` + 注入 `NotAllowedError`；真实浏览器策略/真实拦截未验证；注入 play 拦截**不会**使 WebAudio 路由静音（已如实记录），真实静音覆盖来自 03 的真实 `AudioContext.suspend()`。
- **物理输出设备**：05 使用 Chrome Fake Audio Output + 注入 setSinkId 拒绝/设备消失；真实蓝牙/USB/HDMI 输出失效与物理 devicechange 未验证。
- **真实屏幕/系统声音采集与观看**：06 用 canvas 合成视频 + WebAudio 合成声轨 + 假 `getDisplayMedia`；真实整屏/游戏/系统声音采集、硬件编解码、真实观看体验未验证；协商 codec 按 join 时真实 transceiver 记录，未宣称特定硬件解码。
- **真实麦克风硬件切换**：03 用合成采集提供器（440/660Hz，延迟起音）经真实 `#inDevice`/replaceTrack/输入上下文重建路径；真实 USB/蓝牙/内置麦克风硬件切换与真实输入 AudioWorklet 链未验证。
- **剪贴板跨应用**：11 的复制/读回在 headless Chrome 内；真实桌面剪贴板与其他应用粘贴未验证。
- **真实网络/生产固定 club 房间**：未进入生产房间、未使用生产凭据；`productionTouched=false`、`realListening=false`；本地回环 SFU/合成 WAV/QA-* 合成成员/`--mute-audio`，不是真人听感。
- **基线 jitter/JB/concealed 包络**：仅记录与 sanity 上限；Phase 3 需 ≥3 次基线标定后再定隐藏阈值，不把 Phase 1 历史 concealed 值写死为 0。
- **Chrome 159 AudioWorklet 堆保留**：通过最小探针解释并写入 `unverified`；不是产品泄漏修复；其他 Chrome 版本行为未验证。
- **结果绑定 dirty 工作树**：本阶段结果在 HEAD `bff2739` + 未提交 Phase 2 文件上取得；发布门禁必须在干净提交上重跑（`--tier release`）。
- **Phase 3–5**：30 分钟网页长稳、UDP 损伤 PoC（WEB-E2E-08–10）、原生独立共享声音音量、原生 fake device/engine 长稳、网页-原生互通、发布门禁演练均不在本阶段完成范围。

## 6. 证据清单与复跑命令

**结果**（`tests/browser/results/phase2/`）：`WEB-E2E-01.json` … `WEB-E2E-07.json`、`WEB-E2E-11.json`、`summary.json`、`summary-core.json`、`node-tests.json`、`privacy-scan.json`、`chrome-audioworklet-gc-probe.json`、`diagnostics/`（226 个脱敏 schema 3 bundle，约 16.4 MB）、`logs/WEB-E2E-04-run1-interrupted.log`。

| 文件 | SHA-256 |
|---|---|
| WEB-E2E-01.json | `1db35a6e5680708b485987c83d361a8bc48a4bb28026e0159e56579f66538d8c` |
| WEB-E2E-02.json | `4b9efc137103c2f267ec3af33295c156bb54aff99a67f264498e3597c89c9ebf` |
| WEB-E2E-03.json | `e640756208ea0eab4567f49c423bfc9505ad9f99cf57ec257ecc04ea77d81fd1` |
| WEB-E2E-04.json | `2068af674e408533e6837dba21f33a0cdf37a0b56a413b186f93e43e428cf7d5` |
| WEB-E2E-05.json | `8d6293ecdbd96b24ed58b875f3231c5836c653523e578ed782701f44fc3e0439` |
| WEB-E2E-06.json | `74bbaee7cc50daa8045d2fd48c8a0354c8732a736abdb9c4e90b1ec1a77d480f` |
| WEB-E2E-07.json | `e0fdb5f4d4abe173b503c09012e60d3cc9181fe4664e67e646e867095f5c8e69` |
| WEB-E2E-11.json | `35d7a99df3b666e7c97628a3dc1dfef7c619f0927fca65a68c9d7bfe779dd029` |
| summary.json | `1560ca0944935776bd173d3a4f9844c5dab67177abc3e1991a6d3c951b0fdd54` |
| node-tests.json | `b5f0211505821b4ea64e31f59ea39eb5da9fb9744dc3663142796ef671fd93cf` |
| privacy-scan.json | `f05e37de8a5b7ecb7eb899be69177ec8d889af95f0e856213e87f2fc5e4a608b` |
| chrome-audioworklet-gc-probe.json | `528ae6a8cbe831a916f010e72c8b34fb796b4838473a56663dba7f3a6ffa875b` |
| summary-core.json | `e26721d33033cc840feb23898786d370b16025ed6135eeb5af8cd54e2e65c210` |

**复跑命令**（当前树；发布门禁需干净提交）：
```powershell
node scripts/e2e/five-client-scenarios.mjs --all --min-free-mem-mb 900 --max-cpu-pct 92
node scripts/e2e/five-client-scenarios.mjs --scenario WEB-E2E-07 --min-free-mem-mb 900 --max-cpu-pct 92
node scripts/automation/run-node-tests.mjs --out tests/browser/results/phase2/node-tests.json
node scripts/e2e/aggregate-phase2-results.mjs --out tests/browser/results/phase2/summary.json
node scripts/automation/scan-privacy.mjs <results + diagnostics + node-tests + probe> --out tests/browser/results/phase2/privacy-scan.json
```
（`--all` 逐个场景独占端口；不要与别的音频测试并行；宿主 free RAM <~1GB 时 harness 会标记 INFRA/HOST-LOAD 而不覆盖旧结果。）

## 7. 下一步（Phase 3 入口）

Phase 3 在 Phase 2 基础上实现：测试专用 WS/SDP/ICE 候选改写 + 本机逐客户端 UDP relay PoC（延迟/丢包/乱序/抖动、ICE/DTLS/STUN 透传、自动清理，不改生产 SFU/UDP）；WEB-E2E-08/09/10（全链路损伤、单观众下行丢包、单发布者上行损伤）；以及 WEB-SMOKE-MINI / WEB-SOAK-30M（30 分钟长稳与资源趋势）。Phase 3 结果、分流与未验证范围另行提交后进入 Phase 4。

---

> **零真人测试口径（2027-01-02 最终执行要求，适用于本报告）**
>
> - `humanTest=false`；`realListening=false`；`productionTouched=false`；`productionRoomTouched=false`
> - **自动化通过，真实设备听感待验证**（真实设备听感未验证）；自动化通过不得描述为真人听感通过
> - 真实 WAN、NAT、TURN、蓝牙、USB、AEC、AGC、系统声音采集和物理输出设备未验证
> - 真人测试不属于发布门禁（详见 `docs/automation/ZERO-HUMAN-TEST-POLICY-20270102.md`）
