import { createHash } from 'node:crypto'
import { gunzipSync } from 'node:zlib'
import { expectedRunAs } from './edition.mjs'

const DEFAULT_MAX_DECOMPRESSED = 64 * 1024 * 1024
const DEFAULT_MAX_PACKAGE_SIZE = 64 * 1024 * 1024

function packageError(message, code = 'FKP_INVALID') {
  const error = new Error(message)
  error.status = 400
  error.code = code
  return error
}

function safeEntryName(raw, label) {
  let name = String(raw || '').replace(/\0.*$/, '')
  while (name.startsWith('./')) name = name.slice(2)
  if (!name || name.length > 300) throw packageError(`${label} 包含无效文件路径`)
  if (name.startsWith('/') || name.includes('\\') || name.includes('\0')) throw packageError(`${label} 包含不安全路径`)
  const isDirectory = name.endsWith('/')
  const normalized = isDirectory ? name.slice(0, -1) : name
  const segments = normalized.split('/')
  if (!normalized || segments.some(seg => seg === '' || seg === '.' || seg === '..')) {
    throw packageError(`${label} 包含越界路径`)
  }
  return { name: normalized, isDirectory }
}

function parseTar(buffer, label = 'FPK', maxEntries = 4096, maxEntrySize = DEFAULT_MAX_DECOMPRESSED) {
  if (!Buffer.isBuffer(buffer) || !buffer.length) throw packageError(`${label} 为空`)
  const entries = []
  const files = new Map()
  let offset = 0
  let longName = null
  let count = 0
  while (offset + 512 <= buffer.length) {
    const header = buffer.subarray(offset, offset + 512)
    if (header.every(byte => byte === 0)) break
    count += 1
    if (count > maxEntries) throw packageError(`${label} 文件数量超出限制`)
    const nameField = header.subarray(0, 100).toString('utf8').replace(/\0.*$/, '')
    const prefix = header.subarray(345, 500).toString('utf8').replace(/\0.*$/, '')
    const rawName = longName || (prefix ? `${prefix}/${nameField}` : nameField)
    longName = null
    const sizeText = header.subarray(124, 136).toString('ascii').replace(/\0.*$/, '').trim()
    const size = sizeText ? parseInt(sizeText, 8) : 0
    if (!Number.isSafeInteger(size) || size < 0 || size > maxEntrySize) {
      throw packageError(`${label} 条目大小无效`)
    }
    const type = String.fromCharCode(header[156] || 48)
    const dataStart = offset + 512
    const dataEnd = dataStart + size
    if (dataEnd > buffer.length) throw packageError(`${label} 条目数据越界`)
    if (type === 'x' || type === 'g') {
      // PAX headers are skipped only for archive metadata; our packages do not
      // need extended attributes and sensitive files are never extracted.
      offset = dataStart + Math.ceil(size / 512) * 512
      continue
    }
    if (type === 'L') {
      longName = buffer.subarray(dataStart, dataEnd).toString('utf8').replace(/\0.*$/, '')
      offset = dataStart + Math.ceil(size / 512) * 512
      continue
    }
    if (type === '1' || type === '2') throw packageError(`${label} 不允许符号链接或硬链接`)
    const { name, isDirectory } = safeEntryName(rawName, label)
    entries.push({ name, size, type, isDirectory })
    if (!isDirectory && (type === '0' || type === '\0' || type === '7')) {
      if (files.has(name)) throw packageError(`${label} 包含重复文件：${name}`)
      files.set(name, buffer.subarray(dataStart, dataEnd))
    }
    offset = dataStart + Math.ceil(size / 512) * 512
  }
  return { entries, files }
}

function readTarFile(buffer, target, label) {
  const parsed = parseTar(buffer, label)
  const data = parsed.files.get(target)
  if (!data) return null
  return data
}

export function parseManifestText(text) {
  const result = {}
  if (typeof text !== 'string') return result
  for (const line of text.split(/\r?\n/)) {
    if (!line || /^\s*#/.test(line)) continue
    const index = line.indexOf('=')
    if (index < 0) continue
    const key = line.slice(0, index).trim()
    const value = line.slice(index + 1).trim()
    if (key && !Object.hasOwn(result, key)) result[key] = value
  }
  return result
}

function parsePrivilege(text, label) {
  let value
  try {
    value = JSON.parse(text)
  } catch {
    throw packageError(`${label} 不是有效 JSON`)
  }
  const runAs = value?.defaults?.['run-as']
  if (!['root', 'package'].includes(runAs)) throw packageError(`${label} 的 run-as 无效`)
  return runAs
}

export function inspectFpk(buffer, { maxDecompressed = DEFAULT_MAX_DECOMPRESSED, maxPackageSize = DEFAULT_MAX_PACKAGE_SIZE } = {}) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 20) throw packageError('FPK 包为空或过小')
  if (buffer.length > maxPackageSize) throw packageError('FPK 包超过大小限制')
  if (buffer[0] !== 0x1f || buffer[1] !== 0x8b) throw packageError('FPK 不是 gzip 归档')
  let outer
  try {
    outer = gunzipSync(buffer, { maxOutputLength: maxDecompressed })
  } catch {
    throw packageError('FPK 解压失败或超过限制')
  }
  const outerParsed = parseTar(outer, 'FPK', 4096, maxDecompressed)
  const manifestBytes = outerParsed.files.get('manifest')
  if (!manifestBytes) throw packageError('FPK 缺少 manifest')
  const manifestText = manifestBytes.toString('utf8')
  const manifest = parseManifestText(manifestText)
  if (!manifest.appname) throw packageError('FPK manifest 缺少 appname')
  const outerPrivilegeBytes = outerParsed.files.get('config/privilege')
  if (!outerPrivilegeBytes) throw packageError('FPK 缺少 config/privilege')
  const outerRunAs = parsePrivilege(outerPrivilegeBytes.toString('utf8'), 'config/privilege')
  const mainBytes = outerParsed.files.get('cmd/main')
  if (!mainBytes) throw packageError('FPK 缺少 cmd/main')
  const mainText = mainBytes.toString('utf8')
  const appTgz = outerParsed.files.get('app.tgz')
  if (!appTgz) throw packageError('FPK 缺少 app.tgz')
  let inner
  try {
    inner = gunzipSync(appTgz, { maxOutputLength: maxDecompressed })
  } catch {
    throw packageError('app.tgz 解压失败或超过限制')
  }
  const innerParsed = parseTar(inner, 'app.tgz', 4096, maxDecompressed)
  const innerPrivilegeBytes = innerParsed.files.get('config/privilege')
  if (!innerPrivilegeBytes) throw packageError('app.tgz 缺少 config/privilege')
  const innerRunAs = parsePrivilege(innerPrivilegeBytes.toString('utf8'), 'app.tgz config/privilege')
  if (outerRunAs !== innerRunAs) throw packageError('FPK 外层与内层 privilege 不一致')
  const files = [...innerParsed.entries].filter(entry => !entry.isDirectory).map(entry => entry.name)
  return {
    manifest,
    manifestText,
    runAs: innerRunAs,
    outerRunAs,
    innerRunAs,
    mainText,
    files,
    hasScannerWorker: innerParsed.files.has('scripts/scanner-worker.mjs'),
    outerNames: outerParsed.entries.map(entry => entry.name),
  }
}

export function verifyUpdatePackage(buffer, {
  edition,
  version,
  platform = 'x86',
  expectedSha256,
  expectedSize,
  appname = 'fn-port-relay',
} = {}) {
  if (!['standard', 'advanced'].includes(edition)) throw packageError('目标版本类型无效', 'PACKAGE_VERIFY_FAILED')
  if (typeof version !== 'string' || !version) throw packageError('目标版本无效', 'PACKAGE_VERIFY_FAILED')
  if (expectedSize !== undefined && buffer.length !== expectedSize) {
    throw packageError(`更新包大小不符（期望 ${expectedSize}，实际 ${buffer.length}）`, 'PACKAGE_SIZE_MISMATCH')
  }
  const digest = createHash('sha256').update(buffer).digest('hex')
  if (expectedSha256 && digest !== expectedSha256) {
    throw packageError('更新包 SHA-256 不符', 'PACKAGE_DIGEST_MISMATCH')
  }
  const info = inspectFpk(buffer)
  if (info.manifest.appname !== appname) throw packageError(`更新包应用标识不符：${info.manifest.appname}`, 'PACKAGE_APPNAME_MISMATCH')
  if (info.manifest.version !== version) {
    throw packageError(`更新包版本不符（期望 ${version}，实际 ${info.manifest.version || '未知'}）`, 'PACKAGE_VERSION_MISMATCH')
  }
  if (info.manifest.platform !== platform) {
    throw packageError(`更新包架构不符（期望 ${platform}，实际 ${info.manifest.platform || '未知'}）`, 'PACKAGE_PLATFORM_MISMATCH')
  }
  const expectedPrivilege = expectedRunAs(edition)
  if (info.runAs !== expectedPrivilege) {
    throw packageError(`更新包权限类型不符（期望 ${expectedPrivilege}，实际 ${info.runAs}）`, 'PACKAGE_PRIVILEGE_MISMATCH')
  }
  if (!info.mainText.includes(`TOOLBOX_EDITION=${edition}`)) {
    throw packageError('更新包的版本类型标记与目标不一致', 'PACKAGE_EDITION_MISMATCH')
  }
  if (edition === 'standard' && info.hasScannerWorker) {
    throw packageError('标准版更新包不应包含 root 采集进程', 'PACKAGE_STANDARD_UNSAFE')
  }
  if (edition === 'advanced' && !info.hasScannerWorker) {
    throw packageError('高级版更新包缺少 root 采集进程', 'PACKAGE_ADVANCED_INVALID')
  }
  return { ...info, sha256: digest, size: buffer.length }
}
