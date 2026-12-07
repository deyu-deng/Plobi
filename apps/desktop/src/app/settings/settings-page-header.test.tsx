import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'

import { SettingsContent, SettingsGroup, SettingsPageHeader } from './primitives'

/**
 * 设置页抬头（用户 12-07：各 tab 的组头与说明统一成一套）。
 *
 * 只钉「抬头长什么样」与「没有说明时不画空行」两件事——文案本身归 i18n 门去管。
 */

afterEach(cleanup)

function renderInContent(node: React.ReactNode) {
  return render(<SettingsContent>{node}</SettingsContent>)
}

describe('SettingsPageHeader', () => {
  it('标题与说明各画一行，标在 data-slot 上便于统一核对', () => {
    renderInContent(<SettingsPageHeader description="Where this machine's traffic leaves from." title="Network" />)

    const header = document.querySelector('[data-slot="settings-page-header"]')

    expect(header).toBeTruthy()
    expect(screen.getByText('Network')).toBeTruthy()
    expect(screen.getByText("Where this machine's traffic leaves from.")).toBeTruthy()
  })

  it('没有说明就整行不画，不留空 <p>', () => {
    renderInContent(<SettingsPageHeader title="About" />)

    const header = document.querySelector('[data-slot="settings-page-header"]')

    expect(header?.querySelector('p')).toBeNull()
  })

  it('右侧动作位只在给了的时候出现（如插件那排安装／导入／刷新）', () => {
    const { rerender } = renderInContent(<SettingsPageHeader title="Plugins" />)

    expect(screen.queryByText('Refresh')).toBeNull()

    rerender(
      <SettingsContent>
        <SettingsPageHeader action={<button type="button">Refresh</button>} title="Plugins" />
      </SettingsContent>
    )

    expect(screen.getByText('Refresh')).toBeTruthy()
  })

  it('抬头与组抬头是两层：组名照旧画在卡里', () => {
    renderInContent(
      <>
        <SettingsPageHeader description="One line." title="Devices" />
        <SettingsGroup title="Connected devices">
          <div>row</div>
        </SettingsGroup>
      </>
    )

    expect(screen.getByText('Devices')).toBeTruthy()
    expect(screen.getByText('Connected devices')).toBeTruthy()
    expect(screen.getByText('row')).toBeTruthy()
  })
})
