# 音岛 SoundIsle · Windows 客户端队友包下载入口（web-v20-team1）

仅网页 UI 增量：顶部「下载客户端」现在下载已内置队友身份 SoundIsle.team 的 rc.18 队友包，解压即可运行，无需再导入 .team。公开下载链接会授予队友身份，只应发给可信朋友；如链接外泄请房主更换队友配置。音频/诊断版本与缓存仍为 web-v18-schema3 / 20270101-schema3；未包含 rc.19 预览改动。

- 缓存版本：`20270101-schema3`
- 源码分支/标签：`test/web-audio-v18` / `web-v20-team1`
- 前序线上版本：`web-v17-diagnostics1`（`test/web-audio-v17` @ `5d9422d`，线上备份 `/root/wwryuyin.online.before-web-v17-diagnostics1-20270101-162646`）；v18 从 v17 切出，音频行为不变，仅扩展诊断 schema 3、隐私脱敏和自动化可观测性。
- 基线好版本：`web-v14-good-20261230`（网页 v14，`share-quality8`）；v15-beta1 保留但不要部署。
- 本包不覆盖线上根目录、不修改 SFU/信令/端口、不重启后端。`update-web.sh` 是正式的备份/替换脚本，**未获确认不要执行**；`install-beta.sh` 只把文件放到独立子路径，供在线测试。
- 隔离测试地址（安装后）：<https://wwryuyin.online/beta/audio-v18/>
- 回退：本次 `update-web.sh` 会自动生成 `/root/wwryuyin.online.before-web-v20-team1-<时间>`；也可回退到 v17 备份 `/root/wwryuyin.online.before-web-v17-diagnostics1-20270101-162646` 或 Git 标签 `web-v17-diagnostics1`；更早回退 v16 标签 `web-v16-audio-fix1`。

## 包内容

- `web/`：完整静态网页文件；
- `SHA256SUMS`：目录与网页文件校验和；
- `update-web.sh`：正式替换线上根目录（备份 + 校验 + nginx -t + 只重载 Nginx）；
- `install-beta.sh`：安装到独立 `/beta/audio-v18/` 路径，不重载 Nginx、不重启后端（仅在 `--include-beta` 时生成）。

## 验证摘要

新增下载按钮测试 4/4；相关静态测试 46/46；全量 node --test 136 项（134 通过、0 失败、2 项既有 skip）；无头 Chrome 响应式与无溢出检查通过。下载入口指向 rc.18 队友包；rc.18 通用完整包仍保留在服务器 /downloads/ 作为回退。

## 验收边界

- 自动化结果是真实无头 Chrome + 合成音频/故障注入，以及本地真实 SFU + 5 个隔离 Chrome 的 E2E；不等同于真实蓝牙、USB 声卡、HyperX/HDMI 切换或真人 5 人房间听感。
- 立体声是否端到端生效取决于浏览器 SDP 与现有 SFU 协商；本包不修改服务器协议，若协商为单声道会如实记录。
- 本包只包含网页静态文件，不包含 Windows 原生端变更。诊断 schema 3 导出/复制内容已脱敏：不含昵称、peer/设备标识、IP、本地路径、token、房间码、密码、私钥或原始音频；仍仅发送给项目团队。
