import { createHash, createPublicKey, verify } from 'node:crypto'
import path from 'node:path'
import { fetchBuffer, fetchJson, validateRemoteUrl, ALLOWED_REMOTE_HOSTS } from './http-fetch.mjs'
import { readZip } from './app-zip.mjs'
import { EXTERNAL_FPK_MAX_BYTES, inspectExternalPackage } from './external-fpk.mjs'
import {
  APP_SPEC_VERSION,
  assertPlainObject,
  isRevoked,
  safeRelativePath,
  validateAppManifest,
  validateIndex,
  validateRelease,
  validateExternalRelease,
  validateSignatureEnvelope,
  validateSourceDescriptor,
  validateView,
} from './app-spec.mjs'
import { compareSemver, maxSemver } from './semver.mjs'

const BRANCH_PATTERN = /^[A-Za-z0-9._-]{1,80}$/
const REPO_PATTERN = /^[A-Za-z0-9._-]{1,100}$/
const MAX_SOURCE_JSON = 64 * 1024
const MAX_INDEX_JSON = 1024 * 1024
const MAX_SIGNATURE_JSON = 8 * 1024
const MAX_RELEASE_JSON = 64 * 1024
const MAX_ARTIFACT = 5 * 1024 * 1024
const ALLOWED_PACKAGE_FILES = Object.freeze(['app.json', 'view.json', 'LICENSE', 'icon.png'])

function sourceError(message, status = 400, code = 'SOURCE_ERROR') {
  const error = new Error(message)
  error.status = status
  error.code = code
  return error
}

function sha256(buffer) {
  return createHash('sha256').update(buffer).digest('hex')
}

function parseJsonBuffer(buffer, label) {
  try {
    return JSON.parse(buffer.toString('utf8'))
  } catch {
    throw sourceError(`${label} 不是有效 JSON`, 400, 'INVALID_JSON')
  }
}

export function parseRepoUrl(input) {
  if (typeof input !== 'string') throw sourceError('请输入 GitHub 或 Gitee 仓库地址', 400, 'INVALID_REPO_URL')
  let text = input.trim()
  if (!text || text.length > 300) throw sourceError('仓库地址格式无效', 400, 'INVALID_REPO_URL')
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(text)) text = `https://${text}`
  if (/(^|\/)(?:\.|%2e){1,2}(\/|$)/i.test(text.replace(/^[a-z][a-z0-9+.-]*:\/\/[^/]+/i, ''))) {
    throw sourceError('仓库地址路径无效', 400, 'INVALID_REPO_URL')
  }
  let url
  try {
    url = new URL(text)
  } catch {
    throw sourceError('仓库地址格式无效', 400, 'INVALID_REPO_URL')
  }
  if (url.protocol !== 'https:' || url.username || url.password || (url.port && url.port !== '443')) {
    throw sourceError('仓库地址必须为无凭据的 HTTPS 地址', 400, 'INVALID_REPO_URL')
  }
  const host = url.hostname.toLowerCase().replace(/^www\./, '')
  const platform = host === 'github.com' ? 'github' : host === 'gitee.com' ? 'gitee' : null
  if (!platform) throw sourceError('仅支持 github.com 或 gitee.com 仓库', 400, 'UNSUPPORTED_HOST')
  const segments = url.pathname.split('/').filter(Boolean).map(part => {
    try {
      return decodeURIComponent(part)
    } catch {
      throw sourceError('仓库地址编码无效', 400, 'INVALID_REPO_URL')
    }
  })
  if (segments.length < 2) throw sourceError('仓库地址需要包含所有者和仓库名', 400, 'INVALID_REPO_URL')
  const owner = segments[0]
  let repo = segments[1].replace(/\.git$/i, '')
  if (!REPO_PATTERN.test(owner) || !REPO_PATTERN.test(repo)) throw sourceError('仓库所有者和名称无效', 400, 'INVALID_REPO_URL')
  let branch = null
  let dir = 'toolbox'
  let rest = segments.slice(2)
  if (rest.length) {
    if (rest[0] === 'tree' || rest[0] === 'blob') {
      rest = rest.slice(1)
      if (!rest.length || !BRANCH_PATTERN.test(rest[0])) throw sourceError('仓库分支名称无效', 400, 'INVALID_REPO_URL')
      branch = rest.shift()
      if (rest.length) {
        const candidate = safeRelativePath(rest.join('/'))
        if (!candidate) throw sourceError('仓库目录路径无效', 400, 'INVALID_REPO_URL')
        dir = candidate
      } else dir = ''
    } else {
      throw sourceError('仓库地址仅支持仓库根、tree/<分支>/<目录>', 400, 'INVALID_REPO_URL')
    }
  }
  return {
    platform,
    owner,
    repo,
    branch,
    dir,
    pageUrl: `https://${platform === 'github' ? 'github.com' : 'gitee.com'}/${owner}/${repo}`,
  }
}

function encodePath(value) {
  return value.split('/').filter(Boolean).map(segment => encodeURIComponent(segment)).join('/')
}

export function rawBaseFor(parsed, branch) {
  const dirSuffix = parsed.dir ? `/${encodePath(parsed.dir)}` : ''
  if (parsed.platform === 'github') {
    return `https://raw.githubusercontent.com/${parsed.owner}/${parsed.repo}/${encodeURIComponent(branch)}${dirSuffix}`
  }
  return `https://gitee.com/${parsed.owner}/${parsed.repo}/raw/${encodeURIComponent(branch)}${dirSuffix}`
}

function joinRaw(base, relative) {
  return `${base.replace(/\/+$/, '')}/${encodePath(relative)}`
}

function uniqueBases(list) {
  const result = []
  for (const item of list || []) {
    if (typeof item === 'string' && item && !result.includes(item)) result.push(item)
  }
  return result
}

async function fetchRelativeWithMirrors(bases, relative, { fetchImpl, timeoutMs, maxBytes }) {
  let lastError = null
  for (const base of bases) {
    const url = joinRaw(base, relative)
    try {
      validateRemoteUrl(url, { allowedHosts: ALLOWED_REMOTE_HOSTS })
      const result = await fetchBuffer(url, {
        fetchImpl,
        timeoutMs,
        maxBytes,
        allowedHosts: ALLOWED_REMOTE_HOSTS,
      })
      return { ...result, base }
    } catch (error) {
      if (['HOST_NOT_ALLOWED', 'INVALID_URL'].includes(error?.code)) throw error
      lastError = error
    }
  }
  throw lastError || sourceError('没有可用的应用源下载地址', 502, 'SOURCE_UNREACHABLE')
}

async function resolveDefaultBranch(parsed, options) {
  const { fetchImpl, timeoutMs = 8000 } = options
  const apiUrl = parsed.platform === 'github'
    ? `https://api.github.com/repos/${parsed.owner}/${parsed.repo}`
    : `https://gitee.com/api/v5/repos/${parsed.owner}/${parsed.repo}`
  try {
    const response = await fetchJson(apiUrl, {
      fetchImpl,
      timeoutMs,
      maxBytes: 128 * 1024,
      allowedHosts: ALLOWED_REMOTE_HOSTS,
    })
    const branch = response.value?.default_branch
    if (typeof branch === 'string' && BRANCH_PATTERN.test(branch)) return branch
  } catch {
    // Fall back to probing the usual branch names below.
  }
  for (const branch of ['main', 'master']) {
    try {
      const base = rawBaseFor(parsed, branch)
      await fetchBuffer(joinRaw(base, 'source.json'), {
        fetchImpl,
        timeoutMs,
        maxBytes: MAX_SOURCE_JSON,
        allowedHosts: ALLOWED_REMOTE_HOSTS,
      })
      return branch
    } catch {
      // Try the next branch name.
    }
  }
  throw sourceError('无法确定仓库默认分支，请使用 tree/<分支>/<目录> 指定分支', 502, 'BRANCH_UNKNOWN')
}

function findKey(keys, keyId) {
  const key = keys.find(item => item.keyId === keyId)
  if (!key) throw sourceError(`未找到签名密钥 ${keyId}`, 400, 'KEY_NOT_FOUND')
  return key
}

export function verifySignature(keys, envelope, data) {
  const key = findKey(keys, envelope.keyId)
  let publicKey
  try {
    publicKey = createPublicKey(key.publicKey)
  } catch {
    throw sourceError('来源公钥无法解析', 400, 'INVALID_PUBLIC_KEY')
  }
  let ok = false
  try {
    ok = verify(null, data, publicKey, envelope.signature)
  } catch {
    ok = false
  }
  if (!ok) throw sourceError('签名校验失败', 400, 'BAD_SIGNATURE')
  return key
}

function assertFreshIndex(index, now) {
  const issued = Date.parse(index.issuedAt)
  const expires = Date.parse(index.expiresAt)
  if (expires <= now) throw sourceError('应用源索引已过期', 400, 'INDEX_EXPIRED')
  if (issued > now + 5 * 60 * 1000) throw sourceError('应用源索引签发时间晚于当前时间，请检查系统时钟', 400, 'INDEX_CLOCK_SKEW')
  if (expires - issued > 366 * 24 * 60 * 60 * 1000) throw sourceError('应用源索引有效期异常', 400, 'INDEX_TTL_INVALID')
}

export async function fetchSourceSnapshot(input, options = {}) {
  const parsed = typeof input === 'string' ? parseRepoUrl(input) : input
  const fetchImpl = options.fetchImpl
  const timeoutMs = options.timeoutMs || 8000
  const now = options.now ?? Date.now()
  const branch = parsed.branch || await resolveDefaultBranch(parsed, options)
  if (!BRANCH_PATTERN.test(branch)) throw sourceError('分支名称无效', 400, 'INVALID_BRANCH')
  const rawBase = rawBaseFor(parsed, branch)
  const optionMirrors = uniqueBases(options.mirrorBases)
  const sourceBases = uniqueBases([rawBase, ...optionMirrors])
  let sourceResult = null
  let sourceBase = rawBase
  let lastSourceError = null
  for (const base of sourceBases) {
    try {
      validateRemoteUrl(joinRaw(base, 'source.json'), { allowedHosts: ALLOWED_REMOTE_HOSTS })
      sourceResult = await fetchBuffer(joinRaw(base, 'source.json'), {
        fetchImpl,
        timeoutMs,
        maxBytes: MAX_SOURCE_JSON,
        allowedHosts: ALLOWED_REMOTE_HOSTS,
      })
      sourceBase = base
      break
    } catch (error) {
      if (['HOST_NOT_ALLOWED', 'INVALID_URL'].includes(error?.code)) throw error
      lastSourceError = error
    }
  }
  if (!sourceResult) throw lastSourceError || sourceError('无法读取应用源 source.json', 502, 'SOURCE_UNREACHABLE')
  const fingerprint = sha256(sourceResult.body)
  if (options.expectedFingerprint && fingerprint !== options.expectedFingerprint) {
    throw sourceError('应用源在确认前发生变化，请重新预览', 409, 'SOURCE_CHANGED')
  }
  const descriptor = validateSourceDescriptor(parseJsonBuffer(sourceResult.body, 'source.json'))
  const derivedMirrorBases = []
  for (const mirrorUrl of descriptor.mirrors || []) {
    try {
      const mirrorParsed = parseRepoUrl(mirrorUrl)
      const mirrorBranch = mirrorParsed.branch || branch
      const mirrorBase = rawBaseFor(mirrorParsed, mirrorBranch)
      if (mirrorBase !== rawBase && !derivedMirrorBases.includes(mirrorBase)) derivedMirrorBases.push(mirrorBase)
    } catch {
      // Ignore invalid or unsupported mirror declarations; they cannot enable downloads.
    }
  }
  const mirrorBases = uniqueBases([rawBase, sourceBase, ...optionMirrors, ...derivedMirrorBases]).filter(base => base !== rawBase)
  const indexBases = uniqueBases([sourceBase, rawBase, ...optionMirrors, ...derivedMirrorBases])
  let indexResult = null
  let indexBase = sourceBase
  let envelope = null
  let lastIndexError = null
  for (const base of indexBases) {
    try {
      validateRemoteUrl(joinRaw(base, 'index.json'), { allowedHosts: ALLOWED_REMOTE_HOSTS })
      validateRemoteUrl(joinRaw(base, 'index.json.sig'), { allowedHosts: ALLOWED_REMOTE_HOSTS })
      const candidateIndex = await fetchBuffer(joinRaw(base, 'index.json'), {
        fetchImpl,
        timeoutMs,
        maxBytes: MAX_INDEX_JSON,
        allowedHosts: ALLOWED_REMOTE_HOSTS,
      })
      const candidateSignature = await fetchBuffer(joinRaw(base, 'index.json.sig'), {
        fetchImpl,
        timeoutMs,
        maxBytes: MAX_SIGNATURE_JSON,
        allowedHosts: ALLOWED_REMOTE_HOSTS,
      })
      const candidateEnvelope = validateSignatureEnvelope(parseJsonBuffer(candidateSignature.body, 'index.json.sig'), 'index.json.sig')
      verifySignature(descriptor.signingKeys, candidateEnvelope, candidateIndex.body)
      indexResult = candidateIndex
      envelope = candidateEnvelope
      indexBase = base
      break
    } catch (error) {
      if (error?.code === 'BAD_SIGNATURE' || error?.code === 'KEY_NOT_FOUND' || error?.code === 'INVALID_SIGNATURE') throw error
      if (['HOST_NOT_ALLOWED', 'INVALID_URL'].includes(error?.code)) throw error
      lastIndexError = error
    }
  }
  if (!indexResult) throw lastIndexError || sourceError('无法读取应用源索引', 502, 'SOURCE_UNREACHABLE')
  const index = validateIndex(parseJsonBuffer(indexResult.body, 'index.json'), {
    keys: descriptor.signingKeys,
    sourceId: descriptor.sourceId,
  })
  assertFreshIndex(index, now)
  const id = `${parsed.platform}:${parsed.owner}/${parsed.repo}@${branch}${parsed.dir ? `/${parsed.dir}` : ''}`
  return {
    parsed: {
      platform: parsed.platform,
      owner: parsed.owner,
      repo: parsed.repo,
      branch,
      dir: parsed.dir,
    },
    id,
    url: parsed.pageUrl,
    rawBase,
    indexBase,
    mirrorBases: uniqueBases(mirrorBases),
    fingerprint,
    descriptor,
    index,
    indexSha256: sha256(indexResult.body),
    signatureKeyId: envelope.keyId,
  }
}

function activeEntries(snapshot) {
  return snapshot.index.entries.filter(entry => !isRevoked(entry, snapshot.index.revocations))
}

export function latestVersionFor(snapshot, appId, { includePrerelease = false } = {}) {
  const versions = activeEntries(snapshot)
    .filter(entry => entry.id === appId && (includePrerelease || entry.channel === 'stable'))
    .map(entry => entry.version)
  return maxSemver(versions)
}

function validatePng(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 33 || buffer.length > 1024 * 1024) throw sourceError('图标 PNG 大小无效')
  const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
  if (!buffer.subarray(0, 8).equals(signature)) throw sourceError('图标不是有效 PNG')
  if (buffer.toString('ascii', 12, 16) !== 'IHDR') throw sourceError('图标缺少 IHDR')
  const width = buffer.readUInt32BE(16)
  const height = buffer.readUInt32BE(20)
  if (!width || !height || width > 512 || height > 512) throw sourceError('图标尺寸需在 512×512 内')
  return { width, height }
}

export async function fetchDeclarativePackage(source, entry, options = {}) {
  const fetchImpl = options.fetchImpl
  const timeoutMs = options.timeoutMs || 8000
  const keys = source.descriptor?.signingKeys || source.signingKeys
  if (!Array.isArray(keys) || !keys.length) throw sourceError('应用源缺少受信公钥', 409, 'SOURCE_UNTRUSTED')
  if (!source.rawBase) throw sourceError('应用源缺少下载基点', 409, 'SOURCE_INVALID')
  const bases = uniqueBases([source.rawBase, ...(Array.isArray(source.mirrorBases) ? source.mirrorBases : [])])
  const releaseSigRelative = `${entry.release}.sig`
  const releaseResult = await fetchRelativeWithMirrors(bases, entry.release, {
    fetchImpl,
    timeoutMs,
    maxBytes: MAX_RELEASE_JSON,
  })
  if (sha256(releaseResult.body) !== entry.releaseSha256) {
    throw sourceError('发布描述摘要与目录不一致', 400, 'RELEASE_DIGEST_MISMATCH')
  }
  const releaseSigResult = await fetchRelativeWithMirrors(bases, releaseSigRelative, {
    fetchImpl,
    timeoutMs,
    maxBytes: MAX_SIGNATURE_JSON,
  })
  const releaseEnvelope = validateSignatureEnvelope(
    parseJsonBuffer(releaseSigResult.body, 'release.json.sig'),
    'release.json.sig',
  )
  if (releaseEnvelope.keyId !== entry.publisherKeyId) throw sourceError('发布描述签名密钥与目录不一致', 400, 'KEY_MISMATCH')
  verifySignature(keys, releaseEnvelope, releaseResult.body)
  const release = validateRelease(parseJsonBuffer(releaseResult.body, 'release.json'), {
    id: entry.id,
    publisherId: entry.publisherId,
    publisherKeyId: entry.publisherKeyId,
    version: entry.version,
    channel: entry.channel,
    type: entry.type,
  })
  const platform = ['any', process.arch === 'arm64' ? 'arm' : 'x86'].find(item => release.artifacts.some(artifact => artifact.platform === item))
  if (!platform) throw sourceError('发布中没有与当前平台兼容的声明包', 400, 'NO_COMPATIBLE_ARTIFACT')
  const artifact = release.artifacts.find(item => item.platform === platform)
  const releaseDir = entry.release.includes('/') ? entry.release.slice(0, entry.release.lastIndexOf('/')) : ''
  const artifactRelative = releaseDir ? `${releaseDir}/${artifact.path}` : artifact.path
  const artifactResult = await fetchRelativeWithMirrors(bases, artifactRelative, {
    fetchImpl,
    timeoutMs,
    maxBytes: MAX_ARTIFACT,
  })
  if (artifactResult.body.length !== artifact.size) throw sourceError('声明包大小与发布描述不一致', 400, 'ARTIFACT_SIZE_MISMATCH')
  if (sha256(artifactResult.body) !== artifact.sha256) throw sourceError('声明包摘要与发布描述不一致', 400, 'ARTIFACT_DIGEST_MISMATCH')
  const files = readZip(artifactResult.body, { maxCompressed: MAX_ARTIFACT })
  for (const name of files.keys()) {
    if (!ALLOWED_PACKAGE_FILES.includes(name)) throw sourceError(`声明包包含未允许文件：${name}`, 400, 'UNKNOWN_FILE')
  }
  for (const required of ['app.json', 'view.json', 'LICENSE']) {
    if (!files.has(required)) throw sourceError(`声明包缺少 ${required}`, 400, 'MISSING_FILE')
  }
  const manifestBytes = files.get('app.json')
  if (sha256(manifestBytes) !== release.manifestSha256) {
    throw sourceError('应用清单摘要与发布描述不一致', 400, 'MANIFEST_DIGEST_MISMATCH')
  }
  const manifest = validateAppManifest(parseJsonBuffer(manifestBytes, 'app.json'), {
    id: entry.id,
    publisherId: entry.publisherId,
    version: entry.version,
    type: 'declarative',
  })
  const view = validateView(parseJsonBuffer(files.get('view.json'), 'view.json'), manifest)
  if (manifest.menu.icon && !files.has('icon.png')) throw sourceError('清单声明了图标但包内缺少 icon.png', 400, 'MISSING_ICON')
  if (files.has('icon.png')) validatePng(files.get('icon.png'))
  const licenseText = files.get('LICENSE').toString('utf8')
  if (!licenseText.trim() || licenseText.length > 256 * 1024 || licenseText.includes('\0')) {
    throw sourceError('许可正文无效', 400, 'INVALID_LICENSE')
  }
  return {
    manifest,
    view,
    release,
    artifact,
    files,
    manifestSha256: release.manifestSha256,
    specVersion: source.descriptor?.schemaVersion ? APP_SPEC_VERSION : APP_SPEC_VERSION,
  }
}

export async function fetchExternalPackage(source, entry, options = {}) {
  const fetchImpl = options.fetchImpl
  const timeoutMs = options.timeoutMs || 8000
  const keys = source.descriptor?.signingKeys || source.signingKeys
  if (!Array.isArray(keys) || !keys.length) throw sourceError('应用源缺少受信公钥', 409, 'SOURCE_UNTRUSTED')
  if (!source.rawBase) throw sourceError('应用源缺少下载基点', 409, 'SOURCE_INVALID')
  if (entry?.type !== 'external') throw sourceError('应用源条目不是外部 FPK 应用', 400, 'NOT_EXTERNAL_APP')
  const bases = uniqueBases([source.rawBase, ...(Array.isArray(source.mirrorBases) ? source.mirrorBases : [])])
  const releaseResult = await fetchRelativeWithMirrors(bases, entry.release, {
    fetchImpl,
    timeoutMs,
    maxBytes: MAX_RELEASE_JSON,
  })
  if (sha256(releaseResult.body) !== entry.releaseSha256) {
    throw sourceError('发布描述摘要与目录不一致', 400, 'RELEASE_DIGEST_MISMATCH')
  }
  const releaseSigResult = await fetchRelativeWithMirrors(bases, `${entry.release}.sig`, {
    fetchImpl,
    timeoutMs,
    maxBytes: MAX_SIGNATURE_JSON,
  })
  const releaseEnvelope = validateSignatureEnvelope(
    parseJsonBuffer(releaseSigResult.body, 'release.json.sig'),
    'release.json.sig',
  )
  if (releaseEnvelope.keyId !== entry.publisherKeyId) throw sourceError('发布描述签名密钥与目录不一致', 400, 'KEY_MISMATCH')
  verifySignature(keys, releaseEnvelope, releaseResult.body)
  const release = validateExternalRelease(parseJsonBuffer(releaseResult.body, 'release.json'), {
    id: entry.id,
    publisherId: entry.publisherId,
    publisherKeyId: entry.publisherKeyId,
    version: entry.version,
    channel: entry.channel,
    type: 'external',
    appname: entry.appname,
    kind: entry.kind,
    privilege: entry.privilege,
  })
  const platform = options.platform || (process.arch === 'arm64' ? 'arm' : 'x86')
  const artifact = release.artifacts.find(item => item.platform === platform)
    || release.artifacts.find(item => item.platform === 'any')
  if (!artifact) throw sourceError('发布中没有与当前平台兼容的 FPK 安装包', 400, 'NO_COMPATIBLE_ARTIFACT')
  const releaseDir = entry.release.includes('/') ? entry.release.slice(0, entry.release.lastIndexOf('/')) : ''
  const artifactRelative = releaseDir ? `${releaseDir}/${artifact.path}` : artifact.path
  let artifactResult
  try {
    artifactResult = await fetchRelativeWithMirrors(bases, artifactRelative, {
      fetchImpl,
      timeoutMs,
      maxBytes: Math.min(artifact.size, EXTERNAL_FPK_MAX_BYTES),
    })
  } catch (error) {
    if (error?.code === 'RESPONSE_TOO_LARGE') {
      throw sourceError('FPK 安装包大小与发布描述不一致', 400, 'ARTIFACT_SIZE_MISMATCH')
    }
    throw error
  }
  if (artifactResult.body.length !== artifact.size) throw sourceError('FPK 安装包大小与发布描述不一致', 400, 'ARTIFACT_SIZE_MISMATCH')
  if (sha256(artifactResult.body) !== artifact.sha256) throw sourceError('FPK 安装包摘要与发布描述不一致', 400, 'ARTIFACT_DIGEST_MISMATCH')
  let packageInfo
  try {
    packageInfo = inspectExternalPackage(artifactResult.body, { platform, maxBytes: EXTERNAL_FPK_MAX_BYTES })
  } catch (error) {
    throw sourceError(error.message || 'FPK 安装包校验失败', error.status || 400, error.code || 'FPK_INVALID')
  }
  if (packageInfo.appname !== release.appname) throw sourceError('FPK 应用标识与发布描述不一致', 400, 'PACKAGE_APPNAME_MISMATCH')
  if (packageInfo.version !== release.version) throw sourceError('FPK 版本与发布描述不一致', 400, 'PACKAGE_VERSION_MISMATCH')
  if (packageInfo.platform !== platform) throw sourceError('FPK 架构与发布描述不一致', 400, 'PACKAGE_PLATFORM_MISMATCH')
  if (packageInfo.kind !== release.kind) throw sourceError('FPK 类型与发布描述不一致', 400, 'PACKAGE_KIND_MISMATCH')
  if (packageInfo.runAs !== release.privilege) throw sourceError('FPK 运行权限与发布描述不一致', 400, 'PACKAGE_PRIVILEGE_MISMATCH')
  return {
    release,
    artifact,
    packageInfo,
    buffer: artifactResult.body,
  }
}

export function releasePathFor(appId, version) {
  const idPath = safeRelativePath(appId.replace(/\./g, '/'))
  if (!idPath) throw sourceError('应用 ID 无法生成发布路径', 400, 'INVALID_APP_ID')
  return `releases/${idPath}/${version}/release.json`
}

export function compareAppVersions(installedVersion, latestVersion) {
  if (!latestVersion) return false
  if (!installedVersion) return true
  return compareSemver(latestVersion, installedVersion) > 0
}

export function zipEntryPath(...parts) {
  return path.posix.join(...parts)
}
