import { useEffect, useState } from 'react'

import { suggestAgentName, updateAgent } from '@/app/console/api'
import { refreshConsoleAgents } from '@/app/console/store/agents'
import type { Agent } from '@/app/console/types'
import { useI18n } from '@/i18n'
import { notify, notifyError } from '@/store/notifications'
import { pickProjectFolder } from '@/store/projects'

import { AgentFormDialog } from './agent-form'
import { DeviceFolderAdder } from './device-folder-adder'

/**
 * 「三个点 → 编辑这个 Agent」。
 *
 * 中英文名均作为 i18n 显示名与智能体 ID 完全解耦：修改中文名、英文名、图标、颜色
 * 或工作目录均直接走 `PATCH /api/agents/:id`，不会触发身份/目录重命名迁移。
 */
export function AgentEditDialog({
  agent,
  onOpenChange,
  open
}: {
  agent: Agent
  onOpenChange: (open: boolean) => void
  open: boolean
}) {
  const { t } = useI18n()
  const c = t.console
  const [displayName, setDisplayName] = useState(agent.name || agent.id)
  const [englishName, setEnglishName] = useState(agent.displayNameEn ?? '')
  const [icon, setIcon] = useState(agent.icon ?? '')
  const [color, setColor] = useState(agent.color ?? '')
  const [paths, setPaths] = useState<string[]>(agent.projectPaths ?? (agent.projectPath ? [agent.projectPath] : []))
  const [busy, setBusy] = useState(false)
  const [translating, setTranslating] = useState(false)

  async function retranslate() {
    const source = displayName.trim()

    if (!source || translating) {
      return
    }

    setTranslating(true)

    try {
      const result = await suggestAgentName(source, { refresh: true })

      if (result.englishName) {
        setEnglishName(result.englishName)
      }
    } catch {
      // 翻不出来就维持原样，让用户自己写。
    } finally {
      setTranslating(false)
    }
  }

  useEffect(() => {
    if (!open) {
      return
    }

    setDisplayName(agent.name || agent.id)
    setEnglishName(agent.displayNameEn ?? '')
    setIcon(agent.icon ?? '')
    setColor(agent.color ?? '')
    setPaths(agent.projectPaths ?? (agent.projectPath ? [agent.projectPath] : []))
  }, [agent.color, agent.displayNameEn, agent.icon, agent.id, agent.name, agent.projectPath, agent.projectPaths, open])

  const addFolder = async () => {
    const dir = await pickProjectFolder()

    if (dir && !paths.includes(dir)) {
      setPaths([...paths, dir])
    }
  }

  const save = async () => {
    const name = displayName.trim()

    if (!name) {
      return
    }

    setBusy(true)

    try {
      await updateAgent(agent.id, {
        color,
        displayName: name,
        displayNameEn: englishName.trim(),
        icon,
        ...(paths.length ? { projectPaths: paths } : {})
      })
      await refreshConsoleAgents()
      notify({ message: c.agentEditSaved })
      onOpenChange(false)
    } catch (cause) {
      notifyError(cause, c.agentEditFailed)
    } finally {
      setBusy(false)
    }
  }

  return (
    <AgentFormDialog
      appearanceLabels={{
        clear: c.agentEditAppearanceClear,
        customColor: c.newAgentCustomColorLabel,
        iconEmpty: c.newAgentIconEmpty,
        iconSearchPlaceholder: c.newAgentIconSearchPlaceholder,
        label: c.agentEditAppearanceLabel,
        moreIcons: c.newAgentMoreIconsLabel
      }}
      busy={busy}
      busyLabel={c.agentEditSaving}
      cancelLabel={c.agentEditCancel}
      canSubmit={Boolean(displayName.trim())}
      color={color}
      description={c.agentEditBody.replace('{name}', agent.id)}
      deviceAdder={
        <DeviceFolderAdder
          disabled={busy}
          onAdd={folderPath => setPaths(prev => (prev.includes(folderPath) ? prev : [...prev, folderPath]))}
        />
      }
      displayName={displayName}
      englishHelp={c.newAgentEnglishHelp}
      englishLabel={c.newAgentEnglishLabel}
      englishName={englishName}
      folderLabels={{
        add: c.agentEditPathAdd,
        empty: c.agentEditPathsEmpty,
        label: c.agentEditPathsLabel,
        primary: c.agentEditPathPrimary,
        remove: c.agentEditPathRemove
      }}
      i18nToggleLabel={c.newAgentI18nToggleLabel}
      icon={icon}
      idPrefix="edit-agent"
      nameLabel={c.agentEditNameLabel}
      onAddFolder={() => {
        void addFolder()
      }}
      onCancel={() => onOpenChange(false)}
      onChangeColor={setColor}
      onChangeIcon={setIcon}
      onClearAppearance={() => {
        setIcon('')
        setColor('')
      }}
      onDisplayNameChange={setDisplayName}
      onEnglishNameChange={setEnglishName}
      onOpenChange={onOpenChange}
      onRemoveFolder={path => setPaths(paths.filter(item => item !== path))}
      onRetranslate={() => {
        void retranslate()
      }}
      onSubmit={() => {
        void save()
      }}
      open={open}
      paths={paths}
      retranslateLabel={c.retranslateLabel}
      submitLabel={c.agentEditSave}
      title={c.agentEditTitle}
      translating={translating}
    />
  )
}
