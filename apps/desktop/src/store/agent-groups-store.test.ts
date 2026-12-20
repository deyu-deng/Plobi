import { beforeEach, describe, expect, it } from 'vitest'

import {
  $agentGroupAssignments,
  $agentTags,
  $allAgentTags,
  $customAgentGroups,
  $pinnedAgentIds,
  addAgentTag,
  addCustomAgentGroup,
  assignAgentGroup,
  moveCustomAgentGroup,
  removeAgentTag,
  removeCustomAgentGroup,
  sortAgentsWithPins,
  toggleAgentPinned,
  updateCustomAgentGroup
} from './agent-groups-store'

beforeEach(() => {
  $customAgentGroups.set([])
  $agentGroupAssignments.set({})
  $pinnedAgentIds.set([])
  $agentTags.set({})
})

describe('agent-groups-store', () => {
  it('supports creating, updating, reordering, and deleting custom groups without losing other assignments', () => {
    const g1 = addCustomAgentGroup('项目', 'folder', 'projects')!
    const g2 = addCustomAgentGroup('课程', 'mortar-board', 'courses')!

    expect($customAgentGroups.get()).toHaveLength(2)
    assignAgentGroup('ag-1', g1.id)
    assignAgentGroup('ag-2', g2.id)

    updateCustomAgentGroup(g1.id, { icon: 'rocket', name: '核心项目' })
    expect($customAgentGroups.get()[0]).toEqual({ id: 'projects', icon: 'rocket', name: '核心项目' })

    moveCustomAgentGroup(g2.id, -1)
    expect($customAgentGroups.get().map(item => item.id)).toEqual(['courses', 'projects'])

    removeCustomAgentGroup(g1.id)
    expect($customAgentGroups.get().map(item => item.id)).toEqual(['courses'])
    expect($agentGroupAssignments.get()).toEqual({ 'ag-2': 'courses' })
  })

  it('supports manual pinning and keeps pinned agents first in flat sort order', () => {
    const list = [
      { id: 'c', name: 'Gamma' },
      { id: 'a', name: 'Alpha' },
      { id: 'b', name: 'Beta' }
    ]

    expect(sortAgentsWithPins(list, []).map(item => item.id)).toEqual(['a', 'b', 'c'])

    expect(toggleAgentPinned('c')).toBe(true)
    expect(toggleAgentPinned('b')).toBe(true)
    expect(sortAgentsWithPins(list, $pinnedAgentIds.get()).map(item => item.id)).toEqual(['c', 'b', 'a'])

    expect(toggleAgentPinned('c')).toBe(false)
    expect(sortAgentsWithPins(list, $pinnedAgentIds.get()).map(item => item.id)).toEqual(['b', 'a', 'c'])
  })

  it('supports multi-label non-exclusive tags and deduplicates case-insensitively', () => {
    addAgentTag('thesis', '#学习')
    addAgentTag('thesis', '开发')
    addAgentTag('thesis', '学习')
    addAgentTag('plobi', '开发')

    expect($agentTags.get()).toEqual({
      thesis: ['学习', '开发'],
      plobi: ['开发']
    })
    expect($allAgentTags.get()).toEqual(['开发', '学习'])

    removeAgentTag('thesis', '学习')
    expect($agentTags.get()).toEqual({
      thesis: ['开发'],
      plobi: ['开发']
    })
  })
})
