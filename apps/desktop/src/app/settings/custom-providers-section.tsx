import { useEffect, useState } from 'react'

import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Switch } from '@/components/ui/switch'
import { useI18n } from '@/i18n'
import { Plus, RefreshCw, Trash2 } from '@/lib/icons'
import {
  type CustomProviderEndpoint,
  getCustomProviders,
  probeEnvVar,
  saveCustomProviders
} from '@/plobi'
import { notify, notifyError } from '@/store/notifications'

import { ListRow, SettingsGroup } from './primitives'

interface CustomProvidersSectionProps {
  query: string
}

interface DraftEndpoint {
  name: string
  base_url: string
  api_key: string
  protocol: 'openai' | 'anthropic'
}

const EMPTY_DRAFT: DraftEndpoint = {
  name: '',
  base_url: '',
  api_key: '',
  protocol: 'openai'
}

function makeSlug(name: string, index: number): string {
  const cleaned = name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')

  return cleaned || `custom-${index + 1}`
}

export function CustomProvidersSection({ query }: CustomProvidersSectionProps) {
  const { t } = useI18n()
  const copy = t.settings.providers
  const [items, setItems] = useState<CustomProviderEndpoint[]>([])
  const [loaded, setLoaded] = useState(false)
  const [saving, setSaving] = useState(false)
  const [probingId, setProbingId] = useState<null | string>(null)
  const [adding, setAdding] = useState(false)
  const [editingId, setEditingId] = useState<null | string>(null)
  const [draft, setDraft] = useState<DraftEndpoint>(EMPTY_DRAFT)

  useEffect(() => {
    let cancelled = false

    void getCustomProviders()
      .then(res => {
        if (!cancelled) {
          setItems(res.providers ?? [])
          setLoaded(true)
        }
      })
      .catch(() => {
        if (!cancelled) {
          setItems([])
          setLoaded(true)
        }
      })

    return () => {
      cancelled = true
    }
  }, [])

  const q = query.trim().toLowerCase()

  const visible = q
    ? items.filter(
        item =>
          item.name.toLowerCase().includes(q) ||
          item.base_url.toLowerCase().includes(q) ||
          item.protocol.toLowerCase().includes(q)
      )
    : items

  if (q && visible.length === 0) {
    return null
  }

  async function persist(next: CustomProviderEndpoint[]) {
    setSaving(true)

    try {
      const res = await saveCustomProviders(next)

      setItems(res.providers ?? next)
      setAdding(false)
      setEditingId(null)
      setDraft(EMPTY_DRAFT)
    } catch (err) {
      notifyError(err, copy.customTitle)
    } finally {
      setSaving(false)
    }
  }

  async function probeEndpoint(item: CustomProviderEndpoint) {
    setProbingId(item.id)

    try {
      const res = await probeEnvVar(`custom:${item.id}`, item.base_url, item.api_key || undefined)

      if (!res.ok) {
        notifyError(new Error(res.message || 'Probe failed'), item.name)

        return
      }

      const models = Array.isArray(res.models) ? res.models : []
      const next = items.map(x => (x.id === item.id ? { ...x, models } : x))

      await persist(next)
      notify({ kind: 'success', title: item.name, message: res.message || `${models.length} models` })
    } catch (err) {
      notifyError(err, item.name)
    } finally {
      setProbingId(null)
    }
  }

  function startAdd() {
    setEditingId(null)
    setDraft(EMPTY_DRAFT)
    setAdding(true)
  }

  function startEdit(item: CustomProviderEndpoint) {
    setAdding(false)
    setEditingId(item.id)
    setDraft({
      name: item.name,
      base_url: item.base_url,
      api_key: item.api_key,
      protocol: item.protocol
    })
  }

  function cancelForm() {
    setAdding(false)
    setEditingId(null)
    setDraft(EMPTY_DRAFT)
  }

  async function submitForm(e: React.FormEvent) {
    e.preventDefault()

    const name = draft.name.trim()
    const base_url = draft.base_url.trim()

    if (!name || !/^https?:\/\//.test(base_url)) {
      notifyError(new Error('Base URL must start with http:// or https://'), copy.customTitle)

      return
    }

    if (editingId) {
      const next = items.map(item =>
        item.id === editingId
          ? { ...item, name, base_url, api_key: draft.api_key.trim(), protocol: draft.protocol }
          : item
      )

      await persist(next)

      return
    }

    const next: CustomProviderEndpoint[] = [
      ...items,
      {
        id: makeSlug(name, items.length),
        name,
        base_url,
        api_key: draft.api_key.trim(),
        protocol: draft.protocol,
        enabled: true,
        models: []
      }
    ]

    await persist(next)
  }

  const formOpen = adding || editingId !== null

  return (
    <SettingsGroup
      action={
        <Button onClick={startAdd} size="sm" type="button" variant="secondary">
          <Plus className="size-3.5" />
          {copy.customAdd}
        </Button>
      }
      description={copy.customNote}
      title={copy.customTitle}
    >
      {visible.map(item => {
        const modelCount = item.models?.length ?? 0
        const protoLabel = item.protocol === 'anthropic' ? 'Anthropic' : 'OpenAI'

        const desc =
          modelCount > 0 ? `${protoLabel} · ${item.base_url} · ${modelCount}` : `${protoLabel} · ${item.base_url}`

        return (
          <ListRow
            action={
              <div className="flex items-center gap-2">
                <Button
                  aria-label={`${item.name} models`}
                  disabled={saving || probingId === item.id}
                  onClick={() => void probeEndpoint(item)}
                  size="icon-sm"
                  type="button"
                  variant="ghost"
                >
                  <RefreshCw className={`size-3.5 ${probingId === item.id ? 'animate-spin' : ''}`} />
                </Button>
                <Button
                  aria-label={copy.customDelete}
                  disabled={saving}
                  onClick={() => void persist(items.filter(x => x.id !== item.id))}
                  size="icon-sm"
                  type="button"
                  variant="ghost"
                >
                  <Trash2 className="size-3.5" />
                </Button>
                <Switch
                  aria-label={item.name}
                  checked={item.enabled}
                  disabled={saving}
                  onCheckedChange={checked =>
                    void persist(items.map(x => (x.id === item.id ? { ...x, enabled: checked } : x)))
                  }
                />
              </div>
            }
            description={desc}
            key={item.id}
            onActivate={() => startEdit(item)}
            title={
              <span className="flex min-w-0 items-center gap-2">
                <span
                  className={`size-2 shrink-0 rounded-full ${item.enabled ? 'bg-primary' : 'bg-muted-foreground/30'}`}
                />
                <span className="truncate">{item.name}</span>
              </span>
            }
          />
        )
      })}

      {loaded && visible.length === 0 && !formOpen ? (
        <div className="px-4 py-3 text-[length:var(--conversation-caption-font-size)] text-muted-foreground">
          {copy.customEmpty}
        </div>
      ) : null}

      {formOpen ? (
        <form className="grid gap-3 px-4 py-3" onSubmit={e => void submitForm(e)}>
          <div className="grid gap-2 sm:grid-cols-2">
            <label className="grid gap-1 text-[length:var(--conversation-caption-font-size)]">
              <span className="text-muted-foreground">{copy.customName}</span>
              <Input
                onChange={e => setDraft(prev => ({ ...prev, name: e.target.value }))}
                placeholder={copy.customNamePlaceholder}
                required
                value={draft.name}
              />
            </label>
            <label className="grid gap-1 text-[length:var(--conversation-caption-font-size)]">
              <span className="text-muted-foreground">{copy.customProtocol}</span>
              <select
                className="h-9 rounded-md border border-input bg-transparent px-2.5 text-[length:var(--conversation-body-font-size)]"
                onChange={e =>
                  setDraft(prev => ({
                    ...prev,
                    protocol: e.target.value === 'anthropic' ? 'anthropic' : 'openai'
                  }))
                }
                value={draft.protocol}
              >
                <option value="openai">OpenAI</option>
                <option value="anthropic">Anthropic</option>
              </select>
            </label>
          </div>
          <label className="grid gap-1 text-[length:var(--conversation-caption-font-size)]">
            <span className="text-muted-foreground">{copy.customBaseUrl}</span>
            <Input
              onChange={e => setDraft(prev => ({ ...prev, base_url: e.target.value }))}
              placeholder="http://host:port/v1"
              required
              value={draft.base_url}
            />
          </label>
          <label className="grid gap-1 text-[length:var(--conversation-caption-font-size)]">
            <span className="text-muted-foreground">{copy.customApiKey}</span>
            <Input
              onChange={e => setDraft(prev => ({ ...prev, api_key: e.target.value }))}
              placeholder={copy.customApiKeyPlaceholder}
              type="password"
              value={draft.api_key}
            />
          </label>
          <div className="flex items-center justify-end gap-2">
            <Button disabled={saving} onClick={cancelForm} size="sm" type="button" variant="ghost">
              {t.common.cancel}
            </Button>
            <Button disabled={saving} size="sm" type="submit">
              {t.common.save}
            </Button>
          </div>
        </form>
      ) : null}
    </SettingsGroup>
  )
}
