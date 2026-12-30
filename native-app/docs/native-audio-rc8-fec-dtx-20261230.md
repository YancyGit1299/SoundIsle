# 原生音频 rc.8：Opus 带内 FEC、语音 DTX 与设备路由评估

日期：2026-12-30（北京时间）。分支：`test/native-audio-rc8`（基于 rc.7 `aabcadf`）；测试版本：**0.2.0-rc.8**。本轮在 rc.7 基础上增加语音丢包 FEC 恢复与 DTX，并完成原生设备路由/WASAPI 评估；设备恢复代码修复排入 rc.9。未修改 SFU/信令/端口/线上服务。

## 1. 交付与哈希

| 项 | 结果 |
|---|---|
| 版本 | `0.2.0-rc.8` |
| 便携包 | `qa/dist/SoundIsle-Windows-x64-portable-0.2.0-rc.8.zip`，87,631,493 字节，SHA-256 `e8a5e2d7597a96ae41ff202756256a1379e6840a3aaee3b6289da4fe54a1655e` |
| 包内容 | 18 文件（与 rc.7 相同白名单，含 `SPEEXDSP-LICENSE.txt`）；目录 + ZIP 审计 `ok:true`，版本/哈希一致 |
| 源码树 SHA-256 | `85e9134be5aebf12a0de17e950107e9f05fbc197057da0c8c60ddc1cb31b3376` |
| `SoundCore.exe` | 14,203,904 字节，SHA-256 `d13df40fe7263b16d6a878c0fdd98636318cfd772fbdb38d6ee50b3adab906d4` |
| 离线测试 | `GOPROXY=off go test -tags soundnative -count=1 ./...` 通过（约 2.9s）；`go vet` 通过 |
| 构建 | `python -X utf8 native/build_native.py --tests` 成功（14.7s，18 文件 ZIP） |
| 冒烟 | 新包 + 本地 127.0.0.1 SFU，**mic-only** 4/4 PASS（模拟麦克风 30 帧）；完整系统声音捕获因本机有活跃 Chrome 通话按隐私约束跳过（rc.7 完整冒烟 7/7，本轮系统声音代码只改注释） |
| 运行时自检 | 包内 `SoundCore.exe --codec-test` 退出 0；`LoopbackCapture --check-support` supported build=26300 |
| 证据 | `native-app/qa/evidence/audio-native-rc8-20261230/`（本地日志与脱敏摘要）；设备评估文档 `docs/native-device-routing-evaluation-20261230.md` |

## 2. Opus in-band FEC 接收恢复（真正参与解码）

### 2.1 状态机与解码顺序

- `audioJitter` 新增 `audioJitterFEC` 决策与 `enableFEC()`（默认关闭，保持旧构造器/旧测试语义；`audioIn` 为远端语音与共享声音开启）。`snapshot` 新增 `FECAttempts/FECFrames/FECFallbacks`；`PLCFrames` 语义不变（包含 FEC 失败回退的 PLC）。
- 触发条件：当前播放序号缺失、`missing==0`（该缺口尚未做 PLC）且 `pending[nextSeq+1]` 已到达。`next()` 返回 `FEC`，`payload` 为下一包，`samples` 为上一帧时长（960/可变帧长按 `lastDurSamples`），**不删除下一包**；`commitFEC` 只推进缺失帧的 `nextSeq/nextAt`，下一 tick 下一包仍正常 `Play` 一次。
- 连续丢包：第二帧缺口起 `missing>0` 不再尝试 FEC，走原 PLC 预算/长丢包 resync；尾部无下一包走 PLC。回绕、乱序、迟到、重复、自适应延迟逻辑保持。
- 解码：`unpackFEC()` 调用 `opus_decode(..., decode_fec=1)`，随后同一 decoder 对参考包调用正常 `decode_fec=0`；`decodeJitterFrame()` 是音频接收与测试共用的真实路径。FEC 解码返回空/错误时回退 PLC，参考包保持待播。
- 发送：语音编码器保持 FEC=1，packet loss percent 6→**10**，让 bundled libopus 1.6.1 为 20ms 语音帧投入更多 LBRR；系统声音编码器保持 96000 / FEC=1 / loss=6。

### 2.2 真实 libopus 量化结果

测试 `TestOpusInbandFECRecoversLostVoiceFrameBetterThanPLC`：语音型信号（120Hz 颤音+24 谐波+共振峰+音节包络+确定性噪声），使用生产 `encodeVoice` 参数；116 个内部单丢包位置，比较“下一包 FEC 恢复丢失帧→正常解码下一帧”与“PLC 恢复丢失帧→正常解码下一帧”，均对干净解码参考帧计算：

| 指标（116 位置均值） | FEC | PLC | 结果 |
|---|---:|---:|---|
| 丢失帧 MSE | 165,942 | 976,605 | FEC 为 PLC 的 17.0% |
| 丢失帧相关度 | 0.7147 | 0.5417 | +0.173 |
| 下一帧 MSE | 114,191 | 1,088,317 | FEC 为 PLC 的 10.5% |
| 下一帧相关度 | 0.8048 | 0.7034 | +0.101 |

- **LBRR 证据位置 84/116**（以 `decode_fec=1` 输出与 PLC 输出不同为证据；libopus 无公开 LBRR 标志）：丢失帧 MSE FEC 216,162 vs PLC 1,335,647（16.2%）、相关度 **0.9299 vs 0.6910**、FEC 更优 80/84；下一帧相关度 0.9538 vs 0.8138。
- 其余 32/116 无 LBRR 位置：`decode_fec=1` 返回与 PLC 逐样本相同的 concealment（MSE 同为 34,117）——因此 `FECFrames` 计的是“FEC 解码成功返回”，不代表每包都有真实 LBRR；真实收益看 84 个位置。
- 生产顺序集成 `TestOpusFECThroughJitterRecoversOnceAndPlaysNextPacket`（真实自适应 jitter + 序号从 65530 跨回绕，丢第 10 帧）：260ms 走 FEC，参考包在 300ms 正常 Play 且**只播一次**；FEC 帧与干净 decoder 独立输出逐样本一致；该位置 FEC MSE 279,903 vs PLC 5,350,312（相关度 0.9949 vs 0.7308）；下一帧相关度 0.9968；统计 `FECAttempts=1,FECFrames=1,FECFallbacks=0,PLCFrames=0`。
- 回退：连续 2 帧丢失→两次 PLC、FEC 尝试 0；4 帧长丢包→3 PLC+resync；尾部丢包→PLC；损坏参考包使 `decode_fec=1` 返回 libopus 错误 -4→`FECAttempts=1,FECFrames=0,FECFallbacks=1,PLCFrames=1` 且参考包保留。

### 2.3 边界

- 只对孤立单包丢失尝试 FEC；连续丢包第二帧即使下一包可能带 LBRR 仍走 PLC（按“连续/尾部→PLC”的保守策略；后续可评估扩展到两连丢）。
- FEC 成功也计为一次不稳定事件，触发自适应抖动 +20ms（与 PLC 相同）；即 FEC 恢复后下一包可能晚 20ms 播放。
- libopus 无法直接报告 LBRR 是否携带；无 LBRR 时 FEC 解码结果等同 PLC，不会报错。
- 20ms 帧收益已实测；60ms 多帧 RTP 的 FEC 仅验证了状态机请求时长（960/2880 samples）与回退，真实 60ms LBRR 未单独验证。

## 3. 语音 DTX（系统声音不启用）

- `encodeVoice` 新增 `OPUS_SET_DTX=1`；`encodeSystemSound` 保持 DTX=0。CTL GET 实测：语音 `32000 / FEC 1 / loss 10 / DTX 1`；系统声音 `96000 / FEC 1 / loss 6 / DTX 0`。
- **关键实测**：bundled libopus 1.6.1 静音时不是停发帧，而是每 20ms 输出一个 **1 字节 TOC-only Opus 包**（`0x78`），可被正常解码为 960 样本。因此 Pion 仍每 20ms 写入 sample，RTP 序号与时间戳连续，seq-based 自适应 jitter 无需新增时间戳重锚。
- `TestOpusVoiceDTXSilenceToSpeechThroughJitter`（语音10帧→静音80帧=1.6s→语音10帧）：语音平均 74.5 B/帧，静音平均 4.67 B/帧（67 个 1 字节 TOC + 13 个 hangover/refresh；0 空 payload）；100/100 包写入，seq/timestamp 每包+960 连续；经自适应 jitter + 生产解码路径 **100/100 Play，0 FEC/PLC/late/duplicate/resync**，播放时刻精确 `60ms+20ms*i`，恢复语音未被提前；静音解码 RMS 1.08（仅 hangover 最大 73.57），恢复语音 RMS 1402.8。
- `sendVoicePacket()`：真正空 payload 不写入 Pion（避免 Pion 只推进时间戳造成失配）；1 字节 TOC 必须发送；写入错误正确返回。`record()` 已改用该入口。
- 系统声音静音仍约 82–86 B/帧，确认未被 DTX 抑制。
- 风险：DTX 时序依赖当前 libopus 的 1 字节 TOC 行为；若未来库改为 0 字节 DTX 包，`sendVoicePacket` 会跳过，RTP seq/时间戳不推进，需要重新验证/重锚；测试已显式断言当前行为，库行为变化会使测试失败提示复查。

## 4. 系统声音重试文案纠正（H5）

rc.7 文档曾写“重试重新启动 helper 以重新检测当前默认输出设备”，这不准确：Windows 进程回环（`ActivateAudioInterfaceAsync` + process loopback）按进程树采集，**不绑定特定物理/默认音频端点**。重试只是重新初始化/启动 helper，不会“重新检测默认输出设备”；默认输出切换也不会令该采集失效。已在 rc.8 源码注释、使用说明和 rc.7 历史文档中同步更正。重试退避（3/10/30s）、恢复/取消逻辑未变。

## 5. 设备路由评估发现（rc.9 修复重点）

新增 [设备路由与 WASAPI 评估](native-device-routing-evaluation-20261230.md)（rc.7 基线，104KB 只读报告）。高风险项：

- **H1 确认：麦克风断开不自动恢复，可能“开麦但无声”**。`record()` 只在开始时打开一次 waveIn；`waveInAddBuffer` 失败只返回“输入设备已断开”并 `micOff`；若驱动不再返回 `WHDR_DONE`，循环会 4ms 空转而 UI 仍显示开麦。无重试/无重开。
- **H2：默认输出不跟随**。用户选“系统默认设备”（-1）时，`mix.run` 比较 `dev` 与选择值，系统默认输出切换后两者仍为 -1，不会重开；连续播放会留在旧端点。旧默认被拔但驱动仍接受写入/header 停在 INQUEUE 时，`queued>=4` 会一直 continue，可能长期静默（真机待验）。
- **H3 确认：默认麦克风切换后继续采旧麦克风**（开麦时 C# 还禁用输入下拉），存在隐私/误采风险。
- **H4：显式设备使用易变 WinMM 索引**，热插拔后可能指向错误设备。
- **H6：若触发设备列表重发，C# 现有 Items 只 Add 不清空/重置为 0，会重复项并偏移选择**。
- **rc.9 推荐路线（WinMM-only，先于 WASAPI）**：`DRVM_MAPPER_PREFERRED_GET (0x2015)` 在 WAVE_MAPPER 上实测可返回首选设备号（输出/输入均为 0→HyperX），再用 `DRV_QUERYFUNCTIONINSTANCEID` 映射稳定 endpoint id 比较变化；`DRV_QUERYFUNCTIONINSTANCEID` 对 WAVE_MAPPER(-1) 直接查询不可用，`GetDevCaps` 名称是通用“Microsoft 声音映射器”也不能用来轮询。建议每 ~500ms 由持有句柄的 goroutine 安全轮询/重开，配合输入无 DONE（~1.2s）重启、输出队列无进展（~1.5–2s）回收、写失败 250ms–2s 有界退避、显式设备失效回退默认并提示一面；5s 空闲释放保留。
- **WASAPI**：本机无 C++/cgo 工具链，不建议直接全量替换；若做，优先复用现有 C# COM helper，先输出后输入，并重新标定 AEC 80ms 参考延迟（WASAPI 输出延迟可能低于 80ms，当前参考补偿会过旧）；rc.8 不做。

**当前 rc.8 未修复这些设备问题**，仅完成评估；使用说明中已明确“通话中麦克风/默认输出断开或切换可能不会自动跟随，无声时重新开麦/重新共享/切换设备”，计划 rc.9 实现。

## 6. 验证命令与结果

```powershell
# native-app/app
GOPROXY=off go test -tags soundnative -count=1 ./...
go vet -tags soundnative ./...
# native-app
python -X utf8 native/build_native.py --tests
python -X utf8 qa/verify_package.py
# 本地 SFU，仅麦克风（隐私安全；不启动 LoopbackCapture）
python -X utf8 qa/audio_sfu_smoke.py --package-dir qa/dist/SoundIsle-Windows-x64 --server <本地 server.exe> --mic-only --out qa/evidence/audio-native-rc8-20261230/audio-sfu-smoke-rc8-mic-only.json
```

- 离线 Go：`ok soundisle 2.903s`；vet 通过。
- FEC/DTX 关键测试重复通过（`-count=3` 由代理执行）；测试输出见 `qa/evidence/audio-native-rc8-20261230/fec-dtx-tests-rc8.log`。
- 构建 0.2.0-rc.8：14.7s、18 文件、87,631,493 B、SHA-256 `e8a5e2d7…`；审计目录/ZIP `ok:true`。
- mic-only 本地 SFU：4/4 PASS（30 帧）。
- 完整系统声音冒烟本轮未运行（本机 Chrome 通话仍活跃，避免捕获系统声）；rc.7 同代码路径完整冒烟 7/7，本轮该路径仅改注释。后续无通话时补跑。

## 7. 未验证 / 不宣称

- 真实双人通话、真实网络丢包/抖动下的 FEC 收益、真实 DTX 听感/省流；本测试为确定性合成语音与模拟单丢包。
- 连续丢包第二帧的 FEC、60ms 多帧 LBRR、系统声音带内 FEC 实际收益（接收共用路径，但未单独测真实系统声音丢包）。
- 设备路由恢复（H1/H2/H3/H4/H6）尚未实现；真实麦克风/默认输出切换、蓝牙/USB 断连、AEC 真实房间/声学回声仍未验收。
- FEC/DTX 与 AEC/自适应抖动组合在真实设备上的长稳、30 分钟通话、WASAPI 均未验证。
- rc.8 包仍为单声道输出/共享声音；立体声受 SFU/SDP 限制。

## 8. 版本与回退

- 分支 `test/native-audio-rc8`，测试标签 `native-0.2.0-rc.8`；rc.7 标签/包保持不变，`qa/dist/previous-0.2.0-rc.7/` 保留。
- 回退 rc.7：`qa/dist/previous-0.2.0-rc.7/`、`release/SoundIsle-Windows-x64-portable-0.2.0-rc.7.zip` 或 Git 标签 `native-0.2.0-rc.7`。
- 下一轮：rc.9 先做设备路由恢复（H1/H2/H3/H4/H5 已评估）与真机测试；WASAPI 作为后续独立阶段；网页测试版仍待上线验收。
