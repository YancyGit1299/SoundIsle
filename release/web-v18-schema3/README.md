# 音岛 SoundIsle · 网页音频诊断版（web-v18-schema3）

网页音频诊断版 v18-schema3：音频行为与 v17/v16 保持一致；诊断 schema 3 增加 silentConcealedSamples、jitterBufferDelayAvgMs、音频元素暂停/恢复配对与时间、route 创建/替换/释放计数、每轮累计值与窗口增量，并对昵称、设备标识、IP、本地路径和凭据脱敏；不改 SFU、码率、UDP 缓冲区或 AudioContext 路由。

- 缓存版本：`20270101-schema3`
- 源码分支/标签：`test/web-audio-v18` / `web-v18-schema3`
- 前序线上版本：`web-v17-diagnostics1`（`test/web-audio-v17` @ `5d9422d`，线上备份 `/root/wwryuyin.online.before-web-v17-diagnostics1-20270101-162646`）；v18 从 v17 切出，音频行为不变，仅扩展诊断 schema 3、隐私脱敏和自动化可观测性。
- 基线好版本：`web-v14-good-20261230`（网页 v14，`share-quality8`）；v15-beta1 保留但不要部署。
- 本包不覆盖线上根目录、不修改 SFU/信令/端口、不重启后端。`update-web.sh` 是正式的备份/替换脚本，**未获确认不要执行**；`install-beta.sh` 只把文件放到独立子路径，供在线测试。
- 隔离测试地址（安装后）：<https://wwryuyin.online/beta/audio-v18/>
- 回退：本次 `update-web.sh` 会自动生成 `/root/wwryuyin.online.before-web-v18-schema3-<时间>`；也可回退到 v17 备份 `/root/wwryuyin.online.before-web-v17-diagnostics1-20270101-162646` 或 Git 标签 `web-v17-diagnostics1`；更早回退 v16 标签 `web-v16-audio-fix1`。

## 包内容

- `web/`：完整静态网页文件；
- `SHA256SUMS`：目录与网页文件校验和；
- `update-web.sh`：正式替换线上根目录（备份 + 校验 + nginx -t + 只重载 Nginx）；
- `install-beta.sh`：安装到独立 `/beta/audio-v18/` 路径，不重载 Nginx、不重启后端（仅在 `--include-beta` 时生成）。

## 验证摘要

自动化门禁（Phase 5 发布演练，2027-01-02）：Node、无头 Chrome、本地 SFU 五客户端场景、UDP 损伤 08/09/10、网页-原生互通、30 分钟网页长稳（clean 379/379）与 30 分钟原生长稳；结果见仓库 docs/web-v18-phase5-release-report-20270101.md。自动化通过，真实设备听感待验证。

## 验收边界

- 自动化结果是真实无头 Chrome + 合成音频/故障注入，以及本地真实 SFU + 5 个隔离 Chrome 的 E2E；不等同于真实蓝牙、USB 声卡、HyperX/HDMI 切换或真人 5 人房间听感。
- 立体声是否端到端生效取决于浏览器 SDP 与现有 SFU 协商；本包不修改服务器协议，若协商为单声道会如实记录。
- 本包只包含网页静态文件，不包含 Windows 原生端变更。诊断 schema 3 导出/复制内容已脱敏：不含昵称、peer/设备标识、IP、本地路径、token、房间码、密码、私钥或原始音频；仍仅发送给项目团队。
