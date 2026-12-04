import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { after, describe, it } from 'node:test'

import {
  findPluginUiRoot,
  pluginAssetCsp,
  pluginProtocolPrivileges,
  pluginRoots,
  resolvePluginAsset
} from './plugin-protocol'

/**
 * 插件界面的**独立 origin**（深档机制第三刀 · 规格 ``Docs/specs/plugin-sandbox.md`` §2.3）。
 *
 * 判据是**关系式**的：这一格只发**该发的**（白名单类型）、**发不出去越界的**（词法越界与
 * 软链越界都拒）、**带着不可放宽的 CSP**。
 */

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'plobi-plugin-ui-'))

after(() => {
  fs.rmSync(scratch, { recursive: true, force: true })
})

function makeUiDir(files: Record<string, string>): string {
  const root = fs.mkdtempSync(path.join(scratch, 'plugin-'))
  const ui = path.join(root, 'ui')
  fs.mkdirSync(ui, { recursive: true })

  for (const [name, content] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(ui, name)), { recursive: true })
    fs.writeFileSync(path.join(ui, name), content, 'utf8')
  }

  return ui
}

describe('插件界面的 scheme', () => {
  it('是独立 origin ＋ 安全特权（secure ＋ standard ＋ supportFetchAPI）', () => {
    const privileges = pluginProtocolPrivileges()

    assert.equal(privileges.secure, true)
    assert.equal(privileges.standard, true)
    assert.equal(privileges.supportFetchAPI, true)
  })

  it('CSP **不可放宽**：脚本只准同源文件、连接一律断掉', () => {
    const csp = pluginAssetCsp()

    assert.match(csp, /script-src 'self'/)
    assert.ok(!csp.includes("script-src 'self' 'unsafe-eval'"))
    assert.ok(!csp.includes("'unsafe-inline' 'unsafe-eval'"))
    assert.match(csp, /connect-src 'none'/)
    assert.match(csp, /default-src 'none'/)
  })
})

describe('界面产物：只发该发的', () => {
  it('白名单里的类型发得出去（带内容类型）', () => {
    const ui = makeUiDir({ 'index.html': '<!doctype html><title>x</title>' })

    const asset = resolvePluginAsset(ui, '/index.html')

    assert.ok(asset)
    assert.equal(asset.contentType, 'text/html; charset=utf-8')
    assert.equal(fs.readFileSync(asset.filePath, 'utf8').includes('<title>'), true)
  })

  it('目录 ⇒ index.html', () => {
    const ui = makeUiDir({ 'index.html': 'x' })

    const asset = resolvePluginAsset(ui, '/')

    assert.ok(asset)
    assert.ok(asset.filePath.endsWith('index.html'))
  })

  it('不在白名单里的类型**不发**（那是可执行的东西，不是静态产物）', () => {
    const ui = makeUiDir({ 'app.exe': 'binary' })

    assert.equal(resolvePluginAsset(ui, '/app.exe'), null)
  })

  it('不存在的文件 ⇒ 没有', () => {
    const ui = makeUiDir({ 'index.html': 'x' })

    assert.equal(resolvePluginAsset(ui, '/missing.html'), null)
  })
})

describe('界面产物：不许跑出 ui/ 那一格', () => {
  it('词法越界（..）拒', () => {
    const ui = makeUiDir({ 'index.html': 'x' })

    assert.equal(resolvePluginAsset(ui, '/../secret.txt'), null)
    assert.equal(resolvePluginAsset(ui, '/a/../../secret.txt'), null)
  })

  it('软链越界也拒（resolve 不跟软链走 ⇒ 这里再解析一次真实路径）', () => {
    const outside = path.join(scratch, 'outside.txt')
    fs.writeFileSync(outside, 'secret', 'utf8')
    const ui = makeUiDir({ 'index.html': 'x' })

    try {
      fs.symlinkSync(outside, path.join(ui, 'link.txt'))
    } catch {
      // 这台机器没有软链特权 ⇒ 跳过这一条（那正是 Windows 的既有形状）。
      return
    }

    assert.equal(resolvePluginAsset(ui, '/link.txt'), null)
  })
})

describe('那个插件的界面产物在哪一格', () => {
  it('按 roots 顺序找（用户那份先，随包那份后）', () => {
    const userRoot = fs.mkdtempSync(path.join(scratch, 'user-plugins-'))
    const bundledRoot = fs.mkdtempSync(path.join(scratch, 'bundled-plugins-'))
    fs.mkdirSync(path.join(userRoot, 'my-thing', 'ui'), { recursive: true })
    fs.mkdirSync(path.join(bundledRoot, 'other-thing', 'ui'), { recursive: true })

    assert.equal(
      findPluginUiRoot([userRoot, bundledRoot], 'my-thing'),
      path.join(userRoot, 'my-thing', 'ui')
    )
    assert.equal(
      findPluginUiRoot([userRoot, bundledRoot], 'other-thing'),
      path.join(bundledRoot, 'other-thing', 'ui')
    )
    assert.equal(findPluginUiRoot([userRoot, bundledRoot], 'nope'), null)
  })

  it('目录名里带分隔符 ⇒ 拒（不许借它跑到别处去）', () => {
    assert.equal(findPluginUiRoot([scratch], '../..'), null)
    assert.equal(findPluginUiRoot([scratch], 'a/b'), null)
  })
})

/**
 * 投放那一格：装机态只认 `resourcesPath/plugins`，源码态认
 * `<PLOBI_HOME>/plugins` 与仓库根 `plugins/`（前者优先）。这几个用例都不碰 electron ⇒
 * 纯函数在没有 electron 的环境里就能守。
 */
describe('插件根：装机态与源码态各认哪一格', () => {
  it('装机态：只解析 resourcesPath/plugins', () => {
    const roots = pluginRoots({
      packaged: true,
      resourcesPath: path.join(scratch, 'Plobi.app', 'Contents', 'Resources'),
      plobiHome: path.join(scratch, 'home'),
      repoPluginsDir: path.join(scratch, 'repo')
    })

    assert.deepEqual(roots, [path.join(scratch, 'Plobi.app', 'Contents', 'Resources', 'plugins')])
  })

  it('装机态但没有 resourcesPath ⇒ 没有根（干净地 404 → failed，不偷偷回退用户目录）', () => {
    assert.deepEqual(
      pluginRoots({
        packaged: true,
        resourcesPath: '',
        plobiHome: path.join(scratch, 'home'),
        repoPluginsDir: path.join(scratch, 'repo')
      }),
      []
    )
  })

  it('源码态：<PLOBI_HOME>/plugins 在前，仓库根 plugins/ 在后', () => {
    const plobiHome = path.join(scratch, 'home')
    const repo = path.join(scratch, 'repo')

    assert.deepEqual(pluginRoots({ packaged: false, plobiHome, repoPluginsDir: repo }), [
      path.join(plobiHome, 'plugins'),
      path.resolve(repo)
    ])
  })

  it('同名目录：源码态用户那份赢，装机态只可能命中随包那份', () => {
    const plobiHome = path.join(scratch, 'prio-home')
    const repo = path.join(scratch, 'prio-repo')
    const resources = path.join(scratch, 'prio-resources')

    // 仓里那份：<repo>/same-name/ui；随包那份：<resourcesPath>/plugins/same-name/ui
    fs.mkdirSync(path.join(repo, 'same-name', 'ui'), { recursive: true })
    fs.mkdirSync(path.join(resources, 'plugins', 'same-name', 'ui'), { recursive: true })

    const sourceRoots = pluginRoots({ packaged: false, plobiHome, repoPluginsDir: repo })

    fs.mkdirSync(path.join(plobiHome, 'plugins', 'same-name', 'ui'), { recursive: true })

    assert.equal(
      findPluginUiRoot(sourceRoots, 'same-name'),
      path.join(plobiHome, 'plugins', 'same-name', 'ui')
    )

    const packagedRoots = pluginRoots({
      packaged: true,
      resourcesPath: resources,
      plobiHome,
      repoPluginsDir: repo
    })

    assert.equal(
      findPluginUiRoot(packagedRoots, 'same-name'),
      path.join(resources, 'plugins', 'same-name', 'ui')
    )
  })

  it('两个根都没命中 ⇒ null（handler 那边照旧 404 → failed）', () => {
    const empty = fs.mkdtempSync(path.join(scratch, 'empty-'))

    assert.equal(
      findPluginUiRoot(
        pluginRoots({
          packaged: false,
          plobiHome: empty,
          repoPluginsDir: path.join(empty, 'repo')
        }),
        'nobody'
      ),
      null
    )
    assert.equal(
      findPluginUiRoot(
        pluginRoots({ packaged: true, resourcesPath: empty, plobiHome: empty, repoPluginsDir: empty }),
        'nobody'
      ),
      null
    )
  })
})
