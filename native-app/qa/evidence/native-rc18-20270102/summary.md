# SoundIsle rc.18 证据摘要（2027-01-02）

最终包：`release/SoundIsle-Windows-x64-portable-0.2.0-rc.18.zip`，87,719,641 B，SHA-256 `b3d0a90f094dd5cf4f0fc5240f7c82f6d345c35fe3bf1d4fd6900d12adece73f`；构建于 22:37 CST。更完整的说明见 [`docs/native-rc18-oopz-ui-update-fetch-20270102.md`](../../../docs/native-rc18-oopz-ui-update-fetch-20270102.md)。

## 本目录证据

| 文件 | 内容 / 结果 |
| --- | --- |
| `final-package-verify.json` | `verify_package.py --expect-version 0.2.0-rc.18`：`ok:true`、`errors:[]`、19 文件；源码树 `6c9f486c…` |
| `final-build-report.json` | 最终构建报告：`tests` 为 Go `-tags soundnative` 全量 PASS；关键文件哈希与 ZIP 哈希 |
| `real-patch-apply-rc18.json` | 用 rc.17 包内 `Update-SoundIsle.ps1` + 最终 rc.18 清单 + 最终补丁副本做真实补丁应用：exit 0、19 文件全匹配、`VERSION=0.2.0-rc.18`、`.team` 与未知文件保留、生成回滚备份 |
| `chat-history-tests.json/.txt` | 聊天记录存储 23/23 PASS（键规范化/防穿越、目录覆盖、往返、裁剪 300、坏行跳过、清空只删本应用记录等） |
| `ui-oopz-offline.png` | 离线界面（真实窗口 PrintWindow） |
| `ui-oopz-room.png` | 演示房间：成员卡片、在线列表、文字/图片气泡 |
| `ui-oopz-settings.png` | 设置面板，含「聊天记录（本地）」和缓存统计（演示临时目录） |
| `ui-oopz-history-restored.png` | 临时缓存目录预置 4 条消息后启动真实窗口，验证从本机 JSONL 恢复显示 |
| `server-install-workbench.png` | 阿里云 Workbench 安装终端：服务器端 SHA-256 与 `soundisle-pc active` |
| `server-deploy-rc18.json` | 主源部署记录：路径、大小、哈希、服务端二进制未变/未重启、/tmp 清理 |
| `github-release-rc18.json` | GitHub Release `native-0.2.0-rc.18`（id `507721504`）发布校验：三资产 state/size/API digest、latest 指针、备用清单/补丁/完整包 URL 全部通过 |
| `public-source-verify.json` | 安装后的 `SoundCore.exe --fetch` 公网实测主清单与补丁：200 等价、大小/SHA 全部匹配 |
| `local-install-rc18.json` | 本机覆盖安装最终包：版本、三可执行文件哈希、房主 `.team` 保留 |
| `teammate-kit-verify.json` | 桌面 `SoundIsle-rc18-队友包.zip`：87,723,966 B、`fad54a18…`、21 条目、19 包文件逐字节一致、guest `.team` 与房主证书匹配 |

更新组件与最终线上验证证据在 `../native-update-rc18-20270102/`：

- Go `--fetch` 专项 11/11（53 断言）；C# `UpdateClient` 18/18（34 纯断言）。
- `live-verify-rc18.json/.txt`：rc.17 视角仅主源，6/6 必选步骤通过；选中并下载 5,920,303 B、`658603d0…` 的 rc.18 补丁，SHA 匹配；rc.18 视角 `UP_TO_DATE`；默认 URL 主源优先；禁用 helper 仍复现用户原报错。
- `live-verify.json/.txt` 是上线前（主源仍为 rc.17 时）对 helper 的验证，保留作历史；最终结果以带 `rc18` 后缀的文件为准。

## 未验收（如实声明）

- 真人点击 Oopz 风格新界面的加入/切频道/成员卡片/图片等流程；聊天记录真实发送→重启的整条 UI 链路（恢复验证为预置本机缓存）。
- 真实应用内更新的“点击确认→退出→替换→重启”整链路；已分别验证下载/校验与独立补丁应用。
- 真实多人图片/弱网；共享画面未嵌入成员卡片；不是 Oopz 像素级复制，无 Oopz 素材/社区功能。
- 聊天记录仅本机明文、每服务器最多 300 条、不跨设备同步；图片消息依赖本机图片缓存。
- 代码签名、Windows 10、NVIDIA/Intel 真机。
