/**
 * 设置 → 协作 › 客席：**一屏两段**的壳（12-08）。
 *
 * 钉三件事：
 * 1. 协作章只有名手/客席两屏，客席屏里「派活」与「委派底盘」是**屏内分段**，不是两个屏；
 * 2. 两段都走 `embedded`：壳给抬头，段自己不再画抬头（一屏只有一个抬头）；
 * 3. 分段写进地址栏（`?sview=`），换段换的是同一屏里的内容。
 *
 * 文案断言用默认语言（en）：这一层只验结构，中文词在 i18n 的用例里管。
 */

import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { useRef } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { SeatSettings } from './seat-settings'

// `vi.mock` 会被提到文件最上面，所以桩和受控状态都走 `vi.hoisted`，别直接引用模块级变量。
const h = vi.hoisted(() => ({
  pane: 'dispatch',
  setPane: vi.fn(),
  offloadProps: vi.fn(),
  configProps: vi.fn()
}))

vi.mock('@/app/hooks/use-route-enum-param', () => ({
  useRouteEnumParam: () => [h.pane, h.setPane] as const
}))

vi.mock('./offload-settings', () => ({
  OffloadSettings: (props: { embedded?: boolean }) => {
    h.offloadProps(props)

    return <div data-testid="offload-pane" />
  }
}))

vi.mock('./config-settings', () => ({
  ConfigSettings: (props: Record<string, unknown>) => {
    h.configProps(props)

    return <div data-testid="delegation-pane" />
  }
}))

function Harness() {
  const importInputRef = useRef<HTMLInputElement | null>(null)

  return <SeatSettings importInputRef={importInputRef} />
}

beforeEach(() => {
  h.pane = 'dispatch'
})

afterEach(() => {
  cleanup()
  h.setPane.mockClear()
  h.offloadProps.mockClear()
  h.configProps.mockClear()
})

describe('协作 › 客席屏', () => {
  it('renders the dispatch pane first, with one header for the whole screen', () => {
    render(<Harness />)

    expect(screen.getByTestId('offload-pane')).toBeTruthy()
    expect(screen.queryByTestId('delegation-pane')).toBeNull()
    // 两段都 embedded：抬头由壳给，段自己不再画，所以屏上只有一个抬头。
    expect(screen.getAllByRole('heading')).toHaveLength(1)
    expect(h.offloadProps).toHaveBeenCalledWith(expect.objectContaining({ embedded: true }))
  })

  it('swaps panes inside the same screen instead of navigating away', () => {
    render(<Harness />)

    fireEvent.click(screen.getByRole('button', { name: 'Delegation' }))

    expect(h.setPane).toHaveBeenCalledWith('delegation')
    // 换段不动抬头：同一屏、同一颗标题。
    expect(screen.getAllByRole('heading')).toHaveLength(1)
  })

  it('feeds the delegation pane to the shared config renderer, embedded', () => {
    h.pane = 'delegation'
    render(<Harness />)

    expect(screen.getByTestId('delegation-pane')).toBeTruthy()
    expect(screen.queryByTestId('offload-pane')).toBeNull()
    expect(h.configProps).toHaveBeenCalledWith(
      expect.objectContaining({ activeSectionId: 'delegation', embedded: true })
    )
    expect(screen.getAllByRole('heading')).toHaveLength(1)
  })
})
