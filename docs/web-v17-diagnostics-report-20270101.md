# 网页音频诊断版 v17（web-v17-diagnostics1）：内置 RTP 诊断、验收与上线记录

日期：2027-01-01（北京时间，下同）。分支：`test/web-audio-v17`（从 `test/web-audio-v16` @ `c0efbdb` 切出）；标签：`web-v17-diagnostics1`。本报告记录 v17 的**诊断-only**改动、自动化与真实 SFU 验收、发布包、上线结果、回退方式和验收边界。

> **一句话结论**：v17 已于 **2027-01-01 16:26:46** 通过 Workbench 带备份上线；音频行为与 v16 **保持一致**（路由、单 MediaStreamSource、Analyser 复用、输入链、音量/静音、SFU、码率、UDP 缓冲区均未改）。新增内置 RTP 指标、AudioContext/route/音频元素暂停统计、只读本机路由信号与“导出诊断”JSON；Node **61/61**、真实 Chrome 159 **12 组 455/455 + 安全 14/14**、发布包本地真实 SFU 五客户端 **22/22**。**真人 5 人房间听感、真实声卡/蓝牙与原生 rc.14 真机验收仍未完成**；下一步按 [5 人测试与诊断采集指引](web-v17-five-person-test-guide-20270101.md) 执行。

## 1. 改了什么（只增加诊断）

| 文件 | 改动 |
|---|---|
| `site/app.js` | 版本/标签/缓存改为 `web-v17-diagnostics1` / `网页音频诊断版 v17-diagnostics1` / `20270101-diagnostics1`；在既有基础诊断之后新增 v17 诊断块（只读 `getStats()`、运行态、本机路由实测信号、完整 bundle、导出/复制处理、`soundIsleAudioDebug.diagnosticsFull`）。音频链、Analyser 复用、input gate、增益/限幅、发送参数未改。 |
| `site/index.html` | 资源缓存参数改 `20270101-diagnostics1`；界面标记改为 v17；诊断标题行新增 **“导出诊断”** 按钮（带隐私提示 title）。 |
| `site/style.css` | 仅更新顶部注释；无可见样式/音频相关改动（保留原混合换行字节）。 |
| `scripts/build_web_release.py` | v17 默认版本/标题/说明、隔离路径 `/beta/audio-v17/`、回退说明、诊断隐私边界。 |
| `scripts/e2e/five-client-sfu.mjs` | 真实 SFU 五客户端 E2E 增加 v17 诊断断言（每客户端 4 条入站、peer 映射、RTP 字段、出站、文本标签、本地路由信号）；完整 QA-T1 bundle 单独写出，并对非回环候选地址脱敏。 |
| `tests/…`、`scripts/browser/…` | 版本/缓存断言更新；新增 v17 静态回归（字段/格式/bundle/只读约束）、真实浏览器“导出诊断”下载与解析测试、E2E 诊断断言、v17 findings；版本号与测试计数更新。 |
| 文档 | 本报告、[5 人测试/诊断指引](web-v17-five-person-test-guide-20270101.md)；原生清单在主工作区 `native-app/docs/native-rc14-real-device-acceptance-20270101.md`（原生分支提交 `1f6edd4`）。 |

**未改/保持不变（关键边界）：**

- `site/performance.js` **逐字节未改**（SHA-256 `1552d3b8185e43adcac1fff924c092878594fe0582254c8c1b5dcd8a8a41d852`，与 v16 相同）：说话高亮仍复用路由 Source / 输入处理器上的 Analyser；每条远端轨仍只有 1 个 MediaStreamSource；本机 outgoing track 不二次取源。
- `site/gate.js`、`site/servers.js`、`site/logo.svg`、`site/isle.svg` 未改；输入门限/压缩/限幅、AGC、原生 rc.14 未改。
- 码率常量仍为 mic **32,000 bps** / sound **96,000 bps**；E2E 实测出站 mic `targetBitrate=32000`。未改 SFU、信令/房间协议、UDP 缓冲区或服务器配置；上线脚本只替换 8 个静态文件并 reload Nginx。
- **v16 未重新部署**；线上备份继续保留。

## 2. 诊断能力与字段

### 2.1 采集方式

- 点击 **“刷新”**：仍只渲染原有同步基础诊断（不触发异步 RTP 采集）。
- 点击 **“复制”**：等待构建完整 bundle → 文本更新为“基础诊断 + WebRTC RTP 统计” → 复制全文（失败则回退选中文本/提示）。
- 点击 **“导出诊断”**：构建同一 bundle → 浏览器下载 `soundisle-web-v17-diagnostics1-diagnostics-YYYYMMDD-HHMMSS.json` → 文本同步为完整文本、显示文件名 toast；按钮随后恢复。
- 采集只读 `up.getStats()` / `down.getStats()`，并用接收器/发送器的 per-stats 把行归属到成员/轨道（`trackIdentifier` / `mid` 为回退）；不修改连接、transceiver、轨道、音量或路由。
- 导出文件在浏览器内生成（Blob + `<a download>`）；不向任何服务器/第三方上传。

### 2.2 JSON 结构（schema 2）

```
{
  schema: 2, kind: "soundisle-web-audio-diagnostics",
  version: "web-v17-diagnostics1", cacheVersion: "20270101-diagnostics1",
  generatedAt, generatedAtIso,
  app: audioDiagnostics(),            // 原有基础诊断，含 output/routes/recentRoutes/sharedAudio/summary...
  runtime: { ... },                  // 见下
  rtp: { ... },                      // 见下
  diagnosticsText: "基础文本 + RTP 文本"
}
```

**`runtime`：** `inputContextState` / `inputContextSampleRate`、`outputContextState`、`routeCount`、`elementEventTotals`（`pause/playing/ended/error` 总和）、`elementPauseCount`、`routeSignals`（`peerName/kind/speaking/rms/peak/rmsDb`；来自**既有** `speechAnalyser` 的只读采样）、`devices`（kind/label/deviceId/groupId）、`deviceChanges`、`selectedOutput/Label`、`peers`（成员名、mic/screen/sound/deaf/speaking、各路由 targetGain）、`senders`（各 sender 的 track settings 与 encodings）、`selfTrack`、`elements`（每个解码锚点的 paused/muted/readyState/currentTime/trackIds）等。

**`rtp`：**

- `inbound[]`：`peerName/peerId/trackKind`、`packetsReceived`、`packetsLost`、`bytesReceived`、`jitter`（秒）、`jitterBufferDelay`（秒，Chrome 累计）、`jitterBufferEmittedCount`、`concealedSamples`、`totalSamplesReceived`、`totalAudioEnergy`、`audioLevel`、`fecPacketsReceived/Discarded`、`codecId`。
- `outbound[]`：`senderKind`（mic/sound/…）、`mid`、`packetsSent`、`bytesSent`、`retransmittedPacketsSent/Bytes`、`nackCount`、`packetsDiscarded`、`targetBitrate`、`active`、`mediaSourceId`、`codecId`。
- `remoteInbound[]`：`fractionLost`、`roundTripTime`、`jitter`、`roundTripTimeMeasurements`。
- `candidatePairs[]`（state=succeeded）：RTT、可用上下行码率、bytes、requests/responses；`codecs[]`；`raw.up/down`：完整原始 stats 行（含候选地址等，体积较大）。
- 读取失败时 `rtp.error={name,message}`；无对应 RTP 行时数组为空，不伪造数据。

**文本摘要**包含一行关键摘要（AudioContext 输入/输出、`route 数量`、`audio 元素事件 pause/playing/ended/error`）、“本机路由实测信号”逐路 RMS/dB/peak/speaking、入站逐路 `packetsLost/jitter/jitterBufferDelay（累计+平均）/concealedSamples/audioLevel/bytesReceived/packetsReceived`、出站 `bytesSent/packetsSent/retransmitted/nack/targetBitrate`、远端报告和候选对。

### 2.3 关键读法（必须在测试说明中保留）

1. `jitterBufferDelay` 在 Chrome 是**累计秒数**；文本同时给出按 `jitterBufferEmittedCount` 计算的平均 ms，排查应主要看“平均”及其趋势，不把累计秒数当单次延迟。
2. `audioLevel` 是 Chrome 的 RTP 统计字段。**本次本地 SFU 的 answer SDP 未协商 `ssrc-audio-level`**（E2E 中每个客户端均记录 `upLocalOffer=true`、`downRemoteAnswer=false`），因此 `rtp.inbound[].audioLevel` 全部为 **0**。这不代表没有声音。v17 额外提供 `runtime.routeSignals`（复用现有 Analyser 的只读采样），用于判断“RTP 在走但本机路由是否真在出声”；该字段**不是 RTP 指标**，不要与 `audioLevel` 混用。是否让 SFU 在后续版本协商 audio-level 扩展属于后续决策，本轮遵守不改 SFU 的约束。
3. 不能只看 `packetsLost`。两次本地真实 SFU E2E 中，`packetsLost` 均为 0、jitter 最高 10 ms，但 `concealedSamples` 曾在部分客户端出现非零（例如最终发布包运行 QA-T1 累计 576；前一次运行 QA-T2 661、QA-Q5 649）。这些是真实 Chrome 计数，说明“无丢包”不等于“无隐藏/补偿”；需要结合 `concealedSamples`、`jitterBufferDelay` 平均值、本机路由信号和实际听感判断，不能仅凭单个字段下结论。
4. 导出 JSON 与复制文本包含队友昵称、设备名称和网络诊断地址（原始候选地址等）；UI toast 已提示“含队友/设备/网络信息，仅发给项目团队”。仓库内的完整 E2E 诊断副本已把非回环候选 `address/ip` 字段脱敏为 `<redacted-non-loopback>`。

## 3. 验证

### 3.1 Node 回归：61/61

`node --test tests/audio-diagnostics.test.mjs tests/audio-playback.test.mjs tests/capture-switch-logic.test.mjs tests/gate.test.mjs tests/screen-share.test.mjs` → **61 passed / 0 failed**。

新增覆盖：v17 版本/缓存一致、UI 导出按钮、采集函数字段与 per-receiver/sender 映射、只读 routeSignals（且 v17 块不调用 `createMediaStreamSource/createGain/createAnalyser/connect/disconnect/setParameters/setSinkId/send/maxBitrate/RTCPeerConnection`）、格式函数输出所有要求标签、bundle/debug getter、`performance.js` 高亮复用与无 MediaElementSource 不变式。

### 3.2 真实无头 Chrome 159：12 组 455/455 + 安全 14/14

- 运行时间：2027-01-01 16:21:41–16:22:59 CST；Chrome **159.0.8154.113**；干净提交 `34b5ab7`；验收元数据 `git.dirty=[]`。
- 12 组全部通过；断言总数从 v16 的 446 增至 **455**（`diagnostics` 54、`defaults` 55 等）。
- 新增 `diagnostics` 组（共 54 项）：真实点击 `#audioDiagExport`，经 Chrome `Browser.setDownloadBehavior` 落到 OS 临时目录并读取解析 JSON（本次 21,883 字节，文件名 `soundisle-web-v17-diagnostics1-diagnostics-20270101-162236.json`）；断言 schema/kind/version、route 数量一致、输入/输出 AudioContext、元素事件/暂停计数、只读 `routeSignals`（QA 诊断路由 RMS 0.02018）、原始 stats 行（raw up=17/down=1）、UI 文本/按钮恢复/隐私 toast；本组无 SFU，故 RTP 行为空数组，真实 RTP 由下一节覆盖。
- `five-mics` 15/15、`routing` 49/49、`lifecycle` 66/66 等全部沿用并通过：每条远端轨仍仅 1 个路由 Source、全房间每客户端 5 个 App Source、无重复电平源、无 MediaElementSource、200% 与连续输出正常。
- 产物：`tests/browser/results/summary.json`、`summary.md`（脱敏可提交；原始带临时路径结果被 `.gitignore` 排除）。

### 3.3 本地真实 SFU 五客户端 E2E：22/22（发布包目录）

- 运行时间：2027-01-01 16:24:56–16:25:49 CST；使用**发布包 `release/web-v17-diagnostics1/web/`**（与线上静态文件逐字节一致），Chrome **159.0.8154.113**。
- 拓扑：本地临时真实 SoundIsle SFU（`--club`，仅 127.0.0.1；由当时原生源码构建，13,906,432 字节，SHA-256 `cbb6562d223f7ff2acb0193334f8b1e8f6a4eb21815a2522268131cbac4182ee`）+ 本机 HTTP/WS 门户 + **5 个独立无头 Chrome** + 各自 fake-audio WAV（2 人说话、3 人开麦近静音），全员 200%，全部互连。**不进入生产固定房间，不使用真实麦克风。**
- 原 15 项图结构/信号断言继续通过；新增 7 项 v17 诊断断言全部通过：bundle 元数据、运行态/暂停统计、本机路由信号、入站字段/peer 映射、出站/Raw stats、文本标签、完整 bundle 落盘与地址脱敏。

**最终发布包运行的逐客户端诊断（5 个客户端均为 4 条入站音频流）：**

| 客户端 | 入站 pkts / bytes | lost | concealed | jitter 最大 | jitterBuffer 平均最大 | 出站 mic pkts / bytes | 当前暂停元素 / 当前 paused | 本机说话路由 RMS | 近静音开麦路由 RMS |
|---|---|---:|---:|---:|---:|---|---|---|---|
| QA-T1 | 1,890 / 130,887 | 0 | 576 | 10 ms | 34.36 ms | 547 / 43,226 | 0 / 0 | QA-T2 0.11406 (speaking) | 0.00528–0.00574 (false) |
| QA-T2 | 3,343 / 230,042 | 0 | 0 | 1 ms | 30.95 ms | 878 / 70,178 | 0 / 0 | QA-T1 0.14106 (speaking) | 0.00555–0.00574 (false) |
| QA-Q3 | 4,750 / 345,226 | 0 | 0 | 10 ms | 34.68 ms | 1,218 / 78,979 | 0 / 0 | QA-T1 0.13668、QA-T2 0.10860 | 0.00539–0.00555 (false) |
| QA-Q4 | 6,113 / 442,646 | 0 | 0 | 10 ms | 34.75 ms | 1,537 / 99,752 | 0 / 0 | QA-T1 0.13594、QA-T2 0.11453 | 0.00557–0.00565 (false) |
| QA-Q5 | 7,449 / 538,693 | 0 | 0 | 10 ms | 34.79 ms | 1,862 / 120,793 | 0 / 0 | QA-T1 0.13470、QA-T2 0.11385 | 0.00535–0.00550 (false) |

- 所有客户端：`app.activeRoutes=4`、`runtime.routeCount=4`、输入/输出 AudioContext 均 `running`、4 个解码锚点 `playing` 且 `muted=true`、`elementPauseCount=0`、当前 `paused` 元素 0、`playFailures=0`、`mediaElementSource=false`；出站 mic `targetBitrate=32000`；`sdpAudioLevel` 均为 `upLocalOffer=true/downRemoteAnswer=false`，因此 `rtp.inbound[].audioLevel` 均为 0。
- 每个客户端文本中含 `packetsLost/jitter/jitterBufferDelay/concealedSamples/audioLevel/bytesReceived/bytesSent/packetsSent/packetsReceived` 等标签；文本长度约 5.4–5.5 KB。QA-T1 完整 bundle 为 74,764 字节（含 raw stats）；写出前将 8 个非回环候选 `address/ip` 字段脱敏，未发现本机 LAN IP、临时路径、Bearer/token 或 .team 凭据。
- 本次复跑中 `concealedSamples` 在 QA-T1 出现 576 而 `packetsLost=0`；同一脚本前一次运行曾在 QA-T2（661）、QA-Q5（649）出现非零，图结构与输出连续性断言仍全部通过。该对比说明必须联合看多个指标，不能只看 `packetsLost`。
- 产物：`tests/browser/results/five-client-sfu-e2e.json`、`tests/browser/results/v17-diagnostics-e2e-QA-T1.json`；脚本 `scripts/e2e/five-client-sfu.mjs`。

### 3.4 验收边界

- 自动化均为**隔离/本地**：Chrome headless 159 + fake 设备/合成音频，以及本地环回 SFU + fake WAV；不是生产固定房间、真实公网、真实物理声卡/耳机/蓝牙或真人听感。
- HTTP 浏览器组没有 SFU 应答，因此真实入站 RTP 指标只在真实 SFU E2E 中验证；E2E 的 `audioLevel` 受 SFU answer 未协商扩展限制为 0，已用只读本机路由信号补充，并在字段说明中明确区分。
- 尚未验证：线上 5 人房间实际听感、真实耳机/HDMI/蓝牙输出、其他浏览器版本、长时真实网络；原生 rc.14 真机验收另见清单。
- 本轮没有任何“修复卡顿”的音频/网络改动；v17 只提供诊断证据。

## 4. 5 人测试与诊断采集

完整步骤、通知模板、记录表、字段读法和决策规则见 **[网页 v17 诊断版：5 人测试与声音诊断采集指引](web-v17-five-person-test-guide-20270101.md)**。执行要点：

1. 所有参与者**关闭旧页面**后重新打开，`Ctrl+F5`；确认设置显示“**网页音频诊断版 v17-diagnostics1**”并有“导出诊断”按钮。若仍显示 v16，先解决缓存/旧页面，不要用旧版下结论。
2. 按 1）五人全开麦、不共享、100% 音量 10 分钟；2）一人讲话；3）所有人各说一次；4）200% 再恢复；5）一人共享屏幕确认语音；6）尽量 30 分钟长稳。
3. 卡顿时：设置 → 音视频设置 → 远端音频诊断 → **导出诊断**（JSON）+ **复制**（文本备份），所有受影响的人都在卡顿当下导出；记录浏览器/版本、耳机/扬声器及连接方式、异常人数、是否切换设备、是否只某队友异常。
4. 决策规则不变：**所有人异常** → 发布者、SFU 入站与网络；**只有一名观众异常** → 该观众抖动/播放状态/输出设备；**RTP 正常但仍卡** → WebAudio 重复源、输出设备、蓝牙免提模式；**只在 >100% 时卡** → 总线、限幅、增益链；**没有诊断数据前不做大范围优化**。
5. 诊断文件含敏感信息，只发项目团队，不公开发布；仓库中的完整 E2E 样本已脱敏非回环候选地址。

## 5. 发布包与上线

### 5.1 发布包

- 目录：`release/web-v17-diagnostics1/`（11 个文件：README、update-web.sh、install-beta.sh、SHA256SUMS、8 个 web 文件）。
- 发布包：`release/SoundIsle-Web-v17-diagnostics1.tgz`，**73,885 字节**，SHA-256 `a6a8b00de186e5d46e6f657970e2687a2854e6b603969a5c32222758e7fddaf5`。
- `sha256sum -c SHA256SUMS`：**11/11 OK**；解包成员与目录逐字节一致；`site/` 与包内 8 个 web 文件逐字节一致。
- 关键网页文件 SHA-256（包内 = 线上）：

| 文件 | SHA-256 |
|---|---|
| `index.html` | `2e08470eb0b4db69622a9cb7545c0d007d6ec7e63dc0ae75a09994a0d63f7a79` |
| `app.js` | `013bf13dcdd427d9d2058ca0c52691d9aa667a3f729925b58731a97a80443d15` |
| `performance.js` | `1552d3b8185e43adcac1fff924c092878594fe0582254c8c1b5dcd8a8a41d852`（与 v16 相同） |
| `style.css` | `cc850af691f08af390cac29c123ed7fc83c93f902bac99b0ffd3c1b7cebaa4b6` |
| `gate.js` | `f21bf0ad1997b01c5a4764d2c76d757d8a382d92d65cb3ed0d72f33dd706f43d` |
| `servers.js` | `0387a2f7336d96fae9de68f588ce1cbcaf460be403e8481d64b8ac85a4be3915` |
| `logo.svg` | `dcbe06959885ccbb9a87da49634ff185af8be16f67087340366d02aec6155978` |
| `isle.svg` | `6c54fcf8bd00457dfdac3dd656678a14c8fc6e5dce1c0bd1d93577588c50096f` |

### 5.2 上线记录（2027-01-01 16:26:46）

- 入口：用户已登录的阿里云 Workbench（Firefox），文件管理上传到 `/tmp`；服务器无法直连 GitHub/外部镜像。未将任何令牌、私钥或 Workbench 会话信息写入仓库/报告。
- 上传核对：`/tmp/SoundIsle-Web-v17-diagnostics1.tgz` 73,885 字节，服务器 `sha256sum` = `a6a8b00d...fddaf5`（与本地一致）。
- 解包到 `/tmp/wwryuyin-v17-deploy/web-v17-diagnostics1`；`sha256sum -c SHA256SUMS` **11 项全部 OK**；执行 `sudo bash update-web.sh`。
- 实际输出：`nginx: configuration file /etc/nginx/nginx.conf test is successful`；`SoundIsle web-v17-diagnostics1 installed. Backend was not restarted. Backup: /root/wwryuyin.online.before-web-v17-diagnostics1-20270101-162646`。
- 部署前备份：**`/root/wwryuyin.online.before-web-v17-diagnostics1-20270101-162646`**（备份内 `index.html` 仍含 `web-v16-audio-fix1`、`20261231-audio-fix1`）。
- 线上核对（服务器侧 + 外部抓取）：
  - `https://wwryuyin.online/` → **HTTP 200**；外部抓取首页 HTTP 200。
  - 8 个静态文件与发布包 `cmp` 全部 **MATCH**；线上 `index.html`/`app.js`/`style.css` 公网下载哈希 = 本地包哈希（见上表）。
  - 首页包含 `20270101-diagnostics1`、`web-v17-diagnostics1`、`audioDiagExport`，**不含** `share-quality8`。
  - `nginx`、`soundisle-pc.service`、`soundisle-pc-health.timer` 均 **active**；`soundisle-pc.service` 的 `ActiveEnterTimestamp` 仍为 **2026-12-30 03:47:44 CST**，证明后端未重启（仅 reload Nginx）。
  - live `index.html` mtime：**2027-01-01 16:26:46.234590646 +0800**；服务器时间核对 16:27:18 CST。
- **v16 回退仍保留**：`/root/wwryuyin.online.before-web-v16-audio-fix1-20270101-152533`（以及标签 `web-v16-audio-fix1`）；本次没有重新部署 v16。

### 5.3 回退

```bash
# 回退到 v16（本次部署前备份；只恢复静态文件并 reload Nginx）
sudo cp -a /root/wwryuyin.online.before-web-v16-audio-fix1-20270101-152533/. /var/www/wwryuyin.online/
sudo nginx -t && sudo systemctl reload nginx

# 或回退到 v17 部署前的服务器状态（= v16）：
sudo cp -a /root/wwryuyin.online.before-web-v17-diagnostics1-20270101-162646/. /var/www/wwryuyin.online/
sudo nginx -t && sudo systemctl reload nginx
```

回退不涉及后端/SFU 重启。回退后所有参与者仍需关闭旧页面并 `Ctrl+F5`；设置应重新显示 v16 标签。

## 6. 产物与 Git

- 发布包：`release/web-v17-diagnostics1/`、`release/SoundIsle-Web-v17-diagnostics1.tgz`。
- 验收摘要：`tests/browser/results/summary.json`、`summary.md`（干净提交 `34b5ab7`，12 组 455/455）。
- 真实 SFU E2E：`tests/browser/results/five-client-sfu-e2e.json`（22/22 断言）、`tests/browser/results/v17-diagnostics-e2e-QA-T1.json`（完整 QA-T1 bundle，非回环候选地址已脱敏）。
- 脚本：`scripts/e2e/five-client-sfu.mjs`、`scripts/browser/run-audio-acceptance.mjs`、`tests/browser/suites/diagnostics.mjs`、`scripts/build_web_release.py`。
- 文档：本报告、[5 人测试指引](web-v17-five-person-test-guide-20270101.md)；原生真机清单在主工作区 `native-app/docs/native-rc14-real-device-acceptance-20270101.md`。
- Git：分支 `test/web-audio-v17`；诊断实现提交 `34b5ab7`（Node 61/61、Chrome 455/455、E2E 22/22 的基础）；本报告/发布包/验收证据/地址脱敏脚本在同一后续提交上，标签 **`web-v17-diagnostics1`** 指向该提交。`web-v16-audio-fix1` 标签与 `test/web-audio-v16` 分支保持不动。

## 7. 仍未完成 / 下一步（等待真人/硬件）

1. **网页 5 人真人测试**：按测试指引，确认所有参与者刷新到 v17 后执行 1–6；如仍卡顿，收集所有受影响成员的 JSON/文本、浏览器/设备/人数/设备切换/是否仅某一队友等信息，再按决策规则定位。**没有现场诊断数据前不继续大范围优化。**
2. **原生 rc.14 真机验收**：按主工作区 `native-app/docs/native-rc14-real-device-acceptance-20270101.md` 执行 USB/默认切换/蓝牙/重试设备/真实 AEC/AGC 开关/30 分钟长稳。本机当前为 Win11 26300，有 HyperX Cloud III USB 麦克风/耳机与 AMD HDMI；**无蓝牙硬件**，需额外硬件/测试机；AGC 继续默认关闭；本清单未执行前不得写“真机已验收”。
3. 后续是否让 SFU/客户端协商 `ssrc-audio-level` 以补齐 RTP `audioLevel`，以及任何音频/网络优化，都应以现场诊断数据与项目负责人决策为前提；本轮未改 SFU。

## 8. 隐私与证据说明

- 网页诊断文本/JSON 含队友昵称、音频设备名称、轨道/连接统计与候选地址；UI 导出 toast 已提示“含队友/设备/网络信息，仅发给项目团队”。
- 提交到 Git 的完整 QA-T1 bundle 已将非回环候选 `address/ip` 脱敏；`five-client-sfu-e2e.json` 仅保留合成成员、fake 设备和聚合统计。未提交任何房主邀请凭据、私钥、`.team` 文件、Workbench 会话/令牌或服务器登录信息。
- 浏览器验收临时 profile、临时下载目录、本地 SFU 临时目录及测试进程均在运行后清理；不上传、不录屏、不读取系统音频。
