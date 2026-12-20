import { beforeEach, describe, expect, it, vi } from 'vitest'

import { $agendaEvents } from '@/store/agenda'
import type { AgendaEvent } from '@/types/plobi'

const confirmAgendaEvent = vi.hoisted(() => vi.fn())
const dismissAgendaEvent = vi.hoisted(() => vi.fn())

vi.mock('@/plobi', () => ({
  confirmAgendaEvent: (...args: unknown[]) => confirmAgendaEvent(...args),
  dismissAgendaEvent: (...args: unknown[]) => dismissAgendaEvent(...args)
}))

import {
  confirmAgendaEventAction,
  createAgent,
  fetchAgents,
  getAgentOverview,
  getAgentSubagentLog,
  getOutsourcedSessionTarget
} from './api'

/** Installs a fake `window.plobiDesktop.api` for one test; returns the restore. */
function stubPlobiDesktop(api: ReturnType<typeof vi.fn>): () => void {
  const previous = (window as { plobiDesktop?: unknown }).plobiDesktop

  Object.defineProperty(window, 'plobiDesktop', {
    configurable: true,
    value: { api }
  })

  return () => {
    if (previous) {
      Object.defineProperty(window, 'plobiDesktop', { configurable: true, value: previous })
    } else {
      Reflect.deleteProperty(window, 'plobiDesktop')
    }
  }
}

function baseEvent(): AgendaEvent {
  const now = '2026-08-30T08:00:00Z'

  return {
    confirm_seq: 12,
    created_at: now,
    end_at: null,
    id: 'e1',
    kind: 'class',
    source: 'wechat',
    start_at: '2026-08-31T10:00:00',
    status: 'pending',
    title: '高数课改期',
    updated_at: now
  }
}

describe('confirmAgendaEventAction (U5-seg1 write-back)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    $agendaEvents.set([baseEvent()])
  })

  it('upserts the confirmed row into the shared agenda store', async () => {
    const confirmed = { ...baseEvent(), status: 'confirmed' as const }
    confirmAgendaEvent.mockResolvedValue(confirmed)

    await confirmAgendaEventAction('e1', 'confirm')

    expect(confirmAgendaEvent).toHaveBeenCalledWith('e1')
    expect($agendaEvents.get().find(e => e.id === 'e1')?.status).toBe('confirmed')
  })

  it('removes the row when the backend reports a deletion on dismiss', async () => {
    dismissAgendaEvent.mockResolvedValue({ deleted: true, id: 'e1', ok: true })

    await confirmAgendaEventAction('e1', 'dismiss')

    expect(dismissAgendaEvent).toHaveBeenCalledWith('e1')
    expect($agendaEvents.get().some(e => e.id === 'e1')).toBe(false)
  })

  it('upserts the returned row when dismiss answers with a row', async () => {
    const dismissed = { ...baseEvent(), status: 'cancelled' as const }
    dismissAgendaEvent.mockResolvedValue(dismissed)

    await confirmAgendaEventAction('e1', 'dismiss')

    expect($agendaEvents.get().find(e => e.id === 'e1')?.status).toBe('cancelled')
  })
})

// [WAIT-BACKEND] both are mocked: neither endpoint exists in the §5 contract
// yet. The tests pin the shape the UI depends on so swapping in the real
// request is a one-function change.
describe('createAgent (WP-L2-FE)', () => {
  it('POSTs /api/agents with the create request', async () => {
    const api = vi.fn().mockResolvedValue({
      data: { id: 'plobi-code', name: 'plobi-code', status: 'idle', todayCalls: 0 },
      ok: true
    })

    const previous = (window as { plobiDesktop?: unknown }).plobiDesktop

    Object.defineProperty(window, 'plobiDesktop', {
      configurable: true,
      value: { api }
    })

    try {
      const created = await createAgent({ id: 'plobi-code', role: 'principal' })

      expect(api).toHaveBeenCalledWith({
        body: { id: 'plobi-code', role: 'principal' },
        method: 'POST',
        path: '/api/agents'
      })
      expect(created.id).toBe('plobi-code')
    } finally {
      if (previous) {
        Object.defineProperty(window, 'plobiDesktop', { configurable: true, value: previous })
      } else {
        Reflect.deleteProperty(window, 'plobiDesktop')
      }
    }
  })

  // R-013 扩写（2026-10-06）：重名在这道门就被拒，回包是 `{ ok: false, error }` 且
  // **没有 data 这一格**。旧判据要 ok + data 同时在场才认信封，于是拒绝被原样当成
  // Agent 返回，弹窗什么都不显示——「静默」就是这条要钉死的。
  it('rejects with the backend sentence when the refusal envelope has no data', async () => {
    const restore = stubPlobiDesktop(
      vi.fn().mockResolvedValue({ ok: false, error: '「nymo」和已有的「Nymo」只差大小写' })
    )

    try {
      await expect(createAgent({ id: 'nymo', name: 'nymo' })).rejects.toThrow(
        '「nymo」和已有的「Nymo」只差大小写'
      )
    } finally {
      restore()
    }
  })
})

describe('S2 agent subagent log & outsourced target endpoints (U4)', () => {
  it('returns the work log from the live backend envelope', async () => {
    const api = vi.fn().mockResolvedValue({ data: { lines: ['step 1'] }, ok: true })
    const restore = stubPlobiDesktop(api)

    try {
      const log = await getAgentSubagentLog('agenda-secretary', 'sub-extractor')

      expect(api).toHaveBeenCalledWith({ path: '/api/agents/agenda-secretary/subagents/sub-extractor/log' })
      expect(log.lines).toEqual(['step 1'])
    } finally {
      restore()
    }
  })

  it('rejects when the backend reports sub-agent not found', async () => {
    const restore = stubPlobiDesktop(vi.fn().mockResolvedValue({ error: 'subagent not found', ok: false }))

    try {
      await expect(getAgentSubagentLog('agenda-secretary', 'nope')).rejects.toThrow(/not found/)
    } finally {
      restore()
    }
  })

  it('returns a deep-link target for an outsourced conversation', async () => {
    const target = await getOutsourcedSessionTarget('cursor', 'cur 1')

    expect(target.url).toContain('cursor')
    expect(target.url).toContain('cur%201')
  })
})

// R-013 (裁定 20): the overview is the single source for the agent's bound
// folder. The live envelope carries `projectPath` through; the butler mock
// fallback has no binding, so the field stays absent (file tree must stay
// empty instead of inheriting the previous cwd).
describe('getAgentOverview projectPath (WP-R013-FE)', () => {
  it('surfaces the backend-bound folder from the live envelope', async () => {
    const api = vi.fn().mockResolvedValue({
      data: {
        agent: { id: 'plobi-code', name: 'plobi-code', status: 'idle', todayCalls: 0 },
        projectPath: 'D:\\projects\\plobi',
        sessionId: 'sess-1',
        todayCostUsd: 0,
        todayTokens: 0
      },
      ok: true
    })

    const restore = stubPlobiDesktop(api)

    try {
      const overview = await getAgentOverview('plobi-code')

      expect(overview.projectPath).toBe('D:\\projects\\plobi')
    } finally {
      restore()
    }
  })

  it('rejects when the backend overview endpoint is offline', async () => {
    const api = vi.fn().mockRejectedValue(new Error('offline'))
    const restore = stubPlobiDesktop(api)

    try {
      await expect(getAgentOverview('agenda-secretary')).rejects.toThrow('offline')
    } finally {
      restore()
    }
  })
})

// The rail renders whatever `GET /api/agents` actually holds. There is no
// fallback row: an offline backend and a registry without L2s both produce the
// same honest empty state instead of a secretary that was never registered.
describe('fetchAgents (WP-BE-1)', () => {
  it('passes the registry rows through unchanged', async () => {
    const rows = [{ id: 'nymo', name: 'Nymo', status: 'idle', todayCalls: 0 }]
    const restore = stubPlobiDesktop(vi.fn().mockResolvedValue({ data: rows, ok: true }))

    try {
      expect(await fetchAgents()).toEqual(rows)
    } finally {
      restore()
    }
  })

  it('returns an empty array when the registry holds no principal rows', async () => {
    const restore = stubPlobiDesktop(vi.fn().mockResolvedValue({ data: [], ok: true }))

    try {
      expect(await fetchAgents()).toEqual([])
    } finally {
      restore()
    }
  })

  it('rejects when the request fails — a dead backend must not look like an empty registry', async () => {
    const restore = stubPlobiDesktop(vi.fn().mockRejectedValue(new Error('offline')))

    try {
      // 2026-10-26 现场：请求打到错误端口拿 404，这里旧写法返回 `[]`，
      // 于是 24 行名册整栏消失且界面上一句提示都没有。失败要抛给调用方。
      await expect(fetchAgents()).rejects.toThrow('offline')
    } finally {
      restore()
    }
  })

  it('rejects when the envelope says ok:false instead of handing back an empty list', async () => {
    const restore = stubPlobiDesktop(vi.fn().mockResolvedValue({ error: 'registry unreadable', ok: false }))

    try {
      await expect(fetchAgents()).rejects.toThrow('registry unreadable')
    } finally {
      restore()
    }
  })

  it('rejects when the payload is not a list', async () => {
    const restore = stubPlobiDesktop(vi.fn().mockResolvedValue({ data: { unexpected: true }, ok: true }))

    try {
      await expect(fetchAgents()).rejects.toThrow('不是一个列表')
    } finally {
      restore()
    }
  })
})
