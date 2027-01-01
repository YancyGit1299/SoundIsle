# 音岛 SoundIsle · 网页音频诊断版（web-v17-diagnostics1）

网页音频诊断版 v17：音频行为与 v16 保持一致，只增加只读 WebRTC RTP 指标采集（packetsLost、jitter、jitterBufferDelay、concealedSamples、audioLevel、bytesSent、bytesReceived）、AudioContext/route/audio 元素暂停统计、只读本机路由实测信号与完整 JSON 诊断导出；不改音频路由、SFU、码率或 UDP 缓冲区。

- 缓存版本：`20270101-diagnostics1`
- 源码分支/标签：`test/web-audio-v17` / `web-v17-diagnostics1`
- 前序线上版本：`web-v16-audio-fix1`（`test/web-audio-v16` @ `c0efbdb`，线上备份 `/root/wwryuyin.online.before-web-v16-audio-fix1-20270101-152533`）；v17 直接从该分支切出，只增加诊断，不改动音频行为。
- 基线好版本：`web-v14-good-20261230`（网页 v14，`share-quality8`）；v15-beta1 保留但不要部署。
- 本包不覆盖线上根目录、不修改 SFU/信令/端口、不重启后端。`update-web.sh` 是正式的备份/替换脚本，**未获确认不要执行**；`install-beta.sh` 只把文件放到独立子路径，供在线测试。
- 隔离测试地址（安装后）：<https://wwryuyin.online/beta/audio-v17/>
- 回退：本次 `update-web.sh` 会自动生成 `/root/wwryuyin.online.before-web-v17-diagnostics1-<时间>`；也可回退到 v16 备份 `/root/wwryuyin.online.before-web-v16-audio-fix1-20270101-152533` 或 Git 标签 `web-v16-audio-fix1`。

## 包内容

- `web/`：完整静态网页文件；
- `SHA256SUMS`：目录与网页文件校验和；
- `update-web.sh`：正式替换线上根目录（备份 + 校验 + nginx -t + 只重载 Nginx）；
- `install-beta.sh`：安装到独立 `/beta/audio-v17/` 路径，不重载 Nginx、不重启后端（仅在 `--include-beta` 时生成）。

## 验证摘要

Node 61/61；真实无头 Chrome 159 共 12 组 455/455 断言 + 安全 14/14（2027-01-01 16:21，提交 34b5ab7）；本地真实 SFU 五客户端 E2E 22/22（独立 Chrome 159、真实 WebRTC/Opus、2 人说话、3 人开麦近静音、全员 200%）。自动化不含生产固定房间、真实声卡/蓝牙或真人听感；5 人房间测试仍需参与者 Ctrl+F5 后按测试指引执行。

## 验收边界

- 自动化结果是真实无头 Chrome + 合成音频/故障注入，以及本地真实 SFU + 5 个隔离 Chrome 的 E2E；不等同于真实蓝牙、USB 声卡、HyperX/HDMI 切换或真人 5 人房间听感。
- 立体声是否端到端生效取决于浏览器 SDP 与现有 SFU 协商；本包不修改服务器协议，若协商为单声道会如实记录。
- 本包只包含网页静态文件，不包含 Windows 原生端变更。诊断文本/JSON 可能包含队友名称、设备名称与网络诊断地址，仅发送给项目团队。
