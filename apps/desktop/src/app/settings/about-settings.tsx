import { useStore } from '@nanostores/react'
import { useEffect, useState } from 'react'

import { BrandMark } from '@/components/brand-mark'
import { Button } from '@/components/ui/button'
import { Codicon } from '@/components/ui/codicon'
import { type Translations, useI18n } from '@/i18n'
import { CheckCircle2, ExternalLink, Loader2, RefreshCw } from '@/lib/icons'
import { cn } from '@/lib/utils'
import {
  $desktopRelease,
  $desktopVersion,
  $releaseInstalling,
  $updateApply,
  $updateChecking,
  $updateStatus,
  checkDesktopRelease,
  checkUpdates,
  installDesktopRelease,
  openUpdatesWindow,
  refreshDesktopVersion,
  startActiveUpdate
} from '@/store/updates'

import { ListRow, SectionHeading, SettingsContent, SettingsPageHeader } from './primitives'
import { UninstallSection } from './uninstall-section'

const RELEASE_NOTES_URL = 'https://github.com/deyu-deng/Plobi/releases'

function relativeTime(ms: number | undefined, a: Translations['settings']['about']) {
  if (!ms) {
    return a.never
  }

  const diff = Date.now() - ms

  if (diff < 60_000) {
    return a.justNow
  }

  if (diff < 3_600_000) {
    return a.minAgo(Math.round(diff / 60_000))
  }

  if (diff < 86_400_000) {
    return a.hoursAgo(Math.round(diff / 3_600_000))
  }

  return a.daysAgo(Math.round(diff / 86_400_000))
}

export function AboutSettings() {
  const { t } = useI18n()
  const a = t.settings.about
  const version = useStore($desktopVersion)
  const status = useStore($updateStatus)
  const release = useStore($desktopRelease)
  const apply = useStore($updateApply)
  const checking = useStore($updateChecking)
  const releaseInstalling = useStore($releaseInstalling)
  const [justChecked, setJustChecked] = useState(false)
  const [releaseError, setReleaseError] = useState('')

  // The version atom is loaded once at app boot, which makes About show a
  // stale number after a self-update (the running binary is current, the
  // displayed string is not). Re-read on mount so opening About always
  // reflects the running build.
  useEffect(() => {
    void refreshDesktopVersion()
    // Ask GitHub whether a newer desktop build exists, so the card can say
    // so without the user pressing "check" first.
    void checkDesktopRelease()
  }, [])

  const behind = status?.behind ?? 0
  const supported = status?.supported !== false
  const applying = apply.applying || apply.stage === 'restart'

  // 装机版的后端是**从包里装的**（没有 .git）⇒「不是 git 检出」是正常状态，不是错误：
  // 壳那边的更新（查 release → 下载 → 装）根本不靠 git，那一条才是装机版要的。
  const agentCheckoutMissing = !supported && status?.reason === 'not-a-git-checkout'

  // ONE update-executing button on screen, never two.  These used to be
  // independent conditions, so a checkout that was also behind a published
  // release showed both 「升级到 0.3.4」 (shell download+install) and 「立即更新」
  // (git self-update) side by side — same job, two entries, user left guessing
  // (11-23: 「怎么有两个更新按钮呢？保留『更新』就行了」).
  // The shell upgrade wins when it is available: for a packaged install it is
  // the only path that actually replaces the app.  「立即检查」 is not part of
  // this exclusion — it only re-reads the version, so it stays on screen and
  // remains the way to retry after a failed download.
  const shellUpgradeReady = Boolean(release?.newer && release.canUpdate)
  const agentUpdateReady = !shellUpgradeReady && behind > 0 && supported && !applying

  const handleCheck = async () => {
    setJustChecked(false)
    setReleaseError('')
    const [next] = await Promise.all([checkUpdates(), checkDesktopRelease()])
    setJustChecked(Boolean(next))
  }

  const handleUpgrade = async () => {
    setReleaseError('')
    const result = await installDesktopRelease()

    if (!result.ok) {
      setReleaseError(result.message ?? result.reason ?? '')
    }
  }

  let statusLine: string
  let statusTone: 'idle' | 'available' | 'error' = 'idle'

  if (release?.newer) {
    // The shell itself is behind: that is the one update the user actually
    // asked for ("一键更新"). It comes before the agent-checkout state.
    statusLine = a.updateReadyVersion(release.latest ?? '')
    statusTone = 'available'
  } else if (release && !release.ok) {
    // 壳那边这一查**没跑成**（连不上／被限流／仓库还没发过版）⇒ 绝不能说
    // 「已是最新」：那是在替一个没跑成的查法背书，说的是我们没看见，不是没有。
    statusLine = a.cantReach
    statusTone = 'error'
  } else if (!supported && !agentCheckoutMissing) {
    // 别的「不支持」（真出了岔子）⇒ 照旧报错。
    statusLine = status?.message ?? a.cantUpdate
    statusTone = 'error'
  } else if (status?.error) {
    statusLine = a.cantReach
    statusTone = 'error'
  } else if (applying) {
    statusLine = a.installing
    statusTone = 'available'
  } else if (behind > 0) {
    statusLine = a.updateReady(behind)
    statusTone = 'available'
  } else if (agentCheckoutMissing) {
    // 装机版：这一格说壳那边——查过了才算「已是最新」。
    statusLine = release?.ok ? a.onLatest : a.tapCheck
  } else if (status) {
    statusLine = a.onLatest
  } else {
    statusLine = a.tapCheck
  }

  return (
    <SettingsContent>
      {/* 12-07：这一屏原来自己写了一个居中的 `h2` 当抬头，和别的屏不是一回事。
          现在产品名交给统一抬头，下面只留标与版本号（版本号仍然只印一个，见下）。 */}
      <SettingsPageHeader description={t.settings.pageIntros.about} title={a.heading} />
      <div className="flex flex-col items-center gap-3 pt-2 pb-2 text-center">
        <BrandMark className="size-16" />
        <div>
          <p className="text-xs text-muted-foreground">
            {version?.appVersion ? a.version(version.appVersion) : a.versionUnavailable}
          </p>
          {/* ONE product version, and only one — ever.  The shell and the backend
              ship in the same installer, so there is nothing for a second line to
              tell the user except "these two numbers disagree", which on 2026-11-11
              they did: a 0.3.1 app printed 「后端 v0.3.0」 because
              `resolveBackendVersion()` read the stale bootstrap clone in PLOBI_HOME
              instead of the `resources/backend` the app actually runs.  Two numbers
              for one product is the defect; the fix is to stop printing the second
              one (user 11-07 and again 11-11: 「只显示一个版本号」).  A genuine
              shell/backend mismatch is a packaging bug — it belongs in the log, not
              on a panel that asks the user to adjudicate it. */}
        </div>
      </div>

      <div className="mx-auto mt-4 w-full max-w-2xl">
        <SectionHeading icon={RefreshCw} title={a.updates} />

        <div
          className={cn(
            // 卡面几何不在这里各写一套：`.dl-card` 一份，状态色只改边与底。
            'dl-card px-4 py-3 text-sm',
            statusTone === 'available' && 'border-primary/30 bg-primary/5 text-foreground',
            statusTone === 'error' && 'border-destructive/35 bg-destructive/5 text-destructive',
            statusTone === 'idle' && 'border-border/70 bg-muted/20 text-foreground'
          )}
        >
          <div className="flex items-start gap-2">
            {statusTone === 'available' ? (
              <Codicon className="mt-0.5 size-4 shrink-0 text-primary" name="cloud-download" size="1rem" />
            ) : statusTone === 'error' ? null : (
              <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-emerald-600 dark:text-emerald-400" />
            )}
            <div className="min-w-0">
              <p className="font-medium">{statusLine}</p>
              {/* The main process hands us the real reason (the git child's own
                  stderr) and the canned line above throws it away — which is why
                  this panel could only ever say "couldn't reach the update
                  server". Never hide the reason behind the summary again. */}
              {status?.error && status.message ? (
                <p className="mt-1 font-mono text-[0.68rem] break-all text-muted-foreground">
                  {status.message}
                </p>
              ) : null}
              {release && !release.ok && release.reason ? (
                // 这一格是诊断行（跟上面那条 git 的 stderr 同一性质）：说清楚
                // 「壳那侧这一查」到底怎么了，别让「已是最新」盖住它。
                <p className="mt-1 font-mono text-[0.68rem] break-all text-muted-foreground">
                  {release.reason}
                  {release.status ? ` (HTTP ${release.status})` : ''}
                </p>
              ) : null}
              {releaseError ? (
                <p className="mt-1 font-mono text-[0.68rem] break-all text-destructive">
                  {releaseError}
                </p>
              ) : null}
              <p className="mt-1 text-xs text-muted-foreground">
                {a.lastChecked(relativeTime(status?.fetchedAt ?? release?.checkedAt, a))}
                {justChecked && !checking ? a.justNowSuffix : ''}
              </p>
            </div>
          </div>

          <div className="mt-3 flex flex-wrap items-center gap-4">
            <Button
              disabled={checking || applying}
              onClick={() => void handleCheck()}
              size="sm"
              variant="textStrong"
            >
              {checking ? <Loader2 className="size-3 animate-spin" /> : <RefreshCw className="size-3" />}
              {checking ? a.checking : a.checkNow}
            </Button>

            {/* 做更新的按钮只能有一个。壳升级（下载安装包）和「立即更新」
                （git 检出的自我更新）干的是同一件事，条件互相独立时就会并排
                出现，让人猜该点哪个（11-23 用户截图）。
                「立即检查」不算——它只重查版本、不装东西，留着才能在升级失败
                之后手动重试，所以它常驻、不进这条互斥。 */}
            {shellUpgradeReady ? (
              <Button
                disabled={releaseInstalling || applying}
                onClick={() => void handleUpgrade()}
                size="sm"
              >
                {releaseInstalling ? <Loader2 className="size-3 animate-spin" /> : null}
                {a.upgradeTo(release?.latest ?? '')}
              </Button>
            ) : agentUpdateReady ? (
              <>
                <Button onClick={() => startActiveUpdate()} size="sm">
                  {a.updateNow}
                </Button>
                <Button onClick={() => openUpdatesWindow()} size="sm" variant="textStrong">
                  {a.seeWhatsNew}
                </Button>
              </>
            ) : null}

            <Button asChild className="ml-auto" size="sm" variant="text">
              <a
                href={RELEASE_NOTES_URL}
                onClick={event => {
                  event.preventDefault()
                  void window.plobiDesktop?.openExternal?.(RELEASE_NOTES_URL)
                }}
                rel="noreferrer"
                target="_blank"
              >
                <ExternalLink className="size-3" />
                {a.releaseNotes}
              </a>
            </Button>
          </div>
        </div>

        <ListRow
          description={a.automaticUpdatesDesc}
          // 装机版没有检出，或分支/提交缺失 ⇒ 不显示开发态的「Branch · Commit」（避免出现「Commit unknown」）。
          hint={
            agentCheckoutMissing || !status?.branch || !status?.currentSha
              ? undefined
              : a.branchCommit(status.branch, status.currentSha.slice(0, 7))
          }
          title={a.automaticUpdates}
        />

        <UninstallSection />
      </div>
    </SettingsContent>
  )
}
