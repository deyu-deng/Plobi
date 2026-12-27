import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { describe, expect, it } from 'vitest'

import { en } from './en'
import { ja } from './ja'
import { zh } from './zh'
import { zhHant } from './zh-hant'

/**
 * 插件显示名的 i18n 门。
 *
 * 约定（改动前先读这段）：
 *
 * 1. 各插件目录下的 `plugin.yaml` 顶层 `display_name` **只写键**，形如
 *    `pluginNames.plobi-agenda`；键＝插件在 `plugins/` 下的相对路径（`/` 换 `-`）。
 * 2. 名字按语言分四份放在 zh / en / ja / zh-hant 的 `pluginNames` 段里——
 *    牌子名（Anthropic、DeepSeek、Slack…）不翻，中文叫法（「钉钉」「工作区文件」）才翻。
 * 3. 名字里不再带 `Plobi` / `plobi` 前缀：官方自研也不必带，前缀是内部命名习惯，
 *    不是给用户看的东西。
 *
 * 这几条都是「加一个新插件时容易忘」的地方，所以用门的形状钉住，而不是靠代码评审。
 */

const LOCALES: readonly { id: string; names: Record<string, string> }[] = [
  { id: 'zh', names: zh.pluginNames },
  { id: 'en', names: en.pluginNames },
  { id: 'ja', names: ja.pluginNames },
  { id: 'zh-hant', names: zhHant.pluginNames }
]

const KEY_PREFIX = 'pluginNames.'

function hasPluginManifests(dir: string): boolean {
  if (!dir || !existsSync(dir)) {
    return false
  }

  return readdirSync(dir).some(entry => {
    if (entry === 'node_modules' || entry.startsWith('.') || entry === '__pycache__') {
      return false
    }

    const full = join(dir, entry)

    return (
      statSync(full).isDirectory() &&
      (existsSync(join(full, 'plugin.yaml')) || existsSync(join(full, 'plugin.json')))
    )
  })
}

/** 仓库根下的 `plugins/`：优先环境变量、本地、staging，再回退到兄弟仓 `../Plobi-Plugins/plugins`。 */
function pluginsRoot(): string | undefined {
  const here = dirname(fileURLToPath(import.meta.url))
  const repoCandidates = [
    resolve(here, '../../../../../..'),
    resolve(here, '../../../../..'),
    resolve(process.cwd(), '../..'),
    resolve(process.cwd(), '..')
  ]

  const candidates = [
    process.env.PLOBI_PLUGINS_DIR ? resolve(process.env.PLOBI_PLUGINS_DIR) : '',
    ...repoCandidates.flatMap(repo => [
      resolve(repo, 'plugins'),
      resolve(repo, 'build/bundled-plugins'),
      resolve(repo, '../Plobi-Plugins/plugins')
    ])
  ].filter(Boolean)

  return candidates.find(hasPluginManifests)
}

/** 全部 `plugin.yaml` 的相对路径（`plugins/` 下，正斜杠）。 */
function pluginManifests(root: string): string[] {
  const found: string[] = []

  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir)) {
      if (entry === 'node_modules' || entry.startsWith('.')) {
        continue
      }

      const full = join(dir, entry)

      if (statSync(full).isDirectory()) {
        walk(full)
      } else if (entry === 'plugin.yaml') {
        found.push(full)
      }
    }
  }

  walk(root)

  return found
}

/** 清单里的键（`pluginNames.xxx` → `xxx`）；没按约定写的返回 `undefined`。 */
function keyOfManifest(text: string): string | undefined {
  const match = /^display_name:\s*(\S+)\s*$/m.exec(text)
  const value = match?.[1]?.replace(/^['"]|['"]$/g, '')

  return value?.startsWith(KEY_PREFIX) ? value.slice(KEY_PREFIX.length) : undefined
}

/**
 * 清单里声明的**插件集名**键（`collection:\n  name: pluginNames.collections.xxx` → `collections.xxx`）。
 *
 * 插件集是管理人员维度：集名同样进 `pluginNames` 字典，但不占插件路径，所以下面的野键闸
 * 必须把它们并进「清单声明过的键」，否则每加一个集就要被闸门判成野键。
 */
function collectionKeysOf(text: string): string[] {
  const keys: string[] = []

  for (const line of text.split(/\r?\n/)) {
    const match = /^\s+name:\s*(\S+)\s*$/.exec(line)
    const value = match?.[1]?.replace(/^['"]|['"]$/g, '')

    if (value?.startsWith(KEY_PREFIX)) {
      keys.push(value.slice(KEY_PREFIX.length))
    }
  }

  return keys
}

/** 同一个分组的判据：键的第一段（`model-providers-deepseek` → `model`）。 */
function groupOf(key: string): string {
  return key.split('-')[0]
}

/**
 * 清单相对 `plugins/` 的键（`browser/browserbase/plugin.yaml` → `browser-browserbase`）。
 *
 * `join()` 在 Windows 上产出反斜杠，只认 `/` 会把整条路径当成键，闸门在 macOS 上绿、Windows 上全红，
 * 所以这里两种分隔符都吃掉。
 */
function relativeKey(root: string, file: string): string {
  return file
    .slice(root.length + 1)
    .replace(/[\\/]plugin\.yaml$/, '')
    .replace(/[\\/]/g, '-')
}

describe('插件显示名：四语字典', () => {
  it('四份字典键集完全一致，且都不是空表', () => {
    const reference = [...Object.keys(zh.pluginNames)].sort()

    expect(reference.length).toBeGreaterThan(0)

    for (const locale of LOCALES) {
      expect({ locale: locale.id, keys: [...Object.keys(locale.names)].sort() }).toEqual({
        locale: locale.id,
        keys: reference
      })
    }
  })

  it('每条都有值，且值不等于键本身（漏翻不该表现为「名字＝键」）', () => {
    for (const locale of LOCALES) {
      for (const [key, value] of Object.entries(locale.names)) {
        expect({ locale: locale.id, key, empty: value.trim().length === 0 }).toEqual({
          locale: locale.id,
          key,
          empty: false
        })
        expect({ locale: locale.id, key, same: value === key }).toEqual({ locale: locale.id, key, same: false })
      }
    }
  })

  it('名字里不再带 Plobi / plobi 前缀', () => {
    const offenders: string[] = []

    for (const locale of LOCALES) {
      for (const [key, value] of Object.entries(locale.names)) {
        if (value.toLowerCase().includes('plobi')) {
          offenders.push(`${locale.id}:${key}=${value}`)
        }
      }
    }

    expect(offenders).toEqual([])
  })

  it('同一分组内不许重名（跨组同名允许：出图库与出视频库各有一个 fal）', () => {
    for (const locale of LOCALES) {
      const seen = new Map<string, string>()
      const duplicated: string[] = []

      for (const [key, value] of Object.entries(locale.names).sort(([a], [b]) => a.localeCompare(b))) {
        const slot = `${groupOf(key)}\u0000${value}`

        if (seen.has(slot)) {
          duplicated.push(`${locale.id}:${value}（${seen.get(slot)} / ${key}）`)
        } else {
          seen.set(slot, key)
        }
      }

      expect(duplicated).toEqual([])
    }
  })
})

describe('插件显示名：清单与字典对齐', () => {
  const root = pluginsRoot()
  const manifests = root ? pluginManifests(root) : []
  const canonicalNameRe = /^[A-Z][A-Za-z0-9]*(?:-[A-Z][A-Za-z0-9]*)?$/

  it.skipIf(!root || manifests.length === 0)('每份 plugin.yaml 的 display_name 都是 i18n 键，且在四份字典里都有值', () => {
    const missingKey: string[] = []
    const missingValue: string[] = []

    for (const file of manifests) {
      const relative = relativeKey(root!, file)
      const key = keyOfManifest(readFileSync(file, 'utf8'))

      if (key === undefined) {
        missingKey.push(relative)

        continue
      }

      if (key !== relative) {
        missingKey.push(`${relative} → ${key}`)

        continue
      }

      for (const locale of LOCALES) {
        if (!locale.names[key]) {
          missingValue.push(`${locale.id}:${key}`)
        }
      }
    }

    expect({ missingKey, missingValue }).toEqual({ missingKey: [], missingValue: [] })
  })

  it.skipIf(!root)('每份 plugin.json 符合统一单真源契约（无 plugin.yaml、Title-Case 命名、自声明四语 i18n 与 upstream）', () => {
    const yamlLeftovers: string[] = []
    const badNames: string[] = []
    const badDisplayNames: string[] = []
    const badDescriptions: string[] = []
    const missingI18n: string[] = []
    const missingUpstream: string[] = []
    let count = 0

    for (const entry of readdirSync(root!)) {
      if (entry === 'node_modules' || entry.startsWith('.') || entry === '__pycache__') {
        continue
      }

      const dir = join(root!, entry)

      if (!statSync(dir).isDirectory()) {
        continue
      }

      const jsonPath = join(dir, 'plugin.json')

      if (!existsSync(jsonPath)) {
        continue
      }

      count += 1

      if (existsSync(join(dir, 'plugin.yaml'))) {
        yamlLeftovers.push(entry)
      }

      const data = JSON.parse(readFileSync(jsonPath, 'utf8')) as {
        name?: string
        display_name?: string
        description?: string
        version?: string
        upstream?: { repo?: string }
        i18n?: Record<string, { display_name?: string; description?: string }>
      }

      if (!canonicalNameRe.test(entry) || data.name !== entry) {
        badNames.push(`${entry} → ${data.name ?? '(missing)'}`)
      }

      const dn = (data.display_name ?? '').trim()

      if (!dn || dn.startsWith(KEY_PREFIX)) {
        badDisplayNames.push(`${entry} → ${dn || '(empty)'}`)
      }

      const desc = (data.description ?? '').trim()

      if (!desc || desc.startsWith('pluginDescriptions.')) {
        badDescriptions.push(`${entry} → ${desc || '(empty)'}`)
      }

      for (const loc of ['zh', 'en', 'ja', 'zh-Hant']) {
        const entryI18n = data.i18n?.[loc]

        if (!entryI18n?.display_name?.trim() || !entryI18n?.description?.trim()) {
          missingI18n.push(`${entry}:${loc}`)
        }
      }

      if (!data.upstream?.repo?.trim()) {
        missingUpstream.push(entry)
      }
    }

    expect(count).toBeGreaterThan(0)
    expect({
      yamlLeftovers,
      badNames,
      badDisplayNames,
      badDescriptions,
      missingI18n,
      missingUpstream
    }).toEqual({
      yamlLeftovers: [],
      badNames: [],
      badDisplayNames: [],
      badDescriptions: [],
      missingI18n: [],
      missingUpstream: []
    })
  })
})
