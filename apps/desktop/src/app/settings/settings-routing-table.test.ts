import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

import { describe, expect, it } from 'vitest'

import { zh } from '@/i18n/zh'

/**
 * A nav item that is missing from `SETTINGS_VIEWS` does not error and does not
 * log — `useRouteEnumParam` silently folds an unknown id back to the fallback
 * view, so the pane renders the list row, the click "works", and nothing opens.
 * That is how the Network pane shipped broken on 2026-10-12, so the two lists
 * are checked against each other here instead of trusting a hand-edited array.
 *
 * 2026-12-01（裁定 241）：导航不再是 `index.tsx` 里的手写数组，而是从
 * `nav-tree.ts` 那十章派生 ⇒ 这一格的名单换成读**那张表**，「加一格却进不去」
 * 的坏法照样拦得住，而且拦在真源上。
 */
const source = readFileSync(resolve(import.meta.dirname ?? '', 'index.tsx'), 'utf-8')
const navTree = readFileSync(resolve(import.meta.dirname ?? '', 'nav-tree.ts'), 'utf-8')

const whitelisted = new Set(
  // The last entry has no trailing comma, so `,?` — otherwise `about` reads as
  // unroutable and this file cries about a pane that works fine.
  [...source.matchAll(/^\s{2}'([a-z-]+)',?$/gm)].map((m) => m[1])
)

/** 表里点到的每一个视图（`config:<段>` 那族由 slot 声明派生，不在这张白名单里）。 */
const navViews = [...new Set([...navTree.matchAll(/view: '([^']+)'/g)].map((m) => m[1].split(':')[0]))].filter(
  (view) => view !== 'config'
)

describe('settings routing table', () => {
  it('lists every nav pane in the route whitelist', () => {
    expect(navViews.length).toBeGreaterThan(3)

    for (const view of navViews) {
      expect(whitelisted, `${view} is clickable but not routable`).toContain(view)
    }
  })

  it('keeps the egress pane routable', () => {
    expect(navViews).toContain('network')
    expect(whitelisted).toContain('network')
  })

  /** 十章＋页脚：章数、章名写法（单概念、不带「与」）、凭证章叫「提供方」，全部钉住。 */
  it('keeps ten single-concept chapters with 提供方 as the credentials chapter', () => {
    const chapterKeys = [...navTree.matchAll(/labelKey: '(nav\.chapter[A-Za-z]+)'/g)].map((m) => m[1])

    expect(chapterKeys).toHaveLength(10)

    const names = chapterKeys.map((key) => (zh.settings.nav as unknown as Record<string, string>)[key.slice('nav.'.length)])

    for (const name of names) {
      expect(name, '章名不能空着').toBeTruthy()
      expect(name, '章名不带「与」（裁定 241 第 2 条）').not.toContain('与')
    }

    expect(names).toContain('提供方')
    expect(names, '凭证章不许倒退叫「密钥」').not.toContain('密钥')
    // 2026-12-01 20:5x：用户说的是「翻译成提供方」，不是禁用「密钥」这个词 ——
    // 章名不许留英文原词，但业务词（API 密钥／工具密钥）照旧。
    expect(names, '中文界面里不留 Provider 原词（规格 §2）').not.toContain('Provider')
  })

  /**
   * B9：字段装不下的段按**它自己**的分组声明拆子屏（记忆四组、语音两组、高级三组）。
   * 拆法写在表里（`splitByGroups`），组名不抄进表 ⇒ 这里只钉「表里声明了、别处没写死」。
   */
  it('splits the oversized sections by their own group declarations', () => {
    expect(navTree).toContain("splitByGroups: ['memory']")
    expect(navTree).toContain("splitByGroups: ['voice']")
    expect(navTree).toContain("splitByGroups: ['advanced']")
    expect(navTree).toContain('sectionGroups')
  })

  /**
   * The command palette is the second door into the same panes, so its `tab`
   * values are gated by the very same whitelist — an entry there that is missing
   * here fails the same invisible way a nav row does.
   */
  it('makes every palette shortcut a routable settings tab', () => {
    const palette = readFileSync(resolve(import.meta.dirname ?? '', '../command-palette/index.tsx'), 'utf-8')
    const tabs = [...palette.matchAll(/labelKey: '([a-zA-Z]+)',\s*tab: '([^']+)'/g)].map((m) => m[2])

    expect(tabs.length).toBeGreaterThan(4)

    for (const tab of tabs) {
      // `providers&pview=keys` style values are routed by their leading segment;
      // the sub-view param has its own enum.
      const head = tab.split('&')[0]

      if (head.startsWith('config:')) {continue}
      expect(whitelisted, `palette tab "${tab}" is not a routable settings view`).toContain(head)
    }

    expect(tabs).toContain('network')
  })
})
