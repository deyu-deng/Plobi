#!/usr/bin/env node
/**
 * Zero-dependency MCP stdio smoke test.
 *
 * Scans `plugins/<name>/plugin.json` for `mcp.transport === "stdio"`, spawns each
 * declared server in an isolated temporary PLOBI_HOME/PLOBI_PLUGIN_DATA_DIR, runs:
 *   initialize -> notifications/initialized -> tools/list
 * and verifies each server responds with a non-empty `result.tools` array.
 */

import { spawn } from 'node:child_process'
import { mkdtempSync, readdirSync, readFileSync, rmSync, existsSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import readline from 'node:readline'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const repoRoot = path.resolve(__dirname, '..', '..', '..')
const bundledManifestPath = path.join(repoRoot, 'infra', 'bundled-plugins.json')

function dirHasPluginManifests(dir) {
  if (!dir || !existsSync(dir)) return false
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.name.startsWith('.') || entry.name === '__pycache__') continue
    const p = path.join(dir, entry.name)
    if (existsSync(path.join(p, 'plugin.json')) || existsSync(path.join(p, 'manifest.json'))) {
      return true
    }
  }
  return false
}

const pluginsDirCandidates = [
  process.env.PLOBI_PLUGINS_DIR ? path.resolve(process.env.PLOBI_PLUGINS_DIR) : null,
  path.join(repoRoot, 'plugins'),
  path.join(repoRoot, 'build', 'bundled-plugins'),
  path.resolve(repoRoot, '..', 'Plobi-Plugins', 'plugins')
].filter(Boolean)

const pluginsDir = pluginsDirCandidates.find(dirHasPluginManifests) ?? path.join(repoRoot, 'plugins')
const bundledPluginNames = existsSync(bundledManifestPath)
  ? new Set(JSON.parse(readFileSync(bundledManifestPath, 'utf8')).plugins ?? [])
  : null
const REQUEST_TIMEOUT_MS = 10_000

function discoverStdioServers() {
  if (!existsSync(pluginsDir)) return []
  const servers = []
  for (const entry of readdirSync(pluginsDir, { withFileTypes: true }).sort((a, b) =>
    a.name.localeCompare(b.name)
  )) {
    if (!entry.isDirectory()) continue
    if (bundledPluginNames && !bundledPluginNames.has(entry.name)) continue
    const pluginDir = path.join(pluginsDir, entry.name)
    const manifestPath = path.join(pluginDir, 'plugin.json')
    if (!existsSync(manifestPath)) continue

    let manifest
    try {
      manifest = JSON.parse(readFileSync(manifestPath, 'utf8'))
    } catch (err) {
      throw new Error(`Invalid JSON in ${path.relative(repoRoot, manifestPath)}: ${err.message}`)
    }

    const mcp = manifest?.mcp
    if (!mcp || mcp.transport !== 'stdio') continue
    if (!mcp.command || !Array.isArray(mcp.args)) {
      throw new Error(`Invalid mcp stdio config in ${entry.name}/plugin.json`)
    }
    servers.push({
      name: manifest.name || entry.name,
      dir: pluginDir,
      command: mcp.command,
      args: mcp.args
    })
  }
  return servers
}

function resolveCommand(command) {
  if (command !== 'plobi') return command
  const binName = process.platform === 'win32' ? 'plobi.exe' : 'plobi'
  for (const profile of ['debug', 'release']) {
    const candidate = path.join(repoRoot, 'target', profile, binName)
    if (existsSync(candidate)) return candidate
  }
  return command
}

async function smokeTestServer(server) {
  const tmpHome = mkdtempSync(path.join(os.tmpdir(), `plobi-mcp-smoke-${server.name}-`))
  const tmpData = path.join(tmpHome, 'data', server.name)
  const isWin = process.platform === 'win32'
  const resolvedCommand = resolveCommand(server.command)

  const child = spawn(resolvedCommand, server.args, {
    cwd: server.dir,
    stdio: ['pipe', 'pipe', 'pipe'],
    shell: isWin && (server.command === 'node' || server.command === 'npx'),
    env: {
      ...process.env,
      PLOBI_HOME: tmpHome,
      PLOBI_PLUGIN_DATA_DIR: tmpData
    }
  })

  let stderr = ''
  child.stderr.on('data', (chunk) => {
    stderr += chunk.toString()
  })

  const pending = new Map()
  const rl = readline.createInterface({ input: child.stdout, crlfDelay: Infinity })

  const rejectAll = (err) => {
    for (const { reject, timer } of pending.values()) {
      clearTimeout(timer)
      reject(err)
    }
    pending.clear()
  }

  rl.on('line', (line) => {
    const trimmed = line.trim()
    if (!trimmed) return
    let msg
    try {
      msg = JSON.parse(trimmed)
    } catch {
      return
    }
    if (msg.id != null && pending.has(msg.id)) {
      const { resolve, reject, timer } = pending.get(msg.id)
      clearTimeout(timer)
      pending.delete(msg.id)
      if (msg.error) {
        reject(new Error(`JSON-RPC error ${msg.error.code}: ${msg.error.message}`))
      } else {
        resolve(msg.result)
      }
    }
  })

  child.once('error', (err) => rejectAll(err))
  child.once('exit', (code, signal) => {
    if (pending.size > 0) {
      rejectAll(
        new Error(
          `Process exited early (code=${code}, signal=${signal})${stderr.trim() ? `: ${stderr.trim()}` : ''}`
        )
      )
    }
  })

  const sendRequest = (id, method, params = {}) =>
    new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id)
        reject(
          new Error(
            `Timed out after ${REQUEST_TIMEOUT_MS}ms waiting for ${method}${stderr.trim() ? ` (stderr: ${stderr.trim()})` : ''}`
          )
        )
      }, REQUEST_TIMEOUT_MS)
      pending.set(id, { resolve, reject, timer })
      child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n')
    })

  const sendNotification = (method, params = {}) => {
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method, params }) + '\n')
  }

  try {
    const init = await sendRequest(1, 'initialize', {
      protocolVersion: '2024-11-05',
      capabilities: {},
      clientInfo: { name: 'plobi-mcp-smoke', version: '1.0.0' }
    })
    sendNotification('notifications/initialized', {})
    const listed = await sendRequest(2, 'tools/list', {})
    const tools = listed?.tools
    if (!Array.isArray(tools) || tools.length === 0) {
      throw new Error(`Expected non-empty tools list, got: ${JSON.stringify(listed)}`)
    }
    const serverName = init?.serverInfo?.name || server.name
    const toolNames = tools.map((t) => t.name).join(', ')
    return { name: server.name, serverName, count: tools.length, toolNames }
  } finally {
    rl.close()
    try {
      child.stdin.end()
    } catch {
      // ignore
    }
    if (!child.killed) {
      child.kill('SIGTERM')
    }
    rmSync(tmpHome, { recursive: true, force: true })
  }
}

async function main() {
  const servers = discoverStdioServers()
  if (servers.length === 0) {
    console.error('RED — No stdio MCP servers found under plugins/*/plugin.json')
    process.exit(1)
  }

  let failed = 0
  for (const server of servers) {
    try {
      const res = await smokeTestServer(server)
      console.log(`PASS  ${res.name} (${res.serverName}) — ${res.count} tools: ${res.toolNames}`)
    } catch (err) {
      failed += 1
      console.error(`FAIL  ${server.name} (${server.command} ${server.args.join(' ')}) — ${err.message}`)
    }
  }

  if (failed > 0) {
    console.error(`\nRED — ${failed}/${servers.length} stdio MCP smoke test(s) failed`)
    process.exit(1)
  }
  console.log(`\nGREEN — ${servers.length}/${servers.length} stdio MCP servers initialized and listed tools`)
}

main().catch((err) => {
  console.error(`RED — ${err.message}`)
  process.exit(1)
})
