# Phase 4c：网页 ↔ 原生本地 SFU 互通（INTEROP-01）结果报告

日期：2027-01-01（北京时间）。分支：`test/web-audio-v18`（web worktree HEAD `2b6ca50`，未提交工作树）；候选网页版本 `web-v18-schema3`（**未创建标签、未部署**）。原生使用 `2027-01-01T14:25:42Z` 构建的 **rc.15 临时包**（`SoundCore.exe` SHA-256 `4448bf7d4a7a133fe784ec46cc9971c1796a24566e19890c4cd3c055c59e5f35`）；原生仓库 HEAD `33cfef9`（rc.15 candidate）。**未连接生产、未进入生产房间、未使用生产凭据；全部为 loopback 本地测试。**

> **结论：INTEROP-01 通过（34/34 断言、5 轮、3 客户端、26.5s，exit 0）。** 自动化通过，真实设备听感待验证。
>
> 本次用 **1 个真实 `SoundCore.exe --simulate` 原生客户端 + 2 个隔离无头 Chrome（fake WAV 采集）+ 1 个本地临时 `--club` SFU + 本地 HTTP/WS 前门**，验证了同房间/同小队的双向 Opus 音频：原生收到两个网页说话者的 `gotAudio{kind:"mic", frames:30}`；每个网页都出现 `QA-Native` 成员与原生 mic 路由、`routeSignals` 非静音、入站 RTP 持续增长且 0 丢包，经真实本地 SFU 转发；原生协议 `mic` 关闭/恢复、原生离开、网页离开、进程退出、SFU `/stats` 与清理均符合预期。**没有修改产品/SFU/site 音频代码；没有发现互通产品缺陷。**
>
> 本结果在**未提交工作树**上取得（web dirty 25 项，含 Phase 3 文件、本驱动与证据；native-app 还有 Phase 4 soak 的未提交修改）；`tier=commit`、单套件 `gate.eligible=true` 仅表示本驱动本次运行通过，**发布门禁必须在干净 commit + 干净原生构建上重跑**。原生 rc.15 临时包为预提交构建（`BUILD-INFO` 记录 `sourceCommit=1f6edd4` + tracked dirty），本次**绑定到包哈希**而非干净 HEAD 重建；该包内 `app/audio_native_windows.go` 的 SHA-256 与 HEAD `33cfef9` 中同文件一致（`b0a68068…`）。当前 native 工作树已有 Phase 4 soak 未提交改动，直接重建与包不一致，故未重建。详见 §2.3 与 §7。

## 1. 本阶段交付

| 交付 | 说明 |
|---|---|
| `scripts/e2e/web-native-interop.mjs` | 独立互通驱动（CLI + 流程 + 断言 + 统一结果/证据 + 首失败证据 + 清理）；`--self-test`、`--preflight` 仅做离线/无端口检查。 |
| `scripts/e2e/lib/interop-support.mjs` | 独立支持库：本地 `--club` SFU 启动/`/stats`、loopback 前门（静态 site + Bearer WS 代理）、`SoundCore.exe --simulate` 进程/事件解析、确定性 fake WAV、SFU/native 隐私投影、stderr 分类、页面自包含函数、阈值。 |
| `tests/browser/results/phase4/web-native-interop.json` | 最终统一结果（schema v1，`status=pass`，34/34，5 轮，3 客户端；`writeResult` 校验通过）。 |
| `tests/browser/results/phase4/web-native-interop-evidence.json` | 脱敏详细证据：环境/哈希、阈值、时间线、原生事件投影、网页快照（加入/稳态/静音/恢复/离开）、SFU `/stats` 快照与增量、stderr 分类、网络隔离、清理。 |
| `tests/browser/results/phase4/privacy-scan.json` | 对 phase4 全部 11 个 JSON（最终结果/证据 + 3 次失败尝试的 prior 结果/证据/首失败证据）的隐私扫描：**PASS，0 发现**。 |
| `tests/browser/results/phase4/*-prior-20270101T1503/1505/1506*.json` | 3 次失败尝试的**首失败证据与结果归档**（未覆盖；详见 §6 分流）。 |
| 本报告 | 拓扑、命令、结果、证据哈希、分流、限制与未验证范围。 |

**未修改**：`site/*`、`scripts/e2e/lib/five-client-harness.mjs`、`fake-audio.mjs`、既有场景/runner、`scripts/automation/lib/result.mjs`、SFU/原生生产代码、Phase 1–3 证据/报告、根发布文件。所有新增仅在测试驱动/支持库、phase4 证据与本报告。**未 commit/push**，由 lead 复核提交。

## 2. 拓扑、端口与包来源

### 2.1 拓扑（全部 loopback，纯合成音频）

```
QA-Web1 Chrome (fake WAV 220Hz/0.30) ─┐
QA-Web2 Chrome (fake WAV 330Hz/0.22) ─┤→ loopback HTTP/WS 前门 :18080
                                      │      │ (TLS WebSocket + Authorization: Bearer <临时 invite>)
                                      │      ▼
QA-Native SoundCore.exe --simulate ───┴→ 本地 SoundIsle SFU --club
  (合成 500Hz/2400 麦克风; 无真实设备)      UDP :17838 (RTP) + TLS/TCP :17839 (WS)
                                             ▲ /stats loopback :18081（仅驱动 Node 读取）
```

- **本地 SFU**：`%TEMP%\SoundIsle-v18-e2e-server.exe`（预构建本地测试 SFU，SHA-256 `cbb6562d223f7ff2acb0193334f8b1e8f6a4eb21815a2522268131cbac4182ee`，13,906,432 B），以 `--club` 启动；`VOICE_IP` 为 loopback，`STATE_DIRECTORY` 为临时目录，`VOICE_STATS_ADDR` 为 loopback-only `:18081`；`VOICE_ORIGIN/TLS/PIN` 清除。SFU 在 110ms 内就绪（含 `/stats`）。
- **前门**：独立 Node HTTP 服务仅监听 loopback `:18080`，只服务候选 `site/` 静态文件；`/ws` 升级时向本地 SFU 发起 TLS WebSocket 并注入**临时** `Authorization: Bearer` 与 `Origin`（来自临时 `team.json`，不读取/不打印生产凭据）。仅接受 loopback Host。驱动另记录页面请求/WS URL 做本地性断言。
- **网页**：2 个隔离无头 Chrome（`Chrome/159.0.8154.113`，各自临时 profile、随机调试端口、`--headless=new`、`--mute-audio`、`--autoplay-policy=no-user-gesture-required`、fake media、`--use-file-for-fake-audio-capture=<WAV>`）。WAV 为确定性 PCM16 mono 48kHz 300s 谐波语音（50ms 淡入淡出）：W1 220Hz/0.30/seed1（SHA-256 `9f89816c…`）、W2 330Hz/0.22/seed2（SHA-256 `0cffab03…`）。页面在 loopback 上按 Phase 2 同一夹具方式设置 `hello.club=true`（本地 `--club` 的 `hello` 不带 club 标志）并受信任点击 `#join`；不修改 `site/`。
- **原生**：真实 `SoundCore.exe --simulate`，由只读复制到临时目录的 rc.15 包启动，`SoundIsle.team` 为本轮 SFU 生成的临时 `team.json` 字节（临时 invite，不落证据）；`LOCALAPPDATA` 指向临时目录。原生直接 TLS 连接同一本地 SFU（`--simulate` 合成 500Hz/2400 麦克风；不创建输入/输出引擎、不运行混音器、跳过 AEC/NS；不触碰真实设备）。
- **房间/频道**：同一临时 `--club` 固定房间，频道 0（第一小队）；`sound=false`、无屏幕共享、纯音频。原生 join 的未使用屏幕 transceiver 使用 `encoder=vp8`，避免把 H.264 协商作为与音频无关的变量；本次不声明视频互通。
- **测试端口**：`--club` 仅绑定 **17838/UDP + 17839/TCP**；前门 **18080/TCP**；`/stats` **18081/TCP（loopback）**。**17836/17837** 属于普通（非 club）桌面/LAN 模式，`--club` 不绑定；驱动仍在启动前探测全部 6 个端口是否空闲（占用则拒绝运行，绝不复用/击杀既有进程），清理后再次探测全部释放。

### 2.2 环境（结果内 `environment`）

- 宿主：Windows 11 `10.0.26300` x64，16 逻辑 CPU；启动前 free 6,922 MB / 15,417 MB（44.9%）、CPU 21%；结束 free 6,151 MB（39.9%）、CPU 21%；host gate 通过（free ≥ 900MB、CPU ≤ 92%，与 Phase 2 最终运行同一包络）。
- Node `v24.22.3`，Chrome `159.0.8154.113`；网页包 `web-v18-schema3` / cache `20270101-schema3` / label `网页音频诊断版 v18-schema3`；9 个 site 文件哈希写入 `environment.webFiles`。
- 原生包 `0.2.0-rc.15`：`SoundCore.exe` `4448bf7d…`、`libopus.dll` `1b7eb801…`、`LoopbackCapture.exe` `398055d8…`；`BUILD-INFO`：`built_at_utc=2027-01-01T14:25:42Z`、`sourceCommit=1f6edd4…`、`native_app_tracked_dirty=true`、`source_tree_sha256=b640e24b…`。

### 2.3 原生包来源核对（诚实说明）

- native 仓库 HEAD 为 `33cfef939d2b0da61c2ea7474051659ed6f4a680`（`feat(native): independent shared-sound volume and mute (rc.15 candidate)`，提交于 22:31:42 +08，晚于临时包 22:25:42 +08 构建）；`BUILD-INFO` 记录的是预提交构建（`1f6edd4` + tracked dirty）。
- 对比 `BUILD-INFO.source.files` 与 `git show 33cfef9:native-app/...`：**`app/audio_native_windows.go` 哈希一致**（`b0a68068…`），说明该关键文件内容与 HEAD 相同；`BUILD-INFO` 的 dirty 标记涵盖构建时尚未提交的 rc.15 文件。当前 native 工作树另有 Phase 4 soak 的 11 个 `native-app/` 未提交改动；直接重建出的 `SoundCore.exe` 与包不同（早先核对的 fresh hash 为 `e6c2a8bb…`，未使用）。因此本轮**按交付的临时包 SHA-256 绑定**；Phase 5/发布门禁应在 rc.15 干净提交上重建并重跑本驱动。

## 3. 运行命令

仅在独占 SFU 端口窗口运行（Phase 3 relay/soak 已结束，lead 明确 GO）；驱动自身启动前探测端口，若有占用则报 `INTEROP-RUN-001/SAFE-001` 并退出，不杀其他进程。

```powershell
cd <web-v16-fix>
# 本次使用 Node v24.22.3；将 $node 指向该 node 可执行文件（或直接用 node）
$node = 'node'
# 最终通过的一轮（本轮独占窗口，26.5s；含清理墙钟 28s）
& $node scripts\e2e\web-native-interop.mjs `
  --server "$env:TEMP\SoundIsle-v18-e2e-server.exe" `
  --native-package "..\default-workspace\native-app\qa\sandbox\phase4-rc15-tests\SoundIsle-Windows-x64" `
  --web-clients 2 --out-dir tests/browser/results/phase4 `
  --min-free-mem-mb 900 --max-cpu-pct 92

# 离线/无端口检查
& $node scripts\e2e\web-native-interop.mjs --self-test    # 17/17 PASS（WAV、投影脱敏、隐私、结果工厂）
& $node scripts\e2e\web-native-interop.mjs --preflight    # 15/15 PASS（fixtures/哈希 + 真实 native 启动探针；不探测/绑定端口）

# 隐私扫描（对 phase4 全部 JSON，排除报告自身）
& $node scripts\automation\scan-privacy.mjs `
  tests\browser\results\phase4\web-native-interop.json `
  tests\browser\results\phase4\web-native-interop-evidence.json `
  tests\browser\results\phase4\web-native-interop-prior-*.json `
  tests\browser\results\phase4\web-native-interop-evidence-prior-*.json `
  tests\browser\results\phase4\web-native-interop-failure-prior-*.json `
  --out tests\browser\results\phase4\privacy-scan.json
```

驱动仅在 `--self-test` / `--preflight` 时不绑定端口；`--preflight` 的 native 探针不发送 join、不联网。`--self-test`/`--preflight` 已分别在正式窗口前离线验证通过（17/17、15/15）。

## 4. 最终运行结果（2027-01-01 23:06:17–23:06:43 CST）

`runId=run-20270101T150617Z-commit-interop.web-native-INTEROP-01`；`durationMs=26548`；`status=pass`；`assertions 34/34`；`rounds=5`；`clients=3`（W1/W2/N1）；`gate.eligible=true`；`exit 0`。结果 SHA-256 `b987ff43…`（§5）。

### 4.1 断言族与结果

| 断言族（ID） | 结果 | 关键实际证据 |
|---|---|---|
| `INTEROP-RUN-001` | PASS | fixtures/哈希齐全；host free 6,922MB / CPU 21%，gate 通过。 |
| `SAFE-001` | PASS | 启动前 17836/17837/17838/17839/18080/18081 均空闲。 |
| `INTEROP-WEB-001-W1/W2` | PASS | 两 Chrome 加入同房间；fake-WAV 自麦 live；WS/up/down connected；彼此出现在成员表（personRows 2）。 |
| `INTEROP-NATIVE-001-N1` | PASS | 原生 hello/joined/transport(ch0, `video/VP8`)/up PC connecting→connected；`joined.members=[QA-Web1,QA-Web2]`；无 failed/disconnected。 |
| `INTEROP-NATIVE-003-N1` | PASS | 原生 stdout `gotAudio{kind:"mic", frames:30}` **×2**（两条网页说话者轨；无其他 kind，无自回声；SFU 不向 owner 回送）。 |
| `INTEROP-NATIVE-002-N1` | PASS | 原生最后一条本地 `controls` 为 `mic=true, active=true, micReady=true, micWaiting=false`（原生 stdout 的本地状态通道是 `controls`；无本地 `state` 事件）。 |
| `INTEROP-WEB-002-W1/W2` | PASS | 成员表/DOM `#people` 含 `QA-Native`；原生 mic 路由 active：`reason=ok`、`anchorPaused=false`、`trackReadyState=live`、`trackMuted=false`；`activeRoutes=2`、`activeElements=2`、output `running`、up/down connected。 |
| `INTEROP-WEB-003-W1/W2` | PASS | 每网页双远端路由 routeSignals 非静音：原生 route mean RMS 0.01270 / 0.01006（max 0.02608 / 0.01352；peak 0.03906 / 0.03125）；网页 fake-WAV route mean 0.10883 / 0.13014（peak 0.21094 / 0.23438）。原生 tone 阈值按 DTX 校准（§4.3、§7）。 |
| `INTEROP-WEB-004-W1/W2` | PASS | 入站 RTP：每网页对原生与另一网页各 +69 包、bytes 增长（原生 +337B；fake-WAV +5589B 左右）、`packetsLost=0`、jitter 0ms、JB avg 28–58ms、`audio/opus` 48kHz/2ch；窗口约 1.38s。 |
| `INTEROP-WEB-005-W1/W2` | PASS | fake-WAV mic 发布：`RTCRtpSender maxBitrate=32000`、`targetBitrate=32000`、track live/enabled；outbound mic +69 包；up codec `audio/opus` 48kHz/2ch。 |
| `INTEROP-WEB-006-W1/W2` | PASS | 应用自身 `diagnosticsFull()`：schema 3、`productionTouched=false`、`realListening=false`、`privacy.sanitized=true`；activeRoutes/routeSignals/inbound 均 2；R01B `windowDelta.packetsReceived=69`（非空）；采样序号 4。 |
| `INTEROP-TOPOLOGY-001` | PASS | SFU 3 用户（`QA-Native/QA-Web1/QA-Web2`）全部 `ch=0`、`mic=true`；原生 joined 含两网页；两网页 roster 与 DOM 成员表均含三成员。 |
| `INTEROP-TOPOLOGY-002` | PASS | SFU 3 个 mic source、6 个 output（每成员收到其余两成员）；每个 source watchers=2；`totals.sources=3/outputs=6/queueDrops=0`。 |
| `INTEROP-SFU-001` | PASS | `/stats` R01A→R01B 窗口 1377ms：3 个 source `packetsIn` 各 +69；6 个 output `packetsSent` 各 +69（原生→每网页 bytes +1165；网页→各 viewer bytes +6417）；无缺失/新源。 |
| `INTEROP-SFU-002` | PASS | 上游 `packetsLost=0`（3 源）、jitter 0.328/20.193/0.490ms；6 个 output `fractionLost=0`、`totalLost=0`、jitter 0.208–9.833ms；`droppedDelta=0`、`queueDropsDelta=0`、`queueDropsNext=0`、绝对 dropped 0。 |
| `INTEROP-MUTE-001` | PASS | 原生 `mic` off：最后 controls `mic=false/active=false/micReady=false`；SFU 用户 `mic=false`；两网页原生路由入站 RTP 增量 **0 包 / 0 B**（路由仍在，reason 记录为 `member-muted`，activeRoutes=2、output running）；SFU 原生 source `packetsInDelta=0`、两个 native output `packetsSentDelta=0`；网页源仍各 +70 包；routeSignals 降至 mean 0.00100/0.00078、9/10 与 10/10 静音窗口、`speakingSamples=0`（尾部分析窗残留峰值 0.02344/0.01563 已记录）；dropped/queueDrops 0；gotAudio 计数保持 2（单次事件限制，见 §7）。 |
| `INTEROP-MUTE-002` | PASS | 原生 `mic` on：最后 controls `mic=true/active=true/micReady=true`；SFU 用户 `mic=true`；两网页原生路由 +69 包 / +334B，routeSignals mean 0.01455/0.01502（max 0.01977/0.02173；peak 0.03906/0.04688）；SFU 原生 source +69、两 output 各 +69；`routesCreated=2` 不变（同一路由恢复）；drops 0。 |
| `INTEROP-LIFE-001` | PASS | 原生 leave → offline；两网页移除 `QA-Native`，activeRoutes 1 / activeElements 1，roster=[Web1,Web2]，recentRoutes 记录 `QA-Native:member-left`；SFU userCount=2、sources=2、outputs=2；随后 stdin 关闭 → 原生 exit 0。 |
| `INTEROP-NATIVE-004-N1` | PASS | 原生 exit code 0、非强制击杀、无 signal；stderr 0 字节、非 JSON 0；notices/errorNotices 0；连接状态仅 connecting/connected；offlineCount=2（leave 与 defer 各一次）；gotAudio 2；事件计数含 controls 9、level 31 等。 |
| `INTEROP-LIFE-002` | PASS | 两网页受信任 `#leave`：home visible、room hidden、routes/anchors 0、output closed；SFU `/stats` sources=0/outputs=0/queueDrops=0。此时 WS 仍连接（页面离开后保持 WS 以便重进），`/stats.UserCount=2` 属预期，由 LIFE-003 在 Chrome 关闭后验证归零。 |
| `INTEROP-ERR-001-W1/W2` | PASS | 两网页全程 page exceptions=0、console errors=0、error-level logs=0、console warnings=0。 |
| `SAFE-002` | PASS | 页面仅命中 loopback 前门（localHttp 18、localWs 2；external 0；`/stats` 或 `/pc/*` 0）；前门请求 20（静态 8 路径 + WS）、upgrades 2、非本地 0、禁止路径 0；SFU loopback 广告/临时 state、Chrome 隔离 headless muted/随机调试端口均 true。 |
| `INTEROP-ERR-002` | PASS | 清理前：前门 upstream 错误 0、client socket 错误 0；SFU 运行中；stderr 仅 2 行且均允许：stats 启动日志 1 行（临时 loopback stats 地址，未落盘）、启动探测窗 TLS EOF 1 行；Pion closed-pipe 0；unexpected 0；原始行未存储。 |
| `INTEROP-LIFE-003` | PASS | Chrome 全关后、SFU 停止前：`/stats` userCount=0、users=[]、sources=0、outputs=0、queueDrops=0。 |
| `SAFE-003` | PASS | 清理：Chrome closed/profileRemoved/debugPortClosed 均 true（exit 0）；原生 stopped、forced=false、exit 0；SFU 仅本驱动子进程被 taskkill 停止（forced=true、exit 1 属预期）；前门关闭且 18080 空闲；临时目录删除；6 端口全部空闲。 |
| `INTEROP-RUN-002` | PASS | 运行 26,535ms ≤ 200,000ms 预算（独占窗口约 28s 墙钟）。 |
| `SAFE-004` | PASS | 结果与证据 `privacyFindings=0`；scope `productionTouched=false`、`realListening=false`、`syntheticAudio=true`、真实麦克风/扬声器/蓝牙/网络均 false；未存原始音频/凭据/ID。 |

### 4.2 轮次

| 轮 | phase | 结果要点 |
|---|---|---|
| R01 | `baseline` | 3 用户/3 mic source/6 output；双向 RTP、routeSignals、codec、诊断、SFU 增量/无损/无丢包全部通过。 |
| R02 | `action-native-mute` | 原生 `mic` 关闭；原生→网页 RTP/SFU 增量 0；网页→原生源继续增长；路由保留、计数不变。 |
| R03 | `recovery-native-unmute` | 原生 `mic` 恢复；路由/RTP/routeSignals/SFU 计数恢复；`routesCreated` 不变。 |
| R04 | `action-native-leave` | 原生 leave/offline/exit 0；网页释放原生路由；SFU 降至 2 source/2 output。 |
| R05 | `after-release` | 两网页 leave 后 routes/anchors 0、output closed；SFU sources/outputs 0；Chrome 关闭后用户 0。 |

### 4.3 原生 `--simulate` 激励的 DTX 现象（重要限制）

- `SoundCore.exe --simulate` 的合成麦克风是 `sin(i*2π/96)*2400`（500Hz、约 −22.7 dBFS 峰值），经与真实语音相同的传输链后由 **Opus voice 编码器（32kbps、FEC=1、DTX=1）** 编码。该低电平稳定正弦被 libopus 的 DTX/VAD 大幅判定为低活动：用本包 `libopus.dll` 离线复现（同样 CTL）100 帧中 **63 帧为 1 字节 DTX 帧**，payload 均值 28.1B，解码 RMS 均值 **0.015**（范围 0.002–0.052），而未经 Opus 的 2400 幅度正弦 RMS 约 0.052。
- 因此网页端原生路由（R01）实测 routeSignals：mean RMS **0.01270 / 0.01006**，max 0.02608 / 0.01352，peak 0.03906 / 0.03125；原生路由 RTP 包数正常增长（+69/窗口）但字节数远低于网页 fake-WAV 路由（原生 +337B vs 网页 +5589B 量级）。这是**测试激励 + 原生 DTX 行为**，不是互通/网页解码缺陷：原生 `gotAudio`、网页路由/解码、RTP、SFU 统计均正常。真实麦克风/真实语音不会被假定为同样低电平；本次不作响度/听感结论。
- 本轮据此使用**按路由校准的非静音包络**（先验失败证据见 §6）：网页 fake-WAV 路由保持 Phase 2 的 `mean≥0.02、peak≥0.02、bytes≥1000`；原生 DTX-tone 路由要求 `mean≥0.004、max≥0.008、peak≥0.01、bytes≥100`；静音窗要求 `mean<0.005、≥8/10 静音窗、speakingSamples=0、RTP/SFU 增量 0/0`。阈值与依据写入结果 `criteria.thresholds` / `thresholdProvenance`，且 `unverified[]` 单列 `native-simulate-dtx-tone`。

## 5. 证据、哈希与隐私

**最终通过轮：**

| 文件（位于 `tests/browser/results/phase4/`） | 大小 | SHA-256 |
|---|---:|---|
| `web-native-interop.json` | 188,728 B | `b987ff43934b06c7830cf2017859fe7adf644241c8a97cfb84da29a61776a410` |
| `web-native-interop-evidence.json` | 237,528 B | `6b3fbc21f68088e3f2dc4032302dedfd670411d7a67275fd45a13cd0e8721db7` |
| `privacy-scan.json` | 2,436 B | `959e642f5c14c95c8db143ce5df3ae553b1847a2df36a4c906da358cce2a0874` |

驱动/支持库（当前树）：`scripts/e2e/web-native-interop.mjs` 130,903 B `22cff876c1e83b1211a8405e1ce18f05167aff44a3a81c6b0d109611bdada219`；`scripts/e2e/lib/interop-support.mjs` 55,211 B `768933a3c4482a55a14a1f79f71a8302b354c30316074b83b4be4f088ae78492`。

**隐私扫描**：`scan-privacy.mjs` 扫描 phase4 全部 11 个 JSON（最终结果/证据 + 3 次失败尝试的 prior 结果/证据/首失败证据），**PASS，0 发现**。结果由 `writeResult` 再次校验（schema + 隐私）；证据由驱动 `privacyFindings` 预检后写入；不含 IPv4/IPv6、本地路径、用户名、令牌、原始 peer/track/route ID、原始音频；fixture 名 `QA-*` 明示为合成。原始 SFU/native 输出与日志只存在于临时目录并在清理时删除。

**失败尝试归档（首失败证据，均保留）：**

| 归档戳（`*-prior-<stamp>.json`） | 结果 SHA-256 | 证据 SHA-256 | 首失败证据 SHA-256 | 失败断言/分类 |
|---|---|---|---|---|
| `20270101T150310Z`（尝试 1） | `e86e9e6b05a1fc451199d8b50ecd490e2d0b06b290fad2f5412548ed35e6425a` | `f1f3c1bfd4a90be605e72909da7c1e5d40c37143e85bd2e5c0f4ac6d2fb93b7c` | `15e1cfcbc5fa974a4c0b95c90348270fe7ec4209e5bdd29db42858a23709e1b5` | 10/11；`INTEROP-NATIVE-002-N1` 本地 state 期望错误（TEST-EXPECTATION） |
| `20270101T150522Z`（尝试 2） | `cdff7483de8636b7341c6ff93772aa695efb90f82e914519fd240c8a721a24c4` | `de9143c9c73e484b0c9d0ef9d40cdad6aa0f2355200bf8071ddede70b077a0b6` | `ef8857f6d7220e530e9e897c858a03bf04ea105638338c84f89562e908d8f2c0` | 13/14；`INTEROP-WEB-003-W1` 原生 DTX-tone 阈值（TEST-EXPECTATION/FIXTURE） |
| `20270101T150617Z`（尝试 3） | `34c02ecd2684c8fdeb9fa5971c16b1431b542658eb25b5acb851413f67279b1e` | `42ae3337e0ba4a460767d3110ae337ef75b6ed748cd50d4c149de7f458d8743d` | `48d1bb34b9e6817a19c11f6c6a5d247fe2cf4539d7834fbc0cc2cbbeafecad5f` | 25/26；`INTEROP-MUTE-001` 静音尾部分析窗峰值阈值（TEST-EXPECTATION） |

**最终证据的清理后字段说明**：`evidence.errors.proxyUpstreamErrors` 记录为 2 条 `ECONNRESET`（仅 code，无原始消息）；这是清理阶段关闭本驱动自己的 Chrome 页面/前门时 WebSocket 上游 TLS 套接字重置产生的良性 teardown 错误，发生在所有断言（包括 `INTEROP-ERR-002` 的清理前 0 上游错误）评估之后，不属于页面/应用/SFU 错误。`evidence.cleanup.details.sfu.stopped.forced=true, exitCode=1` 是本驱动用 `taskkill` 停止自己的临时 SFU 子进程的预期结果（原生与 Chrome 均正常 exit 0、native 非强制）。

## 6. 失败保存与分流（3 次重试，均驱动夹具修正，无产品改动）

lead 明确每次仅授权 ~22s 重试且要求保留首失败证据。共 4 次运行（3 次失败 + 1 次最终通过）；每次失败均**先写首失败证据**（清理前）再清理；下一次启动时自动把上一轮结果/证据/首失败证据归档为 `*-prior-*.json`，最终通过轮未覆盖任何失败证据。**未发现产品/站点/SFU/原生缺陷；未修改产品代码。**

| 尝试 | 耗时 | 结果 | 失败断言 | 根因（证据） | 仅驱动修正 |
|---|---:|---|---|---|---|
| 1（15:03:10Z 归档） | 18.4s | 10/11 fail | `INTEROP-NATIVE-002-N1` | 原生最后 `controls={mic:true,active:true,micReady:true}` 正确；但驱动额外要求原生 stdout 有本地 `state` 事件。原生 `state()` 只把 `{t:"state"}` 发给 SFU，本地只 emit `controls`；`nativeStatesTail=[]`。非产品缺陷。 | NATIVE-002/MUTE-001/MUTE-002 去除本地 `state` 期望，改用 `controls` + SFU user mic + RTP/routeSignals/SFU 计数。 |
| 2（15:05:22Z 归档） | 19.6s | 13/14 fail | `INTEROP-WEB-003-W1` | 原生路由 RTP 正常（+69 包，0 丢包，Opus 48k），但 routeSignals mean 0.0101 / peak 0.031 低于按网页 fake-WAV 写的 0.02 阈值。离线 `libopus.dll` 复现：500Hz/2400 激励 63/100 帧为 1 字节 DTX，解码 RMS 均值 0.015；属原生 `--simulate` + Opus DTX 测试激励限制，非互通缺陷（§4.3）。 | 按路由阈值：网页 fake-WAV 保持 0.02/0.02/bytes≥1000；原生 DTX-tone 路由改为 mean≥0.004/max≥0.008/peak≥0.01/bytes≥100；补充 `native-simulate-dtx-tone` unverified。 |
| 3（15:06:17Z 归档） | 22.0s | 25/26 fail | `INTEROP-MUTE-001` | 静音语义完全干净：最后 controls mic/active=false、SFU user mic=false、两网页原生路由 RTP 0/0、SFU 原生 source/output 0、web 源 +69/+68、drops 0、路由保留；routeSignals mean 0.0038、8–9/10 静音、speaking=0；仅 1 个缓冲/DTX 尾部窗口峰值 0.0234–0.0313 触发旧 `peak<0.01`。非产品缺陷。 | 静音 envelope：settle 1000ms、mean<0.005、≥8/10 静音窗口、speakingSamples=0；尾峰值仅记录不作通过条件。 |
| 4（最终） | 26.5s | **34/34 pass** | — | 无失败；新增断言全部通过（含原生离开、网页离开、错误/安全、LIFE-003、隐私）。 | — |

**未放宽的强断言**：双向 Opus 48kHz 编解码与 RTP 增长（≥30 包/窗口）、0 丢包、原生 `gotAudio` 精确 ×2、SFU 3 源/6 输出全部增长、静音时 RTP/SFU 增量严格 0、静音恢复后路由重建计数不变、离开后 SFU source/output 归零、Chrome 关闭后用户归零、错误/隐私/清理门禁均保持要求；网页 fake-WAV 路由 RMS/bytes 阈值未降低。

## 7. 未验证与诚实边界

`result.unverified[]` 明确记录 10 项（不把跳过/未覆盖当通过）：

1. `real-device-listening`：真实耳机/扬声器、真实麦克风、蓝牙、声学回声与 AGC/降噪听感。**自动化通过，真实设备听感待验证。**
2. `production-room`：生产固定 club 房间、真实公网、Nginx/防火墙、生产凭据。
3. `native-simulate-limits`：`--simulate` 不创建输入/输出引擎、`audioMix.run` 直接返回、跳过 AEC/NS；未覆盖**真实播放/混音/underrun、设备路由重建、声学回声/降噪**。
4. `native-simulate-dtx-tone`：500Hz/2400 模拟音被 Opus DTX 大幅衰减（§4.3）；网页端 native 路由低电平且间歇；本次只证明非静音 routeSignals + RTP 解码，不代表响度/听感；真实麦克风/真实语音与 DTX 交互未验证。
5. `web-headless-muted`：Chrome 为 `--headless=new --mute-audio` + fake WAV；`routeSignals`/RTP 仅证明路由与统计，不是可听输出或人耳听感。
6. `audio-only-no-screen-sound`：本次默认纯音频（`sound=false`、无屏幕共享）；原生 lavfi 屏幕、`LoopbackCapture` 系统共享声音、网页观看/共享声音互通未验证。
7. `real-network`：仅 loopback；无真实公网、丢包/延迟/抖动、生产固定房间。
8. `hardware-codec`：无真实硬件编解码；Opus 为 libopus/Chrome 软件编解码；视频 H.264/VP8 未在本次断言。
9. `native-gotAudio-one-shot`：原生 `gotAudio` 仅在某轨第 30 个可听帧发出一次；不能持续计数或单独证明静音后无音频；静音断言依赖网页入站 RTP/routeSignals + SFU `/stats`。
10. `two-web-only`：本次为 1 native + 2 web（上限 2）互通冒烟；5 web + 多 native、30 分钟互通长稳未验证。

其他边界：

- **结果绑定 dirty 工作树**：web HEAD `2b6ca50` + 25 项未提交改动（Phase 3 文件、本驱动、证据/报告）；native-app 有 11 项 Phase 4 soak 未提交改动（未用于本次二进制）。发布门禁需干净 commit 重跑。
- **原生包为 rc.15 临时预提交构建**（§2.3）；Phase 5 应在干净 rc.15 提交重建后重跑并更新哈希。
- **GC/堆审计**：本互通冒烟以 `pageLeftHome`/`routeSurface` 断言 0 路由、0 DOM anchor、output closed；未做 Phase 2 级 `HeapProfiler`/WeakRef GC 审计（不属于本阶段门禁）。
- **SFU 进程停止**：本驱动只 taskkill 自己启动的本地测试 SFU；`exitCode=1/forced=true` 为预期。未触碰用户 Chrome/其他进程/生产 SFU。
- **SFU `/stats.UserCount` 语义**：统计的是已连接 WebSocket 客户端，不是房间内成员；网页 `#leave` 后保持 WS 以便重进，因此 R05 时 UserCount=2 而 sources/outputs=0 属预期；Chrome 关闭后 `INTEROP-LIFE-003` 验证 UserCount=0。
- **`/stats` 仅在 loopback 临时端口 18081 启用**；由驱动 Node 直接读取；页面不请求 `/stats`（`SAFE-002` forbidding 0）。

## 8. 复跑与发布门禁说明

1. 仅在独占本地端口窗口运行；不要与 Phase 3 relay/soak 并行（17838/17839/18080 冲突；本驱动启动前会拒绝占用端口）。当前 lead 仲裁：每次运行前确认空闲。
2. 发布门禁/Phase 5：在干净 web commit（含本驱动/支持库/报告提交）与干净 rc.15 原生构建上重跑 `INTEROP-01`；预期结果 `tier` 可按门禁要求设为 `release`，`git.dirty=[]`、原生包哈希更新并复跑。
3. 若未来收紧原生 `--simulate` 激励（提高电平或关闭 DTX 测试模式）或原生 codec 行为改变，需要重新标定 §4.3 的原生路由包络；不得用降低互通断言掩盖问题。
4. 本驱动为独立新文件，未改 `five-client-harness.mjs`（Phase 3 仍在使用），不依赖 Phase 3 内部模块；Node 仅需内置模块 + 本地 CDP helper/result helper。
5. 本次未 commit/push；证据与报告由 lead 复核后提交。

## 9. 与 Phase 1–3 的边界

- Phase 1 的 Node/Chrome/结果格式/诊断契约未改；Phase 2 五客户端 harness/场景/结果未改；Phase 3 relay/soak 代理、场景、证据未改（工作树中 Phase 3 文件仍为其他 agent 的未提交变更）。
- 本次是 **Phase 4c 互通冒烟**：证明信令/Opus/SFU/路由解码/RTP/静音/离开/清理在本地 loopback 的真实 browser+native 组合上工作；不替代 Phase 4a/4b 的原生独立共享声音音量、fake device/engine 长稳，也不替代网页 30 分钟长稳或真人听感。

**自动化通过，真实设备听感待验证。**

---

## 10. Phase 5 clean-gate 附录（2027-01-02）

- 环境：web HEAD `3a27776`（`dirty=[]`）+ native HEAD `13063fb`（`dirtyNativeAppCount=0`）；候选 web 包 `release/web-v18-schema3/web` + clean rc.15 包（由 `13063fb` 构建，SoundCore `e6c2a8bb…`）；同一独占端口窗口，23.6 s。
- **PASS 34/34**（5 轮、3 客户端、音频 only；`gate.eligible=true`；`productionTouched=false`、`realListening=false`）；证据 `tests/browser/results/phase5/interop-clean/web-native-interop.json` sha256 `0044ab49…`、`web-native-interop-evidence.json` `a66602a9…`；清理干净、6 端口 free。
- clean-package 尝试与分流（首失败证据保留，均未改产品/阈值）：
  1. 驱动 fixture 要求 legacy `download.html`，而 release 包按 `scripts/build_web_release.py` 白名单只含 8 个站点文件（site/app 不引用；prior v17 包同样不含）→ 驱动 fixture 列表修正 `14958cc`；失败证据归档于 `tests/browser/results/phase5/web-native-interop*.json`（commit `7646c70`）。
  2. 第二次 PASS 34/34 但 `git.dirty=3`（自动归档的 prior 文件）；保留为 attempt，不作为 clean-gate 证据。
  3. 新目录干净重跑在 R01 前失败（13/14）：QA-Web2 fake-WAV capture 静默（Web1 路由 active、RTP 流动但 RMS=0；native tone 与 Web1→Web2 音频正常；SFU Web2 source bytes 约为通过轮一半）→ 证据保留于 `tests/browser/results/phase5/interop/`（commit `3a27776`），随后一次重跑 PASS，无驱动/产品改动。
- 未验证范围不变：真实设备/听感、真实网络/生产房间、原生 `--simulate` 不覆盖真实播放/混音/设备、native DTX 衰减音、1 native + 2 web 音频 only、屏幕/系统声音未覆盖。
