import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import {
  buildPinArgs,
  buildPosixPinArgs,
  cachedScriptPath,
  hasExistingGitCheckout,
  installedAgentInstallScript,
  resolveBundledBackend,
  resolveInstallScript,
  runBootstrap,
  summarizeScriptFailure
} from './bootstrap-runner'

const SCRIPT_NAME = process.platform === 'win32' ? 'install.ps1' : 'install.sh'

function mkTmpHome() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'plobi-bootstrap-test-'))
}

test('runBootstrap bails immediately when the signal is already aborted', async () => {
  const controller = new AbortController()
  controller.abort()

  const events = []

  const result = await runBootstrap({
    installStamp: null,
    activeRoot: '/tmp/plobi-runner-test',
    sourceRepoRoot: null,
    plobiHome: '/tmp/plobi-runner-test',
    logRoot: '/tmp/plobi-runner-test',
    onEvent: ev => events.push(ev),
    abortSignal: controller.signal
  })

  // Cancelled before any install script is spawned.
  assert.deepEqual(result, { ok: false, cancelled: true })
  assert.ok(
    events.some(ev => ev.type === 'failed' && /cancelled/i.test(ev.error)),
    'should emit a cancelled failure event'
  )
})

test('installedAgentInstallScript resolves the installer in the agent checkout', () => {
  const home = mkTmpHome()

  try {
    assert.equal(installedAgentInstallScript(home), null, 'absent before the checkout exists')

    const scriptsDir = path.join(home, 'plobi-agent', 'scripts')
    fs.mkdirSync(scriptsDir, { recursive: true })
    const scriptPath = path.join(scriptsDir, SCRIPT_NAME)
    fs.writeFileSync(scriptPath, '#!/bin/sh\necho hi\n')

    assert.equal(installedAgentInstallScript(home), scriptPath)
    assert.equal(installedAgentInstallScript(null), null, 'null home -> null')
  } finally {
    fs.rmSync(home, { recursive: true, force: true })
  }
})

test('existing checkout detection requires git metadata', () => {
  const home = mkTmpHome()

  try {
    const activeRoot = path.join(home, 'plobi-agent')
    assert.equal(hasExistingGitCheckout(activeRoot), false)

    fs.mkdirSync(path.join(activeRoot, '.git'), { recursive: true })
    assert.equal(hasExistingGitCheckout(activeRoot), true)
  } finally {
    fs.rmSync(home, { recursive: true, force: true })
  }
})

test('fresh bootstrap args include the packaged commit pin', () => {
  const installStamp = { commit: 'a'.repeat(40), branch: 'main' }

  assert.deepEqual(buildPinArgs(installStamp), ['-Commit', installStamp.commit, '-Branch', 'main'])
  assert.deepEqual(
    buildPosixPinArgs({
      installStamp,
      activeRoot: '/tmp/plobi-agent',
      plobiHome: '/tmp/plobi'
    }),
    [
      '--dir',
      '/tmp/plobi-agent',
      '--plobi-home',
      '/tmp/plobi',
      '--branch',
      'main',
      '--commit',
      installStamp.commit
    ]
  )
})

test('existing-checkout bootstrap args keep branch but skip the packaged commit pin', () => {
  const installStamp = { commit: 'a'.repeat(40), branch: 'main' }

  assert.deepEqual(buildPinArgs(installStamp, { pinCommit: false }), ['-Branch', 'main'])
  assert.deepEqual(
    buildPosixPinArgs({
      installStamp,
      activeRoot: '/tmp/plobi-agent',
      plobiHome: '/tmp/plobi',
      pinCommit: false
    }),
    ['--dir', '/tmp/plobi-agent', '--plobi-home', '/tmp/plobi', '--branch', 'main']
  )
})

test('resolveInstallScript prefers a cached script without touching the network', async () => {
  const home = mkTmpHome()

  try {
    const commit = 'a'.repeat(40)
    const cached = cachedScriptPath(home, commit)
    fs.mkdirSync(path.dirname(cached), { recursive: true })
    fs.writeFileSync(cached, '#!/bin/sh\necho cached\n')

    const logs = []

    const result = await resolveInstallScript({
      installStamp: { commit },
      sourceRepoRoot: null,
      plobiHome: home,
      emit: ev => logs.push(ev)
    })

    assert.equal(result.source, 'cache')
    assert.equal(result.path, cached)
  } finally {
    fs.rmSync(home, { recursive: true, force: true })
  }
})

test('resolveInstallScript falls back to the installed agent checkout on a 404', async () => {
  const home = mkTmpHome()

  try {
    const commit = 'a'.repeat(40)
    // Seed the installed agent checkout so the fallback has something to resolve.
    const scriptsDir = path.join(home, 'plobi-agent', 'scripts')
    fs.mkdirSync(scriptsDir, { recursive: true })
    const installed = path.join(scriptsDir, SCRIPT_NAME)
    fs.writeFileSync(installed, '#!/bin/sh\necho fallback\n')

    const logs = []

    const result = await resolveInstallScript({
      installStamp: { commit },
      sourceRepoRoot: null,
      plobiHome: home,
      emit: ev => logs.push(ev),
      // Simulate GitHub returning a 404 for the pinned commit.
      _download: async () => {
        throw new Error('Failed to download install.sh: HTTP 404')
      }
    })

    assert.equal(result.source, 'installed-agent')
    // It should have copied the installer into the bootstrap cache.
    assert.equal(result.path, cachedScriptPath(home, commit))
    assert.ok(fs.existsSync(result.path), 'fallback script copied into cache')
    assert.ok(
      logs.some(ev => /falling back to installed agent/.test(ev.line || '')),
      'emits a fallback log line'
    )
  } finally {
    fs.rmSync(home, { recursive: true, force: true })
  }
})

test('resolveInstallScript rethrows when the 404 fallback is unavailable', async () => {
  const home = mkTmpHome()

  try {
    const commit = 'a'.repeat(40)
    // No installed agent checkout seeded -> nothing to fall back to.
    await assert.rejects(
      resolveInstallScript({
        installStamp: { commit },
        sourceRepoRoot: null,
        plobiHome: home,
        emit: () => {},
        _download: async () => {
          throw new Error('Failed to download install.sh: HTTP 404')
        }
      }),
    )
  } finally {
    fs.rmSync(home, { recursive: true, force: true })
  }
})

test('resolveInstallScript refuses the network bootstrap for a local/dirty build stamp', async () => {
  // Defect B: a locally-built app stamped to an unpushed commit would 404 against
  // raw.githubusercontent.com and hand the user an HTTP error. It must fail fast
  // with actionable copy instead — and never call the downloader.
  const home = mkTmpHome()

  try {
    let downloaded = false

    for (const installStamp of [
      { commit: 'a'.repeat(40), source: 'local' },
      { commit: 'a'.repeat(40), dirty: true }
    ]) {
      await assert.rejects(
        resolveInstallScript({
          installStamp,
          sourceRepoRoot: null,
          plobiHome: home,
          emit: () => {},
          _download: async () => {
            downloaded = true
            throw new Error('downloader must not run for a local build')
          }
        }),
        /unpublished local checkout|~\/\.local\/bin\/plobi|Use local gateway/i
      )
    }

    assert.equal(downloaded, false, 'the network downloader is never invoked for a local build')
  } finally {
    fs.rmSync(home, { recursive: true, force: true })
  }
})

test('resolveInstallScript reuses an installed agent checkout for a local/dirty stamp', async () => {
  // Regression: a locally-built app (source:"local" / dirty:true) used to fail
  // unconditionally, even on a machine that already has a managed agent checkout
  // whose install.ps1 can drive bootstrap without the pinned commit being
  // reachable. That combination is exactly "rebuild the app, reinstall" — the
  // upgrade path — and it was bricking itself.
  const home = mkTmpHome()

  try {
    let downloaded = false
    const logs = []

    for (const installStamp of [
      { commit: 'a'.repeat(40), source: 'local' },
      { commit: 'a'.repeat(40), dirty: true }
    ]) {
      // A fresh machine has no checkout: still the actionable error.
      await assert.rejects(
        resolveInstallScript({
          installStamp,
          sourceRepoRoot: null,
          plobiHome: home,
          emit: () => {},
          _download: async () => {
            downloaded = true
            throw new Error('downloader must not run for a local build')
          }
        }),
        /unpublished local checkout|~\/\.local\/bin\/plobi|Use local gateway/i
      )

      // Seed the managed checkout, then the same stamp resolves to its installer.
      const scriptsDir = path.join(home, 'plobi-agent', 'scripts')
      fs.mkdirSync(scriptsDir, { recursive: true })
      fs.writeFileSync(path.join(scriptsDir, SCRIPT_NAME), '#!/bin/sh\necho reused\n')

      const result = await resolveInstallScript({
        installStamp,
        sourceRepoRoot: null,
        plobiHome: home,
        emit: ev => logs.push(ev),
        _download: async () => {
          downloaded = true
          throw new Error('downloader must not run for a local build')
        }
      })

      assert.equal(result.source, 'installed-agent')
      assert.equal(result.path, path.join(scriptsDir, SCRIPT_NAME))
      assert.equal(result.commit, installStamp.commit)
      assert.ok(
        logs.some(ev => /reusing installed agent/.test(ev.line || '')),
        'emits a reuse log line'
      )

      // Remove the checkout again so the next stamp starts from "no checkout".
      fs.rmSync(path.join(home, 'plobi-agent'), { recursive: true, force: true })
    }

    assert.equal(downloaded, false, 'the network downloader is never invoked for a local build')
  } finally {
    fs.rmSync(home, { recursive: true, force: true })
  }
})
test('resolveInstallScript still downloads for a genuine distributed (clean ci) stamp', async () => {
  // No-regression guard: only local/dirty stamps short-circuit. A clean CI build
  // keeps the existing download path.
  const home = mkTmpHome()

  try {
    let downloaded = false

    const result = await resolveInstallScript({
      installStamp: { commit: 'a'.repeat(40), source: 'ci' },
      sourceRepoRoot: null,
      plobiHome: home,
      emit: () => {},
      _download: async (_commit, dest) => {
        downloaded = true
        fs.mkdirSync(path.dirname(dest), { recursive: true })
        fs.writeFileSync(dest, '#!/bin/sh\necho ci\n')

        return dest
      }
    })

    assert.equal(downloaded, true, 'CI builds keep the network bootstrap path')
    assert.equal(result.source, 'download')
  } finally {
    fs.rmSync(home, { recursive: true, force: true })
  }
})

test('the bundled backend is found inside a packaged app', () => {
  const root = mkTmpHome()
  const backend = path.join(root, 'backend')
  fs.mkdirSync(path.join(backend, 'scripts'), { recursive: true })
  fs.writeFileSync(path.join(backend, 'scripts', 'install.ps1'), '# bundled\n')
  fs.mkdirSync(path.join(root, 'wheelhouse'), { recursive: true })

  const found = resolveBundledBackend(root)
  assert.ok(found, 'the packaged backend was not recognised')
  assert.equal(found!.bundleDir, backend)
  assert.equal(found!.wheelhouse, path.join(root, 'wheelhouse'))

  // No packaged installer => no bundle (dev builds, packages built before
  // the backend travelled inside).
  assert.equal(resolveBundledBackend(mkTmpHome()), null)
})

test('the pin args carry the bundle so the agent is installed from the package', () => {
  const args = buildPinArgs(
    { commit: 'abc1234', branch: 'main' },
    {
      pinCommit: false,
      bundle: { bundleDir: 'D:\\App\\resources\\backend', wheelhouse: 'D:\\App\\resources\\wheelhouse' }
    }
  )

  assert.deepEqual(args, [
    '-Branch',
    'main',
    '-BundleDir',
    'D:\\App\\resources\\backend',
    '-Wheelhouse',
    'D:\\App\\resources\\wheelhouse'
  ])
})

// ---------------------------------------------------------------------------
// 2026-11-18 装机现场：桌面日志里灌了六十多行 PowerShell 解析器输出（同一段
// 还打了两遍），读的人只想要一句「为什么」。这一族盯的就是那一句。
// ---------------------------------------------------------------------------

const POWERSHELL_PARSE_ERROR = [
  '所在位置 D:\\plobi\\resources\\backend\\scripts\\install.ps1:2689 字符: 17',
  '+         } catch {',
  '+                 ~',
  '表达式或语句中包含意外的“}”标记。',
  '    + CategoryInfo          : ParserError: (:) [], ParentContainsErrorRecordException',
  '    + FullyQualifiedErrorId : MissingEndCurlyBrace'
].join('\n')

test('summarizeScriptFailure: 解析错误压成一句人话，不带那一坨源码片段', () => {
  const summary = summarizeScriptFailure(POWERSHELL_PARSE_ERROR)

  assert.match(summary, /解析失败/)
  assert.doesNotMatch(summary, /install\.ps1:2689/)
  assert.doesNotMatch(summary, /FullyQualifiedErrorId/)
  assert.ok(summary.length < 60, `the summary must stay one short line, got ${summary.length} chars`)
})

test('summarizeScriptFailure: 别的错就留最后一行线索', () => {
  assert.equal(summarizeScriptFailure('第一行\n\n最后一行\n'), '最后一行')
  assert.equal(summarizeScriptFailure(''), '没有更多线索')
  assert.equal(summarizeScriptFailure('   \n  \n'), '没有更多线索')
})

test('summarizeScriptFailure: 太长的一行截断，不整段搬进错误消息', () => {
  const summary = summarizeScriptFailure('x'.repeat(400))

  assert.ok(summary.length <= 160, `expected a truncated line, got ${summary.length} chars`)
  assert.match(summary, /…$/)
})

test('安装器的 stderr 只进 run log，不灌进桌面日志', async () => {
  const home = mkTmpHome()
  const repo = path.join(home, 'repo')

  try {
    fs.mkdirSync(path.join(repo, 'scripts'), { recursive: true })

    // 假安装器：往 stderr 吐三行，然后失败。
    const script = process.platform === 'win32'
      ? ['[Console]::Error.WriteLine("boom line one")',
         '[Console]::Error.WriteLine("boom line two")',
         '[Console]::Error.WriteLine("boom line three")',
         'exit 1'].join('\n')
      : ['echo "boom line one" >&2',
         'echo "boom line two" >&2',
         'echo "boom line three" >&2',
         'exit 1'].join('\n')

    fs.writeFileSync(path.join(repo, 'scripts', SCRIPT_NAME), script)

    const events: any[] = []

    const result = await runBootstrap({
      installStamp: null,
      activeRoot: path.join(home, 'active'),
      sourceRepoRoot: repo,
      plobiHome: home,
      logRoot: path.join(home, 'logs'),
      onEvent: ev => events.push(ev),
      abortSignal: new AbortController().signal
    })

    assert.equal(result.ok, false)

    // stderr 那一段**不转发**：桌面日志不该被安装器的原始输出灌满。
    assert.equal(
      events.filter(ev => ev && ev.type === 'log' && ev.stream === 'stderr').length,
      0,
      'stderr lines must not be forwarded to the caller'
    )

    // 失败事件只带一句人话 ＋ run log 的路径。
    const failed = events.find(ev => ev && ev.type === 'failed')
    assert.ok(failed, 'a failed event is emitted')
    assert.match(failed.error, /完整日志：/)
    assert.ok(
      !/boom line one/.test(failed.error) && !/boom line two/.test(failed.error),
      `the failure message must not carry the raw dump: ${failed.error}`
    )

    // 那一坨还在 run log 里——要看细节的人去那儿看。
    const logDir = path.join(home, 'logs')
    const runLogs = fs.readdirSync(logDir).filter(name => name.startsWith('bootstrap-'))
    assert.ok(runLogs.length > 0, 'a run log was written')
    const body = fs.readFileSync(path.join(logDir, runLogs[0]), 'utf8')
    assert.match(body, /boom line one/)
    assert.match(body, /boom line three/)
  } finally {
    fs.rmSync(home, { recursive: true, force: true })
  }
})
