import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, it } from 'node:test'

import { type AlignInputs, launchBackendAlign } from './backend-align'

function tree(dir: string, content: string) {
  const serverPath = path.join(dir, 'tui_gateway', 'server.py')
  fs.mkdirSync(path.dirname(serverPath), { recursive: true })
  fs.writeFileSync(serverPath, content)
  fs.mkdirSync(path.join(dir, 'scripts'), { recursive: true })
  fs.writeFileSync(path.join(dir, 'scripts', 'install.ps1'), '# installer stub\n')
}

describe('launchBackendAlign', () => {
  let root: string
  let bundled: string
  let agent: string
  let marker: string
  let spawns: Array<[string, string[]]>

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'plobi-align-'))
    bundled = path.join(root, 'resources', 'backend')
    agent = path.join(root, 'agent')
    marker = path.join(agent, '.plobi-bootstrap-complete')
    spawns = []
  })

  afterEach(() => {
    fs.rmSync(root, { recursive: true, force: true })
  })

  function inputs(): AlignInputs {
    return {
      bundledBackend: bundled,
      agentDir: agent,
      bootstrapMarker: marker,
      platform: 'win32',
      spawn: (cmd, args) => spawns.push([cmd, args])
    }
  }

  it('does nothing when the two trees are byte-identical', async () => {
    tree(bundled, '_pool = fixed\n')
    tree(agent, '_pool = fixed\n')
    fs.writeFileSync(marker, 'ok')

    const out = await launchBackendAlign(inputs())

    assert.equal(out.skipped, true)
    assert.equal(out.reason, 'already-aligned')
    assert.equal(out.aligned, false)
    assert.equal(spawns.length, 0)
  })

  it('launches a repository-stage align once when the trees drift', async () => {
    tree(bundled, '_pool = fixed\n')
    tree(agent, '_pool = concurrent.futures.ThreadPoolExecutor()\n')
    fs.writeFileSync(marker, 'ok')

    const logs: string[] = []
    const out = await launchBackendAlign(inputs(), line => logs.push(line))

    assert.equal(out.skipped, false)
    assert.equal(out.launched, true)
    assert.equal(out.aligned, true)
    assert.notEqual(out.hashes?.bundled, out.hashes?.live)
    assert.equal(spawns.length, 1)

    const [cmd, args] = spawns[0]
    assert.equal(cmd, 'powershell.exe')
    assert.ok(args.includes('-Stage'))
    assert.ok(args.includes('repository'))
    assert.ok(args.includes('-BundleDir'))
    assert.ok(args.includes(bundled))
    assert.ok(args.includes('-InstallDir'))
    assert.ok(args.includes(agent))
    assert.match(logs.join('\n'), /\[backend-align\]/)
  })

  it('skips a source checkout (no bundled backend) even if the live tree differs', async () => {
    tree(agent, 'old\n')
    fs.writeFileSync(marker, 'ok')

    const out = await launchBackendAlign({ ...inputs(), bundledBackend: null })

    assert.equal(out.skipped, true)
    assert.equal(out.reason, 'no-bundled-backend')
    assert.equal(spawns.length, 0)
  })

  // 2026-12-11：marker 缺失不再挡对齐。`-Stage repository` 从来就不写 marker
  // （finalize 阶段才写），旧逻辑在这里直接放弃纠偏，于是两棵树漂移的机器
  // 永远没有机会自愈 —— 0.3.6 现场就是 marker 缺失 + 源码没换新。
  it('still aligns when the bootstrap marker is missing (it only gates diagnostics)', async () => {
    tree(bundled, 'new\n')
    tree(agent, 'old\n')

    const logs: string[] = []
    const out = await launchBackendAlign(inputs(), line => logs.push(line))

    assert.equal(out.skipped, false)
    assert.equal(out.aligned, true)
    assert.equal(spawns.length, 1)
    assert.match(logs.join('\n'), /bootstrap marker missing/)
  })

  it('skips when the sentinel is missing from the live tree', async () => {
    tree(bundled, 'new\n')
    fs.mkdirSync(path.join(agent, 'scripts'), { recursive: true })
    fs.writeFileSync(marker, 'ok')

    const out = await launchBackendAlign(inputs())

    assert.equal(out.skipped, true)
    assert.equal(out.reason, 'no-live-backend')
    assert.equal(spawns.length, 0)
  })
})
