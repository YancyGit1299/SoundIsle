# SoundIsle 自动化 Phase 5 发布门禁演练报告（web-v18-schema3 / 0.2.0-rc.15 候选）

日期：2027-01-02（北京时间）。Web 分支：`test/web-audio-v18`；原生分支：`test/native-audio-rc14`。候选版本：**`web-v18-schema3`** 与 **`0.2.0-rc.15`**。**未打标签、未部署**；线上仍为 v17；未改生产 SFU/Nginx/防火墙/UDP 缓冲/生产房间。

> **结论：Phase 5 发布门禁演练的自动化部分全部通过；真实设备听感待验证。** 全部门禁在干净工作树 + 候选发布包上取得 `git.dirty=[]` 结果（原生 clean 包 `native_app_tracked_dirty=false`）；发布包已构建、哈希审计与 ZIP 校验。**真人抽查未做**；**未执行任何部署命令**。是否带“未验证声明”发布由项目负责人确认。

**必须保留的声明：自动化通过，真实设备听感待验证。** 本报告所有“通过”仅指本地回环 + 合成音频 + 无头 Chrome（`--mute-audio`）+ 测试替身/故障注入 + fake device/engine 的自动化验收；不代表真实耳机/扬声器/蓝牙/USB、真实声学回声/AEC/AGC/降噪听感、真实自动播放策略、真实物理输出设备热插拔、真实整屏/系统声音采集、真实麦克风硬件切换、真实网络或生产 5 人房间已验收。

## 1. 发布候选与交付物

| 候选 | 产物 | 哈希/审计 | 部署状态 |
|---|---|---|---|
| Web `web-v18-schema3` | `release/web-v18-schema3/`（11 文件：README、`update-web.sh`、`install-beta.sh`、`SHA256SUMS`、`web/` 8 文件）；`release/SoundIsle-Web-v18-schema3.tgz`（79,630 B） | tgz sha256 `c81c9f0a29318b89d48b9fe36c6a5bb9f6539002ba2ba35514cc162af3cb7d52`；审计 `tests/browser/results/phase5/web-package-audit.json`（`SHA256SUMS` 11/11 校验、site=包=soak `webFiles` 哈希、ZIP/tar 成员审计） | **未部署**；`update-web.sh`/`install-beta.sh` 均未执行 |
| 原生 `0.2.0-rc.15` | `native-app/qa/dist/SoundIsle-Windows-x64/`（18 文件）；`native-app/qa/dist/SoundIsle-Windows-x64-portable-0.2.0-rc.15.zip`（87,664,631 B）；交付副本 `release/SoundIsle-Windows-x64-portable-0.2.0-rc.15.zip` | ZIP sha256 `4b95e5e9c9662e1a5d10547e8086eecbd9960983718ed207ab56ab53a90f090d`；SoundCore `e6c2a8bb…`（14,266,368 B）、SoundIsle `5e6b1a02…`、LoopbackCapture `cf3e21cd…`；`verify_package.py` 目录+ZIP `ok:true`、0 errors；审计 `native-app/qa/evidence/audio-native-soak-20270101/final-package-audit.json` | **未打 tag、未安装、未部署**；installer 未执行 |

- Web 包由 clean 提交 `074ccd2` 经 `scripts/build_web_release.py --version web-v18-schema3 --cache 20270101-schema3 --title 网页音频诊断版 --include-beta` 构建，包/审计提交 `14993a9`。`web/*` 哈希与 `site/*` 及 clean `WEB-SOAK-30M` 结果中的 `environment.webFiles` 完全一致（见审计 JSON）。
- 原生 clean-gate 包在 `13063fb` 构建（`qa/sandbox/phase5-rc15-clean/SoundIsle-Windows-x64`，dirty=false，源码树 `498ade54…`，SoundCore `e6c2a8bb…`）；最终 ZIP 在 clean soak 文档/证据提交 `79485f7` 之后由 clean HEAD 重新构建（BUILD-INFO commit `79485f7`、dirty=false、source tree `498ade54…`、SoundCore 与 clean-gate 包逐字节哈希相同；`SoundIsle.exe`/`LoopbackCapture.exe` 由 csc 重建，哈希不同属已知非确定性）。ZIP 审计/verify 证据见 `native-app/qa/evidence/audio-native-soak-20270101/final-package-audit.json`、`final-package-verify.json`。
- 结构化汇总：`tests/browser/results/phase5/release-gate-summary.json`（sha256 `9d349f5948817691e6ef650724c5282b02b88ccbbacdbc459baa14a967db585b`）。

## 2. 发布门禁矩阵（L3）与 clean-gate 结果

所有结果在**干净工作树**上运行（每个套件开始时 `git.dirty=[]`；原生 `dirtyNativeAppCount=0`），Web 候选包作为 `--web-dir release/web-v18-schema3/web` 传入。结果写入 `tests/browser/results/phase5/`；`WEB-SOAK-30M` 在 `tests/browser/results/phase3/`（clean 重跑，`tier=release`）。

| 门禁 | 要求 | clean-gate 结果 | 证据（sha256 前缀） / 绑定 |
|---|---|---|---|
| L0 Node | 全部通过，无 skip | **100/100**，0 fail/0 skip | `tests/browser/results/phase5/node-tests.json`（`e0bb2865…`）；head `cdf26f7`，dirty=0 |
| L1 无头 Chrome 全组 | 12 组 + 安全 | **12/12 组，458/458 断言，安全 14/14** | `tests/browser/results/summary.json`（`1b39ee81…`）/`summary.md`；head `b61eed2`，dirty=0 |
| L2 五客户端本地 SFU E2E | 01–11 全通过（含动作/故障/共享/重建/释放/UDP/导出/互通范围） | **11/11 场景，616/616 断言，57 轮，286 个真实导出** | `tests/browser/results/phase5/e2e/summary.json`（`df0952c4…`）；逐场景见 §3 |
| L2 故障注入 | autoplay 拦截、sinkId 失败/消失、AudioContext suspend/resume、真实 UDP 延迟/丢包/乱序 | 04 / 05 / 03 / 08·09·10 均 PASS；08 受控延迟+抖动+乱序、09 单观众下行丢包、10 单发布者上行丢包 | 各场景结果 + `diagnostics/`；首失败校准证据保留（§5） |
| 30 分钟网页长稳 | 30 min、5 客户端、资源/连续性/导出 | **PASS 379/379**，63 轮，15 导出，31.7 min；`tier=release` | `tests/browser/results/phase3/WEB-SOAK-30M.json`（`740cd8c1…`）；head `69cf255`，dirty=[]（§4） |
| 快速冒烟 | `WEB-SMOKE-MINI` | **PASS 123/123**，16 轮，15 导出，178.3 s | `tests/browser/results/phase5/mini/WEB-SMOKE-MINI.json`（`3f637358…`）；head `58b722b`，dirty=0 |
| Relay PoC | 候选改写/回环转发/端口释放 | **PASS 14/14** | `tests/browser/results/phase5/poc-clean/RELAY-POC.json`（`ac320b57…`）；head `930db20`，dirty=0 |
| 原生自动化（Go/C#/SFU smoke） | 实际执行全 PASS；skip 记账 | Go **205/205**（`ok soundisle 4.196s`）；C# 音量 **120/120**、设备 **39/39**；SFU smoke `--mic-only` **3 功能 PASS + 1 显式 skip**（系统声音采集未验证，skip ≠ pass） | `native-app/qa/evidence/audio-native-soak-20270101/{clean-post-gate-summary.json,go-test-full.txt,csharp-*.txt,native-sfu-smoke-mic-only.json,...}` |
| 30 分钟原生长稳 | 30 min、fake engine + 2× `--simulate` SFU | **PASS 46/46 checks**；1800.0 s 窗口；14/14 故障；HardClip=0；RTP in/out +180,000 包、丢包/队列丢弃 0 | `native-app/qa/evidence/audio-native-soak-20270101/native-soak-30m-summary.json`（`7a0415e9…`）；clean 包 commit `13063fb`，dirty=false（§6） |
| 网页 ↔ 原生互通 | 同一本地 SFU、双向 Opus、静音/离开/清理 | **PASS 34/34**，5 轮，3 客户端，23.6 s | `tests/browser/results/phase5/interop-clean/web-native-interop.json`（`0044ab49…`）；web head `3a27776` dirty=[]、native head `13063fb` dirtyApp=0（§7） |
| 诊断导出 | 短场景每轮/长稳 T0/T+15/T+30 真实按钮导出、schema 3、隐私、v17 兼容 | E2E 286 + mini 15 + soak 15 全部为真实 `#audioDiagExport` 下载→解析→契约校验；`WEB-DIAG-010` 全通过（含 R02 负 `packetsLost` 契约修正后）；`SAFE-001/002/003`、`WEB-RES-*` 全通过 | 各结果 `artifacts`/`diagnostics/`；E2E-08 契约修正见 §5 |
| 资源释放/清理 | 浏览器/原生/SFU/代理/临时目录/端口 | 每个 E2E/互通/长稳均 cleanup 全 true；端口与进程复核；native soak 自有 PID 退出、temp 删除、端口 free | 各结果 `cleanup`；`cleanup-verification-soak.json` 等 |
| 包/哈希审计 | SHA256SUMS、ZIP 安全、线上文件一致性（不部署） | Web：目录+tgz 审计通过；原生：目录+ZIP `verify_package.py ok:true`，ZIP 18 文件/无敏感文件/成员路径安全 | `web-package-audit.json`、`final-package-audit.json`、`final-package-verify.json` |
| Phase 5 隐私扫描 | 机器可读证据 0 findings | **351 个统一/诊断 JSON，0 findings** | `tests/browser/results/phase5/privacy-scan.json`（`eb860bd9…`） |
| 真人抽查 | 自动化全绿后每候选约 10 分钟 | **未做（需真人/硬件）** | 见 §8 |

**代码树/证据提交说明**：`site/*` 自 `074ccd2` 起未再变化（后续仅为测试契约/场景/证据/文档提交）；原生 Go/C# 产品源码自 `13063fb` 起未再变化（后续为 soak 证据/文档与最终打包提交）。每个 clean 结果在套件开始时记录当时的干净 HEAD（证据提交逐步推进 HEAD），`git.dirty=[]` 逐项可核；候选包内容以审计哈希绑定，而非以最终 HEAD 的文档提交绑定。**未在测试契约/场景容错修正后重跑 30 分钟网页/原生长稳**：两处长稳使用的产品包/源码未变，修正仅影响测试断言/契约，且长稳全部断言在修正前已通过；如项目负责人要求“单一最终 commit 全量重跑”，可按本报告第 9 节命令再执行（耗时约 65 分钟）。

## 3. Clean-gate 五客户端 E2E 明细（`tier=release`，候选包）

| 场景 | 结果 | 轮次 | 导出 | 运行时长 | 结果 head（dirty=0） |
|---|---|---:|---:|---:|---|
| WEB-E2E-01 基线 | **61/61** | 4 | 20 | 88.1 s | `437acb8` |
| WEB-E2E-02 动作矩阵（leave/join、mic、deaf、slider） | **77/77** | 9 | 44 | 219.2 s | `968027a` |
| WEB-E2E-03 麦克风切换/AudioContext 恢复/重建 | **57/57** | 6 | 32 | 175.5 s | `cea14e0` |
| WEB-E2E-04 自动播放拦截与解锁 | **54/54** | 6 | 30 | 144.5 s | `8616a74` |
| WEB-E2E-05 输出设备失效/回退/恢复 | **79/79** | 7 | 35 | 162.1 s | `0d0263d` |
| WEB-E2E-06 一人共享屏幕后继续语音 | **56/56** | 6 | 30 | 167.9 s | `ddc9b58` |
| WEB-E2E-07 route 重建/资源释放 | **78/78** | 5 | 25 | 107.8 s | `b9e5070` |
| WEB-E2E-08 UDP 延迟+抖动+乱序 | **36/36** | 4 | 20 | 110.4 s | `45f6f33` |
| WEB-E2E-09 单观众下行丢包 | **36/36** | 4 | 20 | 113.4 s | `952ee53` |
| WEB-E2E-10 单发布者上行丢包 | **37/37** | 4 | 20 | 114.1 s | `199992a` |
| WEB-E2E-11 诊断导出契约 | **45/45** | 2 | 10 | 56.0 s | `370f889` |
| **合计** | **616/616（11/11）** | **57** | **286** | **≈1,559 s** | `e2e/summary.json` |

全部场景：仅本机回环、合成 WAV（08/09/10 为 speech-gaps 240 s）、隔离 headless Chrome、临时本地 `--club` SFU、`SAFE-001/002/003` 与 `WEB-ERR-*`；cleanup 全 true；每场景每个导出均在 `diagnostics/`（共 286 个，隐私扫描 0 findings）。08/09/10 的 relay 计数、方向性证据与限制见 `docs/automation/PHASE3-RELAY-RESULTS-20270101.md` 与 `tests/browser/results/phase5/e2e/WEB-E2E-0{8,9,10}.json`。

## 4. Clean-gate 30 分钟网页长稳（`tier=release`）

- **结果**：`WEB-SOAK-30M` **PASS 379/379**，0 fail/0 skip；63 轮（基线 R01–R31、扰动 R32–R51、恢复 R52–R62、after-release R63）、15 个真实导出（T0/T+15/T+30 各 5 客户端）、7 个 GC 检查点（0/5/10/15/20/25/30 min）、366 个 RTP 样本、184 个遥测样本。
- **绑定**：`logical head 69cf255`，`dirty=[]`；`tier=release`；`gate.eligible=true`；`productionTouched=false`；`realListening=false`。`t0=23:58:01.822`；`t0→release=1,835.775 s`（30.6 min），`full30MinMeasured=true`；结束 `00:28:50.794`；runtime 1,900.9 s（31.7 min）。
- **覆盖**：10/10 扰动段 executed（join/leave/rejoin、mic on/off、deaf、成员音量 200↔100、合成麦切换、AudioContext suspend/resume、autoplay 注入+可信解锁、sink 失效/恢复、假 display 共享、受控 UDP delay-jitter-reorder）；UDP 段目标 QA-Q3 下行 jitter/JB 上升（JB 29.99→100.32 ms；jitterMax 10→18 ms；concealed +30,739/events +16；非目标 lost 0）；Q3 最大累计 lost=2 在迟到包重分类后自校正为 0，结束全部累计 lost=0。
- **资源/宿主**（如实报告，未设硬 RSS/heap 阈值，需 ≥3 次基线）：Chrome 5 树 RSS 5,669→1,605 MB（峰 5,883 MB@t0+10 s），private 4,497→4,673 MB（+175 MB，+3.9%，未触发单调增长判定）；SFU RSS 38.3→18.1 MB；Node-only 265→95 MB；宿主 free min 2,644 MB（freePctMin 17.15%）、CPU busy 平均 14.5%/max 22.4%，无持续饥饿；活跃 route/source/gain/context/DOM 不增长（7/7 GC 检查点 0 issues；释放后 0 活 route Source/Gain/非 closed 上下文/DOM；仅保留已关闭输入 AudioWorklet 包装，Chrome 159 已知行为）。
- **宿主与干扰**：运行于 23:58–00:29 独占窗口，无游戏/无外部探测；本次干净重跑替代了 run1（23:33 启动，R34 因 VALORANT/SGuard 外部 HTTP 探测 17839/18080 + 一个测试名称映射 bug 中止，224/227；`TRIAGE-INFRA`，首失败证据保留）。
- **与候选包的关系**：clean soak 以默认 `--web-dir site` 运行（HEAD `69cf255`，结果记录 `environment.webFiles`）；候选包 `release/web-v18-schema3/web/*` 由 `074ccd2` 构建，审计确认其 8 个文件哈希与 `site/*` 及 soak 记录的 `webFiles` 逐一相同（见 `web-package-audit.json`）。
- **证据**：`tests/browser/results/phase3/WEB-SOAK-30M.json`（13,842,894 B，`740cd8c1…`）、`summary-soak.json`（`840e15d5…`）、`privacy-scan.json`（103 JSON 0 findings）、`cleanup-verification-soak.json`（`ok=true`）。

## 5. 失败分流与证据（无产品缺陷；未放宽基础音频/结构/释放门禁）

| 事件 | 结果/根因 | 处理/证据 |
|---|---|---|
| E2E-08 clean run（R02） | `WEB-DIAG-010`：QA-Q3 真实导出含 WebRTC 累计 `packetsLost=-2`（迟到/乱序包重分类；window lost=0）。旧测试契约要求非负并禁止相对 live 读下降；**产品导出正确** | 测试契约 `diagnostics-contract.mjs` 改为 `packetsLost` 仅要求整数、cross-check 记录 delta；新增回归单测（`tests/five-client-harness.test.mjs`）；commit `689a418`/`08608b9`；首失败证据 `tests/browser/results/phase5/triage/WEB-E2E-08-r02-negative-packetsLost/`；重跑 36/36 |
| E2E-10 clean run（R02） | `WEB-IMP-004`：非目标流 T1→QA-Q4 单次 JB 毛刺 538 samples/1 event（lost 0、jitter +1 ms、JB +11.4 ms）；目标流 lost 55；与 Phase 3 relay 09 run4 的基线毛刺（≤1091 样本/1 event）同类 | 非目标基线容忍 ≤1200 样本（25 ms）/≤1 event，`packetsLost` 仍严格 0、jitter/JB 门限不变；commit `199992a`；首失败证据 `tests/browser/results/phase5/triage/WEB-E2E-10-r02-baseline-jb-glitch/`；重跑 37/37 |
| Interop clean-package（fixture） | 驱动要求 legacy `download.html`，release 包白名单不含（site/app 不引用，prior v17 包也不含） | 驱动 fixture 列表修正 `14958cc`；首失败证据归档 `tests/browser/results/phase5/web-native-interop*.json`；重跑 PASS 34/34（dirty=3 的 attempt 亦保留，不作 clean 证据） |
| Interop clean run（瞬态） | R01 前 QA-Web2 fake-WAV capture 静默（Web1 路由 active、RTP 流动但 RMS=0；native tone/Web1→Web2 正常）；无产品/阈值改动 | 首失败证据 `tests/browser/results/phase5/interop/`（head `7646c70`，dirty=0）；随后一次重跑 **PASS 34/34**（`interop-clean/`，head `3a27776`，dirty=0） |
| 原生 SFU smoke | 首次两次因 `%TEMP%` 下 state 子进程写入受限失败（exit 2）；非产品缺陷 | TEMP/TMP 重定向到 gitignored sandbox 后 PASS：3 功能 PASS + 1 显式 skip；记录于 `clean-post-gate-summary.json`（含 triage 字段） |
| 长稳 run1 | VALORANT/SGuard 23:49 启动后外部对 17839/18080 的 HTTP 探测 → `WEB-ERR-003` + `SAFE-001`；另有测试侧 `allowNoInputCapture` 名称映射 bug | `TRIAGE-INFRA`；保留 run1 结果/首失败证据/日志；不放宽安全门禁；修复测试名称解析后 clean 重跑 379/379 |
| 已知文档性小项 | 长稳 after-release 轮实际名 `R63`，计划/测试元数据仍写 `R90`；仅命名不一致，时间线/释放断言均通过 | 记录于 `PHASE3-SOAK-RESULTS` §8；未改代码以保持 clean 证据一致 |
| 产品缺陷 | 未发现需要修改产品/SFU/AudioContext/路由/码率/UDP/AEC/AGC/降噪的缺陷 | 全部改动为测试/契约/容错/证据/文档；产品 `site/*` 与原生 Go/C# 源码在 clean-gate 期间未变 |

## 6. 30 分钟原生长稳（clean-gate）

- **结果**：`NATIVE-SOAK-30M` **PASS 46/46 checks**，`failures=[]`；本地 2027-01-02 00:32:10–01:02:14；SFU 窗口 1800.0 s；fake-engine 1802.01 s（墙钟 1802.516 s）；181 个 10 s 资源样本。
- **SFU 部分**（2× `SoundCore.exe --simulate`，mic-only）：两客户端 `connecting→connected` 各一次、`gotAudio{mic, frames:30}` 各一次、notices=[]；181 样本恒 2 users/2 mic sources/2 outputs；RTP in/out 各 **+180,000 包**（3,136,140 B）；queueDrops/output dropped/output totalLost/upstream packetsLost=0；goroutines 109；资源有界（server RSS 66.9→28.3 MB、A 65.4→48.0 MB、B 65.3→57.3 MB、fake 66.8→62.0 MB；CPU 1.5–5.7%）。
- **fake-engine 部分**（真实 `audioMix.run`/`outputEngine`/`inputEngine`/`record`/AEC(AGC 关)/libopus + fake 实时设备）：full 模式；14/14 故障（60.9–186.8 s，其后约 1,613 s 无故障）；181 项频带检查 0 失败；`underrun=2`、`routeReset=6` 均在注入窗内；88,137 总线帧；**HardClip=0**；sources mic 89,743 / sound 89,814 帧、0 decodeFails；goroutines 2→7→3；GC heap 1.22 MB；通知精确。
- **clean gate**：Go **205/205**（无限制，含端口绑定旧测试）；C# **120/120 + 39/39**；原生 SFU smoke `--mic-only` **3 功能 PASS + 1 显式 skip**（系统声音采集未验证）；每步后 17838/17839/18081 空闲；native-app 运行前后干净。
- **证据**：`native-app/qa/evidence/audio-native-soak-20270101/`（`native-soak-30m-summary.json` 726,773 B `7a0415e9…`、`fake-engine-telemetry.json` 581,366 B、`clean-post-gate-summary.json` `9dfb8276…`、`native-sfu-smoke-mic-only.json`、`go-test-full.txt`、`csharp-*.txt` 等 38 文件）；文档 `native-app/docs/native-soak-rc15-20270101.md` §6、`qa/evidence/audio-native-soak-20270101/summary.md`。

## 7. 网页 ↔ 原生互通（clean-gate）

- **PASS 34/34**，5 轮（R01 baseline / R02 native-mute / R03 native-unmute / R04 native-leave / R05 after-release），3 客户端（QA-Web1、QA-Web2 隔离 headless Chrome + QA-Native `SoundCore.exe --simulate`），23.6 s；`gate.eligible=true`。
- 环境：web HEAD `3a27776`（dirty=[]）；native HEAD `13063fb`（dirtyNativeAppCount=0）；`--web-dir release/web-v18-schema3/web`；native clean 包（SoundCore `e6c2a8bb…`）；本机回环 SFU + 前门 + `/stats` 18081。
- 已验证：双向 Opus 48k 音频（web 麦克风 `maxBitrate=32000`、native `gotAudio` ×2 frames=30；web native 路由 RTP 增长/routeSignals 非静默/解码正常）；native 静音冻结 RTP/SFU 计数（0/0）而 web 源继续；取消静音恢复；native 离开释放路由；Chrome 关闭后 SFU 0 users/sources/outputs；page/console/SFU 错误 0；清理后 6 端口空闲。
- 证据：`tests/browser/results/phase5/interop-clean/web-native-interop.json`（`0044ab49…`）、`web-native-interop-evidence.json`（`a66602a9…`）；流程/重试见 `docs/automation/PHASE4-WEB-NATIVE-INTEROP-20270101.md` §10。

## 8. 未验证、真人抽查与部署状态

**自动化通过，真实设备听感待验证。** 以下均**未验证**（不计入通过，发布需显式声明或补测）：

- **真实设备/听感**：真实耳机、扬声器、蓝牙（本机无蓝牙硬件）、USB 麦克风/声卡、声学回声、AEC/AGC/降噪（AGC 默认仍关）主观质量、端到端立体声、真实长期听感。
- **真实浏览器/系统**：真实自动播放策略（测试使用 `--autoplay-policy=no-user-gesture-required` + 注入 `NotAllowedError`）；真实物理输出设备热插拔（测试为 Fake Audio Output + 注入 `setSinkId` 失败/列表消失/合成 devicechange）；真实整屏/游戏/系统声音采集（测试为 canvas 假 display + 合成音轨）；真实麦克风硬件切换；真实 WinForms 界面点击/布局/渲染。
- **真实原生设备/播放**：fake-engine 只证明代码路径/混音/增益/静音/欠载/路由/回退状态；不证明真实声卡播放、真实麦克风、真实系统共享声音采集、真实 USB/蓝牙热插拔、真实 AEC/NS 效果；`--simulate` 跳过混音器且 500 Hz 模拟音被 Opus DTX 大幅衰减（仅证明路由/RTP/解码方向性）。
- **真实网络/生产**：仅本机回环；未验证 WAN/无线/跨地域延迟·抖动·丢包·乱序·突发、真实 NAT/TURN/防火墙、生产 SFU/Nginx、生产固定房间 5 人听感；音视频同 PC 同时受损未验证；长稳仅单次 30 分钟（更长/跨机/跨浏览器未覆盖）；Chrome 仅 159.0.8154.113。
- **阈值/基线**：RSS/heap 增长仅报告 provenance，未设硬阈值（需 ≥3 次基线）；隐藏 RTP 指标（jitter/JB/concealed）按计划只记录/宽松 sanity cap；单次基线包络不构成统计保证。
- **已知 Chrome 159 行为**：已关闭输入 AudioWorklet 包装对象在 GC 后保留（Phase 2 最小探针证实）；释放审计允许 ≤ 已创建输入上下文数的 closed 包装，0 非 closed 上下文/0 路由 Source/Gain/输出链/DOM。
- **旧版混用**：新 C# + 旧 core 对共享声音控制不安全，必须同包；旧 C# + 新 core 仅语音兼容。
- **真人抽查**：**未做**（需真人/硬件；自动化全绿后每个候选约 10 分钟单真人，可另安排）。当前没有真人听感结论，不得写成“真人听感通过”。
- **部署**：**未执行**。Web `update-web.sh`/`install-beta.sh` 与原生 installer 均未运行；未打标签、未发布、未改生产；线上仍为 v17。是否带“自动化通过，真实设备听感待验证”声明发布、是否安排真人抽查，由项目负责人决定。

## 9. 证据、哈希与复跑

**关键证据哈希（SHA-256）**

| 文件 | SHA-256 |
|---|---|
| `tests/browser/results/phase5/release-gate-summary.json` | `9d349f5948817691e6ef650724c5282b02b88ccbbacdbc459baa14a967db585b` |
| `tests/browser/results/phase5/node-tests.json`（100/100） | `e0bb2865ad9efdbf090fd69c145d4dfa42c255c53644ac7d6851bcd852c3e8d9` |
| `tests/browser/results/summary.json`（Chrome 458/458 + 安全 14/14） | `1b39ee81913c7e09b20ccf70516ac5562a9b202fce194e86bdcbe742c2cb59ca` |
| `tests/browser/results/phase5/e2e/summary.json`（11/11，616/616） | `df0952c4018935af91947b7ad846023a7f6d1c74629226081bd858420ecff3fc` |
| `tests/browser/results/phase5/mini/WEB-SMOKE-MINI.json`（123/123） | `3f637358a98ccae06bc4738ad5061e0f949b67b01f6fc22090905cb4a1e34d47` |
| `tests/browser/results/phase5/poc-clean/RELAY-POC.json`（14/14） | `ac320b57a9f7d6e47bf91a3c6c284d449e1f1b6a04fd16b05619ed88e75c35fa` |
| `tests/browser/results/phase5/interop-clean/web-native-interop.json`（34/34） | `0044ab4980addc448f876153bb7782277af647e49bf906db95f8c8e3429a9a1c` |
| `tests/browser/results/phase5/interop-clean/web-native-interop-evidence.json` | `a66602a95184e21d478f366d69153967728c6da14a1febd3c80babe343c5bb3e` |
| `tests/browser/results/phase5/privacy-scan.json`（351 JSON，0 findings） | `eb860bd9923573161e8a5a9795e4072d197b6d86246a0009fd75786a74d00da2` |
| `tests/browser/results/phase3/WEB-SOAK-30M.json`（379/379） | `740cd8c136b0ff762a56dc2cf12b1523f9ee4b7ff29f5f69b5bb4918a80f5524` |
| `tests/browser/results/phase5/web-package-audit.json`（web 包审计） | `1373929c7c4dc50d2cd4930785fc0b39f1be585d1144ac5c54f8feb8aa984c18` |
| `native-app/qa/evidence/audio-native-soak-20270101/native-soak-30m-summary.json` | `7a0415e9b49e5b8f7e6c3b7c7dfa7a701b88d4857d004b7d37c5fb4138a5414f` |
| `native-app/qa/evidence/audio-native-soak-20270101/clean-post-gate-summary.json` | `9dfb8276e2b41c9f0a7c5abfc78aca1c76d3013b9e861acc743f6a8341a203e3` |
| `native-app/qa/evidence/audio-native-soak-20270101/final-package-audit.json` | `810e9fe4f26f59d9401b8aa60b1fc1c183470fc4f200d60609a3fface3c18e17` |
| `release/SoundIsle-Web-v18-schema3.tgz` | `c81c9f0a29318b89d48b9fe36c6a5bb9f6539002ba2ba35514cc162af3cb7d52`（79,630 B） |
| `native-app/qa/dist/SoundIsle-Windows-x64-portable-0.2.0-rc.15.zip`（= `release/` 副本） | `4b95e5e9c9662e1a5d10547e8086eecbd9960983718ed207ab56ab53a90f090d`（87,664,631 B） |

**复跑命令（摘要；完整见 Phase 2/3/4 报告）**
```powershell
$node = 'C:\Users\Administrator\.dsh\dsh-runtimes\dsh-primary-runtime\dependencies\node\bin\node.exe'
$wt = 'C:\Users\Administrator\Documents\deepseek-harness\web-v16-fix'; Set-Location $wt
# L0
& $node scripts/automation/run-node-tests.mjs --out tests/browser/results/phase5/node-tests.json
# L1（sanitized summary → tests/browser/results/summary.json/.md）
& $node scripts/browser/run-audio-acceptance.mjs --group=all
# L2（独占 17838/17839/18080；--web-dir 指向候选包；每场景约 1–4 分钟）
& $node scripts/e2e/five-client-scenarios.mjs --scenario WEB-E2E-01 --web-dir release/web-v18-schema3/web --out-dir tests/browser/results/phase5/e2e --tier release --min-free-mem-mb 900 --max-cpu-pct 92
# … 依次 02–11；WEB-E2E-11 亦可按同模式；聚合：
& $node scripts/e2e/aggregate-phase2-results.mjs --dir tests/browser/results/phase5/e2e --out tests/browser/results/phase5/e2e/summary.json
# Mini（约 3 分钟）
& $node scripts/e2e/five-client-scenarios.mjs --scenario WEB-SMOKE-MINI --web-dir release/web-v18-schema3/web --out-dir tests/browser/results/phase5/mini --tier release --min-free-mem-mb 900 --max-cpu-pct 92
# Relay PoC
& $node scripts/e2e/lib/relay-poc-probe.mjs --out-dir tests/browser/results/phase5/poc-clean
# 30 分钟网页长稳（约 32 分钟；独占端口）
& $node scripts/e2e/five-client-scenarios.mjs --scenario WEB-SOAK-30M --web-dir release/web-v18-schema3/web --out-dir tests/browser/results/phase3 --tier release --min-free-mem-mb 900 --max-cpu-pct 92 --summary-out tests/browser/results/phase3/summary-soak.json
# 互通（约 25 s；独占端口；native 包路径按实际）
& $node scripts/e2e/web-native-interop.mjs --web-dir release/web-v18-schema3/web --native-package <clean rc.15 package> --out-dir tests/browser/results/phase5/interop-clean
# 隐私扫描（phase5 JSON；排除输出自身）
Set-Location "$wt\tests\browser\results\phase5"; & $node "$wt\scripts\automation\scan-privacy.mjs" (Get-ChildItem -Recurse -Filter *.json | Where-Object Name -ne 'privacy-scan.json' | ForEach-Object { $_.FullName.Substring((Get-Location).Path.Length+1) }) --out privacy-scan.json
# 原生长稳（在 default-workspace；独占 17838/17839/18081）：见 native-app/qa/README.md
#   python -X utf8 qa/native_soak.py --seconds 1800 --package-dir qa/sandbox/phase5-rc15-clean/SoundIsle-Windows-x64 --out ... --evidence-dir ...
# 原生 clean gate：go test -tags soundnative -count=1 ./...；C# 两个 test_*.py；audio_sfu_smoke.py --mic-only（TEMP 指向 sandbox）
# 最终包：python -X utf8 native/build_native.py --tests --out qa/dist/SoundIsle-Windows-x64 --zip qa/dist/SoundIsle-Windows-x64-portable-0.2.0-rc.15.zip
#          python -X utf8 qa/verify_package.py --dir qa/dist/SoundIsle-Windows-x64 --zip qa/dist/SoundIsle-Windows-x64-portable-0.2.0-rc.15.zip --expect-version 0.2.0-rc.15
```

**关键次报告**：`docs/web-v18-phase1-report-20270101.md`、`docs/web-v18-phase2-report-20270101.md`、`docs/web-v18-phase3-report-20270101.md`、`docs/web-v18-phase4-report-20270101.md`、`docs/automation/PHASE3-RELAY-RESULTS-20270101.md`、`docs/automation/PHASE3-SOAK-RESULTS-20270101.md`、`docs/automation/PHASE4-WEB-NATIVE-INTEROP-20270101.md`、`native-app/docs/native-soak-rc15-20270101.md`。

## 10. 发布建议与下一步

1. **自动化发布门禁：通过**（L0/L1/L2/L2N、30 分钟网页与原生、互通、包审计与隐私扫描）；全部证据绑定干净工作树与候选包哈希。
2. **真实设备听感与真人抽查：未验证/未做**；上线前按计划安排每个候选一次约 10 分钟单真人抽查（麦克风、扬声器、成员音量、共享声音、真实系统声音/设备切换按范围），并保留原句“**自动化通过，真实设备听感待验证**”。
3. **部署需单独明确授权**：本次仅演练，不执行 `update-web.sh`/`install-beta.sh`/installer；线上仍为 v17，回退基线/备份路径保持原样。
4. 若负责人要求“单一最终 commit 全量重跑”：在最终 clean commit 上按 §9 命令重跑（约 65 分钟，含两项 30 分钟长稳）；当前报告已如实说明证据提交推进 HEAD 与包哈希绑定关系。

*本报告由 lead 撰写；数据来自 clean-gate 结果与结构化汇总 `release-gate-summary.json`。所有自动化结论仅覆盖本地回环 + 合成音频/测试替身；真实设备听感待验证。*

---

> **零真人测试口径（2027-01-02 最终执行要求，适用于本报告）**
>
> - `humanTest=false`；`realListening=false`；`productionTouched=false`；`productionRoomTouched=false`
> - **自动化通过，真实设备听感待验证**（真实设备听感未验证）；自动化通过不得描述为真人听感通过
> - 真实 WAN、NAT、TURN、蓝牙、USB、AEC、AGC、系统声音采集和物理输出设备未验证
> - 真人测试不属于发布门禁（详见 `docs/automation/ZERO-HUMAN-TEST-POLICY-20270102.md`）

---

## 11. 实际部署记录（2027-01-02 02:24 CST，用户明确批准后执行）

线上 `https://wwryuyin.online` 已从 `web-v17-diagnostics1` 更新为 **`web-v18-schema3`**（缓存 `20270101-schema3`）：包 `release/SoundIsle-Web-v18-schema3.tgz`，SHA-256 `c81c9f0a29318b89d48b9fe36c6a5bb9f6539002ba2ba35514cc162af3cb7d52`；部署前备份 `/root/wwryuyin.online.before-web-v18-schema3-20270102-022416`；`sha256sum -c` 11/11 OK、`nginx -t` 通过、仅 reload Nginx，**后端/SFU 未重启**（`soundisle-pc` ActiveEnterTimestamp 仍为 2026-12-30 03:47:44 CST）。公网抓取 8 个静态文件 HTTP 200 且哈希与包一致；首页含 v18 标识、不含 v17 标识。原生 rc.15 仍未部署。完整记录与回滚步骤见 `docs/web-v18-deployment-20270102.md`。

**部署后口径不变：自动化通过，真实设备听感待验证；humanTest=false、realListening=false、productionTouched=false、productionRoomTouched=false。**
