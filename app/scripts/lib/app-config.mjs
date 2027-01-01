// Signed static configuration for the app island shell. It controls only two
// UI gates: the "应用列表" menu entry and the update-check/update controls.
// Missing, invalid or expired configuration falls back to defaults (all open).
import { createHash, createPublicKey, verify as verifyEd25519 } from 'node:crypto'
import { chmod, mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { ALLOWED_REMOTE_HOSTS, fetchBuffer, validateRemoteUrl } from './http-fetch.mjs'
import { compareSemver, isValidSemver } from './semver.mjs'

export const APP_CONFIG_URLS = Object.freeze([
  'https://gitee.com/zhpjuyun/fnos-toolbox/raw/main/config/app-island.json',
  'https://raw.githubusercontent.com/qq85423296/fnos-toolbox/main/config/app-island.json',
])
export const APP_CONFIG_SCHEMA_VERSION = 1
export const APP_CONFIG_REFRESH_MS = 30000
export const APP_CONFIG_DEFAULT = Object.freeze({
  menu: Object.freeze({ apps: true }),
  update: Object.freeze({ enabled: true }),
})
const MAX_CONFIG_BYTES = 8192
const MAX_SIGNATURE_BYTES = 4096
const MAX_TTL_MS = 366 * 24 * 60 * 60 * 1000
const KEY_ID_PATTERN = /^[A-Za-z0-9._-]{1,64}$/
const SHA256_PATTERN = /^[a-f0-9]{64}$/
const CONFIG_KEYS = Object.freeze(['schemaVersion', 'app', 'channel', 'minAppVersion', 'sequence', 'issuedAt', 'expiresAt', 'menu', 'update'])
const CACHE_KEYS = Object.freeze(['schemaVersion', 'revision', 'version', 'sequence', 'sha256', 'issuedAt', 'expiresAt', 'minAppVersion', 'menu', 'update'])

function configError(message, code = 'APP_CONFIG_INVALID') {
  return Object.assign(new Error(message), { status: 502, code })
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function sameKeys(value, expected) {
  const keys = Object.keys(value)
  return keys.length === expected.length && expected.every(key => Object.hasOwn(value, key))
}

function sha256(buffer) {
  return createHash('sha256').update(buffer).digest('hex')
}

function defaults() {
  return {
    menu: { apps: true },
    update: { enabled: true },
    source: 'default',
    sequence: 0,
    sha256: null,
    issuedAt: null,
    expiresAt: null,
    minAppVersion: null,
  }
}

function validateKeys(keys) {
  if (!Array.isArray(keys) || !keys.length || keys.length > 8) throw configError('配置公钥无效', 'APP_CONFIG_KEYS_INVALID')
  const seen = new Set()
  return keys.map(item => {
    if (!isPlainObject(item) || typeof item.keyId !== 'string' || !KEY_ID_PATTERN.test(item.keyId) ||
        item.algorithm !== 'ed25519' || typeof item.publicKey !== 'string') {
      throw configError('配置公钥无效', 'APP_CONFIG_KEYS_INVALID')
    }
    if (seen.has(item.keyId)) throw configError('配置公钥无效', 'APP_CONFIG_KEYS_INVALID')
    seen.add(item.keyId)
    let parsed
    try { parsed = createPublicKey(item.publicKey) } catch { throw configError('配置公钥无效', 'APP_CONFIG_KEYS_INVALID') }
    if (parsed.asymmetricKeyType !== 'ed25519') throw configError('配置公钥无效', 'APP_CONFIG_KEYS_INVALID')
    return { keyId: item.keyId, algorithm: 'ed25519', publicKey: item.publicKey }
  })
}

function validateEnvelope(value, keys) {
  if (!isPlainObject(value) || !sameKeys(value, ['algorithm', 'keyId', 'signature'])) {
    throw configError('配置签名格式无效', 'APP_CONFIG_SIGNATURE_INVALID')
  }
  if (value.algorithm !== 'ed25519' || typeof value.keyId !== 'string' || !KEY_ID_PATTERN.test(value.keyId) ||
      typeof value.signature !== 'string' || value.signature.length > 1024) {
    throw configError('配置签名格式无效', 'APP_CONFIG_SIGNATURE_INVALID')
  }
  let signature
  try { signature = Buffer.from(value.signature, 'base64') } catch { throw configError('配置签名格式无效', 'APP_CONFIG_SIGNATURE_INVALID') }
  if (signature.length !== 64) throw configError('配置签名格式无效', 'APP_CONFIG_SIGNATURE_INVALID')
  const key = keys.find(item => item.keyId === value.keyId)
  if (!key) throw configError('配置签名密钥未知', 'APP_CONFIG_SIGNATURE_INVALID')
  return { key, algorithm: 'ed25519', keyId: value.keyId, signature }
}

export function parseAppConfig(raw, expectedVersion = null, now = Date.now()) {
  let parsed
  try { parsed = JSON.parse(Buffer.isBuffer(raw) ? raw.toString('utf8') : String(raw)) } catch { throw configError('配置不是有效 JSON') }
  if (!isPlainObject(parsed) || !sameKeys(parsed, CONFIG_KEYS)) throw configError('配置字段不完整或包含额外字段')
  if (parsed.schemaVersion !== APP_CONFIG_SCHEMA_VERSION || parsed.app !== 'fn-port-relay' || typeof parsed.channel !== 'string' || !parsed.channel) {
    throw configError('配置版本或应用标识无效')
  }
  if (!Number.isSafeInteger(parsed.sequence) || parsed.sequence < 1) throw configError('配置序号无效')
  const issued = Date.parse(parsed.issuedAt)
  const expires = Date.parse(parsed.expiresAt)
  if (!Number.isFinite(issued) || !Number.isFinite(expires) || expires <= issued || expires - issued > MAX_TTL_MS) {
    throw configError('配置有效期无效')
  }
  if (parsed.minAppVersion !== null && parsed.minAppVersion !== undefined && !isValidSemver(parsed.minAppVersion)) {
    throw configError('配置最低版本无效')
  }
  if (!isPlainObject(parsed.menu) || !sameKeys(parsed.menu, ['apps']) || typeof parsed.menu.apps !== 'boolean') {
    throw configError('配置菜单字段无效')
  }
  if (!isPlainObject(parsed.update) || !sameKeys(parsed.update, ['enabled']) || typeof parsed.update.enabled !== 'boolean') {
    throw configError('配置更新字段无效')
  }
  return {
    sequence: parsed.sequence,
    issuedAt: parsed.issuedAt,
    expiresAt: parsed.expiresAt,
    minAppVersion: parsed.minAppVersion || null,
    menu: { apps: parsed.menu.apps },
    update: { enabled: parsed.update.enabled },
    expired: now >= expires,
    notYetApplicable: parsed.minAppVersion && expectedVersion && compareSemver(expectedVersion, parsed.minAppVersion) < 0,
  }
}

export function createAppConfigGate({
  cacheFile = null,
  keys = [],
  version = null,
  urls = APP_CONFIG_URLS,
  fetchImpl = globalThis.fetch,
  ttlMs = APP_CONFIG_REFRESH_MS,
  timeoutMs = 8000,
  now = () => Date.now(),
} = {}) {
  const normalizedKeys = validateKeys(keys)
  if (!Array.isArray(urls) || !urls.length) throw configError('配置地址无效')
  for (const url of urls) validateRemoteUrl(url, { allowedHosts: ALLOWED_REMOTE_HOSTS })
  let frontier = { sequence: 0, sha256: null }
  let state = { ...defaults(), revision: 0, lastCheckedAt: 0, lastError: null, expired: false }
  let loaded = false
  let inFlight = null
  let timer = null

  function effective() {
    return {
      menu: { ...state.menu },
      update: { ...state.update },
    }
  }

  function snapshot() {
    return {
      revision: state.revision,
      menu: { ...state.menu },
      update: { ...state.update },
      sequence: state.sequence,
      source: state.source,
      expiresAt: state.expiresAt,
      expired: state.expired,
      lastCheckedAt: state.lastCheckedAt,
      lastError: state.lastError,
    }
  }

  async function writeCache(data) {
    if (!cacheFile) return
    const temporary = `${cacheFile}.${process.pid}.${Date.now()}.tmp`
    await mkdir(path.dirname(cacheFile), { recursive: true, mode: 0o700 })
    try {
      await writeFile(temporary, `${JSON.stringify(data, null, 2)}\n`, { mode: 0o600 })
      await rename(temporary, cacheFile)
      await chmod(cacheFile, 0o600).catch(() => {})
    } catch (error) {
      await unlink(temporary).catch(() => {})
      throw error
    }
  }

  function readCacheShape(value) {
    if (!isPlainObject(value) || !sameKeys(value, CACHE_KEYS)) return null
    if (value.schemaVersion !== APP_CONFIG_SCHEMA_VERSION || value.version !== version ||
        !Number.isSafeInteger(value.sequence) || value.sequence < 1 ||
        typeof value.sha256 !== 'string' || !SHA256_PATTERN.test(value.sha256) ||
        !isPlainObject(value.menu) || typeof value.menu.apps !== 'boolean' ||
        !isPlainObject(value.update) || typeof value.update.enabled !== 'boolean') return null
    return value
  }

  async function loadCache() {
    if (loaded) return snapshot()
    loaded = true
    if (!cacheFile) return snapshot()
    try {
      const cached = readCacheShape(JSON.parse(await readFile(cacheFile, 'utf8')))
      if (!cached) return snapshot()
      if (cached.sequence >= frontier.sequence) frontier = { sequence: cached.sequence, sha256: cached.sha256 }
      const expires = Date.parse(cached.expiresAt)
      const issued = Date.parse(cached.issuedAt)
      const validTime = Number.isFinite(issued) && Number.isFinite(expires) && expires > issued
      if (validTime && now() < expires && (!cached.minAppVersion || !version || compareSemver(version, cached.minAppVersion) >= 0)) {
        state = {
          menu: { apps: cached.menu.apps },
          update: { enabled: cached.update.enabled },
          source: 'cache',
          sequence: cached.sequence,
          sha256: cached.sha256,
          issuedAt: cached.issuedAt,
          expiresAt: cached.expiresAt,
          minAppVersion: cached.minAppVersion || null,
          revision: Number.isSafeInteger(cached.revision) && cached.revision >= 0 ? cached.revision : 0,
          lastCheckedAt: state.lastCheckedAt,
          lastError: null,
          expired: false,
        }
      }
    } catch { /* invalid cache falls back to defaults */ }
    return snapshot()
  }

  function applyDefaults(reason, expiry = false) {
    const next = { ...defaults(), source: expiry ? 'expired' : 'default' }
    const changed = state.menu.apps !== next.menu.apps || state.update.enabled !== next.update.enabled
    state = {
      ...state,
      ...next,
      revision: changed ? state.revision + 1 : state.revision,
      lastCheckedAt: now(),
      lastError: reason || null,
      expired: expiry,
    }
  }

  async function fetchOne(baseUrl) {
    const separator = baseUrl.includes('?') ? '&' : '?'
    const stamp = String(now())
    const options = {
      fetchImpl,
      allowedHosts: ALLOWED_REMOTE_HOSTS,
      timeoutMs,
      maxBytes: MAX_CONFIG_BYTES,
      headers: { 'cache-control': 'no-cache', pragma: 'no-cache' },
    }
    const [bodyResponse, sigResponse] = await Promise.all([
      fetchBuffer(`${baseUrl}${separator}_=${stamp}`, options),
      fetchBuffer(`${baseUrl}.sig${separator}_=${stamp}`, { ...options, maxBytes: MAX_SIGNATURE_BYTES }),
    ])
    let envelopeValue
    try { envelopeValue = JSON.parse(sigResponse.body.toString('utf8')) } catch { throw configError('配置签名格式无效', 'APP_CONFIG_SIGNATURE_INVALID') }
    const envelope = validateEnvelope(envelopeValue, normalizedKeys)
    let ok = false
    try { ok = verifyEd25519(null, bodyResponse.body, createPublicKey(envelope.key.publicKey), envelope.signature) } catch { ok = false }
    if (!ok) throw configError('配置签名校验失败', 'APP_CONFIG_SIGNATURE_INVALID')
    const parsed = parseAppConfig(bodyResponse.body, version, now())
    if (parsed.notYetApplicable) throw configError('配置不适用于当前版本', 'APP_CONFIG_VERSION_UNSUPPORTED')
    return { ...parsed, sha256: sha256(bodyResponse.body) }
  }

  async function refresh({ force = false } = {}) {
    if (!loaded) await loadCache()
    if (!force && state.lastCheckedAt && now() - state.lastCheckedAt < ttlMs) return snapshot()
    if (inFlight) return inFlight
    inFlight = (async () => {
      let lastError = null
      for (const url of urls) {
        try {
          const remote = await fetchOne(url)
          if (remote.sequence < frontier.sequence) throw configError('配置序号低于已生效版本', 'APP_CONFIG_ROLLBACK')
          if (remote.sequence === frontier.sequence && remote.sha256 !== frontier.sha256) {
            throw configError('配置同序号内容不一致', 'APP_CONFIG_CONFLICT')
          }
          frontier = { sequence: remote.sequence, sha256: remote.sha256 }
          if (remote.expired) {
            applyDefaults('配置已过期', true)
            return snapshot()
          }
          const changed = state.menu.apps !== remote.menu.apps || state.update.enabled !== remote.update.enabled
          state = {
            menu: { ...remote.menu },
            update: { ...remote.update },
            source: url.includes('gitee.com') ? 'gitee' : 'github',
            sequence: remote.sequence,
            sha256: remote.sha256,
            issuedAt: remote.issuedAt,
            expiresAt: remote.expiresAt,
            minAppVersion: remote.minAppVersion,
            revision: changed ? state.revision + 1 : state.revision,
            lastCheckedAt: now(),
            lastError: null,
            expired: false,
          }
          await writeCache({
            schemaVersion: APP_CONFIG_SCHEMA_VERSION,
            revision: state.revision,
            version,
            sequence: state.sequence,
            sha256: state.sha256,
            issuedAt: state.issuedAt,
            expiresAt: state.expiresAt,
            minAppVersion: state.minAppVersion,
            menu: state.menu,
            update: state.update,
          }).catch(error => { lastError = `保存配置缓存失败：${error.message || '未知错误'}` })
          if (lastError) state = { ...state, lastError }
          return snapshot()
        } catch (error) {
          lastError = error
        }
      }
      // Invalid/unavailable/expired config keeps the default (all open) state.
      applyDefaults(lastError?.message || '无法读取远程配置', false)
      return snapshot()
    })()
    try { return await inFlight } finally { inFlight = null }
  }

  function start({ intervalMs = APP_CONFIG_REFRESH_MS } = {}) {
    if (timer) return
    timer = setInterval(() => { void refresh({ force: true }).catch(() => {}) }, intervalMs)
    timer.unref?.()
  }

  function stop() {
    if (timer) clearInterval(timer)
    timer = null
  }

  return {
    loadCache,
    refresh,
    start,
    stop,
    snapshot,
    hasAppsMenu: () => effective().menu.apps === true,
    updateEnabled: () => effective().update.enabled === true,
  }
}
