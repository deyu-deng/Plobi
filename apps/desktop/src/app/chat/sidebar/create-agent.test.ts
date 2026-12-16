import { describe, expect, it } from 'vitest'

import {
  agentIdFromEnglish,
  buildCreateAgentBody,
  categoryNeedsProjectPath,
  createAgentErrorMessage,
  DEFAULT_AGENT_CATEGORY,
  isCreateAgentSubmitDisabled,
  isValidCustomAgentId,
  isValidEnglishName
} from './create-agent'

describe('agentIdFromEnglish (legacy helper)', () => {
  it('lowerCases and hyphenates', () => {
    expect(agentIdFromEnglish('My Project')).toBe('my-project')
    expect(agentIdFromEnglish('plobi Code')).toBe('plobi-code')
    expect(agentIdFromEnglish('Agenda Secretary')).toBe('agenda-secretary')
  })

  it('folds punctuation and repeated separators into a single hyphen', () => {
    expect(agentIdFromEnglish('  College  Physics A  ')).toBe('college-physics-a')
    expect(agentIdFromEnglish('Plobi!!Code')).toBe('plobi-code')
    expect(agentIdFromEnglish('--Aura--')).toBe('aura')
  })

  it('returns an empty key when nothing usable is left', () => {
    expect(agentIdFromEnglish('')).toBe('')
    expect(agentIdFromEnglish('   ')).toBe('')
    expect(agentIdFromEnglish('!!')).toBe('')
  })
})

describe('isValidEnglishName', () => {
  it('accepts plain ASCII words', () => {
    expect(isValidEnglishName('Aura')).toBe(true)
    expect(isValidEnglishName('Agenda Secretary')).toBe(true)
    expect(isValidEnglishName('  College Physics A ')).toBe(true)
  })

  it('rejects an empty box', () => {
    expect(isValidEnglishName('')).toBe(false)
    expect(isValidEnglishName('   ')).toBe(false)
  })

  it('rejects CJK and punctuation', () => {
    expect(isValidEnglishName('普洛比')).toBe(false)
    expect(isValidEnglishName('大学物理（甲）II')).toBe(false)
    expect(isValidEnglishName('!!!')).toBe(false)
  })

  it('accepts inner hyphens, underscores and apostrophes', () => {
    expect(isValidEnglishName('Aura-New')).toBe(true)
    expect(isValidEnglishName("Aura's Notes")).toBe(true)
    expect(isValidEnglishName('note_2')).toBe(true)
    expect(isValidEnglishName('-Aura')).toBe(false)
  })
})

describe('isValidCustomAgentId', () => {
  it('accepts empty (auto-generate) or valid slug ids', () => {
    expect(isValidCustomAgentId('')).toBe(true)
    expect(isValidCustomAgentId('   ')).toBe(true)
    expect(isValidCustomAgentId('ag_01j9x7m2k9')).toBe(true)
    expect(isValidCustomAgentId('my-custom-agent')).toBe(true)
  })

  it('rejects uppercase, CJK, or leading punctuation', () => {
    expect(isValidCustomAgentId('MyAgent')).toBe(false)
    expect(isValidCustomAgentId('光环')).toBe(false)
    expect(isValidCustomAgentId('-bad')).toBe(false)
  })
})

describe('buildCreateAgentBody (decoupled opaque id + i18n names)', () => {
  it('omits id by default so backend generates time-ordered opaque id', () => {
    const body = buildCreateAgentBody('我的项目', 'My Project', 'research')

    expect(body).toEqual({
      name: '我的项目',
      displayNameEn: 'My Project',
      role: 'principal',
      category: 'research'
    })
    expect('id' in body).toBe(false)
  })

  it('allows omitting English name completely', () => {
    const body = buildCreateAgentBody('光环', '', 'butler')

    expect(body).toEqual({
      name: '光环',
      role: 'principal',
      category: 'butler'
    })
    expect('id' in body).toBe(false)
    expect('displayNameEn' in body).toBe(false)
  })

  it('forwards optional customId when explicitly provided', () => {
    const body = buildCreateAgentBody('光环', 'Aura', 'projects', 'D:/x', undefined, 'aura-custom')

    expect(body.id).toBe('aura-custom')
    expect(body.name).toBe('光环')
    expect(body.displayNameEn).toBe('Aura')
  })

  it('keeps the default category when none is overridden', () => {
    const body = buildCreateAgentBody('Butler Bot', 'Butler Bot', DEFAULT_AGENT_CATEGORY)

    expect(body.category).toBe(DEFAULT_AGENT_CATEGORY)
    expect(body.role).toBe('principal')
  })

  it('trims both names before sending', () => {
    const body = buildCreateAgentBody('  Aura  ', '  Aura  ', 'butler')

    expect(body.name).toBe('Aura')
    expect(body.displayNameEn).toBe('Aura')
  })
})

describe('events 类不再被封禁（用户 2026-11-22）', () => {
  it('事件类只要主名称填了就能提交，不需要英文名也不需要先有日程', () => {
    expect(isCreateAgentSubmitDisabled('校运会', '', 'events')).toBe(false)
    expect(isCreateAgentSubmitDisabled('校运会', 'Sports-Meet', 'events', [])).toBe(false)
  })

  it('空名字照样拦住', () => {
    expect(isCreateAgentSubmitDisabled('', 'Sports-Meet', 'events')).toBe(true)
    expect(isCreateAgentSubmitDisabled('   ', '', 'events')).toBe(true)
  })
})

describe('categoryNeedsProjectPath (WP-STUDIO, 裁定 36.1)', () => {
  it('asks for a folder for projects, research, and courses only', () => {
    expect(categoryNeedsProjectPath('projects')).toBe(true)
    expect(categoryNeedsProjectPath('research')).toBe(true)
    expect(categoryNeedsProjectPath('courses')).toBe(true)
    expect(categoryNeedsProjectPath('butler')).toBe(false)
    expect(categoryNeedsProjectPath('events')).toBe(false)
  })
})

describe('buildCreateAgentBody projectPath (WP-STUDIO, 裁定 36.1)', () => {
  it('forwards the picked folder for a projects agent', () => {
    const body = buildCreateAgentBody('Code', 'Code', 'projects', ['D:/Projects/Plobi/Code'])

    expect(body).toEqual({
      name: 'Code',
      displayNameEn: 'Code',
      role: 'principal',
      category: 'projects',
      projectPath: 'D:/Projects/Plobi/Code'
    })
  })

  it('never sends projectPath for a butler agent', () => {
    const body = buildCreateAgentBody('Butler', 'Butler', 'butler')

    expect('projectPath' in body).toBe(false)
  })

  it('drops an empty / whitespace path instead of sending it', () => {
    expect('projectPath' in buildCreateAgentBody('Code', 'Code', 'projects', [''])).toBe(false)
    expect('projectPath' in buildCreateAgentBody('Code', 'Code', 'projects', ['   '])).toBe(false)
    expect('projectPath' in buildCreateAgentBody('Code', 'Code', 'projects', [])).toBe(false)
    expect('projectPath' in buildCreateAgentBody('Code', 'Code', 'projects', null)).toBe(false)
  })

  it('trims the path it does send', () => {
    expect(buildCreateAgentBody('Code', 'Code', 'projects', ['  D:/x  ']).projectPath).toBe('D:/x')
  })
})

describe('buildCreateAgentBody projectPaths (WP-AGENT-CREATE-UPGRADE, 用户 10-16)', () => {
  it('sends the full list for a multi-folder agent, primary first', () => {
    const body = buildCreateAgentBody('Code', 'Code', 'projects', ['D:/one', '  ', 'D:/two', 'D:/one'])

    expect(body.projectPaths).toEqual(['D:/one', 'D:/two'])
    expect(body.projectPath).toBe('D:/one')
  })

  it('keeps the old single-folder shape (no projectPaths key) for one folder', () => {
    const body = buildCreateAgentBody('Code', 'Code', 'projects', ['D:/only'])

    expect('projectPaths' in body).toBe(false)
    expect(body.projectPath).toBe('D:/only')
  })

  it('forwards icon and color when picked, drops them when blank', () => {
    const styled = buildCreateAgentBody('Code', 'Code', 'projects', ['D:/x'], {
      color: '#3b82f6',
      icon: 'tabler:robot'
    })

    expect(styled.icon).toBe('tabler:robot')
    expect(styled.color).toBe('#3b82f6')
    expect('icon' in buildCreateAgentBody('Code', 'Code', 'projects', ['D:/x'], { icon: '  ' })).toBe(false)
    expect('icon' in buildCreateAgentBody('Code', 'Code', 'projects', ['D:/x'])).toBe(false)
  })

  it('lets a courses agent bind its course folder', () => {
    const body = buildCreateAgentBody('大学物理实验', '', 'courses', [
      'D:/Cloud/Courses/2026-2027秋冬-大学物理实验'
    ])

    expect(body.category).toBe('courses')
    expect(body.projectPath).toBe('D:/Cloud/Courses/2026-2027秋冬-大学物理实验')
  })
})

describe('isCreateAgentSubmitDisabled', () => {
  it('keeps submit disabled until a workspace agent has a folder', () => {
    expect(isCreateAgentSubmitDisabled('Code', 'Code', 'projects', [])).toBe(true)
    expect(isCreateAgentSubmitDisabled('Code', 'Code', 'projects', ['D:/x'])).toBe(false)
    expect(isCreateAgentSubmitDisabled('Study', 'Study', 'research', [])).toBe(true)
    expect(isCreateAgentSubmitDisabled('Study', 'Study', 'research', ['D:/y'])).toBe(false)
  })

  it('does not require a folder or English name for butler', () => {
    expect(isCreateAgentSubmitDisabled('管家', '', 'butler')).toBe(false)
  })

  it('keeps submit disabled when customId is invalid', () => {
    expect(isCreateAgentSubmitDisabled('管家', '', 'butler', [], 'Bad_ID!')).toBe(true)
    expect(isCreateAgentSubmitDisabled('管家', '', 'butler', [], 'valid-id')).toBe(false)
  })

  it('keeps submit disabled for an empty name', () => {
    expect(isCreateAgentSubmitDisabled('Whatever', '', 'events', ['D:/x'])).toBe(false)
    expect(isCreateAgentSubmitDisabled('   ', '', 'butler')).toBe(true)
  })
})

describe('createAgentErrorMessage', () => {
  const refusal = '「nymo」和已有的「Nymo」只差大小写——要么直接用「Nymo」那条'

  it('unwraps the envelope the desktop main bridge prefixes with the status code', () => {
    const raw = `409: ${JSON.stringify({ error: refusal, ok: false })}`

    expect(createAgentErrorMessage(new Error(raw))).toBe(refusal)
  })

  it('keeps the sentence when the bridge already unwrapped it', () => {
    expect(createAgentErrorMessage(new Error(refusal))).toBe(refusal)
  })

  it('leaves a non-JSON message alone instead of inventing one', () => {
    expect(createAgentErrorMessage('backend offline')).toBe('backend offline')
  })

  it('never returns an empty string — empty means the dialog shows nothing', () => {
    expect(createAgentErrorMessage(new Error('   '))).not.toBe('')
    expect(createAgentErrorMessage(null)).not.toBe('')
  })
})
