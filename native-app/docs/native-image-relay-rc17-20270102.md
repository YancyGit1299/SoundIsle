# 音岛原生端图片中继（rc.17，2027-01-02）

## 1. 范围与结论

rc.17 在 SoundIsle Go 应用（同一个模块既是 Linux 信令/SFU 服务端，也是 Windows 原生 UI 的 Go core `SoundCore.exe`）中加入**无状态、纯内存的图片分片中继**：

- 已加入房间的原生客户端把一张图片切成若干块，经 WebSocket（`t:"img"`）发给服务端；服务端逐块校验后**只转发一次**给同房间其他在线成员。
- 服务端不落盘、不留历史、不装配图片、不保留任何 per-user / per-image 状态；发送者不会收到自己的图片回显。
- 非法分片**静默忽略**：不回错误、不断开连接、不广播；未加入房间的连接发送的图片直接丢弃。
- 旧客户端、旧 Go core、旧服务端和旧 Web 客户端保持兼容；聊天、状态、音视频、屏幕共享等现有路径未改，无需改配置。

本任务只改 Go 侧（服务端 + Windows core 桥接）、测试、Linux 服务端二进制与证据；C# 的图片选择/压缩/预览/落盘与打包由 C# 任务负责，本任务未编辑 C#。协议以本文件的 v1 约定为准。

## 2. 协议 v1

### 2.1 客户端 -> 服务端

原生客户端经 `SoundCore.exe` 的 stdin（每行一个 JSON）把分片交给 Go core，core 再发到已加入房间的 WebSocket；也可以直接连服务端 WS 发送同样的 JSON。

```json
{"t":"img","mid":"0123456789abcdef0123456789abcdef","mime":"image/jpeg","w":1600,"h":900,"seq":0,"total":3,"data":"/9j/4AAQ..."}
```

| 字段 | 类型 | 约束 |
|---|---|---|
| `t` | string | 固定 `"img"` |
| `mid` | string | 8..40 个字符，字符集 `[A-Za-z0-9_-]`；由发送端生成（C# 端为 32 位小写十六进制），同一张图片所有分片相同 |
| `mime` | string | 恰为 `image/jpeg` 或 `image/png`（区分大小写，不接受参数或其它类型） |
| `w` | int | 1..4096；发送端把图片长边压到 ≤1600 px，服务端只对声明值做范围检查 |
| `h` | int | 1..4096；同 `w` |
| `seq` | int | 0..`total`-1 |
| `total` | int | 1..64，同一 `mid` 的分片总数 |
| `data` | string | 标准 base64（`base64.StdEncoding`），非空；解码后 1..32768 字节；编码文本 ≤44000 字符 |

图片总负载上限为 **2 MiB**＝64 块 × 32768 字节＝2,097,152 字节（发送端契约；服务端逐块独立校验，见 §9）。

### 2.2 服务端 -> 房间内其他成员

```json
{"t":"img","src":"A1B2C3D4E5F60718","mid":"0123456789abcdef0123456789abcdef","mime":"image/jpeg","w":1600,"h":900,"seq":0,"total":3,"data":"/9j/4AAQ..."}
```

- 恰好包含 9 个字段：`t`、`src`、`mid`、`mime`、`w`、`h`、`seq`、`total`、`data`。
- `src` 始终取自服务端认证的连接用户 ID（`serveWS` 中 `token(8)` 生成的 16 位大写十六进制），客户端载荷里的 `src` / `id` 等额外字段一律忽略、不会转发。
- 服务端用现有 `u.notify(...)` 发送，只发给 `u.room.members` 中除发送者外的成员；发送者不会收到自己的分片。
- 正常分片没有 ACK/确认消息；非法分片也没有错误响应。服务端不生成任何 `t:"img"` 之外的响应。

### 2.3 上限汇总

| 项目 | 限制 |
|---|---|
| 单块原始字节 | 1..32768（32768 字节的 base64 为 43692 字符，低于 44000 上限） |
| 单块 base64 文本 | ≤44000 字符 |
| 分片数 `total` | 1..64 |
| `seq` | 0..`total`-1 |
| 单张图片总负载 | ≤2 MiB（64×32768，发送端/接收端约束；服务端按块限制） |
| 图片声明尺寸 `w`/`h` | 1..4096；发送端长边 ≤1600 px |
| `mid` | 8..40 字符，`[A-Za-z0-9_-]` |
| `mime` | 仅 `image/jpeg`、`image/png` |
| WS 入站帧 | 最大分片 JSON 约 44.1 KB，低于既有 `SetReadLimit(160000)`（未改） |
| stdin 命令行 | 最大约 44 KB；扫描器上限由默认 64 KiB 提升到 1 MiB（见 §4） |

## 3. 服务端实现与校验

改动位于 `native-app/app/main.go`：

- `Message` 新增字段并显式带 JSON tag：`Mid string `json:"mid"``、`Mime string `json:"mime"``、`W int `json:"w"``、`H int `json:"h"``、`Seq int `json:"seq"``、`Total int `json:"total"``、`Data string `json:"data"``。`mid` 与内嵌 `Person.ID` 的 `id` 不冲突（有 JSON 解码测试固定）。
- 纯函数 `imageRelay(src string, m Message) (M, bool)` 完成全部校验并构造转发消息：`src` 非空；`mid` 长度与字符集；`mime` 恰为两种之一；`w`/`h` 在 1..4096；`total` 在 1..64 且 `seq` 在 0..total-1；`data` 非空且长度 ≤44000；`base64.StdEncoding.DecodeString` 成功且解码后 1..32768 字节。任一不满足返回 `ok=false`，调用方静默丢弃。
- `handle` 的房间内层 switch 新增 `case "img"`：该位置已由外层 `default:` 的 `if u.room == nil { return }` 保证用户在房间内；校验通过后 `u.notify(r)`。`notify` 跳过 `p == u`，因此天然不回显；不写任何全局表、文件或历史。
- `serveWS` 读循环、限流、`SetReadLimit(160000)`、队列容量 512、慢消费者关闭连接等既有行为**均未修改**。

无状态语义：各分片独立校验、独立转发，不检查 `mid` 是否出现过、不检查同一 `mid` 的 `seq` 是否重复/缺失、不累加单张图片字节数；分片可以来自多个发送者交错到达；发送端中途放弃后服务端不残留任何状态，也无需清理。

既有反滥用限制继续生效：每连接每 5 秒最多 180 条入站消息（所有类型合并计数），每用户发送队列 512 条，队列满时关闭该用户连接。一张最大图片最多 64 块，正常单张发送不会触及 180 条/5 秒；短时间连发多张最大图片可能触发既有断连行为（见 §9）。

## 4. Windows 原生 core 桥接

改动位于 `native-app/app/client_native_windows.go`（`//go:build windows && soundnative`）：

- `type op` 新增 `Mid, Mime, Data string` 与 `W, H, Seq, Total int`，其余字段与既有命令解码不变（有旧命令解码测试）。
- stdin 读取：新增 `commandScanner(r io.Reader) *bufio.Scanner`，设置 `s.Buffer(make([]byte, 64*1024), 1024*1024)`，`runNative` 用它读取 `os.Stdin`。默认 64 KiB 的 token 上限提升到 1 MiB，约 44 KB 的单块命令行可完整读入。
- `handle` 新增 `case "img"`：仅当 `n.joined && n.c != nil` 时，经 `n.signal` 向 WS 发送**恰好** `t`、`mid`、`mime`、`w`、`h`、`seq`、`total`、`data` 八个字段（不带 `src`、不带额外字段）；未加入/连接为空时丢弃。`handle` 在 core 主循环执行，`signal` 与该循环里的状态、聊天写入串行，不会交叉写帧；`n.signal` 沿用既有 6 秒写超时与失败关闭连接逻辑。
- `receive` 新增 `case "img"`：把服务端载荷（`t`、`src`、`mid`、`mime`、`w`、`h`、`seq`、`total`、`data`）**原样**经 `emit(m)` 写为 stdout 一行 JSON，交给 C# UI 校验、装配和显示/落盘；core 不保留图片状态。
- 出站方向：core 的 WS 读上限在 `connect` 中已经是 1 MiB，44 KB 的服务端转发帧可正常接收；入站方向 44 KB 的 `img` 帧远低于服务端 160000 的读上限。
- 桥接不做图片内容解码或重建；协议校验由服务端执行，C# 端负责实际图片校验与装配。C# 侧（另一任务）的 `HandleImageEvent` 按 `src/mid/mime/w/h/seq/total/data` 读取服务端事件，并把 `t:"img"` + `mid/mime/w/h/seq/total/data` 字典经 `Post` 逐行写给 core；本任务的桥接测试用与 C# `Post` 行相同的 JSON 形状和约 43.8 KB 的最大分片做了验证。

## 5. 向后兼容

| 组合 | 行为 |
|---|---|
| 新服务端 + 旧 Web 客户端（v18，当前嵌入的 web 资源） | `app.js` 的 `receive()` 没有 `img` 分支；没有 `gen` 的未知消息会落到 `if(m.gen!==gen)return` 被忽略，页面不断开、无报错 |
| 新服务端 + 旧 Go core（rc.16） | 旧 `receive()` 的 switch 无 `img` 分支，直接忽略，不会把图片事件交给 C# |
| 新服务端 + 旧 C# UI（配新 core） | 旧 C# `Event()` 的 switch 无 `img` 分支，忽略未知事件 |
| 旧服务端 + 新 core / 新 C# | 旧服务端 `Message` 无图片字段、`handle` 无 `img` 分支，`t:"img"` 被静默忽略，连接不受影响；旧 core 的 `op` 忽略未知字段、`handle` 无 `img` 分支，新 C# 发出的 `img` 行被丢弃 |
| 旧服务端 + 旧客户端 | 完全不变 |
| 聊天、状态、队名、音量、音视频/屏幕共享 | 代码路径未改；`notify`、发送队列、限流、读上限保持原样；不发送图片的客户端完全走原路径 |

无需修改 `/etc/soundisle-pc.conf`、端口、Nginx 或服务单元；旧服务端无需升级即可继续工作（只是不支持图片）。

## 6. 测试与证据

环境：Go 1.27.5（`C:\Users\Administrator\Documents\Codex\2026-12-27\new-chat-3\work\go\bin\go.exe`），Windows/amd64 宿主，离线环境变量 `GOOS=windows GOARCH=amd64 CGO_ENABLED=0 GOWORK=off GOPROXY=off GOTOOLCHAIN=local`，工作目录 `native-app/app`。原始日志位于 `native-app/qa/evidence/native-image-rc17-20270102/`。

| # | 命令 | 结果 | 证据 |
|---|---|---|---|
| 1 | `go test -count=1 -run 'TestImage' -v .` | PASS，4 个顶层测试 | `go-test-image-v.txt` |
| 2 | `go test -tags soundnative -count=1 -run 'TestNativeImage\|TestImage' -v .` | PASS，7 个顶层测试（4 个服务端 + 3 个原生桥接） | `go-test-image-native-v.txt` |
| 3 | `go test -count=5 -run 'TestImage' .` | PASS（5 轮） | `go-test-image-repeat5-server.txt` |
| 4 | `go test -tags soundnative -count=5 -run 'TestNativeImage\|TestImage' .` | PASS（5 轮） | `go-test-image-repeat5-native.txt` |
| 5 | `go test -count=1 ./...` | PASS；no-tag 构建 20 个顶层测试（`cmd/cloudtest` 无测试） | `go-test-full.txt`、`go-test-list-server.txt` |
| 6 | `go test -tags soundnative -count=1 ./...` | PASS；soundnative 构建 212 个顶层测试（rc.16 证据基线 205，新增 7 个） | `go-test-full-native.txt`、`go-test-list-native.txt` |
| 7 | `go vet ./...` | PASS，无告警 | `go-vet-server.txt` |
| 8 | `go vet -tags soundnative ./...` | PASS，无告警 | `go-vet-native.txt` |

全量测试在验证过程中多次运行（含录制证据的运行）均通过；重复 5 轮用于排除图片测试的时序抖动。所有测试使用 `httptest` 临时端口，不绑定生产端口 17838/17839/17841，未运行长时间 soak。因 Windows 下 `CGO_ENABLED=0`，未做 `-race`；服务端中继在既有全局 `mu` 下执行，桥接在 core 主循环执行。

新增测试覆盖：

- `img_relay_test.go`（无 build tag，Linux 服务端构建同样编译）：
  - `TestImageRelayValidation`：纯函数表驱动，7 个合法边界（最短/最长 `mid`、含 `-`/`_`、单块、64 块末块、1×1、4096×4096、恰好 32768 字节原始块）与 27 个非法用例（`mid` 长度/字符集/非 ASCII；mime 为空/gif/大写/带参数；`w`/`h` 为 0/负数/4097；`total` 0/65；`seq` 负数/等于或超过 `total`；`data` 为空/非 base64/错误填充/32769 字节原始数据/用换行膨胀到 44000 字符以上；空 `src`）；同时断言转发消息恰好 9 个字段且逐字段相等。
  - `TestImageMessageJSONFields`：固定 `mid` 不占用内嵌 `Person.ID`，`id` 仍解码为 `Person.ID`。
  - `TestImageRelayOutsideRoomIgnored`：未加入房间的 `User` 调用 `handle` 不 panic、不产出任何消息。
  - `TestImageRelayWebSocket`：经 `httptest` 的真实 `handler`/`serveWS` 集成测试。1 个发送者 + 2 个接收者 + 1 个未加入连接：两块同 `mid` 的 JPEG（含 32768 字节最大块）逐字段原样送达两个接收者；PNG/40 字符 `mid`/1×1/`seq:63,total:64` 边界块；伪造 `src`/`id` 被忽略；聊天仍为 `{t,src,text}`；28 个非法或未知消息（含 32769 字节、超长 base64 文本、未知 `t`）逐个后跟一个合法 marker，接收者读到的下一条必须是 marker，证明非法分片未被转发且连接未被关闭；未加入连接注入的合法图片被丢弃；接收者向发送者发聊天时，发送者读到的下一条必须是聊天（任何回显都会排在它前面），随后 4 条连接（发送者、两个接收者、未加入连接）都进入静默期超时，证明无回显、无错误响应、无多余广播。
- `client_native_img_windows_test.go`（`//go:build windows && soundnative`）：
  - `TestNativeImageStdinLine`：约 43.8 KB 的最大分片命令行经 `commandScanner` 完整读入并解码为 `op` 的全部图片字段；旧聊天/音量命令仍正确解码。
  - `TestNativeImageForwardToWebSocket`：真实 `nativeCall.handle("img")` 向本地 WS 对端转发，恰好 8 个字段、无 `src`、最大 32768 字节块原样到达；`joined=false` 时丢弃；`c==nil` 且 `joined=true` 不 panic；随后聊天信号仍能到达，连接未坏。
  - `TestNativeImageReceiveEmitsToUI`：`receive("img")` 经 stdout 输出一行与输入完全相同的 JSON（含 `src`），即 C# UI 所消费的事件。

未做/未覆盖：Linux 上实际运行该二进制、两台真实 Windows 原生客户端互发图片（真实 JPEG/PNG 压缩、1600 px、预览/缓存落盘）以及 C# UI 点击流程；这些属于 lead 的部署验证和 C# 任务的范围。本任务用真实 WebSocket 服务端路径 + 与 C# 行格式一致的 JSON fixture 验证了 Go 侧协议。

## 7. 构建产物

### 7.1 Linux 服务端（部署目标）

| 项目 | 值 |
|---|---|
| 路径 | `release/server-rc17/soundisle-linux-amd64` |
| 字节数 | 13,492,384 |
| SHA-256 | `5c4038f9759e534b824731f4a6084d0aa35ee68adc0a5ce0ff246aab3082c5f3` |
| 格式 | ELF 64-bit LSB executable，x86-64，`e_machine=62 (EM_X86_64)`，`e_type=2 (ET_EXEC)`；Linux 首字节 `7f 45 4c 46`；Go 静态二进制（CGO 关闭） |
| 校验文件 | `release/server-rc17/soundisle-linux-amd64.sha256`（`sha256sum -c` 兼容） |
| 说明 | `release/server-rc17/README.txt` |

构建命令（在 `native-app/app`，离线，无 `soundnative` tag）：

```bash
GOOS=linux GOARCH=amd64 CGO_ENABLED=0 GOWORK=off GOPROXY=off GOTOOLCHAIN=local \
  go build -trimpath -buildvcs=false -ldflags "-s -w" \
  -o ../../release/server-rc17/soundisle-linux-amd64 .
```

证据 `go-build-linux.txt`：退出码 0；重新构建到临时目录得到相同 SHA-256（可复现）；ELF 魔数/类别/字节序/类型/机器字段均已核对。**本任务未在 Linux 上执行该二进制**（交叉编译于 Windows），留待 lead 部署时验证。

### 7.2 Windows core 编译检查（不打包）

在 `native-app/app` 以 `GOOS=windows GOARCH=amd64 CGO_ENABLED=0 GOWORK=off GOPROXY=off GOTOOLCHAIN=local` 执行：

```
go build -tags soundnative -trimpath -buildvcs=false -ldflags "-s -w" -o <temp>\SoundCore-test.exe .
```

退出码 0；临时产物 14,270,976 字节、SHA-256 `327f22a196635480d302f05099703c9443a313ed006c352be018e8ef3d0516f0`、PE 魔数 `MZ`；仅写入 `%TEMP%`，未写入 `native-app/qa/dist`。证据 `go-build-native.txt`。C# 壳与最终打包由其他任务负责。

## 8. 部署说明（由 lead 执行）

- 生产二进制：`/usr/local/lib/soundisle-pc/soundisle`
- 配置：`/etc/soundisle-pc.conf`（本次无需修改，内容不变）
- 服务：`soundisle-pc.service`（沿用既有 `sudo systemctl restart soundisle-pc` 约定）
- **先备份再替换**：备份当前生产二进制（以及按既有流程备份 `/etc/soundisle-pc.conf`），例如沿用 `/root/soundisle-backup-before-*-<时间戳>/` 的目录约定；核对新产物 SHA-256 与上表一致后，再 `sudo install -m 755 <新二进制> /usr/local/lib/soundisle-pc/soundisle`。
- **重启会断开所有活动 WebSocket 连接**（房间、语音、屏幕共享、正在传输的图片都会中断；客户端会自动重连）。建议在低活跃时段操作，重启前确认活跃连接数，重启后确认 `soundisle-pc.service` 与 `soundisle-pc-health.timer` 为 active，并做一次基本联通/建房/聊天检查。
- 旧二进制忽略 `t:"img"`，因此回退只需恢复备份的二进制并重启；无需改配置。Nginx 和静态资源本次未改，无需重启 Nginx。
- 生产二进制路径 `/usr/local/lib/soundisle-pc/soundisle` 与本地产物 `release/server-rc17/soundisle-linux-amd64` 是同一个构建产物；部署前可在服务器上 `sha256sum` 核对 `5c4038f9…c5f3`。

## 9. 限制、风险与未验证项

- **无状态 = 不做整图核算**：服务端只按块校验 `total` 与单块大小，不按 `mid` 累计已收字节、块数，也不去重/重排；同一 `mid` 重复 `seq`、超出 `total` 的额外块、缺少某些 `seq` 都会被照常转发。2 MiB 整图上限依赖发送端遵守，并由接收端装配器做内存与超时限制（C# 端负责）；服务端无法单独阻止恶意发送者用重复块超发。
- **无历史/无持久化**：后加入、重连或离线的成员不会收到之前的图片；发送者离开房间或接收者离线时，进行中的图片丢失；没有任何回放或存储接口。
- **限流与队列**：图片分片共享既有“每连接每 5 秒 180 条消息”限制（单张最大图片 64 块，约可容纳 2 张多最大图片/5 秒），超过会按既有逻辑断开连接；接收端队列满（512 条）会按既有逻辑关闭慢消费者。大图突发会比纯文字/状态消息占用更多瞬时内存与带宽（每块约 44 KB；最坏情况下队列被大块填满时每用户可积压十余 MB，随后断连），未新增额外限流。
- **服务端不解码图片**：`mime` 只是声明值，`w`/`h` 只是声明元数据范围检查；服务端不验证真实格式/像素/长边，实际解码、尺寸与安全校验由 C# 接收端完成。服务端也不做内容审核；图片字节在服务端内存中瞬时经过，按现有 TLS/WSS 链路传输，不是端到端加密。
- **base64 文本长度**：只接受标准 base64 且编码文本 ≤44000 字符；换行/空白膨胀到 44000 以上的输入即使可被 `StdEncoding` 解码也会被拒绝（C# `Convert.ToBase64String` 生成的无空白标准 base64 不受影响）。
- **旧客户端不显示图片**：只有更新的原生 C# 客户端能显示；Web v18 与旧原生客户端会忽略 `img`，但聊天等原有功能正常。
- **未验证**：Linux 二进制实际运行与线上健康检查、真实两台 Windows 客户端图片互发与 C# UI 呈现、真实 JPEG/PNG 编码与 1600 px 压缩路径、真实公网/弱网大图体验；这些需 lead 部署验证与 C# 任务联调。

## 10. 变更文件

- `native-app/app/main.go`：服务端 `Message` 字段、`imageRelay`/`validImageMid` 校验、`handle` 的 `img` 中继。
- `native-app/app/client_native_windows.go`：`op` 字段、`commandScanner`（1 MiB stdin 上限）、`handle` 的 `img` 转发、`receive` 的 `img` 事件转发。
- `native-app/app/img_relay_test.go`（新增）：服务端校验/JSON/房间语义/真实 WebSocket 集成测试。
- `native-app/app/client_native_img_windows_test.go`（新增）：原生桥接 stdin/转发/事件输出测试。
- `release/server-rc17/soundisle-linux-amd64`、`soundisle-linux-amd64.sha256`、`README.txt`（新增）。
- `native-app/qa/evidence/native-image-rc17-20270102/go-*.txt`（新增，原始测试/构建/vet 输出）。
- 本文件。
- 未改：`native-app/native/SoundIsle.cs`、`build_native.py`、`qa/VERSION`、README、web 文件、C# 代码。
