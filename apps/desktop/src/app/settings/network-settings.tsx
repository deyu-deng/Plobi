import { useEffect, useState } from 'react'

import { useSlotRegistry } from '@/app/shell/slot-registry-context'
import { Button } from '@/components/ui/button'
import { DisclosureCaret } from '@/components/ui/disclosure-caret'
import { Input } from '@/components/ui/input'
import { useI18n } from '@/i18n'
import { Check, Globe, Plus, Route, X } from '@/lib/icons'
import {
  generateNetworkPac,
  getNetworkEgress,
  getNetworkProxy,
  getNetworkStatus,
  getNetworkSubscription,
  importNetworkPool,
  importNetworkSubscription,
  saveNetworkEgress,
  saveNetworkProxy
} from '@/plobi'
import type {
  HostProxyMode,
  HostProxyRule,
  NetworkEgressBlock,
  NetworkEgressRecord,
  NetworkSection,
  NetworkStatus
} from '@/types/plobi'

import { NetworkStatusHeader } from './network-status-header'
import { ListRow, SettingsContent, SettingsGroup, SettingsPageHeader } from './primitives'

const CAPTION = 'text-[length:var(--conversation-caption-font-size)] text-(--ui-text-tertiary)'

interface RuleRow {
  match: string
  via: string
}

interface ExitRow {
  name: string
  url: string
}

/**
 * One engine-side member. A credential is **never a value in this row** — the field holds the
 * name of the environment variable that holds it (`password_env` / `uuid_env`), so no cleartext
 * ever round-trips through a settings pane, an HTTP body or a screenshot (纸 §23: 凭据只以 `*_env`
 * 名字进表，值在编译器发射时读环境).
 */
interface NodeRow {
  cred: string
  credKey: string
  name: string
  port: string
  raw: Record<string, unknown>
  server: string
  type: string
}

interface GroupRow {
  include: string
  name: string
  raw: Record<string, unknown>
  type: string
}

const CRED_FIELD: Record<string, string> = {
  http: 'password_env',
  https: 'password_env',
  hysteria2: 'password_env',
  shadowsocks: 'password_env',
  socks5: 'password_env',
  socks5h: 'password_env',
  ss: 'password_env',
  trojan: 'password_env',
  tuic: 'password_env',
  vless: 'uuid_env',
  vmess: 'uuid_env'
}

function toRuleRows(record: NetworkEgressRecord | null): RuleRow[] {
  return (record?.network?.egress?.rules ?? []).map((rule) => ({ match: rule.match, via: rule.via }))
}

function toExitRows(record: NetworkEgressRecord | null): ExitRow[] {
  return Object.entries(record?.network?.egress?.proxies ?? {}).map(([name, entry]) => ({
    name,
    url: entry?.url ?? ''
  }))
}

/** 合并而不是覆盖：同名以进来那份为准（订阅更新就是更新），不同名的手写条目保留。 */
export function mergeByName<T extends { name: string }>(current: T[], incoming: T[]): T[] {
  const byName = new Map<string, T>()

  for (const row of current) {
    byName.set(row.name.trim(), row)
  }

  for (const row of incoming) {
    byName.set(row.name.trim(), row)
  }

  return [...byName.values()].filter((row) => row.name.trim())
}

export function toNodeRows(record: NetworkEgressRecord | null): NodeRow[] {
  return Object.entries(record?.network?.egress?.nodes ?? {}).map(([name, entry]) => {
    const raw = { ...((entry ?? {}) as Record<string, unknown>) }
    const type = String(raw.type ?? 'ss')
    const credKey = CRED_FIELD[type.toLowerCase()] ?? ''

    return {
      cred: credKey ? String(raw[credKey] ?? '') : '',
      credKey,
      name,
      port: raw.port === undefined ? '' : String(raw.port),
      raw,
      server: String(raw.server ?? ''),
      type
    }
  })
}

export function toGroupRows(record: NetworkEgressRecord | null): GroupRow[] {
  return Object.entries(record?.network?.egress?.groups ?? {}).map(([name, entry]) => ({
    include: Array.isArray(entry?.include) ? entry.include.join(', ') : String(entry?.include ?? ''),
    name,
    raw: { ...(entry ?? {}) },
    type: entry?.type ?? 'url-test'
  }))
}

/** Rebuild the `network:` section from the two editable lists. */
export function buildSection(
  exits: ExitRow[],
  rules: RuleRow[],
  nodes: NodeRow[],
  groups: GroupRow[],
  source: NetworkEgressRecord | null
): NetworkSection {
  const proxies = Object.fromEntries(
    exits.filter((exit) => exit.name.trim() && exit.url.trim()).map((exit) => [exit.name.trim(), { url: exit.url.trim() }])
  )

  const keptRules = rules
    .filter((rule) => rule.match.trim())
    .map((rule) => ({ match: rule.match.trim(), via: rule.via.trim() || 'direct' }))

  const egress = source?.network?.egress ?? {}

  const nodesBlock = Object.fromEntries(
    nodes
      .filter((node) => node.name.trim())
      .map((node) => {
        const entry: Record<string, unknown> = { ...node.raw, type: node.type }

        if (node.server.trim()) {
          entry.server = node.server.trim()
        }

        if (node.port.trim()) {
          entry.port = Number(node.port.trim())
        }

        if (node.credKey) {
          for (const secret of ['password', 'uuid', 'username', 'tls-alpn', 'client_id']) {
            delete entry[secret]
          }

          if (node.cred.trim()) {
            entry[node.credKey] = node.cred.trim()
          }
        }

        return [node.name.trim(), entry]
      })
  )

  const groupsBlock = Object.fromEntries(
    groups
      .filter((group) => group.name.trim())
      .map((group) => {
        const listed = group.include.split(',').map((name) => name.trim()).filter(Boolean)

        const entry: Record<string, unknown> = {
          ...group.raw,
          include: group.include.trim() === '*' ? '*' : listed,
          type: group.type
        }

        return [group.name.trim(), entry]
      })
  )

  const carried = Object.fromEntries(
    Object.entries(egress).filter(
      ([key]) => key !== 'proxies' && key !== 'rules' && key !== 'nodes' && key !== 'groups'
    )
  ) as NetworkEgressBlock

  return {
    ...(source?.network?.force_ipv4 === undefined ? {} : { force_ipv4: source.network.force_ipv4 }),
    egress: {
      ...carried,
      ...(Object.keys(proxies).length ? { proxies } : {}),
      ...(Object.keys(nodesBlock).length ? { nodes: nodesBlock } : {}),
      ...(Object.keys(groupsBlock).length ? { groups: groupsBlock } : {}),
      ...(keptRules.length ? { rules: keptRules } : {})
    }
  }
}

export interface EngineAnswer {
  state: string
  detail: string
  probe?: string
}

export function appliedNote(engineLabel: string, engine?: EngineAnswer): string {
  if (!engine) {
    return ''
  }

  return `${engineLabel}: ${engine.state} — ${engine.detail}${engine.probe ? ` (${engine.probe})` : ''}`
}

/**
 * 网络设置：
 * - 上方始终保留宿主轻量「网络代理」卡片（直连 / 跟随系统 / 手动 + 按域名轻分流）；
 * - 下方仅在官方出口驱动插件（`plugins/egress-driver`）启用时挂载代理池、订阅与分流编辑卡片，
 *   插件停用时宿主零残留。
 */
export function NetworkSettings() {
  const { t } = useI18n()
  const copy = t.settings.network
  const slotRegistry = useSlotRegistry()
  const vpnEnabled = slotRegistry.contentFor('sidebar', 'bottom', 'egress') !== undefined

  // Host Proxy state
  const [proxyMode, setProxyMode] = useState<HostProxyMode>('system')
  const [proxyUrl, setProxyUrl] = useState('')
  const [noProxy, setNoProxy] = useState('')
  const [hostRules, setHostRules] = useState<HostProxyRule[]>([])
  const [systemProxyDetected, setSystemProxyDetected] = useState<string | null>(null)
  const [routingOpen, setRoutingOpen] = useState(false)
  const [proxySaving, setProxySaving] = useState(false)
  const [proxySaved, setProxySaved] = useState(false)
  const [proxyError, setProxyError] = useState('')

  // Egress Driver Plugin state (loaded & rendered only when plugins/egress-driver is enabled)
  const [record, setRecord] = useState<NetworkEgressRecord | null>(null)
  const [status, setStatus] = useState<NetworkStatus | null>(null)
  const [exits, setExits] = useState<ExitRow[]>([])
  const [rules, setRules] = useState<RuleRow[]>([])
  const [nodes, setNodes] = useState<NodeRow[]>([])
  const [groups, setGroups] = useState<GroupRow[]>([])
  const [poolPath, setPoolPath] = useState('')
  const [subUrl, setSubUrl] = useState('')
  const [pasted, setPasted] = useState('')
  const [savedLink, setSavedLink] = useState(false)
  const [poolNotes, setPoolNotes] = useState<string[]>([])
  const [importing, setImporting] = useState(false)
  const [error, setError] = useState('')
  const [saved, setSaved] = useState(false)
  const [applied, setApplied] = useState('')
  const [saving, setSaving] = useState(false)
  const [loaded, setLoaded] = useState(false)
  const [pacGenerating, setPacGenerating] = useState(false)
  const [pacNote, setPacNote] = useState('')
  const [pacError, setPacError] = useState('')

  const loadHostProxy = async () => {
    if (typeof getNetworkProxy !== 'function') {
      return
    }

    const fetched = await getNetworkProxy()
    setProxyMode(fetched.mode ?? 'system')
    setProxyUrl(fetched.url ?? '')
    setNoProxy(fetched.no_proxy ?? '')
    setHostRules(Array.isArray(fetched.rules) ? fetched.rules : [])
    setSystemProxyDetected(fetched.system_proxy ?? null)
  }

  const persistHostProxy = async (next: {
    mode: HostProxyMode
    url?: string
    no_proxy?: string
    rules?: HostProxyRule[]
  }) => {
    if (typeof saveNetworkProxy !== 'function') {
      return
    }

    setProxySaving(true)
    setProxyError('')
    setProxySaved(false)

    try {
      const cleanedRules = (next.rules ?? hostRules)
        .map((rule) => ({ pattern: rule.pattern.trim(), action: rule.action.trim() || 'direct' }))
        .filter((rule) => rule.pattern.length > 0)

      const res = await saveNetworkProxy({
        mode: next.mode,
        url: next.url ?? proxyUrl,
        no_proxy: next.no_proxy ?? noProxy,
        rules: cleanedRules
      })

      setProxyMode(res.proxy.mode)
      setProxyUrl(res.proxy.url ?? '')
      setNoProxy(res.proxy.no_proxy ?? '')
      setHostRules(res.proxy.rules ?? cleanedRules)
      setSystemProxyDetected(res.proxy.system_proxy ?? null)
      setProxySaved(true)
    } catch (cause: unknown) {
      setProxyError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setProxySaving(false)
    }
  }

  const loadEgress = async () => {
    const fetched = await getNetworkEgress()
    setRecord(fetched)
    setExits(toExitRows(fetched))
    setRules(toRuleRows(fetched))
    setNodes(toNodeRows(fetched))
    setGroups(toGroupRows(fetched))
    setLoaded(true)
  }

  useEffect(() => {
    let alive = true
    loadHostProxy().catch((cause: unknown) => alive && setProxyError(String(cause)))

    const onAppStateChanged = () => {
      loadHostProxy().catch(() => {})
    }

    if (typeof window !== 'undefined') {
      window.addEventListener('plobi:app-state-changed', onAppStateChanged)
    }

    if (vpnEnabled) {
      loadEgress().catch((cause: unknown) => alive && setError(String(cause)))
      getNetworkStatus()
        .then((next) => alive && setStatus(next))
        .catch(() => {})
      getNetworkSubscription()
        .then((next) => alive && setSavedLink(Boolean(next.saved)))
        .catch(() => {})
    }

    return () => {
      alive = false

      if (typeof window !== 'undefined') {
        window.removeEventListener('plobi:app-state-changed', onAppStateChanged)
      }
    }
  }, [vpnEnabled])

  const saveEgress = async () => {
    setSaving(true)
    setError('')
    setApplied('')

    try {
      const result = await saveNetworkEgress(buildSection(exits, rules, nodes, groups, record))
      setSaved(true)
      setApplied(appliedNote(copy.engine, result.engine))
      await loadEgress()
      setStatus(await getNetworkStatus())
    } catch (cause: unknown) {
      setError(cause instanceof Error ? cause.message : String(cause))
      setSaved(false)
    } finally {
      setSaving(false)
    }
  }

  const handleGeneratePac = async () => {
    setPacGenerating(true)
    setPacNote('')
    setPacError('')

    try {
      const result = await generateNetworkPac({
        rules: rules
          .filter((rule) => rule.match.trim())
          .map((rule) => ({ match: rule.match.trim(), via: rule.via.trim() || 'direct' }))
      })

      if (!result.ok) {
        setPacError(`${copy.pacFailed}${result.error ?? 'unknown error'}`)
      } else {
        setPacNote(`${copy.pacGenerated}${result.pac_path || result.path || 'proxy.pac'}`)
      }
    } catch (cause: unknown) {
      setPacError(`${copy.pacFailed}${cause instanceof Error ? cause.message : String(cause)}`)
    } finally {
      setPacGenerating(false)
    }
  }

  const badgeFor = (match: string) => {
    const rule = (status?.rules ?? []).find((entry) => entry.match === match)

    if (!rule) {return ''}

    if (rule.engine_only) {return copy.engineOnly}

    if (rule.env_dropped) {return copy.envDropped}

    return ''
  }

  const exitNames = exits.map((exit) => exit.name.trim()).filter(Boolean)

  const engineNames = [...nodes.map((node) => node.name.trim()), ...groups.map((group) => group.name.trim())].filter(
    Boolean
  )

  const importPool = async () => {
    setImporting(true)
    setError('')
    setPoolNotes([])

    try {
      const answer = await importNetworkPool(poolPath.trim())
      setNodes(toNodeRows({ network: { egress: answer.egress } } as unknown as NetworkEgressRecord))
      setGroups(toGroupRows({ network: { egress: answer.egress } } as unknown as NetworkEgressRecord))
      const envNames = answer.env_names ?? []
      setPoolNotes([...(answer.notes ?? []), ...(envNames.length ? [copy.needEnvVars(envNames.join(', '))] : [])])
    } catch (cause: unknown) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setImporting(false)
    }
  }

  const importSubscription = async () => {
    setImporting(true)
    setError('')

    try {
      const answer = await importNetworkSubscription({ keepGroups: true, save: true, url: subUrl.trim() })
      applyImport(answer)

      if (!answer.ok && !(answer.notes ?? []).length) {
        setError(copy.noMembersSub)
      }
    } catch (cause: unknown) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setImporting(false)
    }
  }

  const refreshSubscription = async () => {
    setImporting(true)
    setError('')

    try {
      const answer = await importNetworkSubscription({ keepGroups: true, refresh: true })
      applyImport(answer)

      if (!answer.ok && !(answer.notes ?? []).length) {setError(copy.noMembersSub)}
    } catch (cause: unknown) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setImporting(false)
    }
  }

  const importPasted = async () => {
    setImporting(true)
    setError('')

    try {
      const answer = await importNetworkSubscription({ keepGroups: true, text: pasted.trim() })
      applyImport(answer)

      if (answer.ok) {setPasted('')}

      if (!answer.ok && !(answer.notes ?? []).length) {setError(copy.noMembersPaste)}
    } catch (cause: unknown) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setImporting(false)
    }
  }

  const applyImport = (answer: {
    format?: string
    groups?: NetworkEgressBlock['groups']
    nodes?: NetworkEgressBlock['nodes']
    notes?: string[]
    ok?: boolean
    secret_env_names?: string[]
  }) => {
    const fetched = { network: { egress: { groups: answer.groups ?? {}, nodes: answer.nodes ?? {} } } } as unknown as NetworkEgressRecord
    const nextNodes = toNodeRows(fetched)
    const nextGroups = toGroupRows(fetched)

    setNodes((current) => mergeByName(current, nextNodes))
    setGroups((current) => mergeByName(current, nextGroups))
    const envNames = answer.secret_env_names ?? []

    setPoolNotes([
      ...(answer.notes ?? []),
      ...(answer.format ? [copy.importedCount(answer.format, nextNodes.length, nextGroups.length)] : []),
      ...(envNames.length ? [copy.credMovedToEnv(envNames.join(', '))] : [])
    ])
  }

  const systemHint =
    proxyMode === 'system'
      ? systemProxyDetected
        ? copy.systemProxyDetected(systemProxyDetected)
        : copy.systemProxyNone
      : undefined

  return (
    <SettingsContent>
      <SettingsPageHeader
        description={t.settings.pageIntros.network}
        title={t.settings.nav.network}
      />

      {/* 宿主轻量代理卡片：直连 / 跟随系统 / 手动 + 按域名分流，不接管整机网络 */}
      <SettingsGroup title={copy.hostProxyTitle}>
        <ListRow
          action={
            <select
              aria-label={copy.hostProxyTitle}
              className="h-8 rounded-md border border-(--stroke-nous) bg-transparent px-2.5 text-sm text-foreground outline-none"
              disabled={proxySaving}
              onChange={(event) => {
                const nextMode = event.target.value as HostProxyMode
                setProxyMode(nextMode)

                if (nextMode !== 'manual' || proxyUrl.trim()) {
                  void persistHostProxy({ mode: nextMode })
                }
              }}
              value={proxyMode}
            >
              <option value="direct">{copy.modeDirect}</option>
              <option value="system">{copy.modeSystem}</option>
              <option value="manual">{copy.modeManual}</option>
            </select>
          }
          below={
            proxyMode === 'manual' ? (
              <div className="mt-2.5 grid gap-2 sm:grid-cols-[minmax(0,2fr)_minmax(0,1.2fr)_auto]">
                <Input
                  aria-label={copy.url}
                  onChange={(event) => {
                    setProxyUrl(event.target.value)
                    setProxySaved(false)
                  }}
                  placeholder={copy.proxyUrlPlaceholder}
                  value={proxyUrl}
                />
                <Input
                  aria-label={copy.noProxyLabel}
                  onChange={(event) => {
                    setNoProxy(event.target.value)
                    setProxySaved(false)
                  }}
                  placeholder={copy.noProxyPlaceholder}
                  value={noProxy}
                />
                <Button
                  aria-label={`${copy.save} ${copy.hostProxyTitle}`}
                  disabled={proxySaving}
                  onClick={() => void persistHostProxy({ mode: 'manual', url: proxyUrl, no_proxy: noProxy })}
                  size="icon"
                  title={copy.save}
                  variant="outline"
                >
                  <Check className="size-4" />
                </Button>
              </div>
            ) : null
          }
          description={copy.hostProxyDesc}
          hint={proxyError || (proxySaved ? copy.saved : systemHint)}
          icon={<Globe className="size-4 text-(--ui-text-tertiary)" />}
          title={copy.hostProxyTitle}
        />

        <ListRow
          action={
            <div className="flex items-center gap-1">
              <Button
                aria-label={copy.addRule}
                onClick={() => {
                  setRoutingOpen(true)
                  setHostRules([...hostRules, { pattern: '', action: 'direct' }])
                }}
                size="icon"
                title={copy.addRule}
                variant="ghost"
              >
                <Plus className="size-4" />
              </Button>
              <DisclosureCaret className="size-4 text-(--ui-text-tertiary)" open={routingOpen} />
            </div>
          }
          below={
            routingOpen ? (
              <div className="mt-2.5 grid gap-2">
                {hostRules.map((rule, index) => (
                  <div className="flex items-center gap-2" key={index}>
                    <Input
                      aria-label={copy.match}
                      className="min-w-0 flex-1"
                      onChange={(event) =>
                        setHostRules(hostRules.map((r, i) => (i === index ? { ...r, pattern: event.target.value } : r)))
                      }
                      placeholder="*.anthropic.com"
                      value={rule.pattern}
                    />
                    <select
                      aria-label={copy.ruleVia}
                      className="h-8 rounded-md border border-(--stroke-nous) bg-transparent px-2 text-xs"
                      onChange={(event) =>
                        setHostRules(hostRules.map((r, i) => (i === index ? { ...r, action: event.target.value } : r)))
                      }
                      value={rule.action}
                    >
                      <option value="direct">{copy.direct}</option>
                      <option value="proxy">{copy.viaProxy}</option>
                    </select>
                    <Button
                      aria-label={`${copy.remove} ${rule.pattern || index + 1}`}
                      onClick={() => setHostRules(hostRules.filter((_, i) => i !== index))}
                      size="icon"
                      title={copy.remove}
                      variant="ghost"
                    >
                      <X className="size-3.5" />
                    </Button>
                  </div>
                ))}
                <div className="flex justify-end">
                  <Button
                    aria-label={`${copy.save} ${copy.hostRoutingTitle}`}
                    disabled={proxySaving}
                    onClick={() => void persistHostProxy({ mode: proxyMode, rules: hostRules })}
                    size="icon"
                    title={copy.save}
                    variant="outline"
                  >
                    <Check className="size-4" />
                  </Button>
                </div>
              </div>
            ) : null
          }
          description={copy.hostRoutingHint}
          expanded={routingOpen}
          icon={<Route className="size-4 text-(--ui-text-tertiary)" />}
          onActivate={() => setRoutingOpen((open) => !open)}
          title={copy.hostRoutingTitle}
        />
      </SettingsGroup>

      {/* 官方出口驱动插件卡片：关闭 plugins/egress-driver 时完全消失，宿主零残留 */}
      {vpnEnabled ? (
        <>
          {!loaded ? (
            <p className="mt-3 text-sm text-destructive">{copy.notLoaded}</p>
          ) : null}

          <NetworkStatusHeader ruleMatches={rules.map((rule) => rule.match)} status={status} />

          <SettingsGroup title={<span title={copy.intro}>{copy.vpnPluginSectionTitle}</span>}>
            <div className="grid gap-2 py-3">
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-medium">{copy.nodes}</h3>
                <Button
                  disabled={importing || !poolPath.trim()}
                  onClick={() => void importPool()}
                  size="sm"
                  variant="outline"
                >
                  {importing ? '…' : copy.importPool}
                </Button>
              </div>
              <Input onChange={(event) => setPoolPath(event.target.value)} placeholder={copy.importPath} value={poolPath} />
              <div className="flex items-center gap-2">
                <Input
                  className="flex-1"
                  onChange={(event) => setSubUrl(event.target.value)}
                  placeholder={copy.subUrl}
                  value={subUrl}
                />
                <Button disabled={importing || !subUrl.trim()} onClick={() => void importSubscription()} size="sm" variant="outline">
                  {importing ? '…' : copy.importSub}
                </Button>
                <Button
                  disabled={importing || !savedLink}
                  onClick={() => void refreshSubscription()}
                  size="sm"
                  title={copy.refreshSubHint}
                  variant="outline"
                >
                  {importing ? '…' : copy.refreshSub}
                </Button>
              </div>
              <div className="grid gap-1">
                <textarea
                  className="min-h-20 w-full rounded-md border border-(--stroke-nous) bg-transparent p-2 font-mono text-xs text-(--ui-text-secondary)"
                  onChange={(event) => setPasted(event.target.value)}
                  placeholder={copy.pasteHint}
                  value={pasted}
                />
                <div>
                  <Button
                    disabled={importing || !pasted.trim()}
                    onClick={() => void importPasted()}
                    size="sm"
                    variant="outline"
                  >
                    {importing ? '…' : copy.importPasted}
                  </Button>
                </div>
              </div>
              {poolNotes.map((note, index) => (
                <p className={CAPTION} key={index}>
                  {note}
                </p>
              ))}

              <div className="grid gap-1.5">
                {nodes.map((node, index) => (
                  <div className="flex flex-wrap items-center gap-1.5 rounded-lg border border-(--stroke-nous) px-2 py-1.5" key={index}>
                    <Input
                      aria-label={copy.name}
                      className="min-w-40 flex-[2] border-none bg-transparent px-0 focus-visible:ring-0"
                      onChange={(event) => setNodes(nodes.map((row, i) => (i === index ? { ...row, name: event.target.value } : row)))}
                      placeholder={copy.name}
                      value={node.name}
                    />
                    <Input
                      aria-label={copy.type}
                      className="w-24 border-none bg-transparent px-0 focus-visible:ring-0"
                      onChange={(event) => setNodes(nodes.map((row, i) => (i === index ? { ...row, type: event.target.value } : row)))}
                      placeholder={copy.type}
                      value={node.type}
                    />
                    <Input
                      aria-label={copy.server}
                      className="min-w-32 flex-[3] border-none bg-transparent px-0 focus-visible:ring-0"
                      onChange={(event) => setNodes(nodes.map((row, i) => (i === index ? { ...row, server: event.target.value } : row)))}
                      placeholder={copy.server}
                      value={node.server}
                    />
                    <Input
                      aria-label={copy.port}
                      className="w-16 border-none bg-transparent px-0 focus-visible:ring-0"
                      onChange={(event) => setNodes(nodes.map((row, i) => (i === index ? { ...row, port: event.target.value } : row)))}
                      placeholder={copy.port}
                      value={node.port}
                    />
                    <Button
                      aria-label={`${copy.remove} ${node.name || index + 1}`}
                      onClick={() => setNodes(nodes.filter((_, i) => i !== index))}
                      size="icon"
                      title={copy.remove}
                      variant="ghost"
                    >
                      <X className="size-3.5" />
                    </Button>
                    {node.credKey ? (
                      <Input
                        aria-label={node.credKey}
                        className="basis-full border-none bg-transparent px-0 text-xs focus-visible:ring-0"
                        onChange={(event) => setNodes(nodes.map((row, i) => (i === index ? { ...row, cred: event.target.value } : row)))}
                        placeholder={node.credKey}
                        value={node.cred}
                      />
                    ) : null}
                  </div>
                ))}
                <Button
                  onClick={() => setNodes([...nodes, { cred: '', credKey: 'password_env', name: '', port: '', raw: {}, server: '', type: 'ss' }])}
                  size="sm"
                  variant="outline"
                >
                  {copy.addNode}
                </Button>
              </div>
            </div>

            <div className="grid gap-2 py-3">
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-medium">{copy.groups}</h3>
                <Button
                  onClick={() => setGroups([...groups, { include: '', name: '', raw: {}, type: 'url-test' }])}
                  size="sm"
                  variant="outline"
                >
                  {copy.addGroup}
                </Button>
              </div>
              {groups.map((group, index) => (
                <div className="grid gap-1" key={index}>
                  <div className="flex items-center gap-2">
                    <Input
                      aria-label={copy.name}
                      className="min-w-0 flex-1"
                      onChange={(event) => setGroups(groups.map((row, i) => (i === index ? { ...row, name: event.target.value } : row)))}
                      placeholder={copy.name}
                      value={group.name}
                    />
                    <Input
                      aria-label={copy.type}
                      className="w-28"
                      onChange={(event) => setGroups(groups.map((row, i) => (i === index ? { ...row, type: event.target.value } : row)))}
                      placeholder={copy.type}
                      value={group.type}
                    />
                    <Button
                      aria-label={`${copy.remove} ${group.name || index + 1}`}
                      onClick={() => setGroups(groups.filter((_, i) => i !== index))}
                      size="icon"
                      title={copy.remove}
                      variant="ghost"
                    >
                      <X className="size-3.5" />
                    </Button>
                  </div>
                  <Input
                    aria-label={copy.members}
                    onChange={(event) => setGroups(groups.map((row, i) => (i === index ? { ...row, include: event.target.value } : row)))}
                    placeholder={copy.members}
                    value={group.include}
                  />
                </div>
              ))}
            </div>

            <div className="grid gap-2 py-3">
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-medium">{copy.rules}</h3>
                <Button onClick={() => setRules([...rules, { match: '', via: 'direct' }])} size="sm" variant="outline">
                  {copy.addRule}
                </Button>
              </div>
              {rules.map((rule, index) => {
                const badge = badgeFor(rule.match)

                return (
                  <div className="grid gap-1" key={index}>
                    <div className="flex items-center gap-2">
                      <Input
                        aria-label={copy.match}
                        className="min-w-0 flex-1"
                        onChange={(event) =>
                          setRules(rules.map((row, i) => (i === index ? { ...row, match: event.target.value } : row)))
                        }
                        placeholder={copy.match}
                        value={rule.match}
                      />
                      <select
                        aria-label={copy.direct}
                        className="rounded-md border px-2 py-1 text-sm"
                        onChange={(event) =>
                          setRules(rules.map((row, i) => (i === index ? { ...row, via: event.target.value } : row)))
                        }
                        value={rule.via}
                      >
                        <option value="direct">{copy.direct}</option>
                        {exitNames.map((name) => (
                          <option key={`p-${name}`} value={`proxy:${name}`}>
                            {name}
                          </option>
                        ))}
                        {engineNames
                          .filter((name) => !exitNames.includes(name))
                          .map((name) => (
                            <option key={`n-${name}`} value={name}>
                              {name}
                            </option>
                          ))}
                      </select>
                      <Button
                        aria-label={`${copy.remove} ${rule.match || index + 1}`}
                        onClick={() => setRules(rules.filter((_, i) => i !== index))}
                        size="icon"
                        title={copy.remove}
                        variant="ghost"
                      >
                        <X className="size-3.5" />
                      </Button>
                    </div>
                    {badge ? <p className={CAPTION}>{badge}</p> : null}
                  </div>
                )
              })}
            </div>

            <div className="grid gap-2 py-3">
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-medium">{copy.exits}</h3>
                <Button onClick={() => setExits([...exits, { name: '', url: '' }])} size="sm" variant="outline">
                  {copy.addExit}
                </Button>
              </div>
              {exits.map((exit, index) => (
                <div className="flex items-center gap-2" key={index}>
                  <Input
                    aria-label={copy.name}
                    className="w-40"
                    onChange={(event) =>
                      setExits(exits.map((row, i) => (i === index ? { ...row, name: event.target.value } : row)))
                    }
                    placeholder={copy.name}
                    value={exit.name}
                  />
                  <Input
                    aria-label="url"
                    className="min-w-0 flex-1"
                    onChange={(event) =>
                      setExits(exits.map((row, i) => (i === index ? { ...row, url: event.target.value } : row)))
                    }
                    placeholder="http://127.0.0.1:7890"
                    value={exit.url}
                  />
                  <Button
                    aria-label={`${copy.remove} ${exit.name || index + 1}`}
                    onClick={() => setExits(exits.filter((_, i) => i !== index))}
                    size="icon"
                    title={copy.remove}
                    variant="ghost"
                  >
                    <X className="size-3.5" />
                  </Button>
                </div>
              ))}
            </div>

            <ListRow
              action={
                <div className="flex items-center gap-2">
                  <Button
                    disabled={pacGenerating}
                    onClick={() => void handleGeneratePac()}
                    size="sm"
                    variant="outline"
                  >
                    {pacGenerating ? '…' : copy.generatePac}
                  </Button>
                  <Button disabled={saving || !loaded} onClick={() => void saveEgress()}>
                    {saving ? '…' : copy.save}
                  </Button>
                </div>
              }
              description={
                pacError
                  ? pacError
                  : pacNote
                    ? pacNote
                    : saved && !error
                      ? `${copy.saved}${applied ? ` · ${applied}` : ''}`
                      : undefined
              }
              title={copy.save}
            />
            {error ? (
              <p className="pb-3 text-sm text-destructive">
                {copy.refused}: {error}
              </p>
            ) : null}
          </SettingsGroup>
        </>
      ) : null}
    </SettingsContent>
  )
}
