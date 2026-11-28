/**
 * 「升级到 X」的圈必须永远能停下来。
 *
 * 事故（11-23，指挥票 tkt_505d77d2a4e3，刀 WP-UPDATE-SPINNER-UNSTUCK）：
 * 用户点了「升级到 0.3.4」，圈永远转下去。
 *
 * 根因（renderer 侧）：`$releaseInstalling` 只在两条**已结算**的路上被复位——
 * `bridge.releaseInstall()` 解析成 `{ok:false}`，或它抛异常。可 main 侧的下载
 * 是「source × attempt」双层循环（每个 attempt 各有 30 分钟超时），失败时先写
 * `download: fail` 再跑下一个 attempt ⇒ `stage:'error'` 那条进度**迟迟不来**，
 * IPC promise 一直 pending ⇒ renderer 这边谁也没复位 ⇒ 按钮上的圈永远转。
 *
 * 这一刀只管 renderer：
 *   1. 收到终态进度（error／restart／manual／guiSkew）⇒ **同步**复位；
 *   2. promise 一直 pending ⇒ 到点兜底复位（用户能脱离转圈）。
 * 成功路径（`result.ok === true`）不许复位——那一次应用是要退出的。
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { DesktopReleaseInstallResult, DesktopUpdateProgress } from '@/global'

const storage = new Map<string, string>()

vi.mock('@/lib/storage', () => ({
  persistBoolean: (key: string, value: boolean) => {
    storage.set(key, String(value))
  },
  persistString: (key: string, value: null | string) => {
    if (value === null) {
      storage.delete(key)
    } else {
      storage.set(key, value)
    }
  },
  storedBoolean: (key: string, fallback: boolean) => {
    const value = storage.get(key)

    return value === undefined ? fallback : value === 'true'
  },
  storedString: (key: string) => storage.get(key) ?? null
}))

const notifySpy = vi.fn()
const dismissSpy = vi.fn()

vi.mock('@/store/notifications', () => ({
  notify: (...args: unknown[]) => notifySpy(...args),
  dismissNotification: (...args: unknown[]) => dismissSpy(...args)
}))

vi.mock('@/plobi', () => ({
  checkPlobiUpdate: vi.fn(),
  updatePlobi: vi.fn(),
  getActionStatus: vi.fn()
}))

const updates = await import('./updates')

const {
  $releaseInstalling,
  $updateApply,
  RELEASE_INSTALL_STALL_MS,
  installDesktopRelease,
  resetUpdateApplyState,
  startUpdatePoller,
  stopUpdatePoller
} = updates

type ProgressCallback = (payload: DesktopUpdateProgress) => void

/** 一个永远不结算的 promise —— main 侧还在重试时就是这个形状。 */
const neverSettles = (): Promise<DesktopReleaseInstallResult> => new Promise<DesktopReleaseInstallResult>(() => {})

const baseWindow = () => {
  ;(globalThis as unknown as { window: unknown }).window = {
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    plobiDesktop: { updates: {} }
  }
}

/** 装一个假桥，并抓下 `onProgress` 注册进去的回调。 */
const setupBridge = (releaseInstall: () => Promise<DesktopReleaseInstallResult>) => {
  const callbacks: ProgressCallback[] = []

  const bridge = {
    check: vi.fn().mockResolvedValue({ supported: true, behind: 0, targetSha: undefined, fetchedAt: 0 }),
    releaseCheck: vi.fn().mockResolvedValue(null),
    apply: vi.fn(),
    releaseInstall: vi.fn(releaseInstall),
    onProgress: vi.fn((cb: ProgressCallback) => {
      callbacks.push(cb)

      return () => {}
    })
  }

  ;(globalThis as unknown as { window: { plobiDesktop: { updates: unknown } } }).window.plobiDesktop.updates = bridge

  return { bridge, callbacks }
}

const emitProgress = (callbacks: ProgressCallback[], payload: Partial<DesktopUpdateProgress>): void => {
  const full: DesktopUpdateProgress = {
    stage: 'fetch',
    message: '',
    percent: null,
    error: null,
    at: Date.now(),
    ...payload
  }

  for (const cb of callbacks) {
    cb(full)
  }
}

describe('release install: the button spinner must always come off', () => {
  beforeEach(() => {
    storage.clear()
    notifySpy.mockClear()
    dismissSpy.mockClear()
    $releaseInstalling.set(false)
    resetUpdateApplyState()
    baseWindow()
    vi.useFakeTimers()
  })

  afterEach(() => {
    stopUpdatePoller()
    vi.useRealTimers()
    delete (globalThis as unknown as { window?: unknown }).window
  })

  // (a) 主进程报了一个终态（'error'）⇒ 圈必须当场收掉。
  it('clears $releaseInstalling when the progress stream reports a failure', async () => {
    const { callbacks } = setupBridge(neverSettles)

    startUpdatePoller()

    void installDesktopRelease()

    // 装壳在跑 ⇒ 按钮在转圈。
    expect($releaseInstalling.get()).toBe(true)

    emitProgress(callbacks, { stage: 'error', message: '下载新版安装包失败。', error: 'download-failed' })

    // 改前这里是 true（圈永远转）——这就是那个 bug。
    expect($releaseInstalling.get()).toBe(false)
    // 落到一个可关闭、可重试的错误态，不是「还在装」。
    expect($updateApply.get().stage).toBe('error')
    expect($updateApply.get().applying).toBe(false)
  })

  // (b) promise 结算成 {ok:false} ⇒ 圈必须收掉（防回归）。
  it('clears $releaseInstalling when the install resolves with ok:false', async () => {
    setupBridge(() => Promise.resolve({ ok: false, reason: 'download-failed', message: '下载失败' }))

    const result = await installDesktopRelease()

    expect(result.ok).toBe(false)
    expect($releaseInstalling.get()).toBe(false)
    expect($updateApply.get().stage).toBe('error')
  })

  // (c) promise 抛异常 ⇒ 圈必须收掉（防回归）。
  it('clears $releaseInstalling when the install rejects', async () => {
    setupBridge(() => Promise.reject(new Error('IPC 断了')))

    const result = await installDesktopRelease()

    expect(result.ok).toBe(false)
    expect($releaseInstalling.get()).toBe(false)
    expect($updateApply.get().stage).toBe('error')
  })

  // (d) 本刀的核心：promise 永远 pending（main 还在重试、终态迟迟不来）⇒
  //     用户也得有办法脱离转圈。
  it('stops the spinner even when the install promise never settles', async () => {
    setupBridge(neverSettles)

    void installDesktopRelease()

    expect($releaseInstalling.get()).toBe(true)

    // 一条进度都没来（main 那边还在闷头下载/重试）⇒ 到点兜底。
    await vi.advanceTimersByTimeAsync(RELEASE_INSTALL_STALL_MS + 60_000)

    expect($releaseInstalling.get()).toBe(false)
    expect($updateApply.get().stage).toBe('error')
    expect($updateApply.get().applying).toBe(false)
  })

  // (d 的现场形状)：进度**在来**，但字节不动 —— 11-23 那次正是这样：main 还在
  //     一个失败的 attempt 里耗着，percent 冻在原地。
  it('stops the spinner when progress keeps arriving but the download never moves', async () => {
    const { callbacks } = setupBridge(neverSettles)

    startUpdatePoller()

    void installDesktopRelease()

    expect($releaseInstalling.get()).toBe(true)

    // 同一个 percent 反复到达 —— 下载卡死了，但界面看着「有进度」。
    // 跨过兜底期限（RELEASE_INSTALL_STALL_MS）之后，圈必须收掉。
    for (let tick = 0; tick * 60_000 <= RELEASE_INSTALL_STALL_MS; tick += 1) {
      emitProgress(callbacks, { stage: 'fetch', message: '正在下载 Plobi-0.3.4-win-x64.exe…', percent: 30 })
      await vi.advanceTimersByTimeAsync(60_000)
    }

    expect($releaseInstalling.get()).toBe(false)
    expect($updateApply.get().stage).toBe('error')
  })

  // 成功路径不许复位：应用要退出，圈停不停无所谓，但**不许**把「正在装」说成失败。
  it('does not clear the spinner on the success path', async () => {
    setupBridge(() => Promise.resolve({ ok: true, restarting: true, latest: '0.3.4' }))

    const result = await installDesktopRelease()

    expect(result.ok).toBe(true)
    expect($releaseInstalling.get()).toBe(true)
    expect($updateApply.get().stage).toBe('fetch')
    expect($updateApply.get().applying).toBe(true)
  })
})
