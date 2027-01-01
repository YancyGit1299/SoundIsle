# native-app/qa — 构建、打包与采集验证工具

本目录是 Windows 原生端（`SoundCore.exe` + `SoundIsle.exe` + `LoopbackCapture.exe`）的 QA/打包工具与证据区。
**不修改应用源码、`audio-spike`、`native/runtime` 或线上后端。** 大型产物均在 `qa/.gitignore` 中忽略。

完整说明见 [`../docs/build-and-package.md`](../docs/build-and-package.md)。这里只是速查。

## 目录

| 路径 | 用途 |
| --- | --- |
| `../native/build_native.py` | 一条命令离线构建 + 审计 + 打便携 ZIP（Go / C# UI / Go 系统声音已集成的 `LoopbackCapture.exe` / 运行时 / 许可） |
| `VERSION` | 候选包版本（当前 `0.2.0-rc.15`，QA 候选，不代表线上发布版本；rc.15 最终便携 ZIP 由 lead 在干净 HEAD 上构建并审计，不自动打标签/发布/部署） |
| `licenses/THIRD_PARTY.txt` | 手工汇总许可证快照（`native/` 原目录没有该文件）：既有 Go 运行时/模块快照（34,325 B，`06d40801…`，原样保留）+ 2026-12-30 追加的 go-speexdsp v0.2.0 BSD-3 LICENSE/NOTICE/THIRD_PARTY.md/SpeexDSP COPYING（共 43,980 B，`1535acc6…`）；来源/哈希见 `licenses/README.md` |
| `package/使用说明.txt` | 打包进便携包的用户说明（含系统声音、720p90、采集/编码/发送统计、回退提示） |
| `package/安装与卸载.txt` | 打包进便携包的安装/卸载/升级/回退说明 |
| `installer/Install-SoundIsle.ps1` | 可选按用户安装（HKCU，无管理员；校验 SHA256SUMS；默认 `%LOCALAPPDATA%\Programs\SoundIsle`） |
| `installer/Uninstall-SoundIsle.ps1` | 卸载（保留用户数据与 `*.team` 备份；`-RemoveUserData` 才清数据；无标记目录默认拒绝） |
| `capture/SyntheticWindow.cs` | QA 合成窗口（60/90fps、固定标题、无激活、自动退出、异常不弹窗） |
| `capture/build_synthetic.py` | 用 .NET Framework 4.x csc 编译合成窗口到 `capture/bin/SyntheticWindow.exe` |
| `capture/bench_gdigrab.py` | ffmpeg `gdigrab` 按标题抓取合成窗口的 60/90fps 基线（编码 fps/CPU/遮挡/焦点） |
| `harness/run_window_capture_live.py` | 启动合成窗口并运行应用自带的 `TestWindowCaptureLive`（生产 gdigrab 路径） |
| `audio_sfu_smoke.py` | 两路 headless `SoundCore --simulate` + 本地 SFU 双链路冒烟：模拟麦克风（mic 轨道）与系统声音（sound 轨道）分别解码 30 帧；`--mic-only` 跳过系统声音捕获（通话活跃时的隐私安全模式）；**完整模式使用进程排除回环（排除 SoundCore），会采到其他应用音频（包括通话），只能在无通话/无隐私音频的窗口运行**；不连接生产 |
| `native_soak.py` | **NATIVE-SOAK-30M** 驱动（phase 4b）：`--fake-only` 只跑 fake-engine 实时 soak（不建 SFU、不触碰端口，用于离线短验证）；完整模式在同一 30 分钟窗口并行运行 2× rc.15 `SoundCore --simulate`（仅 mic，本地 `--club` SFU，UDP 17838/TCP 17839/loopback /stats 18081，端口检查只用只读 `netstat -ano`，不探测/不绑定/不杀未知进程）与 `TestNativeSoakFakeEngine`（真实 `audioMix`/`outputEngine`/`inputEngine`/`record` + fake 实时设备 + 真实 Opus 源，14 项故障注入与频带增益/静音断言），采样进程 RSS/句柄/CPU、SFU `/stats`（脱敏）与事件，结束时清理自己启动的进程/临时目录并复核端口；输出脱敏 JSON。**仅在 lead 宣布独占本地 SFU 窗口后运行完整模式** |
| `../app/audio_soak_test.go`、`audio_soak_fakes_test.go`、`audio_soak_faults_test.go` | 仅测试（`windows && soundnative` 测试文件，不进 `SoundCore.exe`）：fake-engine soak harness 与遥测/故障注入；`TestNativeSoakFakeEngine` 由 `SOUNDISLE_SOAK_SECONDS` 门控（未设置时 skip）；`SOUNDISLE_SOAK_OUT` 写遥测 JSON；含 3 个快速确定性测试（频带测量、遥测分类、真实 `outputEngine` telemetry 钩子）。生产侧仅新增 nil 默认的只读遥测/测试钩子（`audio_devices_windows.go`、`audio_native_windows.go`），成品二进制无 fake/测试模式 |
| `DeviceRoutingTests.cs`、`test_device_routing.py` | rc.14 纯 C# 设备选择/意图/重试目标测试（39 项检查，无窗口/无音频设备/不联网）；`python -X utf8 qa/test_device_routing.py` 编译运行并输出 checks/failures JSON |
| `VolumeRoutingTests.cs`、`test_volume_routing.py` | rc.15 纯 C# 共享声音音量/静音、成员徽标与 JSON 控制消息测试（**120 项检查**，无窗口/无音频设备/不联网；用与 `SoundIsle.Post` 相同的 `JavaScriptSerializer` 校验 `kind:"mic"/"sound"` volume/mute JSON）；`python -X utf8 qa/test_volume_routing.py` 编译运行并输出 checks/failures JSON |
| `verify_package.py` | 独立包审计（目录 + ZIP；当前 18 文件白名单，含 `SPEEXDSP-LICENSE.txt`；SHA256SUMS、BUILD-INFO、helper、敏感文件、ZIP 路径安全） |
| `dist/` | 当前保留的 `0.2.0-rc.14` 便携目录、ZIP（87,658,430 B，`19e55c84…`）、build report、verify report；`previous-0.2.0-rc.1/`…`previous-0.2.0-rc.13/` 历史快照（已 gitignore）。rc.15 源码仅在 `qa/sandbox/phase4-rc15-tests/` 临时构建验证（18 文件、`ok:true`），未写入 `dist/` |
| `evidence/final-rc.7-licenses/` | rc.7 许可/包核对：verify 日志与报告、codec 自检、THIRD_PARTY/SPEEXDSP-LICENSE 哈希与嵌入逐字校验（go-speexdsp 许可文本、vendor、rc.7 哈希） |
| `evidence/audio-native-rc7-20261230/` | rc.7 原生音频（AEC/抖动/麦克风/系统声音）验证记录（历史） |
| `evidence/audio-native-rc8-20261230/` | rc.8 FEC/DTX 验证记录：离线测试/vet、FEC 真实 libopus 对比、DTX 时序、mic-only 本地 SFU 冒烟、build/verify；完整系统声音冒烟因活跃通话跳过 |
| `evidence/audio-native-rc9-20261230/` | rc.9 设备恢复验证记录（历史）：离线测试/vet、设备/录制/控制专项（含 `-count=5`）、只读 WinMM 查询、mic-only 本地 SFU 冒烟、build/verify |
| `evidence/audio-native-rc10-20261230/` | rc.10 AGC 验证记录（历史）：离线测试/vet、AGC 合成对比与实时切换/重开保持专项（含 `-count=5`）、mic-only 本地 SFU 冒烟、build/verify |
| `evidence/audio-native-rc11-20261230/` | rc.11 设备列表刷新验证记录（历史）：离线测试/vet、快照/只读设备列表测试（含 `-count=5`）、mic-only 本地 SFU 冒烟、build/verify |
| `evidence/audio-native-rc12-20261230/` | rc.12 重试设备验证记录（历史）：离线测试/vet、输出/输入重试与退避专项（含 `-count=5`）、mic-only 本地 SFU 冒烟、build/verify |
| `evidence/audio-native-rc13-20261230/` | rc.13 设备意图/重试安全验证记录（历史）：离线测试/vet、重试/序号复用拒绝/列表重置恢复专项（含 `-count=5`）、mic-only 本地 SFU 冒烟、build/verify |
| `evidence/audio-native-rc14-20261230/` | rc.14 验证加强记录：Go 离线测试/vet、AGC 全发送链/JSON 协议专项（含 `-count=5`）、C# 设备路由 39 项单测 JSON/日志、mic-only 本地 SFU 冒烟、build/verify；C# 单测仅纯逻辑，完整系统声音冒烟因隐私跳过 |
| `evidence/audio-native-rc15-20270101/` | rc.15 独立共享声音音量/静音记录：Go 全量 **201** 测试/vet、新增 11 项 `-count=5`、C# `VolumeRouting` **120** 项 + `DeviceRouting` 39 项 JSON/日志、`protocol-examples.json`、`build-summary-rc15.json`、build/verify 与 codec/loopback 自检；`--tests --no-zip` 临时构建；**未做**真实音频/可见窗口/SFU 冒烟/30 分钟长稳 |
| `evidence/audio-native-soak-20270101/` | phase 4b fake-engine/`NATIVE-SOAK-30M` 证据（clean HEAD `13063fb`）：fake-engine 短验证（120s/60s）与 900s 完整模式；**clean 30 分钟长稳 PASS**（`native-soak-30m-summary.json` + `fake-engine-telemetry.json` + `native-soak-30m-driver.log`：1800s、46/46、SFU RTP in/out 各 +180,000 包、queueDrops/dropped/lost=0、fake 14/14、HardClip=0、181/181 存活、清理端口 free）；clean gate（`go-test-full.log` 完整无限制 **205** 测试、`csharp-*` **120/39**、`native-sfu-smoke-mic-only.*` **3 功能 PASS + 1 显式 skip**、`clean-post-gate-summary.json`、`post-run-process-check.txt`）；clean 包出处/哈希 `clean-package-provenance.json`；摘要见 `summary.md`；raw 运行日志在 `qa/sandbox/phase4-soak/runs/`（gitignore，不提交） |
| `evidence/final-rc.3/` | rc.3 历史构建/审计/codec/helper `--check-support`/沙箱安装卸载/可复现性日志 |
| `evidence/audio-fix-20261230/` | rc.4/rc.6 语音接收修复的本地 SFU 冒烟 JSON、构建/审计日志（修复说明见 `../docs/native-audio-video-fixes-20261230.md`） |
| `evidence/video-latency-20261230/` | 原生观看端大关键帧/延迟诊断记录；原始截图和运行日志仅保留在本机、未提交 Git（含本机画面/路径信息） |
| `evidence/pre-audio-rc.1/` | 系统声音集成前的历史证据（含 `-DryRun`/无标记拒绝/`-RemoveUserData` 完整分支、可选 helper 试验） |
| `evidence/*.log` | 离线归档回退/缺失报错、gdigrab 与真实窗口测试 dry-run |
| `capture/results/` | 2026-12-30 05:33–05:36 放行短测产物：`gdigrab-20261230-053309/`（60/90fps 基准；60fps 可见/遮挡有效，90fps 受限见文档）、`window-live-20261230-053542/`（x264 PASS）、`...-053551/`（AMF PASS）；mp4/png 在 results，摘要副本在 `evidence/live-window-tests-20261230/` |
| `evidence/live-window-tests-20261230/` | 放行短测证据：bench summary/JSON/PNG、x264 与 AMF 的 go-test 日志与窗口 stats（无 mp4；mp4 在 results） |
| `evidence/audio-sfu-smoke/` | 本机本地 SFU 系统声音冒烟 `result.json` 与 `run.log`（5 项检查通过，观众解码到 30 帧 sound 音频） |
| `evidence/system-audio/` | 系统声音进程回环矩阵的精简证据 `summary.json`/`probe.json`（原型完整 WAV/帧日志在 `audio-spike/out/`，未提交） |

## 常用命令（在 `native-app/` 下运行）

```powershell
# 1. 最终候选构建（含 LoopbackCapture.exe，来自 audio-spike/src）+ Go 测试 + 便携 ZIP
python -X utf8 native/build_native.py --tests

# 1b. 纯 C# 逻辑单测（无窗口/无音频设备/不联网；rc.14 设备路由 + rc.15 共享声音音量）
python -X utf8 qa/test_device_routing.py
python -X utf8 qa/test_volume_routing.py

# 2. 独立审计目录 + ZIP
python -X utf8 qa/verify_package.py --json-out qa/dist/verify-report.json

# 3. 包内自检（均无可见窗口）
.\qa\dist\SoundIsle-Windows-x64\SoundCore.exe --codec-test
.\qa\dist\SoundIsle-Windows-x64\LoopbackCapture.exe --check-support   # 期望退出码 0
.\qa\dist\SoundIsle-Windows-x64\LoopbackCapture.exe --probe

# 3b. 本地 SFU 系统声音冒烟（不连接生产；先构建无 soundnative 标签的本地服务器）
#    cd app; go build -trimpath -o %TEMP%/SoundIsle-local-server.exe .
python -X utf8 qa/audio_sfu_smoke.py --server %TEMP%/SoundIsle-local-server.exe --out qa/evidence/audio-sfu-smoke/result.json
#    注意：在子进程不能写 %TEMP% 的本会话，smoke 的服务器状态目录需放到工作区：
#    $env:TEMP=$env:TMP='qa\sandbox\phase4-soak\tmp-smoke'; python -X utf8 qa/audio_sfu_smoke.py --mic-only --server ... --package-dir ...

# 3c. NATIVE-SOAK-30M fake-engine/驱动（phase 4b；完整模式必须先获 lead 独占 SFU 端口窗口）
#     离线 fake-engine 短验证（不建 SFU、不触碰端口）：
python -X utf8 qa/native_soak.py --fake-only --seconds 60 --out qa/sandbox/phase4-soak/fake-only-driver-60s.json
#     clean 完整驱动验证（60s；SFU+fake-engine；独占窗口内）：
python -X utf8 qa/native_soak.py --seconds 60 --sample-interval 5 \
    --package-dir qa/sandbox/phase5-rc15-clean/SoundIsle-Windows-x64 \
    --workdir qa/sandbox/phase4-soak/runs/clean-full-validation-60s \
    --out qa/sandbox/phase4-soak/clean-full-validation-60s.json
#     独占窗口内 30 分钟（2 个 --simulate 客户端 + fake-engine 并行；含 /stats、进程资源、清理证据）：
#     运行期先写 gitignore 的 sandbox（保持 native tree clean），结束后再复制到 evidence：
python -X utf8 qa/native_soak.py --seconds 1800 --sample-interval 10 \
    --package-dir qa/sandbox/phase5-rc15-clean/SoundIsle-Windows-x64 \
    --workdir qa/sandbox/phase4-soak/runs/clean-native-soak-30m \
    --out qa/sandbox/phase4-soak/runs/clean-native-soak-30m-evidence/native-soak-30m-summary.json \
    --evidence-dir qa/sandbox/phase4-soak/runs/clean-native-soak-30m-evidence
#     清理/端口 free 后的 clean gate（端口窗口仍属本任务时）：完整无限制 go test、C# 120/39、
#     audio_sfu_smoke.py --mic-only（clean 包 + clean 构建 server；3 功能 PASS + 1 显式 skip，skip 不算 pass）、
#     netstat 复核 17838/17839/18081 free。
#     直接运行 gated Go fake-engine soak（无端口）：
#     cd app; $env:SOUNDISLE_SOAK_SECONDS='120'; $env:SOUNDISLE_SOAK_OUT='..\qa\sandbox\phase4-soak\fake-short-120s.json'
#     go test -tags soundnative -count=1 -run '^TestNativeSoakFakeEngine$' -v -timeout 10m .

# 4. 沙箱安装/卸载（绝不写注册表、不安装到真实用户目录）
$sb = "qa\sandbox"; $inst = "$sb\LocalAppData\Programs\SoundIsle"; $menu = "$sb\Programs"; $data = "$sb\LocalAppData\SoundIsle"
powershell -NoProfile -ExecutionPolicy Bypass -File .\qa\dist\SoundIsle-Windows-x64\Install-SoundIsle.ps1 -InstallDir $inst -StartMenuDir $menu -UserDataDir $data -NoUninstallEntry -DryRun
# 去掉 -DryRun 即真实复制到 qa/sandbox；卸载用安装目录内 Uninstall-SoundIsle.ps1 并传同样的覆盖路径与 -NoUninstallEntry

# 5. 合成窗口：编译 + 无窗口自检
python -X utf8 qa/capture/build_synthetic.py
.\qa\capture\bin\SyntheticWindow.exe --selftest-write qa\capture\results\selftest.json

# 6. 基准（会显示 640x360 无激活小窗；2026-12-30 05:33 已获放行跑过一轮；再次运行前仍需 lead 确认用户空闲）
python -X utf8 qa/capture/bench_gdigrab.py --dry-run
python -X utf8 qa/capture/bench_gdigrab.py --fps 60 90 --seconds 5 --warmup 1.0 --scenarios visible occluded

# 7. 生产窗口采集路径（需合成窗口已可见；同样需 lead 放行；05:35 x264/AMF 均已 PASS）
python -X utf8 qa/harness/run_window_capture_live.py --dry-run
python -X utf8 qa/harness/run_window_capture_live.py --fps 60 --encoder x264
```

## 重要操作约束

- **可见窗口测试只在 lead 确认用户空闲后进行**；任何 `SyntheticWindow.exe` 启动都属于可见窗口测试。05:33–05:36 已按 lead“用户已确认现在放行”完成一轮有界短测；之后未再启动。再次运行前仍需确认。
- 合成窗口的 `--ready/--stats` 以及基准产物**只写工作区**（`qa/capture/results/...`）。不要写到 `%TEMP%` 子目录：
  本会话对子进程有写入范围限制，位于工作区的 exe 写 `%TEMP%` 会被拒绝（2026-12-30 事故根因；
  已在工具里用 SafeIO 回退与全局异常处理修复，不会再弹 .NET 对话框）。
- 不抓取用户 Chrome、音岛窗口或整屏；只按固定标题 `SoundIsle QA Synthetic 60fps` / `90fps` 抓取自己启动的合成窗口。
- 不向 Git 提交 `qa/dist/`、`*.zip`、`capture/results/`、`capture/bin/` 等大产物；是否保留由 lead 决定。
- 不实际安装到系统、不写注册表：安装/卸载仅用 `-NoUninstallEntry` + 沙箱路径验证。
- `LoopbackCapture.exe` 现在是必需包组件（`SoundCore.exe` 在共享且有人观看时用它采集系统声音）；helper 缺失或 `--check-support` 非 0 时系统声音不可用（画面共享继续）。
