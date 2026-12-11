import { describe, expect, it } from 'vitest'

import type { PluginHubRow } from '@/plobi'

import {
  collectionBucketsOf,
  groupPlugins,
  hasCollections,
  localizedLabel,
  PLUGIN_GROUPS
} from './plugins-list-model'

/**
 * 插件集（`collection`）的门。
 *
 * 约定：插件集是**管理人员维度**——把同一类插件（比如各家的订阅服务）聚成一块，
 * 集本身不是插件，不参与启停、不占授权位、不单独安装。所以这里只钉三件事：
 * 分桶不许丢卡、集内按 order 排、散件永远在集后面。
 */

function row(name: string, collection?: { id: string; name?: string; order?: number }): PluginHubRow {
  return {
    name,
    display_name: `pluginNames.${name}`,
    version: '1.0.0',
    description: '',
    source: 'official',
    ...(collection ? { collection: { id: collection.id, name: collection.name ?? collection.id, order: collection.order } } : {})
  } as PluginHubRow
}

describe('插件集：分桶', () => {
  it('没人声明插件集时，不该造出一个空集', () => {
    const rows = [row('a'), row('b')]

    expect(hasCollections(rows)).toBe(false)
    expect(collectionBucketsOf(rows).map(bucket => bucket.id)).toEqual([null])
  })

  it('同 id 的插件归同一个集，散件留在最后的无名桶', () => {
    const rows = [
      row('spotify', { id: 'subscriptions' }),
      row('loose-one'),
      row('netflix', { id: 'subscriptions' }),
      row('loose-two')
    ]

    const buckets = collectionBucketsOf(rows)

    expect(buckets.map(bucket => bucket.id)).toEqual(['subscriptions', null])
    expect(buckets[0].rows.map(r => r.name)).toEqual(['spotify', 'netflix'])
    expect(buckets[1].rows.map(r => r.name)).toEqual(['loose-one', 'loose-two'])
    // 一张卡都不许在分桶里丢掉。
    expect(buckets.flatMap(bucket => bucket.rows).length).toBe(rows.length)
  })

  it('集之间先按 order 再按 id 排，不写 order 的排在显式 order 之后', () => {
    const rows = [
      row('x', { id: 'zeta', order: 5 }),
      row('y', { id: 'alpha' }),
      row('z', { id: 'beta', order: 1 })
    ]

    // 全是有集的件，就不该凭空冒出一个空散件桶。
    expect(collectionBucketsOf(rows).map(bucket => bucket.id)).toEqual(['beta', 'zeta', 'alpha'])
  })

  it('集名缺省时退回集 id，不让块头空白', () => {
    const buckets = collectionBucketsOf([row('x', { id: 'subscriptions' })])

    expect(buckets[0].name).toBe('subscriptions')
  })
})

describe('插件集：不改变既有分组', () => {
  it('有集也照样落回原来的五组，组内才分层', () => {
    const rows = [row('spotify', { id: 'subscriptions' }), row('loose')]
    const grouped = groupPlugins(rows)

    expect(PLUGIN_GROUPS.reduce((sum, id) => sum + grouped[id].length, 0)).toBe(rows.length)
  })
})

describe('插件集：集名走 i18n', () => {
  it('键解得开用译文，解不开退回集 id', () => {
    const names = { 'collections.subscriptions': '订阅服务' }

    expect(localizedLabel('pluginNames.collections.subscriptions', names, 'subscriptions')).toBe('订阅服务')
    expect(localizedLabel('pluginNames.collections.unknown', names, 'unknown')).toBe('unknown')
    expect(localizedLabel('订阅服务', names, 'x')).toBe('订阅服务')
    expect(localizedLabel(undefined, names, 'fallback')).toBe('fallback')
  })
})
