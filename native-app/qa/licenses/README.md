# 许可证快照与来源

`native/` 原始目录中没有 `THIRD_PARTY.txt`，旧版 `native/build_native.py` 直接
`shutil.copy2(root/'THIRD_PARTY.txt', ...)` 会因文件不存在而失败。本目录保存一份
**逐字节快照**，构建脚本默认从这里读取并打进便携包：

| 文件 | 内容 | 来源 | SHA-256 |
| --- | --- | --- | --- |
| `THIRD_PARTY.txt` | Go 运行时 + 当前 Go 模块（pion/gorilla/crypto 等）的许可证/声明文本 | `C:\Users\Administrator\Documents\Codex\2026-12-27\new-chat-3\work\handoff-6adc00c\SoundIsle\THIRD_PARTY.txt`（既有原生项目备份，非本机生成） | `06d408012b2a8c7db174e9c43627abb5b24cbbae54e81fc9fdf4a1cc8ec4a8ce` |

其他许可证不在此目录，直接取自现有文件，构建时按 SHA-256 记录到 `BUILD-INFO.json`：

- FFmpeg GPLv3 文本：`native/runtime/LICENSE`（`8ceb4b9e…`），FFmpeg 构建信息：`native/runtime/README.txt`（`693a04eb…`）。
- Opus 许可证：`native/OPUS-LICENSE.txt`（`01e1167d…`，纯文本 BSD 文本）。`native/runtime/OPUS-LICENSE.txt` 实际是保存下来的 opus-codec.org 网页 HTML，不适合作为许可证文件，因此**不**打进包。
- `THIRD_PARTY.txt` 覆盖 `native-app/app/go.mod` 中的直接/间接依赖，并额外包含 `github.com/stretchr/testify`（测试依赖，不编入二进制）。

如需更新（例如依赖升级）：

1. 从新的项目备份/生成流程取得新的 `THIRD_PARTY.txt`，替换本目录文件；
2. 运行 `python native/build_native.py --tests`，新的快照哈希会写入包内 `BUILD-INFO.json` 的 `licenses` 与 `source.files`；
3. 也可以不覆盖本文件，用 `--third-party PATH` 或 `SOUNDISLE_THIRD_PARTY` 临时指定。

构建脚本不会联网下载任何许可证或组件。
