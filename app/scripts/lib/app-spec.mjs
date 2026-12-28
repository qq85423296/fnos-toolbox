import { createPublicKey } from 'node:crypto'
import { compareSemver, isPrerelease, isValidSemver, satisfiesRange } from './semver.mjs'

export const APP_SPEC_VERSION = '1.0.0'
export const APP_API_VERSION = 1
export const APP_SCHEMA_VERSION = 1

export const APP_TYPES = Object.freeze(['bundled', 'declarative', 'external'])
export const DECLARATIVE_CAPABILITIES = Object.freeze({
  'metrics.memory.read': Object.freeze(['usedPercent', 'totalBytes', 'usedBytes', 'freeBytes', 'sampledAt']),
  'metrics.cpu.read': Object.freeze(['usagePercent', 'load1', 'load5', 'sampledAt']),
  'metrics.storage.read': Object.freeze(['mountCount', 'usedPercent', 'totalBytes', 'usedBytes', 'freeBytes', 'mounts', 'sampledAt']),
  'metrics.network.read': Object.freeze(['interfaceCount', 'rxBytes', 'txBytes', 'rxBytesPerSec', 'txBytesPerSec', 'sampledAt']),
})
export const CATEGORIES = Object.freeze(['system', 'network', 'storage', 'utilities', 'other'])
export const APP_CATEGORIES = Object.freeze(['ai', 'tools', 'media', 'music', 'system', 'download', 'life', 'games', 'other'])
export const RELEASE_CHANNELS = Object.freeze(['stable', 'beta'])
export const PLATFORMS = Object.freeze(['any', 'x86', 'arm'])

const ID_PATTERN = /^[a-z][a-z0-9-]*(?:\.[a-z][a-z0-9-]*)+$/
const KEY_ID_PATTERN = /^[A-Za-z0-9._-]{1,64}$/
const SHA256_PATTERN = /^[0-9a-f]{64}$/
const SAFE_PATH_PATTERN = /^[A-Za-z0-9._/-]+$/
const FORBIDDEN_TEXT_PATTERN = /[<>]|\u0000|[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/

function specError(message, code = 'INVALID_SPEC') {
  const error = new Error(message)
  error.status = 400
  error.code = code
  return error
}

export function isSafeId(value) {
  return typeof value === 'string' && value.length >= 3 && value.length <= 96 && ID_PATTERN.test(value)
}

export function isSha256(value) {
  return typeof value === 'string' && SHA256_PATTERN.test(value)
}

export function safeRelativePath(value, { allowEmpty = false } = {}) {
  if (value === '' && allowEmpty) return ''
  if (typeof value !== 'string' || value.length > 240) return null
  if (!SAFE_PATH_PATTERN.test(value)) return null
  if (value.startsWith('/') || value.includes('\\') || value.includes('\0')) return null
  const segments = value.split('/')
  if (segments.some(segment => segment === '' || segment === '.' || segment === '..')) return null
  return segments.join('/')
}

export function assertPlainObject(value, label) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw specError(`${label} 必须是 JSON 对象`)
  }
  return value
}

export function assertOnlyKeys(value, allowed, label) {
  for (const key of Object.keys(value)) {
    if (!allowed.includes(key)) throw specError(`${label} 包含未知字段 ${key}`)
  }
}

export function validateText(value, label, { min = 1, max = 200 } = {}) {
  if (typeof value !== 'string') throw specError(`${label} 必须是文本`)
  const text = value.trim()
  if (text.length < min || text.length > max) throw specError(`${label} 长度需为 ${min}-${max}`)
  if (FORBIDDEN_TEXT_PATTERN.test(text)) throw specError(`${label} 不得包含 HTML 或控制字符`)
  return text
}

export function validateSemverField(value, label) {
  if (!isValidSemver(value)) throw specError(`${label} 不是有效的语义化版本`)
  return value
}

export function validateIsoTime(value, label) {
  if (typeof value !== 'string' || Number.isNaN(Date.parse(value))) throw specError(`${label} 不是有效的 ISO 时间`)
  return value
}

export function validateSourceDescriptor(value) {
  assertPlainObject(value, 'source.json')
  assertOnlyKeys(value, ['schemaVersion', 'sourceId', 'name', 'signingKeys', 'mirrors'], 'source.json')
  if (value.schemaVersion !== APP_SCHEMA_VERSION) throw specError('source.json 的 schemaVersion 必须为 1')
  if (!isSafeId(value.sourceId)) throw specError('source.json 的 sourceId 无效')
  const name = validateText(value.name, 'source.json name', { max: 80 })
  if (!Array.isArray(value.signingKeys) || !value.signingKeys.length || value.signingKeys.length > 8) {
    throw specError('source.json signingKeys 数量需为 1-8')
  }
  const seenKeys = new Set()
  const signingKeys = value.signingKeys.map((item, index) => {
    assertPlainObject(item, `signingKeys[${index}]`)
    assertOnlyKeys(item, ['keyId', 'algorithm', 'publicKey'], `signingKeys[${index}]`)
    if (typeof item.keyId !== 'string' || !KEY_ID_PATTERN.test(item.keyId)) throw specError('签名密钥 keyId 无效')
    if (seenKeys.has(item.keyId)) throw specError('签名密钥 keyId 重复')
    seenKeys.add(item.keyId)
    if (item.algorithm !== 'ed25519') throw specError('签名算法仅支持 ed25519')
    if (typeof item.publicKey !== 'string' || item.publicKey.length > 4096) throw specError('签名公钥格式无效')
    let key
    try {
      key = createPublicKey(item.publicKey)
    } catch {
      throw specError('签名公钥无法解析')
    }
    if (key.asymmetricKeyType !== 'ed25519') throw specError('签名公钥必须是 Ed25519')
    return { keyId: item.keyId, algorithm: 'ed25519', publicKey: item.publicKey.trim() }
  })
  const mirrors = Array.isArray(value.mirrors) ? value.mirrors : []
  if (mirrors.length > 8) throw specError('镜像数量过多')
  for (const mirror of mirrors) {
    if (typeof mirror !== 'string' || !/^https:\/\//.test(mirror)) throw specError('镜像地址必须使用 HTTPS')
  }
  return { schemaVersion: 1, sourceId: value.sourceId, name, signingKeys, mirrors: [...mirrors] }
}

export function validateSignatureEnvelope(value, label = '签名文件') {
  assertPlainObject(value, label)
  assertOnlyKeys(value, ['algorithm', 'keyId', 'signature'], label)
  if (value.algorithm !== 'ed25519') throw specError(`${label} 算法必须为 ed25519`)
  if (typeof value.keyId !== 'string' || !KEY_ID_PATTERN.test(value.keyId)) throw specError(`${label} keyId 无效`)
  if (typeof value.signature !== 'string' || value.signature.length > 1024) throw specError(`${label} 签名格式无效`)
  let bytes
  try {
    bytes = Buffer.from(value.signature, 'base64')
  } catch {
    throw specError(`${label} 签名不是有效 Base64`)
  }
  if (bytes.length !== 64) throw specError(`${label} Ed25519 签名长度无效`)
  return { algorithm: 'ed25519', keyId: value.keyId, signature: bytes }
}

export function validateRevocation(value, index) {
  if (typeof value === 'string') {
    if (!isSafeId(value)) throw specError(`revocations[${index}] 应用 ID 无效`)
    return { id: value }
  }
  assertPlainObject(value, `revocations[${index}]`)
  assertOnlyKeys(value, ['id', 'version', 'publisherId', 'keyId', 'reason'], `revocations[${index}]`)
  if (!isSafeId(value.id)) throw specError(`revocations[${index}] 应用 ID 无效`)
  const item = { id: value.id }
  if (value.version !== undefined) item.version = validateSemverField(value.version, '撤销版本')
  if (value.publisherId !== undefined) {
    if (!isSafeId(value.publisherId)) throw specError('撤销发布者 ID 无效')
    item.publisherId = value.publisherId
  }
  if (value.keyId !== undefined) {
    if (typeof value.keyId !== 'string' || !KEY_ID_PATTERN.test(value.keyId)) throw specError('撤销密钥 ID 无效')
    item.keyId = value.keyId
  }
  if (value.reason !== undefined) item.reason = validateText(value.reason, '撤销原因', { max: 120 })
  return item
}

export function validateIndex(value, { keys = null, sourceId = null } = {}) {
  assertPlainObject(value, 'index.json')
  assertOnlyKeys(value, ['schemaVersion', 'sourceId', 'sequence', 'issuedAt', 'expiresAt', 'entries', 'revocations'], 'index.json')
  if (value.schemaVersion !== APP_SCHEMA_VERSION) throw specError('index.json 的 schemaVersion 必须为 1')
  if (!isSafeId(value.sourceId)) throw specError('index.json 的 sourceId 无效')
  if (sourceId && value.sourceId !== sourceId) throw specError('index.json 的 sourceId 与 source.json 不一致')
  if (!Number.isSafeInteger(value.sequence) || value.sequence < 0) throw specError('index.json sequence 无效')
  const issuedAt = validateIsoTime(value.issuedAt, 'issuedAt')
  const expiresAt = validateIsoTime(value.expiresAt, 'expiresAt')
  if (Date.parse(expiresAt) <= Date.parse(issuedAt)) throw specError('index.json expiresAt 必须晚于 issuedAt')
  if (!Array.isArray(value.entries) || value.entries.length > 500) throw specError('index.json entries 数量无效')
  const keyMap = keys ? new Map(keys.map(key => [key.keyId, key])) : null
  const seen = new Set()
  const baseEntryKeys = ['id', 'publisherId', 'publisherKeyId', 'name', 'summary', 'category', 'type', 'version', 'channel', 'release', 'releaseSha256']
  const entries = value.entries.map((entry, index) => {
    assertPlainObject(entry, `entries[${index}]`)
    if (!['declarative', 'external'].includes(entry.type)) throw specError('远程目录仅允许 declarative 或 external 应用')
    const allowed = entry.type === 'external' ? [...baseEntryKeys, 'appname', 'kind', 'privilege'] : baseEntryKeys
    assertOnlyKeys(entry, allowed, `entries[${index}]`)
    if (!isSafeId(entry.id)) throw specError(`entries[${index}] 应用 ID 无效`)
    if (!isSafeId(entry.publisherId)) throw specError(`entries[${index}] 发布者 ID 无效`)
    if (typeof entry.category !== 'string' || !APP_CATEGORIES.includes(entry.category)) {
      throw specError(`entries[${index}] 必须提供有效的二级分类 category（${APP_CATEGORIES.join('/')}）`)
    }
    if (!entry.id.startsWith(`${entry.publisherId}.`)) throw specError('应用 ID 必须位于发布者命名空间下')
    if (typeof entry.publisherKeyId !== 'string' || !KEY_ID_PATTERN.test(entry.publisherKeyId)) throw specError('发布者密钥 ID 无效')
    if (keyMap && !keyMap.has(entry.publisherKeyId)) throw specError('目录引用了来源中不存在的发布者密钥')
    const key = `${entry.publisherId}:${entry.id}:${entry.version}:${entry.channel}`
    if (seen.has(key)) throw specError('index.json 包含重复应用版本')
    seen.add(key)
    if (!RELEASE_CHANNELS.includes(entry.channel)) throw specError('发布渠道无效')
    const release = safeRelativePath(entry.release)
    if (!release) throw specError('release 路径必须为安全的相对路径')
    if (!isSha256(entry.releaseSha256)) throw specError('releaseSha256 无效')
    if (entry.type === 'external') {
      if (typeof entry.appname !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(entry.appname) || entry.appname === 'fn-port-relay') {
        throw specError('外部应用 appname 无效')
      }
      if (!['native', 'docker'].includes(entry.kind)) throw specError('外部应用 kind 必须为 native 或 docker')
      if (!['root', 'package'].includes(entry.privilege)) throw specError('外部应用 privilege 必须为 root 或 package')
      return {
        id: entry.id,
        publisherId: entry.publisherId,
        publisherKeyId: entry.publisherKeyId,
        name: validateText(entry.name, '应用名称', { max: 64 }),
        summary: validateText(entry.summary, '应用简介', { max: 200 }),
        category: entry.category,
        type: 'external',
        appname: entry.appname,
        kind: entry.kind,
        privilege: entry.privilege,
        version: validateSemverField(entry.version, '应用版本'),
        channel: entry.channel,
        release,
        releaseSha256: entry.releaseSha256,
      }
    }
    return {
      id: entry.id,
      publisherId: entry.publisherId,
      publisherKeyId: entry.publisherKeyId,
      name: validateText(entry.name, '应用名称', { max: 64 }),
      summary: validateText(entry.summary, '应用简介', { max: 200 }),
      category: entry.category,
      type: 'declarative',
      version: validateSemverField(entry.version, '应用版本'),
      channel: entry.channel,
      release,
      releaseSha256: entry.releaseSha256,
    }
  })
  const revocations = Array.isArray(value.revocations)
    ? value.revocations.slice(0, 200).map(validateRevocation)
    : []
  return { schemaVersion: 1, sourceId: value.sourceId, sequence: value.sequence, issuedAt, expiresAt, entries, revocations }
}

export function validateRelease(value, expected = {}) {
  assertPlainObject(value, 'release.json')
  assertOnlyKeys(value, ['id', 'publisherId', 'publisherKeyId', 'type', 'channel', 'version', 'releasedAt', 'notes', 'manifestSha256', 'artifacts'], 'release.json')
  if (!isSafeId(value.id)) throw specError('release.json id 无效')
  if (!isSafeId(value.publisherId)) throw specError('release.json publisherId 无效')
  if (!value.id.startsWith(`${value.publisherId}.`)) throw specError('release.json 应用 ID 不属于发布者')
  if (typeof value.publisherKeyId !== 'string' || !KEY_ID_PATTERN.test(value.publisherKeyId)) throw specError('release.json publisherKeyId 无效')
  if (value.type !== 'declarative') throw specError('release.json type 必须为 declarative')
  if (!RELEASE_CHANNELS.includes(value.channel)) throw specError('release.json channel 无效')
  validateSemverField(value.version, 'release.json version')
  validateIsoTime(value.releasedAt, 'release.json releasedAt')
  if (!Array.isArray(value.notes) || value.notes.length > 20) throw specError('release.json notes 无效')
  const notes = value.notes.map((note, index) => validateText(note, `更新说明 ${index + 1}`, { max: 300 }))
  if (!isSha256(value.manifestSha256)) throw specError('release.json manifestSha256 无效')
  if (!Array.isArray(value.artifacts) || value.artifacts.length < 1 || value.artifacts.length > 8) throw specError('release.json artifacts 无效')
  const artifacts = value.artifacts.map((artifact, index) => {
    assertPlainObject(artifact, `artifacts[${index}]`)
    assertOnlyKeys(artifact, ['platform', 'path', 'size', 'sha256'], `artifacts[${index}]`)
    if (!PLATFORMS.includes(artifact.platform)) throw specError('制品平台无效')
    const artifactPath = safeRelativePath(artifact.path)
    if (!artifactPath) throw specError('制品路径无效')
    if (!Number.isSafeInteger(artifact.size) || artifact.size <= 0 || artifact.size > 5 * 1024 * 1024) {
      throw specError('制品大小超出限制')
    }
    if (!isSha256(artifact.sha256)) throw specError('制品摘要无效')
    return { platform: artifact.platform, path: artifactPath, size: artifact.size, sha256: artifact.sha256 }
  })
  for (const [key, expectedValue] of Object.entries(expected)) {
    if (expectedValue !== undefined && value[key] !== expectedValue) {
      throw specError(`release.json 的 ${key} 与目录条目不一致`)
    }
  }
  return {
    id: value.id,
    publisherId: value.publisherId,
    publisherKeyId: value.publisherKeyId,
    type: 'declarative',
    channel: value.channel,
    version: value.version,
    releasedAt: value.releasedAt,
    notes,
    manifestSha256: value.manifestSha256,
    artifacts,
  }
}

export function validateExternalRelease(value, expected = {}) {
  assertPlainObject(value, 'release.json')
  assertOnlyKeys(value, [
    'id', 'publisherId', 'publisherKeyId', 'type', 'channel', 'version', 'releasedAt', 'notes',
    'category', 'appname', 'displayName', 'kind', 'privilege', 'artifacts',
  ], 'release.json')
  if (!isSafeId(value.id)) throw specError('release.json id 无效')
  if (!isSafeId(value.publisherId)) throw specError('release.json publisherId 无效')
  if (!value.id.startsWith(`${value.publisherId}.`)) throw specError('release.json 应用 ID 不属于发布者')
  if (typeof value.publisherKeyId !== 'string' || !KEY_ID_PATTERN.test(value.publisherKeyId)) throw specError('release.json publisherKeyId 无效')
  if (value.type !== 'external') throw specError('release.json type 必须为 external')
  if (typeof value.category !== 'string' || !APP_CATEGORIES.includes(value.category)) {
    throw specError(`release.json 必须提供有效的二级分类 category（${APP_CATEGORIES.join('/')}）`)
  }
  if (!RELEASE_CHANNELS.includes(value.channel)) throw specError('release.json channel 无效')
  validateSemverField(value.version, 'release.json version')
  validateIsoTime(value.releasedAt, 'release.json releasedAt')
  if (!Array.isArray(value.notes) || value.notes.length > 20) throw specError('release.json notes 无效')
  const notes = value.notes.map((note, index) => validateText(note, `更新说明 ${index + 1}`, { max: 300 }))
  if (typeof value.appname !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(value.appname) || value.appname === 'fn-port-relay') {
    throw specError('release.json appname 无效')
  }
  const displayName = validateText(value.displayName, 'release.json displayName', { max: 64 })
  if (!['native', 'docker'].includes(value.kind)) throw specError('release.json kind 必须为 native 或 docker')
  if (!['root', 'package'].includes(value.privilege)) throw specError('release.json privilege 必须为 root 或 package')
  if (!Array.isArray(value.artifacts) || value.artifacts.length < 1 || value.artifacts.length > 8) throw specError('release.json artifacts 无效')
  const artifacts = value.artifacts.map((artifact, index) => {
    assertPlainObject(artifact, `artifacts[${index}]`)
    assertOnlyKeys(artifact, ['platform', 'path', 'size', 'sha256'], `artifacts[${index}]`)
    if (!PLATFORMS.includes(artifact.platform)) throw specError('制品平台无效')
    const artifactPath = safeRelativePath(artifact.path)
    if (!artifactPath) throw specError('制品路径无效')
    if (!Number.isSafeInteger(artifact.size) || artifact.size <= 0 || artifact.size > 128 * 1024 * 1024) {
      throw specError('外部 FPK 制品大小超出限制')
    }
    if (!isSha256(artifact.sha256)) throw specError('制品摘要无效')
    return { platform: artifact.platform, path: artifactPath, size: artifact.size, sha256: artifact.sha256 }
  })
  const normalized = {
    id: value.id,
    publisherId: value.publisherId,
    publisherKeyId: value.publisherKeyId,
    type: 'external',
    channel: value.channel,
    version: value.version,
    releasedAt: value.releasedAt,
    notes,
    category: value.category,
    appname: value.appname,
    displayName,
    kind: value.kind,
    privilege: value.privilege,
    artifacts,
  }
  for (const [key, expectedValue] of Object.entries(expected)) {
    if (expectedValue !== undefined && normalized[key] !== expectedValue) {
      throw specError(`release.json 的 ${key} 与目录条目不一致`)
    }
  }
  return normalized
}

export function validateAppManifest(value, expected = {}) {
  assertPlainObject(value, 'app.json')
  assertOnlyKeys(value, [
    'schemaVersion', 'id', 'publisherId', 'name', 'summary', 'category', 'version', 'type',
    'license', 'compatibility', 'menu', 'entry', 'permissions', 'runtime',
    'data', 'requires', 'optional',
  ], 'app.json')
  if (value.schemaVersion !== APP_SCHEMA_VERSION) throw specError('app.json schemaVersion 必须为 1')
  if (!isSafeId(value.id)) throw specError('app.json id 无效')
  if (!isSafeId(value.publisherId)) throw specError('app.json publisherId 无效')
  if (!value.id.startsWith(`${value.publisherId}.`)) throw specError('app.json 应用 ID 不属于发布者')
  if (value.type !== 'declarative') throw specError('声明式应用类型必须为 declarative')
  if (typeof value.category !== 'string' || !APP_CATEGORIES.includes(value.category)) {
    throw specError(`app.json 必须提供有效的二级分类 category（${APP_CATEGORIES.join('/')}）`)
  }
  const version = validateSemverField(value.version, 'app.json version')
  assertPlainObject(value.compatibility, 'app.json compatibility')
  assertOnlyKeys(value.compatibility, ['shell', 'api', 'platforms'], 'app.json compatibility')
  if (typeof value.compatibility.shell !== 'string' || !satisfiesRange(APP_SPEC_VERSION, value.compatibility.shell)) {
    throw specError(`应用不兼容当前壳版本 ${APP_SPEC_VERSION}`)
  }
  if (value.compatibility.api !== APP_API_VERSION) throw specError(`应用需要不支持的 API 版本`)
  if (!Array.isArray(value.compatibility.platforms) || !value.compatibility.platforms.length) throw specError('兼容平台不能为空')
  if (!value.compatibility.platforms.every(item => PLATFORMS.includes(item))) throw specError('兼容平台包含未知值')
  if (!value.compatibility.platforms.includes('any') && !value.compatibility.platforms.includes('x86')) {
    throw specError('应用不兼容当前设备架构')
  }
  if (value.entry !== 'view.json') throw specError('app.json entry 必须为 view.json')
  if (typeof value.license !== 'string' || !/^[A-Za-z0-9.+-]{2,64}$/.test(value.license)) throw specError('license 需为 SPDX 标识')
  assertPlainObject(value.menu, 'app.json menu')
  assertOnlyKeys(value.menu, ['title', 'category', 'icon'], 'app.json menu')
  if (!CATEGORIES.includes(value.menu.category)) throw specError('菜单分类无效')
  if (value.menu.icon !== undefined) {
    if (value.menu.icon !== 'icon.png') throw specError('菜单图标只能引用包内 icon.png')
  }
  assertPlainObject(value.runtime, 'app.json runtime')
  assertOnlyKeys(value.runtime, ['mode', 'background'], 'app.json runtime')
  if (!['onOpen', 'manual'].includes(value.runtime.mode)) throw specError('runtime.mode 仅支持 onOpen 或 manual')
  if (value.runtime.background !== false) throw specError('声明式应用 v1 禁止后台运行')
  assertPlainObject(value.data, 'app.json data')
  assertOnlyKeys(value.data, ['schemaVersion', 'retention'], 'app.json data')
  if (!Number.isSafeInteger(value.data.schemaVersion) || value.data.schemaVersion < 1) throw specError('data.schemaVersion 无效')
  if (!['ask', 'keep', 'clear'].includes(value.data.retention)) throw specError('data.retention 无效')
  if (!Array.isArray(value.requires) || !Array.isArray(value.optional)) throw specError('requires/optional 必须是数组')
  if (value.requires.length || value.optional.length) throw specError('v1 声明式应用不支持壳能力依赖')
  if (!Array.isArray(value.permissions) || value.permissions.length > 16) throw specError('permissions 数量无效')
  const permissionNames = new Set()
  const permissions = value.permissions.map((item, index) => {
    assertPlainObject(item, `permissions[${index}]`)
    assertOnlyKeys(item, ['capability', 'reason'], `permissions[${index}]`)
    if (!Object.hasOwn(DECLARATIVE_CAPABILITIES, item.capability)) throw specError(`未知或未开放的权限能力：${item.capability}`)
    if (permissionNames.has(item.capability)) throw specError('permissions 包含重复能力')
    permissionNames.add(item.capability)
    return {
      capability: item.capability,
      reason: validateText(item.reason, '权限用途', { max: 160 }),
    }
  })
  const manifest = {
    schemaVersion: 1,
    id: value.id,
    publisherId: value.publisherId,
    name: validateText(value.name, '应用名称', { max: 64 }),
    summary: validateText(value.summary, '应用简介', { max: 200 }),
    category: value.category,
    version,
    type: 'declarative',
    license: value.license,
    compatibility: {
      shell: value.compatibility.shell,
      api: APP_API_VERSION,
      platforms: [...value.compatibility.platforms],
    },
    menu: {
      title: validateText(value.menu.title, '菜单标题', { max: 32 }),
      category: value.menu.category,
      ...(value.menu.icon ? { icon: 'icon.png' } : {}),
    },
    entry: 'view.json',
    permissions,
    runtime: { mode: value.runtime.mode, background: false },
    data: { schemaVersion: value.data.schemaVersion, retention: value.data.retention },
    requires: [],
    optional: [],
  }
  for (const [key, expectedValue] of Object.entries(expected)) {
    if (expectedValue !== undefined && manifest[key] !== expectedValue) {
      throw specError(`app.json 的 ${key} 与发布信息不一致`)
    }
  }
  return manifest
}

export function validateView(value, manifest) {
  assertPlainObject(value, 'view.json')
  assertOnlyKeys(value, ['schemaVersion', 'title', 'actions', 'blocks'], 'view.json')
  if (value.schemaVersion !== 1) throw specError('view.json schemaVersion 必须为 1')
  const title = validateText(value.title, 'view.json title', { max: 64 })
  if (!Array.isArray(value.actions) || value.actions.length > 8) throw specError('view.json actions 数量无效')
  const allowedPermissions = new Set((manifest?.permissions || []).map(item => item.capability))
  const actions = value.actions.map((action, index) => {
    assertPlainObject(action, `actions[${index}]`)
    assertOnlyKeys(action, ['id', 'trigger', 'capability'], `actions[${index}]`)
    if (typeof action.id !== 'string' || !/^[A-Za-z][A-Za-z0-9_-]{0,31}$/.test(action.id)) throw specError('动作 ID 无效')
    if (!['open', 'button'].includes(action.trigger)) throw specError('动作触发方式无效')
    if (!Object.hasOwn(DECLARATIVE_CAPABILITIES, action.capability)) throw specError('动作请求了未开放能力')
    if (!allowedPermissions.has(action.capability)) throw specError('动作请求了清单未声明的权限')
    return { id: action.id, trigger: action.trigger, capability: action.capability }
  })
  const actionMap = new Map()
  for (const action of actions) {
    if (actionMap.has(action.id)) throw specError('view.json 动作 ID 重复')
    actionMap.set(action.id, action)
  }
  function validateBinding(binding, label) {
    if (typeof binding !== 'string' || binding.length > 80) throw specError(`${label} 绑定表达式无效`)
    const match = binding.match(/^([A-Za-z][A-Za-z0-9_-]*)\.([A-Za-z][A-Za-z0-9_]*)$/)
    if (!match) throw specError(`${label} 只允许 action.field 形式绑定`)
    const action = actionMap.get(match[1])
    if (!action) throw specError(`${label} 引用了不存在的动作`)
    const allowedFields = DECLARATIVE_CAPABILITIES[action.capability] || []
    if (!allowedFields.includes(match[2])) throw specError(`${label} 引用了未授权字段`)
    return binding
  }
  if (!Array.isArray(value.blocks) || value.blocks.length > 24) throw specError('view.json blocks 数量无效')
  const blocks = value.blocks.map((block, index) => {
    assertPlainObject(block, `blocks[${index}]`)
    if (typeof block.type !== 'string') throw specError('blocks type 无效')
    if (block.type === 'gauge') {
      assertOnlyKeys(block, ['type', 'label', 'value', 'unit', 'min', 'max'], `blocks[${index}]`)
      const min = block.min === undefined ? 0 : Number(block.min)
      const max = block.max === undefined ? 100 : Number(block.max)
      if (!Number.isFinite(min) || !Number.isFinite(max) || max <= min) throw specError('gauge 范围无效')
      return {
        type: 'gauge',
        label: validateText(block.label, 'gauge label', { max: 60 }),
        value: validateBinding(block.value, 'gauge value'),
        unit: validateText(block.unit || '', 'gauge unit', { min: 0, max: 12 }),
        min,
        max,
      }
    }
    if (block.type === 'stat') {
      assertOnlyKeys(block, ['type', 'label', 'value', 'unit'], `blocks[${index}]`)
      return {
        type: 'stat',
        label: validateText(block.label, 'stat label', { max: 60 }),
        value: validateBinding(block.value, 'stat value'),
        unit: validateText(block.unit || '', 'stat unit', { min: 0, max: 12 }),
      }
    }
    if (block.type === 'text' || block.type === 'notice') {
      assertOnlyKeys(block, ['type', 'text'], `blocks[${index}]`)
      return { type: block.type, text: validateText(block.text, `${block.type} text`, { max: 300 }) }
    }
    if (block.type === 'button') {
      assertOnlyKeys(block, ['type', 'label', 'action'], `blocks[${index}]`)
      if (typeof block.action !== 'string' || !actionMap.has(block.action)) throw specError('button 引用了不存在的动作')
      return {
        type: 'button',
        label: validateText(block.label, 'button label', { max: 32 }),
        action: block.action,
      }
    }
    throw specError(`view.json 不支持组件类型 ${block.type}`)
  })
  return { schemaVersion: 1, title, actions, blocks }
}

export function compareReleaseEntries(left, right) {
  const order = compareSemver(left.version, right.version)
  if (order !== 0) return order
  if (left.channel === right.channel) return 0
  return left.channel === 'stable' ? 1 : -1
}

export function isRevoked(entry, revocations = []) {
  return revocations.some(item => {
    if (item.id !== entry.id) return false
    if (item.version && item.version !== entry.version) return false
    if (item.publisherId && item.publisherId !== entry.publisherId) return false
    if (item.keyId && item.keyId !== entry.publisherKeyId) return false
    return true
  })
}

export function selectBestEntry(entries, { includePrerelease = false } = {}) {
  let best = null
  for (const entry of entries) {
    if (entry.channel !== 'stable' && !includePrerelease) continue
    if (!best || compareReleaseEntries(entry, best) > 0) best = entry
  }
  return best
}

export function isPrereleaseVersion(version) {
  return isPrerelease(version)
}
