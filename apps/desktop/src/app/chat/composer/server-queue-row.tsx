import { useStore } from '@nanostores/react'

import { StatusRow } from '@/components/chat/status-row'
import { StatusSection } from '@/components/chat/status-section'
import { Codicon } from '@/components/ui/codicon'
import { useI18n } from '@/i18n'

import { $promptQueues } from '@/store/prompt-queue'

interface ServerQueueRowProps {
  sessionId: null | string
}

/**
 * The base's waiting line, shown above the composer.
 *
 * A message queued *there* looks sent: the composer is empty and the bubble is
 * gone, yet nothing happens until the running turn ends. Without a counter the
 * user reads that silence as a dropped message and sends again — which is how a
 * queue quietly turns into duplicates.
 */
export function ServerQueueRow({ sessionId }: ServerQueueRowProps) {
  const queues = useStore($promptQueues)
  const { t } = useI18n()
  const queue = sessionId ? queues[sessionId] : undefined

  if (!queue || queue.depth <= 0) {
    return null
  }

  return (
    <StatusSection
      icon={<Codicon className="text-muted-foreground/70" name="cloud-upload" size="0.8rem" />}
      label={t.composer.queueServerLabel(queue.depth, queue.max)}
    >
      <StatusRow className="border border-transparent text-muted-foreground">{t.composer.queueServerDetail}</StatusRow>
    </StatusSection>
  )
}
