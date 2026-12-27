#!/usr/bin/env node
/**
 * Run Office plugin unit tests regardless of whether plugins live locally,
 * in `build/bundled-plugins`, in `PLOBI_PLUGINS_DIR`, or in `../Plobi-Plugins/plugins`.
 */

import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const repoRoot = path.resolve(__dirname, '..', '..', '..')

const candidates = [
  process.env.PLOBI_PLUGINS_DIR ? path.resolve(process.env.PLOBI_PLUGINS_DIR) : null,
  path.join(repoRoot, 'plugins'),
  path.join(repoRoot, 'build', 'bundled-plugins'),
  path.resolve(repoRoot, '..', 'Plobi-Plugins', 'plugins')
].filter(Boolean)

const officeDir = candidates
  .flatMap((root) => [path.join(root, 'Office'), path.join(root, 'office')])
  .find((dir) => existsSync(path.join(dir, 'server.test.mjs')))

if (!officeDir) {
  console.error(
    `ERROR: Could not locate office plugin tests. Checked: ${candidates.map((c) => path.join(c, 'office')).join(', ')}`
  )
  process.exit(1)
}

const testFiles = [
  path.join(officeDir, 'server.test.mjs'),
  path.join(officeDir, 'officesdk', 'runtime-client.test.mjs')
]

const res = spawnSync(process.execPath, ['--test', ...testFiles], {
  stdio: 'inherit'
})

if (res.error) {
  console.error(`ERROR: ${res.error.message}`)
  process.exit(1)
}

process.exit(res.status ?? 1)
