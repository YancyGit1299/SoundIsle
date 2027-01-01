# SoundIsle 网页 v18 部署记录（2027-01-02）

## 1. 结论

**已按用户明确指示完成网页 v18 上线**：线上 `https://wwryuyin.online` 由 `web-v17-diagnostics1` 更新为 **`web-v18-schema3`**（缓存版本 `20270101-schema3`）。仅替换网页静态文件并 reload Nginx；**后端/SFU 未重启**（`soundisle-pc` 的 `ActiveEnterTimestamp` 仍为 2026-12-30 03:47:44 CST），未改 SFU/Nginx 配置、码率、UDP、AEC、AGC、降噪；未进入生产房间；未部署原生 rc.15。

- 部署时间：**2027-01-02 02:24:16（北京时间）**
- 发布包：`release/SoundIsle-Web-v18-schema3.tgz`（79,630 B）
- 包 SHA-256：`c81c9f0a29318b89d48b9fe36c6a5bb9f6539002ba2ba35514cc162af3cb7d52`
- 部署前版本：`web-v17-diagnostics1`（线上根目录）
- 线上备份：**`/root/wwryuyin.online.before-web-v18-schema3-20270102-022416`**
- 部署方式：通过阿里云 Workbench 终端（`admin@Ubuntu-klgd`，`sudo`）上传并执行包内 `update-web.sh`
- 零真人声明：`humanTest=false`、`realListening=false`、`productionTouched=false`、`productionRoomTouched=false`；**自动化通过，真实设备听感待验证**；真实设备/网络/系统声音/物理输出未验证。

## 2. 执行步骤与证据

1. **上传**：Workbench 终端无直接文件上传/SSH 凭据；将发布包 base64 分片（38 片）写入 `/tmp/v18.partNN`，拼接解码为 `/tmp/SoundIsle-Web-v18-schema3.tgz`。服务器校验：
   - 分片合计 106,176 字符；解码后 **79,630 字节**；
   - `sha256sum` = `c81c9f0a29318b89d48b9fe36c6a5bb9f6539002ba2ba35514cc162af3cb7d52`（与候选包一致）。
2. **解包与校验**：`tar -xzf /tmp/SoundIsle-Web-v18-schema3.tgz -C /tmp/wwryuyin-v18-deploy`；`sha256sum -c SHA256SUMS` **11/11 OK**（README、install-beta.sh、update-web.sh、8 个 web 文件）。
3. **部署**：`cd /tmp/wwryuyin-v18-deploy/web-v18-schema3 && sudo bash update-web.sh`：
   - 脚本自动创建线上根目录备份：`/root/wwryuyin.online.before-web-v18-schema3-20270102-022416`；
   - 仅将 `index.html app.js performance.js style.css gate.js servers.js logo.svg isle.svg` 安装到 `/var/www/wwryuyin.online/`；
   - `nginx -t`：`syntax is ok` / `test is successful`；
   - `systemctl reload nginx`；
   - 输出：`SoundIsle web-v18-schema3 installed. Backend was not restarted.`
4. **服务器侧复核**（`/var/www/wwryuyin.online`）：
   - `index.html` `0879b0c2…`；`app.js` `c4931c87…`；`performance.js` `1552d3b8…`；`style.css` `6e220cae…`；`gate.js` `f21bf0ad…`；`servers.js` `0387a2f7…` —— 与包内 `SHA256SUMS` 一致；
   - `index.html` 含 `web-v18-schema3` / `20270101-schema3`，不含 `web-v17-diagnostics1`；
   - `nginx` active；`soundisle-pc` 未重启（ActiveEnterTimestamp 2026-12-30 03:47:44 CST）。
5. **公网复核**（从本机以 HTTPS 抓取 `https://wwryuyin.online/`）：
   - 8 个静态文件均 HTTP 200，SHA-256 与候选包逐一完全一致：`index.html` `0879b0c2…`、`app.js` `c4931c87…`、`performance.js` `1552d3b8…`、`style.css` `6e220cae…`、`gate.js` `f21bf0ad…`、`servers.js` `0387a2f7…`、`logo.svg` `dcbe0695…`、`isle.svg` `6c54fcf8…`；
   - 首页含 `web-v18-schema3` 与 `20270101-schema3`，不含 `web-v17-diagnostics1`；`ALL_MATCH true`。
6. **临时文件清理**：服务器 `/tmp/v18.part*`、`/tmp/v18.b64`、`/tmp/wwryuyin-v18-deploy`、`/tmp/SoundIsle-Web-v18-schema3.tgz` 已删除；备份目录保留。

## 3. 变更范围

- 线上静态网页文件：`index.html`、`app.js`、`performance.js`、`style.css`、`gate.js`、`servers.js`、`logo.svg`、`isle.svg`。
- 未改：SFU、Nginx 配置、防火墙、UDP 缓冲、码率、AEC/AGC/降噪、后端服务、生产房间/凭据；未重启 SFU。
- 未部署：Windows 原生 `0.2.0-rc.15`（保持候选包，未安装/未打 tag/未发布）。
- 线上行为：v18 与 v17 音频行为一致；新增诊断 schema 3 与隐私脱敏（见 `docs/web-v18-phase5-release-report-20270101.md` 与 v18/v17 差异说明）。

## 4. 回滚说明（未执行）

如需回滚到部署前 v17：
```bash
# 方案 A：恢复部署前备份（推荐；仅静态文件，不改其他）
sudo cp -a /root/wwryuyin.online.before-web-v18-schema3-20270102-022416/. /var/www/wwryuyin.online/
sudo nginx -t && sudo systemctl reload nginx
```
- 或使用 v17 备份 `/root/wwryuyin.online.before-web-v17-diagnostics1-20270101-162646` / v17 发布包重新部署；
- 回滚只影响静态文件与 Nginx reload；不需要也不应重启 SFU；
- 本次部署**未打 Git tag、未合并 main**；Web 分支 `test/web-audio-v18` 保留全部提交与证据。

## 5. 证据与限制

- 包/审计：`release/SoundIsle-Web-v18-schema3.tgz`、`tests/browser/results/phase5/web-package-audit.json`。
- 部署期间截图/终端记录保存在本地 Workbench 会话；本文件记录命令、校验值与服务器输出。
- **未验证**：真实设备听感、真实耳机/扬声器/蓝牙/USB、真实 AEC/AGC/降噪、真实自动播放策略、真实物理输出设备热插拔、真实整屏/系统声音采集、真实网络（WAN/NAT/TURN）、生产 5 人房间、原生 rc.15 的线上使用。
- 部署过程未进行真人测试；**自动化通过，真实设备听感待验证**。

## 6. 本地清理与 rc.15 候选包重建说明（2027-01-02 02:26–02:28 CST）

- 清理删除了未跟踪/被忽略的旧发布包、解包构建、测试沙箱、临时干净克隆、旧日志/缓存等，约 6.3 GB；两个仓库的已跟踪工作树、Git 历史、原生构建 runtime（226.3 MB）保留。
- **失误披露**：清理脚本跳过 rc.15 ZIP 的路径条件写错，导致原候选包 `release/SoundIsle-Windows-x64-portable-0.2.0-rc.15.zip`（87,664,631 B，SHA-256 `4b95e5e9c9662e1a5d10547e8086eecbd9960983718ed207ab56ab53a90f090d`）被误删，且无本地/回收站副本，**原字节不可恢复**。
- 随后已从干净 Git 工作树重建并核验：原生仓库 `3c9470f`（`native-app` 无改动），执行 `python -X utf8 native/build_native.py --tests --out qa\dist\SoundIsle-Windows-x64 --zip ..\release\SoundIsle-Windows-x64-portable-0.2.0-rc.15.zip`，`BUILD_EXIT=0`；新 ZIP 为 87,664,631 B、18 个文件、SHA-256 **`3dadb568def1e457041ffc72e18ff556826be691718bb76153c938efd5bd36aa`**，`verify_package.py --expect-version 0.2.0-rc.15` 审计通过（`ok=true`，`errors=[]`）。
- 重建包与原包的 Go/C# 源输入树相同（`source.tree_sha256=498ade5494e56c4b601d84c23f160e9ab57114142b570ffef47f56b5f065c6d3`）；`SoundCore.exe` 同样为 `e6c2a8bbe7a516fd139a8940ae949dc1c3c90b84adcc0375dbb86160642f4d7d`。原包由提交 `79485f7d` 构建，重建由 `3c9470f` 构建（两者 `native-app` 差异仅新增两份审计证据文件）；重建后 `SoundIsle.exe`、`LoopbackCapture.exe` 因 csc 重建非确定性导致 ZIP 哈希不同，**新包不等于原证据中已审计的字节**。
- 仓库中历史证据仍记录原哈希 `4b95e5e9…`，属于当时真实审计记录，未改写。旧包字节丢失，不能把新包冒充原包；若后续要发布原生 rc.15，需以新包重新审计/记录哈希并与现有证据明确区分。
- 重建产生的 `native-app/qa/dist`（约 227 MB）已再次删除；当前本地保留重建 ZIP 以保留可用候选包。当前 `native-app` 仅该 ZIP 未跟踪，Web 工作树干净；本地 harness 约 469 MB（含 Web 已跟踪内容 132.7 MB、原生 runtime 226.3 MB、重建 ZIP 87.7 MB）。
