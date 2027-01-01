# 测试专用 fake `LoopbackCapture.exe` helper 与原生屏幕+共享声音验证（2027-01-02）

分支：`test/web-audio-v18`（web 工作树 HEAD `3a22361`，本轮只新增 test-only 文件，未改任何既有文件）。原生候选**不可变**：`native-app` HEAD `3c9470f`，`git status --porcelain -- native-app` 为空，`SoundCore.exe` `e6c2a8bb…`，最终 ZIP `SoundIsle-Windows-x64-portable-0.2.0-rc.15.zip` `4b95e5e9…` 未被触碰。**未连接生产、未改 SFU/服务端/站点/原生候选包；无真实音频采集、无真实听感。**

## 0. 结论摘要

| 项 | 结果 |
|---|---|
| fake helper（test-only） | `scripts/e2e/fixtures/fake-loopback/FakeLoopbackCapture.cs`（7,099 B，sha256 `b47ba434…`）→ csc `.NET Framework 4.x` 编译为 `FakeLoopbackCapture.exe`（6,656 B，sha256 `2536db4368017e55789414b72ff4fc0e5157e729b4fc6612a349b8121fa2df7c`）；`--check-support` 退出 0；捕获模式输出 48 kHz 单声道 s16le、**750 Hz / 幅度 ~2000**、960 样本（1920 B）/20 ms 实时帧；stdin 关闭即退出；**无任何真实音频设备/系统声音采集** |
| 可复用库 | `scripts/e2e/lib/fake-loopback.mjs`：`buildFakeLoopback` / `prepareFakeNativePackage` / `runFakeHelperCheckSupport` / `runFakeHelper` / `analyzePcm16leMono` 与常量；供 task-24（phase4-interop）直接 import |
| 离线 fixture 测试 | `tests/fake-loopback.test.mjs`：**5/5 PASS**（`node --test`，约 2.4s）：构建 + `--check-support`、PCM/频率/幅度/实时节拍/stdin-EOF 退出、PCM 分析、临时包只替换 helper 且 SoundCore 哈希不变/源包未被修改/错误候选哈希被拒绝 |
| 原生屏幕+声音验证 | `scripts/e2e/fixtures/fake-loopback/verify-native-screen-sound.mjs`：**PASS 28/28**，9,737 ms，exit 0（2027-01-02 02:07:03–02:07:13 +08）；sender `controls` screen+sound true、`encoder` vp8 1280x720@60、`sent` fps 62/60/60/61/59、`capture`/`encode` fps 60；viewer `decoded` 19→261（9 次进度）、`gotAudio{kind:"sound",frames:30}`；SFU `/stats` 2 用户、仅 screen+sound 源（无 mic）、输出 2、2.5s 内 screen +842 包/915,834 B、sound +126 包/19,804 B、`queueDrops=0`/dropped=0/lost=0 |
| `audio_sfu_smoke.py` full 模式（fake helper 包副本） | **7/7 PASS**，exit 0（02:07:21–02:07:26）：mic 30 帧 + 共享声音 30 帧、helper active、source sound stayed active；无真实系统声音采集（helper 为 fake） |
| 独占窗口/清理 | 本地 02:06:44 → 02:07:26（+08，约 42s）；开始前 17836/17837/17838/17839/18080/18081 全 free；结束后全 free；无残留 SoundCore/LoopbackCapture/ffmpeg/server 进程；临时包/工作目录已删；原包与 native 候选未被修改 |
| 隐私扫描 | `scripts/automation/scan-privacy.mjs` 对 2 个结果 JSON：**PASS**（0 findings） |
| 证据 | `tests/browser/results/final/native-screen-sound/`（见 §5） |
| 未验证 | **真实系统声音采集（WASAPI/进程回环）、真实回声排除/AEC、真实麦克风/扬声器与听感、真实设备热插拔/蓝牙、生产网络**；`--simulate` 不经过真实混音器/设备；`quality:"360"` 实际回退到 720p60；单链路（1 发 1 收）；5 客户端混合互通见 task-24 |

## 1. 背景与不可变边界

用户采用零人工测试，要求最终自动化覆盖混合 web+native 的屏幕+共享声音发送/接收；但原生候选分支/包不可再改。`SoundCore.exe` 通过自身目录（`homeDir`）解析 helper：

1. 启动时 `systemAudioSupport()` 运行 `LoopbackCapture.exe --check-support`（退出 0 才允许共享声音）；
2. 共享且有观众时 `captureSystemSound()` 启动 `LoopbackCapture.exe --exclude <SoundCore PID> --stdout --stdin-stop --quiet`，从 stdout 读取 48 kHz 单声道 s16le 960 样本/20 ms 帧，经真实 libopus 96 kbps 编码写入 `sound` 轨道；ctx 取消时关闭 stdin。

因此本任务只在 **web 仓库**新增：编译一个 test-only fake helper，把**干净 rc.15 包的临时副本**中的 `LoopbackCapture.exe` 替换为它；`SoundCore.exe`、`libopus.dll`、`ffmpeg.exe` 等保持原包不变，临时副本用完即删。**原包只读**（`prepareFakeNativePackage` 复制前后哈希校验；源包/最终 ZIP/原生仓库均未改）。

## 2. 交付文件

| 文件 | 说明 |
|---|---|
| `scripts/e2e/fixtures/fake-loopback/FakeLoopbackCapture.cs` | fake helper 源码（C# 5 / .NET Framework 4.x 可编译；附完整契约注释） |
| `scripts/e2e/fixtures/fake-loopback/build.mjs` | 用 `csc` 构建 helper 并执行 `--check-support`；默认输出 `tests/browser/results/final/native-screen-sound/bin/FakeLoopbackCapture.exe` |
| `scripts/e2e/fixtures/fake-loopback/prepare-package.mjs` | CLI：把候选包复制到新的临时目录并只替换 `LoopbackCapture.exe`，输出脱敏哈希溯源 JSON |
| `scripts/e2e/fixtures/fake-loopback/verify-native-screen-sound.mjs` | 单链路屏幕+声音验证 runner（本地 SFU、2× `SoundCore.exe --simulate`、`/stats`、断言、清理） |
| `scripts/e2e/lib/fake-loopback.mjs` | 可复用库（见 §3）；task-24 直接 import |
| `tests/fake-loopback.test.mjs` | 离线测试（`node --test`，不绑定端口） |
| `tests/browser/results/final/native-screen-sound/` | 证据（结果 JSON、脱敏日志 `.txt`、fixture exe、隐私扫描、summary.md） |
| 本文件 | 设计/契约/结果/API/限制/triage |

未改：`scripts/automation/lib/result.mjs`、既有 interop 驱动/`interop-support.mjs`/`site/`/SFU/原生仓库/候选包/最终 ZIP。`git diff`（tracked）为空。

## 3. 库 API（供 task-24 / phase4-interop 使用）

```js
import {
  FAKE_LOOPBACK, buildFakeLoopback, prepareFakeNativePackage,
  runFakeHelperCheckSupport, runFakeHelper, analyzePcm16leMono,
} from './scripts/e2e/lib/fake-loopback.mjs';
```

- `FAKE_LOOPBACK`：`{frequencyHz:750, amplitude:2000, sampleRate:48000, channels:1, bitsPerSample:16, frameSamples:960, frameMs:20, frameBytes:1920, expectedSoundCoreSha256:'e6c2a8bb…', defaultServerHint:<%TEMP%\\SoundIsle-v18-e2e-server.exe>}`。
- `buildFakeLoopback({outPath?, csc?, sourcePath?})` → `{ok, exePath, sha256, bytes, sourceSha256, csc, checkSupport:{status,stdout,markerPresent}}`。`SOUNDISLE_CSC`/`--csc` 可指定 csc。
- `runFakeHelperCheckSupport(exe)` → `{ok,status,stdout,markerPresent}`。
- `runFakeHelper(exe,{args,captureMs})` → 运行捕获模式，返回退出码、时长、每帧到达时间、`analysis`（PCM 统计）。
- `analyzePcm16leMono(buffer)` → `{bytes,samples,frames,durationMs,peakInt16,rmsInt16,peak,rms,clippedSamples,risingZeroCrossings,estimatedFreqHz,tonePowerRatio}`。
- `prepareFakeNativePackage({sourcePackage, destination, helperExe, expectedSoundCoreSha256?})` → `{packageDir, version, files, soundCoreSha256, soundCoreMatchesExpected, originalSoundCoreSha256, originalHelperSha256, fakeHelperSha256, helperReplaced:true, originalUnchanged:true, helperCheckSupport}`。
  - `destination` 必须是新/空目录；整包复制源包（18 个文件 + 隐藏 `.soundisle-build`，`readdir` 计 19 项）；替换后目录文件集合相同，只有 `LoopbackCapture.exe` 字节不同。
  - 校验源 `SoundCore.exe` == `e6c2a8bb…`（可用 `expectedSoundCoreSha256` 覆盖，但错误候选会被拒绝）；复制前后再哈希源 SoundCore/helper 证明未改；临时副本 SoundCore 与候选一致；临时 helper == fake helper。
- 回放：`node scripts/e2e/fixtures/fake-loopback/build.mjs`；`node scripts/e2e/fixtures/fake-loopback/prepare-package.mjs --source-package <clean rc.15 pkg> --destination <new dir> --helper <exe>`。

### 3.1 task-24 接入要点（重要）

1. **每个 native 客户端目录必须含 `ffmpeg.exe`**（屏幕共享编码与 `--simulate` 接收端解码都通过 `homeDir` 调用 `ffmpeg`；`receiveVideo` 在 `--simulate` 用 `ffmpeg ... -f ivf|mpegts -i pipe:0 -o null`，不使用 ffplay/可见窗口）。既有 `interop-support.createNativeClient` 只复制 3 个文件（SoundCore/libopus/LoopbackCapture），**不足以支持屏幕共享**；请复制完整 fake 包（含 `ffmpeg.exe`，可选 `ffplay.exe`）或在其基础上补 `ffmpeg.exe`。
2. **保留 fake helper 文件名 `LoopbackCapture.exe`** 放在客户端目录；`SoundCore.exe`/`libopus.dll` 与原候选字节一致。
3. **顺序**：join 两客户端（`encoder:"vp8"`）→ sender `share {quality, source:"screen", sound:true}` → **轮询 `/stats` 等到 `QA-Sender` user `screen=true`** → viewer `watch {id: senderId}` → 等待 sender `encoder`/`controls screen&&sound`/`sent` 与 viewer `decoded`/`gotAudio{kind:"sound",frames:30}`。原因：服务器 `case "watch"` 只在目标 `Screen==true` 时接受 watch；且 `usage()` 每秒只为 `Screen==true` 的发布者发送 viewers 计数，sender 收到 viewers≥1 才启动视频与 `startSystemSound()`（`controls.sound=true` 表示 `sysSound!=nil`，即 fake helper 已启动）。
4. 客户端 stdout 事件：sender 实测 `encoder{name:"vp8",requested:"vp8",fallback:false,hardware:false,source:"screen",codec:"vp8",width:1280,height:720,target:60}`、`capture{fps:60}`、`encode{fps:60}`、`sent{fps}`（约 1s 一条）、`controls{screen:true,sound:true}`、`usage{viewers}`；viewer 实测 `decoded{count}`（字符串，0.5s 一条 ffmpeg progress）、`received`×5、`gotAudio{kind:"sound",frames:30}`。未发现 `capture`/`encode` 缺失；不要硬性依赖 `received`（记录但非必需）。
5. **`quality:"360"` 不是原生档位**：`qualityMode` 只识别 `720/1080/72090/90/30`，`"360"` 回退到默认 **1280x720@60 / 2800 kbps**。本次按 lead 要求用 `"360"` 并断言/报告实际 1280x720@60；若需更轻 CPU 用 `"30"`（1280x720@30/1500 kbps）。`encoder` 事件给出实际 width/height/target。
6. **CPU**：本机本轮 VP8 720p60 采集+编码 `capture`/`encode` 60 fps、`sent` 59–62 fps；viewer headless FFmpeg 解码约 50–60 fps；单链路约 9.7s。5 客户端混合场景若 CPU 紧张可对 native 共享用 `"30"` 或限制同时共享数量（需在 evidence 记录实际档位）。
7. **`%TEMP%` 子进程写入限制**：本会话子进程在 `%TEMP%` 写状态会被拒绝（SFU exit 2/无 team.json）。把 SFU `STATE_DIRECTORY`、客户端目录、`TEMP/TMP` 放到**工作区内 gitignore/临时路径**（本次 runner 用 `tests/browser/results/final/native-screen-sound/.run-tmp/<id>` 并在 finally 删除；`audio_sfu_smoke.py` 用同样方式重定向 TEMP/TMP）。
8. **helper exe 哈希**：csc/.NET Framework 产物跨重建非确定（本次观察 `8b68d079…`→`2945019d…`→`2536db43…`）；使用已提交 prebuilt exe 或重建后记录自己的 sha256；`SoundCore.exe` 哈希确定并强制校验 `e6c2a8bb…`。

## 4. 验证结果（独占窗口；2027-01-02 +08）

GO 后实际运行（仅本任务自己的进程；端口窗口 17838/17839/18080/18081；探测还包含 17836/17837 均 free）：

1. **原生屏幕+声音 runner**：02:07:03–02:07:13（UTC `2027-01-01T18:07:03Z`–`18:07:13Z`），9,737 ms，**28/28 PASS**。
   - 候选包：`qa/sandbox/phase5-rc15-clean/SoundIsle-Windows-x64`（`SoundCore.exe e6c2a8bb…`、原 helper `bcedcde6…`）；临时副本只替换 helper；源包运行前后哈希不变；临时副本 SoundCore 与候选一致。
   - helper：`tests/browser/results/final/native-screen-sound/bin/FakeLoopbackCapture.exe`，6,656 B，`2536db43…`；`--check-support` → `supported build=26300 min=20348 fake-loopback=1`，退出 0。
   - 本地 SFU：`%TEMP%\SoundIsle-v18-e2e-server.exe` `cbb6562d…`（复制到临时运行目录）。
   - 时间线（ms，自 runner 启动）：SFU ready 2043；joined 2939；share 2985；SFU 记录 sender `screen=true` 2991；watch 2991；`encoder` 3451；`controls sound=true` 3452；`sent` 4462；viewer `gotAudio sound frames=30` 4463；`decoded` 进度 5056；`/stats` 窗口结束 9390。
   - sender：`encoder` vp8/1280x720/60/source screen；`capture` fps 60×5；`encode` fps 60×5；`sent` fps `[62,60,60,61,59]`；`controls` 4 次（初始 → screen → screen+sound）；`usage` 7 次；notices=[]。
   - viewer：`decoded` 9 次（first 19 → last 261）；`received` 5 次；`gotAudio=[{frames:30,kind:"sound"}]`；notices=[]。
   - SFU：users 2（QA-Sender screen+sound、mic=false；QA-Viewer 全 false）；sources 2（screen+sound，无 mic）；outputs 2（各指向 QA-Viewer）；2.5s 窗口 screen `+842 包/+915,834 B`、sound `+126 包/+19,804 B`（进出相等）；`queueDrops 0`、dropped Δ 0、upstream lost 0、output totalLost Δ 0、fractionLost 0；sound jitter 6.375 ms、screen jitter 1.411 ms。
   - 清理：客户端退出码 0/0；SFU 停止；端口全部 free；临时包/工作目录删除；原包未改。
2. **`audio_sfu_smoke.py` full 模式**：02:07:20 准备 fake 临时包（19 项，`fakeHelperSha256 2536db43…`，SoundCore `e6c2a8bb…`，源包未改）；02:07:21–02:07:26 运行；**7/7 PASS**：两客户端入会、模拟麦克风、viewer 解到 mic 30 帧、共享请求、**LoopbackCapture helper became active**、viewer 解到 sound 30 帧、**source sound stayed active**。TEMP/TMP 重定向到工作区 `.run-tmp/temp`；临时包与临时目录随后删除。脚本打印的通用“full mode 会采集其它应用音频”WARNING 是脚本固定提示；实际使用的是 fake helper（无真实采集）。
3. **离线**：`tests/fake-loopback.test.mjs` 5/5；`privacy-scan.mjs` 对 2 个结果 JSON PASS（0 findings）。
4. **清理/不可变复核**：运行后只读检查 17836/17837/17838/17839/18080/18081 无监听/UDP 端点、无残留 SoundCore/LoopbackCapture/native-soak.test/SoundIsle-local-server/ffmpeg/ffplay 进程；native-app HEAD `3c9470f`、`git status --porcelain -- .` 为空、ZIP `4b95e5e9…`、SoundCore `e6c2a8bb…`、原 helper `bcedcde6…` 不变。

### 4.1 Triage（诚实记录）

- 第一次 runner 尝试（02:06:44–02:06:52）只失败一项自设的 harness 断言 `SCREEN-005`：原断言要求 ≥2 条 `decoded` 进度事件递增，但 FFmpeg `-progress` 0.5s 一条，当时只收到 1 条（`count=18`，已实际解码 18 帧）。这是**断言过严/时间窗过短**，不是产品缺陷。修正：在已满足 `decoded>0` 且 `>=5` 后再等 1.2s，断言非递减且 `last>=5`；重跑（02:07:03–02:07:13）**28/28**，`decoded` 9 条（19→261）。未改任何产品/原生/SFU 代码。
- helper 编译产物哈希跨重建变化（见 §3.1.8），不是缺陷；`SoundCore.exe` 哈希固定并已强制校验。

## 5. 证据清单（`tests/browser/results/final/native-screen-sound/`）

| 文件 | 大小 | SHA-256（前 16 位） | 说明 |
|---|---|---|---|
| `native-screen-sound-result.json` | 24,760 B | `0fff9b65456f3fe3…` | runner 完整脱敏结果（28 断言、时间线、native 投影、SFU 快照/delta、清理、未验证清单） |
| `verify-native-screen-sound.txt` | 9,630 B | `d4508fa12dabbe46…` | 脱敏 runner 输出（PASS/FAIL+RESULT） |
| `audio-sfu-smoke-full-fake-helper.json` | 933 B | `e22764935f694bda…` | full 模式冒烟结果（7/7） |
| `audio-sfu-smoke-full-fake-helper.txt` | 2,632 B | `f87a2068c7ebb47f…` | 脱敏 smoke 输出 |
| `privacy-scan.json` | 555 B | `d9a2200361709040…` | 隐私扫描 PASS |
| `bin/FakeLoopbackCapture.exe` | 6,656 B | `2536db4368017e55…` | 实际使用的 fake helper |
| `summary.md` | — | — | 证据摘要 |

源码/库哈希：`FakeLoopbackCapture.cs b47ba434…`、`build.mjs b2a6bc7a…`、`prepare-package.mjs 5ac314a2…`、`verify-native-screen-sound.mjs a51ebcac…`、`fake-loopback.mjs 7b7fc8c8…`、`tests/fake-loopback.test.mjs 98b31a67…`（详见 `summary.md`/`git`）。

## 6. 复跑命令

```powershell
# web 仓库根目录；Node v24（`node` 在 PATH，或指向本机 Node v24 可执行文件）；仅在 lead 给的独占本地端口窗口内运行完整验证
$node = 'node'
# 0) 离线测试（不绑端口）
& $node --test tests/fake-loopback.test.mjs
# 1) 构建 fixture exe（结果写入 results/.../bin）
& $node scripts/e2e/fixtures/fake-loopback/build.mjs
# 2) 屏幕+声音单链路验证（临时包副本；用完删除；需要 %TEMP%\SoundIsle-v18-e2e-server.exe）
$env:SOUNDISLE_E2E_SERVER = "$env:TEMP\SoundIsle-v18-e2e-server.exe"
$env:SOUNDISLE_NATIVE_CLEAN_PACKAGE = '..\default-workspace\native-app\qa\sandbox\phase5-rc15-clean\SoundIsle-Windows-x64'
& $node scripts/e2e/fixtures/fake-loopback/verify-native-screen-sound.mjs --out-dir tests/browser/results/final/native-screen-sound --stats-window-ms 2500
# 3) audio_sfu_smoke.py full 模式（TEMP/TMP 指向工作区临时目录；先把 fake 包准备到临时目录）
$env:TEMP = $env:TMP = '<work-dir>\temp'
& {python} -X utf8 <native-app>\qa\audio_sfu_smoke.py --server "$env:TEMP\..\SoundIsle-v18-e2e-server.exe" `
  --package-dir <temp-fake-package> --out tests/browser/results/final/native-screen-sound/audio-sfu-smoke-full-fake-helper.json
# 4) 隐私扫描
& $node scripts/automation/scan-privacy.mjs tests/browser/results/final/native-screen-sound/native-screen-sound-result.json `
  tests/browser/results/final/native-screen-sound/audio-sfu-smoke-full-fake-helper.json `
  --out tests/browser/results/final/native-screen-sound/privacy-scan.json
```

## 7. 未验证 / 风险（必须保留的诚实标签）

- **fake helper 是替代品**：仅验证了 `SoundCore` 的 helper 启动→PCM 管道→真实 Opus 96 kbps→SFU→viewer 解码计数，以及真实 FFmpeg 屏幕共享编码/无头解码；**真实系统声音采集（Win11 进程回环 `LoopbackCapture`）、真实回声排除、真实扬声器/麦克风听感均未验证**。最终 5 客户端混合场景若用本 helper，也必须在结果/文档中标注 `fakeLoopbackCapture=true`、`realSystemAudioCapture=false`、`realListening=false`。
- `--simulate` 跳过真实混音/播放/设备/AEC；`quality:"360"` 实际 1280x720@60（非真实 360p）。
- 单链路（1 发 1 收）；5 客户端、web 端共享与接收、独立音量/静音等由 task-24 验证。
- 真机耳机/扬声器、真实 USB/蓝牙/USB 热插拔、真实网络、Win10/NVIDIA/QSV 未验证。
- csc helper 重建哈希非确定；若 task-24 自行重建，请记录其实际 sha256。
