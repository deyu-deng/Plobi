import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'

import { describe, expect, it } from 'vitest'

import { PLUGIN_VIEW_PREFIX, TAB_FACE_VIEWS, viewRenderer } from '../views'

import { OFFICIAL_PLUGIN_SLOT_CONTRIBUTIONS } from './official-plugin-slots.fixture'

/**
 * 工作区页签声明的门禁（2026-12-09）。
 *
 * 由来：日程页签与日程浮层原先共用**同一个 view 名**，`views.ts` 那张表把 `agenda`
 * 指到带 `fixed inset-0` 外壳的浮层组件上，于是页签里冒出一张压住页签栏的居中卡。
 * 修完之后把病根拦住——**页签只认 `view`，且那个名字必须真能被 `views` 解析到**：
 *
 *   ① 页签声明不许写 `opens`：那个字段是底栏/状态栏那一族的语义（点开是整屏还是
 *      一小张面板），页签声明写了也没人读（`workspaceTabDefsFor` 只读 `view`）——
 *      照抄一份死配置，下一个读代码的人就会以为「页签也是靠 opens 打开的」；
 *   ② 每个页签声明都要给 `view`，非 `plugin:` 前缀的名字必须命中 `views.ts`——
 *      悬空的名字会让页签渲染不出东西，而这种错在 `yaml` 里完全看不出来；
 *   ③ 同一个 slot 路径不许被两个插件争用。
 *
 * 读的是仓库里真实的 `plugins/*\/plugin.yaml`（不是测试内自造的数据）：这类谎报
 * 只可能出现在声明文件里，守卫就得照着声明文件看。仓库结构变了（找不到目录）
 * 就跳过，不制造假红。
 */
interface SlotDeclarationFields {
  path: string
  plugin: string
  fields: Record<string, string>
}

const REPO_ROOT = resolve(import.meta.dirname ?? '', '../../../../..')

function hasPluginYaml(dir: string): boolean {
  if (!dir || !existsSync(dir)) {
    return false
  }

  return readdirSync(dir, { withFileTypes: true }).some(
    entry => entry.isDirectory() && existsSync(resolve(dir, entry.name, 'plugin.yaml'))
  )
}

const PLUGINS_DIR_CANDIDATES = [
  process.env.PLOBI_PLUGINS_DIR ? resolve(process.env.PLOBI_PLUGINS_DIR) : '',
  resolve(REPO_ROOT, 'plugins'),
  resolve(REPO_ROOT, 'build/bundled-plugins'),
  resolve(REPO_ROOT, '../Plobi-Plugins/plugins')
].filter(Boolean)

const PLUGINS_DIR = PLUGINS_DIR_CANDIDATES.find(hasPluginYaml) ?? resolve(REPO_ROOT, 'plugins')

/** `plugin.yaml` 的 `slots:` 段：只认每一格直属的 4 空格字段，`shape: {…}` 这类不管。 */
function parseSlotDeclarations(yaml: string, plugin: string): SlotDeclarationFields[] {
  const declarations: SlotDeclarationFields[] = []
  let current: SlotDeclarationFields | null = null

  for (const raw of yaml.split('\n')) {
    const line = raw.replace(/\s+$/, '')

    if (!line.trim() || line.trim().startsWith('#')) {
      continue
    }

    const slotMatch = /^\s*-\s+slot:\s*(\S+)/.exec(line) ?? /^\s*slot:\s*(\S+)/.exec(line)

    if (slotMatch) {
      current = { path: slotMatch[1] ?? '', plugin, fields: {} }
      declarations.push(current)

      continue
    }

    // `- name:`／`- display_name:` 这种「另一个列表项」意味着上一格到此为止。
    if (/^\s*-\s+\S+:/.test(line)) {
      current = null

      continue
    }

    if (!current) {
      continue
    }

    const field = /^ {4}([A-Za-z_][\w]*):\s*(.*)$/.exec(line)

    if (field) {
      current.fields[field[1] ?? ''] = (field[2] ?? '').trim()
    }
  }

  return declarations
}

function declaredTabSlots(): SlotDeclarationFields[] {
  if (!existsSync(PLUGINS_DIR)) {
    return []
  }

  return readdirSync(PLUGINS_DIR, { withFileTypes: true })
    .filter(entry => entry.isDirectory())
    .flatMap(entry => {
      const manifest = resolve(PLUGINS_DIR, entry.name, 'plugin.yaml')

      if (!existsSync(manifest)) {
        return []
      }

      return parseSlotDeclarations(readFileSync(manifest, 'utf-8'), entry.name).filter(declaration =>
        declaration.path.startsWith('workspace/tabs/')
      )
    })
}

const tabSlots = declaredTabSlots()
const skipIfNoPlugins = tabSlots.length === 0

describe('workspace tab declarations', () => {
  it.skipIf(skipIfNoPlugins)('parse the real plugin manifests', () => {
    expect(tabSlots.length).toBeGreaterThan(0)
  })

  it.skipIf(skipIfNoPlugins)('never declare `opens` on a tab slot', () => {
    const offenders = tabSlots
      .filter(slot => 'opens' in slot.fields)
      .map(slot => `${slot.plugin}:${slot.path} → opens: ${slot.fields.opens}`)

    expect(offenders).toEqual([])
  })

  it.skipIf(skipIfNoPlugins)('give every tab slot a view that `views` can resolve', () => {
    const unresolved = tabSlots
      .filter(slot => {
        const view = slot.fields.view

        if (!view) {
          return true
        }

        return view.startsWith(PLUGIN_VIEW_PREFIX) ? false : viewRenderer(view) === undefined
      })
      .map(slot => `${slot.plugin}:${slot.path} → view: ${slot.fields.view ?? '(missing)'}`)

    expect(unresolved).toEqual([])
  })

  it.skipIf(skipIfNoPlugins)('let exactly one plugin own a tab path', () => {
    const owners = new Map<string, string[]>()

    for (const slot of tabSlots) {
      owners.set(slot.path, [...(owners.get(slot.path) ?? []), slot.plugin])
    }

    const contested = [...owners.entries()].filter(([, plugins]) => plugins.length > 1).map(([path, plugins]) => `${path} ← ${plugins.join(', ')}`)

    expect(contested).toEqual([])
  })

  it('keeps the built-in tab contributions free of `opens` too', () => {
    const offenders = OFFICIAL_PLUGIN_SLOT_CONTRIBUTIONS.filter(
      contribution => contribution.position === 'workspace' && 'opens' in (contribution as unknown as Record<string, unknown>)
    ).map(contribution => contribution.slotId)

    expect(offenders).toEqual([])
  })

  /**
   * 病根那条守卫（用户 12-09）：**页签只许接"页签脸"**。
   *
   * `views.ts` 里 `diary` / `knowledge` 指向的是自带 `OverlayView` 外壳（`fixed inset-0`
   * + 遮罩 + 右上 X）的浮层页；页签格子拿到那种组件，就会出现"遮罩压住页签栏、X 关不掉"
   * ——日程页签当初正是这么坏的。所以页签声明里的 `view` 只许落在 `TAB_FACE_VIEWS`
   * （`workbench/tab-faces` 的 `*TabFace`，纯板子）或 `plugin:` 前缀（插件自己的 iframe）。
   */
  it.skipIf(skipIfNoPlugins)('point every tab slot at a tab face, never at a shell-wrapped page', () => {
    const offenders = tabSlots
      .filter(slot => {
        const view = slot.fields.view

        if (!view || view.startsWith(PLUGIN_VIEW_PREFIX)) {
          return false
        }

        return !TAB_FACE_VIEWS.includes(view)
      })
      .map(slot => `${slot.plugin}:${slot.path} → view: ${slot.fields.view}`)

    expect(offenders).toEqual([])
  })

  it('keeps every declared tab face resolvable by `views`', () => {
    // 页签脸写在 `TAB_FACE_VIEWS` 里、渲染器却不在 `VIEW_RENDERERS` ⇒ 那一格渲染不出东西。
    const unresolvable = TAB_FACE_VIEWS.filter(view => viewRenderer(view) === undefined)

    expect(unresolvable).toEqual([])
    // 浮层页（`diary` / `knowledge`）不许混进页签脸那一组。
    expect(TAB_FACE_VIEWS).not.toContain('diary')
    expect(TAB_FACE_VIEWS).not.toContain('note')
  })
})
