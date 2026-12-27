import { existsSync, readdirSync, readFileSync, statSync, statfsSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

export const MONITOR_LIMITS = Object.freeze({
  history1hMax: 360,
  history24hMax: 1440,
  bucket1hMs: 10_000,
  bucket24hMs: 60_000,
  topProcessCount: 10,
  maxInterfaces: 16,
  maxDisks: 16,
  smartCacheTtlMs: 5 * 60 * 1000,
  smartRequestTtlMs: 60_000,
  smartMaxDevices: 16,
  smartTimeoutMs: 8000,
  smartOverallTimeoutMs: 20_000,
  smartCacheFileVersion: 1,
})

export const MONITOR_THRESHOLDS = Object.freeze({
  cpuPercent: 90,
  memoryWarn: 85,
  memoryCritical: 95,
  cpuTempWarn: 80,
  cpuTempCritical: 90,
  diskTempWarn: 50,
  diskTempCritical: 60,
  diskUsageWarn: 80,
  diskUsageCritical: 90,
})

export const SMART_DEVICE_RE = /^(?:sd[a-z]|nvme\d+n\d+|mmcblk\d+)$/
export const SMART_KEY_ATTRIBUTE_NAMES = Object.freeze({
  reallocated: '重映射扇区',
  pending: '待映射扇区',
  uncorrectable: '不可纠正扇区',
  commandTimeout: '命令超时',
  airflowTemperatureC: '气流温度',
  percentageUsed: '寿命已用',
  mediaErrors: '介质错误',
  criticalWarning: '严重警告',
})

const LOCAL_FS_TYPES = new Set([
  'ext2', 'ext3', 'ext4', 'xfs', 'btrfs', 'f2fs', 'jfs', 'reiserfs', 'zfs',
  'ntfs', 'ntfs3', 'exfat', 'trimafs',
])

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value))
}

function round1(value) {
  return Number.isFinite(value) ? Math.round(value * 10) / 10 : null
}

function toInt(value) {
  const num = Number(value)
  return Number.isFinite(num) ? Math.round(num) : 0
}

function finiteOrNull(value) {
  if (value === null || value === undefined || value === '') return null
  const num = Number(value)
  return Number.isFinite(num) ? num : null
}

function readText(file) {
  try {
    return readFileSync(file, 'utf8')
  } catch {
    return null
  }
}

/* ------------------------------------------------------------------ CPU */

export function parseCpuStat(text) {
  const result = { total: null, cores: [] }
  for (const line of String(text || '').split(/\r?\n/)) {
    const match = line.match(/^cpu(\d*)\s+(.+)$/)
    if (!match) continue
    const numbers = match[2].trim().split(/\s+/).slice(0, 8).map(Number)
    const fields = Array.from({ length: 8 }, (_, index) => (Number.isFinite(numbers[index]) ? numbers[index] : 0))
    if (match[1] === '') result.total = fields
    else result.cores.push({ index: Number(match[1]), fields })
  }
  return result
}

function usageBetween(prevFields, curFields) {
  if (!prevFields || !curFields) return null
  const deltas = []
  for (let i = 0; i < 8; i++) {
    const delta = curFields[i] - prevFields[i]
    if (!Number.isFinite(delta) || delta < 0) return null
    deltas.push(delta)
  }
  const total = deltas.reduce((sum, value) => sum + value, 0)
  if (total <= 0) return null
  const idle = deltas[3] + deltas[4]
  return round1(clamp(((total - idle) / total) * 100, 0, 100))
}

export function cpuUsageBetween(prevStat, curStat) {
  if (!curStat || !curStat.total) return { usagePercent: null, perCore: [] }
  if (!prevStat || !prevStat.total) {
    return { usagePercent: null, perCore: curStat.cores.map(() => null) }
  }
  const prevCores = new Map((prevStat.cores || []).map(core => [core.index, core.fields]))
  return {
    usagePercent: usageBetween(prevStat.total, curStat.total),
    perCore: curStat.cores.map(core => usageBetween(prevCores.get(core.index), core.fields)),
  }
}

/* -------------------------------------------------------------- Memory */

export function parseMeminfo(text) {
  const values = {}
  for (const line of String(text || '').split(/\r?\n/)) {
    const match = line.match(/^([A-Za-z0-9_()]+):\s+(\d+)/)
    if (!match) continue
    values[match[1]] = Number(match[2]) * 1024
  }
  return values
}

export function computeMemory(text) {
  const info = parseMeminfo(text)
  const totalBytes = toInt(info.MemTotal)
  if (totalBytes <= 0) return null
  const freeBytes = toInt(info.MemFree)
  const buffersBytes = toInt(info.Buffers)
  const cachedBytes = toInt(info.Cached)
  const availableBytes = Number.isFinite(info.MemAvailable)
    ? toInt(info.MemAvailable)
    : Math.min(totalBytes, freeBytes + buffersBytes + cachedBytes)
  const usedBytes = Math.max(0, totalBytes - availableBytes)
  const swapTotalBytes = toInt(info.SwapTotal)
  const swapFreeBytes = toInt(info.SwapFree)
  const swapUsedBytes = Math.max(0, swapTotalBytes - swapFreeBytes)
  return {
    totalBytes,
    freeBytes,
    buffersBytes,
    cachedBytes,
    availableBytes,
    usedBytes,
    usedPercent: round1(clamp((usedBytes / totalBytes) * 100, 0, 100)),
    swapTotalBytes,
    swapFreeBytes,
    swapUsedBytes,
    swapUsedPercent: swapTotalBytes > 0 ? round1(clamp((swapUsedBytes / swapTotalBytes) * 100, 0, 100)) : 0,
  }
}

export function parseLoadavg(text) {
  const parts = String(text || '').trim().split(/\s+/)
  const load = parts.slice(0, 3).map(Number)
  const run = String(parts[3] || '').split('/')
  return {
    load: [0, 1, 2].map(index => (Number.isFinite(load[index]) ? round1(load[index]) : null)),
    running: Number.isFinite(Number(run[0])) ? Number(run[0]) : null,
    totalProcesses: Number.isFinite(Number(run[1])) ? Number(run[1]) : null,
  }
}

export function parseUptime(text) {
  const value = Number(String(text || '').trim().split(/\s+/)[0])
  return Number.isFinite(value) ? Math.floor(value) : null
}

/* ------------------------------------------------------------- Network */

export function parseProcNetDev(text) {
  const list = []
  for (const line of String(text || '').split(/\r?\n/)) {
    const colon = line.indexOf(':')
    if (colon < 0) continue
    const name = line.slice(0, colon).trim()
    if (!name || name === 'lo') continue
    const parts = line.slice(colon + 1).trim().split(/\s+/).map(Number)
    if (parts.length < 16 || parts.some(value => !Number.isFinite(value))) continue
    list.push({
      name,
      rxBytes: parts[0],
      rxPackets: parts[1],
      rxErrors: parts[2],
      rxDrops: parts[3],
      txBytes: parts[8],
      txPackets: parts[9],
      txErrors: parts[10],
      txDrops: parts[11],
    })
  }
  return list
}

export function parseProcRouteDefaultDev(text) {
  for (const line of String(text || '').split(/\r?\n/).slice(1)) {
    const cols = line.trim().split(/\s+/)
    if (cols.length < 8) continue
    if (cols[1] === '00000000' && cols[7] === '00000000' && cols[0]) return cols[0]
  }
  return null
}

export function computeNetworkRates(prevList, curList, deltaSeconds) {
  const prevMap = new Map((prevList || []).map(item => [item.name, item]))
  const delta = Number.isFinite(deltaSeconds) && deltaSeconds > 0 ? deltaSeconds : 0
  const result = []
  for (const item of curList || []) {
    const prev = prevMap.get(item.name)
    const rxDelta = prev && item.rxBytes >= prev.rxBytes ? item.rxBytes - prev.rxBytes : 0
    const txDelta = prev && item.txBytes >= prev.txBytes ? item.txBytes - prev.txBytes : 0
    result.push({
      ...item,
      rxBytesPerSec: delta > 0 ? Math.round(rxDelta / delta) : 0,
      txBytesPerSec: delta > 0 ? Math.round(txDelta / delta) : 0,
      rxBytesTotal: item.rxBytes,
      txBytesTotal: item.txBytes,
      rxErrors: item.rxErrors,
      txErrors: item.txErrors,
      dropped: item.rxDrops + item.txDrops,
    })
  }
  return result.sort((left, right) => (right.rxBytesPerSec + right.txBytesPerSec) - (left.rxBytesPerSec + left.txBytesPerSec))
}

/* --------------------------------------------------------- Filesystems */

export function parseProcMounts(text) {
  const entries = []
  const seen = new Set()
  for (const line of String(text || '').split(/\r?\n/)) {
    const cols = line.trim().split(/\s+/)
    if (cols.length < 3) continue
    const [device, mount, fsType] = cols
    if (!mount.startsWith('/') || mount === '/' && seen.has('/')) continue
    if (!LOCAL_FS_TYPES.has(fsType)) continue
    if (mount === '/boot' || mount === '/boot/efi') continue
    if (/^\/(proc|sys|dev|run)(\/|$)/.test(mount)) continue
    if (seen.has(mount)) continue
    seen.add(mount)
    entries.push({ device, mount, fsType })
  }
  return entries
}

function mountOrder(mount) {
  if (mount === '/') return 0
  const vol = mount.match(/^\/vol(\d+)$/)
  if (vol) return 100 + Number(vol[1])
  if (mount === '/fs') return 900
  return 1000
}

export function collectFilesystems({ mountsFile = '/proc/mounts', statfs = statfsSync } = {}) {
  const mountsText = readText(mountsFile)
  if (!mountsText) return []
  const list = []
  for (const entry of parseProcMounts(mountsText)) {
    let stats
    try {
      stats = statfs(entry.mount)
    } catch {
      continue
    }
    const blocks = Number(stats.blocks)
    const bsize = Number(stats.bsize)
    const bfree = Number(stats.bfree)
    const bavail = Number(stats.bavail)
    if (![blocks, bsize, bfree, bavail].every(Number.isFinite) || blocks <= 0 || bsize <= 0) continue
    const totalBytes = blocks * bsize
    const usedBytes = Math.max(0, (blocks - bfree) * bsize)
    const availableBytes = Math.max(0, bavail * bsize)
    const base = usedBytes + availableBytes
    list.push({
      mount: entry.mount,
      device: entry.device,
      fsType: entry.fsType,
      totalBytes,
      usedBytes,
      availableBytes,
      usedPercent: base > 0 ? round1(clamp((usedBytes / base) * 100, 0, 100)) : 0,
    })
  }
  return list.sort((left, right) => {
    const diff = mountOrder(left.mount) - mountOrder(right.mount)
    return diff !== 0 ? diff : left.mount.localeCompare(right.mount)
  })
}

/* -------------------------------------------------- Temperature / disks */

function readTrimmed(file) {
  const text = readText(file)
  return text === null ? null : text.trim()
}

function readNumber(file) {
  const text = readTrimmed(file)
  if (text === null || text === '') return null
  const value = Number(text)
  return Number.isFinite(value) ? value : null
}

function classifyHwmonChip(name) {
  const value = String(name || '').toLowerCase()
  if (value.includes('coretemp') || value.includes('k10temp') || value.includes('x86_pkg_temp')) return 'cpu'
  if (value.includes('drivetemp') || value.includes('nvme')) return 'disk'
  return 'other'
}

export function collectTemperatureInfo({ sysRoot = '/sys' } = {}) {
  const sensors = []
  const fans = []
  const thermal = []
  // Hardware monitoring chips
  let hwmons = []
  try {
    hwmons = readdirSync(path.join(sysRoot, 'class', 'hwmon')).filter(name => /^hwmon\d+$/.test(name))
  } catch {}
  for (const dirName of hwmons) {
    const dir = path.join(sysRoot, 'class', 'hwmon', dirName)
    const chip = readTrimmed(path.join(dir, 'name')) || dirName
    const kind = classifyHwmonChip(chip)
    let files = []
    try {
      files = readdirSync(dir)
    } catch {}
    for (const file of files) {
      const tempMatch = file.match(/^temp(\d+)_input$/)
      if (tempMatch) {
        const value = readNumber(path.join(dir, file))
        if (value === null) continue
        const index = tempMatch[1]
        const label = readTrimmed(path.join(dir, `temp${index}_label`)) || `temp${index}`
        sensors.push({
          chip,
          kind,
          label,
          tempC: round1(value / 1000),
          maxC: (() => {
            const max = readNumber(path.join(dir, `temp${index}_max`))
            return max === null ? null : round1(max / 1000)
          })(),
          critC: (() => {
            const crit = readNumber(path.join(dir, `temp${index}_crit`))
            return crit === null ? null : round1(crit / 1000)
          })(),
        })
      }
      const fanMatch = file.match(/^fan(\d+)_input$/)
      if (fanMatch) {
        const rpm = readNumber(path.join(dir, file))
        if (rpm === null || rpm <= 0) continue
        const label = readTrimmed(path.join(dir, `fan${fanMatch[1]}_label`)) || `fan${fanMatch[1]}`
        fans.push({ chip, label, rpm: Math.round(rpm) })
      }
    }
  }
  // Thermal zones
  let zones = []
  try {
    zones = readdirSync(path.join(sysRoot, 'class', 'thermal')).filter(name => /^thermal_zone\d+$/.test(name))
  } catch {}
  for (const zone of zones) {
    const dir = path.join(sysRoot, 'class', 'thermal', zone)
    const type = readTrimmed(path.join(dir, 'type')) || zone
    const raw = readNumber(path.join(dir, 'temp'))
    if (raw === null) continue
    thermal.push({ type, tempC: round1(raw / 1000) })
  }
  // Choose CPU package temperature
  let cpu = { currentC: null, source: '', perCore: [] }
  const coreChip = sensors.filter(item => item.kind === 'cpu')
  const packageSensor = coreChip.find(item => /package|physical/i.test(item.label)) || coreChip[0] || null
  const thermalCpu = thermal.find(item => /x86_pkg_temp|cpu|soc/i.test(item.type)) || null
  if (packageSensor) {
    cpu.currentC = packageSensor.tempC
    cpu.source = `${packageSensor.chip} ${packageSensor.label}`.trim()
  } else if (thermalCpu) {
    cpu.currentC = thermalCpu.tempC
    cpu.source = thermalCpu.type
  } else {
    const other = sensors.find(item => item.kind !== 'disk')
    if (other) {
      cpu.currentC = other.tempC
      cpu.source = `${other.chip} ${other.label}`.trim()
    }
  }
  if (packageSensor) {
    cpu.perCore = coreChip
      .filter(item => /^core\s*\d+$/i.test(item.label))
      .map(item => ({ label: item.label, tempC: item.tempC }))
  }
  return { cpu, sensors, thermal, fans }
}

export function listSmartDevices({ sysRoot = '/sys' } = {}) {
  let entries = []
  try {
    entries = readdirSync(path.join(sysRoot, 'block'))
  } catch {
    return []
  }
  return entries.filter(name => SMART_DEVICE_RE.test(name)).sort().slice(0, MONITOR_LIMITS.smartMaxDevices)
}

export function collectDisks({ sysRoot = '/sys' } = {}) {
  const devices = listSmartDevices({ sysRoot })
  const disks = []
  for (const device of devices) {
    const dir = path.join(sysRoot, 'block', device)
    const model = readTrimmed(path.join(dir, 'device', 'model')) || ''
    const sectors = readNumber(path.join(dir, 'size'))
    const rotational = readNumber(path.join(dir, 'queue', 'rotational'))
    const removable = readNumber(path.join(dir, 'removable'))
    let temperatureC = null
    let hwmons = []
    try {
      hwmons = readdirSync(path.join(dir, 'device', 'hwmon'))
    } catch {}
    for (const hwmon of hwmons) {
      const temp = readNumber(path.join(dir, 'device', 'hwmon', hwmon, 'temp1_input'))
      if (temp !== null) {
        temperatureC = round1(temp / 1000)
        break
      }
    }
    disks.push({
      device,
      model: model.trim().slice(0, 80),
      sizeBytes: sectors !== null ? toInt(sectors * 512) : null,
      rotational: rotational === null ? null : rotational !== 0,
      removable: removable === 1,
      temperatureC,
    })
  }
  return disks
}

/* ------------------------------------------------------------ Processes */

const PAGE_SIZE = 4096

export function parsePidStat(text) {
  const raw = String(text || '')
  const start = raw.indexOf('(')
  const end = raw.lastIndexOf(')')
  if (start < 0 || end <= start) return null
  const pid = Number(raw.slice(0, start).trim())
  if (!Number.isInteger(pid) || pid <= 0) return null
  const name = raw.slice(start + 1, end).replace(/[\u0000-\u001f\u007f]/g, '').slice(0, 64)
  const rest = raw.slice(end + 1).trim().split(/\s+/)
  // rest[0] is state (field 3); field N -> rest[N - 3]
  const utime = Number(rest[11])
  const stime = Number(rest[12])
  const starttime = Number(rest[19])
  const rss = Number(rest[21])
  if (![utime, stime, starttime, rss].every(Number.isFinite)) return null
  return {
    pid,
    name,
    state: rest[0] || '',
    ticks: utime + stime,
    starttime,
    rssBytes: Math.max(0, rss) * PAGE_SIZE,
  }
}

export function collectProcessTable({ procRoot = '/proc' } = {}) {
  const table = new Map()
  let entries = []
  try {
    entries = readdirSync(procRoot).filter(name => /^\d+$/.test(name))
  } catch {
    return table
  }
  for (const entry of entries.slice(0, 4096)) {
    const text = readText(path.join(procRoot, entry, 'stat'))
    if (!text) continue
    const parsed = parsePidStat(text)
    if (!parsed) continue
    table.set(parsed.pid, parsed)
  }
  return table
}

export function buildProcessRanks(curTable, prevTable, {
  totalTicksDelta = 0,
  cores = 1,
  memTotalBytes = 0,
  max = MONITOR_LIMITS.topProcessCount,
} = {}) {
  const rows = []
  for (const [pid, cur] of curTable || []) {
    const prev = prevTable?.get(pid)
    let cpuPercent = 0
    if (prev && prev.starttime === cur.starttime && totalTicksDelta > 0) {
      const delta = cur.ticks - prev.ticks
      if (delta > 0) cpuPercent = round1(clamp((delta * Math.max(1, cores) / totalTicksDelta) * 100, 0, 100 * Math.max(1, cores)))
    }
    const memPercent = memTotalBytes > 0 ? round1(clamp((cur.rssBytes / memTotalBytes) * 100, 0, 100)) : 0
    rows.push({
      pid,
      name: cur.name || `pid-${pid}`,
      cpuPercent,
      memPercent,
      rssBytes: cur.rssBytes,
    })
  }
  const byCpu = [...rows].sort((a, b) => b.cpuPercent - a.cpuPercent || b.memPercent - a.memPercent || a.pid - b.pid).slice(0, max)
  const byMemory = [...rows].sort((a, b) => b.memPercent - a.memPercent || b.cpuPercent - a.cpuPercent || a.pid - b.pid).slice(0, max)
  return { byCpu, byMemory }
}

/* ---------------------------------------------------------------- SMART */

export function parseSmartctlJson(raw, device) {
  const base = {
    device,
    state: 'error',
    passed: null,
    model: '',
    family: '',
    sizeBytes: null,
    rotational: null,
    temperatureC: null,
    powerOnHours: null,
    powerCycleCount: null,
    keyAttributes: {},
    error: null,
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ...base, error: '无法解析 SMART 信息' }
  }
  const model = String(raw.model_name || raw.scsi_model_name || raw.product || '').trim().slice(0, 80)
  const family = String(raw.model_family || raw.scsi_model_name || '').trim().slice(0, 80)
  const capacityBytes = finiteOrNull(raw.user_capacity?.bytes)
  const sizeBytes = capacityBytes !== null ? Math.max(0, Math.round(capacityBytes)) : null
  const rotationRate = finiteOrNull(raw.rotation_rate)
  const rotational = rotationRate !== null ? rotationRate !== 0 : null
  let temperatureC = null
  const currentTemp = finiteOrNull(raw.temperature?.current)
  if (currentTemp !== null) temperatureC = Math.round(currentTemp)
  let powerOnHours = null
  const rawPowerHours = finiteOrNull(raw.power_on_time?.hours)
  if (rawPowerHours !== null) powerOnHours = Math.round(rawPowerHours)
  let powerCycleCount = null
  const rawPowerCycles = finiteOrNull(raw.power_cycle_count)
  if (rawPowerCycles !== null) powerCycleCount = Math.round(rawPowerCycles)
  const keyAttributes = {}
  const ataTable = raw.ata_smart_attributes?.table
  if (Array.isArray(ataTable)) {
    const byId = { 5: 'reallocated', 197: 'pending', 198: 'uncorrectable', 188: 'commandTimeout', 190: 'airflowTemperatureC', 194: 'airflowTemperatureC' }
    for (const attr of ataTable) {
      if (!attr || typeof attr !== 'object') continue
      const key = byId[Number(attr.id)]
      if (!key) continue
      if (key === 'airflowTemperatureC') {
        // ATA 194/190 的 raw.value 可能是打包位域（如 309238497322），不能用；
        // 优先取 raw.string 开头的当前温度，其次取归一化后的 attr.value。
        let temp = null
        const match = String(attr.raw?.string || '').match(/^\s*(\d{1,3})\b/)
        if (match) temp = Number(match[1])
        if (temp === null) {
          const normalized = finiteOrNull(attr.value)
          if (normalized !== null && normalized >= 0 && normalized <= 200) temp = normalized
        }
        if (temp === null) {
          const rawValue = finiteOrNull(attr.raw?.value)
          if (rawValue !== null && rawValue >= 0 && rawValue <= 200) temp = rawValue
        }
        if (temp === null || temp < 0 || temp > 200) continue
        if (keyAttributes.airflowTemperatureC === undefined) keyAttributes.airflowTemperatureC = Math.round(temp)
        if (Number(attr.id) === 194 && temperatureC === null) temperatureC = Math.round(temp)
        continue
      }
      const value = finiteOrNull(attr.raw?.value)
      if (value === null) continue
      keyAttributes[key] = Math.round(value)
    }
  }
  const nvme = raw.nvme_smart_health_information_log
  if (nvme && typeof nvme === 'object') {
    const percentageUsed = finiteOrNull(nvme.percentage_used)
    if (percentageUsed !== null) keyAttributes.percentageUsed = Math.round(percentageUsed)
    const mediaErrors = finiteOrNull(nvme.media_errors)
    if (mediaErrors !== null) keyAttributes.mediaErrors = Math.round(mediaErrors)
    const criticalWarning = finiteOrNull(nvme.critical_warning)
    if (criticalWarning !== null) keyAttributes.criticalWarning = Math.round(criticalWarning)
    const nvmeTemp = finiteOrNull(nvme.temperature)
    if (temperatureC === null && nvmeTemp !== null) temperatureC = Math.round(nvmeTemp)
    const nvmeHours = finiteOrNull(nvme.power_on_hours)
    if (powerOnHours === null && nvmeHours !== null) powerOnHours = Math.round(nvmeHours)
    const nvmeCycles = finiteOrNull(nvme.power_cycles)
    if (powerCycleCount === null && nvmeCycles !== null) powerCycleCount = Math.round(nvmeCycles)
  }
  const powerMode = String(raw.power_mode || '').toUpperCase()
  if (powerMode === 'STANDBY' || powerMode === 'SLEEP') {
    return { ...base, state: 'standby', model, family, sizeBytes, rotational }
  }
  const exitStatus = Number(raw.smartctl?.exit_status)
  const messages = Array.isArray(raw.smartctl?.messages)
    ? raw.smartctl.messages.map(item => String(item?.string || '')).filter(Boolean).join('；').slice(0, 160)
    : ''
  if (Number.isFinite(exitStatus) && (exitStatus & 2)) {
    return { ...base, state: 'error', model, family, sizeBytes, rotational, error: messages || '无法打开磁盘设备' }
  }
  const passed = raw.smart_status && typeof raw.smart_status.passed === 'boolean' ? raw.smart_status.passed : null
  if (passed === null && !Object.keys(keyAttributes).length) {
    return {
      ...base,
      state: 'unsupported',
      model,
      family,
      sizeBytes,
      rotational,
      error: messages || '磁盘未提供 SMART 健康数据',
    }
  }
  return {
    ...base,
    state: passed === false ? 'failed' : 'ok',
    passed,
    model,
    family,
    sizeBytes,
    rotational,
    temperatureC,
    powerOnHours,
    powerCycleCount,
    keyAttributes,
    error: null,
  }
}

/* -------------------------------------------------------------- Alerts */

export function evaluateAlerts(snapshot, thresholds = MONITOR_THRESHOLDS) {
  const alerts = []
  const add = (level, metric, message, value, threshold) => {
    alerts.push({ level, metric, message, value, threshold })
  }
  const cpu = snapshot?.cpu?.usagePercent
  if (Number.isFinite(cpu) && cpu >= thresholds.cpuPercent) {
    add('warn', 'cpu', `CPU 使用率 ${cpu}% 超过 ${thresholds.cpuPercent}% 阈值`, cpu, thresholds.cpuPercent)
  }
  const mem = snapshot?.memory?.usedPercent
  if (Number.isFinite(mem)) {
    if (mem >= thresholds.memoryCritical) {
      add('critical', 'memory', `内存使用率 ${mem}% 超过 ${thresholds.memoryCritical}% 阈值`, mem, thresholds.memoryCritical)
    } else if (mem >= thresholds.memoryWarn) {
      add('warn', 'memory', `内存使用率 ${mem}% 超过 ${thresholds.memoryWarn}% 阈值`, mem, thresholds.memoryWarn)
    }
  }
  const cpuTemp = snapshot?.temperature?.cpu?.currentC
  if (Number.isFinite(cpuTemp)) {
    if (cpuTemp >= thresholds.cpuTempCritical) {
      add('critical', 'cpuTemp', `CPU 温度 ${cpuTemp}°C 超过 ${thresholds.cpuTempCritical}°C 阈值`, cpuTemp, thresholds.cpuTempCritical)
    } else if (cpuTemp >= thresholds.cpuTempWarn) {
      add('warn', 'cpuTemp', `CPU 温度 ${cpuTemp}°C 超过 ${thresholds.cpuTempWarn}°C 阈值`, cpuTemp, thresholds.cpuTempWarn)
    }
  }
  for (const disk of snapshot?.disks || []) {
    const temp = disk.temperatureC
    if (Number.isFinite(temp)) {
      if (temp >= thresholds.diskTempCritical) {
        add('critical', 'diskTemp', `硬盘 ${disk.device} 温度 ${temp}°C 超过 ${thresholds.diskTempCritical}°C 阈值`, temp, thresholds.diskTempCritical)
      } else if (temp >= thresholds.diskTempWarn) {
        add('warn', 'diskTemp', `硬盘 ${disk.device} 温度 ${temp}°C 超过 ${thresholds.diskTempWarn}°C 阈值`, temp, thresholds.diskTempWarn)
      }
    }
    const smart = disk.smart
    if (smart && smart.state === 'failed') {
      add('critical', 'smart', `硬盘 ${disk.device} SMART 检测异常`, null, null)
    }
    if (smart && smart.state === 'ok' && smart.keyAttributes) {
      const attrs = smart.keyAttributes
      const bad = []
      if (Number(attrs.reallocated) > 0) bad.push(`重映射 ${attrs.reallocated}`)
      if (Number(attrs.pending) > 0) bad.push(`待映射 ${attrs.pending}`)
      if (Number(attrs.uncorrectable) > 0) bad.push(`不可纠正 ${attrs.uncorrectable}`)
      if (Number(attrs.mediaErrors) > 0) bad.push(`介质错误 ${attrs.mediaErrors}`)
      if (bad.length) {
        add('critical', 'smart', `硬盘 ${disk.device} 存在异常指标（${bad.join(' · ')}）`, null, null)
      } else if (Number(attrs.percentageUsed) >= 90) {
        add('warn', 'smart', `硬盘 ${disk.device} 寿命已用 ${attrs.percentageUsed}%`, attrs.percentageUsed, 90)
      } else if (Number(attrs.criticalWarning) > 0) {
        add('critical', 'smart', `硬盘 ${disk.device} 报告严重警告`, attrs.criticalWarning, null)
      }
    }
  }
  for (const fsInfo of snapshot?.filesystems || []) {
    const used = fsInfo.usedPercent
    if (!Number.isFinite(used)) continue
    if (used >= thresholds.diskUsageCritical) {
      add('critical', 'filesystem', `分区 ${fsInfo.mount} 容量 ${used}% 超过 ${thresholds.diskUsageCritical}% 阈值`, used, thresholds.diskUsageCritical)
    } else if (used >= thresholds.diskUsageWarn) {
      add('warn', 'filesystem', `分区 ${fsInfo.mount} 容量 ${used}% 超过 ${thresholds.diskUsageWarn}% 阈值`, used, thresholds.diskUsageWarn)
    }
  }
  return alerts.sort((a, b) => (a.level === b.level ? 0 : (a.level === 'critical' ? -1 : 1)))
}

/* --------------------------------------------------------- Collect all */

export function collectSnapshot({
  now = Date.now(),
  prev = null,
  procRoot = '/proc',
  sysRoot = '/sys',
  mountsFile = null,
  statfs = statfsSync,
  hostInfo = null,
} = {}) {
  const cpuStatText = readText(path.join(procRoot, 'stat'))
  const cpuStat = cpuStatText ? parseCpuStat(cpuStatText) : null
  const cpuUsage = cpuUsageBetween(prev?.cpuStat, cpuStat)
  const memory = computeMemory(readText(path.join(procRoot, 'meminfo')) || '')
  const loadInfo = parseLoadavg(readText(path.join(procRoot, 'loadavg')) || '')
  const uptimeSec = parseUptime(readText(path.join(procRoot, 'uptime')) || '')
  const netDev = parseProcNetDev(readText(path.join(procRoot, 'net', 'dev')) || '')
  const primaryDev = parseProcRouteDefaultDev(readText(path.join(procRoot, 'net', 'route')) || '')
  const deltaSeconds = prev && Number.isFinite(prev.lastAt) ? Math.max(0, (now - prev.lastAt) / 1000) : 0
  const network = computeNetworkRates(prev?.netDev, netDev, deltaSeconds).map((item, index) => ({
    ...item,
    primary: item.name === primaryDev || (!primaryDev && index === 0),
  })).sort((left, right) => (Number(right.primary) - Number(left.primary))
    || ((right.rxBytesPerSec + right.txBytesPerSec) - (left.rxBytesPerSec + left.txBytesPerSec)))
  const filesystems = collectFilesystems({ mountsFile: mountsFile || path.join(procRoot, 'mounts'), statfs })
  const temperatureInfo = collectTemperatureInfo({ sysRoot })
  const disksBase = collectDisks({ sysRoot })
  const diskTempMap = new Map()
  for (const disk of disksBase) {
    if (Number.isFinite(disk.temperatureC)) diskTempMap.set(disk.device, disk.temperatureC)
    const hwmonDir = path.join(sysRoot, 'block', disk.device, 'device', 'hwmon')
    try {
      for (const hwmon of readdirSync(hwmonDir)) {
        const raw = readNumber(path.join(hwmonDir, hwmon, 'temp1_input'))
        if (raw !== null) {
          diskTempMap.set(disk.device, round1(raw / 1000))
          disk.temperatureC = round1(raw / 1000)
          break
        }
      }
    } catch {}
  }
  const curProc = collectProcessTable({ procRoot })
  let totalTicksDelta = 0
  if (prev?.cpuStat?.total && cpuStat?.total) {
    for (let i = 0; i < 8; i++) {
      const delta = cpuStat.total[i] - prev.cpuStat.total[i]
      if (delta > 0) totalTicksDelta += delta
    }
  }
  const host = hostInfo || {
    hostname: os.hostname(),
    cpuModel: (os.cpus()[0]?.model || '').trim(),
    cores: os.cpus().length || 1,
    kernel: os.release(),
    uptimeSec,
  }
  const topProcesses = buildProcessRanks(curProc, prev?.procTicks, {
    totalTicksDelta,
    cores: host.cores,
    memTotalBytes: memory?.totalBytes || 0,
    max: MONITOR_LIMITS.topProcessCount,
  })
  const hostWithUptime = { ...host, uptimeSec }
  const disks = disksBase.map(disk => ({
    ...disk,
    temperatureC: diskTempMap.has(disk.device) ? diskTempMap.get(disk.device) : disk.temperatureC,
  }))
  const diskTemps = disks.filter(disk => Number.isFinite(disk.temperatureC)).map(disk => ({ device: disk.device, currentC: disk.temperatureC }))
  const primaryNetwork = network.find(item => item.primary) || network[0] || null
  const diskTempMax = diskTemps.length ? Math.max(...diskTemps.map(item => item.currentC)) : null
  const sampledAt = new Date(now).toISOString()
  const snapshot = {
    sampledAt,
    host: hostWithUptime,
    cpu: {
      usagePercent: cpuUsage.usagePercent,
      perCore: cpuUsage.perCore,
      load: loadInfo.load,
      running: loadInfo.running,
      totalProcesses: loadInfo.totalProcesses,
      cores: hostWithUptime.cores,
      model: hostWithUptime.cpuModel,
    },
    memory,
    temperature: {
      cpu: temperatureInfo.cpu,
      disks: diskTemps,
      fans: temperatureInfo.fans,
    },
    network: network.slice(0, MONITOR_LIMITS.maxInterfaces),
    filesystems,
    disks,
    topProcesses,
  }
  const sample = {
    t: now,
    cpu: cpuUsage.usagePercent,
    mem: memory?.usedPercent ?? null,
    rx: primaryNetwork?.rxBytesPerSec ?? 0,
    tx: primaryNetwork?.txBytesPerSec ?? 0,
    cpuTempC: temperatureInfo.cpu.currentC ?? null,
    diskTempC: diskTempMax,
  }
  return {
    sample,
    snapshot,
    state: {
      cpuStat,
      netDev,
      procTicks: curProc,
      lastAt: now,
    },
  }
}

export function formatBytes(value) {
  const num = Number(value)
  if (!Number.isFinite(num) || num < 0) return '—'
  const units = ['B', 'KB', 'MB', 'GB', 'TB', 'PB']
  let index = 0
  let current = num
  while (current >= 1024 && index < units.length - 1) {
    current /= 1024
    index++
  }
  return `${current >= 100 || index === 0 ? current.toFixed(0) : current.toFixed(1)} ${units[index]}`
}
