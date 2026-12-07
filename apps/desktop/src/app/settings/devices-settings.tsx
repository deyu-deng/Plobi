import { useCallback, useEffect, useState } from 'react'

import { Button } from '@/components/ui/button'
import { Switch } from '@/components/ui/switch'
import { useI18n } from '@/i18n'
import type { DevicesPayload, PeerDevice } from '@/types/plobi'

import { gatewayRequester } from './magpie-import-row'
import {
  EmptyState,
  ListRow,
  LoadingState,
  Pill,
  SettingsContent,
  SettingsGroup,
  SettingsPageHeader
} from './primitives'

/**
 * 连接章的「设备」格（用户 12-07：「连接下面加个设备，用来配对、统一管理连接的设备」）。
 *
 * 这一格**不新增任何后端语义**：四只现成的手正好对着这个面板要做的四件事——
 * `devices.list`（谁在这台机器上、配对没有、授了哪几类）、`devices.pair`（配对，
 * 令牌只回一次）、`devices.set_scopes`（改授权范围）、`devices.sync`（一次来回）。
 * 这里只做前三个的入口：同步是链路两端都在的时候才有的动作，网页设置页没有对端，
 * 硬塞一个按钮只会得到一句「未知设备」。
 *
 * 两条口径：
 * ① **令牌只显示这一次**。`devices.pair` 只存指纹，返回的明文不许留在任何状态里过夜
 *    —— 认领之后就把整行摆出来，同时说清楚关掉就没了；
 * ② **未配对的设备也能看见**。挂载目录会被后端收成骨架设备（`paired === false`），
 *    那正是「它连得上，但还没同意」的状态，比藏起来更有用。
 */
export function DevicesSettings() {
  const { t } = useI18n()
  const copy = t.settings.devices
  const [devices, setDevices] = useState<PeerDevice[] | null>(null)
  const [scopes, setScopes] = useState<readonly string[]>([])
  const [failed, setFailed] = useState(false)
  const [busyId, setBusyId] = useState<string | null>(null)
  const [issued, setIssued] = useState<{ deviceId: string; token: string } | null>(null)

  const load = useCallback(async () => {
    try {
      const payload = await gatewayRequester<DevicesPayload>('devices.list')

      setDevices(payload.devices ?? [])
      setScopes(payload.scopes ?? [])
      setFailed(false)
    } catch {
      setFailed(true)
      setDevices([])
    }
  }, [])

  useEffect(() => {
    void load()
  }, [load])

  const pair = useCallback(
    async (device: PeerDevice) => {
      setBusyId(device.device_id)

      try {
        const result = await gatewayRequester<{ device: PeerDevice; pairing_token?: string }>('devices.pair', {
          device_id: device.device_id,
          host: device.host,
          name: device.name,
          platform: device.platform,
          port: device.port,
          user: device.user
        })

        // `pairing_token` 只有后端刚铸的时候才有；已有令牌的设备不重铸（也不回显）。
        setIssued(result.pairing_token ? { deviceId: device.device_id, token: result.pairing_token } : null)
        setFailed(false)
        await load()
      } catch {
        setFailed(true)
      } finally {
        setBusyId(null)
      }
    },
    [load]
  )

  const toggleScope = useCallback(
    async (device: PeerDevice, scope: string, on: boolean) => {
      setBusyId(device.device_id)

      try {
        await gatewayRequester('devices.set_scopes', { device_id: device.device_id, scopes: { [scope]: on } })
        setFailed(false)
        await load()
      } catch {
        setFailed(true)
      } finally {
        setBusyId(null)
      }
    },
    [load]
  )

  const scopeName = (scope: string) =>
    scope === 'agent_config'
      ? copy.scopeAgentConfig
      : scope === 'chat_history'
      ? copy.scopeChatHistory
      : scope === 'memory_summary'
      ? copy.scopeMemorySummary
      : scope

  const lastSeen = (device: PeerDevice) =>
    device.last_seen_at > 0 ? copy.lastSeen(new Date(device.last_seen_at * 1000).toLocaleString()) : copy.neverSeen

  if (devices === null) {
    return (
      <SettingsContent>
        <LoadingState label={t.common.loading} />
      </SettingsContent>
    )
  }

  return (
    <SettingsContent>
      {/* 12-07 起设置里每一格顶部都是同一种抬头：屏名对齐左导航（「设备」），
          那句说明（"配过对的设备可以互相同步…"）从组抬头搬上来，只写一遍。 */}
      <SettingsPageHeader description={copy.description} title={t.settings.nav.devices} />
      <SettingsGroup title={copy.title}>
        {devices.length === 0 ? (
          <EmptyState description={copy.emptyHint} title={failed ? copy.loadFailed : copy.empty} />
        ) : (
          devices.map((device) => {
            const id = device.device_id
            const name = device.name || id
            const scopesOfDevice = device.scopes ?? {}

            return (
              <ListRow
                action={
                  device.paired ? (
                    <Pill tone="primary">{copy.paired}</Pill>
                  ) : (
                    <Button
                      disabled={busyId === id}
                      onClick={() => void pair(device)}
                      size="sm"
                      type="button"
                      variant="outline"
                    >
                      {busyId === id ? copy.pairing : copy.pair}
                    </Button>
                  )
                }
                below={
                  <>
                    {device.paired ? (
                      <div className="mt-2">
                        <div className="text-[length:var(--conversation-caption-font-size)] text-(--ui-text-tertiary)">
                          {copy.scopesTitle}
                        </div>
                        <div className="mt-1 flex flex-col gap-1">
                          {(scopes.length > 0 ? scopes : Object.keys(scopesOfDevice)).map((scope) => (
                            <label className="flex items-center justify-between gap-3" key={scope}>
                              <span className="text-[length:var(--conversation-caption-font-size)]">
                                {scopeName(scope)}
                              </span>
                              <Switch
                                checked={Boolean(scopesOfDevice[scope])}
                                disabled={busyId === id}
                                onCheckedChange={(on) => void toggleScope(device, scope, on)}
                              />
                            </label>
                          ))}
                        </div>
                        <div className="mt-1 text-[length:var(--conversation-caption-font-size)] text-(--ui-text-tertiary)">
                          {copy.scopesHint}
                        </div>
                      </div>
                    ) : null}
                    {issued?.deviceId === id ? (
                      <div className="mt-2">
                        <div className="text-[length:var(--conversation-caption-font-size)] font-medium">
                          {copy.tokenTitle}
                        </div>
                        <div className="mt-1 break-all rounded-md bg-(--ui-bg-tertiary) px-2 py-1 font-mono text-[0.7rem]">
                          {issued.token}
                        </div>
                        <div className="mt-1 text-[length:var(--conversation-caption-font-size)] text-(--ui-text-tertiary)">
                          {copy.tokenHint}
                        </div>
                      </div>
                    ) : null}
                  </>
                }
                description={[device.platform, `${device.host || '—'}:${device.port}`, lastSeen(device)]
                  .filter(Boolean)
                  .join(' · ')}
                hint={device.token_fingerprint ? device.token_fingerprint : undefined}
                key={id}
                title={
                  <span className="flex items-center gap-2">
                    <span className="truncate">{name}</span>
                    {device.paired ? null : <Pill>{copy.unpaired}</Pill>}
                  </span>
                }
              />
            )
          })
        )}
      </SettingsGroup>
      {failed && devices.length > 0 ? (
        <div className="mt-3 flex items-center gap-3 px-1">
          <span className="text-[length:var(--conversation-caption-font-size)] text-destructive">
            {copy.actionFailed}
          </span>
          <Button onClick={() => void load()} size="sm" type="button" variant="ghost">
            {copy.retry}
          </Button>
        </div>
      ) : null}
    </SettingsContent>
  )
}
