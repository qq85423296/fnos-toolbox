import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { lstat, readFile, readdir, realpath, rename, rm, stat, unlink } from 'node:fs/promises'
import path from 'node:path'

export const STORAGE_LIMITS = Object.freeze({
  maxTopFiles: 50,
  maxChildren: 50,
  maxRecent: 20,
  recentDays: 7,
  maxTypeEntries: 16,
  maxErrors: 5,
  rootsCacheTtlMs: 5 * 60 * 1000,
  requestTtlMs: 660 * 1000,
  rootsTimeoutMs: 15 * 1000,
  scanTimeoutMs: 600 * 1000,
  duplicatesTimeoutMs: 120 * 1000,
  scanPollTimeoutMs: 630 * 1000,
  duplicatesPollTimeoutMs: 135 * 1000,
  maxTreeNodes: 5000,
  maxDirectTop: 5,
  maxDepth: 32,
  scanConcurrency: 8,
  progressIntervalMs: 200,
  defaultMinSize: 10 * 1024 * 1024,
  allowedMinSizes: Object.freeze([1 * 1024 * 1024, 10 * 1024 * 1024, 100 * 1024 * 1024]),
  maxTrackedCandidateFiles: 50000,
  maxHashFiles: 100,
  maxHashBytes: 1024 * 1024 * 1024,
  maxDuplicateGroups: 50,
  maxFilesPerGroup: 20,
  maxSummaries: 20,
})

export const STORAGE_TYPE_KEYS = Object.freeze(['video', 'image', 'audio', 'document', 'archive', 'program', 'other'])

const TYPE_EXTENSIONS = {
  video: ['mp4', 'mkv', 'avi', 'mov', 'wmv', 'flv', 'ts', 'm2ts', 'rmvb', 'rm', 'webm', 'mpg', 'mpeg', 'm4v', '3gp', 'vob', 'mts'],
  image: ['jpg', 'jpeg', 'png', 'gif', 'bmp', 'webp', 'heic', 'heif', 'raw', 'nef', 'arw', 'cr2', 'cr3', 'dng', 'tif', 'tiff', 'svg', 'ico', 'psd'],
  audio: ['mp3', 'flac', 'wav', 'aac', 'm4a', 'ogg', 'ape', 'wma', 'opus', 'dsf', 'dff', 'mid', 'midi'],
  document: ['pdf', 'doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx', 'txt', 'md', 'csv', 'epub', 'mobi', 'rtf', 'odt', 'ods', 'odp', 'json', 'xml', 'html', 'htm'],
  archive: ['zip', 'rar', '7z', 'tar', 'gz', 'bz2', 'xz', 'zst', 'tgz', 'tbz2', 'txz', 'lz', 'lz4', 'cab'],
  program: ['exe', 'msi', 'apk', 'dmg', 'iso', 'img', 'deb', 'rpm', 'appimage', 'bin', 'pkg', 'run'],
  other: [],
}

const EXT_TO_TYPE = new Map()
for (const [type, extensions] of Object.entries(TYPE_EXTENSIONS)) {
  for (const ext of extensions) EXT_TO_TYPE.set(ext, type)
}

const MOUNT_DATA_TYPES = new Set(['ext2', 'ext3', 'ext4', 'xfs', 'btrfs', 'f2fs', 'jfs', 'reiserfs', 'zfs', 'ntfs', 'ntfs3', 'exfat'])

export function storageError(message, status = 400, code = 'STORAGE_ERROR') {
  const error = new Error(message)
  error.status = status
  error.code = code
  return error
}

export function classifyFileType(name) {
  const base = String(name || '')
  const dot = base.lastIndexOf('.')
  if (dot <= 0 || dot === base.length - 1) return 'other'
  const ext = base.slice(dot + 1).toLowerCase()
  return EXT_TO_TYPE.get(ext) || 'other'
}

function toPublicRoot(root) {
  return { path: root.path, name: root.name, kind: root.kind }
}

export async function discoverRoots({
  fsRoot = '/fs',
  mountsFile = '/proc/mounts',
  realpathFn = realpath,
  readdirFn = readdir,
  readFileFn = readFile,
  fsRootReal = null,
} = {}) {
  const roots = []
  const seen = new Set()
  async function addRoot(candidate, name, kind) {
    let resolved
    try {
      resolved = await realpathFn(candidate)
    } catch {
      return
    }
    if (seen.has(candidate)) return
    seen.add(candidate)
    roots.push({ path: candidate, name, kind, realPath: resolved })
  }
  // Shared folders are exposed by fnOS trimafs under /fs/<uid>/<protocol>/<share>.
  const rootBase = fsRoot
  let level1 = []
  try {
    level1 = (await readdirFn(rootBase, { withFileTypes: true })).filter(entry => entry.isDirectory() && !entry.name.startsWith('.'))
  } catch {}
  for (const uidEntry of level1) {
    const uidDir = path.join(rootBase, uidEntry.name)
    let level2 = []
    try {
      level2 = (await readdirFn(uidDir, { withFileTypes: true })).filter(entry => entry.isDirectory() && !entry.name.startsWith('.'))
    } catch {}
    for (const protoEntry of level2) {
      const protoDir = path.join(uidDir, protoEntry.name)
      let shares = []
      try {
        shares = (await readdirFn(protoDir, { withFileTypes: true })).filter(entry => entry.isDirectory() && !entry.name.startsWith('.'))
      } catch {}
      for (const share of shares) {
        await addRoot(path.join(protoDir, share.name), share.name, 'share')
      }
    }
  }
  // Local data mounts (/vol1, /vol2, ...) are also selectable as whole storage spaces.
  if (mountsFile) {
    let mountsText = ''
    try {
      mountsText = await readFileFn(mountsFile, 'utf8')
    } catch {}
    for (const line of mountsText.split(/\r?\n/)) {
      const cols = line.trim().split(/\s+/)
      if (cols.length < 3) continue
      const fsType = cols[2]
      const mount = cols[1]
      if (!MOUNT_DATA_TYPES.has(fsType)) continue
      if (!/^\/vol\d+$/.test(mount)) continue
      await addRoot(mount, mount, 'mount')
    }
  }
  roots.sort((left, right) => {
    if (left.kind !== right.kind) return left.kind === 'share' ? -1 : 1
    return left.path.localeCompare(right.path)
  })
  return roots
}

export function publicRoots(roots) {
  return (roots || []).map(toPublicRoot)
}

export async function validateStoragePath(target, roots, { realpathFn = realpath, statFn = stat, requireDirectory = true } = {}) {
  if (typeof target !== 'string' || target.length < 1 || target.length > 1024) {
    throw storageError('目录路径无效', 400, 'INVALID_PATH')
  }
  if (!target.startsWith('/') || target.includes('\0')) throw storageError('目录路径无效', 400, 'INVALID_PATH')
  const segments = target.split('/')
  if (segments.includes('..') || segments.includes('.')) throw storageError('目录路径不能包含相对路径', 400, 'INVALID_PATH')
  const normalized = path.posix.normalize(target).replace(/\/+$/, '') || '/'
  if (normalized !== target.replace(/\/+$/, '') && normalized !== target) {
    throw storageError('目录路径需要规范化', 400, 'INVALID_PATH')
  }
  const list = roots || []
  const displayRoot = list.find(root => normalized === root.path || normalized.startsWith(`${root.path}/`))
  if (!displayRoot) throw storageError('目录不在允许的共享文件夹或存储空间内', 403, 'PATH_NOT_ALLOWED')
  let resolved
  try {
    resolved = await realpathFn(normalized)
  } catch {
    throw storageError('目录不存在或无法访问', 404, 'PATH_NOT_FOUND')
  }
  const inside = list.some(root => resolved === root.realPath || resolved.startsWith(`${root.realPath}/`))
  if (!inside) throw storageError('目录不在允许的共享文件夹或存储空间内', 403, 'PATH_NOT_ALLOWED')
  let info
  try {
    info = await statFn(resolved)
  } catch {
    throw storageError('目录不存在或无法访问', 404, 'PATH_NOT_FOUND')
  }
  if (requireDirectory && !info.isDirectory()) throw storageError('所选路径不是目录', 400, 'NOT_DIRECTORY')
  return { displayPath: normalized, realPath: resolved, root: toPublicRoot(displayRoot), isDirectory: info.isDirectory() }
}

function addTop(list, item, max, compare) {
  if (list.length >= max) {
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

function sortBySizeDesc(left, right) {
  return (right.size - left.size) || (left.mtime - right.mtime)
}

function fileCategoryAdder(typeMap) {
  return (category, size) => {
    const entry = typeMap.get(category) || { type: category, bytes: 0, files: 0 }
    entry.bytes += size
    entry.files += 1
    typeMap.set(category, entry)
  }
}

export async function analyzeDirectory(displayPath, realPath, {
  now = Date.now,
  deadline = now() + STORAGE_LIMITS.scanTimeoutMs,
  maxTopFiles = STORAGE_LIMITS.maxTopFiles,
  maxChildren = STORAGE_LIMITS.maxChildren,
  maxRecent = STORAGE_LIMITS.maxRecent,
  recentDays = STORAGE_LIMITS.recentDays,
  maxErrors = STORAGE_LIMITS.maxErrors,
  maxTreeNodes = STORAGE_LIMITS.maxTreeNodes,
  maxDirectTop = STORAGE_LIMITS.maxDirectTop,
  maxDepth = STORAGE_LIMITS.maxDepth,
  concurrency = STORAGE_LIMITS.scanConcurrency,
  lstatFn = lstat,
  readdirFn = readdir,
  onProgress = null,
  isCancelled = null,
} = {}) {
  const startedAt = now()
  const recentThreshold = startedAt - recentDays * 86400 * 1000
  const warnings = []
  const errors = []
  const typeMap = new Map()
  const addType = fileCategoryAdder(typeMap)
  const topFiles = []
  const recent = []
  let totalBytes = 0
  let fileCount = 0
  let dirCount = 0
  let skipped = 0
  let truncated = false
  let cancelled = false
  let treeTruncated = false
  let stop = false
  let nodeCount = 0
  let progressAt = 0
  const errorSample = (dir, error) => {
    if (errors.length < maxErrors) errors.push({ path: dir, error: error.code || error.message || '读取失败' })
  }
  const emitProgress = currentPath => {
    if (!onProgress) return
    const t = now()
    if (t - progressAt < STORAGE_LIMITS.progressIntervalMs) return
    progressAt = t
    try {
      onProgress({ dirs: dirCount, files: fileCount, bytes: totalBytes, currentPath, startedAt, updatedAt: t })
    } catch {}
  }
  const checkAbort = currentPath => {
    if (stop) return true
    if (isCancelled && isCancelled()) {
      cancelled = true
      truncated = true
      stop = true
      return true
    }
    if (now() > deadline) {
      truncated = true
      stop = true
      const warning = '扫描超时，结果可能不完整'
      if (!warnings.includes(warning)) warnings.push(warning)
      return true
    }
    emitProgress(currentPath)
    return false
  }
  const noteGlobalFile = (filePath, name, size, mtime) => {
    const category = classifyFileType(name)
    addType(category, size)
    totalBytes += size
    fileCount += 1
    const item = { path: filePath, name, size, mtime, category }
    addTop(topFiles, item, maxTopFiles, sortBySizeDesc)
    if (mtime >= recentThreshold) addTop(recent, item, maxRecent, sortBySizeDesc)
    return item
  }
  async function mapLimit(items, limit, mapper) {
    const results = new Array(items.length)
    let cursor = 0
    async function worker() {
      while (cursor < items.length) {
        const index = cursor++
        results[index] = await mapper(items[index], index)
      }
    }
    const size = Math.max(1, Math.min(limit, items.length))
    await Promise.all(Array.from({ length: size }, worker))
    return results
  }
  async function scanDir(realDir, displayDir, name, { record = true, depth = 0 } = {}) {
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
    if (checkAbort(displayDir)) return { node, typeBytes }
    let entries = []
    try {
      entries = await readdirFn(realDir, { withFileTypes: true })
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
      if (checkAbort(displayDir)) break
      const entryDisplay = path.posix.join(displayDir, entry.name)
      const entryReal = path.join(realDir, entry.name)
      let info
      try {
        info = await lstatFn(entryReal)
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
      const allocatedBytes = Number.isFinite(info.blocks) && info.blocks >= 0 ? info.blocks * 512 : size
      const mtime = info.mtimeMs
      const category = classifyFileType(entry.name)
      node.directBytes += size
      node.directAllocatedBytes += allocatedBytes
      node.directFiles += 1
      typeBytes.set(category, (typeBytes.get(category) || 0) + size)
      if (record) {
        addTop(node.directTop, { path: entryDisplay, name: entry.name, size, allocatedBytes, mtime, category }, maxDirectTop, sortBySizeDesc)
      }
      noteGlobalFile(entryDisplay, entry.name, size, mtime)
    }
    if (dirEntries.length) {
      const children = await mapLimit(dirEntries, concurrency, async entry => {
        dirCount += 1
        const tooDeep = depth + 1 > maxDepth
        const capReached = nodeCount >= maxTreeNodes
        const childRecord = record && !tooDeep && !capReached
        if (!childRecord) treeTruncated = true
        if (childRecord) nodeCount += 1
        const child = await scanDir(
          path.join(realDir, entry.name),
          path.posix.join(displayDir, entry.name),
          entry.name,
          { record: childRecord, depth: depth + 1 },
        )
        return { child, childRecord }
      })
      for (const { child, childRecord } of children) {
        node.bytes += child.node.bytes
        node.allocatedBytes += child.node.allocatedBytes
        node.files += child.node.files
        node.dirs += 1 + child.node.dirs
        for (const [key, value] of child.typeBytes) typeBytes.set(key, (typeBytes.get(key) || 0) + value)
        if (childRecord && record) node.children.push(child.node)
      }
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
  nodeCount = 1
  let rootResult
  try {
    rootResult = await scanDir(realPath, displayPath, path.posix.basename(displayPath) || displayPath, { record: true, depth: 0 })
  } catch (error) {
    if (error && error.code && !['ENOENT', 'EACCES', 'EPERM'].includes(error.code)) throw error
    throw storageError(`无法读取目录：${error.code || error.message || '未知错误'}`, 400, 'READ_FAILED')
  }
  const root = rootResult.node
  const sortTree = node => {
    node.children.sort((left, right) => (right.bytes - left.bytes) || left.name.localeCompare(right.name))
    node.directTop.sort(sortBySizeDesc)
    for (const child of node.children) sortTree(child)
  }
  sortTree(root)
  if (cancelled) {
    truncated = true
    if (!warnings.includes('扫描已取消，结果不完整')) warnings.push('扫描已取消，结果不完整')
  }
  if (treeTruncated && !warnings.includes('目录数量超过展开上限，较深目录已合并显示')) {
    warnings.push('目录数量超过展开上限，较深目录已合并显示')
  }
  const children = root.children.slice(0, maxChildren).map(child => ({
    name: child.name,
    path: child.path,
    bytes: child.bytes,
    files: child.files,
    dirs: child.dirs,
  }))
  const typeSummary = [...typeMap.values()].sort((left, right) => right.bytes - left.bytes)
  const finishedAt = now()
  return {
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
    children,
    childrenTotal: root.children.length,
    childrenTruncated: root.children.length > maxChildren,
    typeSummary,
    typeSummaryTruncated: typeSummary.length > STORAGE_LIMITS.maxTypeEntries,
    topFiles,
    recent,
    recentDays,
    skipped,
    scannedAt: new Date(startedAt).toISOString(),
    durationMs: Math.max(0, finishedAt - startedAt),
    truncated,
    cancelled,
    treeTruncated,
    warnings,
    errors,
    tree: root,
  }
}

async function hashFile(file, { deadline, hashBudget, now = Date.now, maxHashFiles, maxHashBytes }) {
  const hash = createHash('sha256')
  const stream = createReadStream(file)
  let bytes = 0
  try {
    for await (const chunk of stream) {
      checkBudget(chunk.length)
      if (now() > deadline) {
        const error = new Error('hash timeout')
        error.code = 'TIMEOUT'
        throw error
      }
      hash.update(chunk)
      bytes += chunk.length
      hashBudget.bytes += chunk.length
    }
  } finally {
    stream.destroy()
  }
  return { hash: hash.digest('hex'), bytes }
  function checkBudget(chunkLength) {
    if (hashBudget.files > maxHashFiles) {
      const error = new Error('hash file limit')
      error.code = 'LIMIT'
      throw error
    }
    if (hashBudget.bytes + chunkLength > maxHashBytes) {
      const error = new Error('hash bytes limit')
      error.code = 'LIMIT'
      throw error
    }
  }
}

export async function findDuplicates(displayPath, realPath, {
  minSize = STORAGE_LIMITS.defaultMinSize,
  now = Date.now,
  deadline = now() + STORAGE_LIMITS.duplicatesTimeoutMs,
  maxTrackedCandidateFiles = STORAGE_LIMITS.maxTrackedCandidateFiles,
  maxHashFiles = STORAGE_LIMITS.maxHashFiles,
  maxHashBytes = STORAGE_LIMITS.maxHashBytes,
  lstatFn = lstat,
  readdirFn = readdir,
} = {}) {
  const startedAt = now()
  const warnings = []
  const errors = []
  const sizeMap = new Map()
  let scannedFiles = 0
  let candidateFiles = 0
  let truncated = false
  let stop = false
  const errorSample = (entry, error) => {
    if (errors.length < STORAGE_LIMITS.maxErrors) errors.push({ path: entry, error: error.code || error.message || '读取失败' })
  }
  const stack = [{ display: displayPath, real: realPath }]
  while (stack.length && !stop) {
    if (now() > deadline) {
      truncated = true
      warnings.push('扫描超时，结果可能不完整')
      break
    }
    const current = stack.pop()
    let entries = []
    try {
      entries = await readdirFn(current.real, { withFileTypes: true })
    } catch (error) {
      errorSample(current.display, error)
      continue
    }
    for (const entry of entries) {
      if (stop) break
      if (now() > deadline) {
        truncated = true
        warnings.push('扫描超时，结果可能不完整')
        stop = true
        break
      }
      const entryDisplay = path.posix.join(current.display, entry.name)
      const entryReal = path.join(current.real, entry.name)
      if (entry.isSymbolicLink()) continue
      if (entry.isDirectory()) {
        stack.push({ display: entryDisplay, real: entryReal })
        continue
      }
      if (!entry.isFile()) continue
      let info
      try {
        info = await lstatFn(entryReal)
      } catch (error) {
        if (error.code === 'ENOENT' || error.code === 'ENOTDIR') {
          skipped += 1
          continue
        }
        errorSample(entryDisplay, error)
        continue
      }
      if (info.isSymbolicLink() || !info.isFile()) continue
      scannedFiles += 1
      if (info.size < minSize) continue
      if (candidateFiles >= maxTrackedCandidateFiles) {
        truncated = true
        if (!warnings.includes('候选文件数量超过上限，仅统计部分文件')) warnings.push('候选文件数量超过上限，仅统计部分文件')
        stop = true
        break
      }
      candidateFiles += 1
      const list = sizeMap.get(info.size) || []
      list.push({ path: entryDisplay, realPath: entryReal, name: entry.name, size: info.size, mtime: info.mtimeMs })
      sizeMap.set(info.size, list)
    }
  }
  const candidateGroups = [...sizeMap.entries()]
    .filter(([, files]) => files.length >= 2)
    .map(([size, files]) => ({ size, files, potential: (files.length - 1) * size }))
    .sort((left, right) => right.potential - left.potential)
  const hashBudget = { files: 0, bytes: 0 }
  const resultMap = new Map() // size -> Map(hash -> files)
  let hashLimitHit = false
  let hashTimeout = false
  for (const group of candidateGroups) {
    if (hashLimitHit || hashTimeout) break
    const byHash = new Map()
    for (const file of group.files) {
      if (hashBudget.files >= maxHashFiles || hashBudget.bytes >= maxHashBytes) {
        hashLimitHit = true
        truncated = true
        break
      }
      if (now() > deadline) {
        hashTimeout = true
        truncated = true
        break
      }
      hashBudget.files += 1
      let hashed
      try {
        hashed = await hashFile(file.realPath || file.path, { deadline, hashBudget, now, maxHashFiles, maxHashBytes })
      } catch (error) {
        hashBudget.files -= 1
        if (error.code === 'LIMIT') {
          hashLimitHit = true
          truncated = true
          break
        }
        if (error.code === 'TIMEOUT') {
          hashTimeout = true
          truncated = true
          break
        }
        errorSample(file.path, error)
        continue
      }
      const list = byHash.get(hashed.hash) || []
      list.push(file)
      byHash.set(hashed.hash, list)
    }
    if (hashTimeout) {
      if (!warnings.includes('哈希计算超时，结果可能不完整')) warnings.push('哈希计算超时，结果可能不完整')
    }
    if (hashLimitHit) {
      if (!warnings.includes('哈希计算达到数量或容量上限，仅确认部分重复文件')) warnings.push('哈希计算达到数量或容量上限，仅确认部分重复文件')
    }
    const duplicates = [...byHash.entries()].filter(([, files]) => files.length >= 2)
    if (duplicates.length) resultMap.set(group.size, duplicates)
  }
  const allGroups = []
  let totalWastedBytes = 0
  let totalDuplicateFiles = 0
  for (const [size, duplicates] of resultMap) {
    for (const [hash, files] of duplicates) {
      const wasted = size * (files.length - 1)
      totalWastedBytes += wasted
      totalDuplicateFiles += files.length
      allGroups.push({
        size,
        hash,
        count: files.length,
        wastedBytes: wasted,
        files: files.slice(0, STORAGE_LIMITS.maxFilesPerGroup).map(file => ({
          path: file.path,
          name: file.name,
          size: file.size,
          mtime: file.mtime,
        })),
        filesTruncated: files.length > STORAGE_LIMITS.maxFilesPerGroup,
      })
    }
  }
  allGroups.sort((left, right) => right.wastedBytes - left.wastedBytes)
  const totalDuplicateGroups = allGroups.length
  const groups = allGroups.slice(0, STORAGE_LIMITS.maxDuplicateGroups)
  const finishedAt = now()
  return {
    version: 1,
    path: displayPath,
    minSize,
    scannedAt: new Date(startedAt).toISOString(),
    durationMs: Math.max(0, finishedAt - startedAt),
    scannedFiles,
    candidateFiles,
    sizeGroups: candidateGroups.length,
    hashedFiles: hashBudget.files,
    hashedBytes: hashBudget.bytes,
    totalDuplicateGroups,
    totalDuplicateFiles,
    totalWastedBytes,
    groups,
    groupsTruncated: totalDuplicateGroups > groups.length,
    truncated,
    warnings,
    errors,
  }
}

export async function toPhysicalStoragePath(displayPath, roots, {
  statFn = stat,
  realpathFn = realpath,
} = {}) {
  const list = roots || []
  let best = null
  for (const root of list) {
    if (displayPath === root.path || displayPath.startsWith(`${root.path}/`)) {
      if (!best || root.path.length > best.path.length) best = root
    }
  }
  if (!best) throw storageError('目录不在允许的共享文件夹或存储空间内', 403, 'PATH_NOT_ALLOWED')
  if (best.kind !== 'share') {
    return { displayPath, physicalPath: await realpathFn(displayPath) }
  }
  const parts = best.path.split('/').filter(Boolean)
  if (parts.length !== 4 || parts[0] !== 'fs') {
    return { displayPath, physicalPath: await realpathFn(displayPath) }
  }
  const [, uid, , share] = parts
  const relative = displayPath === best.path ? '' : displayPath.slice(best.path.length + 1)
  for (const root of list) {
    if (root.kind !== 'mount') continue
    const candidateRoot = path.join(root.path, uid, share)
    let rootInfo
    try {
      rootInfo = await statFn(candidateRoot)
    } catch {
      continue
    }
    if (!rootInfo.isDirectory()) continue
    const candidate = relative ? path.join(candidateRoot, relative) : candidateRoot
    try {
      const resolvedRoot = await realpathFn(candidateRoot)
      const resolved = await realpathFn(candidate)
      if (resolved !== resolvedRoot && !resolved.startsWith(`${resolvedRoot}${path.sep}`)) continue
      return { displayPath, physicalPath: resolved }
    } catch {
      continue
    }
  }
  return { displayPath, physicalPath: await realpathFn(displayPath) }
}

export async function deleteStoragePath(displayPath, realPath, {
  lstatFn = lstat,
  rmFn = rm,
  unlinkFn = unlink,
} = {}) {
  let info
  try {
    info = await lstatFn(realPath)
  } catch {
    throw storageError('目标不存在或无法访问', 404, 'PATH_NOT_FOUND')
  }
  if (info.isSymbolicLink()) throw storageError('不支持删除符号链接', 400, 'SYMLINK_NOT_ALLOWED')
  try {
    if (info.isDirectory()) {
      await rmFn(realPath, { recursive: true, force: false })
      return { deleted: true, path: displayPath, type: 'dir' }
    }
    if (info.isFile()) {
      await unlinkFn(realPath)
      return { deleted: true, path: displayPath, type: 'file' }
    }
  } catch (error) {
    throw storageError(`删除失败：${error.code || error.message || '未知错误'}`, 500, 'DELETE_FAILED')
  }
  throw storageError('仅支持删除普通文件或目录', 400, 'UNSUPPORTED_TYPE')
}

export async function moveStoragePath(sourceDisplay, sourceReal, destDisplay, destReal, {
  lstatFn = lstat,
  renameFn = rename,
} = {}) {
  let destInfo
  try {
    destInfo = await lstatFn(destReal)
  } catch {
    throw storageError('目标目录不存在或无法访问', 404, 'DEST_NOT_FOUND')
  }
  if (!destInfo.isDirectory() || destInfo.isSymbolicLink()) {
    throw storageError('目标路径必须是目录', 400, 'DEST_NOT_DIRECTORY')
  }
  if (destReal === sourceReal || destReal.startsWith(`${sourceReal}${path.sep}`)) {
    throw storageError('不能把目录移动到自身或子目录内', 400, 'INVALID_DESTINATION')
  }
  const baseName = path.posix.basename(sourceDisplay)
  const targetDisplay = path.posix.join(destDisplay, baseName)
  const targetReal = path.join(destReal, path.basename(sourceReal))
  let exists = false
  try {
    await lstatFn(targetReal)
    exists = true
  } catch (error) {
    if (error.code !== 'ENOENT') throw storageError(`无法检查目标位置：${error.code || error.message}`, 500, 'CHECK_FAILED')
  }
  if (exists) throw storageError('目标目录已存在同名文件或目录', 409, 'TARGET_EXISTS')
  try {
    await renameFn(sourceReal, targetReal)
  } catch (error) {
    if (error.code === 'EXDEV') {
      throw storageError('暂不支持跨存储空间移动，请选择同一存储空间内的目标目录', 400, 'CROSS_DEVICE')
    }
    throw storageError(`移动失败：${error.code || error.message || '未知错误'}`, 500, 'MOVE_FAILED')
  }
  return { moved: true, from: sourceDisplay, to: targetDisplay }
}
