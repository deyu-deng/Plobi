import { useEffect, useState } from 'react'

import { Button } from '@/components/ui/button'
import { OptionRow } from '@/components/ui/option-row'
import type { DesktopUninstallMode, DesktopUninstallSummary } from '@/global'
import { type Translations, useI18n } from '@/i18n'
import { AlertTriangle, Loader2, Trash2 } from '@/lib/icons'

import { SectionHeading, SettingsGroup } from './primitives'

interface ModeOption {
  mode: DesktopUninstallMode
  /** The choice itself — what the button says. */
  title: string
  /** One line under it: what goes away and what stays. */
  description: string
  /** Shown in the confirm step so people know exactly what disappears. */
  consequence: string
  /** True when the option removes the Python agent (hidden if no agent). */
  needsAgent: boolean
}

/**
 * The three uninstall choices. The copy lives in the i18n catalog, so the table
 * is built from it per render — the strings always match the active language.
 */
function options(u: Translations['settings']['uninstall']): ModeOption[] {
  return [
    {
      mode: 'gui',
      title: u.guiTitle,
      description: u.guiDescription,
      consequence: u.guiConsequence,
      needsAgent: false
    },
    {
      mode: 'lite',
      title: u.liteTitle,
      description: u.liteDescription,
      consequence: u.liteConsequence,
      needsAgent: true
    },
    {
      mode: 'full',
      title: u.fullTitle,
      description: u.fullDescription,
      consequence: u.fullConsequence,
      // full removes the agent (and user data), so it's an agent-removing option:
      // hide it on a lite client with no local agent, same as lite. A lite client
      // connecting to a remote backend has no local agent OR local user data the
      // GUI installed, so gui-only is the correct (and only) option there.
      needsAgent: true
    }
  ]
}

export function UninstallSection() {
  const { t } = useI18n()
  const u = t.settings.uninstall
  const [summary, setSummary] = useState<DesktopUninstallSummary | null>(null)
  const [loading, setLoading] = useState(true)
  const [pending, setPending] = useState<DesktopUninstallMode | null>(null)
  const [running, setRunning] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let alive = true
    const bridge = window.plobiDesktop?.uninstall

    if (!bridge) {
      setLoading(false)

      return
    }

    void bridge
      .summary()
      .then(result => {
        if (alive) {
          setSummary(result)
        }
      })
      .catch(() => {
        // Non-fatal — we degrade to offering the GUI-only option.
      })
      .finally(() => {
        if (alive) {
          setLoading(false)
        }
      })

    return () => {
      alive = false
    }
  }, [])

  const bridge = window.plobiDesktop?.uninstall

  if (!bridge) {
    return null
  }

  // Gate the agent-removing options on whether an agent is actually present.
  // A future lite client that ships without the bundled agent shows GUI-only.
  const agentInstalled = summary?.agent_installed ?? false
  const OPTIONS = options(u)
  const visibleOptions = OPTIONS.filter(opt => agentInstalled || !opt.needsAgent)

  const handleConfirm = async () => {
    if (!pending) {
      return
    }

    setRunning(true)
    setError(null)

    try {
      const result = await bridge.run(pending)

      if (!result.ok) {
        setError(result.message || result.error || u.startFailed)
        setRunning(false)
        setPending(null)
      }
      // On success the app quits shortly; keep the spinner up until it does.
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
      setRunning(false)
      setPending(null)
    }
  }

  const pendingOption = OPTIONS.find(opt => opt.mode === pending) ?? null

  return (
    <div className="mt-8">
      <SectionHeading icon={AlertTriangle} title={u.dangerZone} />

      <SettingsGroup tone="danger">
        <div className="py-3">
          {loading ? (
            <div className="flex items-center gap-2 py-2 text-sm text-muted-foreground">
              <Loader2 className="size-3.5 animate-spin" />
              {u.checking}
            </div>
          ) : pendingOption ? (
            <div>
              <p className="text-sm font-medium text-destructive">{u.confirmTitle}</p>
              <p className="mt-1 text-xs text-muted-foreground">{u.confirmBody(pendingOption.consequence)}</p>
              {summary?.running_app_path && (
                <p className="mt-1 font-mono text-[0.68rem] text-muted-foreground/60">
                  {u.appPath(summary.running_app_path)}
                </p>
              )}
              {error && <p className="mt-2 text-xs text-destructive">{error}</p>}
              <div className="mt-3 flex flex-wrap items-center gap-3">
                <Button disabled={running} onClick={() => void handleConfirm()} size="sm" variant="destructive">
                  {running && <Loader2 className="size-3 animate-spin" />}
                  {running ? u.uninstalling : u.yesUninstall}
                </Button>
                <Button disabled={running} onClick={() => setPending(null)} size="sm" variant="text">
                  {u.cancel}
                </Button>
              </div>
            </div>
          ) : (
            <div className="flex flex-col gap-2">
              <p className="text-sm font-medium">{u.sectionTitle}</p>
              <p className="text-xs text-muted-foreground">{u.sectionHint}</p>
              <div className="mt-1 flex flex-col gap-2">
                {visibleOptions.map(opt => (
                  <OptionRow
                    key={opt.mode}
                    onClick={() => {
                      setError(null)
                      setPending(opt.mode)
                    }}
                    tone="danger"
                  >
                    <Trash2 className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
                    <span className="min-w-0">
                      <span className="block text-sm font-medium text-foreground">{opt.title}</span>
                      <span className="mt-0.5 block text-xs text-muted-foreground">{opt.description}</span>
                    </span>
                  </OptionRow>
                ))}
              </div>
            </div>
          )}
        </div>
      </SettingsGroup>
    </div>
  )
}
