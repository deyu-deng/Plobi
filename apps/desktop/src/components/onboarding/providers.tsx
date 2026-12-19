import { ConnectionControl } from '@/app/settings/connection-control'
import { localizedLabel } from '@/app/settings/plugins-list-model'
import { ListRow, ProviderStatusBadge } from '@/app/settings/primitives'
import { ProviderBrand } from '@/app/settings/provider-brand'
import { useI18n } from '@/i18n'
import { ChevronRight, Terminal } from '@/lib/icons'
import type { OAuthProvider } from '@/types/plobi'

const assetPath = (path: string) => `${import.meta.env.BASE_URL}${path.replace(/^\/+/, '')}`

type PluginNames = Parameters<typeof localizedLabel>[1]

/**
 * Titles and ordering both come from the provider plugins themselves: the backend hands
 * rows over already sorted by plugin collection order, and each row's `name` is the
 * manifest `display_name` (an i18n key such as `pluginNames.model-providers-nous`).
 * No hand-maintained provider table lives in the UI any more.
 */
export const providerTitle = (p: OAuthProvider, names?: PluginNames) =>
  localizedLabel(p.name, names, p.id)

export const sortProviders = (providers: OAuthProvider[]) => [...providers]

export function FeaturedProviderRow({
  onSelect,
  provider
}: {
  onSelect: (provider: OAuthProvider) => void
  provider: OAuthProvider
}) {
  const { t } = useI18n()
  const loggedIn = provider.status?.logged_in

  return (
    <button
      className="group relative flex w-full items-center justify-between gap-4 rounded-lg bg-primary/[0.06] px-3 py-2.5 text-left transition-colors hover:bg-primary/10"
      onClick={() => onSelect(provider)}
      type="button"
    >
      <span aria-hidden className="arc-border arc-reverse arc-nous" />
      <div className="min-w-0">
        <div className="flex items-center gap-2">
          <img alt="" className="size-5 shrink-0 rounded" src={assetPath('apple-touch-icon.png')} />
          <span className="text-[length:var(--conversation-text-font-size)] font-semibold">
            {providerTitle(provider, t.pluginNames)}
          </span>
          {loggedIn ? (
            <ConnectedTag />
          ) : (
            <span className="inline-flex items-center gap-1.5 bg-primary px-2 py-0.5 text-[0.64rem] font-semibold uppercase tracking-[0.16em] text-primary-foreground">
              <span aria-hidden="true" className="dither inline-block size-2 shrink-0" />
              {t.onboarding.recommended}
            </span>
          )}
        </div>
        <p className="mt-1 text-xs leading-5 text-muted-foreground">{t.onboarding.featuredPitch}</p>
      </div>
      <ChevronRight className="size-4 shrink-0 text-primary transition group-hover:translate-x-0.5" />
    </button>
  )
}

function ConnectedTag() {
  const { t } = useI18n()

  return <ProviderStatusBadge state="ok">{t.onboarding.connected}</ProviderStatusBadge>
}

export function KeyProviderRow({ onClick }: { onClick: () => void }) {
  const { t } = useI18n()

  return (
    <ListRow
      action={<ChevronRight className="size-4 shrink-0 text-muted-foreground" />}
      description={t.onboarding.openRouterPitch}
      onActivate={onClick}
      title="OpenRouter"
    />
  )
}

export function ProviderRow({
  onSelect,
  provider
}: {
  onSelect: (provider: OAuthProvider) => void
  provider: OAuthProvider
}) {
  const { t } = useI18n()
  const loggedIn = provider.status?.logged_in
  const Trail = provider.flow === 'external' ? Terminal : ChevronRight

  return (
    <ListRow
      action={(
        <ConnectionControl
          configureLabel={t.settings.providers.subscriptions.configure}
          configureTestId={`provider-configure-${provider.id}`}
          mode="configure"
          onConfigure={() => onSelect(provider)}
          toggleLabel={t.settings.providers.subscriptions.configure}
        />
      )}
      description={t.onboarding.flowSubtitles[provider.flow]}
      // The first cell is the provider's own mark (user 2026-11-08「图标记得找啊」):
      // same table the Settings tabs use, so a provider looks identical in both places.
      icon={<ProviderBrand name={providerTitle(provider, t.pluginNames)} slug={provider.id} />}
      onActivate={() => onSelect(provider)}
      title={(
        <span className="flex items-center gap-2">
          {loggedIn ? <ConnectedTag /> : null}
          {providerTitle(provider, t.pluginNames)}
        </span>
      )}
    />
  )
}
