# 音岛 SoundIsle Windows 原生应用端

本目录是 Windows 原生应用端的源码工作区，目标是让需要共享游戏画面的 Windows 用户使用原生采集和硬件编码发布屏幕，同时保留现有浏览器共享作为回退。观众端和手机端不需要安装。

## 实际架构

当前真正可运行的原生路径由两个程序组成：

- `native/SoundIsle.cs` → `SoundIsle.exe`：C# WinForms 界面（rc.18 参考 Oopz 游戏语音开黑结构重做，使用音岛自有品牌与素材，与 Oopz 官方无关联），负责小队、成员卡片、文字/图片聊天、麦克风、观看、共享来源选择、档位和编码器设置；`native/ImageChat.cs` 负责图片压缩、分片、重组与本机缓存；`native/ChatHistory.cs` 负责文字/图片引用的本机聊天记录缓存。
- `app/*.go` → `SoundCore.exe`（`-tags soundnative`）：Go 核心，负责信令、WebRTC 发布/观看、FFmpeg 屏幕或窗口采集编码、麦克风/耳返和共享声音。

两者通过标准输入/输出上的 JSON 行协议通信。`app/web` 是旧的浏览器包装资源，**不是当前 WinForms 界面**；本轮不把网页直接嵌入原生应用。

共享链路：

`WinForms 共享对话框 → SoundCore → FFmpeg（ddagrab 整屏 / gdigrab 指定窗口）→ AMF/NVENC/QSV/x264/VP8 → Pion WebRTC → 现有 SFU → 浏览器观众`

房间、成员、聊天和音频继续复用现有 SFU 协议与端口；rc.17 在现有 SFU 上新增无状态的图片分片即时转发（不落盘、不存历史），不修改 Nginx，不增加服务器转码。

## 自动更新（rc.16）

- `SoundIsle.exe` 右上角“检查更新”：启动后约 1.5 秒静默检查一次；发现新版本时按钮变为“发现更新”，经用户确认后才下载安装。
- 更新包优先使用增量补丁（只包含与当前版本不同的文件），无匹配增量时回退完整包；每个下载 URL 和文件都有 SHA-256 校验。
- 双源：主源 `https://wwryuyin.online/updates/native/latest.json`；备用源 `https://github.com/YancyGit1299/SoundIsle/releases/latest/download/native-update.json`。清单内的下载 URL 先试主源、再试 GitHub。只允许 HTTPS（本地测试可显式启用回环 HTTP）。
- 客户端退出后由 `Update-SoundIsle.ps1` 等进程退出、备份、替换、逐个校验；失败自动回滚并重启旧版。保留 `SoundIsle.team`、用户数据与安装目录未知文件；不删除未知文件。
- rc.15 及更早无更新器，需最后一次手动升级到 rc.16；之后走应用内更新。当前包仍未做代码签名，首次运行仍有 SmartScreen 提示。
- 发布工具：`native/make_update.py` 生成清单与增量补丁；发布步骤、清单 schema、测试记录见 [自动更新记录](docs/native-auto-update-rc16-20270102.md)。

## 界面重排与图片聊天（rc.17）

- **界面按网页 v18 房间页重排**：顶栏为品牌、连接状态、「设置」「检查更新」；左侧栏为我的服务器、昵称、五个小队与「加入小队/离开小队」；中间为主区域（当前小队、共享/观看状态、快捷提示）；右侧为「小队 / 聊天」分页；成员操作按钮位于成员列表下方；底部为麦克风、声音、共享屏幕、画质档位与「离开小队」。设备、耳返、增益/门限、AGC、编码器与图片缓存管理归入「设置」，原生原有功能全部保留。
- **图片聊天**：右侧「聊天」页点「图片」选图，或在输入框 Ctrl+V 粘贴剪贴板图片。发送前压缩为 JPEG（最长边 1600 像素、质量 85 起、透明铺白底、EXIF 方向校正、上限 2 MB），按 32 KiB 原始分片（最多 64 片）经现有 WebSocket 发送。接收端严格校验分片、大小、JPEG/PNG 魔数与完整解码、声明尺寸后重新编码存入本机缓存并显示缩略图；点击可看大图、用系统查看器打开或定位缓存文件。
- **服务器即时内存转发**：新增 `t:"img"` 中继（无状态、不落盘、不存历史、不回显发送者、不支持离线补发），随 rc.17 服务端二进制生效。旧原生客户端（rc.16 及更早）与网页 v18 会忽略图片消息；文字聊天与音视频链路不变。
- **本地缓存**：图片文件缓存在 `%LOCALAPPDATA%\SoundIsle\images`，默认上限 200 MB，超限自动淘汰最旧文件；设置中可查看占用、打开目录、清空缓存。rc.17 时离开小队或重启不会恢复历史消息；rc.18 起文字与图片引用另写入本机聊天记录缓存（见下节），重启/重新加入可恢复本机记录，图片原图仍依赖图片缓存文件。
- 发布、测试与限制详见 [rc.17 界面与图片记录](docs/native-rc17-ui-image-20270102.md) 与 [图片中继记录](docs/native-image-relay-rc17-20270102.md)。
- **上线状态（2027-01-02 06:13–06:15 CST）**：rc.17 服务端二进制已备份旧版并部署重启（重启时 `/stats` userCount=0），`soundisle-pc` active；主源清单与增量补丁已上线（公网实测 `0156a275…` / `517b7f27…`），GitHub Release `native-0.2.0-rc.17` 已发布；本机已升级 rc.17，桌面对应的 `SoundIsle-rc17-队友包.zip` 已重建。

## Oopz 风格界面与更新组件修复（rc.18）

- **界面再改版（参考 Oopz 游戏语音开黑结构，音岛自有品牌/素材，与 Oopz 官方无关联）**：最左服务器图标栏（已导入服务器、底部「＋」导入）；左侧服务器名/身份、横幅、五个语音频道（显示在线人数/30）、昵称、麦克风、声音、加入/离开；中间房间标题/人数/共享统计、成员卡片（头像、昵称、开麦/静音、共享状态；卡片上直接提供「观看」「音量」「共享声音」，自己的卡片提供「麦克风」「声音」「离开」）与房间聊天（文字 + 图片，图片缩略图/大图/系统查看器/本地缓存入口保留）；右侧在线成员列表；顶部品牌/状态/提示/设置/检查更新；共享屏幕与画质档位在房间顶部。设备、耳返、增益/AGC、编码器、图片缓存仍在「设置」。**共享/观看画面仍为独立窗口播放**，未嵌入成员卡片；Oopz 的社区/好友/私信/会员/播放伴奏等无关功能不包含；为 WinForms 风格实现，不是 Oopz 像素级复制，不使用其 Logo/图标/素材。
- **更新组件修复**：部分 Windows 网络环境下 .NET Framework/Schannel 到主源 `wwryuyin.online` 的 HTTPS 握手被重置（Go TLS 正常；服务端 nginx/证书正常），导致 rc.17「检查更新」报“主源 基础连接已经关闭…；备用源 操作超时”。rc.18 起，`SoundCore.exe` 增加 `--fetch <url> <out>` 模式（Go 网络栈，仅 HTTPS，支持进度行），`UpdateClient` 在随包 SoundCore.exe 存在时优先用其获取清单与下载补丁/完整包，失败或组件不可用时回退原有 HttpWebRequest；备用源超时延长并在失败时重试。rc.17 及更早版本仍用旧组件，在该网络环境下需手动安装 rc.18 完整包/队友包一次；rc.18 之后应用内更新恢复正常。
- **聊天记录本地缓存（rc.18）**：除图片文件外，文字消息、图片引用、发送者和时间也全部写入本机 `%LOCALAPPDATA%\SoundIsle\chat\<服务器键>.jsonl`（每服务器最多保留最近 300 条）；重新加入、切换服务器、重启后自动加载本机记录。服务器仍不保存聊天历史、不跨设备同步；设置新增「聊天记录（本地）」可查看条数/大小、打开目录、清空（不删除图片缓存）。本机明文存储，含敏感内容时请用后清空。离线存储自动化测试 23/23；用预置缓存文件启动真实窗口验证了本机历史恢复显示（`ui-oopz-history-restored.png`），但真实发送→重启的真人点击流程仍未验收。
- **未改变**：图片协议（服务端 rc.17 无状态即时转发、不落盘/不存历史）、本地图片缓存、音视频/共享链路、服务端二进制与端口；rc.18 只需更新 Windows 客户端与更新清单/补丁，无需重启 `soundisle-pc`。
- 详见 [rc.18 记录](docs/native-rc18-oopz-ui-update-fetch-20270102.md)。

## 当前状态（候选包 0.2.0-rc.18）

已实现并有本机证据：

- **窗口/整屏原生采集**：修复 `startVideo()` 未传递 `source` 的问题；窗口走 `gdigrab`，整屏走 `ddagrab`；AMF 窗口路径改为 `gdigrab → hwupload → vpp_amf`，不再对 GDI 软件帧误用 `hwdownload`。真实 60fps 合成窗口经生产参数链验证：x264 207 帧、AMF 203 帧，capture 事件约 60fps，目标窗口不抢焦点。
- **档位对齐**：720p60 2.8Mbps、1080p60 4.5Mbps、720p90 4Mbps、1080p90 7Mbps、720p30 1.5Mbps；目标帧率固定。
- **编码器回退可见**：显式选择硬件/软件编码器发生回退时发送中文 `notice`，共享状态标“（回退）”；服务器不支持 H.264 时提示已用 VP8。自动模式按既有硬件优先级回退。
- **采集统计**：独立事件区分采集（FFmpeg `showinfo`）、编码（`-progress`）和发送到 Pion 的帧率；界面显示实际编码器、整屏/窗口来源、采集/编码/发送 fps。
- **系统共享声音**：Win11 上用 `LoopbackCapture.exe` 进程回环，`--exclude <SoundCore PID>` 排除音岛自身播放的队友语音；48kHz 单声道 20ms 帧 → **96kbps Opus** → 现有 `sound` 轨道。共享且有观众时才启动；失败时按 3s/10s/30s 自动重启 helper（保持画面），超过 3 次才提示最终不可用；取消/停止立即终止重试。Win10 不支持进程回环时禁用并明确提示，绝不回退默认设备回环。
- **远端语音播放（rc.4/rc.7/rc.8）**：每路远端音频独立自适应抖动/重排缓冲（初始 60ms，乱序/迟到/PLC 时升至最高 140ms，稳定后回落）；**孤立单包丢失优先用下一包 Opus 带内 FEC 恢复，连续/尾部丢包用 PLC**；语音启用 DTX（静音时 1 字节 TOC 包保持 RTP 时序，系统声音不启用）；混音只消费完整 20ms 帧；waveOut 增至 8 缓冲并加入约 40ms 预缓冲/欠载恢复。本地 SFU 冒烟通过。
- **AMF 码率控制**：`-usage lowlatency` 替代 `ultralowlatency` 后，合成测试由超标约 12%–14% 收敛到目标 -1.1%～-0.7%；见验证文档。
- **构建与打包**：一条命令离线构建 `SoundCore.exe`、`SoundIsle.exe`、`LoopbackCapture.exe` 并生成 19 文件便携包（含 `Update-SoundIsle.ps1`）、安装/卸载脚本、校验和与构建报告。Go 依赖已 vendor，`GOPROXY=off` 可重复离线构建。
- **原生观看端大关键帧修复（rc.6）**：Pion `samplebuilder` 的包上限从 96 提高到 2048，修复 1080p 关键帧超过 96 个 RTP 包时被截断造成的发黑/花屏；回归测试用 151 包大帧验证。新增默认关闭的本机观看诊断（`VIDEO-DIAG` 标记或 `SOUNDISLE_VIDEO_LOG=1`），记录延迟、队列、丢帧和解码错误，不录屏、不上传。
- **混音软限幅（rc.7）**：多路远端语音改为浮点混音 + −6dBFS 阈值软限幅（C1 tanh，上限 0.98），替换 `clamp16` 硬削波；`audioMix.busStats()` 输出 Peak/RMS/LimitedSamples/HardClip。8 路×200% 实测最终 Peak=0.98001、HardClip=0。
- **麦克风发射链（rc.7）**：AEC/NS → 70Hz 高通 → 预增益 0–400%（默认 100%）→ −18dBFS/3:1 软膝压缩 → 0.9 上限软限幅 → 原静音门 → Opus；耳返仍 raw/3 旁路；统计 Peak/受限/削波/压缩量。
- **回声消除/降噪（rc.7）**：接入纯 Go `go-speexdsp v0.2.0`（SpeexDSP 1.2.1 AEC + NS + 残余回声抑制，AGC 默认关；**不是 WebRTC AEC3/AGC2**）；输出参考缓冲补偿 80ms，300ms 自适应滤波；合成测试 ERLE 约 38dB、无回声近端相关度 0.974；AEC+NS 约 1.3–1.5% 单核。真实房间效果未验收。
- **FEC/DTX（rc.8）**：真实 libopus 1.6.1 测试中，单包丢失时 FEC 恢复帧 MSE 为 PLC 的 17.0%（有 LBRR 的 84 个位置相关度 0.930 vs 0.691）；下一包只播一次、解码顺序正确；语音 DTX 静音平均 4.67 B/帧（语音 74.5 B/帧），100/100 帧经自适应抖动正常播放、0 PLC；系统声音仍 96kbps 非 DTX。详见 [rc.8 FEC/DTX 记录](docs/native-audio-rc8-fec-dtx-20261230.md)。
- **设备路由自动恢复（rc.9，WinMM-only）**：每 500ms 只读查询 `DRVM_MAPPER_PREFERRED_GET` 并把首选设备号映射到稳定 endpoint；默认输出/默认麦克风变化自动释放旧设备并重开；输出写入失败或队列 ≥1.5s 无进展回收，输入无 `WHDR_DONE` >1.2s 或 `waveInAddBuffer` 失败在保留开麦意图下重开；退避 250/500/1000/2000ms（首帧/首块成功才清零）；5s 空闲释放、8 缓冲/4 在途/40ms 预缓冲、AEC 80ms、抖动 60–140ms 不变。显式设备 endpoint 为空/变化时回退系统默认并提示，不自动切回；每次输出释放清空 AEC 参考环，输入重开重建 micChain/AEC/encoder 并保留设置与 PTT。UI 区分“正在开启…”与“暂不可用，等待设备…”，通话中可直接切换麦克风/扬声器。详见 [rc.9 设备恢复记录](docs/native-audio-rc9-device-recovery-20261230.md)。
- **可选 SpeexDSP AGC（rc.10，实验，默认关）**：设置面板新增“自动增益 AGC（实验，默认关）”；关闭时路径与 rc.9 一致（合成测试增益 0.000 dB、稳态漂移 0.24 dB）；开启后 3 s 合成安静语音 AGC 增益 8.59 dB、稳态电平相对关闭 +8.54 dB。AGC 位于 AEC/NS 之后、高通/预增益/压缩/限幅之前，仅作用于麦克风发送链；开麦中可实时切换（只重建预处理器、不重建编码器/AEC），设备自动重开后保持勾选；可能抬高底噪/泵动，真实麦克风效果未验收。详见 [rc.10 AGC 记录](docs/native-audio-rc10-agc-20261230.md)。
- **设备列表热刷新与稳定选择（rc.11）**：主循环约每 2 秒只读枚举 WinMM 设备；名称或稳定 endpoint 键变化时重发 `devices`（新增可选 `inputKeys/outputKeys`，旧 `inputs/outputs` 不变）。C# 清空并重建下拉框，按上一次 endpoint 键保留当前显式选择；设备消失时回到“系统默认设备”并发送 -1 切到默认；旧 core 无键时保留旧序号。修复 H6 的 `Items.AddRange` 重复追加/强制归零，并与 rc.9 的 500 ms 路由恢复协作。真实热插拔界面尚未验收。详见 [rc.11 设备列表刷新记录](docs/native-audio-rc11-device-list-refresh-20261230.md)。
- **显式“重试设备”动作（rc.12）**：设置面板标题行新增“重试设备”按钮；点击先 Apply 当前设置再发 `retryRoute`，核心令 `inputRetry/outputRetry` 代际各 +1。两个引擎仅在代际变化时 `forceRetry`：清除 fallback/失败/退避、释放当前句柄，并在下一次可播放/采集时重新解析并打开当前选择；成功后首帧/首块提示“已切换到所选…/系统默认…”，仍不可用则走既有回退/等待。正常 500 ms 轮询仍不自动切回；同值重选本身仍不触发，可用按钮替代。详见 [rc.12 重试设备记录](docs/native-audio-rc12-device-retry-20261230.md)。
- **设备意图保留与重试身份校验（rc.13）**：C# 记住上次明确选择的稳定 endpoint 键（pendingInKey/pendingOutKey，仅 `ep:`）；设备消失、列表刷新回默认时不丢意图；设备重现后点“重试设备”先选回该设备再重试（仍不自动切回；旧 core/idx: 键除外）。引擎在 fallback/forceRetry 期间保留 `selEndpoint`，重试仅接受当前序号仍映射到记忆 endpoint 的显式设备；若序号被其他设备复用则拒绝并再次回退默认（避免误开/误采）。列表只对 `ep:` 键跨刷新匹配；跟随 fallback 默认时就地采纳不重开；空闲输出重试不延迟提示；点击重试立即提示“已请求重试所选设备”。详见 [rc.13 记录](docs/native-audio-rc13-device-intent-safety-20261230.md)。
- **验证加强（rc.14，无音频行为变化）**：C# 设备列表选择/pending 意图/重试目标抽为纯函数 `native/DeviceRouting.cs`，`SoundIsle.cs` 调用它；新增无窗口 C# 控制台测试 `qa/DeviceRoutingTests.cs`（**39 项检查全部通过**，运行器 `qa/test_device_routing.py`）。新增 Go JSON 协议解码测试（C# 实际小写字段 `agc`/`retryRoute` → `op` → `handle`）与 AGC 全发送链测量：安静语音 AGC 开 vs 关 **+8.54 dB**，纯噪声 **+10.79 dB**（无削波），量化了 AGC 收益与底噪代价。Go 顶层测试 **190 个**。详见 [rc.14 记录](docs/native-audio-rc14-verification-hardening-20261230.md)。
- **独立共享声音音量与静音（rc.15，已批准缺口）**：每成员、每音轨类型独立播放增益（`kind:"mic"` 语音 / `kind:"sound"` 共享声音，各 0–200%、默认 100%）；共享声音独立静音只把该成员 `sound` 轨置 0（保留画面、语音不受影响；全局闭耳仍同时静音两者、耳返不变）。协议：`{"t":"volume","id","kind","volume"}` 与新增 `{"t":"mute","id","kind","muted"}`；旧 `{t:"volume",id,volume}`（无 kind）仍按语音；确认事件保留旧 `value` 并追加 `kind/volume/muted`。C# 成员区新增「共享声音」按钮/对话框（滑杆 0–200% +「静音共享声音（保留画面）」+ 保存/取消，按成员记忆，取消静音恢复之前音量，仅对正在共享的成员启用），成员列表显示“共享声音 N%/静音”；原「成员音量」对话框行为不变，只改为显式发送 `kind:"mic"`。纯逻辑在 `native/VolumeRouting.cs`，无窗口 C# 测试 **120 项通过**；Go 新增 **11 个顶层测试**（真实 `audioMix` PCM 帧的独立增益/静音/夹紧/软限幅/闭耳/耳返、按 kind 协议状态、C# JSON 解码、确认事件、离线/离开清理、并发），Go 顶层测试共 **201 个**。`--simulate` 仍不经过混音器（未改），混音由 PCM 帧单测直接验证。详见 [rc.15 记录](docs/native-audio-rc15-shared-sound-volume-20270101.md) 与 [路线图/发布说明](docs/native-roadmap-release-notes-20270101.md)。
- **测试专用 fake device/engine 注入与 NATIVE-SOAK-30M（phase 4b）**：生产代码只增加 nil 默认的只读遥测/测试钩子（`outputHooks.telemetry`、`captureHooks.observe`、`audioMix.testHooks`、`recordHooks.observe`），成品二进制无 fake 模式/测试 CLI/测试环境变量，默认值/策略不变。新增 `app/audio_soak_*_test.go`（`SOUNDISLE_SOAK_SECONDS` 门控，默认 skip）用 fake 实时 waveOut/waveIn 驱动真实 `audioMix.run`/`outputEngine`/`playoutGovernor`/`record`/`inputEngine`/`micChain`/AEC(AGC 关)/libopus 与真实 Opus 环回源；注入 14 项故障（写失败、队列卡死、默认设备消失/切换、显式 fallback、打开退避、AddBuffer 失败、无 DONE、麦克风/耳返消失、欠载/prebuffer、源停顿、积压突发、5 秒空闲释放），在 fake sink 实际 PCM 上以 500/750/1600 Hz 频带功率比验证 `mic`/`sound` 独立增益与静音、全局 deaf、耳返（如 mic200/sound50 = 4.0/0.25/1.0，静音 = 0，deaf 下耳返仍 1.0），HardClip=0、队列/缓冲有界、goroutine 关停后仅余常驻 `audioMix.run`。新增 `qa/native_soak.py`：`--fake-only` 离线验证；完整模式在独占窗口并行运行 2× `SoundCore --simulate`（本地 SFU，仅 mic，不启动 LoopbackCapture）与 fake-engine 实时 soak，采样进程 RSS/句柄/CPU、SFU `/stats`（脱敏）、事件/RTP 增长与清理/端口复核。离线短验证 120s/60s、900s 完整模式与 driver fake-only 均 PASS；**clean NATIVE-SOAK-30M（HEAD `13063fb`，本地 00:32:10–01:02:14）PASS**：1800s 内 SFU 2 客户端/2 mic 源/2 outputs 稳定、RTP in/out 各 +180,000 包、queueDrops/dropped/lost=0、goroutines 109；fake-engine 14/14 故障、181 频带检查 0 失败、88,137 帧、HardClip=0；进程 181/181 存活；clean gate 完整无限制 Go **205** 测试、C# **120/39**、mic-only SFU smoke **3 功能 PASS + 1 显式 skip**（系统声音采集未验证）。结果、证据与未验证边界见 [rc.15 soak 记录](docs/native-soak-rc15-20270101.md) 与 `qa/evidence/audio-native-soak-20270101/`。
- **本地链路验证**：Go 单测、真实 loopback helper 集成测试、真实 gdigrab 窗口测试、两路 headless SoundCore + 本地 SFU 的麦克风/系统声音冒烟，以及真实 1080p60 共享下的原生观看观察均完成；详细数据见 [原生语音/视频修复记录](docs/native-audio-video-fixes-20261230.md)。

尚未完成、下一轮优先：

- **原生端自动采集策略尚未迁移**：当前窗口/整屏共享是手动选档和固定目标 fps；尚未实现网页端的“40fps 底线、低采集时降采集分辨率、稳定后逐级恢复、25 秒切换冷却”。原生 1080p 遇到采集/编码不足时目前不会自动降到 720p，需要先手选档位。
- **90fps 档目前不可用**：合成窗口自身能画 90fps，但本机 gdigrab + x264 只到约 71–73fps；仍保留为实验档，待 WGC 或更优采集路径再验收。
- **真实游戏/真实通话尚未验收**：本机三角洲和魔兽安装不完整；系统声音用 `SoundCore.exe` 替身进程验证了进程排除，尚未在真实双人通话中验证回声排除。
- **设备恢复尚未真机动态验收（rc.9）**：已实现并通过假后端状态机测试 + 本机只读 WinMM 查询，但默认输出/麦克风切换、USB/蓝牙拔插、真实 `WHDR_DONE/WHDR_INQUEUE` 异常与真实 AEC 切换瞬态仍需 D1–D8 真机清单；WASAPI、设备列表刷新/稳定 endpoint 选择（H6）与端到端立体声未做。
- **AGC 真实听感未验收（rc.10）**：AGC 为默认关闭的实验选项；真实麦克风/房间中的底噪、泵动、呼吸/键盘声放大与实时切换瞬态未测；勾选不跨应用重启持久化。需真实耳机/麦克风对比后再决定是否默认开启。
- **设备列表真机验收未做（rc.11）**：Go 快照/变化检测与只读设备列表测试、C# 编译已通过，但真实 USB/蓝牙插拔时的界面刷新、序号移动选择保持、设置面板打开时刷新及 2 s 列表与 500 ms 路由轮询的竞态未真机验收；C# 选择逻辑只经编译/静态检查。
- **“重试设备”真机验收未做（rc.12–rc.14）**：输出/输入 `forceRetry`、序号复用拒绝、列表重置后恢复、fallback 默认就地采纳有假设备+合成时钟测试；C# 设备选择/意图/重试目标的纯逻辑现有 39 项 C# 测试（无窗口/无设备），但 WinForms 事件绑定、控件与真实点击仍未验收。真实“拔出>2s→列表回默认→插回→重试一键选回”、序号复用、退避中重试、仍不可用提示、耳返重试与按钮界面观感未真机验收。
- **共享声音音量/静音真机与听感未验收（rc.15）**：Go 混音（真实 PCM 帧单测）、协议解码/状态、C# 纯逻辑（120 项）与离线构建已通过；fake-engine 实时 soak（真实混音/播控/路由路径 + fake 设备）与 `NATIVE-SOAK-30M`（2× `--simulate` 本地 SFU + fake-engine 并行）已在 clean HEAD `13063fb` 上通过（30 分钟窗口、无掉线/无丢失/无 HardClip、清理后端口 free；见 [rc.15 soak 记录](docs/native-soak-rc15-20270101.md)）；但 WinForms 新按钮/对话框的真实点击、成员徽标渲染/截断、三按钮行布局、真实双人通话中「静音共享声音仍看画面 / 取消恢复音量 / 与语音独立 / 全局闭耳同时静音」的主观听感，以及真实系统声音采集 + 音量调节链路均**未验收**；含共享声音的本地 SFU 冒烟仍待无通话窗口补跑。状态仅本次会话记忆（离线/离开清空）；**新 UI + 旧 core 混装会把 `kind:"sound"` 当语音音量，必须同包**；`kind:"mic"` 静音仅协议/核心支持，C# 无对应 UI。
- **原生观看端 1080p60**：大关键帧截断已修复并通过本机实看；但“2 秒以上延迟”在本机诊断中未复现，仍需在高动态真实游戏、不同网络和不同发送端下继续验证。网页端语音卡顿属于独立的网页/发送端问题，不受原生端修复影响。
- **rc.17 界面与图片聊天**：Go 图片中继/桥接测试、Go 全量测试、C# 图片压缩/分片/重组/缓存 264 项测试、本地 SFU 上两个无头 SoundCore 真实进程 E2E 10/10、真实 rc.16→rc.17 补丁应用（19 文件校验、`.team` 与未知文件保留）及界面快照均通过；但 WinForms 图片选择对话框、Ctrl+V 粘贴、点击查看大图/系统查看器、真实双人图片收发、弱网/大图、网页 v18 显示图片（当前忽略图片消息）未做真人验收；新布局按钮的真实点击流程也未真人验收（仅截图 + 代码审查）。图片转发需 rc.17 服务端（旧服务端忽略 `img`，rc.17 客户端发送后仅本机可见）；离线/后加入成员不会收到历史图片。
- **rc.18 Oopz 风格界面、更新组件与聊天记录**：用真实窗口截图验证了离线、房间（成员卡片/聊天/在线列表）、设置和从预置本机缓存恢复聊天记录（`qa/evidence/native-rc18-20270102/ui-oopz-*.png`）；聊天记录离线存储测试 23/23；Go `--fetch` 11 项、`UpdateClient` 18 项、公网主源最终更新检查/补丁下载 6/6（`live-verify-rc18.json`）与真实 rc.17→rc.18 补丁应用均通过。**未做**真人点击加入/切频道/成员卡片按钮/图片选择等新界面流程；聊天记录是预置缓存启动验证，未做真人发送→重启流程；共享/观看画面仍在独立窗口，未嵌入成员卡片；界面为 Oopz 风格 WinForms 实现，不是像素级复制，未使用 Oopz Logo/图标/素材，也不包含 Oopz 社区/好友/私信/会员/播放伴奏等功能；真实应用内更新整链路（点击确认→退出→替换→重启）仍未做真人验收。聊天记录仅本机明文保存、不跨设备同步；rc.17 及更早版本在部分 Windows 网络下“检查更新”仍可能报主源连接关闭/备用源超时，需手动安装 rc.18 一次。
- NVENC、Intel QSV、Windows 10、真实安装器的 HKCU 卸载项/设置应用、代码签名：本机无对应硬件或按约束未执行。

完整结果与证据见 [MVP 验证记录](docs/mvp-verification-20261230.md)、[原生语音/视频修复记录](docs/native-audio-video-fixes-20261230.md)、[原生音频质量 rc.7 记录](docs/native-audio-quality-rc7-20261230.md)、[rc.8 FEC/DTX 记录](docs/native-audio-rc8-fec-dtx-20261230.md)、[rc.9 设备恢复记录](docs/native-audio-rc9-device-recovery-20261230.md)、[rc.10 AGC 记录](docs/native-audio-rc10-agc-20261230.md)、[rc.11 设备列表刷新记录](docs/native-audio-rc11-device-list-refresh-20261230.md)、[rc.12 重试设备记录](docs/native-audio-rc12-device-retry-20261230.md)、[rc.13 设备意图/重试安全记录](docs/native-audio-rc13-device-intent-safety-20261230.md)、[rc.14 验证加强记录](docs/native-audio-rc14-verification-hardening-20261230.md) 与 [rc.15 独立共享声音音量记录](docs/native-audio-rc15-shared-sound-volume-20270101.md)。

## 交付包与构建

当前候选版本：`0.2.0-rc.18`（Oopz 风格界面 + 更新组件修复 + 聊天记录本地缓存；服务端二进制仍为 rc.17，未改变/未重启）。本次已完成完整构建、独立包审计与测试：

- `release/SoundIsle-Windows-x64-portable-0.2.0-rc.18.zip`（87,719,641 字节，SHA-256 `b3d0a90f094dd5cf4f0fc5240f7c82f6d345c35fe3bf1d4fd6900d12adece73f`）
- 构建报告源码树 SHA-256 `6c9f486c6f6ccd05ef1f17412c5de187e4e10fa7b27717ccfab86642118b40ed`；`SoundCore.exe` 14,286,336 字节 `c16ebff5…`；`SoundIsle.exe` 139,776 字节 `937eaa3f…`；`LoopbackCapture.exe` 48,128 字节 `19cce05e…`；`verify_package.py` 19 文件 `ok:true`（`qa/evidence/native-rc18-20270102/final-package-verify.json`）。
- 解压后顶层 `SoundIsle/`，含三个可执行文件、FFmpeg/FFplay、libopus、许可证、使用说明、安装/卸载脚本与 `Update-SoundIsle.ps1`。**不包含任何 `.team`**；把房主提供的 `SoundIsle.team` 放到解压目录后再启动。本机已用最终包覆盖安装（保留房主 `.team`）；桌面队友包 `SoundIsle-rc18-队友包.zip`（87,723,966 B，SHA-256 `fad54a18…`）含队友身份 `.team` 与 19 个逐字节一致的包文件。
- 自动更新清单 `native-update.json`（7,867 B，SHA-256 `8d59a1152d7cfbdbeab685c35cd3c3a96febc30e655062510cb0257cd2321d68`，`publishedAt=2027-01-02T14:37:16Z`）；含 1 个增量补丁 `SoundIsle-patch-0.2.0-rc.17-to-0.2.0-rc.18.zip`（5,920,303 B，SHA-256 `658603d0f269296101ecee7587df5ce96d58474f1b829c13e331558e7fe7a78b`，改 8 个文件：`BUILD-INFO.json`、`LoopbackCapture.exe`、`SHA256SUMS`、`SoundCore.exe`、`SoundIsle.exe`、`VERSION`、`使用说明.txt`、`安装与卸载.txt`）。主清单与补丁放服务器主源，完整包只放 GitHub Release；GitHub 备用清单同源。
- **上线状态（2027-01-02 22:42–22:49 CST）**：主清单与增量补丁已安装到 `/var/www/wwryuyin.online/updates/native/`，服务器端 SHA-256 与本地一致；`soundisle-pc` 保持 active，**服务端二进制未变、未重启**。公网实测（Go helper）：主清单 7,867 B / `8d59a115…`，主源补丁 5,920,303 B / `658603d0…`。以 `0.2.0-rc.17` 视角走真实 `UpdateClient` 已完成主源检查、选中补丁并下载校验通过（6/6 PASS，`live-verify-rc18.json`）；禁用 helper 的负对照仍复现“主源 基础连接已经关闭…”错误。GitHub Release `native-0.2.0-rc.18` 已发布为普通 Release/latest（三资产 digest 与备用清单/补丁下载均校验通过，`github-release-rc18.json`）。详见 [rc.18 界面、更新修复与聊天记录记录](docs/native-rc18-oopz-ui-update-fetch-20270102.md)。

在 `native-app` 下离线构建（约 15 秒，要求 Go 1.27.5、.NET Framework 4.x csc；FFmpeg/libopus 放在 `native/runtime`）：

```powershell
python -X utf8 native/build_native.py --tests
```

产物在 `qa/dist/`；版本见 `qa/VERSION`。`native/runtime`、`qa/dist`、`qa/capture/results` 和音频原型输出不提交 Git；`SoundCore.exe` 两次构建字节一致，`SoundIsle.exe`/`LoopbackCapture.exe` 因 .NET 4.x csc 非确定性构建每次哈希可能不同，以构建报告的源码树哈希和逐文件 SHA256 为准。构建、安装、卸载和回退细节见 [构建与打包说明](docs/build-and-package.md)。

## 本机限制

- 当前只有 Windows 11、AMD RX 7900 XT；无 NVIDIA/Intel 硬件、无 Windows 10、无完整游戏。
- 60fps 窗口采集在合成 640×360 窗口上接近 60fps；真实 1080p 高动态游戏窗口未验证。
- 系统声音当前仅 Win11（Build 20348+）；Win10 禁用且提示。真实通话回声/真实扬声器外放、真实音频设备切换、蓝牙与真机 30 分钟长稳未验证；clean fake 设备/引擎 30 分钟实时 soak 与本地 SFU `--simulate`（仅 mic）30 分钟长稳已 PASS（见 [rc.15 soak 记录](docs/native-soak-rc15-20270101.md)），两者不等价于真实设备/听感。
- 原生自动降采集分辨率/恢复尚未实现；40fps 底线与切换频率策略仍只存在于网页端。
- 远端语音缓冲为自适应 60–140ms，另有约 40ms 预缓冲；麦克风新增 AEC preprocess 约 20ms 固有延迟。真实双人通话的可懂度、回声消除、设备延迟对齐与长稳仍需现场验收。
- 系统声音仍为 48kHz 单声道平均降混 + 单声道输出；立体声端到端受现有 SFU/SDP 限制；WASAPI 事件驱动未实现；蓝牙/USB 自动恢复（WinMM 轮询）已在 rc.9 实现但尚待真机动态验收。
- **设备路由残余风险（rc.9/rc.11/rc.12/rc.13）**：默认切换为约 500ms 轮询而非即时事件，可能约 0.5–1s 延迟；设备列表约 2s 刷新（仍非即时），显式选择仍以 WinMM 序号发给核心；列表只对 `ep:` 键跨刷新保持，`idx:` 回退键不跨列表保持（回默认）；旧 UI + 新 core 混装仍会重复追加（需同包）；显式回退后不自动切回，可点“重试设备”或重新选择（同值重选本身仍不触发）；设备消失后列表回默认时记住上次显式 endpoint，设备重现后按钮可一键选回；重试拒绝打开序号被复用的其他设备；若映射有效但 open/写入/采集仍失败，重试按显式设备退避、不会自动回退默认，期间可能无声；按钮在输入未运行时只发请求，输出空闲时不立即打开。真机 USB/蓝牙拔插、默认切换与 30 分钟长稳仍待验收。评估见 [设备路由与 WASAPI 评估](docs/native-device-routing-evaluation-20261230.md)，rc.9/rc.11–rc.13 验收清单见对应记录。
- **AGC（rc.10）**：默认关，避免与手动增益/压缩/限幅叠加泵动；开启后可能抬高底噪；合成数值不代表真实麦克风/房间听感；勾选不跨重启保存；旧 core 会忽略 `agc`，需同包使用。
- **共享声音音量/静音（rc.15）**：仅对「正在共享」的成员启用「共享声音」按钮；状态按成员仅在本次会话记忆（离线/离开/重新加入恢复 100%、未静音）；全局「关闭声音」仍同时静音语音与共享声音；成员徽标较长时可能被省略号截断（未真机确认）；真实界面点击/布局与真实听感未验收；新 UI + 旧 core 混装不安全（共享声音音量会被旧 core 当语音），必须同包；`kind:"mic"` 静音无 C# UI；静音在下一 20ms 混音帧生效（已缓冲帧以 0 增益消费，保持时序），未测真实切换瞬态。
- FEC/DTX 实测为确定性合成语音/模拟单丢包，真实网络丢包与真实通话听感未验收；完整系统声音 SFU 冒烟在 rc.8–rc.14 因活跃通话按隐私约束跳过（rc.7 完整 7/7；rc.14 未改系统声音路径），后续无通话时补跑。QA 完整模式会采到其他应用音频，已补 WARNING/隐私说明（`--mic-only` 才适合通话活跃时）。

## 相关文档

- [MVP 验证记录](docs/mvp-verification-20261230.md)
- [原生语音/视频修复记录](docs/native-audio-video-fixes-20261230.md)
- [原生音频质量 rc.7 记录](docs/native-audio-quality-rc7-20261230.md)
- [原生音频 rc.8 FEC/DTX 记录](docs/native-audio-rc8-fec-dtx-20261230.md)
- [原生音频 rc.9 设备恢复记录](docs/native-audio-rc9-device-recovery-20261230.md)
- [原生音频 rc.10 AGC 记录](docs/native-audio-rc10-agc-20261230.md)
- [原生音频 rc.11 设备列表刷新记录](docs/native-audio-rc11-device-list-refresh-20261230.md)
- [原生音频 rc.12 重试设备记录](docs/native-audio-rc12-device-retry-20261230.md)
- [原生音频 rc.13 设备意图/重试安全记录](docs/native-audio-rc13-device-intent-safety-20261230.md)
- [原生音频 rc.14 验证加强记录](docs/native-audio-rc14-verification-hardening-20261230.md)
- [原生音频 rc.15 独立共享声音音量记录](docs/native-audio-rc15-shared-sound-volume-20270101.md)
- [原生 rc.15 fake device/engine soak 与 NATIVE-SOAK-30M 记录](docs/native-soak-rc15-20270101.md)
- [原生 rc.18 Oopz 风格界面、更新组件修复与聊天记录记录](docs/native-rc18-oopz-ui-update-fetch-20270102.md)
- [原生路线图与发布说明（2027-01-01）](docs/native-roadmap-release-notes-20270101.md)
- [原生 rc.14 真机验收清单](docs/native-rc14-real-device-acceptance-20270101.md)
- [原生设备路由与 WASAPI 评估](docs/native-device-routing-evaluation-20261230.md)
- [系统共享声音原型记录](docs/system-audio-spike.md)
- [构建与打包说明](docs/build-and-package.md)
- [QA 与窗口采集工具](qa/README.md)
- [网页端共享策略与限制](../docs/optimization-audit.md)
- [历史执行说明](../docs/native-capture-agent-brief.md)（其中“通过 Chrome 打开本地界面、同步 app/web”的描述已过时，以本 README 和实际代码为准）
