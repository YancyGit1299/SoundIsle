# 原生音频 rc.13（0.2.0-rc.13）设备意图与重试安全验证摘要

日期：2026-12-30（北京时间）。分支 `test/native-audio-rc13`（基于 rc.12 `567f2b9`）。完整说明、审查修正、真机验收清单与风险见 [rc.13 设备意图/重试安全记录](../../../docs/native-audio-rc13-device-intent-safety-20261230.md)。

## 本目录证据

| 文件 | 内容 |
|---|---|
| `go-test-rc13.log` | `GOPROXY=off go test -tags soundnative -count=1 ./...` 通过（约 3.9 s，188 个顶层测试） |
| `go-vet-rc13.log` | `go vet -tags soundnative ./...` 通过 |
| `retry-safety-tests-rc13.log` | 输出/输入重试、序号复用拒绝、列表重置后恢复、fallback 默认就地采纳、空闲重试不延迟提示、设备列表/只读 WinMM 等专项输出 |
| `retry-safety-repeat5-rc13.log` | 重试/设备/录制专项 `-count=5` 通过（约 4.6 s） |
| `audio-sfu-smoke-rc13-mic-only.json/.log` | 本地 SFU 仅麦克风 4/4（模拟麦克风 30 帧）；不启动 LoopbackCapture，未连生产；当前源码构建的本地 server |
| `build-rc13.log`（已脱敏） | 0.2.0-rc.13 构建（16.2 s，18 文件；Go 测试通过） |
| `verify-rc13.log` | 目录 + ZIP 审计 `ok:true`（18 文件，版本 0.2.0-rc.13） |

## 产物哈希

- ZIP：87,658,322 字节，SHA-256 `b2831e7529e6bd2277f96f8126171c246947e1ee00f0086a80374990a82eea88`
- 源码树：`b2bae7a7813422e6a51c461323428836ec80a9f91c2c88e60495f26d06d7ca6a`
- `SoundCore.exe`：14,253,056 字节，SHA-256 `f54cb5ad09d4be43acf69f3553f04108b7bdadb88c304272322a32cd8e0f083d`
- `SoundIsle.exe`：64,512 字节，SHA-256 `c205a3804075ded7363cf2fbe086f5481f5e8ca972373fe16dce23a308ef2f06`
- `LoopbackCapture.exe`：48,128 字节，SHA-256 `dade40e1c91440b617703b1bf8f8ceeb3226cadcc434f84b26fc34b86429a36a`

## 关键结果

- C# 记住上次明确选择的稳定 endpoint 键（pendingInKey/pendingOutKey；仅 ep: 键）；设备消失、列表刷新回默认时不丢意图；设备重现后点“重试设备”先选回再重试。仍不自动切回。
- 引擎在 fallback/forceRetry 期间保留 `selEndpoint`；重试仅在当前序号 endpoint 仍等于记忆身份时才接受。序号被别的设备复用会拒绝打开并再次回退默认（输出/输入均有测试），避免误开/误采。
- C# 只对 `ep:` 键跨列表匹配，`idx:` 不再跨重排保持（回默认）。
- 显式回退默认已被 UI 跟随时，`selectionChanged(-1)` 就地采纳默认，不释放句柄/不重建管线；输出与输入测试通过。
- 空闲输出重试不设置 `announceSelection`，不会在日后播放时延迟提示；点击重试立即提示“已请求重试所选设备”。
- QA `audio_sfu_smoke.py` 完整模式新增隐私警告与文档更正：完整模式会采到其他应用音频，`--mic-only` 才适合通话活跃时使用。
- 离线测试（188 个顶层测试）、vet、C# 编译、构建、18 文件包审计、codec/helper 自检、本地 SFU mic-only 4/4 均通过；完整系统声音冒烟因隐私未运行。

## 未验证 / 风险

pending 意图与重试按钮 C# 逻辑仅编译/静态检查，未真实点击；真实 USB/蓝牙“拔出>2s→列表回默认→插回→重试恢复”和序号复用行为未真机验收；显式映射有效但 open/write/readd 失败时重试不退避回默认（可能无声）；`idx:` 键不跨列表恢复；旧 UI+新 core 仍重复追加（需同包）；AGC 真实听感、真实热插拔、默认切换、真实房间 AEC、WASAPI/立体声/30 分钟长稳仍未验收；完整系统声音冒烟仍待无通话窗口补跑。详见 rc.13 文档 §5。
