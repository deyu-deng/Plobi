import type { ConfigFieldSchema, PlobiConfigRecord } from '@/types/plobi'

import { getNested } from './helpers'

/**
 * 字段覆盖表（裁定 241 第 6 条）。
 *
 * `config-settings.tsx` 是**通用渲染器**：键、类型、默认值、枚举全来自后端
 * schema，行外壳来自 `ListRow` / `SettingsGroup`。少数键确实要比通用行多挂一点
 * 东西（一块账、一块连接器、一串动态选项），这些差异全部收敛到这张表里，
 * 渲染层只认 `FieldOverride` 声明的四种能力，不再写 `key === 'xxx'`。
 *
 * 要加一格特殊行为：在这里加一条。要加一格普通设置：什么都不用改（后端 schema
 * 里加字段即可）。**不许**再往渲染层里塞键名判断 —— `field-overrides.test.ts`
 * 会拦。
 */

/** 行尾说明区挂哪一块（具体组件由渲染层按 kind 映射，本表不引 React）。 */
export type FieldExtraKind = 'memory-ledgers' | 'memory-connect' | 'memory-boundary'

/** 值下面跟一整块面板。 */
export type FieldBelowKind = 'memory-provider-panel'

/** 下拉选项不从后端静态清单来，而来自运行时拉取的那一份。 */
export type FieldOptionSource = 'elevenlabs-voices'

export interface FieldOverride {
  /** 只在值满足条件时才留这一行（缺省恒显示）。 */
  visible?: (value: unknown, config: PlobiConfigRecord) => boolean
  /** 行尾说明区挂的块。 */
  descriptionExtra?: FieldExtraKind
  /** 值下方跟的面板。 */
  below?: FieldBelowKind
  /** 下拉选项的动态来源。 */
  optionSource?: FieldOptionSource
  /** 选项显示名不从后端来，而来自运行时拉取的那一份映射。 */
  optionLabelsFromRuntime?: boolean
}

export const FIELD_OVERRIDES: Record<string, FieldOverride> = {
  /* 个人记忆那一页（用户 2026-10-30 定：入口放这里、只做个人记忆）。
     原先挂在 memory.provider 的说明区里；外部提供商挪到屏底之后，会把
     「逐条记忆」一路拖到最底部 —— 它不是外部服务的东西，是三份记忆文件的账。 */
  'memory.memory_enabled': { descriptionExtra: 'memory-ledgers' },

  /* 外部记忆提供商的连接器：选了谁，就在那一行底下给谁的登录口。 */
  'memory.provider': {
    descriptionExtra: 'memory-connect',
    below: 'memory-provider-panel'
  },

  /* 写入边界紧跟 Mind 那道总开关（用户 11-17 08:5x 拍定）：那一行问「要不要先问你」，
     这一块答「这一类凭什么可以不问」。 */
  'memory.mind_write_auto_approve': { descriptionExtra: 'memory-boundary' },

  /* ElevenLabs 的声音清单是账号里现拉的，不是后端 schema 的静态枚举。 */
  'tts.elevenlabs.voice_id': { optionSource: 'elevenlabs-voices', optionLabelsFromRuntime: true }
}

export function fieldOverrideFor(key: string): FieldOverride | undefined {
  return FIELD_OVERRIDES[key]
}

/**
 * 语音那一屏的字段过滤：只露**当前选中** TTS/STT provider 的子字段 ——
 * 否则各家选项一起铺满（那片「totally crazy」的三十格墙）。顶层键
 * （`tts.provider`、`stt.enabled`、`voice.*`）恒显示；STT 关掉时它的子字段整片消失。
 */
export function voiceFieldVisible(key: string, config: PlobiConfigRecord): boolean {
  const match = /^(tts|stt)\.([^.]+)\./.exec(key)

  if (!match) {
    return true
  }

  const [, domain, provider] = match

  if (domain === 'stt' && !getNested(config, 'stt.enabled')) {
    return false
  }

  return provider === String(getNested(config, `${domain}.provider`) ?? '')
}

/** 屏顶额外挂的一块（kind → 组件在渲染层映射）。 */
export type SectionBannerKind = 'model-settings'

/** 数据未就绪时用哪块骨架屏。 */
export type SectionSkeletonKind = 'model-settings'

export interface SectionOverride {
  /** 整屏字段过滤（语音那屏只露选中 provider 的子字段）。 */
  filterFields?: (key: string, config: PlobiConfigRecord) => boolean
  /** 屏顶先挂一块（模型那屏的面板）。 */
  banner?: SectionBannerKind
  /** 慢数据的专属骨架屏（缺省用通用 loading）。 */
  skeleton?: SectionSkeletonKind
}

/**
 * 段级覆盖：整屏的行为差异。目前只有两屏有脾气 ——
 * `voice` 只露选中 provider 的子字段，`model` 要屏顶面板＋专属骨架屏（它那份
 * catalog 是慢的那部分）。新加的段**不该**在这里出现：普通设置靠后端 schema 就够。
 */
const SECTION_OVERRIDES: Record<string, SectionOverride> = {
  voice: { filterFields: voiceFieldVisible },
  model: { banner: 'model-settings', skeleton: 'model-settings' }
}

export function sectionOverrideFor(sectionId: string): SectionOverride | undefined {
  return SECTION_OVERRIDES[sectionId]
}

export function visibleFieldsForSection(
  sectionId: string,
  fields: Array<[string, ConfigFieldSchema]>,
  config: PlobiConfigRecord
): Array<[string, ConfigFieldSchema]> {
  const filter = sectionOverrideFor(sectionId)?.filterFields

  if (!filter) {
    return fields
  }

  return fields.filter(([key]) => filter(key, config))
}
