/**
 * 记忆类插件贡献 slot（P1 硬阻塞 ③ 的前端判据）。
 *
 * 后端那侧由 pytest 钉住「记忆 provider 的 `slots:` 有没有进合并清单」
 * （`tests/plobi_cli/test_memory_plugin_slots.py`）；这一份钉前半句：
 * **宿主拿到那两条声明之后，角标与设置段是不是真的长出来。**
 *
 * 判据故意与插件名无关：不写 `plobi-mind`，造一个普通记忆插件
 * （`providedBy: 'memory/memtest'`），问「屏上有没有它」。
 */
import { describe, expect, it } from 'vitest'

import { zh } from '@/i18n/zh'

import { registryWithOfficialPlugins } from './official-plugin-slots.fixture'
import { chatCardFaceDefsFor, type RawSlotContribution, settingsSectionsFor } from './slot-registry'

/** 一个普通记忆插件声明的那两格：对话卡右上角的角标、记忆段里的一组字段。 */
const MEMORY_PLUGIN_SLOTS: RawSlotContribution[] = [
  {
    slotId: 'chat-card/top-right/memtest-pending',
    id: 'memtest-pending',
    position: 'chat-card',
    region: 'top-right',
    kind: 'entry-row',
    order: 30,
    icon: 'star',
    label: '待批改动',
    view: 'knowledge',
    badge: 'mind-pending',
    providedBy: 'memory/memtest'
  },
  {
    slotId: 'settings/sections/memtest',
    id: 'memtest',
    position: 'settings',
    region: 'sections',
    kind: 'section',
    label: 'Memtest',
    attachTo: 'memory',
    group: 'external',
    keys: ['memtest.provider', 'memtest.root'],
    providedBy: 'memory/memtest'
  }
]

function registryWithMemoryPlugin(contributions = MEMORY_PLUGIN_SLOTS) {
  return registryWithOfficialPlugins({ contributions })
}

describe('记忆插件声明的那一格角标', () => {
  it('装上就自动出现在对话卡右上角（不是宿主写死的第四枚）', () => {
    const faces = chatCardFaceDefsFor(registryWithMemoryPlugin(), zh)
    const mine = faces.find(face => face.id === 'memtest-pending')

    expect(mine).toBeDefined()
    expect(mine?.icon).toBe('star')
    expect(mine?.title).toBe('待批改动')
    expect(mine?.view).toBe('knowledge')
    // 角标挂哪一摊是声明写的；数由宿主给（宿主铸的角标 id）。
    expect(mine?.badge).toBe('mind-pending')
  })

  it('插件没装上／被关掉（没有那条贡献）⇒ 那一枚真的不在', () => {
    const faces = chatCardFaceDefsFor(registryWithMemoryPlugin([]), zh)

    expect(faces.find(face => face.id === 'memtest-pending')).toBeUndefined()
  })
})

describe('记忆插件声明的设置段', () => {
  it('`attachTo: memory` ＋ `group: external` ⇒ 折进「外部服务」，不自己占一屏', () => {
    const sections = settingsSectionsFor(registryWithMemoryPlugin())

    // 自己那一屏不该存在（它折进目标段了）。
    expect(sections.find(section => section.id === 'memtest')).toBeUndefined()

    const memory = sections.find(section => section.id === 'memory')
    expect(memory).toBeDefined()

    // 折成「外部服务」那组底下的一个块，标题是插件自己声明的。
    const external = (memory?.groups ?? []).find(group => group.titleKey.endsWith('.external'))
    const block = (external?.blocks ?? []).find(item => item.id === 'memtest')
    expect(block).toBeDefined()
    expect(block?.title).toBe('Memtest')
    expect(block?.keys).toEqual(['memtest.provider', 'memtest.root'])
  })

  it('那几项字段同时并进「记忆」段的 keys（渲染器按段取行，不并就画不出）', () => {
    const memory = settingsSectionsFor(registryWithMemoryPlugin()).find(
      section => section.id === 'memory'
    )

    expect(memory?.keys ?? []).toContain('memtest.provider')
    expect(memory?.keys ?? []).toContain('memtest.root')
  })
})
