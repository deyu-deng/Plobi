/**
 * 设置 → 协作 › 客席。
 *
 * **一屏两段**（用户 12-08：「名手和客席都放到协作下面的两个屏里面」「自动化是客席」）：
 * - 协作章只有两个屏——名手、客席，这一屏是客席；
 * - 客席屏里的事其实是同一件事的两头：**谁能接活**（派活：那几家外部软件一张卡）
 *   与**接过去的活怎么跑**（委派底盘：子智能体那 14 项参数）。原先后者单占一屏，
 *   是把「一屏信息多」错当成了「再拆一屏」——分段只在**一屏之内**用，屏才是导航单位。
 *
 * 两段都借现成的整块：派活借 `OffloadSettings`，委派底盘借通用配置渲染器
 * `ConfigSettings`，两边都走 `embedded`（壳与抬头由本屏给），所以一屏只有一个抬头。
 */

import { useMemo } from 'react'

import { useRouteEnumParam } from '@/app/hooks/use-route-enum-param'
import { SegmentedControl, type SegmentedControlOption } from '@/components/ui/segmented-control'
import { useI18n } from '@/i18n'

import { ConfigSettings } from './config-settings'
import { OffloadSettings } from './offload-settings'
import { SettingsContent, SettingsPageHeader } from './primitives'

/** 屏内分段：派活 / 委派底盘。写进地址栏（`?sview=`），刷新后还停在同一段。 */
const SEAT_PANES = ['dispatch', 'delegation'] as const
type SeatPane = (typeof SEAT_PANES)[number]

export function SeatSettings({
  activeGroup,
  importInputRef,
  onConfigSaved,
  onMainModelChanged
}: {
  activeGroup?: string
  importInputRef: React.RefObject<HTMLInputElement | null>
  onConfigSaved?: () => void
  onMainModelChanged?: (provider: string, model: string) => void
}) {
  const { t } = useI18n()
  const [pane, setPane] = useRouteEnumParam<SeatPane>('sview', SEAT_PANES, 'dispatch')

  const options = useMemo<SegmentedControlOption<SeatPane>[]>(
    () => [
      { id: 'dispatch', label: t.settings.seat.tabDispatch },
      { id: 'delegation', label: t.settings.seat.tabDelegation }
    ],
    [t]
  )

  return (
    <SettingsContent>
      <SettingsPageHeader
        action={<SegmentedControl onChange={setPane} options={options} value={pane} />}
        description={t.settings.seat.note}
        title={t.settings.nav.guestSeat}
      />
      {pane === 'dispatch' ? (
        <OffloadSettings embedded />
      ) : (
        <ConfigSettings
          activeGroup={activeGroup}
          activeSectionId="delegation"
          embedded
          importInputRef={importInputRef}
          onConfigSaved={onConfigSaved}
          onMainModelChanged={onMainModelChanged}
        />
      )}
    </SettingsContent>
  )
}
