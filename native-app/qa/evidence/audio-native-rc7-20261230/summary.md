# 原生音频 rc.7（0.2.0-rc.7）验证摘要

日期：2026-12-30（北京时间）。分支：`test/native-audio-rc7`（基于好版本基线 `a03a39e`）。完整说明见 [原生音频质量 rc.7 记录](../../../docs/native-audio-quality-rc7-20261230.md)。

## 本目录证据

| 文件 | 内容 |
|---|---|
| `go-test-rc7.log` | `GOPROXY=off go test -tags soundnative -count=1 ./...` 通过（`ok soundisle`，约 2.4 s） |
| `go-vet-rc7.log` | `go vet -tags soundnative ./...` 通过（空输出） |
| `echo-bench-rc7.log` | AEC+NS benchmark：约 264–306 µs/20 ms 帧（单核 1.3–1.5%）；参考 Push+FrameAt ≈0.56 µs/帧 |
| `build-rc7.log`（已脱敏） | `build_native.py --tests` 离线构建 0.2.0-rc.7 成功，14.2 s；18 文件包与哈希 |
| `verify-rc7.log` | 包审计 AUDIT OK：目录/ZIP 18 文件、SHA256SUMS、版本一致 |
| `audio-sfu-smoke-rc7.json` / `.log` | 本地 SFU 双链路冒烟 7/7：模拟麦克风 30 帧、系统声音 30 帧；未连接生产 |
| `../final-rc.7-licenses/` | rc.7 许可/包核对（verify、codec-test、THIRD_PARTY/SPEEXDSP-LICENSE 哈希） |

## 关键量化结果（合成/本地自动化，不等于真机验收）

- 混音：8 路 30000 幅度 × 200% → MixPeak=14.648，最终 Peak=0.98001（PCM 32113）<0.99，RMS≈0.97，HardClip=0；单路 0.244 逐样本透明。
- 麦克风：增益 100/200/400% → RMS 比 1.0001/1.9998/3.9999；400% + 30000 幅度 → OutputPeak=0.89999、HardClip=0、限幅仅 240 样本初段瞬态；耳返 raw/3 旁路。
- AEC/NS（go-speexdsp v0.2.0，SpeexDSP 1.2.1；AGC 默认关，不是 AEC3/AGC2）：
  - ERLE 2–4 s = 38.37 dB；双讲后 5–6 s = 34.59 dB；
  - 双讲 4–5 s 近端 corr=0.890、out/near −1.11 dB；无回声近端 corr=0.974、out/near −1.51 dB；
  - 参考端到端（120 ms 延迟 = 80 ms 补偿 + 40 ms 残余 + 50 ms 室响）ERLE=38.27 dB；
  - preprocess 固有 1 帧=20 ms；AEC+NS 单核 1.3–1.5%。
- 自适应抖动：初始 60 ms、范围 60–140 ms；乱序/迟到/PLC 逐级 +20 ms 有冷却，稳定 50 帧后 −10 ms；测试覆盖风暴/封顶/回落/PLC/回绕/重复/长丢包，均无丢包或额外 PLC。
- 系统声音：Opus 96000（真实 libopus 查询）；3s/10s/30s 重试、最终失败与取消均通过注入测试（未在活跃通话时运行 live helper 捕获）。
- 包：`SoundIsle-Windows-x64-portable-0.2.0-rc.7.zip` 87,630,950 B，SHA-256 `cdf26b79799890d6407db53f08c1b8d92c1b69e1dfb4ad461a604a29d9fdcfbf`；18 文件；`SPEEXDSP-LICENSE.txt` 与更新后的 `THIRD_PARTY.txt` 已纳入。

## 未验证 / 不宣称

真实麦克风与扬声器声学回声（尤其外放/蓝牙/USB 设备延迟）、真实双人对讲、真实 SFU 音频转发与网络抖动、真实系统声音采集与设备切换/重试、真实游戏与 90fps、30 分钟长稳、FEC/DTX、原生立体声、WASAPI 事件驱动、Windows 10/NVIDIA/Intel。AEC 38 dB 是合成结果，不是真实房间承诺。
