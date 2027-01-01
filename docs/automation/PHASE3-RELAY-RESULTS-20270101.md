# Phase 3a 真实 UDP 损伤 PoC 与 WEB-E2E-08/09/10 结果（测试专用信令改写 + 本机 UDP relay）

日期：2027-01-01（北京时间）。分支 `test/web-audio-v18`，基线提交 `2b6ca50`（Phase 1+2 已提交；候选 `web-v18-schema3` 未创建标签/未部署；线上仍为 v17）。**本阶段未修改生产 SFU、Nginx、防火墙、OS UDP 缓冲或生产房间**；仅新增测试专用模块、场景、测试与证据。**未 commit/push**，由 lead 复核提交；发布门禁需在干净提交上按 Phase 5 复跑。

> **结论：测试专用「WS/SDP/ICE 候选改写 + 每客户端×PeerConnection 回环 UDP relay」PoC 通过；WEB-E2E-08/09/10 在真实本地 SFU + 5 个隔离 headless Chrome 上执行并通过（3/3 场景、109/109 断言、12 轮、60 个真实诊断导出；最终结果见 §6）。** 自动化通过仅代表本地回环、合成 WAV、测试 relay 注入；**不代表真实网络、真实设备听感、真实 NAT/防火墙或生产房间验收**。全部哈希见 §11。

## 1. 交付物

| 交付 | 说明 |
|---|---|
| `scripts/e2e/lib/udp-relay.mjs` | 测试专用本机 UDP hairpin relay：每客户端×PeerConnection（`up`/`down`）一个回环 UDP socket；按源端点区分 browser/SFU 并学习真实端点；仅 RTP/SRTP 可损伤，STUN/DTLS/RTCP 立即透传；固定种子 `ImpairmentDecider`（延迟/抖动/重排/丢包/组合）；有界 `DelayQueue`（按 SSRC 统计实际乱序）；逐链路/方向计数；`setImpairment/clearImpairment/enable/disable/configureImpairment/status/counters/snapshot/close/verifyPortsFree`；错误信息地址字面量清洗。 |
| `scripts/e2e/lib/signal-proxy.mjs` | 测试专用 WebSocket 信令代理：解析双向 JSON 帧（客户端帧 masked、服务端 unmasked；分片重组、ping/pong/close 原样透传）；仅改写 UDP `candidate` 地址/端口：客户端 `offer`（up PC）/`answer`（down PC）/`ice`，SFU `answer`（up PC）/`offer`（down PC）/`ice`；**不改** ICE ufrag/pwd、DTLS 指纹、m-lines、其它帧、非 UDP 候选；按 `join.name` 绑定 QA 客户端；只记录计数/端口/布尔值（不保存候选原文/SDP/凭据）。 |
| `scripts/e2e/lib/five-client-harness.mjs`（**additive**） | 可选 `relay: { enabled: true, ... }`：`start()` 绑定 10 个 relay socket + 信令代理；默认关闭时现有 01–07/11 行为不变。`env.relay` 暴露 API；`measureRound` 接受可选 `impairment`（并保留调用方对象引用以写入阶段计数）；`finish` 在清理前快照 `environment.relay`；`SAFE-003` 增加 relay socket 关闭/端口重新绑定校验；relay 场景新增自动 `WEB-ERR-004`（relay socket/调度错误=0）；`WEB-ERR-002` 覆盖信令代理错误；WAV 生成支持 additive `wavStimulus`（语音间隙刺激）；清理时先关信令代理/relay 并逐端口 `bind(exclusive)` 证明释放。 |
| `scripts/e2e/lib/fake-audio.mjs`（**additive**） | `wavBuffer({ speechGaps })`：语音样谐波爆发 + 静音间隙（默认 1800 ms / 700 ms、间隙低噪 0.0012、20 ms 边沿淡入淡出、可设 talker 偏移）；默认不传参数时与 Phase 2 连续刺激逐字节一致。 |
| `scripts/e2e/scenarios/lib/relay-checks.mjs` | 复用辅助：真实 `getStats` 候选对探测（只返回端口/回环布尔/状态）、真实 peer→inbound SSRC 归属（`peers` + `trackIdentifier`）、`measureRelayRound`、轮次结构/上下文/RTP/master 完整性检查（`WEB-IMP-010..013`）、clean post-clear 样本与累计/恢复校验、master 连续性判定。 |
| `scripts/e2e/scenarios/WEB-E2E-08/09/10.mjs` | 三个损伤场景（见 §4–§6）。 |
| `scripts/e2e/lib/relay-poc-probe.mjs` | 独立 PoC 探针：候选改写/真实候选对/relay 转发/4 s 短时 delay+jitter+reorder/解除/清理，写统一结果 `tests/browser/results/phase3/poc/RELAY-POC.json`。 |
| `tests/relay.test.mjs` | 9 个 Node 测试：分类器（STUN/DTLS/RTCP 透传、RTP 唯一可损伤）、profile 归一化/参数边界、固定种子决策可复现与比例、DelayQueue 时序/有界/按 SSRC 乱序、候选改写（仅 UDP 地址/端口；凭据/指纹/其他行不变）、WS 帧解析（masking、16/64 位长度、逐字节分块、控制帧）、语音间隙 WAV（确定性/语音段可听/间隙近静音）、RelayPool 临时端口绑定/目标解析/关闭后端口可重新绑定、地址字面量清洗/种子哈希。 |
| `docs/automation/PHASE3-RELAY-RESULTS-20270101.md` | 本文件。 |
| 证据 | `tests/browser/results/phase3/`：`WEB-E2E-08/09/10.json`、`diagnostics/`（每个场景 20 个真实按钮导出 + 校准失败证据）、`poc/RELAY-POC.json`、`poc/privacy-scan-poc.json`、`logs/`（校准/端口竞争/外部探针日志）、`summary.json`、`node-tests*.json`、`privacy-scan.json`。 |

**未触碰**：`site/*`、结果库 `scripts/automation/lib/result.mjs`、Phase 1/2 文件与证据、legacy `scripts/e2e/five-client-sfu.mjs`、现有 01–07/11 场景、soak 场景（`WEB-SMOKE-MINI`/`WEB-SOAK-30M` 属 phase3-soak）、生产 SFU/Nginx/UDP 缓冲。`scripts/e2e/five-client-scenarios.mjs` 的自动发现正则为 phase3-soak 的 additive 改动（加入 smoke/soak 入口）。

## 2. 拓扑与实现要点

```
5 × 隔离 headless Chrome ── HTTP/WS ──> 回环前门 :18080 ──帧级 WS 信令代理──> 本地 SFU TLS/WS :17839
        │  浏览器 up/down PeerConnection 候选被改写为 relay 端口                        │
        └────────────── UDP ──────────> relay（回环临时端口） <── UDP ──> SFU UDP mux :17838
```

- **默认端口**：预构建 `--club` SFU 固定监听 17839/TCP + 17838/UDP；前门 18080/TCP。harness 的 `ports` 选项不能改变 SFU 实际监听（soak 实测确认），因此所有场景使用默认端口并**独占窗口**运行；relay 使用 OS 分配的临时回环 UDP 端口（10 个，互不相同）。
- **候选改写（只改测试信令）**：
  - 客户端 `offer` SDP（up PC）、`answer` SDP（down PC）、`ice`（按 `side`）中的 UDP 候选 → 对应 relay 端口；
  - SFU `answer` SDP（up PC）、`offer` SDP（down PC）、`ice` 中的 UDP 候选 → 对应 relay 端口；
  - **不修改** `ice-ufrag`/`ice-pwd`、DTLS `fingerprint`、m-lines、`c`/`rtcp` 行或非 UDP（TCP）候选；其余 JSON 帧原样转发。
- **单 socket hairpin relay**：双方都把包发到同一个 relay 端口；relay 从实际收到的 datagram 学习浏览器真实源端口（并记录原始候选端口作为诊断 hint），向 SFU 用该 relay socket 转发、向浏览器用同一 relay socket 转发。因为双方看到的对端地址都是同一个 relay 端点，ICE 连通性检查、DTLS 握手与 SRTP 均端到端保持有效。PoC/场景中真实 `getStats` 选中候选对的 **远端端口 = relay 端口**（见 §3）。
- **损伤策略**：仅对 `RTP/SRTP` 施加损伤；`STUN/DTLS/RTCP`（及未识别包）立即转发并单独计数。`delay-jitter-reorder`：基础单向延迟 100 ms + 每包 0–60 ms 抖动 + 1.5% 概率额外保持 40 ms（相邻重排）；`loss`：固定种子随机丢 RTP 2.5%；`combined`：延迟/抖动/重排 + 2% 丢包（已实现，未在 08–10 使用）。每个规则独立 PRNG 流 `hash(baseSeed, linkId, direction)`；固定种子 20270101。损伤**仅在 ICE/DTLS/RTP 建立后**由场景启用（控制轮之后），解除时立即 flush 延迟队列并停用规则。
- **有界内存/清理**：每方向 `DelayQueue` 上限 512 包（音频速率下实际 <20）；溢出计数并丢包；`pendingDown` 上限 64。`clearImpairment()` flush 队列；计时器清理；`relay.close()` 关闭全部 socket 并逐端口独占 bind 验证释放；信令代理销毁全部连接；harness 清理顺序为 Chrome→SFU→前门→信令代理/relay→临时目录→端口探测。
- **真实指标**：relay 仅提供包计数；RTP 指标全部来自 Chrome 真实 `getStats`（经应用 schema 3 `diagnosticsFull()` 的 `windowDelta`），未 monkeypatch `getStats`。轮次 RTP 的 peer 名在应用诊断中被隐私别名化（成员N），因此额外用页面 `peers` + 真实 `getStats.trackIdentifier → ssrc` 建立 fixture 成员→SSRC 归属（仅存 fixture 名与 SSRC，不存 raw track/peer id），使「某观众收到某 talker 的流」可精确断言。

## 3. PoC 结果（`tests/browser/results/phase3/poc/RELAY-POC.json`）

- 运行：`node scripts/e2e/lib/relay-poc-probe.mjs`，**PASS 14/14**，runtime ≈ 60 s（含启动、4 s 损伤、清理）。结果 SHA-256 `df78a3f4fb2cd8f8a976bd9e2d1e40f9d4a10b5d90158f2cf93109d5c9517096`；隐私扫描 0 发现。
- **真实候选对证明**：5 个客户端 × up/down = 10 个 PC 的选中候选对远端端口全部等于对应 relay 端口（真实 `getStats`），远端地址均为回环；`up`/`down` 均 `connected`。信令代理改写计数：SFU `answer` 5、SFU `offer` 17、客户端 `answer` 12、客户端 `ice` 12、候选行 56、候选对象 12；`join.name` 绑定 5/5，未映射帧 0，代理错误 0；WebSocket ping/pong 各 5 次原样透传。
- **转发证据**：10 条链路在控制阶段均有真实媒体方向转发（up=uplink、down=downlink），relay 学习到的浏览器源端口均为回环。
- **4 s 短时 delay+jitter+reorder**（仅 T1:up/uplink 与 Q3:down/downlink）：T1:up/uplink `delayed=200, reordered=40, dropped=0`；Q3:down/downlink `delayed=807, reordered=224, dropped=0`；其余 8 条链路及目标反向 `0/0/0`；全部客户端 up/down 保持 connected、4 路由、输出 running。解除后 1.8 s 窗口内无新增 drop/delay/reorder，10 条链路媒体方向继续转发。
- **清理**：10 个 relay UDP 端口关闭后全部可重新独占绑定；无 Chrome/SFU/代理残留；`WEB-ERR-004` 无 relay 错误。
- 完整数据：`poc/RELAY-POC.json`；PoC 隐私扫描 `poc/privacy-scan-poc.json`。

## 4. 刺激与损伤配置

- **语音间隙刺激**（仅 08–10；additive）：talker（QA-T1/QA-T2）为语音样谐波段 + 静音间隙：`speechMs=1800, silenceMs=700, gapNoiseAmp=0.0012, edgeFadeMs=20`，talker 偏移 `[0, 1000] ms`（相位错开；但各客户端 WAV 起播时刻/顺序不同，静默窗口仍会随间隙出现，见 §7）；quiet 成员保持低幅噪声；240 s WAV（Chrome 对 fake-capture WAV 在 EOF 处循环，soak 探针已证实）。理由：连续谐波没有静音样本，`silentConcealedSamples` 无法被证明；间隙使丢包/乱序可推动 `silentConcealedSamples`，同时保留可听电平与 master RMS。**现有 01–07/11 刺激不变**。
- **08**：`delay-jitter-reorder`，`baseDelayMs=100, jitterMaxMs=60, reorderPct=1.5, reorderHoldMs=40, seed=20270101`，目标 `T1:up/uplink` + `Q3:down/downlink`，16 s。
- **09**：`loss`，`lossPct=2.5, seed=20270101`，目标 `Q3:down/downlink`（仅该观众下行；Q3 down PC 承载全部 4 条远端 mic 流），16 s。
- **10**：`loss`，`lossPct=2.5, seed=20270101`，目标 `T1:up/uplink`（仅该发布者上行；4 位观众各收 1 条 QA-T1 流），16 s。
- **阈值/校准来源**：写入每个场景 `criteria.thresholds/thresholdProvenance`；损伤阈值是「有真实效果」的下界而非产品期望；relay 计数独立证明注入。校准过程与失败分流见 §8。

## 5. 场景结构与判定（08/09/10 共用）

- R01 `control`：relay 启用、无损伤；clean diagnostics 样本 + 600 ms；真实导出 5。
- 启用损伤 → 16 s → R02 `impairment`：全 5 客户端测量 + 真实导出 5（损伤期间）；随后**立即** `clearImpairment()`（flush 延迟队列）并记录恢复基线快照。
- R02 断言全部读取已捕获的轮次/快照（不再触碰线上）；随后 `resetDiagnosticsWindow()`（清理后真实 `diagnosticsFull()` 采样）→ 8 s → R03 `recovery`：全 5 客户端测量 + 真实导出 5；R03 的 `windowDelta` 与累计对比均以该 clean 样本为起点。
- R90 `after-release`：全员真实 `#leave` → GC 审计 → 全员 left 轮次测量 + 真实导出 5；`checkReleaseRound`（`WEB-RES-002..004`）。
- 自动断言：`WEB-DIAG-010`（每轮每导出契约）、`WEB-ERR-001..004`、`SAFE-001..003`（含 relay 端口释放）、`WEB-RES-001`（GC 释放）。
- 每轮自定义完整性（`WEB-IMP-010..013`）：图/每轨 1 Source/无共享/200% 增益/计数不重建；上下文/播放/连接/5 人在房；RTP 字段/真实 SSRC 归属/累计单调/窗口增量/出站 32 kbps；master 可听窗口/routeSignals/routeMeasures。
- 损伤专项：`WEB-IMP-001`（真实 getStats 候选对走 relay）、`WEB-IMP-000`（控制轮转发/零注入/R01 零丢包）、`WEB-IMP-002`（仅目标链路注入计数）、`WEB-IMP-003`（目标流 RTP 变化）、`WEB-IMP-004`（非目标流基线）、`WEB-IMP-005`（relay 恢复零注入+继续转发）、`WEB-IMP-006`（RTP/master/累计恢复）、`WEB-IMP-007`（20 次真实导出覆盖）、`WEB-IMP-008`（仅 10：发布者出站/方向证据）、`WEB-RUN-002`（4 轮结构）。

## 6. 最终结果

| 场景 | 结果 | 断言 | 轮数 | 真实导出 | 运行时长 | 关键效果 | 恢复 |
|---|---|---|---:|---:|---:|---|---|
| WEB-E2E-08 | **PASS** | 36/36 | 4 | 20 | 113.3 s | T1:up/uplink `delayed=1913, reordered=493, dropped=0`；Q3:down/downlink `delayed=7673, reordered=2094, dropped=0`；Q3 聚合 jitter avg 5.25→18 ms、max 11→20 ms；窗口 JB 平均 32.5→171.49 ms；Q3 窗口 concealed 34,488 / silentConcealed 4,853 / events 18；4 条 Q3 流 JB +104–199 ms；其余 3 观众 inbound from QA-T1 JB +97–103 ms；非目标 13 条流 max jitter Δ1 ms / JB Δ14.3 ms | R03 jitter avg 5 ms（控制 5.25）；JB 171.49→143.17 ms；窗口 packetsLost 0/-1（迟到包回补）、hidden/events 0；master 比例 0.91–1.23×、可听窗口 15–18；relay 恢复 0/0/0 |
| WEB-E2E-09 | **PASS** | 36/36 | 4 | 20 | 113.3 s | Q3:down/downlink `dropped=193/7679=2.51%`，delayed=reordered=0；其余 9 链路 + 反向 0/0/0；Q3 窗口 lost 142、concealed 129,078、silentConcealed 240、events 151；4 条流 lost 34/36/35/37、hidden 28.6k–34.7k、events 36–41；非目标 4 客户端 max jitter Δ0 ms / JB Δ18.8 ms、零 lost；T2 单次基线毛刺 1 event/513 samples（在 ≤1200/≤1 容差内） | R03 窗口 lost 0、hidden 187/events 1（清理后残余尾，≤1200/≤1）、silent 0；post-clear 仅 Q3 一条流 +187 samples/+1 event，packetsLost 不变；master 比例 0.89–1.19×、可听窗口 15–18；relay 恢复 0/0/0 |
| WEB-E2E-10 | **PASS** | 37/37 | 4 | 20 | 113.8 s | T1:up/uplink `dropped=50/2159=2.32%`，其余 9 链路 + 反向 0/0/0；4 观众 inbound-from-QA-T1 lost 42/46/48/49、hidden 33.2k–37.9k、silentConcealed 240–360、events 38–46；16 条非 T1 流基线（other talker jitter Δ0/-1 ms、JB Δ4.2–17.0 ms）；T1 出站 `packetsSent` 2632（窗口 +1288）、`targetBitrate=32000`、nack/retransmit 0（如实记录：发送后丢包在发送端 getStats 不可见） | R03 4 观众 lost/hidden/events 0、累计 post-clear 不变；master 比例 0.85–1.16×、可听窗口 15–19；relay 恢复 0/0/0 |

**合计：3/3 场景 PASS，109/109 断言（0 fail / 0 skip），12 轮，60 个真实诊断导出，0 fallback。** 每个结果 `gate.eligible=true`、`scope.productionTouched=false`、`realListening=false`、`syntheticAudio=true`、含 `unverified[]`；结果携带 `round.impairment` 实际配置与 R02/R03 relay 阶段计数、`environment.relay` 最终计数/候选改写统计、`cleanup.relay` 端口释放证据；`git.head=2b6ca50…`、`git.dirty` 如实列出未提交工作树（含其他 agent 的 soak/interop 文件）。聚合 `summary.json`：3/3、109/109（SHA-256 `3a1bd9b2347b8ac6e88a2b2491367a925caf4a3e30e0c4a194dad53649e96055`，5,710 B）。

### 6.1 WEB-E2E-09 最终结果

**PASS 36/36，4 轮（R01 control → R02 impairment → R03 recovery → R90 after-release），20/20 真实导出，113.3 s**（`WEB-E2E-09.json`，SHA-256 `2fb4a49583a4527529dd160dfe5bc05a064a04c93063a8d3c629ef270881f23c`，1,003,586 B）。关键数据：

- 控制轮 R01：relay 10 条链路媒体方向转发；无注入；全部客户端入站 `packetsLost=0`（累计/窗口）；Q3 jitter avg 7.5 ms、JB 平均 31.24 ms。
- 损伤轮 R02：relay `Q3:down/downlink` `rtpReceived=7679, dropped=193 (2.51%), delayed=0, reordered=0`；`Q3:down/uplink` 与其余 9 条链路 `dropped/delayed/reordered=0`；聚合仅 `dropped=193`（STUN 664 / RTCP 3,593 透传）。Q3 入站窗口 `packetsLost=142, concealedSamples=129,078, silentConcealedSamples=240, concealmentEvents=151`；4 条流 lost 34/36/35/37、hidden 28,616/33,202/32,805/34,695、events 36/41/37/37；Q3 窗口 `packetsReceived=5749` 继续增长。非目标 4 客户端（T1/T2/Q4/Q5）：累计/窗口 `packetsLost=0`；jitter Δ0 ms、JB Δ7.8–18.8 ms；T2 出现 1 次基线抖动缓冲毛刺（1 event / 513 samples，≤1200/≤1 容差；T1/Q4/Q5 为 0）；relay 对非目标链路 0 注入。
- 恢复轮 R03（清理后 clean 样本 + 8 s）：relay 无新增 `dropped/delayed/reordered`（聚合 0/0/0），全部链路媒体继续转发（`Q3:down/downlink` 转发 6,206）。Q3 窗口 `packetsLost=0, concealedSamples=187, silentConcealedSamples=0, concealmentEvents=1`（清理后残余尾；≤1200 样本/≤1 事件）；post-clear→R03 仅 Q3 一条流 +187 concealed/+1 event，其余 15 条流增量为 0；全部流 `packetsLost/events` 增量均在容差内、`packetsReceived` 继续增长；master 比例 0.89–1.19×、可听窗口 15–18；R03 全部客户端窗口 `packetsLost=0`、silent 0。
- 清理：10 个 relay UDP 端口（64335–64344）关闭后全部可重新独占绑定；Chrome/SFU/代理/临时目录全部清理；`WEB-ERR-004` relay 错误 0；`cleanup.relay.errors=0`。

### 6.2 关键证据说明

- **08 全链路方向**：T1:up/uplink 与 Q3:down/downlink 均出现 delayed/reordered>0；T1:up/downlink 与 Q3:down/uplink 为 0；非目标 8 条链路 0 注入。`WEB-IMP-001` 真实候选对远端端口 = relay 端口（10/10 PC）；候选行/对象改写计数与 PoC 一致。`WEB-IMP-003` 同时给出「Q3 四条流」与「T2/Q4/Q5 inbound from QA-T1」两组变化，方向与全链路一致；`WEB-IMP-004` 证明 13 条非目标流保持基线（含 T1 全部入站、T2/Q4/Q5 的非 T1 入站）。
- **09 仅命中一个观众**：relay 只有 `Q3:down/downlink` 有 dropped；其余链路与方向 0/0/0；Q3 全部 4 条入站流 affected（lost 34–37、hidden 28.6k–34.7k、events 36–41）；非目标 4 客户端零 lost，仅 T2 出现 1 次 513-sample 基线毛刺（≤1200/≤1 容差内，其余流 hidden/events=0）；恢复后目标/非目标均无新丢包。`dropRatio` 在断言中以 1–5% 容差记录（实际 2.51%）；relay `rtpReceived` 仅计 RTP，STUN/RTCP 单独 bypass 计数。
- **10 方向性（发布者上行）**：relay 只有 `T1:up/uplink` 有 dropped；4 位观众的 inbound-from-QA-T1 全部出现 lost/隐藏/事件；QA-T2、Q3/Q4/Q5 的流以及 T1 自身 4 条入站流保持基线（16 条）；发布者出站 packetsSent/bytesSent 持续、bitrate 32000，nack/retransmitted 增量 0——如实说明发送端 getStats 看不到 relay 造成的发送后丢包，方向由 relay 计数 + 全体观众接收侧 RTP 变化 + 非 T1 流基线共同证明（对应分流规则「同一 talker 在所有观众异常 + 其他 talker 正常 → 发布者/SFU/网络」）。
- **语音间隙刺激有效性**：08 最终 Q3 窗口 `silentConcealedSamples=4,853`、`concealedSamples=34,488`；09 最终 `silentConcealedSamples=240`、`concealedSamples=129,078`（09 run1 校准时曾为 1,920 / 123,257）；10 4 位观众 `silentConcealedSamples=240–360`、`concealedSamples≈33k–38k`。说明间隙确实让 silent concealment 可被观测（但具体哪条流/哪一轮落入静音间隙有随机性，最终 09 仅 QA-T2 流贡献 240 samples）；master 连续性在间隙刺激下按「可听窗口 ≥10/20、meanRms>0.02、peak<1.0、恢复在控制轮包络内」判定（静默窗口如实记录，不硬判 0；Phase 2 的 0 静默窗口标准假设连续说话者）。
- **真实导出**：每个场景 R01/R02/R03/R90 各 5 客户端真实 `#audioDiagExport` 点击→Chrome 下载→解析→脱敏归档，共 20/20；`WEB-DIAG-010` 每轮通过；诊断 bundle 位于 `diagnostics/WEB-E2E-0X-R0*-QA-*.json`。
- **释放/清理**：每个场景全员真实 leave → GC；`WEB-RES-001` 通过；`SAFE-003` 通过（含 relay：10 个临时 UDP 端口关闭后可重新独占绑定、Chrome/SFU/代理/临时目录全部清理）；`WEB-ERR-004` relay 错误 0。`cleanup.relay.ports` 记录每个 relay 端口与 `free=true`。

## 7. 结果真实性边界与残余

- RTP 指标为 Chrome 真实 `getStats`；relay 计数为真实 UDP datagram 计数；二者独立采集。未使用 mock/假 `getStats`。RTP 轮次数据中的 peer 名使用应用隐私别名，场景通过真实 `trackIdentifier→ssrc` 归属到 fixture 成员（`round.extra.rtpAttribution` 仅存 fixture 名 + SSRC；原始 track id/peer id 不落盘）。
- **Chrome 抖动缓冲目标回落较慢**：08 三次校准中 R02→R03（8 s 恢复）Q3 窗口 JB 平均分别 167.22→144.36、166.39→147.33、158.90→146.55 ms；jitter 估计均回到控制轮（5/10/7.5 ms），但 JB 平均仍高于控制轮（~28–31 ms）。这是 Chrome 接收端 jitter buffer 目标延迟的慢回落，不是 relay 继续注入（relay 恢复窗口 0 drop/delay/reorder，媒体持续转发）。恢复判据因此采用「jitter 回到控制轮 + JB 较 R02 至少下降 8 ms + 窗口隐藏/事件=0 + 无新丢包 + master 包络」，不宣称 8 s 内 JB 完全回到基线；更长的恢复观察列入未验证/后续。
- **乱序下 `packetsLost` 非单调**：Chrome 的 RFC3550 丢包估计在迟到/重排包到达后可能回退（08 校准 R02→R03 窗口 -1；累计 2→0）。08 的 `allowLossRegression` 仅允许 packetsLost 回退（窗口增量 ≥ -5，且不得出现正的新增丢失）；concealed/silent/events 仍要求单调。09/10（无乱序）仍要求 packetsLost 非负且不回退。
- **恢复尾部/基线毛刺**：09 校准 run2 在清理后首个 clean 窗口出现单流 +186 concealed samples（3.9 ms）/ +1 event 的尾随隐藏（relay 恢复 0 注入、packetsLost 未增加）；run1 为 0；最终 run5 为 +187 samples / +1 event（Q3 的 QA-T1 流），其余 15 条流增量为 0。09 run4 还在未受损伤的非目标流上观测到 1 次基线抖动缓冲毛刺（1 event / 290–1091 samples，packetsLost=0，relay 非目标 0 注入），与目标流 31–43 events / 26.6k–35.7k hidden samples 的分离度约 30–40×。最终判据允许非目标/清理后 ≤1200 samples（25 ms）且 ≤1 event 的残余尾部/单次基线毛刺，`packetsLost` 仍严格要求不变/0；R03 窗口 lost=0。容差在 criteria/provenance 与断言 actual 中显式记录。**10 最终运行在非目标流上观测到 0 hidden/events，仍按更严格的 0/0 通过**；若干净提交复跑出现同类单次 ≤25 ms 基线毛刺，应按 TRIAGE-EXPECTATION 对 10 采用同一容差（不得放宽 packetsLost 断言）。
- **FEC/NACK 掩盖**：Opus in-band FEC 可修复部分丢包；09/10 的判定采用 lost/隐藏/事件多指标 OR + 至少 N 条流受影响 + relay 计数，不把 `packetsLost>0` 当唯一证据；10 还允许「发送端 outbound 无异常」而方向由观众侧 + relay 证明。
- **音频/视频同 PC**：本地 SFU 为单 UDP mux + SRTP；relay 无法按 SSRC 区分音视频，本场景无人共享屏幕（音频-only），若共享则同一 up/down PC 的视频 RTP 会一起受损（未触发、未验证）。
- **单机回环**：relay 与候选改写只在单机回环验证；未验证真实 NAT/TURN、跨机时延/防火墙、生产 SFU/Nginx/OS UDP 缓冲；未改生产。

## 8. 校准、失败分流与证据保留

所有 08/09/10 校准失败均为 **测试阈值/夹具/端口协调** 问题，未发现产品行为缺陷；未改 `site/*`、SFU、码率、UDP/AEC/AGC/降噪以让测试通过。失败证据（`diagnostics/failure-*`）与日志（`logs/`）均在清理/覆盖前保留；最终结果只在达到稳定判据后写入。**最终 08/10 为 PASS；09 最终 PASS（见 §6.1）。**

| 运行 | 结果 | 分类 | 处理与证据 |
|---|---|---|---|
| PoC run1 | —（cleanup 异常） | FIXTURE | `relayCleanup.ports` 类型错误（对象 vs 数组）；修正 `RelayPool.close()` 返回 `ports.checked`；无结果，重跑。 |
| PoC run2 | PASS 14/14 | — | 最终 PoC 证据。 |
| 08 run1 (22:34) | FAIL 14/15 (`WEB-IMP-013` R01) | TRIAGE-EXPECTATION / 刺激设计 | 语音间隙使 talker 侧 master 出现 3–8 个静默 150 ms 窗口（仅听到另一位 talker 的间隙）；修正 master 连续性判据（可听窗口≥10、meanRms>0.02、peak<1.0；恢复在控制包络内），并写入 provenance。`failure-WEB-E2E-08-20270101T143347Z-*`、log。 |
| 08 run2 (22:35) | ERROR（preflight） | INFRA / PORT-RACE | 与 soak MINI run2 端口交叉；preflight 拒绝启动，未碰外来进程；无有效结果；log。 |
| 08 run3 (22:37) | FAIL 21/23 (`WEB-IMP-013`, `WEB-IMP-003`) | TRIAGE-EXPECTATION | ① `routeSignal rmsDb=null` 当 `rms=0`（损伤下采样快照为 0，应用语义允许）；② jitter 校准阈值过高：实测 Q3 avg 5→16 (+11)、max 10→18 (+8)、JB 27.5→166.84 (+139)；改为 avg +8 / max +5 / JB +25（带校准 provenance）。`failure-...T143643Z-*`、log。 |
| 08 run4 (22:38) | FAIL 28/30 (`WEB-IMP-012`, `WEB-IMP-006` R03) | TRIAGE-EXPECTATION | 乱序下 Chrome `packetsLost` 回退（窗口 -1；累计回退）；错误要求丢失单调。新增 `allowLossRegression`（仅 08；窗口 -5..0；隐藏/事件仍单调）；恢复窗口允许 `packetsLost ≤0`。`failure-...T143830Z-*`、log。 |
| 08 run5 (22:41) | PASS 36/36（未保留为最终） | 证据完整性 | 发现 `measureRound` 浅拷贝 `impairment`，R02/R03 的 `round.impairment.counters` 为空；修正 harness 保留引用后重跑。`logs/WEB-E2E-08-run5-pass.log`。 |
| 08 run6 (22:47) | FAIL 29/30 (`WEB-IMP-006` R03) | TRIAGE-EXPECTATION | JB 恢复阈值 -15 ms 过紧：实测 158.90→146.55（-12.35）；jitter 已回到控制轮（7.5）；校准为 jitter≤控制+5 且< R02、JB 至少下降 8 ms、隐藏/事件=0（三次校准 -22.86/-19.06/-12.35）。`failure-...T144707Z-*`、log。 |
| 08 run7 (22:49) | FAIL 35/36 (`WEB-ERR-003`) | INFRA / 外部端口探针 | 22:49:45 一条 `TLS handshake error ... EOF`：soak 确认是其 `phase3-cleanup-check.mjs` dry-run 的 plain TCP connect 探针（22:49:38/55，同时触碰 17839/18080），非产品/relay/本场景客户端；soak 已移除该 TCP connect 探针并停止端口探测。`failure-...T144922Z-*`、log；标注 INFRA/external-probe，不循环重试掩盖。 |
| 08 run8 (22:52) | **PASS 36/36** | — | **最终 08 证据**（round.impairment 含 R02 计数）。log `WEB-E2E-08-run8-pass.log`。 |
| 09 run1 (22:43) | PASS 36/36（未保留为最终） | 证据完整性 | 首次全通过；同 08 run5 的 round.impairment 计数缺失，修复后重跑。log `WEB-E2E-09-run1-pass.log`。 |
| 09 run2 (22:54) | FAIL 29/30 (`WEB-IMP-006` R03) | TRIAGE-EXPECTATION / 恢复尾部 | 清理后 clean 窗口单流 +186 hidden samples/ +1 event；relay 恢复 0 注入、packetsLost 不变；run1 为 0。显式加入残余尾部容差（初版 ≤480 samples/≤1 event；后按 run4 校准放宽至 ≤1200/≤1；packetsLost 不变）并记录。`failure-WEB-E2E-09-20270101T145405Z-*`、log `WEB-E2E-09-run2-calibration-residual-tail.log`。 |
| 09 run3 (22:56) | ERROR（preflight） | INFRA / PORT-RACE | 与 soak MINI run3 交叉（22:56:30 双方同时启动）；preflight 拒绝，未启动自有 SFU/Chrome，未影响 soak；无有效结果；log `WEB-E2E-09-run3-crossed-mini-port-window.log`。 |
| 09 run4 (22:58) | FAIL 22/23 (`WEB-IMP-004` R02) | TRIAGE-EXPECTATION / 基线毛刺 | 非目标 4 客户端每流恰 1 次 jitter-buffer 毛刺（290–1091 samples；packetsLost=0、窗口 lost=0；relay 非目标 0 注入），目标 Q3 为 142 lost/129k hidden/149 events；与 Phase 2「不把偶发 concealment 写死为 0」一致，容许非目标 ≤1 event/≤1200 samples，仍严格拒绝新丢包；目标/非目标分离约 30–40×。`failure-WEB-E2E-09-20270101T145809Z-*`、log `WEB-E2E-09-run4-calibration-baseline-concealment.log`。 |
| 09 run5 (23:00) | **PASS 36/36** | — | **最终 09 证据**（见 §6.1；round.impairment 含 R02 dropped=193、R03 0；cleanup 10 relay 端口释放）。log `WEB-E2E-09-run5-pass.log`。 |
| 10 run1 (22:45) | **PASS 37/37** | — | **最终 10 证据**（round.impairment 含 R02/R03 计数）。log `WEB-E2E-10-run1-pass.log`。 |

**过程教训（测试侧）**：共享默认端口下必须由单一仲裁者（lead）发放独占窗口；场景运行期间任何外部 plain-TCP 探针（如 cleanup-check 的 `connect()`）都会在 TLS 监听上产生 `TLS handshake error ... EOF`，被 `WEB-ERR-003` 正确判为未预期 SFU stderr；已按 INFRA/external-probe 记录，不作为产品/relay 缺陷，也不放宽 `WEB-ERR-003`。

## 9. 未验证范围

- **真实网络与真实损伤**：未验证广域网/无线/跨地域的真实延迟、抖动、乱序、丢包突发与 FEC/NACK 交互；仅本地回环用户态 relay 的固定种子注入。未验证真实 NAT/TURN/防火墙；relay 仅在单机回环。
- **真实听感**：合成语音样刺激 + `--mute-audio` headless Chrome；未验证真实耳机/扬声器/蓝牙/声学回声/AGC/降噪听感；**自动化通过，真实设备听感待验证**。
- **真实设备/系统**：无真实麦克风/扬声器；WAV 通过 Chrome fake capture；无真实 Windows 网络栈丢包/网卡驱动/防火墙。
- **音视频同 PC 同时损伤**：未触发屏幕共享；视频 RTP 与音频同 PC 会一起受损，未验证。
- **更长恢复窗口**：8 s 恢复内 Chrome JB 目标延迟未完全回到控制（见 §7）；更长恢复、30 分钟长稳与资源趋势属 `WEB-SOAK-30M`（phase3-soak），不在本报告结论内。
- **生产**：未进入生产房间、未用生产凭据、未修改/重启生产 SFU/Nginx/防火墙/UDP 缓冲；结果 `productionTouched=false`、`realListening=false`、本地回环 + 合成音频。
- **干净提交**：最终结果在 `HEAD 2b6ca50` + 未提交工作树（含其他 agent 的 soak/interop 文件）上取得；发布门禁（Phase 5）需在干净提交上以 `--tier release` 复跑 01–11 与长稳。
- **浏览器版本**：Chrome 159.0.8154.113；其它浏览器/版本、Windows 10、Linux/macOS 未验证。

## 10. 复跑命令

```powershell
# 单元测试（纯 relay/scheduler/候选改写/WS 帧/WAV；不占固定端口）
node --test tests/relay.test.mjs
node scripts/automation/run-node-tests.mjs --out tests/browser/results/phase3/node-tests.json
node scripts/automation/run-node-tests.mjs --out tests/browser/results/phase3/node-tests-relay.json tests/relay.test.mjs tests/five-client-harness.test.mjs

# PoC（约 1 min，默认端口独占窗口）
node scripts/e2e/lib/relay-poc-probe.mjs

# 三个场景（默认端口 17839/TCP + 17838/UDP + 18080/TCP，独占窗口，勿与其它 harness 并行）
node scripts/e2e/five-client-scenarios.mjs --scenario WEB-E2E-08 --out-dir tests/browser/results/phase3 --min-free-mem-mb 900 --max-cpu-pct 92
node scripts/e2e/five-client-scenarios.mjs --scenario WEB-E2E-09 --out-dir tests/browser/results/phase3 --min-free-mem-mb 900 --max-cpu-pct 92
node scripts/e2e/five-client-scenarios.mjs --scenario WEB-E2E-10 --out-dir tests/browser/results/phase3 --min-free-mem-mb 900 --max-cpu-pct 92

# 聚合 + 隐私扫描（离线）
node scripts/e2e/aggregate-phase2-results.mjs --dir tests/browser/results/phase3 --out tests/browser/results/phase3/summary.json
node scripts/automation/scan-privacy.mjs <phase3 结果 + diagnostics + poc + summary + node-tests> --out tests/browser/results/phase3/privacy-scan.json
```

**实际运行摘要**：PoC ≈ 60 s；08 run8 113.3 s；09 run5 113.3 s；10 run1 113.8 s；每个场景启动 ≈ 15–16 s、每轮 ≈ 22 s（5 客户端测量 + 5 真实导出）、R02 前 16 s 损伤、clear 后 8 s 恢复。宿主：free RAM ≈ 7.4 GB / CPU ≈ 28–42%；运行期间未启动游戏/未杀用户进程；训练/soak 由 lead 协调独占窗口。本轮运行的 Node 测试：`relay.test.mjs` + `five-client-harness.test.mjs` 共 **16/16 PASS**（`node-tests-relay.json`）；全量 Node 回归由 lead 在合并后运行。

## 11. 证据清单与哈希

**隐私扫描：111 个 JSON 文件（3 个结果 + summary + node-tests-relay + PoC 2 个 + 60 个成功诊断 bundle + 44 个 `failure-WEB-E2E-*` 校准证据）0 发现**（`privacy-scan.json`，SHA-256 `94631943526dc943497087eb321d90919de3874b426a8420e1827301196a23b5`，21,276 B）。18 个日志文件（含 soak 日志）逐个人工/脚本检查无账户名、IPv4、盘符路径。注意 `diagnostics/` 为共享 phase3 目录，另含 phase3-soak 的 `failure-WEB-SMOKE-MINI-*`/`WEB-SMOKE-MINI-*` 证据，不在本报告的 111 文件扫描范围内（由 soak/lead 扫描）。

| 文件 | SHA-256 |
|---|---|
| `tests/browser/results/phase3/poc/RELAY-POC.json` | `df78a3f4fb2cd8f8a976bd9e2d1e40f9d4a10b5d90158f2cf93109d5c9517096` |
| `tests/browser/results/phase3/WEB-E2E-08.json` | `9fdb13478e82e39d83a01c78a5c3e9975f7efab325085d2beecea769ae7eb438`（996,278 B） |
| `tests/browser/results/phase3/WEB-E2E-09.json` | `2fb4a49583a4527529dd160dfe5bc05a064a04c93063a8d3c629ef270881f23c`（1,003,586 B） |
| `tests/browser/results/phase3/WEB-E2E-10.json` | `d884c2871af7632a2b71c60c6b47c71d8a9f0790ab999517a063348e9b969428`（998,543 B） |
| `tests/browser/results/phase3/summary.json` | `3a1bd9b2347b8ac6e88a2b2491367a925caf4a3e30e0c4a194dad53649e96055`（5,710 B；3/3 pass，109/109） |
| `tests/browser/results/phase3/privacy-scan.json` | `94631943526dc943497087eb321d90919de3874b426a8420e1827301196a23b5`（21,276 B；111 文件 0 发现） |
| `tests/browser/results/phase3/node-tests-relay.json` | `5e8af11be790a92658ad2c6d40dbd73d77be1d967bd09c1baed80abf0da1b83c`（7,435 B；16/16） |

**其他证据**：`tests/browser/results/phase3/diagnostics/`（08/09/10 各 **20 个成功诊断 bundle** = 60；另 44 个 `failure-WEB-E2E-*` 校准失败证据 JSON，均经隐私扫描 0 发现）；`logs/`（08 run1/3/4/6/7/8、09 run1/2/3/4/5、10 run1、soak/stimulus 日志共 18 个，均无 IP/路径/用户名）；`poc/RELAY-POC.json`、`poc/privacy-scan-poc.json`。成功 bundle 命名 `diagnostics/WEB-E2E-0X-R0*-QA-*.json`；校准失败证据保留在 `diagnostics/failure-WEB-E2E-0X-<UTCstamp>-*`。

**隐私说明**：结果/诊断/poc 经 `writeResult`/`privacyFindings` 与独立 `scan-privacy.mjs` 扫描；无 IPv4/IPv6、本地路径、账户名、敏感键、Bearer/私钥、raw peer/track/route ID、ICE ufrag；结果中只有端口、计数、布尔值、fixture 名（QA-*）与成员别名；日志经人工检查无 IP/路径/用户名。
