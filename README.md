# 音岛 SoundIsle 网页客户端（wwryuyin.online）

当前线上网页版的源代码镜像与音频接收修复记录。线上地址：<https://wwryuyin.online>。

## 本次修复：部分用户听不到其他用户

线上的“人声增强”会先把远端 WebRTC 音频轨道接到 `AudioContext`，再通过 `MediaStreamAudioDestinationNode` 生成新流交给 `<audio>` 播放。部分浏览器或设备在这种二次转流下会出现连接正常、音量指示有变化，但实际没有声音；旧代码只对 `NotSupportedError` 回退，覆盖不到静音或上下文挂起。

现在的处理：

- **远端语音直接播放原始 WebRTC 轨道**：`<audio>.srcObject = new MediaStream([t])`，不再经过远端 Web Audio 增强节点；共享声音同样直连。
- 移除未真正生效的“人声增强”设置及其旧 `localStorage.voiceEnhance` 逻辑，避免把失效链路作为默认路径。
- 浏览器拦截自动播放时，显示醒目的 **“开启声音”** 按钮并提示原因；下一次鼠标点击或按键会自动恢复全部远端音频。无声时也会明确提示，而不是静默失败。
- 保存的扬声器不可用时自动清空选择并切回系统默认输出。
- 关闭“声音已关”时改用同样的受保护播放入口。
- 新版本静态资源带查询参数 `?v=20261229-audio-fix1`，避免用户继续使用旧缓存脚本。

本次只改了前端静态文件 `app.js`、`index.html`、`style.css`，没有重启 Nginx 或音岛后端。部署前已将原站备份到服务器 `/root/wwryuyin.online.before-audiofix-20261229-014528`，临时部署公钥已移除。

## 验证结果

自动化回归（`node --test tests/audio-playback.test.mjs`）：5/5 通过；`node --check site/app.js` 通过。

另用 Chrome 159 在隔离的本地副本上做了真实浏览器验证，未连接生产房间、未使用真实麦克风：

- 远端音频元素旁路 Web Audio：`route.dest === null`、`nodes.length === 0`，绑定的就是原始远端轨道，未经过增强。
- 直接播放成功：`paused=false`、`readyState=4`、`currentTime` 正常前进到 3 秒以上。
- 模拟浏览器以 `NotAllowedError` 拒绝播放：按钮从隐藏变为显示，提示“浏览器限制了自动播放，请点击‘开启声音’”。
- 模拟用户点击恢复后：音频开始播放、`currentTime` 继续前进，提示按钮自动隐藏。

线上回归：

- `https://wwryuyin.online/` 返回 200，HTML 已引用带新版本参数的 `app.js` 与 `style.css`。
- 线上 `app.js` SHA-256：`be22e7a0ac787c8f02b76483cba6c6340f21988cbc74162c4e7c911002f6bd6d`。
- 线上 `index.html` SHA-256：`9c14d04ad57e56a3ff27ee37d0686008a8b785a23c1db3d0fc397a14397ea4c3`。
- 线上 `style.css` SHA-256：`e28c7d473c8bf3861ccc4927bd13ae9eafef50a03b3a67428f6c90bd29a786dc`。
- `nginx`、`soundisle-pc.service`、`soundisle-pc-health.timer` 均保持 active。

> 建议此前受影响的用户刷新页面（强制刷新一次更稳妥）后重新进入音岛。若仍无声：确认双方在同一小队、成员单独音量不为 0、底部按钮为“声音已开”，并在设置里选择默认扬声器。

## 目录

- `site/`：线上静态网页版。当前基线导入自 2026-12-29 01:32:51（北京时间）的线上版本，再应用本次音频修复。
- `tests/audio-playback.test.mjs`：远端语音直连、开关移除、自动播放恢复、输出设备回退和缓存版本的回归检查。
- `deploy/`：交接过程中准备的 Nginx 模板与工具（不含真实令牌；线上实配在服务器上，不提交）。
- `release/SoundIsle-Web-v5-monitor-linux.tgz`：此前修复的 Linux 服务端构建产物；线上后端后续已由维护者升级，当前以后端实际部署为准。
- `docs/wwryuyin.online.fullchain.pem`：主域名公开证书链，不含私钥。

## Git

仓库默认分支为 `main`，使用仓库内本地身份提交。提交历史：

1. `chore: import current wwryuyin.online frontend (live 2026-12-29 01:32)`：导入线上基线。
2. 音频修复提交：`fix: bypass remote WebAudio processing and recover blocked audio`。

当前工作区未配置任何远端仓库，因此提交保存在本地 Git；配置远端后可直接推送 `main`。仓库已通过 `.gitignore` 排除本地运行痕迹，`.gitattributes` 保留线上文件原始换行字节。仓库不包含私钥、房主凭据或线上 Nginx 的实际邀请令牌。
