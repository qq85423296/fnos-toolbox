import { createHash, randomUUID } from 'node:crypto'
import { chmod, mkdir, readFile, rename, rm, stat, unlink, writeFile } from 'node:fs/promises'
import { readFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  APP_SPEC_VERSION,
  DECLARATIVE_CAPABILITIES,
  isRevoked,
  isSafeId,
  isSha256,
  safeRelativePath,
  selectBestEntry,
  validateView,
} from './app-spec.mjs'
import {
  fetchDeclarativePackage,
  fetchExternalPackage,
  fetchSourceSnapshot,
  parseRepoUrl,
} from './app-sources.mjs'
import { buildBuiltinCatalog, DEFAULT_INSTALLED_APP_IDS } from './app-catalog.mjs'
import { compareSemver, isValidSemver } from './semver.mjs'
import { cpuUsageBetween, collectFilesystems, computeNetworkRates, parseCpuStat, parseLoadavg, parseProcNetDev } from './monitor.mjs'

const APP_TYPE_LABELS = Object.freeze({
  bundled: '随包应用',
  declarative: '声明式应用',
  external: '独立应用',
})
const REPAIR_CONFIRM_TEXT = '重置应用注册表'
let temporaryCounter = 0

function managerError(message, status = 400, code = 'APP_ERROR') {
  const error = new Error(message)
  error.status = status
  error.code = code
  return error
}

function sha256(buffer) {
  return createHash('sha256').update(buffer).digest('hex')
}

function localIdFor(appId) {
  return `app-${createHash('sha256').update(appId).digest('hex').slice(0, 16)}`
}

function copyManifest(manifest) {
  return {
    schemaVersion: manifest.schemaVersion,
    id: manifest.id,
    publisherId: manifest.publisherId,
    name: manifest.name,
    summary: manifest.summary,
    version: manifest.version,
    type: manifest.type,
    license: manifest.license,
    compatibility: { ...manifest.compatibility, platforms: [...(manifest.compatibility?.platforms || [])] },
    menu: { ...manifest.menu },
    entry: manifest.entry,
    permissions: (manifest.permissions || []).map(item => ({ ...item })),
    runtime: { ...manifest.runtime },
    data: { ...manifest.data },
    requires: [...(manifest.requires || [])],
    optional: [...(manifest.optional || [])],
  }
}

function readMemorySnapshot() {
  const totalBytes = os.totalmem()
  const freeBytes = os.freemem()
  const usedBytes = Math.max(0, totalBytes - freeBytes)
  const usedPercent = totalBytes > 0 ? Math.round((usedBytes / totalBytes) * 1000) / 10 : 0
  return {
    usedPercent,
    totalBytes,
    usedBytes,
    freeBytes,
    sampledAt: new Date().toISOString(),
  }
}

function round1(value) {
  return Number.isFinite(value) ? Math.round(value * 10) / 10 : null
}

function readTextFile(file) {
  try {
    return readFileSync(file, 'utf8')
  } catch {
    return null
  }
}

let lastCpuSample = null
let cpuSampleChain = Promise.resolve()

async function readCpuSnapshot() {
  const readStat = () => parseCpuStat(readTextFile('/proc/stat'))
  const readLoad = () => parseLoadavg(readTextFile('/proc/loadavg')).load
  const run = cpuSampleChain.then(async () => {
    const first = readStat()
    let prev = lastCpuSample
    const changed = Boolean(prev?.total && first.total && first.total.some((value, index) => value > prev.total[index]))
    if (!changed) {
      await new Promise(resolve => setTimeout(resolve, 120))
      prev = first
    }
    const current = readStat()
    const usage = cpuUsageBetween(prev, current)
    lastCpuSample = current
    const load = readLoad()
    return {
      usagePercent: usage.usagePercent,
      load1: load[0] ?? null,
      load5: load[1] ?? null,
      sampledAt: new Date().toISOString(),
    }
  })
  cpuSampleChain = run.catch(() => {})
  return run
}

function readStorageSnapshot() {
  const mounts = collectFilesystems()
    .filter(item => item.mount === '/' || /^\/vol\d+$/.test(item.mount))
    .map(item => ({
      label: item.mount,
      usedPercent: item.usedPercent,
      totalBytes: item.totalBytes,
      freeBytes: item.availableBytes,
    }))
  const totalBytes = mounts.reduce((sum, item) => sum + item.totalBytes, 0)
  const freeBytes = mounts.reduce((sum, item) => sum + item.freeBytes, 0)
  const usedBytes = Math.max(0, totalBytes - freeBytes)
  return {
    mountCount: mounts.length,
    usedPercent: totalBytes > 0 ? round1((usedBytes / totalBytes) * 100) : null,
    totalBytes,
    usedBytes,
    freeBytes,
    mounts,
    sampledAt: new Date().toISOString(),
  }
}

let lastNetworkSample = null
let networkSampleChain = Promise.resolve()

async function readNetworkSnapshot() {
  const run = networkSampleChain.then(async () => {
    const readList = () => parseProcNetDev(readTextFile('/proc/net/dev'))
    const firstList = readList()
    const firstAt = Date.now()
    let baseline = lastNetworkSample
    if (!baseline || firstAt - baseline.at < 200) {
      await new Promise(resolve => setTimeout(resolve, 120))
      baseline = { list: firstList, at: firstAt }
    }
    const list = readList()
    const now = Date.now()
    const deltaSeconds = baseline ? (now - baseline.at) / 1000 : 0
    const rates = computeNetworkRates(baseline?.list || [], list, deltaSeconds)
    lastNetworkSample = { list, at: now }
    const interfaceCount = list.length
    const rxBytes = list.reduce((sum, item) => sum + item.rxBytes, 0)
    const txBytes = list.reduce((sum, item) => sum + item.txBytes, 0)
    const rxBytesPerSec = rates.reduce((sum, item) => sum + item.rxBytesPerSec, 0)
    const txBytesPerSec = rates.reduce((sum, item) => sum + item.txBytesPerSec, 0)
    return {
      interfaceCount,
      rxBytes,
      txBytes,
      rxBytesPerSec,
      txBytesPerSec,
      sampledAt: new Date().toISOString(),
    }
  })
  networkSampleChain = run.catch(() => {})
  return run
}

export const CAPABILITY_EXECUTORS = Object.freeze({
  'metrics.memory.read': () => readMemorySnapshot(),
  'metrics.cpu.read': () => readCpuSnapshot(),
  'metrics.storage.read': () => readStorageSnapshot(),
  'metrics.network.read': () => readNetworkSnapshot(),
})

function validateRegistryShape(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return '应用注册表不是对象'
  if (value.schemaVersion !== 1 || value.initialized !== true) return '应用注册表版本或初始化标记无效'
  if (!Number.isSafeInteger(value.revision) || value.revision < 1) return '应用注册表修订号无效'
  if (!value.installed || typeof value.installed !== 'object' || Array.isArray(value.installed)) return 'installed 记录无效'
  if (!Array.isArray(value.order) || value.order.some(id => typeof id !== 'string')) return '应用顺序记录无效'
  const keys = Object.keys(value.installed)
  const orderSet = new Set(value.order)
  if (orderSet.size !== value.order.length || value.order.length !== keys.length) return '应用顺序与安装记录不一致'
  if (value.order.some(id => !Object.hasOwn(value.installed, id))) return '应用顺序包含未安装应用'
  for (const [id, record] of Object.entries(value.installed)) {
    if (!isSafeId(id) || !record || typeof record !== 'object' || Array.isArray(record)) return `安装记录 ${id} 无效`
    if (record.id !== id || !isValidSemver(record.version)) return `安装记录 ${id} 版本无效`
    if (!['bundled', 'declarative', 'external'].includes(record.type)) return `安装记录 ${id} 类型无效`
    if (!record.sourceId || typeof record.sourceId !== 'string') return `安装记录 ${id} 来源无效`
    if (record.type === 'declarative') {
      if (!isSafeId(record.manifest?.id) || record.manifest.id !== id) return `声明应用 ${id} 清单无效`
      if (!record.manifest.permissions || !Array.isArray(record.manifest.permissions)) return `声明应用 ${id} 权限无效`
      if (typeof record.localId !== 'string' || !/^app-[0-9a-f]{16}$/.test(record.localId)) return `声明应用 ${id} 本地目录无效`
    }
  }
  return null
}

function validateSourcesShape(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return '应用源配置不是对象'
  if (value.schemaVersion !== 1 || !Array.isArray(value.sources)) return '应用源配置结构无效'
  const ids = new Set()
  for (const source of value.sources) {
    if (!source || typeof source !== 'object' || Array.isArray(source)) return '应用源记录无效'
    if (typeof source.id !== 'string' || !source.id || ids.has(source.id)) return '应用源标识重复或无效'
    ids.add(source.id)
    if (!['github', 'gitee'].includes(source.platform)) return '应用源平台无效'
    if (!source.descriptor || !Array.isArray(source.descriptor.signingKeys) || !source.descriptor.signingKeys.length) return '应用源公钥记录无效'
    if (!isSha256(source.fingerprint)) return '应用源指纹无效'
    if (!Array.isArray(source.entries)) return '应用源目录缓存无效'
  }
  return null
}

async function writeJsonAtomic(file, value) {
  await mkdir(path.dirname(file), { recursive: true, mode: 0o700 })
  const temporary = `${file}.${process.pid}.${++temporaryCounter}.tmp`
  try {
    await writeFile(temporary, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 })
    await rename(temporary, file)
    await chmod(file, 0o600).catch(() => {})
  } catch (error) {
    await unlink(temporary).catch(() => {})
    throw error
  }
}

async function parseJsonFile(file) {
  const text = await readFile(file, 'utf8')
  return JSON.parse(text)
}

export async function createAppManager({
  registryFile,
  sourcesFile,
  appsDir,
  appVersion,
  now = () => Date.now(),
  fetchImpl = globalThis.fetch,
  timeoutMs = 12000,
  builtinCatalog = null,
  lifecycle = {},
  officialMirrorBases = [],
  officialGithubRepo = null,
} = {}) {
  if (!registryFile || !sourcesFile || !appsDir || !appVersion) {
    throw new Error('createAppManager 缺少必要参数')
  }
  const builtins = builtinCatalog || buildBuiltinCatalog(appVersion)
  const builtinMap = new Map(builtins.map(item => [item.id, item]))
  let registry = null
  let sources = { schemaVersion: 1, sources: [] }
  let repairRequired = false
  let repairMessage = ''
  let queue = Promise.resolve()
  const removing = new Set()

  function freshRegistry() {
    const createdAt = new Date(now()).toISOString()
    const installed = {}
    const order = []
    for (const id of DEFAULT_INSTALLED_APP_IDS) {
      const item = builtinMap.get(id)
      if (!item) continue
      installed[id] = {
        id,
        version: item.version,
        type: 'bundled',
        sourceId: 'builtin',
        publisherId: item.publisherId,
        publisherName: item.publisherName,
        installedAt: createdAt,
      }
      order.push(id)
    }
    return { schemaVersion: 1, initialized: true, revision: 1, installed, order, preferences: { menu: {} } }
  }

  try {
    try {
      const parsed = await parseJsonFile(registryFile)
      const shapeError = validateRegistryShape(parsed)
      if (shapeError) {
        repairRequired = true
        repairMessage = shapeError
        registry = { schemaVersion: 1, initialized: true, revision: 0, installed: {}, order: [], preferences: { menu: {} } }
      } else {
        registry = {
          schemaVersion: 1,
          initialized: true,
          revision: parsed.revision,
          installed: parsed.installed,
          order: parsed.order,
          preferences: parsed.preferences && typeof parsed.preferences === 'object' ? parsed.preferences : { menu: {} },
        }
        registry.order = registry.order.filter(id => Object.hasOwn(registry.installed, id))
        for (const id of Object.keys(registry.installed)) {
          if (!registry.order.includes(id)) registry.order.push(id)
        }
      }
    } catch (error) {
      if (error?.code !== 'ENOENT') {
        repairRequired = true
        repairMessage = `应用注册表无法读取或解析：${error.message || error}`
        registry = { schemaVersion: 1, initialized: true, revision: 0, installed: {}, order: [], preferences: { menu: {} } }
      } else {
        registry = freshRegistry()
        await writeJsonAtomic(registryFile, registry)
      }
    }
    try {
      const parsedSources = await parseJsonFile(sourcesFile)
      const shapeError = validateSourcesShape(parsedSources)
      if (shapeError) {
        repairRequired = true
        repairMessage = repairMessage || shapeError
      } else {
        sources = parsedSources
      }
    } catch (error) {
      if (error?.code !== 'ENOENT') {
        repairRequired = true
        repairMessage = repairMessage || `应用源配置无法读取或解析：${error.message || error}`
      } else {
        sources = { schemaVersion: 1, sources: [] }
        await writeJsonAtomic(sourcesFile, sources)
      }
    }
  } catch (error) {
    throw managerError(`应用数据目录不可用：${error.message || error}`, 500, 'APP_DATA_UNAVAILABLE')
  }

  if (!repairRequired) {
    let changed = false
    const installed = { ...registry.installed }
    for (const [id, record] of Object.entries(installed)) {
      const builtin = builtinMap.get(id)
      if (record.type === 'bundled' && builtin && record.version !== builtin.version) {
        installed[id] = { ...record, version: builtin.version }
        changed = true
      }
    }
    if (changed) {
      const next = { ...registry, revision: registry.revision + 1, installed }
      await writeJsonAtomic(registryFile, next)
      registry = next
    }
  }

  function serial(task) {
    const run = queue.then(task)
    queue = run.catch(() => {})
    return run
  }

  async function commitRegistry(next) {
    const committed = {
      schemaVersion: 1,
      initialized: true,
      revision: registry.revision + 1,
      installed: next.installed,
      order: next.order,
      preferences: next.preferences || registry.preferences || { menu: {} },
    }
    await writeJsonAtomic(registryFile, committed)
    registry = committed
    return committed
  }

  async function commitSources(nextSources) {
    const committed = { schemaVersion: 1, sources: nextSources }
    await writeJsonAtomic(sourcesFile, committed)
    sources = committed
    return committed
  }

  function assertUsable() {
    if (repairRequired) throw managerError(repairMessage || '应用注册表需要修复', 409, 'REPAIR_REQUIRED')
  }

  function sourceDto(source) {
    return {
      id: source.id,
      platform: source.platform,
      owner: source.owner,
      repo: source.repo,
      branch: source.branch,
      dir: source.dir,
      url: source.url,
      sourceId: source.sourceId,
      name: source.name,
      fingerprint: source.fingerprint,
      keyIds: (source.descriptor?.signingKeys || []).map(key => key.keyId),
      sequence: source.sequence,
      issuedAt: source.issuedAt,
      expiresAt: source.expiresAt,
      entriesCount: source.entries.length,
      lastRefreshAt: source.lastRefreshAt || null,
      lastError: source.lastError || null,
      paused: Boolean(source.paused),
    }
  }

  function mirrorBasesForSource(source) {
    const list = Array.isArray(source.mirrorBases) ? [...source.mirrorBases] : []
    if (source.sourceId === 'fn.toolbox.official') {
      for (const base of officialMirrorBases) if (!list.includes(base)) list.push(base)
    }
    return list
  }

  function mirrorBasesForParsed(parsed) {
    if (officialGithubRepo && parsed.platform === 'github' && `${parsed.owner}/${parsed.repo}` === officialGithubRepo) {
      return [...officialMirrorBases]
    }
    return []
  }

  function sourceSnapshotFromRecord(source) {
    return {
      parsed: {
        platform: source.platform,
        owner: source.owner,
        repo: source.repo,
        branch: source.branch,
        dir: source.dir,
      },
      id: source.id,
      url: source.url,
      rawBase: source.rawBase,
      mirrorBases: mirrorBasesForSource(source),
      fingerprint: source.fingerprint,
      descriptor: source.descriptor,
      keys: source.descriptor.signingKeys,
    }
  }

  function catalogEntriesForSource(source) {
    const active = source.entries.filter(entry => !isRevoked(entry, source.revocations || []))
    const grouped = new Map()
    for (const entry of active) {
      if (!grouped.has(entry.id)) grouped.set(entry.id, [])
      grouped.get(entry.id).push(entry)
    }
    const result = []
    for (const [id, entries] of grouped) {
      const best = selectBestEntry(entries) || entries.slice().sort((a, b) => compareSemver(b.version, a.version))[0]
      if (best) result.push(best)
    }
    return result
  }

  function buildAppDto(id, { sourceId = null } = {}) {
    const record = registry.installed[id] || null
    const builtin = builtinMap.get(id) || null
    if (builtin) {
      return {
        ...builtin,
        installed: Boolean(record),
        installedVersion: record?.version || null,
        installedAt: record?.installedAt || null,
        latestVersion: builtin.version,
        updateAvailable: false,
        available: true,
        sourcePaused: false,
        builtin: true,
        appTypeLabel: APP_TYPE_LABELS.bundled,
      }
    }
    let bestSource = null
    let bestEntry = null
    const lookupSourceId = record?.type === 'declarative' ? record.sourceId : sourceId
    for (const source of sources.sources) {
      if (lookupSourceId && source.id !== lookupSourceId) continue
      const entries = source.entries.filter(entry => entry.id === id && !isRevoked(entry, source.revocations || []))
      if (!entries.length) continue
      const candidate = selectBestEntry(entries) || entries.slice().sort((a, b) => compareSemver(b.version, a.version))[0]
      if (!candidate) continue
      if (!bestEntry || compareSemver(candidate.version, bestEntry.version) > 0) {
        bestEntry = candidate
        bestSource = source
      }
    }
    if (bestEntry && bestSource && bestEntry.type === 'external') {
      const dtoSource = {
        kind: bestSource.platform,
        id: bestSource.id,
        sourceId: bestSource.sourceId,
        name: bestSource.name,
        url: bestSource.url,
        paused: Boolean(bestSource.paused),
      }
      return {
        schemaVersion: 1,
        id: bestEntry.id,
        publisherId: bestEntry.publisherId,
        publisherName: bestSource.name,
        name: bestEntry.name,
        summary: bestEntry.summary,
        version: bestEntry.version,
        type: 'external',
        appname: bestEntry.appname,
        kind: bestEntry.kind,
        privilege: bestEntry.privilege,
        icon: bestEntry.kind === 'docker' ? 'D' : '▣',
        iconUrl: null,
        category: bestEntry.category || 'other',
        menu: { title: bestEntry.name, category: bestEntry.category || 'other' },
        entry: { kind: 'external' },
        permissions: [],
        runtime: { mode: 'external', background: false },
        installed: false,
        installedVersion: null,
        installedAt: null,
        latestVersion: bestEntry.version,
        updateAvailable: false,
        available: !bestSource.paused,
        sourcePaused: Boolean(bestSource.paused),
        builtin: false,
        sourceId: dtoSource.id,
        source: dtoSource,
        appTypeLabel: '飞牛安装包',
      }
    }
    if (record?.type === 'declarative') {
      const manifest = record.manifest
      const latestVersion = bestEntry ? (compareSemver(bestEntry.version, record.version) > 0 ? bestEntry.version : record.version) : record.version
      const dtoSource = bestSource
        ? {
          kind: bestSource.platform,
          id: bestSource.id,
          sourceId: bestSource.sourceId,
          name: bestSource.name,
          url: bestSource.url,
          paused: Boolean(bestSource.paused),
        }
        : {
          kind: record.sourceMeta?.platform || 'github',
          id: record.sourceId,
          sourceId: record.sourceMeta?.sourceId,
          name: record.sourceMeta?.name || '已移除的应用源',
          url: record.sourceMeta?.url || '',
          paused: true,
        }
      return {
        schemaVersion: 1,
        id: record.id,
        publisherId: manifest.publisherId,
        publisherName: record.sourceMeta?.publisherName || record.publisherName || manifest.publisherId,
        name: manifest.name,
        summary: manifest.summary,
        version: latestVersion,
        type: 'declarative',
        icon: manifest.menu.icon ? 'icon.png' : '◈',
        iconUrl: manifest.menu.icon ? `api/apps/${encodeURIComponent(record.id)}/icon` : null,
        category: manifest.category || manifest.menu.category,
        menu: {
          title: manifest.menu.title,
          category: manifest.menu.category,
          ...(manifest.menu.icon ? { icon: manifest.menu.icon } : {}),
        },
        entry: { kind: 'declarative' },
        permissions: manifest.permissions,
        runtime: manifest.runtime,
        license: manifest.license,
        installed: true,
        installedVersion: record.version,
        installedAt: record.installedAt,
        latestVersion,
        updateAvailable: compareSemver(latestVersion, record.version) > 0,
        available: true,
        sourcePaused: dtoSource.paused,
        builtin: false,
        sourceId: dtoSource.id,
        source: dtoSource,
        appTypeLabel: APP_TYPE_LABELS.declarative,
      }
    }
    if (!bestEntry || !bestSource) {
      if (!record) return null
      return {
        schemaVersion: 1,
        id: record.id,
        publisherId: record.publisherId,
        publisherName: record.publisherName || '未知发布者',
        name: record.id,
        summary: '该应用类型为独立应用，需由系统安装。',
        version: record.version,
        type: record.type,
        icon: '◈',
        category: 'other',
        menu: { title: record.id, category: 'other' },
        entry: { kind: 'external' },
        permissions: [],
        runtime: { mode: 'external', background: false },
        installed: true,
        installedVersion: record.version,
        installedAt: record.installedAt,
        latestVersion: record.version,
        updateAvailable: false,
        available: false,
        sourcePaused: true,
        builtin: false,
        sourceId: record.sourceId,
        source: {
          kind: 'builtin',
          id: record.sourceId,
          name: '独立应用',
          url: '',
          paused: true,
        },
        appTypeLabel: APP_TYPE_LABELS.external,
      }
    }
    const installed = Boolean(record)
    return {
      schemaVersion: 1,
      id: bestEntry.id,
      publisherId: bestEntry.publisherId,
      publisherName: bestSource.name,
      name: bestEntry.name,
      summary: bestEntry.summary,
      version: bestEntry.version,
      type: 'declarative',
      icon: '◈',
      category: bestEntry.category || 'other',
      menu: { title: bestEntry.name, category: bestEntry.category || 'other' },
      entry: { kind: 'declarative' },
      permissions: [],
      runtime: { mode: 'onOpen', background: false },
      installed,
      installedVersion: null,
      installedAt: null,
      latestVersion: bestEntry.version,
      updateAvailable: false,
      available: !bestSource.paused,
      sourcePaused: Boolean(bestSource.paused),
      builtin: false,
      sourceId: bestSource.id,
      source: {
        kind: bestSource.platform,
        id: bestSource.id,
        name: bestSource.name,
        url: bestSource.url,
        paused: Boolean(bestSource.paused),
      },
      appTypeLabel: APP_TYPE_LABELS.declarative,
    }
  }

  function allAppDtos() {
    const result = []
    for (const builtin of builtins) {
      const dto = buildAppDto(builtin.id)
      if (dto) result.push(dto)
    }
    const remoteIds = new Set()
    for (const source of sources.sources) {
      for (const entry of catalogEntriesForSource(source)) remoteIds.add(`${source.id}\u0000${entry.id}`)
    }
    const seen = new Set(result.map(item => `${item.sourceId || 'builtin'}\u0000${item.id}`))
    for (const id of Object.keys(registry.installed)) {
      if (builtinMap.has(id)) continue
      const record = registry.installed[id]
      if (record.type !== 'declarative') continue
      const dto = buildAppDto(id)
      if (!dto) continue
      const key = `${dto.sourceId || 'builtin'}\u0000${dto.id}`
      if (seen.has(key)) continue
      seen.add(key)
      result.push(dto)
    }
    const remoteDtos = []
    for (const source of sources.sources) {
      for (const entry of catalogEntriesForSource(source)) {
        const key = `${source.id}\u0000${entry.id}`
        if (!remoteIds.has(key)) continue
        const dto = buildAppDto(entry.id, { sourceId: source.id })
        if (!dto) continue
        const seenKey = `${dto.sourceId || 'builtin'}\u0000${dto.id}`
        if (seen.has(seenKey) || dto.installed) continue
        seen.add(seenKey)
        remoteDtos.push(dto)
      }
    }
    remoteDtos.sort((left, right) => left.name.localeCompare(right.name, 'zh-CN'))
    return [...result, ...remoteDtos]
  }

  function findSourceAndEntry(appId, sourceId = null) {
    const matches = []
    for (const source of sources.sources) {
      if (sourceId && source.id !== sourceId) continue
      const entries = source.entries.filter(entry => entry.id === appId && !isRevoked(entry, source.revocations || []))
      if (!entries.length) continue
      const entry = selectBestEntry(entries) || entries.slice().sort((a, b) => compareSemver(b.version, a.version))[0]
      if (entry) matches.push({ source, entry })
    }
    if (!matches.length) return null
    if (sourceId) return matches[0]
    matches.sort((left, right) => compareSemver(right.entry.version, left.entry.version))
    return matches[0]
  }

  function bundleDirFor(record) {
    return path.join(appsDir, record.localId, record.version)
  }

  async function writeBundle(record, pkg) {
    const finalDir = bundleDirFor(record)
    await mkdir(path.dirname(finalDir), { recursive: true, mode: 0o700 })
    const stage = path.join(appsDir, `.${record.localId}.${record.version}.${randomUUID()}.tmp`)
    try {
      await mkdir(stage, { recursive: true, mode: 0o700 })
      for (const [name, buffer] of pkg.files.entries()) {
        const target = path.join(stage, name)
        if (path.dirname(target) !== stage) throw managerError('声明包文件路径越界', 400, 'INVALID_PATH')
        await writeFile(target, buffer, { mode: 0o600 })
      }
      await rm(finalDir, { recursive: true, force: true })
      await mkdir(path.dirname(finalDir), { recursive: true, mode: 0o700 })
      await rename(stage, finalDir)
    } catch (error) {
      await rm(stage, { recursive: true, force: true }).catch(() => {})
      throw error
    }
    return finalDir
  }

  async function readDeclarativeView(record) {
    const dir = bundleDirFor(record)
    const [manifestText, viewText] = await Promise.all([
      readFile(path.join(dir, 'app.json'), 'utf8'),
      readFile(path.join(dir, 'view.json'), 'utf8'),
    ])
    const manifest = JSON.parse(manifestText)
    const view = validateView(JSON.parse(viewText), manifest)
    return { manifest, view }
  }

  async function snapshotApps() {
    const apps = allAppDtos()
    return {
      schemaVersion: 1,
      revision: registry.revision,
      repairRequired,
      repairMessage: repairRequired ? repairMessage : null,
      initialized: registry.initialized,
      specVersion: APP_SPEC_VERSION,
      apps,
      sources: sources.sources.map(sourceDto),
      installedCount: apps.filter(item => item.installed).length,
      updatesCount: apps.filter(item => item.updateAvailable).length,
    }
  }

  function findInstalled(appId) {
    const record = registry.installed[appId]
    if (!record) throw managerError('应用未安装', 404, 'APP_NOT_INSTALLED')
    return record
  }

  async function installRemote(appId, body, updating = false) {
    const record = registry.installed[appId] || null
    if (record && !updating) throw managerError('应用已安装', 409, 'APP_ALREADY_INSTALLED')
    if (!record && updating) throw managerError('应用未安装', 404, 'APP_NOT_INSTALLED')
    const match = findSourceAndEntry(appId, body.sourceId || (record?.sourceId ?? null))
    if (!match) throw managerError('应用源中没有该应用', 404, 'APP_NOT_FOUND')
    const { source, entry } = match
    if (entry.type !== 'declarative') {
      throw managerError('该应用为飞牛安装包，请通过应用列表由飞牛应用中心安装', 400, 'EXTERNAL_APP_INSTALL')
    }
    if (source.paused) throw managerError('应用源已暂停，无法下载', 409, 'SOURCE_PAUSED')
    if (body.version && body.version !== entry.version) throw managerError('应用版本已变化，请刷新后重试', 409, 'VERSION_CHANGED')
    if (updating && compareSemver(entry.version, record.version) <= 0) {
      throw managerError('当前已是最新版本', 409, 'ALREADY_LATEST')
    }
    const pkg = await fetchDeclarativePackage(sourceSnapshotFromRecord(source), entry, { fetchImpl, timeoutMs })
    if (pkg.manifest.id !== appId) throw managerError('声明包应用 ID 不匹配', 400, 'APP_ID_MISMATCH')
    if (!record) {
      if (pkg.manifest.permissions.length && body.acceptPermissions !== true) {
        const error = managerError(`安装「${pkg.manifest.name}」前请确认应用申请的权限`, 409, 'PERMISSIONS_REVIEW_REQUIRED')
        error.details = { stage: 'install', permissions: pkg.manifest.permissions }
        throw error
      }
    } else {
      const oldCapabilities = new Set((record.manifest?.permissions || []).map(item => item.capability))
      const added = pkg.manifest.permissions.filter(item => !oldCapabilities.has(item.capability))
      const reviewed = new Set(Array.isArray(body.reviewedPermissions) ? body.reviewedPermissions : [])
      const missing = added.filter(item => !reviewed.has(item.capability))
      if (body.acceptPermissions !== true || missing.length) {
        const error = managerError(
          added.length
            ? `更新新增权限：${added.map(item => item.capability).join('、')}，请重新确认`
            : '请先确认应用申请的权限',
          added.length ? 409 : 400,
          added.length ? 'PERMISSIONS_REVIEW_REQUIRED' : 'PERMISSIONS_REQUIRED',
        )
        error.details = { stage: 'update', permissions: pkg.manifest.permissions, addedPermissions: added }
        throw error
      }
    }
    const nextRecord = {
      id: appId,
      version: pkg.manifest.version,
      type: 'declarative',
      sourceId: source.id,
      publisherId: pkg.manifest.publisherId,
      publisherName: source.name,
      localId: localIdFor(appId),
      installedAt: record?.installedAt || new Date(now()).toISOString(),
      updatedAt: new Date(now()).toISOString(),
      manifest: copyManifest(pkg.manifest),
      manifestSha256: pkg.manifestSha256,
      sourceMeta: {
        platform: source.platform,
        name: source.name,
        url: source.url,
        publisherName: source.name,
      },
      grants: {
        acceptedAt: new Date(now()).toISOString(),
        capabilities: pkg.manifest.permissions.map(item => item.capability),
        revision: 1,
      },
    }
    await writeBundle(nextRecord, pkg)
    const nextInstalled = { ...registry.installed, [appId]: nextRecord }
    const nextOrder = record ? [...registry.order] : [...registry.order, appId]
    try {
      await commitRegistry({
        installed: nextInstalled,
        order: nextOrder,
        preferences: registry.preferences,
      })
    } catch (error) {
      await rm(path.join(appsDir, nextRecord.localId, nextRecord.version), { recursive: true, force: true }).catch(() => {})
      throw error
    }
    if (record && record.version !== nextRecord.version) {
      await rm(path.join(appsDir, record.localId, record.version), { recursive: true, force: true }).catch(() => {})
    }
    if (lifecycle.afterInstall) await lifecycle.afterInstall(appId, nextRecord)
    return buildAppDto(appId, { sourceId: source.id })
  }

  async function previewSource(body) {
    if (!body || typeof body !== 'object' || typeof body.url !== 'string') throw managerError('请输入仓库地址', 400, 'INVALID_REPO_URL')
    const parsed = parseRepoUrl(body.url)
    if (body.branch && !/^[A-Za-z0-9._-]{1,80}$/.test(body.branch)) throw managerError('分支名称无效', 400, 'INVALID_BRANCH')
    if (body.dir !== undefined) {
      if (body.dir === '' || body.dir === null) parsed.dir = ''
      else {
        const dir = safeRelativePath(body.dir)
        if (!dir) throw managerError('目录路径无效', 400, 'INVALID_DIR')
        parsed.dir = dir
      }
    }
    if (body.branch) parsed.branch = body.branch
    const snapshot = await fetchSourceSnapshot(parsed, {
      fetchImpl,
      timeoutMs,
      now: now(),
      expectedFingerprint: body.fingerprint,
      mirrorBases: mirrorBasesForParsed(parsed),
    })
    const entries = snapshot.index.entries
      .filter(entry => !isRevoked(entry, snapshot.index.revocations))
      .map(entry => ({
        id: entry.id,
        name: entry.name,
        summary: entry.summary,
        publisherId: entry.publisherId,
        version: entry.version,
        channel: entry.channel,
        type: entry.type,
        ...(entry.type === 'external' ? { appname: entry.appname, kind: entry.kind, privilege: entry.privilege } : {}),
      }))
    return {
      id: snapshot.id,
      url: snapshot.url,
      platform: snapshot.parsed.platform,
      owner: snapshot.parsed.owner,
      repo: snapshot.parsed.repo,
      branch: snapshot.parsed.branch,
      dir: snapshot.parsed.dir,
      sourceId: snapshot.descriptor.sourceId,
      name: snapshot.descriptor.name,
      fingerprint: snapshot.fingerprint,
      keyIds: snapshot.descriptor.signingKeys.map(key => key.keyId),
      sequence: snapshot.index.sequence,
      issuedAt: snapshot.index.issuedAt,
      expiresAt: snapshot.index.expiresAt,
      entriesCount: entries.length,
      entries: entries.slice(0, 50),
      alreadyAdded: sources.sources.some(source => source.id === snapshot.id),
    }
  }

  const manager = {
    async snapshot() {
      return snapshotApps()
    },
    async navigation() {
      const installedIds = registry.order.filter(id => registry.installed[id])
      return installedIds.map(id => {
        const record = registry.installed[id]
        const builtin = builtinMap.get(id)
        if (builtin) {
          return {
            id,
            name: builtin.name,
            summary: builtin.summary,
            icon: builtin.icon,
            category: builtin.category,
            type: 'bundled',
            version: record.version,
            viewId: `builtin:${builtin.entry.view}`,
            builtinView: builtin.entry.view,
          }
        }
        const manifest = record.manifest || {}
        return {
          id,
          name: manifest.name || id,
          summary: manifest.summary || '',
          icon: manifest.menu?.icon ? 'icon.png' : '◈',
          iconUrl: manifest.menu?.icon ? `api/apps/${encodeURIComponent(id)}/icon` : null,
          category: manifest.menu?.category || 'other',
          type: record.type,
          version: record.version,
          viewId: `app/${id}`,
          builtinView: null,
        }
      })
    },
    enabledToolIds() {
      const tools = []
      const map = new Map(builtins.map(item => [item.id, item.entry?.view]))
      for (const tool of ['mappings', 'scan', 'netdiag', 'monitor', 'storage']) {
        const entry = [...map.entries()].find(([, view]) => view === tool)
        if (entry && registry.installed[entry[0]]) tools.push(tool)
      }
      return tools
    },
    isInstalled(appId) {
      return Boolean(registry.installed[appId]) && !removing.has(appId)
    },
    async getDetail(appId) {
      assertUsable()
      const record = findInstalled(appId)
      const builtin = builtinMap.get(appId)
      if (builtin) {
        return {
          app: buildAppDto(appId),
          manifest: {
            ...copyManifest({
              ...builtin,
              license: 'Apache-2.0',
              compatibility: { shell: `>=${APP_SPEC_VERSION} <2.0.0`, api: 1, platforms: ['any'] },
              runtime: builtin.runtime,
              data: { schemaVersion: 1, retention: 'keep' },
              requires: [],
              optional: [],
            }),
          },
          view: null,
          grants: { capabilities: builtin.permissions.map(item => item.capability), revision: 1 },
        }
      }
      const bundle = await readDeclarativeView(record)
      return {
        app: buildAppDto(appId, { sourceId: record.sourceId }),
        manifest: record.manifest,
        view: bundle.view,
        grants: record.grants || { capabilities: [], revision: 1 },
      }
    },
    async getIcon(appId) {
      const record = registry.installed[appId]
      if (!record || record.type !== 'declarative') throw managerError('图标不存在', 404, 'ICON_NOT_FOUND')
      const file = path.join(bundleDirFor(record), 'icon.png')
      try {
        const info = await stat(file)
        if (!info.isFile() || info.size > 1024 * 1024) throw new Error('bad icon')
        return await readFile(file)
      } catch {
        throw managerError('图标不存在', 404, 'ICON_NOT_FOUND')
      }
    },
    async install(appId, body = {}) {
      return serial(async () => {
        assertUsable()
        if (!isSafeId(appId)) throw managerError('应用 ID 无效', 400, 'INVALID_APP_ID')
        if (registry.installed[appId]) throw managerError('应用已安装', 409, 'APP_ALREADY_INSTALLED')
        const builtin = builtinMap.get(appId)
        if (builtin) {
          const record = {
            id: appId,
            version: builtin.version,
            type: 'bundled',
            sourceId: 'builtin',
            publisherId: builtin.publisherId,
            publisherName: builtin.publisherName,
            installedAt: new Date(now()).toISOString(),
          }
          await commitRegistry({
            installed: { ...registry.installed, [appId]: record },
            order: [...registry.order, appId],
            preferences: registry.preferences,
          })
          if (lifecycle.afterInstall) await lifecycle.afterInstall(appId, record)
          return buildAppDto(appId)
        }
        return installRemote(appId, body, false)
      })
    },
    async update(appId, body = {}) {
      return serial(async () => {
        assertUsable()
        const record = findInstalled(appId)
        if (record.type !== 'declarative') throw managerError('随包应用随主程序升级', 400, 'UPDATE_VIA_SHELL')
        return installRemote(appId, body, true)
      })
    },
    async uninstall(appId) {
      return serial(async () => {
        assertUsable()
        const record = findInstalled(appId)
        removing.add(appId)
        try {
          if (lifecycle.beforeUninstall) await lifecycle.beforeUninstall(appId, record)
          const installed = { ...registry.installed }
          delete installed[appId]
          await commitRegistry({
            installed,
            order: registry.order.filter(id => id !== appId),
            preferences: registry.preferences,
          })
          removing.delete(appId)
          if (record.type === 'declarative' && record.localId) {
            await rm(path.join(appsDir, record.localId), { recursive: true, force: true }).catch(() => {})
          }
          if (lifecycle.afterUninstall) await lifecycle.afterUninstall(appId, record)
          const resourceState = lifecycle.getResourceState ? await lifecycle.getResourceState(appId, record) : { backgroundTasks: 0 }
          return {
            appId,
            name: builtinMap.get(appId)?.name || record.manifest?.name || appId,
            uninstalled: true,
            resources: resourceState,
          }
        } catch (error) {
          removing.delete(appId)
          throw error
        }
      })
    },
    async runAction(appId, actionId, body = {}) {
      assertUsable()
      const record = findInstalled(appId)
      if (record.type !== 'declarative') throw managerError('该应用不支持声明式动作', 400, 'UNSUPPORTED_ACTION')
      const bundle = await readDeclarativeView(record)
      const action = bundle.view.actions.find(item => item.id === actionId)
      if (!action) throw managerError('动作不存在', 404, 'ACTION_NOT_FOUND')
      const declared = record.manifest.permissions.some(item => item.capability === action.capability)
      const granted = (record.grants?.capabilities || []).includes(action.capability)
      if (!declared || !granted) throw managerError('应用未获得该权限', 403, 'PERMISSION_DENIED')
      const executor = CAPABILITY_EXECUTORS[action.capability]
      if (!executor) throw managerError('能力不可用', 403, 'CAPABILITY_UNAVAILABLE')
      const result = await executor({ appId, record, action, body: body || {} })
      const fields = DECLARATIVE_CAPABILITIES[action.capability] || []
      const filtered = {}
      for (const field of fields) {
        if (Object.hasOwn(result || {}, field)) filtered[field] = result[field]
      }
      return { actionId, capability: action.capability, data: filtered }
    },
    async previewSource(body) {
      return previewSource(body || {})
    },
    async fetchExternalCatalogPackage(sourceId, appId, { platform = process.arch === 'arm64' ? 'arm' : 'x86' } = {}) {
      assertUsable()
      if (typeof sourceId !== 'string' || !sourceId) throw managerError('应用源 ID 无效', 400, 'INVALID_SOURCE_ID')
      if (!isSafeId(appId)) throw managerError('应用 ID 无效', 400, 'INVALID_APP_ID')
      const source = sources.sources.find(item => item.id === sourceId)
      if (!source) throw managerError('应用源不存在', 404, 'SOURCE_NOT_FOUND')
      if (source.paused) throw managerError('应用源已暂停，无法下载', 409, 'SOURCE_PAUSED')
      const entries = source.entries.filter(entry => entry.id === appId && entry.type === 'external' && !isRevoked(entry, source.revocations || []))
      if (!entries.length) throw managerError('应用源中没有该飞牛安装包应用', 404, 'APP_NOT_FOUND')
      const entry = selectBestEntry(entries) || entries.slice().sort((a, b) => compareSemver(b.version, a.version))[0]
      const pkg = await fetchExternalPackage(sourceSnapshotFromRecord(source), entry, { fetchImpl, timeoutMs, platform })
      return {
        ...pkg,
        entry,
        source: sourceDto(source),
      }
    },
    async addSource(body = {}) {
      return serial(async () => {
        assertUsable()
        if (typeof body.url !== 'string') throw managerError('请输入仓库地址', 400, 'INVALID_REPO_URL')
        const preview = await previewSource({ ...body })
        if (body.fingerprint && body.fingerprint !== preview.fingerprint) {
          throw managerError('应用源在确认前发生变化，请重新预览', 409, 'SOURCE_CHANGED')
        }
        if (sources.sources.some(source => source.id === preview.id)) {
          throw managerError('该应用源已添加', 409, 'SOURCE_EXISTS')
        }
        // Re-fetch is intentionally avoided: preview already verified with the
        // optional expected fingerprint supplied by the confirmation dialog.
        const snapshot = await fetchSourceSnapshot({
          platform: preview.platform,
          owner: preview.owner,
          repo: preview.repo,
          branch: preview.branch,
          dir: preview.dir,
          pageUrl: preview.url,
        }, {
          fetchImpl,
          timeoutMs,
          now: now(),
          expectedFingerprint: preview.fingerprint,
          mirrorBases: mirrorBasesForParsed({
            platform: preview.platform,
            owner: preview.owner,
            repo: preview.repo,
          }),
        })
        const record = {
          id: snapshot.id,
          platform: snapshot.parsed.platform,
          owner: snapshot.parsed.owner,
          repo: snapshot.parsed.repo,
          branch: snapshot.parsed.branch,
          dir: snapshot.parsed.dir,
          url: snapshot.url,
          rawBase: snapshot.rawBase,
          mirrorBases: Array.isArray(snapshot.mirrorBases) ? snapshot.mirrorBases : [],
          sourceId: snapshot.descriptor.sourceId,
          name: snapshot.descriptor.name,
          fingerprint: snapshot.fingerprint,
          descriptor: snapshot.descriptor,
          entries: snapshot.index.entries,
          revocations: snapshot.index.revocations,
          sequence: snapshot.index.sequence,
          issuedAt: snapshot.index.issuedAt,
          expiresAt: snapshot.index.expiresAt,
          indexSha256: snapshot.indexSha256,
          lastRefreshAt: new Date(now()).toISOString(),
          lastError: null,
          paused: false,
        }
        await commitSources([...sources.sources, record])
        return sourceDto(record)
      })
    },
    async refreshSource(id) {
      return serial(async () => {
        assertUsable()
        const index = sources.sources.findIndex(source => source.id === id)
        if (index < 0) throw managerError('应用源不存在', 404, 'SOURCE_NOT_FOUND')
        const current = sources.sources[index]
        if (current.paused) throw managerError('应用源已暂停，不会联网刷新', 409, 'SOURCE_PAUSED')
        try {
          const snapshot = await fetchSourceSnapshot({
            platform: current.platform,
            owner: current.owner,
            repo: current.repo,
            branch: current.branch,
            dir: current.dir,
            pageUrl: current.url,
          }, {
            fetchImpl,
            timeoutMs,
            now: now(),
            expectedFingerprint: current.fingerprint,
            mirrorBases: mirrorBasesForSource(current),
          })
          if (snapshot.index.sequence < current.sequence) throw managerError('应用源索引序号回退，已拒绝', 409, 'INDEX_REPLAY')
          if (snapshot.index.sequence === current.sequence && snapshot.indexSha256 !== current.indexSha256) {
            throw managerError('同一序号的索引内容发生变化，已拒绝', 409, 'INDEX_CONFLICT')
          }
          const next = {
            ...current,
            rawBase: snapshot.rawBase,
            mirrorBases: Array.isArray(snapshot.mirrorBases) ? snapshot.mirrorBases : (current.mirrorBases || []),
            sourceId: snapshot.descriptor.sourceId,
            name: snapshot.descriptor.name,
            descriptor: snapshot.descriptor,
            entries: snapshot.index.entries,
            revocations: snapshot.index.revocations,
            sequence: snapshot.index.sequence,
            issuedAt: snapshot.index.issuedAt,
            expiresAt: snapshot.index.expiresAt,
            indexSha256: snapshot.indexSha256,
            lastRefreshAt: new Date(now()).toISOString(),
            lastError: null,
          }
          const nextSources = [...sources.sources]
          nextSources[index] = next
          await commitSources(nextSources)
          return sourceDto(next)
        } catch (error) {
          const message = String(error.message || '刷新失败').slice(0, 240)
          const nextSources = [...sources.sources]
          nextSources[index] = { ...current, lastError: message }
          await commitSources(nextSources).catch(() => {})
          throw error
        }
      })
    },
    async refreshAllSources() {
      const outcomes = []
      for (const source of [...sources.sources]) {
        if (source.paused) {
          outcomes.push({ id: source.id, ok: true, skipped: true, paused: true })
          continue
        }
        try {
          await manager.refreshSource(source.id)
          outcomes.push({ id: source.id, ok: true })
        } catch (error) {
          outcomes.push({ id: source.id, ok: false, error: error.message || '刷新失败' })
        }
      }
      return { outcomes }
    },
    async patchSource(id, body = {}) {
      return serial(async () => {
        assertUsable()
        const index = sources.sources.findIndex(source => source.id === id)
        if (index < 0) throw managerError('应用源不存在', 404, 'SOURCE_NOT_FOUND')
        if (Object.hasOwn(body, 'paused') && typeof body.paused !== 'boolean') {
          throw managerError('paused 必须是布尔值', 400, 'INVALID_PATCH')
        }
        for (const key of Object.keys(body)) {
          if (key !== 'paused') throw managerError(`不支持修改字段 ${key}`, 400, 'INVALID_PATCH')
        }
        const next = { ...sources.sources[index] }
        if (Object.hasOwn(body, 'paused')) next.paused = body.paused
        const nextSources = [...sources.sources]
        nextSources[index] = next
        await commitSources(nextSources)
        return sourceDto(next)
      })
    },
    async removeSource(id) {
      return serial(async () => {
        assertUsable()
        const current = sources.sources.find(source => source.id === id)
        if (!current) throw managerError('应用源不存在', 404, 'SOURCE_NOT_FOUND')
        const retained = Object.values(registry.installed)
          .filter(record => record.type === 'declarative' && record.sourceId === id)
          .map(record => record.id)
        await commitSources(sources.sources.filter(source => source.id !== id))
        return { removed: true, source: sourceDto(current), installedRetained: retained }
      })
    },
    async checkAppUpdates() {
      const apps = allAppDtos().filter(app => app.installed && app.updateAvailable)
      return {
        currentVersion: appVersion,
        checkedAt: new Date(now()).toISOString(),
        updates: apps.map(app => ({
          id: app.id,
          name: app.name,
          installedVersion: app.installedVersion,
          latestVersion: app.latestVersion,
          sourceId: app.sourceId,
        })),
      }
    },
    async repair(body = {}) {
      if (body.confirm !== REPAIR_CONFIRM_TEXT) throw managerError('请输入确认文本以重置应用注册表', 400, 'CONFIRM_REQUIRED')
      const fresh = freshRegistry()
      await writeJsonAtomic(registryFile, fresh)
      registry = fresh
      const emptySources = { schemaVersion: 1, sources: [] }
      await writeJsonAtomic(sourcesFile, emptySources)
      sources = emptySources
      repairRequired = false
      repairMessage = ''
      return snapshotApps()
    },
    /**
     * Test hook and repair helper.
     */
    async getSourceRecord(id) {
      return sources.sources.find(source => source.id === id) || null
    },
    async getRegistry() {
      return registry
    },
    get revision() {
      return registry.revision
    },
    get dataFiles() {
      return { registryFile, sourcesFile, appsDir }
    },
  }
  return manager
}

export { REPAIR_CONFIRM_TEXT }
