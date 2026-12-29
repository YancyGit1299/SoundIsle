# 服务器端 SFU 诊断与原生观看端兼容修复（2026-12-30）

本轮修改的是 `/usr/local/lib/soundisle-pc/soundisle`（`--club` 模式）和 `/etc/soundisle-pc.conf`，网页静态文件、Nginx、systemd 单元和端口开放策略都没有改。部署在 **2026-12-30 03:47:44（北京时间）** 完成，重启前确认 0 个活跃 SFU 连接。

线上二进制 SHA-256 从 `7fc35db4d4e75325d15b8d746a87ccce37cda84715a5f6270f4ad1d822aefbb5` 更新为 `7d6c215650bfe6823f2e9634251080f686ea3e38543b15af9c09eb13b47a593f`。

## 1. 只监听本机的 SFU 诊断端点

新增一个默认关闭的诊断端点，由环境变量 `VOICE_STATS_ADDR` 启用：

```text
VOICE_STATS_ADDR=127.0.0.1:17840
```

代码强制校验绑定地址必须是 IPv4/IPv6 回环地址，拒绝 `0.0.0.0`、局域网地址等；不需要也不应该经过 Nginx 暴露。可在 Workbench 终端或 SSH 到服务器后读取：

```bash
curl -fsS http://127.0.0.1:17840/stats | python3 -m json.tool
```

### 返回内容

- `users`：当前用户、所在小队、麦克风/共享/共享声音状态、正在观看的人。
- `sources[]`：每一路正在发布的 `mic` / `screen` / `sound`：
  - `packetsIn`、`bytesIn`：SFU 实际读到的 RTP 包数与字节数。
  - `pliSent`：SFU 向发布者请求关键帧的次数。
  - `upstream`：Pion 入站 RTP 统计，包括 `packetsReceived`、`packetsLost`、`bytesReceived`、`jitterMs`、`pliCount`、`firCount`，以及 `nackCount`；`rttMs` 取自已选中的 ICE candidate pair。
  - `outputs[]`：每个观众的转发链路：
    - `queue` / `queueCapacity`：当前排队包数，容量 160。
    - `dropped`：队列溢出时丢弃的旧包累计数（只统计在发送前被丢弃的包）。
    - `packetsSent`、`bytesSent`：真正写入 Pion 发送轨的包数/字节数。
    - `nackPackets`、`nackRequests`：观众发来的 NACK 包数，以及其中请求重传的序号数。
    - `pliRequests`、`firRequests`：观众发来的关键帧请求次数。
    - `rrReports`、`fractionLost`、`totalLost`、`jitterMs`、`lastReportAt`：观众最新 RTCP Receiver Report 的丢包率、累计丢包、抖动与时间。
    - `viewerRttMs`：该观众 ICE candidate pair 的当前 RTT。
- `totals`：源数量、输出链路数量与累计队列丢弃数。

### 计数说明

- 观众侧 NACK/PLI/FIR/RR 来自 `sender.ReadRTCP()`，按发送轨道的 SSRC 归属，避免同一观众的多个轨道互相串数据。
- 入站丢包、抖动、PLI 由 Pion 的 stats interceptor 提供；队列丢弃由队列代码直接计数。
- Pion 自带的 inbound 统计看不到它自己的 NACK generator 发出的 NACK（生成器在拦截器链中位于 stats 之前）。本轮在拦截器链最内层加入了计数拦截器，所以 `upstream.nackCount` 是 SFU 实际发给发布者的 NACK 批次，而不是 Pion 旧字段的 0。
- `packetsSent` 只代表写入发送轨道的包；是否最终到达观众，应以 `nackPackets`、RR `totalLost`/`fractionLost` 和 `jitterMs` 为准。

## 2. 修复原生观看端收不到轨道

此前 SFU 给观众生成的轨道 ID 是 `<用户ID>-<槽位>-viewer`：

- 网页端用 `split('-')` 取前两段，所以不受影响；
- 原生端用 `strings.Cut(t.StreamID(), "-")` 只切一次，得到槽位 `screen-viewer` / `mic-viewer`，被当成未知槽位直接忽略。

本轮把观众侧轨道 ID 改回 `<用户ID>-<槽位>`。网页端解析仍取到同样的 `id` 和 `slot`，原生端也能正确识别 `mic`、`screen`、`sound`。修复后原本收不到画面/声音的原生观看端恢复正常。

## 3. 同时上线的转发分配优化

当前后端源码里已有一项此前未上线的 `fanout` 优化，本轮编译时一并生效：

- 每个观众仍拥有独立 RTP 头和独立队列；
- 同一个包的不变载荷在多个观众队列间复用，不再为每个观众 `append` 一份完整载荷，减少多人观看时的内存分配和 GC 压力；
- 广播路径的队列上限、丢旧包策略和 NACK/PLI 行为不变。

## 4. UDP 缓冲与网络核对

实际值与预期：

- `net.core.rmem_max = net.core.wmem_max = 4194304`（4MiB）；
- 代码请求 8MiB；Linux 按上限和记账翻倍后，`ss -m` 显示该 UDP socket 的 `rb=8388608`、`tb=8388608`（实际 8MiB）；
- `UdpRcvbufErrors`、`UdpSndbufErrors` 均为 0；`softnet` 无丢包；
- 因此没有修改 sysctl、网卡或 Nginx。

只有以后在诊断中看到持续队列丢弃、UDP 缓冲错误或 `softnet` 丢包时，才考虑提高 `net.core.rmem_max`/`wmem_max` 并重启服务生效。

## 5. 验证

### 自动化

- 新增 7 项单测：观众 NACK 计数、RR 解析、RTCP 内层计数、ICE RTT 选取、空快照、HTTP 方法与回环地址校验。
- 相关已有测试通过；`go vet .` 通过；带 `soundnative` 标签的 Windows 原生构建通过。

### 本机 SFU 集成测试

用现有本地测试房间和 `native/qa.py` 启动两个模拟客户端，跑 `auto`（H.264）与 `vp8` 两轮：

- 两端均输出 `gotAudio`；
- 共享端编码约 60fps，观看端 `received` 约 60fps、`decoded` 约 60fps；
- 诊断端点能看到 `QA_A/mic` 与 `QA_A/screen` 两路源、`QA_B` 的转发链路、PLI、RR 丢包/抖动和 RTT；
- 测试结束两端正常离房，端点回到 0 用户。

### 公网生产 SFU 集成测试

使用临时访客配置启动两个模拟客户端，在线上房间完成两轮 `auto` + `vp8` 测试（测试后清理客户端、临时配置与邀请数据）：

- 03:46 第一轮（`9fc5062…`）：观察到一次瞬时源端丢包——`packetsLost=54`，观众端 `nackPackets=15`、`nackRequests=370`、RR `fractionLost≈0.39%`，队列丢弃 `0`，RTT 约 16ms。该轮之后补上了准确的 SFU→发布者 NACK 计数。
- 03:48 最终构建（`7d6c215…`）：H.264 与 VP8 均通过，音频、60fps 收发/解码正常；本轮采样未复现丢包，RTT 约 20ms，队列丢弃 0。
- 最终检查时为 0 个活跃连接，`nginx`、`soundisle-pc.service`、`soundisle-pc-health.timer` 均为 active，UDP 错误计数为 0。

这些是模拟客户端和**原生测试端**的验证，不等同于真实玩家房间的 v12 A/B。真实房间仍需参与者强制刷新后重新共享，用这个端点采集实际数据。

## 6. 备份与回退

线上备份位于：

| 备份目录 | 二进制 SHA-256 | 说明 |
|---|---|---|
| `/root/soundisle-backup-before-sfu-stats-20261230-034436` | `7fc35db4…` | 改动前二进制与配置；完整回退用这份 |
| `/root/soundisle-backup-before-sfu-stats-20261230-034451` | `7fc35db4…` | 首次部署健康检查误判后自动回滚时的同版本备份 |
| `/root/soundisle-backup-before-sfu-stats-20261230-034744` | `9fc5062f…` | 第一版诊断构建；回退此份会恢复统计端点但丢失准确的上游 NACK 计数 |

完整回退到改动前（同时撤销原生观看端修复和诊断端点）：

```bash
sudo install -m 755 /root/soundisle-backup-before-sfu-stats-20261230-034436/soundisle /usr/local/lib/soundisle-pc/soundisle
sudo cp -a /root/soundisle-backup-before-sfu-stats-20261230-034436/soundisle-pc.conf /etc/soundisle-pc.conf
sudo systemctl restart soundisle-pc
```

## 7. 下一步

- 真实房间有用户时连续请求两次诊断端点，比较增量，确认共享端丢包、观众 NACK、服务器队列丢弃分别占多少。
- 当前只有按需查询，没有后台历史采样；如需趋势图，可再加定时采样或 Prometheus 指标。
- 若诊断证明新观众起播慢或丢包后恢复慢，再考虑关键帧门控/缓存；若观众多或弱网用户多，再评估 simulcast/SVC 分层转发。
- 原生采集、窗口接入和系统声音回环（含排除 `SoundCore.exe`）仍是独立任务。
