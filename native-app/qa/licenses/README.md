# 许可证快照与来源

`native/` 原始目录中没有 `THIRD_PARTY.txt`，旧版 `native/build_native.py` 直接
`shutil.copy2(root/'THIRD_PARTY.txt', ...)` 会因文件不存在而失败。本目录保存一份
**手工汇总快照**，构建脚本默认从这里读取并原样打进便携包：

| 文件 | 大小 | SHA-256 | 说明 |
| --- | ---: | --- | --- |
| `THIRD_PARTY.txt` | 43,980 B | `1535acc6d388f4afae371742c5793c8ca2f352ea5ca840db6e6aabecd8f6d5d1` | 当前发行快照：既有 Go 运行时/模块快照（前 34,325 B，`06d408012b2a8c7db174e9c43627abb5b24cbbae54e81fc9fdf4a1cc8ec4a8ce`，原样未改）+ 2026-12-30 追加的 `github.com/androiddrew/go-speexdsp v0.2.0` 许可/声明附录（4 个文件全文） |

## 1. 既有部分（Go 运行时 + Go 模块）

前 34,325 B 逐字节来自既有原生项目备份
`C:\Users\Administrator\Documents\Codex\2026-12-27\new-chat-3\work\handoff-6adc00c\SoundIsle\THIRD_PARTY.txt`
（非本机生成），覆盖 Go 运行时与 `go.mod` 中原有 direct/indirect 依赖（pion/gorilla/crypto 等，并额外包含测试依赖 testify）。

## 2. 2026-12-30 追加：`github.com/androiddrew/go-speexdsp v0.2.0`（原生 AEC/NS）

- 引入原因：原生麦克风 AEC/降噪（`app/audio_echo.go`，task-9）使用纯 Go 的 SpeexDSP 1.2.1 移植；`SoundCore.exe` 编入该模块（vendor 模式，`CGO_ENABLED=0`）。
- 来源：`https://github.com/androiddrew/go-speexdsp`，版本 `v0.2.0`；许可证 BSD-3-Clause，移植自 SpeexDSP 1.2.1（`https://github.com/xiph/speexdsp`，tag `SpeexDSP-1.2.1`，commit `1b28a0f61bc31162979e1f26f3981fc3637095c8`，BSD-3-Clause）。
- 详细源码审计、ERLE/性能实测与风险见 `native-app/licenses/README.md`（由 native-aec 维护）。
- 追加内容取自 `native-app/licenses/go-speexdsp/`（逐字节来自模块 v0.2.0 归档）：

| 模块内文件 | 大小 | SHA-256 | 内容 |
| --- | ---: | --- | --- |
| `LICENSE` | 1,817 B | `a428c92903c111e51f52b39fef37d6c8348a90bd4a88f35609820c5e328b7d9f` | BSD-3-Clause 全文，含 Drew Bednar 与 SpeexDSP 上游版权行（Xiph.org / Jean-Marc Valin 等） |
| `NOTICE` | 1,155 B | `23347349e94393b0b78ebb74d51452cf5d94e7b38f140f56838c10e5d37e4ae7` | 版权、移植范围与上游归属说明 |
| `THIRD_PARTY.md` | 2,166 B | `7509575308257b4a3a3cbcfdc57766c408000f054ea635d48b1523d88175b67d` | 逐文件上游归属与测试夹具条款（testdata 未进 vendor/发行包，保留供完整性参考） |
| `speexdsp-COPYING.txt` | 1,773 B | `2654a4264b2bfe298dedc508748d140111840c315cc8eb646a3a68c13fa75b01` | 上游 SpeexDSP 1.2.1 COPYING |

- 追加位置：`THIRD_PARTY.txt` 第 561 行起，带清晰的 `ADDENDUM (2026-12-30): github.com/androiddrew/go-speexdsp v0.2.0` 标题、每个文件的分隔与 SHA-256，结尾有 `END OF ADDENDUM`；原 34,325 B 前缀未被修改（有脚本断言）。
- vendor 复核：`app/vendor/github.com/androiddrew/go-speexdsp/LICENSE` 与 `NOTICE` 与上表哈希一致；vendor 中只有 `echo`、`internal`、`preprocess` 三个包及 LICENSE/NOTICE，**不含 testdata**；`app/vendor/modules.txt` 列出该模块 4 个包，`GOPROXY=off go test -mod=vendor -tags soundnative -count=1 ./...` 通过。
- 笔误已修正（2026-12-30）：`native-app/licenses/README.md` §1 曾把 `THIRD_PARTY.md` 与 `speexdsp-COPYING.txt` 两行的 SHA-256 列写反；native-aec 已改为 THIRD_PARTY.md = 2,166 B `75095753…`、speexdsp-COPYING.txt = 1,773 B `2654a426…`，并复核 4 个许可文件与 10 个 vendor 文件哈希全部一致。该 README 属文档、不进入发行包，rc.7 包内容与哈希不受影响。

## 3. 其他许可证（不进本快照，直接取自源文件）

- FFmpeg GPLv3 文本：`native/runtime/LICENSE`（`8ceb4b9ee5adedde47b31e975c1d90c73ad27b6b165a1dcd80c7c545eb65b903`），FFmpeg 构建信息：`native/runtime/README.txt`（`693a04eb542211fceb84169b073578311c0fed751d716ff90806e0818c71e780`）→ 包内 `LICENSE` / `README.txt`。
- Opus 许可证：`native/OPUS-LICENSE.txt`（`01e1167d…`，纯文本 BSD 文本）→ 包内 `OPUS-LICENSE.txt`。`native/runtime/OPUS-LICENSE.txt` 实际是保存下来的 opus-codec.org 网页 HTML，不适合作为许可证文件，因此**不**打进包。
- 包内 `BUILD-INFO.json.licenses` 记录 `LICENSE`、`README.txt`、`OPUS-LICENSE.txt`、`THIRD_PARTY.txt` 的实际 SHA-256。

## 4. 构建校验

- 当 `app/go.mod` 或 `app/vendor/` 引用 `github.com/androiddrew/go-speexdsp` 时，`native/build_native.py` 会校验 `THIRD_PARTY.txt` 含 `github.com/androiddrew/go-speexdsp`、`Copyright 2026 Drew Bednar`、`Xiph.org Foundation`、`NOTICE` 等标记；缺失则构建失败，防止发行包漏掉 BSD-3 文本/声明。
- 有 `app/vendor/` 时，Go 构建/测试使用 `-mod=vendor`、`GOPROXY=off`、`GOTOOLCHAIN=local`，不依赖模块缓存或网络；`BUILD-INFO.json.source.vendor` 记录 vendor 树（文件数、字节数、`tree_sha256`），并计入 `source.tree_sha256`。
- `qa/verify_package.py` 额外检查包内 `THIRD_PARTY.txt` 含上述 go-speexdsp 标记，且 `BUILD-INFO.source.vendor` 存在（非空）。

## 5. 更新方法

1. 依赖/许可证变化时，替换或追加本目录 `THIRD_PARTY.txt`（保留来源与哈希说明）；
2. 运行 `python -X utf8 native/build_native.py --tests`，新快照哈希写入包内 `BUILD-INFO.json` 的 `licenses`、`source.files` 与构建报告；
3. 也可用 `--third-party PATH` 或 `SOUNDISLE_THIRD_PARTY` 临时指定（不推荐，会使包与快照不一致）。

构建脚本不会联网下载任何许可证或组件。
