# 音岛 SoundIsle 网页客户端（wwryuyin.online）

当前线上网页版的源代码镜像与音频共存修复记录。线上地址：<https://wwryuyin.online>。

## 修复一：部分用户听不到其他用户

线上的“人声增强”会先把远端 WebRTC 音频轨道接到 `AudioContext`，再通过 `MediaStreamAudioDestinationNode` 生成新流交给 `<audio>` 播放。部分浏览器或设备在这种二次转流下会出现连接正常、音量指示有变化，但实际没有声音；旧代码只对 `NotSupportedError` 回退，覆盖不到静音或上下文挂起。

现在的处理：

- **远端语音直接播放原始 WebRTC 轨道**：`<audio>.srcObject = new MediaStream([t])`，不再经过远端 Web Audio 增强节点；共享声音同样直连。
- 移除未真正生效的“人声增强”设置及其旧 `localStorage.voiceEnhance` 逻辑，避免把失效链路作为默认路径。
- 浏览器拦截自动播放时，显示醒目的 **“开启声音”** 按钮并提示原因；下一次鼠标点击或按键会自动恢复全部远端音频。无声时也会明确提示，而不是静默失败。
- 保存的扬声器不可用时自动清空选择并切回系统默认输出。
- 关闭“声音已关”时改用同样的受保护播放入口。
- 样式使用 `?v=20261229-audio-fix1`，脚本已继续升级到 `?v=20261229-audio-fix2`，避免用户继续使用旧缓存。

本次只改了前端静态文件，没有重启 Nginx 或音岛后端。部署前已将原站备份到服务器 `/root/wwryuyin.online.before-audiofix-20261229-014528`，临时部署公钥已移除。

## 修复二：开麦时保留远端语音和屏幕共享声音

远端语音（`mic`）和共享画面声音（`sound`）各自使用独立的 `<audio>` 元素。查看共享时打开或切换本机麦克风，会改变系统音频采集路由，部分浏览器/设备可能同时暂停正在播放的远端共享音频；原代码没有对这种外部暂停做恢复。

现在的处理：

- 每个远端音频元素保留独立对象、独立音量、独立静音状态，开麦不会重建、替换或清空共享声音元素。
- 为远端音频增加 `onpause` 自愈：只要元素仍在页面中、仍有音频流且未被用户静音，被浏览器意外暂停后会自动重新播放。
- 启动或切换本机麦克风后立即执行一次 `resumeRemotePlayback()`，并在 350ms 后再次确认，恢复被音频路由切换打断的远端语音与共享声音。
- 共享声音静音按钮、共享音量滑条、“声音已关”以及成员独立音量逻辑保持不变。
- 服务端 v6 的 `state` 处理只更新说话者自己的麦克风/共享标记，不会因为观看者说话而清除观看者的 `watch` 或共享声源；本次无需修改后端。

部署前备份位于服务器 `/root/wwryuyin.online.before-shareaudio-20261229-020552`。更新的是 `app.js` 与 `index.html`，同样没有重启 Nginx 或音岛后端。

## 验证结果

自动化回归（`node --test tests/audio-playback.test.mjs`）：6/6 通过；`node --check site/app.js` 通过。

另用 Chrome 159 在隔离的本地副本上做了真实浏览器验证，未连接生产房间、未使用真实麦克风：

- 远端音频元素旁路 Web Audio：`route.dest === null`、`nodes.length === 0`，绑定的就是原始远端轨道，未经过增强。
- 直接播放成功：`paused=false`、`readyState=4`、`currentTime` 正常前进到 3 秒以上。
- 模拟浏览器以 `NotAllowedError` 拒绝播放：按钮从隐藏变为显示，提示“浏览器限制了自动播放，请点击‘开启声音’”。
- 模拟用户点击恢复后：音频开始播放、`currentTime` 继续前进，提示按钮自动隐藏。
- 双流共存验证：同一远端成员同时有语音和共享声音，两个音频元素均正常播放（共享声音音量独立为 0.5）。
- 模拟浏览器暂停播放后，约 250ms 的恢复逻辑使两个流继续前进。
- 再模拟暂停并调用真实的 `getTrack()` + `replace('mic', 本机麦克风轨道)`：在暂停事件定时器触发之前（110ms 检查），远端语音与共享声音均已恢复播放；最终仍是最初的两个音频元素，声源仍是原始远端轨道，本机麦克风同时为 `live`。

线上回归：

- `https://wwryuyin.online/` 返回 200，HTML 已引用带新版本参数的 `app.js` 与 `style.css`。
- 线上 `app.js` SHA-256：`6596bd57b8421db743aadf5c528a76ab560aec6099d148b5bad0f4559b1f50c4`。
- 线上 `index.html` SHA-256：`9e61575cfe375a62e1ed9bf2d12cb9c13ebcd5b664e377ffbace082e72f217c4`。
- 线上 `style.css` SHA-256：`e28c7d473c8bf3861ccc4927bd13ae9eafef50a03b3a67428f6c90bd29a786dc`。
- `nginx`、`soundisle-pc.service`、`soundisle-pc-health.timer` 均保持 active。

> 受影响的用户需再次刷新页面（强制刷新一次更稳妥）后重新进入音岛，确认加载的是 `app.js?v=20261229-audio-fix2`。若开麦后共享音频仍被系统静音：确认双方在同一小队、成员单独音量不为 0、底部按钮为“声音已开”，在设置里选择默认扬声器；蓝牙耳机可临时改用有线/USB 或关闭“免提通话”音频模式排查系统路由。

## 目录

- `site/`：线上静态网页版。当前基线导入自 2026-12-29 01:32:51（北京时间）的线上版本，再应用两次音频修复。
- `tests/audio-playback.test.mjs`：远端语音直连、开关移除、自动播放恢复、输出设备回退、开麦时共享音频保活和缓存版本的回归检查。
- `deploy/`：交接过程中准备的 Nginx 模板与工具（不含真实令牌；线上实配在服务器上，不提交）。
- `release/SoundIsle-Web-v5-monitor-linux.tgz`：此前修复的 Linux 服务端构建产物；线上后端后续已由维护者升级，当前以后端实际部署为准。
- `docs/wwryuyin.online.fullchain.pem`：主域名公开证书链，不含私钥。

## Git

仓库默认分支为 `main`，使用仓库内本地身份提交。提交历史：

1. `chore: import current wwryuyin.online frontend (live 2026-12-29 01:32)`：导入线上基线。
2. 音频修复提交：`fix: bypass remote WebAudio processing and recover blocked audio`。
3. 共享音频共存提交：`fix: keep remote audio playing while local microphone starts`。

当前工作区未配置任何远端仓库，因此提交保存在本地 Git；配置远端后可直接推送 `main`。仓库已通过 `.gitignore` 排除本地运行痕迹，`.gitattributes` 保留线上文件原始换行字节。仓库不包含私钥、房主凭据或线上 Nginx 的实际邀请令牌。
