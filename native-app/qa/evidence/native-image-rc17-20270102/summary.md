# SoundIsle rc.17（界面重排 + 图片聊天）验证汇总

日期：2027-01-02（北京时间）。范围：`native-app`（C# UI、Go 核心/服务端、打包脚本）与本地测试；生产部署见 [rc.17 记录](../../../docs/native-rc17-ui-image-20270102.md)。

## 本轮结论

- **界面重排**：SoundIsle.exe 按网页 v18 房间页重排（顶栏 / 左栏 / 主区域 / 右侧「小队 / 聊天」/ 成员按钮在列表下 / 底部控制栏；设备/编码器/图片缓存进设置）。用快照模式实际渲染并截取 3 张图（`ui-snapshot-people.png`、`ui-snapshot-settings.png`、`ui-snapshot-chat.png`；经 PrintWindow 抓取真实窗口）。**未做真人点击验收**。
- **图片聊天**：发送端压缩/分片、服务端即时内存转发、接收端严格校验/重组/重编码/本机缓存全部实现；C# 264 项、Go 图片相关 11 项、本地 SFU 真实进程 E2E 10 项、真实 rc.16→rc.17 补丁应用 1 次均通过。
- **旧行为**：Go 全量测试（无 tag 20 个顶层；`-tags soundnative` 212 个顶层）与 `go vet` 通过；普通 `chat` 在图片 E2E 中双向通过；原音频/视频/共享链路未改动（仅 Go `Message`/`op` 增字段与转发分支、C# UI 重排）。
- **未验证/限制**：真实双人图片收发与弱网/大图、WinForms 文件选择/Ctrl+V/大图查看/清空缓存的真人点击、网页 v18 显示图片（当前忽略 `img`）、生产环境图片转发（需升级服务端二进制并重启 `soundisle-pc`）、代码签名。详见 `docs/native-rc17-ui-image-20270102.md`。

## 产物与哈希

| 项目 | 值 |
|---|---|
| 完整包 | `release/SoundIsle-Windows-x64-portable-0.2.0-rc.17.zip`，87,699,921 B，SHA-256 `d89bb187f3bb1768eb11379d21721658380dd8f1f6e7b0b74ed9c59f9d57260c` |
| 源码树 | `70f85f5148c417635cad43c957d90dfda7ce532e007eaddf645adc2d733f3188` |
| SoundCore.exe | 14,270,976 B，`327f22a196635480d302f05099703c9443a313ed006c352be018e8ef3d0516f0` |
| SoundIsle.exe | 120,320 B，`599bc779c6fa1e18197d3bef6ce38f624cfcd2e78e85dba5e7ebfa4a4f2d7f48` |
| LoopbackCapture.exe | 48,128 B，`5b6231751b9fc003fbae3eecc0e7b5d4fa65cac24e7748ba6104f86e18b0ebbf` |
| 更新清单 | `native-update.json`，6,451 B，SHA-256 `0156a275fed52048d287eb7b4739b49783a22b89682327afca4b1204cb21d5d3` |
| 增量补丁 | `SoundIsle-patch-0.2.0-rc.16-to-0.2.0-rc.17.zip`，5,900,583 B，SHA-256 `517b7f27c6e6f29f707cfd9dfde565b1b26427a0e689677ce6af6a28078dc459`；8 个变化文件 |
| Linux 服务端 | `release/server-rc17/soundisle-linux-amd64`，13,492,384 B，SHA-256 `5c4038f9759e534b824731f4a6084d0aa35ee68adc0a5ce0ff246aab3082c5f3` |

## 测试与证据

| 检查 | 结果 | 证据 |
|---|---|---|
| `build_native.py --tests`（Go 全量 + 构建） | PASS；`tests: go test -tags soundnative ./...: PASS` | 构建报告 `qa/dist/SoundIsle-Windows-x64.build.json` |
| `verify_package.py --expect-version 0.2.0-rc.17` | `ok:true`、`errors:[]`、19 文件；三个 PS1 含 UTF-8 BOM | 命令输出 |
| Go 图片中继校验/JSON/房间外/WS 集成 | 4 PASS（服务器构建）+ 3 个桥接测试（soundnative 构建），合计 7 PASS；`-count=5` 通过 | `go-test-image-v.txt`、`go-test-image-native-v.txt`、`go-test-image-repeat5-*.txt` |
| Go 全量 | 无 tag PASS（20 顶层）；`-tags soundnative` PASS（212 顶层）；`go vet` clean | `go-test-full*.txt`、`go-test-list-*.txt` |
| Linux 服务端构建 | ELF64 x86-64，两次构建哈希一致 | `go-build-linux.txt`、`release/server-rc17/*` |
| Windows 核心编译 | `-tags soundnative` 编译通过（与打包 SoundCore.exe 哈希一致） | `go-build-native.txt` |
| C# `ImageChat` / `ImageChatTests` | **264 / 264**，exit 0；缓存重定向到 `%TEMP%` | `image-chat-tests.json`、`image-chat-tests.txt` |
| 本地 SFU 真实进程图片 E2E | **10 / 10**，exit 0：2 个无头 SoundCore 加入本地 `--club` SFU；3 片 69,998 B 图片 blob 完整转发、元数据/发送者/顺序一致、无回显、无伪造；文字聊天双向通过 | `image-relay-e2e.json` |
| 真实 rc.16→rc.17 增量补丁应用 | exit 0；19 目标文件校验通过；VERSION=rc.17；`SoundIsle.team` 与未知文件保留；备份生成 | `real-patch-apply.json` |
| 生产更新链路实测（`UpdateClient.CheckForUpdate` + `SelectAsset` + `DownloadVerified`） | rc.16 视角：找到 rc.17，选中增量补丁（主源 URL 优先），实际下载 5,900,583 B 并通过 SHA-256 `517b7f27…` 校验；rc.17 视角：找到 rc.17、不视为更新。未启动安装器、未替换文件；测试期间 GitHub 偶发连接重置/超时，重试后通过 | `live-update-check.txt`、`live-update-check.cs` |
| 界面渲染 | 3 张真实窗口截图（people/settings/chat 含图片气泡）；`--snapshot` 的 DrawToBitmap 对重叠空态标签有已知伪影，故用 PrintWindow 抓图 | `ui-snapshot-*.png` |
| 应用内真实在线更新（点击确认→下载→退出→替换→重启） | **未执行**；仅合成测试与上述真实补丁应用 | — |
| 生产服务端部署与健康 | 旧二进制 `7d6c2156…` 备份到 `/root/soundisle-backup-before-rc17-img-20270102-061336/`；新服务端 `5c4038f9…` 已安装并重启（重启时 userCount=0）；`soundisle-pc` active，`/stats` uptimeSeconds=1、goroutines=7、rooms=1、userCount=0、queueDrops=0；公网主清单 200 / 6,451 B / `0156a275…`，主源补丁 200 / 5,900,583 B / `517b7f27…` | `deployment-rc17.json` |
| 生产环境真实图片端到端 | **未执行**（未在生产房间用真实用户收发图片）；协议路径由本地 SFU 真实进程 E2E 覆盖 | — |

## 复现命令（本机、离线）

```powershell
# 构建完整包（Go 全量测试 + C# 编译 + 19 文件审计）
cd native-app
python -X utf8 native/build_native.py --tests --out qa/dist/SoundIsle-Windows-x64 --zip ../release/SoundIsle-Windows-x64-portable-0.2.0-rc.17.zip
python -X utf8 qa/verify_package.py --zip ../release/SoundIsle-Windows-x64-portable-0.2.0-rc.17.zip --expect-version 0.2.0-rc.17

# C# 图片测试（264 项）
python -X utf8 qa/test_image_chat.py

# 本地 SFU 真实进程图片 E2E（需先构建 Windows 无 soundnative 服务端）
go build -trimpath -buildvcs=false -ldflags "-s -w" -o %TEMP%/SoundIsle-local-server.exe .
python -X utf8 qa/test_image_relay_e2e.py --server %TEMP%/SoundIsle-local-server.exe --out qa/evidence/native-image-rc17-20270102/image-relay-e2e.json
```

隐私：测试使用本地临时 SFU、模拟/无头客户端、合成数据和临时缓存目录；未连接生产房间，未采集真实音频或私人图片。`real-patch-apply` 只在 `%TEMP%` 中的 rc.16 副本上运行。
