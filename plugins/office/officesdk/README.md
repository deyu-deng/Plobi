# OfficeSDK 可选本地引擎（`plugins/office`）

`plugins/office` 默认自带零依赖的 OOXML/CSV 读写 MCP 与编辑界面，开箱即用。如果需要完整桌面级 Word / Excel / PowerPoint 所见即所得排版，可以在本机按需安装 **OfficeSDK Community Edition**（不会提交进 Plobi 开源仓库，也不打进安装包）。

## 安装与检测

```bash
# 检测当前是否已安装
node plugins/office/officesdk/setup.mjs --check

# 在本机下载编辑器与当前平台对应的 offline-kit-runtime
node plugins/office/officesdk/setup.mjs
```

安装产物位于 `plugins/office/.officesdk/`（已在 `.gitignore` 中忽略）。

## 协议与目录

- `runtime-client.mjs`：零依赖 Node 客户端，实现了 OfficeSDK Protocol 5（4 字节大端长度前缀 UTF-8 JSON 帧，`stdio` + 字体/媒体管道）。
- `setup.mjs`：自动识别平台（macOS ARM64/x64、Windows x64/ARM64）并拉取匹配版本的 `@officesdk/officesdk-core-editor` 与 `offline-kit-runtime`。
- `server.mjs`：通过 `office_engine_status` MCP 工具自动检测并返回可用后端（`builtin`、`libreoffice`、`officesdk`）。

## 授权提示

OfficeSDK Community Edition 仅限个人以自己名义、非盈利自用或内部开发测试，不得直接打包进公开分发的产品。因此本插件采用**用户在本地按需拉取**的方式，不随仓库重新分发二进制文件。若未来 Plobi 进行公开分发或商业化并希望内置该引擎，请向 OfficeSDK 确认并获取 Commercial License。
