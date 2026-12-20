import { computed } from 'nanostores'

import { Codecs, persistentAtom } from '@/lib/persisted'

/**
 * 用户自定义侧栏分组（与领域标签解耦）。
 *
 * - 没有创建任何分组时，侧栏默认呈现扁平列表（手动置顶的 Agent 排在最前面）；
 * - 用户可自由新建 / 重命名 / 选图标 / 删除分组，折叠态侧栏会显示对应分组的图标；
 * - 删除分组只清空该分组下的归属关系，绝不删除 Agent 本身。
 */
export interface CustomAgentGroup {
  icon: string
  id: string
  name: string
}

export const CUSTOM_GROUP_ICON_OPTIONS: readonly string[] = [
  'folder',
  'mortar-board',
  'microscope',
  'account',
  'calendar',
  'rocket',
  'code',
  'book',
  'briefcase',
  'beaker',
  'lightbulb',
  'flame',
  'globe',
  'home',
  'layers',
  'organization',
  'palette',
  'star',
  'symbol-misc',
  'tools'
]

export const PRESET_GROUP_SUGGESTIONS: readonly CustomAgentGroup[] = [
  { id: 'projects', name: '项目', icon: 'folder' },
  { id: 'courses', name: '课程', icon: 'mortar-board' },
  { id: 'research', name: '研究', icon: 'microscope' },
  { id: 'butler', name: '管家', icon: 'account' },
  { id: 'events', name: '事件', icon: 'calendar' }
]

const CUSTOM_GROUPS_KEY = 'plobi.desktop.customAgentGroups'
const GROUP_ASSIGNMENTS_KEY = 'plobi.desktop.agentGroupAssignments'
const PINNED_AGENTS_KEY = 'plobi.desktop.pinnedAgentIds'
const AGENT_TAGS_KEY = 'plobi.desktop.agentTags'

function parseCustomGroups(raw: unknown): CustomAgentGroup[] {
  if (!Array.isArray(raw)) {
    return []
  }

  const out: CustomAgentGroup[] = []
  const seen = new Set<string>()

  for (const item of raw) {
    if (!item || typeof item !== 'object') {
      continue
    }

    const { icon, id, name } = item as { icon?: unknown; id?: unknown; name?: unknown }
    const cleanId = typeof id === 'string' ? id.trim() : ''
    const cleanName = typeof name === 'string' ? name.trim() : ''
    const cleanIcon = typeof icon === 'string' && icon.trim() ? icon.trim() : 'folder'

    if (cleanId && cleanName && !seen.has(cleanId)) {
      seen.add(cleanId)
      out.push({ id: cleanId, name: cleanName, icon: cleanIcon })
    }
  }

  return out
}

function parseStringRecord(raw: unknown): Record<string, string> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return {}
  }

  const out: Record<string, string> = {}

  for (const [key, value] of Object.entries(raw)) {
    if (key.trim() && typeof value === 'string' && value.trim()) {
      out[key.trim()] = value.trim()
    }
  }

  return out
}

function parseTagsRecord(raw: unknown): Record<string, string[]> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return {}
  }

  const out: Record<string, string[]> = {}

  for (const [key, value] of Object.entries(raw)) {
    if (!key.trim() || !Array.isArray(value)) {
      continue
    }

    const tags = normalizeTagList(value.filter((item): item is string => typeof item === 'string'))

    if (tags.length > 0) {
      out[key.trim()] = tags
    }
  }

  return out
}

export function normalizeTag(raw: string): string {
  return raw.trim().replace(/^#+/, '').trim()
}

export function normalizeTagList(tags: readonly string[]): string[] {
  const out: string[] = []
  const seen = new Set<string>()

  for (const raw of tags) {
    const clean = normalizeTag(raw)
    const lower = clean.toLowerCase()

    if (clean && !seen.has(lower)) {
      seen.add(lower)
      out.push(clean)
    }
  }

  return out
}

/** 用户自定义的分组列表（默认空数组 = 扁平列表模式）。 */
export const $customAgentGroups = persistentAtom<CustomAgentGroup[]>(
  CUSTOM_GROUPS_KEY,
  [],
  Codecs.json(parseCustomGroups)
)

/** Agent -> 分组 id 的显式归属映射。 */
export const $agentGroupAssignments = persistentAtom<Record<string, string>>(
  GROUP_ASSIGNMENTS_KEY,
  {},
  Codecs.json(parseStringRecord)
)

/** 手动置顶的 Agent id 列表（按置顶顺序排在最前）。 */
export const $pinnedAgentIds = persistentAtom<string[]>(
  PINNED_AGENTS_KEY,
  [],
  Codecs.stringArray
)

/** Agent -> 多选领域标签（不互斥，如 ["学习", "开发", "研究"]）。 */
export const $agentTags = persistentAtom<Record<string, string[]>>(
  AGENT_TAGS_KEY,
  {},
  Codecs.json(parseTagsRecord)
)

/** 全量已用标签（去重排序，供标签筛选条与快速复用）。 */
export const $allAgentTags = computed($agentTags, map => {
  const all: string[] = []

  for (const list of Object.values(map)) {
    all.push(...list)
  }

  return normalizeTagList(all).sort((a, b) => a.localeCompare(b, 'zh'))
})

function slugifyGroupId(name: string, existingIds: ReadonlySet<string>): string {
  const ascii = name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')

  const base = ascii || `grp-${Date.now().toString(36)}`

  if (!existingIds.has(base)) {
    return base
  }

  let i = 2

  while (existingIds.has(`${base}-${i}`)) {
    i += 1
  }

  return `${base}-${i}`
}

export function addCustomAgentGroup(name: string, icon: string, presetId?: string): CustomAgentGroup | null {
  const cleanName = name.trim()

  if (!cleanName) {
    return null
  }

  const current = $customAgentGroups.get()
  const existingIds = new Set(current.map(group => group.id))
  const id = presetId && !existingIds.has(presetId) ? presetId : slugifyGroupId(cleanName, existingIds)
  const cleanIcon = icon.trim() || 'folder'
  const created: CustomAgentGroup = { id, name: cleanName, icon: cleanIcon }

  $customAgentGroups.set([...current, created])

  return created
}

export function updateCustomAgentGroup(id: string, patch: Partial<Pick<CustomAgentGroup, 'icon' | 'name'>>): void {
  const current = $customAgentGroups.get()
  let changed = false

  const next = current.map(group => {
    if (group.id !== id) {
      return group
    }

    const name = patch.name !== undefined ? patch.name.trim() : group.name
    const icon = patch.icon !== undefined ? patch.icon.trim() || 'folder' : group.icon

    if (!name || (name === group.name && icon === group.icon)) {
      return group
    }

    changed = true

    return { ...group, name, icon }
  })

  if (changed) {
    $customAgentGroups.set(next)
  }
}

export function removeCustomAgentGroup(id: string): void {
  const current = $customAgentGroups.get()
  const next = current.filter(group => group.id !== id)

  if (next.length === current.length) {
    return
  }

  $customAgentGroups.set(next)

  const assignments = $agentGroupAssignments.get()
  let cleared = false
  const nextAssignments: Record<string, string> = {}

  for (const [agentId, groupId] of Object.entries(assignments)) {
    if (groupId === id) {
      cleared = true
    } else {
      nextAssignments[agentId] = groupId
    }
  }

  if (cleared) {
    $agentGroupAssignments.set(nextAssignments)
  }
}

export function moveCustomAgentGroup(id: string, direction: -1 | 1): void {
  const current = [...$customAgentGroups.get()]
  const index = current.findIndex(group => group.id === id)
  const target = index + direction

  if (index < 0 || target < 0 || target >= current.length) {
    return
  }

  const [item] = current.splice(index, 1)
  current.splice(target, 0, item!)
  $customAgentGroups.set(current)
}

export function assignAgentGroup(agentId: string, groupId: null | string): void {
  const cleanAgent = agentId.trim()

  if (!cleanAgent) {
    return
  }

  const current = $agentGroupAssignments.get()
  const cleanGroup = groupId?.trim() ?? ''

  if (!cleanGroup) {
    if (!(cleanAgent in current)) {
      return
    }

    const next = { ...current }
    delete next[cleanAgent]
    $agentGroupAssignments.set(next)

    return
  }

  if (current[cleanAgent] === cleanGroup) {
    return
  }

  $agentGroupAssignments.set({ ...current, [cleanAgent]: cleanGroup })
}

export function toggleAgentPinned(agentId: string): boolean {
  const clean = agentId.trim()

  if (!clean) {
    return false
  }

  const current = $pinnedAgentIds.get()

  if (current.includes(clean)) {
    $pinnedAgentIds.set(current.filter(id => id !== clean))

    return false
  }

  $pinnedAgentIds.set([...current, clean])

  return true
}

export function isAgentPinned(agentId: string, pinnedIds: readonly string[]): boolean {
  return pinnedIds.includes(agentId.trim())
}

export function setAgentTags(agentId: string, tags: readonly string[]): void {
  const cleanAgent = agentId.trim()

  if (!cleanAgent) {
    return
  }

  const normalized = normalizeTagList(tags)
  const current = $agentTags.get()

  if (normalized.length === 0) {
    if (!(cleanAgent in current)) {
      return
    }

    const next = { ...current }
    delete next[cleanAgent]
    $agentTags.set(next)

    return
  }

  $agentTags.set({ ...current, [cleanAgent]: normalized })
}

export function addAgentTag(agentId: string, tag: string): void {
  const clean = normalizeTag(tag)

  if (!clean) {
    return
  }

  const current = $agentTags.get()[agentId.trim()] ?? []
  setAgentTags(agentId, [...current, clean])
}

export function removeAgentTag(agentId: string, tag: string): void {
  const target = normalizeTag(tag).toLowerCase()
  const current = $agentTags.get()[agentId.trim()] ?? []
  setAgentTags(
    agentId,
    current.filter(item => item.toLowerCase() !== target)
  )
}

/**
 * 扁平排序：置顶在前（按置顶顺序），其余按显示名排序。
 */
export function sortAgentsWithPins<T extends { id: string; name: string }>(
  agents: readonly T[],
  pinnedIds: readonly string[]
): T[] {
  const pinIndex = new Map<string, number>()

  pinnedIds.forEach((id, index) => pinIndex.set(id, index))

  return [...agents].sort((a, b) => {
    const ai = pinIndex.get(a.id)
    const bi = pinIndex.get(b.id)

    if (ai !== undefined && bi !== undefined) {
      return ai - bi
    }

    if (ai !== undefined) {
      return -1
    }

    if (bi !== undefined) {
      return 1
    }

    return a.name.localeCompare(b.name, 'zh')
  })
}
