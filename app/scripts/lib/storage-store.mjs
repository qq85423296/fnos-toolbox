import { chmod, mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { STORAGE_LIMITS, STORAGE_TYPE_KEYS } from './storage.mjs'

export function emptyStorageState() {
  return {
    version: 1,
    rootsUpdatedAt: null,
    roots: [],
    lastScan: null,
    summaries: {},
  }
}

function finiteNumber(value, min = 0, max = Number.MAX_SAFE_INTEGER) {
  if (value === null || value === undefined || value === '') return null
  const num = Number(value)
  if (!Number.isFinite(num) || num < min || num > max) return null
  return num
}

function sanitizeRoot(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const rootPath = String(value.path || '')
  if (!rootPath.startsWith('/') || rootPath.length > 1024) return null
  const kind = value.kind === 'mount' ? 'mount' : 'share'
  return {
    path: rootPath,
    name: String(value.name || rootPath.split('/').pop() || rootPath).slice(0, 120),
    kind,
  }
}

export function sanitizeRoots(value) {
  if (!Array.isArray(value)) return []
  const seen = new Set()
  const roots = []
  for (const entry of value) {
    const root = sanitizeRoot(entry)
    if (!root || seen.has(root.path)) continue
    seen.add(root.path)
    roots.push(root)
    if (roots.length >= 100) break
  }
  return roots
}

function sanitizeFileEntry(value, withPath = true) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const filePath = String(value.path || '')
  const name = String(value.name || '')
  const size = finiteNumber(value.size, 0)
  const mtime = finiteNumber(value.mtime, 0)
  if ((withPath && !filePath.startsWith('/')) || !name || size === null || mtime === null) return null
  const allocated = finiteNumber(value.allocatedBytes, size)
  return {
    path: filePath.slice(0, 2048),
    name: name.slice(0, 255),
    size: Math.round(size),
    allocatedBytes: Math.max(0, Math.round(allocated === null ? size : allocated)),
    mtime: Math.round(mtime),
    category: STORAGE_TYPE_KEYS.includes(value.category) ? value.category : 'other',
  }
}

function sanitizeChild(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const childPath = String(value.path || '')
  const name = String(value.name || '')
  if (!childPath.startsWith('/') || !name) return null
  return {
    name: name.slice(0, 255),
    path: childPath.slice(0, 2048),
    bytes: Math.max(0, Math.round(finiteNumber(value.bytes, 0) || 0)),
    files: Math.max(0, Math.round(finiteNumber(value.files, 0) || 0)),
    dirs: Math.max(0, Math.round(finiteNumber(value.dirs, 0) || 0)),
  }
}

function sanitizeChange(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const name = String(value.name || '')
  if (!name) return null
  const bytes = Math.max(0, Math.round(finiteNumber(value.bytes, 0) || 0))
  const prevBytes = Math.max(0, Math.round(finiteNumber(value.prevBytes, 0) || 0))
  return { name: name.slice(0, 255), bytes, prevBytes, deltaBytes: bytes - prevBytes }
}

function sanitizeTreeNode(value, budget, depth = 0) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  if (budget.count >= STORAGE_LIMITS.maxTreeNodes + 1 || depth > STORAGE_LIMITS.maxDepth) return null
  const name = String(value.name || '')
  const nodePath = String(value.path || '')
  if (!name || !nodePath.startsWith('/')) return null
  budget.count += 1
  const bytesValue = Math.max(0, Math.round(finiteNumber(value.bytes, 0) || 0))
  const directBytesValue = Math.max(0, Math.round(finiteNumber(value.directBytes, 0) || 0))
  const allocatedValue = finiteNumber(value.allocatedBytes, bytesValue)
  const directAllocatedValue = finiteNumber(value.directAllocatedBytes, directBytesValue)
  const node = {
    name: name.slice(0, 255),
    path: nodePath.slice(0, 2048),
    bytes: bytesValue,
    allocatedBytes: Math.max(0, Math.round(allocatedValue === null ? bytesValue : allocatedValue)),
    files: Math.max(0, Math.round(finiteNumber(value.files, 0) || 0)),
    dirs: Math.max(0, Math.round(finiteNumber(value.dirs, 0) || 0)),
    directBytes: directBytesValue,
    directAllocatedBytes: Math.max(0, Math.round(directAllocatedValue === null ? directBytesValue : directAllocatedValue)),
    directFiles: Math.max(0, Math.round(finiteNumber(value.directFiles, 0) || 0)),
    directTop: [],
    children: [],
    dominantType: STORAGE_TYPE_KEYS.includes(value.dominantType) ? value.dominantType : 'other',
  }
  for (const entry of Array.isArray(value.directTop) ? value.directTop : []) {
    const file = sanitizeFileEntry(entry)
    if (file) node.directTop.push(file)
    if (node.directTop.length >= STORAGE_LIMITS.maxDirectTop) break
  }
  for (const child of Array.isArray(value.children) ? value.children : []) {
    const parsed = sanitizeTreeNode(child, budget, depth + 1)
    if (parsed) node.children.push(parsed)
    if (budget.count >= STORAGE_LIMITS.maxTreeNodes + 1) break
  }
  return node
}

export function sanitizeScanResult(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const scanPath = String(value.path || '')
  if (!scanPath.startsWith('/') || scanPath.length > 1024) return null
  const children = []
  for (const entry of Array.isArray(value.children) ? value.children : []) {
    const child = sanitizeChild(entry)
    if (child) children.push(child)
    if (children.length >= STORAGE_LIMITS.maxChildren) break
  }
  const topFiles = []
  for (const entry of Array.isArray(value.topFiles) ? value.topFiles : []) {
    const file = sanitizeFileEntry(entry)
    if (file) topFiles.push(file)
    if (topFiles.length >= STORAGE_LIMITS.maxTopFiles) break
  }
  const recent = []
  for (const entry of Array.isArray(value.recent) ? value.recent : []) {
    const file = sanitizeFileEntry(entry)
    if (file) recent.push(file)
    if (recent.length >= STORAGE_LIMITS.maxRecent) break
  }
  const typeSummary = []
  for (const entry of Array.isArray(value.typeSummary) ? value.typeSummary : []) {
    if (!entry || typeof entry !== 'object') continue
    const type = STORAGE_TYPE_KEYS.includes(entry.type) ? entry.type : 'other'
    typeSummary.push({
      type,
      bytes: Math.max(0, Math.round(finiteNumber(entry.bytes, 0) || 0)),
      files: Math.max(0, Math.round(finiteNumber(entry.files, 0) || 0)),
    })
    if (typeSummary.length >= STORAGE_LIMITS.maxTypeEntries) break
  }
  const changes = []
  for (const entry of Array.isArray(value.changes) ? value.changes : []) {
    const change = sanitizeChange(entry)
    if (change) changes.push(change)
    if (changes.length >= 10) break
  }
  const errors = []
  for (const entry of Array.isArray(value.errors) ? value.errors : []) {
    if (!entry || typeof entry !== 'object') continue
    errors.push({ path: String(entry.path || '').slice(0, 2048), error: String(entry.error || '').slice(0, 120) })
    if (errors.length >= STORAGE_LIMITS.maxErrors) break
  }
  const totalBytes = Math.max(0, Math.round(finiteNumber(value.totalBytes, 0) || 0))
  const totalAllocatedRaw = finiteNumber(value.allocatedBytes, totalBytes)
  const allocatedBytes = Math.max(0, Math.round(totalAllocatedRaw === null ? totalBytes : totalAllocatedRaw))
  const fileCount = Math.max(0, Math.round(finiteNumber(value.fileCount, 0) || 0))
  const dirCount = Math.max(0, Math.round(finiteNumber(value.dirCount, 0) || 0))
  const directBytes = Math.max(0, Math.round(finiteNumber(value.directBytes, 0) || 0))
  const directAllocatedRaw = finiteNumber(value.directAllocatedBytes, directBytes)
  const directAllocatedBytes = Math.max(0, Math.round(directAllocatedRaw === null ? directBytes : directAllocatedRaw))
  const directFiles = Math.max(0, Math.round(finiteNumber(value.directFiles, 0) || 0))
  const scanName = String(value.name || scanPath.split('/').pop() || scanPath).slice(0, 255)
  let tree = value.tree ? sanitizeTreeNode(value.tree, { count: 0 }) : null
  if (!tree) {
    const directTop = []
    for (const file of topFiles) {
      if (file.path.split('/').slice(0, -1).join('/') === scanPath) directTop.push(file)
      if (directTop.length >= STORAGE_LIMITS.maxDirectTop) break
    }
    tree = {
      name: scanName,
      path: scanPath,
      bytes: totalBytes,
      allocatedBytes,
      files: fileCount,
      dirs: dirCount,
      directBytes,
      directAllocatedBytes,
      directFiles,
      directTop: directTop.map(file => ({ ...file, allocatedBytes: file.allocatedBytes ?? file.size })),
      children: children.map(child => ({
        name: child.name,
        path: child.path,
        bytes: child.bytes,
        allocatedBytes: child.bytes,
        files: child.files,
        dirs: child.dirs,
        directBytes: 0,
        directAllocatedBytes: 0,
        directFiles: 0,
        directTop: [],
        children: [],
        dominantType: 'other',
      })),
      dominantType: 'other',
    }
  }
  return {
    version: 2,
    path: scanPath,
    name: scanName,
    totalBytes,
    allocatedBytes,
    fileCount,
    dirCount,
    directBytes,
    directAllocatedBytes,
    directFiles,
    tree,
    children,
    childrenTotal: Math.max(children.length, Math.round(finiteNumber(value.childrenTotal, 0) || children.length)),
    childrenTruncated: Boolean(value.childrenTruncated),
    typeSummary,
    topFiles,
    recent,
    recentDays: Math.round(finiteNumber(value.recentDays, 1) || STORAGE_LIMITS.recentDays),
    skipped: Math.max(0, Math.round(finiteNumber(value.skipped, 0) || 0)),
    scannedAt: typeof value.scannedAt === 'string' ? value.scannedAt.slice(0, 40) : null,
    durationMs: Math.max(0, Math.round(finiteNumber(value.durationMs, 0) || 0)),
    truncated: Boolean(value.truncated),
    cancelled: Boolean(value.cancelled),
    treeTruncated: Boolean(value.treeTruncated),
    warnings: Array.isArray(value.warnings) ? value.warnings.slice(0, 5).map(item => String(item).slice(0, 160)) : [],
    errors,
    changes,
    previousTotalBytes: finiteNumber(value.previousTotalBytes, 0),
    deltaBytes: finiteNumber(value.deltaBytes, -Number.MAX_SAFE_INTEGER),
  }
}

function sanitizeSummaries(value) {
  const summaries = {}
  if (!value || typeof value !== 'object' || Array.isArray(value)) return summaries
  const entries = []
  for (const [scanPath, summary] of Object.entries(value)) {
    if (!scanPath.startsWith('/') || scanPath.length > 1024) continue
    if (!summary || typeof summary !== 'object') continue
    const totalBytes = Math.max(0, Math.round(finiteNumber(summary.totalBytes, 0) || 0))
    const fileCount = Math.max(0, Math.round(finiteNumber(summary.fileCount, 0) || 0))
    const dirCount = Math.max(0, Math.round(finiteNumber(summary.dirCount, 0) || 0))
    const children = []
    for (const entry of Array.isArray(summary.children) ? summary.children : []) {
      const child = sanitizeChild(entry)
      if (child) children.push(child)
      if (children.length >= STORAGE_LIMITS.maxChildren) break
    }
    entries.push([scanPath, {
      scannedAt: typeof summary.scannedAt === 'string' ? summary.scannedAt.slice(0, 40) : null,
      totalBytes,
      fileCount,
      dirCount,
      children,
    }])
  }
  entries.sort((left, right) => String(right[1].scannedAt || '').localeCompare(String(left[1].scannedAt || '')))
  for (const [scanPath, summary] of entries.slice(0, STORAGE_LIMITS.maxSummaries)) {
    summaries[scanPath] = summary
  }
  return summaries
}

export function normalizeStorageState(parsed) {
  const state = emptyStorageState()
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return state
  state.roots = sanitizeRoots(parsed.roots)
  state.rootsUpdatedAt = typeof parsed.rootsUpdatedAt === 'string' ? parsed.rootsUpdatedAt.slice(0, 40) : null
  state.lastScan = sanitizeScanResult(parsed.lastScan)
  state.summaries = sanitizeSummaries(parsed.summaries)
  return state
}

export async function loadStorageStateFile(file) {
  let text
  try {
    text = await readFile(file, 'utf8')
  } catch {
    return emptyStorageState()
  }
  try {
    return normalizeStorageState(JSON.parse(text))
  } catch {
    await rename(file, `${file}.corrupt`).catch(() => {})
    return emptyStorageState()
  }
}

let storageCounter = 0
export async function writeStorageStateFile(file, state) {
  await mkdir(path.dirname(file), { recursive: true, mode: 0o700 })
  const temporary = `${file}.${process.pid}.${++storageCounter}.tmp`
  try {
    await writeFile(temporary, `${JSON.stringify(state, null, 2)}\n`, { mode: 0o600 })
    await rename(temporary, file)
    await chmod(file, 0o600).catch(() => {})
  } catch (error) {
    await unlink(temporary).catch(() => {})
    throw error
  }
}

export function summaryFromScan(scan) {
  return {
    scannedAt: scan.scannedAt || null,
    totalBytes: scan.totalBytes || 0,
    fileCount: scan.fileCount || 0,
    dirCount: scan.dirCount || 0,
    children: (scan.children || []).slice(0, STORAGE_LIMITS.maxChildren).map(child => ({
      name: child.name,
      path: child.path,
      bytes: child.bytes,
      files: child.files,
      dirs: child.dirs,
    })),
  }
}
