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
  standard: '标准版（普通权限，无 root 采集进程）',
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
const METRIC_LABELS = Object.freeze({ cpu: 'CPU 使用率', memory: '内存使用率', temp: '温度', mappings: '端口映射', scan: '端口扫描', storage: '存储空间', netdiag: '网络诊断', status: '应用状态', version: '版本信息' })
const METRIC_AVAILABILITY = Object.freeze({
  'fn.toolbox.monitor': ['cpu', 'memory', 'temp'],
  'fn.toolbox.mappings': ['mappings', 'status'],
  'fn.toolbox.scan': ['scan', 'status'],
  'fn.toolbox.storage': ['storage', 'status'],
  'fn.toolbox.netdiag': ['netdiag', 'status'],
})
const DEFAULT_METRICS = Object.freeze({
  'fn.toolbox.monitor': ['cpu', 'memory'],
  'fn.toolbox.mappings': ['mappings'],
  'fn.toolbox.scan': ['scan'],
  'fn.toolbox.storage': ['storage'],
  'fn.toolbox.netdiag': ['netdiag'],
})
function defaultPreferences() { return { schemaVersion: 1, appsViewMode: 'card', sidebarCollapsed: false, apps: {} } }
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
  return classifyAppText([app.appName, app.name, app.source, app.docker ? 'docker' : ''].join(' '))
}

export function createAppsController({
  api,
  setView,
  getCurrentView,
  onAppsChanged,
  showToast,
}) {
  const state = {
    apps: [],
    sources: [],
    revision: 0,
    repairRequired: false,
    repairMessage: '',
    filter: 'all',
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
    externalError: '',
    externalBusy: new Set(),
    externalStageBusy: false,
    category: 'all',
    preferences: defaultPreferences(),
    preferencesLoaded: false,
    storeReviewMode: false,
  }

  const nav = document.querySelector('#my-apps-nav')
  const appsGrid = document.querySelector('#apps-grid')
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
  const sourceDialog = document.querySelector('#apps-config-dialog')
  const appConfigDialog = document.querySelector('#app-config-dialog')
  const appConfigForm = document.querySelector('#app-config-form')
  const appConfigTitle = document.querySelector('#app-config-title')
  const appConfigMeta = document.querySelector('#app-config-meta')
  const appConfigKey = document.querySelector('#app-config-key')
  const appConfigCategory = document.querySelector('#app-config-category')
  const appConfigCardStyle = document.querySelector('#app-config-card-style')
  const appConfigOverview = document.querySelector('#app-config-overview')
  const appConfigMenu = document.querySelector('#app-config-menu')
  const appConfigShowIcon = document.querySelector('#app-config-show-icon')
  const appConfigIconPreview = document.querySelector('#app-config-icon-preview')
  const appConfigIconFallback = document.querySelector('#app-config-icon-fallback')
  const appConfigIconFile = document.querySelector('#app-config-icon-file')
  const appConfigIconUpload = document.querySelector('#app-config-icon-upload')
  const appConfigIconReset = document.querySelector('#app-config-icon-reset')
  const appConfigMetrics = document.querySelector('#app-config-metrics')
  const appConfigError = document.querySelector('#app-config-error')
  const overviewConfigDialog = document.querySelector('#overview-config-dialog')
  const overviewConfigForm = document.querySelector('#overview-config-form')
  const overviewConfigApps = document.querySelector('#overview-config-apps')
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
  function categoryFor(key, fallback) { return state.preferences?.apps?.[key]?.category || fallback }
  function renderIconFor(key, app, { sidebar = false } = {}) {
    const label = app?.name || app?.appName || '?'
    if (!showIconFor(key)) return element(sidebar ? 'span' : 'div', sidebar ? 'side-icon' : 'app-card-icon app-icon-fallback', label.slice(0, 1))
    const url = customIconFor(key)
    if (url) {
      const image = document.createElement('img')
      image.className = sidebar ? 'side-app-icon' : 'app-card-icon'
      image.src = url; image.alt = ''; image.loading = 'lazy'
      return image
    }
    if (sidebar) {
      if (app?.iconUrl && app?.icon === 'icon.png') {
        const image = document.createElement('img'); image.className = 'side-app-icon'; image.src = app.iconUrl; image.alt = ''; return image
      }
      return element('span', 'side-icon', app?.icon || '◈')
    }
    if (app?.type === 'external' || app?.status !== undefined) return externalIcon(app)
    return appIcon(app)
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

  function entryKey(app) {
    if (app.type === 'external') return app.id
    return app.id
  }
  function toolboxMenuEntries() {
    const installed = state.apps.filter(app => app.installed)
    const prefs = state.preferences?.apps || {}
    return installed
      .map((app, index) => ({ app, key: entryKey(app), index, pref: prefs[entryKey(app)] || {} }))
      .filter(item => item.pref.menu !== false)
      .sort((a, b) => {
        const ao = Number.isInteger(a.pref.menuOrder) ? a.pref.menuOrder : 1000 + a.index
        const bo = Number.isInteger(b.pref.menuOrder) ? b.pref.menuOrder : 1000 + b.index
        return ao - bo || a.index - b.index
      })
  }
  function externalMenuEntries() {
    if (!state.externalLoaded) return []
    const prefs = state.preferences?.apps || {}
    const catalogNames = new Set(state.apps.filter(app => app.type === 'external').map(app => app.appname))
    return state.externalApps
      .filter(app => !catalogNames.has(app.appName))
      .map((app, index) => ({ app, key: `external:${app.appName}`, index, pref: prefs[`external:${app.appName}`] || {} }))
      .filter(item => item.pref.menu === true)
      .sort((a, b) => {
        const ao = Number.isInteger(a.pref.menuOrder) ? a.pref.menuOrder : 9000 + a.index
        const bo = Number.isInteger(b.pref.menuOrder) ? b.pref.menuOrder : 9000 + b.index
        return ao - bo || a.index - b.index
      })
  }
  function renderNavigation() {
    if (!nav) return
    const items = []
    for (const { app } of toolboxMenuEntries()) items.push({ kind: 'toolbox', app, view: app.builtin ? app.entry.view : `app/${app.id}` })
    for (const app of state.apps.filter(item => item.type === 'external')) {
      const info = externalCatalogState(app)
      const pref = state.preferences?.apps?.[app.id] || {}
      if (info.installed && pref.menu === true) items.push({ kind: 'external', app: info.installed })
    }
    for (const { app } of externalMenuEntries()) items.push({ kind: 'external', app })
    const current = getCurrentView()
    nav.replaceChildren()
    if (!items.length) {
      const empty = element('p', 'side-apps-empty', '暂无应用')
      nav.append(empty)
    } else {
      for (const item of items) {
        const button = element('button', 'side-item')
        button.type = 'button'
        if (item.kind === 'external') {
          const key = `external:${item.app.appName}`
          button.dataset.externalMenuApp = item.app.appName
          button.title = item.app.name || item.app.appName
          if (item.app.control?.isOpen && externalServiceUrl(item.app)) button.dataset.externalMenuUrl = externalServiceUrl(item.app)
          button.append(renderIconFor(key, item.app, { sidebar: true }))
          button.append(element('span', 'side-app-name', item.app.name || item.app.appName))
        } else {
          const app = item.app
          button.dataset.view = item.view
          button.dataset.appId = app.id
          button.title = app.name
          if (current === item.view) button.classList.add('active')
          button.append(renderIconFor(app.id, app, { sidebar: true }))
          button.append(element('span', 'side-app-name', app.name))
        }
        nav.append(button)
      }
    }
    const installedCount = state.apps.filter(app => app.installed).length
    if (appsCount) appsCount.textContent = String(installedCount)
  }

  function renderSources() {
    if (!sourceList) return
    const children = []
    const builtin = element('article', 'apps-source-item apps-source-builtin')
    const builtinMain = element('div', 'apps-source-main')
    builtinMain.append(
      element('strong', '', '飞牛工具箱内置目录'),
      element('p', 'form-note', '随签名主包发布的官方应用，离线可用；无需联网或信任配置。'),
    )
    const builtinActions = element('div', 'apps-source-actions')
    if (state.about?.repos?.github) {
      const github = element('button', 'button secondary', '添加 GitHub 官方源')
      github.type = 'button'
      github.dataset.sourcePreset = 'github'
      builtinActions.append(github)
    }
    if (state.about?.repos?.gitee) {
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

  function filterEntry(entry) {
    const { app, ext, kind } = entry
    const query = state.query.trim().toLowerCase()
    if (state.category !== 'all' && entry.category !== state.category) return false
    if (query) {
      const hay = [
        app?.name, app?.id, app?.summary, app?.publisherName, app?.appname,
        ext?.name, ext?.appName, ext?.source, ext?.version,
      ].filter(Boolean).join(' ').toLowerCase()
      if (!hay.includes(query)) return false
    }
    if (state.filter === 'installed' && !entry.installed) return false
    if (state.filter === 'updates' && !entry.updateAvailable) return false
    if (state.filter === 'official' && !entry.official) return false
    if (state.filter === 'thirdparty' && !entry.thirdparty) return false
    if (state.filter === 'fnapps' && !(kind === 'external' || kind === 'catalog')) return false
    if (state.filter === 'docker' && !entry.docker) return false
    return true
  }
  function unifiedEntries() {
    const entries = []
    for (const app of state.apps) {
      if (app.type === 'external') {
        const info = externalCatalogState(app)
        entries.push({
          kind: 'catalog', key: app.id, app,
          installed: Boolean(info.installed), updateAvailable: Boolean(info.updateAvailable),
          category: categoryFor(app.id, classifyToolboxApp(app)), official: app.source?.sourceId === 'fn.toolbox.official', thirdparty: app.source?.sourceId !== 'fn.toolbox.official',
          docker: app.kind === 'docker' || Boolean(info.installed?.docker),
          sortVersion: app.version,
        })
      } else {
        entries.push({
          kind: 'toolbox', key: app.id, app,
          installed: Boolean(app.installed), updateAvailable: Boolean(app.updateAvailable),
          category: categoryFor(app.id, classifyToolboxApp(app)), official: Boolean(app.builtin) || app.source?.sourceId === 'fn.toolbox.official',
          thirdparty: !app.builtin && app.source?.sourceId !== 'fn.toolbox.official',
          docker: false, sortVersion: app.latestVersion || app.installedVersion,
        })
      }
    }
    for (const app of state.apps.filter(item => item.type === 'external')) {
      const info = externalCatalogState(app)
      if (!info.installed) continue
      const pref = state.preferences.apps?.[app.id] || {}
      if (pref.overview === false) continue
      const category = categoryFor(app.id, classifyToolboxApp(app))
      const custom = customIconFor(app.id)
      installed.push({
        key: app.id, kind: 'catalog', app, ext: info.installed, name: app.name,
        iconUrl: custom || info.installed.iconUrl, showIcon: showIconFor(app.id), icon: null, version: info.installedVersion || app.version,
        category, categoryLabel: CATEGORY_LABELS[category] || '其他',
        metrics: Array.isArray(pref.metrics) ? pref.metrics : ['status'], cardStyle: pref.cardStyle || 'auto', order: pref.overviewOrder,
        appName: app.appname, url: externalServiceUrl(info.installed), summary: app.summary,
      })
    }
    if (!state.storeReviewMode && state.externalLoaded) {
      const catalogNames = new Set(state.apps.filter(app => app.type === 'external').map(app => app.appname))
      for (const ext of state.externalApps) {
        if (catalogNames.has(ext.appName)) continue
        entries.push({
          kind: 'external', key: `external:${ext.appName}`, app: ext, ext,
          installed: true, updateAvailable: false,
          category: categoryFor(`external:${ext.appName}`, classifyExternalApp(ext)), official: false, thirdparty: false,
          docker: Boolean(ext.docker), sortVersion: ext.version,
        })
      }
    }
    const filtered = entries.filter(filterEntry)
    if (state.filter === 'latest') filtered.sort((a, b) => compareVersionStrings(b.sortVersion || '', a.sortVersion || '') || String(a.app?.name || a.ext?.name || '').localeCompare(String(b.app?.name || b.ext?.name || ''), 'zh-CN'))
    return filtered
  }
  function entryIcon(entry) {
    if (entry.kind === 'toolbox') return appIcon(entry.app)
    if (entry.kind === 'catalog') {
      const info = externalCatalogState(entry.app)
      if (info?.installed) return externalIcon(info.installed)
      return element('div', 'app-card-icon app-icon-fallback', entry.app.kind === 'docker' ? 'D' : '▣')
    }
    return externalIcon(entry.ext)
  }
  function appIcon(app) {
    if (app.iconUrl && app.icon === 'icon.png') {
      const image = document.createElement('img')
      image.className = 'app-card-icon'
      image.src = app.iconUrl
      image.alt = ''
      image.addEventListener('error', () => {
        const fallback = element('div', 'app-card-icon app-icon-fallback', '◈')
        image.replaceWith(fallback)
      })
      return image
    }
    return element('div', 'app-card-icon app-icon-fallback', app.icon || '◈')
  }

  function externalCatalogState(app) {
    if (!app || app.type !== 'external') return null
    const installed = state.externalApps.find(item => item.appName === app.appname) || null
    const installedVersion = installed?.version || null
    const updateAvailable = Boolean(installed && installedVersion && compareVersionStrings(app.version, installedVersion) > 0)
    return { installed, installedVersion, updateAvailable }
  }

  function renderExternalCatalogCard(app) {
    const info = externalCatalogState(app) || { installed: null, installedVersion: null, updateAvailable: false }
    const installed = info.installed
    const installedVersion = info.installedVersion
    const updateAvailable = info.updateAvailable
    const statusReady = state.externalLoaded && !state.externalLoading
    const card = element('article', `app-card external-card external-catalog-card${installed ? ' installed' : ''}`)
    card.dataset.appId = app.id
    card.dataset.externalApp = app.appname || ''
    const head = element('div', 'app-card-head')
    if (installed) head.append(renderIconFor(app.id, installed))
    else if (showIconFor(app.id) && customIconFor(app.id)) {
      const image = document.createElement('img'); image.className = 'app-card-icon'; image.src = customIconFor(app.id); image.alt = ''; head.append(image)
    } else head.append(element('div', 'app-card-icon app-icon-fallback', app.kind === 'docker' ? 'D' : '▣'))
    const titleWrap = element('div', 'app-card-title')
    const titleRow = element('div', 'app-card-title-row')
    titleRow.append(element('h3', '', app.name))
    const versionText = installed && updateAvailable
      ? `v${installedVersion} → v${app.version}`
      : `v${installedVersion || app.version}`
    titleRow.append(element('span', 'app-version', versionText))
    titleWrap.append(titleRow)
    const sourceLabel = SOURCE_TYPE_LABELS[app.source?.kind] || app.source?.name || '应用源'
    const meta = element('p', 'app-card-meta')
    meta.textContent = `${sourceLabel} · 飞牛应用中心安装包 · ${app.appname || app.id}`
    titleWrap.append(meta)
    head.append(titleWrap)
    card.append(head, element('p', 'app-card-summary', app.summary))
    const hint = app.kind === 'docker'
      ? '类型：Docker 应用（Compose FPK）；由飞牛应用中心安装并管理容器生命周期。'
      : '类型：原生应用（飞牛安装包）；由飞牛应用中心安装并管理启停与卸载。'
    card.append(element('p', 'external-kind-hint', `${hint} 运行权限：${app.privilege === 'root' ? 'root' : 'package'}。`))
    const badges = element('div', 'app-card-badges')
    badges.append(element('span', 'app-badge', '飞牛安装包'))
    badges.append(element('span', 'app-badge', app.kind === 'docker' ? 'Docker 应用' : '原生应用'))
    badges.append(element('span', 'app-badge', app.privilege === 'root' ? 'root 权限' : 'package 权限'))
    if (installed) badges.append(element('span', 'app-badge ok', '已安装'))
    if (updateAvailable) badges.append(element('span', 'app-badge warn', '可更新'))
    if (app.sourcePaused) badges.append(element('span', 'app-badge warn', '来源暂停'))
    if (state.externalStageBusy) badges.append(element('span', 'app-badge warn', '下载中'))
    card.append(badges)
    const actions = element('div', 'app-card-actions')
    const busy = installed ? state.externalBusy.has(installed.appName) : false
    const transitional = installed ? EXTERNAL_TRANSITIONAL_STATUSES.has(installed.status) : false
    if (installed) {
      if (installed.control?.isOpen) {
        const url = externalServiceUrl(installed)
        if (url) {
          const open = element('button', 'button primary', '打开')
          open.type = 'button'
          open.dataset.externalAction = 'open'
          open.dataset.externalAppId = installed.appName
          open.disabled = busy
          actions.append(open)
        }
      }
      if (installed.control?.isStartStop && !transitional) {
        const enable = installed.status !== 'running'
        const toggle = element('button', `button ${enable ? 'secondary' : 'secondary'}`, enable ? '启动' : '停止')
        toggle.type = 'button'
        toggle.dataset.externalAction = enable ? 'start' : 'stop'
        toggle.dataset.externalAppId = installed.appName
        toggle.disabled = busy
        actions.append(toggle)
      }
      if (installed.control?.isUninstall && !transitional) {
        const uninstall = element('button', 'button secondary danger-text', '卸载')
        uninstall.type = 'button'
        uninstall.dataset.externalAction = 'uninstall'
        uninstall.dataset.externalAppId = installed.appName
        uninstall.disabled = busy
        actions.append(uninstall)
      }
      if (updateAvailable) {
        const update = element('button', 'button primary', '更新到最新版')
        update.type = 'button'
        update.dataset.externalCatalogAction = 'install'
        update.dataset.catalogAppId = app.id
        update.disabled = !statusReady || Boolean(app.sourcePaused) || state.externalStageBusy || busy
        actions.append(update)
      }
    } else {
      const install = element('button', 'button primary', statusReady ? '安装' : '读取状态中…')
      install.type = 'button'
      install.dataset.externalCatalogAction = 'install'
      install.dataset.catalogAppId = app.id
      install.disabled = !statusReady || Boolean(app.sourcePaused) || app.available === false || state.externalStageBusy
      if (!statusReady) install.title = '正在读取飞牛应用中心已安装状态'
      else if (app.sourcePaused) install.title = '应用源已暂停'
      else if (app.available === false) install.title = '当前平台暂无可用安装包'
      actions.append(install)
    }
    if (installed) {
      const config = element('button', 'button secondary', '配置'); config.type = 'button'; config.dataset.appConfigKey = app.id; config.title = '配置该应用'; actions.append(config)
    }
    card.append(actions)
    return card
  }

  function renderToolboxCard(app) {
    const card = element('article', `app-card${app.installed ? ' installed' : ''}`)
    card.dataset.appId = app.id
    const head = element('div', 'app-card-head')
    head.append(renderIconFor(app.id, app))
    const titleWrap = element('div', 'app-card-title')
    const titleRow = element('div', 'app-card-title-row')
    titleRow.append(element('h3', '', app.name))
    titleRow.append(element('span', 'app-version', app.installed && app.installedVersion && app.installedVersion !== app.latestVersion
      ? `v${app.installedVersion} → v${app.latestVersion}`
      : `v${app.installed ? app.installedVersion : app.latestVersion}`))
    titleWrap.append(titleRow)
    const meta = element('p', 'app-card-meta')
    meta.textContent = `${SOURCE_TYPE_LABELS[app.source?.kind] || app.source?.name || '内置'} · ${app.publisherName || app.publisherId || '未知发布者'} · ${CATEGORY_LABELS[categoryFor(app.id, classifyToolboxApp(app))] || '其他'}`
    titleWrap.append(meta)
    head.append(titleWrap)
    card.append(head, element('p', 'app-card-summary', app.summary))
    const badges = element('div', 'app-card-badges')
    badges.append(element('span', 'app-badge', app.appTypeLabel || TYPE_LABELS[app.type] || app.type))
    if (app.installed) badges.append(element('span', 'app-badge ok', '已安装'))
    if (app.updateAvailable) badges.append(element('span', 'app-badge warn', '可更新'))
    if (app.sourcePaused && !app.builtin) badges.append(element('span', 'app-badge warn', '来源暂停'))
    if (app.runtime?.background) badges.append(element('span', 'app-badge', '有后台任务'))
    const perm = element('span', 'app-permission-hint')
    perm.textContent = permissionSummary(app)
    badges.append(perm)
    card.append(badges)
    const actions = element('div', 'app-card-actions')
    if (app.installed) {
      const open = element('button', 'button primary', '打开'); open.type = 'button'; open.dataset.appAction = 'open'; open.dataset.appId = app.id; actions.append(open)
      if (app.updateAvailable) {
        const update = element('button', 'button secondary', '更新'); update.type = 'button'; update.dataset.appAction = 'update'; update.dataset.appId = app.id; update.disabled = Boolean(app.sourcePaused); if (app.sourcePaused) update.title = '应用源已暂停，无法更新'; actions.append(update)
      }
      const uninstall = element('button', 'button secondary danger-text', '卸载'); uninstall.type = 'button'; uninstall.dataset.appAction = 'uninstall'; uninstall.dataset.appId = app.id; actions.append(uninstall)
    } else {
      const install = element('button', 'button primary', '安装'); install.type = 'button'; install.dataset.appAction = 'install'; install.dataset.appId = app.id; install.disabled = Boolean(app.sourcePaused) || state.repairRequired; if (app.sourcePaused) install.title = '应用源已暂停，请先恢复来源'; actions.append(install)
    }
    if (app.installed) {
      const config = element('button', 'button secondary', '配置'); config.type = 'button'; config.dataset.appConfigKey = app.id; config.title = '配置该应用'; actions.append(config)
    }
    card.append(actions)
    return card
  }
  function renderExternalCard(app) {
    const card = element('article', `app-card external-card${app.status === 'running' ? ' installed' : ''}`)
    card.dataset.externalApp = app.appName
    const extKey = `external:${app.appName}`
    const head = element('div', 'app-card-head')
    head.append(renderIconFor(extKey, app))
    const titleWrap = element('div', 'app-card-title')
    const titleRow = element('div', 'app-card-title-row')
    titleRow.append(element('h3', '', app.name || app.appName))
    titleRow.append(element('span', 'app-version', `v${app.version || '—'}`))
    titleWrap.append(titleRow)
    const meta = element('p', 'app-card-meta')
    meta.textContent = `${app.source === 'official' ? '官方' : '第三方'} · ${externalTypeLabel(app)} · ${app.appName} · ${CATEGORY_LABELS[categoryFor(extKey, classifyExternalApp(app))] || '其他'}`
    titleWrap.append(meta)
    head.append(titleWrap)
    card.append(head)
    card.append(element('p', 'external-kind-hint', app.docker ? 'Docker 应用：由飞牛应用中心以 Docker Compose 管理容器生命周期。' : '原生应用：由飞牛应用中心管理服务进程与安装包生命周期。'))
    const badges = element('div', 'app-card-badges')
    badges.append(element('span', 'app-badge', externalTypeLabel(app)))
    const statusClass = app.status === 'running' ? ' ok' : (EXTERNAL_TRANSITIONAL_STATUSES.has(app.status) ? ' warn' : '')
    badges.append(element('span', `app-badge${statusClass}`, externalStatusLabel(app)))
    if (app.manualInstall) badges.append(element('span', 'app-badge', '本地 FPK'))
    if (state.externalBusy.has(app.appName)) badges.append(element('span', 'app-badge warn', '处理中'))
    card.append(badges)
    const actions = element('div', 'app-card-actions')
    const busy = state.externalBusy.has(app.appName)
    const transitional = EXTERNAL_TRANSITIONAL_STATUSES.has(app.status)
    if (app.control?.isOpen) {
      const url = externalServiceUrl(app)
      if (url) { const open = element('button', 'button primary', '打开'); open.type = 'button'; open.dataset.externalAction = 'open'; open.dataset.externalAppId = app.appName; open.disabled = busy; actions.append(open) }
    }
    if (app.control?.isStartStop && !transitional) {
      const enable = app.status !== 'running'
      const toggle = element('button', `button ${enable ? 'primary' : 'secondary'}`, enable ? '启动' : '停止')
      toggle.type = 'button'; toggle.dataset.externalAction = enable ? 'start' : 'stop'; toggle.dataset.externalAppId = app.appName; toggle.disabled = busy; actions.append(toggle)
    }
    if (app.control?.isUninstall && !transitional) {
      const uninstall = element('button', 'button secondary danger-text', '卸载'); uninstall.type = 'button'; uninstall.dataset.externalAction = 'uninstall'; uninstall.dataset.externalAppId = app.appName; uninstall.disabled = busy; actions.append(uninstall)
    }
    if (!actions.childNodes.length) actions.append(element('span', 'form-note', transitional ? `${externalStatusLabel(app)}，请稍候…` : '应用中心暂未提供可操作入口'))
    const config = element('button', 'button secondary', '配置'); config.type = 'button'; config.dataset.appConfigKey = extKey; config.title = '配置该应用'; actions.append(config)
    card.append(actions)
    return card
  }
  function renderAppsGrid() {
    if (!appsGrid) return
    if (state.repairRequired) { appsGrid.replaceChildren(); return }
    const mode = state.preferences?.appsViewMode || 'card'
    appsGrid.classList.remove('view-card', 'view-list', 'view-compact')
    appsGrid.classList.add(`view-${mode}`)
    const entries = unifiedEntries()
    if (!entries.length) {
      const empty = element('div', 'empty apps-empty')
      let title = state.query || state.filter !== 'all' || state.category !== 'all' ? '没有符合条件的应用' : '应用列表为空'
      let text = '调整筛选或搜索条件，或点击右上角“配置”添加应用源。'
      if (state.filter === 'fnapps' && state.externalLoading) { title = '正在读取飞牛应用中心…'; text = '请稍候。' }
      else if (state.filter === 'fnapps' && state.externalError && !state.externalApps.length) { title = '无法读取飞牛应用中心'; text = `${state.externalError}。请在飞牛应用网关内以管理员身份打开后重试。` }
      empty.append(element('h3', '', title), element('p', '', text))
      if (state.filter === 'fnapps' && state.externalError && !state.externalApps.length) {
        const retry = element('button', 'button secondary', '重试'); retry.type = 'button'; retry.dataset.externalAction = 'refresh'; empty.append(retry)
      }
      appsGrid.replaceChildren(empty)
      return
    }
    const cards = entries.map(entry => {
      if (entry.kind === 'toolbox') return renderToolboxCard(entry.app)
      if (entry.kind === 'catalog') return renderExternalCatalogCard(entry.app)
      return renderExternalCard(entry.ext)
    })
    appsGrid.replaceChildren(...cards)
  }

  function renderAppsView() {
    if (repairBanner) {
      repairBanner.hidden = !state.repairRequired
      if (repairMessage) repairMessage.textContent = state.repairMessage || '应用注册表需要修复'
    }
    for (const tab of filterTabs) {
      const active = tab.dataset.appFilter === state.filter
      tab.classList.toggle('active', active)
      tab.setAttribute('aria-selected', active ? 'true' : 'false')
    }
    for (const tab of categoryTabs) {
      const active = tab.dataset.appCategory === state.category
      tab.classList.toggle('active', active)
      tab.setAttribute('aria-selected', active ? 'true' : 'false')
    }
    for (const button of viewSwitch) {
      button.classList.toggle('active', button.dataset.appsView === (state.preferences?.appsViewMode || 'card'))
    }
    const installedCount = state.apps.filter(app => app.installed).length + (state.externalLoaded ? state.externalApps.filter(ext => !state.apps.some(app => app.type === 'external' && app.appname === ext.appName)).length : 0)
    const updateCount = state.apps.filter(app => app.updateAvailable || (app.type === 'external' && externalCatalogState(app)?.updateAvailable)).length
    const shown = unifiedEntries().length
    const catLabel = CATEGORY_LABELS[state.category] || '全部'
    let externalPart = ''
    if (state.externalLoading && !state.externalLoaded) externalPart = ' · 正在读取飞牛应用…'
    else if (state.externalError && !state.externalLoaded) externalPart = ' · 飞牛应用读取失败'
    else if (state.externalLoaded) externalPart = ` · 飞牛应用 ${state.externalApps.length} 个`
    setStatus(`当前显示 ${shown} 个应用（${catLabel}） · 已安装 ${installedCount} 个 · 可更新 ${updateCount} 个 · 已配置 ${state.sources.length} 个第三方应用源${externalPart}`)
    renderSources()
    renderAppsGrid()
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

  function updateText(result) {
    if (!result) return '尚未检查更新'
    if (result.ok === false) return '检查失败，点击重试'
    if (result.available) return `发现新版本 v${result.latestVersion}，点击查看`
    if (result.switchOptions?.canSwitchToAdvanced) return `可升级高级版 v${result.switchOptions.advancedVersion}，点击查看`
    return `已是最新版本 v${result.currentVersion}`
  }

  function renderUpdateStatus() {
    const result = updateResult()
    const text = state.updateBusy ? '正在检测更新…' : updateText(result)
    const footerStatus = document.getElementById('footer-update-status')
    if (footerStatus) {
      footerStatus.textContent = text
      footerStatus.classList.toggle('has-update', Boolean(result?.ok && (result.available || result.switchOptions?.canSwitchToAdvanced)))
      footerStatus.classList.toggle('is-error', Boolean(result?.ok === false))
      footerStatus.title = result?.error || (result?.source ? `检查来源：${result.source}` : '')
    }
    const aboutStatus = document.getElementById('about-update-status')
    if (aboutStatus) aboutStatus.textContent = text
    const aboutMessage = document.getElementById('about-update-message')
    if (aboutMessage) {
      aboutMessage.textContent = result?.ok && result.available
        ? `最新版本 v${result.latestVersion}（${result.releasedAt || '发布日期未知'}）`
        : (result?.ok && result.switchOptions?.canSwitchToAdvanced
          ? `可升级到高级版 v${result.switchOptions.advancedVersion}`
          : (result?.ok === false ? result.error || '检查更新失败' : ''))
    }
    const button = document.getElementById('footer-update-check')
    if (button) button.disabled = state.updateBusy || updateApplyBusy()
    const aboutButton = document.getElementById('about-update-check')
    if (aboutButton) aboutButton.disabled = state.updateBusy || updateApplyBusy()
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
      if (!state.storeReviewMode && !state.externalLoading) void loadExternalApps({ silent: true })
      if (notify) await onAppsChanged()
    } catch (error) {
      showAppsError(error.message || '读取应用列表失败')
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

  async function appCenterRequest(method, path, body) {
    const response = await fetch(path, {
      method,
      credentials: 'same-origin',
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

  function selectFilter(filter) {
    state.filter = filter
    renderAppsView()
    if (!state.storeReviewMode && (filter === 'fnapps' || filter === 'docker' || filter === 'all' || filter === 'installed' || filter === 'latest')) void loadExternalApps({ silent: true })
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

  function externalServiceUrl(app) {
    const service = app.appServiceInfo || {}
    if (service.fullUrl) return service.fullUrl
    const urls = service.urls || {}
    if (!urls.path) return ''
    if (!urls.host && !urls.port) return urls.path
    const protocol = urls.protocol || location.protocol.replace(':', '')
    return `${protocol}://${urls.host || location.hostname}${urls.port ? `:${urls.port}` : ''}${urls.path}`
  }

  function externalIcon(app) {
    const candidate = app.icon256 || app.icon || ''
    let usable = false
    if (candidate) {
      try {
        usable = new URL(candidate, location.href).origin === location.origin
      } catch {
        usable = false
      }
    }
    if (usable) {
      const image = document.createElement('img')
      image.className = 'app-card-icon'
      image.src = candidate
      image.alt = ''
      image.addEventListener('error', () => {
        image.replaceWith(element('div', 'app-card-icon app-icon-fallback', '▣'))
      })
      return image
    }
    return element('div', 'app-card-icon app-icon-fallback', app.docker ? 'D' : '▣')
  }

  function filteredExternalApps() {
    const query = state.query.trim().toLowerCase()
    return state.externalApps.filter(app => {
      if (!query) return true
      const haystack = [
        app.name,
        app.appName,
        app.version,
        app.status,
        externalStatusLabel(app),
        externalTypeLabel(app),
        app.source,
      ].filter(Boolean).join(' ').toLowerCase()
      return haystack.includes(query)
    })
  }

  async function fetchExternalApps() {
    const data = await appCenterRequest('GET', '/app-center/v1/app/installed?language=zh-CN')
    return Array.isArray(data?.list)
      ? data.list.filter(app => app && typeof app.appName === 'string' && app.appName !== 'fn-port-relay')
      : []
  }

  async function loadExternalApps({ silent = false } = {}) {
    if (state.storeReviewMode) {
      state.externalApps = []
      state.externalLoaded = false
      state.externalLoading = false
      state.externalError = ''
      return
    }
    if (state.externalLoading) return
    state.externalLoading = true
    if (!silent) state.externalError = ''
    renderAppsView()
    try {
      state.externalApps = await fetchExternalApps()
      state.externalLoaded = true
      state.externalError = ''
    } catch (error) {
      state.externalError = error.message || '读取飞牛应用中心失败'
      state.externalLoaded = true
    } finally {
      state.externalLoading = false
      renderAppsView()
    }
  }

  function renderExternalGrid() {
    if (!appsGrid) return
    if (state.externalLoading && !state.externalApps.length) {
      const empty = element('div', 'empty apps-empty external-empty')
      empty.append(element('h3', '', '正在读取飞牛应用中心…'), element('p', '', '请稍候。'))
      appsGrid.replaceChildren(empty)
      return
    }
    if (state.externalError && !state.externalApps.length) {
      const empty = element('div', 'empty apps-empty external-empty')
      empty.append(
        element('h3', '', '无法读取飞牛应用中心'),
        element('p', '', `${state.externalError}。该功能需要在飞牛应用网关内以管理员身份打开；可点击重试。`),
      )
      const retry = element('button', 'button secondary', '重试')
      retry.type = 'button'
      retry.dataset.externalAction = 'refresh'
      empty.append(retry)
      appsGrid.replaceChildren(empty)
      return
    }
    if (!state.externalLoaded && !state.externalLoading) {
      const empty = element('div', 'empty apps-empty external-empty')
      empty.append(element('h3', '', '尚未读取飞牛应用中心'), element('p', '', '点击“飞牛应用”标签或刷新以读取已安装应用。'))
      appsGrid.replaceChildren(empty)
      return
    }
    const list = filteredExternalApps()
    if (!list.length) {
      const empty = element('div', 'empty apps-empty external-empty')
      empty.append(
        element('h3', '', state.query ? '没有符合条件的飞牛应用' : '飞牛应用中心没有已安装应用'),
        element('p', '', '可点击右上角“安装本地 FPK”安装原生或 Docker 飞牛安装包。'),
      )
      appsGrid.replaceChildren(empty)
      return
    }
    const cards = list.map(app => {
      const card = element('article', `app-card external-card${app.status === 'running' ? ' installed' : ''}`)
      card.dataset.externalApp = app.appName
      const head = element('div', 'app-card-head')
      head.append(externalIcon(app))
      const titleWrap = element('div', 'app-card-title')
      const titleRow = element('div', 'app-card-title-row')
      titleRow.append(element('h3', '', app.name || app.appName))
      titleRow.append(element('span', 'app-version', `v${app.version || '—'}`))
      titleWrap.append(titleRow)
      const meta = element('p', 'app-card-meta')
      meta.textContent = `${app.source === 'official' ? '官方' : '第三方'} · ${externalTypeLabel(app)} · ${app.appName}`
      titleWrap.append(meta)
      head.append(titleWrap)
      card.append(head)
      card.append(element('p', 'external-kind-hint', app.docker
        ? 'Docker 应用：由飞牛应用中心以 Docker Compose 管理容器生命周期。'
        : '原生应用：由飞牛应用中心管理服务进程与安装包生命周期。'))
      const badges = element('div', 'app-card-badges')
      badges.append(element('span', 'app-badge', externalTypeLabel(app)))
      const statusClass = app.status === 'running' ? ' ok' : (EXTERNAL_TRANSITIONAL_STATUSES.has(app.status) ? ' warn' : '')
      badges.append(element('span', `app-badge${statusClass}`, externalStatusLabel(app)))
      if (app.manualInstall) badges.append(element('span', 'app-badge', '本地 FPK'))
      if (app.control?.isStartStop) badges.append(element('span', 'app-badge', '可启停'))
      if (app.control?.isUninstall) badges.append(element('span', 'app-badge', '可卸载'))
      if (state.externalBusy.has(app.appName)) badges.append(element('span', 'app-badge warn', '处理中'))
      card.append(badges)
      const actions = element('div', 'app-card-actions')
      const busy = state.externalBusy.has(app.appName)
      const transitional = EXTERNAL_TRANSITIONAL_STATUSES.has(app.status)
      if (app.control?.isOpen) {
        const url = externalServiceUrl(app)
        if (url) {
          const open = element('button', 'button primary', '打开')
          open.type = 'button'
          open.dataset.externalAction = 'open'
          open.dataset.externalAppId = app.appName
          open.disabled = busy
          actions.append(open)
        }
      }
      if (app.control?.isStartStop && !transitional) {
        const enable = app.status !== 'running'
        const toggle = element('button', `button ${enable ? 'primary' : 'secondary'}`, enable ? '启动' : '停止')
        toggle.type = 'button'
        toggle.dataset.externalAction = enable ? 'start' : 'stop'
        toggle.dataset.externalAppId = app.appName
        toggle.disabled = busy
        actions.append(toggle)
      }
      if (app.control?.isUninstall && !transitional) {
        const uninstall = element('button', 'button secondary danger-text', '卸载')
        uninstall.type = 'button'
        uninstall.dataset.externalAction = 'uninstall'
        uninstall.dataset.externalAppId = app.appName
        uninstall.disabled = busy
        actions.append(uninstall)
      }
      if (!actions.childNodes.length) {
        actions.append(element('span', 'form-note', transitional ? `${externalStatusLabel(app)}，请稍候…` : '应用中心暂未提供可操作入口'))
      }
      card.append(actions)
      return card
    })
    appsGrid.replaceChildren(...cards)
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
      if (state.filter === 'external') renderAppsView()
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
      if (state.filter === 'external') renderAppsView()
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
        '停止后可在“飞牛应用”列表重新启动。',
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
    if (pkg.appName && pkg.appName !== stage.appname) {
      throw new Error(`安装包应用标识不符（${pkg.appName}）`)
    }
    if (pkg.installed && pkg.installedInfo?.canUpgrade === false) {
      throw new Error('飞牛应用中心不允许本次安装（已安装相同版本或当前实例不可升级）。')
    }
    const isUpgrade = Boolean(pkg.installed)
    const packageType = pkg.packageType || 'path'
    const appName = pkg.appName || stage.appname
    const version = pkg.version || stage.version
    const info = isUpgrade
      ? await appCenterRequest('GET', `/app-center/v1/update/info?updateVersion=${encodeURIComponent(version)}&appName=${encodeURIComponent(appName)}&packageType=${encodeURIComponent(packageType)}&language=zh-CN`)
      : await appCenterRequest('GET', `/app-center/v1/install/info?appName=${encodeURIComponent(appName)}&version=${encodeURIComponent(version)}&packageType=${encodeURIComponent(packageType)}&language=zh-CN`)
    if (!info) throw new Error('飞牛应用中心未返回安装信息')
    const verification = info.packageVerification || {}
    const wizard = info.wizardInfo || {}
    if (wizard.hasWizard) throw new Error('该安装包需要飞牛应用中心交互向导，请前往应用中心手动安装。')
    const signature = typeof verification.fingerprint === 'string' && verification.fingerprint ? verification.fingerprint : null
    if (verification.requiresConfirmation && !signature) {
      throw new Error('飞牛应用中心要求签名确认但未返回校验指纹，请前往应用中心手动安装。')
    }
    const sysconfig = await appCenterRequest('GET', '/app-center/v1/sysconfig?language=zh-CN')
    const volume = Number.isInteger(wizard.installedVolumeID) && wizard.installedVolumeID > 0
      ? wizard.installedVolumeID
      : (sysconfig?.volumeID ?? sysconfig?.downloadAndInstallVolumeID)
    if (!Number.isInteger(volume)) throw new Error('无法确定飞牛存储空间 ID')
    const systemParameters = {
      agreedToProtocol: true,
      ...(signature ? { signatureConfirmation: signature } : {}),
      installVolumeID: wizard.installType === 'root' ? 0 : volume,
      dataVolumeId: volume,
      immediateStart: true,
      apiScope: {},
    }
    const started = isUpgrade
      ? await appCenterRequest('POST', '/app-center/v1/update/task', {
          appName,
          packageType,
          updateVersion: version,
          systemParameters,
          customParameters: [],
        })
      : await appCenterRequest('POST', '/app-center/v1/install/task', {
          appName,
          version,
          packageType,
          systemParameters,
          customParameters: [],
        })
    const taskId = started?.taskId || started?.data?.taskId
    if (!taskId) throw new Error('飞牛应用中心未返回安装任务 ID')
    progress(isUpgrade ? '飞牛应用中心正在更新应用，请稍候…' : '飞牛应用中心正在安装应用，请稍候…')
    for (let attempt = 0; attempt < 240; attempt += 1) {
      await sleep(1000)
      const status = await appCenterRequest('POST', isUpgrade ? '/app-center/v1/update/status' : '/app-center/v1/install/status', {
        taskId,
        language: 'zh-CN',
      })
      const code = status?.status
      if (code === 2) break
      if ([3, 4, 5].includes(code)) throw new Error(status?.outputText || status?.message || '飞牛应用中心安装失败')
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
        description: '应用源中的 FPK 安装包已下载并通过工具箱校验；确认后交由飞牛应用中心安装。',
        details: [
          `应用标识：${stage.appname} · 版本 v${stage.version} · 架构 ${stage.platform}`,
          `类型：${stage.kind === 'docker' ? 'Docker 应用（Compose FPK）' : '原生应用（飞牛安装包）'} · 运行权限 ${stage.runAs}`,
          `来源：${stage.sourceName || app.source?.name || '应用源'} · 发布者 ${app.publisherName || app.publisherId || '—'}`,
          `大小：${formatUpdateSize(stage.size)} · SHA-256：${stage.sha256}`,
          ...(Array.isArray(stage.notes) && stage.notes.length ? [`更新说明：${stage.notes[0]}`] : []),
          '未签名本地包会由飞牛应用中心按“未经验证应用”提示处理；安装后可在“飞牛应用”中启停或卸载。',
        ],
        confirmLabel: '确认安装',
        async onConfirm() {
          try {
            await installExternalStage(stage, message => {
              setActionProgress(message)
              if (appsStatus) appsStatus.textContent = message
            })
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
      showAppsError('本地 FPK 暂存限制为 128 MiB，更大的安装包请在飞牛应用中心手动安装')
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
        description: '安装包已通过工具箱结构校验并暂存；确认后将交由飞牛应用中心下载并安装。',
        details: [
          `应用标识：${stage.appname} · 版本 v${stage.version} · 架构 ${stage.platform}`,
          `类型：${stage.kind === 'docker' ? 'Docker 应用（Compose FPK）' : '原生应用（飞牛安装包）'} · 运行权限 ${stage.runAs}`,
          `大小：${formatUpdateSize(stage.size)} · SHA-256：${stage.sha256}`,
          stage.kind === 'docker' ? 'Docker 应用由飞牛应用中心管理 Compose 项目、容器启动停止与卸载。' : '原生应用由飞牛应用中心管理服务启动停止与卸载。',
          '未签名本地包会由飞牛应用中心按“未经验证应用”提示处理；请确认仅安装可信来源。',
        ],
        confirmLabel: '确认安装',
        async onConfirm() {
          try {
            await installExternalStage(stage, message => {
              setActionProgress(message)
              if (appsStatus) appsStatus.textContent = message
            })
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
    })
    const downloadTaskId = downloadInfo?.downloadTaskId || downloadInfo?.data?.downloadTaskId
    if (!downloadTaskId) throw new Error('飞牛应用中心未返回下载任务 ID')
    let packageInfo = null
    for (let attempt = 0; attempt < 240; attempt += 1) {
      await sleep(500)
      const status = await appCenterRequest('GET', `/app-center/v1/download/status?downloadTaskId=${encodeURIComponent(downloadTaskId)}&language=zh-CN`)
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
    const info = await appCenterRequest('GET', `/app-center/v1/update/info?updateVersion=${encodeURIComponent(updateVersion)}&appName=${encodeURIComponent(appName)}&packageType=${encodeURIComponent(packageType)}&language=zh-CN`)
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
      const sysconfig = await appCenterRequest('GET', '/app-center/v1/sysconfig?language=zh-CN')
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
      })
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
          st = await appCenterRequest('POST', '/app-center/v1/update/status', { taskId, language: 'zh-CN' })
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

  function renderUpdateDialog() {
    if (!updateBody) return
    const apply = state.updateApply
    const busy = Boolean(apply?.busy)
    for (const button of document.querySelectorAll('[data-close-update]')) button.disabled = busy
    const children = []
    const result = updateResult()
    const resultEdition = result?.currentEdition || result?.edition || state.about?.edition || 'advanced'
    const editions = result?.editions || {}
    const currentEdition = apply?.currentEdition || resultEdition
    const normalTarget = resultEdition === 'advanced'
      ? (editions.advanced?.version || result?.latestVersion)
      : (editions.standard?.version || result?.latestVersion)
    if (apply) {
      if (apply.phase === 'confirm-update') {
        const switching = apply.targetEdition !== apply.currentEdition
        children.push(element('p', 'update-lead', switching
          ? (apply.targetEdition === 'advanced' ? '将把工具箱切换到高级版权限版本，需要管理员确认。' : '将把工具箱切换到标准版权限版本，需要管理员确认。')
          : '确认后将从官方仓库下载更新包，校验通过后交由飞牛应用中心安装。'))
        const rows = element('dl', 'about-list')
        updateRow(rows, '当前版本', `v${apply.currentVersion} · ${editionName(apply.currentEdition)}`)
        updateRow(rows, '目标版本', `v${apply.targetVersion} · ${editionName(apply.targetEdition)}`)
        updateRow(rows, '安装方式', '下载并校验 FPK，再由飞牛应用中心安装')
        updateRow(rows, '数据保留', '保留端口映射、设置、应用注册与历史数据')
        children.push(rows)
        if (switching && apply.targetEdition === 'advanced') {
          const list = element('ul', 'update-details')
          for (const detail of [
            '高级版启用 root 受控采集进程：端口扫描、存储空间分析、硬盘 SMART、网络诊断中的 Ping / Traceroute / 局域网扫描。',
            'Web 管理服务继续以专用用户 fn-port-relay 运行，不直接以 root 处理页面请求。',
            '升级通过飞牛应用中心安装同应用 ID 的新包；第三方应用不会继承高级版权限。',
            '标准版与高级版包来自官方应用源；当前本地构建包未签名，应用中心可能要求未签名确认。',
          ]) list.append(element('li', '', detail))
          children.push(list)
        }
        if (switching && apply.targetEdition === 'standard') {
          children.push(element('p', 'update-warning', '切换到标准版会停止 root 采集进程并限制相关高级功能；需要确认后才会提交安装。'))
        }
        const actions = element('div', 'update-links')
        const cancel = element('button', 'button secondary', '取消')
        cancel.type = 'button'; cancel.dataset.updateAction = 'cancel-update'
        const confirm = element('button', 'button primary', switching && apply.targetEdition === 'advanced' ? '确认升级到高级版' : '确认更新')
        confirm.type = 'button'; confirm.dataset.updateAction = 'prepare-update'
        actions.append(cancel, confirm)
        children.push(actions)
      } else if (apply.phase === 'preparing') {
        children.push(element('p', 'update-lead', apply.message || '正在下载并校验更新包…'))
        children.push(element('p', 'form-note', '正在校验 SHA-256、FPK 结构、manifest、版本类型与权限声明；校验通过前不会提交安装。'))
      } else if (apply.phase === 'confirm-install') {
        const prepared = apply.prepared || {}
        children.push(element('p', 'update-lead', '更新包已下载并通过本地校验。请确认提交飞牛应用中心安装。'))
        const rows = element('dl', 'about-list')
        updateRow(rows, '目标版本', `v${prepared.version} · ${editionName(prepared.edition)}`)
        updateRow(rows, '文件大小', formatUpdateSize(prepared.size))
        updateRow(rows, 'SHA-256', prepared.sha256 || '—')
        updateRow(rows, '校验结果', `应用标识 ${prepared.appname} · 权限 ${prepared.runAs} · 校验通过`)
        children.push(rows)
        children.push(element('p', 'update-warning', '当前为未签名本地构建包，飞牛应用中心会按“未经验证应用”流程处理，可能显示额外提示；请确认只从官方 GitHub/Gitee 仓库获取更新。'))
        const actions = element('div', 'update-links')
        const cancel = element('button', 'button secondary', '取消')
        cancel.type = 'button'; cancel.dataset.updateAction = 'cancel-update'
        const confirm = element('button', 'button primary', '确认提交应用中心安装')
        confirm.type = 'button'; confirm.dataset.updateAction = 'install-update'
        actions.append(cancel, confirm)
        children.push(actions)
      } else if (apply.phase === 'installing') {
        children.push(element('p', 'update-lead', apply.message || '正在通过飞牛应用中心安装更新…'))
        children.push(element('p', 'form-note', '安装期间应用会重启，页面可能短暂断开；请保持本页打开，成功后会自动刷新。'))
      } else if (apply.phase === 'done') {
        children.push(element('p', 'update-lead', apply.message || '更新完成，正在刷新页面…'))
      } else if (apply.phase === 'error') {
        children.push(element('p', 'update-lead', '在线更新未完成'))
        children.push(element('p', 'alert error', apply.error || '更新失败'))
        if (apply.manualPath) {
          children.push(element('p', 'form-note', '如自动安装未能继续，可在飞牛应用中心 → 手动安装 → 从 NAS 添加以下已校验更新包：'))
          children.push(element('p', 'update-path', apply.manualPath))
        }
        const actions = element('div', 'update-links')
        const close = element('button', 'button secondary', '关闭')
        close.type = 'button'; close.dataset.updateAction = 'reset-update'
        actions.append(close)
        children.push(actions)
      }
    } else if (!result) {
      children.push(element('p', '', '尚未检查更新。'))
    } else if (result.ok === false) {
      children.push(element('p', '', result.error || '检查更新失败，请检查网络后重试。'))
    } else {
      const rows = element('dl', 'about-list')
      updateRow(rows, '当前版本', `v${result.currentVersion} · ${editionName(resultEdition)}`)
      updateRow(rows, '发布日期', result.releasedAt || '—')
      updateRow(rows, '检查来源', result.source || '—')
      if (result.editions) {
        updateRow(rows, '标准版', `v${result.editions.standard?.version || result.latestVersion}${result.editions.standard?.packageAvailable ? '' : '（当前架构无包）'}`)
        updateRow(rows, '高级版', `v${result.editions.advanced?.version || result.latestVersion}${result.editions.advanced?.packageAvailable ? '' : '（当前架构无包）'}`)
      } else {
        updateRow(rows, '最新版本', `v${result.latestVersion}`)
      }
      children.push(rows)
      if (result.notes?.length) {
        const notes = element('ul', 'update-notes')
        for (const note of result.notes) notes.append(element('li', '', note))
        children.push(notes)
      }
      const actions = element('div', 'update-links')
      const currentTarget = resultEdition === 'advanced'
        ? (editions.advanced?.version || result.latestVersion)
        : (editions.standard?.version || result.latestVersion)
      if (result.available) {
        const updateButton = element('button', 'button primary', `立即更新到 v${currentTarget}`)
        updateButton.type = 'button'
        updateButton.dataset.updateAction = 'review-update'
        updateButton.dataset.edition = resultEdition
        actions.append(updateButton)
      }
      if (resultEdition === 'standard' && result.switchOptions?.canSwitchToAdvanced) {
        const switchButton = element('button', 'button primary', `升级到高级版 v${result.switchOptions.advancedVersion}`)
        switchButton.type = 'button'
        switchButton.dataset.updateAction = 'review-update'
        switchButton.dataset.edition = 'advanced'
        actions.append(switchButton)
      }
      if (resultEdition === 'advanced' && result.switchOptions?.canSwitchToStandard) {
        const switchButton = element('button', 'button secondary', `切换到标准版 v${result.switchOptions.standardVersion}`)
        switchButton.type = 'button'
        switchButton.dataset.updateAction = 'review-update'
        switchButton.dataset.edition = 'standard'
        actions.append(switchButton)
      }
      if (result.changelogUrl) {
        const link = element('a', 'button secondary', '查看更新日志')
        link.href = result.changelogUrl
        link.target = '_blank'
        link.rel = 'noopener noreferrer'
        link.dataset.external = ''
        actions.append(link)
      }
      if (result.releaseUrl) {
        const link = element('a', 'button secondary', '发布页')
        link.href = result.releaseUrl
        link.target = '_blank'
        link.rel = 'noopener noreferrer'
        link.dataset.external = ''
        actions.append(link)
      }
      if (resultEdition === 'standard' && result.editions?.advanced?.notes?.length) {
        const list = element('ul', 'update-details')
        for (const note of result.editions.advanced.notes) list.append(element('li', '', note))
        children.push(element('p', 'form-note', '高级版包含：'), list)
      }
      if (actions.childNodes.length) children.push(actions)
      if (!result.available && !(resultEdition === 'standard' && result.switchOptions?.canSwitchToAdvanced) && !(resultEdition === 'advanced' && result.switchOptions?.canSwitchToStandard)) {
        children.push(element('p', 'form-note', '当前已是最新可用版本。'))
      }
      if (result.installSupported === false) {
        children.push(element('p', 'form-note', '当前更新源未声明在线安装能力，仅展示版本信息。'))
      }
    }
    updateBody.replaceChildren(...children)
  }

  function openUpdateDialog() {
    renderUpdateDialog()
    openDialog(updateDialog)
  }

  function reviewUpdate(targetEdition) {
    const result = updateResult()
    if (!result || result.ok === false || updateApplyBusy()) return
    const currentEdition = result.currentEdition || result.edition || state.about?.edition || 'advanced'
    const editionInfo = result.editions?.[targetEdition]
    if (!editionInfo) {
      showToast('更新源没有该版本类型信息')
      return
    }
    if (result.editions && editionInfo.available === false) {
      showToast('更新源暂不提供该版本类型')
      return
    }
    state.updateApply = {
      phase: 'confirm-update',
      busy: false,
      currentEdition,
      currentVersion: result.currentVersion,
      targetEdition,
      targetVersion: editionInfo.version || result.latestVersion,
    }
    renderUpdateDialog()
  }

  async function prepareUpdate() {
    const apply = state.updateApply
    if (!apply || apply.busy) return
    state.updateApply = { ...apply, phase: 'preparing', busy: true, message: '正在检查最新版本并下载、校验更新包…', error: null, manualPath: null }
    renderUpdateDialog()
    try {
      const prepared = await api('api/update/prepare', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ edition: apply.targetEdition }),
      })
      state.updateApply = {
        ...state.updateApply,
        phase: 'confirm-install',
        busy: false,
        prepared,
        targetVersion: prepared.version,
        message: '',
      }
      renderUpdateDialog()
    } catch (error) {
      state.updateApply = { ...state.updateApply, phase: 'error', busy: false, error: error.message || '下载更新包失败', manualPath: null }
      renderUpdateDialog()
    }
  }

  async function installPreparedUpdate() {
    const apply = state.updateApply
    if (!apply?.prepared || apply.busy) return
    const prepared = apply.prepared
    state.updateApply = { ...apply, phase: 'installing', busy: true, message: '正在将更新包提交到飞牛应用中心…', error: null, manualPath: null }
    renderUpdateDialog()
    try {
      await installViaAppCenter(prepared, apply.currentEdition, apply.currentVersion)
      state.updateApply = { ...state.updateApply, phase: 'done', busy: false, message: '更新已完成，正在刷新页面…' }
      renderUpdateDialog()
      setTimeout(() => location.reload(), 1200)
    } catch (error) {
      state.updateApply = {
        ...state.updateApply,
        phase: 'error',
        busy: false,
        error: error.message || '飞牛应用中心安装失败',
        manualPath: prepared?.path || null,
      }
      renderUpdateDialog()
    }
  }

  function resetUpdateApply() {
    if (updateApplyBusy()) return
    state.updateApply = null
    renderUpdateDialog()
  }

  async function checkUpdate({ force = true, silent = false } = {}) {
    if (state.updateBusy || updateApplyBusy()) return null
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
      if (!silent) {
        showToast(result.available ? `发现新版本 v${result.latestVersion}` : `当前已是最新版本 v${result.currentVersion}`)
        openUpdateDialog()
      }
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
      `发布者：${app.publisherName || app.publisherId || '飞牛工具箱'}`,
      `权限：${permissionSummary(app)}`,
    ]
    if (!app.builtin) {
      details.push('安装前将校验来源指纹、Ed25519 签名、包摘要与安全解包限制。')
      details.push('声明式应用只能请求已授权能力，后台运行固定为关闭。')
    }
    showConfirm({
      title: updating ? `更新「${app.name}」` : `安装「${app.name}」`,
      description: updating ? '更新会替换应用版本并保留可用设置；不会改变工具箱版本类型。' : '安装后应用会自动加入左侧“我的应用”，无需修改壳代码。',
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
          ? '内置应用的安装材料仍随工具箱签名包存在，可离线重新安装；映射、诊断或监控等历史数据默认保留。'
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

  async function refreshAllSources() {
    if (state.loadingApps) return
    state.loadingApps = true
    if (appsStatus) appsStatus.textContent = '正在刷新目录…'
    const button = document.querySelector('#apps-refresh')
    if (button) button.disabled = true
    try {
      const data = await api('api/apps/refresh', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({}),
      })
      state.apps = Array.isArray(data.apps) ? data.apps : state.apps
      state.sources = Array.isArray(data.sources) ? data.sources : state.sources
      state.revision = data.revision || state.revision
      const failed = (data.outcomes || []).filter(item => !item.ok)
      renderNavigation()
      renderAppsView()
      if (!state.externalLoading) void loadExternalApps({ silent: true })
      await onAppsChanged()
      if (failed.length) showAppsError(`部分应用源刷新失败：${failed.map(item => item.error || item.id).join('；')}`)
      else showToast('目录已刷新')
    } catch (error) {
      showAppsError(error.message || '刷新目录失败')
    } finally {
      state.loadingApps = false
      if (button) button.disabled = false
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

  function formatValue(value, unit = '') {
    if (value === undefined || value === null || value === '') return '—'
    if (typeof value === 'number') {
      const rendered = Number.isInteger(value) ? String(value) : value.toFixed(1)
      return `${rendered}${unit ? ` ${unit}` : ''}`
    }
    return `${value}${unit ? ` ${unit}` : ''}`
  }

  function renderDeclarativeBody() {
    if (!appViewBody) return
    const detail = state.activeDetail
    if (!detail) {
      appViewBody.replaceChildren(element('p', 'form-note', '正在读取应用页面…'))
      return
    }
    const { manifest, view } = detail
    if (appViewTitle) appViewTitle.textContent = manifest.name
    if (appViewMeta) {
      appViewMeta.textContent = `${manifest.summary} · v${manifest.version} · ${manifest.publisherId} · ${manifest.license || '许可未声明'}`
    }
    const children = []
    for (const block of view.blocks || []) {
      if (block.type === 'gauge') {
        const card = element('section', 'declarative-card declarative-gauge')
        card.append(element('p', 'declarative-label', block.label))
        const value = resolveBinding(block.value)
        const valueLine = element('p', 'declarative-value', formatValue(value, block.unit))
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
        card.append(element('p', 'declarative-value', formatValue(resolveBinding(block.value), block.unit)))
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
  async function savePreferences(next, { notify = true } = {}) {
    state.preferences = { ...defaultPreferences(), ...next }
    renderNavigation()
    renderAppsView()
    try {
      const data = await api('api/ui/preferences', {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(state.preferences),
      })
      if (data?.preferences) state.preferences = { ...defaultPreferences(), ...data.preferences }
      if (notify) showToast('界面设置已保存')
    } catch (error) {
      showAppsError(error.message || '保存界面设置失败')
    }
  }
  function metricOptionsFor(entry) {
    if (entry.kind === 'toolbox') {
      const explicit = METRIC_AVAILABILITY[entry.app.id]
      if (explicit) return explicit
      const caps = entry.app.capabilities || {}
      const list = []
      if (caps.metrics?.cpu || entry.app.id.includes('cpu')) list.push('cpu')
      if (caps.metrics?.memory || entry.app.id.includes('memory')) list.push('memory')
      if (caps.metrics?.storage || entry.app.id.includes('capacity')) list.push('storage')
      if (caps.metrics?.network || entry.app.id.includes('traffic')) list.push('status')
      if (!list.length) list.push('version')
      return [...new Set(list), 'status']
    }
    return ['status', 'version']
  }
  function renderOverviewConfig() {
    if (!overviewConfigApps) return
    const entries = []
    for (const app of state.apps.filter(item => item.installed)) entries.push({ key: app.id, kind: 'toolbox', name: app.name, version: app.installedVersion || app.latestVersion, category: classifyToolboxApp(app) })
    for (const app of state.apps.filter(item => item.type === 'external')) {
      const info = externalCatalogState(app)
      if (!info.installed) continue
      entries.push({ key: app.id, kind: 'catalog', name: app.name, version: info.installedVersion || app.version, category: classifyToolboxApp(app), appName: app.appname })
    }
    if (!state.storeReviewMode && state.externalLoaded) {
      const catalogNames = new Set(state.apps.filter(app => app.type === 'external').map(app => app.appname))
      for (const ext of state.externalApps) {
        if (catalogNames.has(ext.appName)) continue
        entries.push({ key: `external:${ext.appName}`, kind: 'external', name: ext.name || ext.appName, version: ext.version, category: classifyExternalApp(ext), appName: ext.appName })
      }
    }
    overviewConfigApps.replaceChildren()
    if (!entries.length) {
      overviewConfigApps.append(element('p', 'empty-hint', '暂无已安装应用可配置。'))
      return
    }
    const rows = []
    entries.forEach((entry, index) => {
      const pref = state.preferences.apps?.[entry.key] || {}
      const row = element('div', 'overview-config-row')
      row.dataset.configKey = entry.key
      row.dataset.menuOrder = String(Number.isInteger(pref.menuOrder) ? pref.menuOrder : 1000 + index)
      const title = element('div', 'overview-config-title')
      title.append(element('strong', '', entry.name), element('small', '', `v${entry.version || '—'} · ${CATEGORY_LABELS[entry.category] || '其他'}`))
      const toggles = element('div', 'overview-config-toggles')
      const overviewLabel = element('label', '')
      const overview = element('input'); overview.type = 'checkbox'; overview.dataset.configOverview = '1'; overview.checked = pref.overview !== false
      overviewLabel.append(overview, document.createTextNode('导航显示'))
      const menuLabel = element('label', '')
      const menu = element('input'); menu.type = 'checkbox'; menu.dataset.configMenu = '1'; menu.checked = entry.kind === 'toolbox' ? pref.menu !== false : pref.menu === true
      menuLabel.append(menu, document.createTextNode('菜单显示'))
      toggles.append(overviewLabel, menuLabel)
      const orderWrap = element('div', 'overview-config-order-wrap')
      const orderLabel = element('span', 'form-note', '导航顺序')
      const order = element('div', 'overview-config-order')
      const up = element('button', 'button secondary', '↑'); up.type = 'button'; up.dataset.configMove = 'up'; up.title = '导航上移'; up.disabled = index === 0
      const down = element('button', 'button secondary', '↓'); down.type = 'button'; down.dataset.configMove = 'down'; down.title = '导航下移'; down.disabled = index === entries.length - 1
      order.append(up, down)
      orderWrap.append(orderLabel, order)
      const menuOrder = element('div', 'overview-config-order')
      const menuUp = element('button', 'button secondary', '↑'); menuUp.type = 'button'; menuUp.dataset.configMenuMove = 'up'; menuUp.title = '菜单上移'
      const menuDown = element('button', 'button secondary', '↓'); menuDown.type = 'button'; menuDown.dataset.configMenuMove = 'down'; menuDown.title = '菜单下移'
      menuOrder.append(element('span', 'form-note', '菜单顺序'), menuUp, menuDown)
      row.append(title, toggles, orderWrap, menuOrder)
      const metricWrap = element('div', 'overview-config-metrics')
      const label = element('span', '', '快捷指标：')
      metricWrap.append(label)
      const avail = entry.kind === 'toolbox' ? (METRIC_AVAILABILITY[entry.key] || metricOptionsFor({ kind: 'toolbox', app: state.apps.find(a => a.id === entry.key) })) : ['status', 'version']
      const selected = Array.isArray(pref.metrics) ? pref.metrics : (DEFAULT_METRICS[entry.key] || avail.slice(0, 1))
      for (const metric of avail) {
        const mLabel = element('label', '')
        const input = element('input'); input.type = 'checkbox'; input.dataset.configMetric = metric; input.checked = selected.includes(metric)
        mLabel.append(input, document.createTextNode(METRIC_LABELS[metric] || metric))
        metricWrap.append(mLabel)
      }
      row.append(metricWrap)
      overviewConfigApps.append(row)
      rows.push({ entry, row })
    })
  }
  function readOverviewConfigForm() {
    const apps = { ...(state.preferences.apps || {}) }
    // preserve relative order from DOM
    const orderKeys = [...overviewConfigApps.querySelectorAll('.overview-config-row')].map(row => row.dataset.configKey)
    orderKeys.forEach((key, index) => {
      const row = overviewConfigApps.querySelector(`.overview-config-row[data-config-key="${CSS.escape(key)}"]`)
      if (!row) return
      const prev = apps[key] || {}
      const metrics = [...row.querySelectorAll('input[data-config-metric]:checked')].map(input => input.dataset.configMetric)
      apps[key] = {
        ...prev,
        overview: row.querySelector('input[data-config-overview]')?.checked !== false,
        menu: row.querySelector('input[data-config-menu]')?.checked === true,
        overviewOrder: index,
        menuOrder: Number.isFinite(Number(row.dataset.menuOrder)) ? Number(row.dataset.menuOrder) : index,
        metrics,
      }
    })
    return { ...state.preferences, apps }
  }
  function openOverviewConfigDialog() {
    if (!overviewConfigDialog) return
    renderOverviewConfig()
    openDialog(overviewConfigDialog)
  }
  function overviewModel() {
    const installed = []
    for (const app of state.apps.filter(item => item.installed)) {
      const pref = state.preferences.apps?.[app.id] || {}
      if (pref.overview === false) continue
      const category = categoryFor(app.id, classifyToolboxApp(app))
      const metrics = Array.isArray(pref.metrics) ? pref.metrics : (DEFAULT_METRICS[app.id] || metadataMetricsFor(app))
      const custom = customIconFor(app.id)
      installed.push({
        key: app.id, kind: 'toolbox', app, name: app.name, iconUrl: custom || app.iconUrl, showIcon: showIconFor(app.id), icon: app.icon,
        version: app.installedVersion || app.latestVersion, category, categoryLabel: CATEGORY_LABELS[category] || '其他',
        metrics, cardStyle: pref.cardStyle || 'auto', order: pref.overviewOrder,
        view: app.builtin ? app.entry.view : `app/${app.id}`,
        summary: app.summary,
      })
    }
    if (state.externalLoaded) {
      const catalogNames = new Set(state.apps.filter(app => app.type === 'external').map(app => app.appname))
      for (const ext of state.externalApps) {
        if (catalogNames.has(ext.appName)) continue
        const key = `external:${ext.appName}`
        const pref = state.preferences.apps?.[key] || {}
        if (pref.overview === false) continue
        const category = categoryFor(key, classifyExternalApp(ext))
        installed.push({
          key, kind: 'external', ext, name: ext.name || ext.appName,
          iconUrl: customIconFor(key) || null, showIcon: showIconFor(key), icon: null, version: ext.version, category, categoryLabel: CATEGORY_LABELS[category] || '其他',
          metrics: Array.isArray(pref.metrics) ? pref.metrics : ['status'],
          cardStyle: pref.cardStyle || 'auto', order: pref.overviewOrder,
          appName: ext.appName, url: externalServiceUrl(ext),
          summary: ext.docker ? 'Docker 应用' : '原生应用',
        })
      }
    }
    installed.sort((a, b) => {
      const ao = Number.isInteger(a.order) ? a.order : 1000
      const bo = Number.isInteger(b.order) ? b.order : 1000
      return ao - bo
    })
    return installed
  }
  function metadataMetricsFor(app) {
    const caps = app.capabilities || {}
    const list = []
    if (caps.metrics?.cpu) list.push('cpu')
    if (caps.metrics?.memory) list.push('memory')
    if (caps.metrics?.storage) list.push('storage')
    if (caps.metrics?.network) list.push('status')
    return list.length ? list : ['version']
  }
  async function openOverviewEntry(entry) {
    if (entry.kind === 'external' || entry.kind === 'catalog') {
      if (entry.url) await openExternalApp(entry.ext)
      else if (entry.ext) showAppsError('该应用中心应用暂未提供打开入口')
      else if (entry.kind === 'catalog') showAppsError('该应用尚未安装或暂未提供打开入口')
      return
    }
    setView(entry.view)
  }

  let pendingIconData = null
  let pendingIconMime = ''
  function findConfigEntry(key) {
    if (key.startsWith('external:')) {
      const appName = key.slice('external:'.length)
      const ext = state.externalApps.find(item => item.appName === appName)
      if (!ext) return null
      return { key, name: ext.name || ext.appName, version: ext.version, typeLabel: externalTypeLabel(ext), baseCategory: classifyExternalApp(ext), metrics: ['status', 'version'], fallbackIcon: ext.name || ext.appName, menuDefault: false, app: ext }
    }
    const app = state.apps.find(item => item.id === key)
    if (!app) return null
    if (app.type === 'external') {
      const info = externalCatalogState(app)
      if (!info?.installed) return null
      return { key, name: app.name, version: info.installedVersion || app.version, typeLabel: '飞牛安装包', baseCategory: classifyToolboxApp(app), metrics: ['status', 'version'], fallbackIcon: app.name, menuDefault: false, app }
    }
    return { key, name: app.name, version: app.installedVersion || app.latestVersion, typeLabel: app.appTypeLabel || TYPE_LABELS[app.type] || '应用', baseCategory: classifyToolboxApp(app), metrics: METRIC_AVAILABILITY[app.id] || metricOptionsFor({ kind: 'toolbox', app }), fallbackIcon: app.name, menuDefault: true, app }
  }
  function renderAppConfigPreview(url, fallbackText) {
    if (!appConfigIconPreview || !appConfigIconFallback) return
    if (url) {
      appConfigIconPreview.src = url
      appConfigIconPreview.hidden = false
      appConfigIconFallback.hidden = true
    } else {
      appConfigIconPreview.hidden = true
      appConfigIconPreview.removeAttribute('src')
      appConfigIconFallback.hidden = false
      appConfigIconFallback.textContent = String(fallbackText || '?').slice(0, 1)
    }
  }
  function openAppConfigDialog(key) {
    const entry = findConfigEntry(key)
    if (!entry || !appConfigDialog) return
    const pref = state.preferences.apps?.[key] || {}
    pendingIconData = null
    pendingIconMime = ''
    if (appConfigError) { appConfigError.hidden = true; appConfigError.textContent = '' }
    if (appConfigTitle) appConfigTitle.textContent = `应用配置 · ${entry.name}`
    if (appConfigMeta) appConfigMeta.textContent = `${entry.typeLabel} · v${entry.version || '—'} · ${entry.key}`
    if (appConfigKey) appConfigKey.value = key
    if (appConfigCategory) appConfigCategory.value = pref.category || entry.baseCategory || 'other'
    if (appConfigCardStyle) appConfigCardStyle.value = pref.cardStyle || 'auto'
    if (appConfigOverview) appConfigOverview.checked = pref.overview !== false
    if (appConfigMenu) appConfigMenu.checked = entry.menuDefault ? pref.menu !== false : pref.menu === true
    if (appConfigShowIcon) appConfigShowIcon.checked = pref.showIcon !== false
    if (appConfigIconFile) appConfigIconFile.value = ''
    if (appConfigMetrics) {
      const selected = Array.isArray(pref.metrics) ? pref.metrics : (DEFAULT_METRICS[key] || entry.metrics.slice(0, 1))
      appConfigMetrics.replaceChildren()
      for (const metric of entry.metrics) {
        const label = element('label', '')
        const input = element('input'); input.type = 'checkbox'; input.dataset.configMetric = metric; input.checked = selected.includes(metric)
        label.append(input, document.createTextNode(METRIC_LABELS[metric] || metric))
        appConfigMetrics.append(label)
      }
    }
    renderAppConfigPreview(customIconFor(key), entry.fallbackIcon)
    openDialog(appConfigDialog)
  }
  async function resetAppConfigIcon() {
    const key = appConfigKey?.value
    if (!key) return
    try {
      const data = await api('api/ui/app-icon/reset', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ key }) })
      if (data?.preferences) state.preferences = { ...defaultPreferences(), ...data.preferences }
      pendingIconData = null; pendingIconMime = ''
      renderAppConfigPreview('', findConfigEntry(key)?.fallbackIcon)
      renderNavigation(); renderAppsView()
      showToast('已恢复默认图标')
    } catch (error) {
      if (appConfigError) { appConfigError.textContent = error.message || '恢复默认图标失败'; appConfigError.hidden = false }
    }
  }
  async function saveAppConfig(event) {
    event.preventDefault()
    const key = appConfigKey?.value
    const entry = key ? findConfigEntry(key) : null
    if (!key || !entry) return
    try {
      if (pendingIconData && pendingIconMime) {
        const data = await api('api/ui/app-icon', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ key, mime: pendingIconMime, data: pendingIconData }) })
        if (data?.preferences) state.preferences = { ...defaultPreferences(), ...data.preferences }
        pendingIconData = null; pendingIconMime = ''
      }
      const prev = state.preferences.apps?.[key] || {}
      const metrics = appConfigMetrics ? [...appConfigMetrics.querySelectorAll('input[data-config-metric]:checked')].map(input => input.dataset.configMetric) : []
      const nextApps = {
        ...state.preferences.apps,
        [key]: {
          ...prev,
          category: appConfigCategory?.value || entry.baseCategory,
          cardStyle: appConfigCardStyle?.value || 'auto',
          overview: appConfigOverview?.checked !== false,
          menu: appConfigMenu?.checked === true,
          showIcon: appConfigShowIcon?.checked !== false,
          metrics,
        },
      }
      await savePreferences({ ...state.preferences, apps: nextApps })
      closeDialog(appConfigDialog)
      showToast(`已保存「${entry.name}」配置`)
    } catch (error) {
      if (appConfigError) { appConfigError.textContent = error.message || '保存配置失败'; appConfigError.hidden = false }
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
  appsGrid?.addEventListener('click', event => {
    const catalogButton = event.target.closest('button[data-external-catalog-action]')
    if (catalogButton) {
      void handleExternalCatalogInstall(catalogButton.dataset.catalogAppId)
      return
    }
    const externalButton = event.target.closest('button[data-external-action]')
    if (externalButton) {
      void handleExternalAction(externalButton.dataset.externalAction, externalButton.dataset.externalAppId || '')
      return
    }
    const button = event.target.closest('button[data-app-action]')
    if (!button) return
    void handleAppAction(button.dataset.appAction, button.dataset.appId)
  })
  filterTabs.forEach(tab => {
    tab.addEventListener('click', () => selectFilter(tab.dataset.appFilter))
  })
  categoryTabs.forEach(tab => {
    tab.addEventListener('click', () => {
      state.category = tab.dataset.appCategory
      renderAppsView()
    })
  })
  viewSwitch.forEach(button => {
    button.addEventListener('click', () => {
      const mode = button.dataset.appsView
      void savePreferences({ ...state.preferences, appsViewMode: mode }, { notify: false })
    })
  })
  appsConfigButton?.addEventListener('click', () => openConfigDialog())
  appsGrid?.addEventListener('click', event => {
    const configButton = event.target.closest('button[data-app-config-key]')
    if (configButton) {
      event.preventDefault(); event.stopPropagation()
      openAppConfigDialog(configButton.dataset.appConfigKey)
    }
  }, true)
  for (const button of document.querySelectorAll('[data-close-app-config]')) button.addEventListener('click', () => closeDialog(appConfigDialog))
  appConfigForm?.addEventListener('submit', event => { void saveAppConfig(event) })
  appConfigIconUpload?.addEventListener('click', () => appConfigIconFile?.click())
  appConfigIconFile?.addEventListener('change', async () => {
    const file = appConfigIconFile.files?.[0]
    if (!file) return
    try {
      const data = await readIconFile(file)
      pendingIconData = data; pendingIconMime = file.type
      renderAppConfigPreview(`data:${file.type};base64,${data}`, '')
    } catch (error) {
      if (appConfigError) { appConfigError.textContent = error.message; appConfigError.hidden = false }
    }
  })
  appConfigIconReset?.addEventListener('click', () => { void resetAppConfigIcon() })
  appsOverviewConfigButton?.addEventListener('click', openOverviewConfigDialog)
  searchInput?.addEventListener('input', () => {
    state.query = searchInput.value
    renderAppsGrid()
  })
  document.querySelector('#apps-refresh')?.addEventListener('click', () => {
    void refreshAllSources()
    if (state.filter === 'external' || state.externalLoaded) void loadExternalApps({ silent: true })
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
  overviewConfigApps?.addEventListener('click', event => {
    const menuMove = event.target.closest('button[data-config-menu-move]')
    if (menuMove) {
      const row = menuMove.closest('.overview-config-row')
      const sibling = menuMove.dataset.configMenuMove === 'up' ? row?.previousElementSibling : row?.nextElementSibling
      if (row && sibling) {
        const a = row.dataset.menuOrder
        row.dataset.menuOrder = sibling.dataset.menuOrder
        sibling.dataset.menuOrder = a
        showToast('菜单顺序已调整，保存后生效')
      }
      return
    }
    const move = event.target.closest('button[data-config-move]')
    if (!move) return
    const row = move.closest('.overview-config-row')
    if (!row) return
    if (move.dataset.configMove === 'up' && row.previousElementSibling) row.parentNode.insertBefore(row, row.previousElementSibling)
    else if (move.dataset.configMove === 'down' && row.nextElementSibling) row.parentNode.insertBefore(row.nextElementSibling, row)
    renderOverviewConfig()
  })
  overviewConfigForm?.addEventListener('submit', event => {
    event.preventDefault()
    const next = readOverviewConfigForm()
    closeDialog(overviewConfigDialog)
    void savePreferences(next)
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
    if (action === 'review-update') reviewUpdate(button.dataset.edition)
    else if (action === 'prepare-update') void prepareUpdate()
    else if (action === 'install-update') void installPreparedUpdate()
    else if (action === 'cancel-update' || action === 'reset-update') resetUpdateApply()
  })
  appViewRefresh?.addEventListener('click', refreshActiveAppView)
  appViewUninstall?.addEventListener('click', () => {
    const app = state.activeAppId ? installedApp(state.activeAppId) : null
    if (app) confirmUninstall(app)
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
    openOverviewEntry,
    loadPreferences,
    savePreferences,
    getAbout() { return state.about },
    setStoreReviewMode(enabled) {
      state.storeReviewMode = Boolean(enabled)
      if (state.storeReviewMode) {
        state.externalApps = []
        state.externalLoaded = false
        state.externalLoading = false
        state.externalError = ''
      }
    },
  }
}
