# 音岛原生端 rc.17：界面重排 + 图片聊天（2027-01-02）

分支：`test/native-audio-rc17`（基于 rc.16 `b43c3e5` / tag `native-0.2.0-rc.16`），标签：`native-0.2.0-rc.17`。版本：**0.2.0-rc.17**。本轮按用户确认的方案实施两项改动：

1. **原生按钮与布局大改**：参照线上 `wwryuyin.online` v18 房间页重排，保留原生独有功能；
2. **图片聊天**：服务器只做即时内存转发（不落盘、不存历史），图片缓存放各客户端本机。

本轮不修改音频/视频采集、编码、SFU 转发和 Nginx/端口；只在 Go 信令服务上新增无状态 `img` 分片中继，C# 重排界面并加入图片 UI。

## 1. 界面重排（`native/SoundIsle.cs`）

- 窗口由 962×666 调整为 **1202×800**，结构：
  - **顶栏**：音岛品牌、连接状态、「设置」、「检查更新」；
  - **左栏**：我的服务器（导入/管理/下拉/角色标签）、昵称、五个小队、加入/离开小队、提示；
  - **中间主区域**：当前小队名称与修改队名（房主）、成员/共享摘要、大号状态舞台（共享/观看状态、编码器、提示）、快捷提示卡；
  - **右侧「小队 / 聊天」分页**：小队页 → 成员列表（自绘行、右键成员音量）+ 成员列表下方「观看所选屏幕」「成员音量」「共享声音」；聊天页 → 自绘消息流（文字气泡 + 图片缩略图）、图片按钮、输入框、发送；聊天页隐藏时新消息会在标签上显示 `聊天 •`；
  - **底部控制栏**：麦克风、声音（收听开关）、共享屏幕、画质档位、「离开小队」；
  - **设置**：设备选择、麦克风增益/静音门限、AGC、按住右 Ctrl 说话、测试耳返/电平、共享编码器、图片缓存管理（占用、打开目录、清空）与快捷操作说明。设置页覆盖主区域+右侧栏，左栏保持可见。
- 保留的原生功能：设备路由/重试、耳返、AGC、编码器选择、画质档位、观看/停止观看、成员音量、共享声音独立音量/静音、检查更新；成员按钮语义未变。
- 聊天从 `RichTextBox` 改为 `FlowLayoutPanel` 自绘气泡，以支持图片缩略图；最多保留最近 200 条消息，避免内存无界。文本仍为 300 字符上限；房间级可见（不按小队过滤）。
- QA 快照辅助：`--snapshot` 模式下支持 `SOUNDISLE_SNAPSHOT_VIEW=settings|chat`、`SOUNDISLE_SNAPSHOT_DEMO=1`（仅在 `--snapshot` 且显式设置时注入演示消息/图片）、`SOUNDISLE_SNAPSHOT_DELAY`；正常启动不生效。演示消息使用 `SOUNDISLE_IMAGE_CACHE_DIR` 指向临时缓存。

## 2. 图片聊天

### 2.1 协议（v1，与服务端/核心一致）

- 客户端→服务端：`{"t":"img","mid":"<32 位小写 hex>","mime":"image/jpeg"|"image/png","w":int,"h":int,"seq":0..total-1,"total":1..64,"data":"<标准 base64>"}`；
- 服务端→房间内其他在线成员：`{"t":"img","src":"<发送者用户 ID>","mid","mime","w","h","seq","total","data"}`；不回显给发送者。
- 原始分片 ≤ 32,768 字节（base64 ≤ 44,000 字符）；最多 64 片；单张原始上限 2 MiB；发送端声明宽高 ≤ 1600（接收端容忍 ≤ 4096）。
- 服务端逐片校验 `mid/mime/w/h/seq/total/data`（含 base64 解码与 32 KiB 上限），非法片静默丢弃（不关闭连接、不报错、不广播）；`src` 始终取认证连接的用户 ID，不接受载荷伪造；不保存任何图片、分片或历史，不聚合、不落盘；房间外消息在 `handle` 的房间守卫处被忽略。队列沿用 512、读限制 160,000 B、限速 180 条/5 秒（64 片图片在限制内）。
- 旧客户端（rc.16 及更早）与网页 v18 不识别 `t:"img"`，按原有分支忽略；文字 `chat` 与音视频链路不变。
- 网页 v18 目前**不会显示**图片（只显示文字）；图片互通限于 rc.17 原生端（且服务端为 rc.17）。旧服务端会忽略 `img`，rc.17 客户端发送后只有本机显示。

### 2.2 发送（`native/ImageChat.cs` + `SoundIsle.cs`）

- 入口：聊天页「图片」按钮（OpenFileDialog：JPG/JPEG/PNG/BMP/GIF）或输入框 `Ctrl+V`（剪贴板图片）。一次处理一张；处理中提示「正在压缩图片…」，上一张未完成时拒绝新的发送。
- `PrepareFile/PrepareImage`：校验来源（≤100 MB、边长 ≤10,000 px、源像素 ≤50M、结构完整）；EXIF 方向校正（1–8，含 5/7 镜像）；不放大；长边 ≤1600，高质量缩放；透明铺白底；JPEG 质量 85→75→65 重试直到 ≤2 MiB，否则返回中文错误；最大 16 MiB 重编码保护。编码不抛异常给 UI。
- 编码结果进本地缓存（`SaveOutgoing`，存发送的原始 JPEG 字节）并立即显示自己的图片气泡；随后 `BuildChunks` 分片经既有 stdin JSON 行发往 SoundCore。Go 桥把 stdin 扫描上限从默认 64 KiB 提升到 1 MiB（单行约 44 KB），仅在已加入且连接存在时转发 8 个字段。
- 显示：`AddMessage` 生成文字/图片气泡；图片缩略图最长边 230×176（内存自绘）；点击打开预览对话框（Zoom 显示、用系统查看器打开、在资源管理器中定位、关闭）。缓存文件被清理后点击会提示「图片缓存文件已被清理，无法查看原图」。

### 2.3 接收与本地缓存

- Go 桥把服务端 `img` 原样 emit 给 C#；C# `ImageAssembler.Offer` 按 `src|mid` 聚合：要求 `mid` 为 32 位小写 hex、mime 为 JPEG/PNG、w/h 1..4096、total 1..64、seq 合法、meta 一致；忽略重复/冲突分片；非末片必须正好 32,768 解码字节，末片 1..32,768；总长 ≤2 MiB；最多 24 个未完成图片（最旧淘汰）；90 秒未完成自动过期；失败/校验不通过丢弃该条目。
- 完成后校验 JPEG/PNG 魔数及完整结构（JPEG EOI、PNG IEND）、GDI+ 完整解码、声明宽高与实际完全一致、像素 ≤16M；`SaveIncoming` 重新编码（JPEG q90 / PNG 保留 alpha，去除 EXIF/COM/tEXt 等元数据），原子写入，文件名 `img-<UTC 时间>-<mid>.(jpg|png)`，单条上限 16 MiB。
- 缓存目录：`%LOCALAPPDATA%\SoundIsle\images`；默认上限 **200 MB**，`Save*` 后自动按最后写入时间淘汰最旧文件至上限内（`SOUNDISLE_IMAGE_CACHE_DIR`、`SOUNDISLE_IMAGE_CACHE_MAX_BYTES` 可覆盖，用于测试/排障）；`Clear` 只删除 `img-*` 与本程序 `tmp-*` 残留，不触碰其他文件；`GetStats` 返回张数与字节数。
- 设置页「图片聊天」显示已缓存张数/占用，提供「打开缓存目录」「清空图片缓存」（清空前二次确认；已显示缩略图保留在内存，但清空后无法再打开原图）。离开小队/重启不恢复历史消息，缓存文件保留到手动清理或自动淘汰。
- 内存：气泡最多 200 条；缩略图为缩放后的独立位图；图片缓存文件不长期占用句柄（`LoadCopy` 返回脱离文件的副本）。

### 2.4 隐私与限制

- 服务器不保存图片历史、不落盘；但图片会发给**房间内所有在线成员**（与文字一样跨小队可见），请确认范围；WSS/TLS 保护传输，但不做端到端加密、不做内容审核/水印；缓存为本机明文文件，可被本机其他程序读取，敏感图片请用后清空缓存。
- 离线成员、后加入成员、重连成员不会收到历史图片；不支持对离线补发。
- 一次一张；不支持 WebP/HEIC；动态 GIF 成为静态首帧；发送中无进度条；不显示已读/发送失败回执（若服务端未升级或分片被丢弃，发送方本机仍显示已发送气泡）；没有撤回/删除图片功能（只能清缓存/清屏）。
- `mid` 接收端比服务端更严格（必须 32 位小写 hex），第三方客户端若用其他合法 mid 会被接收端忽略。
- 真实双人/多人图片、弱网、大图（接近 2 MB/64 片）、慢客户端队列（512 满时会被断开）、长时间图片风暴未做真人验收；网页 v18 暂不显示图片。

## 3. 代码与文件

- 修改：`native/SoundIsle.cs`（界面/聊天/图片接线/设置/快照辅助）、`native/build_native.py`（编译与源码标记加入 `ImageChat.cs`）、`qa/package/使用说明.txt`、`qa/package/安装与卸载.txt`、`native/使用说明.txt`、`qa/VERSION`（rc.17）、`README.md`、`qa/verify_package.py`（未改；19 文件 allowlist 不变）。
- 新增：`native/ImageChat.cs`（图片压缩/分片/重组/缓存）、`qa/ImageChatTests.cs`（264 项）、`qa/test_image_chat.py`、`qa/test_image_relay_e2e.py`（本地 SFU 真实进程 E2E）、`docs/native-image-relay-rc17-20270102.md`（服务端协议/部署说明）、本文件。
- 新增 Go：`app/img_relay_test.go`、`app/client_native_img_windows_test.go`；修改 `app/main.go`、`app/client_native_windows.go`。
- 更新包内 `使用说明.txt`/`安装与卸载.txt`：新布局、图片聊天、缓存位置与上限、卸载保留/`-RemoveUserData` 删除、rc.16→rc.17 增量更新说明。
- 包仍为 **19 个文件**：未新增运行时文件（图片功能在 `SoundIsle.exe`/`SoundCore.exe` 内），`Update-SoundIsle.ps1` 不变。

## 4. 产物、清单与更新

| 项目 | 值 |
|---|---|
| 完整包 | `release/SoundIsle-Windows-x64-portable-0.2.0-rc.17.zip`，87,699,921 B，SHA-256 `d89bb187f3bb1768eb11379d21721658380dd8f1f6e7b0b74ed9c59f9d57260c` |
| 源码树 | `70f85f5148c417635cad43c957d90dfda7ce532e007eaddf645adc2d733f3188` |
| SoundCore.exe | 14,270,976 B，`327f22a196635480d302f05099703c9443a313ed006c352be018e8ef3d0516f0` |
| SoundIsle.exe | 120,320 B，`599bc779c6fa1e18197d3bef6ce38f624cfcd2e78e85dba5e7ebfa4a4f2d7f48` |
| LoopbackCapture.exe | 48,128 B，`5b6231751b9fc003fbae3eecc0e7b5d4fa65cac24e7748ba6104f86e18b0ebbf` |
| `verify_package.py --expect-version 0.2.0-rc.17` | `ok:true`、`errors:[]`、19 文件；三个 PS1 均含 UTF-8 BOM |
| 更新清单 | `native-update.json`，6,451 B，SHA-256 `0156a275fed52048d287eb7b4739b49783a22b89682327afca4b1204cb21d5d3`；`minUpdaterVersion=0.2.0-rc.16`、`files=19`、`patches=1`、`publishedAt=2027-01-01T22:00:42Z` |
| 增量补丁 | `SoundIsle-patch-0.2.0-rc.16-to-0.2.0-rc.17.zip`，5,900,583 B，SHA-256 `517b7f27c6e6f29f707cfd9dfde565b1b26427a0e689677ce6af6a28078dc459`；变化 8 文件：`BUILD-INFO.json`、`LoopbackCapture.exe`、`SHA256SUMS`、`SoundCore.exe`、`SoundIsle.exe`、`VERSION`、`使用说明.txt`、`安装与卸载.txt` |
| Linux 服务端 | `release/server-rc17/soundisle-linux-amd64`，13,492,384 B，SHA-256 `5c4038f9759e534b824731f4a6084d0aa35ee68adc0a5ce0ff246aab3082c5f3`（ELF64 x86-64；`release/server-rc17/README.txt`、`.sha256`） |

更新源：
- 主清单：`https://wwryuyin.online/updates/native/latest.json`
- GitHub 备用清单：`https://github.com/YancyGit1299/SoundIsle/releases/latest/download/native-update.json`
- 增量补丁 URL：主源 `https://wwryuyin.online/updates/native/0.2.0-rc.17/SoundIsle-patch-0.2.0-rc.16-to-0.2.0-rc.17.zip`，其次 GitHub Release 同文件。
- 完整包 URL：仅 GitHub Release（`native-0.2.0-rc.17`）；rc.16 用户优先走主源增量补丁，无需完整包。

发布顺序（客户端与服务端需同时到位）：先部署 rc.17 服务端二进制并验证；再上传补丁与 rc.17 清单到服务器主源、发布 GitHub Release；随后升级本机并重建队友包。**服务端二进制更新需要重启 `soundisle-pc.service`，会断开当前 WebSocket/语音连接（约数秒）**；`/stats` 显示有在线成员时不得擅自重启，需与用户确认窗口。

**部署结果（2027-01-02 06:13–06:15 CST）**：用户确认现在重启；重启前复查 `/stats` 已为 0 名在线成员（06:13:36）。已将旧二进制与配置备份到 `/root/soundisle-backup-before-rc17-img-20270102-061336/`（旧 `soundisle` 哈希 `7d6c2156…` 校验一致）。安装新服务端 `/usr/local/lib/soundisle-pc/soundisle`（`5c4038f9…`，13,492,384 B，755）并执行 `systemctl restart soundisle-pc`；随后 `systemctl is-active` 为 active，`/stats` 返回 `uptimeSeconds=1, goroutines=7, rooms=1, userCount=0, sources=0, queueDrops=0`（06:13:48）。已安装补丁到 `/var/www/wwryuyin.online/updates/native/0.2.0-rc.17/`，安装新清单到 `/var/www/wwryuyin.online/updates/native/latest.json`，服务器端哈希分别为 `517b7f27…` / `0156a275…`，并删除 `/tmp` 上传临时文件。公网实测（06:14:08）：主清单 200 / 6,451 B / `0156a275…`，主源补丁 200 / 5,900,583 B / `517b7f27…`。GitHub Release `native-0.2.0-rc.17` 随本记录同步发布（tag `native-0.2.0-rc.17`），完整包、清单与补丁资产摘要与本地一致。详细记录：`qa/evidence/native-image-rc17-20270102/deployment-rc17.json`。

## 5. 验证结果（全部本机/本地测试）

证据目录：`qa/evidence/native-image-rc17-20270102/`（汇总见 `summary.md`）。

- **Go**：图片中继 4 项（校验表 7 合法/27 非法、JSON 字段、房间外忽略、`httptest` WebSocket 集成含 3 成员+大厅、伪造 src、28 个非法/未知用例后仍可正常消息、chat 不变、无回显）+ 桥接 3 项（43.8 KB stdin 行、转发 8 字段/未加入丢弃/空连接安全、接收 emit）全部 PASS；`-count=5` PASS；无 tag 全量 20 个顶层、`-tags soundnative` 全量 212 个顶层 PASS；`go vet` clean。Linux 服务端两次构建哈希一致（`5c4038f9…`）；Windows 核心编译哈希与最终包 `SoundCore.exe` 一致。
- **C# `ImageChat`**：`qa/test_image_chat.py` → **264/264** PASS，覆盖压缩/缩放/EXIF/透明、分片/上限/往返、重组（乱序/重复/冲突/缺失/过期/超限/坏 base64/坏魔数/尺寸不符/截断/24 并发上限）、缓存（保存/统计/重编码去元数据/淘汰/环境变量配额/锁定文件/清理/不碰外来文件/不可用目录/LoadCopy 解锁）。
- **本地 SFU 真实进程 E2E**：`qa/test_image_relay_e2e.py` → **10/10** PASS。两个无头 `SoundCore.exe --simulate` 加入本地 `--club` SFU；A 发 3 片 69,998 B blob，B 收到 3 片且 `src/mid/mime/w/h/seq/total/data` 一致、重组逐字节相同；A 无回显；`src` 不可伪造；双向文字聊天正常。
- **真实增量补丁应用**：用 rc.16 包内 `Update-SoundIsle.ps1` + rc.16 安装副本 + 真实 rc.17 补丁/清单映射（`-Mode patch -NoRestart -NoDialogs`）→ exit 0；19 个目标文件全部校验通过；`VERSION=0.2.0-rc.17`；`SoundIsle.team` 与未知文件保留；生成回滚备份。证据 `real-patch-apply.json`。
- **生产更新链路实测**：直接调用真实 `UpdateClient.CheckForUpdate/SelectAsset/DownloadVerified` 访问线上主源/备用源。以 `0.2.0-rc.16` 视角找到 rc.17，选中主源优先的增量补丁，实际下载 5,900,583 B 经 SHA-256 `517b7f27…` 校验通过（`DOWNLOAD_OK`）；以 `0.2.0-rc.17` 视角返回 rc.17、不视为新版本。未启动安装器或替换文件；期间 GitHub 偶发连接重置/超时，重试后通过。证据 `live-update-check.txt`/`live-update-check.cs`。仍未做的是在真实 WinForms 窗口点击确认→退出→替换→重启的整链路。
- **打包**：`build_native.py --tests` PASS（Go 全量测试 + 构建 15.6 s）；`verify_package.py` 19 文件 `ok:true`；三个 PS1 的 UTF-8 BOM 保存完好（rc.16 的 BOM 教训）。
- **界面**：3 张真实窗口截图（`ui-snapshot-people.png`、`ui-snapshot-settings.png`、`ui-snapshot-chat.png`；PrintWindow 抓取真实渲染，含图片气泡/缩略图/滚动）。`--snapshot` 使用 WinForms `DrawToBitmap` 对重叠空态标签存在已知伪影（空聊天占位在 DrawToBitmap 中不显示，真实窗口正常），固以 PrintWindow 为准。
- **未执行/未验证**：真实应用内更新点击流程（rc.16 客户端 → 下载主源补丁 → 退出 → 替换 → 重启）；生产环境上的真实图片端到端（仅验证了新服务端启动健康、`/stats` 与公网清单/补丁；本地 SFU 真实进程 E2E 10/10 覆盖了协议路径）；真人点击新 UI 与图片选择/粘贴/查看器；真实多人/弱网图片；网页 v18 图片显示；代码签名；Windows 10/NVIDIA/Intel 真机。重启时没有活跃通话（userCount=0），因此“正在语音时被更新中断”的真实体验也未验证。

## 6. 回退

- 客户端：应用内更新失败自动回滚；成功后可退出音岛，将 `%LOCALAPPDATA%\SoundIsle\updates\rollback-*/backup` 覆盖回安装目录，或使用 rc.16 完整包重新安装。`SoundIsle.team`、用户数据、`%LOCALAPPDATA%\SoundIsle\images` 图片缓存不会被更新/回滚删除。
- 服务端：部署前备份 `/usr/local/lib/soundisle-pc/soundisle` 到 `/root/soundisle-backup-before-rc17-img-<时间>/`；回退时 `sudo install -m 755 <backup> /usr/local/lib/soundisle-pc/soundisle && sudo systemctl restart soundisle-pc`。rc.16 客户端/网页 v18 不受新服务端影响（`img` 仅为新增消息类型）。
- 主清单：将 rc.16 清单 `c0ffd5c3…` 重新安装回 `/var/www/wwryuyin.online/updates/native/latest.json`；GitHub Release 可改回 `latest` 指针/删除 rc.17 发布。
- 补丁/清单/二进制均可保留备份于 `%TEMP%\soundisle-release-rc17\`（临时目录，重启后可能清理）。

## 7. 后续

- 用户确认后部署服务端并发布清单/GitHub Release；升级本机到 rc.17；重建队友包（包含 rc.17 与 guest `.team`）并在桌面替换 rc.16 队友包。
- 后续可考虑：网页 v18/v19 图片显示（需要独立前端改动与本地缓存策略）、已读/失败回执、图片撤回/删除、多图队列与发送进度、WebP/HEIC、真实多人/弱网验收、代码签名。

部署与最终 URL 实测结果见本文件末尾更新。
