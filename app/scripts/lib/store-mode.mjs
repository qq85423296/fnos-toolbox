import { mkdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { ALLOWED_REMOTE_HOSTS, fetchBuffer, validateRemoteUrl } from './http-fetch.mjs'

export const DEFAULT_STORE_MODE_URLS = Object.freeze([
  'https://gitee.com/zhpjuyun/fnos-toolbox/raw/main/update/store-mode.json',
  'https://raw.githubusercontent.com/qq85423296/fnos-toolbox/main/update/store-mode.json',
])
export const DEFAULT_FEEDBACK_URL = 'https://s1.surveyplus.cn/lite/11705139738401792'
const MAX_CONFIG_BYTES = 16 * 1024

function storeModeError(message, code = 'STORE_MODE_INVALID') {
  const error = new Error(message)
  error.code = code
  return error
}

export function parseStoreModeConfig(text) {
  let value
  try {
    value = JSON.parse(String(text || ''))
  } catch {
    throw storeModeError('远程开关配置不是有效 JSON')
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw storeModeError('远程开关配置必须是 JSON 对象')
  if (value.schemaVersion !== 1) throw storeModeError('远程开关配置 schemaVersion 必须为 1')
  if (typeof value.storeReviewMode !== 'boolean') throw storeModeError('远程开关 storeReviewMode 必须是布尔值')
  const result = { schemaVersion: 1, storeReviewMode: value.storeReviewMode }
  if (typeof value.updatedAt === 'string' && !Number.isNaN(Date.parse(value.updatedAt))) result.updatedAt = value.updatedAt
  if (typeof value.note === 'string' && value.note.trim()) result.note = value.note.trim().slice(0, 300)
  if (value.feedbackUrl !== undefined) {
    if (typeof value.feedbackUrl !== 'string' || value.feedbackUrl.length > 500) throw storeModeError('远程开关 feedbackUrl 无效')
    try {
      const parsed = new URL(value.feedbackUrl)
      if (parsed.protocol !== 'https:' || parsed.username || parsed.password) throw new Error('bad')
      result.feedbackUrl = parsed.href
    } catch {
      throw storeModeError('远程开关 feedbackUrl 必须是 HTTPS 地址')
    }
  }
  return result
}

export function parseStoreModeEnv(value) {
  if (value === undefined || value === null || value === '') return null
  const normalized = String(value).trim().toLowerCase()
  if (['on', 'true', '1', 'yes'].includes(normalized)) return true
  if (['off', 'false', '0', 'no'].includes(normalized)) return false
  return null
}

export function storeModeUrlsFromEnv(value) {
  if (typeof value !== 'string' || !value.trim()) return [...DEFAULT_STORE_MODE_URLS]
  const urls = value.split(',').map(item => item.trim()).filter(Boolean)
  if (!urls.length) return [...DEFAULT_STORE_MODE_URLS]
  for (const url of urls) validateRemoteUrl(url, { allowedHosts: ALLOWED_REMOTE_HOSTS })
  return urls
}

export function createStoreModeGate({
  cacheFile = null,
  urls = DEFAULT_STORE_MODE_URLS,
  fetchImpl = globalThis.fetch,
  timeoutMs = 4000,
  ttlMs = 15000,
  now = () => Date.now(),
  defaultMode = false,
  forcedMode = null,
} = {}) {
  let state = {
    storeReviewMode: forcedMode === true || (forcedMode === null && defaultMode === true),
    updatedAt: null,
    note: '',
    feedbackUrl: DEFAULT_FEEDBACK_URL,
    source: 'default',
    lastCheckedAt: 0,
    lastError: null,
  }
  let loaded = false
  let inFlight = null
  let timer = null

  function snapshot() {
    return {
      storeReviewMode: forcedMode !== null ? forcedMode : state.storeReviewMode,
      updatedAt: state.updatedAt,
      note: state.note,
      feedbackUrl: state.feedbackUrl || DEFAULT_FEEDBACK_URL,
      source: forcedMode !== null ? 'forced' : state.source,
      lastCheckedAt: state.lastCheckedAt,
      lastError: state.lastError,
    }
  }

  async function loadCache() {
    if (loaded) return
    loaded = true
    if (!cacheFile) return
    try {
      const parsed = parseStoreModeConfig(await readFile(cacheFile, 'utf8'))
      if (forcedMode === null) state.storeReviewMode = parsed.storeReviewMode
      state.updatedAt = parsed.updatedAt || null
      state.note = parsed.note || ''
      if (parsed.feedbackUrl) state.feedbackUrl = parsed.feedbackUrl
      state.source = 'cache'
    } catch (error) {
      if (error?.code !== 'ENOENT') state.lastError = error.message || '读取本地开关缓存失败'
    }
  }

  async function saveCache() {
    if (!cacheFile || forcedMode !== null) return
    try {
      await mkdir(path.dirname(cacheFile), { recursive: true, mode: 0o700 })
      await writeFile(cacheFile, `${JSON.stringify({
        schemaVersion: 1,
        storeReviewMode: state.storeReviewMode,
        updatedAt: state.updatedAt,
        note: state.note,
        feedbackUrl: state.feedbackUrl,
        checkedAt: new Date(now()).toISOString(),
        source: state.source,
      }, null, 2)}\n`, { mode: 0o600 })
    } catch {
      // A cache write failure must not block the app; the next request tries again.
    }
  }

  async function refresh({ force = false } = {}) {
    await loadCache()
    if (forcedMode !== null) {
      state.lastCheckedAt = now()
      return snapshot()
    }
    if (!force && state.lastCheckedAt && now() - state.lastCheckedAt < ttlMs) return snapshot()
    if (inFlight) return inFlight
    inFlight = (async () => {
      let lastError = null
      for (const url of urls) {
        try {
          const validated = validateRemoteUrl(url, { allowedHosts: ALLOWED_REMOTE_HOSTS })
          const target = new URL(validated.toString())
          target.searchParams.set('_', String(now()))
          const response = await fetchBuffer(target.toString(), {
            fetchImpl,
            timeoutMs,
            maxBytes: MAX_CONFIG_BYTES,
            allowedHosts: ALLOWED_REMOTE_HOSTS,
            headers: { 'cache-control': 'no-cache', pragma: 'no-cache' },
          })
          const parsed = parseStoreModeConfig(response.body.toString('utf8'))
          state = {
            ...state,
            storeReviewMode: parsed.storeReviewMode,
            updatedAt: parsed.updatedAt || null,
            note: parsed.note || '',
            feedbackUrl: parsed.feedbackUrl || state.feedbackUrl || DEFAULT_FEEDBACK_URL,
            source: target.hostname.includes('gitee') ? 'gitee' : 'github',
            lastCheckedAt: now(),
            lastError: null,
          }
          await saveCache()
          return snapshot()
        } catch (error) {
          lastError = error
        }
      }
      state = {
        ...state,
        lastCheckedAt: now(),
        lastError: lastError?.message || '无法读取远程开关配置',
      }
      return snapshot()
    })()
    try {
      return await inFlight
    } finally {
      inFlight = null
    }
  }

  function start({ intervalMs = ttlMs } = {}) {
    if (timer) return
    timer = setInterval(() => {
      void refresh({ force: true }).catch(() => {})
    }, intervalMs)
    timer.unref?.()
  }

  function stop() {
    if (timer) clearInterval(timer)
    timer = null
  }

  function isReviewMode() {
    return snapshot().storeReviewMode === true
  }

  return { refresh, start, stop, current: snapshot, isReviewMode }
}
