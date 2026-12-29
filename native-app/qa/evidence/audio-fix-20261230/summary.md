# 原生态远端语音修复本地验证摘要

- `audio-sfu-smoke-rc6.json`：rc.6 包 + 本地 SFU，两路 headless `SoundCore --simulate`；模拟麦克风与系统声音各解码到 30 帧（`gotAudio` 分别带 `kind=mic` / `kind=sound`），7 项检查全部通过；未连接生产服务器。
- 自动化单测覆盖：抖动/乱序/丢包 PLC（含真实 libopus 帧长验证）、序列号回绕、开始重锚定、pending 清理、混音完整帧对齐、预缓冲/欠载恢复、waveOut 队列计数、buffer ring 回绕。
- 复现：在 `native-app` 下执行 `go test -tags soundnative -count=1 ./...`；构建使用 `python -X utf8 native/build_native.py --tests`。
- 本地 SFU 冒烟：先用不带 `soundnative` 标签的源码构建本地服务器，再运行 `python -X utf8 qa/audio_sfu_smoke.py --server <本地服务器.exe> --out qa/evidence/audio-fix-20261230/audio-sfu-smoke-rc6.json`。
- 真实双人通话的回声排除、真实音频设备播放听感和 30 分钟长稳仍未验收；详见 `docs/native-audio-video-fixes-20261230.md`。
