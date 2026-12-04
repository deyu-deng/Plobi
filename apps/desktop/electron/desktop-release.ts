/**
 * 「这台机器上有没有新版的桌面端」——查 GitHub Releases，挑本平台那个安装包，
 * 下载它，再交给一个 detached helper 静默装上、把应用拉起来。
 *
 * 为什么自己写，而不是接 `electron-updater`：
 *
 * ① 我们的产物就是 GitHub Release 上的安装包。「下载 + 静默装」＝换掉整个 app
 *    目录，这正是 electron-updater 做的事，我们只是把触发器握在自己手里。
 * ② **后端那一半不在安装包里**。家目录里的 agent checkout 是另一棵树，它得落到
 *    **同一个版本号**上（裁定 208：桌面与 Python 包一条号），所以 helper 除了装
 *    壳，还要跑一次 `install.ps1 -Tag <tag>` 把后端带到那一版。
 * ③ electron-updater 要 build 段配 `publish` 目标、要 CI 产出 `latest.yml`、
 *    macOS 还要签名公证——这三样我们都没有。接一个跑不动的机器，不如自己写一条
 *    能用的路，并在 macOS 上老实说「这一版只能手动装」。
 *
 * 下载走 curl（**继承本进程的 env** ⇒ 走桌面自己的出口代理）：Node 的 https
 * 不认 `http_proxy`，而这台机器直连 github.com 是不通的（校园链路）。
 */

import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { windowlessLaunchOptions } from './winspawn'

export interface ReleaseAsset {
  name: string
  browser_download_url: string
  size: number
  /** `assets[].id`：走资产 API 下载时要拼进地址。0 表示 payload 没给。 */
  id?: number
  /** `assets[].url`：`https://api.github.com/repos/<owner>/<repo>/releases/assets/<id>`。 */
  apiUrl?: string
}

export interface ReleaseInfo {
  tag: string
  version: string
  assets: ReleaseAsset[]
  htmlUrl: string
}

const RELEASES_API = 'https://api.github.com/repos/deyu-deng/Plobi/releases/latest'

/** The product's own release notes page (the About panel links to it). */
export const RELEASE_NOTES_URL = 'https://github.com/deyu-deng/Plobi/releases'

/**
 * Compare two dotted version strings numerically (`0.3.10` > `0.3.9`).
 * Returns >0 when a is newer, 0 when equal, <0 when a is older.
 */
export function compareVersions(a: string, b: string): number {
  const pa = String(a || '').replace(/^v/, '').split('.')
  const pb = String(b || '').replace(/^v/, '').split('.')
  const len = Math.max(pa.length, pb.length)

  for (let i = 0; i < len; i++) {
    const na = Number.parseInt(pa[i] || '0', 10)
    const nb = Number.parseInt(pb[i] || '0', 10)
    const va = Number.isNaN(na) ? 0 : na
    const vb = Number.isNaN(nb) ? 0 : nb

    if (va !== vb) {
      return va > vb ? 1 : -1
    }
  }

  return 0
}

/**
 * `v0.3.2` -> `0.3.2`; anything that isn't a product version tag -> null.
 *
 * The major is capped at two digits on purpose. Every release tag is a
 * product version (`vX.Y.Z`) since the 2026-11-06 renumbering, but a
 * date-shaped tag still sorts above every `0.x` version numerically
 * (`2026.10.20` > `0.3.2`), so without this guard the updater would
 * cheerfully offer "newer" 2026 releases to a 0.3.x install. A product
 * version has a small major; a date-shaped one does not.
 */
export function parseReleaseTag(tag: string): string | null {
  const m = /^v?(\d{1,2})\.(\d+)\.(\d+)$/.exec(String(tag || '').trim())

  return m ? `${m[1]}.${m[2]}.${m[3]}` : null
}

/**
 * The asset that can replace the running install on this platform.
 *
 * Windows: the NSIS `.exe` (silent install swaps the whole app directory).
 * Linux:   the AppImage (self-contained; deb/rpm are for package managers).
 * macOS:   the `.zip` (a `.dmg` would need mounting, and an unsigned
 *          build cannot be swapped in place anyway -- see `canSelfUpdate`).
 */
export function pickInstallerAsset(
  release: ReleaseInfo,
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch
): ReleaseAsset | null {
  const wanted: string[] = []

  if (platform === 'win32') {
    if (arch === 'x64' || arch === 'ia32') {
      wanted.push(`-win-${arch}.exe`)
    }
  } else if (platform === 'linux') {
    if (arch === 'x64') {
      wanted.push('-linux-x86_64.AppImage')
    } else if (arch === 'arm64') {
      wanted.push('-linux-arm64.AppImage')
    }
  } else if (platform === 'darwin') {
    if (arch === 'arm64') {
      wanted.push('-mac-arm64.zip')
    } else if (arch === 'x64') {
      wanted.push('-mac-x64.zip')
    }
  }

  for (const suffix of wanted) {
    const hit = release.assets.find((asset) => asset.name.endsWith(suffix))

    if (hit) {
      return hit
    }
  }

  return null
}

/**
 * Whether this platform can swap the running install in place.
 *
 * Windows: the NSIS installer replaces the whole app directory.
 * Linux:   the AppImage is one self-contained file.
 * macOS:   the `.zip` is unpacked with `ditto`, de-quarantined, re-signed ad
 *          hoc, and the bundle is swapped with the old one kept as a rollback.
 *
 * macOS was excluded here because "an unsigned app cannot be replaced in
 * place". What actually breaks in-place replacement is a signature we cannot
 * reproduce: replace a Developer-ID/notarised bundle with an ad-hoc one and
 * Gatekeeper refuses to launch it. Our builds are signed ad hoc in the first
 * place (see the notarisation note in the release workflow), so the
 * replacement carries the same kind of signature as the thing it replaces --
 * `codesign --force --deep -s -` on the extracted bundle keeps that true even
 * when the zip came from a machine whose keychain is not this one.
 *
 * The consequence the UI must know about: on macOS the update is not silent --
 * the helper quits the app, swaps the bundle, and reopens it.
 */
export function canSelfUpdate(platform: NodeJS.Platform = process.platform): boolean {
  return platform === 'win32' || platform === 'linux' || platform === 'darwin'
}

/**
 * `/Applications/Plobi.app/Contents/MacOS/Plobi` ⇒ `/Applications/Plobi.app`.
 *
 * The helper needs the BUNDLE (that is what `ditto` copies and what `open`
 * launches); the exec path it is handed only names the binary inside it.
 */
export function macAppBundleFromExec(appPath: string): string {
  const trimmed = String(appPath || '').replace(/\/+$/, '')
  const hit = /^(.*\.app)\/Contents\/MacOS\/[^/]+$/.exec(trimmed)

  if (hit) {
    return hit[1]
  }

  // Not the canonical layout (someone running the binary straight out of a
  // build dir): walk up, hoping the three levels are still there.
  return path.resolve(trimmed, '..', '..', '..')
}

function curlBinary(): string {
  return process.platform === 'win32' ? 'curl.exe' : 'curl'
}

/**
 * Run curl and capture stdout **plus the HTTP status**.
 *
 * `--noproxy '*'` is the direct attempt: the desktop's egress proxy is not
 * always up, and api.github.com is reachable directly on some networks. We try
 * the proxy first (the env is inherited), then straight out.
 *
 * The status matters: curl exits 0 on a 403/404 body unless `--fail` is given,
 * so without it a rate-limited answer looks like a perfectly good JSON payload
 * — and GitHub's anonymous API budget is 60 requests per hour per IP. We ask
 * for the status so a throttled answer can be told apart from "no release".
 */
async function curlFetch(
  url: string,
  timeoutMs = 20000
): Promise<{ status: number; body: string } | null> {
  const attempts: string[][] = [
    ['--silent', '--show-error', '--location'],
    ['--silent', '--show-error', '--location', '--noproxy', '*']
  ]

  for (const extra of attempts) {
    const out = await new Promise<string | null>((resolve) => {
      const child = spawn(
        curlBinary(),
        [...extra, '--max-time', String(Math.ceil(timeoutMs / 1000)), '--write-out', '\n%{http_code}', url],
        {
          windowsHide: true,
          stdio: ['ignore', 'pipe', 'ignore']
        }
      )

      let buf = ''
      child.stdout.on('data', (chunk) => {
        buf += String(chunk)
      })

      const timer = setTimeout(() => {
        try {
          child.kill()
        } catch {
          /* already gone */
        }
      }, timeoutMs)

      child.on('error', () => {
        clearTimeout(timer)
        resolve(null)
      })
      child.on('close', (code) => {
        clearTimeout(timer)
        resolve(code === 0 ? buf : null)
      })
    })

    if (!out) {
      continue
    }

    // curl appends the status code on its own last line (the format string
    // starts with a newline), so the body is everything before it.
    const cut = out.lastIndexOf('\n')

    if (cut < 0) {
      continue
    }

    const status = Number.parseInt(out.slice(cut + 1).trim(), 10)

    if (!Number.isFinite(status) || status <= 0) {
      continue
    }

    return { status, body: out.slice(0, cut) }
  }

  return null
}

/** Why there is no release to offer. Internal codes -- they travel to the
 *  renderer as `reason` and are shown on a diagnostic line, never as body copy. */
export type ReleaseLookupReason =
  | 'unreachable'
  | 'rate-limited'
  | 'not-found'
  | 'bad-payload'
  | 'no-version'

export interface ReleaseLookup {
  release: ReleaseInfo | null
  reason: ReleaseLookupReason | null
  /** The HTTP status we got; 0 when the request never made it. */
  status: number
  checkedAt: number
}

/** The one HTTP call this module makes. Injectable so the cache can be tested. */
export type ReleaseFetcher = (url: string) => Promise<{ status: number; body: string } | null>

function parseReleasePayload(body: string): { release: ReleaseInfo | null; reason: ReleaseLookupReason | null } {
  let parsed: any

  try {
    parsed = JSON.parse(body)
  } catch {
    return { release: null, reason: 'bad-payload' }
  }

  const tag = String(parsed?.tag_name || '')
  const version = parseReleaseTag(tag)

  if (!version) {
    return { release: null, reason: 'no-version' }
  }

  const assets: ReleaseAsset[] = (parsed?.assets || [])
    .filter((asset: any) => asset && asset.name && asset.browser_download_url)
    .map((asset: any) => ({
      name: String(asset.name),
      browser_download_url: String(asset.browser_download_url),
      size: Number(asset.size) || 0,
      // 这两个是「绕开 github.com 下载」的全部凭据：有 id 就能走
      // `api.github.com/repos/.../releases/assets/<id>`，那条链路在本机实测是通的。
      id: Number(asset.id) || 0,
      apiUrl: typeof asset.url === 'string' ? asset.url : ''
    }))

  return {
    release: {
      tag,
      version,
      assets,
      htmlUrl: String(parsed?.html_url || RELEASE_NOTES_URL)
    },
    reason: null
  }
}

export interface ReleaseLookupOptions {
  /** How long a successful answer is reused (ms). */
  ttlMs?: number
  /** How long a FAILED answer is reused (ms) -- short, so a dead proxy is
   *  retried soon, but not on every single focus event. */
  failureTtlMs?: number
  now?: () => number
}

/**
 * The release lookup, with a cache and an in-flight guard.
 *
 * Why the cache: the renderer asks on startup, every 30 minutes, on every
 * window focus, every time the update sheet opens, every time About opens,
 * and once more right before the install. Each of those was a separate curl
 * to api.github.com -- and GitHub's anonymous API budget is 60 requests per
 * hour per IP. Over that budget the answer turns into a 403, which (without
 * `--fail`) would look like a normal JSON body and silently read as "there is
 * no new release". One shared, short-lived answer per machine keeps us well
 * inside the budget and keeps the UI consistent with what it was shown.
 */
export function createReleaseLookup(fetcher: ReleaseFetcher, options: ReleaseLookupOptions = {}) {
  const ttlMs = options.ttlMs ?? 10 * 60 * 1000
  const failureTtlMs = options.failureTtlMs ?? 60 * 1000
  const now = options.now ?? (() => Date.now())

  let cached: { at: number; value: ReleaseLookup } | null = null
  let inFlight: Promise<ReleaseLookup> | null = null

  async function fetchNow(): Promise<ReleaseLookup> {
    const response = await fetcher(RELEASES_API)
    const checkedAt = now()

    if (!response) {
      return { release: null, reason: 'unreachable', status: 0, checkedAt }
    }

    if (response.status === 403 || response.status === 429) {
      return { release: null, reason: 'rate-limited', status: response.status, checkedAt }
    }

    if (response.status === 404) {
      return { release: null, reason: 'not-found', status: response.status, checkedAt }
    }

    if (response.status < 200 || response.status >= 300) {
      return { release: null, reason: 'unreachable', status: response.status, checkedAt }
    }

    const { release, reason } = parseReleasePayload(response.body)

    return { release, reason, status: response.status, checkedAt }
  }

  return {
    async lookup(opts: { force?: boolean } = {}): Promise<ReleaseLookup> {
      const fresh =
        cached !== null && now() - cached.at < (cached.value.release ? ttlMs : failureTtlMs)

      if (!opts.force && fresh) {
        return cached!.value
      }

      // One request at a time: a burst of callers shares the same answer.
      if (inFlight) {
        return inFlight
      }

      inFlight = (async () => {
        const value = await fetchNow()

        cached = { at: value.checkedAt, value }

        return value
      })()

      try {
        return await inFlight
      } finally {
        inFlight = null
      }
    },
    reset(): void {
      cached = null
      inFlight = null
    }
  }
}

/** The lookup the app actually uses. */
export const releaseLookup = createReleaseLookup(async url => curlFetch(url))

/** The newest published release, or null when we can't reach GitHub. */
export async function fetchLatestRelease(): Promise<ReleaseInfo | null> {
  const { release } = await releaseLookup.lookup()

  return release
}

/**
 * 「可配镜像」：一个前缀，拼在官方下载地址前面。
 *
 * `PLOBI_UPDATE_MIRROR=https://ghfast.top/` ⇒
 * `https://ghfast.top/https://github.com/.../Plobi-0.3.1-win-x64.exe`。
 * 留空（默认）＝不启用。镜像只是**排在第一个去试**，它挂了就往下走，
 * 不会因为镜像不可用而让更新整体失败。
 */
export function updateMirrorPrefix(): string {
  const raw = String(process.env.PLOBI_UPDATE_MIRROR || '').trim()

  if (!raw) {
    return ''
  }

  return raw.endsWith('/') ? raw : `${raw}/`
}

/** 资产 API 地址：payload 给了 `assets[].url` 就用它，否则按 id 现拼。 */
export function assetApiUrl(asset: ReleaseAsset): string {
  if (asset.apiUrl) {
    return asset.apiUrl
  }

  return asset.id && asset.id > 0
    ? `https://api.github.com/repos/deyu-deng/Plobi/releases/assets/${asset.id}`
    : ''
}

/** 一条下载源：地址 + 额外的 curl 头 + 日志里用来认出它的名字。 */
export interface DownloadSource {
  url: string
  headers: string[]
  label: 'mirror' | 'api' | 'direct'
}

/**
 * 下载源的顺序：**镜像 → 资产 API → 原始地址**。
 *
 * 为什么中间那条不是 `browser_download_url`（2026-11-11 本机实测）：
 *
 *   - `github.com` 在部分网络下 443 直接连不上（3 发 3 超时，一次 21 s），而
 *     `browser_download_url` 正好在这个域名上 ⇒ 老写法就是必失败；
 *   - `api.github.com` 同一网络是通的（1.3 s），
 *     `GET /releases/assets/<id>` 带 `Accept: application/octet-stream` 会 302 到
 *     `release-assets.githubusercontent.com`，那条 CDN 也通；
 *   - 不带那个头的话 GitHub 回的是**资产元数据 JSON**而不是文件字节，400 MB
 *     安装包会当场变成一段 `{`，尺寸校验必挂（magpie 通道踩过同一个坑）。
 *
 * 顺序上把镜像放第一是因为它在这个网络里最快（实测 3.3 MB/s，资产 API 那条
 * 0.03 MB/s）；不放心的网络把它留空即可，行为退回「API → 原地址」。
 */
export function planDownloadSources(
  asset: ReleaseAsset,
  mirrorPrefix: string = updateMirrorPrefix()
): DownloadSource[] {
  const out: DownloadSource[] = []
  const api = assetApiUrl(asset)

  if (mirrorPrefix && asset.browser_download_url) {
    out.push({ url: `${mirrorPrefix}${asset.browser_download_url}`, headers: [], label: 'mirror' })
  }

  if (api) {
    out.push({ url: api, headers: ['--header', 'Accept: application/octet-stream'], label: 'api' })
  }

  if (asset.browser_download_url) {
    out.push({ url: asset.browser_download_url, headers: [], label: 'direct' })
  }

  return out
}

/**
 * Download an asset to `dest`. Returns true on success.
 *
 * `--noproxy '*'` fallback included for the same reason as the API call:
 * the egress proxy may be down while the direct route still works.
 *
 * 这个函数扛的是"整包 400 MB+"的现实（`toolchain` + `wheelhouse` 都在包里）：
 *
 *   - **下完的不重下**：目标文件名固定（`os.tmpdir()/<asset>`)），所以用户点了
 *     更新、安装被占着文件挡回来、再点一次，不该从零再来一遍；
 *   - **断了接着下**：先试 `curl -C -`，服务器不给 Range（返回 200）时 curl 自己
 *     会报错，这时把半截文件删掉再走一次全量——宁可重来，也不要把半截文件当成品；
 *   - **尺寸对不上就是没下成**：CDN 的 HTML 错误页、被掐断的流，尺寸都和
 *     `size` 对不上，凭空返回 true 会让后面的安装器起不来。
 */
export async function downloadAsset(
  urlOrAsset: string | ReleaseAsset,
  dest: string,
  timeoutMs = 30 * 60 * 1000,
  expectedSize = 0,
  onLog?: (line: string) => void,
  /**
   * 已下 / 总量（字节）。`expectedSize <= 0` 时总量传 0，调用方自己当未知处理。
   *
   * 没这个回调的代价在 0.3.3 上现过：400 MB 的包在下，界面拿著 `percent: null`
   * 只能画一根不动的条子，八秒后弹出 stale 提示，用户就以为卡死了。
   */
  onProgress?: (received: number, total: number) => void
): Promise<boolean> {
  // 传字符串＝只认这一个地址（老调用点、脚手架仍可用）；传资产则按
  // `planDownloadSources` 排出来的 镜像 → 资产 API → 原地址 依次去试。
  const sources: DownloadSource[] =
    typeof urlOrAsset === 'string'
      ? [{ url: urlOrAsset, headers: [], label: 'direct' }]
      : planDownloadSources(urlOrAsset)

  const log = (line: string): void => {
    try {
      onLog?.(line)
    } catch {
      /* 日志写不进去也必须让下载继续 */
    }
  }

  const sizeOf = (): number => {
    try {
      return fs.statSync(dest).size
    } catch {
      return -1
    }
  }

  const drop = (): void => {
    try {
      fs.unlinkSync(dest)
    } catch {
      /* already gone */
    }
  }

  /** 跑一次 curl，把退出码和 stderr 尾巴一起带回来。 */
  const runCurl = (source: DownloadSource, attempt: DownloadAttempt): Promise<{ code: number; stderr: string }> =>
    new Promise((resolve) => {
      const args: string[] = ['--location', '--fail']

      if (!attempt.direct) {
        args.push('--noproxy', '*')
      }

      if (attempt.resume) {
        args.push('-C', '-')
      }

      args.push(...source.headers)
      // `--retry-all-errors`：`--retry` 默认只重试它认为是"瞬时"的那几类，
      // (28) 连接超时、(56) 连接被重置都不在名单里——可这俩恰恰是本机的常态，
      // 结果就是重试形同虚设，一次超时直接宣告失败。显式要求「什么都重试」。
      args.push('--retry', '3', '--retry-delay', '5', '--retry-all-errors', '-o', dest, source.url)

      const child = spawn(curlBinary(), args, {
        windowsHide: true,
        // stderr 必须收下来：curl 的 (28)/(35)/(56) 全写在那一行里。0.3.0 把它
        // 丢进 `ignore`，于是用户和我都只看到一句「下载新版安装包失败。」。
        stdio: ['ignore', 'ignore', 'pipe']
      })

      let stderr = ''
      child.stderr?.on('data', (chunk) => {
        stderr = (stderr + String(chunk)).slice(-600)
      })

      // 进度：curl 写的就是 `dest` 本体，所以「文件多大」就是「下了多少」。
      // 采样而不是解析 curl 输出：`--fail` + `-C -` 各档下的输出格式不一致，
      // 而 stat 一个正在写的文件便宜到可以忽略。
      const tick = onProgress
        ? setInterval(() => {
            const got = sizeOf()

            if (got < 0) {
              return
            }

            try {
              onProgress(got, expectedSize)
            } catch {
              /* 回调自己炸了不能拖累下载 */
            }
          }, 500)
        : null

      const stopTick = (): void => {
        if (tick) {
          clearInterval(tick)
        }
      }

      const timer = setTimeout(() => {
        try {
          child.kill()
        } catch {
          /* already gone */
        }
      }, timeoutMs)

      child.on('error', (err: Error) => {
        clearTimeout(timer)
        stopTick()
        resolve({ code: -1, stderr: `spawn ${curlBinary()}: ${err.message}` })
      })
      child.on('close', (exitCode) => {
        clearTimeout(timer)
        stopTick()
        resolve({ code: typeof exitCode === 'number' ? exitCode : -1, stderr })
      })
    })

  // 上一轮已经拉完的那一个：直接收货。
  if (expectedSize > 0 && isCompleteDownload(sizeOf(), expectedSize)) {
    log(`[updates] download: 复用已下载的安装包 ${dest}`)

    // 复用的这条路上也得把进度报到头，不然界面还停在 `percent: null`，
    // 八秒后又弹 stale —— 明明一步没等。
    try {
      onProgress?.(expectedSize, expectedSize)
    } catch {
      /* 回调自己炸了不能拖累下载 */
    }

    return true
  }

  for (const source of sources) {
    let partial = sizeOf()

    if (partial > 0 && expectedSize > 0 && partial > expectedSize) {
      // 比官方尺寸还大 ⇒ 一定是坏的（旧文件 / 合并错），别拿它当断点。
      drop()
      partial = -1
    }

    for (const attempt of planDownloadAttempts({ hasPartial: partial > 0 })) {
      const { code, stderr } = await runCurl(source, attempt)
      const got = sizeOf()
      const complete = expectedSize > 0 ? isCompleteDownload(got, expectedSize) : got > 0

      if (code === 0 && complete) {
        log(`[updates] download: ok source=${source.label} resume=${attempt.resume} bytes=${got}`)

        return true
      }

      const detail = stderr.trim().replace(/\s+/g, ' ')
      log(
        `[updates] download: fail source=${source.label} resume=${attempt.resume} ` +
          `proxy=${attempt.direct ? 'off' : 'on'} exit=${code} bytes=${got}/${expectedSize || '?'}` +
          (detail ? ` stderr=${detail}` : '')
      )

      if (attempt.resume) {
        // 续传没成：残留下的半截文件会让下一次全量写进同一个文件，先清掉。
        drop()
      }

      // 换下一个尝试档时不再把这半截当断点：上面已经清过，这里只是让下一次
      // 循环重新 stat 一次，别拿着上一档的尺寸做判断。
      partial = -1
    }
  }

  return false
}

/** 一次下载尝试的形状：用不用断点、走不走代理。顺序即优先级。 */
export interface DownloadAttempt {
  /** `curl -C -`：从已有文件的末尾接着写。 */
  resume: boolean
  /** 直连（`--noproxy '*'`）；false 表示先按系统代理走。 */
  direct: boolean
}

/**
 * 下载尝试的顺序：**能续就先续**（省的是几百 MB 的流量），续不动再全量；
 * 每一档都留一次绕开代理的机会（egress 代理挂了但直连还通是常态）。
 */
export function planDownloadAttempts(opts: { hasPartial: boolean }): DownloadAttempt[] {
  const tail: DownloadAttempt[] = [
    { resume: false, direct: true },
    { resume: false, direct: false }
  ]

  return opts.hasPartial
    ? [{ resume: true, direct: true }, { resume: true, direct: false }, ...tail]
    : tail
}

/**
 * 「这份文件是不是官方那一份」——只有尺寸能对上才算。
 *
 * `expectedSize <= 0`（release 里没给 size，或旧资产）时无从比对，交给调用方按
 * "文件非空"处理：宁可宽松，也不要因为一个缺失的字段把正常下载判死。
 */
export function isCompleteDownload(actualSize: number, expectedSize: number): boolean {
  if (actualSize <= 0) {
    return false
  }

  if (expectedSize <= 0) {
    return true
  }

  return actualSize === expectedSize
}

/**
 * helper 的日志落点。**导出**是为了让主进程和 helper 认同一份路径：
 * 判活不能只看 pid（见 main.ts 的 waitForHelperLiveness），得去这份日志里
 * 找首行心跳，两边各算各的路径迟早对不上。
 */
export function resolveUpdateHelperLogPath(): string {
  return path.join(os.tmpdir(), 'plobi-desktop-update.log')
}

/**
 * The helper that does the actual work AFTER this app has quit:
 *
 *   0. wait until this app is really gone -- its files are locked until
 *      then, and installing over a running app half-succeeds;
 *   1. the new installer replaces the shell;
 *   2. the agent is installed out of THAT package:
 *        - the package carries the backend (its runtime source + the locked
 *          dependency wheels): install it from the package -- no git, no
 *          PyPI -- so shell and agent share ONE version number by
 *          construction (裁定 208);
 *        - it does not: move the checkout to the same tag and put the branch
 *          back on that commit (a tag checkout leaves a DETACHED head, and the
 *          next update has no branch to move);
 *   3. the app starts again.
 *
 * It must be detached: the app is quitting, and the venv shim it holds has
 * to be released before step 2 can touch the venv.
 *
 * macOS takes a different shape for step 1: the download is a `.zip`, so the
 * helper unpacks it with `ditto`, strips the quarantine flag, re-signs it ad
 * hoc and swaps the whole `.app` -- keeping the old bundle around until the
 * new one is on disk (see `canSelfUpdate`). Steps 0, 2 and 3 are the same.
 */
export function writeUpdateHelper(opts: {
  installerPath: string
  installDir: string
  appPath: string
  plobiHome: string
  tag: string
  logPath?: string
  /** Testing seam: the helper's shape is decided per platform. */
  platform?: NodeJS.Platform
}): string {
  const platform = opts.platform ?? process.platform
  const isWindows = platform === 'win32'
  const isMac = platform === 'darwin'
  const logPath = opts.logPath || resolveUpdateHelperLogPath()
  // The helper's paths belong to the platform it will RUN on, which is not
  // necessarily the one writing it (tests, a cross-build). `path.win32` keeps
  // the separators honest instead of emitting `D:\Software\Plobi/resources`.
  // posix 那一侧要显式用 `path.posix.join`：宿主的 `path.join` 在 Windows 上
  // 是 win32 语义，会往 .sh 里写 `\Applications\Plobi.app\...`。
  const joinPath = isWindows ? path.win32.join : path.posix.join
  const agentDir = joinPath(opts.plobiHome, 'plobi-agent')
  const installScript = joinPath(agentDir, 'scripts', isWindows ? 'install.ps1' : 'install.sh')
  const appBundle = isMac ? macAppBundleFromExec(opts.appPath) : ''
  // The same helper is written as .cmd and as .sh: the comment marker and the
  // log redirect differ, so they are picked once, here.
  const mark = isWindows ? 'rem' : '#'

  const lines: string[] = []

  if (isWindows) {
    lines.push('@echo off')
    lines.push('setlocal')
    lines.push(`set "PLOBI_LOG=${logPath}"`)
  } else {
    lines.push('#!/bin/sh')
    // Launched from Finder, an Electron app inherits a minimal PATH. `ditto`,
    // `codesign`, `xattr` and `pgrep` all live in /usr/bin, but do not bet on
    // the inherited value.
    lines.push('PATH="/usr/bin:/bin:/usr/sbin:/sbin:$PATH"')
    lines.push(`PLOBI_LOG='${logPath}'`)
  }

  // ---- heartbeat ----------------------------------------------------------
  //
  // 日志的第一行必须是「helper 真的跑起来了」。否则事后无从区分三种局面：
  //   * helper 压根没被拉起（spawn 失败、被杀软拦掉、cmd 拿不到权限）；
  //   * helper 起来了，但卡在第 0 步等 Plobi.exe 退出；
  //   * helper 起来了、也跑完了。
  // 0.3.3 那次日志里只有一段断掉的下载，看不出 helper 死活，就是因为缺这一行。
  lines.push(`${mark} --- heartbeat: 日志首行用来判定 helper 有没有真的跑起来 ---`)
  lines.push('echo ===== plobi update helper started at %DATE% %TIME% ===== >> "%PLOBI_LOG%"')
  lines.push(`echo helper: installer="${opts.installerPath}" >> "%PLOBI_LOG%"`)
  lines.push(`echo helper: install-dir="${opts.installDir}" tag=${opts.tag} >> "%PLOBI_LOG%"`)

  // ---- 0) wait for this app to really exit -------------------------------
  lines.push(`${mark} --- 0) wait until this app has really quit (its files are locked until then) ---`)

  if (isWindows) {
    lines.push('set /a PL0BI_WAITED=0')
    lines.push(':plobi_wait_exit')
    lines.push('tasklist /FI "IMAGENAME eq Plobi.exe" 2>NUL | find /I "Plobi.exe" >NUL')
    lines.push('if errorlevel 1 goto plobi_app_gone')
    lines.push('set /a PL0BI_WAITED+=2')
    lines.push('if %PL0BI_WAITED% GEQ 120 goto plobi_app_gone')
    lines.push('timeout /t 2 /nobreak >NUL')
    lines.push('goto plobi_wait_exit')
    lines.push(':plobi_app_gone')
  } else if (isMac) {
    // Match the BUNDLE's binary, not the word "Plobi": the helper's own
    // command line carries the log path, and a loose pattern would wait on
    // itself forever.
    lines.push(`while pgrep -f '${appBundle}/Contents/MacOS/' >/dev/null 2>&1; do sleep 2; done`)
  } else {
    lines.push('while pgrep -f "Plobi" >/dev/null 2>&1; do sleep 2; done')
  }

  // ---- 1) the shell is replaced by the new installer ----------------------
  //
  // The shell swap comes FIRST now: a new package may carry the backend (its
  // runtime source + the locked dependency wheels), and the backend sync below
  // has to read them out of the NEW install dir. Order: install the shell,
  // then install the agent out of the package that just landed.
  lines.push(`${mark} --- 1) the shell is replaced by the new installer ---`)

  if (isWindows) {
    lines.push(`"${opts.installerPath}" /S /D=${opts.installDir} >> "%PLOBI_LOG%" 2>&1`)
  } else if (isMac) {
    // The macOS asset is a `.zip`: unpack it beside the download, then make
    // the result launchable on THIS machine -- a zip carries no usable code
    // signature for a keychain it was not built in, and anything downloaded
    // by our own curl still ends up quarantined once it passes through
    // LaunchServices.
    lines.push(`WORK="$(mktemp -d "\${TMPDIR:-/tmp}/plobi-update.XXXXXX")"`)
    lines.push(`ditto -x -k "${opts.installerPath}" "$WORK" >> "$PLOBI_LOG" 2>&1`)
    lines.push('NEW_APP="$(ls -d "$WORK"/*.app 2>/dev/null | head -1)"')
    lines.push('if [ -z "$NEW_APP" ]; then')
    lines.push(`  echo "no .app inside ${opts.installerPath}" >> "$PLOBI_LOG"`)
    lines.push('  rm -rf "$WORK"')
    lines.push('  exit 1')
    lines.push('fi')
    lines.push('xattr -dr com.apple.quarantine "$NEW_APP" >> "$PLOBI_LOG" 2>&1')
    // Ad hoc, like the build we are replacing: `--deep` covers the frameworks
    // and helpers, `-` means "no identity", which is exactly what our CI does.
    lines.push('codesign --force --deep --sign - "$NEW_APP" >> "$PLOBI_LOG" 2>&1')
    // Swap the WHOLE bundle, keeping the old one until the new one is on disk.
    // A half-copied bundle is worse than an old one: it will not launch, and
    // the user has no app to retry from.
    lines.push(`OLD_APP="${appBundle}"`)
    lines.push('BACKUP_APP="$OLD_APP.plobi-old"')
    lines.push('rm -rf "$BACKUP_APP"')
    lines.push('if mv "$OLD_APP" "$BACKUP_APP" && ditto "$NEW_APP" "$OLD_APP" && [ -f "$OLD_APP/Contents/Info.plist" ]; then')
    lines.push('  rm -rf "$BACKUP_APP"')
    lines.push('else')
    lines.push(`  echo "bundle swap failed -- putting the old one back" >> "$PLOBI_LOG"`)
    // Undo only what we actually did: when the `mv` itself failed (no write
    // permission on /Applications, say), the old bundle is still in place, and
    // deleting it "to make room for the backup" would be a destructive
    // rollback -- exactly the case this branch exists to avoid.
    lines.push('  if [ -d "$BACKUP_APP" ]; then')
    lines.push('    rm -rf "$OLD_APP"')
    lines.push('    mv "$BACKUP_APP" "$OLD_APP"')
    lines.push('  fi')
    lines.push('  rm -rf "$WORK"')
    lines.push('  exit 1')
    lines.push('fi')
    lines.push('rm -rf "$WORK"')
  } else {
    lines.push(`chmod +x "${opts.installerPath}" >> "$PLOBI_LOG" 2>&1`)
    lines.push(`"${opts.installerPath}" --appimage-extract-and-run >> "$PLOBI_LOG" 2>&1 &`)
  }

  // ---- 1b) 等壳真的落地（快照竞态） --------------------------------------
  //
  // NSIS 的 `/S` 在需要提权、或把解包交给子进程时**会先返回**，此时安装目录里
  // 的 `resources\backend` 还没解压出来。紧跟着的 `if exist ...\install.ps1`
  // 因此判成「这个包不带后端」，掉进 2b 去 clone 源码 —— 0.3.3 那块黑窗里正在
  // 跑 install.ps1，就是这个误判（resources\backend 的 CreationTime 23:12:24
  // 晚于 helper 判定时刻 23:12:21）。
  //
  // 判据：一直等到打包后端出现；只有当安装器进程已经消失、且 8 秒后仍未出现，
  // 才认定这是真的源码安装（老包）。上限 180 秒，绝不死等。
  if (isWindows) {
    const installerBase = path.basename(opts.installerPath, path.extname(opts.installerPath))

    const waitScript = [
      `$di='${opts.installDir}'`,
      `$probe=Join-Path $di 'resources\\backend\\scripts\\install.ps1'`,
      `$iname='${installerBase}'`,
      `$t0=Get-Date`,
      `while($true){`,
      `if(Test-Path -LiteralPath $probe){'install: bundled backend landed';break}`,
      // 进程名按族算：NSIS 的临时进程名不一定等于包名，只认包名会把
      // 「还在装」读成「已经装完」。
      `$alive=@(Get-Process -ErrorAction SilentlyContinue | Where-Object { $_.ProcessName -like '*Plobi*' -or $_.ProcessName -eq $iname }).Count -gt 0`,
      `if((-not $alive) -and (((Get-Date)-$t0).TotalSeconds -ge 20)){'install: installer exited, no bundled backend -- source install';break}`,
      `if(((Get-Date)-$t0).TotalSeconds -ge 180){'install: wait timed out';break}`,
      `Start-Sleep -Milliseconds 500`,
      `}`
    ]
      .join('; ')
      // `while($true){` 后面不能再接分号：`{; if` 虽然能跑，但读起来像笔误。
      .replace('{; ', '{ ')

    lines.push(`${mark} --- 1b) wait until the shell install has actually landed before judging 2a/2b ---`)
    lines.push(
      `powershell -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -Command "${waitScript}" >> "%PLOBI_LOG%" 2>&1`
    )
  }

  // ---- 2) the agent is installed out of the same package --------------------
  //
  // Two shapes, decided by what the new package actually contains:
  //   * it carries the backend (resources/backend + resources/wheelhouse):
  //     install it FROM THE PACKAGE -- no git, no PyPI -- and the agent is the
  //     same version as the shell by construction;
  //   * it does not (an old package, or a source install): move the checkout
  //     to the release tag, the way we always have.
  lines.push(`${mark} --- 2) the agent is installed from the same package ---`)

  // Where the package keeps its backend: Windows and Linux put `resources/`
  // straight into the install dir, a macOS `.app` keeps it one level down in
  // `Contents/Resources`. The bundle sits at the same path before and after
  // the swap, so this resolves correctly on both sides of step 1.
  const resourcesRoot = isMac
    ? joinPath(appBundle, 'Contents', 'Resources')
    : joinPath(opts.installDir, 'resources')

  const bundledAgent = joinPath(resourcesRoot, 'backend')
  const bundledWheelhouse = joinPath(resourcesRoot, 'wheelhouse')

  if (isWindows) {
    lines.push(`if exist "${joinPath(bundledAgent, 'scripts', 'install.ps1')}" (`)
    lines.push(`  rem --- 2a) bundled backend: install it out of the package, offline ---`)
    // Two stages, not the whole script: `repository` copies the packaged source,
    // `dependencies` installs the locked wheels from the packaged wheelhouse
    // (offline). Skipping the venv stage keeps the venv that is already there
    // (its Scripts\*.exe carry absolute paths -- recreating it costs minutes),
    // and `uv sync` reconciles it with the new version's lockfile. The node
    // stage is skipped too: the desktop's own node deps travel in the package,
    // and npm would need the network.
    lines.push(
      `  powershell -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "${joinPath(bundledAgent, 'scripts', 'install.ps1')}" -Stage repository -BundleDir "${bundledAgent}" -Wheelhouse "${bundledWheelhouse}" -PlobiHome "${opts.plobiHome}" -InstallDir "${agentDir}" -NonInteractive >> "%PLOBI_LOG%" 2>&1`
    )
    lines.push(
      `  powershell -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "${joinPath(bundledAgent, 'scripts', 'install.ps1')}" -Stage dependencies -BundleDir "${bundledAgent}" -Wheelhouse "${bundledWheelhouse}" -PlobiHome "${opts.plobiHome}" -InstallDir "${agentDir}" -NonInteractive >> "%PLOBI_LOG%" 2>&1`
    )
    lines.push(`) else (`)
    lines.push(`  rem --- 2b) source install: move the checkout to the same tag ---`)
    lines.push(
      `  powershell -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "${installScript}" -Tag "${opts.tag}" -PlobiHome "${opts.plobiHome}" -InstallDir "${agentDir}" -NonInteractive >> "%PLOBI_LOG%" 2>&1`
    )
    lines.push(
      `  rem --- 2c) the tag checkout leaves a detached HEAD: point main at the release commit and attach to it ---`
    )
    lines.push(`  git -C "${agentDir}" branch -f main "refs/tags/${opts.tag}" >> "%PLOBI_LOG%" 2>&1`)
    lines.push(`  git -C "${agentDir}" checkout main >> "%PLOBI_LOG%" 2>&1`)
    lines.push(`)`)
  } else {
    // Same two shapes as the Windows branch. The POSIX stage names differ:
    // install.sh calls the dependency stage `python-deps`.
    lines.push(`if [ -d "${bundledAgent}" ]; then`)
    lines.push(`  ${mark} --- 2a) bundled backend: install it out of the package, offline ---`)
    lines.push(
      `  sh "${joinPath(bundledAgent, 'scripts', 'install.sh')}" --stage repository --bundle-dir "${bundledAgent}" --wheelhouse "${bundledWheelhouse}" --plobi-home "${opts.plobiHome}" --dir "${agentDir}" --non-interactive >> "$PLOBI_LOG" 2>&1`
    )
    lines.push(
      `  sh "${joinPath(bundledAgent, 'scripts', 'install.sh')}" --stage python-deps --bundle-dir "${bundledAgent}" --wheelhouse "${bundledWheelhouse}" --plobi-home "${opts.plobiHome}" --dir "${agentDir}" --non-interactive >> "$PLOBI_LOG" 2>&1`
    )
    lines.push(`else`)
    lines.push(`  ${mark} --- 2b) source install: move the checkout to the same tag ---`)
    lines.push(
      `  sh "${installScript}" --tag "${opts.tag}" --plobi-home "${opts.plobiHome}" --dir "${agentDir}" >> "$PLOBI_LOG" 2>&1`
    )
    lines.push(`  git -C "${agentDir}" branch -f main "refs/tags/${opts.tag}" >> "$PLOBI_LOG" 2>&1`)
    lines.push(`  git -C "${agentDir}" checkout main >> "$PLOBI_LOG" 2>&1`)
    lines.push(`fi`)
  }

  lines.push(`${mark} --- 3) start the app again ---`)

  if (isWindows) {
    lines.push('echo ===== helper done at %DATE% %TIME%, starting the app ===== >> "%PLOBI_LOG%"')
    lines.push(`start "" "${opts.appPath}"`)
    lines.push('endlocal')
  } else if (isMac) {
    // `open` on the BUNDLE: the binary path inside it is not what LaunchServices
    // (or Gatekeeper) wants, and a replaced bundle needs to be launched as an app.
    lines.push(`open "${appBundle}"`)
  } else {
    lines.push(`"${opts.appPath}" >/dev/null 2>&1 &`)
  }

  const helperPath = path.join(os.tmpdir(), `plobi-desktop-update-${Date.now()}.${isWindows ? 'cmd' : 'sh'}`)
  // 换行必须按**helper 将要运行的那个平台**来定，不能一律 `\n`：
  // cmd.exe 是按 CRLF 切行的解析器，喂它一份纯 LF 的批处理时，它会把
  // `set "PLOBI_LOG=..."` 和紧随其后的中文 rem 注释读成同一行残片，
  // 于是变量设不上、后续每一条 `>> "%PLOBI_LOG%"` 都变成一个不存在的
  // 命令名——脚本"跑"了，安装器却一次也没被调用，日志里连心跳都没有。
  // （0.3.5 → 0.3.5 那次「下载完成后卡在安装」就是这么来的。）
  // POSIX 的 .sh 由 sh 解析，CRLF 反而会让 shebang 和变量名带 \r，维持 `\n`。
  const eol = isWindows ? '\r\n' : '\n'
  fs.writeFileSync(helperPath, lines.join(eol) + eol, 'utf8')

  return helperPath
}

/**
 * Run the helper detached: it must outlive this app.
 *
 * Returns the helper's pid so the caller can write the "an update is running"
 * marker -- the next launch waits for that pid to be gone before it starts.
 */
export function spawnUpdateHelper(helperPath: string): number | null {
  const isWindows = process.platform === 'win32'

  // Windows 上**不能** detached：DETACHED_PROCESS 给 helper 的是「没有控制台」，
  // 于是它内部那条 powershell 只能自己新分配一块**可见**控制台——用户看到的
  // 那块黑窗正是它，里面滚动的是 install.ps1 的 Write-Host 输出。
  // CREATE_NO_WINDOW 给 helper 一块**无窗口**控制台，powershell 继承同一块，
  // 全程无窗；活过父进程退出靠 stdio: 'ignore' + child.unref()，与窗口无关。
  // 收口说明见 winspawn.ts。
  const child = spawn(isWindows ? 'cmd.exe' : 'sh', isWindows ? ['/c', helperPath] : [helperPath], {
    ...windowlessLaunchOptions(),
    stdio: 'ignore'
  })

  child.unref()

  return child.pid ?? null
}
