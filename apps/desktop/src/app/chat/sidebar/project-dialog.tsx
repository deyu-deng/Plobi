import { useStore } from '@nanostores/react'
import { useEffect, useRef, useState } from 'react'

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
import { GenerateButton } from '@/components/ui/generate-button'
import { Input } from '@/components/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Textarea } from '@/components/ui/textarea'
import { useI18n } from '@/i18n'
import { devicePathPart, deviceTargetLabel, LOCAL_DEVICE, remotePathUnder } from '@/lib/project-device-paths'
import { type ProjectIdeaTemplate, randomIdeaTemplates } from '@/lib/project-idea-templates'
import { cn } from '@/lib/utils'
import { notifyError } from '@/store/notifications'
import {
  $projectDialog,
  addProjectFolder,
  closeProjectDialog,
  createProject,
  generateProjectIdea,
  loadProjectMounts,
  pickProjectFolder,
  renameProject
} from '@/store/projects'
import type { MountedDevice } from '@/types/plobi'

import { DeviceFolderAdder } from './device-folder-adder'

// Single dialog mounted once in the sidebar; it renders create / rename /
// add-folder flows driven by the $projectDialog atom. Folders are chosen via
// the native directory picker (reused from the default-project-dir setting),
// or — when a device is mounted — from that device's filesystem over SSH.
export function ProjectDialog() {
  const { t } = useI18n()
  const p = t.sidebar.projects
  const state = useStore($projectDialog)
  const open = state !== null
  const mode = state?.mode ?? 'create'

  const [name, setName] = useState('')
  const [folders, setFolders] = useState<string[]>([])
  const [idea, setIdea] = useState('')
  const [templates, setTemplates] = useState<ProjectIdeaTemplate[]>([])
  const [generatingIdea, setGeneratingIdea] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  // "Other device" branch state: the devices the gateway has mounted, which one
  // is selected (LOCAL_DEVICE = this machine), and the directory under its root.
  const [mounts, setMounts] = useState<MountedDevice[]>([])
  // 新建流程里「这个文件夹在哪台机器上」：create 模式自己也要能挂远端目录，
  // 列表里就别甩 `win01://D:/Courses` 给人看，标出设备名。
  const [folderDevices, setFolderDevices] = useState<Record<string, string>>({})
  const [deviceId, setDeviceId] = useState<string>(LOCAL_DEVICE)
  const [devicePath, setDevicePath] = useState('')
  const nameRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    if (open) {
      setName(state?.name ?? '')
      setFolders([])
      setIdea('')
      setTemplates(randomIdeaTemplates())
      setGeneratingIdea(false)
      setSubmitting(false)
      setDeviceId(LOCAL_DEVICE)
      setDevicePath('')
      setFolderDevices({})

      if (mode !== 'add-folder') {
        window.setTimeout(() => nameRef.current?.select(), 0)
      }
    }
  }, [open, mode, state?.name])

  // Devices are only needed by the add-folder flow; ask the gateway once per
  // open so a device mounted mid-session shows up without a restart. An empty
  // list is a valid answer (nothing mounted, or an older gateway).
  useEffect(() => {
    if (!open || mode !== 'add-folder') {
      return
    }

    let live = true

    void loadProjectMounts().then(res => {
      if (live) {
        setMounts(res.mounts)
      }
    })

    return () => {
      live = false
    }
  }, [open, mode])

  const selectedMount = mounts.find(mount => mount.id === deviceId) ?? null
  const selectedMountId = selectedMount?.id ?? ''
  const selectedMountRoot = selectedMount?.remote_root ?? ''

  // Selecting a device seeds the path field with its mount root, so the common
  // case ("the whole folder I mounted") needs no typing at all.
  useEffect(() => {
    setDevicePath(selectedMountRoot)
  }, [selectedMountId, selectedMountRoot])

  const onOpenChange = (next: boolean) => {
    if (!next) {
      closeProjectDialog()
    }
  }

  // One submit beat for every flow: guard re-entry, run the write, close on
  // success, surface a toast on failure. Callers pass only the write.
  const runSubmit = async (write: () => Promise<unknown>) => {
    if (submitting) {
      return
    }

    setSubmitting(true)

    try {
      await write()
      closeProjectDialog()
    } catch (err) {
      notifyError(err, p.createFailed)
    } finally {
      setSubmitting(false)
    }
  }

  const pickFolder = async () => {
    try {
      const dir = await pickProjectFolder()

      if (!dir) {
        return
      }

      const projectId = state?.projectId

      if (mode === 'add-folder' && projectId) {
        await runSubmit(() => addProjectFolder(projectId, dir))

        return
      }

      setFolders(prev => (prev.includes(dir) ? prev : [...prev, dir]))
    } catch (err) {
      notifyError(err, p.createFailed)
    }
  }

  // 新建项目时也能挂远端目录：只记一个 `<device>://<path>` 进 folders 清单，
  // 与 add-folder 流程写进库里的形状完全一致（后端 projects.create 会校验设备）。
  const addCreatedFolderFromDevice = (folderPath: string, device: MountedDevice) => {
    setFolders(prev => (prev.includes(folderPath) ? prev : [...prev, folderPath]))
    setFolderDevices(prev => ({ ...prev, [folderPath]: device.label }))
  }

  // Add a folder that lives on another device. Nothing is copied: the backend
  // records `<device>://<path>` and every read/write goes over SSH in place, so
  // an unreachable device fails loudly instead of serving a stale local copy.
  const addFolderFromDevice = async () => {
    const projectId = state?.projectId

    if (!projectId || !selectedMount) {
      return
    }

    const remotePath = remotePathUnder(selectedMount.remote_root, devicePath)

    if (!remotePath) {
      return
    }

    await runSubmit(() => addProjectFolder(projectId, remotePath, { deviceId: selectedMount.id }))
  }

  const submit = async () => {
    const trimmed = name.trim()
    const projectId = state?.projectId

    if (mode === 'rename' && projectId) {
      if (trimmed) {
        await runSubmit(() => renameProject(projectId, trimmed))
      }

      return
    }

    // A project owns sessions by folder (cwd-prefix), so creation requires at
    // least one — a folder-less project couldn't hold a session anyway.
    if (mode === 'create' && trimmed && folders.length) {
      await runSubmit(() => createProject({ folders, idea: idea.trim() || undefined, name: trimmed, use: true }))
    }
  }

  const generateIdea = async () => {
    if (generatingIdea) {
      return
    }

    setGeneratingIdea(true)

    try {
      const text = await generateProjectIdea(name)

      if (text) {
        setIdea(text)
      }
    } finally {
      setGeneratingIdea(false)
    }
  }

  const title = mode === 'rename' ? p.renameTitle : mode === 'add-folder' ? p.addFolderTitle : p.createTitle

  return (
    <Dialog onOpenChange={onOpenChange} open={open}>
      <DialogContent className="max-w-xl" onInteractOutside={event => event.preventDefault()}>
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          {mode === 'create' && <DialogDescription>{p.createDesc}</DialogDescription>}
        </DialogHeader>

        {mode !== 'add-folder' && (
          <Input
            autoFocus
            disabled={submitting}
            onChange={event => setName(event.target.value)}
            onKeyDown={event => {
              if (event.key === 'Enter') {
                event.preventDefault()
                void submit()
              } else if (event.key === 'Escape') {
                onOpenChange(false)
              }
            }}
            placeholder={p.namePlaceholder}
            ref={nameRef}
            value={name}
          />
        )}

        {mode === 'create' && (
          <div className="flex flex-col gap-1.5">
            <span className="text-[0.6875rem] font-medium text-(--ui-text-tertiary)">{p.foldersLabel}</span>
            {folders.length === 0 ? (
              <span className="text-[0.75rem] text-(--ui-text-quaternary)">{p.noFolders}</span>
            ) : (
              <ul className="flex min-w-0 flex-col gap-1">
                {folders.map((folder, index) => (
                  <li
                    className={cn(
                      'flex min-w-0 items-center gap-2 rounded-md bg-(--ui-control-hover-background) px-2 py-1 text-[0.75rem]'
                    )}
                    key={folder}
                  >
                    <Codicon className="shrink-0 text-(--ui-text-tertiary)" name="folder" size="0.75rem" />
                    <span className="min-w-0 flex-1 break-all" title={folder}>
                      {folderDevices[folder] ? `${folderDevices[folder]} · ${devicePathPart(folder)}` : folder}
                    </span>
                    {index === 0 && (
                      <span className="shrink-0 text-[0.625rem] uppercase text-(--ui-text-quaternary)">
                        {p.primaryBadge}
                      </span>
                    )}
                    <Button
                      aria-label={p.removeFolder}
                      className="size-5 shrink-0 text-(--ui-text-quaternary) hover:text-foreground"
                      onClick={() => {
                        setFolders(prev => prev.filter(f => f !== folder))
                        setFolderDevices(prev => {
                          const next = { ...prev }
                          delete next[folder]

                          return next
                        })
                      }}
                      size="icon-xs"
                      type="button"
                      variant="ghost"
                    >
                      <Codicon name="close" size="0.75rem" />
                    </Button>
                  </li>
                ))}
              </ul>
            )}
            <div className="flex flex-wrap items-start gap-1">
              <Button
                className="self-start"
                disabled={submitting}
                onClick={() => void pickFolder()}
                size="sm"
                type="button"
                variant="ghost"
              >
                <Codicon name="add" size="0.75rem" />
                {p.addFolder}
              </Button>
              <DeviceFolderAdder disabled={submitting} onAdd={addCreatedFolderFromDevice} />
            </div>
          </div>
        )}

        {mode === 'create' && (
          <div className="flex flex-col gap-1.5">
            <span className="text-[0.6875rem] font-medium text-(--ui-text-tertiary)">{p.ideaLabel}</span>
            <div className="relative">
              <Textarea
                className="min-h-20 pr-8 text-[0.8125rem]"
                disabled={submitting}
                onChange={event => setIdea(event.target.value)}
                placeholder={p.ideaPlaceholder}
                value={idea}
              />
              <GenerateButton
                className="absolute top-1 right-1"
                disabled={submitting}
                generating={generatingIdea}
                generatingLabel={p.ideaGenerating}
                label={p.ideaGenerate}
                onGenerate={() => void generateIdea()}
              />
            </div>
            <div className="flex flex-wrap items-center gap-1">
              {templates.map(template => (
                <button
                  className="flex items-center gap-1 rounded-full border border-(--ui-stroke-tertiary) px-2 py-0.5 text-[0.6875rem] text-(--ui-text-secondary) transition-colors hover:border-(--ui-stroke-secondary) hover:bg-(--ui-control-hover-background) hover:text-foreground disabled:opacity-50"
                  disabled={submitting}
                  key={template.label}
                  onClick={() => setIdea(template.idea)}
                  type="button"
                >
                  <span aria-hidden>{template.emoji}</span>
                  {template.label}
                </button>
              ))}
              <Button
                aria-label={p.ideaShuffle}
                className="size-5 text-(--ui-text-quaternary) hover:text-foreground"
                disabled={submitting}
                onClick={() => setTemplates(randomIdeaTemplates())}
                size="icon-xs"
                type="button"
                variant="ghost"
              >
                <Codicon name="refresh" size="0.75rem" />
              </Button>
            </div>
          </div>
        )}

        {mode === 'add-folder' && (
          <div className="flex flex-col gap-2">
            <span className="text-[0.6875rem] font-medium text-(--ui-text-tertiary)">{p.locationLabel}</span>
            <Select onValueChange={setDeviceId} value={deviceId}>
              <SelectTrigger className="w-full" disabled={submitting}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={LOCAL_DEVICE}>{p.thisDevice}</SelectItem>
                {mounts.map(mount => (
                  <SelectItem key={mount.id} value={mount.id}>
                    {mount.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>

            {selectedMount ? (
              <div className="flex flex-col gap-1.5">
                <span className="text-[0.6875rem] font-medium text-(--ui-text-tertiary)">{p.devicePathLabel}</span>
                <Input
                  disabled={submitting}
                  onChange={event => setDevicePath(event.target.value)}
                  onKeyDown={event => {
                    if (event.key === 'Enter') {
                      event.preventDefault()
                      void addFolderFromDevice()
                    }
                  }}
                  placeholder={selectedMount.remote_root}
                  value={devicePath}
                />
                <span className="text-[0.6875rem] text-(--ui-text-quaternary)">{p.devicePathHint}</span>
                <span
                  className="break-all text-[0.6875rem] text-(--ui-text-quaternary)"
                  title={deviceTargetLabel(selectedMount)}
                >
                  {deviceTargetLabel(selectedMount)}
                </span>
              </div>
            ) : (
              mounts.length === 0 && (
                <span className="text-[0.75rem] text-(--ui-text-quaternary)">{p.noMountedDevices}</span>
              )
            )}

            <DialogFooter>
              <Button disabled={submitting} onClick={() => onOpenChange(false)} type="button" variant="ghost">
                {t.common.cancel}
              </Button>
              {selectedMount ? (
                <Button
                  disabled={submitting || !devicePath.trim()}
                  onClick={() => void addFolderFromDevice()}
                  type="button"
                >
                  <Codicon name="folder-opened" size="0.875rem" />
                  {p.addFolder}
                </Button>
              ) : (
                <Button disabled={submitting} onClick={() => void pickFolder()} type="button">
                  <Codicon name="folder-opened" size="0.875rem" />
                  {p.addFolder}
                </Button>
              )}
            </DialogFooter>
          </div>
        )}

        {mode !== 'add-folder' && (
          <DialogFooter>
            <Button disabled={submitting} onClick={() => onOpenChange(false)} type="button" variant="ghost">
              {t.common.cancel}
            </Button>
            <Button
              disabled={submitting || !name.trim() || (mode === 'create' && folders.length === 0)}
              onClick={() => void submit()}
              type="button"
            >
              {mode === 'rename' ? t.common.save : p.create}
            </Button>
          </DialogFooter>
        )}
      </DialogContent>
    </Dialog>
  )
}
