import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { SourcesSettings } from './sources-settings'
import type * as SourcesApi from './sources/api'
import type { SourceRow, SourcesPayload } from './sources/api'
import { $fold } from './sources/collapse'
import { $tags } from './sources/tags'

const getSources = vi.fn()
const setSourceEnabled = vi.fn()
const trySource = vi.fn()
const saveSourceSetup = vi.fn()
const getConversations = vi.fn()
const setConversationStatus = vi.fn()
const getExternalPackages = vi.fn()
const installExternalPackage = vi.fn()
const removeExternalPackage = vi.fn()
const getActionStatus = vi.fn()
const importSourceFile = vi.fn()
const prepareSource = vi.fn()
const notify = vi.fn()
const notifyError = vi.fn()

const picker = vi.hoisted(() => vi.fn(async () => ['D:/school/课程.ics']))

vi.mock('@/lib/desktop-fs', () => ({ selectDesktopPaths: picker }))

vi.mock('./sources/api', async () => {
  const actual = await vi.importActual<typeof SourcesApi>('./sources/api')

  return {
    ...actual,
    getConversations: (id: string) => getConversations(id),
    getExternalPackages: () => getExternalPackages(),
    getSources: () => getSources(),
    importSourceFile: (path: string) => importSourceFile(path),
    installExternalPackage: (name: string) => installExternalPackage(name),
    prepareSource: (id: string) => prepareSource(id),
    removeExternalPackage: (name: string) => removeExternalPackage(name),
    saveSourceSetup: (id: string, params: Record<string, string>) => saveSourceSetup(id, params),
    setConversationStatus: (id: string, talker: string, status: string) => setConversationStatus(id, talker, status),
    setSourceEnabled: (id: string, enabled: boolean) => setSourceEnabled(id, enabled),
    trySource: (id: string) => trySource(id)
  }
})

vi.mock('@/plobi', () => ({
  getActionStatus: (name: string, lines?: number) => getActionStatus(name, lines)
}))

vi.mock('@/store/notifications', () => ({
  notify: (input: unknown) => notify(input),
  notifyError: (err: unknown, fallback: string) => notifyError(err, fallback)
}))

vi.mock('@/i18n', () => ({
  useI18n: () => ({
    t: {
      agenda: { sources: { dingtalk: 'DingTalk', mubu: 'Mubu', timetable: 'Timetable', wechat: 'WeChat', zju: 'Academic affairs (ZJU)' } },
      settings: {
        // 12-07：屏头那句人话改从 pageIntros 取（与配置章各段同一个来源），mock 补上这一格。
        pageIntros: { sources: 'Where Plobi pulls information from, and how often.' },
        sources: {
          categories: { software: 'Software', site: 'Websites', feed: 'Feeds', email: 'Mailboxes', file: 'Files', device: 'Devices', custom: 'Bring your own' },
          tags: { class: 'Class', ddl: 'Deadline', doc: 'Document', event: 'Event', mail: 'Mail', material: 'Material', meeting: 'Meeting', message: 'Message', note: 'Note', task: 'Task' },
          emptyExternal: 'Could not read what is installed.',
          conversations: {
            collect: 'Collect',
            empty: 'No conversations match.',
            exclude: 'Skip',
            excludedOf: '{n} turned off',
            filter: 'Filter',
            kinds: { group: 'Groups', official: 'Official accounts', private: 'Direct chats' },
            loading: 'Reading…',
            summary: '{n} conversations · {excluded} excluded',
            unnamed: 'No name found (this is the raw ID)',
            unavailable: 'This list could not be read just now',
            unreadable: 'Could not read the conversation list.',
            writeFailed: 'That did not save.'
          },

          fields: { cadence: 'Collection cadence', ics_path: 'Path to the .ics file' },
          fieldsHelp: { 'zju.data_thing': 'Catalog sentence beside a secret field' },
          groups: { collapse: 'Collapse this group', errors: '{n} needing attention', expand: 'Expand this group' },
          install: 'Install',
          installFailed: 'That install did not finish.',
          installPlaceholder: 'package name',
          installsForeignCode: "Installing runs that package's own code.",
          installed: 'Installed.',
          installedNone: 'Nothing from outside is installed.',
          loadFailed: 'Could not read the sources.',
          loadingLog: 'Running…',
          packageName: 'Package name',
          remove: 'Remove',
          removeFailed: 'That removal did not finish.',
          saveFailed: 'Could not save those.',
          browse: 'Browse',
          browseFailed: 'Could not open the file picker.',
          saveSetup: 'Save',
          sidecarUp: 'Collection service started',
          sidecarNotUp: 'Switch is on, but the collection service did not come up',
          sidecarDown: 'Collection service stopped',
          sidecarNotDown: 'Switch is off, but the collection service is still answering',
          switchFailed: 'Could not change the switch.',
          title: 'Sources',
          tryFailed: 'That run did not come back.',
          tryRunsForReal: 'Runs a real collection — it reaches the network and the disk.',
          tryRunning: 'Running…',
          statusConnected: 'Connected',
          statusDisconnected: 'Not connected',
          statusError: 'Connection problem',
          drawerEvery: 'Frequency',
          timeJustNow: 'Just now',
          timeMinutesAgo: '{n} min ago',
          timeHoursAgo: '{n} h ago',
          timeDaysAgo: '{n} d ago',
          timeMinutesIn: 'in {n} min',
          timeHoursIn: 'in {n} h',
          timeDaysIn: 'in {n} d',
          drawerLastRun: 'Last run',
          drawerNextRun: 'Next run',
          drawerNeverRun: 'Never ran',
          drawerNextEveryRound: 'Every round',
          drawerPoolCount: 'In the pool',
          drawerPoolUnreadable: 'Pool unreadable',
          drawerAgendaCount: 'In the agenda',
          syncNow: 'Sync now',
          cadenceModeEveryRound: 'Every round',
          cadenceModeEveryHours: 'Every few hours',
          cadenceModeDaily: 'Daily',
          cadenceModeWeekly: 'Weekly',
          cadenceEveryDays: 'Every {n} days',
          cadenceEveryHours: 'Every {n} hours',
          cadenceEveryMinutes: 'Every {n} minutes',
          cadenceAdvanced: 'Custom expression',
          cadenceDial: 'Collection frequency dial',
          cadenceDialHint: 'Clockwise runs more often.',
          cadenceEveryN: 'Every {n} {unit}',
          cadenceNumber: 'Every',
          cadenceUnit: 'Unit',
          cadenceUnits: { days: 'days', hours: 'hours', minutes: 'minutes' },
          cadenceWeekdays: { '0': 'Sun', '1': 'Mon', '2': 'Tue', '3': 'Wed', '4': 'Thu', '5': 'Fri', '6': 'Sat' },
          cadenceCustom: 'Custom',
          cadencePresets: { per_round: 'Follow every round', hourly: 'Hourly', four_hours: 'Every 4 hours', six_hours: 'Every 6 hours', daily: 'Daily at 03:00', weekly: 'Weekly on Monday at 03:00' },
          unknownSource: 'Source with no recorded name',
          reasons: {
            captcha_required: 'Manual verification required',
            client_not_logged_in: 'Its client app has never signed in on this machine',
            internal: 'The local collector is not ready',
            live: 'Last collection succeeded',
            never_enabled: 'Never enabled',
            never_ran: 'No collection recorded yet',
            not_listening: 'The collection service did not answer',
            off: 'Turned off manually',
            unknown_state: 'This collection result is not supported yet',
          },
          reasonUnknown: 'This collection result is not supported yet',
          drawerReason: 'Reason',
          drawerRunNote: 'Last run message',
          drawerProbe: 'Local prerequisite'
        }
      }
    }
  })
}))

function row(over: Partial<SourceRow> = {}): SourceRow {
  return {
    age_days: null,
    category: 'software',
    collecting: null,
    enabled: null,
    enabled_origin: null,
    events: 0,
    has_builder: null,
    last_created_at: '',
    note: '',
    requires_manual_setup: null,
    setup: null,
    setup_fields: [],
    source: 'x',
    state: 'unknown',
    touched_after_last_write: false,
    ...over
  }
}

// 与后端 `SOURCE_CATEGORIES` 同序。**顺序照闭集，不照字母**（那几段的屏上顺序由它决定）。
const CATEGORIES = ['software', 'site', 'feed', 'email', 'file', 'device', 'custom']

function payload(sources: SourceRow[]): SourcesPayload {
  const byCategory = new Map<string, string[]>()

  for (const one of sources) {
    if (!one.category) {
      continue
    }

    byCategory.set(one.category, [...(byCategory.get(one.category) ?? []), one.source])
  }

  return {
    backendIsOlder: false,
    categories: CATEGORIES.map(id => ({ id, sources: byCategory.get(id) ?? [] })),
    checked_at: '2026-10-19T08:15:00',
    sources,
    stale_after_days: 3,
    verdict: 'n/a'
  } as SourcesPayload
}

beforeEach(() => {
  vi.clearAllMocks()
  // 折叠是**本机偏好**，jsdom 的 localStorage 在同一档里是连着的：不清就会让上一条用例点过
  // 的那一段在下一条里还是折着的（一个假的"这一组没东西"）。
  //
  // 这一档其余那些用例讲的是**行与抽屉**，不是折叠，所以默认把每一段都记成"他明说展开"；
  // 折叠自己的判据在下面 `the categories fold` 那一族里，它们逐条把偏好清回空表（＝没动过 ⇒ 吃读数）。
  $fold.set(Object.fromEntries(CATEGORIES.map(id => [id, 'open' as const])))
  getExternalPackages.mockResolvedValue([])
  // 抽屉里那块会话面板现在挂在按会话准入的那一条下面；默认给一份能画的名单，
  // 各条用例自己覆盖它（面板自身的契约在 `sources/conversation-list.test.tsx`）。
  getConversations.mockResolvedValue({ state: 'ok', reason: '', conversations: [{ id: 'room-1', kind: 'group', name: '工程组', status: 'pending' }]})
})

afterEach(() => {
  cleanup()
})

/** 行上唯一的控件：Radix 那颗开关是 `role="switch"`，标题那颗是 `role="button"`。 */
function switches(container: HTMLElement) {
  return container.querySelectorAll('[role="switch"]')
}

describe('what the row says', () => {
  it('is a name, one switch — and no text buttons at all', async () => {
    // 用户 10-22：「一个信源就一个开关按钮……不要有这么多按钮」。旧版这里最多三颗
    // 文字按钮（首次配置 / 试一次 / 停掉），这一条把它们**逐颗**钉回不存在。
    getSources.mockResolvedValue(payload([
      row({ enabled: true, has_builder: true, note: '一整段工程说明，还带 ** 星号', source: 'wechat', state: 'live', status: 'connected' })
    ]))

    const { container } = render(<SourcesSettings />)

    await waitFor(() => expect(switches(container).length).toBe(1))
    // 名字出现两次不奇怪：可见的那一处 + 开关的无障碍名（读屏要听得出"这是微信的开关"）。
    expect(screen.getAllByText('WeChat').length).toBeGreaterThan(0)
    // 11-07 起行上**不写状态词**：状态由控件形状说话（这里是 checked）。
    expect(screen.queryByText('Connected')).toBeNull()
    expect(switches(container)[0].getAttribute('data-state')).toBe('checked')

    for (const label of ['Stop', 'Start', 'Set up', 'Try once']) {
      expect(screen.queryByRole('button', { name: label })).toBeNull()
    }

    // 后端那句 note 一个字都不上屏（这条是 10-19 立的，没因为改版松过）。
    expect(screen.queryByText(/一整段工程说明/)).toBeNull()
    expect(container.textContent).not.toMatch(/\*\*/)
  })

  it('draws the three states, and only the error one carries a reason', async () => {
    getSources.mockResolvedValue(payload([
      row({ enabled: false, source: 'dingtalk', status: 'disconnected' }),
      row({ enabled: true, has_builder: true, source: 'wechat', status: 'connected' }),
      row({
        enabled: true,
        has_builder: true,
        source: 'zju',
        status: 'error',
        status_code: 'captcha_required',
        status_detail: '要人工验证码：这一轮按口径停手',
      })
    ]))

    const { container } = render(<SourcesSettings />)

    // 11-07 定的语法：**形状说话**——未连接＝开关关、已连接＝开关开、出错＝开关旁一颗红点。
    // 行上不再有"未连接／已连接"这些词（那是把状态复制成句子）。
    await waitFor(() => expect(switches(container).length).toBe(3))
    expect([...switches(container)].map(node => node.getAttribute('data-state')))
      .toEqual(['unchecked', 'checked', 'checked'])
    // 出错那一行多的是**目录里那句人话**，而且它进 tooltip 不进正文；执行方逐字原话只进抽屉。
    expect(screen.getByTitle('Manual verification required')).toBeTruthy()
    expect(screen.queryByText('Manual verification required')).toBeNull()
    expect(screen.queryByText('要人工验证码：这一轮按口径停手')).toBeNull()

    // 正常态不写任何状态句子。
    for (const word of ['Connected', 'Not connected', 'Connection problem', 'Never ran', 'Last run', 'Turned off manually']) {
      expect(screen.queryByText(word)).toBeNull()
    }
  })

  it('shows the intro the source itself declared, and nothing when it did not', async () => {
    // 配置卡第三格（用户 11-07 拍「加 summary 声明」）：声明有就画一行，没声明整行不画——不许前端编。
    getSources.mockResolvedValue(payload([
      row({ enabled: true, has_builder: true, source: 'wechat', status: 'connected', summary: '本机微信的会话与群聊' }),
      row({ enabled: true, has_builder: true, source: 'zju', status: 'connected' })
    ]))

    render(<SourcesSettings />)

    await waitFor(() => expect(screen.getByText('本机微信的会话与群聊')).toBeTruthy())
    expect(screen.queryByText('学在浙大：作业与截止')).toBeNull()
  })

  it('does not draw an off switch for a switch it could not read', async () => {
    getSources.mockResolvedValue(payload([row({ enabled: null, has_builder: null, source: 'wechat', status: 'disconnected' })]))

    const { container } = render(<SourcesSettings />)

    await waitFor(() => expect(switches(container).length).toBe(1))

    expect((switches(container)[0] as HTMLButtonElement).disabled).toBe(true)
    expect(switches(container)[0].getAttribute('data-state')).toBe('unchecked')
  })

  it('opens the drawer on the row, with the readings that used to be invisible', async () => {
    // 旧屏问不到"这条到底采到东西没有"：行上那个数读的是日程库，池里 371 条显示成 0。
    // 上一次/下一次都按**现在**算：写死一个时刻的夹具过一天就从「in 4 h」变成「4 h ago」，
    // 而那句断言钉的是"绝对时刻不上屏、屏上说多久以前/以后"，不是某一个日期。
    const lastRun = new Date(Date.now() - 2 * 86_400_000).toISOString()
    const nextRun = new Date(Date.now() + 4 * 3_600_000).toISOString()

    getSources.mockResolvedValue(payload([
      row({ enabled: true, has_builder: true, last_run_at: lastRun, next_run_at: nextRun, pool_count: 371, pool_kinds: { class: 65, major: 238 }, source: 'zdbk', status: 'connected', status_code: 'live' }),
      // 关着的一条：它没有"下一次"，所以那一格写破折号，不写「跟着每一轮」（那句话对一条停用的源是假的）。
      // 关着的一条：它没有“下一次”，那一格写破折号（那句话对停用的源是假的）。
      row({ enabled: false, source: 'timetable', status: 'disconnected', status_code: 'off' }),
      // 按会话准入的那一条：名单挂在它自己那一行下面（画不画由后端那句声明决定）。
      row({ conversation_scoped: true, enabled: true, has_builder: true, source: 'wechat', status: 'connected' })
    ]))

    render(<SourcesSettings />)
    await waitFor(() => expect(screen.getByText('Source with no recorded name')).toBeTruthy())

    expect(screen.queryByTestId('source-drawer-zdbk')).toBeNull()
    fireEvent.click(screen.getByText('Source with no recorded name'))

    await waitFor(() => expect(screen.getByTestId('source-drawer-zdbk')).toBeTruthy())
    const drawer = screen.getByTestId('source-drawer-zdbk').textContent ?? ''
    // 用户 10-23：「下一次（显示多久之前，不要显示一个时间）」⇒ 绝对时刻**不上屏**。
    expect(drawer).not.toContain(lastRun)
    expect(drawer).not.toContain(nextRun)
    expect(drawer).toMatch(/(h|d) ago/)
    expect(drawer).toMatch(/in \d+ (h|min|d)/)
    // 通用那几格还在：原因、频率；池里/日程里压成一行小字。
    expect(drawer).toContain('Reason')
    expect(drawer).toContain('Last collection succeeded')
    expect(drawer).toContain('Frequency')
    expect(drawer).toContain('Every round')
    expect(drawer).toContain('371')
    expect(drawer).toContain('class 65')

    fireEvent.click(screen.getByText('Timetable'))

    await waitFor(() => expect(screen.getByTestId('source-drawer-timetable')).toBeTruthy())
    // 关着的一条没有"下一次"：那一格是破折号（频率那一格照旧说它跟着每一轮）。
    expect(screen.getByTestId('source-drawer-timetable').textContent).toContain('—')
    // 名单只跟着“按会话准入”的那一条：没声明的那两条一块都不画。
    expect(screen.queryByTestId('source-talkers-zdbk')).toBeNull()
    expect(screen.queryByTestId('source-talkers-timetable')).toBeNull()

    // 名字在屏上出现两处（可见标题 + 开关的无障碍名），点标题那一处。
    fireEvent.click(screen.getAllByText('WeChat')[0])

    await waitFor(() => expect(screen.getByTestId('source-talkers-wechat')).toBeTruthy())
    // 微信与钉钉看的是同一块面板：这一条钉的是「挂上了」，不是它自己怎么画。
    expect(screen.getByTestId('conversations-wechat')).toBeTruthy()
    expect(screen.getByText('工程组')).toBeTruthy()
  })

  it('keeps the executor\'s own sentence one click away, not on the row', async () => {
    // 出错那一行给人话（目录里查的那句），逐字原话收进抽屉——两个都要，但位置不同。
    getSources.mockResolvedValue(payload([
      row({
        enabled: true,
        source: 'dingtalk',
        status: 'error',
        status_code: 'internal',
        status_detail: '注册表说这条在采，但没有任何一方构造得出它的采集器',
      })
    ]))

    render(<SourcesSettings />)
    await waitFor(() => expect(screen.getByText('DingTalk')).toBeTruthy())

    expect(screen.getByTitle('The local collector is not ready')).toBeTruthy()
    expect(screen.queryByText('The local collector is not ready')).toBeNull()
    expect(screen.queryByText(/没有任何一方构造得出/)).toBeNull()

    fireEvent.click(screen.getByText('DingTalk'))

    await waitFor(() => expect(screen.getByTestId('source-drawer-dingtalk')).toBeTruthy())
    expect(screen.getByTestId('source-run-note-dingtalk').textContent)
      .toContain('注册表说这条在采，但没有任何一方构造得出它的采集器')
    expect(screen.getByTestId('source-drawer-dingtalk').textContent).toContain('The local collector is not ready')
  })

  it('says the silent round out loud even while the pill stays green', async () => {
    // 微信那行 10-27 的真形状：`not_listening` 两边词表都不在 ⇒ 活性把它盖成 connected/live，
    // 屏幕上原先没地方说这句。现在抽屉里那一行**用目录里的人话**，逐字原话只当兜底。
    getSources.mockResolvedValue(payload([
      row({
        enabled: true,
        source: 'wechat',
        status: 'connected',
        status_code: 'live',
        last_state: 'not_listening',
        status_detail: '5030 没在应答',
      })
    ]))

    render(<SourcesSettings />)
    await waitFor(() => expect(screen.getAllByText('WeChat').length).toBeGreaterThan(0))
    fireEvent.click(screen.getAllByText('WeChat')[0])

    await waitFor(() => expect(screen.getByTestId('source-drawer-wechat')).toBeTruthy())
    expect(screen.getByTestId('source-run-note-wechat').textContent)
      .toContain('The collection service did not answer')
  })

  it('does not blame the user for a source that was never switched on', async () => {
    // `enabled_origin=spec` ⇒ 后端给 never_enabled；「已手动停用」只能留给他真的关过的那一行。
    getSources.mockResolvedValue(payload([
      row({
        enabled: false,
        enabled_origin: 'spec',
        source: 'timetable',
        category: 'site',
        status: 'disconnected',
        status_code: 'never_enabled',
      })
    ]))

    render(<SourcesSettings />)
    await waitFor(() => expect(screen.getAllByText('Timetable').length).toBeGreaterThan(0))
    // 行上只有胶囊，原因在抽屉那一格（10-22 拍的就是"行上三个形态，报错才多一句"）——
    // 所以这里要判的是抽屉里那句"原因"到底说给谁听。
    fireEvent.click(screen.getAllByText('Timetable')[0])

    await waitFor(() => expect(screen.getByTestId('source-drawer-timetable')).toBeTruthy())
    expect(screen.getByTestId('source-drawer-timetable').textContent).toContain('Never enabled')
    expect(screen.getByTestId('source-drawer-timetable').textContent).not.toContain('Turned off manually')
  })

  it('sends the click to the switch only when the source is configured', async () => {
    setSourceEnabled.mockResolvedValue(undefined)
    getSources.mockResolvedValue(payload([
      row({ enabled: false, has_builder: true, source: 'wechat', status: 'disconnected' })
    ]))

    const { container } = render(<SourcesSettings />)
    await waitFor(() => expect(switches(container).length).toBe(1))
    fireEvent.click(switches(container)[0])

    await waitFor(() => expect(setSourceEnabled).toHaveBeenCalledWith('wechat', true))
    // 没有本机服务的信源：开关之后**不多说话**（用户 10-23 要的是"这条有进程就说进程"，不是每条都弹一句）。
    expect(notify).not.toHaveBeenCalled()
  })

  it('says whether the own service of a source actually came up', async () => {
    // 用户 10-23：「微信那个按钮形同虚设。我打开还是关闭都是显示未连接」⇒ 开关现在会真的
    // 拉起/收掉那条自己的服务，而屏上要说得出**它到底活没活**（后端回读数，句子在四语目录里）。
    setSourceEnabled.mockResolvedValue({ action: 'started_not_listening', detail: '后端那句原文',
                                         listening: false, port: 5030 })
    getSources.mockResolvedValue(payload([
      row({ enabled: false, has_builder: true, source: 'wechat', status: 'disconnected' })
    ]))

    const { container } = render(<SourcesSettings />)
    await waitFor(() => expect(switches(container).length).toBe(1))
    fireEvent.click(switches(container)[0])

    await waitFor(() => expect(notify).toHaveBeenCalledWith(expect.objectContaining({
      kind: 'error',
      message: 'Switch is on, but the collection service did not come up'
    })))
    expect(screen.queryByText('后端那句原文')).toBeNull()
  })

  it('guides an unconfigured source into the form instead of flipping a dead switch', async () => {
    // 用户 11-05：「switch 初始状态都应该是一个 + 号。点击后会指引用户配置。」
    // 所以没配过的那一行**根本没有开关**——是一颗加号；点它进引导并聚焦第一格。
    const ICS = { help: '', key: 'ics_path', kind: 'path' as const, label: 'Path to the .ics file', required: true }

    getSources.mockResolvedValue(payload([
      row({ category: 'site', enabled: false, has_builder: true, setup: {}, setup_fields: [ICS], source: 'timetable', status: 'disconnected' })
    ]))

    const { container } = render(<SourcesSettings />)
    await waitFor(() => expect(screen.getByTestId('source-configure-timetable')).toBeTruthy())
    expect(switches(container).length).toBe(0)
    fireEvent.click(screen.getByTestId('source-configure-timetable'))

    expect(setSourceEnabled).not.toHaveBeenCalled()
    await waitFor(() => expect(screen.getByTestId('source-drawer-timetable')).toBeTruthy())
    expect(document.activeElement).toBe(screen.getByLabelText('Path to the .ics file'))
  })

  it('draws the plus for a source the backend says is not configured yet', async () => {
    // 11-08：微信／钉钉／幕布那三条**一个必填格都没有**，从前这一层只按 required 项
    // 自己判（`setup_fields` 空 ⇒ 恒判成「配好了」），于是加号变成了开关——
    // 用户 11-08 现场：「用户明明什么都没有配置。钉钉、幕布和微信左边就从加号变成开关了」。
    // 现在判据在后端（`needs_setup`），这一层只画它给的那一格。
    getSources.mockResolvedValue(payload([
      row({
        category: 'software',
        enabled: false,
        has_builder: true,
        needs_setup: true,
        setup: {},
        setup_fields: [],
        source: 'wechat',
        status: 'disconnected'
      })
    ]))

    const { container } = render(<SourcesSettings />)

    await waitFor(() => expect(screen.getByTestId('source-configure-wechat')).toBeTruthy())
    expect(switches(container).length).toBe(0)
  })

  it('draws the switch once the backend says it is configured', async () => {
    getSources.mockResolvedValue(payload([
      row({
        category: 'software',
        enabled: true,
        has_builder: true,
        needs_setup: false,
        setup: {},
        setup_fields: [],
        source: 'wechat',
        status: 'connected'
      })
    ]))

    const { container } = render(<SourcesSettings />)

    await waitFor(() => expect(switches(container).length).toBe(1))
    expect(screen.queryByTestId('source-configure-wechat')).toBeNull()
  })

  it('shows the step the user has to take, and a way to tell the product it is done', async () => {
    // 用户 11-08：「如果用户点击配置了就引导用户登录或者下载软件」——
    // 点那颗加号进抽屉之后，那里得有**可做的一步**，不是一片空白。
    getSources.mockResolvedValue(payload([
      row({
        category: 'software',
        enabled: false,
        has_builder: true,
        needs_setup: true,
        setup: {},
        setup_fields: [],
        setup_guide: {
          action: 'Download ChatLog',
          detail: 'Install it and sign in to WeChat, then check again.',
          title: 'WeChat message collector',
          url: 'https://example.test/chatlog'
        },
        source: 'wechat',
        status: 'disconnected'
      })
    ]))

    render(<SourcesSettings />)
    await waitFor(() => expect(screen.getByTestId('source-configure-wechat')).toBeTruthy())
    fireEvent.click(screen.getByTestId('source-configure-wechat'))

    await waitFor(() => expect(screen.getByTestId('source-guide-wechat')).toBeTruthy())
    expect(screen.getByText('WeChat message collector')).toBeTruthy()
    expect(screen.getByText('Download ChatLog')).toBeTruthy()

    prepareSource.mockResolvedValue({ detail: '密钥到手了', ok: true })
    fireEvent.click(screen.getByRole('button', { name: 'Check again' }))

    await waitFor(() => expect(prepareSource).toHaveBeenCalledWith('wechat'))
  })

  it('syncs from inside the drawer, by the executor’s own words', async () => {
    getSources.mockResolvedValue(payload([
      row({ enabled: true, has_builder: true, source: 'dingtalk', status: 'disconnected' })
    ]))
    trySource.mockResolvedValue({
      detail: '注册表说这条在采，但没有任何一方构造得出它的采集器 ⇒ 不会有东西进来',
      ok: false,
      source: 'dingtalk',
      state: 'no_builder'
    })

    render(<SourcesSettings />)
    fireEvent.click(await screen.findByText('DingTalk'))
    fireEvent.click(await screen.findByRole('button', { name: 'Sync now' }))

    await waitFor(() => expect(trySource).toHaveBeenCalledWith('dingtalk'))
    await waitFor(() => expect(notify).toHaveBeenCalled())
    expect((notify.mock.calls.at(-1)?.[0] as { message: string }).message)
      .toBe('注册表说这条在采，但没有任何一方构造得出它的采集器 ⇒ 不会有东西进来')
  })

  it('shows the site icon the backend fetched, not a letter', async () => {
    getSources.mockResolvedValue(payload([
      row({ category: 'site', enabled: true, has_builder: true, icon: 'data:image/png;base64,AAA', source: 'zdbk', status: 'connected' })
    ]))

    render(<SourcesSettings />)

    await waitFor(() => expect(screen.getByTestId('source-avatar-img-zdbk').querySelector('img')?.getAttribute('src'))
      .toBe('data:image/png;base64,AAA'))
  })

  it('never prints a raw source id when the display name is missing', async () => {
    getSources.mockResolvedValue(payload([row({ enabled: true, has_builder: true, source: 'brand-new-thing', status: 'connected' })]))

    render(<SourcesSettings />)

    await waitFor(() => expect(screen.getByText('Source with no recorded name')).toBeTruthy())
    expect(screen.queryByText('brand-new-thing')).toBeNull()
  })

  it('names a third-party source by the site it declared', async () => {
    // 用户 10-24：「网站就显示网站名就行了」。第三方包没进这张表，它那一行照样有名字——
    // 名字来自后端那一格读数（声明名或站点自报的名），不是界面替它起的类目词。
    getSources.mockResolvedValue(payload([
      row({ category: 'site', display_name: '本科教学管理信息服务平台', enabled: true, has_builder: true, source: 'zdbk', status: 'connected' })
    ]))

    render(<SourcesSettings />)

    await waitFor(() => expect(screen.getByText('本科教学管理信息服务平台')).toBeTruthy())
  })

  it('still lets the language catalogue name our own sources first', async () => {
    // 与 `setup_fields.label` 同一套路：声明给缺省值，四语目录优先。这一条钉的是**次序**——
    // 反过来就会把「微信」画成站方那句营销话。
    getSources.mockResolvedValue(payload([
      row({ display_name: '抓来的那个名', enabled: true, has_builder: true, source: 'zju', status: 'connected' })
    ]))

    render(<SourcesSettings />)

    await waitFor(() => expect(screen.getByText('Academic affairs (ZJU)')).toBeTruthy())
    expect(screen.queryByText('抓来的那个名')).toBeNull()
  })

  it('prints what the machine answered, verbatim, in the drawer', async () => {
    // 探针那句是**读数**（哪个目录、第几代加密），界面不转述（P6）；行上那一格仍然是
    // 「未连接」加目录里那句人话——红点留给真的故障。
    getSources.mockResolvedValue(payload([
      row({
        category: 'software',
        enabled: true,
        has_builder: false,
        probe: { code: 'client_not_logged_in', detail: '本地库在位：D:/x/dingtalk_encrypt.db（v3）', ready: false },
        source: 'dingtalk',
        status: 'disconnected',
        status_code: 'client_not_logged_in'
      })
    ]))

    render(<SourcesSettings />)
    fireEvent.click(await screen.findByRole('button', { name: /DingTalk/ }))

    await waitFor(() => expect(screen.getByTestId('source-probe-dingtalk').textContent)
      .toContain('本地库在位：D:/x/dingtalk_encrypt.db（v3）'))
    expect(screen.getByTestId('source-probe-dingtalk').textContent).toContain('Local prerequisite')
  })

  it('says "could not read" instead of drawing an empty list', async () => {
    getSources.mockRejectedValue(new Error('offline'))

    render(<SourcesSettings />)

    await waitFor(() => expect(screen.getByTestId('sources-failed')).toBeTruthy())
  })

  it('degrades to that same row when the payload has no categories — it does NOT take the app down', async () => {
    // 装机现场真崩过一次：老后端回的 data 没有 `categories`，根 error boundary 把整个应用收走。
    getSources.mockResolvedValue({ ...payload([]), categories: undefined } as unknown as SourcesPayload)

    render(<SourcesSettings />)

    await waitFor(() => expect(screen.getByTestId('sources-failed')).toBeTruthy())
  })

  it('degrades to that same row when the payload has no sources either', async () => {
    getSources.mockResolvedValue({ checked_at: 'x', verdict: 'n/a' } as unknown as SourcesPayload)

    render(<SourcesSettings />)

    await waitFor(() => expect(screen.getByTestId('sources-failed')).toBeTruthy())
  })
})

describe('what does not get rendered', () => {
  it('hides the empty categories entirely', async () => {
    getSources.mockResolvedValue(payload([row({ enabled: true, has_builder: true, source: 'wechat', state: 'never' })]))

    render(<SourcesSettings />)

    await waitFor(() => expect(screen.getByTestId('source-group-software')).toBeTruthy())
    expect(screen.queryByTestId('source-group-feed')).toBeNull()
    expect(screen.queryByTestId('source-group-device')).toBeNull()
    expect(screen.queryByText('Nothing connected in this category yet.')).toBeNull()
  })

  it('still shows "bring your own" because that one holds an action', async () => {
    getSources.mockResolvedValue(payload([row({ enabled: true, has_builder: true, source: 'wechat', state: 'never' })]))

    render(<SourcesSettings />)

    await waitFor(() => expect(screen.getByTestId('source-group-custom')).toBeTruthy())
    expect(screen.getByTestId('external-sources')).toBeTruthy()
  })

  it('says "bring your own" is not a category that only says "nothing here"', async () => {
    getSources.mockResolvedValue(payload([]))

    render(<SourcesSettings />)

    await waitFor(() => expect(screen.getByTestId('external-sources')).toBeTruthy())
    // 装包那一格只留**一句**——上一版是两段散文。
    expect(screen.getByText("Installing runs that package's own code.")).toBeTruthy()
  })
})

describe('the drawer’s form', () => {
  it('lets the system file picker fill a path field instead of making him type it', async () => {
    // 裁定 203 第 2 条：路径这一格不许手抄。桌面壳在 ⇒ 旁边一枚「浏览」，选完填进同一格。
    picker.mockClear()
    ;(window as { plobiDesktop?: unknown }).plobiDesktop = { selectPaths: vi.fn() }
    await openDrawer(row({
      category: 'site',
      enabled: true,
      has_builder: true,
      setup_fields: [
        { help: 'Absolute path on this machine.', key: 'ics_path', kind: 'path', label: 'Path to the .ics file', required: true }
      ],
      source: 'timetable',
      status: 'disconnected'
    }), 'Timetable')

    fireEvent.click(screen.getByRole('button', { name: 'Browse' }))

    await waitFor(() => expect(picker).toHaveBeenCalledTimes(1))
    expect(picker).toHaveBeenCalledWith(expect.objectContaining({ directories: false, multiple: false }))
    expect((screen.getByLabelText('Path to the .ics file') as HTMLInputElement).value).toBe('D:/school/课程.ics')

    delete (window as { plobiDesktop?: unknown }).plobiDesktop
  })

  it('keeps the plain box when there is no shell to browse with', async () => {
    // 没有桌面壳（测试环境、非桌面构建）⇒ 不许画一枚按了没反应的钮。
    delete (window as { plobiDesktop?: unknown }).plobiDesktop
    await openDrawer(row({
      category: 'site',
      enabled: true,
      has_builder: true,
      setup_fields: [
        { help: 'Absolute path on this machine.', key: 'ics_path', kind: 'path', label: 'Path to the .ics file', required: true }
      ],
      source: 'timetable',
      status: 'disconnected'
    }), 'Timetable')

    expect(screen.queryByRole('button', { name: 'Browse' })).toBeNull()
    expect(screen.getByLabelText('Path to the .ics file')).toBeTruthy()
  })

  const ICS = { help: 'Absolute path on this machine.', key: 'ics_path', kind: 'path' as const, label: 'Path to the .ics file', required: true }

  async function openDrawer(rowInput: SourceRow, displayName: string) {
    getSources.mockResolvedValue(payload([rowInput]))
    render(<SourcesSettings />)
    fireEvent.click(await screen.findByText(displayName))

    await waitFor(() => expect(screen.getByTestId(`source-drawer-${rowInput.source}`)).toBeTruthy())
  }

  it('holds the form only after the row is opened', async () => {
    await openDrawer(row({ category: 'site', enabled: true, has_builder: true, setup_fields: [ICS], source: 'timetable', status: 'disconnected' }), 'Timetable')

    expect(screen.getByTestId('setup-timetable')).toBeTruthy()
  })

  it('draws no form for a source that declares no fields', async () => {
    // 微信首次配置要的是扫码与密钥，两样都不在这一层 ⇒ 抽屉里就是没有那片表单，
    // 而不是给一片填不出东西的空表单。
    await openDrawer(row({ enabled: true, has_builder: true, source: 'dingtalk', status: 'disconnected' }), 'DingTalk')

    expect(screen.queryByTestId('setup-dingtalk')).toBeNull()
  })

  it('draws only the fields the source itself declared, and falls back to its label', async () => {
    await openDrawer(row({
      category: 'site',
      enabled: true,
      has_builder: true,
      setup_fields: [{ ...ICS, key: 'third_party_thing', label: 'Their own field' }],
      source: 'timetable',
      status: 'disconnected'
    }), 'Timetable')

    expect(screen.getByLabelText('Their own field')).toBeTruthy()
    expect(screen.queryByLabelText('Path to the .ics file')).toBeNull()
  })

  it('puts that sentence beside EVERY kind of field — not only the path one', async () => {
    // 裁定 203 第 1 条：进界面的格子，旁边要写清"去哪拿这个东西"。旧版只在 `kind === 'path'`
    // 时把 help 当占位符 ⇒ 授权码那一格（`secret`）最卡人，却连一句声明都看不见。
    await openDrawer(row({
      enabled: true,
      has_builder: true,
      setup_fields: [
        { help: 'Their own hint', key: 'data_thing', kind: 'secret', label: 'Their secret', required: true },
        { help: 'Path hint from the backend', key: 'ics_path', kind: 'path', label: 'Path', required: true }
      ],
      source: 'zju',
      status: 'disconnected'
    }), 'Academic affairs (ZJU)')

    // 语言目录里有这句就用目录的（四语），没有才退回这条信源自己声明的 help（第三方包零改动也有一句）
    expect(screen.getByTestId('field-help-data_thing').textContent).toBe('Catalog sentence beside a secret field')
    expect(screen.getByTestId('field-help-ics_path').textContent).toBe('Path hint from the backend')
  })

  it('will not save while a required field is empty', async () => {
    await openDrawer(row({ category: 'site', enabled: true, has_builder: true, setup_fields: [ICS], source: 'timetable', status: 'disconnected' }), 'Timetable')

    expect((screen.getByRole('button', { name: 'Save' }) as HTMLButtonElement).disabled).toBe(true)
    expect(saveSourceSetup).not.toHaveBeenCalled()
  })

  it('sends only the filled fields, never an empty string', async () => {
    saveSourceSetup.mockResolvedValue(undefined)
    await openDrawer(row({
      category: 'site',
      enabled: true,
      has_builder: true,
      setup_fields: [ICS, { help: '', key: 'note', kind: 'text', label: 'Note', required: false }],
      source: 'timetable',
      status: 'disconnected'
    }), 'Timetable')

    fireEvent.change(screen.getByLabelText('Path to the .ics file'), { target: { value: 'D:/x.ics' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))

    await waitFor(() => expect(saveSourceSetup).toHaveBeenCalledWith('timetable', { ics_path: 'D:/x.ics' }))
  })

  /* 草稿模型的两条闸，钉的是**提交时机**：这一屏和 `DraftInput` 是同一族的两条流水线
     （本地 `values` 草稿 ＋ 那一颗 Save），别让它某天退回"每键落库"。 */
  it('keeps the setup form a draft: typing writes nothing, one click writes once', async () => {
    saveSourceSetup.mockResolvedValue(undefined)
    await openDrawer(row({
      category: 'site',
      enabled: true,
      has_builder: true,
      setup_fields: [ICS],
      source: 'timetable',
      status: 'disconnected'
    }), 'Timetable')

    fireEvent.change(screen.getByLabelText('Path to the .ics file'), { target: { value: 'D:/x.ics' } })

    expect(saveSourceSetup).not.toHaveBeenCalled()

    fireEvent.click(screen.getByRole('button', { name: 'Save' }))

    await waitFor(() => expect(saveSourceSetup).toHaveBeenCalledTimes(1))
    expect(saveSourceSetup).toHaveBeenCalledWith('timetable', { ics_path: 'D:/x.ics' })
  })

  it('still sends the empty cadence, because empty means every round', async () => {
    // 「空的**不送**」有唯一一个例外：频率那一格的空串本身就是一档（每一轮）。
    // 漏掉它 ⇒ 用户把频率拨回"每一轮"之后永远存不回去（10-23 修的就是这个）。
    saveSourceSetup.mockResolvedValue(undefined)
    await openDrawer(row({
      category: 'site',
      enabled: true,
      has_builder: true,
      setup: {},
      setup_fields: [{ help: '', key: 'cadence', kind: 'cadence' as const, label: 'Collection cadence', required: false }],
      source: 'timetable',
      status: 'connected'
    }), 'Timetable')

    fireEvent.click(screen.getByRole('button', { name: 'Save' }))

    await waitFor(() => expect(saveSourceSetup).toHaveBeenCalledWith('timetable', { cadence: '' }))
  })

  it('masks a declared secret and never prefills it', async () => {
    // 用户 10-22：「密码什么的就不要明文显示。用星号」。
    // 旧版这条是反的（"不许有掩码框，因为声明层声明不出密钥"）——声明层现在能声明了，
    // 于是这一格钉的是两件事：**type=password**，且**这里永远没有它的旧值**
    // （后端只回"设过没有"，所以掩码框里不许出现一串星号假装是原值）。
    await openDrawer(row({
      category: 'site',
      enabled: true,
      has_builder: true,
      secrets: { password: true },
      setup: {},
      setup_fields: [{ help: '', key: 'password', kind: 'secret', label: 'Password', required: true }],
      source: 'timetable',
      status: 'connected'
    }), 'Timetable')

    const box = screen.getByLabelText('Password') as HTMLInputElement

    expect(box.type).toBe('password')
    expect(box.value).toBe('')
  })

  it('reads minutes and days back as words, not as the stored string', async () => {
    // 旋钮今天能存 `every 30m` 与 `every 2d`，而行上那格（`frequencyLabel`）从前只认小时：
    // 存得出去、读不回来 ⇒ 抽屉里那一格退成 `every 30m` 这种机器词（屏幕文案纪律：机器词不上屏）。
    await openDrawer(row({
      cadence: 'every 30m',
      category: 'software',
      enabled: true,
      has_builder: true,
      source: 'mubu',
      status: 'connected'
    }), 'Mubu')

    expect(screen.getByTestId('source-drawer-mubu').textContent).toContain('Every 30 minutes')
    expect(screen.getByTestId('source-drawer-mubu').textContent).not.toContain('every 30m')
  })

  it('reads a two-day cadence back as words too', async () => {
    await openDrawer(row({
      cadence: 'every 2d',
      category: 'software',
      enabled: true,
      has_builder: true,
      source: 'mubu',
      status: 'connected'
    }), 'Mubu')

    expect(screen.getByTestId('source-drawer-mubu').textContent).toContain('Every 2 days')
    expect(screen.getByTestId('source-drawer-mubu').textContent).not.toContain('every 2d')
  })

  it('turns one dial for the cadence, with a number and a unit beside it', async () => {
    // 用户 10-27：「cron 我说了不用设计这么多挡位。你就做一个旋钮……往一遍旋就是频率越来越高……
    // 然后旁边放一个框。可以调整单位和具体数字」。上一版的四颗模式钮整排撤掉——
    // 这条测试就是钉"它不许回来"，同时钉存出去的仍是 `cadence.py` 认的那一句。
    saveSourceSetup.mockResolvedValue(undefined)
    await openDrawer(row({
      category: 'site',
      enabled: true,
      has_builder: true,
      setup: { cadence: 'every 6h' },
      setup_fields: [
        { help: '', key: 'cadence', kind: 'cadence', label: 'Collection cadence', required: false }
      ],
      source: 'timetable',
      status: 'connected'
    }), 'Timetable')

    const field = () => screen.getByTestId('cadence-field')
    const dial = screen.getByRole('slider', { name: 'Collection frequency dial' })

    // 挡位整排不许回来，也不许退回下拉或裸 cron 文本框。
    for (const name of ['Every round', 'Every few hours', 'Daily', 'Weekly']) {
      expect(screen.queryByRole('button', { name })).toBeNull()
    }

    expect(screen.queryByRole('combobox', { name: 'Collection cadence' })).toBeNull()
    expect(screen.queryByRole('textbox', { name: 'Collection cadence' })).toBeNull()
    // 存量那一句读得回来：旋钮停在"每 6 小时"，旁边那两格说的是同一件事。
    expect(dial.getAttribute('aria-valuetext')).toBe('Every 6 hours')
    expect((screen.getByRole('spinbutton', { name: 'Every' }) as HTMLInputElement).value).toBe('6')
    expect((screen.getByRole('combobox', { name: 'Unit' }) as HTMLSelectElement).value).toBe('h')

    // 往右一档 = 更勤（顺时针方向由用户拍），存的还是 `every Nh` 那一句整齐写法。
    fireEvent.keyDown(dial, { key: 'ArrowRight' })
    expect(field().getAttribute('data-cadence')).toBe('every 4h')
    // 那两格管精确值：改数字不动单位，换单位不动数字。
    fireEvent.change(screen.getByRole('spinbutton', { name: 'Every' }), { target: { value: '3' } })
    expect(field().getAttribute('data-cadence')).toBe('every 3h')
    fireEvent.change(screen.getByRole('combobox', { name: 'Unit' }), { target: { value: 'd' } })
    expect(field().getAttribute('data-cadence')).toBe('every 3d')

    // 最左那一格＝跟着全局每一轮，存的是空串（不是把上一句留在文件里）；最右是 5 分钟。
    for (let i = 0; i < 24; i += 1) {
      fireEvent.keyDown(dial, { key: 'ArrowLeft' })
    }

    expect(dial.getAttribute('aria-valuetext')).toBe('Every round')
    expect(field().getAttribute('data-cadence')).toBe('')

    for (let i = 0; i < 24; i += 1) {
      fireEvent.keyDown(dial, { key: 'ArrowRight' })
    }

    expect(dial.getAttribute('aria-valuetext')).toBe('Every 5 minutes')
    expect(field().getAttribute('data-cadence')).toBe('every 5m')
  })

})

describe('bring your own', () => {
  it('will not install an empty name', async () => {
    getSources.mockResolvedValue(payload([]))

    render(<SourcesSettings />)

    await waitFor(() => expect(screen.getByTestId('external-sources')).toBeTruthy())
    expect((screen.getByRole('button', { name: 'Install' }) as HTMLButtonElement).disabled).toBe(true)
  })

  it('sends the name as typed and does not validate it here', async () => {
    // 后端才是权威（它还拒版本约束 / extras / URL）。前端提前拦一半只会让人
    // 以为「我能填的都行」，而真的那句拒绝理由会在日志里。
    getSources.mockResolvedValue(payload([]))
    installExternalPackage.mockResolvedValue('collectors-install-abc')
    getActionStatus.mockResolvedValue({ exit_code: 0, lines: ['装上了'], name: 'x', running: false })

    render(<SourcesSettings />)
    await waitFor(() => expect(screen.getByTestId('external-sources')).toBeTruthy())
    fireEvent.change(screen.getByLabelText('Package name'), { target: { value: 'evil==1.0' } })
    fireEvent.click(screen.getByRole('button', { name: 'Install' }))

    await waitFor(() => expect(installExternalPackage).toHaveBeenCalledWith('evil==1.0'))
  })

  it('shows the log lines the run produced', async () => {
    getSources.mockResolvedValue(payload([]))
    installExternalPackage.mockResolvedValue('collectors-install-abc')
    getActionStatus.mockResolvedValue({
      exit_code: 1,
      lines: ['ERROR: Could not find a version that satisfies the requirement x'],
      name: 'x',
      running: false
    })

    render(<SourcesSettings />)
    await waitFor(() => expect(screen.getByTestId('external-sources')).toBeTruthy())
    fireEvent.change(screen.getByLabelText('Package name'), { target: { value: 'x' } })
    fireEvent.click(screen.getByRole('button', { name: 'Install' }))

    // 原样显示，不转述 —— pip 自己说的那句话就是排障用的那句话。
    await waitFor(() =>
      expect(screen.getByTestId('external-log').textContent)
        .toContain('Could not find a version that satisfies the requirement x')
    )
  })

  it('reports a failed run as a failure even though the package list came back fine', async () => {
    getSources.mockResolvedValue(payload([]))
    installExternalPackage.mockResolvedValue('collectors-install-abc')
    getActionStatus.mockResolvedValue({ exit_code: 1, lines: ['boom'], name: 'x', running: false })

    render(<SourcesSettings />)
    await waitFor(() => expect(screen.getByTestId('external-sources')).toBeTruthy())
    fireEvent.change(screen.getByLabelText('Package name'), { target: { value: 'x' } })
    fireEvent.click(screen.getByRole('button', { name: 'Install' }))

    await waitFor(() => expect(notify).toHaveBeenCalled())
    expect((notify.mock.calls.at(-1)?.[0] as { kind?: string }).kind).toBe('error')
  })

  it('re-reads the source list afterwards so a newly installed source shows up', async () => {
    getSources.mockResolvedValue(payload([]))
    installExternalPackage.mockResolvedValue('collectors-install-abc')
    getActionStatus.mockResolvedValue({ exit_code: 0, lines: ['ok'], name: 'x', running: false })

    render(<SourcesSettings />)
    await waitFor(() => expect(screen.getByTestId('external-sources')).toBeTruthy())
    fireEvent.change(screen.getByLabelText('Package name'), { target: { value: 'x' } })
    fireEvent.click(screen.getByRole('button', { name: 'Install' }))

    // 装完不重读的话，用户看到的是"装成功了但那一条没出现"，而那最容易被读成装失败。
    await waitFor(() => expect(getSources).toHaveBeenCalledTimes(2))
  })

  it('lists an installed package and offers to remove it', async () => {
    getSources.mockResolvedValue(payload([]))
    getExternalPackages.mockResolvedValue([
      { distribution: 'plobi-collector-x', entry_point: 'plobi_collector_x', load_error: null, source: 'x' }
    ])

    render(<SourcesSettings />)

    await waitFor(() => expect(screen.getByText('x')).toBeTruthy())
    expect(screen.getByRole('button', { name: 'Remove' })).toBeTruthy()
  })

  it('says a package failed to load rather than hiding it', async () => {
    // 装上了但载不进来是一个**读数**，不是"这个包不存在"。
    getSources.mockResolvedValue(payload([]))
    getExternalPackages.mockResolvedValue([
      {
        distribution: 'broken-collector',
        entry_point: 'broken',
        load_error: '这个包装上了但载不进来。',
        source: null
      }
    ])

    render(<SourcesSettings />)

    await waitFor(() => expect(screen.getByText('这个包装上了但载不进来。')).toBeTruthy())
  })
})

describe('the categories fold', () => {
  // 折叠的三态里，**空表＝"没动过"**，这时候段开不开才由读数决定。这一族的每条用例都自己清表，
  // 因为上面那一条默认把每一段都记成"他明说展开"（那些用例讲的是行与抽屉，不是折叠）。
  beforeEach(() => {
    $fold.set({})
  })

  it('opens only the group with something broken, and does not draw the rows of the rest', async () => {
    getSources.mockResolvedValue(payload([
      row({ enabled: true, has_builder: true, source: 'wechat', status: 'connected' }),
      row({ category: 'site', enabled: true, has_builder: true, source: 'zju', status: 'error', status_code: 'captcha_required' })
    ]))

    render(<SourcesSettings />)

    await waitFor(() => expect(screen.getByTestId('source-group-site-toggle')).toBeTruthy())
    expect(screen.getByTestId('source-group-site-toggle').getAttribute('aria-expanded')).toBe('true')
    expect(screen.getAllByText('Academic affairs (ZJU)').length).toBeGreaterThan(0)

    // 没报错的那段收起之后，它那些行**不在 DOM 里**（不是 display:none）——
    // 178 行那种名单折起来还留在树里，折叠就只剩视觉、没有性能那句话可说。
    expect(screen.getByTestId('source-group-software-toggle').getAttribute('aria-expanded')).toBe('false')
    expect(screen.queryByText('WeChat')).toBeNull()
  })

  it('hangs the rows under the header, not beside it', async () => {
    // 用户 11-05：「我们的 UI 也没有和别的界面统一」⇒ 行住进 `.dl-card`（与 Model／Appearance
    // 同源的那份卡壳），组抬头在卡外。10-26 那条「缩进＋左边界」被这一条取代。
    // 这一段先明说展开（默认规则是有报错才展开，这里要验的是展开之后的层级形状）。
    $fold.set({ software: 'open' })
    getSources.mockResolvedValue(payload([
      row({ enabled: true, has_builder: true, source: 'wechat', status: 'connected' })
    ]))

    render(<SourcesSettings />)

    await waitFor(() => expect(screen.getByTestId('source-group-software-rows')).toBeTruthy())
    const rows = screen.getByTestId('source-group-software-rows')

    // 行在卡里，组头不在里面（否则抬头也成了卡中的一行）。
    expect(rows.textContent).toContain('WeChat')
    expect(rows.className).toContain('dl-card')
    expect(rows.contains(screen.getByTestId('source-group-software-toggle'))).toBe(false)
  })

  it('turns the Files group into an import button, not a source row', async () => {
    // 用户 11-05：「本地文件这一个选项……毕竟没有采集频率。我觉得可以做成一个区分的导入按钮。」
    // 所以 file 那一组里不再画 timetable 那颗开关/加号，画的是一颗导入按钮；点它走系统选文件框。
    importSourceFile.mockResolvedValue({ created: 1, file: '课程.ics', format: '.ics', parsed: 1, unchanged: 0, updated: 0 })
    $fold.set({ file: 'open' })
    getSources.mockResolvedValue(payload([
      row({ category: 'file', enabled: false, source: 'timetable', status: 'disconnected' })
    ]))

    render(<SourcesSettings />)

    await waitFor(() => expect(screen.getByTestId('source-import-row')).toBeTruthy())
    expect(screen.queryByTestId('source-configure-timetable')).toBeNull()
    expect(screen.queryByRole('switch')).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: 'Import files' }))

    await waitFor(() => expect(importSourceFile).toHaveBeenCalledWith('D:/school/课程.ics'))
    await waitFor(() => expect(notify).toHaveBeenCalledWith(expect.objectContaining({ kind: 'success' })))
  })

  it('keeps a group he folded folded, even when something inside it breaks', async () => {
    // 他明说收起的那一段，**永不被读数翻面**：一条信源从正常变成报错、或从报错回到正常，
    // 都不该把他刚折好的那段自己弹开——那是屏幕在动，不是数据在动。
    $fold.set({ software: 'collapsed' })
    getSources.mockResolvedValue(payload([
      row({ enabled: true, has_builder: true, source: 'wechat', status: 'error', status_code: 'network_unreachable' })
    ]))

    render(<SourcesSettings />)

    await waitFor(() => expect(screen.getByTestId('source-group-software-toggle')).toBeTruthy())
    expect(screen.getByTestId('source-group-software-toggle').getAttribute('aria-expanded')).toBe('false')
    expect(screen.queryByText('WeChat')).toBeNull()
    // 折起来不等于这条信源停了：开关仍在那条数据里，只是不画。
    expect($fold.get()).toEqual({ software: 'collapsed' })
  })

  it('clicking a header brings that group back and writes one word', async () => {
    getSources.mockResolvedValue(payload([
      row({ enabled: true, has_builder: true, source: 'wechat', status: 'connected' })
    ]))

    render(<SourcesSettings />)

    await waitFor(() => expect(screen.getByTestId('source-group-software-toggle')).toBeTruthy())
    expect(screen.queryByText('WeChat')).toBeNull()

    fireEvent.click(screen.getByTestId('source-group-software-toggle'))

    expect(screen.getByTestId('source-group-software-toggle').getAttribute('aria-expanded')).toBe('true')
    expect(screen.getAllByText('WeChat').length).toBeGreaterThan(0)
    // 记下来的就是"他明说展开"这一个词，不是"当前开着的段全表"——没点过的段不该占一格。
    expect($fold.get()).toEqual({ software: 'open' })

    fireEvent.click(screen.getByTestId('source-group-software-toggle'))
    expect(screen.getByTestId('source-group-software-toggle').getAttribute('aria-expanded')).toBe('false')
    expect($fold.get()).toEqual({ software: 'collapsed' })
  })

  it('says the count always, and the broken half only when there is one', async () => {
    getSources.mockResolvedValue(payload([
      row({ category: 'email', source: 'email_qq' }),
      row({ category: 'email', source: 'email_163' }),
      row({ category: 'email', source: 'email_gmail' }),
      row({ category: 'email', source: 'email_outlook' }),
      row({ category: 'email', source: 'email_imap' }),
      row({ category: 'site', enabled: true, has_builder: true, source: 'zju', status: 'error', status_code: 'captcha_required' })
    ]))

    render(<SourcesSettings />)

    await waitFor(() => expect(screen.getByTestId('source-group-email-toggle')).toBeTruthy())
    // 5 条全正常 ⇒ 只画一个数字。0 条报错不画成"· 0 条报错"（那是噪声不是信息）。
    expect(screen.getByTestId('source-group-email-toggle').textContent).toBe('Mailboxes · 5')
    expect(screen.getByTestId('source-group-site-toggle').textContent)
      .toBe('Websites · 1 · 1 needing attention')
  })

  it('never folds the group that holds the install action', async () => {
    getSources.mockResolvedValue(payload([
      row({ enabled: true, has_builder: true, source: 'wechat', status: 'connected' })
    ]))

    render(<SourcesSettings />)

    // 「接一个自己的」那段里 0 行 —— 按自动规则它会被折起来，而那颗安装入口第一天就被折没了。
    await waitFor(() => expect(screen.getByTestId('source-group-custom-toggle')).toBeTruthy())
    expect(screen.getByTestId('source-group-custom-toggle').getAttribute('aria-expanded')).toBe('true')
    expect(screen.getByTestId('external-sources')).toBeTruthy()
  })

  it('gives the folded header a card of its own — the collapsed state is not a bare line', async () => {
    // 用户 11-08：「Sources 这个界面卡片展开的时候挺好看的。但是收起的时候有点奇怪。」
    // 根因是**两态两套壳**：展开时是「头在卡外＋行在卡里」，收起时下面那张卡没了，
    // 头自己又没有壳 ⇒ 那一行只剩一段裸文字。收起时头住进一张**只有头的卡**。
    $fold.set({ software: 'collapsed' })
    getSources.mockResolvedValue(payload([
      row({ enabled: true, has_builder: true, source: 'wechat', status: 'connected' })
    ]))

    render(<SourcesSettings />)

    await waitFor(() => expect(screen.getByTestId('source-group-software-toggle')).toBeTruthy())
    const toggle = screen.getByTestId('source-group-software-toggle')
    const card = toggle.closest('.dl-card')

    expect(card).toBeTruthy()
    expect(card?.contains(toggle)).toBe(true)
    // 收起时那张装行的卡不存在（行根本不画），头上这一张只装头。
    expect(screen.queryByTestId('source-group-software-rows')).toBeNull()
    // hover 面用仓里那支 `row-hover`（进面即亮、离面 100ms 退）。
    // 不用 `--ui-bg-hover`：那个令牌全仓没有定义，抄它等于抄一颗空的面。
    expect(toggle.className).toContain('row-hover')
  })

  it('leaves the expanded header where it was — outside the card, above the rows', async () => {
    $fold.set({ software: 'open' })
    getSources.mockResolvedValue(payload([
      row({ enabled: true, has_builder: true, source: 'wechat', status: 'connected' })
    ]))

    render(<SourcesSettings />)

    await waitFor(() => expect(screen.getByTestId('source-group-software-rows')).toBeTruthy())
    const toggle = screen.getByTestId('source-group-software-toggle')

    // 展开态一个字不动：头在卡外，行住进下面那张卡。
    expect(toggle.closest('.dl-card')).toBeNull()
    expect(screen.getByTestId('source-group-software-rows').className).toContain('dl-card')
  })

  it('says what the Files group is, even while it is folded', async () => {
    // 用户 11-08 挑的那条：收起时 Files 那一格空着，像漏渲染。
    // 但它**没有条数**可写——file 那一组不画信源行（它是一颗导入按钮），写「0」是假话。
    // 所以写它是什么（现成四语，不动 i18n 五档）。
    $fold.set({})
    getSources.mockResolvedValue(payload([
      row({ category: 'file', enabled: false, source: 'timetable', status: 'disconnected' })
    ]))

    render(<SourcesSettings />)

    await waitFor(() => expect(screen.getByTestId('source-group-file-toggle')).toBeTruthy())
    expect(screen.getByTestId('source-group-file-toggle').textContent).toBe('Files · Import files')
  })
})

describe('the category headers carry a vector icon', () => {
  beforeEach(() => {
    $fold.set({})
  })

  it('gives every category an icon, and keeps the name beside it', async () => {
    // 用户 11-08：「还是好丑……你知道我喜欢矢量图标来代替信息的。」
    // 形状＝**图标 ＋ 名字 ＋ 计数**，与设置侧栏那一列同一族（`sources/category-icons.ts`）。
    // 图标是**加**上去的：名字仍然在——屏上要能读懂，不靠记忆认图形（所以不是「只留图标」）。
    getSources.mockResolvedValue(payload([
      row({ enabled: true, has_builder: true, source: 'wechat', status: 'connected' }),
      row({ category: 'email', source: 'email_qq' }),
      row({ category: 'file', enabled: false, source: 'timetable', status: 'disconnected' })
    ]))

    render(<SourcesSettings />)

    await waitFor(() => expect(screen.getByTestId('source-group-software-toggle')).toBeTruthy())

    const software = screen.getByTestId('source-group-software-toggle')
    expect(software.querySelector('svg')).toBeTruthy()
    expect(software.textContent).toBe('Software · 1')

    const email = screen.getByTestId('source-group-email-toggle')
    expect(email.querySelector('svg')).toBeTruthy()
    expect(email.textContent).toBe('Mailboxes · 1')

    const file = screen.getByTestId('source-group-file-toggle')
    expect(file.querySelector('svg')).toBeTruthy()
    expect(file.textContent).toBe('Files · Import files')
  })
})

describe('the shape chips filter that row list', () => {
  // 用户 10-27：「我偏向 1，然后用户可用标签筛选。挺好的」——轴只剩一条（从哪来），
  // "是什么形状"降成标签，而标签的真源**只有池里那条 `kind`**。
  beforeEach(() => {
    $tags.set([])
  })

  const shaped = () => payload([
    row({ category: 'software', enabled: true, has_builder: true, pool_kinds: { class: 65, message: 4 }, source: 'zdbk', status: 'connected' }),
    row({ category: 'software', enabled: true, has_builder: true, pool_kinds: { message: 120 }, source: 'wechat', status: 'connected' }),
    row({ category: 'site', enabled: true, has_builder: true, pool_kinds: { doc: 13 }, source: 'mubu', status: 'connected' })
  ])

  it('offers one chip per shape that is really in the pool, biggest first', async () => {
    getSources.mockResolvedValue(shaped())

    render(<SourcesSettings />)
    await waitFor(() => expect(screen.getByTestId('source-tags')).toBeTruthy())

    const chips = screen.getAllByTestId(/^source-tag-/).map(node => node.getAttribute('data-testid'))
    expect(chips).toEqual(['source-tag-message', 'source-tag-class', 'source-tag-doc'])
  })

  it('does not put a machine word on screen', async () => {
    getSources.mockResolvedValue(payload([
      row({ category: 'site', enabled: true, has_builder: true, pool_kinds: { major: 238 }, source: 'zdbk', status: 'connected' })
    ]))

    render(<SourcesSettings />)
    await waitFor(() => expect(screen.getByTestId('source-group-site-toggle')).toBeTruthy())

    // 没进语言目录的形状（`major`）不当 chip：那一屏不出现没翻成人话的机器词。
    expect(screen.queryByTestId('source-tag-major')).toBeNull()
  })

  it('keeps only the rows carrying the shape he picked, and recounts the group', async () => {
    getSources.mockResolvedValue(shaped())

    render(<SourcesSettings />)
    await waitFor(() => expect(screen.getByTestId('source-tag-doc')).toBeTruthy())

    fireEvent.click(screen.getByTestId('source-tag-doc'))

    await waitFor(() => expect(screen.queryByText('WeChat')).toBeNull())
    expect(screen.getByText('Mubu')).toBeTruthy()
    // 组头那一格条数说的是"这一段现在画了几行"，不是"这一段一共几行"。
    expect(screen.getByTestId('source-group-site-toggle').textContent).toContain('1')
    expect(screen.queryByTestId('source-group-software-toggle')).toBeNull()
  })

  it('is a browsing decision: it lands in localStorage, never in the source config', async () => {
    getSources.mockResolvedValue(shaped())

    const { unmount } = render(<SourcesSettings />)
    await waitFor(() => expect(screen.getByTestId('source-tag-class')).toBeTruthy())
    fireEvent.click(screen.getByTestId('source-tag-class'))

    expect(JSON.parse(window.localStorage.getItem('plobi.desktop.settings.sources.tags') ?? 'null')).toEqual(['class'])
    expect(setSourceEnabled).not.toHaveBeenCalled()

    // 关掉再开还在（与折叠同一档"本机记住"）；摘掉那一枚 chip 之后空表不占一格。
    unmount()
    render(<SourcesSettings />)
    await waitFor(() => expect(screen.getByTestId('source-tag-class')).toBeTruthy())
    expect(screen.getByTestId('source-tag-class').getAttribute('aria-pressed')).toBe('true')

    fireEvent.click(screen.getByTestId('source-tag-class'))
    expect(window.localStorage.getItem('plobi.desktop.settings.sources.tags')).toBeNull()
  })

  it('leaves the whole list alone while nothing is picked', async () => {
    getSources.mockResolvedValue(shaped())

    render(<SourcesSettings />)
    await waitFor(() => expect(screen.getByTestId('source-tag-message')).toBeTruthy())

    expect(screen.getByTestId('source-tag-message').getAttribute('aria-pressed')).toBe('false')
    // 一个都没选＝没筛：三行都画着（不是"一个都没采到所以空屏"那一句）。
    // 名字在两处（图标 `<title>` 与那一格文本），所以数一下而不是取唯一。
    expect(screen.getAllByText('WeChat').length).toBeGreaterThan(0)
    expect(screen.getAllByText('Mubu').length).toBeGreaterThan(0)
    expect(screen.getByTestId('source-group-site-toggle')).toBeTruthy()
  })
})
