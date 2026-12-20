import { useEffect, useRef, useState } from 'react'

import { Codicon } from '@/components/ui/codicon'
import { useI18n } from '@/i18n'
import { cn } from '@/lib/utils'
import { offloadResume } from '@/plobi'

import {
  getAgentExternalSessions,
  markExternalSession,
  patchExternalSession,
  titleOf,
  whenText
} from './external-sessions'
import type { ExternalSession, ExternalSessionsData } from './external-sessions'

/**
 * 外部软件会话这一族的**零件**（WP-EXTERNAL-SESSIONS）。
 *
 * 行面在静止与悬停态都保持极简（仅「置顶图标 + 标题 + 时间」），所有会话管理动作
 * （置顶 / 改名 / 分叉续聊 / 归档 / 标有关或无关）收敛到右键菜单中。
 */

const REFRESH_MS = 5000

export function useExternalSessions(
  agentId: string,
  options?: { showAll?: boolean }
): { data: null | ExternalSessionsData, reload: () => void } {
  const { t } = useI18n()
  const c = t.console
  const showAll = Boolean(options?.showAll)
  const [data, setData] = useState<null | ExternalSessionsData>(null)
  const [reloadKey, setReloadKey] = useState(0)

  useEffect(() => {
    setData(null)
  }, [agentId])

  useEffect(() => {
    let cancelled = false

    const load = (first: boolean) => {
      getAgentExternalSessions(agentId, { showAll })
        .then(body => {
          if (!cancelled) {
            setData(body?.data ?? { projects: [], reason: '', sessions: [] })
          }
        })
        .catch(() => {
          // 读到过的表不清空：一次抖动不该把「它有哪些会话」抹成读取失败。
          if (!cancelled && first) {
            setData(prev => prev ?? { projects: [], reason: c.externalSessionsLoadFailed, sessions: [] })
          }
        })
    }

    load(reloadKey === 0)
    const timer = setInterval(() => load(false), REFRESH_MS)

    return () => {
      cancelled = true
      clearInterval(timer)
    }
  }, [agentId, c.externalSessionsLoadFailed, reloadKey, showAll])

  return { data, reload: () => setReloadKey(value => value + 1) }
}

function buildForkContextSummary(session: ExternalSession): string {
  const label = titleOf(session)
  const loc = session.project ? `，目录：${session.project}` : ''

  return `分叉自 ${session.vendor} 会话「${label}」（${session.id}${loc}）`
}

/** 一条会话在组里的一行：极简「标题 + 时间」，右键打开完整操作菜单。 */
export function ExternalSessionRow({
  agentId,
  muted = false,
  onMarked,
  onOpen,
  pending = false,
  session,
  trailing
}: {
  agentId?: string
  muted?: boolean
  onMarked?: () => void
  onOpen: () => void
  pending?: boolean
  session: ExternalSession
  trailing?: string
}) {
  const { t } = useI18n()
  const [editing, setEditing] = useState(false)
  const [draftTitle, setDraftTitle] = useState(() => titleOf(session))
  const [menuOpen, setMenuOpen] = useState(false)
  const menuRef = useRef<HTMLDivElement | null>(null)

  useEffect(() => {
    if (!menuOpen) {
      return
    }

    const onMouseDown = (event: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(event.target as Node)) {
        setMenuOpen(false)
      }
    }

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setMenuOpen(false)
      }
    }

    window.addEventListener('mousedown', onMouseDown)
    window.addEventListener('keydown', onKeyDown)

    return () => {
      window.removeEventListener('mousedown', onMouseDown)
      window.removeEventListener('keydown', onKeyDown)
    }
  }, [menuOpen])

  const markLabel =
    session.related === true ? t.console.externalSessionsMarkUnrelated : t.console.externalSessionsMarkRelated

  const mark = (related: boolean) => {
    setMenuOpen(false)

    if (!agentId) {
      return
    }

    void markExternalSession(agentId, session.vendor, session.id, related).then(() => onMarked?.())
  }

  const commitRename = () => {
    const next = draftTitle.trim()

    setEditing(false)

    if (!agentId || !next || next === titleOf(session)) {
      setDraftTitle(titleOf(session))

      return
    }

    void patchExternalSession(agentId, session.vendor, session.id, { title: next }).then(() => onMarked?.())
  }

  const togglePin = () => {
    setMenuOpen(false)

    if (!agentId) {
      return
    }

    void patchExternalSession(agentId, session.vendor, session.id, { pinned: !session.pinned }).then(() => onMarked?.())
  }

  const toggleArchive = () => {
    setMenuOpen(false)

    if (!agentId) {
      return
    }

    void patchExternalSession(agentId, session.vendor, session.id, { archived: !session.archived }).then(() => onMarked?.())
  }

  const forkSession = () => {
    setMenuOpen(false)

    if (!agentId) {
      return
    }

    void offloadResume(agentId, session.id, {
      contextSummary: buildForkContextSummary(session),
      cwd: session.project,
      mode: 'fork',
      title: `${titleOf(session)} (fork)`,
      vendor: session.vendor
    }).then(() => onMarked?.())
  }

  // 机器细节（会话号、工作目录）只进悬停：行上只留「标题 ＋ 时间」这一件。
  const detail = [session.id, session.project].filter(Boolean).join(' · ')

  if (editing) {
    return (
      <div className="flex h-7 w-full items-center gap-1 rounded-md bg-(--ui-control-hover-background) px-1.5">
        <input
          aria-label="重命名客席会话"
          autoFocus
          className="h-5 min-w-0 flex-1 rounded bg-background px-1.5 text-[0.75rem] text-foreground outline-none ring-1 ring-ring"
          onBlur={commitRename}
          onChange={e => setDraftTitle(e.target.value)}
          onKeyDown={e => {
            if (e.key === 'Enter') {
              e.preventDefault()
              commitRename()
            } else if (e.key === 'Escape') {
              setDraftTitle(titleOf(session))
              setEditing(false)
            }
          }}
          type="text"
          value={draftTitle}
        />
      </div>
    )
  }

  return (
    <div
      className={cn(
        'group/row relative flex h-7 w-full items-center rounded-md pr-1 transition-colors duration-100 ease-out hover:bg-(--ui-control-hover-background) hover:transition-none',
        pending && 'opacity-70'
      )}
      onContextMenu={event => {
        if (!agentId) {
          return
        }

        event.preventDefault()
        setMenuOpen(prev => !prev)
      }}
    >
      <button
        className={cn(
          'flex h-full min-w-0 flex-1 items-center gap-2 pl-2 text-left text-[0.8125rem] leading-none transition-colors duration-100 ease-out hover:text-foreground hover:transition-none',
          muted ? 'text-(--ui-text-tertiary)' : 'text-(--ui-text-secondary)'
        )}
        onClick={onOpen}
        title={detail}
        type="button"
      >
        {session.pinned ? (
          <Codicon className="shrink-0 text-(--ui-text-tertiary)" name="pinned" size="0.65rem" />
        ) : null}
        <span className="min-w-0 flex-1 truncate">{titleOf(session)}</span>
        <span className="shrink-0 text-[0.62rem] text-(--ui-text-quaternary)">
          {trailing ?? whenText(session.updated_at)}
        </span>
      </button>

      {menuOpen && agentId ? (
        <div
          className="absolute right-1 top-full z-50 mt-0.5 flex min-w-40 flex-col gap-0.5 rounded-lg border border-(--ui-stroke-secondary) bg-[color-mix(in_srgb,var(--ui-bg-elevated)_96%,transparent)] p-1 text-xs text-popover-foreground shadow-md backdrop-blur-md"
          ref={menuRef}
          role="menu"
        >
          <button
            className="flex w-full items-center gap-2 whitespace-nowrap rounded-md px-2 py-1.5 text-left text-foreground hover:bg-(--ui-control-hover-background)"
            onClick={togglePin}
            role="menuitem"
            type="button"
          >
            <Codicon name={session.pinned ? 'pinned' : 'pin'} size="0.75rem" />
            <span>{session.pinned ? '取消置顶' : '置顶'}</span>
          </button>
          <button
            className="flex w-full items-center gap-2 whitespace-nowrap rounded-md px-2 py-1.5 text-left text-foreground hover:bg-(--ui-control-hover-background)"
            onClick={() => {
              setMenuOpen(false)
              setDraftTitle(titleOf(session))
              setEditing(true)
            }}
            role="menuitem"
            type="button"
          >
            <Codicon name="edit" size="0.75rem" />
            <span>改名</span>
          </button>
          <button
            className="flex w-full items-center gap-2 whitespace-nowrap rounded-md px-2 py-1.5 text-left text-foreground hover:bg-(--ui-control-hover-background)"
            onClick={forkSession}
            role="menuitem"
            type="button"
          >
            <Codicon name="repo-forked" size="0.75rem" />
            <span>分叉续聊（带摘要）</span>
          </button>
          <button
            className="flex w-full items-center gap-2 whitespace-nowrap rounded-md px-2 py-1.5 text-left text-foreground hover:bg-(--ui-control-hover-background)"
            onClick={toggleArchive}
            role="menuitem"
            type="button"
          >
            <Codicon name="archive" size="0.75rem" />
            <span>{session.archived ? '恢复' : '归档'}</span>
          </button>
          <button
            className="flex w-full items-center gap-2 whitespace-nowrap rounded-md px-2 py-1.5 text-left text-foreground hover:bg-(--ui-control-hover-background)"
            onClick={() => mark(session.related !== true)}
            role="menuitem"
            type="button"
          >
            <Codicon name={session.related === true ? 'close' : 'check'} size="0.75rem" />
            <span>{markLabel}</span>
          </button>
        </div>
      ) : null}
    </div>
  )
}
