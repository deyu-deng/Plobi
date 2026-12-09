/**
 * 设置 → 协作 › 客席：**一屏一段**的壳（12-09 A 方案）。
 *
 * 钉两件事：
 * 1. 这一屏只剩「派活」一段：委派底盘已升成独立的「子代理」屏，不再在这里做第二段；
 * 2. 段走 `embedded`：壳给抬头，段自己不再画抬头（一屏只有一个抬头）。
 *
 * 文案断言用默认语言（en）：这一层只验结构，中文词在 i18n 的用例里管。
 */

import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { SeatSettings } from './seat-settings'

// `vi.mock` 会被提到文件最上面，所以桩走 `vi.hoisted`，别直接引用模块级变量。
const h = vi.hoisted(() => ({ offloadProps: vi.fn() }))

vi.mock('./offload-settings', () => ({
  OffloadSettings: (props: { embedded?: boolean }) => {
    h.offloadProps(props)

    return <div data-testid="offload-pane" />
  }
}))

afterEach(() => {
  cleanup()
  h.offloadProps.mockClear()
})

describe('协作 › 客席屏', () => {
  it('renders the dispatch block alone, with one header for the whole screen', () => {
    render(<SeatSettings />)

    expect(screen.getByTestId('offload-pane')).toBeTruthy()
    // 段走 embedded：抬头由壳给，段自己不再画，所以屏上只有一个抬头。
    expect(h.offloadProps).toHaveBeenCalledWith(expect.objectContaining({ embedded: true }))
    expect(screen.getAllByRole('heading')).toHaveLength(1)
  })

  it('offers no in-screen pane switch any more (delegation is its own screen now)', () => {
    render(<SeatSettings />)

    expect(screen.queryByRole('button', { name: 'Delegation' })).toBeNull()
  })
})
