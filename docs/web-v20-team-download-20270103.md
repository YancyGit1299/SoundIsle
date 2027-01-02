# Web v20：公开下载入口改为「内置队友身份」的 rc.18 队友包（2027-01-03）

## 背景与范围

- 用户确认：网页「下载客户端」应下载解压即可使用的队友包，不再让朋友下载通用包后再找房主要 `.team`。
- 范围：仅网页 UI 与服务器 `/downloads/` 增加一个文件；不改音频、诊断 schema、SFU、Nginx 配置或原生客户端。
- 仍发布当前正式版 **0.2.0-rc.18**；rc.19 预览改动保持未安装、未发布。

## 改动

- `site/index.html` 顶部共享栏按钮（首页与房间页共用，位于「设置」前）：
  - `href="/downloads/SoundIsle-rc18-team.zip"`
  - `download="SoundIsle-rc18-队友包.zip"`（浏览器保存时使用中文文件名，服务器路径保持 ASCII）
  - `title` / `aria-label`：Windows 客户端 0.2.0-rc.18 队友包（含队友身份，解压即用，约 84 MB）
  - 可见文字、图标、内联 `.downloadClient` 样式与布局均未变；`site/style.css` 保持原样。
- 音频版本/缓存常量保持 `web-v18-schema3` / `20270101-schema3`；本包版本 id 为 `web-v20-team1`。
- `tests/download-button.test.mjs` 更新为队友包预期，并增加断言：不指向 rc.18 通用 ZIP、不引用未发布 rc.19。

## 队友包内容

- 文件名：`SoundIsle-rc18-队友包.zip`（网页下载属性使用此名）；服务器路径 `/var/www/wwryuyin.online/downloads/SoundIsle-rc18-team.zip`。
- 大小：87,723,073 字节；SHA-256：`a81e47c026ba266d9e940b820ed50cd2a209fc015ec32da500b74accf831e322`。
- 构造：rc.18 通用完整包的全部 19 个包文件（与 `SoundIsle-Windows-x64-portable-0.2.0-rc.18.zip` 逐字节一致）+ guest `.team` + `先读我-队友.txt`，共 21 个条目，顶层目录 `SoundIsle-rc18-队友包/`。
- 内置 `SoundIsle-rc18-队友包/SoundIsle/SoundIsle.team` 为非房主身份：`Owner=false`，`Host=8.134.33.90:17839`，证书与该服务器房主配置一致；与房主自己的 `.team` 不同，不是房主配置。
- `VERSION` 为 `0.2.0-rc.18`；`先读我-队友.txt` 明确写明已内置身份、无需再导入，并提示公开下载链接包含队友身份。
- 队友 ZIP 仅发布到服务器下载目录与桌面，**不提交到 web 仓库**（其中含 `.team` 凭据）。

## 测试与构建

- `tests/download-button.test.mjs`：4/4 通过。
- 全量 `node --test tests/*.test.mjs`：136 项，134 通过、0 失败、2 项既有 skip（缺少干净 rc.15 候选包）。
- 按钮 CSS、可见文字和响应式规则与已做过无头 Chrome 检查的 v19 相同，本次未重跑浏览器布局测试。
- 发布包：`release/SoundIsle-Web-v20-team1.tgz`，80,347 字节，SHA-256 `f0a0f5c1e792d7097415ae229092540842be70d9c330ed5a0e5dbad32d22a2b0`；内层 `web/index.html` SHA-256 `2242861bb31c8f49ad994875b4ccacc747f27d7c40e5ae6d168d6d99bed8817f`；`SHA256SUMS` 10/10 通过。

## 部署与线上验证（2027-01-03 00:19 CST）

- 通过阿里云 Workbench 文件管理上传队友 ZIP 与网页发布包到服务器 `/tmp`；校验哈希后安装队友 ZIP 到 downloads，并解压网页包执行 `update-web.sh`。
- 更新脚本自动备份到 `/root/wwryuyin.online.before-web-v20-team1-20270103-001903`，`nginx -t` 通过并只重载 Nginx；`soundisle-pc` 未重启，`soundisle-pc` 与 `nginx` 均为 active。
- 服务器实时检查：
  - 首页按钮 `href="/downloads/SoundIsle-rc18-team.zip"`、`download="SoundIsle-rc18-队友包.zip"`。
  - 下载 HEAD 返回 HTTP/2 200、`content-type: application/zip`、`content-length: 87723073`。
  - `/var/www/wwryuyin.online/index.html` SHA-256 `2242861b…`；`downloads/SoundIsle-rc18-team.zip` SHA-256 `a81e47c0…`。
  - 服务器 ZIP 内 21 条目，`SoundIsle/SoundIsle.team` 的 `Owner=false`、`Host=8.134.33.90:17839`，说明文件包含“无需再导入”及公开链接警告。
- 公网实际下载验证：用本机 `SoundCore.exe --fetch https://wwryuyin.online/downloads/SoundIsle-rc18-team.zip` 下载完成，大小 87,723,073 字节、SHA-256 一致；解压检查 `.team` 为 `Owner=false`，说明文件直接使用与公开链接提示均存在；临时下载文件已删除。
- 首页公网抓取显示「下载客户端」指向 `/downloads/SoundIsle-rc18-team.zip`，标题含“含队友身份，解压即用”。

## 安全说明

- 这是**公开下载链接**：任何拿到链接的人都能下载到队友身份并加入服务器。用户已确认此取舍；只应发给可信朋友，不要转发到公开群、论坛或网盘。
- 如链接外泄、陌生人进入或需要收回权限，需要由房主更换服务器邀请配置（`.team` 的 Access 等）并重新生成队友包；仅删除下载入口不能使已下载的旧 `.team` 失效。
- 房主自己的 `.team`（`Owner=true`）仍只保存在房主本机安装目录，未上传、未公开。
- 旧通用 rc.18 完整包仍保留在 `/downloads/SoundIsle-Windows-x64-portable-0.2.0-rc.18.zip`，供需要干净安装或不带身份分发的场景回退；网页按钮不再指向它。

## 回退

静态网页可整体从备份恢复（只影响网页，不重启后端）：

```bash
sudo cp -a /root/wwryuyin.online.before-web-v20-team1-20270103-001903/. /var/www/wwryuyin.online/
sudo nginx -t && sudo systemctl reload nginx
```

如需同时撤回队友包下载，删除 `/var/www/wwryuyin.online/downloads/SoundIsle-rc18-team.zip`；旧通用包不受影响。注意：撤回文件不能收回已经下载的 `.team` 权限，彻底收回需房主更换配置。

## 未改动

- 未发布 rc.19、未安装 rc.19、未修改更新清单或补丁；`soundisle-pc` 未重启。
- 未修改 SFU、Nginx 站点配置、音频/诊断逻辑、通用 rc.18 包或服务器历史备份。
