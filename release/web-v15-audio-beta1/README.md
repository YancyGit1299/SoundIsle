# 音岛 SoundIsle · 网页端音频测试版（web-v15-audio-beta1）

网页端音频质量测试版（web-v15-audio-beta1）：统一远端音频 WebAudio 路由、节点与设备释放、可复制远端诊断、说话门限/输入增益重做、共享声音 96 kbps 与统一输出设备；全部合并在同一个测试版。

- 缓存版本：`20261230-audio-quality1`
- 源码分支/标签：`test/web-audio-v15` / `web-v15-audio-beta1`
- 基线好版本：`web-v14-good-20261230`（网页 v14，`share-quality8`）
- 测试版不覆盖线上根目录、不修改 SFU/信令/端口、不重启后端。`update-web.sh` 是正式的备份/替换脚本，**未获确认不要执行**；`install-beta.sh` 只把文件放到独立子路径，供在线测试。
- 隔离测试地址（安装后）：<https://wwryuyin.online/beta/audio-v15/>
- 回退：线上 v14 备份或 Git 标签 `web-v14-good-20261230`。

## 包内容

- `web/`：完整静态网页文件；
- `SHA256SUMS`：目录与网页文件校验和；
- `update-web.sh`：正式替换线上根目录（备份 + 校验 + nginx -t + 只重载 Nginx）；
- `install-beta.sh`：安装到独立 `/beta/audio-v15/` 路径，不重载 Nginx、不重启后端（仅在 `--include-beta` 时生成）。

## 验证摘要

Node 回归 59/59；真实无头 Chrome 159 验收 11 组 427/427 断言 + 安全 14/14（含 8 路多人限幅、leave/rejoin 开麦、30 路生命周期/GC、设备失效回退）。真实蓝牙/USB、真人 30 人、真实 SFU 与立体声协商仍需现场验收。详见仓库 docs/web-audio-quality-beta1-report-20261230.md。

## 验收边界

- 自动化结果是真实无头 Chrome + 合成音频/故障注入；不等同于真实蓝牙、USB 声卡、HyperX/HDMI 切换或真人 30 人网络通话。
- 立体声是否端到端生效取决于浏览器 SDP 与现有 SFU 协商；本包不修改服务器协议，若协商为单声道会如实记录。
- 原生 Windows 端本轮未改动，仍为 `0.2.0-rc.6`。
