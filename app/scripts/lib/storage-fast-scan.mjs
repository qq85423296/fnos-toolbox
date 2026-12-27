import { lstatSync, readdirSync } from 'node:fs'
import path from 'node:path'
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads'
import { STORAGE_LIMITS, classifyFileType } from './storage.mjs'

function sortBySizeDesc(left, right) {
  return (right.size - left.size) || left.name.localeCompare(right.name)
}

function addTop(list, item, limit, compare) {
  if (list.length >= limit) {
    if (compare(item, list[list.length - 1]) >= 0) return
    list[list.length - 1] = item
  } else {
    list.push(item)
  }
  let index = list.length - 1
  while (index > 0 && compare(list[index], list[index - 1]) < 0) {
    const previous = list[index - 1]
    list[index - 1] = list[index]
    list[index] = previous
    index -= 1
  }
}

function cancelledResult(displayPath, startedAt) {
  return {
    version: 2,
    path: displayPath,
    name: path.posix.basename(displayPath) || displayPath,
    totalBytes: 0,
    allocatedBytes: 0,
    fileCount: 0,
    dirCount: 0,
    directBytes: 0,
    directAllocatedBytes: 0,
    directFiles: 0,
    children: [],
    childrenTotal: 0,
    childrenTruncated: false,
    typeSummary: [],
    typeSummaryTruncated: false,
    topFiles: [],
    recent: [],
    recentDays: STORAGE_LIMITS.recentDays,
    skipped: 0,
    scannedAt: new Date(startedAt).toISOString(),
    durationMs: Math.max(0, Date.now() - startedAt),
    truncated: true,
    cancelled: true,
    treeTruncated: false,
    warnings: ['扫描已取消，结果不完整'],
    errors: [],
    tree: null,
  }
}

function timeoutResult(displayPath, startedAt) {
  const result = cancelledResult(displayPath, startedAt)
  result.cancelled = false
  result.warnings = ['扫描超时，结果可能不完整']
  return result
}

function runWorkerScan() {
  const { displayPath, realPath, deadline } = workerData
  const startedAt = Date.now()
  const recentThreshold = startedAt - STORAGE_LIMITS.recentDays * 86400 * 1000
  const maxTopFiles = STORAGE_LIMITS.maxTopFiles
  const maxRecent = STORAGE_LIMITS.maxRecent
  const maxDirectTop = STORAGE_LIMITS.maxDirectTop
  const maxTreeNodes = STORAGE_LIMITS.maxTreeNodes
  const maxDepth = STORAGE_LIMITS.maxDepth
  const maxErrors = STORAGE_LIMITS.maxErrors
  const warnings = []
  const errors = []
  const typeMap = new Map()
  const topFiles = []
  const recent = []
  let totalBytes = 0
  let allocatedBytes = 0
  let fileCount = 0
  let dirCount = 0
  let skipped = 0
  let truncated = false
  let treeTruncated = false
  let stop = false
  let nodeCount = 0
  let progressAt = Date.now()
  let tick = 0
  try {
    parentPort.postMessage({
      type: 'progress',
      progress: { dirs: 0, files: 0, bytes: 0, currentPath: displayPath, startedAt, updatedAt: startedAt },
    })
  } catch {}

  const addType = (type, bytes) => {
    const current = typeMap.get(type) || { type, bytes: 0, files: 0 }
    current.bytes += bytes
    current.files += 1
    typeMap.set(type, current)
  }
  const errorSample = (target, error) => {
    if (errors.length < maxErrors) errors.push({ path: target, error: error.code || error.message || '读取失败' })
  }
  const emitProgress = currentPath => {
    const stamp = Date.now()
    if (stamp - progressAt < STORAGE_LIMITS.progressIntervalMs) return
    progressAt = stamp
    try {
      parentPort.postMessage({
        type: 'progress',
        progress: { dirs: dirCount, files: fileCount, bytes: totalBytes, currentPath, startedAt, updatedAt: stamp },
      })
    } catch {}
  }
  const checkAbort = currentPath => {
    if (stop) return true
    if (Date.now() > deadline) {
      truncated = true
      stop = true
      const warning = '扫描超时，结果可能不完整'
      if (!warnings.includes(warning)) warnings.push(warning)
      return true
    }
    if ((++tick & 63) === 0 || currentPath) emitProgress(currentPath)
    return false
  }

  function scanDir(realDir, displayDir, name, record, depth) {
    const node = {
      name,
      path: displayDir,
      bytes: 0,
      allocatedBytes: 0,
      files: 0,
      dirs: 0,
      directBytes: 0,
      directAllocatedBytes: 0,
      directFiles: 0,
      directTop: [],
      children: [],
      dominantType: 'other',
    }
    const typeBytes = new Map()
    if (checkAbort(null)) return { node, typeBytes }
    let entries
    try {
      entries = readdirSync(realDir, { withFileTypes: true })
    } catch (error) {
      if (error.code === 'ENOENT' || error.code === 'ENOTDIR') {
        skipped += 1
        return { node, typeBytes }
      }
      errorSample(displayDir, error)
      return { node, typeBytes }
    }
    const dirEntries = []
    const fileEntries = []
    for (const entry of entries) {
      if (entry.isSymbolicLink()) {
        skipped += 1
        continue
      }
      if (entry.isDirectory()) dirEntries.push(entry)
      else if (entry.isFile()) fileEntries.push(entry)
      else skipped += 1
    }
    for (const entry of fileEntries) {
      if ((++tick & 63) === 0 && checkAbort(null)) break
      const entryDisplay = path.posix.join(displayDir, entry.name)
      const entryReal = path.join(realDir, entry.name)
      let info
      try {
        info = lstatSync(entryReal)
      } catch (error) {
        if (error.code === 'ENOENT' || error.code === 'ENOTDIR') {
          skipped += 1
          continue
        }
        errorSample(entryDisplay, error)
        continue
      }
      if (info.isSymbolicLink() || !info.isFile()) {
        skipped += 1
        continue
      }
      const size = info.size
      const allocated = Number.isFinite(info.blocks) && info.blocks >= 0 ? info.blocks * 512 : size
      const mtime = info.mtimeMs
      const category = classifyFileType(entry.name)
      node.directBytes += size
      node.directAllocatedBytes += allocated
      node.directFiles += 1
      typeBytes.set(category, (typeBytes.get(category) || 0) + size)
      if (record) {
        addTop(node.directTop, { path: entryDisplay, name: entry.name, size, allocatedBytes: allocated, mtime, category }, maxDirectTop, sortBySizeDesc)
      }
      addType(category, size)
      totalBytes += size
      allocatedBytes += allocated
      fileCount += 1
      const item = { path: entryDisplay, name: entry.name, size, allocatedBytes: allocated, mtime, category }
      addTop(topFiles, item, maxTopFiles, sortBySizeDesc)
      if (mtime >= recentThreshold) addTop(recent, item, maxRecent, sortBySizeDesc)
    }
    for (const entry of dirEntries) {
      dirCount += 1
      const tooDeep = depth + 1 > maxDepth
      const capReached = nodeCount >= maxTreeNodes
      const childRecord = record && !tooDeep && !capReached
      if (!childRecord) treeTruncated = true
      if (childRecord) nodeCount += 1
      const child = scanDir(path.join(realDir, entry.name), path.posix.join(displayDir, entry.name), entry.name, childRecord, depth + 1)
      node.bytes += child.node.bytes
      node.allocatedBytes += child.node.allocatedBytes
      node.files += child.node.files
      node.dirs += 1 + child.node.dirs
      for (const [key, value] of child.typeBytes) typeBytes.set(key, (typeBytes.get(key) || 0) + value)
      if (childRecord && record) node.children.push(child.node)
    }
    node.bytes += node.directBytes
    node.allocatedBytes += node.directAllocatedBytes
    node.files += node.directFiles
    let dominantType = 'other'
    let dominantBytes = -1
    for (const [key, value] of typeBytes) {
      if (value > dominantBytes) {
        dominantBytes = value
        dominantType = key
      }
    }
    node.dominantType = dominantType
    return { node, typeBytes }
  }

  let rootResult
  try {
    nodeCount = 1
    rootResult = scanDir(realPath, displayPath, path.posix.basename(displayPath) || displayPath, true, 0)
  } catch (error) {
    parentPort.postMessage({ type: 'error', message: `无法读取目录：${error.code || error.message || '未知错误'}` })
    return
  }
  const root = rootResult.node
  const sortTree = node => {
    node.children.sort((left, right) => (right.bytes - left.bytes) || left.name.localeCompare(right.name))
    node.directTop.sort(sortBySizeDesc)
    for (const child of node.children) sortTree(child)
  }
  sortTree(root)
  if (treeTruncated && !warnings.includes('目录数量超过展开上限，较深目录已合并显示')) {
    warnings.push('目录数量超过展开上限，较深目录已合并显示')
  }
  const typeSummary = [...typeMap.values()].sort((left, right) => right.bytes - left.bytes)
  const finishedAt = Date.now()
  const result = {
    version: 2,
    path: displayPath,
    name: path.posix.basename(displayPath) || displayPath,
    totalBytes: root.bytes,
    allocatedBytes: root.allocatedBytes,
    fileCount: root.files,
    dirCount,
    directBytes: root.directBytes,
    directAllocatedBytes: root.directAllocatedBytes,
    directFiles: root.directFiles,
    children: root.children.slice(0, STORAGE_LIMITS.maxChildren).map(child => ({
      name: child.name,
      path: child.path,
      bytes: child.bytes,
      allocatedBytes: child.allocatedBytes,
      files: child.files,
      dirs: child.dirs,
    })),
    childrenTotal: root.children.length,
    childrenTruncated: root.children.length > STORAGE_LIMITS.maxChildren,
    typeSummary,
    typeSummaryTruncated: typeSummary.length > STORAGE_LIMITS.maxTypeEntries,
    topFiles,
    recent,
    recentDays: STORAGE_LIMITS.recentDays,
    skipped,
    scannedAt: new Date(startedAt).toISOString(),
    durationMs: Math.max(0, finishedAt - startedAt),
    truncated,
    cancelled: false,
    treeTruncated,
    warnings,
    errors,
    tree: root,
  }
  parentPort.postMessage({ type: 'result', result })
}

export function analyzeDirectoryFast(displayPath, realPath, {
  onProgress = null,
  isCancelled = null,
  deadline = Date.now() + STORAGE_LIMITS.scanTimeoutMs,
} = {}) {
  if (isCancelled && isCancelled()) return Promise.resolve(cancelledResult(displayPath, Date.now()))
  return new Promise((resolve, reject) => {
    const startedAt = Date.now()
    const worker = new Worker(new URL(import.meta.url), {
      workerData: { displayPath, realPath, deadline },
    })
    let settled = false
    let checkTimer = null
    let hardTimer = null
    const finish = (handler, value) => {
      if (settled) return
      settled = true
      if (checkTimer) clearInterval(checkTimer)
      if (hardTimer) clearTimeout(hardTimer)
      void worker.terminate().catch(() => {})
      handler(value)
    }
    checkTimer = setInterval(() => {
      if (settled) return
      if (isCancelled && isCancelled()) {
        finish(resolve, cancelledResult(displayPath, startedAt))
      }
    }, 100)
    hardTimer = setTimeout(() => {
      if (!settled) finish(resolve, timeoutResult(displayPath, startedAt))
    }, Math.max(1000, deadline - Date.now() + 5000))
    worker.on('message', message => {
      if (message?.type === 'progress') {
        if (onProgress) {
          try {
            onProgress(message.progress)
          } catch {}
        }
        return
      }
      if (message?.type === 'result') {
        finish(resolve, message.result)
        return
      }
      if (message?.type === 'error') {
        finish(reject, new Error(message.message || '目录扫描失败'))
      }
    })
    worker.on('error', error => finish(reject, error))
    worker.on('exit', code => {
      if (!settled) finish(reject, new Error(`存储扫描线程异常退出（${code}）`))
    })
  })
}

if (!isMainThread && parentPort && workerData?.displayPath) {
  try {
    runWorkerScan()
  } catch (error) {
    parentPort.postMessage({ type: 'error', message: error?.message || '目录扫描失败' })
  }
}
