# 音岛原生端应用内更新（rc.16，2027-01-02）

## 1. 范围与结论

rc.16 给 Windows 原生客户端加入应用内更新：**启动静默检查 + 用户确认后下载 + SHA-256 校验 + 退出后备份/替换/回读校验 + 失败自动回滚 + 重启**。更新优先下载只含变化文件的增量补丁；没有匹配当前版本的补丁时下载完整包。采用双源：

- 主清单：`https://wwryuyin.online/updates/native/latest.json`
- 备用清单：`https://github.com/YancyGit1299/SoundIsle/releases/latest/download/native-update.json`
- 清单内的文件 URL 按顺序尝试：先主源，再 GitHub Releases。

rc.15 及更早没有更新器，因此 **rc.16 是最后一次需要手动安装/转发的版本**；安装 rc.16 后，后续版本可通过应用内更新。

本次仍保持“零真人测试”口径：自动化验证只覆盖本地测试，真实在线升级、真实用户点击确认框、真实账号会话中断和不同网络（含企业代理）下的下载未做真人验收。仍保留“自动化通过，真实设备听感待验证”的既有口径；本功能不改变音频/视频/服务端行为。

## 2. 本版产物

| 项目 | 值 |
|---|---|
| 版本 | `0.2.0-rc.16` |
| 包文件名 | `SoundIsle-Windows-x64-portable-0.2.0-rc.16.zip` |
| 字节数 | 87,681,509 |
| ZIP SHA-256 | `17a1fe5e0d9282e688762a308aa36b3e7d5623166c04b6a93967f2c281f2da50` |
| 包文件数 | 19（新增 `Update-SoundIsle.ps1`） |
| 源码树 SHA-256 | `e88eb655b25a4d54564a408d18ba5db890c9f83c05bd5eaa5b9a22aab64fd099` |
| SoundCore.exe | 14,266,368 B，`e6c2a8bbe7a516fd139a8940ae949dc1c3c90b84adcc0375dbb86160642f4d7d` |
| SoundIsle.exe | 89,088 B，`31cfb69c21f32abd629413f319647121a744de49d4a9d13b2b3a24e911f911b9` |
| LoopbackCapture.exe | 48,128 B，`bf70b4d40aeb9f3ec69e6603afabc06047416e45bb530bf6f69c50c08da95f0b` |
| `verify_package.py --expect-version 0.2.0-rc.16` | `ok=true`、`errors=[]`、19 文件 |
| 清单文件 | `native-update.json`，4,780 B，SHA-256 `c0ffd5c375d846c5c31130638881bc1bb9d8cc899cb8f9448e0c2ac2f8690678` |

`SoundCore.exe` 与 rc.15 字节相同；`SoundIsle.exe`/`LoopbackCapture.exe` 因 csc 重建非确定性得到新哈希；`LoopbackCapture.exe` 源码未改但重建后字节不同，这是本机已知限制。包内 `VERSION=0.2.0-rc.16`，`SHA256SUMS` 覆盖全部 18 个非校验文件。

构建命令（在 `native-app/` 下）：

```powershell
python -X utf8 native/build_native.py --tests --out qa\dist\SoundIsle-Windows-x64 --zip ..\release\SoundIsle-Windows-x64-portable-0.2.0-rc.16.zip
```

构建结果：`BUILD_EXIT=0`、23.4 s（缓存策略重建 14.6 s；修复安装脚本 BOM 后最终重建 17.0 s），Go 测试 PASS。**修复安装脚本 BOM 后 ZIP 哈希已更新为本表数值，GitHub 资产与服务器主源已同步更新。**

> 发布修复记录：rc.16 首次打包的 `Install-SoundIsle.ps1` 在编辑后丢失 UTF-8 BOM，Windows PowerShell 5.1 解析中文注释失败；已恢复 BOM（提交 `681a71d`），重新构建并用 `-DryRun` 校验 18 个文件通过，本机安装成功。旧 ZIP 资产已由修复后的 ZIP 替换，旧 manifest 已作废。

## 3. 组件与文件格式

### 3.1 新增/修改文件

- `native/UpdateClient.cs`：版本比较、清单解析/校验、双源清单与文件回退、HTTPS 限制、下载进度与 SHA-256 校验；实际替换由 PowerShell 脚本完成。
- `native/Update-SoundIsle.ps1`（随包发布）：等待客户端/核心退出、ZIP 结构与文件允许列表校验、备份、替换、全量目标文件回读校验、失败回滚、重启。
- `native/SoundIsle.cs`：顶部“检查更新”按钮、设置页版本显示、启动静默检查、确认对话框、下载进度、启动更新器并退出。
- `native/make_update.py`：发布工具，生成 `native-update.json` 和按版本对生成的增量补丁 ZIP。
- `qa/UpdateClientTests.cs` + `qa/test_update_client.py`：28 项纯逻辑 + 6 项本地 HTTP/回退/篡改测试。
- `qa/test_update_apply.py`：5 项替换脚本测试（增量、完整包、篡改拒绝、缺文件拒绝、复制失败回滚）。

### 3.2 清单 schema（1）

```json
{
  "schema": 1,
  "product": "SoundIsle",
  "channel": "native-win-x64",
  "version": "0.2.0-rc.16",
  "publishedAt": "2027-01-01T20:29:28Z",
  "notes": "…",
  "minUpdaterVersion": "0.2.0-rc.16",
  "full": { "file": "…zip", "bytes": 87681500, "sha256": "…", "urls": ["https://…"] },
  "patches": [
    { "from": ["0.2.0-rc.16"], "file": "SoundIsle-patch-0.2.0-rc.16-to-0.2.0-rc.17.zip",
      "bytes": 6766, "sha256": "…", "urls": ["https://wwryuyin.online/updates/native/0.2.0-rc.17/…", "https://github.com/…"] }
  ],
  "files": { "SoundIsle.exe": { "sha256": "…", "bytes": 89088 }, "…": {} }
}
```

`files` 是目标版本的完整包内文件表（19 项，文件名必须是包内平铺文件名）。清单只允许 HTTPS URL；只有测试环境显式设置 `SOUNDISLE_UPDATE_ALLOW_LOOPBACK_HTTP=1` 时才允许回环 HTTP。`SOUNDISLE_UPDATE_MANIFEST_URLS` 仅作为测试用清单源覆盖；生产默认使用上述主/备清单 URL。

rc.16 的清单 `patches=[]`（rc.15 没有更新器，无法用增量升级到 rc.16）。后续发布必须至少包含一个 `from` 匹配当前版本的增量补丁，或回退完整包。

### 3.3 更新流程

1. 启动后约 1.5 s 在后台检查清单；若为手动点击则显示结果。主源失败或返回错误时尝试备用清单。
2. 比较版本（支持 `0.2.0-rc.N`）；若目标更新且 `minUpdaterVersion` 不高于当前版本，优先选择 `patches[]` 中 `from` 匹配当前版本的补丁；否则选完整包。
3. 下载到 `%LOCALAPPDATA%\SoundIsle\updates\pending-<version>-<非ce>.zip`；每个 URL 依次尝试，按清单字节数与 SHA-256 校验，失败则尝试下一 URL。下载进度显示在按钮/提示区。
4. 写 `pending-*.json`（版本、mode、完整目标文件表），复制更新脚本到 updates 目录，启动 `powershell.exe -NoProfile -STA -ExecutionPolicy Bypass -WindowStyle Hidden -File Update-SoundIsle-<非ce>.ps1 …`，然后 UI 退出并关闭 SoundCore。
5. 更新器等待 UI/Core 结束，最多 25 s（超时仅强制结束安装目录内相关进程）；校验包内每个文件属于清单且哈希/大小正确；判断哪些当前文件需要更新，补丁必须包含全部需要更新的文件。
6. 备份将被覆盖的文件到 `updates\rollback-<old>-to-<new>-<时间>-<pid>\backup`；逐个覆盖；对清单中的 **19 个目标文件全部回读校验**并核对 VERSION；成功后启动新版本。
7. 任一校验/复制/启动步骤失败：只把已改变的文件恢复（哈希相同则跳过，避免锁定未变文件导致二次失败）；启动旧版；弹出失败原因；退出码 1。
8. 成功结果写 `updates\last-update.json`、详细日志 `update-*.log`；成功时删除提取暂存目录和已用更新包，保留回滚备份。`.team`、用户数据目录和安装目录未知文件始终不进入清单，不会被删除或覆盖。

### 3.4 安全边界

- 仅 HTTPS + SHA-256；清单内 URL 和文件名严格校验（拒绝 `../`、目录分隔符、`.team` 与未知文件名）。
- 不执行清单中的命令；更新器只做已编译的二进制定点替换和 PowerShell 脚本自身的固定流程。
- ZIP 条目只允许 `SoundIsle/<清单内文件名>`；完整包必须覆盖全部目标文件；补丁必须覆盖全部需要更新的文件；被篡改/缺文件/复制失败均不留下半更新状态。
- 没有代码签名：首次运行/手动替换仍可能触发 SmartScreen。自动更新只保证 HTTPS 来源与 SHA-256 完整性，不提供发布者身份保证。需要时再评估代码签名（本次未做）。
- 不自动安装：启动只做静默检查；真正下载/替换必须用户点击并确认。正在语音/共享时确认框会提示中断风险，不自动在游戏/通话中重启。

## 4. 更新源与发布流程

### 4.1 本次（rc.16）发布

- GitHub Release tag：`native-0.2.0-rc.16`（必须作为普通 release 发布，**不能标记 prerelease/draft**，否则 `/releases/latest/download/native-update.json` 不解析）。
- GitHub Release 资产：`SoundIsle-Windows-x64-portable-0.2.0-rc.16.zip`、`native-update.json`。
- 服务器主源：`/var/www/wwryuyin.online/updates/native/latest.json`（与 Release 中的 `native-update.json` 字节相同）。
- rc.16 的完整包 URL 指向 GitHub；主源只承载清单。后续增量补丁可放服务器 `/updates/native/<version>/`，作为“不开 VPN 也能更新”的主路径；GitHub 为备用。

### 4.2 后续版本（例如 rc.17）操作清单

1. 构建新完整包（`qa/VERSION` 或 `--version` 递增）。
2. 生成清单与补丁：

```powershell
python -X utf8 native/make_update.py `
  --package qa\dist\SoundIsle-Windows-x64-portable-0.2.0-rc.17.zip `
  --version 0.2.0-rc.17 --min-updater-version 0.2.0-rc.16 `
  --patch-from ..\release\SoundIsle-Windows-x64-portable-0.2.0-rc.16.zip `
  --out-dir ..\release\native-0.2.0-rc.17 `
  --tag native-0.2.0-rc.17 --notes-file ..\release\native-0.2.0-rc.17\notes.txt
```

`--server-base` 默认为 `https://wwryuyin.online/updates/native`；生成的补丁 URL 先列服务器、再列 GitHub。若要同时把完整包放服务器，需实际上传后加 `--server-full` 再生成清单（否则清单里不要出现不存在的 URL）。

3. 推代码/标签；创建普通 GitHub Release，上传完整包、`native-update.json` 与补丁 ZIP。确保该 Release 是 `latest`。
4. 上传补丁（以及可选的完整包）到服务器 `/var/www/wwryuyin.online/updates/native/<version>/`；把 `native-update.json` 原样上传为服务器 `/updates/native/latest.json`（先传文件，再原子替换/最后传清单，避免清单先于文件出现）。
5. 验证服务器与 GitHub 的 `native-update.json` SHA 一致、补丁/完整包 URL 可达、当前客户端能识别更新。

注意：UpdateClient 使用 `CachePolicy=NoCacheNoStore` 并为清单发送 `Cache-Control: no-cache`；服务器上传清单时仍建议使用稳定文件名 `latest.json`。若以后在 GitHub 上另外创建了别的“latest”Release 且未附 `native-update.json`，备用清单 URL 会失效；发布纪律见上。

## 5. 测试与证据

### 5.1 自动化结果（全部本地，无生产/通话修改）

| 测试 | 命令 | 结果 | 证据 |
|---|---|---|---|
| 更新客户端 | `python -X utf8 qa/test_update_client.py --out qa/evidence/native-update-rc16-20270102/update-client-tests.json` | **通过**：28 项纯逻辑 + 6 项网络/回退/篡改检查 | `qa/evidence/native-update-rc16-20270102/update-client-tests.json` |
| 替换/回滚脚本 | `python -X utf8 qa/test_update_apply.py --out qa/evidence/native-update-rc16-20270102/update-apply-tests.json` | **5/5 通过**：增量成功、完整成功、篡改拒绝、缺文件拒绝、锁定文件导致复制失败后的已替换文件回滚 | `qa/evidence/native-update-rc16-20270102/update-apply-tests.json` |
| 包完整性 | `python -X utf8 qa/verify_package.py --zip ..\release\SoundIsle-Windows-x64-portable-0.2.0-rc.16.zip --expect-version 0.2.0-rc.16` | **ok=true，19 文件，无错误；修复安装脚本后 DryRun 18 文件校验通过** | 本报告 §2 |
| Go 测试 | 构建时 `--tests`（`go test -tags soundnative ./...`） | **PASS**（cached，最终重建前通过） | 构建输出；Go 源码本轮未改 |

网络测试覆盖：主清单失败切备用清单、默认拒绝明文 HTTP、清单/文件双源 URL 顺序回退、篡改文件（同大小不同内容）被 SHA-256 拒绝、全部源不可用报错。替换脚本测试在临时 `LOCALAPPDATA` 下执行，不写真实用户更新目录。

### 5.2 真实 rc.16 包级端到端（测试专用 rc.17 合成包）

以最终 rc.16 ZIP 为旧包、把 `VERSION` 与 `使用说明.txt` 改动后组成 `0.2.0-rc.17` 测试完整包，并用 `make_update.py --patch-from` 生成增量补丁：

- 补丁：`SoundIsle-patch-0.2.0-rc.16-to-0.2.0-rc.17.zip`，**6,766 字节**，只含 `VERSION`、`使用说明.txt`（说明增量包体积远小于完整包 87.7 MB）。
- 真实 rc.16 安装副本上使用 `Update-SoundIsle.ps1 -NoRestart -NoDialogs` 应用增量补丁：exit 0；19 个目标文件与清单 SHA/字节全部一致；`VERSION=0.2.0-rc.17`；原有 `SoundIsle.team` 与未知文件保留。
- 同一完整包走 `full` 模式：exit 0；目标文件全部匹配；`SoundIsle.team` 保留。
- 清单含中文文件名（`使用说明.txt`、`安装与卸载.txt`）和 19 个文件哈希，UTF-8 保存；C# `UpdateClient` 按 `files` 全量核对。

### 5.3 尚未验收 / 已知限制

- **没有做真实生产更新的完整 UI 点击/确认/重启验收**：本机仍运行旧 rc.15 实例，自动化 UIA 读取在双实例下未完成（超时）。已验证 C# 编译、纯逻辑/网络回退、`Update-SoundIsle.ps1` 与真实包级替换；首次真实 rc.16→后续版本的应用内更新仍需实测并保留记录。
- 未验证不同代理/企业网络/无 GitHub 网络下的主备切换；协议要求 HTTPS，GFW/代理拦截行为无法自动化。
- 未做代码签名；SmartScreen 初始提示仍可能存在。
- 主源 rc.16 只托管清单；**完整包在 GitHub**。没有 VPN 的队友在未来小补丁（如仅改 VERSION/说明的 6.7 KB 级）可从服务器主源更新；如果未来补丁很大或需要完整包，仍需服务器可托管对应文件或可访问 GitHub。不要假设“服务器主源”已覆盖 rc.16 首次离线安装包。
- 回滚备份保留在 `%LOCALAPPDATA%\SoundIsle\updates\rollback-*`，不会自动清理（可手动删除旧目录）。
- 现有 rc.15 进程不会自动升级到 rc.16；需要最后手动替换一次完整包/安装器。

## 6. 相关文件

- `native/UpdateClient.cs`、`native/Update-SoundIsle.ps1`、`native/make_update.py`
- `qa/UpdateClientTests.cs`、`qa/test_update_client.py`、`qa/test_update_apply.py`
- `qa/evidence/native-update-rc16-20270102/`
- `qa/package/使用说明.txt`、`qa/package/安装与卸载.txt`
