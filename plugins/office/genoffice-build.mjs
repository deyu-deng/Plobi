#!/usr/bin/env node
/**
 * Reproducible build script for `plugins/office`'s embedded GenOffice engine.
 *
 * Bundles `@genoffice/pptx-engine`, `@genoffice/pptx-render`, and
 * `@genoffice/docx-engine` from `plugins/office/.genoffice/src` into a single
 * self-contained Node CJS module at `plugins/office/.genoffice/dist/engine.cjs`
 * (zero Electron binary required).
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const srcRoot = path.join(__dirname, '.genoffice', 'src')
const entryFile = path.join(__dirname, 'genoffice-engine-entry.mjs')
const outDir = path.join(__dirname, '.genoffice', 'dist')
const outFile = path.join(outDir, 'engine.cjs')

if (!fs.existsSync(path.join(srcRoot, 'package.json'))) {
  console.error(`[genoffice-build] Missing GenOffice source at ${srcRoot}`)
  console.error('Clone it first: git clone --depth 1 https://github.com/genspark-ai/genoffice.git plugins/office/.genoffice/src')
  process.exit(1)
}

const require = createRequire(path.join(srcRoot, 'package.json'))
const esbuild = require('esbuild')

fs.mkdirSync(outDir, { recursive: true })

const start = Date.now()
await esbuild.build({
  entryPoints: [entryFile],
  bundle: true,
  platform: 'node',
  target: 'node20',
  format: 'cjs',
  outfile: outFile,
  sourcemap: false,
  logLevel: 'info',
  // Keep Node built-ins external; everything else (jszip, fast-xml-parser, opentype.js, etc.) bundled in.
  external: ['node:*'],
  alias: {
    '@genoffice/pptx-engine/table-grid': path.join(srcRoot, 'packages/pptx-engine/src/table-grid.ts'),
    '@genoffice/pptx-engine/identity': path.join(srcRoot, 'packages/pptx-engine/src/identity.ts'),
    '@genoffice/pptx-engine/background-promote': path.join(srcRoot, 'packages/pptx-engine/src/background-promote.ts'),
    '@genoffice/pptx-engine/chart-subkind': path.join(srcRoot, 'packages/pptx-engine/src/chart-subkind.ts'),
    '@genoffice/pptx-engine/custgeom': path.join(srcRoot, 'packages/pptx-engine/src/custgeom.ts'),
    '@genoffice/pptx-engine/chart-workbook': path.join(srcRoot, 'packages/pptx-engine/src/chart-workbook.ts'),
    '@genoffice/pptx-engine/chartex-build': path.join(srcRoot, 'packages/pptx-engine/src/chartex-build.ts'),
    '@genoffice/pptx-engine/dgm-hier': path.join(srcRoot, 'packages/pptx-engine/src/dgm-hier.ts'),
    '@genoffice/pptx-engine/dgm-parts': path.join(srcRoot, 'packages/pptx-engine/src/dgm-parts.ts'),
    '@genoffice/pptx-engine/model3d': path.join(srcRoot, 'packages/pptx-engine/src/model3d.ts'),
    '@genoffice/pptx-engine/named-action': path.join(srcRoot, 'packages/pptx-engine/src/named-action.ts'),
    '@genoffice/pptx-engine/transition-kinds': path.join(srcRoot, 'packages/pptx-engine/src/transition-kinds.ts'),
    '@genoffice/pptx-engine/anim-presets': path.join(srcRoot, 'packages/pptx-engine/src/anim-presets.ts'),
    '@genoffice/pptx-engine/anim-behaviors': path.join(srcRoot, 'packages/pptx-engine/src/anim-behaviors.ts'),
    '@genoffice/pptx-engine': path.join(srcRoot, 'packages/pptx-engine/src/index.ts'),
    '@genoffice/pptx-render': path.join(srcRoot, 'packages/pptx-render/src/index.ts'),
    '@genoffice/docx-engine': path.join(srcRoot, 'packages/docx-engine/src/index.ts'),
    '@genoffice/zip-gate': path.join(srcRoot, 'packages/zip-gate/src/index.ts'),
    '@genoffice/agent-core/redact-range': path.join(srcRoot, 'packages/agent-core/src/redact-range.ts'),
    '@genoffice/agent-core': path.join(srcRoot, 'packages/agent-core/src/index.ts'),
  },
})

const stat = fs.statSync(outFile)
console.log(
  `[genoffice-build] Built ${path.relative(__dirname, outFile)} (${(stat.size / (1024 * 1024)).toFixed(2)} MB) in ${Date.now() - start} ms`
)
