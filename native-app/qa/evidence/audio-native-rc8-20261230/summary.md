# 原生音频 rc.8（0.2.0-rc.8）FEC/DTX 验证摘要

日期：2026-12-30（北京时间）。分支 `test/native-audio-rc8`（基于 rc.7 `aabcadf`）。完整说明见 [rc.8 FEC/DTX 与设备评估](../../../docs/native-audio-rc8-fec-dtx-20261230.md)，设备问题见 [设备路由与 WASAPI 评估](../../../docs/native-device-routing-evaluation-20261230.md)。

## 本目录证据

| 文件 | 内容 |
|---|---|
| `go-test-rc8.log` | `GOPROXY=off go test -tags soundnative -count=1 ./...` 通过（约 2.9s） |
| `go-vet-rc8.log` | `go vet` 通过 |
| `fec-dtx-tests-rc8.log` | 真实 libopus FEC vs PLC、jitter 回绕、DTX 静音→语音、系统声音不解 DTX、sendVoicePacket 边界测试输出 |
| `audio-sfu-smoke-rc8-mic-only.json/.log` | 本地 SFU 仅麦克风 4/4（30 帧）；不启动 LoopbackCapture，未连生产 |
| `build-rc8.log`（已脱敏） | 0.2.0-rc.8 构建（14.7s，18 文件，ZIP 87,631,493 B，sha256 `e8a5e2d7…`） |
| `verify-rc8.log` | 目录+ZIP 审计 `ok:true`（18 文件，版本 0.2.0-rc.8） |

## 关键结果

- 真实 libopus 1.6.1 单包丢失（116 个内部位置均值）：FEC 恢复帧 MSE 165,942 vs PLC 976,605（17.0%）；相关度 0.7147 vs 0.5417；下一帧 MSE 114,191 vs 1,088,317。
- 有 LBRR 的 84/116 位置：FEC 相关度 0.9299 vs PLC 0.6910，FEC 更优 80/84；其余 32 个无 LBRR 位置 FEC 输出等同 PLC（libopus 返回 concealment，无公开标志位）。
- 端到端 jitter（序号跨 65530 回绕、丢第 10 帧）：FEC 恢复帧 MSE 279,903 vs PLC 5,350,312；参考包只 Play 一次；统计 FECAttempts=1/FECFrames=1/PLCFrames=0。
- DTX：语音 74.5 B/帧，静音 4.67 B/帧（1 字节 TOC 67 个 + hangover/refresh 13 个）；100/100 包 seq/timestamp 连续，经自适应 jitter 全部正常播放，0 PLC；系统声音静音仍约 82–86 B/帧（非 DTX）。
- 包：18 文件；ZIP 87,631,493 B，SHA-256 `e8a5e2d7597a96ae41ff202756256a1379e6840a3aaee3b6289da4fe54a1655e`；`SoundCore.exe` 14,203,904 B `d13df40fe7263b16d6a878c0fdd98636318cfd772fbdb38d6ee50b3adab906d4`。

## 未验证 / 风险

真实网络丢包/真实双人通话中的 FEC/DTX 收益、连续两连丢第二帧 FEC、60ms 多帧 LBRR、完整系统声音 SFU 冒烟（本机活跃通话按隐私约束跳过；rc.7 同路径 7/7）、真实设备路由恢复（H1–H6 已评估、rc.8 未修复）、真实 AEC/声学回声、30 分钟长稳、立体声/WASAPI 均未验收。
