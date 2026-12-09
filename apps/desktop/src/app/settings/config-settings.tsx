import { useQuery } from '@tanstack/react-query'
import type { ChangeEvent, ReactNode } from 'react'
import { Fragment, useEffect, useMemo, useRef, useState } from 'react'
import { useSearchParams } from 'react-router-dom'

import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Switch } from '@/components/ui/switch'
import { Textarea } from '@/components/ui/textarea'
import { useI18n } from '@/i18n'
import { cn } from '@/lib/utils'
import { getElevenLabsVoices, getPlobiConfigSchema, savePlobiConfig } from '@/plobi'
import { notify, notifyError } from '@/store/notifications'
import type { ConfigFieldSchema, PlobiConfigRecord } from '@/types/plobi'

import { setPlobiConfigCache, usePlobiConfigRecord } from '../hooks/use-config-record'
import { useOnProfileSwitch } from '../hooks/use-on-profile-switch'
import { PanelEmpty } from '../overlays/panel'

import { CONTROL_TEXT, EMPTY_SELECT_VALUE, FIELD_DESCRIPTIONS, FIELD_LABELS } from './constants'
import { fieldCopyForSchemaKey } from './field-copy'
import { DraftInput } from './field-inputs'
import { fieldOverrideFor, sectionOverrideFor, visibleFieldsForSection } from './field-overrides'
import type { FieldBelowKind, FieldExtraKind } from './field-overrides'

export { voiceFieldVisible } from './field-overrides'
import { enumOptionsFor, getNested, prettyName, setNested } from './helpers'
import { MemoryConnect } from './memory/connect'
import { MemoryBoundary, MemoryLedgers } from './memory/ledgers'
import { ModelSettings, ModelSettingsSkeleton } from './model-settings'
import { EmptyState, ListRow, LoadingState, SettingsContent, SettingsGroup, SettingsPageHeader } from './primitives'
import { ProviderConfigPanel } from './provider-config-panel'
import { groupValue } from './section-groups'
import { useSettingsSections } from './use-settings-sections'

function ConfigField({
  schemaKey,
  schema,
  value,
  enumOptions,
  optionLabels,
  onChange,
  descriptionExtra
}: {
  schemaKey: string
  schema: ConfigFieldSchema
  value: unknown
  enumOptions?: string[]
  optionLabels?: Record<string, string>
  onChange: (value: unknown) => void
  descriptionExtra?: ReactNode
}) {
  const { t } = useI18n()
  const c = t.settings.config

  const label =
    fieldCopyForSchemaKey(t.settings.fieldLabels, schemaKey) ??
    fieldCopyForSchemaKey(FIELD_LABELS, schemaKey) ??
    schema.label ??
    prettyName(schemaKey.split('.').pop() ?? schemaKey)

  const normalize = (v: string) => v.toLowerCase().replace(/[^a-z0-9]+/g, '')

  const rawDescription = (
    fieldCopyForSchemaKey(t.settings.fieldDescriptions, schemaKey) ??
    fieldCopyForSchemaKey(FIELD_DESCRIPTIONS, schemaKey) ??
    schema.description ??
    ''
  ).trim()

  const normalizedDesc = normalize(rawDescription)

  const description =
    rawDescription && normalizedDesc !== normalize(label) && normalizedDesc !== normalize(schemaKey)
      ? rawDescription
      : undefined

  const descriptionNode: ReactNode = descriptionExtra ? (
    <span className="inline-flex flex-wrap items-center gap-x-3 gap-y-1">
      {description}
      {descriptionExtra}
    </span>
  ) : (
    description
  )

  const row = (action: ReactNode, wide = false) => (
    <ListRow action={action} description={descriptionNode} title={label} wide={wide} />
  )

  if (schema.type === 'boolean') {
    return row(
      <div className="flex items-center justify-end">
        <Switch checked={Boolean(value)} onCheckedChange={onChange} />
      </div>
    )
  }

  // A value the product knows but the list does not — an option that was
  // retired, a provider that is no longer installed, a hand-typed value —
  // must stay visible and selectable.  Otherwise the dropdown shows nothing
  // and the setting looks lost.
  const schemaOptions = schema.type === 'select' ? (schema.options ?? []).map(String) : undefined
  const currentValue = String(value ?? '')

  const selectOptions =
    enumOptions ??
    (schemaOptions
      ? currentValue && !schemaOptions.includes(currentValue)
        ? [...schemaOptions, currentValue]
        : schemaOptions
      : undefined)

  if (selectOptions) {
    return row(
      <Select
        onValueChange={next => onChange(next === EMPTY_SELECT_VALUE ? '' : next)}
        value={String(value ?? '') || EMPTY_SELECT_VALUE}
      >
        <SelectTrigger className={CONTROL_TEXT}>
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {selectOptions.map(option => (
            <SelectItem key={option || EMPTY_SELECT_VALUE} value={option || EMPTY_SELECT_VALUE}>
              {option
                ? (optionLabels?.[option] ?? prettyName(option))
                : schemaKey === 'display.personality'
                  ? c.none
                  : c.noneParen}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    )
  }

  if (schema.type === 'number') {
    return row(
      <DraftInput
        onCommit={raw => {
          // 空着不提交：写 0 会让「零次」「零秒」替掉原本的默认值（2026-12-01 修的 bug）。
          // 负号、小数点这类中间态留在草稿里，失焦时才 Number（见 field-inputs.tsx）。
          if (raw.trim() === '') {
            return
          }

          const parsed = Number(raw.trim())

          if (!Number.isNaN(parsed)) {
            onChange(parsed)
          }
        }}
        placeholder={c.notSet}
        value={value === undefined || value === null ? '' : String(value)}
      />
    )
  }

  if (schema.type === 'list') {
    return row(
      <DraftInput
        // 逗号留在草稿里：每个按键都 split+filter 的话，第二项永远打不进去。
        onCommit={raw => onChange(raw.split(',').map(item => item.trim()).filter(Boolean))}
        placeholder={c.commaSeparated}
        value={Array.isArray(value) ? value.join(', ') : String(value ?? '')}
      />
    )
  }

  if (typeof value === 'object' && value !== null) {
    return row(
      <DraftInput
        multiline
        // 半截 JSON 留在草稿里，失焦才解析：原来每键入一次就解析一次、失败就冲回旧值，
        // 结果这一格**一个字符都打不进去**（2026-12-01 修的 bug）。
        onCommit={raw => {
          try {
            onChange(JSON.parse(raw))
          } catch {
            /* 非法 JSON：不提交，控件保留草稿，用户还能接着改 */
          }
        }}
        placeholder={c.notSet}
        spellCheck={false}
        value={JSON.stringify(value, null, 2)}
      />,
      true
    )
  }

  const isLong = schema.type === 'text' || String(value ?? '').length > 100

  return row(
    isLong ? (
      <Textarea
        className={cn('min-h-24 resize-y bg-background', CONTROL_TEXT)}
        onChange={e => onChange(e.target.value)}
        placeholder={c.notSet}
        value={String(value ?? '')}
      />
    ) : (
      <Input
        className={CONTROL_TEXT}
        onChange={e => onChange(e.target.value)}
        placeholder={c.notSet}
        value={String(value ?? '')}
      />
    ),
    isLong
  )
}

/**
 * 按点路径从文案表里取一句话（形如 `settings.groups.memory.working`）。
 *
 * 组名是**数据里的键**、不是写死的字段名，取不到静态属性。取不到就返回空串，
 * 渲染时退化成「这张卡不带抬头」——不会把键名印到屏幕上冒充文案。
 * 四个语种都真有这几句话，由 `settings-groups.test.ts` 钉住。
 */
function translatePath(copy: unknown, path: string): string {
  let node = copy

  for (const part of path.split('.')) {
    if (!node || typeof node !== 'object') {
      return ''
    }

    node = (node as Record<string, unknown>)[part]
  }

  return typeof node === 'string' ? node : ''
}

export function ConfigSettings({
  activeGroup,
  activeSectionId,
  onConfigSaved,
  onMainModelChanged,
  importInputRef,
  embedded = false
}: {
  /** 拆成子屏的段（B9）：这一屏只看哪一组；段没拆或没带参数时为空。 */
  activeGroup?: string
  activeSectionId: string
  onConfigSaved?: () => void
  onMainModelChanged?: (provider: string, model: string) => void
  importInputRef: React.RefObject<HTMLInputElement | null>
  embedded?: boolean
}) {
  const { t } = useI18n()
  const c = t.settings.config
  // The editable draft is local (debounced autosave watches it), but it's seeded
  // from — and saved back through — the shared config cache, so edits are visible
  // in the MCP/model surfaces and reopening the page doesn't reload-flash.
  const [config, setConfig] = useState<PlobiConfigRecord | null>(null)
  const { data: loadedConfig, isError: configLoadFailed, refetch: refetchConfig } = usePlobiConfigRecord()

  const {
    data: schemaResponse,
    isError: schemaFailed,
    refetch: refetchSchema
  } = useQuery({
    queryKey: ['plobi-config-schema'],
    queryFn: getPlobiConfigSchema,
    staleTime: 5 * 60 * 1000
  })

  const schema = schemaResponse?.fields ?? null
  const [elevenLabsVoiceOptions, setElevenLabsVoiceOptions] = useState<string[] | null>(null)
  const [elevenLabsVoiceLabels, setElevenLabsVoiceLabels] = useState<Record<string, string>>({})
  const saveVersionRef = useRef(0)
  const [saveVersion, setSaveVersion] = useState(0)

  // Seed the local draft once, the first time the shared record lands.
  // Background refetches thereafter must not clobber in-progress edits.
  const configSeeded = useRef(false)

  useEffect(() => {
    if (loadedConfig && !configSeeded.current) {
      configSeeded.current = true
      setConfig(loadedConfig)
    }
  }, [loadedConfig])

  // A profile switch invalidates (but doesn't clear) the shared config query, so
  // the local draft would otherwise keep profile A's data and autosave it into
  // B. Drop the seed + draft (re-seeds from B's refetch) and zero saveVersion so
  // the pending debounced autosave is cancelled by its effect cleanup.
  useOnProfileSwitch(() => {
    configSeeded.current = false
    setConfig(null)
    saveVersionRef.current = 0
    setSaveVersion(0)
  })

  useEffect(() => {
    let cancelled = false

    getElevenLabsVoices()
      .then(result => {
        if (cancelled || !result.available) {
          return
        }

        setElevenLabsVoiceOptions(result.voices.map(voice => voice.voice_id))
        setElevenLabsVoiceLabels(Object.fromEntries(result.voices.map(voice => [voice.voice_id, voice.label])))
      })
      .catch(() => {
        if (!cancelled) {
          setElevenLabsVoiceOptions(null)
          setElevenLabsVoiceLabels({})
        }
      })

    return () => void (cancelled = true)
  }, [])

  useEffect(() => {
    if (!config || saveVersion === 0) {
      return
    }

    const v = saveVersion

    const t = window.setTimeout(() => {
      void (async () => {
        try {
          await savePlobiConfig(config)
          // Mirror the saved record into the shared cache so MCP/model surfaces
          // reflect the edit without their own refetch.
          setPlobiConfigCache(config)

          if (saveVersionRef.current === v) {
            onConfigSaved?.()
          }
        } catch (err) {
          if (saveVersionRef.current === v) {
            notifyError(err, c.autosaveFailed)
          }
        }
      })()
    }, 550)

    return () => window.clearTimeout(t)
    // eslint-disable-next-line react-hooks/exhaustive-deps -- copy is stable; avoid re-scheduling autosave on locale change
  }, [config, onConfigSaved, saveVersion])

  const updateConfig = (next: PlobiConfigRecord) => {
    saveVersionRef.current += 1
    setConfig(next)
    setSaveVersion(saveVersionRef.current)
  }

  // 设置屏那几段**从 slot 声明表派生**（用户 11-25 23:3x：设置屏＝第四个位置，
  // 一段＝一组配置字段）⇒ 插件加的那一段**自动出现**，用户关掉的那一段**真的不在**。
  const sections = useSettingsSections()

  const sectionFields = useMemo(() => {
    if (!schema) {
      return new Map<string, [string, ConfigFieldSchema][]>()
    }

    return new Map(
      sections.map(s => [s.id, (s.keys ?? []).flatMap(k => (schema[k] ? [[k, schema[k]] as [string, ConfigFieldSchema]] : []))])
    )
  }, [schema, sections])

  const fields = sectionFields.get(activeSectionId) ?? []
  // 只有「记忆与上下文」这一屏带分组（分组写在 slot 声明表的那一段里——宿主管它怎么分块）。
  const sectionGroups = sections.find(s => s.id === activeSectionId)?.groups

  // 拆成子屏的段：导航那一格已经把组名写在左栏，这一屏只管那一组的行（卡上不重复抬头）。
  const activeGroupDecl = activeGroup
    ? sectionGroups?.find(group => groupValue(group.titleKey) === activeGroup)
    : undefined

  // Deep-link target from the command palette (?field=<key>): scroll the row
  // into view and flash it, then drop the param so it doesn't re-fire.
  const [searchParams, setSearchParams] = useSearchParams()
  const targetField = searchParams.get('field')

  useEffect(() => {
    if (!targetField || !config || !schema) {
      return
    }

    const element = document.getElementById(`setting-field-${targetField}`)

    if (!element) {
      return
    }

    element.scrollIntoView({ behavior: 'smooth', block: 'center' })
    element.classList.add('setting-field-highlight')

    const timeout = window.setTimeout(() => element.classList.remove('setting-field-highlight'), 1600)

    setSearchParams(
      previous => {
        const next = new URLSearchParams(previous)
        next.delete('field')

        return next
      },
      { replace: true }
    )

    return () => window.clearTimeout(timeout)
  }, [config, schema, setSearchParams, targetField])

  function handleImport(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0]

    if (!file) {
      return
    }

    const reader = new FileReader()

    reader.onload = () => {
      try {
        updateConfig(JSON.parse(String(reader.result)))
        notify({ kind: 'success', title: c.imported, message: t.common.saving })
      } catch (err) {
        notifyError(err, c.invalidJson)
      }
    }

    reader.readAsText(file)
    e.target.value = ''
  }

  if (!config || !schema) {
    // A failed config/schema fetch must surface a retry, not spin forever.
    if ((configLoadFailed && !config) || (schemaFailed && !schema)) {
      return (
        <div className="flex h-full min-h-0 flex-1">
          <PanelEmpty
            action={
              <Button
                onClick={() => {
                  void refetchConfig()
                  void refetchSchema()
                }}
                size="sm"
              >
                {t.skills.refresh}
              </Button>
            }
            icon="error"
            title={c.failedLoad}
          />
        </div>
      )
    }

    // Model keeps its shape via a skeleton (its catalog fetch is the slow part);
    // other sections are quick config/schema reads, so a light loader is fine.
    if (sectionOverrideFor(activeSectionId)?.skeleton === 'model-settings') {
      return (
        <SettingsContent>
          <div className="mb-6">
            <ModelSettingsSkeleton />
          </div>
        </SettingsContent>
      )
    }

    return <LoadingState label={c.loading} />
  }

  const visibleFields = visibleFieldsForSection(activeSectionId, fields, config)

  /* 特殊行为全部来自覆盖表（`field-overrides.ts`）：这里是「kind → 组件」的映射，
     渲染层不再认键名。加一格：改表；加一屏：改表 + 这里多一个 kind。 */
  const renderExtra = (kind: FieldExtraKind | undefined, value: unknown): ReactNode => {
    switch (kind) {
      case 'memory-ledgers':
        return <MemoryLedgers />

      case 'memory-connect':
        return typeof value === 'string' && value ? <MemoryConnect provider={value} /> : null

      case 'memory-boundary':
        return <MemoryBoundary />

      default:
        return undefined
    }
  }

  const renderBelow = (kind: FieldBelowKind | undefined, value: unknown): ReactNode =>
    kind === 'memory-provider-panel' && typeof value === 'string' && value ? <ProviderConfigPanel provider={value} /> : null

  const renderFieldRow = ([key, field]: [string, ConfigFieldSchema]) => {
    const override = fieldOverrideFor(key)
    const value = getNested(config, key)

    return (
      <div className="scroll-mt-6 rounded-lg" id={`setting-field-${key}`} key={key}>
        <ConfigField
          descriptionExtra={renderExtra(override?.descriptionExtra, value)}
          enumOptions={
            override?.optionSource === 'elevenlabs-voices'
              ? enumOptionsFor(key, value, config, elevenLabsVoiceOptions ?? undefined)
              : // 后端注册表算出来的那几格（tts/stt 的 provider）：后端说它有哪些，
                // 桌面就渲染那些 —— 插件带来的 provider 自己出现在下拉里。没带
                // options_source 的键照旧走本地表（后端那份静态清单会过期）。
                field.options_source === 'registry'
                ? enumOptionsFor(key, value, config, (field.options ?? []).map(String))
                : enumOptionsFor(key, value, config)
          }
          onChange={next => updateConfig(setNested(config, key, next))}
          optionLabels={
            override?.optionLabelsFromRuntime
              ? elevenLabsVoiceLabels
              : field.options_source === 'registry'
                ? field.option_labels
                : undefined
          }
          schema={field}
          schemaKey={key}
          value={value}
        />
        {renderBelow(override?.below, value)}
      </div>
    )
  }

  /* 组下面挂着的**插件条目**（12-09：外脑＝「外部服务」里的一个官方插件）。
     插件能声明自己那几项字段，但宿主仍是画卡的那个人：标题是插件自己声明的名字，
     一块一张卡，和宿主那些组内卡片同一副样子。 */
  const renderBlockCards = (
    fields: [string, ConfigFieldSchema][],
    blocks: { id: string; title: string; labelKey?: string; keys: string[] }[] | undefined
  ) =>
    (blocks ?? []).map(block => {
      // 取行**从这一段的全部字段里**筛，不能从「宿主这一组那几行」里筛：插件那几项本来
      // 就不在宿主的 `group.keys` 里（它们在插件声明里），拿组内行去筛只会得到空数组。
      const picked = fields.filter(([key]) => block.keys.includes(key))

      if (picked.length === 0) {
        return null
      }

      // 标题先用插件声明的本地化键，取不到再退回它自己写的英文名。
      const title = (block.labelKey ? translatePath(t, block.labelKey) : '') || block.title

      return (
        <SettingsGroup key={block.id} title={title || undefined}>
          {picked.map(renderFieldRow)}
        </SettingsGroup>
      )
    })

  const body = (
    <>
      {/* 这一段是通用渲染器，七八个导航项共用一张壳；抬头也只写这一处：
          名字取 `settings.sections.<id>`（与左导航同一格同一个词），说明取
          `settings.pageIntros.<id>`（用户 12-07：有的屏写了"这一屏是什么"，有的没有）。 */}
      {sectionOverrideFor(activeSectionId)?.banner === 'model-settings' && (
        <div className="mb-6">
          <ModelSettings onMainModelChanged={onMainModelChanged} />
        </div>
      )}
      {visibleFields.length === 0 ? (
        <EmptyState description={c.emptyDesc} title={c.emptyTitle} />
      ) : activeGroupDecl ? (
        /* B9 拆过的段（现在是「记忆」那三组）：一组一屏，组名在左栏，卡上不再写一遍；
           组下面挂着的插件条目另起一张卡（外脑就在「外部服务」这一组里）。 */
        (() => {
          const rows = visibleFields.filter(([key]) => activeGroupDecl.keys.includes(key))

          return (
            <>
              {rows.length > 0 && <SettingsGroup>{rows.map(renderFieldRow)}</SettingsGroup>}
              {renderBlockCards(visibleFields, activeGroupDecl.blocks)}
            </>
          )
        })()
      ) : sectionGroups ? (
        /* 带分组的屏（现在只有「记忆与上下文」，见 constants 的 MEMORY_GROUPS）：
           每组一张卡、卡上只有一个组名，不补解释性小字（用户 11-17 15:5x 拍）。 */
        <>
          {sectionGroups.map(group => {
            const rows = visibleFields.filter(([key]) => group.keys.includes(key))

            if (rows.length === 0 && !group.blocks?.length) {
              return null
            }

            const title = translatePath(t, group.titleKey)

            return (
              <Fragment key={group.titleKey}>
                {rows.length > 0 && (
                  <SettingsGroup title={title || undefined}>{rows.map(renderFieldRow)}</SettingsGroup>
                )}
                {renderBlockCards(visibleFields, group.blocks)}
              </Fragment>
            )
          })}
        </>
      ) : (
        /* 一组一张卡（用户 11-02 拍「外壳 + 设置」）：这一屏是通用渲染器，好几个导航项共用，
           没有第二个组名可叫 ⇒ 卡不带抬头，行与行之间虚线分隔。 */
        <SettingsGroup>{visibleFields.map(renderFieldRow)}</SettingsGroup>
      )}
      <input
        accept=".json,application/json"
        className="hidden"
        onChange={handleImport}
        ref={importInputRef}
        type="file"
      />
    </>
  )

  // `embedded`：把这一段的字段当**别的屏里的一段**渲染（12-08：协作 › 客席 屏内的
  // 「委派底盘」就是这么进去的）。那时壳与抬头都由外面那一屏给，这里只交字段本体——
  // 一屏一个抬头，不许两行标题打架。
  if (embedded) {
    return body
  }

  return (
    <SettingsContent>
      <SettingsPageHeader
        description={translatePath(t, `settings.pageIntros.${activeSectionId}`) || undefined}
        title={
          // 被 `splitByGroups` 拆开的段，一屏就是一个组 ⇒ 抬头取组名（与左栏那一格同一个词），
          // 不拿段名盖在三屏上。
          (activeGroupDecl
            ? translatePath(t, activeGroupDecl.titleKey)
            : translatePath(t, `settings.sections.${activeSectionId}`)) || activeSectionId
        }
      />
      {body}
    </SettingsContent>
  )
}
