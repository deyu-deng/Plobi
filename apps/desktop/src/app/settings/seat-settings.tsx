/**
 * 设置 → 协作 › 客席。
 *
 * **一屏一段**（用户 12-08：「名手和客席都放到协作下面的两个屏里面」「自动化是客席」；
 * 12-09 A 方案：委派底盘自己升成一屏「子代理」，不再寄在这里当第二段）。
 *
 * 这一屏只回答一件事：**谁能接活**——那几家外部软件一张卡（`OffloadSettings`）。
 * 「接过去的活怎么跑」（子智能体那 14 项参数）在隔壁「子代理」那一屏（`config:delegation`）。
 *
 * 借现成的整块：外壳与抬头由本屏给，`OffloadSettings` 走 `embedded`，一屏只有一个抬头。
 */

import { useI18n } from '@/i18n'

import { OffloadSettings } from './offload-settings'
import { SettingsContent, SettingsPageHeader } from './primitives'

export function SeatSettings() {
  const { t } = useI18n()

  return (
    <SettingsContent>
      <SettingsPageHeader description={t.settings.seat.note} title={t.settings.nav.guestSeat} />
      <OffloadSettings embedded />
    </SettingsContent>
  )
}
