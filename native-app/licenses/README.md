# 原生音频第三方组件许可证与审计（rc.7 native-aec）

本目录记录 `native-app/app` 为原生回声处理新增的第三方依赖及其许可证、来源和源码审计结果。
对应实现：`native-app/app/audio_echo.go`、`audio_echo_test.go`、`go.mod`、`go.sum`、`vendor/**`。

## 1. 新增依赖

| 项 | 值 |
| --- | --- |
| 模块 | `github.com/androiddrew/go-speexdsp` |
| 版本 | `v0.2.0`（tag `v0.2.0`，commit `6a6961b63536aee7d84a73e72e8d224b5fc79b16`） |
| 来源 | https://github.com/androiddrew/go-speexdsp |
| 许可证 | BSD-3-Clause（`go-speexdsp/LICENSE`，同时保留其移植的 SpeexDSP 上游版权声明） |
| `go.sum` 模块校验 | `h1:5AZNRKE8Pq4n3mNRQSTpTdfDbQ7zEfHLAthWZEyng/A=` |
| `go.sum` go.mod 校验 | `h1:J3w8SWGgFgnltAzYrjrKV3nu8nY3GZCuHEEr2JH3K24=` |
| 上游项目 | SpeexDSP 1.2.1（https://github.com/xiph/speexdsp，tag `SpeexDSP-1.2.1`，commit `1b28a0f61bc31162979e1f26f3981fc3637095c8`），BSD-3-Clause（Xiph.Org / Jean-Marc Valin 等） |
| 用途 | 纯 Go 的 SpeexDSP 回声消除（MDF 自适应滤波，float 构建）与 preprocess（噪声抑制、残余回声抑制、可选 AGC） |
| 构建约束 | 无 cgo、无 C/C++ 工具链、无外部二进制；`echo` 与 `preprocess` 包只依赖 Go 标准库及模块内 `internal/fft`、`internal/mdf` |
| 引入方式 | `go get github.com/androiddrew/go-speexdsp@v0.2.0` → `go mod tidy` → `go mod vendor`；`GOPROXY=off` 离线可构建/测试 |

### 许可文件（逐字节取自模块 v0.2.0 zip）

| 文件 | SHA-256 | 说明 |
| --- | --- | --- |
| `go-speexdsp/LICENSE` | `a428c92903c111e51f52b39fef37d6c8348a90bd4a88f35609820c5e328b7d9f` | BSD-3-Clause，含 go-speexdsp 与 SpeexDSP 上游版权行 |
| `go-speexdsp/NOTICE` | `23347349e94393b0b78ebb74d51452cf5d94e7b38f140f56838c10e5d37e4ae7` | 版权与移植来源说明 |
| `go-speexdsp/THIRD_PARTY.md` | `7509575308257b4a3a3cbcfdc57766c408000f054ea635d48b1523d88175b67d` | 2,166 B；逐文件上游归属与测试夹具条款 |
| `go-speexdsp/speexdsp-COPYING.txt` | `2654a4264b2bfe298dedc508748d140111840c315cc8eb646a3a68c13fa75b01` | 1,773 B；上游 SpeexDSP 的 COPYING（取自模块 `third_party/licenses/`） |

`vendor/github.com/androiddrew/go-speexdsp/` 中随源码保留了 `LICENSE` 与 `NOTICE`（与上表同哈希）。
分发二进制/便携包时请把本目录（至少 `go-speexdsp/LICENSE`、`NOTICE`、`THIRD_PARTY.md`、`speexdsp-COPYING.txt`）随包附带，以满足 BSD-3 的版权与声明保留条件。

## 2. 依赖源码审计

`go mod vendor` 只收录了运行时真正导入的 4 个包，共 10 个文件、92,331 字节：

| vendor 内文件 | SHA-256 |
| --- | --- |
| `echo/echo.go` | `5bf231ea3a9390bd67855573c89e6f627b12cf6b9e3327aff052957ae17fbbc2` |
| `internal/fft/fft.go` | `9af8814f1cce08f94b4d2af7c846c353468d5e462022f5fc7bfca4a03177c09d` |
| `internal/fft/smallft.go` | `2a29d38c4b53673be51037fb878d0e277651afcbf0bd304d3e839b542733af9c` |
| `internal/mdf/mdf.go` | `d98c45a9793870ffa62e8c3d09cc2485c84dd652cc43a83de4a7bfe6b493c8f6` |
| `internal/mdf/snapshot.go` | `caf92cb5e55486461ddf222b06e2c7a081b3431de9606ed690421a015a4ef909` |
| `preprocess/api.go` | `6d99655c73cebae0873af4a8a4e45aa45ec38d6163c425e032d69e3ec6afcdee` |
| `preprocess/filterbank.go` | `890c2cd57c52aaa0829ef87ffb5e610cd3e5b394a021162a6cc70251f0af91ef` |
| `preprocess/preprocess.go` | `1169bb21b5a12b1a82424645cd9330e8247cb3fc6a59c8330575a53da5b72641` |
| `LICENSE` | `a428c92903c111e51f52b39fef37d6c8348a90bd4a88f35609820c5e328b7d9f` |
| `NOTICE` | `23347349e94393b0b78ebb74d51452cf5d94e7b38f140f56838c10e5d37e4ae7` |

未进入 vendor 的模块内容：`internal/fixture`、`internal/room`、`internal/wav`、`tools/`、`testdata/`（约 11 MB 音频夹具与工具）。它们只被上游自己的测试/录制工具使用，不参与 SoundIsle 构建；`go mod vendor` 不会把依赖模块的 `_test.go` 或测试夹具编入二进制。

审计结论（对上述 8 个运行时 `.go` 文件逐文件 grep + 人工阅读）：

- **直接 import 仅限**：`errors`、`fmt`、`math`、`bytes`、`encoding/binary` 及模块内 `internal/fft`、`internal/mdf`。没有 `net` / `net/http`、`os` / `os/exec`、`syscall`、`unsafe`、`plugin`、`cgo`（`import "C"`）或 `//go:linkname`。
- **无网络访问、无文件读写、无系统调用、无子进程**：运行时包中没有 `os.Open`/`ReadFile`/`WriteFile`、`exec`、`http`、socket；`snapshot.go` 只做内存 `bytes`/`encoding/binary` 编解码（SoundIsle 未调用 Snapshot/Restore）。
- **不启动 goroutine**：所有 `.go` 文件中没有 `go func`/`go ...` 语句，也没有 `time.Now`/定时器。`echoReference` 与 `echoProcessor` 的并发安全由 `audio_echo.go` 自己的 `sync.Mutex` 提供。
- **唯一包级副作用**：`echo/echo.go` 的 `init()` 把 `mdf.FromCanceller` 钩子指向本包，供 `preprocess` 读取同一 canceller 状态；无 I/O、无全局可变音频状态。
- **无 cgo / 无 build tag / 无汇编**：全部纯 Go 源文件；`go version -m` 显示构建产物仅依赖 `github.com/androiddrew/go-speexdsp v0.2.0`。
- `fmt` 的传递依赖会带入 Go 标准库的 `os`、`syscall`、`time` 等包（`go list -deps` 可见），这是 `fmt` 自身的标准库链；上述第三方源码并未调用任何文件/网络/系统 API。`go list -deps` 中列出的 `internal/runtime/...`、`unsafe` 等为 Go 运行时内部实现，不是该库的导入。
- `go mod verify` → `all modules verified`；`go mod vendor` 后 `vendor/modules.txt` 对 `github.com/androiddrew/go-speexdsp v0.2.0` 显式列出 4 个包。
- 许可证兼容性：BSD-3-Clause 为宽松许可，允许闭源/商业分发，只需保留版权、条款与免责声明，且不得用 Xiph/贡献者名义背书；本项目仅在 `README`/`NOTICE` 语境使用名称，无背书宣称。

## 3. SoundIsle 中的配置与语义

实现位于 `native-app/app/audio_echo.go`（build tag `windows && soundnative`，包 `main`），不修改系统音频设备或网络层。

- `echoReference`：`newEchoReference()`、`Push(frame, at)`、`FrameAt(t)`。
  - 固定 **80 ms 输出延迟补偿**：`FrameAt(t)` 返回时间戳 `<= t-80ms` 的最新一帧（960 样本，新分配切片，调用方可持有/修改）；无参考、尚无 80 ms 历史或最后一帧早于补偿后 150 ms（即距 Push 超过 230 ms）时返回 960 个 0。
  - 环形缓冲 16 帧（约 31 KB），有界；Push 复制输入；长度非 960 的 Push 被忽略；零 `at` 回退为 `time.Now()`；乱序时间戳按序插入；并发安全。
  - 80 ms 取实际输出延迟的下界：参考帧若比回声“更新”（真实延迟 < 80 ms）则自适应滤波器无法因果建模；其余延迟与可闻室响尾音之和由 AEC 300 ms 抽头覆盖（短尾音下对应实际输出延迟约 80–380 ms）。`native-core` 在 `waveOut` 提交成功处 Push、在采集 tick 处 FrameAt，符合该假设。
- `echoProcessor`：`newEchoProcessor()`、`Process(mic, played)`、`SetAGC(bool) error`、`Close()`。
  - 固定 48 kHz 单声道、960 样本帧；`Process` 严格校验两帧长度均为 960，错误在进入 DSP 前返回且不修改状态，后续帧可继续；`Close` 幂等、nil 安全，关闭后返回 `errEchoClosed`；不启动 goroutine。
  - 链路：`echo.Canceller`（AEC，自适应回声路径 14,400 样本 = 300 ms）→ `preprocess.Preprocessor`（噪声抑制 -15 dB、残余回声抑制 -40 dB / 近端说话时 -15 dB；AGC 默认**关闭**）。
  - 可选 `SetAGC(true)` 仅供显式启用；会重建 preprocessor（残余噪声估计重置，已学回声路径保留），默认及推荐保持关闭，避免与下游手动增益/压缩/限幅叠加泵动。测试验证：AGC off 时 preprocessor 报告 0 dB 增益、3 s 内电平漂移 +0.24 dB；AGC on 时增益 8.59 dB、比 AGC off 高 8.54 dB。
  - **静音参考旁路**：当 `played` 全为 0 时仍调用 canceller（保持其远端历史/回声路径连续），但把**原始麦克风**而非 canceller 输出送入 preprocessor。原因：SpeexDSP canceller 即使无回声也会对麦克风加 DC notch + 预加重/去加重，48 kHz 下近端语音相关度从 0.974 降到约 0.87–0.90；旁路后实测近端 corr 0.974、电平 -1.51 dB，同时噪声抑制/残余回声抑制仍生效。只要 `played` 任一采样非 0 就走正常 canceller 输出。这是 `echoProcessor` 的策略，不修改 SpeexDSP。
  - **固有延迟**：preprocess 逐帧与上一帧重叠，输出固定滞后 1 帧 = 20 ms（960 样本）；AEC 本身不引入对齐延迟。测试用 1 kHz 单帧突发验证：能量出现在输出帧 1（帧能量约 3.17e10 vs 帧 0 的 5.8e4），互相关峰 lag=960 样本（20.0 ms，相关度 1.000）。`native-core` 按“输出帧 = 上一采集帧”编码即可，或接受额外 20 ms 延迟。
  - 输出为每次新分配的 960 样本 PCM16（四舍五入、限幅）；输入 int16 天然有限，±32768 边界已测试。

### 与 WebRTC APM（AEC3/AGC2）的差异

本机没有可用的 C++ 工具链/CGO，因此**没有**接入 WebRTC APM，也**不能**宣称 AEC3 或 AGC2。当前方案是 **纯 Go 的 SpeexDSP 1.2.1 移植**（AEC + NS + residual echo suppression，AGC 可选且关闭）。二者主要差异：

| 维度 | 本方案：SpeexDSP（go-speexdsp v0.2.0） | WebRTC APM：AEC3 / AGC2 |
| --- | --- | --- |
| AEC 算法 | 多延迟分块频域自适应滤波（MDF/AUMDF，float 构建）+ 两路（前景/背景）双讲保护；线性、因果 | AEC3 采用分块频域自适应 + 延迟估计/对齐、非线性处理、回声路径变化检测等；对未对齐延迟、时钟漂移与非线性鲁棒性更强 |
| 延迟对齐 | 必须由外部把 `played` 与麦克风对齐（本实现用 `echoReference` 的 80 ms 固定补偿 + 300 ms 自适应路径；超出范围或实际延迟 < 80 ms 会失效） | 内部估计并对齐延迟，可处理更宽的未对齐范围 |
| 非线性/削波/扬声器失真 | 线性模型；轻度 tanh 失真仍可工作（合成测试），强失真/时钟漂移会显著降低 ERLE | 专门设计非线性残余回声处理与鲁棒性 |
| 双讲保护 | 两路滤波器 + leak 估计；合成测试近端 corr 0.890、电平 -1.11 dB | 更成熟的双讲/近端保护与舒适噪声策略 |
| 噪声抑制 | preprocess 的 Ephraim-Malah 增益、24 Bark 频带、最小统计噪声估计（-15 dB） | 更现代的 NS（如 RNNoise 风格/频谱维纳），可调性更强 |
| 残余回声抑制 | 基于 canceller leak 估计的增益下限（-40/-15 dB） | 更完整的残余回声抑制/舒适噪声 |
| AGC | preprocess 内置 AGC（本实现默认关闭；开启仅作可选） | AGC2：更成熟、可配置的增益控制；本方案不使用也不宣称 AGC2 |
| 多声道/去混响 | 单麦克风单扬声器；未移植 dereverb | 多声道、去混响等更完整 |
| 真实房间实测 | 上游 README 自述初次真实房间只有 3.5–3.9 dB；本任务仅做确定性合成验证（38 dB 级），**不代表真实房间表现** | 业界广泛部署、针对真实设备调优 |

**未来替换路径**：`audio_echo.go` 之外只依赖 `echoReference`、`echoProcessor` 这组 API（`newEchoReference/Push/FrameAt`、`newEchoProcessor/Process/Close` 及可选 `SetAGC`）。如果后续构建环境具备 CGO/C++ 工具链并引入 WebRTC APM，只需替换 `echoProcessor` 内部实现（保持 960+960→960、AGC 默认关闭、1 帧延迟语义或同步调整调用方），`echoReference` 与 `native-core` 集成可保持不变。

## 4. 测试与实测记录

环境：Windows/amd64，Go 1.27.5，AMD Ryzen 7 9700X；**未运行真实麦克风/扬声器/可见窗口**，全部为确定性合成信号；未接触用户通话/生产 `/stats`。命令（`native-app/app`，离线）：

```text
set GOPROXY=off
set GOFLAGS=-mod=vendor
go build -tags soundnative .
go vet -tags soundnative ./...
go test -tags soundnative -count=1 ./...
go test -tags soundnative -count=1 -run 'TestEcho' -v .
go test -tags soundnative -run '^$' -bench 'BenchmarkEcho' -benchmem -benchtime=3s .
```

结果（2026-12-30）：

- `go build -tags soundnative .` → exit 0；`go version -m` → `dep github.com/androiddrew/go-speexdsp v0.2.0`、`build -tags=soundnative`。
- `go vet -tags soundnative ./...` → exit 0。
- `go test -tags soundnative -count=1 ./...` → `ok soundisle 2.49s`；`soundisle/cmd/cloudtest [no test files]`（`GOPROXY=off`、vendor 模式；全量含 jitter/system/mix/mic/AEC 测试）。
- 仅 AEC 测试：`audio_echo_test.go` 的 14 个 Test 函数（含子测试）全部通过，用时约 2.4 s；`-run 'TestEcho'` 还会运行 native-core 在 `audio_mix_test.go` 中附加的 `TestEchoReferenceHelpersAreNilSafe`（同样通过）。

### 4.1 参考缓冲

- 空/过期返回 960 个 0；边界（`t=80ms` 生效、最后 1 ns、stale 边界 230 ms 及之后归零）通过。
- 延迟映射：Push 于 `base+k*20ms` 的帧在 `t=base+k*20ms` 的采集时刻映射到 `k-4` 帧（80 ms = 4 帧）；`t=at+80ms..+99.999ms` 命中同一帧；`+100ms` 切换下一帧。
- 环形 16 帧上界、乱序、重复时间戳（后 Push 胜出）、未来时间戳、零时间戳回退、非法长度忽略、返回切片独立、Push 复制、nil 安全全部通过。
- 并发：4 写（Push 后立即涂改源缓冲）+ 4 读持续 300 ms，未出现撕裂帧/长度错误；结束时 ring ≤ 16 且按时间有序。

### 4.2 合成回声 ERLE（`TestEchoProcessorERLE`）

条件：48 kHz/960；播放为确定性谐波“类语音”信号（110–170 Hz 基频、14 次谐波、3.1 Hz 音节包络，约 200–3800 Hz）；回声路径 = 40 ms 残余延迟（对应真实输出延迟 120 ms = 80 ms 参考补偿 + 40 ms 残余）+ -6 dB 直达增益 + 6 个早期反射 + 60 ms 指数衰减扩散尾（RT60≈60 ms）；麦克风噪声 -48 dBFS；0–4 s 仅回声，4–5 s 双讲（叠加 -17 dBFS 级近端语音），5–6 s 仅回声。

| 指标 | 实测 |
| --- | --- |
| ERLE，2–4 s（已收敛、仅回声） | **38.37 dB**（断言 ≥ 10 dB） |
| ERLE，5–6 s（双讲结束后） | **34.59 dB**（断言 ≥ 10 dB） |
| 双讲 4–5 s 近端相关度（输出对齐 1 帧后与 near 的归一化相关） | **0.890**（断言 ≥ 0.75） |
| 双讲 4–5 s 输出/近端电平 | **-1.11 dB**（断言 -6…+3 dB） |
| 双讲输出 RMS | 0.0748（未静音） |

补充探针（非测试断言，供参考）：残余延迟 0/20/40/80/120/160/200 ms 下，2–4 s ERLE 约 37/41/41/41/35/29/30 dB；120/160/200 ms 在 4 s 后仍达 ~40 dB。扬声器 tanh 轻度失真（drive 1–3）下 2–4 s ERLE 约 40/40/39.6 dB，drive 5 时约 37.9 dB。这些均为线性/轻度非线性合成路径，真实房间会明显更低（见差异表与风险）。

### 4.3 近端保留与无回声（`TestEchoProcessorNearEndOnlyPreserved`）

播放恒为 0、麦克风 = 近端语音 + -48 dBFS 噪声：输出与近端 corr **0.974**（断言 ≥ 0.90）、输出/近端电平 **-1.51 dB**（断言 -5…+1.5 dB）、最佳 lag **960 样本（20.0 ms）**、峰值 corr 0.974（断言 ≥ 0.92）。这同时验证“无回声不破坏语音”与 1 帧延迟。未做旁路前此处为 corr 0.873 / -1.74 dB；定位为 MDF 的 DC notch 而非 NS/RES（详见第 3 节），已用静音参考旁路修复而不是放宽断言。

### 4.4 参考缓冲 + 处理端到端（`TestEchoProcessorReferenceEndToEnd`）

模拟真实调用序列：每帧在 `base+k*20ms` Push（送交 waveOut 时刻），采集时刻同为 `base+k*20ms`，`FrameAt` 返回 `k-4` 帧（测试逐帧断言），合成真实输出延迟 120 ms（80 ms 补偿 + 40 ms 残余）+ 50 ms 室响 + -48 dBFS 噪声；4–5 s 双讲。

| 指标 | 实测 |
| --- | --- |
| ERLE，2–4 s | **38.27 dB**（断言 ≥ 10 dB） |
| 双讲近端相关度 | **0.892**（断言 ≥ 0.75） |
| 双讲输出/近端电平 | **-0.52 dB** |

### 4.5 AGC 与错误处理

- AGC 默认 off：`off.agc == false`，preprocessor 增益 0.000 dB；1.2–1.6 s vs 2.4–2.8 s 电平漂移 **+0.24 dB**（断言 ≤1.5 dB，稳态窗口；0.4–0.8 s 的初始下降来自噪声估计收敛，不是 AGC）。
- `SetAGC(true)`：3 s 后增益 **8.59 dB**（断言 >5 dB），2.4–2.8 s 电平比 AGC off 高 **8.54 dB**（断言 >4 dB）；`SetAGC(false)` 后回到 0 dB；重复设置幂等；Close 后返回 `errEchoClosed`。
- 错误：nil/空/959/961 长度的 mic 或 played → `errEchoInput`、不返回数据；在每帧合法输入间穿插 3 次非法调用的 processor 与干净 processor 的 60 帧输出逐样本完全一致（证明错误不改变 DSP 状态）；全幅 -32768/+32767 输入不报错；新 processor 上全零输入输出全零；nil processor 安全；Close 幂等、关闭后 Process/SetAGC 返回 `errEchoClosed`。
- `TestEchoProcessorCloseAndGoroutines`：创建 6 个 processor、处理、并发 Close ×3；goroutine 数 **2 → 2**（创建/处理/关闭均无增长）；等待退出后不高于基线。

### 4.6 性能（`BenchmarkEchoProcessor` / `BenchmarkEchoReferencePushFrameAt`，离线 vendor 模式）

| 项 | 结果 |
| --- | --- |
| 每 20 ms 帧 `Process`（AEC 300 ms + preprocess，含 int16 转换与输出分配） | **239,016 ns/op ≈ 239 µs/帧 = 1.20% 单核**（20 ms 帧预算） |
| 分配 | 2048 B/op、1 allocs/op（960 样本输出切片） |
| 稳态测试（`TestEchoProcessorPerformanceBudget`，多次运行） | 100 帧 22.5–30 ms ≈ 225–300 µs/帧 = 1.1–1.5% 单核（受调度/机器负载波动）；启动 `newEchoProcessor` < 1 ms |
| `Push`+`FrameAt`（参考缓冲记录+查询） | **529.5 ns/op ≈ 0.53 µs/帧 = 0.0027% 单核**，2048 B/op、1 allocs/op（FrameAt 返回值） |

结论：48 kHz/960 帧下 CPU 占用约 1.2% 单核，满足实时 20 ms 帧预算（剩余 >98% 给 Opus/WebRTC/UI）。启动与 `Close` 不产生 goroutine；SpeexDSP 自身不启线程。

### 4.7 实测边界与风险（如实说明）

1. **合成≠真实**：38 dB ERLE 仅说明算法在已知线性/轻度非线性回声路径、正确对齐的 80+300 ms 窗口内有效。go-speexdsp 上游 README 明确说明真实房间初测仅 3.5–3.9 dB；实际效果取决于扬声器非线性、设备时钟漂移、音量/削波、房间混响与参考对齐精度，**未经真实设备/真实通话验证**（按任务要求未开真实麦克风/扬声器）。
2. **对齐窗口**：`audioEchoReferenceDelay=80 ms` 是假设的下界。真实“送交 waveOut → 麦克风听到”延迟若低于 80 ms，回声会早于参考（非因果），线性 AEC 无法消除；若“延迟 − 80 ms + 可闻室响尾音”超过 300 ms（短尾音下约相当于实际延迟 > 380 ms），超出 300 ms 自适应路径。`native-core` 确认其接入点通常 ≥80 ms。若实测设备不同，只应调整 `audioEchoReferenceDelay`（向下）与 `audioEchoFilterSamples`（向上，CPU 近似线性增长）。
3. **参考过期**：播放停止后最后一帧保留到 80+150=230 ms；更长的房间尾音不再有参考，仅靠残余回声抑制/NS。`FrameAt` 返回 0 时触发静音参考旁路。
4. **AGC**：默认关闭；`SetAGC` 会重置 preprocessor 的噪声估计（短暂重新适应），不重置已学回声路径；下游手动增益/压缩/限幅仍是主电平控制，启用 AGC 可能与下游叠加泵动，不建议。
5. **预处理 1 帧延迟**：输出相对输入滞后 20 ms；若调用方未按帧对齐使用，会在双讲/回声比较中表现为 1 帧错位（ERLE 能量类指标影响小，相关度/延迟敏感场景需对齐）。`native-core` 已知悉。
6. **非 WebRTC**：没有 AEC3/AGC2/延迟估计/多声道/去混响；不要对外宣称 AEC3/AGC2。真实场景若需要更高鲁棒性，未来替换 `echoProcessor` 内部为 WebRTC APM（需 CGO/C++ 工具链）即可，`echoReference` 与 API 可保留。
7. **48 kHz/960 帧**：go-speexdsp 的 FFT/分块支持 1920（=2^7·3·5）与 960 帧，实测 CPU/ERLE/近端均可用；但上游推荐/对标场景是 16 kHz/256，48k 下近端 corr 0.974（无回声）、双讲 corr 0.890，属可用但非最优；若后续发现高频/近端质量不足，可评估降采样到 16k 跑 preprocess 再升采样（会增加延迟/CPU/高频损失）或接入 WebRTC APM。
8. **DC notch 旁路**：静音参考时跳过 canceller 输出是其唯一特殊分支；非静音参考仍会带 Speex 的 DC notch。测试中双讲 corr 0.890 即包含该影响。
9. **打包（已处理）**：`native-app/qa/licenses/THIRD_PARTY.txt` 已追加 go-speexdsp v0.2.0 附录（原 34,325 B 前缀逐字节保留，新文件 43,980 B，SHA-256 `1535acc6…`）；rc.7 发行包同时包含独立的 `SPEEXDSP-LICENSE.txt`（7,725 B，SHA-256 `46157a78…`）。`go-speexdsp` 模块本身 BSD-3，无 GPL/AGPL 传染风险。

## 5. 文件清单

- 实现/测试：`native-app/app/audio_echo.go`、`native-app/app/audio_echo_test.go`
- 依赖：`native-app/app/go.mod`、`go.sum`、`vendor/**`（含 `vendor/github.com/androiddrew/go-speexdsp/{LICENSE,NOTICE,echo,internal/fft,internal/mdf,preprocess}`）
- 许可证/审计：`native-app/licenses/README.md`（本文件）、`native-app/licenses/go-speexdsp/{LICENSE,NOTICE,THIRD_PARTY.md,speexdsp-COPYING.txt}`
- 未修改（由其他代理负责）：`audio_native_windows.go`、`audio_jitter.go`、`audio_system*.go`、`client_native_windows.go`、`SoundIsle.cs`。
