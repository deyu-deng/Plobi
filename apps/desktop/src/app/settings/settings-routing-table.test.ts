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
 * `nav-tree.ts` 那十五章派生 ⇒ 这一格的名单换成读**那张表**，「加一格却进不去」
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

  /**
   * 十三章：章数、章名、顺序全部钉在规格 §1 上。
   * 12-08 用户裁定删掉两章——「浏览器」的设置交给浏览器插件声明，
   * 「自动化」本身就是客席、并进协作章。剩下的章数与顺序即屏上顺序。
   */
  it('keeps the thirteen chapters in spec order', () => {
    const chapterKeys = [...navTree.matchAll(/labelKey: '(nav\.chapter[A-Za-z]+)'/g)].map((m) => m[1])

    expect(chapterKeys).toHaveLength(13)

    const names = chapterKeys.map((key) => (zh.settings.nav as unknown as Record<string, string>)[key.slice('nav.'.length)])

    expect(names).toEqual([
      '模型',
      '外观',
      '显示',
      '声音',
      '运行环境',
      '安全',
      '协作',
      '记忆',
      '能力',
      '连接',
      '数据',
      '插件',
      '关于'
    ])
  })

  /** 章名写法：单概念、不带「与」、中文界面里不留英文原词。 */
  it('keeps chapter names single-concept and translated', () => {
    const chapterKeys = [...navTree.matchAll(/labelKey: '(nav\.chapter[A-Za-z]+)'/g)].map((m) => m[1])
    const names = chapterKeys.map((key) => (zh.settings.nav as unknown as Record<string, string>)[key.slice('nav.'.length)])

    for (const name of names) {
      expect(name, '章名不能空着').toBeTruthy()
      expect(name, '章名不带「与」').not.toContain('与')
      expect(name, '中文界面里不留英文原词').not.toMatch(/[A-Za-z]/)
    }

    // 「扩展」与「插件」是两章（规格 §1：插件统一管理处独立成章），不是一章两叫法。
    expect(new Set(names).size).toBe(names.length)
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

  /**
   * 信源（`sources`）在 v2.3 由插件章迁进连接章，排服务端变量之后；插件章按
   * 「已安装 / 市场」两屏分开。这条把两件事都钉在源码上：信源不许挪回插件章，
   * 插件章两条节点必须各自指到 `plugins` 与 `plugin-market` 两屏。
   *
   * 12-08 起章级分段条整个下线：章里不再写 `tabs`，`已安装 / 市场`、`网关 / 设备 /
   * 网络 / 服务端变量 / 信源` 都是左栏并列的**屏**，所以这里只钉节点、不钉分段。
   */
  it('keeps 信源 as the last connection pane and splits 插件 into installed and market panes', () => {
    const pluginsChapter = navTree.slice(
      navTree.indexOf("labelKey: 'nav.chapterPlugins'"),
      navTree.indexOf("labelKey: 'nav.chapterAbout'")
    )

    const connectionsChapter = navTree.slice(
      navTree.indexOf("labelKey: 'nav.chapterConnections'"),
      navTree.indexOf("labelKey: 'nav.chapterData'")
    )

    expect(pluginsChapter).toContain("id: 'plugins'")
    expect(pluginsChapter).not.toContain('sources')
    expect(pluginsChapter).toContain("labelKey: 'nav.pluginMarket'")
    expect(pluginsChapter).not.toContain('tabs:')

    expect(connectionsChapter).toContain("id: 'sources'")
    expect(connectionsChapter.indexOf("id: 'sources'")).toBeGreaterThan(connectionsChapter.indexOf("id: 'kview:settings'"))
    expect(connectionsChapter).not.toContain('tabs:')
  })
})
