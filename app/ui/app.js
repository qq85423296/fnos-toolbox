import { setupUpdatePolicy } from './update-policy.js?v=5.8.8'
import { initNetdiag } from './tools/netdiag.js?v=5.8.8'
import { initMonitor } from './tools/monitor.js?v=5.8.8'
import { initStorage } from './tools/storage.js?v=5.8.8'
import { createHomeWidgets } from './widgets.js?v=5.8.8'
import { createAppsController, launcherIcon } from './apps.js?v=5.8.8'

const TYPE_LABELS = {
  fnos_app: '飞牛应用',
  docker: 'Docker',
  docker_proxy: 'Docker',
  system: '系统服务',
  kernel: '内核',
  unknown: '未知',
}
const REACH_LABELS = {
  external: '对外监听',
  local: '仅本机',
  container: '容器网络',
}

const portsElement = document.querySelector('#ports')
const emptyElement = document.querySelector('#empty')
const emptyTitle = document.querySelector('#empty-title')
const emptyCopy = document.querySelector('#empty-copy')
const summaryElement = document.querySelector('#summary')
const errorElement = document.querySelector('#error')
const dialog = document.querySelector('#port-dialog')
const form = document.querySelector('#port-form')
const formError = document.querySelector('#form-error')
const deleteDialog = document.querySelector('#delete-dialog')
const searchInput = document.querySelector('#search-input')
const discoveredElement = document.querySelector('#discovered')
const scanSummaryElement = document.querySelector('#scan-summary')
const scanErrorElement = document.querySelector('#scan-error')
const scanEmptyElement = document.querySelector('#scan-empty')
const scanEmptyTitle = document.querySelector('#scan-empty-title')
const scanEmptyCopy = document.querySelector('#scan-empty-copy')
const scanTypeFilter = document.querySelector('#scan-type-filter')
const scanTypeTabs = [...document.querySelectorAll('#scan-type-filter [data-type]')]
const scanScrollButtons = [...document.querySelectorAll('.type-scroll')]
const mappingCountElement = document.querySelector('#mapping-count')
const scanCountElement = document.querySelector('#scan-count')
const settingsForm = document.querySelector('#settings-form')
const renderUpdatePolicy = setupUpdatePolicy(api, showToast)
const settingsError = document.querySelector('#settings-error')
const topbarTitle = document.querySelector('#topbar-title')
const metricMappings = document.querySelector('#metric-mappings')
const metricMappingsSub = document.querySelector('#metric-mappings-sub')
const metricScan = document.querySelector('#metric-scan')
const metricScanSub = document.querySelector('#metric-scan-sub')
const metricFnos = document.querySelector('#metric-fnos')
const metricDocker = document.querySelector('#metric-docker')
const homeMappingsPreview = document.querySelector('#home-mappings-preview')
const homeScanSummary = document.querySelector('#home-scan-summary')
const homeScanChips = document.querySelector('#home-scan-chips')
const homeNetdiagSummary = document.querySelector('#home-netdiag-summary')
const homeMonitorSummary = document.querySelector('#home-monitor-summary')
const homeStorageSummary = document.querySelector('#home-storage-summary')
const aboutVersion = document.querySelector('#about-version')
const sidebarElement = document.querySelector('.sidebar')
const mobileMenuButton = document.querySelector('#mobile-menu-button')
const mobileMenuBackdrop = document.querySelector('#mobile-menu-backdrop')
const menuCloseButtons = [...document.querySelectorAll('[data-menu-close]')]
const homeToolsEmpty = document.querySelector('#home-tools-empty')

let deletingPort = null
let editingPort = null
let toastTimer
let allItems = []
let statusMap = new Map()
let scanItems = []
let scanCounts = {}
let scanTime = null
let scanning = false
let scanPollTimer = null
let scanRequesting = false
let sdkPromise = null
let sdkInstance = null
let currentView = 'home'
let storeReviewMode = false
let storeReviewModeKnown = false
let appConfigState = null
let activeScanType = 'all'
let settings = { portOpenMode: 'domain', enabledTools: ['netdiag', 'monitor'] }
let settingsSaving = false
let netdiagTool = null
let monitorTool = null
let storageTool = null
let appsController = null
const expandedPorts = new Set()
const TOOL_IDS = Object.freeze(['mappings', 'scan', 'netdiag', 'monitor', 'storage'])
const NETWORK_TOOL_IDS = Object.freeze(['mappings', 'scan', 'netdiag'])
const SYSTEM_TOOL_IDS = Object.freeze(['monitor', 'storage'])
const VIEW_TITLES = {
  home: '首页',
  apps: '应用列表',
  mappings: '端口映射',
  scan: '端口扫描',
  netdiag: '网络诊断',
  monitor: '系统监控',
  storage: '存储空间',
  settings: '设置与关于',
}

function showToast(message) {
  const toast = document.querySelector('#toast')
  toast.textContent = message
  toast.classList.add('show')
  clearTimeout(toastTimer)
  toastTimer = setTimeout(() => toast.classList.remove('show'), 3500)
}
function showError(message) {
  errorElement.textContent = message
  errorElement.hidden = !message
}
function normalizeToolSettings(value) {
  if (!Array.isArray(value)) return ['netdiag', 'monitor']
  const selected = new Set(value)
  return TOOL_IDS.filter(id => selected.has(id))
}
function isToolEnabled(id) {
  if (storeReviewMode && TOOL_IDS.includes(id) && !['netdiag', 'monitor'].includes(id)) return false
  return TOOL_IDS.includes(id) ? settings.enabledTools.includes(id) : true
}
function needsMappingData() {
  return isToolEnabled('mappings')
}
function ensureNetdiag() {
  if (!isToolEnabled('netdiag')) return
  if (!netdiagTool) {
    netdiagTool = initNetdiag({
      root: document,
      onChange: () => renderOverview(),
    })
  }
}
function ensureMonitor() {
  if (!isToolEnabled('monitor')) return
  if (!monitorTool) {
    monitorTool = initMonitor({
      root: document,
      onChange: () => renderOverview(),
    })
  }
}
function ensureStorage() {
  if (!isToolEnabled('storage')) return
  if (!storageTool) {
    storageTool = initStorage({
      root: document,
      onChange: () => renderOverview(),
    })
  }
}
function applySettingsState(data = {}) {
  if (['ip', 'domain'].includes(data.portOpenMode)) settings.portOpenMode = data.portOpenMode
  if (Object.hasOwn(data, 'enabledTools')) settings.enabledTools = normalizeToolSettings(data.enabledTools)
}
function updateToolVisibility() {
  const enabled = new Set(settings.enabledTools)
  for (const id of TOOL_IDS) {
    const visible = enabled.has(id)
    for (const element of document.querySelectorAll(`[data-tool="${id}"]`)) element.hidden = !visible
    const input = settingsForm.querySelector(`input[name="enabledTools"][value="${id}"]`)
    if (input) input.checked = visible
  }
  const visibleNetwork = NETWORK_TOOL_IDS.some(id => enabled.has(id))
  for (const element of document.querySelectorAll('[data-tool-group="network"]')) element.hidden = !visibleNetwork
  const visibleSystem = SYSTEM_TOOL_IDS.some(id => enabled.has(id))
  for (const element of document.querySelectorAll('[data-tool-group="monitor"]')) element.hidden = !visibleSystem
}
async function api(path, options = {}) {
  const response = await fetch(path, {
    ...options,
    headers: { accept: 'application/json', 'x-requested-with': 'fetch', ...options.headers },
  })
  const value = await response.json().catch(() => ({}))
  if (!response.ok) {
    const error = new Error(value.error || `请求失败（${response.status}）`)
    error.status = response.status
    error.code = value.code || ''
    if (value.details !== undefined) error.details = value.details
    throw error
  }
  return value
}
function button(label, action, port, style = 'secondary') {
  const element = document.createElement('button')
  element.type = 'button'
  element.className = `button ${style}`
  element.dataset.action = action
  element.dataset.port = String(port)
  element.textContent = label
  return element
}
function healthLabel(item) {
  if (!item.enabled) return ['已停用', 'off']
  const state = statusMap.get(item.port)
  if (!state) return ['检测中', '']
  return state.online ? ['正常', 'online'] : ['异常', 'offline']
}
function typeBadge(type) {
  const element = document.createElement('span')
  element.className = `type-badge type-${type || 'unknown'}`
  element.textContent = TYPE_LABELS[type] || TYPE_LABELS.unknown
  return element
}
function scanItemForPort(port) {
  return scanItems.find(item => item.port === port) || null
}
function mappingOpenMode() {
  const mode = appsController?.advancedOptions('fn.toolbox.mappings').portMode
  return mode && mode !== 'default' ? mode : settings.portOpenMode
}
function mappingPortUrl(item) {
  return mappingOpenMode() === 'ip' ? item.serviceUrl : item.relayUrl
}
function mappingOpenUrl(item) {
  return item.openUrl || item.relayUrl
}
function scanPortUrl(item) {
  if (settings.portOpenMode === 'ip') return item.directUrl || item.relayUrl
  const mapped = allItems.find(entry => entry.port === item.port && entry.enabled)
  return mapped ? mapped.relayUrl : (item.directUrl || item.relayUrl)
}
function detailAddress(label, url) {
  const row = document.createElement('div')
  row.className = 'detail-address'
  const text = document.createElement('span')
  text.textContent = `${label}：`
  const link = document.createElement('a')
  link.href = url
  link.textContent = url
  link.target = '_blank'
  link.rel = 'noopener noreferrer'
  link.dataset.external = '1'
  row.append(text, link)
  return row
}
function portCard(item) {
  const expanded = expandedPorts.has(item.port)
  const scanned = scanItemForPort(item.port)
  const card = document.createElement('article')
  card.className = `port-card${item.enabled ? '' : ' disabled'}`
  card.dataset.port = String(item.port)
  const row = document.createElement('div')
  row.className = 'port-row'
  const main = document.createElement('div')
  main.className = 'port-main'
  const owner = scanned?.owner
  const icon = launcherIcon({
    key: owner?.appName || owner?.name || `port-${item.port}`,
    name: owner?.name || item.name || '端口',
    app: { builtin: true },
    view: 'mappings',
    iconUrl: owner?.iconUrl || '',
    showIcon: true,
  })
  icon.classList.add('port-icon')
  const title = document.createElement('h3')
  title.className = 'port-title'
  title.textContent = item.name
  const portLink = document.createElement('a')
  portLink.className = 'port-number port-link'
  portLink.href = mappingPortUrl(item)
  portLink.target = '_blank'
  portLink.rel = 'noopener noreferrer'
  portLink.dataset.external = '1'
  portLink.textContent = String(item.port)
  portLink.title = `点击打开${mappingOpenMode() === 'ip' ? ' IP 直连' : '域名中转'}地址`
  const [healthText, healthClass] = healthLabel(item)
  const health = document.createElement('span')
  health.className = `port-health${healthClass ? ` ${healthClass}` : ''}`
  health.dataset.healthPort = String(item.port)
  health.textContent = healthText
  health.title = '目标端口是否可连接'
  main.append(icon, portLink, health, title)
  const rowActions = document.createElement('div')
  rowActions.className = 'port-row-actions'
  const open = document.createElement('a')
  open.className = 'button primary'
  open.href = mappingOpenUrl(item)
  open.target = '_blank'
  open.rel = 'noopener noreferrer'
  open.dataset.external = '1'
  open.textContent = '打开'
  const more = button(expanded ? '收起' : '更多', 'details', item.port)
  more.classList.add('details-toggle')
  more.setAttribute('aria-expanded', expanded ? 'true' : 'false')
  rowActions.append(open, more)
  row.append(main, rowActions)

  const details = document.createElement('div')
  details.className = 'port-details'
  details.hidden = !expanded
  const badges = document.createElement('div')
  badges.className = 'port-badges'
  const status = document.createElement('span')
  status.className = `port-status${item.enabled ? '' : ' off'}`
  status.textContent = item.enabled ? '已启用' : '已停用'
  badges.append(status)
  if (scanned?.owner?.type) badges.append(typeBadge(scanned.owner.type))
  const protocol = document.createElement('span')
  protocol.className = 'port-protocol'
  protocol.textContent = item.protocol
  badges.append(protocol)
  const links = document.createElement('div')
  links.className = 'port-details-links'
  links.append(
    detailAddress('中转地址', item.relayUrl),
    detailAddress('局域网', item.lanUrl),
    detailAddress('原始地址', item.serviceUrl),
  )
  const actions = document.createElement('div')
  actions.className = 'port-details-actions'
  const toggle = document.createElement('label')
  toggle.className = 'switch'
  toggle.title = item.enabled ? '停用映射' : '启用映射'
  const checkbox = document.createElement('input')
  checkbox.type = 'checkbox'
  checkbox.checked = item.enabled
  checkbox.dataset.action = 'toggle'
  checkbox.dataset.port = String(item.port)
  checkbox.setAttribute('aria-label', toggle.title)
  const slider = document.createElement('span')
  toggle.append(checkbox, slider)
  const toggleWrap = document.createElement('span')
  toggleWrap.className = 'detail-toggle'
  toggleWrap.append('启用映射', toggle)
  actions.append(button('编辑', 'edit', item.port), button('复制地址', 'copy', item.port), toggleWrap, button('删除', 'delete', item.port, 'danger'))
  details.append(badges, links, actions)
  card.append(row, details)
  return card
}
function updateHealth() {
  for (const element of portsElement.querySelectorAll('[data-health-port]')) {
    const port = Number(element.dataset.healthPort)
    const item = allItems.find(entry => entry.port === port)
    if (!item) continue
    const [text, className] = healthLabel(item)
    element.textContent = text
    element.className = `port-health${className ? ` ${className}` : ''}`
  }
}
function renderPorts() {
  if (!isToolEnabled('mappings')) return
  const term = searchInput.value.trim().toLowerCase()
  const filtered = allItems.filter(item => !term
    || item.name.toLowerCase().includes(term)
    || String(item.port).includes(term)
    || item.relayPath.toLowerCase().includes(term))
  portsElement.replaceChildren(...filtered.map(portCard))
  emptyElement.hidden = filtered.length !== 0
  if (mappingCountElement) mappingCountElement.textContent = String(allItems.length)
  if (allItems.length === 0) {
    emptyTitle.textContent = '还没有端口映射'
    emptyCopy.textContent = '点击“添加端口”创建映射，或到“端口扫描”一键扫描本机服务。'
    summaryElement.textContent = '0 个映射'
  } else if (filtered.length === 0) {
    emptyTitle.textContent = '没有匹配的映射'
    emptyCopy.textContent = '换个关键词试试。'
    summaryElement.textContent = `匹配 0 / ${allItems.length} 个映射`
  } else {
    const enabled = allItems.filter(item => item.enabled).length
    summaryElement.textContent = term
      ? `匹配 ${filtered.length} / ${allItems.length} 个映射`
      : `${allItems.length} 个映射，${enabled} 个已启用`
  }
  updateHealth()
}
async function loadStatus() {
  if (!isToolEnabled('mappings')) return
  if (!allItems.length) {
    renderOverview()
    return
  }
  try {
    const data = await api('api/ports/status')
    statusMap = new Map((data.items || []).map(item => [item.port, item]))
    updateHealth()
  } catch {
    // The mapping list remains usable even when a status probe is unavailable.
  }
  renderOverview()
}
async function loadPorts() {
  if (!needsMappingData()) return
  showError('')
  try {
    const data = await api('api/ports')
    allItems = data.items || []
    renderPorts()
    if (scanItems.length) renderScan()
    void loadStatus()
    renderOverview()
  } catch (error) {
    showError(error.message)
    summaryElement.textContent = '读取失败'
  }
}
const NAV_GROUPS = [['ai', 'AI'], ['tools', '工具'], ['media', '影视'], ['music', '音乐'], ['system', '系统'], ['download', '下载'], ['life', '生活'], ['games', '游戏'], ['other', '其他']]
const navSearch = document.querySelector('#nav-search')
const navTiles = document.querySelector('#nav-groups')
const navFilters = document.querySelector('#nav-filters')
let navCategory = 'all'
let navEntries = new Map()
let homeWidgets
function updateNavClock() {
  const clock = document.querySelector('#nav-clock')
  const date = document.querySelector('#nav-date')
  const now = new Date()
  if (clock) clock.textContent = new Intl.DateTimeFormat('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false }).format(now)
  if (date) date.textContent = new Intl.DateTimeFormat('zh-CN', { month: 'long', day: 'numeric', weekday: 'long' }).format(now)
}
function updateNavFilters(model) {
  const categories = new Set(model.map(entry => entry.category))
  const visible = model.length > 8 && categories.size > 1
  if (!visible || !categories.has(navCategory)) navCategory = 'all'
  navFilters.hidden = !visible
  if (!visible) return
  const options = [['all', '全部'], ...NAV_GROUPS.filter(([key]) => categories.has(key))]
  const keys = options.map(([key]) => key).join(',')
  if (navFilters.dataset.keys !== keys) {
    navFilters.dataset.keys = keys
    navFilters.replaceChildren(...options.map(([key, label]) => {
      const button = document.createElement('button')
      button.type = 'button'
      button.dataset.category = key
      button.textContent = label
      return button
    }))
  }
  for (const button of navFilters.children) button.setAttribute('aria-pressed', String(button.dataset.category === navCategory))
}

function createNavTile(entry) {
  const tile = document.createElement('button')
  tile.type = 'button'
  tile.className = 'nav-tile'
  tile.dataset.navKey = entry.key
  tile.title = entry.name
  const name = document.createElement('span')
  name.className = 'nav-tile-name'
  name.textContent = entry.name
  tile.append(appsController.launcherIcon(entry), name)
  return tile
}

function renderOverview() {
  const model = appsController?.overviewModel() || []
  const query = navSearch.value.trim().toLowerCase()
  updateNavFilters(model)
  document.querySelector('#nav-clear').hidden = !navSearch.value
  const entries = model.filter(entry => {
    if (navCategory !== 'all' && entry.category !== navCategory) return false
    return !query || [entry.name, entry.summary, entry.categoryLabel, entry.version, entry.app?.id, entry.appName]
      .filter(Boolean).join(' ').toLowerCase().includes(query)
  })
  // Keep focused buttons and loaded icons in place during periodic metric updates.
  const previous = navEntries
  navEntries = new Map(entries.map(entry => [entry.key, entry]))
  let index = 0
  for (const entry of entries) {
    const old = previous.get(entry.key)
    const tile = navTiles.children[index]
    if (tile?.dataset.navKey !== entry.key || !old || old.name !== entry.name || old.iconUrl !== entry.iconUrl ||
        old.showIcon !== entry.showIcon) {
      const next = createNavTile(entry)
      if (tile) tile.replaceWith(next)
      else navTiles.append(next)
    }
    index++
  }
  while (navTiles.children.length > entries.length) navTiles.lastElementChild.remove()
  homeWidgets?.render()
  homeToolsEmpty.hidden = entries.length > 0
  if (!entries.length) {
    const searching = Boolean(query)
    homeToolsEmpty.querySelector('h3').textContent = searching ? '没有找到匹配的应用' : '首页还没有应用'
    document.querySelector('#home-tools-empty-text').textContent = searching
      ? '试试应用名称或分类。'
      : storeReviewMode ? '当前没有可显示的工具。' : '在应用列表中安装并启动应用，或开启可用应用的首页入口。'
    document.querySelector('#home-clear-search').hidden = !searching
    document.querySelector('#home-tool-manage-button').hidden = searching || storeReviewMode
  }
}
function scanDisplayName(item) {
  const owner = item.owner || {}
  if (owner.type === 'unknown' && item.web?.title) return item.web.title
  if (owner.name && owner.name !== '未知服务') return owner.name
  return item.web?.title || '未识别服务'
}
function discoveredCard(item) {
  const card = document.createElement('article')
  card.className = 'service-card'
  card.dataset.port = String(item.port)
  const owner = item.owner || { type: 'unknown', name: '未知服务', detail: '' }
  const head = document.createElement('div')
  head.className = 'service-head'
  const identity = document.createElement('div')
  identity.className = 'service-identity'
  if (owner.iconUrl) {
    const icon = document.createElement('img')
    icon.className = 'service-icon'
    icon.src = owner.iconUrl
    icon.alt = ''
    icon.loading = 'lazy'
    icon.addEventListener('error', () => icon.remove())
    identity.append(icon)
  }
  const titleWrap = document.createElement('div')
  const title = document.createElement('h3')
  title.className = 'service-title'
  title.textContent = scanDisplayName(item)
  const detail = document.createElement('p')
  detail.className = 'service-detail'
  const detailParts = []
  if (owner.detail) detailParts.push(owner.detail)
  if (item.web?.is_web) {
    detailParts.push(`HTTP ${item.web.status || ''}${item.web.title ? ` · ${item.web.title}` : ''}`.trim())
  } else if (item.process) {
    detailParts.push(`进程 ${item.process}`)
  }
  detail.textContent = detailParts.join(' · ')
  titleWrap.append(title, detail)
  identity.append(titleWrap)
  head.append(identity)
  const badges = document.createElement('div')
  badges.className = 'service-badges'
  badges.append(typeBadge(owner.type))
  const protocol = item.web?.protocol || 'http'
  const protocolBadge = document.createElement('span')
  protocolBadge.className = 'port-protocol'
  protocolBadge.textContent = protocol.toUpperCase()
  badges.append(protocolBadge)
  const portLink = document.createElement('a')
  portLink.className = 'port-number port-link'
  portLink.href = scanPortUrl(item)
  portLink.target = '_blank'
  portLink.rel = 'noopener noreferrer'
  portLink.dataset.external = '1'
  portLink.textContent = String(item.port)
  portLink.title = `点击打开${settings.portOpenMode === 'ip' ? ' IP 直连' : '域名中转'}地址`
  badges.append(portLink)
  const reach = document.createElement('span')
  reach.className = `reach-badge reach-${item.reachability || 'external'}`
  reach.textContent = REACH_LABELS[item.reachability] || ''
  badges.append(reach)
  const meta = document.createElement('div')
  meta.className = 'service-meta'
  meta.textContent = (item.addresses || []).length ? `监听 ${(item.addresses || []).join(', ')}` : ''
  const actions = document.createElement('div')
  actions.className = 'service-actions'
  const mapped = allItems.find(entry => entry.port === item.port)
  const switchWrap = document.createElement('label')
  switchWrap.className = 'service-toggle'
  const label = document.createElement('span')
  label.className = 'service-toggle-label'
  label.textContent = mapped ? (mapped.enabled ? '已开启显示' : '已关闭显示') : '显示'
  const toggle = document.createElement('span')
  toggle.className = 'switch'
  const input = document.createElement('input')
  input.type = 'checkbox'
  input.checked = Boolean(mapped?.enabled)
  input.dataset.action = 'toggle-scan'
  input.dataset.port = String(item.port)
  input.setAttribute('aria-label', mapped ? (mapped.enabled ? '关闭显示（停用映射）' : '开启显示（启用映射）') : '开启显示（添加到端口映射）')
  const slider = document.createElement('span')
  toggle.title = input.getAttribute('aria-label')
  toggle.append(input, slider)
  switchWrap.append(label, toggle)
  actions.append(switchWrap)
  card.append(head, badges, meta, actions)
  return card
}
function formatScanTime(value) {
  if (!value) return ''
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return String(value)
  return date.toLocaleString('zh-CN', { hour12: false })
}
function renderScan() {
  if (!isToolEnabled('scan')) return
  const filter = activeScanType
  const filtered = scanItems.filter(item => {
    if (filter === 'all') return true
    if (filter === 'docker') return ['docker', 'docker_proxy'].includes(item.owner?.type)
    return item.owner?.type === filter
  })
  discoveredElement.replaceChildren(...filtered.map(discoveredCard))
  scanEmptyElement.hidden = filtered.length !== 0
  if (!scanTime && scanItems.length === 0) {
    scanEmptyTitle.textContent = '还没有扫描结果'
    scanEmptyCopy.textContent = '点击“一键扫描”检测本机监听端口，并区分飞牛应用、Docker 和系统服务。'
    scanSummaryElement.textContent = scanning || scanRequesting ? '正在扫描本机端口…' : '尚未扫描'
  } else if (filtered.length === 0) {
    scanEmptyTitle.textContent = '没有匹配的服务'
    scanEmptyCopy.textContent = '换个应用类型筛选，或点击“一键扫描”重新检测。'
    scanSummaryElement.textContent = scanSummaryText()
  } else {
    scanSummaryElement.textContent = scanSummaryText()
  }
  if (scanCountElement) scanCountElement.textContent = String(scanItems.length)
  const busy = scanning || scanRequesting
  for (const element of document.querySelectorAll('.scan-action')) {
    element.disabled = busy
    element.textContent = busy ? '扫描中…' : '一键扫描'
  }
  updateTypeScrollButtons()
}
function populateSettingsForm() {
  for (const input of settingsForm.querySelectorAll('input[name="portOpenMode"]')) {
    input.checked = input.value === settings.portOpenMode
  }
}
async function loadSettings() {
  try {
    const data = await api('api/settings')
    if (!storeReviewMode) renderUpdatePolicy(data)
    applySettingsState(data)
  } catch {
    // Keep the defaults (both tools enabled, domain mode) when settings cannot be loaded.
  }
  updateToolVisibility()
  populateSettingsForm()
  if (isToolEnabled('netdiag')) ensureNetdiag()
  if (isToolEnabled('monitor')) ensureMonitor()
  if (isToolEnabled('storage')) ensureStorage()
}
function syncToolRuntime() {
  if (isToolEnabled('netdiag')) {
    ensureNetdiag()
    void netdiagTool?.refresh?.()
  }
  if (isToolEnabled('monitor')) {
    ensureMonitor()
    void monitorTool?.refresh?.()
  } else {
    monitorTool?.stop?.()
  }
  if (isToolEnabled('storage')) {
    ensureStorage()
    void storageTool?.refresh?.()
  } else {
    storageTool?.stop?.()
  }
  if (!isToolEnabled('scan')) {
    clearTimeout(scanPollTimer)
    scanning = false
    scanRequesting = false
  }
}
function openSettingsDialog() {
  populateSettingsForm()
  settingsError.hidden = true
  setView('settings')
}
async function saveSettingsPayload(payload, successMessage, { syncForm = true } = {}) {
  if (settingsSaving) return false
  settingsSaving = true
  const saveButton = document.querySelector('#save-settings')
  if (saveButton) saveButton.disabled = true
  settingsError.hidden = true
  try {
    const data = await api('api/settings', {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
    })
    applySettingsState(data)
    updateToolVisibility()
    if (syncForm) populateSettingsForm()
    syncToolRuntime()
    if (TOOL_IDS.includes(currentView) && !isToolEnabled(currentView)) setView('home')
    if (needsMappingData()) await loadPorts()
    else renderOverview()
    if (isToolEnabled('scan')) await loadScan()
    else renderScan()
    renderOverview()
    showToast(successMessage)
    return true
  } catch (error) {
    settingsError.textContent = error.message
    settingsError.hidden = false
    return false
  } finally {
    settingsSaving = false
    if (saveButton) saveButton.disabled = false
  }
}
async function submitSettings(event) {
  event.preventDefault()
  const mode = settingsForm.querySelector('input[name="portOpenMode"]:checked')?.value
  if (!['ip', 'domain'].includes(mode)) return
  await saveSettingsPayload({ portOpenMode: mode }, '全局设置已保存')
}
function setScanType(type) {
  activeScanType = type
  for (const tab of scanTypeTabs) {
    const active = tab.dataset.type === type
    tab.classList.toggle('active', active)
    tab.setAttribute('aria-selected', active ? 'true' : 'false')
    if (active) tab.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'smooth' })
  }
  renderScan()
}
function updateTypeScrollButtons() {
  if (!scanTypeFilter) return
  const maxScroll = Math.max(0, scanTypeFilter.scrollWidth - scanTypeFilter.clientWidth)
  for (const control of scanScrollButtons) {
    if (control.dataset.scroll === 'left') control.disabled = scanTypeFilter.scrollLeft <= 1
    else control.disabled = scanTypeFilter.scrollLeft >= maxScroll - 1
  }
}
function scanSummaryText() {
  if (scanning || scanRequesting) return '正在扫描本机端口…'
  const parts = [`发现 ${scanCounts.total || 0} 个端口`]
  if (scanCounts.fnos_app) parts.push(`飞牛应用 ${scanCounts.fnos_app}`)
  if (scanCounts.docker) parts.push(`Docker ${scanCounts.docker}`)
  if (scanCounts.system) parts.push(`系统服务 ${scanCounts.system}`)
  if (scanCounts.unknown) parts.push(`未知 ${scanCounts.unknown}`)
  if (scanCounts.web) parts.push(`可识别网页 ${scanCounts.web}`)
  if (scanTime) parts.push(`上次扫描 ${formatScanTime(scanTime)}`)
  return parts.join(' · ')
}
async function loadScan() {
  if (!isToolEnabled('scan')) return
  try {
    const data = await api('api/scan')
    scanItems = data.items || []
    scanCounts = data.summary || {}
    scanTime = data.scanTime || null
    scanning = Boolean(data.scanning)
    scanErrorElement.hidden = true
    renderScan()
    if (scanItems.length || allItems.length) renderPorts()
    renderOverview()
    clearTimeout(scanPollTimer)
    if (scanning) scanPollTimer = setTimeout(() => { void loadScan() }, 1000)
  } catch (error) {
    scanning = false
    scanErrorElement.textContent = error.message
    scanErrorElement.hidden = false
    renderScan()
  }
}
async function requestScan() {
  if (scanRequesting || !isToolEnabled('scan')) return
  setView('scan')
  scanRequesting = true
  scanning = true
  scanErrorElement.hidden = true
  renderScan()
  try {
    await api('api/scan', { method: 'POST' })
    await loadScan()
  } catch (error) {
    scanErrorElement.textContent = error.message
    scanErrorElement.hidden = false
    scanning = false
  } finally {
    scanRequesting = false
    renderScan()
  }
}
function resolveAllowedView(view) {
  if (storeReviewMode && (view === 'apps' || view === 'app' || (typeof view === 'string' && view.startsWith('app/')))) return 'home'
  if (typeof view === 'string' && view.startsWith('app/')) {
    return appsController?.isInstalled(view.slice(4)) ? view : 'home'
  }
  if (!Object.hasOwn(VIEW_TITLES, view)) return 'home'
  if (TOOL_IDS.includes(view) && !isToolEnabled(view)) return 'home'
  return view
}
function setView(view, updateHash = true) {
  const isDeclarative = typeof view === 'string' && view.startsWith('app/')
  const requested = Object.hasOwn(VIEW_TITLES, view) || isDeclarative ? view : 'home'
  const target = resolveAllowedView(requested)
  const blocked = target !== requested
  const wasDeclarative = currentView.startsWith('app/')
  currentView = target
  const activeDeclarative = currentView.startsWith('app/')
  const sectionId = activeDeclarative ? 'view-app' : `view-${currentView}`
  for (const section of document.querySelectorAll('.view')) {
    section.classList.toggle('active', section.id === sectionId)
  }
  for (const item of document.querySelectorAll('.side-item[data-view]')) {
    item.classList.toggle('active', item.dataset.view === currentView)
  }
  if (topbarTitle) {
    topbarTitle.textContent = activeDeclarative
      ? (appsController?.titleForView(currentView) || '应用')
      : (VIEW_TITLES[currentView] || '')
  }
  const options = appsController?.advancedOptions('fn.toolbox.' + currentView) || {}
  if (currentView === 'netdiag') {
    ensureNetdiag()
    if (options.tab && options.tab !== 'default') netdiagTool?.setTab(options.tab)
  }
  if (currentView === 'mappings') renderPorts()
  if (currentView === 'scan' && options.filter && options.filter !== 'default') setScanType(options.filter)
  if (currentView === 'monitor') {
    ensureMonitor()
    monitorTool?.start?.(options.range)
  } else {
    monitorTool?.stop?.()
  }
  if (currentView === 'storage') {
    ensureStorage()
    storageTool?.start?.(options.chart)
  } else {
    storageTool?.stop?.()
  }
  if (activeDeclarative) {
    void appsController?.openAppView(currentView.slice(4))
  } else if (wasDeclarative) {
    appsController?.closeAppView()
  }
  if (currentView === 'apps') appsController?.showCatalog()
  if (currentView === 'home' || currentView === 'apps') appsController?.checkHomeStatus()
  if (currentView === 'settings') populateSettingsForm()
  if (updateHash || blocked) {
    try {
      history.replaceState(null, '', `#${currentView}`)
    } catch {
      // Hash update is optional.
    }
  }
  updateTypeScrollButtons()
  renderOverview()
  if (currentView === 'home') void homeWidgets?.refresh()
  closeMobileMenu()
}
function syncViewFromHash() {
  const hash = location.hash.slice(1)
  setView(Object.hasOwn(VIEW_TITLES, hash) || hash.startsWith('app/') ? hash : 'home', false)
}
function openMobileMenu() {
  sidebarElement?.classList.add('open')
  if (mobileMenuBackdrop) mobileMenuBackdrop.hidden = false
}
function closeMobileMenu() {
  sidebarElement?.classList.remove('open')
  if (mobileMenuBackdrop) mobileMenuBackdrop.hidden = true
}
function openMapDialog(existing = null) {
  if (!isToolEnabled('mappings')) return
  editingPort = existing ? existing.port : null
  form.reset()
  document.querySelector('#dialog-title').textContent = existing ? '编辑端口映射' : '添加端口映射'
  document.querySelector('#save-button').textContent = existing ? '保存修改' : '创建映射'
  document.querySelector('#port-name').value = existing?.name || ''
  document.querySelector('#port-number').value = existing ? String(existing.port) : ''
  const protocol = existing?.protocol === 'https' ? 'https' : 'http'
  document.querySelector('#port-protocol').value = protocol
  document.querySelector('#port-tls').checked = Boolean(existing?.tlsInsecure)
  document.querySelector('#tls-option').hidden = protocol !== 'https'
  formError.hidden = true
  dialog.showModal()
  document.querySelector('#port-name').focus()
}
function openEditDialog(port) {
  const existing = allItems.find(entry => entry.port === port)
  if (!existing) return
  openMapDialog(existing)
}
async function submitForm(event) {
  event.preventDefault()
  const saveButton = document.querySelector('#save-button')
  saveButton.disabled = true
  formError.hidden = true
  try {
    const name = document.querySelector('#port-name').value.trim()
    const port = Number(document.querySelector('#port-number').value)
    const protocol = document.querySelector('#port-protocol').value
    const tlsInsecure = document.querySelector('#port-tls').checked
    const payload = { name, port, protocol, tlsInsecure }
    const editing = editingPort !== null
    const data = await api(editing ? `api/ports/${editingPort}` : 'api/ports', {
      method: editing ? 'PATCH' : 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
    })
    dialog.close()
    showToast(editing ? `已保存 ${data.item.name} 的修改` : `已创建 ${data.item.name} 的中转地址`)
    await loadPorts()
  } catch (error) {
    formError.textContent = error.message
    formError.hidden = false
  } finally {
    saveButton.disabled = false
  }
}
async function togglePort(port, enabled) {
  try {
    await api(`api/ports/${port}`, {
      method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ enabled }),
    })
    showToast(enabled ? '已启用映射' : '已停用映射')
    await loadPorts()
  } catch (error) {
    showError(error.message)
    await loadPorts()
  }
}
async function toggleScanMapping(port, enabled) {
  if (!isToolEnabled('mappings')) {
    showToast('请先到应用列表安装“端口映射”应用')
    return
  }
  const item = scanItemForPort(port)
  const existing = allItems.find(entry => entry.port === port)
  try {
    if (existing) {
      await api(`api/ports/${port}`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ enabled }),
      })
    } else if (enabled && item) {
      await api('api/ports', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          name: scanDisplayName(item),
          port,
          protocol: item.web?.protocol === 'https' ? 'https' : 'http',
          tlsInsecure: false,
        }),
      })
    }
    showToast(enabled ? (existing ? '已开启显示' : '已添加到端口映射') : '已关闭显示（映射已停用）')
    await loadPorts()
  } catch (error) {
    showError(error.message)
    await loadPorts()
  }
}
function askDelete(port) {
  deletingPort = port
  const item = allItems.find(entry => entry.port === port)
  document.querySelector('#delete-copy').textContent = `将删除${item ? `「${item.name}」（端口 ${port}）` : `端口 ${port}`}的中转映射。`
  deleteDialog.showModal()
}
async function confirmDelete() {
  if (!deletingPort) return
  try {
    await api(`api/ports/${deletingPort}`, { method: 'DELETE' })
    showToast('映射已删除，目标服务未停止')
    deleteDialog.close()
    deletingPort = null
    await loadPorts()
  } catch (error) {
    deleteDialog.close()
    showError(error.message)
  }
}
async function copyAddress(port) {
  const link = portsElement.querySelector(`a[href$="/p/${port}/"]`)
  const text = link?.href || `${location.origin}/p/${port}/`
  try {
    await navigator.clipboard.writeText(text)
    showToast('中转地址已复制')
  } catch {
    showToast(text)
  }
}
function isFnosMobileApp() {
  const ua = navigator.userAgent || ''
  return /FNAppType|FNAppVer/.test(ua) || Boolean(window.flutter_inappwebview)
}
function loadTrimSdk() {
  if (sdkPromise !== null) return sdkPromise
  sdkPromise = import('./vendor/trimapp.js').then(module => {
    const TrimApp = module && (module.TrimApp || module.default)
    if (typeof TrimApp !== 'function') return null
    try {
      sdkInstance = sdkInstance || new TrimApp({ appName: 'fn-port-relay' })
      return sdkInstance
    } catch (error) {
      console.warn('TrimApp:', error)
      return null
    }
  }).catch(error => {
    console.warn('loadTrimSdk:', error)
    return null
  })
  return sdkPromise
}
function waitWithTimeout(promise, milliseconds) {
  return Promise.race([
    promise,
    new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), milliseconds)),
  ])
}
async function pickFnosFile(options) {
  if (window.parent === window && !isFnosMobileApp()) throw new Error('没有飞牛宿主')
  const sdk = await loadTrimSdk()
  if (!sdk?.pickFile) throw new Error('文件选择器不可用')
  await waitWithTimeout(sdk.initPromise, 3000)
  return sdk.pickFile({ ...options, multiple: false,
    sidebarGroup: ['myFiles', 'team', 'storage', 'external', 'remote'] })
}
// openAppSetting() is scoped to our own package. Other apps use fnOS page routes.
async function openFnosPage(anchor) {
  if (window.parent === window && !isFnosMobileApp()) return false
  try {
    const sdk = await loadTrimSdk()
    if (!sdk?.openApp) return false
    await waitWithTimeout(sdk.initPromise, 3000)
    const result = await waitWithTimeout(sdk.openApp(anchor), 4000)
    return result !== null && result !== false
  } catch {
    return false
  }
}

document.querySelector('#toolbox-system-settings').addEventListener('click', async event => {
  const button = event.currentTarget
  button.disabled = true
  try {
    if (window.parent === window && !isFnosMobileApp()) throw new Error('没有飞牛宿主')
    const sdk = await loadTrimSdk()
    if (!sdk?.openAppSetting) throw new Error('宿主不支持应用设置')
    await waitWithTimeout(sdk.initPromise, 2500)
    const result = await waitWithTimeout(sdk.openAppSetting(), 3000)
    if (result === null) throw new Error('宿主没有打开设置')
  } catch {
    showToast('请在飞牛应用中心 → 已安装 → 应用岛中打开设置')
  } finally {
    button.disabled = false
  }
})

async function openExternal(url) {
  if (!isFnosMobileApp()) {
    const opened = window.open(url, '_blank')
    if (!opened) window.location.href = url
    return
  }
  try {
    const sdk = await loadTrimSdk()
    if (sdk) {
      try {
        await waitWithTimeout(sdk.initPromise, 2000)
      } catch {
        // Fall through to the SDK's own initialization wait and browser fallback.
      }
      if (!sdk.isWeb) {
        try {
          await waitWithTimeout(sdk.openURL(url, '_blank'), 2000)
          return
        } catch (error) {
          console.warn('sdk.openURL:', error)
        }
      }
    }
  } catch (error) {
    console.warn('openExternal:', error)
  }
  const opened = window.open(url, '_blank')
  if (!opened) window.location.href = url
}
for (const addButton of document.querySelectorAll('[data-action="add"]')) {
  addButton.addEventListener('click', () => openMapDialog())
}
for (const viewButton of document.querySelectorAll('[data-view]')) {
  viewButton.addEventListener('click', () => setView(viewButton.dataset.view))
}
for (const scanButton of document.querySelectorAll('.scan-action')) {
  scanButton.addEventListener('click', () => { void requestScan() })
}
document.querySelector('#refresh-button').addEventListener('click', loadPorts)
searchInput.addEventListener('input', renderPorts)
for (const tab of scanTypeTabs) {
  tab.addEventListener('click', () => setScanType(tab.dataset.type))
}
for (const control of scanScrollButtons) {
  control.addEventListener('click', () => {
    const direction = control.dataset.scroll === 'left' ? -1 : 1
    const amount = Math.max(140, Math.round(scanTypeFilter.clientWidth * 0.65))
    scanTypeFilter.scrollBy({ left: direction * amount, behavior: 'smooth' })
  })
}
scanTypeFilter.addEventListener('scroll', updateTypeScrollButtons, { passive: true })
window.addEventListener('resize', updateTypeScrollButtons)
form.addEventListener('submit', submitForm)
document.querySelector('#port-protocol').addEventListener('change', event => {
  document.querySelector('#tls-option').hidden = event.target.value !== 'https'
})
document.addEventListener('click', event => {
  const link = event.target.closest('a[data-external]')
  if (!link || !isFnosMobileApp()) return
  event.preventDefault()
  void openExternal(link.href)
})
portsElement.addEventListener('click', event => {
  const actionButton = event.target.closest('button[data-action]')
  if (!actionButton) return
  const port = Number(actionButton.dataset.port)
  if (actionButton.dataset.action === 'copy') void copyAddress(port)
  if (actionButton.dataset.action === 'delete') askDelete(port)
  if (actionButton.dataset.action === 'edit') openEditDialog(port)
  if (actionButton.dataset.action === 'details') {
    const card = actionButton.closest('.port-card')
    const details = card?.querySelector('.port-details')
    if (!details) return
    const show = details.hidden
    details.hidden = !show
    actionButton.textContent = show ? '收起' : '更多'
    actionButton.setAttribute('aria-expanded', show ? 'true' : 'false')
    if (show) expandedPorts.add(port)
    else expandedPorts.delete(port)
  }
})
portsElement.addEventListener('change', event => {
  if (event.target.dataset.action === 'toggle') void togglePort(Number(event.target.dataset.port), event.target.checked)
})
discoveredElement.addEventListener('change', event => {
  if (event.target.dataset.action === 'toggle-scan') {
    void toggleScanMapping(Number(event.target.dataset.port), event.target.checked)
  }
})
document.querySelector('#confirm-delete').addEventListener('click', confirmDelete)
for (const closeButton of document.querySelectorAll('[data-close-dialog]')) {
  closeButton.addEventListener('click', () => dialog.close())
}
for (const closeButton of document.querySelectorAll('[data-close-delete]')) {
  closeButton.addEventListener('click', () => deleteDialog.close())
}
dialog.addEventListener('close', () => {
  editingPort = null
  formError.hidden = true
})
deleteDialog.addEventListener('close', () => { deletingPort = null })
for (const buttonElement of document.querySelectorAll('.settings-open')) {
  buttonElement.addEventListener('click', openSettingsDialog)
}
mobileMenuButton?.addEventListener('click', openMobileMenu)
for (const buttonElement of menuCloseButtons) {
  buttonElement.addEventListener('click', closeMobileMenu)
}
mobileMenuBackdrop?.addEventListener('click', closeMobileMenu)
document.addEventListener('keydown', event => {
  if (event.key === 'Escape') closeMobileMenu()
})
for (const buttonElement of document.querySelectorAll('[data-soon]')) {
  buttonElement.addEventListener('click', () => showToast(`「${buttonElement.dataset.soon}」即将上线`))
}
for (const buttonElement of document.querySelectorAll('[data-about]')) {
  buttonElement.addEventListener('click', () => {
    setView('settings')
    document.querySelector('#about-section')?.scrollIntoView({ behavior: 'smooth', block: 'start' })
  })
}
settingsForm.addEventListener('submit', submitSettings)
window.addEventListener('hashchange', syncViewFromHash)
window.addEventListener('popstate', syncViewFromHash)
async function refreshAfterAppsChange() {
  await loadSettings()
  syncToolRuntime()
  if (currentView.startsWith('app/') && !appsController?.isInstalled(currentView.slice(4))) setView('home')
  if (TOOL_IDS.includes(currentView) && !isToolEnabled(currentView)) setView('home')
  if (needsMappingData()) await loadPorts()
  else {
    allItems = []
    statusMap = new Map()
    renderPorts()
  }
  if (isToolEnabled('scan')) await loadScan()
  else {
    clearTimeout(scanPollTimer)
    scanning = false
    scanRequesting = false
    renderScan()
  }
  renderOverview()
}
function applyStoreReviewMode(enabled, { reloadOnChange = true } = {}) {
  const next = Boolean(enabled)
  if (storeReviewModeKnown && next !== storeReviewMode) {
    if (reloadOnChange) {
      window.location.reload()
      return
    }
  }
  storeReviewModeKnown = true
  storeReviewMode = next
  document.body.classList.toggle('store-review-mode', next)
  const appListLink = document.querySelector('#nav-apps-link')
  if (appListLink) appListLink.hidden = next || appConfigState?.menuApps === false
  const description = document.querySelector('#about-description')
  if (description) {
    description.textContent = document.body.hasAttribute('data-store-features')
      ? '应用岛商店版使用普通权限。数据与配置保存在本机。'
      : next
      ? '应用岛提供飞牛 NAS 常用工具，数据与配置保存在本机。'
      : '在应用岛，你可以发现、安装和管理官方与第三方应用，自定义首页和菜单。数据与配置保存在本机。'
  }
  if (next) {
    for (const id of ['source-dialog', 'update-dialog', 'app-action-dialog']) {
      const dialog = document.getElementById(id)
      if (dialog?.open) dialog.close?.()
    }
    if (currentView === 'apps' || currentView === 'app' || currentView.startsWith('app/')) setView('home', false)
  }
}

function applyAppConfig(config) {
  const next = {
    revision: Number.isInteger(config?.revision) ? config.revision : 0,
    menuApps: config?.menu?.apps !== false,
    updateEnabled: config?.update?.enabled !== false,
  }
  const previous = appConfigState
  appConfigState = next
  const appListLink = document.querySelector('#nav-apps-link')
  if (appListLink) appListLink.hidden = !next.menuApps || storeReviewMode
  for (const selector of ['.sidebar-version-actions', '#about-update-row', '.about-update-actions']) {
    for (const node of document.querySelectorAll(selector)) node.hidden = !next.updateEnabled
  }
  if (!next.updateEnabled) {
    const dialog = document.querySelector('#update-dialog')
    if (dialog?.open) dialog.close?.()
  }
  if (!next.menuApps && (currentView === 'apps' || currentView === 'app' || (typeof currentView === 'string' && currentView.startsWith('app/')))) {
    setView('home', false)
  }
  if (previous && !previous.updateEnabled && next.updateEnabled) appsController?.autoCheckUpdate?.()
}

appsController = createAppsController({
  api,
  openFnosPage,
  pickFnosFile,
  setView,
  isToolEnabled,
  getCurrentView: () => currentView,
  updateEnabled: () => appConfigState?.updateEnabled !== false,
  onAppsChanged: refreshAfterAppsChange,
  onOverviewChanged: renderOverview,
  showToast,
})
homeWidgets = createHomeWidgets({
  apps: appsController, api, showToast,
  active: () => currentView === 'home' && !document.hidden,
  enabled: isToolEnabled,
  mappings: () => allItems.length,
  ports: () => scanCounts.total ?? scanItems.length,
})
async function loadVersion() {
  try {
    const response = await fetch('health', { headers: { accept: 'application/json' } })
    if (!response.ok) return
    const data = await response.json()
    if (!data.version) return
    if (aboutVersion) aboutVersion.textContent = `v${data.version}`
    for (const element of document.querySelectorAll('.side-version')) element.textContent = `v${data.version}`
  } catch {
    // Version display falls back to the static label.
  }
}
function setupSidebarCollapse() {
  const toggle = document.querySelector('#sidebar-collapse-toggle')
  const read = () => {
    try { return localStorage.getItem('toolbox.sidebarCollapsed') === '1' } catch { return false }
  }
  const apply = collapsed => {
    document.body.classList.toggle('sidebar-collapsed', collapsed)
    if (toggle) {
      toggle.title = collapsed ? '展开侧栏' : '收起侧栏'
      toggle.setAttribute('aria-label', collapsed ? '展开侧栏' : '收起侧栏')
      toggle.setAttribute('aria-expanded', collapsed ? 'false' : 'true')
    }
  }
  apply(read())
  toggle?.addEventListener('click', () => {
    const collapsed = !document.body.classList.contains('sidebar-collapsed')
    apply(collapsed)
    try { localStorage.setItem('toolbox.sidebarCollapsed', collapsed ? '1' : '0') } catch {}
  })
}
function setupFeedback() {
  const widget = document.querySelector('#feedback-widget')
  const openButton = document.querySelector('#feedback-open')
  const dismiss = document.querySelector('#feedback-dismiss')
  const dialog = document.querySelector('#feedback-dialog')
  const frame = document.querySelector('#feedback-frame')
  const link = document.querySelector('#feedback-external-link')
  let url = ''
  const applyUrl = value => {
    if (typeof value !== 'string' || !/^https:\/\//i.test(value)) return
    url = value
    if (link) link.href = value
    if (frame) frame.dataset.src = value
  }
  try { if (localStorage.getItem('toolbox.feedback.dismissed') === '1' && widget) widget.classList.add('hidden') } catch {}
  dismiss?.addEventListener('click', () => {
    widget?.classList.add('hidden')
    try { localStorage.setItem('toolbox.feedback.dismissed', '1') } catch {}
  })
  openButton?.addEventListener('click', () => {
    if (!url || !dialog) return
    if (frame) frame.src = url
    if (link) link.href = url
    if (typeof dialog.showModal === 'function') dialog.showModal()
    else dialog.setAttribute('open', '')
  })
  dialog?.addEventListener('click', event => {
    if (event.target === dialog) dialog.close?.()
  })
  for (const button of document.querySelectorAll('[data-close-feedback]')) {
    button.addEventListener('click', () => dialog?.close?.())
  }
  return { applyUrl }
}
setupSidebarCollapse()
const feedbackController = setupFeedback()
updateNavClock()
setInterval(updateNavClock, 30000)
navTiles.addEventListener('click', event => {
  const entry = navEntries.get(event.target.closest('.nav-tile')?.dataset.navKey)
  if (entry) appsController.openOverviewEntry(entry, { fromTile: true })
})
navFilters.addEventListener('click', event => {
  const button = event.target.closest('button[data-category]')
  if (!button) return
  navCategory = button.dataset.category
  navSearch.value = ''
  renderOverview()
})
function clearNavSearch() {
  navSearch.value = ''
  renderOverview()
  navSearch.focus()
}
document.querySelector('#nav-clear').addEventListener('click', clearNavSearch)
document.querySelector('#home-clear-search').addEventListener('click', clearNavSearch)
navSearch.addEventListener('input', () => {
  navCategory = 'all'
  renderOverview()
})
navSearch.addEventListener('keydown', event => {
  if (event.key === 'Enter' && !event.isComposing && navSearch.value.trim()) navTiles.firstElementChild?.click()
})
document.addEventListener('keydown', event => {
  if (currentView !== 'home' || event.key !== '/' || event.ctrlKey || event.metaKey || event.altKey || event.isComposing) return
  if (document.querySelector('dialog[open]') || event.target.closest('input, textarea, select, [contenteditable]')) return
  event.preventDefault()
  navSearch.focus()
})

void (async () => {
  let initialAbout = null
  try {
    initialAbout = await api('api/about')
  } catch {
    initialAbout = null
  }
  applyStoreReviewMode(Boolean(initialAbout?.storeReviewMode), { reloadOnChange: false })
  applyAppConfig(initialAbout?.appConfig)
  appsController.setStoreReviewMode?.(Boolean(initialAbout?.storeReviewMode))
  if (initialAbout?.feedbackUrl) feedbackController?.applyUrl?.(initialAbout.feedbackUrl)
  await appsController.loadAll()
  await loadSettings()
  renderOverview()
  const initialHash = location.hash.slice(1)
  setView(Object.hasOwn(VIEW_TITLES, initialHash) || initialHash.startsWith('app/') ? initialHash : 'home', false)
  renderOverview()
  const tasks = [loadVersion()]
  if (needsMappingData()) tasks.push(loadPorts())
  if (isToolEnabled('scan')) tasks.push(loadScan())
  await Promise.all(tasks)
  renderOverview()
  appsController.autoCheckUpdate()
})()
setInterval(async () => {
  if (document.hidden) return
  try {
    const about = await api('api/about')
    if (about?.feedbackUrl) feedbackController?.applyUrl?.(about.feedbackUrl)
    if (Number.isInteger(about?.storeRevision) && about.storeRevision !== Number(document.body.dataset.storeRevision)) {
      window.location.reload()
      return
    }
    if (typeof about?.storeReviewMode === 'boolean' && about.storeReviewMode !== storeReviewMode) window.location.reload()
    if (about?.appConfig) applyAppConfig(about.appConfig)
  } catch {
    // Remote policy polling is best-effort; the current UI state remains.
  }
}, 15000)
setInterval(() => {
  if (document.hidden) return
  appsController.checkHomeStatus()
  if (isToolEnabled('mappings')) void loadStatus()
  if (currentView === 'home') void homeWidgets.refresh()
}, 15000)
document.addEventListener('visibilitychange', appsController.checkHomeStatus)
