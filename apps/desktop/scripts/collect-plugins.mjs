#!/usr/bin/env node
// collect-plugins.mjs — 把仓库根 `plugins/` 里**带界面产物**的那些插件收进 `build/plugins`
//
// 为什么要这一步：`plobi-plugin://<目录>/<入口>` 这个 scheme 只发插件目录里的
// `ui/` 那一格（见 electron/plugin-protocol.ts），装机态下它从 `resourcesPath/plugins`
// 取；而 electron-builder 的 `extraResources` 只认 `build/` 下的相对路径 ⇒ 得先把
// 仓库根 `plugins/` 的界面部分铺到 `build/plugins`（apps/desktop/package.json 里
// `{ "from": "build/plugins", "to": "plugins" }` 一条）。
//
// 只收「有 `ui/` 目录」的插件，且只收 `ui/` 子树 + 同级 `plugin.yaml`：
// 仓库根 `plugins/` 里绝大多数是 **Python 插件**（代码已由后端那份随包），把整棵树
// 再塞一遍纯属给安装包加几十 MB，换不来一个能显示的页签。
//
// Usage:
//   node scripts/collect-plugins.mjs          # 收进 build/plugins
//   node scripts/collect-plugins.mjs --check  # 只报会收哪些，不落盘

import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { isMain } from './utils.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const APP_ROOT = path.resolve(HERE, '..')
// apps/desktop -> apps -> 仓库根
export const REPO_ROOT = path.resolve(APP_ROOT, '..', '..')

/** 收哪些插件：仓库根 `plugins/` 的直接子目录里，有 `ui/` 的那些（`ui/` 就是 scheme 的那一格）。 */
export function listUiPlugins(repoPluginsDir) {
  let entries

  try {
    entries = fs.readdirSync(repoPluginsDir, { withFileTypes: true })
  } catch {
    return []
  }

  const names = []

  for (const entry of entries) {
    if (!entry.isDirectory()) continue
    if (entry.name.startsWith('.') || entry.name.startsWith('_')) continue

    const uiDir = path.join(repoPluginsDir, entry.name, 'ui')

    try {
      if (!fs.statSync(uiDir).isDirectory()) continue
    } catch {
      continue
    }

    names.push(entry.name)
  }

  return names.sort()
}

/**
 * 铺 `build/plugins`：**先整格删掉再铺**，免得旧构建留下的插件目录混进安装包。
 * 一个都没收到时仍然建出空目录（`extraResources` 的 `from` 缺了会被 electron-builder 抱怨）。
 */
export function collectPlugins({
  repoPluginsDir = path.join(REPO_ROOT, 'plugins'),
  destDir = path.join(APP_ROOT, 'build', 'plugins'),
  check = false
} = {}) {
  const names = listUiPlugins(repoPluginsDir)

  if (check) {
    return { names, destDir, staged: false }
  }

  fs.rmSync(destDir, { recursive: true, force: true })
  fs.mkdirSync(destDir, { recursive: true })

  for (const name of names) {
    const source = path.join(repoPluginsDir, name)
    const target = path.join(destDir, name)

    fs.mkdirSync(target, { recursive: true })
    fs.cpSync(path.join(source, 'ui'), path.join(target, 'ui'), { recursive: true })

    const manifest = path.join(source, 'plugin.yaml')

    if (fs.existsSync(manifest)) {
      fs.cpSync(manifest, path.join(target, 'plugin.yaml'))
    }
  }

  return { names, destDir, staged: true }
}

if (isMain(import.meta.url)) {
  const check = process.argv.includes('--check')
  const result = collectPlugins({ check })

  if (result.names.length === 0) {
    console.warn(
      `[collect-plugins] 没有找到带 ui/ 的插件（${path.join(REPO_ROOT, 'plugins')}）——` +
        '装机态的插件页签会 404 → failed'
    )
  }

  console.log(
    `[collect-plugins] ${check ? 'would stage' : 'staged'} ${result.names.length} 个插件界面：` +
      `${result.names.join(', ') || '(none)'} -> ${path.relative(APP_ROOT, result.destDir)}`
  )
}
