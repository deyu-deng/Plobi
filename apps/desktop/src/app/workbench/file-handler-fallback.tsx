import { useNavigate } from 'react-router-dom'

import { SETTINGS_ROUTE } from '@/app/routes'
import { Button } from '@/components/ui/button'
import { Codicon } from '@/components/ui/codicon'
import { useI18n } from '@/i18n'
import { openExternalLink } from '@/lib/external-link'
import { mediaExternalUrl, mediaName } from '@/lib/media'

import type { ResolvedFileHandler } from './file-handler-registry'

export function FileHandlerFallback({
  path,
  resolved
}: {
  path: string
  resolved: ResolvedFileHandler
}) {
  const navigate = useNavigate()
  const { t } = useI18n()
  const name = mediaName(path) || path
  const ext = resolved.extension.toUpperCase()
  const pluginLabel = t.pluginNames[resolved.handler.pluginNameKey] ?? resolved.handler.pluginKey
  const isDisabled = !resolved.enabled

  const openInSystemApp = () => {
    void openExternalLink(mediaExternalUrl(path))
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col bg-(--ui-bg-primary)">
      <div className="flex h-8 shrink-0 items-center gap-2 border-b border-(--ui-stroke-tertiary) px-2">
        <Codicon name={resolved.handler.icon} size="0.82rem" />
        <span className="min-w-0 flex-1 truncate text-[0.68rem] text-(--ui-text-secondary)">{name}</span>
        <span className="shrink-0 rounded bg-muted px-1.5 py-0.5 font-mono text-[0.6rem] text-muted-foreground">
          .{ext}
        </span>
      </div>

      <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 px-6 text-center">
        <div className="flex size-12 items-center justify-center rounded-2xl bg-muted/60 text-muted-foreground">
          <Codicon name={resolved.handler.icon} size="1.5rem" />
        </div>
        <div className="max-w-xs space-y-1">
          <p className="truncate text-sm font-medium text-foreground">{name}</p>
          <p className="text-xs leading-relaxed text-muted-foreground">
            {isDisabled
              ? `${pluginLabel} · ${t.settings.plugins.disabled}`
              : `${pluginLabel} · .${ext}`}
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Button
            onClick={openInSystemApp}
            size="sm"
            title={t.workbench.office.openExternal}
            type="button"
            variant="outline"
          >
            <Codicon name="link-external" size="0.8rem" />
            <span>{t.workbench.office.openExternal}</span>
          </Button>
          {isDisabled ? (
            <Button
              onClick={() => navigate(`${SETTINGS_ROUTE}?section=plugins`)}
              size="sm"
              title={t.settings.sections.plugins}
              type="button"
              variant="ghost"
            >
              <Codicon name="extensions" size="0.8rem" />
              <span>{t.settings.sections.plugins}</span>
            </Button>
          ) : null}
        </div>
      </div>
    </div>
  )
}
