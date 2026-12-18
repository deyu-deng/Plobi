import { useCallback, useEffect, useState } from 'react'

import { Button } from '@/components/ui/button'
import { CopyButton } from '@/components/ui/copy-button'
import { Input } from '@/components/ui/input'
import { Switch } from '@/components/ui/switch'
import { useI18n } from '@/i18n'
import { Plug, Trash2 } from '@/lib/icons'
import {
  type HandsetPairCodeResponse,
  listPairedHandsetDevices,
  type PairedHandsetDevice,
  revokeHandsetDevice,
  startHandsetDevicePairing
} from '@/plobi'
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
export function DevicesSettings({ view = 'all' }: { view?: 'all' | 'handsets' | 'peers' } = {}) {
  const { locale, t } = useI18n()
  const copy = t.settings.devices
  const isZh = typeof locale === 'string' ? locale.startsWith('zh') : copy.pair === '配对'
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

  // ── 手机 / 平板随身端配对（/api/pairing/*，6 位配对码）──
  const [handsets, setHandsets] = useState<PairedHandsetDevice[]>([])
  const [handsetBusy, setHandsetBusy] = useState(false)
  const [pairCode, setPairCode] = useState<HandsetPairCodeResponse | null>(null)
  const [handsetError, setHandsetError] = useState('')
  const [lockedUntil, setLockedUntil] = useState(0)

  // ── 对端机器手动添加（devices.pair RPC，支持无挂载目录时直接添加）──
  const [addOpen, setAddOpen] = useState(false)
  const [newName, setNewName] = useState('')
  const [newDeviceId, setNewDeviceId] = useState('')
  const [newHost, setNewHost] = useState('')
  const [newPort, setNewPort] = useState('22')
  const [newUser, setNewUser] = useState('')
  const [newToken, setNewToken] = useState('')
  const [addBusy, setAddBusy] = useState(false)

  const loadHandsets = useCallback(async () => {
    if (typeof window === 'undefined' || typeof window.plobiDesktop?.api !== 'function') {
      return
    }

    try {
      const payload = await listPairedHandsetDevices()

      setHandsets(payload.devices ?? [])
      setLockedUntil(payload.pairingLockedUntil ?? 0)
      setHandsetError('')
    } catch {
      // 随身端配对状态读失败时静默降级，不盖住对端机器列表。
    }
  }, [])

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
    void loadHandsets()
  }, [load, loadHandsets])

  const startHandsetConnect = useCallback(async () => {
    if (typeof window === 'undefined' || typeof window.plobiDesktop?.api !== 'function') {
      setHandsetError(isZh ? '桌面接口未就绪' : 'Desktop bridge unavailable')

      return
    }

    setHandsetBusy(true)
    setHandsetError('')

    try {
      const result = await startHandsetDevicePairing()

      setPairCode(result)
      await loadHandsets()
    } catch (err) {
      setHandsetError(err instanceof Error ? err.message : isZh ? '生成配对码失败' : 'Could not start pairing')
    } finally {
      setHandsetBusy(false)
    }
  }, [isZh, loadHandsets])

  const revokeHandset = useCallback(
    async (deviceId: string) => {
      if (typeof window === 'undefined' || typeof window.plobiDesktop?.api !== 'function') {
        return
      }

      setHandsetBusy(true)
      setHandsetError('')

      try {
        await revokeHandsetDevice(deviceId)
        await loadHandsets()
      } catch (err) {
        setHandsetError(err instanceof Error ? err.message : isZh ? '断开设备失败' : 'Could not revoke device')
      } finally {
        setHandsetBusy(false)
      }
    },
    [isZh, loadHandsets]
  )

  const addPeerDevice = useCallback(async () => {
    const trimmedName = newName.trim()
    const trimmedHost = newHost.trim()

    const derivedId =
      newDeviceId.trim() ||
      trimmedName
        .toLowerCase()
        .replace(/[^a-z0-9_-]+/g, '-')
        .replace(/^-+|-+$/g, '') ||
      trimmedHost

    if (!derivedId) {
      return
    }

    setAddBusy(true)

    try {
      const parsedPort = Number.parseInt(newPort.trim(), 10)

      const result = await gatewayRequester<{ device: PeerDevice; pairing_token?: string }>('devices.pair', {
        device_id: derivedId,
        host: trimmedHost,
        name: trimmedName || derivedId,
        port: Number.isFinite(parsedPort) && parsedPort > 0 ? parsedPort : 22,
        user: newUser.trim(),
        ...(newToken.trim() ? { token: newToken.trim() } : {})
      })

      setIssued(result.pairing_token ? { deviceId: derivedId, token: result.pairing_token } : null)
      setNewName('')
      setNewDeviceId('')
      setNewHost('')
      setNewPort('22')
      setNewUser('')
      setNewToken('')
      setAddOpen(false)
      setFailed(false)
      await load()
    } catch {
      setFailed(true)
    } finally {
      setAddBusy(false)
    }
  }, [load, newDeviceId, newHost, newName, newPort, newToken, newUser])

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

      {view !== 'peers' ? (
      <SettingsGroup
        action={
          <Button
            disabled={handsetBusy}
            onClick={() => void startHandsetConnect()}
            size="sm"
            type="button"
            variant="outline"
          >
            <Plug aria-hidden size={14} stroke={1.75} />
            {isZh ? '连接新设备' : 'Connect device'}
          </Button>
        }
        description={
          isZh
            ? '通过 6 位配对码连接手机或平板等随身客户端；每个设备拥有独立令牌，可随时断开。'
            : 'Pair a phone or tablet with a one-time 6-digit code; each companion device has its own revocable token.'
        }
        title={isZh ? '随身设备' : 'Companion devices'}
      >
        {pairCode ? (
          <ListRow
            action={
              <div className="flex items-center gap-2">
                <CopyButton appearance="icon" text={pairCode.code} />
                <Button
                  disabled={handsetBusy}
                  onClick={() => void startHandsetConnect()}
                  size="sm"
                  type="button"
                  variant="ghost"
                >
                  {isZh ? '重新生成' : 'Regenerate'}
                </Button>
              </div>
            }
            description={
              isZh
                ? `请在设备端输入以上 6 位配对码，有效至 ${new Date(pairCode.expiresAt * 1000).toLocaleTimeString()}（仅可用一次）。`
                : `Enter this 6-digit code on your device before ${new Date(pairCode.expiresAt * 1000).toLocaleTimeString()} (single use).`
            }
            title={
              <span className="font-mono text-base font-semibold tracking-[0.22em]" data-testid="handset-pair-code">
                {pairCode.code}
              </span>
            }
          />
        ) : null}

        {lockedUntil * 1000 > Date.now() ? (
          <div className="py-2.5 text-[length:var(--conversation-caption-font-size)] text-destructive">
            {isZh
              ? `连续输错次数过多，配对已锁定至 ${new Date(lockedUntil * 1000).toLocaleTimeString()}。`
              : `Pairing is temporarily locked until ${new Date(lockedUntil * 1000).toLocaleTimeString()}.`}
          </div>
        ) : null}

        {handsetError ? (
          <div className="py-2.5 text-[length:var(--conversation-caption-font-size)] text-destructive">{handsetError}</div>
        ) : null}

        {handsets.length === 0 ? (
          <EmptyState
            description={
              isZh
                ? '点击右上角「连接新设备」生成 6 位配对码，在随身端填入桌面地址与配对码即可连入。'
                : 'Click "Connect device" to generate a 6-digit code and pair a companion device.'
            }
            title={isZh ? '还没有已配对的随身设备' : 'No companion devices paired yet'}
          />
        ) : (
          handsets.map(item => (
            <ListRow
              action={
                <Button
                  aria-label={`${isZh ? '断开' : 'Revoke'} ${item.name || item.deviceId}`}
                  disabled={handsetBusy}
                  onClick={() => void revokeHandset(item.deviceId)}
                  size="sm"
                  type="button"
                  variant="ghost"
                >
                  <Trash2 aria-hidden size={14} stroke={1.75} />
                  {isZh ? '断开' : 'Revoke'}
                </Button>
              }
              description={[
                item.pairedAt > 0
                  ? `${isZh ? '配对于' : 'Paired'} ${new Date(item.pairedAt * 1000).toLocaleString()}`
                  : '',
                item.lastSeenAt > 0
                  ? copy.lastSeen(new Date(item.lastSeenAt * 1000).toLocaleString())
                  : copy.neverSeen
              ]
                .filter(Boolean)
                .join(' · ')}
              hint={item.deviceId}
              key={item.deviceId}
              title={item.name || item.deviceId}
            />
          ))
        )}
      </SettingsGroup>
      ) : null}

      {view !== 'handsets' ? (
      <SettingsGroup
        action={
          <Button
            onClick={() => setAddOpen(open => !open)}
            size="sm"
            type="button"
            variant="outline"
          >
            <Plug aria-hidden size={14} stroke={1.75} />
            {addOpen ? (isZh ? '取消' : 'Cancel') : isZh ? '连接设备' : 'Connect device'}
          </Button>
        }
        title={copy.title}
      >
        {addOpen ? (
          <div className="flex flex-col gap-2.5 py-3.5" data-testid="add-peer-device-form">
            <div className="grid gap-2 sm:grid-cols-2">
              <Input
                aria-label={isZh ? '设备名称' : 'Device name'}
                onChange={event => setNewName(event.target.value)}
                placeholder={isZh ? '设备名称（如 Studio）' : 'Device name (e.g. Studio)'}
                value={newName}
              />
              <Input
                aria-label={isZh ? '设备 ID（可选）' : 'Device ID (optional)'}
                onChange={event => setNewDeviceId(event.target.value)}
                placeholder={isZh ? '设备 ID（留空自动生成）' : 'Device ID (auto if blank)'}
                value={newDeviceId}
              />
              <Input
                aria-label={isZh ? '主机地址' : 'Host'}
                onChange={event => setNewHost(event.target.value)}
                placeholder={isZh ? '主机地址（如 10.0.0.9）' : 'Host (e.g. 10.0.0.9)'}
                value={newHost}
              />
              <div className="grid grid-cols-[1fr_5.5rem] gap-2">
                <Input
                  aria-label={isZh ? '用户名' : 'User'}
                  onChange={event => setNewUser(event.target.value)}
                  placeholder={isZh ? 'SSH 用户名（可选）' : 'User (optional)'}
                  value={newUser}
                />
                <Input
                  aria-label={isZh ? '端口' : 'Port'}
                  onChange={event => setNewPort(event.target.value)}
                  placeholder="22"
                  value={newPort}
                />
              </div>
            </div>
            <div className="flex items-center gap-2">
              <Input
                aria-label={copy.tokenInput}
                onChange={event => setNewToken(event.target.value)}
                placeholder={copy.tokenInputPlaceholder}
                value={newToken}
              />
              <Button
                disabled={addBusy || (!newName.trim() && !newDeviceId.trim() && !newHost.trim())}
                onClick={() => void addPeerDevice()}
                size="sm"
                type="button"
              >
                {addBusy ? copy.pairing : copy.pair}
              </Button>
            </div>
          </div>
        ) : null}
        {devices.length === 0 ? (
          <div className="flex flex-col items-center pb-6">
            <EmptyState className="min-h-36" description={copy.emptyHint} title={failed ? copy.loadFailed : copy.empty} />
            {!addOpen && !failed ? (
              <Button onClick={() => setAddOpen(true)} size="sm" type="button" variant="outline">
                <Plug aria-hidden size={14} stroke={1.75} />
                {isZh ? '连接设备' : 'Connect device'}
              </Button>
            ) : null}
          </div>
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
      ) : null}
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
