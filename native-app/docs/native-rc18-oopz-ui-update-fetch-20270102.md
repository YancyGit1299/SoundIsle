# SoundIsle 原生端 rc.18 记录：Oopz 风格界面、更新组件修复与聊天记录本地缓存

日期：2027-01-02（CST）
版本：`0.2.0-rc.18`
范围：**只改 Windows 客户端与更新清单/增量补丁**。服务端二进制、端口、协议均未改变，`soundisle-pc` 无需重启；rc.17 的图片即时转发继续可用。

本次对应用户的三项要求：

1. 修复「检查更新」失败：`检查更新失败：主源 基础连接已经关闭: 发送时发生错误。；备用源 操作超时`。
2. 界面按 Oopz 截图重做：左侧服务器图标栏 + 频道列表、中间成员卡片与房间消息、右侧在线成员、消息/语音控制在成员卡片与顶栏。
3. **除图片外，文字等聊天记录也全部本地缓存**：rc.18 新增本机聊天记录存储，并在设置中提供查看、打开目录、清空。

## 1. 界面（参考 Oopz 的房间结构，音岛自有品牌）

### 1.1 布局与功能

- **最左侧服务器图标栏**：显示已导入服务器的首字图标；底部「＋」导入 `.team`；切换服务器。
- **左侧频道栏**：服务器名/身份、音岛渐变横幅、五个语音频道（显示在线人数/30，点击切换小队）、昵称输入、「开启/关闭麦克风」、「关闭/开启声音」、「加入小队/离开小队」。
- **中间房间**：
  - 顶部：当前小队名、人数/可观看路数、共享统计、共享屏幕按钮、画质档位；
  - 成员卡片（`FlowLayoutPanel`）：头像、昵称、身份（自己）、开麦/静音、共享状态；卡片上直接提供「观看」「音量」「共享声音」；自己的卡片提供「麦克风」「声音」「离开」；
  - 房间聊天：扁平气泡、文字、图片缩略图/大图/缓存入口；底部输入框、图片按钮、发送按钮；Ctrl+V 粘贴图片与 Enter 发送保留。
- **右侧在线成员列表**：头像、昵称、在线状态、开麦/共享/系统声音标记。
- **顶栏**：音岛品牌、连接状态、提示文字、「设置」、「检查更新」。
- **设置面板**：覆盖中间与右侧（保留左侧频道栏）；包含麦克风/扬声器设备、增益/门限、AGC、按键说话、测试耳返、共享编码器、图片聊天缓存，以及新增的「聊天记录（本地）」。

### 1.2 明确的边界

- 使用音岛自己的品牌、文案、颜色与绘制素材；**与 Oopz 官方无关联**，不使用 Oopz 的 Logo、图标或素材。
- 是 **Oopz 风格的原生 WinForms 实现**，不是像素级复制。
- **共享/观看画面仍在独立窗口播放**（成员卡片上点「观看」），未嵌入成员卡片；Oopz 的社区、好友、私信、会员、播放伴奏等与本应用无关的功能不包含。
- 原有能力保留：原生采集/硬件编码、系统共享声音、独立观看窗口、成员音量、共享声音独立音量/静音、图片压缩与本地缓存、应用内更新、设备/耳返/增益/AGC/编码器设置。

### 1.3 截图与快照

用最终安装包（`SoundIsle.exe` 哈希 `937eaa3f…`）通过 `PrintWindow` 抓取真实窗口，证据在 `qa/evidence/native-rc18-20270102/`：

| 文件 | 内容 |
| --- | --- |
| `ui-oopz-offline.png` | 离线/未加入状态；服务器与频道栏、空成员/空聊天占位 |
| `ui-oopz-room.png` | `SOUNDISLE_SNAPSHOT_DEMO=1` 注入的演示房间：三张成员卡片、在线列表、文字与图片气泡 |
| `ui-oopz-settings.png` | 设置面板：设备/耳返/图片聊天，以及新的「聊天记录（本地）」区块（显示缓存条数/大小、打开目录、清空） |
| `ui-oopz-history-restored.png` | 在临时缓存目录预置 4 条记录后启动真实窗口，验证从本机 JSONL 恢复聊天记录（未写入用户真实缓存） |

快照环境变量（仅用于自动化截图，不影响生产路径）：`SOUNDISLE_SNAPSHOT_VIEW=settings|chat`、`SOUNDISLE_SNAPSHOT_DEMO=1`、`SOUNDISLE_SNAPSHOT_NO_CORE=1`、`SOUNDISLE_SNAPSHOT_DELAY`。演示模式会调用 `SeedChatDemo`，其中设置 `chatPersist=false` 并清空当前显示，**不会把演示消息写入真实聊天记录**。

## 2. 更新失败：诊断与修复

### 2.1 诊断

- 用户截图报错：主源 `基础连接已经关闭: 发送时发生错误`，备用源 `操作超时`。
- 根因是**本机 Windows/.NET/Schannel 到 `wwryuyin.online:443` 的 TLS 握手被重置**：curl、PowerShell、.NET 的默认请求均失败；Go 的 TLS 栈可以正常访问；服务端 nginx 本机 TLS 1.2/1.3、证书与外部抓取均正常。GitHub 备用源也较慢/偶发超时，导致备用回退无法补救。
- 因此不能只延长超时或换 URL；需要让更新器在 Windows 上使用可用的网络栈。

### 2.2 修复方案

**Go fetch helper（`native-app/app/update_fetch.go`，新增）**：

```
SoundCore.exe --fetch <url> <outputPath> [timeoutSeconds] [maxBytes]
```

- `main()` 最前面分派 `--fetch`，在启动任何 UI/服务/平台逻辑之前执行并退出，无其他副作用。
- 默认超时 20 秒（允许 1..3600），默认最大 160 MiB（允许 1..1 GiB）。
- 只允许 HTTPS；明文 HTTP 仅在回环地址且显式设置 `SOUNDISLE_UPDATE_ALLOW_LOOPBACK_HTTP=1`（测试用）时允许；逐跳校验重定向目标与跳数（最多 10 跳）。
- Go 默认 TLS 配置（系统根证书、证书校验、TLS 1.2/1.3），默认 User-Agent、`Cache-Control: no-cache`。
- 流式下载到 `<outputPath>.tmp`，完成后原子重命名；失败清理临时文件且不破坏已有目标文件。
- stdout 进度行 `P <done> <total>`（未知总长时 total=-1，约每 300ms 一条、结束强制一条）；stderr 一行错误。
- 退出码：`0` 成功；`2` 参数/URL/输出路径非法；`3` 网络/TLS/重定向/HTTP 状态失败；`4` 本地文件失败或响应超过上限。

**`UpdateClient.cs` 修改**：

- helper 发现顺序：`SOUNDISLE_UPDATE_FETCHER`（存在文件）→ 同目录 `SoundCore.exe`；`SOUNDISLE_UPDATE_USE_FETCHER=0` 可禁用（用于回退/负对照）。
- 清单优先通过 helper 获取；helper 不可用或失败时回退原有 `HttpWebRequest`。清单超时 15 秒，备用源失败后等待 1.5 秒重试 1 次。
- 补丁/完整包优先 helper 下载并解析进度；helper 失败时对同一 URL 再走一次直连回退。
- 保留原有的 HTTPS 限制、清单 schema 校验、文件 SHA-256/大小核对、错误文案形状与验证规则。

### 2.3 测试与最终线上验证

- Go `--fetch` 专项：**11/11 PASS**（53 条断言），覆盖 URL/输出路径策略、TLS 校验、HTTP 错误、连接失败、响应超限（Content-Length 与 chunked）、重定向策略、进度节流、原子重命名、CLI 参数与文件错误；见 `qa/evidence/native-update-rc18-20270102/go-fetch-tests-*.txt`。
- C# `qa/test_update_client.py`：**18/18 检查通过**（含 34 条纯单元断言），覆盖 helper 发现/参数引用、manifest helper 与回退、备用源重试、资产 helper 失败回退、篡改 SHA 拒绝、直连拒绝明文 HTTP、失败文案等；见 `update-client-tests.json`。
- 最终主源上线后，以真实 `UpdateClient`（rc.17 视角、仅主源 URL）实测：**6/6 必选步骤通过**（`qa/evidence/native-update-rc18-20270102/live-verify-rc18.json`）：
  - helper 直接抓取主清单：7,867 B，SHA-256 `8d59a115…`；
  - `CheckForUpdate("0.2.0-rc.17")` → `CHECK_OK 0.2.0-rc.18 https://wwryuyin.online/updates/native/latest.json`；
  - `SelectAsset` 选中 rc.17→rc.18 增量补丁（5,920,303 B，`658603d0…`）；
  - `DownloadVerified` 下载并通过 `DOWNLOAD_MATCH bytes=true sha256=true`，独立哈希一致；
  - `CheckForUpdate("0.2.0-rc.18")` → `UP_TO_DATE`，无下载；
  - 默认 URL 列表（不覆盖 env）主源优先。
  - 诊断负对照：`SOUNDISLE_UPDATE_USE_FETCHER=0` 时仍以直连报“主源 基础连接已经关闭: 发送时发生错误。”，说明成功路径确实经过 Go helper，且复现了用户原故障。
- 公网原始资产校验（安装后的 `SoundCore.exe --fetch`）：主清单与主源补丁大小/SHA-256 均与发布值一致，见 `qa/evidence/native-rc18-20270102/public-source-verify.json`。

**重要升级提示**：rc.17 及更早版本仍使用旧更新组件；在出现该 TLS 重置的环境里，它们的「检查更新」仍可能失败。**请手动安装 rc.18 完整包或队友包一次**；装上 rc.18 后再轮到后续版本时，应用内更新即可走新组件。rc.16/rc.17 在系统网络能正常访问主源或 GitHub 的网络下也可用旧版更新到 rc.18。

## 3. 聊天记录本地缓存（rc.18 新增）

### 3.1 存储

- 新增 `native-app/native/ChatHistory.cs`（已加入 `build_native.py` 的源码列表）。
- 目录：`%LOCALAPPDATA%\SoundIsle\chat`；可用 `SOUNDISLE_CHAT_CACHE_DIR`（兼容旧拼写 `SOUNDSILE_CHAT_CACHE_DIR`）覆盖（测试/隔离用）。
- 每个服务器一个 `<KeyFor(serverId)>.jsonl`。键来自核心返回的服务器 id，经只保留字母/数字/`_`/`-`、其余替换为 `_` 并截断到 80 字符；空/preview 回退 `default`。
- 每行一条 JSON：`who`、`own`、`text`、`image`、`t`（Unix 毫秒时间）。文字消息与图片消息（图片引用）都会写入；图片来源路径指向本机图片缓存。
- 每个服务器最多保留最近 **300 条**；写入时读入并裁剪旧记录，原子替换（临时文件 + `File.Replace`/回退复制）；损坏行读取时跳过。
- 读取时最多向界面加载最近 **200 条**；`who` 截断 80、`text` 600、`image` 1000 字符，空消息跳过；无法解析时间时回退当前时间。
- `ClearAll()` 只删除 `*.jsonl` 和本应用命名模式的 `*.jsonl.tmp-*`，不删除图片缓存或外来文件；`GetStats()` 统计全部服务器的条数与字节数。

### 3.2 界面接入

- `AddMessage` 统一走 `AddMessageCore(..., DateTime.Now, persist=true)`；非演示且已确定 `chatKey` 时写入本机记录。收到的文字/图片、自己发出的文字/图片都记录。
- 收到 `servers` 事件、切换服务器时按当前服务器键重新加载；收到 `joined` 时强制重新加载。
- 掉线（`offline`）不再清空聊天显示，本机历史继续可读。
- `SeedChatDemo`/演示快照设置 `chatPersist=false` 并清屏，不污染真实记录。
- 设置新增「聊天记录（本地）」：显示已缓存条数/大小；「打开记录目录」；「清空聊天记录」（确认后删除记录并清空当前显示，保留图片缓存，并提示）。
- 顶部提示与使用说明同步说明：文字、图片引用和时间缓存在本机，每个服务器最多保留最近 300 条；服务器不保存聊天历史。

### 3.3 边界与隐私

- 服务器仍是无状态转发：**不保存聊天历史、不支持离线补发、不跨设备同步**；离线/后加入成员不会收到别人设备上的记录。
- 记录是**本机明文文件**，不含加密；共用电脑上请用后清空。清空记录不可恢复。
- 图片消息存的是引用；清空图片缓存或自动淘汰后，历史中的图片会显示「无法显示」，文字与时间仍在。
- 300 条/服务器的保留上限意味着更早的记录会被裁剪；不会从服务器回填 rc.17 之前的历史。
- rc.18 只在本机写新产生的消息；升级前已经显示但未落盘的旧消息无法补录。

### 3.4 测试与证据

- `qa/test_chat_history.py` 编译真实 `ChatHistory.cs` 并运行 `qa/ChatHistoryTests.cs`：**23/23 PASS**，覆盖目录环境变量、键规范化/防穿越/截断、缺失目录、往返字段与时间、多服务器隔离、统计、加载最近 N 条、300 条裁剪并保留最新、坏行跳过、清空只删本应用记录、保留外来文件、时间转换；见 `chat-history-tests.json/.txt`。
- 真实窗口恢复：向临时缓存目录预置 4 条消息后启动最终 `SoundIsle.exe`，窗口从本机 JSONL 恢复了 4 条消息及时间/“我”标记，见 `ui-oopz-history-restored.png`；设置截图同时显示「已缓存 4 条 …（每服务器最多保留最近 300 条）」。
- **未做**：真人点击发送文字/图片→退出→重启的完整 UI 链路；真实多人同时聊天时多端记录一致性；真实弱网/大记录量下的性能与界面滚动验收。恢复验证是预置本机缓存，不是从服务器拉取历史。

## 4. 最终构建与产物

最终包在 2027-01-02 22:37 CST 构建，之后未再改源码。构建命令（在 `native-app` 下）：

```powershell
python -X utf8 native/build_native.py --tests --out qa\dist\SoundIsle-Windows-x64 --zip ..\release\SoundIsle-Windows-x64-portable-0.2.0-rc.18.zip
```

| 产物 | 大小 | SHA-256 |
| --- | ---: | --- |
| `release/SoundIsle-Windows-x64-portable-0.2.0-rc.18.zip` | 87,719,641 B | `b3d0a90f094dd5cf4f0fc5240f7c82f6d345c35fe3bf1d4fd6900d12adece73f` |
| 构建报告源码树 | — | `6c9f486c6f6ccd05ef1f17412c5de187e4e10fa7b27717ccfab86642118b40ed` |
| `SoundCore.exe` | 14,286,336 B | `c16ebff5ba6d4955a6bf7c6a71605d611649a2beca53f60612d2004e98c84b66` |
| `SoundIsle.exe` | 139,776 B | `937eaa3f5708e926531fed8ef4e61e10e7fdfde23a91ca51cccecf320e7ce95b` |
| `LoopbackCapture.exe` | 48,128 B | `19cce05e44769a418abf9fad4f00c006a40a646edba9c0dcc498782eb18adad0` |
| `release/rc18-update/native-update.json` | 7,867 B | `8d59a1152d7cfbdbeab685c35cd3c3a96febc30e655062510cb0257cd2321d68` |
| `release/rc18-update/SoundIsle-patch-0.2.0-rc.17-to-0.2.0-rc.18.zip` | 5,920,303 B | `658603d0f269296101ecee7587df5ce96d58474f1b829c13e331558e7fe7a78b` |
| `release/rc18-update/release-notes.txt` | 4,163 B | `e12aae3fd9610ee04d055aa612c1fee3e2a717436c18264a53f8b2df958aed83` |
| 桌面 `SoundIsle-rc18-队友包.zip` | 87,723,966 B | `fad54a18fb8191f11e3272f70f59e6335314f75c0f5957856f9c02ebc65a80f2` |

- `verify_package.py --expect-version 0.2.0-rc.18`：`ok:true`、`errors:[]`、19 文件；`final-package-verify.json`、`final-build-report.json` 在 `qa/evidence/native-rc18-20270102/`。三个 `.ps1` 均为 UTF-8 BOM。
- 清单：`version=0.2.0-rc.18`、`minUpdaterVersion=0.2.0-rc.16`、`publishedAt=2027-01-02T14:37:16Z`、19 文件、1 个增量补丁（仅列 rc.17 来源；rc.16 及更早走完整包）；补丁改 8 个文件（`BUILD-INFO.json`、`LoopbackCapture.exe`、`SHA256SUMS`、`SoundCore.exe`、`SoundIsle.exe`、`VERSION`、`使用说明.txt`、`安装与卸载.txt`），不改 `.team`、用户数据、图片/聊天缓存或未知文件。
- 完整包只列 GitHub Release URL；补丁 URL 先主源、后 GitHub。`release-notes.txt` 已写入更新说明、聊天记录缓存、rc.17 需手动装 rc.18 一次的提示。
- 队友包：顶层 `SoundIsle-rc18-队友包/`；21 个条目（19 个包文件 + 队友身份 `SoundIsle.team` + `先读我-队友.txt`）；19 个包文件与完整包逐字节一致；`.team` 与 guest 配置完全相同（Owner=false，Host `8.134.33.90:17839`，证书哈希与房主配置一致）；`VERSION=0.2.0-rc.18`。未压缩前包含 `.team`，只放桌面供分发，不进 Git。
- 本机覆盖安装最终包：`VERSION=0.2.0-rc.18`，`SoundIsle.exe=937eaa3f…`、`SoundCore.exe=c16ebff5…`、`LoopbackCapture.exe=19cce05e…`；房主 `SoundIsle.team` 哈希前后一致（`9d9f501c…`）；卸载项 `DisplayVersion=0.2.0-rc.18`。

## 5. 部署与发布

### 5.1 阿里云主源（2027-01-02 22:42 CST）

- 通过已登录的阿里云 Workbench 文件管理上传最终 `native-update.json` 与补丁到 `/tmp`，在终端安装：
  - `/var/www/wwryuyin.online/updates/native/0.2.0-rc.18/SoundIsle-patch-0.2.0-rc.17-to-0.2.0-rc.18.zip`：5,920,303 B，`658603d0…`；
  - `/var/www/wwryuyin.online/updates/native/latest.json`：7,867 B，`8d59a115…`（先写 `.new` 再 `mv` 原子替换）。
- `systemctl is-active soundisle-pc` → `active`；**未替换服务端二进制、未重启服务**（仍为 rc.17 `5c4038f9…`）。
- 已删除 `/tmp` 本次上传的两个文件（终端确认 `temp uploads removed`，文件不存在）。Workbench 安装终端截图见 `qa/evidence/native-rc18-20270102/server-install-workbench.png`。
- 本机以 Go helper 实测公网：清单 200/7,867 B/`8d59a115…`，补丁 200/5,920,303 B/`658603d0…`；见 `public-source-verify.json`。真实 `UpdateClient` 主源更新与下载见 §2.3。

### 5.2 GitHub Release

- Tag：`native-0.2.0-rc.18`（指向提交 `cf98fc3`）；已于 2027-01-02 22:47 CST 发布为普通 Release（id `507721504`，非 draft/prerelease），`latest` 指针已指向 rc.18，`/releases/latest/download/native-update.json` 可解析。
- 资产与 GitHub API digest：
  - `SoundIsle-Windows-x64-portable-0.2.0-rc.18.zip`：87,719,641 B，`sha256:b3d0a90f…ce73f`（asset id `990206227`）；
  - `native-update.json`：7,867 B，`sha256:8d59a115…41d68`（asset id `990211298`）；
  - `SoundIsle-patch-0.2.0-rc.17-to-0.2.0-rc.18.zip`：5,920,303 B，`sha256:658603d0…7a78b`（asset id `990211589`）。
- 备用源实测：`https://github.com/YancyGit1299/SoundIsle/releases/latest/download/native-update.json` → 200 / 7,867 B / `8d59a115…`，版本 `0.2.0-rc.18`；GitHub 补丁 URL → 200 / 5,920,303 B / `658603d0…`；完整包 GitHub URL 的 Range 请求返回 `bytes 0-1023/87719641`，大小与 API digest 一致。
- 证据：`qa/evidence/native-rc18-20270102/github-release-rc18.json`（`ok:true`，`/releases/latest` 已验证为 rc.18）。

### 5.3 回退

- 客户端：失败自动回滚；成功后可退出音岛，将 `%LOCALAPPDATA%\SoundIsle\updates\rollback-*/backup` 覆盖回安装目录，或重新安装 rc.17 完整包（`release/SoundIsle-Windows-x64-portable-0.2.0-rc.17.zip`）。rc.17 队友包如已清理，可用 rc.17 完整包 + 房主 `.team` 重建；`SoundIsle.team`、图片缓存、聊天记录不被更新过程删除。
- 更新源：把 `release/rc17-update/native-update.json`（rc.17 清单，`0156a275…`）重新安装为 `latest.json`；rc.17 补丁仍在服务器 `.../updates/native/0.2.0-rc.17/`；GitHub 上 rc.17 Release 可恢复为 latest。服务端二进制无需回退。
- 聊天记录缓存：可在「设置 → 聊天记录（本地）」清空；卸载默认保留，`-RemoveUserData` 会一并删除。

## 6. 验证汇总

| 项目 | 结果 | 证据 |
| --- | --- | --- |
| 构建 + Go 全量测试（`--tests`） | PASS；无 tag 全量 27 pass + 4 skip，native 223 tests exit 0 | `final-build-report.json`、`go-tests-full-*.txt` |
| 独立包审计 | 19 文件，`ok:true`，无禁止文件/私钥，3 个 PS1 BOM | `final-package-verify.json` |
| Go `--fetch` 专项 | 11/11 PASS（53 断言） | `go-fetch-tests-*.txt` |
| C# UpdateClient | 18/18 检查通过（34 纯断言） | `update-client-tests.json` |
| 最终线上更新（rc.17→rc.18） | 6/6 通过；主源选中并下载 5,920,303 B，SHA 匹配；rc.18 视角 UP_TO_DATE；负对照复现旧错 | `live-verify-rc18.json/.txt` |
| 聊天记录本地缓存 | 23/23 PASS | `chat-history-tests.json/.txt` |
| 真实补丁应用（rc.17 包内更新器 + 最终清单/补丁副本） | exit 0；19 文件全匹配；`.team`/`user-note.txt` 保留；有回滚备份 | `real-patch-apply-rc18.json` |
| 真实窗口截图 | 离线、演示房间、设置（含聊天记录区块）、预置缓存恢复历史 | `ui-oopz-*.png` |
| 本机最终安装 | 版本与三可执行文件哈希匹配最终包；房主 `.team` 保留 | 本节 §4；安装终端记录 |
| 公网主源/补丁 | 200；大小与 SHA-256 与发布值一致 | `public-source-verify.json` |

**仍未验收 / 明确限制**：

- 真人点击新 Oopz 风格界面的加入/切频道/成员卡片按钮/图片选择/粘贴/观看等完整流程；仅截图、代码审查与预置缓存恢复验证。
- 真实应用内更新整链路：点击确认 → 下载 → 客户端退出 → `Update-SoundIsle.ps1` 替换 → 自动重启；已分别验证下载/校验与独立补丁应用，但没有在真实 WinForms 窗口点完整个流程。
- 聊天记录：真实发送/接收 → 退出 → 重启的 UI 链路未真人验收；多设备同步、加密、历史回填、>300 条保留、弱网/大记录量性能未验收。
- 真实多人图片聊天与弱网；网页 v18 显示图片（仍忽略 `img`）；共享/观看画面未嵌入成员卡片；Oopz 素材/社区功能不包含；不是像素级复制。
- 代码签名、Windows 10、NVIDIA/Intel 真机、真实安装器的设置应用/卸载体验。

## 7. 复现与证据索引

- 验证脚本：
  - `qa/test_chat_history.py`（C# 聊天记录测试）
  - `qa/test_update_client.py`（C# 更新器测试）
  - `qa/evidence/native-update-rc18-20270102/live_verify_final.py`（最终线上 rc.18 验证；`live_verify.py` 为上线前针对 rc.17 清单的版本，保留作历史记录）
- 证据目录：
  - `qa/evidence/native-rc18-20270102/`：界面截图、聊天记录测试、补丁应用、最终包审计、公网校验、Workbench 安装截图、README 摘要。
  - `qa/evidence/native-update-rc18-20270102/`：Go 专项/全量、C# 测试、在线验证原始日志与报告、实现说明 README。
- 关键约束：更新/补丁必须只走 HTTPS 并校验大小与 SHA-256；构建/测试不采集真实通话；未使用或分发任何 Oopz 素材；演示快照不写入真实聊天记录；公开包不含 `.team`（队友包除外，且仅桌面分发）。
