import { randomUUID } from 'node:crypto'
import { readFile, rename, unlink, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { STORAGE_LIMITS } from './storage.mjs'
import {
  loadStorageStateFile,
  normalizeStorageState,
  sanitizeRoots,
  sanitizeScanResult,
  summaryFromScan,
  writeStorageStateFile,
} from './storage-store.mjs'
import { normalizeStorageRequest } from './storage-worker.mjs'

function serviceError(message, status = 400, code = 'STORAGE_SERVICE_ERROR') {
  const error = new Error(message)
  error.status = status
  error.code = code
  return error
}

export async function createStorageService({
  stateFile,
  requestFile,
  resultFile,
  progressFile = null,
  cancelFile = null,
  deps = {},
} = {}) {
  const now = deps.now || (() => Date.now())
  const makeId = deps.randomUUID || randomUUID
  const pollMs = deps.pollMs || 100
  const rootsTtlMs = deps.rootsTtlMs || STORAGE_LIMITS.rootsCacheTtlMs
  let state = await loadStorageStateFile(stateFile)
  let persistQueue = Promise.resolve()
  let rootsRunning = null
  let rootsError = ''
  let rootsAttemptAt = 0
  let activeTask = null
  let lastDuplicates = null
  let temporaryCounter = 0

  function invalidateScanFor(targetPath) {
    if (state.lastScan) {
      const scanPath = state.lastScan.path
      if (scanPath === targetPath || scanPath.startsWith(`${targetPath}/`) || targetPath.startsWith(`${scanPath}/`)) {
        state = { ...state, lastScan: null }
      }
    }
    const summaries = { ...state.summaries }
    for (const key of Object.keys(summaries)) {
      if (key === targetPath || key.startsWith(`${targetPath}/`) || targetPath.startsWith(`${key}/`)) {
        delete summaries[key]
      }
    }
    state = { ...state, summaries }
  }

  function writeCancelFile(id) {
    if (!cancelFile) return Promise.resolve()
    return new Promise((resolve, reject) => {
      const temporary = `${cancelFile}.${process.pid}.${Date.now()}.tmp`
      writeFile(temporary, `${JSON.stringify({ id, createdAt: now() })}\n`, { mode: 0o600 })
        .then(() => rename(temporary, cancelFile))
        .then(resolve)
        .catch(error => {
          void unlink(temporary).catch(() => {})
          reject(error)
        })
    })
  }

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

  async function defaultRunRequest(request, timeoutMs) {
    await writeRequestAtomic(request)
    const deadline = now() + timeoutMs
    while (now() < deadline) {
      const result = await readResult(request.id)
      if (result) {
        if (!result.ok) throw serviceError(String(result.error || '存储分析失败'), 502, 'STORAGE_FAILED')
        return result.data || {}
      }
      await new Promise(resolve => setTimeout(resolve, pollMs))
    }
    await unlink(requestFile).catch(() => {})
    throw serviceError('存储分析请求超时，请稍后重试', 504, 'STORAGE_TIMEOUT')
  }

  const runRequest = deps.runRequest || defaultRunRequest

  async function persist() {
    const task = persistQueue.then(async () => {
      try {
        await writeStorageStateFile(stateFile, state)
      } catch (error) {
        console.error(`[${new Date().toISOString()}] storage state save failed: ${error.message || error}`)
        throw error
      }
    })
    persistQueue = task.catch(() => {})
    await task
  }

  function requestFor(kind, extra = {}) {
    return normalizeStorageRequest({ id: makeId(), kind, createdAt: now(), ...extra })
  }

  function resolveTarget(target) {
    let normalized
    try {
      normalized = normalizeStorageRequest({
        id: 'target-check-1',
        kind: 'storage_scan',
        path: target,
        createdAt: now(),
      }).path
    } catch (error) {
      throw serviceError(error.message || '目录路径无效', 400, error.code || 'INVALID_PATH')
    }
    const roots = state.roots || []
    if (!roots.length) {
      throw serviceError('可分析的目录列表尚未就绪，请稍后重试', 503, 'ROOTS_UNAVAILABLE')
    }
    const inside = roots.some(root => normalized === root.path || normalized.startsWith(`${root.path}/`))
    if (!inside) throw serviceError('目录不在允许的共享文件夹或存储空间内', 403, 'PATH_NOT_ALLOWED')
    return normalized
  }

  function rootsStale() {
    if (!state.rootsUpdatedAt) return true
    const updated = Date.parse(state.rootsUpdatedAt)
    return !Number.isFinite(updated) || now() - updated > rootsTtlMs
  }

  async function refreshRoots() {
    if (rootsRunning) return rootsRunning
    const task = (async () => {
      try {
        const data = await runRequest(requestFor('storage_roots'), STORAGE_LIMITS.rootsTimeoutMs)
        state = {
          ...state,
          roots: sanitizeRoots(data?.roots || []),
          rootsUpdatedAt: new Date(now()).toISOString(),
        }
        rootsError = ''
        await persist()
      } catch (error) {
        rootsError = String(error.message || '读取目录列表失败').slice(0, 160)
        rootsAttemptAt = now()
        throw error
      }
    })()
    rootsRunning = task
    task.finally(() => {
      if (rootsRunning === task) rootsRunning = null
    }).catch(() => {})
    return task
  }

  async function getOverview() {
    const stale = rootsStale()
    if (stale && !rootsRunning) {
      const recentlyFailed = !state.rootsUpdatedAt && rootsAttemptAt > 0 && now() - rootsAttemptAt < 15_000
      if (!recentlyFailed) {
        const refresh = refreshRoots().catch(() => {})
        if (!state.rootsUpdatedAt) await refresh
      }
    }
    return {
      roots: state.roots,
      rootsUpdatedAt: state.rootsUpdatedAt,
      rootsRefreshing: Boolean(rootsRunning),
      rootsError: rootsError || null,
      lastScan: state.lastScan,
      summaries: state.summaries,
      lastDuplicates,
      busy: activeTask ? activeTask.kind : null,
    }
  }

  async function scan(target) {
    if (activeTask) throw serviceError('已有存储分析任务进行中，请稍候', 409, 'STORAGE_BUSY')
    const targetPath = resolveTarget(target)
    const request = requestFor('storage_scan', { path: targetPath })
    activeTask = { kind: 'scan', id: request.id }
    try {
      const data = await runRequest(request, STORAGE_LIMITS.scanPollTimeoutMs)
      if (data?.cancelled) throw serviceError('扫描已取消', 400, 'STORAGE_CANCELLED')
      const previous = state.summaries[data?.path] || null
      let changes = []
      let previousTotalBytes = null
      let deltaBytes = null
      if (previous) {
        previousTotalBytes = previous.totalBytes
        deltaBytes = (Number(data.totalBytes) || 0) - previous.totalBytes
        const prevMap = new Map((previous.children || []).map(child => [child.name, child.bytes]))
        const curMap = new Map((data.children || []).map(child => [child.name, child.bytes]))
        const names = new Set([...prevMap.keys(), ...curMap.keys()])
        const list = []
        for (const name of names) {
          const bytes = curMap.get(name) || 0
          const prevBytes = prevMap.get(name) || 0
          if (bytes !== prevBytes) list.push({ name, bytes, prevBytes, deltaBytes: bytes - prevBytes })
        }
        list.sort((left, right) => Math.abs(right.deltaBytes) - Math.abs(left.deltaBytes))
        changes = list.slice(0, 10)
      }
      const result = sanitizeScanResult({ ...data, changes, previousTotalBytes, deltaBytes })
      if (!result) throw serviceError('存储分析结果无效', 502, 'STORAGE_BAD_RESULT')
      const next = {
        ...state,
        lastScan: result,
        summaries: { ...state.summaries, [result.path]: summaryFromScan(result) },
      }
      state = normalizeStorageState(next)
      lastDuplicates = null
      await persist().catch(() => {})
      return result
    } finally {
      activeTask = null
      if (cancelFile) await unlink(cancelFile).catch(() => {})
    }
  }

  async function duplicates(target, minSize) {
    if (activeTask) throw serviceError('已有存储分析任务进行中，请稍候', 409, 'STORAGE_BUSY')
    const targetPath = resolveTarget(target)
    const request = requestFor('storage_duplicates', { path: targetPath, minSize })
    activeTask = { kind: 'duplicates', id: request.id }
    try {
      const data = await runRequest(request, STORAGE_LIMITS.duplicatesPollTimeoutMs)
      if (!data || typeof data !== 'object' || !Array.isArray(data.groups)) {
        throw serviceError('重复文件分析结果无效', 502, 'STORAGE_BAD_RESULT')
      }
      lastDuplicates = data
      return data
    } finally {
      activeTask = null
    }
  }

  async function remove(target, confirm) {
    if (activeTask) throw serviceError('已有存储分析任务进行中，请稍候', 409, 'STORAGE_BUSY')
    if (confirm !== '确认删除') throw serviceError('请输入“确认删除”以确认删除操作', 400, 'CONFIRM_REQUIRED')
    const targetPath = resolveTarget(target)
    const request = requestFor('storage_delete', { path: targetPath, confirm: '确认删除' })
    activeTask = { kind: 'delete', id: request.id }
    try {
      const data = await runRequest(request, 120_000)
      invalidateScanFor(targetPath)
      lastDuplicates = null
      await persist().catch(() => {})
      return data
    } finally {
      activeTask = null
    }
  }

  async function move(target, destination) {
    if (activeTask) throw serviceError('已有存储分析任务进行中，请稍候', 409, 'STORAGE_BUSY')
    const targetPath = resolveTarget(target)
    const destPath = resolveTarget(destination)
    const request = requestFor('storage_move', { path: targetPath, destination: destPath })
    activeTask = { kind: 'move', id: request.id }
    try {
      const data = await runRequest(request, 120_000)
      invalidateScanFor(targetPath)
      invalidateScanFor(destPath)
      lastDuplicates = null
      await persist().catch(() => {})
      return data
    } finally {
      activeTask = null
    }
  }

  async function cancel() {
    if (!activeTask || activeTask.kind !== 'scan' || !activeTask.id) return { cancelling: false }
    if (!cancelFile) return { cancelling: false }
    await writeCancelFile(activeTask.id)
    return { cancelling: true }
  }

  async function stop() {
    if (!activeTask) return { activeTask: false }
    if (activeTask.kind === 'scan') await cancel().catch(() => {})
    const deadline = now() + 5000
    while (activeTask && now() < deadline) {
      await new Promise(resolve => setTimeout(resolve, 50))
    }
    return { activeTask: Boolean(activeTask) }
  }

  async function getProgress() {
    if (!activeTask) return { scanning: false, kind: null, progress: null }
    if (activeTask.kind !== 'scan' || !progressFile) {
      return { scanning: true, kind: activeTask.kind, progress: null }
    }
    try {
      const progress = JSON.parse(await readFile(progressFile, 'utf8'))
      if (progress && progress.id === activeTask.id) {
        return { scanning: true, kind: 'scan', progress }
      }
    } catch {}
    return { scanning: true, kind: 'scan', progress: null }
  }

  return {
    getOverview,
    scan,
    duplicates,
    remove,
    move,
    cancel,
    stop,
    getProgress,
    get state() {
      return { activeTask: Boolean(activeTask), kind: activeTask?.kind || null }
    },
    async flush() {
      await persistQueue
    },
  }
}
