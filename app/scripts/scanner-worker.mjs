#!/usr/bin/env node
import { spawnSync } from 'node:child_process'
import { chownSync, chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { parseDockerPsOutput, parseManifest, parseSsOutput } from './lib/scan.mjs'
import { handleDiagRequest } from './lib/netdiag-worker.mjs'
import { handleSmartRequest } from './lib/monitor-worker.mjs'
import { handleStorageRequest } from './lib/storage-worker.mjs'
import { analyzeDirectoryFast } from './lib/storage-fast-scan.mjs'

const DATA_DIR = process.env.PORT_RELAY_SCANNER_DIR || process.env.TRIM_PKGVAR || '/var/apps/fn-port-relay/var'
const DATA_FILE = process.env.PORT_RELAY_SCANNER_DATA || path.join(DATA_DIR, 'scanner_data.json')
const TRIGGER_FILE = process.env.PORT_RELAY_SCANNER_TRIGGER || path.join(DATA_DIR, 'scanner_trigger')
const DIAG_REQUEST_FILE = process.env.PORT_RELAY_DIAG_REQUEST || path.join(DATA_DIR, 'netdiag_request.json')
const DIAG_RESULT_FILE = process.env.PORT_RELAY_DIAG_RESULT || path.join(DATA_DIR, 'netdiag_result.json')
const MONITOR_REQUEST_FILE = process.env.PORT_RELAY_MONITOR_REQUEST || path.join(DATA_DIR, 'monitor_request.json')
const MONITOR_RESULT_FILE = process.env.PORT_RELAY_MONITOR_RESULT || path.join(DATA_DIR, 'monitor_result.json')
const STORAGE_REQUEST_FILE = process.env.PORT_RELAY_STORAGE_REQUEST || path.join(DATA_DIR, 'storage_request.json')
const STORAGE_RESULT_FILE = process.env.PORT_RELAY_STORAGE_RESULT || path.join(DATA_DIR, 'storage_result.json')
const STORAGE_PROGRESS_FILE = process.env.PORT_RELAY_STORAGE_PROGRESS || path.join(DATA_DIR, 'storage_progress.json')
const STORAGE_CANCEL_FILE = process.env.PORT_RELAY_STORAGE_CANCEL || path.join(DATA_DIR, 'storage_cancel.json')
const POLL_MS = Number(process.env.PORT_RELAY_SCANNER_POLL_MS) || 2000
const SCANNER_GID = Number.parseInt(process.env.PORT_RELAY_SCANNER_GID || '', 10)

function stamp() {
  return new Date().toISOString()
}

function run(command, args) {
  try {
    const result = spawnSync(command, args, {
      encoding: 'utf8',
      timeout: 5000,
      maxBuffer: 4 * 1024 * 1024,
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    if (result.error || result.status !== 0) return ''
    return result.stdout || ''
  } catch {
    return ''
  }
}

function collectApps() {
  const apps = {}
  let entries = []
  try {
    entries = readdirSync('/var/apps', { withFileTypes: true })
  } catch {
    return apps
  }
  for (const entry of entries) {
    if (!entry.isDirectory() || entry.name.startsWith('.')) continue
    const manifestFile = path.join('/var/apps', entry.name, 'manifest')
    if (!existsSync(manifestFile)) continue
    try {
      const info = parseManifest(readFileSync(manifestFile, 'utf8'), entry.name)
      const appname = info.appname || entry.name
      const iconFile = ['ICON.PNG', 'ICON_256.PNG'].map(name => path.join('/var/apps', entry.name, name)).find(existsSync) || null
      apps[appname] = { ...info, appname, icon: iconFile }
    } catch {
      // Ignore an unreadable app manifest; the remaining ports still scan.
    }
  }
  return apps
}

function collectDocker() {
  const output = run('docker', ['ps', '--no-trunc', '--format', '{{.ID}}|{{.Names}}|{{.Image}}|{{.Status}}|{{.Ports}}'])
  return parseDockerPsOutput(output)
}

function collectProcData(ports) {
  const procData = {}
  for (const port of ports) {
    if (!port.pid) continue
    const key = String(port.pid)
    if (procData[key]) continue
    const info = { cmdline: '', cgroup: '' }
    try {
      info.cmdline = readFileSync(`/proc/${port.pid}/cmdline`, 'utf8').replace(/\0/g, ' ').trim()
    } catch {}
    try {
      info.cgroup = readFileSync(`/proc/${port.pid}/cgroup`, 'utf8').trim()
    } catch {}
    procData[key] = info
  }
  return procData
}

function collectPorts() {
  const output = run('ss', ['-ltnp'])
  const ports = parseSsOutput(output)
    .filter(port => ![5666, 5667].includes(port.port))
  const seen = new Set()
  return ports.filter(port => {
    const key = `${port.addr}:${port.port}:${port.pid || 0}`
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
}

function writeAtomic(target, text) {
  const temporary = `${target}.${process.pid}.tmp`
  writeFileSync(temporary, text, { mode: 0o640 })
  chmodSync(temporary, 0o640)
  if (process.getuid?.() === 0 && Number.isInteger(SCANNER_GID) && SCANNER_GID > 0) {
    chownSync(temporary, 0, SCANNER_GID)
  } else {
    chmodSync(temporary, 0o644)
  }
  renameSync(temporary, target)
}

function collect() {
  const ports = collectPorts()
  const fnosApps = collectApps()
  const dockerContainers = collectDocker()
  const procData = collectProcData(ports)
  return {
    version: 1,
    scan_ts: Date.now(),
    scan_time: stamp(),
    ports,
    proc_data: procData,
    fnos_apps: fnosApps,
    docker_containers: dockerContainers,
  }
}

function scanAndStore() {
  const started = Date.now()
  const data = collect()
  mkdirSync(path.dirname(DATA_FILE), { recursive: true, mode: 0o700 })
  writeAtomic(DATA_FILE, `${JSON.stringify(data, null, 2)}\n`)
  if (existsSync(TRIGGER_FILE)) {
    try {
      unlinkSync(TRIGGER_FILE)
    } catch {}
  }
  console.log(`[${stamp()}] scan complete: ${data.ports.length} ports, ${Object.keys(data.fnos_apps).length} apps, ${data.docker_containers.length} containers (${Date.now() - started}ms)`)
  return data
}

mkdirSync(DATA_DIR, { recursive: true, mode: 0o700 })
if (process.argv.includes('--once') || process.env.PORT_RELAY_SCANNER_ONCE === '1') {
  scanAndStore()
  process.exit(0)
}

setInterval(() => {
  try {
    if (existsSync(TRIGGER_FILE)) {
      try {
        if (Date.now() - statSync(TRIGGER_FILE).mtimeMs < 8000) {
          scanAndStore()
        } else {
          unlinkSync(TRIGGER_FILE)
        }
      } catch {
        // Ignore a transient trigger file race.
      }
    }
  } catch (error) {
    console.error(`[${stamp()}] scan failed: ${error.message || error}`)
  }
}, POLL_MS)

let diagBusy = false
setInterval(() => {
  if (diagBusy || !existsSync(DIAG_REQUEST_FILE)) return
  diagBusy = true
  handleDiagRequest({
    requestFile: DIAG_REQUEST_FILE,
    resultFile: DIAG_RESULT_FILE,
    gid: Number.isInteger(SCANNER_GID) ? SCANNER_GID : 0,
  }).catch(error => {
    console.error(`[${stamp()}] netdiag failed: ${error.message || error}`)
  }).finally(() => {
    diagBusy = false
  })
}, 500)

let monitorBusy = false
setInterval(() => {
  if (monitorBusy || !existsSync(MONITOR_REQUEST_FILE)) return
  monitorBusy = true
  handleSmartRequest({
    requestFile: MONITOR_REQUEST_FILE,
    resultFile: MONITOR_RESULT_FILE,
    gid: Number.isInteger(SCANNER_GID) ? SCANNER_GID : 0,
  }).catch(error => {
    console.error(`[${stamp()}] monitor probe failed: ${error.message || error}`)
  }).finally(() => {
    monitorBusy = false
  })
}, 500)

let storageBusy = false
setInterval(() => {
  if (storageBusy || !existsSync(STORAGE_REQUEST_FILE)) return
  storageBusy = true
  handleStorageRequest({
    requestFile: STORAGE_REQUEST_FILE,
    resultFile: STORAGE_RESULT_FILE,
    progressFile: STORAGE_PROGRESS_FILE,
    cancelFile: STORAGE_CANCEL_FILE,
    gid: Number.isInteger(SCANNER_GID) ? SCANNER_GID : 0,
    deps: { analyzeDirectory: analyzeDirectoryFast },
  }).catch(error => {
    console.error(`[${stamp()}] storage analysis failed: ${error.message || error}`)
  }).finally(() => {
    storageBusy = false
  })
}, 500)

process.once('SIGTERM', () => process.exit(0))
process.once('SIGINT', () => process.exit(0))
