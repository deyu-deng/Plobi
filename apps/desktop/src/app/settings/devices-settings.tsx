import { useCallback, useEffect, useState } from 'react'

import { Button } from '@/components/ui/button'
import { CopyButton } from '@/components/ui/copy-button'
import { Input } from '@/components/ui/input'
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
 * 四只都给入口；同步只挂在**已配对**那几行上：未配对的骨架设备没有对端账本可折，
 * 按钮摆上去也只会换回一句「未知设备」。
 *
 * 三条口径：
 * ① **令牌只显示这一次**。`devices.pair` 只存指纹，返回的明文不许留在任何状态里过夜
 *    —— 认领之后就把整行摆出来（旁边给一个复制），同时说清楚关掉就没了；
 * ② **配对是双向的**。对端先铸好令牌、这边去认领，与这边铸一枚给对端，是同一只 RPC
 *    的两种走法：输入框留空＝现铸，填了＝认领（12-08 补）；
 * ③ **未配对的设备也能看见**。挂载目录会被后端收成骨架设备（`paired === false`），
 *    那正是「它连得上，但还没同意」的状态，比藏起来更有用。
 */
export function DevicesSettings() {
  const { t } = useI18n()
  const copy = t.settings.devices
  const [devices, setDevices] = useState<PeerDevice[] | null>(null)
  const [scopes, setScopes] = useState<readonly string[]>([])
  const [failed, setFailed] = useState(false)
  const [busyId, setBusyId] = useState<string | null>(null)
  const [busyKind, setBusyKind] = useState<'pair' | 'scopes' | 'sync' | null>(null)
  const [issued, setIssued] = useState<{ deviceId: string; token: string } | null>(null)
  // 12-08：配对是双向的。原来只有「铸一枚给对方」这一半，对端先铸好令牌再拿过来认领没地方填，
  // 屏上就永远只有一根单向管子。这里按设备收一颗令牌：留空＝铸，填了＝认领。
  const [tokens, setTokens] = useState<Record<string, string>>({})
  const [notice, setNotice] = useState<{ deviceId: string; text: string } | null>(null)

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
      setBusyKind('pair')
      setNotice(null)

      try {
        const result = await gatewayRequester<{ device: PeerDevice; pairing_token?: string }>('devices.pair', {
          device_id: device.device_id,
          host: device.host,
          name: device.name,
          platform: device.platform,
          port: device.port,
          user: device.user,
          // 空串等于「没给令牌」，后端据此现铸一枚；给了令牌就是对端铸的那枚，直接认领。
          ...(tokens[device.device_id]?.trim() ? { token: tokens[device.device_id].trim() } : {})
        })

        // `pairing_token` 只有后端刚铸的时候才有；已有令牌的设备不重铸（也不回显）。
        setIssued(result.pairing_token ? { deviceId: device.device_id, token: result.pairing_token } : null)
        // 认领成功就把输入框清掉：那颗令牌已经写进指纹，留着只会让人以为还要再点一次。
        setTokens((prev) => ({ ...prev, [device.device_id]: '' }))
        setFailed(false)
        await load()
      } catch {
        setFailed(true)
      } finally {
        setBusyId(null)
        setBusyKind(null)
      }
    },
    [load, tokens]
  )

  const toggleScope = useCallback(
    async (device: PeerDevice, scope: string, on: boolean) => {
      setBusyId(device.device_id)
      setBusyKind('scopes')

      try {
        await gatewayRequester('devices.set_scopes', { device_id: device.device_id, scopes: { [scope]: on } })
        setFailed(false)
        await load()
      } catch {
        setFailed(true)
      } finally {
        setBusyId(null)
        setBusyKind(null)
      }
    },
    [load]
  )

  /**
   * 同步一次（`devices.sync`）：把对端镜像里的配置条目折进来，同时把我们这边还回去。
   * 动作止于账本，不搬对话与记忆原文 —— 那两类各有自己的范围开关管着。
   */
  const syncNow = useCallback(
    async (device: PeerDevice) => {
      setBusyId(device.device_id)
      setBusyKind('sync')
      setNotice(null)

      try {
        await gatewayRequester('devices.sync', { device_id: device.device_id })
        setFailed(false)
        setNotice({ deviceId: device.device_id, text: copy.synced })
        await load()
      } catch {
        setFailed(true)
      } finally {
        setBusyId(null)
        setBusyKind(null)
      }
    },
    [copy.synced, load]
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
                    <div className="flex items-center gap-2">
                      <Pill tone="primary">{copy.paired}</Pill>
                      <Button
                        disabled={busyId === id}
                        onClick={() => void syncNow(device)}
                        size="sm"
                        type="button"
                        variant="ghost"
                      >
                        {busyId === id && busyKind === 'sync' ? copy.syncing : copy.sync}
                      </Button>
                    </div>
                  ) : (
                    <Button
                      disabled={busyId === id}
                      onClick={() => void pair(device)}
                      size="sm"
                      type="button"
                      variant="outline"
                    >
                      {busyId === id && busyKind === 'pair' ? copy.pairing : copy.pair}
                    </Button>
                  )
                }
                below={
                  <>
                    {device.paired ? null : (
                      <div className="mt-2">
                        <div className="text-[length:var(--conversation-caption-font-size)] font-medium">{copy.tokenInput}</div>
                        <div className="mt-1">
                          <Input
                            aria-label={copy.tokenInput}
                            onChange={(event) => setTokens((prev) => ({ ...prev, [id]: event.target.value }))}
                            placeholder={copy.tokenInputPlaceholder}
                            value={tokens[id] ?? ''}
                          />
                        </div>
                        <div className="mt-1 text-[length:var(--conversation-caption-font-size)] text-(--ui-text-tertiary)">{copy.tokenInputHint}</div>
                      </div>
                    )}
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
                        <div className="mt-1 flex items-start gap-2 rounded-md bg-(--ui-bg-tertiary) px-2 py-1">
                          <div className="break-all font-mono text-[0.7rem]">{issued.token}</div>
                          <CopyButton appearance="icon" className="ml-auto shrink-0" text={issued.token} />
                        </div>
                        <div className="mt-1 text-[length:var(--conversation-caption-font-size)] text-(--ui-text-tertiary)">
                          {copy.tokenHint}
                        </div>
                      </div>
                    ) : null}
                    {notice?.deviceId === id ? (
                      <div className="mt-1 text-[length:var(--conversation-caption-font-size)] text-(--ui-text-secondary)">{notice.text}</div>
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
