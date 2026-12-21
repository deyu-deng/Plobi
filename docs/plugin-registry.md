# 静态插件市场（Zero-Server Registry）规范

通过「静态 `index.json` + 对象存储 / GitHub Releases + 自定义域名」，无需运行后端服务器即可让 Plobi 客户端按需下载并校验官方与第三方插件。

## 目录布局

```text
<your-registry-base-url>/
├── index.json
└── packages/
    ├── source-zju-0.4.1.tar.gz
    ├── guest-codex-0.4.1.tar.gz
    └── cua-driver-darwin-0.4.1.tar.gz
```

## `index.json` 格式

```json
{
  "schema_version": 1,
  "generated_at": "2026-12-20T00:00:00Z",
  "base_url": "<your-registry-base-url>",
  "plugins": [
    {
      "name": "source-zju",
      "display_name": "ZJU 学业数据源",
      "version": "0.4.1",
      "description": "浙大课程、教务与校园数据源适配",
      "kind": "source",
      "category": "sources",
      "platforms": ["any"],
      "min_host_version": "0.4.0",
      "archive": "packages/source-zju-0.4.1.tar.gz",
      "url": "<your-registry-base-url>/packages/source-zju-0.4.1.tar.gz",
      "sha256": "<64-char lowercase hex>",
      "size_bytes": 12345
    }
  ]
}
```

## 本地生成与发布

```bash
python3 infra/scripts/build_plugin_registry.py \
  --plugins-dir plugins \
  --out-dir dist/plugin-registry \
  --base-url <your-registry-base-url>
```

生成的 `dist/plugin-registry/` 可直接上传至：

1. **Cloudflare R2 + Custom Domain**（推荐）：免出口流量费，直接绑定你自己的插件子域名。
2. **GitHub Pages + GitHub Releases**：`index.json` 放 Pages 绑自定义域名，`packages/*.tar.gz` 上传到对应 Release，将 `--base-url` 指向 Release 下载前缀即可。

## 客户端安装 API

`POST /api/dashboard/agent-plugins/install` 支持：

- 本地目录安装：`{ "path": "/abs/path/to/plugin" }`
- 远程压缩包安装：`{ "url": "<archive-https-url>", "sha256": "<可选但推荐>", "name": "<可选>" }`

下载流程：限制单包 50 MiB 与 60s 超时 → 若传入 `sha256` 则严格校验 → 解压前扫描归档路径拦截绝对路径与 `..` 穿越（Zip Slip）→ 解压并校验 `plugin.json` / `manifest.json` → 安装至 `<plobi_home>/plugins/<name>` → 自动触发 `sync_plugin_backends()`。
