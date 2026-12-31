# 音岛 SoundIsle · 网页音频修复版（web-v16-audio-fix1）

网页端 5 人语音卡顿修复版（web-v16-audio-fix1）：统一远端音频路由 + 说话高亮复用现有音频图（不再为每条远端 mic 新建 MediaStreamSource）+ >100% 音量走 WebAudio。修复 5 人全开麦断续/机器人音。

- 缓存版本：`20261231-audio-fix1`
- 源码分支/标签：`test/web-audio-v16` / `web-v16-audio-fix1`
- 基线好版本：`web-v14-good-20261230`（网页 v14，`share-quality8`）；`v16` 是基于 `web-v15-audio-beta1` 的卡顿修复，补齐了 v15 的重复语音电平源问题。
- 本包不覆盖线上根目录、不修改 SFU/信令/端口、不重启后端。`update-web.sh` 是正式的备份/替换脚本，**未获确认不要执行**；`install-beta.sh` 只把文件放到独立子路径，供在线测试。
- 隔离测试地址（安装后）：<https://wwryuyin.online/beta/audio-v16/>
- 回退：线上 v14 备份或 Git 标签 `web-v14-good-20261230`；v15 测试版标签 `web-v15-audio-beta1` 保留。

## 包内容

- `web/`：完整静态网页文件；
- `SHA256SUMS`：目录与网页文件校验和；
- `update-web.sh`：正式替换线上根目录（备份 + 校验 + nginx -t + 只重载 Nginx）；
- `install-beta.sh`：安装到独立 `/beta/audio-v16/` 路径，不重载 Nginx、不重启后端（仅在 `--include-beta` 时生成）。

## 验证摘要

Node 60/60；真实无头 Chrome 159：12 组 446/446 断言 + 安全 14/14（含新增 five-mics 5 人全开麦/全员 200% 回归）。线上 v14 尚未改动；详见 docs/web-audio-v16-stutter-fix-report-20261231.md。

## 验收边界

- 自动化结果是真实无头 Chrome + 合成音频/故障注入；不等同于真实蓝牙、USB 声卡、HyperX/HDMI 切换或真人 30 人网络通话。
- 立体声是否端到端生效取决于浏览器 SDP 与现有 SFU 协商；本包不修改服务器协议，若协商为单声道会如实记录。
- 本包只包含网页静态文件，不包含 Windows 原生端变更；原生 rc.7–rc.14 在独立分支。真实 5 人 SFU/网络/声卡听感仍需部署后现场验收。
