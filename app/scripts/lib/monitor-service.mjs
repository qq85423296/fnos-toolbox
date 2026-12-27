import { randomUUID } from 'node:crypto'
import { readFile, rename, unlink, writeFile } from 'node:fs/promises'
import path from 'node:path'
import {
  MONITOR_LIMITS,
  MONITOR_THRESHOLDS,
  collectSnapshot as collectSystemSnapshot,
  evaluateAlerts,
  listSmartDevices as listSystemSmartDevices,
} from './monitor.mjs'
import {
  appendHistorySample,
  createHistoryAccumulator,
  emptySmartCache,
  loadMonitorHistoryFile,
  loadSmartCacheFile,
  normalizeSmartCache,
  writeMonitorHistoryFile,
  writeSmartCacheFile,
} from './monitor-store.mjs'
import { normalizeSmartRequest } from './monitor-worker.mjs'

function serviceError(message, status = 400, code = 'MONITOR_ERROR') {
  const error = new Error(message)
  error.status = status
  error.code = code
  return error
}

export async function createMonitorService({
  historyFile,
  smartFile,
  requestFile,
  resultFile,
  enabled = true,
  deps = {},
} = {}) {
  const now = deps.now || (() => Date.now())
  const makeId = deps.randomUUID || randomUUID
  const pollMs = deps.pollMs || 100
  const sampleIntervalMs = deps.sampleIntervalMs || 5000
  const persistIntervalMs = deps.persistIntervalMs || 60000
  const smartCacheTtlMs = deps.smartCacheTtlMs || MONITOR_LIMITS.smartCacheTtlMs
  const snapshotOptions = deps.snapshotOptions || {}
  const collector = deps.collectSnapshot || (({ now: at, prev }) => collectSystemSnapshot({ now: at, prev, ...snapshotOptions }))
  const smartDeviceLister = deps.listSmartDevices || (() => listSystemSmartDevices({ sysRoot: snapshotOptions.sysRoot || '/sys' }))
  const history = await loadMonitorHistoryFile(historyFile)
  const accumulator = createHistoryAccumulator()
  let smartCache = await loadSmartCacheFile(smartFile)
  let prevState = null
  let snapshot = null
  let historyDirty = false
  let lastPersistAt = 0
  let persistQueue = Promise.resolve()
  let smartRunning = null
  let timer = null
  let tickRunning = false
  let active = Boolean(enabled)
  let temporaryCounter = 0

  function writeRequestAtomic(request) {
    return new Promise((resolve, reject) => {
      const temporary = `${requestFile}.${process.pid}.${++temporaryCounter}.tmp`
      writeFile(temporary, `${JSON.stringify(request)}\n`, { mode: 0o600 })
        .then(() => rename(temporary, requestFile))
        .then(resolve)
        .catch(error => {
          void unlink(temporary).catch(() => {})
          reject(error)
        })
    })
  }

  async function readResult(id) {
    try {
      const parsed = JSON.parse(await readFile(resultFile, 'utf8'))
      if (!parsed || parsed.id !== id) return null
      return parsed
    } catch {
      return null
    }
  }

  async function defaultRunSmartRequest(devices) {
    if (!devices.length) return { devices: [] }
    const id = makeId()
    const request = normalizeSmartRequest({ id, kind: 'smart_snapshot', devices, createdAt: now() })
    await writeRequestAtomic(request)
    const deadline = now() + MONITOR_LIMITS.smartOverallTimeoutMs + 5000
    while (now() < deadline) {
      const result = await readResult(id)
      if (result) {
        if (!result.ok) throw serviceError(String(result.error || 'SMART 读取失败'), 502, 'SMART_FAILED')
        return result.data || { devices: [] }
      }
      await new Promise(resolve => setTimeout(resolve, pollMs))
    }
    await unlink(requestFile).catch(() => {})
    throw serviceError('SMART 读取超时', 504, 'SMART_TIMEOUT')
  }

  const runSmartRequest = deps.runSmartRequest || defaultRunSmartRequest

  function buildOverview() {
    const base = snapshot
      ? structuredClone(snapshot)
      : {
        sampledAt: null,
        host: { hostname: '', cpuModel: '', cores: 0, kernel: '', uptimeSec: null },
        cpu: { usagePercent: null, perCore: [], load: [null, null, null], cores: 0 },
        memory: null,
        temperature: { cpu: { currentC: null, source: '', perCore: [] }, disks: [], fans: [] },
        network: [],
        filesystems: [],
        disks: [],
        topProcesses: { byCpu: [], byMemory: [] },
      }
    const disks = (base.disks || []).map(disk => {
      const smart = smartCache.devices[disk.device] || null
      let temperatureC = Number.isFinite(disk.temperatureC) ? disk.temperatureC : null
      if (temperatureC === null && smart && Number.isFinite(smart.temperatureC)) temperatureC = smart.temperatureC
      const model = smart?.model || disk.model || ''
      return { ...disk, model, temperatureC, smart }
    })
    base.disks = disks
    base.temperature = {
      ...base.temperature,
      disks: disks.filter(disk => Number.isFinite(disk.temperatureC)).map(disk => ({ device: disk.device, currentC: disk.temperatureC })),
    }
    const alerts = evaluateAlerts(base, MONITOR_THRESHOLDS)
    return {
      ...base,
      alerts,
      sampling: active,
      smartUpdatedAt: smartCache.updatedAt,
      smartRefreshing: Boolean(smartRunning),
      smartError: smartCache.error || null,
      thresholds: MONITOR_THRESHOLDS,
    }
  }

  async function takeSample() {
    const at = now()
    const result = await collector({ now: at, prev: prevState })
    if (!result || !result.snapshot) throw serviceError('无法采集监控数据', 500, 'MONITOR_COLLECT_FAILED')
    prevState = result.state || prevState
    snapshot = result.snapshot
    if (result.sample) appendHistorySample(history, result.sample, accumulator)
    historyDirty = true
    return snapshot
  }

  async function flushHistory() {
    if (!historyDirty) {
      await persistQueue.catch(() => {})
      if (!historyDirty) return
    }
    const task = persistQueue.then(async () => {
      historyDirty = false
      lastPersistAt = now()
      try {
        await writeMonitorHistoryFile(historyFile, history)
      } catch (error) {
        historyDirty = true
        throw error
      }
    })
    persistQueue = task.catch(() => {})
    await task
  }

  async function tick() {
    if (!active || tickRunning) return
    tickRunning = true
    try {
      await takeSample()
      if (now() - lastPersistAt >= persistIntervalMs) await flushHistory()
    } catch (error) {
      console.error(`[${new Date().toISOString()}] monitor sample failed: ${error.message || error}`)
    } finally {
      tickRunning = false
    }
  }

  function clearTimer() {
    if (timer) {
      clearInterval(timer)
      timer = null
    }
  }

  async function start() {
    if (timer || !active) return
    try {
      await takeSample()
    } catch (error) {
      console.error(`[${new Date().toISOString()}] monitor initial sample failed: ${error.message || error}`)
    }
    timer = setInterval(() => { void tick() }, sampleIntervalMs)
    timer.unref?.()
  }

  async function stop() {
    clearTimer()
    await flushHistory().catch(error => {
      console.error(`[${new Date().toISOString()}] monitor history save failed: ${error.message || error}`)
    })
  }

  async function setEnabled(value) {
    const next = Boolean(value)
    if (next === active) return
    active = next
    if (!next) {
      clearTimer()
      await flushHistory().catch(error => {
        console.error(`[${new Date().toISOString()}] monitor history save failed: ${error.message || error}`)
      })
      return
    }
    await start()
  }

  function isSmartStale() {
    if (!smartCache.updatedAt) return true
    const updated = Date.parse(smartCache.updatedAt)
    return !Number.isFinite(updated) || now() - updated > smartCacheTtlMs
  }

  async function refreshSmart() {
    if (smartRunning) throw serviceError('监控刷新进行中，请稍候', 409, 'MONITOR_BUSY')
    const task = (async () => {
      try {
        const devices = await smartDeviceLister()
        const data = await runSmartRequest(Array.isArray(devices) ? devices.slice(0, MONITOR_LIMITS.smartMaxDevices) : [])
        const map = {}
        for (const item of data?.devices || []) {
          if (item && typeof item.device === 'string' && item.device) map[item.device] = item
        }
        const next = emptySmartCache()
        next.devices = normalizeSmartCache({ ...next, devices: map }).devices
        next.updatedAt = new Date(now()).toISOString()
        next.error = null
        smartCache = next
        await writeSmartCacheFile(smartFile, smartCache).catch(() => {})
      } catch (error) {
        smartCache = {
          ...smartCache,
          error: String(error.message || 'SMART 读取失败').slice(0, 160),
        }
        await writeSmartCacheFile(smartFile, smartCache).catch(() => {})
        throw error
      }
    })()
    smartRunning = task
    task.finally(() => {
      if (smartRunning === task) smartRunning = null
    }).catch(() => {})
    return task
  }

  async function getOverview() {
    if (!snapshot) {
      try {
        await takeSample()
      } catch (error) {
        throw serviceError(error.message || '无法采集监控数据', 500, 'MONITOR_COLLECT_FAILED')
      }
    }
    if (isSmartStale() && !smartRunning) {
      const task = refreshSmart().catch(() => {})
      if (!smartCache.updatedAt) await task
    }
    return buildOverview()
  }

  async function refresh() {
    if (smartRunning) throw serviceError('监控刷新进行中，请稍候', 409, 'MONITOR_BUSY')
    await takeSample()
    const updated = smartCache.updatedAt ? Date.parse(smartCache.updatedAt) : NaN
    const shouldSmart = !Number.isFinite(updated) || now() - updated > 60_000
    if (shouldSmart && !smartRunning) {
      // SMART 读取失败只记录在 smartError 中，不阻塞实时指标刷新。
      await refreshSmart().catch(() => {})
    }
    return buildOverview()
  }

  function getHistory(range = '1h') {
    if (!['1h', '24h'].includes(range)) throw serviceError('range 仅支持 1h 或 24h', 400, 'INVALID_RANGE')
    const windowMs = range === '1h' ? 3_600_000 : 86_400_000
    const to = now()
    const from = to - windowMs
    const source = range === '1h' ? history.series1h : history.series24h
    const points = source.filter(point => point.t >= from && point.t <= to).map(point => ({ ...point }))
    return {
      version: 1,
      range,
      from: new Date(from).toISOString(),
      to: new Date(to).toISOString(),
      points,
    }
  }

  return {
    start,
    stop,
    setEnabled,
    getOverview,
    getHistory,
    refresh,
    async flushHistory() {
      await flushHistory()
    },
    get state() {
      return {
        active,
        hasSnapshot: Boolean(snapshot),
        smartUpdatedAt: smartCache.updatedAt,
        series1h: history.series1h.length,
        series24h: history.series24h.length,
      }
    },
  }
}
