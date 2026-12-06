import { describe, expect, it } from 'vitest'

import { decidePluginRequest, type PluginBridgeConfig } from './plugin-bridge'
import {
  auditPluginGrants,
  buildPluginGrantTable,
  EMPTY_PLUGIN_GRANT_TABLE,
  grantAliases,
  grantFingerprintState,
  grantKeyOf,
  isExperimentalPluginRow,
  isOfficialPluginSource,
  isPluginApproved,
  PLUGIN_BRIDGE_GRANTS_PATH,
  PLUGIN_BRIDGE_SWITCH_PATH,
  type PluginGrantEntry,
  pluginGrantFor,
  type PluginGrantRow,
  type PluginGrantTable,
  readPluginBridgeGrants,
  readPluginBridgeSwitch
} from './plugin-grant'

/**
 * 两层授权：**总闸**（`plugins.bridge_enabled`，默认关）＋ **按插件批准**
 * （`plugins.bridge_grants`）。批准**绑定插件内容指纹**——批准的是"这一份代码"，
 * 不是"这个名字"；插件一变就得重新批准。
 *
 * 这里还钉着另外三条攻击面：
 * ② 授权键是**完整来源标识**（含来源段），不退化成末段——两个来源下的同名插件
 *    必须各批各的；
 * ③ `experimental` 由**宿主侧来源**判定（官方预置来源才算稳定版），manifest 自报
 *    `experimental: false` 救不回来，自报 `true` 只能加严；
 * ⑤ 缺指纹／指纹不符一律 fail-closed 判未批准，并在宿主侧留一条可查的审计记录。
 */

const FP = 'fp-1'

function entry(fingerprint: string = FP, approved = true): PluginGrantEntry {
  return { approved, fingerprint }
}

/** 一行 hub（后端那一份的形状：能力名已经在后端过滤过闭集、指纹已经算好）。 */
function row(overrides: Partial<PluginGrantRow> = {}): PluginGrantRow {
  return {
    key: 'my-thing',
    name: 'my-thing',
    fingerprint: FP,
    official: true,
    optional_permissions: [],
    permissions: ['fs.read'],
    ...overrides
  }
}

function build(rows: readonly PluginGrantRow[], grants: [string, PluginGrantEntry][] = [], enabled = true) {
  return buildPluginGrantTable(rows, { approved: new Map(grants), enabled })
}

/** 查表，查不到就直接让用例红（而不是造一份全拒的假配置掩盖问题）。 */
function cfgOf(table: PluginGrantTable, key: string): PluginBridgeConfig {
  const config = table.get(key)

  if (!config) {
    throw new Error(`table has no row for ${key}`)
  }

  return config
}

function codeOf(table: PluginGrantTable, key: string, request: string): string {
  const decision = decidePluginRequest(request, cfgOf(table, key))

  if (decision.ok) {
    throw new Error(`${key} / ${request} must be denied`)
  }

  return decision.error.code
}

describe('总开关（plugins.bridge_enabled）：默认关，只认显式 true', () => {
  it('键名就是 plugins.bridge_enabled（不新造一套存储）', () => {
    expect(PLUGIN_BRIDGE_SWITCH_PATH).toBe('plugins.bridge_enabled')
  })

  it('只有显式 true 才算开', () => {
    expect(readPluginBridgeSwitch({ plugins: { bridge_enabled: true } })).toBe(true)
  })

  it('没存过／false／字符串 "true"／数字 1 一律按关（读法比写的更严）', () => {
    expect(readPluginBridgeSwitch({})).toBe(false)
    expect(readPluginBridgeSwitch({ plugins: {} })).toBe(false)
    expect(readPluginBridgeSwitch({ plugins: { bridge_enabled: false } })).toBe(false)
    expect(readPluginBridgeSwitch({ plugins: { bridge_enabled: 'true' } })).toBe(false)
    expect(readPluginBridgeSwitch({ plugins: { bridge_enabled: 1 } })).toBe(false)
    expect(readPluginBridgeSwitch({ plugins: { bridge_enabled: null } })).toBe(false)
  })

  it('形状不对（数组／不是对象）也算关，不抛', () => {
    expect(readPluginBridgeSwitch(undefined)).toBe(false)
    expect(readPluginBridgeSwitch(null)).toBe(false)
    expect(readPluginBridgeSwitch([])).toBe(false)
    expect(readPluginBridgeSwitch('on')).toBe(false)
    expect(readPluginBridgeSwitch({ plugins: [] })).toBe(false)
  })
})

describe('按插件批准（plugins.bridge_grants）：读出来是「键 → 批准记录」的 Map', () => {
  it('键名是 plugins.bridge_grants', () => {
    expect(PLUGIN_BRIDGE_GRANTS_PATH).toBe('plugins.bridge_grants')
  })

  it('新写法读出 { approved, fingerprint }（指纹跟着批准一起存）', () => {
    const map = readPluginBridgeGrants({
      plugins: { bridge_grants: { 'my-thing': { approved: true, fingerprint: 'AB12' } } }
    })

    expect(map.get('my-thing')).toEqual({ approved: true, fingerprint: 'ab12' })
  })

  it('旧版裸 true 读成「批过但没有指纹」（空串），交给后续 fail-closed 判未批准', () => {
    const map = readPluginBridgeGrants({ plugins: { bridge_grants: { 'my-thing': true } } })

    expect(map.get('my-thing')).toEqual({ approved: true, fingerprint: '' })
    expect(isPluginApproved(map, 'my-thing', FP)).toBe(false)
  })

  it('值不是 true／不是批准记录 ⇒ 未批准（不猜）', () => {
    const map = readPluginBridgeGrants({
      plugins: { bridge_grants: { a: false, b: 'true', c: 1, d: null } }
    })

    expect(map.get('a')?.approved).toBe(false)
    expect(map.get('b')?.approved).toBe(false)
    expect(map.get('c')?.approved).toBe(false)
    expect(map.get('d')?.approved).toBe(false)
  })

  it('缺省／形状不对 ⇒ 空 Map（不崩、也不默认放行）', () => {
    for (const config of [
      {},
      { plugins: {} },
      { plugins: { bridge_grants: null } },
      { plugins: { bridge_grants: [] } },
      { plugins: { bridge_grants: 'nope' } },
      undefined,
      null
    ]) {
      const map = readPluginBridgeGrants(config)

      expect(map.size).toBe(0)
    }
  })

  it('读的时候键也归一化（大小写、空白进不来）', () => {
    const map = readPluginBridgeGrants({
      plugins: {
        bridge_grants: {
          '  My-Thing  ': { approved: true, fingerprint: FP },
          'plugins/a/x': { approved: true, fingerprint: FP }
        }
      }
    })

    expect([...map.keys()]).toEqual(['my-thing', 'plugins/a/x'])
  })
})

describe('归一化键：完整来源标识（含来源段），不退化成末段', () => {
  it('来源段留着，只折掉分隔符与大小写', () => {
    expect(grantKeyOf('plugins/a/x')).toBe('plugins/a/x')
    expect(grantKeyOf('plugins/b/x')).toBe('plugins/b/x')
    expect(grantKeyOf('  MY-Thing  ')).toBe('my-thing')
    expect(grantKeyOf('plobi.official.agenda')).toBe('plobi-official-agenda')
  })

  it('归一化不出键的名字 ⇒ 空串（不可批准）', () => {
    for (const raw of ['', '   ', null, undefined, 42]) {
      expect(grantKeyOf(raw)).toBe('')
    }
  })

  it('别名同时给出来源段与末段（两套写法都能查到同一行）', () => {
    expect(grantAliases({ key: 'plugins/a/x' })).toEqual(['plugins/a/x', 'x'])
    expect(grantAliases({ name: 'plobi-agenda' })).toEqual(['plobi-agenda', 'agenda'])
    expect(grantAliases({})).toEqual([])
  })

  it('**同末段不同来源分别授权**：批准 a 不会顺带批准 b', () => {
    const table = build(
      [
        row({ key: 'plugins/a/x', name: 'x', fingerprint: 'fp-a' }),
        row({ key: 'plugins/b/x', name: 'x', fingerprint: 'fp-b' })
      ],
      [['plugins/a/x', entry('fp-a')]]
    )

    expect([...table.keys()]).toEqual(['plugins/a/x', 'plugins/b/x'])
    expect(cfgOf(table, 'plugins/a/x').approved).toBe(true)
    expect(cfgOf(table, 'plugins/a/x').fingerprint).toBe('match')
    expect(cfgOf(table, 'plugins/b/x').approved).toBe(false)
    expect(cfgOf(table, 'plugins/b/x').fingerprint).toBe('missing')
    // 末段 `x` 被两个来源抢 ⇒ 不作别名（宁可查不到，也不许指错那一行）。
    expect(table.has('x')).toBe(false)
  })

  it('批一个来源的键，另一个来源的插件仍然被拒（端到端）', () => {
    const table = build(
      [
        row({ key: 'plugins/a/x', name: 'x', fingerprint: 'fp-a', permissions: ['fs.read'] }),
        row({ key: 'plugins/b/x', name: 'x', fingerprint: 'fp-b', permissions: ['fs.read'] })
      ],
      [['plugins/a/x', entry('fp-a')]]
    )

    expect(decidePluginRequest('fs.read', cfgOf(table, 'plugins/a/x')).ok).toBe(true)
    expect(codeOf(table, 'plugins/b/x', 'fs.read')).toBe('plugin_not_approved')
  })
})

describe('来源级 experimental：官方来源才算稳定版', () => {
  it('官方来源的三种判法', () => {
    expect(isOfficialPluginSource({ official: true })).toBe(true)
    expect(isOfficialPluginSource({ source: 'bundled' })).toBe(true)
    expect(isOfficialPluginSource({ name: 'plobi.official.agenda' })).toBe(true)
  })

  it('普通来源不是官方的', () => {
    expect(isOfficialPluginSource({ name: 'plobi-agenda' })).toBe(false)
    expect(isOfficialPluginSource({})).toBe(false)
    expect(isOfficialPluginSource({ source: 'user', official: false })).toBe(false)
  })

  it('manifest 自报 experimental: false **救不回来**（来源不是官方就是实验性）', () => {
    expect(isExperimentalPluginRow({ experimental: false, name: 'plobi-agenda' })).toBe(true)
  })

  it('自报 experimental: true 只能**加严**（官方来源也按实验性）', () => {
    expect(isExperimentalPluginRow({ experimental: true, name: 'plobi.official.agenda' })).toBe(true)
    expect(isExperimentalPluginRow({ name: 'plobi.official.agenda' })).toBe(false)
  })

  it('表里的 experimental 来自来源判定：批准了、也声明了写类，仍拿不到写能力', () => {
    const table = build(
      [row({ key: 'third-party', name: 'third-party', experimental: false, official: false, permissions: ['fs.write'] })],
      [['third-party', entry()]]
    )

    expect(cfgOf(table, 'third-party').experimental).toBe(true)
    expect(codeOf(table, 'third-party', 'fs.write')).toBe('experimental_plugin')
    // 只读不受影响。
    expect(decidePluginRequest('fs.read', cfgOf(table, 'third-party')).ok).toBe(true)
  })
})

describe('指纹绑定：批准的是"这一份代码"，不是"这个名字"', () => {
  it('指纹一致 ⇒ 批过', () => {
    expect(grantFingerprintState(entry('abc'), 'ABC ')).toBe('match')
  })

  it('指纹变了 ⇒ mismatch（adapter 换过、文件被改过都算）', () => {
    expect(grantFingerprintState(entry('abc'), 'def')).toBe('mismatch')
  })

  it('旧版裸 true（空指纹）⇒ legacy（不是"批过但随便"）', () => {
    expect(grantFingerprintState(entry(''), 'abc')).toBe('legacy')
  })

  it('当前算不出指纹 ⇒ unknown（fail-closed，不许当成一致）', () => {
    expect(grantFingerprintState(entry('abc'), undefined)).toBe('unknown')
  })

  it('没批就是没批（记录里 approved 为 false 时指纹再对也不算）', () => {
    expect(grantFingerprintState(entry('abc', false), 'abc')).toBe('missing')
    expect(grantFingerprintState(undefined, 'abc')).toBe('missing')
  })

  it('建表时指纹不符 ⇒ approved false，连只读都拒（plugin_changed）', () => {
    const table = build([row()], [['my-thing', entry('old-fp')]])

    expect(cfgOf(table, 'my-thing').approved).toBe(false)
    expect(cfgOf(table, 'my-thing').fingerprint).toBe('mismatch')
    expect(codeOf(table, 'my-thing', 'fs.read')).toBe('plugin_changed')
  })

  it('建表时裸 true（空指纹）⇒ 判未批准，码是 plugin_not_approved 且说明缺指纹', () => {
    const table = build([row()], [['my-thing', entry('')]])

    expect(cfgOf(table, 'my-thing').approved).toBe(false)
    expect(cfgOf(table, 'my-thing').fingerprint).toBe('legacy')

    const decision = decidePluginRequest('fs.read', cfgOf(table, 'my-thing'))

    expect(decision.ok).toBe(false)
    expect(decision.ok ? '' : decision.error.code).toBe('plugin_not_approved')
    expect(decision.ok ? '' : decision.error.message).toContain('no content fingerprint')
  })

  it('hub 行没给指纹（算不出）⇒ 判未批准，不放行', () => {
    const table = build([row({ fingerprint: undefined })], [['my-thing', entry()]])

    expect(cfgOf(table, 'my-thing').fingerprint).toBe('unknown')
    expect(cfgOf(table, 'my-thing').approved).toBe(false)
    expect(codeOf(table, 'my-thing', 'fs.read')).toBe('plugin_not_approved')
  })
})

describe('审计：缺指纹／指纹不符要在宿主侧留下可查的记录', () => {
  it('指纹一致 ⇒ 一条都不报', () => {
    expect(auditPluginGrants([row()], new Map([['my-thing', entry()]]))).toEqual([])
  })

  it('裸 true（缺指纹）⇒ plugin_not_approved，并点名是哪个插件', () => {
    const findings = auditPluginGrants([row()], new Map([['my-thing', entry('')]]))

    expect(findings).toHaveLength(1)
    expect(findings[0].code).toBe('plugin_not_approved')
    expect(findings[0].plugin).toBe('my-thing')
    expect(findings[0].detail).toContain('no content fingerprint')
  })

  it('指纹不符 ⇒ plugin_changed', () => {
    const findings = auditPluginGrants([row()], new Map([['my-thing', entry('old-fp')]]))

    expect(findings).toHaveLength(1)
    expect(findings[0].code).toBe('plugin_changed')
    expect(findings[0].detail).toContain('does not match')
  })

  it('没批准过的插件不算"失效记录"（它们本来就没开）', () => {
    expect(auditPluginGrants([row()], new Map())).toEqual([])
    expect(auditPluginGrants(undefined, new Map([['my-thing', entry()]]))).toEqual([])
  })
})

describe('建表：hub 那一行 → 桥配置', () => {
  it('permissions / optional_permissions / experimental 原样透传', () => {
    const table = build(
      [
        row({
          optional_permissions: ['fs.write'],
          permissions: ['fs.read', 'config.read']
        })
      ],
      [['my-thing', entry()]]
    )

    const config = cfgOf(table, 'my-thing')

    expect(config.permissions).toEqual(['fs.read', 'config.read'])
    expect(config.optionalPermissions).toEqual(['fs.write'])
    expect(config.experimental).toBe(false)
    expect(config.plugin).toBe('my-thing')
  })

  it('三种写法（dir／plobi- 前缀／来源键）查到同一份', () => {
    const table = build([row({ key: 'plugins/a/agenda', name: 'plobi-agenda' })], [
      ['plugins/a/agenda', entry()],
      ['plobi-agenda', entry()]
    ])

    expect(cfgOf(table, 'plugins/a/agenda').approved).toBe(true)
    expect(cfgOf(table, 'plobi-agenda').approved).toBe(true)
    expect(cfgOf(table, 'agenda').approved).toBe(true)
  })

  it('granted 里只认 true 的可选项（点头过才进 grantedOptional）', () => {
    const table = buildPluginGrantTable(
      [row({ optional_permissions: ['fs.write', 'net.fetch'], permissions: ['fs.read'] })],
      {
        approved: new Map([['my-thing', entry()]]),
        enabled: true,
        granted: { 'my-thing': { 'fs.write': true, 'net.fetch': false } }
      }
    )

    expect(cfgOf(table, 'my-thing').grantedOptional).toEqual(['fs.write'])
  })

  it('总闸关着 ⇒ 每一行 enabled 都是 false（但行还在，设置页还要画）', () => {
    const table = build([row()], [['my-thing', entry()]], false)

    expect(cfgOf(table, 'my-thing').enabled).toBe(false)
    expect(cfgOf(table, 'my-thing').approved).toBe(true)
    expect(codeOf(table, 'my-thing', 'fs.read')).toBe('bridge_disabled')
  })

  it('批准 map 里的键再归一化一遍（Provider 把磁盘那份原样塞进来也不错位）', () => {
    const table = buildPluginGrantTable([row()], {
      approved: new Map([['  MY-Thing  ', entry()]]),
      enabled: true
    })

    expect(cfgOf(table, 'my-thing').approved).toBe(true)
  })

  it('一行都没声明能力也照常登记（判定仍会拒写类）', () => {
    const table = build([row({ optional_permissions: [], permissions: [] })], [['my-thing', entry()]])

    expect(cfgOf(table, 'my-thing').permissions).toEqual([])
    expect(codeOf(table, 'my-thing', 'fs.write')).toBe('capability_not_declared')
  })

  it('行缺 key 与 name ⇒ 跳过（没有身份就没法授权）', () => {
    const table = build([row({ key: undefined, name: undefined }), row({ key: 'other', name: 'other' })], [])

    expect([...table.keys()]).toEqual(['other'])
  })

  it('查不到就返回全拒的那一份（不现造、不自带 approved / enabled: true）', () => {
    const denied = pluginGrantFor(EMPTY_PLUGIN_GRANT_TABLE, 'my-thing')

    expect(denied.approved).toBe(false)
    expect(denied.enabled).toBe(false)
    // 指纹状态是 unknown（不是 match）：没查到就没有"这一份代码"可比。
    expect(denied.fingerprint).toBe('unknown')
    expect(denied.plugin).toBe('my-thing')
    expect(pluginGrantFor(undefined, 'my-thing').approved).toBe(false)
  })
})

describe('端到端：表 → decidePluginRequest', () => {
  it('总闸关着：写类被拒 bridge_disabled', () => {
    const table = build([row({ permissions: ['fs.write'] })], [['my-thing', entry()]], false)

    expect(codeOf(table, 'my-thing', 'fs.write')).toBe('bridge_disabled')
  })

  it('总闸开着但这个插件没批 ⇒ plugin_not_approved', () => {
    const table = build([row()], [])

    expect(codeOf(table, 'my-thing', 'fs.read')).toBe('plugin_not_approved')
  })

  it('两层都过 ＋ 只读 ⇒ 放行', () => {
    const table = build([row()], [['my-thing', entry()]])
    const decision = decidePluginRequest('fs.read', cfgOf(table, 'my-thing'))

    expect(decision.ok).toBe(true)
    expect(decision.ok ? decision.access : null).toBe('read')
  })

  it('批过 ＋ 声明齐全（非 experimental）⇒ 写类放行', () => {
    const table = build([row({ permissions: ['fs.write'] })], [['my-thing', entry()]])
    const decision = decidePluginRequest('fs.write', cfgOf(table, 'my-thing'))

    expect(decision.ok).toBe(true)
    expect(decision.ok ? decision.access : null).toBe('write')
  })

  it('批过但写类没声明 ⇒ capability_not_declared', () => {
    const table = build([row()], [['my-thing', entry()]])

    expect(codeOf(table, 'my-thing', 'fs.write')).toBe('capability_not_declared')
  })

  it('写类只在 optional 里、用户没点头 ⇒ 拒；点头后放行', () => {
    const withoutGrant = build([row({ optional_permissions: ['fs.write'] })], [['my-thing', entry()]])

    expect(codeOf(withoutGrant, 'my-thing', 'fs.write')).toBe('capability_not_declared')

    const withGrant = buildPluginGrantTable([row({ optional_permissions: ['fs.write'] })], {
      approved: new Map([['my-thing', entry()]]),
      enabled: true,
      granted: { 'my-thing': { 'fs.write': true } }
    })

    expect(decidePluginRequest('fs.write', cfgOf(withGrant, 'my-thing')).ok).toBe(true)
  })

  it('只读类不看声明：两层都过就放（哪怕什么都没声明）', () => {
    const table = build([row({ optional_permissions: [], permissions: [] })], [['my-thing', entry()]])

    expect(decidePluginRequest('fs.read', cfgOf(table, 'my-thing')).ok).toBe(true)
  })

  it('映射不到的请求名仍是 unknown_request', () => {
    const table = build([row({ permissions: ['fs.write'] })], [['my-thing', entry()]])

    expect(codeOf(table, 'my-thing', 'fs.delete')).toBe('unknown_request')
  })

  it('批准记录与查表用同一个键：两套写法都查到同一行，写记录必须写规范键', () => {
    const table = build([row({ key: 'plobi-agenda', name: 'plobi-agenda' })], [['plobi-agenda', entry()]])

    // 读：末段与全名都落到同一行、同一份判定。
    expect(cfgOf(table, 'agenda').approved).toBe(true)
    expect(cfgOf(table, 'plobi-agenda').approved).toBe(true)
    expect(cfgOf(table, 'agenda').grantKey).toBe('plobi-agenda')

    // 写：拿末段当键写进去的记录对不上身份 ⇒ fail-closed 判未批准（不是"批了但读不到"）。
    const legacy = build([row({ key: 'plobi-agenda', name: 'plobi-agenda' })], [['agenda', entry()]])

    expect(cfgOf(legacy, 'plobi-agenda').approved).toBe(false)
    expect(codeOf(legacy, 'plobi-agenda', 'fs.read')).toBe('plugin_not_approved')
  })
})
