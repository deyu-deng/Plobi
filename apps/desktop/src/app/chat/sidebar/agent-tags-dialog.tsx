import { useStore } from '@nanostores/react'
import { useState } from 'react'

import type { Agent } from '@/app/console/types'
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
import { $agentTags, $allAgentTags, addAgentTag, removeAgentTag } from '@/store/agent-groups-store'

const SUGGESTED_TAGS = ['学习', '开发', '研究', '写作', '生活', '设计', '自动化']

export function AgentTagsDialog({
  agent,
  onOpenChange,
  open
}: {
  agent: Agent
  onOpenChange: (open: boolean) => void
  open: boolean
}) {
  const tagMap = useStore($agentTags)
  const knownTags = useStore($allAgentTags)
  const [draft, setDraft] = useState('')

  const currentTags = tagMap[agent.id] ?? []
  const currentSet = new Set(currentTags.map(tag => tag.toLowerCase()))

  const suggestions = [...new Set([...knownTags, ...SUGGESTED_TAGS])].filter(
    tag => !currentSet.has(tag.toLowerCase())
  )

  const submitTag = () => {
    const clean = draft.trim()

    if (!clean) {
      return
    }

    addAgentTag(agent.id, clean)
    setDraft('')
  }

  return (
    <Dialog onOpenChange={onOpenChange} open={open}>
      <DialogContent className="max-w-sm">
        <DialogHeader>
          <DialogTitle>编辑标签 · {agent.name || agent.id}</DialogTitle>
          <DialogDescription>
            标签可多选、不互斥。例如一个持续开发的课题可同时打上「学习」和「开发」。
          </DialogDescription>
        </DialogHeader>

        <div className="flex flex-col gap-3">
          <div className="flex items-center gap-2">
            <Input
              onChange={event => setDraft(event.target.value)}
              onKeyDown={event => {
                if (event.key === 'Enter') {
                  event.preventDefault()
                  submitTag()
                }
              }}
              placeholder="输入新标签后回车"
              value={draft}
            />
            <Button disabled={!draft.trim()} onClick={submitTag} size="sm" type="button">
              添加
            </Button>
          </div>

          <div className="flex min-h-8 flex-wrap gap-1.5">
            {currentTags.length === 0 ? (
              <span className="text-xs text-(--ui-text-tertiary)">还没有标签</span>
            ) : (
              currentTags.map(tag => (
                <span
                  className="inline-flex items-center gap-1 rounded-full bg-(--ui-bg-secondary) px-2.5 py-0.5 text-xs text-foreground"
                  key={tag}
                >
                  #{tag}
                  <button
                    aria-label={`移除 ${tag}`}
                    className="grid size-3.5 place-items-center rounded-full text-(--ui-text-tertiary) hover:text-foreground"
                    onClick={() => removeAgentTag(agent.id, tag)}
                    type="button"
                  >
                    <Codicon name="close" size="0.625rem" />
                  </button>
                </span>
              ))
            )}
          </div>

          {suggestions.length > 0 ? (
            <div className="flex flex-col gap-1.5">
              <span className="text-[0.6875rem] text-(--ui-text-tertiary)">点击快速添加</span>
              <div className="flex flex-wrap gap-1">
                {suggestions.map(tag => (
                  <button
                    className="rounded-full border border-(--ui-stroke-tertiary) px-2 py-0.5 text-[0.6875rem] text-(--ui-text-secondary) hover:bg-(--ui-control-hover-background) hover:text-foreground"
                    key={tag}
                    onClick={() => addAgentTag(agent.id, tag)}
                    type="button"
                  >
                    + {tag}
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
