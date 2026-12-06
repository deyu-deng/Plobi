/**
 * view 注册表（P1 承载层第一刀）。
 *
 * 这里钉三件事：
 *
 * 1. `plugin:<目录>[/<入口>]` 的**真值表**——哪些写法认、哪些写法一律不认（认错一条
 *    就等于把一个插件页签指向别处或指向空白）；
 * 2. **宿主那几页的名字一个都没变**：`diary` / `knowledge` / `dossier` / `pending` /
 *    `mind-pending` 照旧命中各自的渲染器，`viewRenderer` 的宿主分支与 P0 之前逐字节相同；
 * 3. 入口名默认值**不在这一层写死**：`plugin:hello` 解析出来的 `entry` 是 `undefined`，
 *    补默认值的是 `PluginFrame` 自己（`entry = 'index.html'`），`ui/` 子目录名则由
 *    `electron/plugin-protocol.ts` 的 `PLUGIN_UI_SUBDIR` 说了算。
 */
import { describe, expect, it } from 'vitest'

import { parsePluginView, PLUGIN_VIEW_PREFIX, type ViewRenderer, viewRenderer } from './views'

/**
 * `plugin:` 那一路的渲染器是个**无状态函数组件**：调一次，拿到它要交给 `PluginFrame`
 * 的 props（宿主真正渲染时走的就是这一步）。
 *
 * 不 `createElement(Renderer, {})` 的原因：那只回我们自己传进去的空 props，拿不到组件
 * **内部**再往下传的东西。`ViewRenderer` 的静态类型是 `ComponentType`（函数组件与类组件
 * 都算），所以这里显式收窄成函数签名再调。
 */
function propsOf(renderer: ViewRenderer | undefined): Record<string, unknown> {
  if (!renderer) {
    throw new Error('这一格没有渲染器')
  }

  const asFunction = renderer as (props: Record<string, unknown>) => { props: Record<string, unknown> }

  return asFunction({}).props
}

describe('parsePluginView', () => {
  it('认目录＋可选入口，入口省略时交给 PluginFrame 补默认名', () => {
    expect(parsePluginView('plugin:plobi-hello')).toEqual({ dir: 'plobi-hello' })
    expect(parsePluginView('plugin:plobi-hello/index.html')).toEqual({
      dir: 'plobi-hello',
      entry: 'index.html'
    })
    expect(parsePluginView('plugin:plobi-hello/panels/board.html')).toEqual({
      dir: 'plobi-hello',
      entry: 'panels/board.html'
    })
  })

  it('形状不对一律不认（空目录、越界、反斜杠、空格、`#` 路由）', () => {
    for (const view of [
      'plugin:',
      'plugin:   ',
      'plugin:/index.html',
      'plugin:plobi-hello/',
      'plugin:plobi-hello//index.html',
      'plugin:.',
      'plugin:./index.html',
      'plugin:..',
      'plugin:../plobi-agenda',
      'plugin:plobi-hello/../plobi-agenda/index.html',
      'plugin:plobi-hello\\index.html',
      'plugin:plobi hello',
      // 前后空白也算写错：归一化只有**后端一处**（`workspace_tab_view_problem` 前后 strip），
      // 这一层不重复收拾，免得两个地方各有一个"近似真值"。
      '  plugin:plobi-hello  ',
      'plugin:plobi-hello/a b.html',
      // `#` 之后那一段到不了 `plobi-plugin://` 的 handler ⇒ 不认（P1 没有页内路由）。
      'plugin:plobi-hello#/board'
    ]) {
      expect(parsePluginView(view), view).toBeNull()
    }
  })

  it('不是 `plugin:` 开头的一律不碰（那是宿主 view 名）', () => {
    for (const view of ['', 'diary', 'knowledge', 'plugin', 'plugins:hello']) {
      expect(parsePluginView(view), view).toBeNull()
    }
  })
})

describe('viewRenderer', () => {
  it('宿主那几页的渲染器一个都没挪（6 枚页签靠的就是它们）', () => {
    for (const view of ['diary', 'knowledge', 'dossier', 'pending', 'mind-pending']) {
      expect(viewRenderer(view), view).toBeTruthy()
    }

    expect(viewRenderer('nope-not-a-view')).toBeUndefined()
  })

  it('评审／笔记两页补进宿主表：插件只写名字，画由宿主的组件画（不走 iframe）', () => {
    // 用户 12-06：「review、notes 也要插件化」。这两页的**声明**都进了插件那一侧
    // （`plobi-review` 与「笔记」`plobi-knowledge`），但 `view` 仍是宿主表里的名字 ⇒
    // 渲染器必须在这儿，否则插件写 `view: review` / `view: notes` 会查到 `undefined`，
    // 页签点开是一片空白。
    for (const view of ['review', 'notes']) {
      expect(viewRenderer(view), view).toBeTruthy()
      // 带 `plugin:` 前缀才是 iframe 那一路；这两页拿的是宿主内建组件，
      // 因为它们要用 `window.plobiDesktop`、宿主 store 与当前 agent（独立 origin 的
      // iframe 拿不到）。
      expect(viewRenderer(`${PLUGIN_VIEW_PREFIX}${view}`), view).not.toBe(viewRenderer(view))
    }
  })

  it('`plugin:` 落到 PluginFrame，入口原样传下去（省略时是 undefined）', () => {
    const WithoutEntry = viewRenderer(`${PLUGIN_VIEW_PREFIX}plobi-hello`)

    expect(WithoutEntry).toBeTruthy()
    const bare = propsOf(WithoutEntry)

    expect(bare.dir).toBe('plobi-hello')
    expect(bare.title).toBe('plobi-hello')
    expect(bare.entry).toBeUndefined()

    const WithEntry = viewRenderer(`${PLUGIN_VIEW_PREFIX}plobi-hello/panels/board.html`)
    const nested = propsOf(WithEntry)

    expect(nested.dir).toBe('plobi-hello')
    expect(nested.entry).toBe('panels/board.html')
  })

  it('`plugin:` 前缀但形状写错 ⇒ 没有渲染器，也不回落到宿主表里同名的那页', () => {
    expect(viewRenderer('plugin:')).toBeUndefined()
    expect(viewRenderer('plugin:#/board')).toBeUndefined()
    expect(viewRenderer('plugin:../knowledge')).toBeUndefined()
    expect(viewRenderer('plugin:plobi hello')).toBeUndefined()
  })

  it('插件写了个跟宿主同名的 view ⇒ 渲染的是**宿主那一页**（两个命名空间互斥）', () => {
    // 不带前缀 ⇒ 走宿主表（`knowledge` 是宿主自己的懒加载页）；
    // 加前缀 ⇒ 走插件目录。两边**不是同一份渲染器**，插件没法把宿主那一页顶掉。
    expect(viewRenderer('knowledge')).toBeTruthy()
    expect(viewRenderer('plugin:knowledge')).toBeTruthy()
    expect(viewRenderer('plugin:knowledge')).not.toBe(viewRenderer('knowledge'))
  })
})
