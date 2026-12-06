import { describe, expect, it } from 'vitest'

import {
  decidePluginRequest,
  PLUGIN_BRIDGE_DEFAULT_ENABLED,
  PLUGIN_BRIDGE_MESSAGE_TYPES,
  PLUGIN_CAPABILITY_CLASS,
  PLUGIN_CLOSED_CAPABILITIES,
  PLUGIN_READ_ONLY_CAPABILITIES,
  PLUGIN_REQUEST_CAPABILITY,
  PLUGIN_WRITE_CAPABILITIES,
  pluginBridgeDenial,
  pluginRequestName
} from './plugin-bridge'

/**
 * 能力桥的判据（P2 · 深档机制第四刀）。
 *
 * 钉的都是**关系**，不是实现细节：
 *
 * - 闭集镜像与后端 ``PLUGIN_CAPABILITIES`` 一模一样（八项，不多不少）；
 * - 每个请求名都映射到闭集内的一个能力名，且有分类；
 * - **总开关默认关** ⇒ 全拒；
 * - 只读放行、写要显式声明、``experimental`` 写类一律不给；
 * - 判不下来就拒（``unknown_request``），日志带插件名与请求名，不抛异常。
 */
describe('能力闭集与分类', () => {
  it('闭集镜像就是后端那八项', () => {
    expect([...PLUGIN_CLOSED_CAPABILITIES].sort()).toEqual(
      [
        'config.read',
        'config.write',
        'fs.read',
        'fs.write',
        'model.invoke',
        'net.fetch',
        'tools.register',
        'ui.render'
      ].sort()
    )
  })

  it('只读 ∪ 写 ＝ 闭集，只读 ∩ 写 ＝ ∅（没有漏分类、也没有既读又写）', () => {
    const read = new Set<string>(PLUGIN_READ_ONLY_CAPABILITIES)
    const write = new Set<string>(PLUGIN_WRITE_CAPABILITIES)

    expect([...read, ...write].sort()).toEqual([...PLUGIN_CLOSED_CAPABILITIES].sort())
    expect([...read].filter(name => write.has(name))).toEqual([])
  })

  it('分类表按两张表派生（逐项对得上）', () => {
    for (const name of PLUGIN_READ_ONLY_CAPABILITIES) {
      expect(PLUGIN_CAPABILITY_CLASS[name], name).toBe('read')
    }

    for (const name of PLUGIN_WRITE_CAPABILITIES) {
      expect(PLUGIN_CAPABILITY_CLASS[name], name).toBe('write')
    }
  })

  it('每个请求名都映射到闭集内的能力名（表里不许出现闭集外的名字）', () => {
    const closed = new Set<string>(PLUGIN_CLOSED_CAPABILITIES)

    for (const [request, capability] of Object.entries(PLUGIN_REQUEST_CAPABILITY)) {
      expect(closed.has(capability), request).toBe(true)
    }
  })

  it('消息白名单只有三条', () => {
    expect([...PLUGIN_BRIDGE_MESSAGE_TYPES]).toEqual(['plobi:ready', 'plobi:request', 'plobi:event'])
  })
})

describe('总开关：默认关 ⇒ 全拒', () => {
  it('缺省（不传配置）＝关', () => {
    expect(PLUGIN_BRIDGE_DEFAULT_ENABLED).toBe(false)

    const decision = decidePluginRequest('fs.read', { plugin: 'my-thing' })

    expect(decision.ok).toBe(false)
    expect(decision.ok ? null : decision.error.code).toBe('bridge_disabled')
  })

  it('关着的时候连只读也不放（先观察、不授权）', () => {
    for (const request of Object.keys(PLUGIN_REQUEST_CAPABILITY)) {
      const decision = decidePluginRequest(request, { enabled: false, plugin: 'my-thing' })

      expect(decision.ok, request).toBe(false)
      expect(decision.ok ? null : decision.error.code, request).toBe('bridge_disabled')
    }
  })

  it('只有显式 true 才算开', () => {
    // `enabled: undefined` 不是"开着"。
    expect(decidePluginRequest('fs.read', { approved: true, enabled: undefined }).ok).toBe(false)
    expect(decidePluginRequest('fs.read', { approved: true, enabled: true }).ok).toBe(true)
  })
})

describe('只读放行', () => {
  it('只读三项开着就放行（不要求 manifest 声明）', () => {
    const expectations: Array<[string, string]> = [
      ['config.get', 'config.read'],
      ['fs.read', 'fs.read'],
      ['ui.render', 'ui.render']
    ]

    for (const [request, capability] of expectations) {
      const decision = decidePluginRequest(request, {
        approved: true,
        enabled: true,
        plugin: 'my-thing'
      })

      expect(decision.ok, request).toBe(true)
      expect(decision.ok ? decision.capability : null, request).toBe(capability)
      expect(decision.ok ? decision.access : null, request).toBe('read')
    }
  })
})

describe('写能力：要显式声明、且不能是 experimental', () => {
  it('permissions 没声明 ⇒ capability_not_declared', () => {
    for (const request of ['fs.write', 'config.set', 'tools.register', 'net.fetch', 'model.invoke']) {
      const decision = decidePluginRequest(request, {
        approved: true,
        enabled: true,
        permissions: [],
        plugin: 'my-thing'
      })

      expect(decision.ok, request).toBe(false)
      expect(decision.ok ? null : decision.error.code, request).toBe('capability_not_declared')
    }
  })

  it('permissions 声明过 ⇒ 放行（归类为写）', () => {
    const decision = decidePluginRequest('fs.write', {
      approved: true,
      enabled: true,
      permissions: ['fs.write'],
      plugin: 'my-thing'
    })

    expect(decision.ok).toBe(true)
    expect(decision.ok ? decision.access : null).toBe('write')
  })

  it('声明在 optional_permissions 里但用户没点头 ⇒ 也拒', () => {
    const decision = decidePluginRequest('net.fetch', {
      approved: true,
      enabled: true,
      optionalPermissions: ['net.fetch'],
      plugin: 'my-thing'
    })

    expect(decision.ok).toBe(false)
  })

  it('optional_permissions 被点头放行 ⇒ 放行', () => {
    const decision = decidePluginRequest('net.fetch', {
      approved: true,
      enabled: true,
      grantedOptional: ['net.fetch'],
      optionalPermissions: ['net.fetch'],
      plugin: 'my-thing'
    })

    expect(decision.ok).toBe(true)
  })

  it('experimental 插件 ⇒ 写类一律 experimental_plugin（哪怕声明了）', () => {
    const decision = decidePluginRequest('fs.write', {
      approved: true,
      enabled: true,
      experimental: true,
      permissions: ['fs.write'],
      plugin: 'my-thing'
    })

    expect(decision.ok).toBe(false)
    expect(decision.ok ? null : decision.error.code).toBe('experimental_plugin')
  })

  it('experimental 不影响只读（只读照旧放行）', () => {
    expect(decidePluginRequest('fs.read', { approved: true, enabled: true, experimental: true }).ok).toBe(
      true
    )
  })
})

describe('映射不到就拒（不猜、不抛）', () => {
  it('闭集外的请求名 ⇒ unknown_request', () => {
    for (const request of ['fs.delete', 'shell.exec', 'fs', 'FS.READ', '']) {
      const decision = decidePluginRequest(request, {
        approved: true,
        enabled: true,
        plugin: 'my-thing'
      })

      expect(decision.ok, request).toBe(false)
      expect(decision.ok ? null : decision.error.code, request).toBe('unknown_request')
    }
  })

  it('请求名缺失 / payload 不是对象 ⇒ 取得 null，随后被拒', () => {
    expect(pluginRequestName(undefined)).toBeNull()
    expect(pluginRequestName(null)).toBeNull()
    expect(pluginRequestName('fs.read')).toBeNull()
    expect(pluginRequestName(['fs.read'])).toBeNull()
    expect(pluginRequestName({})).toBeNull()
    expect(pluginRequestName({ request: 42 })).toBeNull()
    expect(pluginRequestName({ request: '   ' })).toBeNull()
    expect(pluginRequestName({ request: ' fs.read ' })).toBe('fs.read')

    const decision = decidePluginRequest(pluginRequestName({}), {
      approved: true,
      enabled: true,
      plugin: 'my-thing'
    })

    expect(decision.ok).toBe(false)
    expect(decision.ok ? null : decision.error.code).toBe('unknown_request')
  })

  it('拒的时候日志里带插件名与请求名（插件作者能照着查）', () => {
    const decision = decidePluginRequest('fs.delete', {
      approved: true,
      enabled: true,
      plugin: 'plobi-hello'
    })

    expect(decision.ok).toBe(false)

    if (decision.ok) {
      return
    }

    expect(decision.log).toContain('plobi-hello')
    expect(decision.log).toContain('fs.delete')
    expect(decision.log).toContain('unknown_request')
  })
})

describe('回给插件的那条消息', () => {
  it('形状是 plobi:event ＋ 结构化 error，`id` 原样带回', () => {
    const decision = decidePluginRequest('fs.write', {
      approved: true,
      enabled: true,
      permissions: [],
      plugin: 'my-thing'
    })

    if (decision.ok) {
      throw new Error('this request must be denied')
    }

    const event = pluginBridgeDenial('req-1', decision)

    expect(event.type).toBe('plobi:event')
    expect(event.id).toBe('req-1')
    expect(event.payload.ok).toBe(false)
    expect(event.payload.request).toBe('fs.write')
    // 回给插件的只有模糊码（细分原因留在宿主侧日志里）。
    expect(event.payload.error.code).toBe('request_rejected')
    expect(typeof event.payload.error.message).toBe('string')
  })

  it('没有 `id` 时不硬塞一个空串', () => {
    const decision = decidePluginRequest('whatever', { approved: true, enabled: true })

    if (decision.ok) {
      throw new Error('this request must be denied')
    }

    expect('id' in pluginBridgeDenial(undefined, decision)).toBe(false)
  })
})

/**
 * **第二层：按插件批准**（`plugins.bridge_grants`）。
 *
 * 这一层的全部意义是"总闸开着也不等于这个插件能调"——所以下面既钉"没批就拒"，
 * 也钉"总闸关着时批了也拒"（顺序题：fail-closed 优先），还钉"没批之前不解析请求名"
 * （否则拒绝码本身成了能力表的探针）。
 */
describe('按插件批准：第二层', () => {
  it('总闸开、但这个插件没批（缺省）⇒ plugin_not_approved', () => {
    for (const request of ['fs.read', 'config.get', 'ui.render']) {
      const decision = decidePluginRequest(request, { enabled: true, plugin: 'my-thing' })

      expect(decision.ok, request).toBe(false)
      expect(decision.ok ? null : decision.error.code, request).toBe('plugin_not_approved')
    }
  })

  it('总闸关着、这个插件批过 ⇒ 仍然拒，且码是 bridge_disabled（总闸优先）', () => {
    const decision = decidePluginRequest('fs.read', {
      approved: true,
      enabled: false,
      plugin: 'my-thing'
    })

    expect(decision.ok).toBe(false)
    expect(decision.ok ? null : decision.error.code).toBe('bridge_disabled')
  })

  it('approved 只认显式 true（`undefined`／`"true"`／`1` 都算没批）', () => {
    for (const approved of [undefined, 'true', 1, null] as unknown[]) {
      const decision = decidePluginRequest('fs.read', {
        approved: approved as boolean,
        enabled: true,
        plugin: 'my-thing'
      })

      expect(decision.ok, String(approved)).toBe(false)
      expect(decision.ok ? null : decision.error.code, String(approved)).toBe('plugin_not_approved')
    }
  })

  it('没批之前不解析请求名：闭集外的名字也回 plugin_not_approved（不泄露能力表）', () => {
    const decision = decidePluginRequest('fs.delete', { enabled: true, plugin: 'my-thing' })

    expect(decision.ok).toBe(false)
    expect(decision.ok ? null : decision.error.code).toBe('plugin_not_approved')
  })

  it('批过＋有声明 ⇒ 写类放行；批过但没声明 ⇒ 仍拒（两者是不同的门）', () => {
    expect(
      decidePluginRequest('fs.write', { approved: true, enabled: true, permissions: ['fs.write'] }).ok
    ).toBe(true)
    expect(decidePluginRequest('fs.write', { approved: true, enabled: true, permissions: [] }).ok).toBe(
      false
    )
  })
})
