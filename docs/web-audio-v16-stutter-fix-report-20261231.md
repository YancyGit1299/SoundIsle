# 网页端 5 人语音卡顿修复（web-v16-audio-fix1）

修复日期：2026-12-31（北京时间）；上线时间：**2027-01-01 15:25（北京时间）**。分支：`test/web-audio-v16`；修复提交：`6ec9675`；发布/标签：`web-v16-audio-fix1`（`c5332ea`）；部署记录提交见分支历史。基线：`web-v15-audio-beta1`（`56537d2`），更早线上好版本：`web-v14-good-20261230`（`2906d97`）。

## 0. 结论摘要

用户反馈“5 人一起语音就卡起来了”，确认是 **Chrome 网页版线上 v14**：5 人房、5 个麦克风全开、有人把队友音量调到 100% 以上、没有人共享屏幕、多人反馈**断续 + 机器人/爆音**，且即使只有 1 人说话也卡。

根因是**每条远端麦克风被重复接入 WebAudio**：

- v14/v15-beta1 的说话高亮 `speechMeter` 对每个远端 mic 调用 `createMediaStreamSource(new MediaStream([track]))`，在播放链路之外再开一个 WebAudio 消费源；5 人房 = 每台客户端 4 条远端 mic，也就是每台客户端额外多出 4 个消费源。
- v14 在把队友音量调到 >100% 时，还使用 `createMediaElementSource(<audio srcObject=MediaStream>)`；真实 Chrome 159 已验证该路径对 MediaStream 会静音/异常。
- v15-beta1 虽然把远端播放统一成 `MediaStreamAudioSourceNode → Gain → 总线 → 限幅`，但**没有修改 `speechMeter`**，仍然每条远端 mic 多开一个 MediaStreamSource。因此仅部署 v15-beta1 不能修掉这个问题。

v16 的修复：

1. 远端说话高亮改为复用**已有路由 Source**：在同一个 `outputCtx` 里从 `route.src` 扇出一个被动 `AnalyserNode`，不再新建任何 MediaStreamSource。
2. 本机说话高亮改为复用已有输入处理器的 `gate`/`gain` 节点；无 AudioWorklet 的回退电平表也改为复用输入 `GainNode`，不再二次拉取 outgoing track。
3. 路由释放时断开并清空说话 Analyser / 电平表；>100% 音量继续走 v15 的统一 WebAudio 路径（全程无 `createMediaElementSource`）。
4. 新增真实 Chrome `five-mics` 回归组，直接覆盖“本机开麦 + 4 路远端全开麦 + 全员 200% + 仅 1 人说话”场景。

验证结果：**Node 60/60；真实无头 Chrome 159 共 12 组 446/446 断言 + 安全 14/14**。5 人回归组实测每路远端只有 1 个 App MediaStreamSource（即路由 Source），全房间只有 5 个 Source（4 路由 + 1 本机输入采集），旧重复源=0；说话高亮和静音清除正常；最终 master 峰值 0.6397、RMS≈0.452（可听、无削波）。

此外，上线后追加了**真实 SFU 五客户端端到端测试**：本地临时 SoundIsle SFU（club 模式）+ 5 个独立无头 Chrome 159 + 各自 fake-audio WAV（2 人说话、3 人开麦近静音），所有客户端真实互连、4 路远端均设 200%。结果 **15/15 断言通过**：每台客户端全房间只有 5 个 App Source（4 路由 + 1 输入采集）、每条远端轨只有 1 个路由 Source；每台客户端 20/20 个 150ms master 采样窗口有声（0 静默）、峰值 0.553–0.865（<1.0）、平均 RMS 0.280–0.347；详见 [真实 SFU 五客户端 E2E](web-v16-five-client-real-sfu-e2e-20270101.md)。

**v16 已于 2027-01-01 15:25（北京时间）正式上线**，部署前 v14 备份位于 `/root/wwryuyin.online.before-web-v16-audio-fix1-20270101-152533`。服务器无法直连 GitHub / 外网镜像，发布包通过阿里云 Workbench 文件管理上传到 `/tmp`，校验 SHA-256 后执行 `update-web.sh`；只替换 8 个网页文件并重载 Nginx，**没有重启音岛后端**。线上已核验 HTTP 200、首页引用 `20261231-audio-fix1` / `web-v16-audio-fix1`；真人 5 人房间听感验收仍需参与者在强制刷新后进行。

## 1. 用户反馈与确认条件

| 项 | 用户确认 |
|---|---|
| 客户端 | Chrome 打开的线上网页版（`wwryuyin.online`，线上 v14），不是 Windows 原生版 |
| 卡的表现 | 声音一卡一卡/断续；机器人音、金属音、爆音/破音 |
| 触发 | 5 人在房间里就卡，即使只有 1 人说话；不是只在多人同时开口时 |
| 共享屏幕 | 没有人共享屏幕，用户也没有观看共享 |
| 影响范围 | 房间里多个人都反馈卡 |
| 麦克风 | 5 个麦克风都开着（不说话也开着） |
| 音量 | 用户把部分队友音量调到过 100% 以上 |

这些条件把问题指向**客户端音频图随远端麦克风数量增长**：没有视频/共享负载，问题仍随“开麦的远端数量”出现，并且多台客户端同时受影响。v14/v15 的重复源数量正好是“远端开麦人数”，5 人房每台客户端 4 条。

## 2. 根因：同一条远端音轨被两个 WebAudio 图消费

### 2.1 v14（当前线上）

```text
远端 mic track
  ├─ <audio>.srcObject = new MediaStream([track])        （直接播放；音量 ≤100% 时）
  └─ speechMeter: createMediaStreamSource(new MediaStream([track]))
        → AnalyserNode（只用于"说话中"高亮，位于输入 AudioContext）

若用户把该成员音量调到 >100%：
  <audio> → outputCtx.createMediaElementSource(audio) → gain → limiter → outputCtx.destination
  同时 speechMeter 仍另开一个 MediaStreamSource
```

- `site/performance.js` 旧 `speechMeter(p,t)` 的代码是 `ac.createMediaStreamSource(new MediaStream([t]))`；它只为每 160ms 读一次时域峰值，却让同一轨道多了一个 WebAudio 消费路径。
- `site/app.js` 旧 `ensureBoostedAudio(a)` 在 >100% 时调用 `outputCtx.createMediaElementSource(a)`。v15 的真实 Chrome 159 对照已经证明：MediaStream 挂到 `<audio>` 后再经 `createMediaElementSource` 接入 WebAudio 会输出静音；在真实 GUI 中还可能表现为异常/失真。
- 5 人全开麦 ⇒ 每台客户端 4 个 `speechMeter` 附加源；每个把音量调到 >100% 的成员还会叠加 MediaElementSource 路径。

### 2.2 v15-beta1（已打的测试标签，未上线）

v15-beta1 把远端播放路径改为：

```text
muted <audio> 锚点（只驱动解码）
MediaStreamAudioSourceNode(route.stream) → per-route Gain → 共享 bus Gain
  → DynamicsCompressor → WaveShaper(outputGuard) → 单一 outputCtx → setSinkId
```

这条路径本身是正确的，但 `site/performance.js` 的 `speechMeter` 被原样保留：

```text
v15-beta1 远端 mic：
  ├─ muted <audio> 锚点
  ├─ MediaStreamAudioSourceNode（outputCtx，播放）
  └─ speechMeter MediaStreamAudioSourceNode（输入 ctx，高亮）  ← 重复消费
```

因此 v15-beta1 在 5 人全开麦时仍会有重复源。修复前从 `web-v15-audio-beta1` 标签（`56537d2`）重新运行验收得到：

| 场景 | v15-beta1 修复前 |
|---|---|
| `routing`：2 条远端路由 | `mediaStreamSources=3`（2 路由 + 1 speechMeter） |
| `lifecycle`：30 条远端路由 | `appSourcesCreated=60`、`meterSources=30`（30 路由 + 30 speechMeter） |
| `lifecycle` 离开后 | 60 个 Source 全部断开（说明重复源确实创建过） |

### 2.3 v16（本修复）

```text
远端 mic：
  muted <audio> 锚点（只驱动解码）
  route.src = MediaStreamAudioSourceNode(route.stream)   ← 每轨唯一
     ├─ route.gain → 共享 bus → DynamicsCompressor → WaveShaper → outputCtx
     └─ AnalyserNode（被动扇出，仅用于说话高亮；不接 destination、不建新流）

本机 mic：
  getUserMedia → 输入 MediaStreamAudioSourceNode → filter → gate/gain → MediaStreamDestination（发送）
                                                     └─ AnalyserNode（说话高亮）
```

- Chromium 的 WebRTC 抖动缓冲/媒体管线与 WebAudio 按各自的处理量子调度；同一条远端/媒体轨道被多个 WebAudio 源拉取会产生不同步消费，容易表现为 crackle/断续/机器人音。问题随同时被拉取的轨道数增加；5 人全开麦正好把每台客户端的重复源从 0 提高到 4。外部同类现象报告可参考 [Schnee111/shorekeeper-cascade-client#1](https://github.com/Schnee111/shorekeeper-cascade-client/issues/1)（仅作旁证，本修复的判断主要基于本仓库代码与真实 Chrome 验收）。
- 5 人房场景下，每台客户端都同时具备“4 条远端 mic + 本机输入”，因此能解释为什么**多人都反馈卡**；没有共享屏幕也能发生；只开 1 人说话时，4 条远端开麦轨仍然都在被拉取，因此仍然卡。

## 3. 修改内容

### 3.1 说话电平表复用已有音频图

- `site/performance.js`
  - 新增 `bindSpeechMeter(p,node,ac,{register})`：在已有节点上创建 `AnalyserNode` 做被动扇出，返回幂等的清理函数。
  - `speechMeter(p,route)`：只接受**已经创建的路由**，使用 `route.src` 与 `route.ctx`，把 Analyser 记到 `route.speechAnalyser`。
  - 新增 `inputSpeechMeter(p,track)`：本机输入用 `processors.get(track).gate || gain`，不再从 outgoing mic track 新建 MediaStreamSource。
- `site/app.js`
  - `attach(p,k,t)`：先 `createAudioRoute`，再按 `p === self` 选择 `inputSpeechMeter` 或 `speechMeter(p, p.audioRoutes?.mic)`；不再在 attach 开头为远端新建 MediaStreamSource。
  - `releaseAudioRoute` / `removePerson`：清理 `p.stopMeter`，并断开/清空 `route.speechAnalyser`；释放后再置空引用。
  - `ensureBoostedAudio` 记录 `route.ctx = ac`；`addPerson` 初始化 `speaking:false`，保证静音/无电平表成员的状态为确定的布尔值。
  - 无 AudioWorklet 的回退电平表从 `meter(track,on)`（二次 MediaStreamSource）改为 `meterNode(p.gain,on)`（复用输入 GainNode）。
- **未改变**：v15 的统一远端路由、Gain/总线/限幅/安全 WaveShaper 参数、输出设备选择与恢复、自动播放解锁、SRTP/SFU/信令协议、输入门限/AGC 策略、码率。
- **>100% 音量**：继续使用统一 WebAudio 路由，全程不使用 `createMediaElementSource`；Chrome 159 的 `architecture` 证据仍会重新验证 MediaElementSource 对 MediaStream 不可用。

### 3.2 测试与版本

- 新增真实 Chrome 组 `five-mics`（`tests/browser/suites/five-mics.mjs`），并接入 `run-audio-acceptance.mjs` 的 `SUITES` 与安全 join/offer 检查。
- `routing` 增加“无额外电平 Source、高亮由路由 Analyser 驱动”的断言；`lifecycle` 的 App Source 期望从 60/轮改为 30/轮，并断言 `meterSources=0`。
- Node 回归新增静态架构断言：`app.js` 只有输入采集与远端路由两处 `createMediaStreamSource`；`performance.js` 不允许出现 `createMediaStreamSource`；`meterNode` 不能重建源。
- 版本：`web-v16-audio-fix1`，缓存 `20261231-audio-fix1`，界面标记 `网页音频修复版 v16-fix1`，隔离路径 `/beta/audio-v16/`。
- 发布构建脚本 `scripts/build_web_release.py` 更新版本、路径、默认摘要/测试说明，并生成本包。

## 4. 验证

### 4.1 Node 回归

```text
node --test tests/audio-diagnostics.test.mjs tests/audio-playback.test.mjs \
  tests/gate.test.mjs tests/screen-share.test.mjs tests/capture-switch-logic.test.mjs
tests 60 / pass 60 / fail 0
```

### 4.2 真实无头 Chrome 159 全量验收

命令：`node scripts/browser/run-audio-acceptance.mjs --group=all`（隔离 headless Chrome；不连生产/SFU；无可见窗口）。

| 组 | 结果 | 断言 |
|---|---|---:|
| architecture | PASS | 13/13 |
| routing | PASS | 49/49 |
| volume | PASS | 44/44 |
| lifecycle | PASS | 66/66 |
| output | PASS | 27/27 |
| diagnostics | PASS | 45/45 |
| bitrate | PASS | 39/39 |
| gate | PASS | 50/50 |
| defaults | PASS | 55/55 |
| rejoin | PASS | 28/28 |
| multi-talker | PASS | 15/15 |
| **five-mics（新增）** | **PASS** | **15/15** |
| 安全断言 | PASS | 14/14 |

汇总：**12/12 组，446/446 断言，安全 14/14**。脱敏结果见 `tests/browser/results/summary.json` 与 `summary.md`（Git 分支 `test/web-audio-v16` @ `6ec9675`）。

### 4.3 5 人全开麦回归（five-mics）实测

场景：本机通过真实 `#mic` 点击打开 fake 麦克风；注入 4 个远端成员，全部 `mic=true`；4 路远端成员音量均设 **200%**；仅第 1 路说话（amp 0.25），其余 3 路开麦但近静音（amp 0.0001）。5 个麦都处于开状态。

| 指标 | 实测 |
|---|---|
| 远端路由 | 4 条，全部 `reason=ok`，`targetGain=2`、GainNode≈2、锚点 muted/paused=false |
| 每路远端 App MediaStreamSource | **1**（就是路由 Source）；`meterSources=0`；`liveSources=1` |
| 全房间 App MediaStreamSource | **5** = 4 路路由 + 1 路本机输入采集（v15-beta1 同场景还会多出 4 个远端 SpeechMeter Source 和 1 个本机 outgoing-track SpeechMeter Source，共 10 个） |
| 本机 outgoing mic track 上的额外 Source | **0** |
| 远端高亮 | 4 路均复用同 outputCtx 的路由 Analyser；说话者 `speaking=true`、`talk=true`；另外 3 路 `speaking=false` |
| 静音语义 | 说话者经真实 `state` 消息置 `mic=false` 后高亮清除，路由仍保留、activeRoutes=4 |
| 真实 master 最终输出（3 个窗口） | 峰值 **0.6397**（<1.0）；RMS **0.4520 / 0.4521 / 0.4522**（>0.02，可听） |
| 页面/应用错误 | 0 |

> 说明：五路中只有一路说话时，单路 0.25×2 的理论峰值约 0.5；实测 0.6397 来自合成波形/路由纹波，仍明显低于满刻度，且主限幅实际有轻微介入（reduction 最小约 -0.93 dB）。

### 4.4 其他关键回归

- `routing`：2 条远端路由 → App Source **2**（2 路由 + 0 电平表）；真实说话高亮 `qa-voice speaking=true / tile.talk`，共享声音不亮；路由 Source 上的 Analyser 与路由同 `outputCtx`。默认 100% 与 200% 路径真实 RMS 仍正常。
- `lifecycle`：30 条远端路由 → App Source **30**（30 路由 + 0 电平表）；批量/逐个释放后路由 Source 全部 disconnect；GC 后 `MediaStreamAudioSourceNode`、应用 `GainNode`、应用 `AudioContext` 存活均为 0。
- `multi-talker`：8 路高电平合成语音 × 200% 最终 guard 输出峰值 **0.9216**（<0.99）、RMS **0.4441**；主 limiter 显著介入（最小约 -14.47 dB）。
- `architecture`：再次实测 MediaElementSource 对 MediaStream 输出 0，StreamSource + muted 锚点输出可听；v16 仍不使用 MediaElementSource。

### 4.5 修复前后对照

| 观测 | v15-beta1（从标签重跑） | v16（本次） |
|---|---:|---:|
| routing：2 路由时 App Source / meter Source | 3 / 1（`mediaStreamSources=3`） | **2 / 0** |
| lifecycle：30 路由时 App Source / meter Source | 60 / 30 | **30 / 0** |
| five-mics：4 远端全开麦时每路源数 | 无该组；按旧 `speechMeter` 逻辑每路 2 | **1（路由）** |
| 5 人场景最终输出 | 未做（v15 beta 未上线） | 峰值 0.6397、RMS≈0.452 |
| 线上可用性 | v15-beta1 未上线（历史） | v16 **已于 2027-01-01 15:25 上线**；v14 备份保留 |

## 5. 发布包与部署

### 5.1 产物

- 目录：`release/web-v16-audio-fix1/`
- 压缩包：`release/SoundIsle-Web-v16-audio-fix1.tgz`
  - **69,124 字节**
  - SHA-256：`8bba737b5a8dc6fcc42a470124c8491582da7308689b86c13152e0855953310c`
- 包内：`web/`（8 个静态文件）、`SHA256SUMS`、`README.md`、`install-beta.sh`、`update-web.sh`。
- 包内网页与 `site/` 当前文件逐字节一致；`SHA256SUMS` 逐项校验通过。

### 5.2 线上部署记录（2027-01-01 15:25 北京时间，已执行）

- 服务器无法直连 GitHub / GitHub Raw / jsDelivr（均连接超时，且没有代理环境变量），因此没有采用服务器端 `curl` 下载。
- 通过阿里云 Workbench 文件管理，将本机 `release/SoundIsle-Web-v16-audio-fix1.tgz` 上传到服务器 `/tmp/`；上传后实测 **69,124 字节**、SHA-256 `8bba737b5a8dc6fcc42a470124c8491582da7308689b86c13152e0855953310c`，与发布包一致。
- 解压到 `/tmp/wwryuyin-v16-deploy/web-v16-audio-fix1/`；`sha256sum -c SHA256SUMS` 11 项全部 `OK`；随后执行 `cd /tmp/wwryuyin-v16-deploy/web-v16-audio-fix1 && sudo bash update-web.sh`。
- 实际输出：`nginx: configuration file /etc/nginx/nginx.conf test is successful`；`SoundIsle web-v16-audio-fix1 installed. Backend was not restarted.`
- 部署前备份：**`/root/wwryuyin.online.before-web-v16-audio-fix1-20270101-152533`**。
- 安装后逐文件 `cmp -s` 对照包内 `web/`：`index.html`、`app.js`、`performance.js`、`style.css`、`gate.js`、`servers.js`、`logo.svg`、`isle.svg` **全部 MATCH**。
- 服务状态：`nginx`、`soundisle-pc.service`、`soundisle-pc-health.timer` 均 `active`；后端未重启，Nginx 仅重载。
- 线上验证：服务器侧 `https://wwryuyin.online/` 返回 HTTP 200；`index.html` 已含 `20261231-audio-fix1`、`web-v16-audio-fix1`，不再含 `share-quality8`；站点外部抓取 HTTP 200。线上文件哈希与包内一致：
  - `app.js`：`bf8cc605bca5bd2363059e269ccda7f0ba8a8c94f385cd9000dc375a9e76a9a1`
  - `performance.js`：`1552d3b8185e43adcac1fff924c092878594fe0582254c8c1b5dcd8a8a41d852`
  - `index.html`：`318edf4350b110eff4cb3276c9ca086d51bb0959902b300a0ca37b4126aa497d`

### 5.3 备选：安全预发（本次未使用）

本次按用户“更新吧”的指示直接执行了带备份的正式替换，没有使用 `/beta/audio-v16/` 预发路径。如后续需要预发，可在服务器执行：

```bash
# 上传后解压
cd /root
tar xzf SoundIsle-Web-v16-audio-fix1.tgz
cd web-v16-audio-fix1
bash install-beta.sh
```

- `install-beta.sh` 先做 `sha256sum -c SHA256SUMS`，然后只写入 `/var/www/wwryuyin.online/beta/audio-v16/`；
- **不修改线上根目录、不重载 Nginx、不重启后端**；
- 测试地址：<https://wwryuyin.online/beta/audio-v16/>；
- 所有参与者需要 `Ctrl+F5` 强制刷新并重新进房（旧页面不会自动换脚本）。

### 5.4 再次替换与回退（本次已执行）

本次实际执行的正式替换命令：

```bash
cd /tmp/wwryuyin-v16-deploy/web-v16-audio-fix1
sudo bash update-web.sh
```

脚本先校验 `SHA256SUMS`，备份现有根目录到
`/root/wwryuyin.online.before-web-v16-audio-fix1-20270101-152533`，再替换 8 个网页文件，执行 `nginx -t` 与 `systemctl reload nginx`；**不会重启音岛后端**。修改的是静态资源，不需要重启 SFU/信令。

本次回退命令（恢复 v14）：

```bash
sudo cp -a /root/wwryuyin.online.before-web-v16-audio-fix1-20270101-152533/. /var/www/wwryuyin.online/
sudo nginx -t && sudo systemctl reload nginx
```

也可使用 `web-v14-good-20261230` 标签 / `release/SoundIsle-Web-v14-auto-recovery.tgz` 重新部署 v14。v14 备份、v15 标签与包全部保留。

## 6. 验收边界与未验证

- 本报告 12 组无头 Chrome 验收使用**隔离 headless Chrome + 合成远端音轨 + fake 麦克风**；此外上线后在**本地真实 SFU** 上做了五客户端 E2E（真实 WebRTC/Opus + 真实转发，2 说话/3 开麦近静音，15/15 通过），见 [真实 SFU 五客户端 E2E](web-v16-five-client-real-sfu-e2e-20270101.md)。但仍未使用**生产固定房间、真实物理声卡/麦克风、真实公网网络或人类听感**；因此“线上 5 人不再卡”仍需要参与者强制刷新后真人复验。
- 没有测试真实蓝牙/USB/HDMI 切换、真实声学回声、真实系统声音采集；这些是 v15 起就存在的边界，本轮未改相关策略。
- 共享声音立体声端到端仍受现有 SFU/SDP 不含 `stereo=1` 限制；本轮未改 SFU/协议。
- 2027-01-01 15:25 已上线 v16：只替换 8 个网页文件并重载 Nginx，**未重启后端、未修改 Nginx 配置、未查询生产 `/stats`**；已核验公网 HTTP 200、首页新版本标记、8 文件与包逐字节一致。真实参与者页面是否全部刷新仍需现场确认；首次上线没有走 beta 预发路径，5 人听感验收直接在线上进行。
- 上线后验证建议：所有参与者 `Ctrl+F5` 后进入同一房间，5 人全开麦，部分成员音量调到 200%，先由 1 人说话，再由多人同时说话；设置面板应显示“网页音频修复版 v16-fix1”。如仍有卡顿，请反馈“设置 → 音视频设置”中的诊断文本。若需回退，按 §5.4 使用 `/root/wwryuyin.online.before-web-v16-audio-fix1-20270101-152533` 恢复 v14。

### 6.1 回退到 v14 时的临时缓解（历史参考）

若因任何原因回退到 v14，仍有上述两条问题路径，可以临时：

1. 把所有队友音量先调回 **100%**（避免 >100% 触发 `createMediaElementSource`）；
2. 不说话的人先关麦（减少每台客户端被重复拉取的远端 mic 数量）。

这只是减少触发条件，不是修复；v16 上线后不再需要。若回退到 v14 则仍适用。

## 7. 文件索引

- `site/performance.js`：`speechMeter` / `inputSpeechMeter` / `bindSpeechMeter`（复用现有图）。
- `site/app.js`：`meterNode`、`attach` 顺序、`speechAnalyser` 清理、`route.ctx`、版本常量。
- `site/index.html`、`site/style.css`：缓存版本与界面标记。
- `tests/audio-playback.test.mjs`、`tests/audio-diagnostics.test.mjs`：静态架构断言。
- `tests/browser/suites/five-mics.mjs`：5 人全开麦回归；`routing.mjs` / `lifecycle.mjs` 同步更新源计数与高亮断言。
- `tests/browser/results/summary.json`、`summary.md`：本次 12 组完整脱敏结果。
- `release/web-v16-audio-fix1/`、`release/SoundIsle-Web-v16-audio-fix1.tgz`：发布包。
- `scripts/build_web_release.py`：可复现构建。
- `scripts/e2e/five-client-sfu.mjs`、`tests/browser/results/five-client-sfu-e2e.json`：[真实 SFU 五客户端 E2E](web-v16-five-client-real-sfu-e2e-20270101.md) 脚本与脱敏结果（本地 SFU、5 个 Chrome、15/15 断言）。
