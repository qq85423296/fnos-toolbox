import { fetchJson, validateRemoteUrl, ALLOWED_REMOTE_HOSTS } from './http-fetch.mjs'
import { isSafeId, validateText } from './app-spec.mjs'
import { APP_SPEC_VERSION } from './app-spec.mjs'
import { compareSemver, isValidSemver } from './semver.mjs'
import { currentPlatform, editionCapabilities, packageKeyFor, resolveEdition } from './edition.mjs'

export const DEFAULT_GITHUB_REPO = 'https://github.com/qq85423296/fnos-toolbox'
export const DEFAULT_GITEE_REPO = 'https://gitee.com/zhpjuyun/fnos-toolbox'
export const DEFAULT_UPDATE_BRANCH = 'main'
export const UPDATE_SCHEMA_VERSION = 2

const REPO_URL_PATTERN = /^https:\/\/(?:github\.com|gitee\.com)\/[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/
const UPDATE_HOSTS = Object.freeze([
  'github.com', 'api.github.com', 'raw.githubusercontent.com',
  'objects.githubusercontent.com', 'gitee.com', 'raw.giteeusercontent.com',
])
const PACKAGE_KEYS = Object.freeze(['x86', 'arm', 'root-x86', 'root-arm'])
const EDITION_NAMES = Object.freeze(['standard', 'advanced'])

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
  const edition = resolveEdition(env)
  return {
    version,
    specVersion: APP_SPEC_VERSION,
    channel,
    edition,
    editionLabel: edition === 'standard' ? '标准版' : '高级版',
    capabilities: editionCapabilities(edition),
    repos: { github, gitee },
    updateUrls,
    autoUpdate: false,
    storeInstallOnly: edition === 'standard',
  }
}

function validatePackageUrl(value, label) {
  if (value === undefined || value === null || value === '') return undefined
  if (typeof value !== 'string' || value.length > 500) throw updateError(`${label} 地址无效`, 502, 'INVALID_UPDATE_METADATA')
  try {
    const url = validateRemoteUrl(value, { allowedHosts: UPDATE_HOSTS })
    if (!UPDATE_HOSTS.includes(url.hostname.toLowerCase())) throw new Error('host')
    return url.href
  } catch {
    throw updateError(`${label} 必须是允许的 GitHub/Gitee HTTPS 地址`, 502, 'INVALID_UPDATE_METADATA')
  }
}

function validatePackageEntry(name, pkg, index) {
  if (!PACKAGE_KEYS.includes(name)) throw updateError(`更新包键无效：${name}`, 502, 'INVALID_UPDATE_METADATA')
  const item = {}
  const url = validatePackageUrl(pkg.url, `${name}.url`)
  const gitee = validatePackageUrl(pkg.gitee, `${name}.gitee`)
  if (url) item.url = url
  if (gitee) item.gitee = gitee
  if (!url && !gitee) throw updateError(`更新包 ${name} 缺少下载地址`, 502, 'INVALID_UPDATE_METADATA')
  if (!/[0-9a-f]{64}/.test(String(pkg.sha256 || '')) || String(pkg.sha256).length !== 64) {
    throw updateError(`更新包 ${name} 的 sha256 无效`, 502, 'INVALID_UPDATE_METADATA')
  }
  item.sha256 = pkg.sha256
  if (!Number.isSafeInteger(pkg.size) || pkg.size <= 0 || pkg.size > 512 * 1024 * 1024) {
    throw updateError(`更新包 ${name} 的大小无效`, 502, 'INVALID_UPDATE_METADATA')
  }
  item.size = pkg.size
  for (const field of ['version', 'manifestVersion']) {
    if (pkg[field] !== undefined) {
      if (!isValidSemver(pkg[field])) throw updateError(`更新包 ${name} 的 ${field} 无效`, 502, 'INVALID_UPDATE_METADATA')
      item[field] = pkg[field]
    }
  }
  if (pkg.edition !== undefined) {
    if (!EDITION_NAMES.includes(pkg.edition)) throw updateError(`更新包 ${name} 的 edition 无效`, 502, 'INVALID_UPDATE_METADATA')
    item.edition = pkg.edition
  }
  if (pkg.privilege !== undefined) {
    if (!['root', 'package'].includes(pkg.privilege)) throw updateError(`更新包 ${name} 的 privilege 无效`, 502, 'INVALID_UPDATE_METADATA')
    const expected = name.startsWith('root-') ? 'root' : 'package'
    if (pkg.privilege !== expected) throw updateError(`更新包 ${name} 的 privilege 与版本类型不一致`, 502, 'INVALID_UPDATE_METADATA')
    item.privilege = pkg.privilege
  }
  if (pkg.appname !== undefined) {
    if (typeof pkg.appname !== 'string' || !/^[A-Za-z0-9._-]{1,64}$/.test(pkg.appname) || pkg.appname !== 'fn-port-relay') {
      throw updateError(`更新包 ${name} 的 appname 无效`, 502, 'INVALID_UPDATE_METADATA')
    }
    item.appname = pkg.appname
  }
  if (pkg.platform !== undefined) {
    if (!['x86', 'arm'].includes(pkg.platform)) throw updateError(`更新包 ${name} 的 platform 无效`, 502, 'INVALID_UPDATE_METADATA')
    item.platform = pkg.platform
  }
  if (item.edition !== undefined && name.startsWith('root-') !== (item.edition === 'advanced')) {
    throw updateError(`更新包 ${name} 与 edition 不一致`, 502, 'INVALID_UPDATE_METADATA')
  }
  if (index !== undefined) item._order = index
  delete item._order
  return item
}

function validateEditions(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw updateError('editions 格式无效', 502, 'INVALID_UPDATE_METADATA')
  const editions = {}
  for (const name of EDITION_NAMES) {
    const item = value[name]
    if (!item || typeof item !== 'object' || Array.isArray(item)) throw updateError(`缺少 ${name} 版本信息`, 502, 'INVALID_UPDATE_METADATA')
    if (!isValidSemver(item.version)) throw updateError(`${name} 版本号无效`, 502, 'INVALID_UPDATE_METADATA')
    if (typeof item.available !== 'boolean') throw updateError(`${name} available 必须是布尔值`, 502, 'INVALID_UPDATE_METADATA')
    if (item.notes !== undefined && (!Array.isArray(item.notes) || item.notes.length > 8)) {
      throw updateError(`${name} notes 格式无效`, 502, 'INVALID_UPDATE_METADATA')
    }
    const notes = (item.notes || []).map((note, i) => validateText(note, `${name} 说明 ${i + 1}`, { max: 300 }))
    editions[name] = { version: item.version, available: item.available, notes }
  }
  return editions
}

export function validateUpdateMetadata(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw updateError('更新元数据不是对象', 502, 'INVALID_UPDATE_METADATA')
  const schemaVersion = value.schemaVersion === undefined ? 1 : value.schemaVersion
  if (schemaVersion !== 1 && schemaVersion !== UPDATE_SCHEMA_VERSION) throw updateError('更新元数据版本不支持', 502, 'INVALID_UPDATE_METADATA')
  if (!isValidSemver(value.version)) throw updateError('更新元数据版本无效', 502, 'INVALID_UPDATE_METADATA')
  if (typeof value.releasedAt !== 'string' || Number.isNaN(Date.parse(value.releasedAt))) {
    throw updateError('更新元数据发布日期无效', 502, 'INVALID_UPDATE_METADATA')
  }
  if (!Array.isArray(value.notes) || value.notes.length > 20) throw updateError('更新说明格式无效', 502, 'INVALID_UPDATE_METADATA')
  const notes = value.notes.map((note, index) => validateText(note, `更新说明 ${index + 1}`, { max: 300 }))
  const result = {
    schemaVersion,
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
      if (!PACKAGE_KEYS.includes(name)) throw updateError(`未知更新包键：${name}`, 502, 'INVALID_UPDATE_METADATA')
      if (!pkg || typeof pkg !== 'object' || Array.isArray(pkg)) throw updateError(`更新包 ${name} 格式无效`, 502, 'INVALID_UPDATE_METADATA')
      if (schemaVersion === 2) {
        packages[name] = validatePackageEntry(name, pkg)
      } else {
        const item = {}
        if (typeof pkg.sha256 === 'string' && /^[0-9a-f]{64}$/.test(pkg.sha256)) item.sha256 = pkg.sha256
        if (Number.isSafeInteger(pkg.size) && pkg.size > 0 && pkg.size <= 512 * 1024 * 1024) item.size = pkg.size
        if (Object.keys(item).length) packages[name] = item
      }
    }
    result.packages = packages
  }
  if (schemaVersion === 2) {
    result.editions = validateEditions(value.editions)
    if (!result.packages || !Object.keys(result.packages).length) throw updateError('更新元数据缺少 packages', 502, 'INVALID_UPDATE_METADATA')
    const editionVersions = Object.values(result.editions).map(item => item.version)
    const maxEdition = editionVersions.sort((a, b) => compareSemver(b, a))[0]
    if (compareSemver(result.version, maxEdition) < 0) {
      throw updateError('version 不能低于 editions 中的最高版本', 502, 'INVALID_UPDATE_METADATA')
    }
  } else if (value.editions !== undefined) {
    result.editions = validateEditions(value.editions)
  }
  if (value.installSupported !== undefined) result.installSupported = value.installSupported === true
  return result
}

function publicPackages(packages) {
  const result = {}
  for (const [name, pkg] of Object.entries(packages || {})) {
    const { url: _url, gitee: _gitee, ...rest } = pkg
    result[name] = rest
  }
  return result
}

function editionSummary(metadata, edition, platform, currentVersion) {
  const info = metadata.editions?.[edition]
  const version = info?.version || metadata.version
  const key = packageKeyFor(edition, platform)
  const pkg = metadata.packages?.[key]
  const packageAvailable = Boolean(pkg && pkg.size && pkg.sha256 && (pkg.url || pkg.gitee))
  return {
    version,
    available: Boolean(info?.available !== false && packageAvailable),
    declared: info?.available !== false,
    packageAvailable,
    packageKey: key,
    updateAvailable: compareSemver(version, currentVersion) > 0,
    isCurrent: edition === (metadata.__currentEdition || ''),
    notes: Array.isArray(info?.notes) ? [...info.notes] : [],
  }
}

export function createUpdateChecker({
  currentVersion,
  about,
  fetchImpl = globalThis.fetch,
  now = () => Date.now(),
  timeoutMs = 12000,
  cacheTtlMs = 10 * 60 * 1000,
  platform = currentPlatform(),
} = {}) {
  const info = about || resolveAboutInfo({ version: currentVersion })
  let cached = null
  let cachedMetadata = null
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
        let latestVersion = metadata.version
        let available = compareSemver(latestVersion, info.version) > 0
        const result = {
          ok: true,
          schemaVersion: metadata.schemaVersion,
          currentVersion: info.version,
          currentEdition: info.edition,
          edition: info.edition,
          channel: info.channel,
          arch: platform,
          source: response.url || url,
          checkedAt: new Date(at).toISOString(),
          cached: false,
          autoUpdate: false,
          installSupported: metadata.installSupported === true,
          releasedAt: metadata.releasedAt,
          notes: metadata.notes,
        }
        if (metadata.changelogUrl) result.changelogUrl = metadata.changelogUrl
        if (metadata.releaseUrl) result.releaseUrl = metadata.releaseUrl
        if (metadata.editions) {
          const editions = {}
          for (const name of EDITION_NAMES) {
            editions[name] = editionSummary(metadata, name, platform, info.version)
            editions[name].isCurrent = name === info.edition
            editions[name].available = editions[name].declared && editions[name].packageAvailable
            editions[name].updateAvailable = editions[name].available && editions[name].updateAvailable
          }
          result.editions = editions
          const currentInfo = editions[info.edition]
          if (currentInfo && currentInfo.available) {
            latestVersion = currentInfo.version
            available = compareSemver(latestVersion, info.version) > 0
          }
          result.switchOptions = {
            canSwitchToAdvanced: Boolean(info.edition === 'standard' && editions.advanced.available
              && compareSemver(editions.advanced.version, info.version) >= 0),
            canSwitchToStandard: Boolean(info.edition === 'advanced' && editions.standard.available
              && compareSemver(editions.standard.version, info.version) >= 0),
            advancedVersion: editions.advanced.version,
            standardVersion: editions.standard.version,
          }
        } else if (metadata.packages) {
          result.packages = publicPackages(metadata.packages)
        }
        result.available = available
        result.latestVersion = latestVersion
        result.overallVersion = metadata.version
        cached = result
        cachedMetadata = metadata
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
    metadata() {
      return cachedMetadata
    },
    status() {
      return { ...info, lastResult: cached ? { ...cached, cached: true } : lastAttempt }
    },
  }
}

export function sanitizeEdition(value) {
  return value === 'standard' || value === 'advanced' ? value : null
}
