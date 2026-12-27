import {
  chmodSync,
  chownSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import path from 'node:path'
import {
  STORAGE_LIMITS,
  analyzeDirectory,
  deleteStoragePath,
  discoverRoots,
  findDuplicates,
  moveStoragePath,
  publicRoots,
  storageError,
  toPhysicalStoragePath,
  validateStoragePath,
} from './storage.mjs'

function storageProtocolError(message, code = 'STORAGE_PROTOCOL_ERROR') {
  const error = new Error(message)
  error.code = code
  return error
}

function validateRequestPath(value) {
  if (typeof value !== 'string' || value.length < 1 || value.length > 1024) throw storageProtocolError('目录路径无效')
  if (!value.startsWith('/') || value.includes('\0')) throw storageProtocolError('目录路径无效')
  const segments = value.split('/')
  if (segments.includes('..') || segments.includes('.')) throw storageProtocolError('目录路径不能包含相对路径')
  return value
}

export function normalizeStorageRequest(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw storageProtocolError('存储分析请求格式无效')
  const id = typeof value.id === 'string' ? value.id : ''
  if (!/^[A-Za-z0-9_-]{8,64}$/.test(id)) throw storageProtocolError('存储分析请求 ID 无效')
  const kind = String(value.kind || '')
  const createdAt = Number(value.createdAt)
  if (!Number.isFinite(createdAt) || createdAt <= 0) throw storageProtocolError('存储分析请求时间无效')
  if (kind === 'storage_roots') return { id, kind, createdAt }
  if (kind === 'storage_scan') {
    const target = validateRequestPath(value.path)
    return { id, kind, path: target, createdAt }
  }
  if (kind === 'storage_duplicates') {
    const target = validateRequestPath(value.path)
    const minSize = Number(value.minSize === undefined ? STORAGE_LIMITS.defaultMinSize : value.minSize)
    if (!Number.isInteger(minSize) || minSize < 1024 || minSize > 1024 * 1024 * 1024) {
      throw storageProtocolError('最小文件大小无效')
    }
    return { id, kind, path: target, minSize, createdAt }
  }
  if (kind === 'storage_delete') {
    const target = validateRequestPath(value.path)
    if (value.confirm !== '确认删除') throw storageProtocolError('删除确认文本无效')
    return { id, kind, path: target, confirm: '确认删除', createdAt }
  }
  if (kind === 'storage_move') {
    const target = validateRequestPath(value.path)
    const destination = validateRequestPath(value.destination)
    return { id, kind, path: target, destination, createdAt }
  }
  throw storageProtocolError('不支持的存储分析请求类型')
}

export function isStaleStorageRequest(request, now = Date.now()) {
  return !request || typeof request.createdAt !== 'number' || now - request.createdAt > STORAGE_LIMITS.requestTtlMs
}

export async function executeStorageRequest(request, deps = {}) {
  const roots = await (deps.roots
    ? deps.roots
    : deps.discoverRoots
      ? deps.discoverRoots()
      : discoverRoots())
  if (request.kind === 'storage_roots') {
    return { roots: publicRoots(roots) }
  }
  const sourceCheckDeps = { ...(deps.pathDeps || {}), requireDirectory: request.kind === 'storage_scan' || request.kind === 'storage_duplicates' }
  const validated = await validateStoragePath(request.path, roots, sourceCheckDeps)
  if (request.kind === 'storage_scan') {
    const analyze = deps.analyzeDirectory || analyzeDirectory
    return analyze(validated.displayPath, validated.realPath, {
      ...(deps.analyzeOptions || {}),
      ...(deps.isCancelled ? { isCancelled: deps.isCancelled } : {}),
      ...(deps.onProgress ? { onProgress: deps.onProgress } : {}),
    })
  }
  if (request.kind === 'storage_duplicates') {
    const find = deps.findDuplicates || findDuplicates
    return find(validated.displayPath, validated.realPath, {
      minSize: request.minSize,
      ...(deps.duplicateOptions || {}),
    })
  }
  const isRootTarget = roots.some(root => validated.displayPath === root.path || validated.realPath === root.realPath)
  if (request.kind === 'storage_delete') {
    if (isRootTarget) throw storageError('不能删除共享文件夹或存储空间根目录', 403, 'ROOT_PROTECTED')
    const remove = deps.deleteStoragePath || deleteStoragePath
    const physical = await (deps.toPhysicalStoragePath || toPhysicalStoragePath)(validated.displayPath, roots, deps.pathDeps || {})
    return remove(validated.displayPath, physical.physicalPath)
  }
  if (request.kind === 'storage_move') {
    if (isRootTarget) throw storageError('不能移动共享文件夹或存储空间根目录', 403, 'ROOT_PROTECTED')
    const dest = await validateStoragePath(request.destination, roots, deps.pathDeps || {})
    const sourcePhysical = await (deps.toPhysicalStoragePath || toPhysicalStoragePath)(validated.displayPath, roots, deps.pathDeps || {})
    const destPhysical = await (deps.toPhysicalStoragePath || toPhysicalStoragePath)(dest.displayPath, roots, deps.pathDeps || {})
    const move = deps.moveStoragePath || moveStoragePath
    return move(validated.displayPath, sourcePhysical.physicalPath, dest.displayPath, destPhysical.physicalPath)
  }
  throw storageProtocolError('不支持的存储分析请求类型')
}

function writeProgressAtomic(file, progress, gid) {
  mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
  const temporary = `${file}.${process.pid}.${Date.now()}.tmp`
  try {
    writeFileSync(temporary, `${JSON.stringify(progress)}\n`, { mode: 0o640 })
    chmodSync(temporary, 0o640)
    if (process.getuid?.() === 0 && Number.isInteger(gid) && gid > 0) {
      chownSync(temporary, 0, gid)
    }
    renameSync(temporary, file)
  } catch {
    try { unlinkSync(temporary) } catch {}
  }
}

function writeResultAtomic(file, result, gid) {
  mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
  const temporary = `${file}.${process.pid}.${Date.now()}.tmp`
  try {
    writeFileSync(temporary, `${JSON.stringify(result, null, 2)}\n`, { mode: 0o640 })
    chmodSync(temporary, 0o640)
    if (process.getuid?.() === 0 && Number.isInteger(gid) && gid > 0) {
      chownSync(temporary, 0, gid)
    }
    renameSync(temporary, file)
  } catch (error) {
    try { unlinkSync(temporary) } catch {}
    throw error
  }
}

function removeFile(file) {
  try { unlinkSync(file) } catch {}
}

export async function handleStorageRequest({
  requestFile,
  resultFile,
  progressFile = null,
  cancelFile = null,
  gid = 0,
  now = () => Date.now(),
  deps = {},
} = {}) {
  if (!requestFile || !resultFile || !existsSync(requestFile)) return false
  const startedAt = now()
  let raw
  try {
    raw = readFileSync(requestFile, 'utf8')
  } catch {
    removeFile(requestFile)
    return false
  }
  let parsed
  try {
    parsed = JSON.parse(raw)
  } catch {
    removeFile(requestFile)
    return false
  }
  const id = typeof parsed?.id === 'string' && /^[A-Za-z0-9_-]{8,64}$/.test(parsed.id) ? parsed.id : null
  let request
  try {
    request = normalizeStorageRequest(parsed)
  } catch (error) {
    if (id) {
      writeResultAtomic(resultFile, {
        id,
        ok: false,
        kind: typeof parsed?.kind === 'string' ? parsed.kind.slice(0, 30) : '',
        data: null,
        error: error.message || '存储分析请求无效',
        startedAt,
        finishedAt: now(),
      }, gid)
    }
    removeFile(requestFile)
    return true
  }
  if (isStaleStorageRequest(request, now())) {
    removeFile(requestFile)
    return false
  }
  let result
  const runtimeDeps = { ...deps }
  if (request.kind === 'storage_scan') {
    if (cancelFile) {
      runtimeDeps.isCancelled = () => {
        try {
          const parsedCancel = JSON.parse(readFileSync(cancelFile, 'utf8'))
          return Boolean(parsedCancel && parsedCancel.id === request.id)
        } catch {
          return false
        }
      }
    }
    if (progressFile) {
      runtimeDeps.onProgress = progress => {
        writeProgressAtomic(progressFile, {
          id: request.id,
          done: false,
          dirs: progress.dirs,
          files: progress.files,
          bytes: progress.bytes,
          currentPath: progress.currentPath,
          startedAt: progress.startedAt,
          updatedAt: progress.updatedAt,
        }, gid)
      }
    }
  }
  try {
    const data = await executeStorageRequest(request, runtimeDeps)
    if (progressFile && request.kind === 'storage_scan') {
      writeProgressAtomic(progressFile, {
        id: request.id,
        done: true,
        dirs: data?.dirCount ?? 0,
        files: data?.fileCount ?? 0,
        bytes: data?.totalBytes ?? 0,
        currentPath: data?.path ?? request.path,
        updatedAt: now(),
      }, gid)
    }
    result = {
      id: request.id,
      ok: true,
      kind: request.kind,
      data,
      error: null,
      startedAt,
      finishedAt: now(),
    }
  } catch (error) {
    result = {
      id: request.id,
      ok: false,
      kind: request.kind,
      data: null,
      error: error.message || '存储分析失败',
      startedAt,
      finishedAt: now(),
    }
  }
  try {
    writeResultAtomic(resultFile, result, gid)
  } finally {
    removeFile(requestFile)
  }
  console.log(`[${new Date().toISOString()}] storage ${request.kind} ${result.ok ? 'ok' : 'fail'} (${result.finishedAt - startedAt}ms)`)
  return true
}
