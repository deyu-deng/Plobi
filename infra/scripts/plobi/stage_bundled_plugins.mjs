#!/usr/bin/env node
/**
 * Stage the bundled plugin set declared in `infra/bundled-plugins.json`.
 *
 * Resolves the source `plugins/` directory from:
 *   1. `--source <dir>`
 *   2. `process.env.PLOBI_PLUGINS_DIR`
 *   3. Sibling `../Plobi-Plugins/plugins`
 *   4. (with `--fetch`) shallow clone of the repo declared in `infra/bundled-plugins.json`
 *
 * Copies only the listed plugin directories into `--out` (default: `build/bundled-plugins`),
 * excluding `.git`, `__pycache__`, `node_modules`, `.DS_Store`, `.genoffice`, and `.officesdk`,
 * while preserving file permissions (e.g. executable bits on bundled helpers).
 */

import { execFileSync } from 'node:child_process'
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const repoRoot = path.resolve(__dirname, '..', '..', '..')
const manifestPath = path.join(repoRoot, 'infra', 'bundled-plugins.json')

// 0.5.0 起插件宿主是 Rust（crates/plugin），只认 manifest 的 `mcp` 字段，
// 不再 import Python 包，也不会执行 0.4.x 的 `register(ctx)` 协议 —— 插件根目录的
// `__init__.py` 因此是死代码，不打进安装包。当前 bundled 清单里没有任何插件声明
// `command: python3`；将来若引入 Python 后端插件（args 指向包内模块），需要把它加回来。
const EXCLUDED_NAMES = new Set([
  '.git',
  '__init__.py',
  '__pycache__',
  'node_modules',
  '.DS_Store',
  '.genoffice',
  '.officesdk'
])

function parseArgs(argv) {
  const opts = {
    source: null,
    out: path.join(repoRoot, 'build', 'bundled-plugins'),
    fetch: false
  }
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (arg === '--source') {
      opts.source = path.resolve(argv[++i] ?? '')
    } else if (arg === '--out') {
      opts.out = path.resolve(argv[++i] ?? '')
    } else if (arg === '--fetch') {
      opts.fetch = true
    } else if (arg === '-h' || arg === '--help') {
      console.log('Usage: stage_bundled_plugins.mjs [--source <dir>] [--out <dir>] [--fetch]')
      process.exit(0)
    } else {
      throw new Error(`Unknown argument: ${arg}`)
    }
  }
  return opts
}

function isValidPluginsSource(dir) {
  if (!dir || !existsSync(dir)) return false
  try {
    if (!statSync(dir).isDirectory()) return false
  } catch {
    return false
  }
  return (
    existsSync(path.join(dir, 'Office', 'plugin.json')) ||
    existsSync(path.join(dir, 'office', 'plugin.json')) ||
    existsSync(path.join(dir, 'office', 'manifest.json'))
  )
}

function shouldCopy(src) {
  const base = path.basename(src)
  if (EXCLUDED_NAMES.has(base)) return false
  if (base.endsWith('.pyc')) return false
  return true
}

function main() {
  const opts = parseArgs(process.argv.slice(2))
  const config = JSON.parse(readFileSync(manifestPath, 'utf8'))
  const plugins = Array.isArray(config.plugins) ? config.plugins : []
  if (plugins.length === 0) {
    throw new Error(`No plugins declared in ${manifestPath}`)
  }

  let tempCloneDir = null
  try {
    const candidates = [
      opts.source,
      process.env.PLOBI_PLUGINS_DIR ? path.resolve(process.env.PLOBI_PLUGINS_DIR) : null,
      path.resolve(repoRoot, '..', 'Plobi-Plugins', 'plugins')
    ].filter(Boolean)

    let sourceDir = candidates.find(isValidPluginsSource) ?? null
    if (!sourceDir && opts.fetch) {
      tempCloneDir = mkdtempSync(path.join(os.tmpdir(), 'plobi-plugins-stage-'))
      const repoUrl = `https://github.com/${config.repository}.git`
      const args = ['clone', '--depth', '1']
      if (config.ref) {
        args.push('--branch', String(config.ref))
      }
      args.push(repoUrl, tempCloneDir)
      console.log(`Cloning ${repoUrl} (ref=${config.ref || 'default'})...`)
      execFileSync('git', args, { stdio: 'inherit' })
      const clonedPlugins = path.join(tempCloneDir, 'plugins')
      if (!isValidPluginsSource(clonedPlugins)) {
        throw new Error(`Cloned repo missing valid plugins directory: ${clonedPlugins}`)
      }
      sourceDir = clonedPlugins
    }

    if (!sourceDir) {
      throw new Error(
        `Could not locate Plobi-Plugins source directory. Checked: ${candidates.join(', ')}. ` +
          'Pass --source <dir>, set PLOBI_PLUGINS_DIR, or pass --fetch.'
      )
    }

    const missing = []
    for (const name of plugins) {
      const srcPlugin = path.join(sourceDir, name)
      const hasManifest =
        existsSync(path.join(srcPlugin, 'plugin.json')) ||
        existsSync(path.join(srcPlugin, 'manifest.json'))
      if (!hasManifest) {
        missing.push(name)
      }
    }
    if (missing.length > 0) {
      throw new Error(
        `Missing ${missing.length} bundled plugin(s) in ${sourceDir}: ${missing.join(', ')}`
      )
    }

    rmSync(opts.out, { recursive: true, force: true })
    mkdirSync(opts.out, { recursive: true })

    for (const name of plugins) {
      const srcPlugin = path.join(sourceDir, name)
      const dstPlugin = path.join(opts.out, name)
      cpSync(srcPlugin, dstPlugin, {
        recursive: true,
        preserveTimestamps: true,
        verbatimSymlinks: true,
        filter: shouldCopy
      })
    }

    console.log(`Staged ${plugins.length} bundled plugins from ${sourceDir} -> ${opts.out}`)
  } finally {
    if (tempCloneDir) {
      rmSync(tempCloneDir, { recursive: true, force: true })
    }
  }
}

try {
  main()
} catch (err) {
  console.error(`ERROR: ${err.message}`)
  process.exit(1)
}
