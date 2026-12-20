import { useStore } from '@nanostores/react'
import { useState } from 'react'

import { Button } from '@/components/ui/button'
import { Codicon } from '@/components/ui/codicon'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { cn } from '@/lib/utils'
import {
  $customAgentGroups,
  addCustomAgentGroup,
  CUSTOM_GROUP_ICON_OPTIONS,
  type CustomAgentGroup,
  moveCustomAgentGroup,
  PRESET_GROUP_SUGGESTIONS,
  removeCustomAgentGroup,
  updateCustomAgentGroup
} from '@/store/agent-groups-store'

export function GroupManagerDialog({
  onOpenChange,
  open
}: {
  onOpenChange: (open: boolean) => void
  open: boolean
}) {
  const groups = useStore($customAgentGroups)
  const [name, setName] = useState('')
  const [icon, setIcon] = useState<string>('folder')
  const [editingId, setEditingId] = useState<null | string>(null)

  const resetDraft = () => {
    setName('')
    setIcon('folder')
    setEditingId(null)
  }

  const handleSave = () => {
    const clean = name.trim()

    if (!clean) {
      return
    }

    if (editingId) {
      updateCustomAgentGroup(editingId, { icon, name: clean })
    } else {
      addCustomAgentGroup(clean, icon)
    }

    resetDraft()
  }

  const startEdit = (group: CustomAgentGroup) => {
    setEditingId(group.id)
    setName(group.name)
    setIcon(group.icon)
  }

  const existingIds = new Set(groups.map(group => group.id))
  const availablePresets = PRESET_GROUP_SUGGESTIONS.filter(preset => !existingIds.has(preset.id))

  return (
    <Dialog onOpenChange={next => {
      if (!next) {
        resetDraft()
      }

      onOpenChange(next)
    }} open={open}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>管理分组</DialogTitle>
          <DialogDescription>
            没有分组时侧栏保持扁平列表，置顶的首席排在最前；创建分组后可在折叠态显示对应图标。
          </DialogDescription>
        </DialogHeader>

        <div className="flex flex-col gap-3">
          {/* 当前已有分组 */}
          <div className="flex flex-col gap-1">
            {groups.length === 0 ? (
              <p className="rounded-md border border-dashed border-(--ui-stroke-tertiary) px-3 py-2 text-xs text-(--ui-text-tertiary)">
                当前为扁平列表模式。你可以新建分组，或直接点下面快速添加预设。
              </p>
            ) : (
              groups.map((group, index) => (
                <div
                  className={cn(
                    'flex items-center gap-2 rounded-md border border-(--ui-stroke-tertiary) px-2 py-1.5',
                    editingId === group.id && 'bg-(--ui-bg-secondary)'
                  )}
                  key={group.id}
                >
                  <span className="grid size-5 shrink-0 place-items-center text-(--ui-text-secondary)">
                    <Codicon name={group.icon} size="0.875rem" />
                  </span>
                  <span className="min-w-0 flex-1 truncate text-xs font-medium">{group.name}</span>
                  <button
                    aria-label="上移"
                    className="grid size-6 place-items-center rounded text-(--ui-text-tertiary) hover:bg-(--ui-control-hover-background) hover:text-foreground disabled:opacity-30"
                    disabled={index === 0}
                    onClick={() => moveCustomAgentGroup(group.id, -1)}
                    type="button"
                  >
                    <Codicon name="arrow-up" size="0.75rem" />
                  </button>
                  <button
                    aria-label="下移"
                    className="grid size-6 place-items-center rounded text-(--ui-text-tertiary) hover:bg-(--ui-control-hover-background) hover:text-foreground disabled:opacity-30"
                    disabled={index === groups.length - 1}
                    onClick={() => moveCustomAgentGroup(group.id, 1)}
                    type="button"
                  >
                    <Codicon name="arrow-down" size="0.75rem" />
                  </button>
                  <button
                    aria-label="编辑"
                    className="grid size-6 place-items-center rounded text-(--ui-text-tertiary) hover:bg-(--ui-control-hover-background) hover:text-foreground"
                    onClick={() => startEdit(group)}
                    type="button"
                  >
                    <Codicon name="edit" size="0.75rem" />
                  </button>
                  <button
                    aria-label="删除"
                    className="grid size-6 place-items-center rounded text-(--ui-text-tertiary) hover:bg-(--ui-control-hover-background) hover:text-destructive"
                    onClick={() => {
                      if (editingId === group.id) {
                        resetDraft()
                      }

                      removeCustomAgentGroup(group.id)
                    }}
                    type="button"
                  >
                    <Codicon name="trash" size="0.75rem" />
                  </button>
                </div>
              ))
            )}
          </div>

          {/* 新建 / 编辑分组 */}
          <div className="flex flex-col gap-2 rounded-md bg-(--ui-bg-secondary) p-2.5">
            <div className="flex items-center gap-2">
              <span className="grid size-7 shrink-0 place-items-center rounded-md border border-(--ui-stroke-tertiary) bg-(--ui-bg-elevated)">
                <Codicon name={icon} size="0.875rem" />
              </span>
              <Input
                onChange={event => setName(event.target.value)}
                onKeyDown={event => {
                  if (event.key === 'Enter') {
                    event.preventDefault()
                    handleSave()
                  }
                }}
                placeholder="分组名称（如：项目、课程、常用）"
                value={name}
              />
              <Button disabled={!name.trim()} onClick={handleSave} size="sm" type="button">
                {editingId ? '保存' : '添加'}
              </Button>
              {editingId ? (
                <Button onClick={resetDraft} size="sm" type="button" variant="ghost">
                  取消
                </Button>
              ) : null}
            </div>

            <div className="flex flex-wrap gap-1">
              {CUSTOM_GROUP_ICON_OPTIONS.map(option => (
                <button
                  aria-label={option}
                  aria-pressed={icon === option}
                  className={cn(
                    'grid size-7 place-items-center rounded-md border transition-colors',
                    icon === option
                      ? 'border-(--ui-accent) bg-(--ui-bg-elevated) text-foreground'
                      : 'border-transparent text-(--ui-text-tertiary) hover:bg-(--ui-control-hover-background) hover:text-foreground'
                  )}
                  key={option}
                  onClick={() => setIcon(option)}
                  title={option}
                  type="button"
                >
                  <Codicon name={option} size="0.875rem" />
                </button>
              ))}
            </div>
          </div>

          {/* 快速添加预设 */}
          {availablePresets.length > 0 ? (
            <div className="flex flex-col gap-1.5">
              <span className="text-[0.6875rem] text-(--ui-text-tertiary)">快速添加常用预设</span>
              <div className="flex flex-wrap gap-1.5">
                {availablePresets.map(preset => (
                  <button
                    className="flex items-center gap-1 rounded-full border border-(--ui-stroke-tertiary) px-2.5 py-1 text-xs text-(--ui-text-secondary) transition-colors hover:bg-(--ui-control-hover-background) hover:text-foreground"
                    key={preset.id}
                    onClick={() => addCustomAgentGroup(preset.name, preset.icon, preset.id)}
                    type="button"
                  >
                    <Codicon name={preset.icon} size="0.75rem" />
                    <span>{preset.name}</span>
                  </button>
                ))}
              </div>
            </div>
          ) : null}
        </div>

        <DialogFooter>
          <Button onClick={() => onOpenChange(false)} size="sm" type="button" variant="outline">
            完成
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
