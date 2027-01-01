# SoundIsle 零真人测试政策与最终自动化口径（2027-01-02）

本文件是 SoundIsle 自动化质量体系的最终口径，适用于所有网页、原生、互通、长稳、包审计与发布报告。它取代此前“安排真人抽查”的默认计划；**当前正式采用零真人测试**。

## 1. 核心声明（所有报告必须原样保留）

- `humanTest=false`
- `realListening=false`
- `productionTouched=false`
- `productionRoomTouched=false`
- **自动化通过，真实设备听感待验证**（等价表述：自动化通过，真实设备听感未验证）
- 真实 WAN、NAT、TURN、蓝牙、USB、AEC、AGC、系统声音采集和物理输出设备未验证
- **自动化通过不能描述为“真人听感通过”**

## 2. 零真人范围

不安排真人进行：网页五人房间听感、原生真实房间听感、生产固定 club 房间测试、真人耳机/扬声器/蓝牙/USB 测试、真人 AEC/AGC/降噪听感、真人 WinForms 点击验收。

全部验证使用：本地 SFU、隔离无头 Chrome、合成音频、fake microphone、fake device、fake engine、测试用 fake display、测试专用 fake 采集 helper、本地 UDP relay、受控延迟/丢包/乱序/抖动、Go/C#/Node 自动化、资源释放与长稳脚本。

## 3. 自动化结果信封（统一 schema v1，最终补丁）

所有结果（Node、Chrome、E2E、UDP relay、网页长稳、原生 Go/C#、原生 SFU 冒烟、原生 fake-engine 长稳、网页↔原生互通与包审计）使用统一 JSON 信封（`scripts/automation/lib/result.mjs`，见 `AUTOMATION-RESULT-FORMAT-20270101.md` §11）：

- 必填：`scope`、`git`、`package`、`criteria`、`assertions`、`rounds`、`summary`、`cleanup`、`artifacts`、`unverified`、`gate`、`triage`、`productionTouched`、`realListening`、`productionRoomTouched`、`humanTest`、`humanListening`。
- 零真人字段强制 `false`；`humanListening.status="unverified"`。校验器拒绝对这些字段的篡改。
- `gate.eligible` / `gate.automatedPass` / `gate.automatedStatus` 只表达自动化资格：通过为 `automated-pass`；`gate.humanListening` 恒为 `"unverified"`。
- `skip` 永不计入 pass：required skip → `blocked`；optional skip → 记录 `unverified[]`，仍不算通过。
- 结果必须绑定 `git.head`/`dirty=[]`、候选包版本与 SHA-256、测试环境/软件版本；不得手填或伪造计数。
- 失败分流使用最终 bucket 列表：`INFRA, FIXTURE, FLAKY, GRAPH, SHARE, LIFECYCLE, PLAYBACK, GAIN, RTP, DIAG, NATIVE-DEVICE, NATIVE-AUDIO, NATIVE-VIDEO, INTEROP, FEATURE-GAP, EXPECTATION`。仅 `INFRA`/`FIXTURE` 允许限定次数重跑；断言失败不得重跑到绿；首失败证据保留；产品缺陷与测试契约缺陷分开提交。

## 4. 发布门禁（自动化；不含真人）

- Node 全部回归
- 无头 Chrome 全部音频组 + 安全断言
- 五客户端本地 SFU E2E（01–11）
- UDP 损伤（PoC + 08/09/10）
- 网页 30 分钟长稳
- 原生 Go 与 C# 回归
- 原生 fake-engine 30 分钟长稳
- 网页与原生 **5 客户端混合互通**（2 网页 + 3 原生；3 网页 + 2 原生）
- 诊断 schema 3 导出与解析
- 资源释放与端口清理
- 包 SHA-256 校验与包审计
- 隐私扫描
- 隔离干净目录中的 clean-gate

**真人测试不属于发布门禁。** 自动化全绿后，`gate.automatedStatus="automated-pass"`，而 `human-listening` 保持 `unverified`。发布报告统一写：**自动化通过，真实设备听感待验证。**

## 5. 原生屏幕/系统声音的自动测试边界

- `--simulate` 的屏幕视频发送使用 lavfi 合成源（非真实屏幕/游戏），接收端用 ffmpeg 解码并通过 `decoded` 计数验证帧；这属于合成/替身证据。
- 系统共享声音的真实采集（`LoopbackCapture` 进程回环）**不使用真人/真实系统声音验收**，也**不采集真实应用音频**用于门禁。混合互通中的屏幕声音发送使用测试专用 fake `LoopbackCapture.exe` 替身（假采集 helper），它只输出 750 Hz 合成 20 ms PCM 帧，经原生真实 Opus 编码/轨道/SFU 转发；原始候选包 `SoundCore.exe` 与 ZIP SHA-256 不变。**真实系统声音采集仍未验证。**
- 原生真实 USB/蓝牙热插拔、真实输出设备切换、真实 AEC/AGC 听感、真实 WinForms 点击、真实物理播放 underrun、真实生产房间均列为未验证。

## 6. 报告模板（最少字段）

```json
{
  "humanTest": false,
  "realListening": false,
  "productionTouched": false,
  "productionRoomTouched": false,
  "humanListening": { "status": "unverified", "humanTest": false, "realListening": false, "productionRoomTouched": false },
  "gate": { "required": true, "eligible": true, "blockers": [], "automatedPass": true, "automatedStatus": "automated-pass", "humanListening": "unverified" }
}
```

报告正文必须同时列出：自动化结果（pass/fail/skip、轮次、导出数、包 SHA-256、commit/dirty）、失败分流与首失败证据、未验证范围（真实设备听感、WAN/NAT/TURN、蓝牙/USB、AEC/AGC、系统声音采集、物理输出设备等）、部署状态（线上 v17 不变、未部署/未打 tag/未运行 installer/update-web.sh）。

## 7. 部署与 Git 限制

- 线上保持 v17，直到用户明确批准部署 v18。
- 不自动执行 `update-web.sh`、`install-beta.sh` 或原生 installer；不自动打 tag；不移动已有 tag；不合并 main；不执行 `git add -A`。
- 部署前先备份线上静态目录并核对包 SHA-256；Web v18 只做静态更新与 Nginx reload；不重启 SFU；原生 rc.15 保持候选包。
- 不提交 token、私钥、Workbench 会话、房间码、真实用户音频或隐私路径；自动化客户端不得进入生产固定 club 房间。

---

## 11. 实际部署记录（2027-01-02 02:24 CST，用户明确批准后执行）

线上 `https://wwryuyin.online` 已从 `web-v17-diagnostics1` 更新为 **`web-v18-schema3`**（缓存 `20270101-schema3`）：包 `release/SoundIsle-Web-v18-schema3.tgz`，SHA-256 `c81c9f0a29318b89d48b9fe36c6a5bb9f6539002ba2ba35514cc162af3cb7d52`；部署前备份 `/root/wwryuyin.online.before-web-v18-schema3-20270102-022416`；`sha256sum -c` 11/11 OK、`nginx -t` 通过、仅 reload Nginx，**后端/SFU 未重启**（`soundisle-pc` ActiveEnterTimestamp 仍为 2026-12-30 03:47:44 CST）。公网抓取 8 个静态文件 HTTP 200 且哈希与包一致；首页含 v18 标识、不含 v17 标识。原生 rc.15 仍未部署。完整记录与回滚步骤见 `docs/web-v18-deployment-20270102.md`。

**部署后口径不变：自动化通过，真实设备听感待验证；humanTest=false、realListening=false、productionTouched=false、productionRoomTouched=false。**
