import { useStore } from '@nanostores/react'
import { useMemo } from 'react'

import type { CommandCenterSection } from '@/app/command-center'
import { egressRailItem } from '@/app/shell/egress-panel'
import { GatewayMenuPanel } from '@/app/shell/gateway-menu-panel'
import { MagpieUpdateBlock } from '@/app/shell/magpie-update-block'
import type { SlotRegistry } from '@/app/shell/slot-registry'
import { useSlotRegistry } from '@/app/shell/slot-registry-context'
import { Codicon } from '@/components/ui/codicon'
import { GlyphSpinner } from '@/components/ui/glyph-spinner'
import type { DesktopDeferredSubsystem } from '@/global'
import { type Translations, useI18n } from '@/i18n'
import { deferredRowLabel, readDeferredLedgerView } from '@/lib/desktop-deferred-sidecars'
import { Activity, AlertCircle, Clock, Command, Hash, Loader2 } from '@/lib/icons'
import type { RuntimeReadinessResult } from '@/lib/runtime-readiness'
import { cn } from '@/lib/utils'
import { $agendaPendingCount } from '@/store/agenda'
import { $desktopBoot } from '@/store/boot'
import { $connection } from '@/store/session'
import { $subagentsBySession, activeSubagentCount, failedSubagentCount } from '@/store/subagents'
import { $gatewayRestarting } from '@/store/system-actions'
import {
  $backendUpdateApply,
  $backendUpdateStatus,
  $desktopVersion,
  $updateApply,
  $updateStatus,
  openUpdateOverlayFor
} from '@/store/updates'
import type { StatusResponse } from '@/types/plobi'

import { AGENDA_ROUTE, CRON_ROUTE } from '../../routes'
import { railSlotKey } from '../rail-footer'
import type { StatusbarItem } from '../statusbar-controls'

interface StatusbarItemsOptions {
  agentsOpen: boolean
  commandCenterOpen: boolean
  extraLeftItems: readonly StatusbarItem[]
  extraRightItems: readonly StatusbarItem[]
  gatewayState: string
  inferenceStatus: RuntimeReadinessResult | null
  openAgents: () => void
  openCommandCenterSection: (section: CommandCenterSection) => void
  freshDraftReady: boolean
  requestGateway: <T = unknown>(method: string, params?: Record<string, unknown>) => Promise<T>
  statusSnapshot: StatusResponse | null
  toggleCommandCenter: () => void
}

/**
 * WP-DEFERRED-PLAINTEXT-RENDER — 状态栏那一格里的一行。
 *
 * 原来第四段位置直接印 `{row.state}`，屏幕上就是 `deferred` / `red` 两个英文字面——
 * 那是状态码，不是话。裁定 162 换掉的是**理由**（那句 R-047 的假话），这一处漏的是**标签**。
 * 现在两种状态各说一句人话：「这一波还没接」／「试过，没起来」。
 *
 * 抽成单独一档是为了能拿一条**注入的假红**去验这句话——裁 176 说绿时不显示才是正确形状，
 * 所以不许为了验收去把真 sidecar 弄坏。
 */
export function DeferredLedgerRow({
  copy,
  row
}: {
  copy: Translations['boot']['sidecars']
  row: DesktopDeferredSubsystem
}) {
  return (
    <li className="flex flex-col gap-0.5 text-xs" data-testid={`deferred-row-${row.id}`}>
      <span className="flex items-center justify-between gap-2">
        <span className="truncate">{`${deferredRowLabel(row)}${row.port > 0 ? ` (:${row.port})` : ''}`}</span>
        <span
          className={cn(
            'shrink-0 text-[0.66rem]',
            row.state === 'red' ? 'text-destructive' : 'text-muted-foreground'
          )}
        >
          {row.state === 'red' ? copy.stateRed : copy.stateDeferred}
        </span>
      </span>
      <span className="leading-snug text-muted-foreground">{row.observed}</span>
      <span className="leading-snug text-muted-foreground/80">{`${copy.enableLabel}: ${row.enableHint}`}</span>
    </li>
  )
}

/**
 * 状态栏那一枚与侧栏底栏那一格**同生共死**（用户 12-03：「开关要真的增删」）。
 *
 * 规则是**通用**的，不认任何具体插件名：状态栏项挂的那一格（`railSlotId`，没写才退回
 * `id`）在 `sidebar/bottom` 上有声明、而注册表里没有内容（用户手写 `slots.removed` 关掉、
 * 或它背后的插件被停用），这一枚就不挂。`agenda`、`cron` 都走这一条。
 *
 * ⚠️ 判据从 `id` 换成 `railSlotKey` 是 12-09 那一刀：`id` 先前身兼三职（React key、
 * 管道键、槽位键），于是改个显示用的 id 就静悄悄少一枚，屏上没人知道为什么。
 */
export function dropStatusItemsWithoutSlot<T extends { id: string; railSlotId?: string }>(
  items: readonly T[],
  registry: Pick<SlotRegistry, 'slotsFor' | 'contentFor'>
): readonly T[] {
  const declared = new Set(registry.slotsFor('sidebar', 'bottom').map(slot => slot.id))

  return items.filter(item => {
    const slotId = railSlotKey(item)

    return !declared.has(slotId) || registry.contentFor('sidebar', 'bottom', slotId) !== undefined
  })
}

export function useStatusbarItems({
  agentsOpen,
  commandCenterOpen,
  extraLeftItems,
  extraRightItems,
  gatewayState,
  inferenceStatus,
  openAgents,
  openCommandCenterSection,
  statusSnapshot,
  toggleCommandCenter
}: StatusbarItemsOptions) {
  const { t } = useI18n()
  const copy = t.shell.statusbar
  const gatewayRestarting = useStore($gatewayRestarting)
  const subagentsBySession = useStore($subagentsBySession)
  const agendaPendingCount = useStore($agendaPendingCount)
  const updateStatus = useStore($updateStatus)
  const updateApply = useStore($updateApply)
  const backendUpdateStatus = useStore($backendUpdateStatus)
  const backendUpdateApply = useStore($backendUpdateApply)
  const desktopVersion = useStore($desktopVersion)
  const connection = useStore($connection)
  // R-048/R-052 — the sidecar ledger rides this SAME gateway dot instead of
  // raising a card: `deferred` means "nothing here could even be started", which
  // is a priority decision, not a fault. `red` rows are listed beside them so the
  // dot menu carries the reason and the enable steps for both.
  const bootSidecars = useStore($desktopBoot).sidecars
  const sidecarView = useMemo(() => readDeferredLedgerView(bootSidecars), [bootSidecars])
  // 状态栏这一枚与侧栏底栏那一格**同生共死**：插件被关掉后，注册表里 `sidebar/bottom/agenda`
  // 就没有内容了，这里也不再挂一枚（用户 12-03：「开关要真的增删」）。
  const slotRegistry = useSlotRegistry()

  const gatewayMenuContent = useMemo(
    () => (close: () => void) => (
      <>
        <GatewayMenuPanel
          gatewayState={gatewayState}
          inferenceStatus={inferenceStatus}
          onClose={close}
          onOpenSystem={() => openCommandCenterSection('system')}
          statusSnapshot={statusSnapshot}
        />
        {sidecarView.noted.length > 0 && (
          <div className="border-t border-border/50 px-3 py-2">
            <div className="text-[0.62rem] font-semibold uppercase tracking-[0.14em] text-muted-foreground/80">
              {t.boot.sidecars.deferredTitle}
            </div>
            <p className="mt-1 text-[0.66rem] leading-snug text-muted-foreground">{t.boot.sidecars.deferredHint}</p>
            <ul className="mt-1.5 space-y-1.5">
              {sidecarView.noted.map(row => (
                <DeferredLedgerRow copy={t.boot.sidecars} key={row.id} row={row} />
              ))}
            </ul>
          </div>
        )}
        {/* 侧车健康条旁边：上面那半截回答「谁没在跑」，这一格回答「跑的是不是
            最新」。上游适配器层一天几版，换它不该等于换一个 Plobi 安装包。 */}
        <MagpieUpdateBlock />
      </>
    ),
    [gatewayState, inferenceStatus, openCommandCenterSection, sidecarView, statusSnapshot, t.boot.sidecars]
  )

  // The dot's one-line note: how many sidecars the gateway is carrying for. Null
  // when every row is ready/probing, which is what makes the dot go quiet again.
  const sidecarNote =
    sidecarView.noted.length > 0 ? t.boot.sidecars.statusbarDeferred(sidecarView.noted.length) : null

  // The indicator must speak the same scope as the Spawn-tree panel it opens:
  // every session's subagents, never background system actions (gateway
  // restarts, toolset installs) which surface in their own panels.
  const { subagentsFailed, subagentsRunning } = useMemo(() => {
    // 「专家」不算在这里：它们归左栏「专家」抽屉（用户 11-04）。底栏这一格
    // 说的是普通子智能体，点开的那棵树也按同一口径过滤（agents/index.tsx）。
    const lists = Object.values(subagentsBySession).map(items => items.filter(item => !item.virtuoso))

    return {
      subagentsFailed: lists.reduce((sum, items) => sum + failedSubagentCount(items), 0),
      subagentsRunning: lists.reduce((sum, items) => sum + activeSubagentCount(items), 0)
    }
  }, [subagentsBySession])

  const gatewayOpen = gatewayState === 'open'
  const gatewayConnecting = gatewayState === 'connecting'
  const inferenceReady = gatewayOpen && inferenceStatus?.ready === true
  const gatewayDegraded = gatewayOpen || gatewayConnecting

  const gatewayDetail = gatewayOpen
    ? inferenceStatus?.ready
      ? copy.gatewayReady
      : inferenceStatus
        ? copy.gatewayNeedsSetup
        : copy.gatewayChecking
    : gatewayConnecting
      ? copy.gatewayConnecting
      : copy.gatewayOffline

  const gatewayClassName = inferenceReady
    ? undefined
    : gatewayDegraded
      ? 'text-amber-600 hover:text-amber-600'
      : 'text-destructive hover:text-destructive'

  const clientVersionItem = useMemo<StatusbarItem>(() => {
    const appVersion = desktopVersion?.appVersion
    const sha = updateStatus?.currentSha?.slice(0, 7) ?? null
    const behind = updateStatus?.behind ?? 0
    const applying = updateApply.applying || updateApply.stage === 'restart'
    const remote = connection?.mode === 'remote'

    const version = appVersion ? `v${appVersion}` : (sha ?? copy.unknown)
    const base = remote ? copy.clientLabel(appVersion ?? sha ?? copy.unknown) : version
    const behindHint = !applying && behind > 0 ? ` (+${behind})` : ''

    const label = applying
      ? `${base} · ${updateApply.stage === 'restart' ? copy.restart : copy.update}`
      : `${base}${behindHint}`

    const tooltip = [
      applying ? updateApply.message || copy.updateInProgress : null,
      !applying && behind > 0 && copy.commitsBehind(behind, updateStatus?.branch ?? '...'),
      appVersion && copy.desktopVersion(appVersion),
      sha && copy.commit(sha),
      updateStatus?.branch && copy.branch(updateStatus.branch)
    ]
      .filter(Boolean)
      .join(' · ')

    return {
      className: !applying && behind > 0 ? 'text-primary hover:text-primary' : undefined,
      detail: appVersion && sha && !applying && !remote ? sha : undefined,
      hidden: !appVersion && !sha,
      icon: applying ? <Loader2 className="size-3 animate-spin" /> : <Hash className="size-3" />,
      id: 'version-client',
      label,
      onSelect: () => openUpdateOverlayFor('client'),
      title: tooltip || undefined,
      variant: 'action'
    }
  }, [
    desktopVersion?.appVersion,
    connection?.mode,
    copy,
    updateApply.applying,
    updateApply.message,
    updateApply.stage,
    updateStatus?.behind,
    updateStatus?.branch,
    updateStatus?.currentSha
  ])

  const backendVersionItem = useMemo<StatusbarItem | null>(() => {
    if (connection?.mode !== 'remote') {
      return null
    }

    const backendVersion = statusSnapshot?.version
    // release 通道（安装版）只认「有没有新版」，behind 在那条通道上是 0/1，
    // 拿它说「落后 N 个提交」就是瞎编，所以这里直接归零，只留「更新」这一格。
    const releaseChannel = backendUpdateStatus?.channel === 'release'
    const behind = releaseChannel ? 0 : (backendUpdateStatus?.behind ?? 0)
    const updateAvailable = backendUpdateStatus?.updateAvailable || (backendUpdateStatus?.behind ?? 0) > 0
    const applying = backendUpdateApply.applying || backendUpdateApply.stage === 'restart'

    const base = copy.backendLabel(backendVersion ?? copy.unknown)

    const behindHint =
      !applying && behind > 0 ? ` (+${behind})` : !applying && updateAvailable ? ` (${copy.update})` : ''

    const label = applying
      ? `${base} · ${backendUpdateApply.stage === 'restart' ? copy.restart : copy.update}`
      : `${base}${behindHint}`

    const tooltip = [
      applying ? backendUpdateApply.message || copy.updateInProgress : null,
      !applying && behind > 0 && copy.commitsBehind(behind, 'main'),
      !applying && behind <= 0 && updateAvailable && copy.update,
      backendVersion && copy.backendVersion(backendVersion)
    ]
      .filter(Boolean)
      .join(' · ')

    return {
      className: !applying && updateAvailable ? 'text-primary hover:text-primary' : undefined,
      hidden: !backendVersion,
      icon: applying ? <Loader2 className="size-3 animate-spin" /> : <Hash className="size-3" />,
      id: 'version-backend',
      label,
      onSelect: () => openUpdateOverlayFor('backend'),
      title: tooltip || undefined,
      variant: 'action'
    }
  }, [
    connection?.mode,
    statusSnapshot?.version,
    backendUpdateStatus?.behind,
    backendUpdateStatus?.updateAvailable,
    backendUpdateApply.applying,
    backendUpdateApply.message,
    backendUpdateApply.stage,
    copy
  ])

  const coreLeftStatusbarItemsAll = useMemo<readonly StatusbarItem[]>(
    () => [
      {
        className: `w-7 justify-center px-0${commandCenterOpen ? ' bg-accent/55 text-foreground' : ''}`,
        icon: <Command className="size-3.5" />,
        id: 'command-center',
        onSelect: toggleCommandCenter,
        title: commandCenterOpen ? copy.closeCommandCenter : copy.openCommandCenter,
        variant: 'action'
      },
      {
        className: gatewayRestarting
          ? undefined
          : sidecarView.red.length > 0
            ? 'text-destructive hover:text-destructive'
            : gatewayClassName,
        detail: gatewayRestarting
          ? copy.gatewayRestarting
          : sidecarNote
            ? `${gatewayDetail} · ${sidecarNote}`
            : gatewayDetail,
        icon: gatewayRestarting ? (
          <GlyphSpinner ariaLabel={copy.gatewayRestarting} className="size-3" />
        ) : inferenceReady ? (
          <Activity className="size-3" />
        ) : (
          <AlertCircle className="size-3" />
        ),
        // 落哪一格由 `railSlotId` 说，`id` 只当 key（12-09：别靠 id 撞名）。
        id: 'gateway',
        label: copy.gateway,
        railSlotId: 'gateway-health',
        menuClassName: 'w-72',
        menuContent: gatewayMenuContent,
        title: inferenceStatus?.reason || copy.gatewayTitle,
        variant: 'menu'
      },
      {
        className: cn(
          agentsOpen && 'bg-accent/55 text-foreground',
          subagentsFailed > 0 && 'text-destructive hover:text-destructive'
        ),
        detail:
          subagentsRunning > 0
            ? copy.subagents(subagentsRunning)
            : subagentsFailed > 0
              ? copy.failed(subagentsFailed)
              : undefined,
        icon:
          subagentsFailed > 0 ? (
            <AlertCircle className="size-3" />
          ) : subagentsRunning > 0 ? (
            <Loader2 className="size-3 animate-spin" />
          ) : (
            <Codicon name="hubot" size="0.75rem" />
          ),
        id: 'agents',
        label: copy.agents,
        railSlotId: 'agents',
        onSelect: openAgents,
        title: agentsOpen ? copy.closeAgents : copy.openAgents,
        variant: 'action'
      },
      {
        icon: <Clock className="size-3" />,
        id: 'cron',
        label: copy.cron,
        railSlotId: 'cron',
        title: copy.openCron,
        to: CRON_ROUTE,
        variant: 'action'
      },
      {
        // Pending entries are the one thing the user must act on, so the
        // count rides in the statusbar rather than hiding inside the board.
        className: cn(agendaPendingCount > 0 && 'text-amber-500 hover:text-amber-500'),
        detail: agendaPendingCount > 0 ? copy.agendaPending(agendaPendingCount) : undefined,
        icon: <Codicon name="calendar" size="0.75rem" />,
        id: 'agenda',
        label: copy.agenda,
        railSlotId: 'agenda',
        title: copy.openAgenda,
        to: AGENDA_ROUTE,
        variant: 'action'
      },
      // 写脑待批那一颗**已挪走**（`WP-MIND-CONSENT-EVENTS`，用户 11-16 21:4x 拍定）：
      // 它原来挂在左栏底部，用户说「放在左侧栏底部的一个图标里面…我打算删掉这个图标」
      // ⇒ 入口搬进对话卡抬头那一列（`mind-pending-button.tsx`），计数仍由浮层那支轮询喂 store。
      // 整机出口那一格（用户 11-01：控制不该住在设置页）。形状与面板都在本线那一档里，
      // 这里只挂一行——被占文件只留挂载那条规矩。
      egressRailItem(t.settings.network.title)
    ],
    [
      agendaPendingCount,
      agentsOpen,
      t,
      commandCenterOpen,
      copy,
      gatewayMenuContent,
      gatewayClassName,
      gatewayDetail,
      gatewayRestarting,
      inferenceReady,
      inferenceStatus?.reason,
      openAgents,
      sidecarNote,
      sidecarView.red.length,
      subagentsFailed,
      subagentsRunning,
      toggleCommandCenter
    ]
  )

  const coreRightStatusbarItems = useMemo<readonly StatusbarItem[]>(
    () => [
      // ⚠️ **那两枚计时搬走了**（用户 11-28 00:1x：「这个时长我希望放到对话框下面的上下文条的
      // 左边」）⇒ 它们住在**输入框下面那一行**的左边（`composer/context-footer.tsx`），
      // 不再是状态栏的项——窗口那条状态栏**本身也退役了**（只有卡片这一副布局了）。
      // 上下文容量与权限档都搬进输入框了（用户 10-31 照 Qoder）：容量在框下方那一行，
      // 权限是框里的三档下拉。
      clientVersionItem,
      ...(backendVersionItem ? [backendVersionItem] : [])
    ],
    [backendVersionItem, clientVersionItem]
  )

  // 插件关掉后，那一枚日程项也从这一列里拿掉（注册表说了算，不在这里写死）。
  const coreLeftStatusbarItems = useMemo<readonly StatusbarItem[]>(
    () => dropStatusItemsWithoutSlot(coreLeftStatusbarItemsAll, slotRegistry),
    [coreLeftStatusbarItemsAll, slotRegistry]
  )

  const leftStatusbarItems = useMemo(
    () => [...coreLeftStatusbarItems, ...extraLeftItems],
    [coreLeftStatusbarItems, extraLeftItems]
  )

  const statusbarItems = useMemo(
    () => [...extraRightItems, ...coreRightStatusbarItems],
    [coreRightStatusbarItems, extraRightItems]
  )

  return { leftStatusbarItems, statusbarItems }
}
