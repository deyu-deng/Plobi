import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { DraftInput } from './field-inputs'

/**
 * 三个真 bug 的回归门禁（2026-12-01）。原来受控输入每敲一个键就规范化一次，
 * 中间态被当场抹掉，三格里有两格**根本没法输入**：
 *   · 列表：`,` 打不出来 ⇒ 永远只有第一项；
 *   · JSON：`{` 不合法 ⇒ 值被冲回旧文本 ⇒ 一个字符都进不去；
 *   · 数字：`-`、`1.` 当场 NaN ⇒ 负号和小数点打不出来；空着则被写成 0。
 */
describe('DraftInput', () => {
  afterEach(cleanup)

  it('commits on blur instead of on every keystroke', () => {
    const onCommit = vi.fn()
    render(<DraftInput onCommit={onCommit} value="" />)
    const input = screen.getByRole('textbox')

    fireEvent.change(input, { target: { value: 'a, b,' } })
    // 打字过程中一个字都不提交 —— 中间态要留在框里。
    expect(onCommit).not.toHaveBeenCalled()
    expect((input as HTMLInputElement).value).toBe('a, b,')

    fireEvent.blur(input)
    expect(onCommit).toHaveBeenCalledTimes(1)
    expect(onCommit).toHaveBeenCalledWith('a, b,')
  })

  it('keeps a half-typed JSON body in the field', () => {
    const onCommit = vi.fn()
    render(<DraftInput multiline onCommit={onCommit} value={'{\n  "a": 1\n}'} />)
    const textarea = screen.getByRole('textbox')

    fireEvent.change(textarea, { target: { value: '{' } })
    expect((textarea as HTMLTextAreaElement).value).toBe('{')

    fireEvent.blur(textarea)
    expect(onCommit).toHaveBeenCalledTimes(1)
    expect(onCommit).toHaveBeenCalledWith('{')
  })

  it('lets a negative number be typed, and Escape reverts the draft', () => {
    const onCommit = vi.fn()
    render(<DraftInput onCommit={onCommit} value="5" />)
    const input = screen.getByRole('textbox') as HTMLInputElement

    fireEvent.change(input, { target: { value: '-' } })
    fireEvent.change(input, { target: { value: '-2.' } })
    expect(input.value).toBe('-2.')

    fireEvent.keyDown(input, { key: 'Escape' })
    expect(input.value).toBe('5')
  })

  it('follows the saved value when it changes underneath', () => {
    const { rerender } = render(<DraftInput onCommit={() => {}} value="1" />)
    const input = screen.getByRole('textbox') as HTMLInputElement

    fireEvent.change(input, { target: { value: '99' } })
    rerender(<DraftInput onCommit={() => {}} value="2" />)
    expect(input.value).toBe('2')
  })
})
