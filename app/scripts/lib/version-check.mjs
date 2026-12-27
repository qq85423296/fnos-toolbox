import { fetchJson, validateRemoteUrl, ALLOWED_REMOTE_HOSTS } from './http-fetch.mjs'
import { isSafeId, validateText } from './app-spec.mjs'
import { APP_SPEC_VERSION } from './app-spec.mjs'
import { compareSemver, isValidSemver } from './semver.mjs'

export const DEFAULT_GITHUB_REPO = 'https://github.com/qq85423296/fnos-toolbox'
export const DEFAULT_GITEE_REPO = 'https://gitee.com/zhpjuyun/fnos-toolbox'
export const DEFAULT_UPDATE_BRANCH = 'main'

const REPO_URL_PATTERN = /^https:\/\/(?:github\.com|gitee\.com)\/[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/

function updateError(message, status = 502, code = 'UPDATE_CHECK_FAILED') {
  const error = new Error(message)
  error.status = status
  error.code = code
  return error
}

function normalizeRepoUrl(value, fallback) {
  if (typeof value !== 'string' || !REPO_URL_PATTERN.test(value.trim())) return fallback
  return value.trim().replace(/\.git$/, '').replace(/\/+$/, '')
}

function rawUpdateUrlFor(repoUrl, branch = DEFAULT_UPDATE_BRANCH) {
  const match = repoUrl.match(/^https:\/\/(github\.com|gitee\.com)\/([^/]+)\/([^/]+)$/)
  if (!match) return null
  const [, host, owner, repo] = match
  return host === 'github.com'
    ? `https://raw.githubusercontent.com/${owner}/${repo}/${branch}/update/latest.json`
    : `https://gitee.com/${owner}/${repo}/raw/${branch}/update/latest.json`
}

export function resolveAboutInfo({ version, env = process.env } = {}) {
  const github = normalizeRepoUrl(env.TOOLBOX_GITHUB_URL, DEFAULT_GITHUB_REPO)
  const gitee = normalizeRepoUrl(env.TOOLBOX_GITEE_URL, DEFAULT_GITEE_REPO)
  const explicitUrls = typeof env.TOOLBOX_UPDATE_URLS === 'string'
    ? env.TOOLBOX_UPDATE_URLS.split(',').map(item => item.trim()).filter(Boolean)
    : []
  const updateUrls = explicitUrls.length
    ? explicitUrls
    : [rawUpdateUrlFor(github), rawUpdateUrlFor(gitee)].filter(Boolean)
  const channel = typeof env.TOOLBOX_CHANNEL === 'string' && /^[a-z0-9_-]{1,24}$/i.test(env.TOOLBOX_CHANNEL)
    ? env.TOOLBOX_CHANNEL
    : 'local'
  const edition = env.TOOLBOX_EDITION === 'standard' ? 'standard' : 'advanced'
  return {
    version,
    specVersion: APP_SPEC_VERSION,
    channel,
    edition,
    repos: { github, gitee },
    updateUrls,
    autoUpdate: false,
    storeInstallOnly: edition === 'standard',
  }
}

function validateUpdateMetadata(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw updateError('更新元数据不是对象', 502, 'INVALID_UPDATE_METADATA')
  if (value.schemaVersion !== undefined && value.schemaVersion !== 1) throw updateError('更新元数据版本不支持', 502, 'INVALID_UPDATE_METADATA')
  if (!isValidSemver(value.version)) throw updateError('更新元数据版本无效', 502, 'INVALID_UPDATE_METADATA')
  if (typeof value.releasedAt !== 'string' || Number.isNaN(Date.parse(value.releasedAt))) {
    throw updateError('更新元数据发布日期无效', 502, 'INVALID_UPDATE_METADATA')
  }
  if (!Array.isArray(value.notes) || value.notes.length > 20) throw updateError('更新说明格式无效', 502, 'INVALID_UPDATE_METADATA')
  const notes = value.notes.map((note, index) => validateText(note, `更新说明 ${index + 1}`, { max: 300 }))
  const result = {
    version: value.version,
    releasedAt: value.releasedAt,
    notes,
  }
  for (const field of ['changelogUrl', 'releaseUrl']) {
    if (value[field] === undefined || value[field] === '') continue
    try {
      const url = validateRemoteUrl(value[field], { allowedHosts: ALLOWED_REMOTE_HOSTS })
      if (!['github.com', 'gitee.com'].includes(url.hostname)) throw new Error('unsupported')
      result[field] = url.href
    } catch {
      throw updateError(`${field} 必须是 GitHub 或 Gitee 地址`, 502, 'INVALID_UPDATE_METADATA')
    }
  }
  if (value.packages !== undefined) {
    if (!value.packages || typeof value.packages !== 'object' || Array.isArray(value.packages)) {
      throw updateError('更新包信息格式无效', 502, 'INVALID_UPDATE_METADATA')
    }
    const packages = {}
    for (const [name, pkg] of Object.entries(value.packages).slice(0, 12)) {
      if (!/^[a-z0-9_-]{1,32}$/i.test(name) || !pkg || typeof pkg !== 'object' || Array.isArray(pkg)) continue
      const item = {}
      if (typeof pkg.sha256 === 'string' && /^[0-9a-f]{64}$/.test(pkg.sha256)) item.sha256 = pkg.sha256
      if (Number.isSafeInteger(pkg.size) && pkg.size > 0 && pkg.size <= 512 * 1024 * 1024) item.size = pkg.size
      if (Object.keys(item).length) packages[name] = item
    }
    result.packages = packages
  }
  if (value.installSupported !== undefined) result.installSupported = value.installSupported === true
  if (value.editions !== undefined && value.editions && typeof value.editions === 'object' && !Array.isArray(value.editions)) {
    const editions = {}
    for (const name of ['standard', 'advanced']) {
      const item = value.editions[name]
      if (!item || typeof item !== 'object' || Array.isArray(item)) continue
      if (!isValidSemver(item.version)) continue
      editions[name] = {
        version: item.version,
        available: Boolean(item.available),
        notes: Array.isArray(item.notes)
          ? item.notes.slice(0, 8).filter(note => typeof note === 'string').map(note => note.slice(0, 200))
          : [],
      }
    }
    result.editions = editions
  }
  return result
}

export function createUpdateChecker({
  currentVersion,
  about,
  fetchImpl = globalThis.fetch,
  now = () => Date.now(),
  timeoutMs = 12000,
  cacheTtlMs = 10 * 60 * 1000,
} = {}) {
  const info = about || resolveAboutInfo({ version: currentVersion })
  let cached = null
  let cachedAt = 0
  let lastAttempt = null

  async function fetchLatest(force) {
    const at = now()
    if (!force && cached && at - cachedAt < cacheTtlMs) return { ...cached, cached: true }
    let lastError = null
    for (const url of info.updateUrls) {
      try {
        validateRemoteUrl(url, { allowedHosts: ALLOWED_REMOTE_HOSTS })
        const response = await fetchJson(url, {
          fetchImpl,
          timeoutMs,
          maxBytes: 256 * 1024,
          allowedHosts: ALLOWED_REMOTE_HOSTS,
        })
        const metadata = validateUpdateMetadata(response.value)
        const latestVersion = metadata.version
        const available = compareSemver(latestVersion, info.version) > 0
        const result = {
          ok: true,
          currentVersion: info.version,
          latestVersion,
          available,
          releasedAt: metadata.releasedAt,
          notes: metadata.notes,
          ...(metadata.changelogUrl ? { changelogUrl: metadata.changelogUrl } : {}),
          ...(metadata.releaseUrl ? { releaseUrl: metadata.releaseUrl } : {}),
          ...(metadata.packages ? { packages: metadata.packages } : {}),
          ...(metadata.installSupported !== undefined ? { installSupported: metadata.installSupported } : {}),
          ...(metadata.editions ? { editions: metadata.editions } : {}),
          source: response.url || url,
          checkedAt: new Date(at).toISOString(),
          cached: false,
          edition: info.edition,
          channel: info.channel,
          autoUpdate: false,
        }
        cached = result
        cachedAt = at
        lastAttempt = result
        return result
      } catch (error) {
        lastError = error
      }
    }
    const message = lastError?.message || '无法获取更新信息'
    lastAttempt = {
      ok: false,
      currentVersion: info.version,
      error: message,
      checkedAt: new Date(at).toISOString(),
    }
    throw updateError(`检查更新失败：${message}`, 502, 'UPDATE_CHECK_FAILED')
  }

  return {
    info,
    check: ({ force = false } = {}) => fetchLatest(force),
    status() {
      return { ...info, lastResult: cached ? { ...cached, cached: true } : lastAttempt }
    },
  }
}

export function sanitizeEdition(value) {
  return value === 'standard' || value === 'advanced' ? value : null
}
