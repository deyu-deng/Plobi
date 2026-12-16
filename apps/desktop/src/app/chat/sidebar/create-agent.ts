import type { AgentCreateRequest, ApiEnvelope } from '../../console/types'

import { AGENT_CATEGORY_PREFERENCE, orderedCategories } from './agent-groups'

/**
 * The categories the new-agent dialog offers. The authority for which
 * categories exist is the backend registry
 * (`plobi/agents/registry.py::AGENT_CATEGORIES`); this client keeps only a
 * **display order**, never the list itself.
 */
export function creatableCategoryOptions(presentCategories: Iterable<string>): string[] {
  return orderedCategories([...AGENT_CATEGORY_PREFERENCE, ...presentCategories])
}

/** Declared categories — the literal union the dialog's state is typed against. */
export const AGENT_CATEGORY_VALUES = AGENT_CATEGORY_PREFERENCE

export type AgentCategory = (typeof AGENT_CATEGORY_VALUES)[number]

/** Default category for a human-created agent in the new-agent dialog. */
export const DEFAULT_AGENT_CATEGORY: AgentCategory = 'projects'

/**
 * 英文名 → 规范化 slug（仅用于向后兼容旧测试或需要派生建议 ID 的场景）。
 * 新建智能体默认由后端自动生成按时间排序的不透明 ID（`ag_...`），
 * 中英文名仅作为 i18n 显示名，与智能体 ID 完全解耦。
 */
export function agentIdFromEnglish(englishName: string): string {
  return englishName
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
}

/**
 * 英文名是否合法（可选填；非空时为 ASCII 字母/数字起头）。
 */
export function isValidEnglishName(englishName: string): boolean {
  const trimmed = englishName.trim()

  if (!trimmed || !/^[A-Za-z0-9][A-Za-z0-9 _'-]*$/.test(trimmed)) {
    return false
  }

  return agentIdFromEnglish(trimmed).length > 0
}

/**
 * 高级选项里的自定义 ID 校验：留空合法（由后端自动生成 `ag_...`）；
 * 非空须满足 `^[a-z0-9][a-z0-9_-]{0,63}$`（与后端 `AGENT_ID_RE` 一致）。
 */
export function isValidCustomAgentId(customId: string): boolean {
  const trimmed = customId.trim()

  if (!trimmed) {
    return true
  }

  return /^[a-z0-9][a-z0-9_-]{0,63}$/.test(trimmed)
}

/**
 * Build the POST /api/agents body for a human-created principal agent.
 *
 * - `id`: omitted by default so backend generates a time-ordered opaque ID (`ag_...`);
 *   if `customId` is provided in Advanced options, it is forwarded.
 * - `name`: primary display name (Chinese / default).
 * - `displayNameEn`: optional English i18n display name (purely for display, never used as slug).
 */
export function buildCreateAgentBody(
  name: string,
  englishName: string,
  category: AgentCategory,
  projectPaths?: null | readonly (null | string)[] | string,
  appearance?: { color?: null | string; icon?: null | string },
  customId?: null | string
): AgentCreateRequest {
  const display = name.trim()
  const english = englishName.trim()
  const explicitId = customId?.trim()

  const body: AgentCreateRequest = {
    ...(explicitId ? { id: explicitId } : {}),
    name: display,
    ...(english ? { displayNameEn: english } : {}),
    role: 'principal',
    category
  }

  const raw: readonly (null | string)[] =
    typeof projectPaths === 'string' ? [projectPaths] : (projectPaths ?? [])

  const paths: string[] = []

  for (const item of raw) {
    const text = item?.trim()

    if (text && !paths.includes(text)) {
      paths.push(text)
    }
  }

  if (paths.length > 0) {
    body.projectPath = paths[0]
  }

  if (paths.length > 1) {
    body.projectPaths = paths
  }

  const icon = appearance?.icon?.trim()
  const color = appearance?.color?.trim()

  if (icon) {
    body.icon = icon
  }

  if (color) {
    body.color = color
  }

  return body
}

/**
 * Categories whose agent needs a workspace folder before it can be created.
 */
export function categoryNeedsProjectPath(category: AgentCategory): boolean {
  return category === 'courses' || category === 'projects' || category === 'research'
}

/**
 * Whether submit should stay disabled for the current dialog state:
 * - missing primary display name
 * - invalid optional custom ID (if user filled Advanced -> Custom ID)
 * - workspace category with no folder picked yet
 *
 * English name is optional i18n metadata and never blocks creation.
 */
export function isCreateAgentSubmitDisabled(
  name: string,
  _englishName: string,
  category: AgentCategory,
  projectPaths?: readonly (null | string)[] | null,
  customId?: string
): boolean {
  if (!name.trim()) {
    return true
  }

  if (customId && !isValidCustomAgentId(customId)) {
    return true
  }

  const bound = (projectPaths ?? []).some(path => path?.trim())

  return categoryNeedsProjectPath(category) && !bound
}

/**
 * Flatten backend rejection message from bridge or HTTP envelope.
 */
export function createAgentErrorMessage(cause: unknown): string {
  const raw = (cause instanceof Error ? cause.message : String(cause ?? '')).trim()

  const embedded = /\{[\s\S]*\}/.exec(raw)

  if (embedded) {
    try {
      const envelope = JSON.parse(embedded[0]) as ApiEnvelope<unknown>

      if (envelope.ok === false && typeof envelope.error === 'string' && envelope.error.trim()) {
        return envelope.error.trim()
      }
    } catch {
      // fall back to raw message
    }
  }

  return raw || 'console API request failed'
}

/** Legacy Codicon choices kept exported for backward compatibility. */
export const AGENT_ICON_CHOICES = [
  'robot',
  'organization',
  'account',
  'comment',
  'files',
  'symbol-misc',
  'edit'
] as const

/** Curated 12-color modern palette (hex values interoperable with native color wheel). */
export const AGENT_COLOR_CHOICES = [
  '#3B82F6', // Blue
  '#6366F1', // Indigo
  '#8B5CF6', // Violet
  '#EC4899', // Pink
  '#EF4444', // Red
  '#F97316', // Orange
  '#F59E0B', // Amber
  '#10B981', // Emerald
  '#14B8A6', // Teal
  '#06B6D4', // Cyan
  '#64748B', // Slate
  '#78716C'  // Stone
] as const
