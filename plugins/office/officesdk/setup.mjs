#!/usr/bin/env node
/**
 * Optional local installer for OfficeSDK Community Edition inside `plugins/office/.officesdk/`.
 * Keeps proprietary runtime binaries out of the open-source Plobi repository.
 *
 * Usage:
 *   node plugins/office/officesdk/setup.mjs --check
 *   node plugins/office/officesdk/setup.mjs [--target aarch64-apple-darwin] [--dir ./path]
 */
import { execFileSync } from 'node:child_process'
import { mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  DEFAULT_OFFICESDK_VERSION,
  currentTargetTriple,
  resolveInstalledOfficeSdk
} from './runtime-client.mjs'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const args = process.argv.slice(2)

function getFlag(name, fallback = null) {
  const idx = args.indexOf(name)
  if (idx === -1) return fallback
  return args[idx + 1] ?? fallback
}

const checkOnly = args.includes('--check')
const sdkDir = path.resolve(getFlag('--dir', path.join(__dirname, '..', '.officesdk')))
const target = getFlag('--target', currentTargetTriple())
const version = getFlag('--version', DEFAULT_OFFICESDK_VERSION)

const status = resolveInstalledOfficeSdk(sdkDir)
if (checkOnly) {
  console.log(JSON.stringify({ ...status, expectedVersion: version }, null, 2))
  process.exit(status.available ? 0 : 1)
}

mkdirSync(sdkDir, { recursive: true })
const pkgJsonPath = path.join(sdkDir, 'package.json')
if (!existsSync(pkgJsonPath)) {
  writeFileSync(
    pkgJsonPath,
    JSON.stringify(
      {
        name: 'plobi-office-sdk-local',
        private: true,
        type: 'module',
        description: 'Local user-installed OfficeSDK Community Edition assets (gitignored).'
      },
      null,
      2
    ) + '\n',
    'utf8'
  )
}

const isWin = process.platform === 'win32'
const npmCmd = isWin ? 'npm.cmd' : 'npm'
const npxCmd = isWin ? 'npx.cmd' : 'npx'

console.log(`Installing @officesdk/officesdk-core-editor@${version} into ${sdkDir}...`)
execFileSync(npmCmd, ['install', '--no-audit', '--no-fund', `@officesdk/officesdk-core-editor@${version}`], {
  cwd: sdkDir,
  stdio: 'inherit',
  shell: isWin
})

const outDir = path.join(sdkDir, 'vendor', 'kit')
mkdirSync(outDir, { recursive: true })
console.log(`Fetching OfficeSDK runtime for target ${target}...`)
execFileSync(npxCmd, ['offline-kit', 'fetch', '--target', target, '--out', outDir], {
  cwd: sdkDir,
  stdio: 'inherit',
  shell: isWin
})

const finalStatus = resolveInstalledOfficeSdk(sdkDir)
if (finalStatus.editorPkgPath && existsSync(finalStatus.editorPkgPath)) {
  const pkg = JSON.parse(readFileSync(finalStatus.editorPkgPath, 'utf8'))
  console.log(`Installed @officesdk/officesdk-core-editor@${pkg.version} (${finalStatus.target})`)
}
console.log(JSON.stringify(finalStatus, null, 2))
