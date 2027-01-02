# 音岛 SoundIsle · Windows 客户端 rc.18 下载入口（web-v19-download1）

仅 UI 增量（web-v19-download1）：线上网页基线为 `web-v18-schema3`；本包仅在其页头新增 Windows 客户端直接下载按钮「下载客户端」，指向当前正式发布的 Windows 客户端 `0.2.0-rc.18`：`/downloads/SoundIsle-Windows-x64-portable-0.2.0-rc.18.zip`，`download` 文件名 `SoundIsle-Windows-x64-portable-0.2.0-rc.18.zip`（实际 87,719,641 字节，约 84 MB；不发布、不指向 rc.19）。下载按钮的全部样式与响应式规则（含 650/390/370/340px 断点）内联在 `site/index.html` 的 head 内 `<style>` 块中，`site/style.css` 与 v18 基线逐字节相同，因此不依赖 `style.css` 缓存刷新；本包仅 `site/index.html` 有源码变更，`app.js`/`performance.js`/`gate.js`/`servers.js` 均未改，音频、诊断与 SFU 行为不变。**版本说明**：发布包 id 为 `web-v19-download1`，但音频诊断标识仍为「网页音频诊断版 v18-schema3」/ `web-v18-schema3`，`app.js`/`performance.js`/`style.css` 缓存查询参数保留 `20270101-schema3`；设置面板仍显示 v18-schema3 属预期，实际发布包版本以本 README 与包名为准。本包未生成 `install-beta.sh`，不涉及 `/beta/audio-v18/` 部署；rc.18 ZIP 的线上托管由发布负责方确认，本次未上传、未部署。

- 缓存版本：`20270101-schema3`
- 源码分支/标签：`test/web-audio-v18` / `web-v19-download1`
- 前序线上版本：`web-v17-diagnostics1`（`test/web-audio-v17` @ `5d9422d`，线上备份 `/root/wwryuyin.online.before-web-v17-diagnostics1-20270101-162646`）；v18 从 v17 切出，音频行为不变，仅扩展诊断 schema 3、隐私脱敏和自动化可观测性。
- 基线好版本：`web-v14-good-20261230`（网页 v14，`share-quality8`）；v15-beta1 保留但不要部署。
- 本包不覆盖线上根目录、不修改 SFU/信令/端口、不重启后端。`update-web.sh` 是正式的备份/替换脚本，**未获确认不要执行**；`install-beta.sh` 只把文件放到独立子路径，供在线测试。
- 隔离测试地址（安装后）：<https://wwryuyin.online/beta/audio-v18/>
- 回退：本次 `update-web.sh` 会自动生成 `/root/wwryuyin.online.before-web-v19-download1-<时间>`；也可回退到 v17 备份 `/root/wwryuyin.online.before-web-v17-diagnostics1-20270101-162646` 或 Git 标签 `web-v17-diagnostics1`；更早回退 v16 标签 `web-v16-audio-fix1`。

## 包内容

- `web/`：完整静态网页文件；
- `SHA256SUMS`：目录与网页文件校验和；
- `update-web.sh`：正式替换线上根目录（备份 + 校验 + nginx -t + 只重载 Nginx）；
- `install-beta.sh`：安装到独立 `/beta/audio-v18/` 路径，不重载 Nginx、不重启后端（仅在 `--include-beta` 时生成）。

## 验证摘要

新增 `tests/download-button.test.mjs`（4 项，全部通过）：验证页头存在带 `download` 属性的 `<a>` 元素（`id=downloadClient`），精确匹配 rc.18 的 `href`/`download` 文件名/`title`/`aria-label`，位于「设置」按钮之前且由首页与房间页共用，页面不含 rc.19；验证 CTA 及 650/390/370/340px 响应式规则位于 `index.html` head 的内联 `<style>` 块中；验证 `style.css` 与发布前基线逐字节相同（SHA-256 `6e220cae2c65a8fd21721655190dff7f5ff1743648a602f20f29ed84e5f59ae5`）且不含 `downloadClient` 规则；并锁定音频标识与三处缓存查询仍为 v18-schema3 / 20270101-schema3。全量 Node 回归（`node --test tests/*.test.mjs`）：136 项，134 通过、0 失败、2 项既有跳过（clean rc.15 候选包缺失的 fake-loopback 用例）。隔离无头 Chrome 复核：home 320/360/390/414/650/1280 px、显示服务器管理按钮的 360 px 与 room 360 px 头部均无溢出，内联按钮样式生效（lime 背景、flex 布局），标题/链接为 0.2.0-rc.18。未部署、未执行 `update-web.sh`、未提交、未打 tag。

## 验收边界

- 自动化结果是真实无头 Chrome + 合成音频/故障注入，以及本地真实 SFU + 5 个隔离 Chrome 的 E2E；不等同于真实蓝牙、USB 声卡、HyperX/HDMI 切换或真人 5 人房间听感。
- 立体声是否端到端生效取决于浏览器 SDP 与现有 SFU 协商；本包不修改服务器协议，若协商为单声道会如实记录。
- 本包只包含网页静态文件，不包含 Windows 原生端变更。诊断 schema 3 导出/复制内容已脱敏：不含昵称、peer/设备标识、IP、本地路径、token、房间码、密码、私钥或原始音频；仍仅发送给项目团队。
