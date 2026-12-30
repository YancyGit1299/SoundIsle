# 音岛 SoundIsle 网页客户端（wwryuyin.online）

当前线上网页版的源代码镜像，包含音频修复、音量调整与屏幕共享质量优化记录；当前线上脚本为 `share-quality8` 自动恢复版（目标帧率保持 60/90，采集 ≥40fps 不自动降低采集分辨率，资源压力解除后自动尝试恢复）。线上地址：<https://wwryuyin.online>。

> **原生端测试包（未合并）：`0.2.0-rc.14`**。独立分支 `test/native-audio-rc14`（基于 rc.13）：音频/设备行为与 rc.13 相同，本轮为验证加强——C# 设备选择/pending 意图/重试目标抽为纯函数 `DeviceRouting.cs`，新增 **39 项无窗口 C# 单测**；新增 C# 实际小写 JSON（`agc`/`retryRoute`）解码测试；新增 AGC 全发送链测量（安静语音开启 vs 关闭 +8.54 dB，纯噪声 +10.79 dB，无削波）。见 [rc.14 验证加强记录](native-app/docs/native-audio-rc14-verification-hardening-20261230.md)、[rc.13 设备意图/重试安全记录](native-app/docs/native-audio-rc13-device-intent-safety-20261230.md)、[rc.12 重试设备记录](native-app/docs/native-audio-rc12-device-retry-20261230.md)、[rc.11 设备列表刷新记录](native-app/docs/native-audio-rc11-device-list-refresh-20261230.md)、[rc.10 AGC 记录](native-app/docs/native-audio-rc10-agc-20261230.md)、[rc.9 设备恢复记录](native-app/docs/native-audio-rc9-device-recovery-20261230.md)；rc.8 FEC/DTX 与设备评估见 [rc.8 记录](native-app/docs/native-audio-rc8-fec-dtx-20261230.md)、[设备路由与 WASAPI 评估](native-app/docs/native-device-routing-evaluation-20261230.md)。**真实重试/热插拔界面、AGC 真实听感、真机默认切换/拔插与真实房间 AEC 尚未验收，WASAPI/立体声未实现**。网页音频测试版 `web-v15-audio-beta1` 位于独立分支 `test/web-audio-v15`，未混入本原生分支；线上网页仍为 v14。好版本基线标签：`web-v14-good-20261230`、`native-rc6-good-20261230`、`good-20261230`。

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

当前线上核对（2026-12-30 04:39 之后，北京时间）：

- 公网抓取 `https://wwryuyin.online/index.html`、带查询串的 `app.js` 和 `performance.js` 均返回 HTTP 200，正文哈希与本地逐字节一致。
- HTML 已引用 `performance.js?v=20261230-share-quality8` 与 `app.js?v=20261230-share-quality8`；线上脚本包含 `CAPTURE_RECOVERY_SAMPLES=20`、`RESOLUTION_STUCK_MS=6000`、`availableOutgoingBitrate`、`kickResolutionRecovery` 和“资源释放后会自动尝试恢复”提示，且不再包含 `captureNoRecovery`。
- 线上 `app.js` SHA-256：`f86346d76349eda59937aa2539a98538feaf706d57c96aa1a3d25b9710013944`。
- 线上 `performance.js` SHA-256：`9740b684943e1f441af7c57a87fe8955efacb193c414b376c5565a53af23e835`。
- 线上 `index.html` SHA-256：`233b1ba7f445d3fc522f3b05e1f93df749139a32d0f07a684caeacf5a077e770`。
- 线上 `style.css` 未改动，仍为 `e28c7d473c8bf3861ccc4927bd13ae9eafef50a03b3a67428f6c90bd29a786dc`。
- 部署脚本核对 `nginx`、`soundisle-pc.service`、`soundisle-pc-health.timer` 均为 active；本次未重启 Nginx 或音岛后端。
- 本次仅通过公网请求核对静态资源，尚未验证真实参与者页面已切换到新版；真实房间 A/B 仍需在所有参与者强制刷新并重新共享后完成。

> 请所有参与者（尤其是共享者）按 `Ctrl+F5` 强制刷新并重新进入音岛，再重新发起共享；已打开的旧页面不会自行切换脚本。共享者页面应加载 `app.js?v=20261230-share-quality8` 与 `performance.js?v=20261230-share-quality8`。目标 60/90 帧应保持不变；采集达到 40fps 及以上时不再自动降低采集分辨率，低于 40fps 才按 8/12 次确认和 25 秒冷却逐级降低。资源压力解除后，连续 20 次稳定在 40fps 底线以上且无编码限制即可逐级恢复；若 Chrome 把分辨率卡在低档且仍有带宽余量，页面会自动尝试解卡（每 60 秒最多一次）。如果仍然显示“带宽受限 · 清晰度保护”且上传长期停在约 0.07Mbps，先确认本机已空闲，仍有问题再停止共享后重新共享；若恢复后 540p 下仍提示采集受限，请记录共享统计中的目标/采集/发送 fps、实际分辨率、受限原因和编码器；这通常意味着需要改用原生采集端，而不是继续在服务器或码率上加东西。共享文字/代码建议选择“文字 / 文档”预设（1080p30）；90fps 仅建议在显示器、硬件编码和上行都满足条件时使用；多人观看时会自动限制单路码率。若开麦后共享音频仍被系统静音：确认双方在同一小队、成员单独音量不为 0、底部按钮为“声音已开”，在设置里选择默认扬声器；蓝牙耳机可临时改用有线/USB 或关闭“免提通话”音频模式排查系统硬件路由。

## 目录

- `site/`：线上静态网页版。当前基线导入自 2026-12-29 01:32:51（北京时间）的线上版本，再应用音频修复、音量调整、屏幕共享优化、码率回退、保目标帧率、40fps 采集底线、低频采集切换与资源压力后的自动恢复。
- `tests/audio-playback.test.mjs`：远端语音直连、开关移除、自动播放恢复、输出设备回退、开麦时共享音频保活和缓存版本的回归检查。
- `tests/screen-share.test.mjs`：共享场景与帧率解耦、档位码率、多人观看带宽保护、预设同步、旧设置迁移、编码诊断，以及运动门控、保目标帧率、40fps 底线、低频切换、自动恢复和 Chrome 解卡的回归检查。
- `tests/capture-switch-logic.test.mjs`：用 Node `vm` 和虚拟时间验证采集降档、切换冷却、40fps 底线恢复、退避重试、清晰度保护解除和 Chrome 分辨率卡死解卡的状态机。
- `native-app/`：Windows 原生应用端（WinForms + Go `SoundCore` + `LoopbackCapture` helper）、构建打包脚本、QA 工具和验证记录。当前候选包为 `0.2.0-rc.14`（rc.4 语音缓冲、rc.6 大关键帧、rc.7 混音软限幅/AEC/降噪/自适应抖动/系统声音 96 kbps/重试、rc.8 FEC/DTX、rc.9 设备路由自动恢复/AEC 参考清理、rc.10 可选实验 AGC、rc.11 设备列表热刷新/稳定选择保持、rc.12 “重试设备”、rc.13 设备意图保留与重试身份校验、rc.14 C# 设备路由单测/JSON 协议解码/AGC 全链测量）；源码与 Go vendor 已纳入 Git，87MB ZIP 单独放在 `release/`；见 [native-app/README.md](native-app/README.md)、[原生语音/视频修复记录](native-app/docs/native-audio-video-fixes-20261230.md)、[rc.7 记录](native-app/docs/native-audio-quality-rc7-20261230.md)、[rc.8 记录](native-app/docs/native-audio-rc8-fec-dtx-20261230.md)、[rc.9 记录](native-app/docs/native-audio-rc9-device-recovery-20261230.md)、[rc.10 记录](native-app/docs/native-audio-rc10-agc-20261230.md)、[rc.11 记录](native-app/docs/native-audio-rc11-device-list-refresh-20261230.md)、[rc.12 记录](native-app/docs/native-audio-rc12-device-retry-20261230.md)、[rc.13 记录](native-app/docs/native-audio-rc13-device-intent-safety-20261230.md) 和 [rc.14 记录](native-app/docs/native-audio-rc14-verification-hardening-20261230.md)。
- `deploy/`：交接过程中准备的 Nginx 模板与工具（不含真实令牌；线上实配在服务器上，不提交）。
- `release/SoundIsle-Web-v14-auto-recovery.tgz`：当前线上自动恢复版（`share-quality8`）的本地发布包，内含网页文件、`SHA256SUMS` 和只重载 Nginx 的 `update-web.sh`。解压后在服务器执行 `sudo bash update-web.sh`；包内网页与当前线上文件逐字节一致。
- `release/SoundIsle-Web-v13-low-churn.tgz`：上一版 v13 低频切换版（`share-quality7`）发布包，保留作历史回退参考，不应作为当前最新版部署。
- `release/SoundIsle-Web-v12-keep-target-fps.tgz`：更早的 v12 保帧版（`share-quality6`）发布包，保留作历史回退参考。
- `release/SoundIsle-Web-v5-monitor-linux.tgz`：此前修复的 Linux 服务端构建产物；线上后端后续已由维护者升级，当前以后端实际部署为准。
- `release/SoundIsle-Windows-x64-portable-0.2.0-rc.6.zip`：Windows 原生应用端 rc.6 历史测试包（87,496,221 字节，SHA-256 `5ef004794dc5626a07b6548f8f2b6a0b8996086595a3e125c647be9b27e94449`，未纳入 Git）。
- `release/SoundIsle-Windows-x64-portable-0.2.0-rc.7.zip`：Windows 原生应用端 rc.7 测试包（87,630,950 字节，SHA-256 `cdf26b79799890d6407db53f08c1b8d92c1b69e1dfb4ad461a604a29d9fdcfbf`，未纳入 Git；新增 `SPEEXDSP-LICENSE.txt` 与 96 kbps 系统声音）。
- `release/SoundIsle-Windows-x64-portable-0.2.0-rc.8.zip`：Windows 原生应用端 rc.8 测试包（87,631,493 字节，SHA-256 `e8a5e2d7597a96ae41ff202756256a1379e6840a3aaee3b6289da4fe54a1655e`，未纳入 Git；新增 FEC/DTX）。
- `release/SoundIsle-Windows-x64-portable-0.2.0-rc.9.zip`：Windows 原生应用端 rc.9 测试包（**87,653,270 字节**，SHA-256 `bd9a6a5ace5bad02ad8a415697c711b86111592fb1115888243d798967f03384`，未纳入 Git；新增 WinMM-only 设备自动恢复、看门狗、有界退避、AEC 参考清理与 UI 状态区分；真机动态验收仍待完成）。
- `release/SoundIsle-Windows-x64-portable-0.2.0-rc.10.zip`：Windows 原生应用端 rc.10 测试包（**87,654,801 字节**，SHA-256 `039d724ef833990237319f672869404d04da37e64fbde485d41b3c018d06e51e`，未纳入 Git；新增可选实验 AGC，默认关闭；AGC 真实听感与真机设备验收仍待完成）。
- `release/SoundIsle-Windows-x64-portable-0.2.0-rc.11.zip`：Windows 原生应用端 rc.11 测试包（**87,656,830 字节**，SHA-256 `10528b347e0e0f91f119eb23f277eefdc4015c5b39af01c0b20cca6fef394b32`，未纳入 Git；新增设备列表约 2 s 热刷新、按 endpoint 键保持选择与 H6 修复；真实热插拔界面仍待验收）。
- `release/SoundIsle-Windows-x64-portable-0.2.0-rc.12.zip`：Windows 原生应用端 rc.12 测试包（**87,657,496 字节**，SHA-256 `095ae7105d2de7d741b67e78e0bdbaae7a2a66ae4e60a8d25ae6bd4e1abfb259`，未纳入 Git；新增设置面板“重试设备”，立即取消回退/退避并重开当前选择；真实重试与设备界面仍待验收）。
- `release/SoundIsle-Windows-x64-portable-0.2.0-rc.13.zip`：Windows 原生应用端 rc.13 测试包（**87,658,322 字节**，SHA-256 `b2831e7529e6bd2277f96f8126171c246947e1ee00f0086a80374990a82eea88`，未纳入 Git；新增设备意图保留、重试身份校验/拒绝复用序号、列表默认就地采纳与 QA 隐私说明；真实设备重试/热插拔仍待验收）。
- `release/SoundIsle-Windows-x64-portable-0.2.0-rc.14.zip`：Windows 原生应用端 rc.14 验证版（**87,658,430 字节**，SHA-256 `19e55c84c395c7edf49d6d94c12db17ba963e7eebc95fe3c413d854223c6acb9`，未纳入 Git；音频/设备行为同 rc.13；新增 C# 设备路由 39 项单测、JSON 协议解码、AGC 全发送链测量；真实设备/听感仍待验收）。
- `docs/server-sfu-observability-20261230.md`：本轮服务器端 SFU 诊断端点、原生观看端修复、UDP 缓冲核对、验证记录、备份与回退命令。
- `docs/native-capture-agent-brief.md`：Windows 原生采集模块的执行说明与接口约束（并行任务文档）。
- `native-app/docs/native-audio-rc8-fec-dtx-20261230.md`、`native-app/docs/native-device-routing-evaluation-20261230.md`：rc.8 FEC/DTX 实测与设备路由/WASAPI 评估。
- `native-app/docs/native-audio-rc9-device-recovery-20261230.md`：rc.9 设备恢复实现、测试、哈希、真机 D1–D8 验收清单与残余风险。
- `native-app/docs/native-audio-rc10-agc-20261230.md`：rc.10 可选 AGC 的 DSP 位置、默认关闭取舍、合成实测、实时切换/重开保持与风险。
- `native-app/docs/native-audio-rc11-device-list-refresh-20261230.md`：rc.11 设备列表热刷新/稳定键保持/H6 修复、测试、真机验收清单与残余风险。
- `native-app/docs/native-audio-rc12-device-retry-20261230.md`：rc.12 “重试设备”动作、命令/引擎实现、测试、真机验收清单与残余风险。
- `native-app/docs/native-audio-rc13-device-intent-safety-20261230.md`：rc.13 设备意图保留、重试身份校验、列表刷新收尾、QA 隐私说明修正与验收清单。
- `native-app/docs/native-audio-rc14-verification-hardening-20261230.md`：rc.14 C# 设备路由单测、JSON 协议解码、AGC 全发送链测量与仍待验收项。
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
22. 原生 rc.7 音频实现提交：`feat(native): improve audio mixing, AEC and adaptive jitter`。
23. 原生 rc.7 验证与文档提交：`docs(native): record rc.7 audio validation and package`。
24. 原生 rc.8 FEC/DTX 与设备评估提交：`feat(native): recover lost voice packets with Opus FEC and DTX`、`docs(native): record rc.8 FEC/DTX and device evaluation`。
25. 原生 rc.9 设备恢复提交：`feat(native): recover audio device routes and reset AEC on reopen`（`df033b0`）、`docs(native): record rc.9 device recovery and package`（`c2d6d60`）。
26. 原生 rc.10 AGC 提交：`feat(native): add default-off experimental AGC toggle`（`87c00d5`）、`docs(native): record rc.10 AGC option and package`（`4d8868b`）。
27. 原生 rc.11 设备列表刷新提交：`feat(native): refresh device lists and preserve endpoint selections`（`3fc4e41`）、`docs(native): record rc.11 device list refresh and package`（`e0309c6`）。
28. 原生 rc.12 重试设备提交：`feat(native): add explicit device retry action`（`c10c4b9`）、`docs(native): record rc.12 device retry and package`（`dd1c14e`）。
29. 原生 rc.13 设备意图/重试安全提交：`fix(native): preserve device intent and validate retry targets`（`9e2dba9`）、`fix(qa): warn that full system-sound smoke captures other apps`（`1bb5520`）、`docs(native): record rc.13 device intent and retry safety`（`815a789`）。
30. 原生 rc.14 验证加强提交：`refactor(native): extract device routing and strengthen verification`（`bf91d35`）、`docs(native): record rc.14 verification hardening`（`fb84d9c`）。

原生测试标签为 `native-0.2.0-rc.14`（指向本分支最终提交）；`native-0.2.0-rc.13`、`native-0.2.0-rc.12`、`native-0.2.0-rc.11`、`native-0.2.0-rc.10`、`native-0.2.0-rc.9`、`native-0.2.0-rc.8`、`native-0.2.0-rc.7` 保留。`main` 暂不合入，待真实双人通话/声学回声/AGC 听感/设备切换与拔插/列表刷新/重试设备与序号复用测试确认。

远端仓库为 `origin`：<https://github.com/YancyGit1299/SoundIsle>，`main` 跟踪 `origin/main`。仓库已通过 `.gitignore` 排除本地运行痕迹，`.gitattributes` 保留线上文件原始换行字节。仓库不包含私钥、房主凭据或线上 Nginx 的实际邀请令牌。
