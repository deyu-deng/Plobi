import { useState } from 'react'

import { Button } from '@/components/ui/button'
import { Codicon } from '@/components/ui/codicon'
import { Input } from '@/components/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { useI18n } from '@/i18n'
import { deviceFolderPath, deviceTargetLabel, remotePathUnder } from '@/lib/project-device-paths'
import { loadProjectMounts } from '@/store/projects'
import type { MountedDevice } from '@/types/plobi'

/**
 * 「从其他设备添加文件夹」——项目新建页与首席（Agent）新建/编辑页共用的一份控件。
 *
 * 用户 2026-11-28：「新建项目肯定也要开放呀。还有顺便允许 events，butler 等所有
 * 类型的首席都可以挂载文件夹。」挂载文件夹不是项目专有的福利，也不该要求用户手写
 * `win01://D:/Courses` 这种底层写法——所以这里一律给下拉：先选机器（本机由调用方
 * 自己那条「添加文件夹」负责），再填该机器上的目录，提交时由
 * `deviceFolderPath()` 编成 `<device>://<path>`。
 *
 * 设备清单是**懒加载**的：点开这一块才问网关（`projects.mounts`），没挂载任何设备
 * 时明确说一句「还没有挂载其他设备」，而不是弹错或给一个空下拉。
 */
export function DeviceFolderAdder({
  disabled,
  onAdd
}: {
  disabled?: boolean
  /** 拿到 `<device>://<path>` 与那台设备本身（调用方常要拿 label 做展示）。 */
  onAdd: (folderPath: string, device: MountedDevice) => void
}) {
  const { t } = useI18n()
  const p = t.sidebar.projects

  const [expanded, setExpanded] = useState(false)
  const [loading, setLoading] = useState(false)
  const [mounts, setMounts] = useState<MountedDevice[] | null>(null)
  const [deviceId, setDeviceId] = useState('')
  const [remotePath, setRemotePath] = useState('')

  const selected = mounts?.find(mount => mount.id === deviceId) ?? null

  const open = async () => {
    setExpanded(true)

    if (mounts || loading) {
      return
    }

    setLoading(true)

    try {
      const res = await loadProjectMounts()
      const list = res.mounts

      setMounts(list)

      // 只有一台机器时直接选中它：这一步能省掉整整一次点击。
      if (list.length === 1) {
        setDeviceId(list[0].id)
        setRemotePath(list[0].remote_root)
      }
    } finally {
      setLoading(false)
    }
  }

  const pick = (nextId: string) => {
    setDeviceId(nextId)

    const mount = mounts?.find(item => item.id === nextId)

    setRemotePath(mount?.remote_root ?? '')
  }

  const submit = () => {
    if (!selected) {
      return
    }

    const resolved = remotePathUnder(selected.remote_root, remotePath)

    if (!resolved) {
      return
    }

    onAdd(deviceFolderPath(selected.id, resolved), selected)
    setExpanded(false)
    setRemotePath(selected.remote_root)
  }

  if (!expanded) {
    return (
      <Button
        className="self-start"
        disabled={disabled}
        onClick={() => void open()}
        size="sm"
        type="button"
        variant="ghost"
      >
        <Codicon name="remote" size="0.75rem" />
        {p.addFromDevice}
      </Button>
    )
  }

  return (
    <div className="grid min-w-0 gap-1.5 rounded-md border border-(--ui-stroke-tertiary) p-2">
      <span className="text-[0.6875rem] font-medium text-(--ui-text-tertiary)">{p.locationLabel}</span>

      {loading ? (
        <span className="text-[0.75rem] text-(--ui-text-quaternary)">{p.loadingDevices}</span>
      ) : mounts && mounts.length === 0 ? (
        <span className="text-[0.75rem] text-(--ui-text-quaternary)">{p.noMountedDevices}</span>
      ) : (
        <>
          <Select onValueChange={pick} value={deviceId}>
            <SelectTrigger className="w-full" disabled={disabled}>
              <SelectValue placeholder={p.pickDevice} />
            </SelectTrigger>
            <SelectContent>
              {(mounts ?? []).map(mount => (
                <SelectItem key={mount.id} value={mount.id}>
                  {mount.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>

          {selected && (
            <>
              <Input
                disabled={disabled}
                onChange={event => setRemotePath(event.target.value)}
                onKeyDown={event => {
                  if (event.key === 'Enter') {
                    event.preventDefault()
                    submit()
                  }
                }}
                placeholder={selected.remote_root}
                value={remotePath}
              />
              <span className="text-[0.6875rem] text-(--ui-text-quaternary)">{p.devicePathHint}</span>
              <span
                className="break-all text-[0.6875rem] text-(--ui-text-quaternary)"
                title={deviceTargetLabel(selected)}
              >
                {deviceTargetLabel(selected)}
              </span>
            </>
          )}
        </>
      )}

      <div className="flex items-center gap-1">
        <Button disabled={disabled || !selected} onClick={submit} size="sm" type="button">
          <Codicon name="folder-opened" size="0.75rem" />
          {p.addFolder}
        </Button>
        <Button disabled={disabled} onClick={() => setExpanded(false)} size="sm" type="button" variant="ghost">
          {t.common.cancel}
        </Button>
      </div>
    </div>
  )
}
