import http from 'node:http'
import { createHash } from 'node:crypto'
import https from 'node:https'
import net from 'node:net'
import { chmod, lstat, mkdir, readdir, readFile, stat, unlink, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { PortStore } from './lib/config.mjs'
import { proxyHttp, proxyUpgrade } from './lib/proxy.mjs'
import { formatHost, lanAddressContext, requestOrigin } from './lib/address.mjs'
import { classifyOwner, classifyReachability, summarize } from './lib/scan.mjs'
import { STATIC_CSP, isStaticFile, staticCacheControl, staticMime, staticNameForPath } from './lib/assets.mjs'
import { writeSettingsFile } from './lib/tool-settings.mjs'
import { createNetdiagService } from './lib/netdiag-service.mjs'
import { createMonitorService } from './lib/monitor-service.mjs'
import { createStorageService } from './lib/storage-service.mjs'
import { createAppManager } from './lib/app-manager.mjs'
import { parseRepoUrl, rawBaseFor } from './lib/app-sources.mjs'
import { createUpdateChecker, resolveAboutInfo, sanitizeEdition } from './lib/version-check.mjs'
import { currentPlatform } from './lib/edition.mjs'
import { stageUpdatePackage } from './lib/update-installer.mjs'
import { EXTERNAL_FPK_MAX_BYTES, inspectExternalPackage } from './lib/external-fpk.mjs'
import { createStoreModeGate, parseStoreModeEnv, storeModeUrlsFromEnv } from './lib/store-mode.mjs'
import { loadUiPreferences, saveUiPreferences, validatePreferences } from './lib/ui-preferences.mjs'

const ROOT = path.dirname(fileURLToPath(import.meta.url))
const UI_ROOT = path.join(ROOT, '..', 'ui')
const PREFIX = process.env.GATEWAY_PREFIX || '/app/fn-port-relay'
const SOCKET_PATH = process.env.PORT_RELAY_SOCKET || '/var/apps/fn-port-relay/target/app.sock'
const CONFIG_FILE = process.env.PORT_RELAY_CONFIG || '/var/apps/fn-port-relay/var/ports.json'
const SETTINGS_FILE = process.env.PORT_RELAY_SETTINGS || path.join(path.dirname(CONFIG_FILE), 'settings.json')
const PID_FILE = process.env.PORT_RELAY_PID_FILE || ''
const SCAN_DIR = process.env.PORT_RELAY_SCANNER_DIR || path.dirname(CONFIG_FILE)
const SCAN_DATA_FILE = process.env.PORT_RELAY_SCANNER_DATA || path.join(SCAN_DIR, 'scanner_data.json')
const SCAN_TRIGGER_FILE = process.env.PORT_RELAY_SCANNER_TRIGGER || path.join(SCAN_DIR, 'scanner_trigger')
const APP_REGISTRY_FILE = process.env.PORT_RELAY_APP_REGISTRY || path.join(SCAN_DIR, 'apps.json')
const APP_SOURCES_FILE = process.env.PORT_RELAY_APP_SOURCES || path.join(SCAN_DIR, 'apps_sources.json')
const APPS_DIR = process.env.PORT_RELAY_APPS_DIR || path.join(SCAN_DIR, 'apps')
const EXTERNAL_FPK_DIR = process.env.PORT_RELAY_EXTERNAL_FPK_DIR || path.join(SCAN_DIR, 'external')
const EXTERNAL_FPK_MAX = Number(process.env.PORT_RELAY_EXTERNAL_FPK_MAX_BYTES) > 0 ? Number(process.env.PORT_RELAY_EXTERNAL_FPK_MAX_BYTES) : EXTERNAL_FPK_MAX_BYTES
const UI_PREFERENCES_FILE = process.env.PORT_RELAY_UI_PREFERENCES || path.join(SCAN_DIR, 'ui_preferences.json')
const UI_ICONS_DIR = process.env.PORT_RELAY_UI_ICONS || path.join(SCAN_DIR, 'ui_icons')
const UI_ICON_MAX_BYTES = 256 * 1024
const UI_ICON_MIME = Object.freeze({ 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp' })
const APP_VERSION = process.env.TRIM_APPVER || '5.3.1'
const aboutInfo = resolveAboutInfo({ version: APP_VERSION })
const IS_ADVANCED = aboutInfo.edition === 'advanced'
const SCAN_TRIGGER_TIMEOUT_MS = 8_000
const PROBE_TIMEOUT_MS = 700
const store = await new PortStore(CONFIG_FILE).init()
const TOOL_APP_IDS = Object.freeze({
  mappings: 'fn.toolbox.mappings',
  scan: 'fn.toolbox.scan',
  netdiag: 'fn.toolbox.netdiag',
  monitor: 'fn.toolbox.monitor',
  storage: 'fn.toolbox.storage',
})
const STORE_MINIMAL_APP_IDS = new Set([TOOL_APP_IDS.netdiag, TOOL_APP_IDS.monitor])
const APP_NAMES = Object.freeze({
  'fn.toolbox.mappings': '端口映射',
  'fn.toolbox.scan': '端口扫描',
  'fn.toolbox.netdiag': '网络诊断',
  'fn.toolbox.monitor': '系统监控',
  'fn.toolbox.storage': '存储空间',
})
let settings = { portOpenMode: 'domain' }
let settingsQueue = Promise.resolve()
let appManager = null
let monitorService = null
let storageService = null

async function loadSettings() {
  try {
    const parsed = JSON.parse(await readFile(SETTINGS_FILE, 'utf8'))
    settings = { portOpenMode: ['ip', 'domain'].includes(parsed?.portOpenMode) ? parsed.portOpenMode : 'domain' }
  } catch {
    // Default settings apply when the file is missing or invalid.
  }
}

function settingsSnapshot() {
  return {
    portOpenMode: settings.portOpenMode,
    enabledTools: appManager ? appManager.enabledToolIds() : [],
    appRevision: appManager ? appManager.revision : null,
  }
}

function updateSettings(body) {
  const run = settingsQueue.then(async () => {
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      const error = new Error('设置内容必须是对象。')
      error.status = 400
      throw error
    }
    for (const key of Object.keys(body)) {
      if (!['portOpenMode'].includes(key)) {
        const error = new Error(key === 'enabledTools' ? '请通过应用列表安装或卸载应用。' : `不支持修改设置字段 ${key}`)
        error.status = 400
        error.code = key === 'enabledTools' ? 'USE_APP_LIST' : 'INVALID_SETTINGS'
        throw error
      }
    }
    const next = { portOpenMode: settings.portOpenMode }
    if (Object.hasOwn(body, 'portOpenMode')) {
      if (!['ip', 'domain'].includes(body.portOpenMode)) {
        const error = new Error('点击端口默认打开方式只能是 ip 或 domain。')
        error.status = 400
        error.code = 'INVALID_PORT_OPEN_MODE'
        throw error
      }
      next.portOpenMode = body.portOpenMode
    }
    try {
      await writeSettingsFile(SETTINGS_FILE, next)
    } catch (error) {
      if (!error.status) error.status = 500
      throw error
    }
    settings = next
    return settingsSnapshot()
  })
  settingsQueue = run.catch(() => {})
  return run
}

await loadSettings()

function json(res, status, data) {
  const body = JSON.stringify(data)
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(body),
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
  })
  res.end(body)
}

function isAdmin(req) {
  const devAdmin = process.env.PORT_RELAY_DEV_ADMIN === '1' && Boolean(process.env.PORT_RELAY_TCP_PORT)
  if (devAdmin) return true
  const uid = String(req.headers['x-trim-userid'] || '').trim()
  return uid.length > 0 && String(req.headers['x-trim-isadmin'] || '').toLowerCase() === 'true'
}

function requireAdmin(req, res) {
  if (isAdmin(req)) return true
  json(res, 403, { error: '仅飞牛管理员可以管理端口映射。' })
  return false
}

function requireAdvanced(req, res, appId) {
  if (IS_ADVANCED) return true
  json(res, 403, {
    error: storeMode.isReviewMode() ? '当前版本不支持该功能。' : `${appId} 需要高级版权限，请在“在线检测更新”中选择高级版并确认升级。`,
    code: 'ADVANCED_REQUIRED',
    feature: appId,
  })
  return false
}

function requireAppInstalled(req, res, appId) {
  if (appManager.isInstalled(appId)) return true
  json(res, 409, {
    error: `应用「${APP_NAMES[appId] || appId}」未安装，请先到应用列表安装。`,
    code: 'APP_NOT_INSTALLED',
    appId,
  })
  return false
}

function portDto(item, req, context = lanAddressContext({ req })) {
  const relayPath = `/p/${item.port}/`
  const origin = requestOrigin(req, context.lanOrigin)
  let host = ''
  try {
    host = new URL(origin).hostname.replace(/^\[|\]$/g, '')
  } catch {
    host = ''
  }
  const openUrl = net.isIP(host) || host === 'localhost'
    ? `${item.protocol}://${formatHost(host)}:${item.port}/`
    : `${origin}${PREFIX}${relayPath}`
  return {
    ...item,
    relayPath,
    relayUrl: `${origin}${PREFIX}${relayPath}`,
    lanUrl: `${context.lanOrigin}${PREFIX}${relayPath}`,
    serviceUrl: `${item.protocol}://${formatHost(context.ip)}:${item.port}/`,
    openUrl,
  }
}

function validateIconDisplay(key, display) {
  if (display === undefined) return {}
  const item = validatePreferences({ apps: { [key]: display } }).apps[key] || {}
  return Object.fromEntries(['overview', 'menu', 'showIcon', 'metrics']
    .filter(field => Object.hasOwn(item, field)).map(field => [field, item[field]]))
}

async function bodyJson(req, maxBytes = 32 * 1024) {
  if (!String(req.headers['content-type'] || '').toLowerCase().startsWith('application/json')) {
    const error = new Error('请求必须使用 JSON')
    error.status = 415
    throw error
  }
  let text = ''
  for await (const chunk of req) {
    text += chunk
    if (Buffer.byteLength(text) > maxBytes) {
      const error = new Error('请求体过大')
      error.status = 413
      throw error
    }
  }
  try {
    return text ? JSON.parse(text) : {}
  } catch {
    const error = new Error('JSON 格式无效')
    error.status = 400
    throw error
  }
}

async function bodyBuffer(req, maxBytes) {
  const chunks = []
  let total = 0
  for await (const chunk of req) {
    total += chunk.length
    if (total > maxBytes) {
      const error = new Error(`请求体超过大小限制（最大 ${Math.floor(maxBytes / (1024 * 1024))} MiB）`)
      error.status = 413
      error.code = 'REQUEST_TOO_LARGE'
      throw error
    }
    chunks.push(chunk)
  }
  return Buffer.concat(chunks, total)
}

async function cleanupExternalFpkFiles() {
  let names = []
  try {
    names = await readdir(EXTERNAL_FPK_DIR)
  } catch (error) {
    if (error?.code === 'ENOENT') return 0
    throw error
  }
  let removed = 0
  for (const name of names) {
    if (!name.endsWith('.fpk')) continue
    await unlink(path.join(EXTERNAL_FPK_DIR, name)).catch(() => {})
    removed += 1
  }
  return removed
}

async function stageExternalFpkBuffer(buffer) {
  const staged = inspectExternalPackage(buffer, { platform: currentPlatform(), maxBytes: EXTERNAL_FPK_MAX })
  await mkdir(EXTERNAL_FPK_DIR, { recursive: true, mode: 0o700 })
  await cleanupExternalFpkFiles()
  const filePath = path.join(EXTERNAL_FPK_DIR, staged.fileName)
  await writeFile(filePath, buffer, { mode: 0o600 })
  return { ...staged, path: filePath, stagedAt: new Date().toISOString() }
}

function mutationAllowed(req, res) {
  if (req.headers['x-requested-with'] !== 'fetch') {
    json(res, 403, { error: '写操作必须从管理页发起。' })
    return false
  }
  return true
}

async function staticFile(res, name) {
  if (!isStaticFile(name)) return false
  const file = path.join(UI_ROOT, name)
  const data = await readFile(file)
  res.writeHead(200, {
    'content-type': staticMime(name),
    'content-length': data.length,
    'cache-control': staticCacheControl(name),
    'content-security-policy': STATIC_CSP,
    'x-content-type-options': 'nosniff',
  })
  res.end(data)
  return true
}

function tcpCheck(port, timeout = 800) {
  return new Promise(resolve => {
    const socket = net.connect({ host: '127.0.0.1', port })
    let settled = false
    const finish = online => {
      if (settled) return
      settled = true
      socket.destroy()
      resolve(online)
    }
    socket.setTimeout(timeout, () => finish(false))
    socket.once('connect', () => finish(true))
    socket.once('error', () => finish(false))
  })
}

const netdiagService = await createNetdiagService({
  store,
  stateFile: process.env.PORT_RELAY_NETDIAG_FILE || path.join(SCAN_DIR, 'netdiag.json'),
  requestFile: process.env.PORT_RELAY_DIAG_REQUEST || path.join(SCAN_DIR, 'netdiag_request.json'),
  resultFile: process.env.PORT_RELAY_DIAG_RESULT || path.join(SCAN_DIR, 'netdiag_result.json'),
  tcpCheck,
  workerEnabled: IS_ADVANCED,
})
const appLifecycle = {
  async afterInstall(appId) {
    if (appId === TOOL_APP_IDS.monitor && monitorService) await monitorService.setEnabled(true)
  },
  async beforeUninstall(appId) {
    if (appId === TOOL_APP_IDS.monitor && monitorService) {
      await monitorService.setEnabled(false)
      await monitorService.stop()
    } else if (appId === TOOL_APP_IDS.storage && storageService) {
      await storageService.stop()
    } else if (appId === TOOL_APP_IDS.netdiag) {
      await netdiagService.abort()
    } else if (appId === TOOL_APP_IDS.scan) {
      await unlink(SCAN_TRIGGER_FILE).catch(() => {})
    }
  },
  async getResourceState(appId) {
    if (appId === TOOL_APP_IDS.monitor) {
      const active = Boolean(monitorService?.state?.active)
      return { monitorActive: active, timers: active ? 1 : 0, backgroundTasks: active ? 1 : 0 }
    }
    if (appId === TOOL_APP_IDS.storage) {
      const active = Boolean(storageService?.state?.activeTask)
      return { storageActive: active, backgroundTasks: active ? 1 : 0 }
    }
    if (appId === TOOL_APP_IDS.netdiag) {
      return { diagnosticsBusy: Boolean(netdiagService.state?.busy), backgroundTasks: 0 }
    }
    return { backgroundTasks: 0 }
  },
}
async function getAppResources(appId) {
  return appLifecycle.getResourceState(appId)
}
const officialGithub = (() => { try { return parseRepoUrl(aboutInfo.repos.github) } catch { return null } })()
const officialGitee = (() => { try { const parsed = parseRepoUrl(aboutInfo.repos.gitee); return { ...parsed, branch: parsed.branch || 'main' } } catch { return null } })()
const officialMirrorBases = officialGitee ? [rawBaseFor(officialGitee, officialGitee.branch)] : []
const officialGithubRepo = officialGithub ? `${officialGithub.owner}/${officialGithub.repo}` : null
appManager = await createAppManager({
  registryFile: APP_REGISTRY_FILE,
  sourcesFile: APP_SOURCES_FILE,
  appsDir: APPS_DIR,
  appVersion: APP_VERSION,
  lifecycle: appLifecycle,
  officialMirrorBases,
  officialGithubRepo,
})
let storeModeUrls = storeModeUrlsFromEnv('')
try {
  storeModeUrls = storeModeUrlsFromEnv(process.env.TOOLBOX_STORE_MODE_URLS || '')
} catch {
  storeModeUrls = storeModeUrlsFromEnv('')
}
const storeMode = createStoreModeGate({
  cacheFile: process.env.PORT_RELAY_STORE_MODE_FILE || path.join(SCAN_DIR, 'store_mode.json'),
  urls: storeModeUrls,
  forcedMode: parseStoreModeEnv(process.env.TOOLBOX_STORE_MODE),
  defaultMode: parseStoreModeEnv(process.env.TOOLBOX_STORE_MODE_DEFAULT) ?? false,
})
storeMode.start()

let uiPreferences = await loadUiPreferences(UI_PREFERENCES_FILE)

monitorService = await createMonitorService({
  historyFile: process.env.PORT_RELAY_MONITOR_FILE || path.join(SCAN_DIR, 'monitor_history.json'),
  smartFile: process.env.PORT_RELAY_MONITOR_SMART_FILE || path.join(SCAN_DIR, 'monitor_smart.json'),
  requestFile: process.env.PORT_RELAY_MONITOR_REQUEST || path.join(SCAN_DIR, 'monitor_request.json'),
  resultFile: process.env.PORT_RELAY_MONITOR_RESULT || path.join(SCAN_DIR, 'monitor_result.json'),
  enabled: appManager.isInstalled(TOOL_APP_IDS.monitor),
  deps: IS_ADVANCED ? {} : {
    runSmartRequest: async () => {
      const error = new Error(storeMode.isReviewMode() ? '当前版本不支持该功能。' : '标准版不采集硬盘 SMART，升级高级版后可用')
      error.status = 403
      error.code = 'ADVANCED_REQUIRED'
      throw error
    },
  },
})
await monitorService.start()
storageService = await createStorageService({
  stateFile: process.env.PORT_RELAY_STORAGE_FILE || path.join(SCAN_DIR, 'storage.json'),
  requestFile: process.env.PORT_RELAY_STORAGE_REQUEST || path.join(SCAN_DIR, 'storage_request.json'),
  resultFile: process.env.PORT_RELAY_STORAGE_RESULT || path.join(SCAN_DIR, 'storage_result.json'),
  progressFile: process.env.PORT_RELAY_STORAGE_PROGRESS || path.join(SCAN_DIR, 'storage_progress.json'),
  cancelFile: process.env.PORT_RELAY_STORAGE_CANCEL || path.join(SCAN_DIR, 'storage_cancel.json'),
})
const updateChecker = createUpdateChecker({
  currentVersion: APP_VERSION,
  about: aboutInfo,
  fetchImpl: globalThis.fetch,
  timeoutMs: 12000,
})
let updatePrepareBusy = false
let externalStageBusy = false

function decodeTitle(value) {
  return String(value || '')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 80)
}

function probeService(port, protocol) {
  return new Promise(resolve => {
    const transport = protocol === 'https' ? https : http
    let settled = false
    const finish = value => {
      if (settled) return
      settled = true
      resolve(value)
    }
    const request = transport.request({
      hostname: '127.0.0.1',
      port,
      path: '/',
      method: 'GET',
      agent: false,
      timeout: PROBE_TIMEOUT_MS,
      headers: {
        accept: 'text/html,application/json;q=0.9,*/*;q=0.5',
        'user-agent': 'fn-port-relay-detect',
      },
      ...(protocol === 'https' ? { rejectUnauthorized: false } : {}),
    }, response => {
      const chunks = []
      let size = 0
      response.on('data', chunk => {
        if (size < 16384) {
          chunks.push(chunk)
          size += chunk.length
        }
      })
      response.on('end', () => {
        const contentType = String(response.headers['content-type'] || '').toLowerCase()
        let title = ''
        if (contentType.includes('text/html')) {
          const match = Buffer.concat(chunks).toString('utf8').match(/<title[^>]*>([\s\S]*?)<\/title>/i)
          if (match) title = decodeTitle(match[1])
        }
        finish({ protocol, status: response.statusCode || 0, title })
      })
      response.on('error', () => finish(null))
    })
    request.on('timeout', () => {
      request.destroy()
      finish(null)
    })
    request.on('error', () => finish(null))
    request.end()
  })
}

async function probeScanPort(port) {
  const httpResult = await probeService(port, 'http')
  if (httpResult && httpResult.status === 200) {
    return { is_web: true, protocol: 'http', status: httpResult.status, title: httpResult.title }
  }
  const httpsResult = await probeService(port, 'https')
  if (httpsResult && httpsResult.status === 200) {
    return { is_web: true, protocol: 'https', status: httpsResult.status, title: httpsResult.title }
  }
  const fallback = httpResult || httpsResult
  if (fallback) {
    return { is_web: true, protocol: fallback.protocol, status: fallback.status, title: fallback.title }
  }
  return { is_web: false }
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
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker))
  return results
}

async function readRawScan() {
  try {
    const text = await readFile(SCAN_DATA_FILE, 'utf8')
    const value = JSON.parse(text)
    if (!value || typeof value !== 'object' || !Array.isArray(value.ports)) return null
    const info = await stat(SCAN_DATA_FILE)
    if (!value.scan_ts) value.scan_ts = info.mtimeMs
    return value
  } catch {
    return null
  }
}

async function triggerScan() {
  await writeFile(SCAN_TRIGGER_FILE, `${Date.now()}\n`, { mode: 0o600 }).catch(() => {})
}

async function isScanning() {
  try {
    const info = await stat(SCAN_TRIGGER_FILE)
    if (Date.now() - info.mtimeMs > SCAN_TRIGGER_TIMEOUT_MS) {
      await unlink(SCAN_TRIGGER_FILE).catch(() => {})
      return false
    }
    return true
  } catch {
    return false
  }
}

function mergeScanPorts(ports) {
  const rank = { local: 1, container: 2, external: 3 }
  const merged = new Map()
  for (const entry of ports || []) {
    if (!entry || !Number.isInteger(entry.port) || entry.port < 1 || entry.port > 65535) continue
    if ([5666, 5667].includes(entry.port)) continue
    const reachability = classifyReachability(entry.addr)
    const existing = merged.get(entry.port)
    if (!existing) {
      merged.set(entry.port, {
        ...entry,
        reachability,
        addresses: [entry.addr],
      })
      continue
    }
    if (!existing.addresses.includes(entry.addr)) existing.addresses.push(entry.addr)
    if (rank[reachability] > rank[existing.reachability]) {
      existing.addr = entry.addr
      existing.reachability = reachability
      existing.local_addr = entry.local_addr
      if (entry.pid) existing.pid = entry.pid
      if (entry.process) existing.process = entry.process
    }
  }
  return [...merged.values()].sort((left, right) => left.port - right.port)
}

let scanViewCache = { key: '', ts: 0, view: null }

async function buildScanView(raw, req, context, origin) {
  const key = `${raw.scan_ts || 0}:${raw.scan_time || ''}:${raw.ports?.length || 0}:${context.ip}:${origin}`
  if (scanViewCache.key === key && Date.now() - scanViewCache.ts < 2000 && scanViewCache.view) {
    return scanViewCache.view
  }
  const list = mergeScanPorts(raw.ports)
  const items = await mapLimit(list, 10, async entry => {
    const owner = classifyOwner(entry, raw)
    if (owner.type === 'fnos_app' && owner.appname && /^[A-Za-z0-9._-]+$/.test(owner.appname)) {
      owner.iconUrl = `api/app-icon/${encodeURIComponent(owner.appname)}`
    }
    const web = await probeScanPort(entry.port)
    const protocol = web.is_web && web.protocol === 'https' ? 'https' : 'http'
    return {
      ...entry,
      owner,
      web,
      directUrl: `${protocol}://${formatHost(context.ip)}:${entry.port}/`,
      relayUrl: `${origin}${PREFIX}/p/${entry.port}/`,
    }
  })
  const view = {
    items,
    summary: summarize(items),
    scanTime: raw.scan_time || null,
    scanTs: raw.scan_ts || null,
  }
  scanViewCache = { key, ts: Date.now(), view }
  return view
}

function proxyTarget(req, res) {
  const match = req.url.match(/^\/p\/(\d{1,5})(?=\/|$)/)
  if (!match) return false
  if (!appManager.isInstalled(TOOL_APP_IDS.mappings)) {
    json(res, 503, { error: '端口映射应用未安装。', code: 'APP_NOT_INSTALLED', appId: TOOL_APP_IDS.mappings })
    return true
  }
  const port = Number(match[1])
  const item = store.get(port)
  if (!item || !item.enabled) {
    json(res, 503, { error: '该端口映射不存在或已停用。' })
    return true
  }
  if (!req.url.slice(match[0].length).startsWith('/')) {
    const query = req.url.includes('?') ? req.url.slice(req.url.indexOf('?')) : ''
    res.writeHead(308, { location: `${PREFIX}/p/${port}/${query}` })
    res.end()
    return true
  }
  req.url = req.url.slice(match[0].length) || '/'
  proxyHttp(req, res, port, item, `${PREFIX}/p/${port}`)
  return true
}

const server = http.createServer(async (req, res) => {
  try {
    if (req.url === PREFIX) {
      res.writeHead(308, { location: `${PREFIX}/` })
      res.end()
      return
    }
    if (req.url.startsWith(`${PREFIX}/`)) req.url = req.url.slice(PREFIX.length)
    if (proxyTarget(req, res)) return
    const pathname = req.url.split('?', 1)[0]
    if (pathname === '/health') {
      json(res, 200, {
        status: 'ok',
        version: APP_VERSION,
        edition: aboutInfo.edition,
        mappings: store.list().length,
        appRevision: appManager.revision,
        installedApps: appManager.enabledToolIds().length,
      })
      return
    }
    if (pathname === '/fnos-auth-callback') {
      await staticFile(res, 'index.html')
      return
    }
    if (!requireAdmin(req, res)) return
    if (pathname === '/api/about' || pathname === '/api/navigation' || pathname.startsWith('/api/apps') || pathname.startsWith('/api/update') || pathname.startsWith('/api/sources') || pathname.startsWith('/api/external')) {
      await storeMode.refresh()
    }
    if (storeMode.isReviewMode()) {
      if (pathname.startsWith('/api/update') || pathname.startsWith('/api/sources') || pathname.startsWith('/api/external')) {
        json(res, 403, { error: '商城审核模式下已隐藏该功能。', code: 'STORE_REVIEW_MODE' })
        return
      }
      if (pathname.startsWith('/api/apps') && !(pathname === '/api/apps' && req.method === 'GET')) {
        json(res, 403, { error: '商城审核模式下已隐藏该功能。', code: 'STORE_REVIEW_MODE' })
        return
      }
      for (const [tool, appId] of Object.entries(TOOL_APP_IDS)) {
        if (STORE_MINIMAL_APP_IDS.has(appId)) continue
        const prefix = tool === 'mappings' ? '/api/ports' : `/api/${tool}`
        if (pathname === prefix || pathname.startsWith(`${prefix}/`)) {
          json(res, 403, { error: '商城审核模式下仅开放网络诊断与系统监控。', code: 'STORE_REVIEW_MODE' })
          return
        }
      }
    }
    if (!IS_ADVANCED) {
      if (pathname === '/api/scan' || pathname.startsWith('/api/scan/')) {
        if (!requireAdvanced(req, res, '端口扫描')) return
      }
      if (pathname === '/api/storage' || pathname.startsWith('/api/storage/')) {
        if (!requireAdvanced(req, res, '存储空间分析')) return
      }
      if (['/api/netdiag/check', '/api/netdiag/ping', '/api/netdiag/traceroute', '/api/netdiag/lan/scan'].includes(pathname)) {
        if (!requireAdvanced(req, res, '网络诊断（ICMP/局域网扫描）')) return
      }
    }
    for (const [tool, appId] of Object.entries(TOOL_APP_IDS)) {
      const prefix = tool === 'mappings' ? '/api/ports' : `/api/${tool}`
      if (pathname === prefix || pathname.startsWith(`${prefix}/`)) {
        if (!requireAppInstalled(req, res, appId)) return
      }
    }
    if (pathname === '/api/about' && req.method === 'GET') {
      if (storeMode.isReviewMode()) {
        json(res, 200, {
          version: aboutInfo.version,
          specVersion: aboutInfo.specVersion,
          channel: aboutInfo.channel,
          edition: aboutInfo.edition,
          editionLabel: aboutInfo.editionLabel,
          arch: currentPlatform(),
          storeReviewMode: true,
          feedbackUrl: storeMode.current().feedbackUrl,
        })
        return
      }
      const status = updateChecker.status()
      json(res, 200, { ...status, arch: currentPlatform(), storeReviewMode: false, feedbackUrl: storeMode.current().feedbackUrl })
      return
    }
    if (pathname === '/api/update/check' && req.method === 'POST') {
      if (!mutationAllowed(req, res)) return
      const body = await bodyJson(req)
      const result = await updateChecker.check({ force: body.force === true })
      json(res, 200, result)
      return
    }
    if (pathname === '/api/update/prepare' && req.method === 'POST') {
      if (!mutationAllowed(req, res)) return
      const body = await bodyJson(req)
      if (updatePrepareBusy) {
        json(res, 409, { error: '已有更新包正在准备，请稍候。', code: 'UPDATE_BUSY' })
        return
      }
      const targetEdition = body.edition === undefined ? aboutInfo.edition : sanitizeEdition(body.edition)
      if (!targetEdition) {
        json(res, 400, { error: '目标版本类型只能是 standard 或 advanced。', code: 'INVALID_EDITION' })
        return
      }
      updatePrepareBusy = true
      try {
        await updateChecker.check({ force: true })
        const metadata = updateChecker.metadata()
        const prepared = await stageUpdatePackage({
          metadata,
          targetEdition,
          currentVersion: APP_VERSION,
          currentEdition: aboutInfo.edition,
          platform: currentPlatform(),
          fetchImpl: globalThis.fetch,
          timeoutMs: 60000,
          appDir: path.dirname(CONFIG_FILE),
        })
        json(res, 200, {
          ...prepared,
          currentVersion: APP_VERSION,
          currentEdition: aboutInfo.edition,
        })
      } finally {
        updatePrepareBusy = false
      }
      return
    }
    if (pathname === '/api/navigation' && req.method === 'GET') {
      const items = await appManager.navigation()
      json(res, 200, { revision: appManager.revision, items: storeMode.isReviewMode() ? items.filter(item => item.type === 'bundled' && STORE_MINIMAL_APP_IDS.has(item.id)) : items })
      return
    }
    if (pathname === '/api/apps' && req.method === 'GET') {
      const snapshot = await appManager.snapshot()
      if (storeMode.isReviewMode()) {
        const apps = snapshot.apps.filter(app => app.builtin && STORE_MINIMAL_APP_IDS.has(app.id))
        json(res, 200, { ...snapshot, apps, sources: [], installedCount: apps.filter(app => app.installed).length, updatesCount: 0 })
        return
      }
      json(res, 200, snapshot)
      return
    }
    if (pathname === '/api/ui/app-icon' && req.method === 'GET') {
      const key = new URL(req.url, 'http://localhost').searchParams.get('key') || ''
      const pref = /^[A-Za-z0-9_.:-]{1,120}$/.test(key) ? uiPreferences.apps[key] : null
      const filename = pref?.customIcon
      if (!filename || !/^[a-f0-9]{32}\.(png|jpg|webp)$/.test(filename)) {
        json(res, 404, { error: '未找到自定义图标。', code: 'ICON_NOT_FOUND' })
        return
      }
      try {
        const data = await readFile(path.join(UI_ICONS_DIR, filename))
        const ext = filename.split('.').pop()
        const mime = ext === 'png' ? 'image/png' : (ext === 'jpg' ? 'image/jpeg' : 'image/webp')
        res.writeHead(200, { 'content-type': mime, 'content-length': data.length, 'cache-control': 'private, max-age=86400', 'x-content-type-options': 'nosniff' })
        res.end(data)
      } catch {
        json(res, 404, { error: '未找到自定义图标文件。', code: 'ICON_NOT_FOUND' })
      }
      return
    }
    if (pathname === '/api/ui/app-icon' && req.method === 'POST') {
      if (!mutationAllowed(req, res)) return
      // Allow a base64-encoded icon plus the single app's display preferences.
      const body = await bodyJson(req, 4 * Math.ceil(UI_ICON_MAX_BYTES / 3) + 4096)
      const key = String(body.key || '')
      if (!/^[A-Za-z0-9_.:-]{1,120}$/.test(key)) {
        json(res, 400, { error: '应用配置键无效。', code: 'INVALID_ICON_KEY' })
        return
      }
      const mime = String(body.mime || '').toLowerCase()
      const ext = UI_ICON_MIME[mime]
      if (!ext) {
        json(res, 415, { error: '自定义图标仅支持 PNG、JPEG 或 WebP。', code: 'INVALID_ICON_TYPE' })
        return
      }
      if (typeof body.data !== 'string' || !body.data || body.data.length > 360000) {
        json(res, 413, { error: '图标内容为空或超过 256KB 限制。', code: 'ICON_TOO_LARGE' })
        return
      }
      let data
      try {
        data = Buffer.from(body.data, 'base64')
      } catch {
        data = null
      }
      if (!data || data.length < 8 || data.length > UI_ICON_MAX_BYTES) {
        json(res, 413, { error: '图标大小无效（最大 256KB）。', code: 'ICON_TOO_LARGE' })
        return
      }
      const isPng = data.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
      const isJpeg = data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff
      const isWebp = data.subarray(0, 4).toString('ascii') === 'RIFF' && data.subarray(8, 12).toString('ascii') === 'WEBP'
      if ((ext === 'png' && !isPng) || (ext === 'jpg' && !isJpeg) || (ext === 'webp' && !isWebp)) {
        json(res, 415, { error: '图标文件内容与类型不一致。', code: 'INVALID_ICON_TYPE' })
        return
      }
      const display = validateIconDisplay(key, body.display)
      await mkdir(UI_ICONS_DIR, { recursive: true, mode: 0o700 })
      const filename = `${createHash('sha256').update(data).digest('hex').slice(0, 32)}.${ext}`
      await writeFile(path.join(UI_ICONS_DIR, filename), data, { mode: 0o600 })
      const prev = uiPreferences.apps[key] || {}
      const oldIcon = prev.customIcon
      const next = {
        ...uiPreferences,
        apps: {
          ...uiPreferences.apps,
          [key]: { ...prev, showIcon: true, ...display, customIcon: filename },
        },
      }
      uiPreferences = await saveUiPreferences(UI_PREFERENCES_FILE, next)
      if (oldIcon && oldIcon !== filename) {
        const stillUsed = Object.values(uiPreferences.apps).some(item => item.customIcon === oldIcon)
        if (!stillUsed) await unlink(path.join(UI_ICONS_DIR, oldIcon)).catch(() => {})
      }
      json(res, 200, { ok: true, preferences: uiPreferences, iconUrl: `api/ui/app-icon?key=${encodeURIComponent(key)}&v=${filename}` })
      return
    }
    if (pathname === '/api/ui/app-icon/reset' && req.method === 'POST') {
      if (!mutationAllowed(req, res)) return
      const body = await bodyJson(req)
      const key = String(body.key || '')
      if (!/^[A-Za-z0-9_.:-]{1,120}$/.test(key)) {
        json(res, 400, { error: '应用配置键无效。', code: 'INVALID_ICON_KEY' })
        return
      }
      const display = validateIconDisplay(key, body.display)
      const prev = uiPreferences.apps[key]
      if (prev?.customIcon || body.display) {
        const { customIcon: filename, ...rest } = { ...prev, ...display }
        const apps = { ...uiPreferences.apps }
        if (Object.keys(rest).length) apps[key] = rest
        else delete apps[key]
        uiPreferences = await saveUiPreferences(UI_PREFERENCES_FILE, { ...uiPreferences, apps })
        const stillUsed = Object.values(uiPreferences.apps).some(item => item.customIcon === filename)
        if (filename && !stillUsed) await unlink(path.join(UI_ICONS_DIR, filename)).catch(() => {})
      }
      json(res, 200, { ok: true, preferences: uiPreferences })
      return
    }
    if (pathname === '/api/ui/preferences' && req.method === 'GET') {
      json(res, 200, { preferences: uiPreferences })
      return
    }
    if (pathname === '/api/ui/preferences' && req.method === 'PATCH') {
      if (!mutationAllowed(req, res)) return
      const next = validatePreferences(await bodyJson(req))
      uiPreferences = await saveUiPreferences(UI_PREFERENCES_FILE, next)
      json(res, 200, { preferences: uiPreferences })
      return
    }
    if (pathname === '/api/external/fpk/stage' && req.method === 'POST') {
      if (!mutationAllowed(req, res)) return
      const contentType = String(req.headers['content-type'] || '').toLowerCase()
      if (!contentType.startsWith('application/octet-stream')) {
        json(res, 415, { error: '安装包上传必须使用 application/octet-stream。', code: 'INVALID_CONTENT_TYPE' })
        return
      }
      if (externalStageBusy) {
        json(res, 409, { error: '已有 FPK 正在暂存或下载，请稍候。', code: 'EXTERNAL_STAGE_BUSY' })
        return
      }
      externalStageBusy = true
      try {
        const buffer = await bodyBuffer(req, EXTERNAL_FPK_MAX)
        const staged = await stageExternalFpkBuffer(buffer)
        json(res, 200, staged)
      } finally {
        externalStageBusy = false
      }
      return
    }
    if (pathname === '/api/external/fpk/fetch' && req.method === 'POST') {
      if (!mutationAllowed(req, res)) return
      if (externalStageBusy) {
        json(res, 409, { error: '已有 FPK 正在暂存或下载，请稍候。', code: 'EXTERNAL_STAGE_BUSY' })
        return
      }
      const body = await bodyJson(req)
      if (typeof body.sourceId !== 'string' || typeof body.appId !== 'string') {
        json(res, 400, { error: '缺少应用源 ID 或应用 ID。', code: 'INVALID_EXTERNAL_FETCH' })
        return
      }
      externalStageBusy = true
      try {
        const pkg = await appManager.fetchExternalCatalogPackage(body.sourceId, body.appId, { platform: currentPlatform() })
        const staged = await stageExternalFpkBuffer(pkg.buffer)
        if (staged.appname !== pkg.release.appname || staged.version !== pkg.release.version || staged.kind !== pkg.release.kind || staged.runAs !== pkg.release.privilege) {
          throw new Error('FPK 校验结果与发布描述不一致')
        }
        json(res, 200, {
          ...staged,
          catalogId: pkg.entry.id,
          sourceId: pkg.source?.id || body.sourceId,
          sourceName: pkg.source?.name || '',
          displayName: pkg.release.displayName,
          notes: pkg.release.notes,
          releasedAt: pkg.release.releasedAt,
        })
      } finally {
        externalStageBusy = false
      }
      return
    }
    if (pathname === '/api/external/fpk/cleanup' && req.method === 'POST') {
      if (!mutationAllowed(req, res)) return
      await bodyJson(req)
      const removed = await cleanupExternalFpkFiles()
      json(res, 200, { ok: true, removed })
      return
    }
    if (pathname === '/api/apps/repair' && req.method === 'POST') {
      if (!mutationAllowed(req, res)) return
      json(res, 200, await appManager.repair(await bodyJson(req)))
      return
    }
    if (pathname === '/api/apps/refresh' && req.method === 'POST') {
      if (!mutationAllowed(req, res)) return
      await bodyJson(req)
      const outcomes = await appManager.refreshAllSources()
      json(res, 200, { ...(await appManager.snapshot()), outcomes: outcomes.outcomes })
      return
    }
    if (pathname === '/api/sources' && req.method === 'GET') {
      json(res, 200, { sources: (await appManager.snapshot()).sources })
      return
    }
    if (pathname === '/api/sources/preview' && req.method === 'POST') {
      if (!mutationAllowed(req, res)) return
      json(res, 200, await appManager.previewSource(await bodyJson(req)))
      return
    }
    if (pathname === '/api/sources' && req.method === 'POST') {
      if (!mutationAllowed(req, res)) return
      json(res, 201, { source: await appManager.addSource(await bodyJson(req)), ...(await appManager.snapshot()) })
      return
    }
    const sourceMatch = pathname.match(/^\/api\/sources\/([^/]+)(?:\/(refresh))?$/)
    if (sourceMatch) {
      let sourceId
      try {
        sourceId = decodeURIComponent(sourceMatch[1])
      } catch {
        json(res, 400, { error: '应用源 ID 无效' })
        return
      }
      if (sourceMatch[2] === 'refresh' && req.method === 'POST') {
        if (!mutationAllowed(req, res)) return
        await bodyJson(req)
        json(res, 200, { source: await appManager.refreshSource(sourceId), ...(await appManager.snapshot()) })
        return
      }
      if (!sourceMatch[2] && req.method === 'PATCH') {
        if (!mutationAllowed(req, res)) return
        json(res, 200, { source: await appManager.patchSource(sourceId, await bodyJson(req)), ...(await appManager.snapshot()) })
        return
      }
      if (!sourceMatch[2] && req.method === 'DELETE') {
        if (!mutationAllowed(req, res)) return
        const result = await appManager.removeSource(sourceId)
        json(res, 200, { ...result, ...(await appManager.snapshot()) })
        return
      }
    }
    const appActionMatch = pathname.match(/^\/api\/apps\/([^/]+)\/actions\/([^/]+)$/)
    if (appActionMatch && req.method === 'POST') {
      if (!mutationAllowed(req, res)) return
      let appId
      let actionId
      try {
        appId = decodeURIComponent(appActionMatch[1])
        actionId = decodeURIComponent(appActionMatch[2])
      } catch {
        json(res, 400, { error: '应用或动作 ID 无效' })
        return
      }
      json(res, 200, await appManager.runAction(appId, actionId, await bodyJson(req)))
      return
    }
    const appResourceMatch = pathname.match(/^\/api\/apps\/([^/]+)\/resources$/)
    if (appResourceMatch && req.method === 'GET') {
      let appId
      try {
        appId = decodeURIComponent(appResourceMatch[1])
      } catch {
        json(res, 400, { error: '应用 ID 无效' })
        return
      }
      json(res, 200, {
        appId,
        installed: appManager.isInstalled(appId),
        resources: await getAppResources(appId),
      })
      return
    }
    const appIconMatch = pathname.match(/^\/api\/apps\/([^/]+)\/icon$/)
    if (appIconMatch && req.method === 'GET') {
      let appId
      try {
        appId = decodeURIComponent(appIconMatch[1])
      } catch {
        json(res, 400, { error: '应用 ID 无效' })
        return
      }
      const data = await appManager.getIcon(appId)
      res.writeHead(200, {
        'content-type': 'image/png',
        'content-length': data.length,
        'cache-control': 'private, max-age=300',
        'x-content-type-options': 'nosniff',
      })
      res.end(data)
      return
    }
    const appMatch = pathname.match(/^\/api\/apps\/([^/]+)(?:\/(install|uninstall|update))?$/)
    if (appMatch) {
      let appId
      try {
        appId = decodeURIComponent(appMatch[1])
      } catch {
        json(res, 400, { error: '应用 ID 无效' })
        return
      }
      const action = appMatch[2] || null
      if (!action && req.method === 'GET') {
        json(res, 200, await appManager.getDetail(appId))
        return
      }
      if (action && req.method === 'POST') {
        if (!mutationAllowed(req, res)) return
        const body = await bodyJson(req)
        if (action === 'install') {
          const app = await appManager.install(appId, body)
          json(res, 201, { app, revision: appManager.revision })
          return
        }
        if (action === 'update') {
          const app = await appManager.update(appId, body)
          json(res, 200, { app, revision: appManager.revision })
          return
        }
        if (action === 'uninstall') {
          const result = await appManager.uninstall(appId)
          json(res, 200, { ...result, revision: appManager.revision })
          return
        }
      }
    }
    if (pathname === '/api/settings' && req.method === 'GET') {
      json(res, 200, settingsSnapshot())
      return
    }
    if (pathname === '/api/settings' && req.method === 'PATCH') {
      if (!mutationAllowed(req, res)) return
      const body = await bodyJson(req)
      json(res, 200, await updateSettings(body))
      return
    }
    if (pathname === '/api/netdiag' && req.method === 'GET') {
      json(res, 200, await netdiagService.getState())
      return
    }
    if (pathname === '/api/netdiag/check' && req.method === 'POST') {
      if (!mutationAllowed(req, res)) return
      await bodyJson(req)
      json(res, 200, await netdiagService.checkHealth())
      return
    }
    if (pathname === '/api/netdiag/domains/check' && req.method === 'POST') {
      if (!mutationAllowed(req, res)) return
      const body = await bodyJson(req)
      json(res, 200, await netdiagService.checkDomain(body.domain))
      return
    }
    if (pathname === '/api/netdiag/domains/primary' && req.method === 'POST') {
      if (!mutationAllowed(req, res)) return
      const body = await bodyJson(req)
      json(res, 200, await netdiagService.setPrimaryDomain(body))
      return
    }
    if (pathname === '/api/netdiag/domains' && req.method === 'POST') {
      if (!mutationAllowed(req, res)) return
      const body = await bodyJson(req)
      json(res, 200, await netdiagService.addDomain(body))
      return
    }
    const netdiagDomainMatch = pathname.match(/^\/api\/netdiag\/domains\/(.+)$/)
    if (netdiagDomainMatch && req.method === 'DELETE') {
      if (!mutationAllowed(req, res)) return
      let domain
      try {
        domain = decodeURIComponent(netdiagDomainMatch[1])
      } catch {
        json(res, 400, { error: '域名无效' })
        return
      }
      json(res, 200, await netdiagService.removeDomain(domain))
      return
    }
    if (pathname === '/api/netdiag/lan/scan' && req.method === 'POST') {
      if (!mutationAllowed(req, res)) return
      const body = await bodyJson(req)
      json(res, 200, await netdiagService.scanLan(body))
      return
    }
    if (pathname === '/api/netdiag/wol' && req.method === 'POST') {
      if (!mutationAllowed(req, res)) return
      const body = await bodyJson(req)
      json(res, 200, await netdiagService.sendWol(body))
      return
    }
    if (pathname === '/api/netdiag/wol-devices' && req.method === 'GET') {
      const state = await netdiagService.getState()
      json(res, 200, { devices: state.wolDevices })
      return
    }
    if (pathname === '/api/netdiag/wol-devices' && req.method === 'POST') {
      if (!mutationAllowed(req, res)) return
      const body = await bodyJson(req)
      json(res, 200, await netdiagService.addWolDevice(body))
      return
    }
    const wolDeviceMatch = pathname.match(/^\/api\/netdiag\/wol-devices\/([A-Za-z0-9_-]{1,64})$/)
    if (wolDeviceMatch && req.method === 'DELETE') {
      if (!mutationAllowed(req, res)) return
      json(res, 200, await netdiagService.removeWolDevice(wolDeviceMatch[1]))
      return
    }
    if (pathname === '/api/netdiag/ping' && req.method === 'POST') {
      if (!mutationAllowed(req, res)) return
      const body = await bodyJson(req)
      json(res, 200, await netdiagService.ping(body))
      return
    }
    if (pathname === '/api/netdiag/traceroute' && req.method === 'POST') {
      if (!mutationAllowed(req, res)) return
      const body = await bodyJson(req)
      json(res, 200, await netdiagService.traceroute(body))
      return
    }
    if (pathname === '/api/monitor/overview' && req.method === 'GET') {
      json(res, 200, await monitorService.getOverview())
      return
    }
    if (pathname === '/api/monitor/history' && req.method === 'GET') {
      const query = req.url.includes('?') ? new URLSearchParams(req.url.slice(req.url.indexOf('?') + 1)) : new URLSearchParams()
      json(res, 200, monitorService.getHistory(query.get('range') || '1h'))
      return
    }
    if (pathname === '/api/monitor/refresh' && req.method === 'POST') {
      if (!mutationAllowed(req, res)) return
      await bodyJson(req)
      json(res, 200, await monitorService.refresh())
      return
    }
    if (pathname === '/api/storage/overview' && req.method === 'GET') {
      json(res, 200, await storageService.getOverview())
      return
    }
    if (pathname === '/api/storage/scan' && req.method === 'POST') {
      if (!mutationAllowed(req, res)) return
      const body = await bodyJson(req)
      json(res, 200, await storageService.scan(body.path))
      return
    }
    if (pathname === '/api/storage/duplicates' && req.method === 'POST') {
      if (!mutationAllowed(req, res)) return
      const body = await bodyJson(req)
      json(res, 200, await storageService.duplicates(body.path, body.minSize))
      return
    }
    if (pathname === '/api/storage/progress' && req.method === 'GET') {
      json(res, 200, await storageService.getProgress())
      return
    }
    if (pathname === '/api/storage/cancel' && req.method === 'POST') {
      if (!mutationAllowed(req, res)) return
      await bodyJson(req)
      json(res, 200, await storageService.cancel())
      return
    }
    if (pathname === '/api/storage/delete' && req.method === 'POST') {
      if (!mutationAllowed(req, res)) return
      const body = await bodyJson(req)
      json(res, 200, await storageService.remove(body.path, body.confirm))
      return
    }
    if (pathname === '/api/storage/move' && req.method === 'POST') {
      if (!mutationAllowed(req, res)) return
      const body = await bodyJson(req)
      json(res, 200, await storageService.move(body.path, body.destination))
      return
    }
    if (req.method === 'GET') {
      const assetName = staticNameForPath(pathname)
      if (assetName && await staticFile(res, assetName)) return
    }
    if (pathname === '/api/ports' && req.method === 'GET') {
      const context = lanAddressContext({ req })
      json(res, 200, { items: store.list().map(item => portDto(item, req, context)) })
      return
    }
    if (pathname === '/api/ports' && req.method === 'POST') {
      if (!mutationAllowed(req, res)) return
      const item = await store.put(await bodyJson(req))
      json(res, 201, { item: portDto(item, req) })
      return
    }
    if (pathname === '/api/ports/status' && req.method === 'GET') {
      const items = await Promise.all(store.list().map(async item => ({
        port: item.port,
        enabled: item.enabled,
        online: item.enabled ? await tcpCheck(item.port) : false,
      })))
      json(res, 200, { items })
      return
    }
    if (pathname === '/api/scan' && req.method === 'GET') {
      const raw = await readRawScan()
      const scanning = await isScanning()
      const context = lanAddressContext({ req })
      const origin = requestOrigin(req, context.lanOrigin)
      const view = raw
        ? await buildScanView(raw, req, context, origin)
        : { items: [], summary: summarize([]), scanTime: null, scanTs: null }
      json(res, 200, { ...view, scanning, lanIp: context.ip })
      return
    }
    if (pathname === '/api/scan' && req.method === 'POST') {
      if (!mutationAllowed(req, res)) return
      await triggerScan()
      json(res, 200, { started: true })
      return
    }
    const iconMatch = pathname.match(/^\/api\/app-icon\/([A-Za-z0-9._-]+)$/)
    if (iconMatch && req.method === 'GET') {
      const raw = await readRawScan()
      const appname = iconMatch[1]
      const app = raw?.fnos_apps?.[appname]
      if (!app || (app.appname && app.appname !== appname)) {
        json(res, 404, { error: '应用图标不存在。' })
        return
      }
      let data = null
      for (const name of ['ICON.PNG', 'ICON_256.PNG']) {
        data = await readFile(path.join('/var/apps', appname, name)).catch(() => null)
        if (data) break
      }
      if (!data) {
        json(res, 404, { error: '应用图标不存在。' })
        return
      }
      res.writeHead(200, {
        'content-type': 'image/png',
        'content-length': data.length,
        'cache-control': 'public, max-age=3600',
        'x-content-type-options': 'nosniff',
      })
      res.end(data)
      return
    }
    const match = pathname.match(/^\/api\/ports\/(\d{1,5})$/)
    if (match && req.method === 'PATCH') {
      if (!mutationAllowed(req, res)) return
      const existing = store.get(Number(match[1]))
      if (!existing) {
        json(res, 404, { error: '端口映射不存在。' })
        return
      }
      const item = await store.update(existing.port, await bodyJson(req))
      if (!item) {
        json(res, 404, { error: '端口映射不存在。' })
        return
      }
      json(res, 200, { item: portDto(item, req) })
      return
    }
    if (match && req.method === 'DELETE') {
      if (!mutationAllowed(req, res)) return
      if (!store.get(Number(match[1]))) {
        json(res, 404, { error: '端口映射不存在。' })
        return
      }
      await store.remove(Number(match[1]))
      json(res, 200, { deleted: true })
      return
    }
    json(res, 404, { error: '资源不存在。' })
  } catch (error) {
    json(res, error.status || 400, {
      error: error.message || '请求失败',
      ...(error.code ? { code: error.code } : {}),
      ...(error.details !== undefined ? { details: error.details } : {}),
    })
  }
})
server.on('upgrade', (req, socket, head) => {
  if (req.url.startsWith(`${PREFIX}/`)) req.url = req.url.slice(PREFIX.length)
  const match = req.url.match(/^\/p\/(\d{1,5})(?=\/|$)/)
  if (!match) {
    socket.end('HTTP/1.1 404 Not Found\r\n\r\n')
    return
  }
  if (!appManager.isInstalled(TOOL_APP_IDS.mappings)) {
    socket.end('HTTP/1.1 503 Service Unavailable\r\n\r\n')
    return
  }
  const item = store.get(Number(match[1]))
  if (!item || !item.enabled) {
    socket.end('HTTP/1.1 503 Service Unavailable\r\n\r\n')
    return
  }
  req.url = req.url.slice(match[0].length) || '/'
  proxyUpgrade(req, socket, head, Number(match[1]), item)
})
// Optional loopback-only listener for local UI verification. Production uses
// only the fnOS gateway Unix socket and never opens this port implicitly.
if (process.env.PORT_RELAY_TCP_PORT) {
  server.listen(Number(process.env.PORT_RELAY_TCP_PORT), '127.0.0.1', () => {
    if (PID_FILE) void writeFile(PID_FILE, `${process.pid}\n`, { mode: 0o600 }).catch(() => {})
    console.log(`管理页验证监听 127.0.0.1:${process.env.PORT_RELAY_TCP_PORT}`)
  })
} else {
  server.listen(SOCKET_PATH, async () => {
    await chmod(SOCKET_PATH, 0o600).catch(() => {})
    if (PID_FILE) await writeFile(PID_FILE, `${process.pid}\n`, { mode: 0o600 }).catch(() => {})
    console.log(`端口外网助手已监听 ${SOCKET_PATH}`)
  })
}

async function shutdown() {
  await storageService?.stop?.().catch(() => {})
  await monitorService.stop()
  await new Promise(resolve => server.close(resolve))
  const info = await lstat(SOCKET_PATH).catch(() => null)
  if (info?.isSocket()) await unlink(SOCKET_PATH).catch(() => {})
  if (PID_FILE) await unlink(PID_FILE).catch(() => {})
}
process.once('SIGTERM', () => { void shutdown().finally(() => process.exit(0)) })
process.once('SIGINT', () => { void shutdown().finally(() => process.exit(0)) })
