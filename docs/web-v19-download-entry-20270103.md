# Web v19 下载入口上线记录（2027-01-03）

## 改动

- 范围：仅网页 UI，不改音频、诊断 schema、SFU、Nginx 配置或原生客户端。
- `site/index.html`：在共享顶部栏的「设置」前增加「下载客户端」锚点，直接下载当前正式发布的 Windows 完整包：
  - `href="/downloads/SoundIsle-Windows-x64-portable-0.2.0-rc.18.zip"`
  - `download="SoundIsle-Windows-x64-portable-0.2.0-rc.18.zip"`
  - 标题/无障碍标签：0.2.0-rc.18（约 84 MB；实际 87,719,641 字节）
- 新增的 `.downloadClient` 样式（含 ≤650/≤390/≤370/≤340 px 规则）内联在 `site/index.html` 的 `<head>`，不依赖 `style.css` 缓存刷新；`site/style.css` 无改动。
- 音频版本/缓存常量保持 `web-v18-schema3` / `20270101-schema3`；本包版本 id 为 `web-v19-download1`，仅代表 UI 增量。
- 目标文件为当前正式发布 rc.18；rc.19（共享预览、弱网提示等）未发布、未安装，不在本次范围内。

## 验证

- 新增 `tests/download-button.test.mjs`：4/4 通过。
- 相关静态测试 46/46；全量 `node --test tests/*.test.mjs`：136 项，134 通过、0 失败、2 项既有 skip（缺少干净 rc.15 候选包）。
- 子任务用隔离无头 Chrome 检查了首页 320–1280 px、room 360/1280 px 以及 `serversOpen` 可见时 320–650 px：无横向溢出，按钮可见。
- 发布包：`release/SoundIsle-Web-v19-download1.tgz`，81,052 B，SHA-256 `7b0f1f1cce59180bf1e3fae3c74033d13c71918ad3bb9e0460c23bf0da7cd3f9`；`SHA256SUMS` 10/10 OK，tar 11/11 成员与目录一致。

## 部署（2027-01-03 00:09 CST）

- 通过阿里云 Workbench 文件管理上传网页发布包与 `SoundIsle-Windows-x64-portable-0.2.0-rc.18.zip` 到服务器 `/tmp`。
- 完整包校验并安装到 `/var/www/wwryuyin.online/downloads/SoundIsle-Windows-x64-portable-0.2.0-rc.18.zip`（87,719,641 B，SHA-256 `b3d0a90f094dd5cf4f0fc5240f7c82f6d345c35fe3bf1d4fd6900d12adece73f`）。
- 解压网页包，`sha256sum -c SHA256SUMS` 全 OK，执行 `update-web.sh`：
  - 自动备份：`/root/wwryuyin.online.before-web-v19-download1-20270103-000930`
  - `nginx -t` 通过并 reload；`SoundIsle web-v19-download1 installed. Backend was not restarted.`
  - `soundisle-pc`、`nginx` 均为 active；服务端二进制未改、未重启。
- 线上 `/var/www/wwryuyin.online/index.html` SHA-256 `63ec2e5b594fa68f86729a998435ad737063e802bfb45683a8935fe109ee4485`。
- 服务器侧：`curl --resolve wwryuyin.online:443:127.0.0.1 https://wwryuyin.online/` 已含 `id="downloadClient"` 与 rc.18 下载路径；下载 URL 返回 HTTP/2 200、`content-type: application/zip`、`content-length: 87719641`。
- 公网复核：`https://wwryuyin.online/` 首页导航出现「下载客户端」；从公网用 Go helper 完整下载 ZIP 得到 87,719,641 B，SHA-256 与服务器一致。
- 服务器临时文件 `/tmp/SoundIsle-Web-v19-download1.tgz`、`/tmp/wwryuyin-v19-deploy` 已删除；备份保留。

## 回退

```bash
sudo cp -a /root/wwryuyin.online.before-web-v19-download1-20270103-000930/. /var/www/wwryuyin.online/
sudo nginx -t && sudo systemctl reload nginx
```

回退只影响静态网页；下载目录中的 rc.18 完整包可保留或手动删除；不需要重启 `soundisle-pc`。

## 说明

- 下载按钮是普通同源 `<a download>`，不依赖 JavaScript；即使样式缓存未更新也能下载。
- 现有 `@media (max-height:530px) and (orientation:landscape)` 的 room 顶栏隐藏规则保持不变；该极矮横屏场景下按钮随顶栏一起隐藏。
- 未来发布新版本时需同步更新按钮的版本号、文件名与服务器 `/downloads/` 中的完整包。
