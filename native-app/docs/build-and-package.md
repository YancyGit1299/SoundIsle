# 音岛 SoundIsle · Windows 应用端构建、打包与采集验证

> 适用范围：`native-app/`（`SoundCore.exe` + `SoundIsle.exe` + `LoopbackCapture.exe` + 随包 FFmpeg/FFplay/libopus）。
> **后续状态（2027-01-01 更新，候选 `0.2.0-rc.15`）：** 当前源码候选为 `0.2.0-rc.15`（独立共享声音音量/静音：Go `kind` 协议与按音轨混音、C# 共享声音按钮/对话框、C# `VolumeRouting.cs` 120 项单测、Go 201 个顶层测试；AGC 默认关、SFU/设备/限幅/抖动行为不变）。本轮**未生成最终 ZIP/标签/部署**，仅临时目录 `--tests --no-zip` 构建审计通过（18 文件）；最后一个已审计并保留的包仍是 rc.14（见 §19 与 `qa/dist/`）。rc.15 细节见 §20、[native-audio-rc15-shared-sound-volume-20270101.md](native-audio-rc15-shared-sound-volume-20270101.md) 与 [路线图/发布说明](native-roadmap-release-notes-20270101.md)。rc.7 的许可/vendor 细节见 §12；rc.8 产物/测试与设备评估见 §13；rc.9 设备恢复见 §14；rc.10 AGC 见 §15；rc.11 列表刷新见 §16；rc.12 重试设备见 §17；rc.13 设备意图/重试安全见 §18；rc.14 验证加强见 §19、`qa/evidence/audio-native-rc14-20261230/` 与 [native-audio-rc14-verification-hardening-20261230.md](native-audio-rc14-verification-hardening-20261230.md)。本文主体仍是 rc.3 的历史快照；最新打包状态以 §12–§20 为准。构建命令仍为 `python -X utf8 native/build_native.py --tests`。
> 本文档与 `native-app/qa/**`、`native/build_native.py` 为本轮交付物；**不修改 Go/C# 应用源码、`audio-spike`、`native/runtime` 或线上后端**。
> 状态时间：2026-12-30 05:43（Asia/Shanghai）。可见窗口短测已获 lead/用户确认（“可以，现在跑”）并于 05:33–05:36 执行；之后未再启动可见窗口。完整 SoundIsle 端到端/游戏/系统声音双端通话仍未验证。

---

## 0. 当前状态摘要

| 项 | 状态 |
| --- | --- |
| 最终候选构建 | ✅ `0.2.0-rc.3`，`python native/build_native.py --tests` 成功（13.1s，离线），含系统声音集成后的 Go/C#、`LoopbackCapture.exe` 与 capture 的 AMF rate-control 修复（`h264_amf -usage lowlatency`，`TestAMFRateControlArgs` PASS）；`SoundCore.exe` 哈希与 capture 上报 temp 构建一致 |
| 当前便携包 | ✅ `qa/dist/SoundIsle-Windows-x64-portable-0.2.0-rc.3.zip`（87,477,662 B，sha256 `187e2d2e…`），17 文件 |
| 包审计 | ✅ 目录 + ZIP 17 文件白名单、SHA256SUMS、BUILD-INFO 一致、无敏感文件；`Expand-Archive` 解压后复审计通过 |
| 运行时自检 | ✅ 包内 `SoundCore.exe --codec-test`：Opus、AMF、x264、VP8 通过；NVENC/QSV 本机无硬件（符合预期） |
| 系统声音 helper | ✅ 包内 `LoopbackCapture.exe`（48,128 B，由 `audio-spike/src/AudioInterop.cs + LoopbackCapture.cs` 编译）；`--check-support` 退出码 **0**（`supported build=26300 min=20348`）；`--probe` 报告 Win11 进程回环受支持 |
| 安装/卸载 | ✅ 沙箱（`qa/sandbox`）用最终包复测：校验 16 文件、安装 18 文件、创建快捷方式、卸载自删除、保留用户数据、`.team` 备份；**未写注册表、未实际安装** |
| 合成窗口 | ✅ 已修复、无窗口自检通过；05:33–05:36 经 lead/用户放行后完成 60fps 可见/遮挡、90fps 可见、x264/AMF 短测；仅抓固定标题合成窗口 |
| gdigrab 基线 | ✅ 60fps 可见/遮挡已实测（遮挡不丢画面）；⚠️ 90fps 仅得部分数据且不可用（输出 ~71–73 fps、抓取画面近静态、动作分析超时、遮挡场景因外部窗口干扰未测）——**不能据此宣称 90fps 可用**，见 §6.3 |
| 生产窗口采集路径 | ✅ `TestWindowCaptureLive` 已实跑：x264 PASS（207 编码帧，capture 62/60/59 fps）、AMF PASS（203 编码帧，capture 65/60/60 fps）；仅抓合成窗口、未抢焦点、无残留进程；完整 SoundIsle 端到端（真实通话/服务器/游戏）仍未验证 |
| 系统声音端到端 | ⏸ 代码已接入、helper 在本机受支持；真实双端通话/回声排除的端到端未由本工具验证（audio-spike 原型结论见 `docs/system-audio-spike.md`） |
| 历史快照 | 📦 `qa/dist/previous-0.2.0-rc.1/`（audio 集成前，source tree `7870e732…`）与 `qa/dist/previous-0.2.0-rc.2/`（AMF 修复前，source tree `70e0543f…`）保留旧 ZIP/报告 |

> 当前 `qa/dist/SoundIsle-Windows-x64/` 与 rc.3 ZIP 对应源码树
> `1cb74175394ec217e0b194c79a62e60fac2f79effa8eb4750a3d17cdedeb3720`（2026-12-29T21:31:35Z / 本地 05:31:35 构建）。
> 之后如再改任何 Go/C#/打包文档/脚本，需重新构建并更新本节与 §3.1 的哈希。

---

## 1. 现有资料与惯例核查

- 旧 `native/build_native.py` 假设 `native-app/THIRD_PARTY.txt` 存在并直接复制，但复制后的目录**没有**该文件；旧脚本还会从 gyan.dev / NuGet 联网下载归档。新脚本改为离线：优先复用 `native/runtime` 预置文件，缺失时只接受本地归档（见 §2.1）。
- `work/installer/main.go` + `outputs/SoundIsle-Setup-v*.exe` 实际是**服务器部署器**（输入公网 IPv4，经 OpenSSH 上传并运行 `pc-install.sh`、创建 systemd 服务），不是 Windows 客户端安装器，不应复用。
- 历史 Windows 客户端以**便携包**分发（`outputs/声岛原生版/`、`SoundIsle-Native-Dev.zip`；旧 `native/使用说明.txt` 也是“完整解压到新文件夹，双击 SoundIsle.exe”）。因此本应用端**以解压即用的便携 ZIP 为主**，另提供可选的**按用户安装 PowerShell 脚本原型**（HKCU、无管理员权限），不沿用服务器安装器的行为。
- `native/runtime/OPUS-LICENSE.txt` 实际是保存下来的 opus-codec.org 网页 HTML；`native/OPUS-LICENSE.txt` 才是纯文本许可证。新构建脚本打包后者，`runtime/` 中的 HTML 不进入包。
- `SoundCore.exe` 通过自身所在目录查找 `ffmpeg.exe` / `ffplay.exe` / `libopus.dll` / `LoopbackCapture.exe`（`video_native_windows.go` / `audio_system_windows.go` 的 `process()` 使用 `homeDir`）；`SoundIsle.exe` 从自身目录启动 `SoundCore.exe`。所以这些文件必须始终同目录，安装脚本只做整目录复制。
- 包内 `使用说明.txt` 改为来自 `qa/package/使用说明.txt`（更新了系统声音、720p90、采集/编码/发送统计等说明），不再复制过时的 `native/使用说明.txt`；原文件保留未动。

---

## 2. 构建

### 2.1 前置条件与离线策略

| 依赖 | 要求 / 本机位置 |
| --- | --- |
| Windows | Windows 11 x64（本机 Build 26300）；Windows 10 未验证 |
| Python | 3.12（`python -X utf8`）；仅标准库 |
| Go | 1.27.5；`--go` / `SOUNDISLE_GO` / PATH / `C:\Users\Administrator\Documents\Codex\2026-12-27\new-chat-3\work\go\bin\go.exe` |
| csc | .NET Framework 4.x：`C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe`（`--csc` / `SOUNDISLE_CSC`） |
| Go 模块缓存 | 已预热（本机 `C:\Users\Administrator\go\pkg\mod`）。构建时设 `GOPROXY=off`、`GOTOOLCHAIN=local`，**不联网**；缺模块会明确失败而不是下载 |
| FFmpeg/FFplay/libopus | 默认 `native/runtime/`，按固定 SHA-256 校验；或 `--runtime-dir DIR` |
| 系统声音 helper 源码 | 必需：`audio-spike/src/AudioInterop.cs` + `audio-spike/src/LoopbackCapture.cs`（或 `native/` 下的同名副本） |

**没有联网下载路径。** 若 `native/runtime` 缺少文件：

- 优先读 `--runtime-dir` 指定的本地预置目录；
- 否则用 `--ffmpeg-archive` / `SOUNDSILE_FFMPEG_ARCHIVE`（`ffmpeg-9.1-essentials_build.zip`）和 `--opus-archive` / `SOUNDSILE_OPUS_ARCHIVE`（`libopus.1.6.1.4.nupkg`）从本地归档抽取；
- 归档哈希和抽取后的每个文件哈希都要匹配下表，否则失败；
- 两者都没有时，给出缺哪些文件、期望哈希与可用参数/环境变量的明确错误，退出码 1。

| 文件 | SHA-256（固定） |
| --- | --- |
| `ffmpeg.exe` | `ed8f66cb877087a96f5bbb40a2944f0e764f2ad8870d5cb647360d912e62bc07` |
| `ffplay.exe` | `b548206c6ecfef75675816c04eda3ca7414dea31ce02ddfc016fd804e0c6a897` |
| `libopus.dll` | `1b7eb801a17e37bfc4023369e0be10a5fcec51358302dab5754b0487807e96c2` |
| `LICENSE`（FFmpeg GPLv3） | `8ceb4b9ee5adedde47b31e975c1d90c73ad27b6b165a1dcd80c7c545eb65b903` |
| `README.txt`（FFmpeg 构建/源码信息） | `693a04eb542211fceb84169b073578311c0fed751d716ff90806e0818c71e780` |
| FFmpeg 归档 | `b9bbbb3acece000cbeec994f856649354e52c773807841e78908374b24d658fd` |
| Opus 归档 | `6d01df89ccf5903bdddfadfa2f780f20324c67442313d496a86f00c6ea2a05a8` |

可选覆盖：`--allow-runtime-mismatch` 将哈希不符降级为警告（默认严格失败；正常构建不要使用）。

**离线回退实测**：`qa/evidence/offline-archive-fallback.log` 从 `work/native/ffmpeg.zip` + `opus.zip` 抽取到隔离 stage，5 个文件哈希全部匹配固定值；`qa/evidence/offline-missing-runtime.log` 记录缺少运行时且未给归档时的清晰报错。当前构建走预置 `native/runtime`，未使用归档。

### 2.2 一条命令

在 `native-app/` 下：

```powershell
python -X utf8 native/build_native.py --tests
```

动作：校验运行时/许可 → `go test -tags soundnative ./...` → 离线 `go build` → `csc` 编译 `SoundIsle.exe`、`LoopbackCapture.exe` → 写入版本/来源/许可/SHA256SUMS → 白名单审计 → 生成便携目录与 ZIP → 写构建报告。默认输出：

- 目录：`qa/dist/SoundIsle-Windows-x64/`
- ZIP：`qa/dist/SoundIsle-Windows-x64-portable-<version>.zip`
- 报告：`qa/dist/SoundIsle-Windows-x64.build.json`

干净目录验收：删除 `qa/dist/SoundIsle-Windows-x64/`（或整个 `qa/dist/` 中本版本 ZIP/报告）后执行上述命令即可从零生成（已多次验证）；`--out` 支持任意安全目录，构建脚本只写输出目录、ZIP 与报告。**不会**写 `app/`、`native/runtime/`、`audio-spike/`、服务器或注册表。

### 2.3 参数

| 参数 | 说明 |
| --- | --- |
| `--out DIR` | 包目录（默认 `qa/dist/SoundIsle-Windows-x64`）；拒绝源码/运行时/子工具保护目录及无 marker 的非空目录 |
| `--zip PATH` / `--no-zip` | ZIP 路径；或跳过 ZIP |
| `--report PATH` | 构建报告 JSON（默认 `<out>.build.json`） |
| `--version VER` | 覆盖 `qa/VERSION`（当前 `0.2.0-rc.3`） |
| `--tests` | 构建前运行 `go test -tags soundnative ./...` |
| `--runtime-dir DIR` | 预置运行时目录（默认 `native/runtime`） |
| `--ffmpeg-archive PATH` / `--opus-archive PATH` | 本地归档回退（或 `SOUNDSILE_FFMPEG_ARCHIVE` / `SOUNDSILE_OPUS_ARCHIVE`） |
| `--third-party PATH` | `THIRD_PARTY.txt` 路径（或 `SOUNDSILE_THIRD_PARTY`） |
| `--go PATH` / `--csc PATH` | 工具链路径（或 `SOUNDSILE_GO` / `SOUNDSILE_CSC`） |
| `--epoch N` | 构建时间戳（或 `SOURCE_DATE_EPOCH`）；固定 `built_at_utc` 与 ZIP 内时间戳，不改变 csc 非确定性 |
| `--zip-level N` | ZIP deflate 级别，默认 6 |
| `--allow-runtime-mismatch` | 仅调试用；正常构建保持严格校验 |

（`--audio-helper` 参数已移除：`LoopbackCapture.exe` 现在是必需的包内组件。）

### 2.4 `LoopbackCapture.exe`（必需的系统声音 helper）

- **来源**：`audio-spike/src/AudioInterop.cs` + `audio-spike/src/LoopbackCapture.cs`；若这两个文件不存在，则回退到 `native/AudioInterop.cs` + `native/LoopbackCapture.cs`；两处都没有则构建失败并明确列出期望路径（不会静默缺组件）。
- **编译**：`csc /nologo /target:exe /platform:x64 /optimize+ /codepage:65001 /r:System.Drawing.dll /r:System.Windows.Forms.dll /r:System.Web.Extensions.dll /out:...\LoopbackCapture.exe <AudioInterop.cs> <LoopbackCapture.cs>`。控制台子系统：helper 通过 stdout/stdin 传 48 kHz/16-bit/单声道 PCM、20 ms 帧；`SoundCore.exe` 用 `CREATE_NO_WINDOW` 启动并重定向标准流。
- **入包**：`LoopbackCapture.exe` 在 `BASE_PACKAGE_FILES` 白名单、`BUILD-INFO.artifacts`、`audio_helper`（exe/origin/sources/target/required=true）、`SHA256SUMS` 与包审计必需项中；其两个 C# 源进入 `BUILD-INFO.source.files` 与 `source.tree_sha256`。
- **本机验证**：
  - 最终包 `LoopbackCapture.exe` 48,128 B，sha256 `ace29ae29f3078de167b15b4c9df9a5ef792dddab468532f82e0a9eec93b9132`（csc 非确定性，重建会变化）。
  - `LoopbackCapture.exe --check-support` → 输出 `supported build=26300 min=20348`，**退出码 0**（`qa/evidence/final-rc.3/helper-check-support.txt`）。
  - `LoopbackCapture.exe --probe` → `windows_11=true`、`build=26300`、`process_loopback_min_build=20348`、`process_loopback_supported=true`，退出 0。
  - 旧版可选 helper 编译试验（`SystemAudioCapture.exe` 命名等）保留在 `qa/evidence/pre-audio-rc.1/helper-optional-tests/`，仅作历史记录，不再使用。

### 2.5 构建步骤中的安全/正确性检查

1. **输出路径保护**：拒绝把包写到项目根/其祖先、`app/`、`native/`（含 `runtime/`）、`audio-spike/`、`qa/installer|capture|licenses|package|harness`、`qa/dist`（必须是其子目录）；ZIP/报告不得位于输出目录或保护目录内。
2. **旧输出保护**：只替换带 `.soundisle-build` marker 的目录（或空目录）；否则报错，不误删用户目录。
3. **PE 校验**：`SoundCore.exe`、`SoundIsle.exe`、`LoopbackCapture.exe` 都必须为 MZ/PE 且 machine=0x8664（x64）。
4. **来源标记**：对参与构建的 Go 非测试源、C# 源（含 helper 的 AudioInterop.cs/LoopbackCapture.cs）、打包文档/脚本/许可/版本/构建脚本计算逐文件 SHA-256 与 `source.tree_sha256`；同时记录 git commit（工作区 HEAD `2906d97d…`）与 `native_app_tracked_dirty=true`（`native-app` 未提交，故以 source tree 哈希为准）。
5. **白名单审计**：暂存目录只允许 `PACKAGE_FILES`（17 项）+ `.soundisle-build`；不得有子目录/软链/空文件；文件名不得匹配 `.team/.pem/.key/.pfx/.p12/.jks/.kdbx/.env/.log/.sqlite/.db/.bak/.tmp`、`.git`/`id_rsa`/`credentials`/`secret` 等；所有文本文件扫描 `-----BEGIN … PRIVATE KEY-----`。审计通过后才替换输出目录。
6. **ZIP 审计**：顶层仅 `SoundIsle/`，条目名无绝对路径/`..`/反斜杠，条目集合与 `PACKAGE_FILES` 完全一致，`testzip()` 通过，ZIP 与目录逐字节一致（`verify_package.py` 复核）。
7. **不提交大二进制**：`qa/.gitignore` 忽略 `dist/`、`sandbox/`、`capture/bin/`、`capture/results/`、`*.zip`、`*.log`、`*.partial`；是否保留产物由 lead 决定。

### 2.6 可重复性（实测边界，最终源码树 `1cb74175…`）

`qa/evidence/final-rc.3/reproducibility.json`（固定 `SOURCE_DATE_EPOCH=1798578000`，两次干净构建 `--no-zip`，同一源码树）：

| 产物 | 构建 A | 构建 B | 逐字节一致 |
| --- | --- | --- | --- |
| `SoundCore.exe` | `59cee3e28e…` | `59cee3e28e…` | ✅ 是 |
| `SoundIsle.exe` | `2528e1747b…` | `526b25bdb1…` | ❌ 否 |
| `LoopbackCapture.exe` | `f44f02c2cd…` | `05082f0e0e…` | ❌ 否 |
| `BUILD-INFO.json` | `e1acf8e8a4…` | `26c444859c…` | ❌ 否（含 csc 产物哈希） |

- **Go 产物完全可复现**：两次干净构建的 `SoundCore.exe` 均为 `59cee3e2…`，与最终 dist 一致；此前 rc.1 也观察到同样行为。
- **两个 csc 产物都不可逐字节复现**（GUI `SoundIsle.exe` 与 helper `LoopbackCapture.exe`）：.NET Framework 4.x 的 `csc` 不支持 `/deterministic`（实测报 `CS2007`），每次编译 MVID/时间戳不同；因此 ZIP、`BUILD-INFO.json`、`SHA256SUMS` 的哈希每次重建都会变化。这是工具链限制，不是源码差异。
- 因此“可重复构建”指：同一条离线命令、同一源码树哈希可重复生成**功能等价**的包，`SoundCore.exe` 字节确定；**以 `BUILD-INFO.json.source.tree_sha256` 识别源码版本**，每次构建重新记录并核对产物哈希（不要跨重建复用旧 ZIP/SHA 值）。
- 若需“同源码同 ZIP 哈希”，须换支持确定性编译的 Roslyn/csc 或对二进制做规范化；超出本轮范围，未做。
- `--epoch`/`SOURCE_DATE_EPOCH` 只固定 `built_at_utc` 与 ZIP 条目时间戳，不能消除 csc 的非确定性。

---

## 3. 产物与便携包（最终 `0.2.0-rc.3`）

### 3.1 当前产物（源码树 `1cb74175…`，2026-12-29T21:31:35Z 构建）

| 产物 | 路径 | 大小（B） | SHA-256 |
| --- | --- | ---: | --- |
| 便携 ZIP | `qa/dist/SoundIsle-Windows-x64-portable-0.2.0-rc.3.zip` | 87,477,662 | `187e2d2e3a8fc7f072756757897d7a9ed0445d3a02709a01011bc5ea04e4a443` |
| 便携目录 | `qa/dist/SoundIsle-Windows-x64/` | 17 文件 | — |
| 构建报告 | `qa/dist/SoundIsle-Windows-x64.build.json` | 14,047 | — |
| 审计报告 | `qa/dist/verify-report.json` | 20,453 | — |
| `SoundCore.exe` | 包内 | 14,008,320 | `59cee3e28e940ca386ff20fcd879ed4a2a96a35d96715cb9306a95697ae02e18` |
| `SoundIsle.exe` | 包内 | 62,464 | `ca9ca6998e8a22199d57be732a38e9f0db5713571019c021511915fc625a6aba` |
| `LoopbackCapture.exe` | 包内 | 48,128 | `ace29ae29f3078de167b15b4c9df9a5ef792dddab468532f82e0a9eec93b9132` |
| `ffmpeg.exe` | 包内 | 110,590,976 | `ed8f66cb…`（同固定值） |
| `ffplay.exe` | 包内 | 112,080,896 | `b548206c…`（同固定值） |
| `libopus.dll` | 包内 | 463,872 | `1b7eb801…`（同固定值） |
| `BUILD-INFO.json` | 包内 | 7,571 | `cce723bfede174980eb1a7028fdbce8074ab893268109c65c29dd4d65250538e` |
| `SHA256SUMS` | 包内 | 1,297 | `90e88a4d89bd7d53be1e13c48728066792a4995e1a684dbc924713112844ad94` |
| `VERSION` | 包内 | 11 | `92c6ee1c9ce8a3f27cea22aa97eafba4a9cb27f62c08f3ccb484b81c053050c4` |

> 历史快照：`qa/dist/previous-0.2.0-rc.1/` 保存 audio 集成前的 rc.1 ZIP（sha256 `464ce6a0…`，source tree `7870e732…`）；`qa/dist/previous-0.2.0-rc.2/` 保存 AMF 修复前的 rc.2 ZIP（sha256 `c01abb76…`，source tree `70e0543f…`）；两者均含旧报告与 `NOTE.txt`。

### 3.2 包内容（17 个文件，ZIP 内位于 `SoundIsle/`）

| 文件 | 用途 / 来源 |
| --- | --- |
| `SoundCore.exe` | Go 核心，`-tags soundnative`，x64，`-trimpath -buildvcs=false -ldflags "-s -w"`；含系统声音采集（调用 LoopbackCapture.exe） |
| `SoundIsle.exe` | C# WinForms 界面，csc x64，`/win32icon:app/isle.ico`；含 capabilities/sound 支持说明、采集/编码/发送统计 UI、720p90 档位 |
| `LoopbackCapture.exe` | **必需**系统声音 helper，csc `/target:exe` x64，由 `audio-spike/src/AudioInterop.cs + LoopbackCapture.cs` 编译（无驱动、无第三方依赖、不联网） |
| `ffmpeg.exe` `ffplay.exe` `libopus.dll` | 固定哈希的本机运行时（FFmpeg 9.1 essentials / libopus 1.6.1.4）；必须与主程序同目录 |
| `LICENSE` `README.txt` | FFmpeg GPLv3 与构建/对应源码信息（来自固定运行时） |
| `OPUS-LICENSE.txt` | Opus 纯文本 BSD 许可（`native/OPUS-LICENSE.txt`） |
| `THIRD_PARTY.txt` | Go 运行时与 Go 模块许可（`qa/licenses/THIRD_PARTY.txt` 快照，来源见 `qa/licenses/README.md`） |
| `使用说明.txt` | 更新后的用户说明（`qa/package/使用说明.txt`）：系统声音、720p90/1080p90、采集/编码/发送统计、回退提示、组件与许可 |
| `安装与卸载.txt` | 便携/按用户安装/卸载/升级/回退说明（`qa/package/安装与卸载.txt`） |
| `Install-SoundIsle.ps1` | 按用户安装原型（UTF-8 BOM；HKCU；无管理员；校验哈希；必需项含 LoopbackCapture.exe；`-DryRun`） |
| `Uninstall-SoundIsle.ps1` | 卸载脚本（保留数据；备份 `.team`；`-RemoveUserData`；`-Force`；`-DryRun`） |
| `VERSION` | `0.2.0-rc.3`（QA 候选版本；不是线上发布版本） |
| `BUILD-INFO.json` | 版本、构建时间、工具链、源码树哈希/逐文件哈希、运行时来源/哈希、许可哈希、产物哈希、`audio_helper` 来源、git 状态 |
| `SHA256SUMS` | 除自身外所有 16 个文件的 SHA-256（安装脚本逐文件校验；`verify_package.py` 复核） |

包内**没有**：`.team`、邀请令牌、私钥/证书、日志、用户数据、`audio-spike` 测试产物（TonePlayer/FrameBridge/WAV/JSONL）、`qa/` 证据、构建报告、源码、`.soundisle-build` marker、`SystemAudioCapture.exe`。`SoundIsle.team` 由房主另行放置到 `SoundIsle.exe` 同目录，不由安装包生成或携带。

### 3.3 版本与来源标记

- `VERSION`：`0.2.0-rc.3`（`qa/VERSION`，可用 `--version` 覆盖）。这是**候选包版本**；与线上网页版 v12/v14 无自动版本绑定。
- `BUILD-INFO.json`：`product`、`package`、`version`、`built_at_utc`、`build_epoch`、`generator`、`source.{tree_sha256,scope,git,files}`、`toolchain.{go,go_build_env,go_build_flags,csc,python,build_platform}`、`runtime`（逐文件来源/哈希/大小）、`runtime_archive_sources`、`licenses`、`artifacts`（含 `LoopbackCapture.exe`）、`optional_components: []`、`audio_helper.{exe,origin,sources,target,required}`、`offline`、`notes`。
- `source.files` 现包含 `audio-spike/src/AudioInterop.cs`、`audio-spike/src/LoopbackCapture.cs`、`qa/package/使用说明.txt`、`qa/package/安装与卸载.txt` 等；`source.tree_sha256 = 1cb74175…`。
- 外部校验入口：`python qa/verify_package.py --dir ... --zip ... --expect-version 0.2.0-rc.3`；或逐文件 `SHA256SUMS`。

### 3.4 敏感文件审计结果（最终包）

`qa/verify_package.py` 独立审计（`qa/dist/verify-report.json`、`qa/evidence/final-rc.3/verify.log`）返回 `ok: true`：

- 目录 17 文件、ZIP 17 文件，均与白名单一致；ZIP 顶层仅 `SoundIsle/`；
- `LoopbackCapture.exe` 存在于白名单/`CORE_REQUIRED`/`artifacts`，`audio_helper` 声明为 required 且源含 `LoopbackCapture.cs`；
- 无被禁止的文件名；无 PEM 私钥块；
- `SHA256SUMS` 覆盖所有 16 个文件（自身除外）且全部匹配；
- `VERSION == BUILD-INFO.version`，`artifacts`/`optional_components` 与实物一致，`source.tree_sha256` 存在；
- ZIP 与目录逐字节一致；
- PowerShell `Expand-Archive` 实际解压到 `qa/sandbox/extracted/` 后，对解压目录再次审计通过（`qa/evidence/final-rc.3/extracted-verify.log`；sandbox 已清理）。

---

## 4. 系统共享声音（已接入主流程）

> 需求、原型实测与 API 细节见 `docs/system-audio-spike.md` 与 `audio-spike/README.md`；本节只描述本应用端打包/验证事实。

- **集成方式**：
  - 启动时 `systemAudioSupport()` 运行 `LoopbackCapture.exe --check-support`（4s 超时），结果通过 `capabilities{systemSound: bool}` 发给 UI；C# 共享对话框据此启用/禁用“共享系统声音”复选框并显示 Win11 可排除音岛自身 / Win10 暂不支持无回声的说明。
  - 共享时，`SoundCore.exe` 仅在 **正在屏幕共享 && 共享声音选项开启 && 至少一名观众 && 能力受支持** 时启动 helper：`LoopbackCapture.exe --exclude <SoundCore PID> --stdout --stdin-stop --quiet`；进程参数经 `process()` 从自身目录解析，使用 `CREATE_NO_WINDOW`。
  - helper 以 stdout 输出 48 kHz / 16-bit / 单声道 / 20 ms（960 样本 / 1920 字节）PCM 帧；Go 读帧后用**独立 64 kbps Opus 编码器**写入 `sound` 音轨（与 32 kbps 语音编码分离）。`SoundCore` 通过 `--exclude` 排除自身进程树，避免把本机播放的队友语音回传。
  - 停止共享或无观众（`viewerCount < 1`）时 `stopSystemSound()` 取消上下文并等待 helper 退出；无回声能力不满足时不回退默认设备回环，只提示并继续画面共享。
  - helper 启动失败/退出异常时显示 `notice`（“系统共享声音暂不可用：…”），不会静默失败；`soundWarned` 避免重复刷提示。
- **本机验证（最终包）**：
  - `LoopbackCapture.exe --check-support` → 退出码 0（`supported build=26300 min=20348`）；
  - `--probe` → Win11、Build 26300、进程回环支持；
  - 两个 C# 源随包构建并记录于 `BUILD-INFO.json`；`go test -tags soundnative ./...` 在最终构建中通过。
- **未验证/限制**：
  - 本工具**没有**运行真实双端通话验证“系统声音被远端听到且不含队友语音回声”；audio-spike 的结论来自独立测试进程 + 同名/同 API 替身（见其文档），真实 `SoundCore.exe` 场景仍需双账号复验。
  - Windows 10 明确不支持进程回环，UI 禁用该选项；未在 Win10 实测。
  - 无可用播放设备、音频服务异常、权限拒绝、长时间运行等边界未在最终集成中复测（audio-spike 有部分错误/边界用例）。
  - 原生观看端是否播放 `sound` 轨、网页端观看兼容性不在本次验证范围；需完整端到端测试确认。

---

## 5. 安装、卸载、升级、回退

### 5.1 方案选择

| 方案 | 结论 |
| --- | --- |
| 便携 ZIP（主推，已验证） | 解压到任意用户可写目录，双击 `SoundIsle.exe`；无注册表、无服务、无自启动；删除文件夹即卸载。符合本项目历史分发方式 |
| 按用户安装原型（可选，沙箱已验证） | `Install-SoundIsle.ps1`：复制到 `%LOCALAPPDATA%\Programs\SoundIsle`、当前用户开始菜单快捷方式、HKCU 卸载项；不请求管理员、不写 HKLM、不开机自启、不创建服务/防火墙规则 |
| 机器级 MSI/EXE 安装器 | 本轮不做。仓库现有 `SoundIsle-Setup-*.exe` 是服务器部署器（SSH + systemd），不可混用；没有签名证书，EXE 安装器还会触发 SmartScreen |

### 5.2 便携版

1. 解压整个 ZIP 到新目录（不要只取出 `SoundIsle.exe`；同目录需有 `SoundCore.exe`、`LoopbackCapture.exe`、`ffmpeg.exe`、`ffplay.exe`、`libopus.dll`）。
2. 把房主提供的 `SoundIsle.team` 放同目录。**本包不带任何 `.team`/令牌。**
3. 双击 `SoundIsle.exe`。未签名，SmartScreen 提示属预期；不要为此关闭杀毒软件。
4. 用户数据位于 `%LOCALAPPDATA%\SoundIsle`（应用 `os.UserCacheDir()` + `SoundIsle\servers\...`）；不在包内。
5. 升级/回退 = 换解压目录；用户数据不动。删除便携目录即移除程序（可选清理 `%LOCALAPPDATA%\SoundIsle`）。

### 5.3 按用户安装（可选原型）

在解压后的便携包目录运行：

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\Install-SoundIsle.ps1
# 只预览（校验哈希但不写任何东西）：
powershell -NoProfile -ExecutionPolicy Bypass -File .\Install-SoundIsle.ps1 -DryRun
```

参数：`-SourceDir`、`-InstallDir`（默认 `%LOCALAPPDATA%\Programs\SoundIsle`）、`-StartMenuDir`（默认当前用户 Programs）、`-UserDataDir`（默认 `%LOCALAPPDATA%\SoundIsle`）、`-NoStartMenu`、`-NoUninstallEntry`（跳过 HKCU 卸载项）、`-DryRun`。

流程：检查必需文件（含 `LoopbackCapture.exe`）→ 按 `SHA256SUMS` 逐文件校验（最终包 16 个）→ 拒绝覆盖运行中的同目录实例 → 复制全部 16 个文件 + `SHA256SUMS` → 创建开始菜单快捷方式 `SoundIsle 音岛.lnk`（Target=`<install>\SoundIsle.exe`，WorkingDirectory=安装目录）→ 写 HKCU `Software\Microsoft\Windows\CurrentVersion\Uninstall\SoundIsle`（DisplayName/DisplayVersion/Publisher/InstallLocation/DisplayIcon/UninstallString/NoModify/NoRepair/EstimatedSize）→ 写 `.soundisle-install.json` 安装标记。不自动启动、不改 `.team`、不写 HKLM、不建服务/计划任务/防火墙规则。

> 安装脚本使用自定义 `-DryRun` 而不是 PowerShell 的 `-WhatIf`：本机 Windows PowerShell 5.1 在 `SupportsShouldProcess` + `-WhatIf` 下会把 `Get-FileHash` 等内部读取也拦截，导致哈希校验失败；已改为显式步骤封装。脚本为 UTF-8 BOM，避免 5.1 中文路径/快捷方式名乱码。

### 5.4 卸载与数据保留

```powershell
# 设置 → 应用 → 安装的应用 → 音岛 SoundIsle → 卸载
# 或：
powershell -NoProfile -ExecutionPolicy Bypass -File "$env:LOCALAPPDATA\Programs\SoundIsle\Uninstall-SoundIsle.ps1"
# 预览：
powershell -NoProfile -ExecutionPolicy Bypass -File .\Uninstall-SoundIsle.ps1 -DryRun
```

- 默认：安装目录内有 `SoundIsle`/`SoundCore` 运行时拒绝（可 `-Force` 强制结束该目录内进程）；删除开始菜单快捷方式、HKCU 卸载项、安装目录；**保留** `%LOCALAPPDATA%\SoundIsle`；安装目录内 `*.team` 先移动到 `%LOCALAPPDATA%\SoundIsle\team-backup-<yyyyMMdd-HHmmss>\`。
- `-RemoveUserData`：额外删除 `%LOCALAPPDATA%\SoundIsle`（含 `.team` 备份），仅允许删除名为 `SoundIsle` 的数据目录；安装目录内 `.team` 不再备份。
- 没有 `.soundisle-install.json` 的目录（纯便携解压目录）默认拒绝删除；保护性拒绝根目录、用户目录、`LOCALAPPDATA`、Programs、Desktop、Documents 等危险路径。
- 卸载不触碰服务器、房间、其他成员；不删除线上任何数据。

### 5.5 升级 / 回退

- **升级**：退出音岛 → 新包解压到新目录，或运行新包 `Install-SoundIsle.ps1` 覆盖安装（保留 `%LOCALAPPDATA%\SoundIsle` 与用户另行放入的 `.team`；安装不会自动迁移 `.team`，覆盖安装时旧 `.team` 仍在安装目录原处）。
- **回退**：退出音岛 → 用旧版包（如 `qa/dist/previous-0.2.0-rc.2/…zip` 或 `previous-0.2.0-rc.1/…zip`）覆盖解压/重新运行旧包 `Install-SoundIsle.ps1`；用户数据与 `.team` 保留。跨版本回退前建议备份 `%LOCALAPPDATA%\SoundIsle` 与 `SoundIsle.team`。注意 rc.1 不含系统声音 helper；rc.2 保留系统声音但 AMF 码率控制为旧的 `ultralowlatency`（码率偏高）；回退后对应行为回到旧版。
- 没有独立数据迁移步骤；未做跨版本实测。rc.16+ 含应用内更新（需用户确认，增量优先、SHA-256、失败回滚，详见 `docs/native-auto-update-rc16-20270102.md`）；本包仍不含遥测、崩溃上报或代码签名。

### 5.6 沙箱验证证据

**最终包 rc.3**（`qa/evidence/final-rc.3/{install.log,uninstall.log,extracted-verify.log}`）：全程在 `qa/sandbox/`，带 `-NoUninstallEntry` 与沙箱 `-InstallDir/-StartMenuDir/-UserDataDir`；**未运行真实安装、未写注册表**；`HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\SoundIsle` 验证前后均不存在。

| 用例 | 结果 |
| --- | --- |
| 真实解压 | ZIP 解压得 17 文件；`verify_package.py --expect-version 0.2.0-rc.3` 通过 |
| `Install`（沙箱） | 校验 16 文件通过；安装目录 18 文件（16 文件 + SHA256SUMS + 安装标记）；含 `LoopbackCapture.exe`；创建 `Programs\SoundIsle 音岛.lnk`；退出 0；注册表键仍不存在 |
| `Uninstall`（从安装目录内脚本运行） | 自删除成功；删除安装目录与快捷方式；保留 `servers\profile.bin` 与 `team-backup-…\SoundIsle.team`；退出 0；注册表键不存在 |
| 真实默认路径 / HKCU 卸载项 | **未执行**（按约束）；仅 `-NoUninstallEntry` 路径实测 |
| `-DryRun`、无标记拒绝、`-RemoveUserData` | 在 rc.1 上完整验证（`qa/evidence/pre-audio-rc.1/install-uninstall/*.log`）；rc.2/rc.3 的安装/卸载脚本逻辑未变（rc.2 仅 `$required` 增加 `LoopbackCapture.exe`），这些分支未重复执行（rc.3 复测了安装+卸载） |

> 说明：`-DryRun`、无标记目录拒绝、`-RemoveUserData` 的完整证据来自 rc.1（脚本逻辑相同）；rc.2/rc.3 实测了各自 ZIP 的解压审计、安装（含 helper）和卸载（数据保留/`.team` 备份）。真实 HKCU 写入仍未验证。

### 5.7 安装/卸载未验证项

- **真实 HKCU 卸载项写入与删除**、Windows「设置 → 应用」中的显示/卸载按钮（按约束本机不写注册表；仅代码审查与 `-NoUninstallEntry` 路径实测）。
- 真实默认 `%LOCALAPPDATA%\Programs\SoundIsle`、真实默认开始菜单目录、桌面集成（未在本机实际安装）。
- 覆盖安装时运行中进程检测、`-Force` 结束进程、卸载延迟删除回退分支（未构造触发）。
- Windows 10、PowerShell 7、受限/非管理员账户、企业策略禁止脚本执行（`ExecutionPolicy Bypass` 需可用）、杀毒/SmartScreen 行为。
- 没有代码签名证书；没有 MSI/EXE 安装器与正式卸载注册表测试。

---

## 6. 采集验证工具与基线

### 6.1 合成窗口（`qa/capture/SyntheticWindow.cs` + `build_synthetic.py`）

- 独立 C# WinForms（C# 5 / .NET Framework 4.x），`/target:winexe`；仅 QA 使用，不抓取/读取任何其他应用。
- 固定标题：`SoundIsle QA Synthetic 60fps` / `SoundIsle QA Synthetic 90fps`；`--fps 60|90`；默认 640x360；无边框；`WS_EX_NOACTIVATE | WS_EX_TOOLWINDOW` + `ShowWithoutActivation`；不抢焦点、不出现在任务栏/Alt+Tab；默认停在主屏工作区右下角（可 `--x/--y`）；`--seconds N` 自动退出；另有 `--occluder --target-title ...` 遮挡对照窗（纯洋红、不激活、精确覆盖目标、目标消失即退出）。
- 渲染：独立线程按目标帧率 `Invalidate()+Update()`，全帧棋盘颜色 + 扫动白条 + 斜线 + 移动圆 + 帧号/时间；`OnPaint` 统计实际绘制帧与帧间隔（mean/p50/p95/max），退出写 `--stats`；`--ready` 写 hwnd/pid/几何；记录 `became_foreground`。
- 自动退出保障：`--seconds` 计时器在 I/O 前启动；独立看门狗线程在 `seconds+6s` 强制 `Environment.Exit`；任何 UI 线程/AppDomain 未处理异常只写日志并立即退出，不弹 .NET 对话框；`SafeIO.Write` 对 ready/stats 的写入失败自动回退到 `<exe目录>\logs\<name>`（并记录错误）。
- 无窗口自检：`SyntheticWindow.exe --selftest-write <path>`。实测：写工作区主路径成功；写 `%TEMP%` 被拒后回退 `<exe>\logs` 成功、退出 0；故意传目录路径触发主写失败也能回退、退出 0、无弹窗。当前二进制 SHA-256：`8d9a5686e8475afe1830b53f1905693a9f0459fd0c8901dc477efb1d52fdce50`。
- 用法：
  ```powershell
  python -X utf8 qa/capture/build_synthetic.py
  .\qa\capture\bin\SyntheticWindow.exe --title "SoundIsle QA Synthetic 60fps" --fps 60 --seconds 12 --x 40 --y 40 `
      --ready qa\capture\results\target-ready.json --stats qa\capture\results\target-stats.json
  ```
  **`--ready/--stats` 请放在工作区内（推荐 `qa/capture/results/...`）；不要放 `%TEMP%`。**

### 6.2 2026-12-30 事故与修复（操作教训）

- **现象**：05:07–05:09 期间，几次把合成窗口的 `--ready/--stats` 指到 `%TEMP%\si-probe-*\` 的探针启动后，屏幕上出现 `SyntheticWindow` 的 .NET 未处理异常弹窗（“对路径 …\ready-60.json 的访问被拒绝”）；lead 强制结束进程并叫停可见窗口测试。
- **根因**：本会话对子进程有写入范围限制——**位于工作区的 exe 写 `%TEMP%` 子目录/根均被拒绝**；同一 exe 复制到 `%TEMP%` 再运行写 `%TEMP%` 正常；同源码 `/target:exe` 复制到 `%TEMP%` 运行也正常；写工作区正常。旧版 `OnShown` 直接 `File.WriteAllText(ready)` 未捕获异常，异常进入 WinForms 默认线程异常对话框。早期“成功”的记录是因为当时运行的 exe 副本位于 `%TEMP%`，而失败探针使用的是工作区 exe。
- **修复**：① 所有 ready/stats 写入改为 `SafeIO`（主路径失败→`<exe目录>\logs`→`%TEMP%` 根，并记错误日志，永不抛出）；② 可预见异常全部 try/catch；③ `SetUnhandledExceptionMode(CatchException)` + `Application.ThreadException` + `AppDomain.UnhandledException` 只写日志并 `Environment.Exit(1)`，不再弹窗；④ 看门狗与提前启动的自动退出计时器；⑤ 基准/测试产物只写工作区 `qa/capture/results/`，不再使用 `%TEMP%` 子目录；⑥ `--selftest-write` 无窗口自检。
- **清理**：当时已确认无 SyntheticWindow/si-* 残留进程，并删除 37 个临时探针文件/目录；05:33 lead 通知“用户已确认现在放行”之前未再启动可见窗口；放行后按 §6.3/§6.4 执行了有界短测，并再次确认无残留进程。

### 6.3 gdigrab 基线（`qa/capture/bench_gdigrab.py`）

目的：在不用真实游戏/不抓用户窗口的前提下，量化“小窗口按标题 gdigrab → 1280x720 → libx264 60/90fps”的编码 fps、CPU、遮挡行为、焦点影响，并给出可复现证据。

- **只抓合成窗口**：启动前 `FindWindowW` 检查同名窗口不存在，否则拒绝；启动后校验 `FindWindowW(title)` 与合成窗口上报的 hwnd 一致；ffmpeg 输入只能是 `-f gdigrab -i "title=<合成标题>"`；从不按 desktop/region 抓取，不接触 Chrome/音岛/其他窗口。
- **目标**：`SyntheticWindow.exe --title SoundIsle QA Synthetic <fps>fps --fps <fps> --seconds <warmup+capture+3> --stats ... --ready ...`；默认右下角、无激活、640x360。
- **遮挡场景**：目标就绪后再启动 `--occluder`（纯洋红无激活小窗）精确覆盖目标；用 `WindowFromPoint(target 中心)` 的根窗口校验遮挡窗确实在最上层，否则该场景失败不测量。
- **ffmpeg 命令**（镜像应用 720p libx264 路径，另加 `showinfo` 记录采集侧帧到达）：
  ```
  ffmpeg -hide_banner -nostdin -loglevel info -filter_threads 3
    -f gdigrab -draw_mouse 0 -framerate <fps> -i "title=SoundIsle QA Synthetic <fps>fps"
    -t <capture_s>
    -vf "showinfo=checksum=0,scale=1280:720:flags=fast_bilinear,format=yuv420p"
    -c:v libx264 -preset ultrafast -profile:v baseline -tune zerolatency -threads 3
    -x264-params scenecut=0:repeat-headers=1
    -b:v <kbps>k -maxrate <kbps>k -bufsize <kbps/2>k -g <fps> -bf 0 -flush_packets 1
    -progress pipe:1 -nostats -y <run>/fps<fps>-<scenario>.mp4
  ```
  默认 `kbps`：60fps→2800，90fps→4000。`-draw_mouse 0` 与应用的 `-draw_mouse 1` 不同（避免证据里出现鼠标指针）；应用窗口源另含 `showinfo=checksum=0`，这里已包含。
- **记录指标**：合成窗口自身 painted fps/帧间隔；ffmpeg 输出帧数、按墙钟的输出 fps、`progress` fps、speed、showinfo 帧数/平均 fps；ffmpeg / 合成窗 / 系统 CPU（`GetProcessTimes`/`GetSystemTimes`，分别给出占单核与占全部逻辑 CPU）；前台窗口 hwnd 前后对比（不记录标题）；遮挡窗是否在目标中心最上层；mp4 动作分析（160x90 灰度解码：帧数、唯一帧数/比例、相邻帧平均绝对差）；证据 mp4 + 中间帧 PNG + ffmpeg 日志 + 目标 stats + 逐场景 JSON + `summary.json/md`。
- **产物**：只允许写到 `qa/capture/results/<run>/`（`--out-dir` 越界拒绝）；默认 `gdigrab-<YYYYmmdd-HHMMSS>/`。
- **已完成的试运行/自测**（无可见窗口）：
  - `--dry-run` 退出 0，输出两档 ffmpeg 命令（`qa/evidence/bench-gdigrab-dryrun.log`）。
  - 辅助函数自测（导入模块）：子进程 CPU 计时（0.828s/0.82s，约 101% 单核；系统 57.9%）；lavfi 2s 测试视频动作分析 120 帧/120 唯一帧/ratio 1.0；`parse_ffmpeg` 进度/showinfo 解析正确；均通过。
- **已执行的实跑**（2026-12-30 05:33–05:36；lead 通知用户已确认“可以，现在跑”后执行；命令 `python -X utf8 qa/capture/bench_gdigrab.py --fps 60 90 --seconds 4 --warmup 0.7 --scenarios visible occluded`；完整产物 `qa/capture/results/gdigrab-20261230-053309/`，摘要/JSON/PNG 副本 `qa/evidence/live-window-tests-20261230/bench-*`）：

  | fps | 场景 | 合成窗 painted fps | ffmpeg 输出帧 | 输出 fps（墙钟） | progress fps | showinfo fps | speed | ffmpeg CPU%（单核） | 合成窗 CPU% | 系统 CPU% | 唯一帧 | 平均帧差 | 遮挡窗在最上层 | 合成窗抢焦点 |
  | ---: | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- | ---: | --- | --- |
  | 60 | 可见 | 60.05 | 239 | 58.71 | 60.95 | 59.87 | 1.02x | 11.5 | 6.1 | 35.6 | 239/240 | 56.68 | n/a | 否 |
  | 60 | 遮挡 | 60.11 | 234 | 57.62 | 59.54 | 58.74 | 1.01x | 23.1 | 8.1 | 47.9 | 234/240 | 55.95 | 是（WindowFromPoint 校验） | 否 |
  | 90 | 可见 | 90.11 | 289 | 71.00 | 72.88 | 72.13 | 1.01x | 23.0 | 12.3 | 42.2 | n/a（分析超时） | n/a | n/a | 否 |
  | 90 | 遮挡 | n/a | n/a | n/a | n/a | n/a | n/a | n/a | n/a | n/a | n/a | n/a | **未测**（外部窗口置顶，场景按设计中止） | 否 |

  **读数与结论**：
  - **60fps 可用且遮挡不丢画面**：可见与遮挡两次采集的合成窗绘制均为 ~60.1 fps；遮挡时 ffmpeg 输出 234/240 帧、唯一帧 234、平均帧差 55.95，与可见的 239/240、56.68 基本一致。遮挡窗经 `WindowFromPoint(target 中心)` 确认在最上层，说明 **gdigrab 按窗口表面取图，目标被其他窗口盖住时仍能抓到目标内容**。遮挡场景编码帧率略低（墙钟 57.62 vs 58.71；progress 59.54 vs 60.95），ffmpeg CPU 23.1% vs 11.5%、系统 CPU 47.9% vs 35.6%——遮挡/合成开销使编码侧余量下降，但 4s 内仍保持 ~58–60fps。
  - **90fps 基线不可用/结论受限**：合成窗自身确实画到 90.11 fps（帧间隔 mean 11.09ms、p50 11.04ms），但 gdigrab+libx264 只输出 289 帧/4s（墙钟 71.00 fps；progress 72.88；showinfo 72.13，speed 1.01x），且 x264 统计显示画面近静态（P 帧平均 QP 51、skip 99.1%，mp4 仅 39,246 B；对比 60fps ~1.4–1.5 MB）；动作分析子进程读取该 mp4 时在 120s 超时（时间戳/帧异常），因此唯一帧/帧差记为 n/a。瓶颈在编码器之前（showinfo 已只有 72.13 fps，ffmpeg CPU 仅 23%），可能来自 `gdigrab` 90fps 按标题抓取、窗口绘制/桌面合成刷新或当时的外部窗口干扰（见下）。**不能据此宣称 90fps 可用**；需要干净桌面、更长采集与独立复核后再评估（应用 90fps 仍为实验档）。
  - **90fps 遮挡场景未测**：遮挡窗启动后 `WindowFromPoint` 返回 0x130410（不是遮挡窗 0x4114A），说明有外部窗口盖在合成窗上方；脚本按设计拒绝在未确认遮挡时测量并标记失败（`fps90-occluded.json`）。
  - **焦点**：两个 60fps 场景与 90fps 可见场景中 `target_became_foreground=false`、启动后前台 hwnd 未变（无抢焦点）；但采集期间系统前台 hwnd 发生变化（如 0x50E72 → 0x2403FA/0x130410），系其他窗口/用户活动，不是合成窗（`target_is_foreground_at_end=false`）。90fps 遮挡失败也来自同一外部窗口。
  - **运行耗时**：60fps 两场景各约 8 秒；90fps 可见因动作分析 120s 超时导致整轮约 3.5 分钟（原计划 1 分钟内，超时）。后续可把 `analyze_motion` 超时缩短/增加 90fps 跳过动作分析选项；本轮未改测量逻辑。产物保留在 `qa/capture/results/gdigrab-20261230-053309/`。

**遮挡判定口径**：若遮挡场景 motion 仍与可见场景接近（唯一帧比例高、mean_abs_diff 高），说明 gdigrab 按窗口表面取图、不受遮挡影响；若 motion 明显下降/接近 0，说明抓到的是屏幕像素、被遮挡会丢画面。60fps 的实测结果支持前一种。90fps 是“实验档”；实际可达性受显示器刷新率、窗口绘制、编码器与 CPU 影响，基线只测编码侧与窗口绘制侧，不代表游戏内实际帧率。

### 6.4 生产窗口采集路径真实短测（`qa/harness/run_window_capture_live.py`）

capture 成员新增门控测试 `app/video_capture_test.go::TestWindowCaptureLive`：需要已存在的小 QA 窗口，读取 `SOUNDISLE_WINDOW_TITLE`，走**生产** `window:<title> → gdigrab → showinfo → encoder`，跑 3.5s，要求 ≥30 帧、capture 事件 source 正确且 fps 合理；不连网、不写线上。harness 负责：

1. 启动 `SyntheticWindow.exe --title "SoundIsle QA Synthetic 60fps" --fps 60 --seconds 15`（可 `--fps 90`），ready/stats 写 `qa/capture/results/window-live-<ts>/`；
2. 校验 hwnd 与 FindWindowW 一致、记录是否抢焦点；
3. 运行 `go test -tags soundnative -count=1 -v -run '^TestWindowCaptureLive$' .`（cwd=`app/`，`GOPROXY=off` 等离线环境），环境 `SOUNDSILE_CAPTURE_LIVE=1`、`SOUNDISLE_WINDOW_TITLE=...`、`SOUNDSILE_CAPTURE_LIVE_ENCODER=x264|amf`；
4. 收集 go test 日志与窗口自身 stats，写 `summary.json`；
5. 结束/等待合成窗口退出，任何残留进程被清理。

- **已执行**（`--seconds 9`，05:35:42 与 05:35:51 两轮；证据 `qa/capture/results/window-live-20261230-053542/`（x264）、`...-053551/`（AMF），副本在 `qa/evidence/live-window-tests-20261230/live-*`）：
  - **x264**：`TestWindowCaptureLive` **PASS**（3.51s），合成窗 `SoundIsle QA Synthetic 60fps` 输出 **207 编码帧**；capture 事件 `source=window:SoundIsle QA Synthetic 60fps`、`codec=h264`、`name=x264`，fps 依次 65/60/59；合成窗自身 60.096 fps（541 帧/9.002s），`became_foreground=false`，启动前后前台 hwnd 不变；go test 退出 0。
  - **AMF**：`TestWindowCaptureLive` **PASS**（3.53s），输出 **203 编码帧**；capture 事件 `name=amf`、`codec=h264`、`source=window:...`，fps 65/60/60；合成窗自身 60.104 fps（541 帧/9.001s），未抢焦点，go test 退出 0。说明窗口源 → gdigrab → hwupload → vpp_amf 路径在本机 AMD 上跑通。
  - 两轮结束后均确认无 SyntheticWindow/ffmpeg/SoundCore 残留进程；合成窗口按 `--seconds 9` 自动退出并写回 paint stats。

  说明：上述是生产采集/编码函数路径的短测（各 3.5s 采集），不是完整双端通话；90fps 合成窗的生产路径未在本次 harness 中测试（`--fps 90` 可用但未跑，bench 的 90fps 结果见 §6.3 的异常）。

**它与完整端到端验证的区别**：该测试覆盖生产 gdigrab 参数构造、真实编码与采集/编码遥测，但**不**覆盖 `SoundIsle.exe` 界面选窗口交互、WebRTC 发布/观看、真实服务器、真实游戏与长时间多人稳定性。这些仍未验证（见 §8）。

---

## 7. 测试证据汇总

| 检查 | 命令 / 证据 | 结果 |
| --- | --- | --- |
| Go 单测 | `go test -tags soundnative ./...`（`build_native.py --tests`，离线） | ✅ PASS（`ok soundisle 0.269s`；含 capture/audio 相关测试；live 测试默认 skip） |
| 最终构建 | `python -X utf8 native/build_native.py --tests`（`qa/evidence/final-rc.3/build.log`） | ✅ 退出 0，13.1s；版本 `0.2.0-rc.3`；17 文件；输出 `LoopbackCapture.exe`（来自 audio-spike/src） |
| AMF rate-control | `go test -tags soundnative -count=1 -v -run '^TestAMFRateControlArgs$' .`（`qa/evidence/final-rc.3/amf-test.log`） | ✅ PASS：锁定 `h264_amf -usage lowlatency ... -rc cbr`，排除 `ultralowlatency`/`vbr_peak`；capture 自报实测 avg 码率 720p60 2.77M / 1080p60 4.47M / 720p90 3.97M / 1080p90 6.92M（目标 2.8/4.5/4.0/7.0M）；**该码率数据由 capture 成员实测，本工具未复测** |
| 运行时自检 | 包内 `SoundCore.exe --codec-test`（`qa/evidence/final-rc.3/codec-test.log`） | ✅ 退出 0：Opus decoded=960 peak=2576；AMF 60 帧（772ms）ok；x264 60 帧（284ms）ok；VP8 60 帧（629ms）ok；NVENC `Cannot load nvcuda.dll`、QSV `MFX session -9` → 本机无硬件，符合预期 |
| 系统声音 helper | `LoopbackCapture.exe --check-support`、`--probe`（`qa/evidence/final-rc.3/helper-check-support.txt`） | ✅ 退出 0，`supported build=26300 min=20348`；probe：Win11、进程回环受支持 |
| 包审计 | `python qa/verify_package.py --json-out qa/dist/verify-report.json`（`qa/evidence/final-rc.3/verify.log`） | ✅ 目录+ZIP `ok:true`，17 文件，ZIP sha `187e2d2e…` |
| 解压复核 | `Expand-Archive` 到 sandbox + `verify_package.py --dir ... --expect-version 0.2.0-rc.3`（`final-rc.3/extracted-verify.log`） | ✅ 17 文件 `ok:true` |
| 可重复性 | `qa/evidence/final-rc.3/reproducibility.json` | SoundCore 两次一致 `59cee3e2…`；SoundIsle/LoopbackCapture 不一致（csc 限制） |
| 离线归档回退 | `qa/evidence/offline-archive-fallback.log`、`offline-missing-runtime.log` | ✅ 5 文件哈希匹配；缺失时报错清晰（在 rc.1 源码期验证；逻辑未变） |
| 沙箱安装/卸载 | `qa/evidence/final-rc.3/{install.log,uninstall.log}`；完整分支见 `pre-audio-rc.1/install-uninstall/*` | ✅ 最终包安装/卸载/数据保留/`.team` 备份；未写注册表 |
| 合成窗口自检 | 无窗口 `--selftest-write` | ✅ 工作区主写成功；temp 失败→logs 回退成功；无弹窗 |
| gdigrab 基线 | `qa/capture/bench_gdigrab.py --fps 60 90 --seconds 4 --warmup 0.7 --scenarios visible occluded`（`qa/evidence/live-window-tests-20261230/bench-*`） | ✅ 60fps 可见/遮挡完成（遮挡不丢画面）；⚠️ 90fps 不可用/结论受限（输出 ~71–73fps、画面近静态、分析超时、遮挡未测）；整轮因 120s 分析超时耗时 ~3.5 分钟 |
| 真实窗口测试 | `run_window_capture_live.py --fps 60 --encoder x264|amf --seconds 9`（`qa/evidence/live-window-tests-20261230/live-*`） | ✅ x264 PASS：207 编码帧、capture 65/60/59 fps、未抢焦点；AMF PASS：203 编码帧、capture 65/60/60 fps、未抢焦点；无残留进程 |

> 说明：`qa/evidence/pre-audio-rc.1/` 保留 rc.1（audio 集成前）的审计/自检/安装卸载完整分支/可选 helper 试验证据；`qa/evidence/final-rc.2/` 是 AMF 修复前的 rc.2 证据；`qa/evidence/final-rc.3/` 是当前最终 rc.3 证据。`docs/build-and-package.md` 的哈希/版本以 §3.1 为准。

---

## 8. 已知限制与未验证项

1. **没有完整游戏/真实场景验证**：未在三角洲行动、魔兽世界或任何真实游戏中测试；没有真实显示器/游戏帧率数据。合成窗口只验证工具链与编码基线。
2. **没有完整应用端到端**：未启动 `SoundIsle.exe` 做加入房间、选择窗口、WebRTC 发布、另一客户端/浏览器观看、音频互通等真实流程；未连接生产或本地 SFU。`TestWindowCaptureLive` 只覆盖生产采集/编码函数路径（本轮 60fps 合成窗 x264/AMF 短测 PASS，见 §6.4）。
3. **系统声音未做真实通话端到端**：helper 在本机受支持且已随包编译；集成逻辑（仅共享+有观众+开关开启时启动、排除 SoundCore PID、64kbps Opus sound 轨）经代码核对与构建/单测，但“真实双账号通话中远端听到系统声音且排除队友语音”未由本工具执行；audio-spike 用替身进程验证。Win10 仅按设计禁用，未实测。
4. **硬件与系统覆盖有限**：仅本机 Windows 11 Build 26300 + AMD GPU；AMF 通过，x264/VP8 通过；NVENC/QSV 无硬件、未在 NVIDIA/Intel 机器上验证；Windows 10 完全未验证。90fps 为实验档：合成窗绘制达 90.11fps，但本轮 gdigrab 按标题只输出 ~71–73fps 且抓取画面近静态（§6.3），90fps 采集不可用/未验证；生产路径只测了 60fps 合成窗的 x264 与 AMF 短测。
5. **gdigrab 基线只覆盖 60fps 合成窗**：60fps 可见/遮挡已测（遮挡不丢画面）；90fps 仅得到不一致的部分数据（合成窗绘制 90.11fps，但 gdigrab 输出 ~71–73fps、画面近静态、动作分析超时、遮挡未测），不能作为 90fps 可用依据；需要干净桌面/无外部窗口干扰、独立复核。测试期间出现外部窗口变化（前台 hwnd 在采集期间改变，90fps 遮挡场景被外部窗口 0x130410 置顶而中止），结果带环境噪声；bench 的 90fps 动作分析子进程 120s 超时使整轮耗时 ~3.5 分钟（原计划 1 分钟内），后续应缩短分析超时或对 90fps 跳过动作分析。
6. **构建可复现性限制**：`SoundIsle.exe` 与 `LoopbackCapture.exe`（csc）非逐字节确定；ZIP 哈希每次重建不同；本机依赖已预热 Go 模块缓存与固定 `native/runtime`；换机器需准备工具链/模块缓存或离线归档。
7. **安装器限制**：无签名、无 EXE/MSI 安装器；HKCU 卸载项/「设置→应用」/默认开始菜单路径未在真实环境执行；PowerShell 5.1 已验证，PowerShell 7 未测；依赖 `-ExecutionPolicy Bypass` 或相应策略；中文 ZIP 条目名依赖 Win10+ 资源管理器 UTF-8 支持（本机 Win11 已验证）。rc.3 未重复验证 `-DryRun`/无标记拒绝/`-RemoveUserData`（逻辑同 rc.1/rc.2，已有证据）。
8. **自动更新仅覆盖 rc.16+**（rc.15 及更早需最后一次手动升级；成功/失败回滚见 `docs/native-auto-update-rc16-20270102.md`）；没有崩溃上报或遥测。
9. **未做代码签名**：首次运行可能触发 SmartScreen/杀毒误报；不应通过关闭防护规避。
10. **应用版本**：`0.2.0-rc.3` 是 QA 候选包版本，不是线上发布版本；与网页 v12/v14 无自动版本绑定。
11. **`LoopbackCapture.exe` 版本/日志**：helper 的 `spike_version` 为 `1.0.0`；它不联网、只写显式指定文件或 stdout。集成后未做长时间（>10 分钟）稳定性与多观众/频繁切换共享压力测试。
12. **`.team` 与隐私**：本包不含 `.team`；房主配置/邀请权限需用户自行保管；请勿把含邀请权限的 `.team` 发给不受信任的人。
13. **AMF 码率收敛数据来源**：`h264_amf -usage lowlatency` 的码率实测（2.77/4.47/3.97/6.92 Mbps）由 capture 成员在其环境测得，本工具只验证了 `TestAMFRateControlArgs` PASS、Go 构建哈希与 capture 上报一致及 60fps 合成窗 AMF 抓取 PASS；未在本工具内重测四档真实码率/延迟。

---

## 9. 最终冻结构建清单（每次改源码/文档后执行）

1. **确认冻结**：lead 通知源码冻结；确认包版本（`qa/VERSION`）；确认 `audio-spike/src/AudioInterop.cs + LoopbackCapture.cs` 为最新 helper 源。
2. **重建**：
   ```powershell
   python -X utf8 native/build_native.py --tests
   python -X utf8 qa/verify_package.py --json-out qa/dist/verify-report.json
   .\qa\dist\SoundIsle-Windows-x64\SoundCore.exe --codec-test
   .\qa\dist\SoundIsle-Windows-x64\LoopbackCapture.exe --check-support   # 期望退出码 0
   ```
   检查构建日志：`go test` PASS；`Building LoopbackCapture.exe ... from audio-spike/src`；`go build` 成功；新 ZIP/产物哈希；`source.tree_sha256`。更新本文档 §0、§3.1、§6、§7。
3. **（若放行）短测**：
   ```powershell
   python -X utf8 qa/capture/bench_gdigrab.py --fps 60 90 --seconds 5 --warmup 1.0 --scenarios visible occluded
   python -X utf8 qa/harness/run_window_capture_live.py --fps 60 --encoder x264
   python -X utf8 qa/harness/run_window_capture_live.py --fps 60 --encoder amf
   ```
   结果写入 `qa/capture/results/`；把 summary、fps、CPU、遮挡/焦点结论并入 §6.3/§6.4 与 §7。
4. **复审计/沙箱**：对新包重跑 `verify_package.py`；若安装/卸载脚本或包内容变了，按 §5.6 在沙箱复测（切勿写真实注册表）。
5. **保留/交付**：不把 `dist/*.zip` 提交 Git（除非 lead 明确决定）；保留 `qa/evidence/` 小文本与报告；大产物去留由 lead 决定。旧版本 ZIP/报告移入 `qa/dist/previous-<version>/`。
6. **文档**：更新状态表、哈希、证据路径、未验证项；可见窗口测试结果须按实测写入（含失败/受限场景），不得把未验证项写成已通过。

### 复现当前最终结果（源码树 `1cb74175…`）

```powershell
# 在 native-app/ 下
python -X utf8 native/build_native.py --tests
python -X utf8 qa/verify_package.py --json-out qa/dist/verify-report.json
.\qa\dist\SoundIsle-Windows-x64\SoundCore.exe --codec-test
.\qa\dist\SoundIsle-Windows-x64\LoopbackCapture.exe --check-support

# 沙箱安装/卸载（不写注册表）
$sb = "qa\sandbox"; $inst = "$sb\LocalAppData\Programs\SoundIsle"; $menu = "$sb\Programs"; $data = "$sb\LocalAppData\SoundIsle"
powershell -NoProfile -ExecutionPolicy Bypass -File .\qa\dist\SoundIsle-Windows-x64\Install-SoundIsle.ps1 -InstallDir $inst -StartMenuDir $menu -UserDataDir $data -NoUninstallEntry -DryRun
powershell -NoProfile -ExecutionPolicy Bypass -File .\qa\dist\SoundIsle-Windows-x64\Install-SoundIsle.ps1 -InstallDir $inst -StartMenuDir $menu -UserDataDir $data -NoUninstallEntry
powershell -NoProfile -ExecutionPolicy Bypass -File "$inst\Uninstall-SoundIsle.ps1" -InstallDir $inst -StartMenuDir $menu -UserDataDir $data -NoUninstallEntry
```

---

## 10. 排障速查

| 现象 | 处理 |
| --- | --- |
| `BUILD FAILED: missing FFmpeg runtime files...` | 检查 `native/runtime` 五个固定文件；或传 `--runtime-dir` / `--ffmpeg-archive` / `--opus-archive`（本地归档，需匹配固定哈希） |
| `BUILD FAILED: required system-audio helper sources not found...` | 确认 `audio-spike/src/AudioInterop.cs` 与 `LoopbackCapture.cs` 存在（或放到 `native/` 同名副本）；它们现在是必需组件 |
| `go build ... module lookup disabled by GOPROXY=off` | 本机 Go 模块缓存未预热；需在可联网环境先 `go mod download`（本脚本自身不下载），或提供完整模块缓存 |
| `csc` 报 `/deterministic` 无法识别 | 正常；.NET Framework 4.x csc 不支持；不要加该参数 |
| 重建后 ZIP/SoundIsle/LoopbackCapture 哈希与上次不同 | 预期（csc 非确定性）；对比 `BUILD-INFO.source.tree_sha256` 与 `SoundCore.exe` 哈希确认源码一致 |
| `refusing to replace non-empty directory ... no valid .soundisle-build marker` | 目标目录不是本脚本生成的；换新目录或手工确认后删除旧目录 |
| 合成窗口在 `%TEMP%` 写 `ready` 报访问被拒绝 | 本会话对工作区 exe 写 `%TEMP%` 有限制；把 `--ready/--stats` 指到工作区 `qa/capture/results/...`；工具已回退 `<exe>\logs` 并记录错误，不会弹窗 |
| 合成窗口没出现/测试超时 | 检查 `qa/capture/bin/logs/synthetic-window-errors.log`、`%TEMP%\SoundIsleQA-synthetic-window-errors.log`；确认 lead 放行且无同名窗口；看门狗约 `seconds+6s` 会退出 |
| 基准拒绝启动 `a window titled ... already exists` | 有同名窗口（可能上次残留）；确认不是用户的窗口后关闭它，再重试；不要抓取非自己启动的窗口 |
| 遮挡场景失败 `occluder is not on top` | 有其他窗口盖住了合成窗口或遮挡窗未置顶；移开干扰后重试；未验证遮挡时该场景不测量 |
| 系统声音复选框灰色/提示不支持 | `LoopbackCapture.exe --check-support` 需返回 0（Win11 Build 20348+）；Win10 不支持无回声方案；若 `LoopbackCapture.exe` 缺失，重新解压完整包 |
| 共享时提示“系统共享声音暂不可用” | 看提示原因：无播放设备/权限/被其他程序占用/helper 缺失；画面共享应继续；重新解压完整包后重试，仍失败请收集提示文本 |
| 安装脚本中文乱码/哈希校验失败 | 使用 Windows PowerShell 5.1 与 UTF-8 BOM 脚本；若被编辑器改存为无 BOM ANSI 需恢复 BOM；`-DryRun` 可先校验 |
| 卸载拒绝删除目录 | 纯便携目录无安装标记；手工删除文件夹，或确认后加 `-Force`；不要把 `-Force` 用在非音岛目录 |

---

## 11. 本轮交付文件清单

- 构建：`native/build_native.py`（重写；离线、固定哈希、必需 LoopbackCapture helper、审计、ZIP、报告）
- 文档：`docs/build-and-package.md`（本文）
- QA 工具：`qa/README.md`、`qa/verify_package.py`、`qa/VERSION`（`0.2.0-rc.3`）、`qa/.gitignore`、`qa/licenses/{THIRD_PARTY.txt,README.md}`、`qa/package/{使用说明.txt,安装与卸载.txt}`、`qa/installer/{Install-SoundIsle.ps1,Uninstall-SoundIsle.ps1}`
- 采集工具：`qa/capture/{SyntheticWindow.cs,build_synthetic.py,bench_gdigrab.py}`、`qa/harness/run_window_capture_live.py`
- 产物：`qa/dist/SoundIsle-Windows-x64/`、`qa/dist/SoundIsle-Windows-x64-portable-0.2.0-rc.3.zip`、`qa/dist/SoundIsle-Windows-x64.build.json`、`qa/dist/verify-report.json`（均未提交 Git；`qa/.gitignore`）；`qa/dist/previous-0.2.0-rc.1/` 与 `previous-0.2.0-rc.2/` 历史快照
- 证据：`qa/evidence/final-rc.3/**`（最终构建/审计/自检/helper/沙箱/可复现性）、`qa/evidence/pre-audio-rc.1/**`（rc.1 历史）、`qa/evidence/*.log`（离线回退/基准与真实窗口 dry-run）
﻿
---

## 12. 2026-12-30 07:56 更新：rc.7 与 go-speexdsp 许可/vendor

> 本节由 packaging 在 rc.7 构建完成后追加；rc.3 主体（§1–§11）保留为历史快照。rc.4/rc.5/rc.6 的语音/视频修复见 `docs/native-audio-video-fixes-20261230.md`，rc.7 的 AEC/抖动/麦克风/系统声音改动见 `qa/evidence/audio-native-rc7-20261230/`、`licenses/README.md` 与 `docs/system-audio-spike.md`。

### 12.1 当前 rc.7 产物与哈希（2026-12-30 07:56 构建）

- 版本：`0.2.0-rc.7`；构建：`python -X utf8 native/build_native.py --tests`，退出 0（14.17s，离线，Go 测试通过；由 lead 执行）。
- 包目录：`qa/dist/SoundIsle-Windows-x64/`（18 文件）；ZIP：`qa/dist/SoundIsle-Windows-x64-portable-0.2.0-rc.7.zip`，**87,630,950 B**，sha256 `cdf26b79799890d6407db53f08c1b8d92c1b69e1dfb4ad461a604a29d9fdcfbf`。
- 源码身份：`source.tree_sha256 = 393c5d3bbaf222207354734ebee8841527f81116d3e923703229c68f56a9182c`；`BUILD-INFO.source.files` 共 1,385 个文件，其中 1,348 个为 `app/vendor/**` 下的 `.go` 文件（vendor 的 `.go` 源码已计入源码树哈希；vendor 的 LICENSE/NOTICE/modules.txt 不逐个入哈希，由 `SPEEXDSP-LICENSE.txt`、`THIRD_PARTY.txt` 与 `app/vendor/modules.txt` 覆盖）。
- 关键产物：

| 文件 | 大小（B） | SHA-256 |
| --- | ---: | --- |
| `SoundCore.exe` | 14,201,344 | `67521405aa896b60df0c949bb54e19d26730121efa51311cb13ec4770beea604` |
| `SoundIsle.exe` | 62,464 | `779df17e2278dc2d3c2181a18b73110f92947632d0e733cb5723a0dc78287ade` |
| `LoopbackCapture.exe` | 48,128 | `575c6db71253d0f2433ec3b7eb1475ec976d430dd9a35a224da68b514f6d38bf` |
| `THIRD_PARTY.txt` | 43,980 | `1535acc6d388f4afae371742c5793c8ca2f352ea5ca840db6e6aabecd8f6d5d1` |
| `SPEEXDSP-LICENSE.txt` | 7,725 | `46157a785ab28382abde2e73d61a4a7c0502f4ea33cfabda8961e0a2fcdf241c` |
| `BUILD-INFO.json` | 187,365 | `4c24d3686e751b52cbb084738bafc660d545e0a8581b0fff3a69d1cb58460311` |
| `SHA256SUMS` | 1,384 | `ec0149ec27975dbc8c1b2dbe747dab494221abda69c216aaef8e558cd50f8e80` |
| `VERSION` | 11 | `3d08cb4884c8f5b712a82758113cac51637b2ece18436653841a7ad1932e9efd` |
| `使用说明.txt` | 6,393 | `69627fbd0cf4f34d3e077cf7b4705a358b8b0e613ce913288da7bb1fefe6250d` |

- 历史快照：`qa/dist/previous-0.2.0-rc.1/` … `previous-0.2.0-rc.6/`（含 rc.6 的 ZIP/报告/NOTE；rc.1–rc.6 均**不含** go-speexdsp 许可文件，rc.7 起包含）。
- 包审计（`qa/evidence/final-rc.7-licenses/verify.log`、`verify-report.json`）：`verify_package.py` 对目录 + ZIP 均 `ok:true`；18 文件白名单（新增 `SPEEXDSP-LICENSE.txt`）、SHA256SUMS 全覆盖匹配、ZIP 与目录逐字节一致、`VERSION == 0.2.0-rc.7`、无敏感文件。`SoundCore.exe --codec-test` 退出 0；`LoopbackCapture.exe --check-support` 退出 0（`supported build=26300 min=20348`）。

### 12.2 go-speexdsp 许可如何进入发行包

- **依赖**：`github.com/androiddrew/go-speexdsp v0.2.0`（BSD-3-Clause，纯 Go 移植 SpeexDSP 1.2.1；非 WebRTC AEC3/AGC2），用于原生 AEC/NS（`app/audio_echo.go`）；`app/vendor/**` 共 1,562 文件 / 16,214,681 B，`go test -mod=vendor -tags soundnative -count=1 ./...` 离线通过（`ok soundisle 2.594s`）。
- **`SPEEXDSP-LICENSE.txt`**（新独立文件，7,725 B，`native/SPEEXDSP-LICENSE.txt`）：中文声明 + go-speexdsp LICENSE + NOTICE + THIRD_PARTY.md + speexdsp-COPYING；4 个源文本经校验均逐字包含于该文件；列入 `BASE_PACKAGE_FILES`、`SHA256SUMS`、`BUILD-INFO.licenses` 与 `verify_package.py` 必需项。
- **`THIRD_PARTY.txt`**（43,980 B）：原 34,325 B（Go 运行时 + 原有 Go 模块；sha256 `06d40801…`）**逐字节保留**为前缀；第 561 行起追加 `ADDENDUM (2026-12-30): github.com/androiddrew/go-speexdsp v0.2.0`（LICENSE 1,817 B、NOTICE 1,155 B、THIRD_PARTY.md 2,166 B、speexdsp-COPYING.txt 1,773 B，每段带 SHA-256 与 `END OF ADDENDUM`）。追加后新 sha256 `1535acc6…`；4 段文本与 `native-app/licenses/go-speexdsp/` 源文件逐字节一致（校验记录 `qa/evidence/final-rc.7-licenses/license-packaging-checks.txt`）。
- **测试夹具**：`vendor/github.com/androiddrew/go-speexdsp/` 只含 `echo`、`internal`、`preprocess` 与 LICENSE/NOTICE，不含 `testdata/`；THIRD_PARTY.md 中的夹具条款仅作完整归属声明保留。
- **来源审计**：详见 `native-app/licenses/README.md` 与 `qa/licenses/README.md`。native-aec 已修正该 README §1 中 `THIRD_PARTY.md`/`speexdsp-COPYING.txt` 两行 SHA-256 列写反的笔误（现：THIRD_PARTY.md 2,166 B `75095753…`；speexdsp-COPYING.txt 1,773 B `2654a426…`；4 个许可文件与 10 个 vendor 文件哈希已逐一复核一致）；该 README 属文档，不进入发行包，rc.7 包内容与哈希不受影响、无需重建。
- **构建/审计防漏**：rc.7 由 lead 使用 `native/build_native.py` 构建；`SPEEXDSP-LICENSE.txt` 与 `THIRD_PARTY.txt` 均进入源码身份（`source.files`）与 `BUILD-INFO.licenses`；`verify_package.py` 已把 `SPEEXDSP-LICENSE.txt` 列为必需文件并核对 `THIRD_PARTY.txt` 与 `SHA256SUMS`。
- **未验证/边界**：go-speexdsp 的 AEC/NS 效果只在合成回声/单测层面验证（真实房间/真实通话未验证；上游真实房间 ERLE 约 3.5–3.9 dB 的风险见 `licenses/README.md`）；它不是 WebRTC AEC3/AGC2。rc.7 的真实双端通话、游戏、90fps、系统声音端到端仍未验证。

---

## 13. 2026-12-30 08:10 更新：rc.8（FEC/DTX）与设备路由评估

- **版本/产物**：`0.2.0-rc.8`；构建 `python -X utf8 native/build_native.py --tests` 成功（14.7s，离线 Go 测试通过，18 文件）；ZIP `qa/dist/SoundIsle-Windows-x64-portable-0.2.0-rc.8.zip`，**87,631,493 B**，sha256 `e8a5e2d7597a96ae41ff202756256a1379e6840a3aaee3b6289da4fe54a1655e`；源码树 `85e9134be5aebf12a0de17e950107e9f05fbc197057da0c8c60ddc1cb31b3376`。
- **关键产物**：`SoundCore.exe` 14,203,904 B `d13df40f…`；`SoundIsle.exe` 62,464 B `7d60051d…`；`LoopbackCapture.exe` 48,128 B `be157c67…`；许可集/白名单与 rc.7 相同（`SPEEXDSP-LICENSE.txt`、`THIRD_PARTY.txt` 未变，rc.7 许可校验继续适用）。
- **包审计**：`verify_package.py` 目录+ZIP `ok:true`（18 文件，`VERSION == 0.2.0-rc.8`）；`SoundCore --codec-test` 退出 0；`LoopbackCapture --check-support` 支持本机 Win11。
- **测试**：离线 `go test -tags soundnative -count=1 ./...` 通过（约 2.9s）；`go vet` 通过；真实 libopus FEC vs PLC、DTX 静音→语音、系统声音不解 DTX 等测试见 `qa/evidence/audio-native-rc8-20261230/fec-dtx-tests-rc8.log`；本地 SFU **mic-only** 冒烟 4/4（`--mic-only`，不启动 LoopbackCapture），完整系统声音冒烟因活跃通话按隐私约束跳过（rc.7 完整 7/7，rc.8 该路径只改注释）。
- **设备路由**：新增 [native-device-routing-evaluation-20261230.md](native-device-routing-evaluation-20261230.md)，列出 H1 麦克风断开不恢复、H2 默认输出不跟随/可能静默、H3 默认麦克风切换继续采旧麦、H4 WinMM 索引热插拔、H5 系统声音重试文案纠正、H6 C# 设备列表重复项风险；推荐 rc.9 先做 WinMM-only 首选设备轮询/看门狗/有界退避，WASAPI 后置。**rc.8 未修复这些设备问题**，使用说明已标注临时处理方式。
- **系统声音重试口径**：进程回环按进程树采集、不绑定物理/默认端点；重试重新启动 helper 而不是“重新检测默认输出设备”。已修正源码注释、使用说明与 rc.7 文档（H5）。
- **未验证（截至 rc.8）**：真实网络丢包下 FEC 收益、真实 DTX 听感/省流、完整系统声音冒烟（rc.8）、设备恢复（rc.9 已实现，见 §14）、真实房间 AEC/设备切换、30 分钟长稳。

---

## 14. 2026-12-30 08:34 更新：rc.9（设备路由自动恢复）

- **版本/产物**：`0.2.0-rc.9`；`python -X utf8 native/build_native.py --tests` 成功（**16.1s**，离线 Go 测试通过，18 文件）；ZIP `qa/dist/SoundIsle-Windows-x64-portable-0.2.0-rc.9.zip`，**87,653,270 B**，sha256 `bd9a6a5ace5bad02ad8a415697c711b86111592fb1115888243d798967f03384`；源码树 `a4f9f38bdd97003cef33c900ad8724cc7a4c30834adbd707af94f4cf8143b8e8`。
- **关键产物**：`SoundCore.exe` 14,243,328 B `1bcaa579bfaddd5d459b663fac8cdafb0aa674accc9d9f324f0eea07cf081c19`；`SoundIsle.exe` 62,976 B `5f92346f…`；`LoopbackCapture.exe` 48,128 B `dbd6809b…`；18 文件白名单与许可集（`SPEEXDSP-LICENSE.txt`、`THIRD_PARTY.txt`）与 rc.7/rc.8 相同。
- **包审计**：`verify_package.py` 目录+ZIP `ok:true`（18 文件，`VERSION == 0.2.0-rc.9`）；`SoundCore --codec-test` 退出 0（x264/VP8 成功；NVENC/QSV 本机无硬件/会话，符合预期）；`LoopbackCapture --check-support` `supported build=26300 min=20348`。
- **测试**：离线 `go test -tags soundnative -count=1 ./...` 通过（约 3.9s，175 个顶层测试）；`go vet` 通过；`audio_devices_windows_test.go` 36 个顶层测试（含子测试）；设备/录制/控制专项 `-count=5` 通过（约 5.8s）；新增只读 WinMM 集成 `TestWinMMPreferredReadOnly` 本机 PASS（未跳过，未打开/切换真实设备）。测试日志见 `qa/evidence/audio-native-rc9-20261230/`。
- **本轮实现**：WinMM 首选/endpoint 查询（`DRVM_MAPPER_PREFERRED_GET` + `DRV_QUERYFUNCTIONINSTANCEIDSIZE/ID`；`size_t` 按 `uintptr` 接收，修复 amd64 4 字节接收越界风险）；输出默认跟随、显式映射失效回退、写失败/队列 1.5s 看门狗、250/500/1000/2000ms 退避（仅首帧成功后清零）、5s 空闲与陈旧失败清理、AEC 参考 `Reset`；输入默认跟随、显式回退、无 `WHDR_DONE` 1.2s / AddBuffer 失败重开、退避（仅首块成功后清零）、重开重建 micChain/AEC/encoder 并保留设置/PTT；controls 增 `micReady/micWaiting/outputWaiting`；C# 区分“正在开启…”/“暂不可用，等待设备…”/恢复与回退文案，通话中可切换麦克风/扬声器。
- **审查修复**：独立只读审查发现并已修复：amd64 长度字段栈越界写；打开成功却首写/首 AddBuffer 失败时退避被错误清零；`runNative` 35ms 健康边沿缓存可能被直接 `state()` 绕过而漏发；回退提示顺序/被覆盖/陈旧与空闲回退改选后 waiting 残留。相应回归测试均通过。
- **冒烟**：本地 127.0.0.1 SFU `--mic-only` **4/4**（模拟麦克风 30 帧；不启动 LoopbackCapture）；完整系统声音冒烟因本机 Chrome 通话活跃按隐私约束跳过（rc.9 未改系统声音路径，rc.7 完整 7/7）。
- **未验证/边界**：真实默认输出/麦克风切换、USB/蓝牙拔插、真实 `WHDR_DONE/WHDR_INQUEUE` 异常、真实房间 AEC 切换瞬态与 30 分钟长稳未真机验收；WASAPI、`IMMNotificationClient`、端到端立体声、设备列表刷新/稳定 endpoint 选择（H6）未做；显式回退不自动切回、同值重选不重试、约 0.5–1s 轮询延迟、提示区仅最新一条且停止麦克风后可能停留；详细 D1–D8 验收清单见 [rc.9 设备恢复记录](native-audio-rc9-device-recovery-20261230.md) §5–§6。

---

## 15. 2026-12-30 08:38 更新：rc.10（可选 AGC，默认关闭）

- **版本/产物**：`0.2.0-rc.10`；`python -X utf8 native/build_native.py --tests` 成功（**15.9s**，离线 Go 测试通过，18 文件）；ZIP `qa/dist/SoundIsle-Windows-x64-portable-0.2.0-rc.10.zip`，**87,654,801 B**，sha256 `039d724ef833990237319f672869404d04da37e64fbde485d41b3c018d06e51e`；源码树 `a16491a68199988e29e820a8e46ecc334481fc7742248135aee96fcdfb849127`。
- **关键产物**：`SoundCore.exe` 14,246,400 B `69e5883e7fbe764ab609eb6d7cb78ab5827790fda7c74cf2c07a77c0db9f8f75`；`SoundIsle.exe` 63,488 B `ed375bf6…`；`LoopbackCapture.exe` 48,128 B `503c2df9…`；18 文件白名单与许可集不变。
- **包审计**：`verify_package.py` 目录+ZIP `ok:true`（18 文件，`VERSION == 0.2.0-rc.10`）；`SoundCore --codec-test` 退出 0；`LoopbackCapture --check-support` `supported build=26300 min=20348`。
- **测试**：离线 `go test -tags soundnative -count=1 ./...` 通过（约 3.9s，**177 个顶层测试**）；`go vet` 通过；AGC 专项 `-count=5` 通过（约 2.1s）。AGC 合成测试：关闭时增益 0.000 dB、稳态漂移 0.24 dB；开启后 3 s 合成安静语音增益 8.59 dB、相对关闭 +8.54 dB；默认关路径与 rc.9 一致。`TestRecordAppliesInitialAndLiveAGCToggle` 验证启动应用、实时切换不重建 encoder/AEC；重开测试验证 AGC 保持；`TestNativeSettingsAGC` 验证 settings 路径。
- **实现**：`newEchoProcessorWithAGC(bool)` + 既有 `SetAGC`；record 创建时读取 `n.agc`、实时变化调用 SetAGC（预处理器重建、canceller 保留）、设备重开重建时沿用当前设置；`op.AGC`/`nativeCall.agc`；C# 设置面板新增“自动增益 AGC（实验，默认关）”，`Apply()` 发送 `agc`，提示中说明可能抬高底噪；仅影响麦克风发送链，耳返/系统声音/`--simulate` 不使用 AGC。
- **冒烟**：本地 SFU `--mic-only` **4/4**（模拟麦克风 30 帧，当前源码本地 server）；完整系统声音冒烟因本机 Chrome 通话活跃跳过（rc.10 未改系统声音路径）。
- **未验证/边界**：AGC 真实麦克风/房间底噪、泵动、呼吸/键盘声放大与实时切换瞬态未验收；默认关闭，勾选不跨应用重启保存；真实设备恢复 D1–D8、真实房间 AEC、WASAPI、立体声、设备列表刷新与 30 分钟长稳仍未验收。详见 [rc.10 AGC 记录](native-audio-rc10-agc-20261230.md) §5 与 rc.9 文档 §5–§6。

---

## 16. 2026-12-30 08:42 更新：rc.11（设备列表热刷新与 H6 修复）

- **版本/产物**：`0.2.0-rc.11`；`python -X utf8 native/build_native.py --tests` 成功（**16.3s**，离线 Go 测试通过，18 文件）；ZIP `qa/dist/SoundIsle-Windows-x64-portable-0.2.0-rc.11.zip`，**87,656,830 B**，sha256 `10528b347e0e0f91f119eb23f277eefdc4015c5b39af01c0b20cca6fef394b32`；源码树 `31b17ed21621eb4b7fd63edfa88d372670c041d76a0504c09021396ce2f804a4`。
- **关键产物**：`SoundCore.exe` 14,249,984 B `7c19c97929afbbf0f81231933c7cfeb32716749603925f2d28072991f6281ec0`；`SoundIsle.exe` 64,000 B `cc825583…`；`LoopbackCapture.exe` 48,128 B `5fefbac3…`；18 文件白名单与许可集不变。
- **包审计**：`verify_package.py` 目录+ZIP `ok:true`（18 文件，`VERSION == 0.2.0-rc.11`）；`SoundCore --codec-test` 退出 0；`LoopbackCapture --check-support` `supported build=26300 min=20348`。
- **测试**：离线 `go test -tags soundnative -count=1 ./...` 通过（约 3.9s，**179 个顶层测试**）；`go vet` 通过；列表/设备/录制专项 `-count=5` 通过（约 5.9s）；新增 `TestDeviceSnapshotEventAndEquality`、`TestWinMMDeviceListReadOnly`（本机只读，未打开/切换设备）；C# `csc` 独立编译通过。
- **实现**：`deviceSnapshot`（名称 + 稳定键）；`deviceKeys` 默认空键、具体设备 `ep:<endpoint>` 或 `idx:<WinMM index>`；主循环启动快照 + 约每 2 秒只读重枚举，名称/键变化才发 `devices`（新增可选 `inputKeys/outputKeys`）；C# 保存上一次键数组，`Items.Clear()` 后重建，按旧键在新列表定位选择；设备消失时选 0 并 Apply；旧 core 无键保留旧序号。修复 H6 重复追加/强制归零。
- **冒烟**：当前源码本地 server + 新包 `--mic-only` **4/4**（30 帧）；完整系统声音冒烟因本机 Chrome 通话活跃跳过（rc.11 未改系统声音路径）。
- **未验证/边界**：真实 USB/蓝牙热插拔时的界面刷新、序号移动选择保持、设置面板打开时刷新、2s 列表刷新与 500ms 路由轮询竞态均未真机验收；C# 选择逻辑只经编译/静态检查；旧 UI + 新 core 混装仍会重复追加（需同包）；endpoint 不可解析用 `idx:` 回退键；其余残余同 rc.9–rc.10。详见 [rc.11 设备列表刷新记录](native-audio-rc11-device-list-refresh-20261230.md) §5。

---

## 17. 2026-12-30 08:46 更新：rc.12（显式“重试设备”动作）

- **版本/产物**：`0.2.0-rc.12`；`python -X utf8 native/build_native.py --tests` 成功（**16.5s**，离线 Go 测试通过，18 文件）；ZIP `qa/dist/SoundIsle-Windows-x64-portable-0.2.0-rc.12.zip`，**87,657,496 B**，sha256 `095ae7105d2de7d741b67e78e0bdbaae7a2a66ae4e60a8d25ae6bd4e1abfb259`；源码树 `c014c2ce287a1fecbd5c4145a5b14440572fbe927913bf9cd4969f3c4d393c8f`。
- **关键产物**：`SoundCore.exe` 14,252,544 B `cc041f4dd16c889e01b7ff99673dfe145411f07accbdc5111214cf3f9cfc30df`；`SoundIsle.exe` 64,000 B `96f6064e…`；`LoopbackCapture.exe` 48,128 B `94bf4477…`；18 文件白名单与许可集不变。
- **包审计**：`verify_package.py` 目录+ZIP `ok:true`（18 文件，`VERSION == 0.2.0-rc.12`）；`SoundCore --codec-test` 退出 0；`LoopbackCapture --check-support` `supported build=26300 min=20348`。
- **测试**：离线 `go test -tags soundnative -count=1 ./...` 通过（约 3.9s，**182 个顶层测试**）；`go vet` 通过；重试/设备/录制专项 `-count=5` 通过（约 4.6s）；新增 `TestOutputRetryRouteAction`（显式回退后重试、退避中重试）、`TestInputRetryRouteAction`、`TestNativeRetryRouteCommand`；C# `csc` 独立编译通过。
- **实现**：C# 设置标题行新增“重试设备”，点击 `Apply()` 后发 `retryRoute`；Go 主循环令 `inputRetry/outputRetry` 代际各 +1；输出/输入引擎仅在代际变化时 `forceRetry`（清 failures/retryAt/failing/fallback/fallbackFor/selEndpoint，释放当前句柄、清 waiting、立即 poll/open 当前选择）；成功后首帧/首块提示“已切换到所选…/系统默认…”，仍不可用则走既有回退/失败/退避；正常 500ms 轮询仍不自动切回。输入新会话用当前代际初始化 `lastRetry`，避免关麦期间点击影响下次正常开麦。
- **冒烟**：当前源码本地 server + 新包 `--mic-only` **4/4**（30 帧）；完整系统声音冒烟因本机 Chrome 通话活跃跳过（rc.12 未改系统声音路径）。
- **未验证/边界**：C# 按钮未实际启动窗口点击；真实设备回退后重试、退避中重试、仍不可用提示、耳返重试与按钮界面观感未真机验收；空闲时重试只清状态，输入未运行时按钮不产生额外动作（下次开麦正常打开）；旧 core 忽略 `retryRoute`（需同包）；真实设备列表/AGC/默认切换/AEC/WASAPI/立体声/30 分钟长稳仍未验收。详见 [rc.12 重试设备记录](native-audio-rc12-device-retry-20261230.md) §5。

---

## 18. 2026-12-30 08:59 更新：rc.13（设备意图保留与重试身份校验）

- **版本/产物**：`0.2.0-rc.13`；`python -X utf8 native/build_native.py --tests` 成功（**16.2s**，离线 Go 测试通过，18 文件）；ZIP `qa/dist/SoundIsle-Windows-x64-portable-0.2.0-rc.13.zip`，**87,658,322 B**，sha256 `b2831e7529e6bd2277f96f8126171c246947e1ee00f0086a80374990a82eea88`；源码树 `b2bae7a7813422e6a51c461323428836ec80a9f91c2c88e60495f26d06d7ca6a`。
- **关键产物**：`SoundCore.exe` 14,253,056 B `f54cb5ad09d4be43acf69f3553f04108b7bdadb88c304272322a32cd8e0f083d`；`SoundIsle.exe` 64,512 B `c205a380…`；`LoopbackCapture.exe` 48,128 B `dade40e1…`；18 文件白名单与许可集不变。
- **包审计**：`verify_package.py` 目录+ZIP `ok:true`（18 文件，`VERSION == 0.2.0-rc.13`）；`SoundCore --codec-test` 退出 0；`LoopbackCapture --check-support` `supported build=26300 min=20348`。
- **测试**：离线 `go test -tags soundnative -count=1 ./...` 通过（约 3.9s，**188 个顶层测试**）；`go vet` 通过；重试/设备/录制专项 `-count=5` 通过（约 4.6s）；C# `csc` 独立编译通过。新增：序号复用拒绝（输出/输入）、列表重置后重试恢复原设备、fallback 默认就地采纳不重开、空闲重试不延迟提示等测试。
- **修正**：C# pending 显式 endpoint 意图（仅 `ep:` 键）跨列表重置保留，设备重现后“重试设备”先选回再重试；核心 fallback/forceRetry 保留 `selEndpoint`，重试要求当前序号 endpoint 仍匹配，否则回退默认；`idx:` 键不跨刷新匹配；`selectionChanged(-1)` 在 fallback 默认已运行时就地采纳；输出 `forceRetry(ready)` 空闲时不设置 announceSelection；`retryRoute` 立即提示“已请求重试所选设备”。QA `audio_sfu_smoke.py` 完整模式补隐私 WARNING/文档（会采到其他应用音频；`--mic-only` 合法用于通话活跃时）。
- **冒烟**：当前源码本地 server + 新包 `--mic-only` **4/4**（30 帧）；完整系统声音冒烟因会采到活跃 Chrome 通话音频未运行。
- **未验证/边界**：C# pending/按钮仅编译/静态检查；真实“拔出>2s→列表回默认→插回→重试恢复”、序号复用、退避中重试、耳返重试与按钮界面未真机验收；显式映射有效但 open/write/readd 失败时重试不会自动回退默认（可能退避静音）；`idx:` 键不跨列表恢复；旧 UI+新 core 仍需同包；真实列表/AGC/AEC/WASAPI/立体声/30 分钟长稳仍未验收。详见 [rc.13 记录](native-audio-rc13-device-intent-safety-20261230.md) §5。

---

## 19. 2026-12-30 09:03 更新：rc.14（验证加强）

- **版本/产物**：`0.2.0-rc.14`；`python -X utf8 native/build_native.py --tests` 成功（**15.9s**，离线 Go 测试通过，18 文件）；ZIP `qa/dist/SoundIsle-Windows-x64-portable-0.2.0-rc.14.zip`，**87,658,430 B**，sha256 `19e55c84c395c7edf49d6d94c12db17ba963e7eebc95fe3c413d854223c6acb9`；源码树 `e824c5d0cbaf6c90f79d1e2aa5d73deaf8b3a0d7913ef7622ac05a002adce08d`。
- **关键产物**：`SoundCore.exe` 14,253,056 B `f54cb5ad…`（与 rc.13 相同）；`SoundIsle.exe` 64,512 B `fdc1a1d294bf978c7646382f9972be28e13459187b2b7c7527ef1b437f522150`；`LoopbackCapture.exe` 48,128 B `e5c8d070…`；18 文件白名单与许可集不变。
- **包审计**：`verify_package.py` 目录+ZIP `ok:true`（18 文件，`VERSION == 0.2.0-rc.14`）；`SoundCore --codec-test` 退出 0；`LoopbackCapture --check-support` `supported build=26300 min=20348`。
- **测试**：Go 离线测试通过（约 4.2s，**190 个顶层测试**）；`go vet` 通过；新增/重点测试 `-count=5` 通过（约 1.9s）；C# 设备路由单测 `qa/test_device_routing.py` → **39/39 通过**；C# 独立编译（`DeviceRouting.cs+SoundIsle.cs`）退出 0。AGC 全发送链：语音开 vs 关 +8.54 dB，纯噪声 +10.79 dB（均无削波）；AGC 处理器测量保持 8.59 dB/8.54 dB。JSON 协议解码 `agc`/`retryRoute` 通过。
- **实现**：新增 `native/DeviceRouting.cs`（纯函数：稳定键、选择解析、意图记忆、重试目标）；`SoundIsle.cs` 改调用它；`build_native.py` 源码列表/csc 输入加入该文件；新增 `qa/DeviceRoutingTests.cs` 与 `qa/test_device_routing.py`；新增 Go `TestNativeControlJSONDecoding`、`TestAGCFullTransmitChainSpeechAndNoise`。**无音频/设备行为变更**。
- **冒烟**：当前源码本地 server + 新包 `--mic-only` **4/4**（30 帧）；完整系统声音冒烟因隐私未运行。
- **未验证/边界**：C# 单测仅纯逻辑，不覆盖 WinForms 事件/控件/实际点击；真实设备/AGC 听感/WASAPI/立体声/30 分钟长稳仍未验收；其他残余同 rc.13 文档 §5。详见 [rc.14 记录](native-audio-rc14-verification-hardening-20261230.md) §6。

---

## 20. 2027-01-01 更新：rc.15（独立共享声音音量/静音；候选，未最终打包）

- **版本/产物**：`0.2.0-rc.15`（`qa/VERSION`）；`python -X utf8 native/build_native.py --tests --out qa/sandbox/phase4-rc15-tests/SoundIsle-Windows-x64 --no-zip` 成功（**8.5s**，Go 测试 PASS，18 文件）；源码树 `b640e24bbde77e1f479b7e0016b2ad301cd34dec0a0d1f5b2c73ec7746af15f5`。**未生成最终 ZIP、未打标签、未写 `qa/dist/`**；临时构建 `SoundCore.exe` 14,258,688 B `4448bf7d…`、`SoundIsle.exe` 68,608 B `204c4f4c…`（.NET 4.x csc 非确定性，以源码树哈希为准）、`LoopbackCapture.exe` 48,128 B `398055d8…`。
- **关键改动**：Go 每成员独立 `soundVolume`/`soundMuted`/`micMuted` + 保留 `peerVolume`（语音）；`op.Kind/Muted`；`volume`/`mute` 处理与确认事件；`audioSource.kind` 按音轨类型取增益；`audioIn` 传 kind；`bye`/`left` 清理。C# 新增 `native/VolumeRouting.cs` 与 120 项纯逻辑测试；`SoundIsle.cs` 新增共享声音按钮/对话框/成员徽标/确认事件处理，语音对话框行为不变但显式发 `kind:"mic"`；`build_native.py` 源码身份与 csc 输入加入 `VolumeRouting.cs`。协议为 `{"t":"volume","id","kind":"mic"|"sound","volume"}` 与 `{"t":"mute","id","kind","muted"}`；旧无 kind 音量仍按 mic；确认事件保留 `value` 并增加 `kind/volume/muted`；新 UI + 旧 core 不兼容共享声音控制（需同包）。
- **测试**：Go 全量 `-tags soundnative -count=1 ./...` PASS（最终 `ok soundisle 4.216s`，**201 个顶层测试** = 190 + 新增 11）；`go vet` PASS；新增 11 项 `-count=5` PASS（0.176s）；C# `qa/test_volume_routing.py` → `{"checks":120,"failures":0}`；`qa/test_device_routing.py` → `{"checks":39,"failures":0}`。全量 Go 测试两次因 Phase 3 web 测试在另一 worktree 启动的 `SoundIsle-v18-e2e-server` 占用 UDP 17838 失败（环境冲突）；每次均先以 `-skip` 跑通其余测试（4.355s/4.275s），服务器释放后无限制全量重跑通过（4.216s），并完成带 `--tests` 的构建。
- **包审计/自检**：`verify_package.py --dir <临时目录> --expect-version 0.2.0-rc.15` → `ok:true`（18 文件，白名单/许可不变）；`SoundCore.exe --codec-test` 退出 0；`LoopbackCapture.exe --check-support` → `supported build=26300 min=20348`。
- **未验证/边界**：真实 WinForms 按钮/对话框/徽标点击与渲染、真实双人听感（共享声音静音保留画面、取消恢复、与语音/闭耳独立）、真实系统声音链路、本地 SFU 冒烟、fake-engine soak、30 分钟长稳均未做；`--simulate` 不经过混音器（混音由真实 `audioMix` PCM 帧单测覆盖）；状态仅本次会话记忆；`kind:"mic"` 静音无 C# UI；`-race` 因本机无 C 编译器未运行。详见 [rc.15 记录](native-audio-rc15-shared-sound-volume-20270101.md)、[路线图/发布说明](native-roadmap-release-notes-20270101.md) 与 `qa/evidence/audio-native-rc15-20270101/`。
