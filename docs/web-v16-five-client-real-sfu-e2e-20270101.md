# 网页 v16：真实 SFU 五客户端全开麦端到端复测

日期：2027-01-01（北京时间，15:48:04–15:49:05 运行）。分支：`test/web-audio-v16`；测试脚本：`scripts/e2e/five-client-sfu.mjs`；结果：`tests/browser/results/five-client-sfu-e2e.json`。

## 0. 结论

**15/15 断言通过**。测试在**本地真实 SoundIsle SFU**（club 模式，非模拟信令）上启动 **5 个独立隔离的无头 Chrome 159 客户端**，加载**与线上完全一致的 v16 发布包网页文件**，5 个客户端加入同一房间并全部开麦；2 个客户端持续说话、3 个客户端开麦但近静音；每台客户端把其余 4 名成员音量调到 200%。测试结果：

- 每台客户端都连接成功，5 个成员、4 条真实远端 mic 路由，上下行 PeerConnection 都 `connected`；
- 每条远端音轨**只有 1 个 App MediaStreamSource（路由本身）**，全房间每客户端恰好 **5 个 App Source**（4 路由 + 1 本机输入采集），没有重复 SpeechMeter 源、没有 MediaElementSource；
- 说话高亮：远端说话者亮灯，3 个开麦近静音成员不亮灯；
- 200% 生效：所有远端路由 `targetGain=2`、GainNode=2；说话者的路由 RMS 约 **0.215–0.261**，近静音开麦约 **0.0026**；
- 每台客户端 3 秒内 20 个 150ms 窗口**全部有声（0 个静默窗口）**，最终 master 峰值 **0.553–0.865**（<1.0）、平均 RMS **0.280–0.347**；
- 每台客户端都收到 4 条真实入站音频 RTP 流（累计 1,823–7,459 包），无页面错误、无代理/SFU 传输错误。

这不是“仅合成 WebAudio 音轨”的测试：音频经过 Chrome fake 麦克风文件 → v16 输入门限/压缩/高通 → WebRTC/Opus → 真实 SFU 转发 → 每台 Chrome 的 Opus 解码 → v16 统一输出路由 → Analyser 实测。

## 1. 拓扑与客户端

| 项 | 值 |
|---|---|
| 时间 | 2027-01-01 15:48:04–15:49:05 CST |
| SFU | 由当前 rc.14 源码 `native-app/app` 临时构建的本地 `--club` 服务器（13,906,432 字节，SHA-256 `cbb6562d223f7ff2acb0193334f8b1e8f6a4eb21815a2522268131cbac4182ee`），仅监听本机；测试结束清理 |
| 门户 | 本机 HTTP+WS 代理，直接服务 v16 发布包 `release/web-v16-audio-fix1/web/`，WS 转发到本地 SFU 并注入测试邀请凭据（凭据不落盘、不输出） |
| 浏览器 | 5 个独立的 headless Chrome 159.0.8154.113 进程，各自临时 profile、`--mute-audio`、自动播放许可、fake media device |
| 浏览器音频 | 每个进程通过 `--use-file-for-fake-audio-capture=<wav>` 输入各自生成的 WAV：QA-T1（220Hz 谐波，amp 0.30）、QA-T2（330Hz 谐波，amp 0.22）为说话者；QA-Q3/Q4/Q5（噪声，amp 0.004）为开麦近静音 |
| 客户端行为 | 全部进入同一 club 房间、`autoMic` 开麦、同一小队；每个客户端通过 `setAudioGain(…, 2)` 把所有远端成员设为 200% |
| 测试刺激说明 | 为让合成信号电平确定，测试内关闭了 Chrome 的噪声抑制（`noiseSuppression:false`）；v16 输入门限/高通/压缩、WebRTC/Opus、SFU、WebAudio 路由/分析器和 200% 增益全部保持启用 |
| 隔离/隐私 | 不使用真实麦克风、不使用你的 Chrome profile、不读系统音频、不连接生产 SFU/房间 |

被测网页文件哈希（与 2027-01-01 15:25 上线的线上文件一致）：

- `index.html` `318edf4350b110eff4cb3276c9ca086d51bb0959902b300a0ca37b4126aa497d`
- `app.js` `bf8cc605bca5bd2363059e269ccda7f0ba8a8c94f385cd9000dc375a9e76a9a1`
- `performance.js` `1552d3b8185e43adcac1fff924c092878594fe0582254c8c1b5dcd8a8a41d852`
- `gate.js` `f21bf0ad1997b01c5a4764d2c76d757d8a382d92d65cb3ed0d72f33dd706f43d`
- `style.css` `5ef685227c92f782b7868deecf753e42cb9eacddd3a9035e46bc3f67f2181d61`
- `servers.js` `0387a2f7336d96fae9de68f588ce1cbcaf460be403e8481d64b8ac85a4be3915`

## 2. 每台客户端结果

| 客户端 | 角色 | 远端路由 | 说话高亮（远端） | 20 窗口静默数 | 平均 RMS | 峰值 | 说话者路由 RMS | 近静音路由 RMS | 入站音频流/包 |
|---|---|---|---:|---:|---:|---:|---|---|---|
| QA-T1 | 说话者 | 4 | T2 亮；3 静音不亮 | 0/20 | 0.2801 | 0.5532 | T2=0.2147 | 0.0026 ×3 | 4 / 1,823 |
| QA-T2 | 说话者 | 4 | T1 亮；3 静音不亮 | 0/20 | 0.3374 | 0.6273 | T1=0.2605 | 0.0026 ×3 | 4 / 3,292 |
| QA-Q3 | 开麦近静音 | 4 | T1、T2 亮；2 静音不亮 | 0/20 | 0.3429 | 0.8649 | 0.2604 / 0.2149 | 0.0026 ×2 | 4 / 4,695 |
| QA-Q4 | 开麦近静音 | 4 | T1、T2 亮；2 静音不亮 | 0/20 | 0.3468 | 0.8632 | 0.2594 / 0.2149 | 0.0026 ×2 | 4 / 6,099 |
| QA-Q5 | 开麦近静音 | 4 | T1、T2 亮；2 静音不亮 | 0/20 | 0.3429 | 0.8636 | 0.2601 / 0.2145 | 0.0026 ×2 | 4 / 7,459 |

每台客户端上的共同图结构（由注入的真实 WebAudio/API 审计与 `soundIsleAudioDebug` 同时观测）：

| 观测 | 每台客户端 |
|---|---|
| App MediaStreamSource 总数 | **5** = 4 个远端路由 + 1 个本机输入采集 |
| 每条远端 mic 轨的 App MediaStreamSource | **1**（就是路由） |
| 非路由 App Source | 1（本机输入采集；不是远端电平表） |
| 本机 outgoing mic track 上的二次 Source | **0** |
| MediaElementSource | **0** |
| 每条远端路由的说话 Analyser | 存在，且与路由同 `outputCtx`；路由 Source 类型 `MediaStreamAudioSourceNode` |
| 静音/锚点 | 4 条锚点均 muted、paused=false、播放推进 |
| 200% | 4 条远端路由均 level=2、targetGain=2、GainNode=2 |

> 说明：结果 JSON 中的 `inbound.maxAudioLevel` 为 0，是因为 Chrome 的该统计字段在此无头配置下没有提供非零 `audioLevel`；入站有效音频由 `packetsReceived`/`bytesReceived`、各路由 Analyser RMS 与 master 连续性实测共同证明。

## 3. 断言清单（15/15 通过）

1. 5 个客户端加入同一本地 SFU 房间，每台 peers=5；
2. 5 个客户端上下行 PeerConnection 均 connected，本机麦克风 live；
3. 每台客户端 4 条远端 mic 路由活跃、锚点播放、输出 AudioContext running；
4. 每条远端 mic 轨恰好 1 个 App MediaStreamSource（路由），0 个额外/二次源；
5. 每台客户端全房间恰好 5 个 App MediaStreamSource（4 路由+1 采集）、0 MediaElementSource；
6. 本机 outgoing mic track 无任何二次 MediaStreamSource；
7. 4 条路由都复用同 outputCtx 的说话 Analyser，且 Source 类型为 MediaStreamAudioSourceNode；
8. 说话高亮与角色匹配（远端说话者亮、开麦近静音不亮）；
9. 每台客户端所有远端 mic 均设到 200%（targetGain=2、GainNode≈2）；
10. 每台客户端都能通过远端路由听到说话者（路由 RMS>0.02）；
11. 开麦近静音成员在 200% 下仍保持近静音（路由 RMS<0.02）；
12. 每台客户端收到 4 条真实入站音频 RTP 流且收到包；
13. 每台客户端最终 master 3 秒内 20/20 窗口有音频、无静默断点、峰值<1.0、平均 RMS>0.02；
14. 无页面/应用错误；
15. 无本地 SFU/WS 代理传输错误。

## 4. 与原始 5 人卡顿的对应关系

原始报告是“线上 v14 网页版，5 人全开麦，有人调 >100%，无人共享屏幕，多人反馈断续/机器人音”。本测试覆盖了修复针对的同一图结构：

- v14 的旧链路是每台客户端 4 条远端 mic 各被播放 + `speechMeter` 第二次消费；本测试确认 v16 在**真实 SFU + 真实 Opus 解码**下，每台客户端仍是 4 条远端 mic 轨，但每条轨只有 1 个路由 Source（0 二次源）。
- 旧 v14 的 >100% 音量走 `createMediaElementSource`；本测试中 4 条远端路由全部 200%，输出连续、无削波，且 0 个 MediaElementSource。
- 真实 SFU 路由、Opus 编解码、说话高亮与 3 秒 master 连续性均在真实浏览器中验证，不再只是合成路由图。

## 5. 未覆盖 / 仍需现场确认

- **测试 SFU 是本机临时实例**，不是生产 `wwryuyin.online` 的固定 club 房间；生产房间只有唯一固定房间，直接加入 5 个自动化客户端会打扰真实成员，因此没有这样做。生产网页静态文件已核验与测试包逐字节一致。
- 测试没有使用物理声卡/真实麦克风/真实网络，也没有人类听感；它验证真实 WebRTC/Opus/SFU 与 v16 音频图，但不能替代对真实硬件/网络条件下“听感完全不卡”的最终确认。
- 浏览器的噪声抑制在测试中关闭以保证合成信号电平确定；真实默认开启噪声抑制时，说话电平会不同（这不影响图结构修复）。
- 真实 5 人线上房间的最终听感仍需你或朋友强制刷新后反馈；如果生产端仍出现卡顿，请把设置里的诊断文本发我。

## 6. 复跑方法

```powershell
# 1) 从当前原生 rc.14 源码构建本地 SFU（CGO_ENABLED=0；使用你的 Go 可执行文件）
cd native-app/app
$env:CGO_ENABLED='0'; $env:GOOS='windows'; $env:GOARCH='amd64'
go build -trimpath -buildvcs=false -o $env:TEMP\SoundIsle-v16-e2e-server.exe .

# 2) 五个隔离 headless Chrome + 本地 SFU + 本地 v16 门户
cd <web-v16-fix 工作树>
node scripts/e2e/five-client-sfu.mjs `
  --server $env:TEMP\SoundIsle-v16-e2e-server.exe `
  --out tests/browser/results/five-client-sfu-e2e.json
```

脚本会检查 17839/18080 端口占用；测试结束会杀掉自己启动的本地 SFU、关闭 5 个 Chrome 并删除临时目录。完整结果见 `tests/browser/results/five-client-sfu-e2e.json`。
