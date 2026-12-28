# wwryuyin.online · 音岛（SoundIsle）网页语音服务交接记录

更新时间：2026-12-29 00:36（北京时间）

## 当前可用状态

- **`https://wwryuyin.online` 已经可以直接打开音岛网页版并进入语音房间。** 实际观察到已登录浏览器进入“开黑小队”，显示“语音已连接”，房间内 3/30 人，其中一名成员正在共享屏幕；页面还能正常显示五个固定小队、聊天和麦克风状态。
- `https://www.wwryuyin.online` 同样由现有 Nginx 提供证书与页面。
- 主域名证书仍为此前的阿里云免费 DigiCert DV 证书，覆盖 `wwryuyin.online`、`www.wwryuyin.online`，有效期至北京时间 **2027-03-28 07:59:59**。
- 原有 `/tmp/SoundIsle-Club-v4-monitor.tgz` 保留未动；下载页 `/download.html` 与 `/downloads/SoundIsle-Club-v4-monitor.tgz` 仍可用，页面 SHA-256 已修正为真实值：`745ed70a6ae173c596f10e84e1ddaa49421eee33f87389b2ac5a40b97cf4c32`。

> 按你的要求，已经在正常工作的主站、证书、Nginx 和正在进行的语音/共享屏幕连接没有被切换、重启或重装。

## 交接包核查发现的三个问题及处理

1. **`SoundIsle-Web-v5-monitor.tgz` 中的服务端二进制是 Windows PE（`MZ`），不是 Linux ELF。**
   - 原包哈希确实与交接清单一致（`21a3986a…9aa0e91`），但 Linux 上重启会报 `Exec format error`。
   - 升级脚本的自动回滚生效，旧 v4 服务没有中断。
   - 已用交接目录中的 Go 1.27.5 源码和离线模块缓存，在 `CGO_ENABLED=0 GOOS=linux GOARCH=amd64` 下重新交叉编译，得到真正的 x86-64 ELF（SHA-256 `67db2cb7c845ef42ee95fc4db5e15fb74eb906c167b6269e0184a26782052e1c`）。
2. **v5 安装脚本旧版本哈希白名单末尾多了一位 `6`。**
   - 服务器实际 v4 二进制哈希为 `…b62034`（64 位），安装脚本却写成 `…b620346`（65 位），导致误报 `Unrecognized server binary`。
   - 只在修正后的 Linux 发布包中修复该校验笔误，没有修改原始交接包。
3. **`YinDao-Web-Caddy.tgz` 的 Caddyfile / install-web.sh 域名拼写少了一个 `r`。**
   - 包内写的是 `voice.wwyuyin.online`，公共 DNS 查询为 NXDOMAIN。
   - 实际 DNS 中已生效的是 **`voice.wwryuyin.online → 8.134.33.90`**。
   - 另外 Caddy 安装脚本会直接占用 80/443 并与现有可用 Nginx 冲突，因此没有运行该安装脚本，也没有安装/启动 Caddy。

## 已完成的服务端升级

- 已上传并核对交接包哈希；修复后的 Linux v5 包已上传并在服务器上通过 `UPGRADE_ONLY=yes` 安装，输出 **`SoundIsle ready`**。
- `soundisle-pc.service`：active；`soundisle-pc-health.timer`：active / enabled。
- 运行中程序与安装文件 SHA-256 均为重建 Linux v5 的 `67db2cb7…2052e1c`；源码已包含官方 v5 的 WebSocket `?access=` 邀请令牌验证；实测不带头部 `Authorization`、只用官方 `config.js` 中的邀请参数即可完成 WSS 101 握手并收到 `hello`。
- TCP 17839、UDP 17838 正常监听，原有五个固定小队与状态文件保留。
- 升级过程按官方脚本自动保留的备份位于 `/usr/local/lib/soundisle-pc/soundisle.before-v4.*`；服务日志中的早期 `Exec format error` 来自原包错误二进制，已被自动回滚，之后修正包启动成功。
- 修正后的可部署包保存在 [SoundIsle-Web-v5-monitor-linux.tgz](release/SoundIsle-Web-v5-monitor-linux.tgz)，SHA-256：`fce38bf2d7cf4e87022539f096099c7e4b0ca2fe0f3a4444385a138a637896c5`。

## 当前主站网页版（已在使用）

- 主站根页面目前运行的是从运行中服务端二进制提取并部署的浏览器语音界面，保持“一键进入固定语音房间”的便捷入口；Nginx 在服务端注入固定队友邀请，令牌不直接写在页面里。
- 主站实际流量仍走现有 Nginx + DigiCert 证书；后端已升级为 v5，与当前前端正常协作。真实通话和屏幕共享已经由你在浏览器中验证。
- 工作区 [site](site/) 保存了当前部署的页面与前端源码副本（含 `download.html` 下载说明页）；公开证书链在 [wwryuyin.online.fullchain.pem](docs/wwryuyin.online.fullchain.pem)。**工作区不含私钥，也不含可公开复制的房主配置。**

## 尚未切换的部分：voice 子域官方入口

`voice.wwryuyin.online` 的 DNS 已确认解析到 `8.134.33.90`，到“只差证书与启用配置”的阶段：

- 官方 `YinDao-Web-Caddy.tgz` 校验通过并已解压，官方静态资源已原样暂存到服务器 `/var/www/yindao`，**尚未对外启用**；官方 `config.js` 中的 48 位邀请令牌已核对，与当前服务端 `team.json` 的队友邀请一致。
- 针对 `voice.wwryuyin.online` 的阿里云免费个人测试证书申请已提交，自动 DNS 验证通过，控制台当时显示“等待 CA 签发”。由于你随后正在通话且最小化了浏览器，没有去抢占窗口下载/切换入口；这一步不影响 `wwryuyin.online` 已经可用的语音服务。
- 已准备好不改动主站的 Nginx 站点配置模板 [nginx-voice.conf](deploy/nginx-voice.conf)：独立监听 `voice.wwryuyin.online`，静态根 `/var/www/yindao`，并将 `/ws` 反向代理到本机 v5。证书签发后只需下载 Nginx 格式证书/私钥、部署到模板指定路径并单独启用该站点；无需安装 Caddy，也无需重启现有主站或语音后端。
- 原官方 Caddy 包 [YinDao-Web-Caddy.tgz](C:\Users\Administrator\Documents\Codex\2026-12-27\new-chat-3\outputs\YinDao-Web-Caddy.tgz) 和[服务端源码目录](C:\Users\Administrator\Documents\Codex\2026-12-27\new-chat-3\work\app)保持原样。

## 维护提醒

- 公网出口仍受限，服务器不能直连 Let's Encrypt/ZeroSSL 做自动续期；现有和待用证书都是阿里云 90 天免费 DV，需在到期前手动重新申请并替换。主站证书请在 **2027-03-20 前**续期。
- 服务器位于阿里云广州，域名尚未 ICP 备案。此前海外出口实测 HTTPS 正常、HTTP 被阿里云备案系统以 403 拦截；面向中国大陆稳定提供网页仍建议完成备案或迁移境外节点。
- 临时用于上传交接包的 SSH 公钥已从服务器 `authorized_keys` 移除，本地临时私钥已删除。原始交接包未改动。
