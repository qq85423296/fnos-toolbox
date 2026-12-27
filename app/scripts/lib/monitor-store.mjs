import { chmod, mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { MONITOR_LIMITS, SMART_DEVICE_RE } from './monitor.mjs'

export function emptyMonitorHistory() {
  return { version: 1, updatedAt: null, series1h: [], series24h: [] }
}

function numberOrNull(value, min, max) {
  if (value === null || value === undefined || value === '') return null
  const num = Number(value)
  if (!Number.isFinite(num)) return null
  if (num < min || num > max) return null
  return num
}

function finiteOrNull(value) {
  if (value === null || value === undefined || value === '') return null
  const num = Number(value)
  return Number.isFinite(num) ? num : null
}

function sanitizeHistoryPoint(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const t = Number(value.t)
  if (!Number.isFinite(t) || t <= 0) return null
  const cpu = numberOrNull(value.cpu, 0, 100)
  const mem = numberOrNull(value.mem, 0, 100)
  const rx = numberOrNull(value.rx, 0, 1e15)
  const tx = numberOrNull(value.tx, 0, 1e15)
  const cpuTempC = numberOrNull(value.cpuTempC, -50, 200)
  const diskTempC = numberOrNull(value.diskTempC, -50, 200)
  return {
    t: Math.round(t),
    cpu: cpu === null ? null : Math.round(cpu * 10) / 10,
    mem: mem === null ? null : Math.round(mem * 10) / 10,
    rx: rx === null ? null : Math.round(rx),
    tx: tx === null ? null : Math.round(tx),
    cpuTempC: cpuTempC === null ? null : Math.round(cpuTempC * 10) / 10,
    diskTempC: diskTempC === null ? null : Math.round(diskTempC * 10) / 10,
  }
}

function sanitizeSeries(value, maxLength) {
  if (!Array.isArray(value)) return []
  const points = []
  for (const entry of value) {
    const point = sanitizeHistoryPoint(entry)
    if (point) points.push(point)
  }
  points.sort((a, b) => a.t - b.t)
  return points.slice(-maxLength)
}

export function normalizeMonitorHistory(parsed) {
  const history = emptyMonitorHistory()
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return history
  history.series1h = sanitizeSeries(parsed.series1h, MONITOR_LIMITS.history1hMax)
  history.series24h = sanitizeSeries(parsed.series24h, MONITOR_LIMITS.history24hMax)
  history.updatedAt = typeof parsed.updatedAt === 'string' ? parsed.updatedAt.slice(0, 40) : null
  return history
}

export async function loadMonitorHistoryFile(file) {
  let text
  try {
    text = await readFile(file, 'utf8')
  } catch {
    return emptyMonitorHistory()
  }
  try {
    return normalizeMonitorHistory(JSON.parse(text))
  } catch {
    await rename(file, `${file}.corrupt`).catch(() => {})
    return emptyMonitorHistory()
  }
}

let historyCounter = 0
export async function writeMonitorHistoryFile(file, history) {
  await mkdir(path.dirname(file), { recursive: true, mode: 0o700 })
  const temporary = `${file}.${process.pid}.${++historyCounter}.tmp`
  try {
    await writeFile(temporary, `${JSON.stringify(history)}\n`, { mode: 0o600 })
    await rename(temporary, file)
    await chmod(file, 0o600).catch(() => {})
  } catch (error) {
    await unlink(temporary).catch(() => {})
    throw error
  }
}

/* -------------------------------------------------- history accumulation */

export function createHistoryAccumulator() {
  return { bucket10Key: null, bucket10: null, bucket60Key: null, bucket60: null }
}

function newBucket() {
  return {
    cpuSum: 0, cpuCount: 0,
    memSum: 0, memCount: 0,
    rxSum: 0, rxCount: 0,
    txSum: 0, txCount: 0,
    cpuTempMax: null, diskTempMax: null,
  }
}

function accumulate(bucket, sample) {
  const cpu = Number(sample.cpu)
  if (Number.isFinite(cpu)) { bucket.cpuSum += cpu; bucket.cpuCount += 1 }
  const mem = Number(sample.mem)
  if (Number.isFinite(mem)) { bucket.memSum += mem; bucket.memCount += 1 }
  const rx = Number(sample.rx)
  if (Number.isFinite(rx)) { bucket.rxSum += rx; bucket.rxCount += 1 }
  const tx = Number(sample.tx)
  if (Number.isFinite(tx)) { bucket.txSum += tx; bucket.txCount += 1 }
  const cpuTemp = Number(sample.cpuTempC)
  if (Number.isFinite(cpuTemp)) bucket.cpuTempMax = bucket.cpuTempMax === null ? cpuTemp : Math.max(bucket.cpuTempMax, cpuTemp)
  const diskTemp = Number(sample.diskTempC)
  if (Number.isFinite(diskTemp)) bucket.diskTempMax = bucket.diskTempMax === null ? diskTemp : Math.max(bucket.diskTempMax, diskTemp)
}

function bucketPoint(bucket, t) {
  const point = sanitizeHistoryPoint({
    t,
    cpu: bucket.cpuCount ? bucket.cpuSum / bucket.cpuCount : null,
    mem: bucket.memCount ? bucket.memSum / bucket.memCount : null,
    rx: bucket.rxCount ? bucket.rxSum / bucket.rxCount : null,
    tx: bucket.txCount ? bucket.txSum / bucket.txCount : null,
    cpuTempC: bucket.cpuTempMax,
    diskTempC: bucket.diskTempMax,
  })
  return point
}

export function appendHistorySample(history, sample, accumulator) {
  const t = Number(sample?.t)
  if (!history || !accumulator || !Number.isFinite(t) || t <= 0) return history
  const key10 = Math.floor(t / MONITOR_LIMITS.bucket1hMs)
  if (accumulator.bucket10Key !== key10) {
    if (accumulator.bucket10Key !== null && accumulator.bucket10) {
      const point = bucketPoint(accumulator.bucket10, accumulator.bucket10Key * MONITOR_LIMITS.bucket1hMs)
      if (point) history.series1h.push(point)
    }
    accumulator.bucket10Key = key10
    accumulator.bucket10 = newBucket()
    history.series1h = history.series1h.slice(-MONITOR_LIMITS.history1hMax)
  }
  accumulate(accumulator.bucket10, sample)
  const key60 = Math.floor(t / MONITOR_LIMITS.bucket24hMs)
  if (accumulator.bucket60Key !== key60) {
    if (accumulator.bucket60Key !== null && accumulator.bucket60) {
      const point = bucketPoint(accumulator.bucket60, accumulator.bucket60Key * MONITOR_LIMITS.bucket24hMs)
      if (point) history.series24h.push(point)
    }
    accumulator.bucket60Key = key60
    accumulator.bucket60 = newBucket()
    history.series24h = history.series24h.slice(-MONITOR_LIMITS.history24hMax)
  }
  accumulate(accumulator.bucket60, sample)
  history.series1h = history.series1h.slice(-MONITOR_LIMITS.history1hMax)
  history.series24h = history.series24h.slice(-MONITOR_LIMITS.history24hMax)
  history.updatedAt = new Date(t).toISOString()
  return history
}

/* ------------------------------------------------------------ smart cache */

export function emptySmartCache() {
  return { version: MONITOR_LIMITS.smartCacheFileVersion, updatedAt: null, devices: {}, error: null }
}

function sanitizeSmartDevice(device, value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const state = ['ok', 'failed', 'standby', 'unsupported', 'error'].includes(value.state) ? value.state : 'error'
  const keyAttributes = {}
  if (value.keyAttributes && typeof value.keyAttributes === 'object' && !Array.isArray(value.keyAttributes)) {
    for (const [key, raw] of Object.entries(value.keyAttributes)) {
      const num = finiteOrNull(raw)
      if (num === null || key.length > 32) continue
      if (key === 'airflowTemperatureC' && (num < 0 || num > 200)) continue
      if (key === 'percentageUsed' && (num < 0 || num > 100)) continue
      if (num < 0) continue
      keyAttributes[key] = Math.round(num)
    }
  }
  const sizeBytes = finiteOrNull(value.sizeBytes)
  const temperatureC = finiteOrNull(value.temperatureC)
  const powerOnHours = finiteOrNull(value.powerOnHours)
  const powerCycleCount = finiteOrNull(value.powerCycleCount)
  return {
    device,
    state,
    passed: typeof value.passed === 'boolean' ? value.passed : null,
    model: String(value.model || '').slice(0, 80),
    family: String(value.family || '').slice(0, 80),
    sizeBytes: sizeBytes !== null ? Math.max(0, Math.round(sizeBytes)) : null,
    rotational: typeof value.rotational === 'boolean' ? value.rotational : null,
    temperatureC: temperatureC !== null ? Math.round(temperatureC) : null,
    powerOnHours: powerOnHours !== null ? Math.round(powerOnHours) : null,
    powerCycleCount: powerCycleCount !== null ? Math.round(powerCycleCount) : null,
    keyAttributes,
    error: value.error ? String(value.error).slice(0, 160) : null,
  }
}

export function normalizeSmartCache(parsed) {
  const cache = emptySmartCache()
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return cache
  if (parsed.devices && typeof parsed.devices === 'object' && !Array.isArray(parsed.devices)) {
    for (const [device, value] of Object.entries(parsed.devices)) {
      if (!SMART_DEVICE_RE.test(device)) continue
      const item = sanitizeSmartDevice(device, value)
      if (item) cache.devices[device] = item
    }
  }
  cache.updatedAt = typeof parsed.updatedAt === 'string' ? parsed.updatedAt.slice(0, 40) : null
  cache.error = parsed.error ? String(parsed.error).slice(0, 160) : null
  return cache
}

export async function loadSmartCacheFile(file) {
  let text
  try {
    text = await readFile(file, 'utf8')
  } catch {
    return emptySmartCache()
  }
  try {
    return normalizeSmartCache(JSON.parse(text))
  } catch {
    await rename(file, `${file}.corrupt`).catch(() => {})
    return emptySmartCache()
  }
}

let smartCounter = 0
export async function writeSmartCacheFile(file, cache) {
  await mkdir(path.dirname(file), { recursive: true, mode: 0o700 })
  const temporary = `${file}.${process.pid}.${++smartCounter}.tmp`
  try {
    await writeFile(temporary, `${JSON.stringify(cache, null, 2)}\n`, { mode: 0o600 })
    await rename(temporary, file)
    await chmod(file, 0o600).catch(() => {})
  } catch (error) {
    await unlink(temporary).catch(() => {})
    throw error
  }
}
