import { cachedListing, canShowOnHome, createStoreView, loadStoreIndex, mergeStore, reconcileListing, saveListing } from './fnos-catalog.js?v=5.8.8'
import { createFnosInstaller, settingsAnchor } from './fnos-install.js?v=5.8.8'

const TYPE_LABELS = {
  bundled: '随包应用',
  declarative: '声明式应用',
  external: '独立应用',
}
const SOURCE_TYPE_LABELS = {
  builtin: '内置目录',
  github: 'GitHub',
  gitee: 'Gitee',
  declarative: '第三方',
}
const EDITION_LABELS = {
  standard: '标准版',
  advanced: '高级版（含 root 受控采集进程，Web 保持包用户）',
}
const CHANNEL_LABELS = {
  local: '本地开发版',
  store: '飞牛应用商城',
  independent: '独立分发',
}
const EXTERNAL_STATUS_LABELS = {
  running: '运行中',
  stopped: '已停用',
  start: '未启用',
  nostart: '已安装未启动',
  installing: '安装中',
  starting: '启用中',
  stopping: '停用中',
  uninstalling: '卸载中',
  upgrading: '更新中',
}
const EXTERNAL_TRANSITIONAL_STATUSES = new Set(['installing', 'starting', 'stopping', 'uninstalling', 'upgrading'])
const EXTERNAL_TYPE_LABELS = {
  native: '原生应用',
  docker: 'Docker 应用',
}

function element(tag, className = '', text = '') {
  const node = document.createElement(tag)
  if (className) node.className = className
  if (text) node.textContent = text
  return node
}

function formatDate(value) {
  if (!value) return '—'
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return String(value)
  return date.toLocaleString('zh-CN', { hour12: false })
}

function shortFingerprint(value) {
  if (!value) return '—'
  return `${value.slice(0, 12)}…${value.slice(-8)}`
}

function compareVersionStrings(left, right) {
  const parse = value => String(value || '').split(/[.+-]/).map(part => Number(part)).filter(part => Number.isFinite(part))
  const a = parse(left)
  const b = parse(right)
  for (let index = 0; index < Math.max(a.length, b.length); index += 1) {
    const delta = (a[index] || 0) - (b[index] || 0)
    if (delta !== 0) return delta > 0 ? 1 : -1
  }
  return 0
}

function permissionSummary(app) {
  const permissions = app.permissions || []
  if (!permissions.length) return app.installed ? '无需额外权限' : '安装时校验权限清单'
  return permissions.map(item => item.capability).join('、')
}

const APP_CATEGORIES = Object.freeze([
  ['all', '全部'], ['ai', 'AI'], ['tools', '工具'], ['media', '影视'], ['music', '音乐'],
  ['system', '系统'], ['download', '下载'], ['life', '生活'], ['games', '游戏'], ['other', '其他'],
])
const CATEGORY_LABELS = Object.fromEntries(APP_CATEGORIES)
const CATEGORY_KEYWORDS = [
  ['ai', /\bai\b|人工智能|ollama|deepseek|chatgpt|\bgpt\b|\bllm\b|大模型|模型/i],
  ['media', /影视|视频|媒体|播放|影院|电影|电视|剧集|media|video|player|bridge|emby|jellyfin|plex/i],
  ['music', /音乐|音频|music|audio|播客|podcast|mp3|无损/i],
  ['download', /下载|网盘|云盘|download|alist|aria2|qbit|transmission|bt下载|115|夸克|阿里云盘|天翼|移动云盘|联通云盘|uc网盘|123云盘|迅雷/i],
  ['games', /游戏|\bgame\b|steam|minecraft|模拟器|emulator/i],
  ['life', /生活|家庭|相册|笔记|日历|智能家居|home assistant|homeassistant|photo|note|日记|记账/i],
  ['system', /系统|监控|终端|虚拟机|nasdock|docker|系统工具|monitor|terminal|\bvm\b|virt/i],
  ['tools', /工具|编辑器|文档|扫描|诊断|映射|存储|文件|编辑|tool|editor|scan|mapping|storage|code|代码/i],
]
export const METRIC_LABELS = Object.freeze({ cpu: 'CPU 使用率', memory: '内存使用率', temp: '温度', mappings: '端口映射', scan: '端口扫描', storage: '存储空间', netdiag: '网络诊断', status: '应用状态', version: '版本信息' })
const METRIC_AVAILABILITY = Object.freeze({
  'fn.toolbox.monitor': ['cpu', 'memory', 'temp'],
  'fn.toolbox.mappings': ['mappings', 'status'],
  'fn.toolbox.scan': ['scan', 'status'],
  'fn.toolbox.storage': ['storage', 'status'],
  'fn.toolbox.netdiag': ['netdiag', 'status'],
})
// The built-in tools have no image files. Use the same symbols in the launcher and preview.
const TOOL_SYMBOLS = {
  netdiag: 'M2 8.5a16 16 0 0 1 20 0M5.5 12a11 11 0 0 1 13 0M9 15.5a5 5 0 0 1 6 0M12 19h.01',
  monitor: 'M3 12h4l3-8 4 16 3-8h4',
  mappings: 'M3 7h17l-4-4M21 17H4l4 4',
  scan: 'M3 8V5a2 2 0 0 1 2-2h3m8 0h3a2 2 0 0 1 2 2v3m0 8v3a2 2 0 0 1-2 2h-3m-8 0H5a2 2 0 0 1-2-2v-3m3-4h12',
  storage: 'M4 7a8 3 0 1 0 16 0 8 3 0 1 0-16 0v10a8 3 0 0 0 16 0V7M4 12a8 3 0 0 0 16 0',
}
function defaultIconUrl(app) {
  const candidates = app.appName ? [app.icon256, app.icon, app.iconUrl] : [app.iconUrl]
  for (const value of candidates) {
    if (!value || typeof value !== 'string') continue
    try {
      const url = new URL(value, location.href)
      if (url.origin === location.origin && ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password) return url.href
    } catch { /* Ignore malformed icons and try the next size. */ }
  }
  return ''
}
export function launcherIcon(entry) {
  const icon = element('span', 'launcher-icon')
  icon.setAttribute('aria-hidden', 'true')
  const tool = entry.app?.builtin ? entry.view : ''
  const path = entry.showIcon && TOOL_SYMBOLS[tool]
  const seed = Array.from(entry.key).reduce((sum, char) => sum + char.codePointAt(0), 0)
  icon.dataset.tone = tool || String(seed % 6)
  if (path) {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
    svg.setAttribute('viewBox', '0 0 24 24')
    const stroke = document.createElementNS(svg.namespaceURI, 'path')
    stroke.setAttribute('d', path)
    svg.append(stroke)
    icon.append(svg)
  } else {
    icon.textContent = Array.from(entry.name.trim())[0]?.toUpperCase() || '?'
  }
  if (entry.showIcon && entry.iconUrl) {
    const image = element('img')
    image.alt = ''
    image.referrerPolicy = 'no-referrer'
    if (entry.kind === 'fnos' || entry.storeIcon) image.loading = 'lazy'
    image.addEventListener('error', () => {
      image.remove()
      icon.classList.remove('has-image')
    })
    image.src = entry.iconUrl
    icon.classList.add('has-image')
    icon.append(image)
  }
  return icon
}
const BUILTIN_SETTINGS = {
  netdiag: ['tab', '默认打开页面', { default: '沿用当前页面', check: '外网体检', domains: '域名证书', lan: '局域网', tools: '诊断工具' }],
  monitor: ['range', '默认历史范围', { default: '沿用当前选择', '1h': '近 1 小时', '24h': '近 24 小时' }],
  scan: ['filter', '默认端口类型', { default: '沿用当前选择', all: '全部类型', fnos_app: '飞牛应用', docker: 'Docker 应用', system: '系统服务', unknown: '未知' }],
  storage: ['chart', '默认分析图表', { default: '保持上次选择', treemap: '矩形树图', sunburst: '旭日图', bars: '条形排行' }],
  mappings: ['portMode', '点击端口号时', { default: '跟随全局设置', domain: '飞牛域名中转', ip: 'IP 直连' }],
}

export function declarativeOptions(view) {
  const options = []
  if (view?.actions?.some(action => action.trigger === 'open')) {
    options.push(['refresh', '数据读取', { open: '打开时读取', manual: '仅手动刷新' }])
  }
  if (view?.blocks?.some(block => block.type === 'gauge' || block.type === 'stat')) {
    options.push(['precision', '小数位数', { auto: '自动', 0: '整数', 1: '1 位', 2: '2 位' }])
  }
  return options
}

export function formatValue(value, unit = '', precision = 'auto') {
  if (value === undefined || value === null || value === '') return '—'
  const number = typeof value === 'number'
  const text = number && ['0', '1', '2'].includes(precision) ? value.toFixed(Number(precision))
    : number && !Number.isInteger(value) ? value.toFixed(1) : String(value)
  return text + (unit ? ' ' + unit : '')
}

function defaultPreferences() { return { schemaVersion: 1, appsViewMode: 'card', sidebarCollapsed: false, overviewSortByClicks: true, apps: {} } }

// Keep launch counts on this browser. Preference saves must never include usage data.
const CLICK_STORAGE_KEY = 'fn-port-relay.home-clicks.v1'
export function createOverviewRanking(getStorage = () => window.localStorage) {
  let counts = new Map()
  function reload() {
    try {
      const saved = JSON.parse(getStorage().getItem(CLICK_STORAGE_KEY) || '{}')
      if (saved && typeof saved === 'object' && !Array.isArray(saved)) {
        counts = new Map(Object.entries(saved).filter(([, n]) => Number.isSafeInteger(n) && n > 0).slice(-400))
      }
    } catch { /* Storage may be blocked. Keep the in-memory counts. */ }
  }
  reload()
  return {
    reload,
    record(key) {
      const next = Math.min(Number.MAX_SAFE_INTEGER, (counts.get(key) || 0) + 1)
      counts.delete(key)
      counts.set(key, next)
      if (counts.size > 400) counts.delete(counts.keys().next().value)
      try { getStorage().setItem(CLICK_STORAGE_KEY, JSON.stringify(Object.fromEntries(counts))) } catch { /* Session only. */ }
    },
    sorted(entries, enabled) {
      return entries.filter(entry => entry.overview).sort((a, b) => {
        const delta = enabled ? (counts.get(b.key) || 0) - (counts.get(a.key) || 0) : 0
        return delta || a.overviewOrder - b.overviewOrder || 0
      })
    },
  }
}
function classifyAppText(text) {
  const value = String(text || '')
  for (const [category, pattern] of CATEGORY_KEYWORDS) if (pattern.test(value)) return category
  return 'other'
}
function classifyToolboxApp(app) {
  if (app.builtin) {
    const fixed = { 'fn.toolbox.netdiag': 'tools', 'fn.toolbox.monitor': 'system', 'fn.toolbox.mappings': 'tools', 'fn.toolbox.scan': 'tools', 'fn.toolbox.storage': 'tools' }
    return fixed[app.id] || 'tools'
  }
  const cat = String(app.category || '').toLowerCase()
  if (['ai', 'tools', 'media', 'music', 'system', 'download', 'life', 'games', 'other'].includes(cat)) return cat
  if (['utilities', 'utility', 'storage', 'network', 'system'].includes(cat)) return cat === 'storage' || cat === 'network' ? 'system' : (cat === 'utilities' || cat === 'utility' ? 'tools' : 'system')
  return classifyAppText([app.id, app.name, app.summary, app.publisherName].join(' '))
}
function classifyExternalApp(app) {
  if (app.category !== 'all' && Object.hasOwn(CATEGORY_LABELS, app.category)) return app.category
  return classifyAppText([app.appName, app.name, app.source, app.docker ? 'docker' : ''].join(' '))
}

const ORIGINS = { official: '应用岛', fnos: '飞牛商店', thirdparty: '第三方源', local: '手动安装' }
const FORMATS = { builtin: '内置', native: '原生 FPK', docker: 'Docker FPK', other: '其他' }

export function catalogOrigin(entry) {
  if (entry.kind === 'fnos') return 'fnos'
  if (entry.kind === 'external') {
    const ext = entry.ext || entry.app
    return !ext.manualInstall && (entry.store || ext.source === 'official' || ext.sourceID) ? 'fnos' : 'local'
  }
  return entry.app.builtin || entry.official ? 'official' : 'thirdparty'
}

function catalogType(entry) {
  return entry.kind === 'toolbox' ? (entry.app.builtin ? 'builtin' : 'other') : (entry.docker ? 'docker' : 'native')
}

// Count each installation state within the same search, category, source and type.
export function unifiedEntries(entries, { query, category, source, type, sort, filter }) {
  const search = query.trim().toLowerCase()
  const counts = { all: 0, installed: 0, uninstalled: 0, updates: 0 }
  const shown = []
  for (const entry of entries) {
    const { app, ext, kind, installed, updateAvailable } = entry
    const origin = catalogOrigin(entry)
    if (source !== 'all' && source !== origin &&
        !(source === 'fnos' && kind === 'catalog' && entry.store && installed === false)) continue
    if (type !== 'all' && (type === 'declarative' ? 'other' : type) !== catalogType(entry)) continue
    if (category !== 'all' && entry.category !== category) continue
    if (search && ![app.name, app.id, app.summary, app.publisherName, app.publisherId, app.appname,
      ext?.name, ext?.appName, ext?.source, ext?.version, entry.store?.name, entry.store?.appName, entry.store?.tags?.join(' ')].filter(Boolean).join(' ').toLowerCase().includes(search)) continue
    const matches = { all: true, installed: installed === true, uninstalled: installed === false, updates: installed && updateAvailable }
    for (const key of Object.keys(counts)) if (matches[key]) counts[key]++
    if (matches[filter]) shown.push(entry)
  }
  if (sort === 'name') shown.sort((a, b) => (a.app.name || a.key).localeCompare(b.app.name || b.key, 'zh-CN'))
  if (sort === 'recent') {
    const time = entry => Date.parse(entry.ext?.installedAt || entry.app.installedAt) || 0
    shown.sort((a, b) => time(b) - time(a))
  }
  return { shown, counts }
}

// The first command occupies the main slot. Stop and uninstall are dialog-only.
export function appCommands(entry, { ready = true, loading, busy, staging, canOpen } = {}) {
  const { app, ext, installed, updateAvailable, kind } = entry
  const toolbox = kind === 'toolbox'
  const pending = busy || EXTERNAL_TRANSITIONAL_STATUSES.has(ext?.status)
  const blocked = !toolbox && !ready ? '请等待读取应用中心状态，或重试'
    : app.sourcePaused ? '请先恢复应用源'
    : !toolbox && app.available === false ? '当前平台暂无可用安装包'
    : !toolbox && (staging || pending) ? '正在处理应用，请稍候' : ''
  if (!installed) {
    const label = installed === null ? (loading ? '读取中' : '状态未知') : '安装'
    if (kind === 'fnos') return [{ action: 'fnos-install', label, reason: blocked || (installed !== false ? '请先确认安装状态' : '') }]
    return [{ action: 'install', label, reason: blocked || (installed === null ? '请先确认安装状态' : '') }]
  }
  const primary = []
  const extra = []
  if (updateAvailable) {
    const update = { action: 'update', label: '更新', reason: blocked }
    if (blocked) extra.push(update)
    else primary.push(update)
  }
  if (ext?.control?.isStartStop && !pending) {
    if (ext.status === 'running') extra.push({ action: 'stop', label: '停止' })
    else primary.push({ action: 'start', label: '启动' })
  }
  if (toolbox || (canOpen && ext?.status === 'running')) primary.push({ action: 'open', label: '打开', reason: pending ? '应用正在处理中' : '' })
  if (toolbox || (ext?.control?.isUninstall && !pending)) extra.push({ action: 'uninstall', label: '卸载' })
  if (!primary.length) {
    primary.push({ action: 'open', label: pending ? '处理中' : '打开', reason: pending ? '应用正在处理中' : '应用中心未提供可打开的页面' })
  }
  return [...primary, ...extra]
}

export function createAppsController({
  api,
  openFnosPage,
  pickFnosFile,
  setView,
  isToolEnabled,
  getCurrentView,
  updateEnabled = () => true,
  onAppsChanged,
  onOverviewChanged,
  showToast,
}) {
  const storeOptions = document.body.dataset.storeFeatures?.split(' ')
  const allowed = id => !storeOptions || storeOptions.includes(id)
  const online = allowed('official') || allowed('thirdParty')
  const permit = (action, entry) => {
    if (!storeOptions || action === 'open') return true
    if (entry.kind !== 'toolbox' && !allowed('fnos')) return false
    if (action === 'uninstall' && ['fn.toolbox.netdiag', 'fn.toolbox.monitor'].includes(entry.key)) return false
    const capability = { install: 'install', 'fnos-install': 'install', update: 'updateApps',
      stop: 'control', start: 'control', uninstall: 'uninstall' }[action]
    return allowed(capability)
  }
  if (storeOptions) {
    for (const option of document.querySelectorAll('#apps-source-filter option')) {
      const required = { fnos: 'fnos', local: 'fnos', thirdparty: 'thirdParty' }[option.value]
      if (required && !allowed(required)) option.remove()
    }
  }
  const state = {
    apps: [],
    sources: [],
    revision: 0,
    repairRequired: false,
    repairMessage: '',
    filter: 'all',
    source: 'all',
    type: 'all',
    sort: 'default',
    query: '',
    about: null,
    sourcePreview: null,
    confirmAction: null,
    activeAppId: null,
    activeDetail: null,
    actionResults: {},
    actionBusy: new Set(),
    loadingApps: false,
    updateBusy: false,
    updateApply: null,
    sourceBusy: false,
    externalApps: [],
    externalLoaded: false,
    externalLoading: false,
    checkingStatus: false,
    statusRead: 0,
    storeIndex: null,
    storeLoading: false,
    storeTime: 0,
    storeCached: false,
    storeError: false,
    page: 1,
    pageFilter: '',
    externalError: '',
    externalBusy: new Set(),
    externalStageBusy: false,
    category: 'all',
    preferences: defaultPreferences(),
    preferencesLoaded: false,
    pendingView: null,
    storeReviewMode: false,
  }

  const nav = document.querySelector('#my-apps-nav')
  const appsGrid = document.querySelector('#apps-grid')
  const appTools = document.querySelector('#app-tools')
  const detailsDialog = document.querySelector('#app-details-dialog')
  const detailsBody = document.querySelector('#app-details-body')
  const detailsActions = document.querySelector('#app-details-actions')
  const storeView = createStoreView({
    element,
    formatSize: formatUpdateSize,
    fetchDetail: (appName, signal) => appCenterRequest('GET',
      '/app-center/v1/app/detail?language=zh-CN&appName=' + encodeURIComponent(appName) + '&isBanner=false', undefined, signal),
  })
  async function openSettings(appName) {
    if (!allowed('fnos') || state.storeReviewMode || !openFnosPage) return false
    try {
      return await openFnosPage(settingsAnchor(appName))
    } catch { return false }
  }
  const installer = createFnosInstaller({
    element,
    icon: app => launcherIcon({ ...iconModel('fnos:' + app.appName, app), iconUrl: app.icon }),
    request: appCenterRequest,
    volumes: signal => api('api/external/install-volumes', { signal, cache: 'no-store' }),
    installed: fetchExternalApps,
    available: app => allowed('fnos') && allowed(app.upgrade ? 'updateApps' : 'install') && !state.storeReviewMode && !state.repairRequired && (app.staged
      ? actionDialog.open && state.externalStageBusy && !state.externalBusy.has(app.appName)
      : !state.externalStageBusy &&
      externalStatusReady() && state.storeIndex?.get(app.appName) === app && app.status === 'noinstall' &&
      !state.externalBusy.has(app.appName) && !state.externalApps.some(item => item.appName === app.appName)),
    async refresh(appName) {
      await loadExternalApps({ silent: true })
      if (!appName) void loadFnosCatalog()
      return state.externalApps.find(item => item.appName === appName)
    },
    openSettings, pickFile: pickFnosFile, formatSize: formatUpdateSize,
  })
  const appsError = document.querySelector('#apps-error')
  const appsStatus = document.querySelector('#apps-status')
  const sourceList = document.querySelector('#apps-sources-list')
  const appsCount = document.querySelector('#apps-count')
  const appsInstallFpk = document.querySelector('#apps-install-fpk')
  const fpkFileInput = document.querySelector('#apps-fpk-file')
  const repairBanner = document.querySelector('#apps-repair-banner')
  const repairMessage = document.querySelector('#apps-repair-message')
  const filterTabs = [...document.querySelectorAll('#apps-filter-tabs [data-app-filter]')]
  const categoryTabs = [...document.querySelectorAll('#apps-category-tabs [data-app-category]')]
  const viewSwitch = [...document.querySelectorAll('#apps-view-switch [data-apps-view]')]
  const searchInput = document.querySelector('#apps-search')
  const facets = {
    source: document.querySelector('#apps-source-filter'),
    type: document.querySelector('#apps-type-filter'),
    sort: document.querySelector('#apps-sort'),
  }
  const resetFilters = document.querySelector('#apps-reset')
  const retryExternal = document.querySelector('#apps-retry')
  const storeNotice = document.querySelector('#fnos-notice')
  const storeRetry = document.querySelector('#fnos-retry')
  const pages = document.querySelector('#apps-pages')
  const previousPage = document.querySelector('#apps-prev')
  const nextPage = document.querySelector('#apps-next')
  const pageNumber = document.querySelector('#apps-page-number')
  const sourceDialog = document.querySelector('#apps-config-dialog')
  const appConfigDialog = document.querySelector('#app-config-dialog')
  const appConfigForm = document.querySelector('#app-config-form')
  const appConfigName = document.querySelector('#app-config-name')
  const appConfigDesktopNote = document.querySelector('#app-config-desktop-note')
  const appConfigSave = document.querySelector('#app-config-save')
  const appConfigMeta = document.querySelector('#app-config-meta')
  const appConfigOverview = document.querySelector('#app-config-overview')
  const appConfigMenu = document.querySelector('#app-config-menu')
  const appConfigShowIcon = document.querySelector('#app-config-show-icon')
  const appConfigIconPreview = document.querySelector('#app-config-icon-preview')
  const appConfigIconFile = document.querySelector('#app-config-icon-file')
  const appConfigIconUpload = document.querySelector('#app-config-icon-upload')
  const appConfigIconReset = document.querySelector('#app-config-icon-reset')
  const appConfigError = document.querySelector('#app-config-error')
  const overviewConfigDialog = document.querySelector('#overview-config-dialog')
  const overviewConfigForm = document.querySelector('#overview-config-form')
  const overviewConfigApps = document.querySelector('#overview-config-apps')
  const overviewConfigBody = overviewConfigForm.querySelector('.overview-config-body')
  const overviewSortClicks = document.querySelector('#overview-sort-clicks')
  const appsConfigButton = document.querySelector('#apps-config')
  const appsOverviewConfigButton = document.querySelector('#apps-overview-config')
  const sourceForm = document.querySelector('#source-form')
  const sourcePreview = document.querySelector('#source-preview')
  const sourceError = document.querySelector('#source-error')
  const sourceConfirm = document.querySelector('#source-confirm-button')
  const actionDialog = document.querySelector('#app-action-dialog')
  const actionTitle = document.querySelector('#app-action-title')
  const actionBody = document.querySelector('#app-action-body')
  const actionError = document.querySelector('#app-action-error')
  const actionConfirm = document.querySelector('#app-action-confirm')
  const updateDialog = document.querySelector('#update-dialog')
  const updateBody = document.querySelector('#update-dialog-body')
  const appViewTitle = document.querySelector('#app-view-title')
  const appViewMeta = document.querySelector('#app-view-meta')
  const appViewBody = document.querySelector('#app-view-body')
  const appViewError = document.querySelector('#app-view-error')
  const appViewRefresh = document.querySelector('#app-view-refresh')
  const appViewUninstall = document.querySelector('#app-view-uninstall')

  function showAppsError(message) {
    if (!appsError) return
    appsError.textContent = message || ''
    appsError.hidden = !message
  }

  function setStatus(message) {
    if (appsStatus) appsStatus.textContent = message || ''
  }

  function customIconFor(key) {
    const pref = state.preferences?.apps?.[key]
    if (!pref?.customIcon) return ''
    return `api/ui/app-icon?key=${encodeURIComponent(key)}&v=${encodeURIComponent(pref.customIcon)}`
  }
  function showIconFor(key) { return state.preferences?.apps?.[key]?.showIcon !== false }
  function iconModel(key, app, ext) {
    return {
      key, app, name: app.name || ext?.name || ext?.appName || key,
      view: app.builtin ? app.entry?.view : null,
      showIcon: showIconFor(key),
      iconUrl: customIconFor(key) || defaultIconUrl(ext || app),
    }
  }

  function appById(id) {
    return state.apps.find(app => app.id === id) || null
  }

  function installedApp(id) {
    return state.apps.find(app => app.id === id && app.installed) || null
  }

  function syncActiveClass() {
    const current = getCurrentView()
    for (const item of document.querySelectorAll('#my-apps-nav .side-item')) {
      const view = item.dataset.view || ''
      const active = view === current || (view.startsWith('app/') && view === current)
      item.classList.toggle('active', active)
    }
  }

  function renderNavigation() {
    if (!nav) return
    const installed = installedEntries()
    const items = installed.filter(entry => entry.menu).sort((a, b) => a.menuOrder - b.menuOrder)
    const current = getCurrentView()
    nav.replaceChildren()
    if (!items.length) {
      const empty = element('p', 'side-apps-empty', '暂无应用')
      nav.append(empty)
    } else {
      for (const item of items) {
        const button = element('button', 'side-item')
        button.type = 'button'
        button.append(launcherIcon(item))
        if (item.ext) {
          button.dataset.externalMenuApp = item.ext.appName
          button.title = item.name
          if (item.ext.control?.isOpen && item.url) button.dataset.externalMenuUrl = item.url
          button.append(element('span', 'side-app-name', item.name))
        } else {
          const app = item.app
          button.dataset.view = item.view
          button.dataset.appId = app.id
          button.title = app.name
          if (current === item.view) button.classList.add('active')
          button.append(element('span', 'side-app-name', app.name))
        }
        nav.append(button)
      }
    }
    if (appsCount) appsCount.textContent = String(installed.length)
  }

  function renderSources() {
    if (!sourceList) return
    const children = []
    const builtin = element('article', 'apps-source-item apps-source-builtin')
    const builtinMain = element('div', 'apps-source-main')
    builtinMain.append(
      element('strong', '', '应用岛内置目录'),
      element('p', 'form-note', '随签名主包发布的官方应用，离线可用；无需联网或信任配置。'),
    )
    const builtinActions = element('div', 'apps-source-actions')
    if (allowed('official') && state.about?.repos?.github) {
      const github = element('button', 'button secondary', '添加 GitHub 官方源')
      github.type = 'button'
      github.dataset.sourcePreset = 'github'
      builtinActions.append(github)
    }
    if (allowed('official') && state.about?.repos?.gitee) {
      const gitee = element('button', 'button secondary', '添加 Gitee 官方源')
      gitee.type = 'button'
      gitee.dataset.sourcePreset = 'gitee'
      builtinActions.append(gitee)
    }
    builtin.append(builtinMain, builtinActions)
    children.push(builtin)
    for (const source of state.sources) {
      const item = element('article', `apps-source-item${source.paused ? ' paused' : ''}`)
      const main = element('div', 'apps-source-main')
      const head = element('div', 'apps-source-head')
      head.append(
        element('strong', '', source.name || source.id),
        element('span', 'app-badge', SOURCE_TYPE_LABELS[source.platform] || source.platform),
        source.paused ? element('span', 'app-badge warn', '已暂停') : element('span', 'app-badge ok', '已启用'),
      )
      const meta = element('p', 'form-note')
      meta.textContent = `${source.owner}/${source.repo} · 分支 ${source.branch} · ${source.dir || '根目录'} · ${source.entriesCount ?? source.entries ?? 0} 个应用 · 指纹 ${shortFingerprint(source.fingerprint)}`
      const line = element('p', 'form-note')
      line.textContent = `目录序号 ${source.sequence} · 最近刷新 ${formatDate(source.lastRefreshAt)}${source.lastError ? ` · 上次错误：${source.lastError}` : ''}`
      main.append(head, meta, line)
      const actions = element('div', 'apps-source-actions')
      const refresh = element('button', 'button secondary', '刷新')
      refresh.type = 'button'
      refresh.dataset.sourceAction = 'refresh'
      refresh.dataset.sourceId = source.id
      refresh.disabled = state.sourceBusy || source.paused
      const pause = element('button', 'button secondary', source.paused ? '继续' : '暂停')
      pause.type = 'button'
      pause.dataset.sourceAction = 'toggle'
      pause.dataset.sourceId = source.id
      pause.disabled = state.sourceBusy
      const remove = element('button', 'button secondary danger-text', '移除')
      remove.type = 'button'
      remove.dataset.sourceAction = 'remove'
      remove.dataset.sourceId = source.id
      remove.disabled = state.sourceBusy
      actions.append(refresh, pause, remove)
      item.append(main, actions)
      children.push(item)
    }
    sourceList.replaceChildren(...children)
  }

  function allEntries() {
    const entries = []
    for (const app of state.apps) {
      if (app.type === 'external') {
        const info = externalCatalogState(app)
        entries.push({
          kind: 'catalog', key: app.id, app, ext: info.installed,
          installed: info.installed ? true : externalStatusReady() ? false : null, updateAvailable: info.updateAvailable,
          category: classifyToolboxApp(app), official: (app.source?.official ?? (app.source?.sourceId === 'fn.toolbox.official')),
          docker: app.kind === 'docker' || Boolean(info.installed?.docker),
        })
      } else {
        entries.push({
          kind: 'toolbox', key: app.id, app,
          installed: Boolean(app.installed), updateAvailable: Boolean(app.updateAvailable),
          category: classifyToolboxApp(app), official: Boolean(app.builtin) || (app.source?.official ?? (app.source?.sourceId === 'fn.toolbox.official')),
          docker: false,
        })
      }
    }
    if (!state.storeReviewMode && state.externalLoaded) {
      const catalogNames = new Set(state.apps.filter(app => app.type === 'external').map(app => app.appname))
      for (const ext of state.externalApps) {
        if (catalogNames.has(ext.appName)) continue
        entries.push({
          kind: 'external', key: `external:${ext.appName}`, app: ext, ext,
          installed: true, updateAvailable: false,
          category: classifyExternalApp(ext), official: false, docker: Boolean(ext.docker),
        })
      }
    }
    return entries
  }
  function externalStatusReady() {
    return state.externalLoaded && !state.externalLoading && !state.externalError
  }

  function catalogEntries() {
    const entries = allEntries()
    if (state.storeReviewMode || !allowed('fnos')) return entries
    const merged = mergeStore(entries, state.storeIndex, true, state.source === 'fnos')
    if (state.externalLoaded) return merged
    return merged.map(entry => entry.kind === 'fnos' ? { ...entry, installed: null } : entry)
  }

  const CATALOG_TTL = 15 * 60 * 1000
  let storeRequest, storeController, nextBackgroundCheck = 0
  async function loadFnosCatalog(force = false) {
    if (!allowed('fnos')) return true
    if (state.storeReviewMode) return false
    if (storeRequest && !force) return storeRequest
    storeController?.abort()
    const controller = storeController = new AbortController()
    state.storeLoading = true
    state.storeError = false
    renderAppsView()
    const sync = async () => {
      const timer = setTimeout(() => controller.abort(), 30000)
      try {
        const remote = await loadStoreIndex(page => appCenterRequest('GET',
          '/app-center/v1/app/list?language=zh-CN' + (page > 1 ? '&page=' + page : ''), undefined,
          controller.signal, force ? 'reload' : 'no-cache'))
        if (controller.signal.aborted || state.storeReviewMode) return false
        if (!remote.size && state.storeIndex?.size) throw new Error('飞牛目录返回空结果')
        state.storeIndex = reconcileListing(state.storeIndex, remote).index
        state.storeTime = Date.now()
        state.storeCached = false
        void saveListing(state.storeIndex, state.storeTime)
        return true
      } catch {
        if (controller === storeController && !state.storeReviewMode) state.storeError = true
        return false
      } finally {
        clearTimeout(timer)
        if (controller === storeController) {
          state.storeLoading = false
          storeRequest = null
          renderAppsView()
        }
      }
    }
    return storeRequest = sync()
  }

  function showCatalog() {
    renderAppsView()
    if (state.storeReviewMode || state.storeLoading || Date.now() < nextBackgroundCheck) return
    nextBackgroundCheck = Date.now() + CATALOG_TTL
    if (allowed('fnos') && !state.storeIndex) {
      void cachedListing().then(cached => {
        if (cached && !state.storeReviewMode && !state.storeIndex) {
          state.storeIndex = cached.index
          state.storeTime = cached.time
          state.storeCached = true
          renderAppsView()
        }
      })
    }
    void refreshAllSources(true)
  }
  function externalCatalogState(app) {
    if (!app || app.type !== 'external') return null
    const installed = state.externalApps.find(item => item.appName === app.appname) || null
    const installedVersion = installed?.version || null
    const updateAvailable = Boolean(installed && installedVersion && compareVersionStrings(app.version, installedVersion) > 0)
    return { installed, installedVersion, updateAvailable }
  }

  function describeApp(entry) {
    const { kind, key, app, ext, installed, updateAvailable, category, docker } = entry
    const toolbox = kind === 'toolbox'
    const current = ext?.version || app.installedVersion
    const latest = toolbox ? app.latestVersion : app.version
    const version = current && updateAvailable && latest ? `v${current} → v${latest}` : `v${current || latest || '—'}`
    const type = FORMATS[catalogType(entry)]
    const source = ORIGINS[catalogOrigin(entry)]
    const status = installed === null ? (state.externalLoading ? '读取中' : '状态未知')
      : ext ? externalStatusLabel(ext) : installed ? '已安装' : '未安装'
    const warnings = []
    if (kind === 'catalog' && app.privilege === 'root') warnings.push('root 权限')
    if (app.sourcePaused) warnings.push('来源暂停')
    const summary = kind === 'fnos' ? [type, app.beta && '测试版', app.download !== null && (app.download.toLocaleString('zh-CN') + ' 次下载')].filter(Boolean).join(' · ')
      : app.summary || (toolbox ? '' : docker
      ? '由飞牛应用中心通过 Docker Compose 管理容器。'
      : '通过飞牛应用中心管理原生应用。')
    const commands = appCommands(entry, {
      ready: externalStatusReady(), loading: state.externalLoading,
      busy: ext && state.externalBusy.has(ext.appName), staging: state.externalStageBusy,
      canOpen: ext && Boolean(externalServiceUrl(ext)),
    }).filter(item => permit(item.action, entry))
    if (!commands.length) commands.push({ action: 'view', label: '仅浏览', reason: '当前未开放此操作' })
    const icon = iconModel(key, app, ext)
    if (!icon.iconUrl && entry.store?.icon) {
      icon.iconUrl = entry.store.icon
      icon.storeIcon = true
    }
    return {
      ...icon, type, source, version, summary, status, warnings, commands,
      category: CATEGORY_LABELS[category] || '其他',
    }
  }

  function commandButton(entry, command, primary) {
    const { action, label, reason } = command
    const button = element('button', 'button ' + (primary ? 'primary' : 'secondary'), label)
    button.type = 'button'
    button.disabled = Boolean(reason)
    if (reason) button.title = reason
    if (action === 'uninstall') button.classList.add('danger-text')
    if (action === 'fnos-install') {
      button.dataset.fnosInstall = entry.store.appName
      button.setAttribute('aria-haspopup', 'dialog')
      button.setAttribute('aria-controls', 'fnos-install')
    } else if (entry.kind === 'toolbox') {
      button.dataset.appAction = action
      button.dataset.appId = entry.key
    } else if (action === 'install' || action === 'update') {
      button.dataset.externalCatalogAction = 'install'
      button.dataset.catalogAppId = entry.key
    } else if (entry.ext) {
      button.dataset.externalAction = action
      button.dataset.externalAppId = entry.ext.appName
    }
    return button
  }

  function renderAppActions(entry, info, row) {
    const actions = element('div', row ? 'app-row-actions' : 'app-card-actions')
    const tools = appTools.content.cloneNode(true)
    const config = tools.querySelector('.app-config-button')
    config.dataset.appConfigKey = entry.key
    config.disabled = !entry.installed
    config.title = entry.installed ? '高级配置' : entry.installed === null ? '安装状态未知' : '安装后可设置'
    config.setAttribute('aria-label', '设置 ' + info.name + (config.disabled ? '，' + config.title : ''))
    const more = tools.querySelector('.app-more-button')
    more.dataset.appMoreKey = entry.key
    more.title = '更多操作'
    more.setAttribute('aria-label', '更多操作 ' + info.name)
    actions.append(commandButton(entry, info.commands[0], true), tools)
    return actions
  }

  function renderAppCard(entry, mode) {
    const { app, kind, installed, updateAvailable } = entry
    const info = describeApp(entry)
    const row = mode !== 'card'
    const card = element('article', 'app-card')
    if (installed) card.classList.add('installed')
    if (kind !== 'external') card.dataset.appId = entry.key
    if (kind !== 'toolbox') {
      card.classList.add('external-card')
      if (kind === 'fnos') card.classList.add('fnos-card')
      card.dataset.externalApp = app.appname || app.appName
      if (kind === 'catalog') card.classList.add('external-catalog-card')
    }
    const head = element('div', 'app-card-head')
    const title = element('div', 'app-card-title')
    const top = element('div', 'app-card-title-row')
    const name = element('h3', '', info.name)
    name.title = info.name
    top.append(name, element('span', 'app-version', info.version))
    title.append(top, element('p', 'app-card-meta', [info.source, info.category].join(' · ')))
    head.append(launcherIcon(info), title)
    card.append(head)
    const stateText = updateAvailable ? '可更新' : info.status
    if (row) {
      const status = element('span', 'app-row-status', stateText)
      status.dataset.state = updateAvailable ? 'updates' : installed ? 'installed' : 'other'
      title.append(element('span', 'app-row-note', stateText))
      if (info.warnings.length) title.append(element('span', 'app-row-warning', info.warnings.join(' · ')))
      card.append(element('p', 'app-row-summary', info.summary), status)
    } else {
      const badges = element('div', 'app-card-badges')
      badges.append(element('span', 'app-badge', info.type))
      badges.append(element('span', 'app-badge' + (installed ? ' ok' : ''), info.status))
      if (updateAvailable) badges.append(element('span', 'app-badge warn', '可更新'))
      for (const label of info.warnings) badges.append(element('span', 'app-badge warn', label))
      if (app.runtime?.background) badges.append(element('span', 'app-badge', '有后台任务'))
      if (app.permissions?.length) badges.append(element('span', 'app-badge', app.permissions.length + ' 项权限'))
      card.append(element('p', 'app-card-summary', info.summary), badges)
    }
    card.append(renderAppActions(entry, info, row))
    return card
  }

  function renderDetails(entry) {
    const { app, kind, ext, key } = entry
    const info = describeApp(entry)
    const identity = element('section', 'app-details-identity')
    const name = element('h3', '', info.name)
    name.id = 'app-details-name'
    const title = element('div')
    const meta = element('p', '', info.type + ' · ' + info.category)
    const status = element('span', 'app-badge' + (entry.installed ? ' ok' : ''), info.status)
    meta.append(status)
    title.append(name, meta)
    identity.append(launcherIcon(info), title)
    detailsBody.replaceChildren(identity)
    if (info.summary && kind !== 'fnos') detailsBody.append(element('p', 'app-details-summary', info.summary))
    if (entry.store) {
      const section = element('section', 'fnos-info')
      detailsBody.append(section)
      void storeView.show(entry.store, section, kind)
    }
    const facts = element('dl', 'app-details-facts')
    const addFact = (label, value) => {
      if (value) facts.append(element('dt', '', label), element('dd', '', value))
    }
    addFact('版本', info.version)
    addFact('来源', info.source + (app.sourcePaused ? '（已暂停）' : ''))
    if (app.source?.name && !app.builtin) addFact('仓库', app.source.name)
    addFact('发布者', app.publisherName || app.publisherId)
    addFact('应用标识', app.appname || ext?.appName || app.appName || key)
    if (app.runtime?.background) addFact('后台任务', '支持后台运行')
    detailsBody.append(facts)
    if (kind === 'fnos') {
      if (allowed('install')) detailsBody.append(element('p', 'fnos-install-note', '在应用岛内选择存储空间、填写安装向导并确认权限。下载和安装由飞牛完成。'))
      detailsActions.replaceChildren(commandButton(entry, info.commands[0], true))
      return
    }
    const permissions = element('section', 'app-details-permissions')
    permissions.append(element('h4', '', '权限说明'))
    if (kind === 'toolbox' && app.permissions?.length) {
      for (const { capability, reason } of app.permissions) {
        const line = element('p', '', reason)
        line.append(element('code', '', capability))
        permissions.append(line)
      }
    } else if (kind === 'toolbox') {
      permissions.append(element('p', '', permissionSummary(app)))
    } else if (kind === 'catalog' && app.privilege) {
      const elevated = app.privilege === 'root'
      const text = elevated ? '目录中的安装包声明使用 root 权限，请确认信任发布者。'
        : '目录中的安装包使用独立应用账号运行。'
      permissions.append(element('p', elevated ? 'app-details-warning' : '', text))
    } else {
      permissions.append(element('p', '', '运行权限由飞牛管理，可在应用中心查看。'))
    }
    detailsBody.append(permissions)
    for (const { label, reason } of info.commands) {
      if (reason) detailsBody.append(element('p', 'app-details-warning', label + ' · ' + reason))
    }
    const [main, ...extra] = info.commands
    detailsActions.replaceChildren(...extra.reverse().map(item => commandButton(entry, item, false)), commandButton(entry, main, true))
    if (allowed('install') && kind === 'catalog' && entry.installed === false && entry.store?.status === 'noinstall') {
      const alternative = commandButton(entry, { action: 'fnos-install', label: '从飞牛安装',
        reason: !externalStatusReady() || state.externalStageBusy ? '请稍候' : '' }, false)
      detailsActions.prepend(alternative)
      detailsActions.lastElementChild.textContent = '从订阅源安装'
    }
  }

  function openDetails(key) {
    const entry = catalogEntries().find(item => item.key === key)
    if (!entry || state.repairRequired) return
    detailsDialog.dataset.key = key
    renderDetails(entry)
    openDialog(detailsDialog)
    detailsBody.scrollTop = 0
  }

  function renderAppsGrid(entries) {
    if (!appsGrid) return
    if (state.repairRequired) { appsGrid.replaceChildren(); return }
    const mode = state.pendingView || state.preferences.appsViewMode
    appsGrid.className = 'apps-grid view-' + mode
    if (!entries.length) {
      const empty = element('div', 'empty apps-empty')
      const loading = state.externalLoading || state.storeLoading
      const title = loading ? '正在读取飞牛应用中心…' : resetFilters.disabled ? '应用列表为空' : '没有符合条件的应用'
      empty.append(element('h3', '', title))
      if (!loading) empty.append(element('p', '', '调整筛选条件，或在“应用源”中添加目录。'))
      appsGrid.replaceChildren(empty)
      return
    }
    appsGrid.replaceChildren(...entries.map(entry => renderAppCard(entry, mode)))
  }

  function renderAppsView() {
    if (repairBanner) {
      repairBanner.hidden = !state.repairRequired
      if (repairMessage) repairMessage.textContent = state.repairMessage || '应用注册表需要修复'
    }
    const { counts, shown } = unifiedEntries(catalogEntries(), state)
    for (const tab of filterTabs) {
      const active = tab.dataset.appFilter === state.filter
      tab.classList.toggle('active', active)
      tab.setAttribute('aria-pressed', String(active))
      tab.querySelector('span').textContent = counts[tab.dataset.appFilter]
    }
    for (const tab of categoryTabs) {
      const active = tab.dataset.appCategory === state.category
      tab.classList.toggle('active', active)
      tab.setAttribute('aria-pressed', String(active))
    }
    for (const button of viewSwitch) {
      const active = button.dataset.appsView === (state.pendingView || state.preferences.appsViewMode)
      button.disabled = !state.preferencesLoaded
      button.classList.toggle('active', active)
      button.setAttribute('aria-pressed', String(active))
    }
    for (const [key, input] of Object.entries(facets)) input.value = state[key]
    resetFilters.disabled = !state.query && state.sort === 'default' &&
      [state.filter, state.source, state.type, state.category].every(key => key === 'all')
    retryExternal.hidden = !state.externalError || state.externalLoading
    const notice = state.externalLoading ? '正在读取飞牛应用…' : state.externalError ? '飞牛应用读取失败，部分安装状态未知'
      : state.sort === 'recent' ? '安装时间未知的应用排在最后' : ''
    const time = state.storeTime ? new Date(state.storeTime).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' }) : ''
    setStatus('共 ' + shown.length + ' 个应用' + (notice ? ' · ' + notice : time ? ' · 同步于 ' + time : ''))
    storeNotice.hidden = state.storeReviewMode || (!state.storeLoading && !state.storeError && !state.storeCached)
    storeNotice.querySelector('span').textContent = state.storeLoading
      ? state.storeIndex ? '正在后台同步飞牛商店，当前显示本地目录。' : '正在读取飞牛商店目录…'
      : state.storeIndex ? '飞牛商店暂时无法连接，显示上次同步的目录。' : '飞牛目录暂不可用，其他来源仍可浏览。'
    storeRetry.hidden = !state.storeError
    const filter = JSON.stringify([state.filter, state.query, state.category, state.type, state.source, state.sort])
    const size = 48
    const last = Math.max(1, Math.ceil(shown.length / size))
    state.page = (filter === state.pageFilter) ? Math.min(state.page, last) : 1
    state.pageFilter = filter
    pages.hidden = last <= 1 || state.repairRequired
    previousPage.disabled = state.page === 1
    nextPage.disabled = state.page === last
    pageNumber.textContent = state.page + ' / ' + last
    renderAppsGrid(shown.slice((state.page - 1) * size, state.page * size))
    if (detailsDialog.open) {
      const current = shown.find(entry => entry.key === detailsDialog.dataset.key)
      if (current && !state.repairRequired) renderDetails(current)
      else closeDialog(detailsDialog)
    }
    renderSources()
  }

  function updateAboutUi() {
    const about = state.about
    if (!about) return
    const versionText = `v${about.version}`
    for (const id of ['sidebar-version', 'about-version']) {
      const node = document.getElementById(id)
      if (node) node.textContent = versionText
    }
    const channel = document.getElementById('about-channel')
    if (channel) channel.textContent = CHANNEL_LABELS[about.channel] || about.channel || '开发版'
    const edition = document.getElementById('about-edition')
    if (edition) edition.textContent = EDITION_LABELS[about.edition] || about.edition || '高级版'
    const github = document.getElementById('footer-github')
    const gitee = document.getElementById('footer-gitee')
    const aboutGithub = document.getElementById('about-github')
    const aboutGitee = document.getElementById('about-gitee')
    if (about.repos?.github) {
      for (const node of [github, aboutGithub]) if (node) node.href = about.repos.github
    }
    if (about.repos?.gitee) {
      for (const node of [gitee, aboutGitee]) if (node) node.href = about.repos.gitee
    }
    renderUpdateStatus()
  }

  function updateResult() {
    return state.about?.lastResult || null
  }

  function updateStateInfo(result) {
    if (state.updateBusy) return { state: 'busy', label: '正在检测更新' }
    if (!result) return { state: 'idle', label: '检测更新' }
    if (result.ok === false) return { state: 'error', label: result.error || '检查更新失败' }
    if (result.available) return { state: 'update', label: `发现新版本 v${result.latestVersion}` }
    if (result.switchOptions?.canSwitchToAdvanced) return { state: 'update', label: `可升级高级版 v${result.switchOptions.advancedVersion}` }
    if (result.switchOptions?.canSwitchToStandard) return { state: 'update', label: `可切换到标准版 v${result.switchOptions.standardVersion}` }
    return { state: 'ok', label: `当前已是最新版本 v${result.currentVersion}` }
  }

  function renderUpdateStatus() {
    const result = updateResult()
    const info = updateStateInfo(result)
    for (const id of ['footer-update-status', 'about-update-status']) {
      const node = document.getElementById(id)
      if (!node) continue
      node.dataset.state = info.state
      node.title = info.label
      node.setAttribute('aria-label', info.label)
    }
    const button = document.getElementById('footer-update-check')
    if (button) {
      button.disabled = state.updateBusy || updateApplyBusy()
      button.title = state.updateBusy ? '正在检测更新' : '检测更新'
      button.setAttribute('aria-label', button.title)
    }
    const aboutButton = document.getElementById('about-update-check')
    if (aboutButton) {
      aboutButton.disabled = state.updateBusy || updateApplyBusy()
      aboutButton.title = state.updateBusy ? '正在检测更新' : '检测更新'
      aboutButton.setAttribute('aria-label', aboutButton.title)
    }
  }

  function openDialog(dialog) {
    if (!dialog || dialog.open) return
    if (typeof dialog.showModal === 'function') dialog.showModal()
    else dialog.setAttribute('open', '')
  }

  function closeDialog(dialog) {
    if (!dialog) return
    if (typeof dialog.close === 'function') dialog.close()
    else dialog.removeAttribute('open')
  }

  function showConfirm({ title, description, details = [], confirmLabel = '确认', danger = false, onConfirm }) {
    state.confirmAction = onConfirm
    if (actionTitle) actionTitle.textContent = title
    if (actionError) {
      actionError.textContent = ''
      actionError.hidden = true
    }
    if (actionBody) {
      const children = []
      if (description) children.push(element('p', '', description))
      if (details.length) {
        const list = element('ul', 'app-action-details')
        for (const detail of details) list.append(element('li', '', detail))
        children.push(list)
      }
      actionBody.replaceChildren(...children)
    }
    if (actionConfirm) {
      actionConfirm.textContent = confirmLabel
      actionConfirm.className = `button ${danger ? 'danger' : 'primary'}`
      actionConfirm.disabled = false
    }
    openDialog(actionDialog)
  }

  async function refreshApps({ notify = false } = {}) {
    if (state.loadingApps) return
    state.loadingApps = true
    try {
      const data = await api('api/apps')
      state.apps = Array.isArray(data.apps) ? data.apps : []
      state.sources = Array.isArray(data.sources) ? data.sources : []
      state.revision = data.revision || 0
      state.repairRequired = Boolean(data.repairRequired)
      state.repairMessage = data.repairMessage || ''
      showAppsError('')
      renderNavigation()
      renderAppsView()
      if (allowed('fnos') && !state.storeReviewMode && !state.externalLoading) void loadExternalApps({ silent: true })
      if (notify) await onAppsChanged()
    } catch (error) {
      showAppsError('应用列表暂时无法连接。已保留原目录，可点“刷新目录”重试。')
    } finally {
      state.loadingApps = false
    }
  }

  async function loadAbout() {
    try {
      state.about = await api('api/about')
      updateAboutUi()
    } catch (error) {
      const footerStatus = document.getElementById('footer-update-status')
      if (footerStatus) footerStatus.textContent = '版本信息读取失败'
    }
  }

  function editionName(edition) {
    return edition === 'standard' ? '标准版' : '高级版'
  }

  function sleep(ms) {
    return new Promise(resolve => setTimeout(resolve, ms))
  }

  function formatUpdateSize(bytes) {
    if (!Number.isFinite(bytes)) return '—'
    if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
    if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KB`
    return `${bytes} B`
  }

  function updateApplyBusy() {
    return Boolean(state.updateApply?.busy)
  }

  async function appCenterRequest(method, path, body, signal, cache = 'no-store', options = {}) {
    if (storeOptions) {
      const selfUpdate = options.selfUpdate === true
      if (selfUpdate && !allowed('checkUpdates')) throw new Error('在线更新功能已关闭')
      if (!selfUpdate && !allowed('fnos')) throw new Error('飞牛目录功能已关闭')
      if (method !== 'GET' && !path.endsWith('/status')) {
        if (selfUpdate) {
          const latest = await api('api/about')
          const enabled = Array.isArray(latest.storeFeatures) ? latest.storeFeatures : []
          if (latest.storeRevision !== Number(document.body.dataset.storeRevision) || !enabled.includes('checkUpdates')) {
            throw new Error('操作未开放或可用功能已变化，请刷新后重试')
          }
        } else {
          const required = path.endsWith('/install/task') ? ['install']
            : path.endsWith('/update/task') ? ['updateApps']
            : path.endsWith('/download/task') ? ['install', 'updateApps']
            : path.endsWith('/uninstall/start') ? ['uninstall']
            : /\/(start|stop)\/start$/.test(path) ? ['control'] : []
          const latest = await api('api/about')
          const enabled = Array.isArray(latest.storeFeatures) ? latest.storeFeatures : []
          if (latest.storeRevision !== Number(document.body.dataset.storeRevision) ||
              !enabled.includes('fnos') || !required.some(id => enabled.includes(id))) {
            throw new Error('操作未开放或可用功能已变化，请刷新后重试')
          }
        }
      }
    }
    const response = await fetch(path, {
      method,
      credentials: 'same-origin',
      redirect: 'error',
      cache,
      signal,
      headers: {
        accept: 'application/json',
        ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    })
    const text = await response.text()
    let json = null
    try {
      json = text ? JSON.parse(text) : {}
    } catch {
      throw new Error(`飞牛应用中心返回格式无法解析（HTTP ${response.status}）`)
    }
    if (!response.ok) {
      throw new Error(json?.msg || json?.error || `飞牛应用中心请求失败（HTTP ${response.status}）`)
    }
    if (json && typeof json === 'object' && json.code !== undefined && json.code !== 0) {
      const error = new Error(json.msg || `飞牛应用中心返回错误（${json.code}）`)
      error.code = json.code
      error.details = json.data
      throw error
    }
    return json?.data ?? json
  }

  function externalTypeLabel(app) {
    return EXTERNAL_TYPE_LABELS[app.docker ? 'docker' : 'native'] || '原生应用'
  }

  function externalStatusLabel(app) {
    return EXTERNAL_STATUS_LABELS[app.status] || app.status || '未知状态'
  }

  function externalIsTransitional(app) {
    return EXTERNAL_TRANSITIONAL_STATUSES.has(app.status) || state.externalBusy.has(app.appName)
  }

  function safeServiceUrl(value) {
    try {
      const url = new URL(value, location.href)
      return ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password ? url.href : ''
    } catch { return '' }
  }

  function externalServiceUrl(app) {
    const service = app.appServiceInfo || {}
    if (!app.control?.isOpen) return ''
    if (service.fullUrl) return safeServiceUrl(service.fullUrl)
    const urls = service.urls || {}
    if (!urls.path) return ''
    if (!urls.host && !urls.port) return safeServiceUrl(urls.path)
    const protocol = urls.protocol || location.protocol.replace(':', '')
    return safeServiceUrl(`${protocol}://${urls.host || location.hostname}${urls.port ? `:${urls.port}` : ''}${urls.path}`)
  }

  async function fetchExternalApps() {
    const data = await appCenterRequest('GET', '/app-center/v1/app/installed?language=zh-CN', undefined, AbortSignal.timeout?.(15000))
    if (!Array.isArray(data?.list)) throw new Error('应用中心返回的列表无效')
    return data.list.filter(app => app && typeof app.appName === 'string' && app.appName !== 'fn-port-relay')
  }

  let lastStatusRead = 0
  async function loadExternalApps({ silent = false, background = false } = {}) {
    if (!allowed('fnos') || state.storeReviewMode) {
      state.externalApps = []
      state.externalLoaded = false
      state.externalLoading = false
      state.externalError = ''
      return
    }
    if (state.externalLoading || (state.checkingStatus && background)) return
    const read = ++state.statusRead
    if (background) state.checkingStatus = true
    else state.externalLoading = true
    if (!silent) state.externalError = ''
    if (!background) renderAppsView()
    let changed = !background
    try {
      const apps = await fetchExternalApps()
      if (read !== state.statusRead || state.storeReviewMode) return
      if (background && state.externalLoaded && JSON.stringify(apps) === JSON.stringify(state.externalApps)) return
      changed = true
      state.externalApps = apps
      state.externalLoaded = true
      state.externalError = ''
    } catch (error) {
      if (read !== state.statusRead || state.storeReviewMode) return
      changed = true
      state.externalError = '无法连接飞牛应用服务，请重试。'
      state.externalLoaded = false
      state.externalApps = []
    } finally {
      if (background) state.checkingStatus = false
      else state.externalLoading = false
      if (read === state.statusRead) {
        lastStatusRead = Date.now()
        if (changed) {
          renderAppsView()
          renderNavigation()
          syncHomeControls()
          onOverviewChanged?.()
        }
      }
    }
  }

  function checkHomeStatus() {
    if (!document.hidden && !state.storeReviewMode && getCurrentView() === 'apps' && !document.querySelector('dialog[open]') &&
        nextBackgroundCheck && Date.now() >= nextBackgroundCheck) showCatalog()
    if (document.hidden || state.storeReviewMode || !lastStatusRead || state.externalBusy.size ||
        !['home', 'apps'].includes(getCurrentView()) || Date.now() - lastStatusRead < (state.externalError ? 30000 : 5000)) return
    void loadExternalApps({ silent: true, background: true })
  }

  async function waitExternalSettled(appName, targets, timeoutMs = 60000) {
    const deadline = Date.now() + timeoutMs
    let last = null
    while (Date.now() < deadline) {
      await sleep(700)
      let list
      try {
        list = await fetchExternalApps()
      } catch {
        continue
      }
      state.externalApps = list
      last = list.find(item => item.appName === appName) || null
      if (last && targets.includes(last.status) && !EXTERNAL_TRANSITIONAL_STATUSES.has(last.status) && last.control) {
        renderAppsView()
        return last
      }
      renderAppsView()
    }
    if (last) renderAppsView()
    return last
  }

  async function waitExternalRemoved(appName, timeoutMs = 90000) {
    const deadline = Date.now() + timeoutMs
    while (Date.now() < deadline) {
      await sleep(1000)
      let list
      try {
        list = await fetchExternalApps()
      } catch {
        continue
      }
      state.externalApps = list
      if (!list.some(item => item.appName === appName)) {
        renderAppsView()
        return true
      }
      renderAppsView()
    }
    return false
  }

  function mapExternalError(error) {
    if (error?.code === 10500) return new Error('应用当前状态不支持该操作（可能正在启动或停止），请稍后重试。')
    return error
  }

  function openExternalApp(app) {
    const url = externalServiceUrl(app)
    if (!url) {
      showToast('该应用未提供可直接打开的页面')
      return
    }
    window.open(url, '_blank', 'noopener,noreferrer')
  }

  async function externalStartStop(app, action) {
    state.externalBusy.add(app.appName)
    renderAppsView()
    try {
      await appCenterRequest('POST', action === 'start' ? '/app-center/v1/start/start' : '/app-center/v1/stop/start', {
        appName: app.appName,
        ignoreDependencies: true,
      })
      const target = action === 'start' ? ['running', 'start', 'nostart'] : ['stopped', 'start', 'nostart']
      await waitExternalSettled(app.appName, target, 30000)
      showToast(action === 'start' ? `已启动「${app.name}」` : `已停止「${app.name}」`)
    } catch (error) {
      throw mapExternalError(error)
    } finally {
      state.externalBusy.delete(app.appName)
      await loadExternalApps({ silent: true })
    }
  }

  function confirmExternalStop(app) {
    showConfirm({
      title: `停止飞牛应用「${app.name}」`,
      description: '停止会暂停该应用服务，不会卸载应用或删除应用文件。依赖它的其他应用可能受影响。',
      details: [
        `应用标识：${app.appName} · 版本 v${app.version}`,
        `类型：${externalTypeLabel(app)}`,
        '停止后可在应用列表的“已安装”中重新启动。',
      ],
      confirmLabel: '确认停止',
      async onConfirm() {
        await externalStartStop(app, 'stop')
      },
    })
  }

  function confirmExternalUninstall(app) {
    showConfirm({
      title: `卸载飞牛应用「${app.name}」`,
      description: '将调用飞牛应用中心卸载流程。卸载会停止并移除该应用；应用数据是否保留由该应用和平台卸载流程决定。',
      details: [
        `应用标识：${app.appName} · 版本 v${app.version}`,
        `类型：${externalTypeLabel(app)}`,
        '卸载过程中应用可能短暂不可用；完成后会从飞牛应用中心已安装列表移除。',
      ],
      confirmLabel: '确认卸载',
      danger: true,
      async onConfirm() {
        try {
          const info = await appCenterRequest('GET', `/app-center/v1/uninstall/info?appName=${encodeURIComponent(app.appName)}&language=zh-CN`)
          if (info?.wizardInfo?.hasWizard) {
            throw new Error('该应用需要飞牛应用中心交互向导，请前往应用中心完成卸载。')
          }
          await appCenterRequest('POST', '/app-center/v1/uninstall/start', {
            appName: app.appName,
            customParameters: [],
          })
          const removed = await waitExternalRemoved(app.appName, 90000)
          if (!removed) throw new Error('已提交卸载请求，但应用尚未从飞牛应用中心移除，请稍后刷新确认。')
          await loadExternalApps({ silent: true })
          showToast(`已卸载飞牛应用「${app.name}」`)
        } catch (error) {
          throw mapExternalError(error)
        }
      },
    })
  }

  async function handleExternalAction(action, appName) {
    if (action === 'refresh') {
      await loadExternalApps()
      return
    }
    const app = state.externalApps.find(item => item.appName === appName)
    if (!app) return
    if (action === 'open') {
      openExternalApp(app)
      return
    }
    if (action === 'uninstall') {
      confirmExternalUninstall(app)
      return
    }
    if (action === 'stop') {
      confirmExternalStop(app)
      return
    }
    if (action === 'start') {
      if (state.externalBusy.has(app.appName)) return
      try {
        await externalStartStop(app, 'start')
      } catch (error) {
        showAppsError(error.message || '启动应用失败')
      }
    }
  }

  function setActionProgress(message) {
    if (!actionBody) return
    actionBody.replaceChildren(element('p', '', message))
  }

  function externalProgressPercent(value, scale) {
    if (typeof value !== 'number' || !Number.isFinite(value)) return ''
    const pct = scale === 'ratio' ? Math.max(0, Math.min(100, Math.round(value * 100))) : Math.max(0, Math.min(100, Math.round(value)))
    return ` ${pct}%`
  }

  async function installExternalStage(stage, onProgress) {
    if (state.storeReviewMode || state.externalStageBusy || !actionDialog.open) return false
    state.externalStageBusy = true
    try {
      return await runExternalStage(stage, onProgress)
    } finally {
      state.externalStageBusy = false
    }
  }

  async function runExternalStage(stage, onProgress) {
    const progress = message => { if (typeof onProgress === 'function') onProgress(message) }
    progress('正在提交安装包到飞牛应用中心…')
    const downloadInfo = await appCenterRequest('POST', '/app-center/v1/download/task', {
      packageSourceType: 'file',
      path: stage.path,
    })
    const downloadTaskId = downloadInfo?.downloadTaskId || downloadInfo?.data?.downloadTaskId
    if (!downloadTaskId) throw new Error('飞牛应用中心未返回下载任务 ID')
    let pkg = null
    for (let attempt = 0; attempt < 240; attempt += 1) {
      await sleep(500)
      const status = await appCenterRequest('GET', `/app-center/v1/download/status?downloadTaskId=${encodeURIComponent(downloadTaskId)}&language=zh-CN`)
      const code = status?.status
      if (code === 2) { pkg = status; break }
      if ([3, 4, 5].includes(code)) throw new Error(status?.message || '飞牛应用中心解析安装包失败')
      if (attempt % 6 === 0) progress(`飞牛应用中心正在处理安装包…${externalProgressPercent(status?.progress, 'ratio')}`)
    }
    if (!pkg) throw new Error('等待飞牛应用中心准备安装包超时')
    if (!actionDialog.open || state.storeReviewMode) return false
    progress('正在确认安装选项…')
    const payload = await installer.confirmStage(stage, pkg)
    if (!payload || !actionDialog.open || state.storeReviewMode || state.repairRequired) return false
    const isUpgrade = Boolean(payload.updateVersion)
    // Do not surface installer diagnostics. They may include submitted parameters.
    const started = await appCenterRequest('POST', isUpgrade ? '/app-center/v1/update/task' : '/app-center/v1/install/task', payload)
      .finally(() => { payload.customParameters.length = 0 })
      .catch(() => { throw new Error('未能确认飞牛任务状态，请刷新应用列表后核对。') })
    const taskId = started?.taskId || started?.data?.taskId
    if (!taskId) throw new Error('飞牛应用中心未返回安装任务 ID')
    progress(isUpgrade ? '飞牛应用中心正在更新应用，请稍候…' : '飞牛应用中心正在安装应用，请稍候…')
    for (let attempt = 0; attempt < 240; attempt += 1) {
      await sleep(1000)
      const status = await appCenterRequest('POST', isUpgrade ? '/app-center/v1/update/status' : '/app-center/v1/install/status', {
        taskId, language: 'zh-CN',
      }).catch(() => { throw new Error('无法读取飞牛任务进度，请刷新应用列表核对。') })
      const code = status?.status
      if (code === 2) break
      if ([3, 4, 5].includes(code)) throw new Error('飞牛安装或更新失败，请核对配置后重试。')
      if (attempt % 3 === 0) progress(`飞牛应用中心正在${isUpgrade ? '更新' : '安装'}…${externalProgressPercent(status?.progress, 'percent')}`)
      if (attempt === 239) throw new Error('等待飞牛应用中心安装超时')
    }
    progress('安装完成，正在等待应用就绪…')
    await waitExternalSettled(stage.appname, ['running', 'stopped', 'start', 'nostart'], 60000)
    return true
  }

  async function handleExternalCatalogInstall(appId) {
    const app = appById(appId)
    if (!app || app.type !== 'external') return
    if (state.externalStageBusy) return
    if (app.sourcePaused) {
      showAppsError('应用源已暂停，请先恢复来源后再安装。')
      return
    }
    showAppsError('')
    state.externalStageBusy = true
    if (appsInstallFpk) appsInstallFpk.disabled = true
    renderAppsView()
    if (appsStatus) appsStatus.textContent = `正在从应用源下载并校验「${app.name}」…`
    try {
      const stage = await api('api/external/fpk/fetch', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ sourceId: app.sourceId, appId: app.id }),
      })
      showConfirm({
        title: `安装飞牛应用：${app.name}`,
        description: '应用源中的 FPK 安装包已下载并通过应用岛校验；下一步在应用岛中配置并确认安装。',
        details: [
          `应用标识：${stage.appname} · 版本 v${stage.version} · 架构 ${stage.platform}`,
          `类型：${stage.kind === 'docker' ? 'Docker 应用（Compose FPK）' : '原生应用（飞牛安装包）'} · 运行权限 ${stage.runAs}`,
          `来源：${stage.sourceName || app.source?.name || '应用源'} · 发布者 ${app.publisherName || app.publisherId || '—'}`,
          `大小：${formatUpdateSize(stage.size)} · SHA-256：${stage.sha256}`,
          ...(Array.isArray(stage.notes) && stage.notes.length ? [`更新说明：${stage.notes[0]}`] : []),
          '未签名本地包会由飞牛应用中心按“未经验证应用”提示处理；安装后可在应用列表的“已安装”中启停或卸载。',
        ],
        confirmLabel: '继续配置',
        async onConfirm() {
          try {
            const completed = await installExternalStage(stage, message => {
              setActionProgress(message)
              if (appsStatus) appsStatus.textContent = message
            })
            if (!completed) return
            await loadExternalApps({ silent: true })
            await api('api/external/fpk/cleanup', {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify({}),
            }).catch(() => {})
            showToast(`飞牛应用「${app.name}」安装完成`)
          } catch (error) {
            throw mapExternalError(error)
          }
        },
      })
    } catch (error) {
      showAppsError(error.message || '从应用源下载或校验 FPK 失败')
    } finally {
      state.externalStageBusy = false
      if (appsInstallFpk) appsInstallFpk.disabled = false
      renderAppsView()
    }
  }

  async function handleFpkSelection(file) {
    if (!file || state.externalStageBusy) return
    showAppsError('')
    if (!/\.fpk$/i.test(file.name || '')) {
      showAppsError('请选择 .fpk 格式的飞牛安装包')
      return
    }
    if (!file.size) {
      showAppsError('安装包文件为空')
      return
    }
    if (file.size > 128 * 1024 * 1024) {
      showAppsError('本地 FPK 暂存限制为 128 MiB，请选择较小的安装包')
      return
    }
    state.externalStageBusy = true
    if (appsInstallFpk) appsInstallFpk.disabled = true
    if (appsStatus) appsStatus.textContent = '正在校验并暂存本地 FPK…'
    try {
      const stage = await api('api/external/fpk/stage', {
        method: 'POST',
        headers: { 'content-type': 'application/octet-stream' },
        body: file,
      })
      showConfirm({
        title: `安装本地 FPK：${stage.name}`,
        description: '安装包已通过应用岛结构校验并暂存；下一步在应用岛中配置并确认安装。',
        details: [
          `应用标识：${stage.appname} · 版本 v${stage.version} · 架构 ${stage.platform}`,
          `类型：${stage.kind === 'docker' ? 'Docker 应用（Compose FPK）' : '原生应用（飞牛安装包）'} · 运行权限 ${stage.runAs}`,
          `大小：${formatUpdateSize(stage.size)} · SHA-256：${stage.sha256}`,
          stage.kind === 'docker' ? 'Docker 应用由飞牛应用中心管理 Compose 项目、容器启动停止与卸载。' : '原生应用由飞牛应用中心管理服务启动停止与卸载。',
          '未签名本地包会由飞牛应用中心按“未经验证应用”提示处理；请确认仅安装可信来源。',
        ],
        confirmLabel: '继续配置',
        async onConfirm() {
          try {
            const completed = await installExternalStage(stage, message => {
              setActionProgress(message)
              if (appsStatus) appsStatus.textContent = message
            })
            if (!completed) return
            await loadExternalApps({ silent: true })
            await api('api/external/fpk/cleanup', {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify({}),
            }).catch(() => {})
            showToast(`飞牛应用「${stage.name}」安装完成`)
          } catch (error) {
            throw mapExternalError(error)
          }
        },
      })
    } catch (error) {
      showAppsError(error.message || '本地 FPK 校验或暂存失败')
    } finally {
      state.externalStageBusy = false
      if (appsInstallFpk) appsInstallFpk.disabled = false
      if (fpkFileInput) fpkFileInput.value = ''
    }
  }

  async function fetchHealthSnapshot() {
    try {
      const response = await fetch('health', { cache: 'no-store', headers: { accept: 'application/json' } })
      if (!response.ok) return null
      const value = await response.json()
      return value && typeof value.version === 'string' ? value : null
    } catch {
      return null
    }
  }

  async function installViaAppCenter(prepared, currentEdition, currentVersion, onProgress) {
    const log = message => { if (state.updateApply) { state.updateApply.message = message; renderUpdateDialog() } onProgress?.(message) }
    log('正在提交更新包到飞牛应用中心…')
    const downloadInfo = await appCenterRequest('POST', '/app-center/v1/download/task', {
      packageSourceType: 'file',
      path: prepared.path,
    }, undefined, 'no-store', { selfUpdate: true })
    const downloadTaskId = downloadInfo?.downloadTaskId || downloadInfo?.data?.downloadTaskId
    if (!downloadTaskId) throw new Error('飞牛应用中心未返回下载任务 ID')
    let packageInfo = null
    for (let attempt = 0; attempt < 240; attempt += 1) {
      await sleep(500)
      const status = await appCenterRequest('GET', `/app-center/v1/download/status?downloadTaskId=${encodeURIComponent(downloadTaskId)}&language=zh-CN`, undefined, undefined, 'no-store', { selfUpdate: true })
      const code = status?.status
      if (code === 2) { packageInfo = status; break }
      if ([3, 4, 5].includes(code)) throw new Error(status?.message || '飞牛应用中心解析更新包失败')
      if (attempt % 6 === 0) log(code === 1 ? '飞牛应用中心正在处理更新包…' : '飞牛应用中心正在准备更新包…')
    }
    if (!packageInfo) throw new Error('等待飞牛应用中心准备更新包超时')
    if (packageInfo.appName && packageInfo.appName !== 'fn-port-relay') {
      throw new Error(`更新包应用标识不符（${packageInfo.appName}）`)
    }
    if (packageInfo.installedInfo && packageInfo.installedInfo.canUpgrade === false) {
      throw new Error('飞牛应用中心不允许本次更新（当前安装实例不支持该版本升级，可能为同版本或不可升级状态）')
    }
    const packageType = packageInfo.packageType || 'path'
    const appName = packageInfo.appName || 'fn-port-relay'
    const updateVersion = packageInfo.version || prepared.version
    const info = await appCenterRequest('GET', `/app-center/v1/update/info?updateVersion=${encodeURIComponent(updateVersion)}&appName=${encodeURIComponent(appName)}&packageType=${encodeURIComponent(packageType)}&language=zh-CN`, undefined, undefined, 'no-store', { selfUpdate: true })
    if (!info) throw new Error('飞牛应用中心未返回更新信息')
    const verification = info.packageVerification || {}
    const wizard = info.wizardInfo || {}
    let taskId = info.taskId || null
    if (!taskId) {
      if (wizard.hasWizard) throw new Error('该更新包需要飞牛应用中心交互向导，请使用应用中心手动安装')
      const signatureConfirmation = typeof verification.fingerprint === 'string' && verification.fingerprint ? verification.fingerprint : null
      if (verification.requiresConfirmation && !signatureConfirmation) {
        throw new Error('飞牛应用中心要求签名确认但未返回校验指纹，请使用应用中心手动安装')
      }
      const sysconfig = await appCenterRequest('GET', '/app-center/v1/sysconfig?language=zh-CN', undefined, undefined, 'no-store', { selfUpdate: true })
      const volumeId = Number.isInteger(wizard.installedVolumeID) && wizard.installedVolumeID > 0
        ? wizard.installedVolumeID
        : (sysconfig?.volumeID ?? sysconfig?.downloadAndInstallVolumeID)
      if (!Number.isInteger(volumeId)) throw new Error('无法确定当前安装存储卷')
      const systemParameters = {
        agreedToProtocol: true,
        ...(signatureConfirmation ? { signatureConfirmation } : {}),
        installVolumeID: wizard.installType === 'root' ? 0 : volumeId,
        dataVolumeId: volumeId,
        immediateStart: true,
        apiScope: wizard.apiScope && typeof wizard.apiScope === 'object' && !Array.isArray(wizard.apiScope) ? wizard.apiScope : {},
      }
      const started = await appCenterRequest('POST', '/app-center/v1/update/task', {
        appName,
        packageType,
        updateVersion,
        systemParameters,
        customParameters: [],
      }, undefined, 'no-store', { selfUpdate: true })
      taskId = started?.taskId || started?.data?.taskId
    }
    if (!taskId) throw new Error('飞牛应用中心未返回更新任务 ID')
    log('飞牛应用中心正在安装更新，等待应用重启…')
    for (let attempt = 0; attempt < 180; attempt += 1) {
      await sleep(1500)
      const health = await fetchHealthSnapshot()
      if (health && health.version === prepared.version && health.edition === prepared.edition) return health
      if (attempt > 0 && attempt % 4 === 0) {
        let st = null
        try {
          st = await appCenterRequest('POST', '/app-center/v1/update/status', { taskId, language: 'zh-CN' }, undefined, 'no-store', { selfUpdate: true })
        } catch {
          st = null
        }
        if (st?.status === 3) {
          await sleep(1500)
          const retryHealth = await fetchHealthSnapshot()
          if (retryHealth && retryHealth.version === prepared.version && retryHealth.edition === prepared.edition) return retryHealth
          throw new Error(st?.outputText || st?.message || '飞牛应用中心更新失败')
        }
        if ([4, 5].includes(st?.status)) throw new Error('飞牛应用中心更新任务已取消或不存在')
        if (typeof st?.progress === 'number' && st.progress > 0) {
          log(`飞牛应用中心正在安装（${Math.min(100, Math.floor(st.progress))}%）…`)
        } else if (st?.status === 1) {
          log('飞牛应用中心正在安装更新…')
        }
      }
    }
    throw new Error('等待应用重启超时，请在飞牛应用中心确认更新状态后刷新页面')
  }

  function updateRow(rows, label, value) {
    const wrap = document.createElement('div')
    wrap.append(element('dt', '', label), element('dd', '', value))
    rows.append(wrap)
  }

  function updateTarget(result) {
    if (!result || result.ok === false) return null
    const currentEdition = result.currentEdition || result.edition || state.about?.edition || 'standard'
    const editions = result.editions || {}
    if (result.available) {
      return {
        edition: currentEdition,
        version: editions[currentEdition]?.version || result.latestVersion || result.currentVersion,
      }
    }
    if (result.switchOptions?.canSwitchToAdvanced && editions.advanced?.available !== false) {
      return {
        edition: 'advanced',
        version: result.switchOptions.advancedVersion || editions.advanced?.version || result.latestVersion,
      }
    }
    if (result.switchOptions?.canSwitchToStandard && editions.standard?.available !== false) {
      return {
        edition: 'standard',
        version: result.switchOptions.standardVersion || editions.standard?.version || result.latestVersion,
      }
    }
    return null
  }

  function renderUpdateDialog() {
    if (!updateBody) return
    const apply = state.updateApply
    const busy = Boolean(apply?.busy)
    for (const button of document.querySelectorAll('[data-close-update]')) button.disabled = busy
    const children = []
    const result = updateResult()
    if (apply) {
      if (apply.busy) {
        children.push(element('p', 'update-lead', apply.message || '正在更新…'))
      } else if (apply.done) {
        children.push(element('p', 'update-lead', apply.message || '更新完成，正在刷新页面…'))
      } else if (apply.error) {
        children.push(element('p', 'alert error', apply.error || '更新失败'))
      }
      updateBody.replaceChildren(...children)
      return
    }
    if (!result) {
      children.push(element('p', '', '正在检测更新…'))
    } else if (result.ok === false) {
      children.push(element('p', 'alert error', result.error || '检查更新失败，请稍后重试。'))
    } else {
      const target = updateTarget(result)
      const currentEdition = result.currentEdition || result.edition || state.about?.edition || 'standard'
      const latestVersion = target?.version
        || result.editions?.[currentEdition]?.version
        || result.latestVersion
        || result.currentVersion
      const rows = element('dl', 'about-list')
      updateRow(rows, '最新版本', `v${latestVersion}`)
      children.push(rows)
      if (result.notes?.length) {
        const notes = element('ul', 'update-notes')
        for (const note of result.notes) notes.append(element('li', '', note))
        children.push(notes)
      }
      if (target) {
        const actions = element('div', 'update-links')
        const updateButton = element('button', 'button primary', '立即更新')
        updateButton.type = 'button'
        updateButton.dataset.updateAction = 'start-update'
        actions.append(updateButton)
        children.push(actions)
      }
    }
    updateBody.replaceChildren(...children)
  }

  function openUpdateDialog() {
    renderUpdateDialog()
    openDialog(updateDialog)
  }

  async function startUpdate() {
    const result = updateResult()
    const target = updateTarget(result)
    if (!target || updateApplyBusy()) return
    state.updateApply = { busy: true, message: '正在下载并校验更新包…' }
    renderUpdateDialog()
    renderUpdateStatus()
    try {
      const prepared = await api('api/update/prepare', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ edition: target.edition }),
      })
      state.updateApply = { busy: true, message: '正在安装更新…' }
      renderUpdateDialog()
      await installViaAppCenter(prepared, target.edition, result.currentVersion)
      state.updateApply = { busy: false, done: true, message: '更新完成，正在刷新页面…' }
      renderUpdateDialog()
      setTimeout(() => location.reload(), 1200)
    } catch (error) {
      state.updateApply = { busy: false, error: error.message || '更新失败' }
      renderUpdateDialog()
    } finally {
      renderUpdateStatus()
    }
  }

  function resetUpdateApply() {
    if (updateApplyBusy()) return
    state.updateApply = null
    renderUpdateDialog()
  }

  async function checkUpdate({ force = true, silent = false } = {}) {
    if (!updateEnabled() || !allowed('checkUpdates') || state.updateBusy || updateApplyBusy()) return null
    state.updateBusy = true
    if (!silent) state.updateApply = null
    renderUpdateStatus()
    try {
      const result = await api('api/update/check', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ force }),
      })
      state.about = { ...(state.about || {}), version: result.currentVersion, edition: result.edition, channel: result.channel, lastResult: result }
      updateAboutUi()
      if (!silent) openUpdateDialog()
      return result
    } catch (error) {
      state.about = { ...(state.about || {}), lastResult: { ok: false, error: error.message || '检查更新失败', currentVersion: state.about?.version } }
      renderUpdateStatus()
      if (!silent) showToast(error.message || '检查更新失败')
      return null
    } finally {
      state.updateBusy = false
      renderUpdateStatus()
    }
  }

  async function confirmInstall(app, updating = false) {
    const details = [
      `应用：${app.name}（${app.id}）`,
      `版本：${updating ? `${app.installedVersion} → ${app.latestVersion}` : app.latestVersion}`,
      `来源：${app.source?.name || '内置目录'}`,
      `发布者：${app.publisherName || app.publisherId || '应用岛'}`,
      `权限：${permissionSummary(app)}`,
    ]
    if (!app.builtin) {
      details.push('安装前将校验来源指纹、Ed25519 签名、包摘要与安全解包限制。')
      details.push('声明式应用只能请求已授权能力，后台运行固定为关闭。')
    }
    showConfirm({
      title: updating ? `更新「${app.name}」` : `安装「${app.name}」`,
      description: updating ? '更新会替换应用版本并保留可用设置；不会改变应用岛版本类型。' : '安装后可在左侧“我的应用”中打开。',
      details,
      confirmLabel: updating ? '确认更新' : '确认安装',
      async onConfirm() {
        const endpoint = `api/apps/${encodeURIComponent(app.id)}/${updating ? 'update' : 'install'}`
        async function submit(acceptPermissions, reviewedPermissions = []) {
          return api(endpoint, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
              sourceId: app.sourceId,
              acceptPermissions,
              ...(reviewedPermissions.length ? { reviewedPermissions } : {}),
            }),
          })
        }
        try {
          await submit(Boolean(app.builtin))
        } catch (error) {
          if (!['PERMISSIONS_REVIEW_REQUIRED', 'PERMISSIONS_REQUIRED'].includes(error.code)) throw error
          const details = error.details || {}
          const added = Array.isArray(details.addedPermissions) ? details.addedPermissions : []
          const permissions = added.length ? added : (Array.isArray(details.permissions) ? details.permissions : [])
          showConfirm({
            title: added.length ? `「${app.name}」更新新增权限` : `确认「${app.name}」申请的权限`,
            description: added.length
              ? '本次更新新增以下权限，必须由管理员逐项确认后才会替换当前可信版本：'
              : '应用安装前需要管理员确认以下权限，拒绝或关闭面板不会安装或授予权限：',
            details: permissions.map(item => `${item.capability}：${item.reason}`),
            confirmLabel: added.length ? '确认权限并更新' : '确认权限并安装',
            async onConfirm() {
              await submit(true, permissions.map(item => item.capability))
            },
          })
          return { reopen: true }
        }
      },
    })
  }

  function confirmUninstall(app) {
    const current = installedApp(app.id)
    if (!current) return
    showConfirm({
      title: `卸载「${current.name}」`,
      description: '卸载后应用会立即从“我的应用”移除，并停止该应用对应的后台任务、入口与定时检查；重启后不会自动恢复。',
      details: [
        current.builtin
          ? '内置应用的安装材料仍随应用岛安装包存在，可离线重新安装；映射、诊断或监控等历史数据默认保留。'
          : '声明式应用包与可写缓存会被清除；已授予的权限一并撤销，重新安装需重新确认。',
        '卸载不是“隐藏菜单”：完成前会先停止对应任务并核对后台资源。',
      ],
      confirmLabel: '确认卸载',
      danger: true,
      async onConfirm() {
        const result = await api(`api/apps/${encodeURIComponent(current.id)}/uninstall`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({}),
        })
        if (state.activeAppId === current.id) {
          closeAppView()
          setView('home')
        }
        if (current.builtin && getCurrentView() === current.entry?.view) setView('home')
        return result
      },
    })
  }

  function openApp(app) {
    if (!app.installed) return
    const view = app.builtin ? app.entry.view : `app/${app.id}`
    setView(view)
  }

  function resetSourcePreview() {
    state.sourcePreview = null
    if (sourcePreview) {
      sourcePreview.hidden = true
      sourcePreview.replaceChildren()
    }
    if (sourceConfirm) sourceConfirm.disabled = true
    if (sourceError) {
      sourceError.textContent = ''
      sourceError.hidden = true
    }
  }

  function openConfigDialog(prefillUrl = '') {
    if (!sourceForm) return
    sourceForm.reset()
    const urlInput = document.querySelector('#source-url')
    if (urlInput) urlInput.value = prefillUrl || ''
    const dir = document.querySelector('#source-dir')
    if (dir) dir.value = 'toolbox'
    resetSourcePreview()
    renderSources()
    openDialog(sourceDialog)
  }
  const openSourceDialog = openConfigDialog

  function sourcePayloadFromForm() {
    const url = document.querySelector('#source-url')?.value.trim() || ''
    const branch = document.querySelector('#source-branch')?.value.trim() || ''
    const dirValue = document.querySelector('#source-dir')?.value.trim() || ''
    return {
      url,
      ...(branch ? { branch } : {}),
      ...(dirValue !== 'toolbox' ? { dir: dirValue } : {}),
    }
  }

  async function previewSource(event) {
    event?.preventDefault()
    if (state.sourceBusy) return
    if (sourceError) {
      sourceError.textContent = ''
      sourceError.hidden = true
    }
    const payload = sourcePayloadFromForm()
    if (!payload.url) {
      if (sourceError) {
        sourceError.textContent = '请输入 GitHub 或 Gitee 仓库地址'
        sourceError.hidden = false
      }
      return
    }
    state.sourceBusy = true
    if (sourceConfirm) sourceConfirm.disabled = true
    const previewButton = document.querySelector('#source-preview-button')
    if (previewButton) previewButton.disabled = true
    try {
      const preview = await api('api/sources/preview', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(payload),
      })
      state.sourcePreview = { ...preview, request: payload }
      if (sourcePreview) {
        const children = []
        const title = element('strong', '', `${preview.name}（${preview.sourceId}）`)
        const info = element('p', 'form-note')
        info.textContent = `${preview.platform} · ${preview.owner}/${preview.repo} · 分支 ${preview.branch} · 目录 ${preview.dir || '根目录'}`
        const fp = element('p', 'form-note')
        fp.textContent = `来源指纹 ${preview.fingerprint}`
        const keyLine = element('p', 'form-note')
        keyLine.textContent = `签名密钥 ${preview.keyIds.join('、') || '—'} · 索引序号 ${preview.sequence} · 有效期至 ${formatDate(preview.expiresAt)}`
        const list = element('p', 'form-note')
        list.textContent = `可预览应用 ${preview.entriesCount} 个：${preview.entries.map(entry => `${entry.name} v${entry.version}`).join('、') || '无'}`
        children.push(title, info, fp, keyLine, list)
        if (preview.alreadyAdded) children.push(element('p', 'alert error', '该应用源已经添加。'))
        sourcePreview.replaceChildren(...children)
        sourcePreview.hidden = false
      }
      if (sourceConfirm) sourceConfirm.disabled = Boolean(preview.alreadyAdded)
    } catch (error) {
      resetSourcePreview()
      if (sourceError) {
        sourceError.textContent = error.message || '来源预览失败'
        sourceError.hidden = false
      }
    } finally {
      state.sourceBusy = false
      if (previewButton) previewButton.disabled = false
    }
  }

  async function confirmAddSource() {
    const preview = state.sourcePreview
    if (!preview || state.sourceBusy) return
    state.sourceBusy = true
    if (sourceConfirm) sourceConfirm.disabled = true
    try {
      const payload = {
        ...preview.request,
        fingerprint: preview.fingerprint,
      }
      const data = await api('api/sources', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(payload),
      })
      state.apps = Array.isArray(data.apps) ? data.apps : state.apps
      state.sources = Array.isArray(data.sources) ? data.sources : state.sources
      state.revision = data.revision || state.revision
      resetSourcePreview()
      renderNavigation()
      renderAppsView()
      showToast(`已添加应用源「${preview.name}」，可在应用列表查看并安装其中的应用`)
      await onAppsChanged()
    } catch (error) {
      if (sourceError) {
        sourceError.textContent = error.message || '添加应用源失败'
        sourceError.hidden = false
      }
    } finally {
      state.sourceBusy = false
      if (sourceConfirm) sourceConfirm.disabled = false
    }
  }

  async function handleSourceAction(action, sourceId) {
    const source = state.sources.find(item => item.id === sourceId)
    if (!source) return
    if (action === 'remove') {
      closeDialog(sourceDialog)
      showConfirm({
        title: `移除应用源「${source.name}」`,
        description: '移除后已安装的应用会保留但冻结更新，之后无法再从该源安装或刷新。',
        details: [
          `仓库：${source.owner}/${source.repo} · 分支 ${source.branch}`,
          '不会自动卸载已安装应用；如需彻底停止其入口与任务，请到应用卡片单独卸载。',
        ],
        confirmLabel: '移除应用源',
        danger: true,
        async onConfirm() {
          const encoded = encodeURIComponent(source.id)
          const data = await api(`api/sources/${encoded}`, {
            method: 'DELETE',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({}),
          })
          state.apps = data.apps || []
          state.sources = data.sources || []
          state.revision = data.revision || state.revision
          renderNavigation()
          renderAppsView()
          await onAppsChanged()
          if (data.installedRetained?.length) showToast(`已移除应用源，保留已安装应用 ${data.installedRetained.length} 个`)
        },
      })
      return
    }
    state.sourceBusy = true
    renderSources()
    try {
      const encoded = encodeURIComponent(source.id)
      let data
      if (action === 'refresh') {
        data = await api(`api/sources/${encoded}/refresh`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({}),
        })
      } else if (action === 'toggle') {
        data = await api(`api/sources/${encoded}`, {
          method: 'PATCH',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ paused: !source.paused }),
        })
      }
      if (data) {
        state.apps = data.apps || state.apps
        state.sources = data.sources || state.sources
        state.revision = data.revision || state.revision
        renderNavigation()
        renderAppsView()
        await onAppsChanged()
        showToast(action === 'refresh' ? `已刷新「${source.name}」` : (source.paused ? `已继续「${source.name}」` : `已暂停「${source.name}」，不再联网`))
      }
    } catch (error) {
      showAppsError(error.message || '应用源操作失败')
      await refreshApps()
    } finally {
      state.sourceBusy = false
      renderSources()
    }
  }

  let sourceRefresh
  async function syncSources(background) {
    if (!online) return true
    if (sourceRefresh) {
      if (background) return sourceRefresh
      await sourceRefresh
      if (state.storeReviewMode) return false
    }
    if (background && !state.sources.some(s => !s.paused && !(Date.parse(s.lastRefreshAt) > Date.now() - CATALOG_TTL))) return true
    sourceRefresh = (async () => {
      try {
        const data = await api('api/apps/refresh', {
          method: 'POST', headers: { 'content-type': 'application/json' },
          body: JSON.stringify({}), signal: AbortSignal.timeout?.(45000),
        })
        if (!Array.isArray(data.apps) || state.storeReviewMode) return false
        const revision = data.revision ?? state.revision
        if (revision >= state.revision) {
          const changed = revision !== state.revision
          state.apps = data.apps
          state.sources = data.sources || state.sources
          state.revision = revision
          renderNavigation()
          renderAppsView()
          if (changed || !background) await onAppsChanged()
        }
        const failed = (data.outcomes || []).some(row => !row.ok)
        showAppsError(failed ? '部分来源连接失败，已保留上次校验的目录。可在应用源配置中重试。' : '')
        return !failed
      } catch {
        if (!state.storeReviewMode) showAppsError('应用源连接超时或不可用，已保留本地目录。请稍后重试。')
        return false
      } finally {
        sourceRefresh = null
      }
    })()
    return sourceRefresh
  }

  async function refreshAllSources(background = false) {
    if (state.storeReviewMode) return
    const button = document.querySelector('#apps-refresh')
    if (!background) {
      if (button.disabled) return
      button.disabled = true
      button.textContent = '正在刷新…'
      showAppsError('')
    }
    try {
      const [storeOK, sourcesOK] = await Promise.all([loadFnosCatalog(!background), syncSources(background),
        !background && loadExternalApps({ silent: true, background: true })])
      if (!background && !state.storeReviewMode) {
        if (storeOK && sourcesOK && !state.externalError) showToast('目录已刷新')
        else showToast('部分来源暂时不可用，已保留可用结果')
      }
    } finally {
      if (!background) {
        button.disabled = false
        button.textContent = '刷新目录'
      }
    }
  }

  async function repairRegistry() {
    showConfirm({
      title: '重置应用注册表',
      description: '此操作会恢复到首次安装状态（默认安装网络诊断与系统监控），并清除第三方应用源与声明式应用安装记录。',
      details: [
        '现有端口映射、网络诊断、监控历史和存储扫描数据文件不会被删除。',
        '如果注册表损坏且无法修复，请在使用前备份应用数据目录。',
      ],
      confirmLabel: '确认重置',
      danger: true,
      async onConfirm() {
        const data = await api('api/apps/repair', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ confirm: '重置应用注册表' }),
        })
        state.apps = data.apps || []
        state.sources = data.sources || []
        state.revision = data.revision || 0
        state.repairRequired = false
        state.repairMessage = ''
        renderNavigation()
        renderAppsView()
        await onAppsChanged()
      },
    })
  }

  function closeAppView() {
    state.activeAppId = null
    state.activeDetail = null
    state.actionResults = {}
    state.actionBusy.clear()
    if (appViewError) {
      appViewError.textContent = ''
      appViewError.hidden = true
    }
    if (appViewBody) appViewBody.replaceChildren()
    if (appViewTitle) appViewTitle.textContent = '应用'
    if (appViewMeta) appViewMeta.textContent = ''
  }

  function resolveBinding(binding) {
    if (typeof binding !== 'string') return undefined
    const [actionId, field] = binding.split('.')
    const result = state.actionResults[actionId]
    if (!result || !Object.hasOwn(result, field)) return undefined
    return result[field]
  }

  function advancedOptions(key) {
    return state.preferences.apps?.[key]?.advanced || {}
  }

  function renderDeclarativeBody() {
    if (!appViewBody) return
    const detail = state.activeDetail
    if (!detail) {
      appViewBody.replaceChildren(element('p', 'form-note', '正在读取应用页面…'))
      return
    }
    const { manifest, view } = detail
    const options = advancedOptions(state.activeAppId)
    if (appViewTitle) appViewTitle.textContent = manifest.name
    if (appViewMeta) {
      appViewMeta.textContent = `${manifest.summary} · v${manifest.version} · ${manifest.publisherId} · ${manifest.license || '许可未声明'}`
    }
    const children = []
    if (options.refresh === 'manual' && !Object.keys(state.actionResults).length &&
        view.actions?.some(action => action.trigger === 'open')) {
      children.push(element('p', 'alert info', '当前为手动读取，点击“刷新”获取数据。'))
    }
    for (const block of view.blocks || []) {
      if (block.type === 'gauge') {
        const card = element('section', 'declarative-card declarative-gauge')
        card.append(element('p', 'declarative-label', block.label))
        const value = resolveBinding(block.value)
        const valueLine = element('p', 'declarative-value', formatValue(value, block.unit, options.precision))
        card.append(valueLine)
        const progress = document.createElement('progress')
        progress.className = 'declarative-progress'
        progress.max = block.max || 100
        progress.min = block.min || 0
        if (typeof value === 'number' && Number.isFinite(value)) progress.value = Math.min(progress.max, Math.max(progress.min, value))
        else progress.value = 0
        card.append(progress)
        const range = element('p', 'form-note', `${block.min ?? 0} – ${block.max ?? 100}${block.unit ? ` ${block.unit}` : ''}`)
        card.append(range)
        children.push(card)
      } else if (block.type === 'stat') {
        const card = element('section', 'declarative-card declarative-stat')
        card.append(element('p', 'declarative-label', block.label))
        card.append(element('p', 'declarative-value', formatValue(resolveBinding(block.value), block.unit, options.precision)))
        children.push(card)
      } else if (block.type === 'text') {
        children.push(element('p', 'declarative-text', block.text))
      } else if (block.type === 'notice') {
        children.push(element('p', 'alert info', block.text))
      } else if (block.type === 'button') {
        const button = element('button', 'button primary declarative-button', state.actionBusy.has(block.action) ? '读取中…' : block.label)
        button.type = 'button'
        button.dataset.declarativeAction = block.action
        button.disabled = state.actionBusy.has(block.action)
        children.push(button)
      }
    }
    if (detail.grants?.capabilities?.length) {
      const perm = element('p', 'form-note declarative-permissions')
      perm.textContent = `已授权能力：${detail.grants.capabilities.join('、')}（仅来自应用清单，可随卸载撤销）`
      children.push(perm)
    }
    appViewBody.replaceChildren(...children)
  }

  async function runAction(actionId, { silent = false } = {}) {
    const appId = state.activeAppId
    if (!appId || state.actionBusy.has(actionId)) return
    state.actionBusy.add(actionId)
    if (appViewError) {
      appViewError.textContent = ''
      appViewError.hidden = true
    }
    renderDeclarativeBody()
    try {
      const result = await api(`api/apps/${encodeURIComponent(appId)}/actions/${encodeURIComponent(actionId)}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({}),
      })
      state.actionResults[actionId] = result.data || {}
    } catch (error) {
      if (!silent && appViewError) {
        appViewError.textContent = error.message || '应用动作执行失败'
        appViewError.hidden = false
      }
    } finally {
      state.actionBusy.delete(actionId)
      renderDeclarativeBody()
    }
  }

  async function loadAppView(appId) {
    state.activeAppId = appId
    state.activeDetail = null
    state.actionResults = {}
    state.actionBusy.clear()
    if (appViewError) {
      appViewError.textContent = ''
      appViewError.hidden = true
    }
    if (appViewBody) appViewBody.replaceChildren(element('p', 'form-note', '正在读取应用页面…'))
    if (appViewTitle) appViewTitle.textContent = '应用'
    if (appViewMeta) appViewMeta.textContent = ''
    try {
      const detail = await api(`api/apps/${encodeURIComponent(appId)}`)
      if (state.activeAppId !== appId) return
      state.activeDetail = detail
      renderDeclarativeBody()
      if (advancedOptions(appId).refresh === 'manual') return
      const openActions = (detail.view?.actions || []).filter(action => action.trigger === 'open')
      for (const action of openActions) await runAction(action.id, { silent: false })
    } catch (error) {
      if (state.activeAppId !== appId) return
      if (appViewError) {
        appViewError.textContent = error.message || '应用页面读取失败'
        appViewError.hidden = false
      }
      if (appViewBody) appViewBody.replaceChildren()
    }
  }

  function refreshActiveAppView() {
    const detail = state.activeDetail
    if (!detail) return
    const actions = (detail.view?.actions || []).filter(action => action.trigger === 'open')
    for (const action of actions) void runAction(action.id)
    if (!actions.length) showToast('已刷新')
  }

  function titleForView(view) {
    if (typeof view === 'string' && view.startsWith('app/')) return installedApp(view.slice(4))?.name || '应用'
    if (view === 'apps') return '应用列表'
    return ''
  }

  async function handleAppAction(action, appId) {
    const app = appById(appId)
    if (!app) return
    if (action === 'open') openApp(app)
    else if (action === 'install') await confirmInstall(app, false)
    else if (action === 'update') await confirmInstall(app, true)
    else if (action === 'uninstall') confirmUninstall(app)
  }

  async function loadPreferences() {
    try {
      const data = await api('api/ui/preferences')
      state.preferences = { ...defaultPreferences(), ...(data.preferences || {}) }
    } catch {
      state.preferences = defaultPreferences()
    }
    state.preferencesLoaded = true
    renderNavigation()
    renderAppsView()
  }
  function applyPreferences(preferences) {
    state.preferences = { ...defaultPreferences(), ...preferences }
    renderNavigation()
    renderAppsView()
    onOverviewChanged?.()
  }

  // Keep presentation responsive on slow gateways and commit only the last
  // requested mode after an in-flight write. Other preference forms wait for it.
  let viewWrite = Promise.resolve()
  async function writeViewMode() {
    while (state.pendingView) {
      const mode = state.pendingView
      const saved = mode === state.preferences.appsViewMode ||
        await savePreferences({ ...state.preferences, appsViewMode: mode }, { notify: false })
      if (mode === state.pendingView) {
        state.pendingView = null
        if (!saved) renderAppsView()
      }
    }
  }

  async function savePreferences(next, { notify = true, errorTarget } = {}) {
    try {
      const data = await api('api/ui/preferences', {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(next),
      })
      applyPreferences(data.preferences)
      if (notify) showToast('界面设置已保存')
      return true
    } catch (error) {
      const message = error.message || '保存界面设置失败'
      if (errorTarget) {
        errorTarget.textContent = message
        errorTarget.hidden = false
      } else showAppsError(message)
      return false
    }
  }
  function metricOptionsFor(entry) {
    // Only built-in tools use the host snapshots. A package name grants no capabilities.
    if (entry.app.builtin) return METRIC_AVAILABILITY[entry.key] || ['status', 'version']
    return ['status', 'version']
  }

  // Derive both launch surfaces from the same unfiltered, deduplicated catalog.
  function installedEntries() {
    return allEntries().filter(entry => entry.installed).map(entry => {
      const { key, kind, app, ext, category } = entry
      const pref = state.preferences.apps?.[key] || {}
      const toolbox = kind === 'toolbox'
      const homeAvailable = canShowOnHome(entry, isToolEnabled) && !state.externalBusy.has(ext?.appName)
      return {
        ...iconModel(key, app, ext), kind, ext,
        version: ext?.version || app.installedVersion || app.latestVersion || app.version,
        typeLabel: ext ? externalTypeLabel(ext) : (app.appTypeLabel || TYPE_LABELS[app.type] || '应用'),
        category, categoryLabel: CATEGORY_LABELS[category] || '其他',
        homeAvailable, overview: homeAvailable && pref.overview !== false,
        menu: toolbox ? pref.menu !== false : pref.menu === true,
        overviewOrder: pref.overviewOrder ?? Infinity,
        menuOrder: pref.menuOrder ?? Infinity,
        metrics: (pref.metrics || []).filter(metric => metricOptionsFor(entry).includes(metric)),
        widgetOrder: pref.widgetOrder ?? Infinity,
        widgetSize: pref.widgetSize || 'small',
        metricOptions: metricOptionsFor(entry),
        statusLabel: ext ? externalStatusLabel(ext) : '已安装',
        view: toolbox ? (app.builtin ? app.entry.view : `app/${key}`) : null,
        appName: ext?.appName, url: ext ? externalServiceUrl(ext) : '',
        summary: app.summary || (ext ? externalTypeLabel(ext) : ''),
      }
    })
  }

  const ranking = createOverviewRanking()
  window.addEventListener('storage', event => {
    if (event.key !== CLICK_STORAGE_KEY && event.key !== null) return
    ranking.reload()
    if (state.preferences.overviewSortByClicks) onOverviewChanged?.()
  })
  function overviewModel() {
    return ranking.sorted(installedEntries(), state.preferences.overviewSortByClicks)
  }

  function updateMoveButtons(list) {
    const rows = [...list.children].filter(row => !row.hidden)
    for (const [index, row] of rows.entries()) {
      row.querySelector('[data-config-move="up"]').disabled = index === 0
      row.querySelector('[data-config-move="down"]').disabled = index === rows.length - 1
    }
  }
  function syncHomeControls() {
    if (!overviewConfigDialog.open && !appConfigDialog.open) return
    const available = new Set(installedEntries().filter(e => e.homeAvailable).map(e => e.key))
    if (appConfigDialog.open && configEntry) setOverviewAvailability(available.has(configEntry.key))
    const list = overviewConfigApps.querySelector('[data-config-list="overview"]')
    if (overviewConfigDialog.open && list) {
      for (const row of list.children) {
        row.hidden = !available.has(row.dataset.configKey)
        row.querySelector('input').disabled = row.hidden
      }
      updateMoveButtons(list)
    }
  }
  function setOverviewAvailability(available) {
    const hint = document.querySelector('#app-config-overview-hint')
    if (appConfigOverview.disabled && available) appConfigOverview.checked = state.preferences.apps?.[configEntry.key]?.overview !== false
    appConfigOverview.disabled = !available
    const openButton = advancedPanel.querySelector('[data-open-external]')
    if (openButton) openButton.disabled = !available
    if (!available) appConfigOverview.checked = false
    hint.textContent = available ? '在首页显示快捷入口' : '应用未运行，启动后可设置'
  }
  function showConfigLocation(location) {
    document.querySelector('#overview-sort-option').hidden = location !== 'overview'
    for (const button of overviewConfigForm.querySelectorAll('[data-config-location]')) {
      button.setAttribute('aria-pressed', String(button.dataset.configLocation === location))
    }
    for (const list of overviewConfigApps.querySelectorAll('[data-config-list]')) {
      list.hidden = list.dataset.configList !== location
    }
  }
  function updateSortHint() {
    document.querySelector('#overview-sort-hint').textContent = overviewSortClicks.checked
      ? '仅列出可用应用。次数保存在当前浏览器，同次数按下方顺序。'
      : '仅列出可用应用。按下方顺序显示，暂停计数。'
  }
  function renderOverviewConfig() {
    const entries = installedEntries()
    overviewSortClicks.checked = state.preferences.overviewSortByClicks
    updateSortHint()
    overviewConfigApps.replaceChildren()
    if (!entries.length) {
      overviewConfigApps.append(element('p', 'empty-hint', '暂无已安装应用可配置。'))
      showConfigLocation('overview')
      return
    }
    for (const location of ['overview', 'menu']) {
      const list = element('div', 'overview-config-list')
      list.dataset.configList = location
      const order = `${location}Order`
      for (const entry of [...entries].sort((a, b) => a[order] - b[order])) {
        const row = element('div', 'overview-config-row')
        row.dataset.configKey = entry.key
        const label = element('label')
        const input = element('input')
        input.type = 'checkbox'
        input.defaultChecked = location === 'overview' ? state.preferences.apps?.[entry.key]?.overview !== false : entry.menu
        row.hidden = location === 'overview' && !entry.homeAvailable
        input.disabled = row.hidden
        label.append(input, launcherIcon(entry), element('span', '', entry.name))
        row.append(label)
        for (const [move, text, title] of [['up', '↑', '上移'], ['down', '↓', '下移']]) {
          const button = element('button', 'button secondary', text)
          button.type = 'button'
          button.dataset.configMove = move
          button.setAttribute('aria-label', title + entry.name)
          row.append(button)
        }
        list.append(row)
      }
      updateMoveButtons(list)
      overviewConfigApps.append(list)
    }
    showConfigLocation('overview')
  }
  function readOverviewConfigForm() {
    const apps = { ...state.preferences.apps }
    for (const list of overviewConfigApps.querySelectorAll('[data-config-list]')) {
      const location = list.dataset.configList
      Array.from(list.children).forEach((row, index) => {
        const key = row.dataset.configKey
        const input = row.querySelector('input')
        if (row.hidden || input.disabled) return
        if (input.checked !== input.defaultChecked) apps[key] = { ...apps[key], [location]: input.checked }
        if (list.dataset.moved) apps[key] = { ...apps[key], [`${location}Order`]: index }
      })
    }
    return { ...state.preferences, overviewSortByClicks: overviewSortClicks.checked, apps }
  }
  function openOverviewConfigDialog() {
    if (!overviewConfigDialog) return
    document.querySelector('#overview-config-error').hidden = true
    renderOverviewConfig()
    openDialog(overviewConfigDialog)
    overviewConfigBody.scrollTop = 0
  }
  function openOverviewEntry(entry, { fromTile = false } = {}) {
    if (!entry.homeAvailable) return showToast('应用未运行，暂时无法打开')
    if (!entry.view && !entry.url) return showToast('此应用暂未提供打开入口')
    const count = fromTile && state.preferences.overviewSortByClicks
    if (count) ranking.record(entry.key)
    if (entry.view) return setView(entry.view)
    openExternalApp(entry.ext)
    if (count) onOverviewChanged?.()
  }

  let configEntry = null
  let pendingIcon = null
  function renderAppConfigPreview() {
    const entry = configEntry
    if (!entry) return
    const iconUrl = pendingIcon?.reset ? defaultIconUrl(entry.ext || entry.app)
      : pendingIcon ? `data:${pendingIcon.mime};base64,${pendingIcon.data}` : entry.iconUrl
    appConfigIconPreview.replaceChildren(launcherIcon({ ...entry, iconUrl, showIcon: appConfigShowIcon.checked }))
    appConfigIconReset.disabled = appConfigShowIcon.checked && (pendingIcon?.reset || (!pendingIcon && !customIconFor(entry.key)))
  }
  const advancedPanel = document.querySelector('#app-config-advanced')
  function showAdvancedFields(entry, fields) {
    const saved = advancedOptions(entry.key)
    for (const [key, title, choices] of fields) {
      const label = element('label', 'app-option', title)
      const select = element('select')
      select.dataset.option = key
      for (const [value, name] of Object.entries(choices)) select.add(new Option(name, value))
      select.value = saved[key] ?? (key === 'precision' ? 'auto' : select.options[0].value)
      label.append(select)
      advancedPanel.append(label)
    }
  }

  async function renderAdvancedSettings(entry) {
    advancedPanel.replaceChildren(element('h4', 'app-config-subtitle', '应用设置'))
    if (entry.ext) {
      const app = entry.ext
      const note = element('p', '', '在飞牛系统设置中管理此应用的授权和配置。可用选项由安装包决定。')
      const settings = element('button', 'button secondary', '飞牛设置')
      settings.type = 'button'
      settings.disabled = externalIsTransitional(app)
      settings.addEventListener('click', async () => {
        const current = state.externalApps.find(item => item.appName === app.appName)
        if (!current || externalIsTransitional(current)) return
        settings.disabled = true
        if (!await openSettings(app.appName)) {
          note.textContent = '请在飞牛应用中心 → 已安装 → ' + (app.name || app.appName) + ' → 设置中继续。'
        }
        settings.disabled = false
      })
      advancedPanel.append(note, settings)
      if (app.control?.isOpen && entry.url) {
        const open = element('button', 'button secondary', '打开应用')
        open.type = 'button'
        open.dataset.openExternal = app.appName
        open.disabled = !entry.homeAvailable
        open.addEventListener('click', () => {
          const current = state.externalApps.find(item => item.appName === app.appName)
          if (current?.status === 'running') openExternalApp(current)
        })
        advancedPanel.append(open)
      }
      return
    }
    if (entry.app.builtin) {
      const field = BUILTIN_SETTINGS[entry.view]
      if (field) showAdvancedFields(entry, [field])
      else advancedPanel.hidden = true
      return
    }
    const note = element('p', '', '正在读取该应用支持的设置…')
    advancedPanel.append(note)
    try {
      // Reading the signed view must never trigger its data actions.
      const detail = await api('api/apps/' + encodeURIComponent(entry.key))
      if (configEntry !== entry) return
      const fields = declarativeOptions(detail.view)
      if (!fields.length) note.textContent = '此应用没有声明可配置的读取动作或数值。'
      else {
        note.remove()
        showAdvancedFields(entry, fields)
      }
    } catch {
      note.textContent = '暂时无法读取应用设置。仍可调整应用在首页和菜单中的显示方式。'
    }
  }

  function openAppConfigDialog(key) {
    const entry = installedEntries().find(item => item.key === key)
    if (!entry || !appConfigDialog) return
    configEntry = entry
    pendingIcon = null
    appConfigError.hidden = true
    appConfigError.textContent = ''
    appConfigName.textContent = entry.name
    appConfigMeta.textContent = [entry.typeLabel, entry.version && `v${entry.version}`].filter(Boolean).join(' · ')
    appConfigDesktopNote.textContent = entry.ext
      ? '图标和可见范围由飞牛与应用开发者管理。请在该应用的系统设置中查看可用选项。'
      : '此应用在应用岛内打开，没有独立的系统桌面图标。'
    appConfigOverview.checked = entry.overview
    setOverviewAvailability(entry.homeAvailable)
    appConfigMenu.checked = entry.menu
    appConfigShowIcon.checked = entry.showIcon
    appConfigIconFile.value = ''
    appConfigSave.disabled = false
    advancedPanel.hidden = false
    void renderAdvancedSettings(entry)
    renderAppConfigPreview()
    openDialog(appConfigDialog)
    appConfigForm.querySelector('.app-config-body').scrollTop = 0
  }
  function resetAppConfigIcon() {
    pendingIcon = customIconFor(configEntry.key) ? { reset: true } : null
    appConfigIconFile.value = ''
    appConfigShowIcon.checked = true
    appConfigError.hidden = true
    renderAppConfigPreview()
  }
  async function saveAppConfig(event) {
    event.preventDefault()
    const entry = configEntry
    if (!entry || appConfigSave.disabled) return
    const key = entry.key
    const display = {
      menu: appConfigMenu.checked,
      showIcon: appConfigShowIcon.checked,
    }
    const fields = [...advancedPanel.querySelectorAll('select[data-option]')]
    if (fields.length) display.advanced = Object.fromEntries(fields.map(field => [field.dataset.option, field.value]))
    appConfigError.hidden = true
    appConfigSave.disabled = true
    appConfigForm.inert = true
    try {
      await viewWrite
      if (!appConfigOverview.disabled && installedEntries().some(item => item.key === key && item.homeAvailable)) {
        display.overview = appConfigOverview.checked
      }
      if (pendingIcon) {
        const path = pendingIcon.reset ? 'api/ui/app-icon/reset' : 'api/ui/app-icon'
        const data = await api(path, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ key, ...pendingIcon, display }),
        })
        applyPreferences(data.preferences)
      } else {
        const apps = { ...state.preferences.apps }
        apps[key] = { ...apps[key], ...display }
        if (!await savePreferences({ ...state.preferences, apps }, { notify: false, errorTarget: appConfigError })) return
      }
      closeDialog(appConfigDialog)
      showToast(`已保存「${entry.name}」配置`)
    } catch (error) {
      appConfigError.textContent = error.message || '保存配置失败'
      appConfigError.hidden = false
    } finally {
      appConfigSave.disabled = false
      appConfigForm.inert = false
    }
  }
  function readIconFile(file) {
    return new Promise((resolve, reject) => {
      if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type)) { reject(new Error('仅支持 PNG / JPEG / WebP 图标')); return }
      if (file.size > 256 * 1024) { reject(new Error('图标文件不能超过 256KB')); return }
      const reader = new FileReader()
      reader.onload = () => {
        const value = String(reader.result || '')
        const comma = value.indexOf(',')
        resolve(comma >= 0 ? value.slice(comma + 1) : '')
      }
      reader.onerror = () => reject(new Error('读取图标文件失败'))
      reader.readAsDataURL(file)
    })
  }

  // Static event bindings.
  document.querySelector('.side-nav')?.addEventListener('click', event => {
    const externalMenu = event.target.closest('#my-apps-nav [data-external-menu-app]')
    if (externalMenu) {
      const app = state.externalApps.find(item => item.appName === externalMenu.dataset.externalMenuApp)
      if (app) void openExternalApp(app)
      return
    }
    const button = event.target.closest('#my-apps-nav [data-view]')
    if (!button) return
    setView(button.dataset.view)
  })
  function dispatchAppCommand(event) {
    const button = event.target.closest('button')
    if (!button || button.disabled) return
    if (event.currentTarget === detailsActions) closeDialog(detailsDialog)
    const data = button.dataset
    if (data.fnosInstall) {
      const app = state.storeIndex?.get(data.fnosInstall)
      if (app) installer.open(app)
    } else if (button.matches('[data-app-more-key]')) openDetails(data.appMoreKey)
    else if (button.matches('[data-app-config-key]')) openAppConfigDialog(data.appConfigKey)
    else if (button.matches('[data-external-catalog-action]')) void handleExternalCatalogInstall(data.catalogAppId)
    else if (data.externalAction) void handleExternalAction(data.externalAction, data.externalAppId)
    else if (data.appAction) void handleAppAction(data.appAction, data.appId)
  }
  appsGrid.addEventListener('click', dispatchAppCommand)
  detailsActions.addEventListener('click', dispatchAppCommand)
  detailsDialog.addEventListener('close', () => {
    if (detailsDialog.open) return
    storeView.cancel()
    detailsBody.replaceChildren()
    detailsActions.replaceChildren()
  })
  detailsDialog.querySelector('[data-close-app-details]').addEventListener('click', () => closeDialog(detailsDialog))
  detailsDialog.addEventListener('click', event => {
    if (event.target === detailsDialog) closeDialog(detailsDialog)
  })
  filterTabs.forEach(tab => {
    tab.addEventListener('click', () => {
      state.filter = tab.dataset.appFilter
      renderAppsView()
    })
  })
  categoryTabs.forEach(tab => {
    tab.addEventListener('click', () => {
      state.category = tab.dataset.appCategory
      renderAppsView()
    })
  })
  for (const [key, input] of Object.entries(facets)) {
    input.addEventListener('change', () => {
      state[key] = input.value
      renderAppsView()
    })
  }
  resetFilters.addEventListener('click', () => {
    Object.assign(state, { filter: 'all', category: 'all', source: 'all', type: 'all', sort: 'default', query: '' })
    searchInput.value = ''
    renderAppsView()
  })
  retryExternal.addEventListener('click', () => { void loadExternalApps() })
  storeRetry.addEventListener('click', () => { void loadFnosCatalog(true) })
  for (const button of [previousPage, nextPage]) {
    button.addEventListener('click', () => {
      state.page += button === nextPage ? 1 : -1
      renderAppsView()
      appsGrid.focus({ preventScroll: true })
      appsGrid.scrollIntoView({ block: 'start' })
    })
  }
  viewSwitch.forEach(button => {
    button.addEventListener('click', () => {
      const mode = button.dataset.appsView
      if (mode === (state.pendingView || state.preferences.appsViewMode)) return
      const writing = Boolean(state.pendingView)
      state.pendingView = mode
      renderAppsView()
      if (!writing) viewWrite = writeViewMode()
    })
  })
  appsConfigButton?.addEventListener('click', () => openConfigDialog())
  for (const button of document.querySelectorAll('[data-close-app-config]')) button.addEventListener('click', () => closeDialog(appConfigDialog))
  appConfigForm?.addEventListener('submit', event => { void saveAppConfig(event) })
  appConfigIconUpload?.addEventListener('click', () => appConfigIconFile?.click())
  appConfigDialog?.addEventListener('cancel', event => {
    if (appConfigForm.inert) event.preventDefault()
  })
  appConfigShowIcon?.addEventListener('change', renderAppConfigPreview)
  appConfigIconFile?.addEventListener('change', async () => {
    const file = appConfigIconFile.files?.[0]
    if (!file) return
    const entry = configEntry
    appConfigSave.disabled = true
    try {
      const data = await readIconFile(file)
      if (entry !== configEntry || appConfigIconFile.files?.[0] !== file) return
      pendingIcon = { mime: file.type, data }
      appConfigShowIcon.checked = true
      appConfigError.hidden = true
      renderAppConfigPreview()
    } catch (error) {
      if (entry === configEntry) {
        appConfigError.textContent = error.message
        appConfigError.hidden = false
      }
    } finally {
      if (entry === configEntry) appConfigSave.disabled = false
    }
  })
  appConfigIconReset?.addEventListener('click', resetAppConfigIcon)
  appsOverviewConfigButton?.addEventListener('click', openOverviewConfigDialog)
  overviewSortClicks.addEventListener('change', updateSortHint)
  searchInput?.addEventListener('input', () => {
    state.query = searchInput.value
    renderAppsView()
  })
  document.querySelector('#apps-refresh')?.addEventListener('click', () => {
    void refreshAllSources()
  })
  appsInstallFpk?.addEventListener('click', () => {
    if (state.externalStageBusy) return
    fpkFileInput?.click()
  })
  fpkFileInput?.addEventListener('change', () => {
    const file = fpkFileInput.files?.[0]
    if (file) void handleFpkSelection(file)
  })
  document.querySelector('#apps-repair-button')?.addEventListener('click', () => { void repairRegistry() })
  sourceList?.addEventListener('click', event => {
    const preset = event.target.closest('button[data-source-preset]')
    if (preset) {
      const url = state.about?.repos?.[preset.dataset.sourcePreset] || ''
      openSourceDialog(url)
      return
    }
    const button = event.target.closest('button[data-source-action]')
    if (!button) return
    void handleSourceAction(button.dataset.sourceAction, button.dataset.sourceId)
  })
  sourceForm?.addEventListener('submit', event => { void previewSource(event) })
  sourceForm?.addEventListener('input', () => {
    if (state.sourcePreview) resetSourcePreview()
  })
  sourceConfirm?.addEventListener('click', () => { void confirmAddSource() })
  for (const button of document.querySelectorAll('[data-close-config], [data-close-source]')) {
    button.addEventListener('click', () => closeDialog(sourceDialog))
  }
  for (const button of document.querySelectorAll('[data-close-overview-config]')) {
    button.addEventListener('click', () => closeDialog(overviewConfigDialog))
  }
  for (const button of document.querySelectorAll('[data-config-location]')) {
    button.addEventListener('click', () => {
      showConfigLocation(button.dataset.configLocation)
      overviewConfigBody.scrollTop = 0
    })
  }
  overviewConfigApps?.addEventListener('click', event => {
    const move = event.target.closest('button[data-config-move]')
    if (!move) return
    const row = move.closest('.overview-config-row')
    const list = row.parentNode
    const rows = [...list.children].filter(item => !item.hidden)
    const other = rows[rows.indexOf(row) + (move.dataset.configMove === 'up' ? -1 : 1)]
    if (!other || row.hidden) return
    const marker = document.createComment('move')
    row.replaceWith(marker)
    other.replaceWith(row)
    marker.replaceWith(other)
    list.dataset.moved = 'true'
    updateMoveButtons(list)
    if (move.disabled) row.querySelector('input').focus()
    else move.focus()
  })
  overviewConfigDialog.addEventListener('cancel', event => {
    if (overviewConfigForm.inert) event.preventDefault()
  })
  overviewConfigForm.addEventListener('submit', async event => {
    event.preventDefault()
    if (overviewConfigForm.inert) return
    const errorTarget = document.querySelector('#overview-config-error')
    errorTarget.hidden = true
    overviewConfigForm.inert = true
    try {
      await viewWrite
      if (await savePreferences(readOverviewConfigForm(), { errorTarget })) closeDialog(overviewConfigDialog)
    } finally {
      overviewConfigForm.inert = false
    }
  })
  actionConfirm?.addEventListener('click', async () => {
    const action = state.confirmAction
    if (!action) return
    actionConfirm.disabled = true
    if (actionError) {
      actionError.textContent = ''
      actionError.hidden = true
    }
    try {
      const outcome = await action()
      if (outcome && outcome.reopen) {
        actionConfirm.disabled = false
        return
      }
      state.confirmAction = null
      closeDialog(actionDialog)
      await refreshApps({ notify: false })
      await onAppsChanged()
    } catch (error) {
      if (actionError) {
        actionError.textContent = error.message || '操作失败'
        actionError.hidden = false
      }
    } finally {
      actionConfirm.disabled = false
    }
  })
  for (const button of document.querySelectorAll('[data-close-app-action]')) {
    button.addEventListener('click', () => {
      state.confirmAction = null
      closeDialog(actionDialog)
    })
  }
  actionDialog?.addEventListener('close', () => { state.confirmAction = null })
  const footerUpdate = document.getElementById('footer-update-check')
  footerUpdate?.addEventListener('click', () => { void checkUpdate({ force: true }) })
  const footerStatus = document.getElementById('footer-update-status')
  footerStatus?.addEventListener('click', () => {
    const result = updateResult()
    if (!result || result.ok === false) void checkUpdate({ force: true })
    else openUpdateDialog()
  })
  document.getElementById('about-update-check')?.addEventListener('click', () => { void checkUpdate({ force: true }) })
  for (const button of document.querySelectorAll('[data-close-update]')) {
    button.addEventListener('click', () => {
      if (updateApplyBusy()) return
      state.updateApply = null
      closeDialog(updateDialog)
    })
  }
  updateDialog?.addEventListener('close', () => {
    if (!updateApplyBusy()) state.updateApply = null
  })
  updateBody?.addEventListener('click', event => {
    if (event.target.closest('a')) return
    const button = event.target.closest('button[data-update-action]')
    if (!button || button.disabled) return
    const action = button.dataset.updateAction
    if (action === 'start-update') void startUpdate()
    else if (action === 'reset-update') resetUpdateApply()
  })
  appViewRefresh?.addEventListener('click', refreshActiveAppView)
  appViewUninstall?.addEventListener('click', () => {
    const app = state.activeAppId ? installedApp(state.activeAppId) : null
    if (app && allowed('uninstall')) confirmUninstall(app)
  })
  appViewBody?.addEventListener('click', event => {
    const button = event.target.closest('button[data-declarative-action]')
    if (!button) return
    void runAction(button.dataset.declarativeAction)
  })

  return {
    async loadAll() {
      await Promise.all([refreshApps(), loadAbout(), loadPreferences()])
      renderNavigation()
      renderAppsView()
    },
    async refreshApps() {
      await refreshApps()
    },
    loadAbout,
    renderNavigation,
    renderAppsView,
    updateAboutUi,
    checkUpdate,
    syncActiveClass,
    titleForView,
    openAppView: loadAppView,
    closeAppView,
    isInstalled(appId) {
      return Boolean(installedApp(appId))
    },
    appName(appId) {
      return installedApp(appId)?.name || null
    },
    refreshActiveAppView,
    autoCheckUpdate() {
      void checkUpdate({ force: false, silent: true })
    },
    overviewModel,
    showCatalog,
    checkHomeStatus,
    advancedOptions,
    installedEntries,
    async saveWidgets(draft, errorTarget) {
      await viewWrite
      const apps = { ...state.preferences.apps }
      const installed = new Set(installedEntries().filter(entry => entry.homeAvailable).map(entry => entry.key))
      draft.forEach(({ key, metrics, widgetSize }, widgetOrder) => {
        if (!installed.has(key)) return
        if (!metrics.length && !apps[key]?.metrics?.length) return
        const next = { ...apps[key], metrics }
        if (metrics.length) Object.assign(next, { widgetOrder, widgetSize })
        else {
          delete next.widgetOrder
          delete next.widgetSize
        }
        apps[key] = next
      })
      return savePreferences({ ...state.preferences, apps }, { notify: false, errorTarget })
    },
    launcherIcon,
    openOverviewEntry,
    loadPreferences,
    savePreferences,
    getAbout() { return state.about },
    setStoreReviewMode(enabled) {
      state.storeReviewMode = Boolean(enabled)
      if (state.storeReviewMode) {
        installer.close()
        storeController?.abort()
        state.storeIndex = null
        state.storeTime = 0
        state.storeCached = false
        state.externalApps = []
        state.externalLoaded = false
        state.externalLoading = false
        state.externalError = ''
      }
    },
  }
}
