# 音岛 SoundIsle 网页客户端（wwryuyin.online）

当前线上网页版的源代码镜像，包含音频修复、音量调整与屏幕共享质量优化记录；**当前线上为 `web-v17-diagnostics1`（`20270101-diagnostics1`，2027-01-01 16:26 北京时间上线）**，在 v16 的统一远端音频路由与 5 人全开麦修复之上只增加内置 RTP/运行态诊断和 JSON 导出，音频行为不变。线上地址：<https://wwryuyin.online>。

> **网页音频诊断版（已上线）：`web-v17-diagnostics1` — 只增加诊断，不改声音。** 分支 `test/web-audio-v17`，标签 `web-v17-diagnostics1`；2027-01-01 16:26（北京时间）已通过 Workbench 带备份上线，部署前备份为 `/root/wwryuyin.online.before-web-v17-diagnostics1-20270101-162646`。它在 v16 上新增内置 RTP 指标（`packetsLost/jitter/jitterBufferDelay/concealedSamples/audioLevel/bytesSent/bytesReceived` 等）、AudioContext/route/audio 元素暂停统计、只读本机路由实测信号与“导出诊断”JSON；**音频路由、单 MediaStreamSource、Analyser 复用、输入链、独立音量/静音、SFU、码率与 UDP 缓冲区均未改**。Node **61/61**、真实无头 Chrome **12 组 455/455 + 安全 14/14**、发布包本地真实 SFU 五客户端 **22/22** 通过。测试确认版本改为“**网页音频诊断版 v17-diagnostics1**”；若仍显示 v16-fix1，请关闭旧页面后 `Ctrl+F5`。详见 [v17 诊断报告](docs/web-v17-diagnostics-report-20270101.md) 与 [5 人测试/诊断采集指引](docs/web-v17-five-person-test-guide-20270101.md)。
>
> **前序已上线：`web-v16-audio-fix1` — 5 人全开麦语音卡顿修复，仍作为回退版本保留。** 分支 `test/web-audio-v16`，标签 `web-v16-audio-fix1`；2027-01-01 15:25 上线，备份 `/root/wwryuyin.online.before-web-v16-audio-fix1-20270101-152533`。v16 保留统一远端音频路由（`MediaStreamAudioSourceNode → 每路 Gain → 总线 → DynamicsCompressor → WaveShaper 安全限幅 → 单个输出 AudioContext → 统一 setSinkId`，常驻 muted `<audio>` 仅作 Chrome 解码锚点），修复 v14/v15-beta1 每条远端 mic 额外新建 `speechMeter` `MediaStreamSource`（v14 对 >100% 音量还叠加 `createMediaElementSource`）导致的 5 人全开麦断续/机器人音；说话高亮改为复用路由/输入节点上的 Analyser。Node **60/60**、Chrome **12 组 446/446 + 安全 14/14** 通过；详见 [v16 修复报告](docs/web-audio-v16-stutter-fix-report-20261231.md)。v17 未重新部署 v16，也未改动其标签/分支。
>
> 下面“修复一/二/三”等章节描述的是历史 v14 行为；最新状态以 v17 报告为准。好版本基线标签：`web-v14-good-20261230`（网页 v14）、`native-rc6-good-20261230`（原生 rc.6）、`good-20261230`（整体）。
>
## 修复一：部分用户听不到其他用户

线上的“人声增强”会先把远端 WebRTC 音频轨道接到 `AudioContext`，再通过 `MediaStreamAudioDestinationNode` 生成新流交给 `<audio>` 播放。部分浏览器或设备在这种二次转流下会出现连接正常、音量指示有变化，但实际没有声音；旧代码只对 `NotSupportedError` 回退，覆盖不到静音或上下文挂起。

现在的处理：

- **远端语音直接播放原始 WebRTC 轨道**：`<audio>.srcObject = new MediaStream([t])`，不再经过远端 Web Audio 增强节点；共享声音同样直连。
- 移除未真正生效的“人声增强”设置及其旧 `localStorage.voiceEnhance` 逻辑，避免把失效链路作为默认路径。
- 浏览器拦截自动播放时，显示醒目的 **“开启声音”** 按钮并提示原因；下一次鼠标点击或按键会自动恢复全部远端音频。无声时也会明确提示，而不是静默失败。
- 保存的扬声器不可用时自动清空选择并切回系统默认输出。
- 关闭“声音已关”时改用同样的受保护播放入口。
- 样式使用 `?v=20261229-audio-fix1`；脚本后续已随共享优化升级到当前自动恢复版 `?v=20261230-share-quality8`，避免用户继续使用旧缓存。

本次只改了前端静态文件，没有重启 Nginx 或音岛后端。部署前已将原站备份到服务器 `/root/wwryuyin.online.before-audiofix-20261229-014528`，临时部署公钥已移除。

## 修复二：开麦时保留远端语音和屏幕共享声音

远端语音（`mic`）和共享画面声音（`sound`）各自使用独立的 `<audio>` 元素。查看共享时打开或切换本机麦克风，会改变系统音频采集路由，部分浏览器/设备可能同时暂停正在播放的远端共享音频；原代码没有对这种外部暂停做恢复。

现在的处理：

- 每个远端音频元素保留独立对象、独立音量、独立静音状态，开麦不会重建、替换或清空共享声音元素。
- 为远端音频增加 `onpause` 自愈：只要元素仍在页面中、仍有音频流且未被用户静音，被浏览器意外暂停后会自动重新播放。
- 启动或切换本机麦克风后立即执行一次 `resumeRemotePlayback()`，并在 350ms、1200ms 后再次确认，恢复被音频路由切换打断的远端语音与共享声音。
- 共享声音静音按钮、共享音量滑条、“声音已关”以及成员独立音量逻辑保持不变。
- 服务端 v6 的 `state` 处理只更新说话者自己的麦克风/共享标记，不会因为观看者说话而清除观看者的 `watch` 或共享声源；本次无需修改后端。

部署前备份位于服务器 `/root/wwryuyin.online.before-shareaudio-20261229-020552`。更新的是 `app.js` 与 `index.html`，同样没有重启 Nginx 或音岛后端。

## 修复三：放宽音量范围并让默认值落在中点

旧版发送端输入最大只有 200%，接收端成员音量最高只能到 `<audio>.volume = 1`，双方都拉满时很多耳机/笔记本仍然偏小。现在四组音量统一为“中点是正常增益，右半段可继续增强”：

| 控件 | 范围 | 默认（中点） | 说明 |
|---|---|---|---|
| 设置 → 输入音量（发送端麦克风） | 0%–400% | **200%** | 工作线程增益从老版 1×/最大 2× 提升到默认 2×/最大 4×，继续使用原有软限幅避免数字削波 |
| 成员语音音量（接收端每人独立） | 0%–200% | **100%** | 中点仍走稳定的原始 `<audio>` 直连；超过 100% 才启用独立输出 `AudioContext` 的 `GainNode + DynamicsCompressor` 放大，最高 2× |
| 共享声音音量（每个共享画面独立） | 0%–200% | **100%** | 中点 1× 直连，最高 2×；静音按钮仍独立于语音 |
| 耳返音量（仅本机测试） | 0%–200% | **100%** | 默认从中点开始，最高 2× |

- 发送端默认增益是旧默认的 2 倍、最大值是旧最大值 2 倍；接收端额外提供最高 2 倍数字放大。双方都拉满时理论增益最高约为旧版最大组合的 4 倍（发送 4×、接收 2×，经限幅器处理）。
- 新设置使用 `siVolumeV2`、`siScreenVolumeV2` 存储，缺少或损坏时回落默认中点，不被旧版保存的最大值或空值误导。成员音量每场会话重置为默认 100%。
- 接收端增益使用单独的 `outputCtx`，不复用本机麦克风处理的 `ctx`；默认中点不创建该路由，避免把此前已修复的无声问题带回来。
- `resumeRemotePlayback()` 在开麦后多确认一次（1200ms），覆盖切换音频路由较慢的设备。若系统/蓝牙驱动在硬件层把通话音与媒体音互斥，网页无法混合硬件输出，仍建议使用默认/有线/USB 音频设备。

部署前备份位于服务器 `/root/wwryuyin.online.before-volume-fix-20261229-021704`。更新 `app.js` 和 `index.html`，`nginx`、音岛后端和监控保持 active，没有重启。

## 优化四：屏幕共享场景、码率与多人观看带宽保护

旧版用帧率决定内容类型：`f>=60` 一律设为 `motion`，30fps 一律设为 `detail`。所以 60/90 帧共享文档、代码时，WebRTC 会更倾向保运动、牺牲文字细节；反过来 30 帧游戏也被当成静态内容。本轮先把内容类型与帧率解耦；首版尝试过上调码率，但上线后用户反馈共享变卡，码率已回退，详见后面的热修复记录。

本次改为“共享场景”和“分辨率/帧率”分开选择，预设按钮只负责同时填入推荐组合：

| 快捷预设 | 场景 | 分辨率/帧率 | 视频码率 | 编码取舍 |
|---|---|---|---:|---|
| 游戏 | 游戏 / 视频 | 720p / 60 | 2.8 Mbps | `motion` + `maintain-framerate` |
| 高清游戏 | 游戏 / 视频 | 1080p / 60 | 4.5 Mbps | `motion` + `maintain-framerate` |
| 文字 / 文档 | 文字 / 文档 | 1080p / 30 | 3 Mbps | `detail` + `maintain-resolution` |

- 内容提示与降级偏好只由“共享场景”决定，与帧率解耦：文字场景即使手动选择 60/90 帧，仍使用 `detail` 和 `maintain-resolution`；游戏场景即使选择 30 帧，也使用 `motion` 和 `maintain-framerate`。文字场景禁用“自动降分辨率/清晰度保护”这组游戏逻辑，网络不足时让 WebRTC 先降帧率；游戏场景保留原有自适应降分辨率和清晰度保护。
- 码率维持此前稳定的预算：540p15 0.7 Mbps、720p30 1.5 Mbps、1080p30 3 Mbps、720p60 2.8 Mbps、1080p60 4.5 Mbps、720p90 4 Mbps、1080p90 7 Mbps。首版曾统一上调，但因卡顿已全部回退。
- 90fps 两档标记为“实验”。界面提示其需要 90Hz 以上显示器、硬件编码和稳定上行，同时保留实际采集/发送 fps 与受限原因统计。
- 以服务器约 200Mbps 带宽为约束，为单路共享设置约 150Mbps 的转发预算：实际发送码率还受 `min(档位码率, 自动降档后的上限, 150Mbps ÷ 观看人数)` 限制。当前只在观看人数较多、预算低于档位码率时生效：1080p90（7Mbps）在 20 人观看时仍为 7Mbps，22 人起开始受限，30 人观看时上限 5Mbps；默认 720p60 在 30 人时仍为 2.8Mbps，不受影响。观看人数变化会重新应用 sender 参数。该保护按单路共享估算，同时多路共享仍会叠加服务器总转发量。
- 共享统计继续显示实际分辨率、目标/采集/发送 fps 和编码限制原因，并补充“多人观看限码率”“自动降分辨率”等状态；鼠标悬停可查看编码器实现和当前场景。编码受限时提示降低帧率/分辨率。
- 旧用户只保存了 `quality`：新 `siShareScene` 默认按旧档位推断（≥60fps 为游戏，<60fps 为文字），保持升级前的 `motion/detail` 倾向；之后用户显式切换场景才会改变。
- 本轮不依赖显卡帧生成、不修改服务端转码。`app.js` 与 `performance.js` 都带 `?v=20261229-share-quality2`，避免新旧预设逻辑混用。

部署前备份位于 `/root/wwryuyin.online.before-share-quality-20261229-023238`。只更新 `app.js`、`performance.js`、`index.html`，`style.css` 未变；Nginx、音岛后端和监控保持 active，没有重启。

### 2026-12-29 晚间热修复：回退共享码率

首版上线后用户反馈共享屏幕明显变卡。当时服务器负载正常（约 0.16），最直接的嫌疑是码率上调（默认 720p60 2.8→4.5Mbps、1080p60 4.5→7Mbps、1080p90 7→10Mbps，其他档位也同步提高）；对上行有限或中间链路吃紧的用户，这会把带宽占满，反而造成丢包、卡顿和自动降帧。为优先恢复流畅度，已将七个档位全部回退到此前稳定值，保留场景解耦、内容提示、多人观看预算和诊断。

线上版本升级到 `share-quality2`，本次只更新 `app.js` 和 `index.html`（`performance.js` 内容未变，通过新查询参数刷新）。部署前备份位于 `/root/wwryuyin.online.before-lagfix-20261229-194300`。如果回退后仍卡顿，应继续按共享统计里的实际 fps、编码受限原因和观看人数定位，而不是继续加码率。

### 2026-12-29 晚间更新、12-30 调整：保目标帧率，只降采集分辨率（v12 → v13）

v9（`ec01875`，`share-quality5`）会在采集帧率持续不足时，自动把 1080p60/90 等档位降到 30 帧档。这等于静默修改用户选择的目标帧率，不可接受。v10（`e98b68a`）移除了自动降目标帧率，但只改了发送端的 `track.scaled`，没有真正重新申请采集约束；v11（`b117cbc`）补上了对采集轨调用 `applyConstraints`，但还没有区分静止画面，也没有恢复和防抖。v12（`share-quality6`）完成这组保帧规则；v13（`share-quality7`）保留保帧原则，把采集底线改为绝对 40fps，并显著放慢切换节奏。以下为 v13 当时规则，v14 的恢复策略已在下一节更新：

- **目标帧率固定**：高帧率共享不再自动修改档位、场景、`localStorage` 或目标 fps。游戏 60/90 帧档只会调整屏幕采集轨道的分辨率，观看端仍看到 60/90 帧目标。
- **运动门控**：只有实际编码码率达到 `max(120kbps, 档位码率 × 10%)`、画面确有持续发送活动时，低采集帧率才计入采集不足。静止画面或低运动画面不会仅因采集 fps 低而反复降分辨率。
- **只处理采集不足**：仅游戏/视频场景、目标 60/90 帧的屏幕共享生效；文字场景、带宽受限或已进入清晰度保护时不触发采集降分辨率，仍交给原有策略处理。
- **逐级降低采集分辨率**：采集达到或超过绝对 **40fps** 时不自动降低采集分辨率；低于 40fps 且画面有持续发送活动时，首次需连续 8 次统计才触发，二次降档（如 720p → 540p）需连续 12 次且距上次自动切换至少 25 秒。按 1080p → 720p → 540p 重新申请采集约束；请求保持目标帧率（60/90），先带 `min: 40` 尝试，不接受时去掉下限回退，`degradationPreference` 保持 `maintain-framerate`。
- **最低分辨率仍不足**：到 540p 后只提示“已保持目标帧率，当前采集源受限”，不继续降低分辨率，也不降目标帧率。
- **稳定后恢复（v13 当时）**：连续 50 次统计中发送达到目标约 88%、采集达到目标约 90% 且无编码限制，并且距上次切换至少 25 秒时，从 540p 逐级恢复 720p、目标分辨率，每次只恢复一档，并清除对应降级标记。v14 已改为按 40fps 底线判定并缩短到 20 次。
- **清晰度保护自动解除**：处于 `track.balance`（“清晰度保护”）时，若连续 10 次统计收到 `qualityLimitationReason` 不是 `bandwidth` 且采集值有效，则自动清除 `balance` 并重新应用发送参数。
- **防止反复升降（v13 当时）**：恢复尝试后若采集再次不足，会标记 `captureNoRecovery`，本次共享内不再自动恢复。v14 已移除该永久标记，改为 60 秒退避重试。
- **提示与诊断**：共享引导明确写着“采集长期低于 40 帧时会先降低采集分辨率（切换有冷却），不自动修改目标帧率。”；共享统计继续显示目标/采集/发送 fps、实际分辨率、受限原因、编码器和“优先保帧／自动降分辨率”状态。
- v13 不提高码率、不增加服务器转码、不启用显卡帧生成；线上仅更新 `site/app.js`、`site/index.html`，并同步回归测试与项目文档。

v13 相对 v12 的改变：采集底线由 `max(40, 目标帧率 × 80%)` 改为绝对 40fps；首次降档确认由连续约 4 次改为 8 次；新增二次降档 12 次、切换后 25 秒冷却、恢复 50 次和恢复冷却；新增清晰度保护自动解除。目标 60/90 帧、码率、场景、发送端 `maintain-framerate` 和防反复升降规则均未改变。

v12 线上部署于 2026-12-29 22:28:45（北京时间），部署前备份位于 `/root/wwryuyin.online.before-keepfps-20261229-222845`。v13 线上部署于 2026-12-30 04:21 左右（北京时间），部署前备份位于 `/root/wwryuyin.online.before-churn-20261230-042130`。两次都只替换 `app.js` 和 `index.html`，`performance.js`、`style.css` 内容未变；没有重启 Nginx 或音岛后端。

**v13 当时已知限制**：清晰度保护自动解除只在浏览器不再持续报告 `qualityLimitationReason='bandwidth'` 时生效。真实房间中曾出现上传约 0.07Mbps、318×178、采集/发送 7/3fps 并长期保持“带宽受限 · 清晰度保护”的状态；v13 仍需停止共享后重新共享，没有证明该锁死状态已被彻底修复。分辨率切换时观看端仍需等待新关键帧并重建解码器，仍可能出现短暂的解码 0fps 过渡；v13 只减少切换频率，尚未消除该过渡。

### 2026-12-30 早间更新：本机资源压力解除后自动恢复（v14）

线上反馈：本机做其他占用 CPU/GPU 的工作时，音岛采集和上传会受影响；停止这些工作后，采集仍可能长期停在低档，需要重新共享才恢复。核查发现 v13 有三个恢复锁点，并叠加 Chrome 的屏幕采集分辨率自适应卡死：

- **恢复条件与 40fps 底线矛盾**：v13 要求发送达到目标约 88%、采集达到目标约 90% 且无编码限制才恢复；60 帧档因此要采集、发送都达到约 54fps。若本机负载解除后停在小 40–53fps，虽然不再降档，却永远不会恢复。
- **永久锁死**：恢复一次后再次掉档会设置 `captureNoRecovery`；恢复请求临时失败也会永久停止尝试，直到手动重新应用设置或重新共享。
- **Chrome 自适应卡死**：CPU 或带宽压力后，Chrome 可能把屏幕采集/编码器卡在低分辨率。v13 只有在 `qualityLimitationReason` 不再是 `bandwidth` 时才解除清晰度保护；如果 Chrome 持续报告 `bandwidth`，就会一直停在低档。

v14 的处理：

- **按 40fps 底线恢复**：连续 20 次统计中采集 ≥40fps、发送 ≥`min(40, 采集 × 85%)`、`qualityLimitationReason='none'`，且距上次切换至少 25 秒时，从 540p 逐级恢复 720p、目标分辨率，每次只恢复一档。恢复样本数由 50 次缩短为 20 次，同时保留 25 秒切换冷却。
- **用退避重试代替永久锁死**：切换后再次掉档或恢复请求失败，60 秒后允许重新尝试；防抖由首次 8 次、二次 12 次低采集确认、25 秒切换冷却和 60 秒恢复退避共同承担，不再整场共享禁用恢复。
- **Chrome 分辨率卡死自动解卡**：对目标 60/90 帧的游戏/视频共享，当编码高度 ≤ 计划高度的 80%、原因为 `bandwidth`、持续 6 秒没有回升，并且满足“实际编码码率低于其目标码率的 80%”或“可用上行带宽 ≥ `max(1.5 × 目标码率, 1Mbps)`”时，把发送端 `degradationPreference` 从 `maintain-framerate` 切到 `balanced` 再切回 `maintain-framerate`，清除 Chrome 的适配限制。成功后清除 `balance`、重新应用发送参数，并保留 15 秒恢复窗口；同一发送端每 60 秒最多尝试一次。CPU 受限、实际用满目标码率且没有带宽余量、高度正常或正在自行回升时不会触发；切回失败也受 60 秒退避约束。
- **提示与诊断**：共享引导补充“资源恢复后会逐级恢复”，统计悬停说明“本机资源释放后会自动尝试恢复”。目标帧率、档位码率、共享场景和 40fps 采集底线保持不变。
- 本轮仍不修改服务端转发、不增加转码、不启用显卡帧生成，也没有重启后端。

在隔离的无头 Chrome 159.0.8154.113 本地测试（不连接生产房间）中复现了 Chrome 的分辨率卡死：1280×720 / 60fps 画布共享在新建连接后编码高度降到 320×180，`targetBitrate=600kbps`、实测发送约 585kbps（约 98% 目标，不能靠“未用满预算”判断），但 `availableOutgoingBitrate` 约为 1.2Mbps，`qualityLimitationReason=bandwidth`。按上述方式把降级偏好切到 `balanced` 再切回 `maintain-framerate` 后，约 3 秒内编码高度恢复到 1280×720，目标码率升到 2.5Mbps，限制原因变为 `none`。因此 v14 除了“未用满预算”外，也把“可用上行带宽明显高于当前目标码率”作为有带宽余量的解卡依据。该机制参考了 [Chrome 屏幕共享卡在低分辨率的公开复现与修复记录](https://github.com/rafaelcg/pqp/pull/829)；本项目的实现和验证均为独立完成，生产房间长时间 A/B 仍待确认。

线上部署于 2026-12-30 04:39 左右（北京时间），部署前备份位于 `/root/wwryuyin.online.before-recover-v8-20261230-043907`。本次只替换 `app.js` 和 `index.html`，`performance.js`、`style.css` 内容未变；没有重启 Nginx 或音岛后端。

**当前限制**：

- 自动解卡只处理 Chrome“有带宽余量但编码器/采集器被低分辨率适配锁住”的情况。若可用上行带宽本身持续很低，或编码器已经用满获得的目标码率而网络确实拥塞，看门狗会故意不触发，仍可能需要停止共享后重新共享；它不能修复真实网络拥塞。
- 40fps 底线针对“采集不足”触发的采集分辨率降档。浏览器报告 CPU 受限且发送明显落后时，原有发送端缩放/降码率逻辑仍可能生效，它不改变采集约束或目标帧率。
- 分辨率切换时观看端仍可能短暂显示解码 0fps；v14 缩短了资源恢复后的等待并降低切换频率，但没有取消该过渡，也没有修改观看端连续 3 次停滞后的重新订阅逻辑。
- 非侵入式 `/stats` 改造仍未完成；不要在活跃观看时使用现有端点采样。

## 优化五：服务器端 SFU 诊断与原生观看端兼容修复

2026-12-30 凌晨对线上 Go SFU 做了一轮服务端更新。后端源码与二进制不在这个网页镜像仓库内，本轮改的是后端 `app/sfu.go`、`app/sfu_stats.go`、`app/pc.go`、`app/sfu_stats_test.go`；详细接口和验证记录见 [server-sfu-observability-20261230.md](docs/server-sfu-observability-20261230.md)。

- **只有本机可访问的诊断端点**：由 `/etc/soundisle-pc.conf` 的 `VOICE_STATS_ADDR=127.0.0.1:17840` 启用，`GET http://127.0.0.1:17840/stats` 返回逐用户、逐共享源、逐观众链路统计；代码拒绝非回环绑定，不经 Nginx 暴露。
- **可观测指标**：源端入站包数/字节、Pion 入站丢包与抖动、SFU 发给发布者的 NACK/PLI、ICE RTT；每个观众的队列深度/丢弃、已发送包数/字节、NACK 包数与重传序号数、PLI/FIR、RTCP RR 丢包/抖动、观众侧 RTT。Pion 自带的入站统计看不到 NACK generator 发出的 NACK，因此额外在拦截器链最内层加了计数。
- **原生观看端修复**：此前 SFU 给观众下发的轨道 ID 多了 `-viewer` 后缀，网页端按所有连字符切分时不受影响，但原生端只切一次，导致把 `screen-viewer` 当成未知槽位而丢弃音视频轨道。现在保持 `<用户ID>-<槽位>`，原生观看端可以正常收到麦克风、屏幕和共享声音。
- **载荷复用优化**：当前后端源码中此前未上线的 `fanout` 载荷复用随本轮编译生效；每个观众仍有独立 RTP 头和独立队列，但共享不可变载荷，减少多人观看时的分配和 GC 压力。
- **UDP 缓冲核对**：`rmem_max`/`wmem_max` 为 4MiB，Go 请求 8MiB 后 socket 实际 `rb=tb=8MiB`，`UdpRcvbufErrors`/`UdpSndbufErrors` 为 0，`softnet` 无丢包；因此没有修改 sysctl 或 Nginx。
- **线上部署**：最终二进制 SHA-256 为 `7d6c215650bfe6823f2e9634251080f686ea3e38543b15af9c09eb13b47a593f`。完整回退到改动前的备份在 `/root/soundisle-backup-before-sfu-stats-20261230-034436`（旧二进制 `7fc35db4…`）。部署在 03:47:44 完成，重启前活跃 SFU 连接为 0；Nginx、网页文件和 systemd 单元未改动。
- **验证**：新增 7 项单测、`go vet`、`soundnative` 原生构建通过；本地测试房间与公网生产 SFU 均完成 H.264/VP8 双端模拟测试（音频 `gotAudio`，视频约 60fps 收发/解码）。03:46 的一轮公网测试捕捉到一次瞬时源端丢包（`packetsLost=54`、观众 NACK 15 包/370 序号、队列丢弃 0、RTT 约 16ms）；最终构建 03:48 复测未出现丢包，RTT 约 20ms。测试客户端已离房，最终活跃连接为 0。

真实玩家房间的 v14 A/B 仍待参与者强制刷新后确认；在诊断端点改成非侵入式之前，不应在活跃观看时查询；后续可用缓存统计判断是采集不足、源端上行丢包、服务器队列丢弃还是观众侧丢包。

## 品牌统一

页面标题与页头中文品牌由“声岛”统一为“音岛”，英文 `SoundIsle` 保留。仅更新 `index.html`，部署前备份位于 `/root/wwryuyin.online.before-brand-rename-20261229-023418`；Nginx、音岛后端和监控保持 active，没有重启。

## 验证结果

自动化回归（`node --test tests/audio-playback.test.mjs tests/screen-share.test.mjs tests/capture-switch-logic.test.mjs`）：30/30 通过；`node --check` 对 `site/app.js`、`site/performance.js`、`site/servers.js`、`site/gate.js` 均通过。

音频部分此前已用真实 Chrome 在隔离的本地副本上验证，未连接生产房间、未使用真实麦克风：

- 远端音频元素旁路 Web Audio：`route.dest === null`、`nodes.length === 0`，绑定的就是原始远端轨道，未经过增强。
- 直接播放成功：`paused=false`、`readyState=4`、`currentTime` 正常前进到 3 秒以上。
- 模拟浏览器以 `NotAllowedError` 拒绝播放：按钮从隐藏变为显示，提示“浏览器限制了自动播放，请点击‘开启声音’”。
- 模拟用户点击恢复后：音频开始播放、`currentTime` 继续前进，提示按钮自动隐藏。
- 双流共存验证：同一远端成员同时有语音和共享声音，两个音频元素均正常播放（共享声音音量独立为 0.5）。
- 模拟浏览器暂停播放后，约 250ms 的恢复逻辑使两个流继续前进。
- 再模拟暂停并调用真实的 `getTrack()` + `replace('mic', 本机麦克风轨道)`：在暂停事件定时器触发之前（110ms 检查），远端语音与共享声音均已恢复播放；最终仍是最初的两个音频元素，声源仍是原始远端轨道，本机麦克风同时为 `live`。
- 音量运行时验证：输入滑条 `0–400` 默认 `200`，耳返 `0–200` 默认 `100`，成员及共享声音默认增益 `1.0`、共享滑条 `0–200` 默认 `100`；默认时两个远端音频均未创建 Web Audio 路由，正常播放。
- 将成员语音与共享声音增益都设为 2× 后：`outputCtx.state=running`，两个 `GainNode` 均达到 `2.0`，元素 `volume=1`、`paused=false`，播放时间正常前进；随后暂停并通过真实 `getTrack()+replace('mic',…)` 开麦，两个流在 120ms 内恢复，增益保持 2×，仍是原始元素和原始远端轨道。

屏幕共享部分此前在真实 Chrome（无头隔离配置）验证了场景与 sender 参数联动；v12 保帧行为当时另用无头 Chrome 行为测试验证（使用隔离配置和模拟采集轨/sender，未连接生产房间）：

- 首次进入默认：场景“游戏 / 视频”、档位 `fast`、快捷预设“游戏 720p · 60 帧”；点击“文字 / 文档”后变为 `1080p / 30 帧` 和 `text`，提示与本地存储同步。
- 文字场景手动切到 90fps 后仍为 `detail` + `maintain-resolution`；游戏场景 90fps 为 `motion` + `maintain-framerate`。`tuneCapture` 设置 `track.contentHint` 与 `track.scene`，`RTCRtpSender.setParameters` 应用对应的降级偏好。
- 首版 Chrome 实测中，`contentHint`、降级偏好和 sender 的码率/帧率均随场景与档位正确写入。回退后的当前档位为：游戏 720p60 2.8Mbps / 60fps，游戏 1080p60 4.5Mbps / 60fps，文字 1080p30 3Mbps / 30fps，文字 90fps 7Mbps。
- 观看人数保护逻辑不变；按当前码率，`countViewers` 在 20/22/30 人观看时，1080p90 的上限分别为 7 / 6.818 / 5Mbps，默认 720p60 的 2.8Mbps 在 30 人时不受影响。
- 自适应策略：文字场景收到“带宽受限且分辨率下降”的统计不会切到 `balanced` 或缩小分辨率，仍为 `maintain-resolution`；游戏场景带宽严重不足时保持原有“清晰度保护”，CPU 受限且发送落后时仍会自动把 1080p 降到 720p、码率上限 3.5Mbps。
- 旧存储迁移：只有 `localStorage.quality='full'` 时推断为 `motion`；只有 `1080` 时推断为 `text`，与升级前的内容提示方向一致。
- v12 当时的保帧行为（无头 Chrome，模拟采集轨和 sender）：
  - 静止画面、编码码率低于运动门槛时，连续低采集统计不降分辨率；
  - `qualityLimitationReason='bandwidth'` 时不触发采集降分辨率；
  - 1080p60 采集连续不足时，采集分辨率按 1080p → 720p → 540p 调整，`profile`/`quality` 始终为 `full`，目标保持 60fps；约束 `frameRate` 为 `{ideal:60,min:40,max:60}` 或去掉 `min` 的回退，`degradationPreference` 保持 `maintain-framerate`；
  - 540p 下限仍不足时只提示，保持 540p 与目标 60fps；
  - v12 当时为连续 25 次稳定达标后按 540p → 720p → 1080p 恢复，最终 `captureFallbackH=0`、`scaled=0`、`frameFallback=false`；
  - 恢复后若再次采集不足，标记 `captureNoRecovery=true`，后续稳定时不再自动升降，避免反复抖动。

- v14 的确定性状态机测试（Node `vm`，虚拟时间）新增覆盖：40fps 恢复、20 次稳定确认、25 秒冷却、恢复后再次掉档的 60 秒退避、恢复请求失败后的重试、Chrome 低分辨率卡死触发、带宽余量触发、CPU/真实拥塞/健康/回升时不触发，以及切换请求被拒绝后的退避。
- 隔离无头 Chrome 实验验证了 `degradationPreference` 的 balanced → maintain-framerate 切换、`targetBitrate` 与 `availableOutgoingBitrate` 统计字段，以及 320×180 → 1280×720 的实际解卡效果；测试页面与 Chrome 配置均为临时隔离实例，未连接生产房间。
- **尚未完成真实房间长时间 A/B**，因此不能据此声称所有观看端 0fps 过渡或带宽锁死都已消除。

### 网页音频诊断版 v17：内置 RTP 指标与导出（2027-01-01 16:26 上线；音频行为同 v16）

- 背景：v16 已上线，但其页面诊断只有 AudioContext/route/元素事件等基础信息，用户要求的 `packetsLost`、`jitter`、`jitterBufferDelay`、`concealedSamples`、`audioLevel`、`bytesSent`、`bytesReceived` 不在其中。按用户“直接改一个 v17”的要求，从 `test/web-audio-v16` @ `c0efbdb` 切出 v17，**只加诊断**，不做音频、SFU、码率或 UDP 修改。
- 页面能力：新增“导出诊断”按钮；点击“复制”或“导出诊断”时读取 `up`/`down` 的 `getStats()`，输出入站/出站/远端报告/候选对/原始 stats、AudioContext 输入/输出状态、route 数量、audio 元素 pause/playing/ended/error 事件与当前暂停状态、设备变化/列表、成员状态；另从**已有**说话高亮 AnalyserNode 只读采样 `runtime.routeSignals`（不新建 Source、不改音频图）。JSON schema 2 / kind `soundisle-web-audio-diagnostics` / 文件名 `soundisle-web-v17-diagnostics1-diagnostics-<时间>.json`。
- 只读边界：`site/performance.js` 与 `site/gate.js` 未改（`performance.js` SHA-256 与 v16 相同）；每条远端轨仍仅 1 个路由 MediaStreamSource、全房间每客户端 5 个 App Source（5 人房）；200% 增益、独立语音/共享音量、限幅与输入链均通过原回归。码率常量仍 mic 32 kbps / sound 96 kbps。
- 诊断读数边界：`jitterBufferDelay` 为 Chrome 累计秒数，文本同时给平均值 ms；本地 SFU 的 answer 未协商 `ssrc-audio-level`，所以 E2E 中 RTP `audioLevel` 全为 0，`runtime.routeSignals` 仅作为本机路由实际信号的补充（非 RTP 指标）。真实 SFU E2E 的 `packetsLost` 均为 0、jitter 最高 10 ms，但 `concealedSamples` 曾在部分客户端非零（576/661/649 等），说明必须联合多个指标与现场听感，不能只看单字段。
- 验证：Node **61/61**；真实无头 Chrome 159 **12 组 455/455 + 安全 14/14**（干净提交 `34b5ab7`；新增真实点击导出并下载解析 JSON 的测试）；**发布包目录本地真实 SFU 五客户端 E2E 22/22**（Chrome 159、5 个独立客户端、2 人说话/3 人开麦近静音、全员 200%；每客户端 4 条真实入站、lost=0、平均 jitterBuffer 约 31–35 ms、routeSignals 约 0.11–0.14 对近静音约 0.005，当前暂停元素=0；QA-T1 完整 bundle 74,764 字节，非回环候选地址已脱敏）。证据：`tests/browser/results/`、`docs/web-v17-diagnostics-report-20270101.md`。
- 发布包：`release/web-v17-diagnostics1/`、`release/SoundIsle-Web-v17-diagnostics1.tgz`（**73,885 字节**，SHA-256 `a6a8b00de186e5d46e6f657970e2687a2854e6b603969a5c32222758e7fddaf5`，`SHA256SUMS` 11/11 OK）。
- **已上线（2027-01-01 16:26:46 北京时间）**：Workbench 上传 `/tmp`，核对 SHA，`sha256sum -c SHA256SUMS` 全部 OK，执行 `sudo bash update-web.sh`；8 个网页文件 `cmp` 全部 MATCH，`nginx -t` 成功并仅 reload Nginx；`nginx`/`soundisle-pc.service`/`soundisle-pc-health.timer` 均 active，后端 `ActiveEnterTimestamp` 仍为 2026-12-30 03:47:44 CST（未重启）；公网 HTTP 200，首页含 `20270101-diagnostics1` / `web-v17-diagnostics1` / `audioDiagExport`，无 `share-quality8`。
  - 备份：`/root/wwryuyin.online.before-web-v17-diagnostics1-20270101-162646`（备份内 index 仍为 v16）；v16 备份 `/root/wwryuyin.online.before-web-v16-audio-fix1-20270101-152533` 继续保留。
  - 线上哈希：`index.html` `2e08470eb0b4db69622a9cb7545c0d007d6ec7e63dc0ae75a09994a0d63f7a79`、`app.js` `013bf13dcdd427d9d2058ca0c52691d9aa667a3f729925b58731a97a80443d15`、`performance.js` `1552d3b8185e43adcac1fff924c092878594fe0582254c8c1b5dcd8a8a41d852`（与 v16 相同）、`style.css` `cc850af691f08af390cac29c123ed7fc83c93f902bac99b0ffd3c1b7cebaa4b6`。
- 仍需真人/硬件：5 人房间真实听感与诊断采集（按 [测试指引](docs/web-v17-five-person-test-guide-20270101.md)）；原生 rc.14 真机验收（主工作区 `native-app/docs/native-rc14-real-device-acceptance-20270101.md`；AGC 仍默认关闭）。**v17 本身不修复卡顿，只让下一次卡顿有可核对的数据；无诊断数据前不做大范围优化。**
- 详见 [v17 诊断报告](docs/web-v17-diagnostics-report-20270101.md) 与 [5 人测试/诊断采集指引](docs/web-v17-five-person-test-guide-20270101.md)。

### 网页音频修复版 v16：5 人全开麦卡顿（2026-12-31 修复；2027-01-01 15:25 上线；现为回退版本）

- 用户确认场景：Chrome 网页版线上 v14（`wwryuyin.online`）；5 人房、5 个麦全开、有人把队友音量调到 100% 以上、无人共享屏幕；多人反馈声音断续 + 机器人/爆音，即使只有 1 人说话也卡。
- 根因：v14/v15-beta1 的 `speechMeter` 对每条远端 mic 额外调用 `createMediaStreamSource`（每台客户端 4 个额外源）；v14 的 >100% 音量还走 `createMediaElementSource`（真实 Chrome 159 对 MediaStream 失效/异常）。v15-beta1 的统一路由没有去掉 `speechMeter`，因此仅部署 v15 不够。
- 修复：远端说话高亮改为复用 `route.src` 上的被动 `AnalyserNode`（同 outputCtx）；本机输入高亮复用 gate/gain 节点；输入 fallback meter 复用 `GainNode`；释放时断开并清空 Analyser。>100% 音量继续走统一 WebAudio 路由，全程无 MediaElementSource。
- 验证：Node **60/60**；真实无头 Chrome 159 **12 组 446/446 断言 + 安全 14/14**（新增 `five-mics`）。
  - 上线后追加**本地真实 SFU 五客户端端到端复测**：5 个隔离 Chrome 159 客户端（2 人说话、3 人开麦近静音）通过真实 WebRTC/Opus + SFU 互连，4 路远端全部 200%，**15/15 断言通过**。每台客户端每条远端轨仍只有 1 个路由 Source、全房间 5 个 App Source；每台 20/20 个 150ms master 窗口有声、0 静默窗口，峰值 0.553–0.865 (<1.0)、平均 RMS 0.280–0.347；说话高亮与角色匹配。证据：[真实 SFU 五客户端 E2E](docs/web-v16-five-client-real-sfu-e2e-20270101.md)、`tests/browser/results/five-client-sfu-e2e.json`；脚本 `scripts/e2e/five-client-sfu.mjs`。**注意：本地 SFU + 合成 WAV，不是生产固定房间/真实声卡听感。**
  - `five-mics`：本机开麦 + 4 路远端全开麦、4 路均 200%、仅 1 人说话；每路远端只有 **1 个** App MediaStreamSource（路由），全房间 **5** 个（4 路由 + 1 本机输入采集），旧重复源=0；说话高亮/静音清除正常；最终 master 峰值 **0.6397**、RMS≈**0.452**。
  - `routing`：2 条远端路由 = 2 个 App Source（0 电平表）；`lifecycle`：30 条路由 = 30 个 App Source、`meterSources=0`；GC 后 Source/Gain/AudioContext 存活均为 0。
  - v15-beta1 对照重跑：routing 2 路由=3 个 App Source；lifecycle 30 路由=60 个 App Source（其中 30 个 speechMeter 额外源）。
- 发布包：`release/web-v16-audio-fix1/`、`release/SoundIsle-Web-v16-audio-fix1.tgz`（**69,124 字节**，SHA-256 `8bba737b5a8dc6fcc42a470124c8491582da7308689b86c13152e0855953310c`）。
- **已上线（2027-01-01 15:25 北京时间）**：服务器无法直连 GitHub/jsDelivr，改用 Workbench 文件管理上传本地发布包到 `/tmp`；上传文件 SHA-256 与发布包一致，`sha256sum -c SHA256SUMS` 11 项全 OK；执行 `sudo bash update-web.sh`，8 个网页文件与包内逐字节一致（`cmp` 全部 MATCH），`nginx -t` 成功，仅重载 Nginx，后端未重启。
  - 备份：`/root/wwryuyin.online.before-web-v16-audio-fix1-20270101-152533`
  - 服务：`nginx`、`soundisle-pc.service`、`soundisle-pc-health.timer` 均 active；公网 `https://wwryuyin.online/` HTTP 200；首页已引用 `20261231-audio-fix1` 与 `web-v16-audio-fix1`，不再含 `share-quality8`。
  - 线上 `app.js` SHA-256 `bf8cc605bca5bd2363059e269ccda7f0ba8a8c94f385cd9000dc375a9e76a9a1`、`performance.js` SHA-256 `1552d3b8185e43adcac1fff924c092878594fe0582254c8c1b5dcd8a8a41d852`、`index.html` SHA-256 `318edf4350b110eff4cb3276c9ca086d51bb0959902b300a0ca37b4126aa497d`（与包内一致）。
- 未使用 `/beta/audio-v16/` 预发路径；直接按 `update-web.sh` 做了带备份替换。回退与临时缓解见 [修复报告](docs/web-audio-v16-stutter-fix-report-20261231.md) §5–6。所有参与者需 `Ctrl+F5` 强制刷新；若仍有卡顿，请反馈新版设置面板里的诊断信息。
- 详见 [网页端 5 人语音卡顿修复报告](docs/web-audio-v16-stutter-fix-report-20261231.md) 与 `tests/browser/results/summary.json|md`。

### 网页音频测试版 v15 验收（2026-12-30，未上线；历史，已被 v16 取代）

- Node 回归 **59/59**：新增 `tests/gate.test.mjs`、`tests/audio-diagnostics.test.mjs`，重写 `tests/audio-playback.test.mjs`；原 `tests/screen-share.test.mjs` 与 `tests/capture-switch-logic.test.mjs` 继续通过，屏幕采集状态机未改。
- 真实无头 Chrome 159：**11 组 427/427 断言 + 安全 14/14**。证据与限制见 [测试版报告](docs/web-audio-quality-beta1-report-20261230.md) 和脱敏结果 `tests/browser/results/summary.json` / `summary.md`。
- 关键实测：真实 Chrome 159 中 `createMediaElementSource` 对 MediaStream 输出恒静音，改为 `createMediaStreamSource` + 常驻 muted 锚点；默认 100% 路由真实 RMS≈0.0353，成员 200%≈2×、独立静音 RMS=0；30 个合成成员/5 轮 150 路由后 Source/Gain/AudioContext 在 GC 后存活均为 0；8 路远端语音×200% 最终输出峰值 **0.9216**（主 limiter 后仍 1.17，新增 WaveShaper 安全限幅后 <0.99）；离房重进后开麦先暴露 `moduleReady` 跨 AudioContext 复用问题，已按上下文重载并回归。
- **不是真机/真人验收**：真实蓝牙/USB/耳机切换、真人 30 人、真实 SFU 转发、真实系统声音采集与立体声端到端、真实声学回声未验证。共享声音 96 kbps 已写入真实 sender；立体声因现有 SFU/SDP 不含 `stereo=1` 且 Chrome 拒绝修改 fmtp，仅保留多声道路径并记录限制，未修改服务器。
- 测试版包：`release/web-v15-audio-beta1/`、`release/SoundIsle-Web-v15-audio-beta1.tgz`（68,326 字节，SHA-256 `c201c0806f39acd9e039d0aad8a0930053dadd77c00bc13d75787ec159d029f2`）。独立部署脚本为 `install-beta.sh`（只写 `/beta/audio-v15/`，不重载 Nginx、不重启后端）；`update-web.sh` 未执行。

v14 线上核对（2026-12-30 04:39 之后，北京时间；历史，2027-01-01 已被 v16 取代，以下保留作回退对照）：

- 公网抓取 `https://wwryuyin.online/index.html`、带查询串的 `app.js` 和 `performance.js` 均返回 HTTP 200，正文哈希与本地逐字节一致。
- HTML 已引用 `performance.js?v=20261230-share-quality8` 与 `app.js?v=20261230-share-quality8`；线上脚本包含 `CAPTURE_RECOVERY_SAMPLES=20`、`RESOLUTION_STUCK_MS=6000`、`availableOutgoingBitrate`、`kickResolutionRecovery` 和“资源释放后会自动尝试恢复”提示，且不再包含 `captureNoRecovery`。
- 线上 `app.js` SHA-256：`f86346d76349eda59937aa2539a98538feaf706d57c96aa1a3d25b9710013944`。
- 线上 `performance.js` SHA-256：`9740b684943e1f441af7c57a87fe8955efacb193c414b376c5565a53af23e835`。
- 线上 `index.html` SHA-256：`233b1ba7f445d3fc522f3b05e1f93df749139a32d0f07a684caeacf5a077e770`。
- 线上 `style.css` 未改动，仍为 `e28c7d473c8bf3861ccc4927bd13ae9eafef50a03b3a67428f6c90bd29a786dc`。
- 部署脚本核对 `nginx`、`soundisle-pc.service`、`soundisle-pc-health.timer` 均为 active；本次未重启 Nginx 或音岛后端。
- 本次仅通过公网请求核对静态资源，尚未验证真实参与者页面已切换到新版；真实房间 A/B 仍需在所有参与者强制刷新并重新共享后完成。

> **当前 v17（2027-01-01 16:26 上线）**：请所有参与者**关闭所有旧标签页/窗口**后重新打开 <https://wwryuyin.online> 并按 `Ctrl+F5` 强制刷新；页面脚本应为 `app.js?v=20270101-diagnostics1`、`performance.js?v=20270101-diagnostics1`、`style.css?v=20270101-diagnostics1`，设置面板应显示“**网页音频诊断版 v17-diagnostics1**”并看到“导出诊断”按钮。旧页面不会自动切换；仍显示 v16-fix1 时先再刷新，不要用旧版下结论。卡顿时按 [测试指引](docs/web-v17-five-person-test-guide-20270101.md) 导出诊断。
>
> 前序 **v16（回退版本，2027-01-01 15:25 上线）**：若需回退并测试 v16，应显示“网页音频修复版 v16-fix1”，脚本为 `?v=20261231-audio-fix1`；本轮**没有重新部署 v16**，仅保留备份与标签。
>
> 以下为 v14 时期（`share-quality8`）说明，历史保留：请所有参与者（尤其是共享者）按 `Ctrl+F5` 强制刷新并重新进入音岛，再重新发起共享；已打开的旧页面不会自行切换脚本。共享者页面应加载 `app.js?v=20261230-share-quality8` 与 `performance.js?v=20261230-share-quality8`。目标 60/90 帧应保持不变；采集达到 40fps 及以上时不再自动降低采集分辨率，低于 40fps 才按 8/12 次确认和 25 秒冷却逐级降低。资源压力解除后，连续 20 次稳定在 40fps 底线以上且无编码限制即可逐级恢复；若 Chrome 把分辨率卡在低档且仍有带宽余量，页面会自动尝试解卡（每 60 秒最多一次）。如果仍然显示“带宽受限 · 清晰度保护”且上传长期停在约 0.07Mbps，先确认本机已空闲，仍有问题再停止共享后重新共享；若恢复后 540p 下仍提示采集受限，请记录共享统计中的目标/采集/发送 fps、实际分辨率、受限原因和编码器；这通常意味着需要改用原生采集端，而不是继续在服务器或码率上加东西。共享文字/代码建议选择“文字 / 文档”预设（1080p30）；90fps 仅建议在显示器、硬件编码和上行都满足条件时使用；多人观看时会自动限制单路码率。若开麦后共享音频仍被系统静音：确认双方在同一小队、成员单独音量不为 0、底部按钮为“声音已开”，在设置里选择默认扬声器；蓝牙耳机可临时改用有线/USB 或关闭“免提通话”音频模式排查系统硬件路由。

## 目录

- `site/`：线上静态网页版。当前基线导入自 2026-12-29 01:32:51（北京时间）的线上版本，再应用音频修复、音量调整、屏幕共享优化、码率回退、保目标帧率、40fps 采集底线、低频采集切换与资源压力后的自动恢复。
- `tests/audio-playback.test.mjs`：v17 诊断版（音频路径与 v16 相同）的统一 StreamSource+锚点路由、静音增益、自动播放恢复、输出设备回退、开麦保活、AudioWorklet 上下文缓存、缓存版本与“说话高亮不得新建第二次 MediaStreamSource”的静态回归。
- `tests/audio-diagnostics.test.mjs`：远端诊断分类/面板、v17 RTP 字段与文本格式、bundle/debug getter/导出只读约束、输出设备/上下文恢复、WaveShaper 安全限幅曲线与节点清理的 Node 回归。
- `tests/gate.test.mjs`：`site/gate.js` 在 Node vm 中的门限/噪声底/保持释放/压缩/限幅量化测试（14 项）。
- `tests/browser/` 与 `scripts/browser/`：真实无头 Chrome 159 验收套件（v17 为 12 组 455/455，含 `five-mics` 5 人全开麦回归与 `diagnostics` 真实导出下载测试）、CDP/静态服务/本地信令桩与报告生成；原始本机结果被 `.gitignore` 排除，`tests/browser/results/summary.json|md` 为脱敏可提交摘要。
- `scripts/e2e/five-client-sfu.mjs` 与 `tests/browser/results/five-client-sfu-e2e.json`、`tests/browser/results/v17-diagnostics-e2e-QA-T1.json`：发布包真实 SFU 五客户端 E2E（本地 club SFU + 5 个独立 Chrome + 各自 fake WAV；v17 为 **22/22** 断言，含真实 RTP 字段、peer 映射、本地路由信号与完整诊断 bundle）；说明见 `docs/web-v17-diagnostics-report-20270101.md`；v16 历史 15/15 记录见 `docs/web-v16-five-client-real-sfu-e2e-20270101.md`。
- `tests/screen-share.test.mjs`：共享场景与帧率解耦、档位码率、多人观看带宽保护、预设同步、旧设置迁移、编码诊断，以及运动门控、保目标帧率、40fps 底线、低频切换、自动恢复和 Chrome 解卡的回归检查。
- `tests/capture-switch-logic.test.mjs`：用 Node `vm` 和虚拟时间验证采集降档、切换冷却、40fps 底线恢复、退避重试、清晰度保护解除和 Chrome 分辨率卡死解卡的状态机。
- `native-app/`：Windows 原生应用端（WinForms + Go `SoundCore` + `LoopbackCapture` helper）、构建打包脚本、QA 工具和验证记录。当前候选包为 `0.2.0-rc.14`（设备路由/C# 验证加强；AGC 默认关）；源码在原生分支 `test/native-audio-rc14`，87MB ZIP 在 `release/`；真机验收清单见主工作区 `native-app/docs/native-rc14-real-device-acceptance-20270101.md`；使用方式与边界见 [native-app/README.md](native-app/README.md)。
- `deploy/`：交接过程中准备的 Nginx 模板与工具（不含真实令牌；线上实配在服务器上，不提交）。
- `release/SoundIsle-Web-v14-auto-recovery.tgz`：v14 自动恢复版（`share-quality8`）历史回退包，内含网页文件、`SHA256SUMS` 和只重载 Nginx 的 `update-web.sh`。线上 2027-01-01 已更新到 v16；如回退可使用本包或标签 `web-v14-good-20261230`。
- `release/web-v17-diagnostics1/` 与 `release/SoundIsle-Web-v17-diagnostics1.tgz`：**当前线上网页版（v17 诊断版，2027-01-01 16:26 上线）**；73,885 字节，SHA-256 `a6a8b00de186e5d46e6f657970e2687a2854e6b603969a5c32222758e7fddaf5`；包含完整网页文件、`SHA256SUMS`（11/11 OK）、`install-beta.sh`（只写 `/beta/audio-v17/`）与 `update-web.sh`。`scripts/build_web_release.py` 可复现构建；`update-web.sh` 已于 2027-01-01 16:26 在服务器执行。
- `release/web-v16-audio-fix1/` 与 `release/SoundIsle-Web-v16-audio-fix1.tgz`：**前序线上网页版 / 回退版本**；69,124 字节，SHA-256 `8bba737b5a8dc6fcc42a470124c8491582da7308689b86c13152e0855953310c`；包含完整网页文件、`SHA256SUMS`、`install-beta.sh`（只写 `/beta/audio-v16/`）与 `update-web.sh`。`update-web.sh` 已于 2027-01-01 15:25 在服务器执行；v17 上线上线时未重新部署它。
- `release/web-v15-audio-beta1/` 与 `release/SoundIsle-Web-v15-audio-beta1.tgz`：历史网页音频测试版发布包（未上线，保留作对照）；存在重复 `speechMeter` 源问题，不应作为最新修复部署。
- `release/SoundIsle-Web-v13-low-churn.tgz`：上一版 v13 低频切换版（`share-quality7`）发布包，保留作历史回退参考，不应作为当前最新版部署。
- `release/SoundIsle-Web-v12-keep-target-fps.tgz`：更早的 v12 保帧版（`share-quality6`）发布包，保留作历史回退参考。
- `release/SoundIsle-Web-v5-monitor-linux.tgz`：此前修复的 Linux 服务端构建产物；线上后端后续已由维护者升级，当前以后端实际部署为准。
- `release/SoundIsle-Windows-x64-portable-0.2.0-rc.14.zip`：Windows 原生应用端当前候选包（87,658,430 字节，SHA-256 `19e55c84c395c7edf49d6d94c12db17ba963e7eebc95fe3c413d854223c6acb9`，未纳入 Git）；真机验收状态见主工作区 `native-app/docs/native-rc14-real-device-acceptance-20270101.md`。
- `docs/server-sfu-observability-20261230.md`：本轮服务器端 SFU 诊断端点、原生观看端修复、UDP 缓冲核对、验证记录、备份与回退命令。
- `docs/web-v17-diagnostics-report-20270101.md`：**当前 v17 诊断版报告**——仅诊断的改动范围、RTP/运行态字段与读法、Node/Chrome/E2E 验证、5 人测试入口、发布包、上线/回退与边界。
- `docs/web-v17-five-person-test-guide-20270101.md`：**v17 5 人测试与诊断采集指引**——版本确认、1–6 步骤、记录表、导出诊断步骤、字段解读、判断规则与群通知模板。
- `docs/web-audio-v16-stutter-fix-report-20261231.md`：前序 v16 修复报告（5 人全开麦卡顿根因、v14/v15/v16 链路对比、修复、Node/真实 Chrome 验收、真实 SFU E2E、发布/部署/回退与边界）；v16 现为回退版本。
- `docs/web-v16-five-client-real-sfu-e2e-20270101.md`：v16 上线后真实 SFU 五客户端全开麦 E2E 报告（15/15 断言、逐客户端 RMS/峰值/源计数/入站 RTP 与边界）。
- `docs/web-audio-quality-beta1-report-20261230.md`：v15-beta1 历史分析、处理链、关键发现、Node/真实 Chrome 验收结果与边界（开头已注明被 v16 修复取代）。
- `docs/native-capture-agent-brief.md`：Windows 原生采集模块的执行说明与接口约束（并行任务文档）。
- `docs/wwryuyin.online.fullchain.pem`：主域名公开证书链，不含私钥。

## Git

仓库默认分支为 `main`，使用仓库内本地身份提交。提交历史：

1. `chore: import current wwryuyin.online frontend (live 2026-12-29 01:32)`：导入线上基线。
2. 音频修复提交：`fix: bypass remote WebAudio processing and recover blocked audio`。
3. 共享音频共存提交：`fix: keep remote audio playing while local microphone starts`。
4. 音量与共存增强提交：`fix: expand audio gain ranges and reinforce playback coexistence`。
5. 屏幕共享优化提交：`feat: add content-aware screen sharing presets and fanout guard`。
6. 品牌统一提交：`chore: rename brand to 音岛 SoundIsle`。
7. 码率回退热修复：`fix: roll back screen share bitrates to restore smoothness`。
8. 采集低帧率自动降档提交（v9）：`fix: adapt screen share when capture fps stays low`。
9. 优先保采集帧率提交（v10）：`fix: prioritize capture frame rate over resolution`。
10. 采集轨重设分辨率提交（v11）：`fix: rescale capture track when fps is constrained`。
11. 本轮保帧、运动门控与恢复提交（v12）：`fix: keep target fps and only lower capture resolution`。
12. 本地发布包归档提交：`chore: archive v12 keep-target-fps web package`。
13. 原生采集模块说明提交：`docs: add native capture module agent brief`。
14. 服务器端诊断记录提交：`docs: record SFU diagnostics and native viewer fix`。
15. 原生采集可行性校正提交（并行工作）：`docs: correct native capture feasibility assessment`。
16. 本轮 40fps 底线与低频切换提交（v13）：`fix: raise capture floor and slow resolution switching`。
17. 本地发布包归档提交：`chore: archive v13 low-churn web package`。
18. 本机资源压力后自动恢复提交（v14）：`fix: recover capture after local resource pressure`。
19. 本地发布包归档提交：`chore: archive v14 auto-recovery web package`。
20. 原生应用端 MVP 提交：`feat: add native Windows app capture and system audio MVP`。
21. 原生端语音与观看修复提交：`fix: stabilize native voice and large video frames`。
22. 网页音频测试版 gate 提交：`feat(web): rebuild speech gate with hysteresis and limiting`。
23. 网页音频测试版路由/诊断提交：`feat(web): unify remote audio routing and diagnostics`。
24. 网页真实 Chrome 验收套件提交：`test(web): add headless Chrome audio acceptance harness`。
25. 网页音频测试版文档/发布包提交：`docs(web): record audio beta analysis and acceptance`、`chore(web): archive v15 audio beta package`。
26. 干净提交上的最终真实浏览器留档：`test(web): record final browser acceptance`。
27. 网页 v16 5 人卡顿修复提交：`fix(web): stop duplicate media sources causing multi-mic stutter`（`6ec9675`）。
28. v16 文档、验收摘要与发布包提交：`docs(web): record v16 stutter fix and archive release`。
29. v16 线上部署记录提交：`docs(web): record v16 production deployment`（2027-01-01 15:25 北京时间上线，备份与公网核对记录）。
30. 上线后真实 SFU 五客户端 E2E 提交：`test(web): add real SFU five-client audio regression`（本地真实 SFU + 5 个 Chrome，2 说话/3 开麦近静音、全员 200%，15/15 通过）。
31. v17 内置诊断提交：`feat(web): add v17 in-app RTP diagnostics and export`（`34b5ab7`；从 v16 切出，仅诊断；Node 61/61、Chrome 455/455、E2E 22/22 的基础）。
32. v17 验收、发布包、报告与上线记录提交：`docs(web): record v17 diagnostics acceptance and deployment`（包含 v17 发布包、干净浏览器 12 组 455/455、真实 SFU E2E 22/22、地址脱敏样本、v17 报告/测试指引与上线核对；标签 `web-v17-diagnostics1` 指向该提交）。
33. 原生 rc.14 真机验收清单提交（主工作区原生分支）：`docs(native): add rc.14 real-device acceptance checklist`（`1f6edd4`；Windows 11 本机硬件核对、USB/蓝牙/重试设备/真实 AEC/AGC/30 分钟长稳清单与记录表）。

好版本基线标签为 `web-v14-good-20261230`、`native-rc6-good-20261230`、`good-20261230`；当前线上网页版在分支 `test/web-audio-v17` 上，标签 `web-v17-diagnostics1`，**2027-01-01 16:26 已上线**；前序 `web-v16-audio-fix1`（`test/web-audio-v16`）保留为回退版本。`main` 暂不合入，继续等真实 5 人房间听感验收与原生 rc.14 真机验收。v15-beta1（`test/web-audio-v15` / `web-v15-audio-beta1`）保留为历史对照，不再作为修复部署目标。

远端仓库为 `origin`：<https://github.com/YancyGit1299/SoundIsle>，`main` 跟踪 `origin/main`。仓库已通过 `.gitignore` 排除本地运行痕迹，`.gitattributes` 保留线上文件原始换行字节。仓库不包含私钥、房主凭据或线上 Nginx 的实际邀请令牌。
