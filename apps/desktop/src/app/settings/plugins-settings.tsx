/**
 * 设置 → **插件**：已装插件**要什么能力**（深档机制第四刀 · 规格
 * ``Docs/specs/plugin-sandbox.md`` §2.4）。
 *
 * 形状**照设置屏那一族**：一组一张卡 ＋ 一行一能力（`ListRow`：左边一枚图标 ＋ 名字 ＋
 * 一句说明 ＋ 右边一枚开关）——**同形态的东西共用一个组件**，不另画一套。
 *
 * **用户同意的节奏**（用户 2026-11-28 14:1x 拍板）：**必需**的那几项**装上即同意**
 * （最小必需集）；**可选**的那几项**默认关**，要用户点一下头才放行；用户**撤销**过的
 * 立刻收回（改的是**放行**这一件事，不是卸载那个插件）。
 *
 * 机器细节（能力名原文、边界路径、域名白名单）**收进悬停提示**，行上只留人话。
 */

import { useCallback, useEffect, useMemo, useState } from 'react'

import { Codicon } from '@/components/ui/codicon'
import { Switch } from '@/components/ui/switch'
import { useI18n } from '@/i18n'
import { Box } from '@/lib/icons'
import {
  getPlobiPluginCapabilities,
  grantPlobiPluginCapability,
  type PluginCapabilityRow
} from '@/plobi'

import { EmptyState, ListRow, LoadingState, SectionHeading, SettingsContent, SettingsGroup } from './primitives'

/** 每项能力**一枚图标**（既有那套码字形，不新造）。 */
const CAPABILITY_ICONS: Record<string, string> = {
  'fs.read': 'file',
  'fs.write': 'edit',
  'net.fetch': 'globe',
  'config.read': 'settings-gear',
  'config.write': 'settings-gear',
  'model.invoke': 'sparkle',
  'tools.register': 'terminal',
  'ui.render': 'screen-full'
}

/** 这一行是「必需（装上即同意）」还是「可选（要点头）」。 */
type CapabilityKind = 'required' | 'optional'

function capabilitiesOf(plugin: PluginCapabilityRow): { name: string; kind: CapabilityKind }[] {
  return [
    ...plugin.permissions.map(name => ({ name, kind: 'required' as const })),
    ...plugin.optional_permissions.map(name => ({ name, kind: 'optional' as const }))
  ]
}

export function PluginsSettings() {
  const { t } = useI18n()
  const [plugins, setPlugins] = useState<PluginCapabilityRow[] | null>(null)
  const [error, setError] = useState('')

  const load = useCallback(() => {
    let cancelled = false

    getPlobiPluginCapabilities()
      .then(response => {
        if (!cancelled) {
          setPlugins(response.plugins ?? [])
        }
      })
      .catch(() => {
        if (!cancelled) {
          setError('load-failed')
          setPlugins([])
        }
      })

    return () => {
      cancelled = true
    }
  }, [])

  const reload = useCallback(() => {
    getPlobiPluginCapabilities()
      .then(response => setPlugins(response.plugins ?? []))
      .catch(() => setPlugins([]))
  }, [])

  // 首次进来拉一次（这一屏是宿主自己的一格，不跟着别人的数据走）。
  useEffect(() => load(), [load])

  const rows = useMemo(() => plugins ?? [], [plugins])

  /** 开关拨动 ⇒ 落盘（**这一下就是「用户点了一下」**）。 */
  const toggle = useCallback(
    (plugin: string, capability: string, granted: boolean) => {
      // 先改屏上（不等网络回来），失败再拉回真值。
      setPlugins(current =>
        (current ?? []).map(row =>
          row.key === plugin
            ? { ...row, granted: { ...row.granted, [capability]: granted } }
            : row
        )
      )

      grantPlobiPluginCapability(plugin, capability, granted).catch(() => {
        setError('save-failed')
        reload()
      })
    },
    [reload]
  )

  if (plugins === null) {
    return (
      <SettingsContent>
        <LoadingState label={t.settings.plugins.loading} />
      </SettingsContent>
    )
  }

  return (
    <SettingsContent>
      <SettingsGroup description={t.settings.plugins.description} title={t.settings.plugins.title}>
        {rows.length === 0 ? (
          <EmptyState description={t.settings.plugins.empty} title={t.settings.plugins.emptyTitle} />
        ) : null}
        {rows.map(plugin => {
          const capabilities = capabilitiesOf(plugin)

          return (
            <div key={plugin.key}>
              <SectionHeading
                icon={Box}
                meta={plugin.version || undefined}
                title={plugin.name || plugin.key}
              />
              {capabilities.map(capability => {
                const granted = plugin.granted[capability.name] === true
                const blocked = plugin.ungrantable.includes(capability.name)

                return (
                  <ListRow
                    action={
                      <Switch
                        checked={granted}
                        disabled={blocked}
                        onCheckedChange={next => toggle(plugin.key, capability.name, next)}
                      />
                    }
                    description={
                      blocked
                        ? t.settings.plugins.unbounded
                        : t.settings.plugins.capabilityDescriptions[capability.name]
                    }
                    icon={<Codicon name={CAPABILITY_ICONS[capability.name] ?? 'symbol-misc'} size="0.9rem" />}
                    key={capability.name}
                    title={t.settings.plugins.capabilityNames[capability.name] ?? capability.name}
                  />
                )
              })}
            </div>
          )
        })}
        {error ? <ListRow description={error} title={t.settings.plugins.failed} /> : null}
      </SettingsGroup>
    </SettingsContent>
  )
}
