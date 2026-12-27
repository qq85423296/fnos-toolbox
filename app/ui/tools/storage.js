const TYPE_LABELS = {
  video: '视频',
  image: '图片',
  audio: '音频',
  document: '文档',
  archive: '压缩包',
  program: '程序/镜像',
  other: '其他',
}

const TYPE_COLORS = {
  video: '#2563eb',
  image: '#16a34a',
  audio: '#7c3aed',
  document: '#0891b2',
  archive: '#d97706',
  program: '#db2777',
  other: '#64748b',
}

const TYPE_ORDER = ['video', 'image', 'audio', 'document', 'archive', 'program', 'other']
const FOLDER_COLORS = ['#3b82f6', '#0ea5e9', '#14b8a6', '#22c55e', '#eab308', '#f97316', '#ef4444', '#ec4899', '#8b5cf6', '#6366f1', '#0d9488', '#64748b']
const TREE_PAGE_SIZE = 60
const CHART_STYLES = [
  { id: 'treemap', label: '矩形树图' },
  { id: 'sunburst', label: '旭日图' },
  { id: 'bars', label: '条形排行' },
]
const CHART_STYLE_STORAGE_KEY = 'fnToolboxStorageChartStyle'

function loadChartStyle() {
  try {
    const saved = localStorage.getItem(CHART_STYLE_STORAGE_KEY)
    return CHART_STYLES.some(item => item.id === saved) ? saved : 'treemap'
  } catch {
    return 'treemap'
  }
}

function saveChartStyle(style) {
  try {
    localStorage.setItem(CHART_STYLE_STORAGE_KEY, style)
  } catch {}
}

function pad2(value) {
  return String(value).padStart(2, '0')
}

function formatBytes(value) {
  const num = Number(value)
  if (!Number.isFinite(num) || num < 0) return '—'
  const units = ['B', 'KB', 'MB', 'GB', 'TB', 'PB']
  let index = 0
  let current = num
  while (current >= 1024 && index < units.length - 1) {
    current /= 1024
    index++
  }
  return `${current >= 100 || index === 0 ? current.toFixed(0) : current.toFixed(1)} ${units[index]}`
}

function formatCount(value) {
  const num = Number(value)
  if (!Number.isFinite(num)) return '—'
  return num.toLocaleString('zh-CN')
}

function formatTime(value) {
  if (!value) return '—'
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return '—'
  return `${date.getFullYear()}/${pad2(date.getMonth() + 1)}/${pad2(date.getDate())} ${pad2(date.getHours())}:${pad2(date.getMinutes())}`
}

function formatDuration(ms) {
  const num = Number(ms)
  if (!Number.isFinite(num) || num < 0) return '—'
  if (num < 1000) return `${Math.round(num)} ms`
  const seconds = num / 1000
  if (seconds < 60) return `${seconds.toFixed(1)} 秒`
  const minutes = Math.floor(seconds / 60)
  const rest = Math.round(seconds % 60)
  return `${minutes} 分 ${rest} 秒`
}

function formatPercent(value, total) {
  if (!(Number(total) > 0)) return '—'
  const pct = (Math.max(0, Number(value) || 0) / total) * 100
  if (!Number.isFinite(pct)) return '—'
  return `${pct.toFixed(1)}%`
}

function el(tag, className, text) {
  const node = document.createElement(tag)
  if (className) node.className = className
  if (text !== undefined && text !== null) node.textContent = String(text)
  return node
}

function basename(value) {
  const parts = String(value || '').split('/').filter(Boolean)
  return parts[parts.length - 1] || String(value || '')
}

function dirnameOf(value) {
  const parts = String(value || '').split('/').filter(Boolean)
  if (parts.length <= 1) return '/'
  parts.pop()
  return `/${parts.join('/')}`
}

function hashText(value) {
  let hash = 0
  for (let i = 0; i < value.length; i++) hash = ((hash << 5) - hash + value.charCodeAt(i)) | 0
  return Math.abs(hash)
}

function hexToRgba(hex, alpha) {
  const raw = String(hex || '#64748b').replace('#', '')
  const full = raw.length === 3 ? raw.split('').map(ch => ch + ch).join('') : raw
  const num = parseInt(full, 16)
  if (!Number.isFinite(num)) return `rgba(100,116,139,${alpha})`
  return `rgba(${(num >> 16) & 255},${(num >> 8) & 255},${num & 255},${alpha})`
}

function showToast(message) {
  const toast = document.querySelector('#toast')
  if (!toast) return
  toast.textContent = message
  toast.classList.add('show')
  clearTimeout(showToast.timer)
  showToast.timer = setTimeout(() => toast.classList.remove('show'), 3500)
}

async function copyText(text) {
  const value = String(text || '')
  if (!value) return
  try {
    await navigator.clipboard.writeText(value)
  } catch {
    const area = document.createElement('textarea')
    area.value = value
    area.style.position = 'fixed'
    area.style.left = '-9999px'
    document.body.append(area)
    area.select()
    try { document.execCommand('copy') } catch {}
    area.remove()
  }
  showToast('已复制完整地址')
}

function worstRatio(row, side) {
  const sum = row.reduce((total, value) => total + value, 0)
  if (sum <= 0) return Infinity
  const max = Math.max(...row)
  const min = Math.min(...row)
  return Math.max((side * side * max) / (sum * sum), (sum * sum) / (side * side * min))
}

function squarify(items, width, height) {
  const total = items.reduce((sum, item) => sum + Math.max(0, Number(item.value) || 0), 0)
  if (!(total > 0) || width <= 0 || height <= 0) return []
  const scale = (width * height) / total
  const remaining = items
    .filter(item => Number(item.value) > 0)
    .map(item => ({ ...item, area: item.value * scale }))
  const rects = []
  let x = 0
  let y = 0
  let w = width
  let h = height
  let start = 0
  while (start < remaining.length && w > 0.01 && h > 0.01) {
    const side = Math.min(w, h)
    const row = []
    let end = start
    while (end < remaining.length) {
      const candidate = [...row, remaining[end].area]
      if (!row.length || worstRatio(candidate, side) <= worstRatio(row, side)) {
        row.push(remaining[end].area)
        end += 1
      } else break
    }
    const rowSum = row.reduce((sum, value) => sum + value, 0)
    if (!(rowSum > 0)) break
    if (w >= h) {
      const stripWidth = rowSum / h
      let cursorY = y
      for (let i = start; i < end; i++) {
        const item = remaining[i]
        const itemHeight = item.area / stripWidth
        rects.push({ ...item, x, y: cursorY, w: stripWidth, h: itemHeight })
        cursorY += itemHeight
      }
      x += stripWidth
      w -= stripWidth
    } else {
      const stripHeight = rowSum / w
      let cursorX = x
      for (let i = start; i < end; i++) {
        const item = remaining[i]
        const itemWidth = item.area / stripHeight
        rects.push({ ...item, x: cursorX, y, w: itemWidth, h: stripHeight })
        cursorX += itemWidth
      }
      y += stripHeight
      h -= stripHeight
    }
    start = end
  }
  return rects
}

export function initStorage({ root = document, onChange = () => {} } = {}) {
  const $ = selector => root.querySelector(selector)
  const ui = {
    rootSelect: $('#storage-root'),
    scanButton: $('#storage-scan-button'),
    cancelButton: $('#storage-cancel-button'),
    updated: $('#storage-updated'),
    error: $('#storage-error'),
    progress: $('#storage-progress'),
    progressBar: $('#storage-progress-bar'),
    progressText: $('#storage-progress-text'),
    pathbar: $('#storage-pathbar'),
    pathText: $('#storage-path'),
    upButton: $('#storage-up'),
    actionsButton: $('#storage-actions-button'),
    chartStyleButton: $('#storage-chart-style-button'),
    contextMenu: $('#storage-context-menu'),
    empty: $('#storage-empty'),
    result: $('#storage-result'),
    warnings: $('#storage-warnings'),
    treeSearch: $('#storage-tree-search'),
    treeSearchClear: $('#storage-tree-search-clear'),
    treeCollapse: $('#storage-tree-collapse'),
    tree: $('#storage-tree'),
    treeEmpty: $('#storage-tree-empty'),
    treemapSummary: $('#storage-treemap-summary'),
    treemapLegend: $('#storage-treemap-legend'),
    canvas: $('#storage-treemap'),
    tip: $('#storage-treemap-tip'),
    statusTotal: $('#storage-status-total'),
    statusSelection: $('#storage-status-selection'),
    deleteDialog: $('#storage-delete-dialog'),
    deleteInfo: $('#storage-delete-info'),
    deleteInput: $('#storage-delete-confirm'),
    deleteSubmit: $('#storage-delete-submit'),
    deleteError: $('#storage-delete-error'),
    moveDialog: $('#storage-move-dialog'),
    moveSource: $('#storage-move-source'),
    moveDest: $('#storage-move-dest'),
    moveSubmit: $('#storage-move-submit'),
    moveError: $('#storage-move-error'),
  }
  const state = {
    overview: null,
    roots: [],
    scan: null,
    treeMap: new Map(),
    parentMap: new Map(),
    fileMap: new Map(),
    expanded: new Set(),
    currentPath: '',
    selected: { path: '', kind: 'dir', name: '', size: 0, allocatedBytes: 0 },
    search: '',
    searchBaseExpanded: null,
    treeBatch: new Map(),
    treeRows: [],
    activeRowPath: '',
    treemapBlocks: [],
    treemapSize: { w: 0, h: 0 },
    treemapCenter: null,
    chartStyle: 'treemap',
    hoverBlock: null,
    menuTarget: null,
    suppressClickUntil: 0,
    progress: null,
    progressTimer: null,
    busy: false,
    cancelling: false,
    error: '',
    localMutationNote: '',
    dialogTarget: null,
    moveTarget: null,
    dialogBusy: false,
    loaded: false,
    started: false,
    redrawTimer: null,
  }

  async function api(path, options = {}) {
    const response = await fetch(path, {
      ...options,
      headers: { accept: 'application/json', ...options.headers },
    })
    const value = await response.json().catch(() => ({}))
    if (!response.ok) {
      const error = new Error(value.error || `请求失败（${response.status}）`)
      error.status = response.status
      throw error
    }
    return value
  }

  function rootForPath(target) {
    let best = null
    for (const item of state.roots || []) {
      if (target === item.path || target.startsWith(`${item.path}/`)) {
        if (!best || item.path.length > best.path.length) best = item
      }
    }
    return best
  }

  function nodeAllocated(node) {
    const allocated = Number(node?.allocatedBytes)
    if (Number.isFinite(allocated) && allocated >= 0) return allocated
    return Number(node?.bytes) || 0
  }

  function fileAllocated(file) {
    const allocated = Number(file?.allocatedBytes)
    if (Number.isFinite(allocated) && allocated >= 0) return allocated
    return Number(file?.size) || 0
  }

  function hasChildren(node) {
    return Boolean(node && ((node.children && node.children.length) || (node.directTop && node.directTop.length)))
  }

  function hasUnrecordedContent(node) {
    if (!node) return false
    const childrenBytes = (node.children || []).reduce((sum, child) => sum + (Number(child.bytes) || 0), 0)
    return (Number(node.dirs) || 0) > (node.children || []).length || (Number(node.bytes) || 0) - (Number(node.directBytes) || 0) - childrenBytes > 1
  }

  function buildTreeIndex(scan, { resetExpanded = false } = {}) {
    state.treeMap = new Map()
    state.parentMap = new Map()
    state.fileMap = new Map()
    const rootNode = scan?.tree
    if (!rootNode) {
      state.expanded = new Set()
      state.currentPath = ''
      return
    }
    const walk = (node, parentPath) => {
      state.treeMap.set(node.path, node)
      if (parentPath) state.parentMap.set(node.path, parentPath)
      for (const file of node.directTop || []) {
        state.fileMap.set(file.path, { file, parentPath: node.path })
      }
      for (const child of node.children || []) walk(child, node.path)
    }
    walk(rootNode, null)
    if (resetExpanded) {
      state.expanded = new Set([rootNode.path])
    } else {
      for (const pathValue of [...state.expanded]) {
        if (!state.treeMap.has(pathValue)) state.expanded.delete(pathValue)
      }
      state.expanded.add(rootNode.path)
    }
    if (!state.currentPath || !state.treeMap.has(state.currentPath)) state.currentPath = rootNode.path
    revealAncestors(state.currentPath)
  }

  function revealAncestors(pathValue) {
    let cursor = pathValue
    while (cursor) {
      const parent = state.parentMap.get(cursor)
      if (parent) state.expanded.add(parent)
      cursor = parent
    }
    if (state.treeMap.has(pathValue)) state.expanded.add(pathValue)
  }

  function currentDirNode() {
    return state.treeMap.get(state.currentPath) || state.scan?.tree || null
  }

  function selectedDirNode() {
    if (state.selected?.kind === 'dir') return state.treeMap.get(state.selected.path) || null
    return null
  }

  function selectDir(pathValue, { reveal = false, focus = false } = {}) {
    const node = state.treeMap.get(pathValue)
    if (!node) return
    if (reveal) revealAncestors(pathValue)
    state.currentPath = pathValue
    state.selected = {
      path: node.path,
      kind: 'dir',
      name: node.name,
      size: Number(node.bytes) || 0,
      allocatedBytes: nodeAllocated(node),
    }
    state.activeRowPath = pathValue
    renderTree({ focusPath: focus ? pathValue : null })
    renderTreemap()
    renderHeaderAndActions()
  }

  function selectFile(file, parentPath, { reveal = false, focus = false } = {}) {
    if (!file) return
    if (reveal) {
      revealAncestors(parentPath)
      state.expanded.add(parentPath)
    }
    state.currentPath = parentPath
    state.selected = {
      path: file.path,
      kind: 'file',
      name: file.name,
      size: Number(file.size) || 0,
      allocatedBytes: fileAllocated(file),
    }
    state.activeRowPath = file.path
    renderTree({ focusPath: focus ? file.path : null })
    renderTreemap()
    renderHeaderAndActions()
  }

  function renderRootSelect() {
    if (!ui.rootSelect) return
    ui.rootSelect.replaceChildren()
    if (!state.roots.length) {
      const option = el('option', '', state.overview?.rootsRefreshing ? '正在读取目录…' : '未发现可分析目录')
      option.value = ''
      ui.rootSelect.append(option)
      ui.rootSelect.disabled = true
      return
    }
    for (const item of state.roots) {
      const option = el('option', '', `${item.kind === 'mount' ? '存储空间' : '共享文件夹'} · ${item.name}`)
      option.value = item.path
      ui.rootSelect.append(option)
    }
    const rootInfo = rootForPath(state.scan?.path || state.currentPath || '')
    ui.rootSelect.value = rootInfo ? rootInfo.path : state.roots[0].path
    ui.rootSelect.disabled = state.busy
  }

  function renderProgress() {
    if (!ui.progress) return
    const show = state.busy
    ui.progress.hidden = !show
    if (ui.cancelButton) {
      ui.cancelButton.hidden = !show
      ui.cancelButton.disabled = state.cancelling || !show
      ui.cancelButton.textContent = state.cancelling ? '正在取消…' : '取消扫描'
    }
    if (!show) return
    const p = state.progress
    if (ui.progressBar) ui.progressBar.style.width = p ? '100%' : '35%'
    if (ui.progressText) {
      if (p) {
        ui.progressText.textContent = `已扫描 ${formatCount(p.dirs)} 个目录 · ${formatCount(p.files)} 个文件 · ${formatBytes(p.bytes)}${p.currentPath ? ` · 当前 ${p.currentPath}` : ''}`
      } else ui.progressText.textContent = state.cancelling ? '正在取消扫描…' : '正在准备扫描…'
    }
  }

  function entryRowsNormal() {
    const rootNode = state.scan?.tree
    if (!rootNode) return []
    const rows = []
    const walk = (node, depth) => {
      rows.push({ type: 'dir', node, depth })
      if (!state.expanded.has(node.path)) return
      const entries = []
      for (const child of node.children || []) entries.push({ type: 'dir', value: Number(child.bytes) || 0, node: child })
      for (const file of node.directTop || []) entries.push({ type: 'file', value: Number(file.size) || 0, file, parentPath: node.path })
      entries.sort((left, right) => (right.value - left.value) || (left.node?.name || left.file?.name || '').localeCompare(right.node?.name || right.file?.name || ''))
      const limit = state.treeBatch.get(node.path) || TREE_PAGE_SIZE
      const shown = entries.slice(0, limit)
      for (const entry of shown) {
        if (entry.type === 'dir') walk(entry.node, depth + 1)
        else rows.push({ type: 'file', file: entry.file, parentPath: entry.parentPath, depth: depth + 1 })
      }
      if (entries.length > limit) {
        rows.push({ type: 'more', node, depth: depth + 1, shown: limit, remaining: entries.length - limit })
      }
      if ((node.directFiles || 0) > (node.directTop || []).length) {
        rows.push({ type: 'note', depth: depth + 1, text: `仅列出直属文件前 ${(node.directTop || []).length} 个（共 ${formatCount(node.directFiles)} 个文件）` })
      }
    }
    walk(rootNode, 0)
    return rows
  }

  function entryRowsSearch() {
    const rootNode = state.scan?.tree
    const query = state.search.trim().toLowerCase()
    if (!rootNode || !query) return entryRowsNormal()
    const matchedDirs = new Set()
    const matchedFiles = new Set()
    const visibleDirs = new Set()
    for (const [pathValue, node] of state.treeMap) {
      if (`${node.name || ''} ${pathValue}`.toLowerCase().includes(query)) matchedDirs.add(pathValue)
    }
    for (const [pathValue, info] of state.fileMap) {
      if (`${info.file.name || ''} ${pathValue}`.toLowerCase().includes(query)) matchedFiles.add(pathValue)
    }
    for (const pathValue of matchedDirs) {
      let cursor = pathValue
      while (cursor) {
        visibleDirs.add(cursor)
        cursor = state.parentMap.get(cursor)
      }
    }
    for (const pathValue of matchedFiles) {
      let cursor = state.fileMap.get(pathValue)?.parentPath
      while (cursor) {
        visibleDirs.add(cursor)
        cursor = state.parentMap.get(cursor)
      }
    }
    if (!visibleDirs.has(rootNode.path)) return []
    const rows = []
    let truncated = false
    const walk = (node, depth) => {
      if (rows.length >= 400) {
        truncated = true
        return
      }
      rows.push({ type: 'dir', node, depth })
      if (!state.expanded.has(node.path)) return
      const nodeMatches = matchedDirs.has(node.path)
      for (const child of node.children || []) {
        if (!nodeMatches && !visibleDirs.has(child.path)) continue
        walk(child, depth + 1)
        if (truncated) return
      }
      for (const file of node.directTop || []) {
        if (!nodeMatches && !matchedFiles.has(file.path)) continue
        if (rows.length >= 400) {
          truncated = true
          return
        }
        rows.push({ type: 'file', file, parentPath: node.path, depth: depth + 1 })
      }
    }
    walk(rootNode, 0)
    if (truncated) rows.push({ type: 'note', depth: 1, text: '搜索结果较多，仅显示前 400 项，请细化搜索条件' })
    return rows
  }

  function expandSearchMatches() {
    const query = state.search.trim().toLowerCase()
    if (!query) return
    for (const [pathValue, node] of state.treeMap) {
      if (!`${node.name || ''} ${pathValue}`.toLowerCase().includes(query)) continue
      let cursor = state.parentMap.get(pathValue)
      while (cursor) {
        state.expanded.add(cursor)
        cursor = state.parentMap.get(cursor)
      }
    }
    for (const [pathValue, info] of state.fileMap) {
      if (!`${info.file.name || ''} ${pathValue}`.toLowerCase().includes(query)) continue
      let cursor = info.parentPath
      while (cursor) {
        state.expanded.add(cursor)
        cursor = state.parentMap.get(cursor)
      }
    }
  }

  function buildTreeRow(entry) {
    if (entry.type === 'note') {
      const row = el('div', 'storage-tree-note')
      const spacer = el('span', '', '')
      spacer.style.display = 'inline-block'
      spacer.style.width = `${entry.depth * 14 + 18}px`
      row.append(spacer, el('span', '', entry.text))
      return row
    }
    if (entry.type === 'more') {
      const row = el('div', 'storage-tree-more-row')
      const button = el('button', 'storage-tree-more', `显示更多（剩余 ${entry.remaining} 项）`)
      button.type = 'button'
      button.dataset.storageTreeMore = entry.node.path
      button.style.marginLeft = `${entry.depth * 14 + 18}px`
      row.append(button)
      return row
    }
    const isDir = entry.type === 'dir'
    const node = entry.node
    const file = entry.file
    const pathValue = isDir ? node.path : file.path
    const name = isDir ? node.name : file.name
    const size = isDir ? Number(node.bytes) || 0 : Number(file.size) || 0
    const allocated = isDir ? nodeAllocated(node) : fileAllocated(file)
    const parentPath = isDir ? state.parentMap.get(node.path) : entry.parentPath
    const parentNode = parentPath ? state.treeMap.get(parentPath) : null
    const pct = isDir && !parentPath ? 100 : (parentNode ? (size / Math.max(1, Number(parentNode.bytes) || 0)) * 100 : 0)
    const active = state.selected?.path === pathValue && state.selected?.kind === (isDir ? 'dir' : 'file')
    const row = el('div', `storage-tree-row${active ? ' is-selected' : ''}${isDir ? ' is-dir' : ' is-file'}`)
    row.setAttribute('role', 'treeitem')
    row.setAttribute('aria-level', String(entry.depth + 1))
    row.setAttribute('aria-selected', active ? 'true' : 'false')
    row.dataset.storageTreePath = pathValue
    row.dataset.storageTreeKind = isDir ? 'dir' : 'file'
    row.tabIndex = -1
    const pctValue = Math.max(0, Math.min(100, Number.isFinite(pct) ? pct : 0))
    const progress = el('span', 'storage-row-progress')
    progress.style.width = `${pctValue}%`
    row.append(progress)
    row.style.setProperty('--row-pct', String(pctValue))
    const nameCell = el('span', 'storage-col-name storage-tree-name-cell')
    nameCell.style.paddingLeft = `${entry.depth * 14 + 2}px`
    const expanded = state.expanded.has(pathValue)
    if (isDir && hasChildren(node)) {
      row.setAttribute('aria-expanded', expanded ? 'true' : 'false')
      const toggle = el('button', 'storage-tree-toggle', expanded ? '▾' : '▸')
      toggle.type = 'button'
      toggle.dataset.storageTreeToggle = pathValue
      toggle.setAttribute('aria-label', `${expanded ? '收起' : '展开'} ${name}`)
      toggle.tabIndex = -1
      nameCell.append(toggle)
    } else {
      const spacer = el('span', 'storage-tree-toggle-spacer', '')
      nameCell.append(spacer)
    }
    const icon = el('span', `storage-kind-icon${isDir ? ' is-folder' : ` is-file is-${file?.category || 'other'}`}`)
    nameCell.append(icon)
    const nameText = el('span', 'storage-tree-name', name)
    nameText.title = pathValue
    nameCell.append(nameText)
    if (isDir && hasUnrecordedContent(node) && !(node.children || []).length) {
      nameCell.append(el('span', 'storage-tree-unrecorded', '未记录'))
    }
    row.append(nameCell)
    const sizeCell = el('span', 'storage-col-size storage-size-cell')
    sizeCell.append(el('span', 'storage-size-text', formatBytes(size)))
    row.append(sizeCell)
    row.append(el('span', 'storage-col-alloc storage-num', formatBytes(allocated)))
    row.append(el('span', 'storage-col-files storage-num', isDir ? formatCount(node.files) : '—'))
    row.append(el('span', 'storage-col-dirs storage-num', isDir ? formatCount(node.dirs) : '—'))
    row.append(el('span', 'storage-col-percent storage-num', formatPercent(size, parentNode ? parentNode.bytes : size)))
    return row
  }

  function renderTree({ focusPath = null } = {}) {
    if (!ui.tree) return
    const hadFocus = ui.tree.contains(document.activeElement)
    const scrollTop = ui.tree.scrollTop
    const rows = state.search.trim() ? entryRowsSearch() : entryRowsNormal()
    state.treeRows = rows
    ui.tree.replaceChildren()
    const fragment = document.createDocumentFragment()
    let activeRow = null
    for (const entry of rows) {
      const row = buildTreeRow(entry)
      if (entry.type === 'dir' || entry.type === 'file') {
        const pathValue = entry.type === 'dir' ? entry.node.path : entry.file.path
        if (!state.activeRowPath || !rows.some(item => (item.type === 'dir' ? item.node.path : item.type === 'file' ? item.file.path : null) === state.activeRowPath)) {
          state.activeRowPath = pathValue
        }
        if (state.activeRowPath === pathValue) activeRow = row
      }
      fragment.append(row)
    }
    ui.tree.append(fragment)
    ui.tree.scrollTop = scrollTop
    if (ui.treeEmpty) {
      ui.treeEmpty.hidden = rows.length > 0
      if (!rows.length) {
        ui.treeEmpty.textContent = state.search.trim() ? '未找到名称匹配的目录或文件' : '当前扫描结果没有可显示的目录'
      }
    }
    if (state.treeSearchClear) state.treeSearchClear.hidden = !state.search.trim()
    const targetFocus = focusPath || (hadFocus ? state.activeRowPath : null)
    if (targetFocus) {
      const row = [...ui.tree.querySelectorAll('.storage-tree-row')].find(item => item.dataset.storageTreePath === targetFocus)
      if (row) {
        row.focus({ preventScroll: false })
      }
    }
  }

  function toggleTreeNode(pathValue) {
    if (!state.treeMap.has(pathValue)) return
    if (state.expanded.has(pathValue)) state.expanded.delete(pathValue)
    else state.expanded.add(pathValue)
    renderTree()
  }

  function collapseAllTree() {
    const rootNode = state.scan?.tree
    if (!rootNode) return
    state.expanded = new Set([rootNode.path])
    state.treeBatch = new Map()
    selectDir(rootNode.path)
  }

  function handleTreeSearchInput() {
    const query = String(ui.treeSearch?.value || '').trim()
    if (query && !state.search) {
      state.searchBaseExpanded = new Set(state.expanded)
    }
    state.search = query
    if (query) {
      expandSearchMatches()
      state.treeBatch = new Map()
    } else if (state.searchBaseExpanded) {
      state.expanded = new Set(state.searchBaseExpanded)
      state.searchBaseExpanded = null
      revealAncestors(state.selected?.kind === 'file' ? dirnameOf(state.selected.path) : (state.currentPath || state.scan?.tree?.path))
    }
    renderTree()
  }

  function clearTreeSearch() {
    if (!state.search) return
    state.search = ''
    if (ui.treeSearch) ui.treeSearch.value = ''
    if (state.searchBaseExpanded) {
      state.expanded = new Set(state.searchBaseExpanded)
      state.searchBaseExpanded = null
    }
    revealAncestors(state.currentPath || state.scan?.tree?.path)
    renderTree()
  }

  function rowEntries() {
    return state.treeRows.filter(entry => entry.type === 'dir' || entry.type === 'file')
  }

  function entryPath(entry) {
    return entry.type === 'dir' ? entry.node.path : entry.file.path
  }

  function selectEntry(entry, { focus = true } = {}) {
    if (!entry) return
    if (entry.type === 'file') selectFile(entry.file, entry.parentPath, { focus })
    else selectDir(entry.node.path, { focus })
  }

  function handleTreeKeydown(event) {
    const entries = rowEntries()
    if (!entries.length) return
    let index = entries.findIndex(entry => entryPath(entry) === (document.activeElement?.dataset?.storageTreePath || state.activeRowPath))
    if (index < 0) index = entries.findIndex(entry => entryPath(entry) === state.selected?.path)
    if (index < 0) index = 0
    const current = entries[index]
    if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) {
      event.preventDefault()
      selectEntry(current, { focus: true })
      const rowEl = [...ui.tree.querySelectorAll('.storage-tree-row')].find(item => item.dataset.storageTreePath === entryPath(current))
      const rect = rowEl?.getBoundingClientRect()
      showContextMenu({
        x: rect ? rect.left + 24 : window.innerWidth / 2,
        y: rect ? rect.bottom : window.innerHeight / 2,
        target: state.selected,
        includeActions: true,
        includeStyles: false,
      })
      return
    }
    const move = nextIndex => {
      const next = entries[Math.max(0, Math.min(entries.length - 1, nextIndex))]
      if (next) selectEntry(next, { focus: true })
    }
    if (event.key === 'ArrowDown') {
      event.preventDefault()
      move(index + 1)
      return
    }
    if (event.key === 'ArrowUp') {
      event.preventDefault()
      move(index - 1)
      return
    }
    if (event.key === 'Home') {
      event.preventDefault()
      move(0)
      return
    }
    if (event.key === 'End') {
      event.preventDefault()
      move(entries.length - 1)
      return
    }
    if (event.key === 'ArrowRight') {
      event.preventDefault()
      if (current.type === 'dir') {
        if (hasChildren(current.node) && !state.expanded.has(current.node.path)) {
          state.expanded.add(current.node.path)
          renderTree({ focusPath: current.node.path })
        } else {
          const next = entries[index + 1]
          if (next && next.depth > current.depth) selectEntry(next, { focus: true })
        }
      }
      return
    }
    if (event.key === 'ArrowLeft') {
      event.preventDefault()
      if (current.type === 'dir' && state.expanded.has(current.node.path) && hasChildren(current.node)) {
        state.expanded.delete(current.node.path)
        renderTree({ focusPath: current.node.path })
      } else {
        const parentPath = current.type === 'dir' ? state.parentMap.get(current.node.path) : current.parentPath
        if (parentPath && state.treeMap.has(parentPath)) selectDir(parentPath, { focus: true })
      }
      return
    }
    if (event.key === 'Enter') {
      event.preventDefault()
      selectEntry(current, { focus: true })
      return
    }
    if (event.key === ' ') {
      event.preventDefault()
      if (current.type === 'dir') toggleTreeNode(current.node.path)
    }
  }

  function renderPathbar() {
    if (!ui.pathbar) return
    const rootNode = state.scan?.tree
    if (!rootNode) {
      ui.pathbar.hidden = true
      return
    }
    ui.pathbar.hidden = false
    if (ui.pathText) {
      ui.pathText.replaceChildren()
      const segments = state.currentPath.split('/').filter(Boolean)
      let accum = ''
      segments.forEach((segment, index) => {
        accum += `/${segment}`
        if (index > 0) ui.pathText.append(el('span', 'storage-crumb-sep', '/'))
        if (state.treeMap.has(accum)) {
          const crumb = el('button', `storage-crumb${accum === state.currentPath ? ' is-current' : ''}`, segment)
          crumb.type = 'button'
          crumb.dataset.storageCrumb = accum
          ui.pathText.append(crumb)
        } else {
          ui.pathText.append(el('span', 'storage-crumb-plain', segment))
        }
      })
    }
    if (ui.upButton) {
      const parent = state.parentMap.get(state.currentPath) || null
      ui.upButton.disabled = !parent || state.busy
      ui.upButton.hidden = !parent
    }
  }

  function renderHeaderAndActions() {
    const scan = state.scan
    const rootNode = scan?.tree
    const node = currentNodeSafe()
    if (ui.treemapSummary) {
      if (node) {
        ui.treemapSummary.textContent = `${node.path} · 大小 ${formatBytes(node.bytes)} · 占用 ${formatBytes(nodeAllocated(node))} · ${formatCount(node.files)} 个文件`
      } else ui.treemapSummary.textContent = ''
    }
    if (ui.treemapLegend) {
      ui.treemapLegend.replaceChildren()
      for (const type of TYPE_ORDER) {
        const item = el('span', 'storage-legend-item')
        const dot = el('span', 'storage-legend-dot')
        dot.style.background = TYPE_COLORS[type]
        item.append(dot, el('span', '', TYPE_LABELS[type]))
        ui.treemapLegend.append(item)
      }
    }
    if (ui.statusTotal && scan && rootNode) {
      ui.statusTotal.textContent = `总计: ${formatBytes(scan.totalBytes)} · 占用 ${formatBytes(scan.allocatedBytes ?? scan.totalBytes)} · ${formatCount(scan.fileCount)} 个文件 · ${formatCount(scan.dirCount)} 个文件夹`
    }
    if (ui.statusSelection) {
      const target = state.selected
      if (target && target.path) {
        ui.statusSelection.textContent = `已选: ${target.kind === 'dir' ? '目录' : '文件'} · ${target.name} · ${formatBytes(target.size)} · 占用 ${formatBytes(target.allocatedBytes)}`
      } else ui.statusSelection.textContent = ''
    }
    if (ui.updated) {
      if (state.busy) ui.updated.textContent = '正在分析目录…'
      else if (scan) ui.updated.textContent = `上次分析 ${formatTime(scan.scannedAt)} · 耗时 ${formatDuration(scan.durationMs)}`
      else if (state.overview?.rootsError) ui.updated.textContent = '目录列表读取失败'
      else ui.updated.textContent = '尚未分析'
    }
    const hasTarget = Boolean(state.selected?.path)
    if (ui.actionsButton) ui.actionsButton.disabled = !hasTarget || state.busy
    if (ui.chartStyleButton) {
      const style = CHART_STYLES.find(item => item.id === state.chartStyle) || CHART_STYLES[0]
      ui.chartStyleButton.textContent = `${style.label} ▾`
      ui.chartStyleButton.disabled = !rootNode || state.busy
    }
    if (ui.treeSearch) ui.treeSearch.value = state.search
    if (ui.treeSearchClear) ui.treeSearchClear.hidden = !state.search
    renderPathbar()
  }

  function currentNodeSafe() {
    return state.treeMap.get(state.currentPath) || state.scan?.tree || null
  }

  function treemapItemsFor(node) {
    const items = []
    for (const child of node.children || []) {
      if (!(Number(child.bytes) > 0)) continue
      items.push({ kind: 'dir', value: Number(child.bytes) || 0, node: child, path: child.path, name: child.name, bytes: Number(child.bytes) || 0, allocatedBytes: nodeAllocated(child), parentPath: node.path })
    }
    let directSum = 0
    for (const file of node.directTop || []) {
      directSum += Number(file.size) || 0
      if (!(Number(file.size) > 0)) continue
      items.push({ kind: 'file', value: Number(file.size) || 0, file, path: file.path, name: file.name, bytes: Number(file.size) || 0, allocatedBytes: fileAllocated(file), category: file.category || 'other', parentPath: node.path })
    }
    const remainder = Math.max(0, (Number(node.directBytes) || 0) - directSum)
    if (remainder > 0) {
      const otherCount = Math.max(0, (Number(node.directFiles) || 0) - (node.directTop || []).length)
      items.push({ kind: 'other', value: remainder, path: node.path, name: otherCount > 0 ? `其他 ${otherCount} 个文件` : '其他直接文件', bytes: remainder, allocatedBytes: remainder, category: 'other', parentPath: node.path })
    }
    const covered = items.reduce((sum, item) => sum + (Number(item.value) || 0), 0)
    const gap = Math.max(0, (Number(node.bytes) || 0) - covered)
    if (gap > 1) {
      items.push({ kind: 'other', value: gap, path: node.path, name: '未记录/其他内容', bytes: gap, allocatedBytes: gap, category: 'other', parentPath: node.path })
    }
    items.sort((left, right) => (right.value - left.value) || left.name.localeCompare(right.name))
    if (items.length > 80) {
      const head = items.slice(0, 79)
      const rest = items.slice(79)
      const restBytes = rest.reduce((sum, item) => sum + (Number(item.value) || 0), 0)
      head.push({ kind: 'other', value: restBytes, path: node.path, name: `其他 ${rest.length} 项`, bytes: restBytes, allocatedBytes: restBytes, category: 'other', parentPath: node.path })
      return head
    }
    return items
  }

  function folderColor(node) {
    return FOLDER_COLORS[hashText(node.path) % FOLDER_COLORS.length]
  }

  function intersectRect(a, b) {
    const x = Math.max(a.x, b.x)
    const y = Math.max(a.y, b.y)
    const right = Math.min(a.x + a.w, b.x + b.w)
    const bottom = Math.min(a.y + a.h, b.y + b.h)
    return { x, y, w: Math.max(0, right - x), h: Math.max(0, bottom - y) }
  }

  function drawTreemapGroup(ctx, items, rect, depth, blocks, rootTotal, currentPath) {
    if (rect.w <= 1 || rect.h <= 1 || !items.length) return
    const rects = squarify(items, rect.w, rect.h)
    for (const child of rects) {
      const r = { x: rect.x + child.x, y: rect.y + child.y, w: child.w, h: child.h }
      if (r.w <= 0.5 || r.h <= 0.5) continue
      if (child.kind === 'dir') {
        const color = folderColor(child.node)
        const deep = depth
        const headerH = (r.w >= 46 && r.h >= 20) ? (deep === 0 ? Math.min(19, Math.max(15, r.h * 0.16)) : Math.min(17, Math.max(14, r.h * 0.2))) : 0
        ctx.fillStyle = hexToRgba(color, deep === 0 ? 0.2 : 0.14)
        ctx.fillRect(r.x, r.y, r.w, r.h)
        ctx.strokeStyle = hexToRgba(color, 0.65)
        ctx.lineWidth = 1
        ctx.strokeRect(r.x + 0.5, r.y + 0.5, Math.max(0, r.w - 1), Math.max(0, r.h - 1))
        blocks.push({ ...r, kind: 'dir', path: child.path, item: child, level: deep })
        let content = { x: r.x + 2, y: r.y + 2, w: Math.max(0, r.w - 4), h: Math.max(0, r.h - 4) }
        if (headerH >= 14) {
          ctx.fillStyle = hexToRgba(color, 0.92)
          ctx.fillRect(r.x, r.y, r.w, headerH)
          ctx.save()
          ctx.beginPath()
          ctx.rect(r.x + 5, r.y, Math.max(0, r.w - 10), headerH)
          ctx.clip()
          ctx.fillStyle = '#ffffff'
          ctx.font = `600 ${deep === 0 ? 11 : 10}px system-ui, sans-serif`
          ctx.textBaseline = 'middle'
          ctx.fillText(`${child.name} (${formatBytes(child.bytes)})`, r.x + 6, r.y + headerH / 2 + 0.5)
          ctx.restore()
          content = { x: r.x + 2, y: r.y + headerH + 1, w: Math.max(0, r.w - 4), h: Math.max(0, r.h - headerH - 3) }
        }
        const nestedItems = deep < 3 && content.w >= 12 && content.h >= 12 ? treemapItemsFor(child.node) : []
        if (nestedItems.length) {
          drawTreemapGroup(ctx, nestedItems, content, deep + 1, blocks, rootTotal, currentPath)
        } else if (headerH < 14 && r.w >= 34 && r.h >= 16) {
          ctx.save()
          ctx.beginPath()
          ctx.rect(r.x + 3, r.y, Math.max(0, r.w - 6), r.h)
          ctx.clip()
          ctx.fillStyle = '#ffffff'
          ctx.font = '600 10px system-ui, sans-serif'
          ctx.textBaseline = 'top'
          ctx.fillText(child.name, r.x + 5, r.y + 4)
          ctx.restore()
        }
      } else {
        const fill = child.kind === 'file' ? (TYPE_COLORS[child.category] || TYPE_COLORS.other) : '#94a3b8'
        ctx.fillStyle = hexToRgba(fill, child.kind === 'file' ? 0.95 : 0.55)
        ctx.fillRect(r.x, r.y, r.w, r.h)
        ctx.strokeStyle = 'rgba(255,255,255,.45)'
        ctx.lineWidth = 0.5
        ctx.strokeRect(r.x + 0.25, r.y + 0.25, Math.max(0, r.w - 0.5), Math.max(0, r.h - 0.5))
        blocks.push({ ...r, kind: child.kind, path: child.path, item: child, level: depth })
        if (r.w >= 44 && r.h >= 16) {
          ctx.save()
          ctx.beginPath()
          ctx.rect(r.x + 3, r.y + 2, Math.max(0, r.w - 6), Math.max(0, r.h - 4))
          ctx.clip()
          ctx.fillStyle = 'rgba(255,255,255,.96)'
          ctx.font = '600 10px system-ui, sans-serif'
          ctx.textBaseline = 'top'
          ctx.fillText(child.name, r.x + 5, r.y + 4)
          if (r.h >= 30) {
            ctx.fillStyle = 'rgba(255,255,255,.82)'
            ctx.font = '9px system-ui, sans-serif'
            ctx.fillText(formatBytes(child.bytes), r.x + 5, r.y + 17)
          }
          ctx.restore()
        }
      }
    }
  }

  function drawSunburst(ctx, node, width, height) {
    const cx = width / 2
    const cy = height / 2
    const maxR = Math.max(40, Math.min(width, height) / 2 - 6)
    const centerR = Math.min(maxR * 0.34, Math.max(28, maxR * 0.2))
    const ringCount = 3
    const ringW = Math.max(8, (maxR - centerR) / ringCount)
    const total = Math.max(1, Number(node.bytes) || 0)
    state.treemapCenter = { cx, cy }
    ctx.beginPath()
    ctx.arc(cx, cy, centerR, 0, Math.PI * 2)
    ctx.fillStyle = '#e2e8f0'
    ctx.fill()
    ctx.strokeStyle = '#cbd5e1'
    ctx.lineWidth = 1
    ctx.stroke()
    ctx.fillStyle = '#334155'
    ctx.textAlign = 'center'
    ctx.textBaseline = 'middle'
    ctx.font = '600 11px system-ui, sans-serif'
    const centerName = node.name.length > Math.max(4, Math.floor(centerR / 7)) ? `${node.name.slice(0, Math.max(3, Math.floor(centerR / 7) - 1))}…` : node.name
    ctx.fillText(centerName, cx, cy - 6)
    ctx.fillStyle = '#64748b'
    ctx.font = '10px system-ui, sans-serif'
    ctx.fillText(formatBytes(node.bytes), cx, cy + 8)
    ctx.textAlign = 'left'
    const drawRing = (ringItems, baseAngle, spanAngle, depth, parentTotal) => {
      if (depth >= ringCount || spanAngle <= 0.0001) return
      const innerR = centerR + depth * ringW + 2
      const outerR = centerR + (depth + 1) * ringW - 2
      let angle = baseAngle
      for (const item of ringItems) {
        const itemSpan = parentTotal > 0 ? ((Number(item.value) || 0) / parentTotal) * spanAngle : 0
        if (!(itemSpan > 0)) continue
        const pad = Math.min(0.006, itemSpan * 0.06)
        const start = angle + pad
        const finish = angle + itemSpan - pad
        if (finish > start) {
          const color = item.kind === 'dir' ? folderColor(item.node) : item.kind === 'file' ? (TYPE_COLORS[item.category] || TYPE_COLORS.other) : '#94a3b8'
          ctx.beginPath()
          ctx.arc(cx, cy, outerR, start, finish)
          ctx.arc(cx, cy, innerR, finish, start, true)
          ctx.closePath()
          ctx.fillStyle = hexToRgba(color, depth === 0 ? 0.95 : 0.82 - depth * 0.12)
          ctx.fill()
          ctx.strokeStyle = 'rgba(255,255,255,.7)'
          ctx.lineWidth = 1
          ctx.stroke()
          state.treemapBlocks.push({ mode: 'sunburst', kind: item.kind, path: item.path, item, cx, cy, innerR, outerR, start, end: finish, level: depth })
          if (itemSpan >= 0.16 && ringW >= 15) {
            const mid = start + (finish - start) / 2
            const radius = (innerR + outerR) / 2
            ctx.save()
            ctx.translate(cx + Math.cos(mid) * radius, cy + Math.sin(mid) * radius)
            let rotation = mid + Math.PI / 2
            if (mid > Math.PI / 2 && mid < Math.PI * 1.5) rotation += Math.PI
            ctx.rotate(rotation)
            ctx.textAlign = 'center'
            ctx.textBaseline = 'middle'
            ctx.fillStyle = 'rgba(255,255,255,.96)'
            ctx.font = `600 ${depth === 0 ? 11 : 9}px system-ui, sans-serif`
            const label = item.name.length > 16 ? `${item.name.slice(0, 15)}…` : item.name
            ctx.fillText(label, 0, 0)
            ctx.restore()
            ctx.textAlign = 'left'
            ctx.textBaseline = 'middle'
          }
        }
        if (item.kind === 'dir' && item.node && depth + 1 < ringCount) {
          const childItems = treemapItemsFor(item.node)
          if (childItems.length) drawRing(childItems, angle, itemSpan, depth + 1, Math.max(1, Number(item.node.bytes) || 0))
        }
        angle += itemSpan
      }
    }
    drawRing(treemapItemsFor(node), -Math.PI / 2, Math.PI * 2, 0, total)
  }

  function drawBars(ctx, node, width, height) {
    const items = treemapItemsFor(node)
    if (!items.length) return
    const maxRows = Math.max(1, Math.floor((height - 8) / 20))
    let rows = items
    if (items.length > maxRows) {
      const head = items.slice(0, Math.max(1, maxRows - 1))
      const rest = items.slice(Math.max(1, maxRows - 1))
      const restBytes = rest.reduce((sum, item) => sum + (Number(item.value) || 0), 0)
      rows = [...head, { kind: 'other', value: restBytes, path: node.path, name: `其他 ${rest.length} 项`, bytes: restBytes, allocatedBytes: restBytes, category: 'other', parentPath: node.path }]
    }
    const maxVal = Math.max(1, ...rows.map(item => Number(item.value) || 0))
    const rowH = Math.min(30, Math.max(16, (height - 8) / rows.length))
    const labelW = Math.min(190, Math.max(76, width * 0.26))
    const sizeW = 76
    const barX = labelW + 10
    const barW = Math.max(24, width - barX - sizeW - 8)
    let y = 4
    rows.forEach((item, index) => {
      if (y + rowH > height + 2) return
      const color = item.kind === 'dir' ? folderColor(item.node) : item.kind === 'file' ? (TYPE_COLORS[item.category] || TYPE_COLORS.other) : '#94a3b8'
      ctx.fillStyle = index % 2 === 0 ? '#ffffff' : '#f8fafc'
      ctx.fillRect(0, y, width, rowH - 2)
      ctx.save()
      ctx.beginPath()
      ctx.rect(6, y, Math.max(0, labelW - 10), rowH - 2)
      ctx.clip()
      ctx.fillStyle = '#1e293b'
      ctx.font = '600 11px system-ui, sans-serif'
      ctx.textBaseline = 'middle'
      ctx.textAlign = 'left'
      ctx.fillText(item.name, 8, y + (rowH - 2) / 2)
      ctx.restore()
      const trackH = Math.max(5, rowH - 11)
      const trackY = y + (rowH - 2 - trackH) / 2
      ctx.fillStyle = '#eef2f7'
      ctx.fillRect(barX, trackY, barW, trackH)
      const fillW = Math.max(2, ((Number(item.value) || 0) / maxVal) * barW)
      ctx.fillStyle = hexToRgba(color, 0.88)
      ctx.fillRect(barX, trackY, fillW, trackH)
      ctx.fillStyle = '#475569'
      ctx.font = '10px system-ui, sans-serif'
      ctx.textAlign = 'right'
      ctx.textBaseline = 'middle'
      ctx.fillText(formatBytes(item.bytes), width - 6, y + (rowH - 2) / 2)
      ctx.textAlign = 'left'
      state.treemapBlocks.push({ mode: 'bars', kind: item.kind, path: item.path, item, x: 0, y, w: width, h: rowH - 2 })
      y += rowH
    })
  }

  function highlightSelectedBlock(ctx) {
    if (!state.selected?.path) return
    const matches = state.treemapBlocks.filter(block => block.path === state.selected.path)
    const block = matches[matches.length - 1]
    if (!block) return
    if (block.mode === 'sunburst') {
      ctx.beginPath()
      ctx.arc(block.cx, block.cy, Math.max(block.innerR + 1, block.outerR - 1), block.start, block.end)
      ctx.arc(block.cx, block.cy, block.innerR + 1, block.end, block.start, true)
      ctx.closePath()
      ctx.strokeStyle = '#ffffff'
      ctx.lineWidth = 2.5
      ctx.stroke()
      ctx.strokeStyle = 'rgba(15,23,42,.8)'
      ctx.lineWidth = 1
      ctx.stroke()
      return
    }
    ctx.strokeStyle = '#ffffff'
    ctx.lineWidth = 2
    ctx.strokeRect(block.x + 1, block.y + 1, Math.max(0, block.w - 2), Math.max(0, block.h - 2))
    ctx.strokeStyle = 'rgba(15,23,42,.75)'
    ctx.lineWidth = 1
    ctx.strokeRect(block.x + 2.5, block.y + 2.5, Math.max(0, block.w - 5), Math.max(0, block.h - 5))
  }

  function drawTreemap() {
    const canvas = ui.canvas
    state.treemapBlocks = []
    state.treemapCenter = null
    if (!canvas) return
    const width = canvas.clientWidth
    const height = canvas.clientHeight
    if (!width || !height) return
    const dpr = window.devicePixelRatio || 1
    canvas.width = Math.round(width * dpr)
    canvas.height = Math.round(height * dpr)
    const ctx = canvas.getContext('2d')
    if (!ctx) return
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    ctx.clearRect(0, 0, width, height)
    state.treemapSize = { w: width, h: height }
    const node = currentNodeSafe()
    if (!node) {
      ctx.fillStyle = '#94a3b8'
      ctx.font = '13px system-ui, sans-serif'
      ctx.fillText('暂无数据', 12, 24)
      return
    }
    const items = treemapItemsFor(node)
    const total = items.reduce((sum, item) => sum + item.value, 0)
    if (!items.length || total <= 0) {
      ctx.fillStyle = '#94a3b8'
      ctx.font = '13px system-ui, sans-serif'
      ctx.fillText('该目录没有已记录的直接内容', 12, 24)
      return
    }
    if (state.chartStyle === 'sunburst') drawSunburst(ctx, node, width, height)
    else if (state.chartStyle === 'bars') drawBars(ctx, node, width, height)
    else drawTreemapGroup(ctx, items, { x: 0, y: 0, w: width, h: height }, 0, state.treemapBlocks, Number(node.bytes) || 0, node.path)
    highlightSelectedBlock(ctx)
  }

  function renderTreemap() {
    drawTreemap()
    renderHeaderAndActions()
  }

  function blockAt(clientX, clientY) {
    const canvas = ui.canvas
    if (!canvas || !state.treemapSize.w) return null
    const rect = canvas.getBoundingClientRect()
    if (!rect.width || !rect.height) return null
    const x = ((clientX - rect.left) / rect.width) * state.treemapSize.w
    const y = ((clientY - rect.top) / rect.height) * state.treemapSize.h
    if (state.chartStyle === 'sunburst') {
      const center = state.treemapCenter
      if (!center) return null
      const dx = x - center.cx
      const dy = y - center.cy
      const radius = Math.hypot(dx, dy)
      const angle = Math.atan2(dy, dx)
      for (let i = state.treemapBlocks.length - 1; i >= 0; i--) {
        const block = state.treemapBlocks[i]
        if (block.mode !== 'sunburst') continue
        if (radius < block.innerR || radius > block.outerR) continue
        let a = angle
        while (a < block.start) a += Math.PI * 2
        while (a >= block.start + Math.PI * 2) a -= Math.PI * 2
        if (a >= block.start && a <= block.end) return block
      }
      return null
    }
    for (let i = state.treemapBlocks.length - 1; i >= 0; i--) {
      const block = state.treemapBlocks[i]
      if (block.mode === 'sunburst') continue
      if (x >= block.x && x <= block.x + block.w && y >= block.y && y <= block.y + block.h) return block
    }
    return null
  }

  function updateTreemapTip(event, block) {
    if (!ui.tip) return
    if (!block) {
      ui.tip.hidden = true
      return
    }
    const node = currentNodeSafe()
    const total = Number(node?.bytes) || 0
    const item = block.item
    const pct = total > 0 ? ((Number(item.bytes) || 0) / total * 100).toFixed(1) : '0.0'
    if (block.kind === 'dir') {
      ui.tip.textContent = `目录 · ${item.name} · 大小 ${formatBytes(item.bytes)} · 占用 ${formatBytes(item.allocatedBytes)} · ${formatCount(item.node.files)} 个文件 · ${formatCount(item.node.dirs)} 个文件夹 · ${pct}% · ${item.path}`
    } else if (block.kind === 'file') {
      ui.tip.textContent = `文件 · ${item.name} · ${formatBytes(item.bytes)} · 占用 ${formatBytes(item.allocatedBytes)} · ${pct}% · ${item.path}`
    } else {
      ui.tip.textContent = `其他直接文件 · ${formatBytes(item.bytes)} · ${pct}% · ${item.path}`
    }
    ui.tip.hidden = false
    const wrap = ui.canvas.parentElement
    if (wrap) {
      const wrapRect = wrap.getBoundingClientRect()
      const x = Math.min(wrapRect.width - 140, Math.max(8, event.clientX - wrapRect.left + 12))
      const y = Math.min(wrapRect.height - 46, Math.max(4, event.clientY - wrapRect.top - 30))
      ui.tip.style.left = `${x}px`
      ui.tip.style.top = `${y}px`
    }
  }

  function renderWarnings() {
    if (!ui.warnings) return
    const scan = state.scan
    if (!scan) {
      ui.warnings.hidden = true
      return
    }
    const notes = []
    if (state.localMutationNote) notes.push(state.localMutationNote)
    if (scan.truncated) notes.push('扫描结果不完整（超时/取消/达到限制）')
    for (const warning of scan.warnings || []) if (!notes.includes(warning)) notes.push(warning)
    for (const error of scan.errors || []) notes.push(`无法读取 ${error.path}：${error.error}`)
    if (scan.treeTruncated) notes.push('目录数量超过展开上限，较深目录已合并统计')
    const hasUnrecorded = [...state.treeMap.values()].some(node => hasUnrecordedContent(node) && !(node.children || []).length)
    if (hasUnrecorded) notes.push('部分目录缺少下级明细（旧版快照或超过上限），标注“未记录”不代表空目录')
    ui.warnings.textContent = notes.join('；')
    ui.warnings.hidden = !notes.length
  }

  function renderShell() {
    renderRootSelect()
    const scan = state.scan
    const rootNode = scan?.tree
    const hasScan = Boolean(scan && rootNode)
    if (ui.empty) {
      ui.empty.hidden = hasScan
      if (!hasScan) {
        const title = ui.empty.querySelector('h3')
        const copy = ui.empty.querySelector('p')
        if (!state.roots.length) {
          if (title) title.textContent = state.overview?.rootsRefreshing ? '正在读取可分析目录…' : '未发现可分析的共享文件夹或存储空间'
          if (copy) copy.textContent = state.overview?.rootsError || '请确认飞牛共享文件夹或本地存储空间存在，然后重试。'
        } else if (state.busy) {
          if (title) title.textContent = '正在分析目录…'
          if (copy) copy.textContent = '已扫描进度显示在上方，可随时取消；完成后会生成目录表格与 Treemap。'
        } else {
          if (title) title.textContent = '选择共享文件夹或存储空间开始分析'
          if (copy) copy.textContent = '一次快速扫描后以目录表格和 Treemap 查看每个目录的大小、占用、文件数与文件夹数。'
        }
      }
    }
    if (ui.result) ui.result.hidden = !hasScan
    if (ui.error) {
      ui.error.textContent = state.error || ''
      ui.error.hidden = !state.error
    }
    if (ui.scanButton) {
      ui.scanButton.disabled = !state.roots.length || state.busy
      ui.scanButton.textContent = state.busy ? '分析中…' : (state.scan ? '重新分析' : '开始分析')
    }
    if (ui.treeCollapse) ui.treeCollapse.disabled = !hasScan || state.busy
    if (ui.treeSearch) ui.treeSearch.disabled = !hasScan || state.busy
    renderProgress()
  }

  function renderAll() {
    renderShell()
    if (state.scan?.tree) {
      renderTree()
      renderWarnings()
      renderTreemap()
    } else {
      renderHeaderAndActions()
    }
  }

  function stopProgressPoll() {
    if (state.progressTimer) {
      clearInterval(state.progressTimer)
      state.progressTimer = null
    }
  }

  function startProgressPoll() {
    stopProgressPoll()
    const poll = async () => {
      if (!state.busy) return
      try {
        const data = await api('api/storage/progress')
        if (data?.progress) state.progress = data.progress
        renderProgress()
      } catch {}
    }
    void poll()
    state.progressTimer = setInterval(() => { void poll() }, 400)
  }

  async function loadOverview() {
    try {
      const data = await api('api/storage/overview')
      state.overview = data
      state.roots = data.roots || []
      state.loaded = true
      if (data.lastScan && !state.scan) {
        state.scan = data.lastScan
        state.currentPath = data.lastScan.tree?.path || data.lastScan.path || ''
        buildTreeIndex(state.scan, { resetExpanded: true })
        const node = state.treeMap.get(state.currentPath)
        if (node) {
          state.selected = { path: node.path, kind: 'dir', name: node.name, size: Number(node.bytes) || 0, allocatedBytes: nodeAllocated(node) }
          state.activeRowPath = node.path
        }
      }
      if (!state.roots.length && data.rootsError) state.error = `读取目录列表失败：${data.rootsError}`
      renderAll()
      onChange()
    } catch (error) {
      state.error = error.message || '读取存储分析数据失败'
      renderShell()
    }
  }

  async function scan(target) {
    const destination = target || state.scan?.path || state.currentPath || state.roots[0]?.path
    if (!destination || state.busy) return
    state.busy = true
    state.cancelling = false
    state.error = ''
    state.progress = null
    state.localMutationNote = ''
    renderShell()
    startProgressPoll()
    try {
      const data = await api('api/storage/scan', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-requested-with': 'fetch' },
        body: JSON.stringify({ path: destination }),
      })
      state.scan = data
      state.search = ''
      state.searchBaseExpanded = null
      if (ui.treeSearch) ui.treeSearch.value = ''
      state.treeBatch = new Map()
      state.currentPath = data.tree?.path || data.path || ''
      state.selected = { path: state.currentPath, kind: 'dir', name: data.tree?.name || data.name || basename(state.currentPath), size: Number(data.totalBytes) || 0, allocatedBytes: Number(data.allocatedBytes) || 0 }
      state.activeRowPath = state.currentPath
      buildTreeIndex(data, { resetExpanded: true })
      state.error = ''
    } catch (error) {
      const message = error.message || '目录分析失败'
      state.error = message.includes('取消') ? '已取消扫描' : message
    } finally {
      state.busy = false
      state.cancelling = false
      stopProgressPoll()
      state.progress = null
      renderAll()
      onChange()
    }
  }

  async function cancelScan() {
    if (!state.busy || state.cancelling) return
    state.cancelling = true
    renderProgress()
    try {
      await api('api/storage/cancel', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-requested-with': 'fetch' },
        body: '{}',
      })
    } catch (error) {
      showToast(error.message || '取消失败')
      state.cancelling = false
      renderProgress()
    }
  }

  function removePathLocally(targetPath, kind) {
    const scan = state.scan
    if (!scan?.tree) return
    let removedBytes = 0
    let removedAllocated = 0
    let removedFiles = 0
    let removedDirs = 0
    if (kind === 'dir') {
      const node = state.treeMap.get(targetPath)
      const parentPath = state.parentMap.get(targetPath)
      const parent = parentPath ? state.treeMap.get(parentPath) : null
      if (node && parent) {
        removedBytes = Number(node.bytes) || 0
        removedAllocated = nodeAllocated(node)
        removedFiles = Number(node.files) || 0
        removedDirs = 1 + (Number(node.dirs) || 0)
        parent.children = (parent.children || []).filter(child => child.path !== targetPath)
        let cursor = parent
        while (cursor) {
          cursor.bytes = Math.max(0, (Number(cursor.bytes) || 0) - removedBytes)
          if (Number.isFinite(Number(cursor.allocatedBytes))) cursor.allocatedBytes = Math.max(0, (Number(cursor.allocatedBytes) || 0) - removedAllocated)
          cursor.files = Math.max(0, (Number(cursor.files) || 0) - removedFiles)
          const parentOfCursor = state.parentMap.get(cursor.path)
          cursor = parentOfCursor ? state.treeMap.get(parentOfCursor) : null
        }
      }
    } else {
      const info = state.fileMap.get(targetPath)
      const node = info ? state.treeMap.get(info.parentPath) : null
      if (node) {
        const index = (node.directTop || []).findIndex(file => file.path === targetPath)
        const file = index >= 0 ? node.directTop[index] : info?.file
        removedBytes = Number(file?.size) || 0
        removedAllocated = fileAllocated(file)
        removedFiles = 1
        if (index >= 0) node.directTop.splice(index, 1)
        node.directBytes = Math.max(0, (Number(node.directBytes) || 0) - removedBytes)
        if (Number.isFinite(Number(node.directAllocatedBytes))) node.directAllocatedBytes = Math.max(0, (Number(node.directAllocatedBytes) || 0) - removedAllocated)
        node.directFiles = Math.max(0, (Number(node.directFiles) || 0) - 1)
        let cursor = node
        while (cursor) {
          cursor.bytes = Math.max(0, (Number(cursor.bytes) || 0) - removedBytes)
          if (Number.isFinite(Number(cursor.allocatedBytes))) cursor.allocatedBytes = Math.max(0, (Number(cursor.allocatedBytes) || 0) - removedAllocated)
          cursor.files = Math.max(0, (Number(cursor.files) || 0) - removedFiles)
          const parentOfCursor = state.parentMap.get(cursor.path)
          cursor = parentOfCursor ? state.treeMap.get(parentOfCursor) : null
        }
      }
    }
    scan.totalBytes = Math.max(0, (Number(scan.totalBytes) || 0) - removedBytes)
    if (Number.isFinite(Number(scan.allocatedBytes))) scan.allocatedBytes = Math.max(0, (Number(scan.allocatedBytes) || 0) - removedAllocated)
    scan.fileCount = Math.max(0, (Number(scan.fileCount) || 0) - removedFiles)
    scan.dirCount = Math.max(0, (Number(scan.dirCount) || 0) - removedDirs)
    if (scan.tree) {
      scan.children = (scan.tree.children || []).slice(0, 50).map(child => ({
        name: child.name,
        path: child.path,
        bytes: child.bytes,
        files: child.files,
        dirs: child.dirs,
      }))
      scan.childrenTotal = (scan.tree.children || []).length
    }
    const rootNode = scan.tree
    if (kind === 'dir' && state.currentPath === targetPath) state.currentPath = state.parentMap.get(targetPath) || rootNode.path
    if (kind === 'file' && state.currentPath === dirnameOf(targetPath)) state.currentPath = state.currentPath
    buildTreeIndex(scan, { resetExpanded: false })
    if (!state.treeMap.has(state.currentPath)) state.currentPath = rootNode.path
    revealAncestors(state.currentPath)
    state.search = ''
    if (ui.treeSearch) ui.treeSearch.value = ''
    state.searchBaseExpanded = null
    const fallback = state.currentPath
    const node = state.treeMap.get(fallback)
    if (node) {
      state.selected = { path: node.path, kind: 'dir', name: node.name, size: Number(node.bytes) || 0, allocatedBytes: nodeAllocated(node) }
      state.activeRowPath = node.path
    } else {
      state.selected = { path: rootNode.path, kind: 'dir', name: rootNode.name, size: Number(rootNode.bytes) || 0, allocatedBytes: nodeAllocated(rootNode) }
    }
  }

  function openDeleteDialog(target) {
    if (!target || state.busy || state.dialogBusy) return
    state.dialogTarget = target
    if (ui.deleteError) { ui.deleteError.hidden = true; ui.deleteError.textContent = '' }
    if (ui.deleteInput) ui.deleteInput.value = ''
    if (ui.deleteSubmit) ui.deleteSubmit.disabled = true
    if (ui.deleteInfo) {
      ui.deleteInfo.textContent = `${target.kind === 'dir' ? '目录（含其中全部内容）' : '文件'}：${target.path} · ${formatBytes(target.size)}`
    }
    ui.deleteDialog?.showModal()
    ui.deleteInput?.focus()
  }

  function closeDeleteDialog() {
    state.dialogTarget = null
    ui.deleteDialog?.close()
  }

  function openMoveDialog(target) {
    if (!target || state.busy || state.dialogBusy) return
    state.moveTarget = target
    if (ui.moveError) { ui.moveError.hidden = true; ui.moveError.textContent = '' }
    if (ui.moveSource) {
      ui.moveSource.textContent = `${target.kind === 'dir' ? '目录' : '文件'}：${target.path} · ${formatBytes(target.size)}`
    }
    if (ui.moveDest) {
      ui.moveDest.replaceChildren()
      const options = []
      for (const rootItem of state.roots) options.push({ path: rootItem.path, label: `${rootItem.kind === 'mount' ? '存储空间' : '共享文件夹'} · ${rootItem.path}` })
      const dirPaths = [...state.treeMap.keys()].sort()
      for (const pathValue of dirPaths) {
        if (target.kind === 'dir' && (pathValue === target.path || pathValue.startsWith(`${target.path}/`))) continue
        if (!options.some(item => item.path === pathValue)) options.push({ path: pathValue, label: `目录 · ${pathValue}` })
      }
      for (const item of options) {
        const option = el('option', '', item.label)
        option.value = item.path
        ui.moveDest.append(option)
      }
      if (ui.moveDest.options.length) ui.moveDest.selectedIndex = 0
    }
    ui.moveDialog?.showModal()
  }

  function closeMoveDialog() {
    state.moveTarget = null
    ui.moveDialog?.close()
  }

  async function submitDelete() {
    const target = state.dialogTarget
    if (!target || state.dialogBusy) return
    const confirmText = ui.deleteInput?.value.trim() || ''
    if (confirmText !== '确认删除') return
    state.dialogBusy = true
    if (ui.deleteSubmit) ui.deleteSubmit.disabled = true
    if (ui.deleteError) ui.deleteError.hidden = true
    try {
      await api('api/storage/delete', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-requested-with': 'fetch' },
        body: JSON.stringify({ path: target.path, confirm: confirmText }),
      })
      state.dialogBusy = false
      closeDeleteDialog()
      removePathLocally(target.path, target.kind)
      state.localMutationNote = `已删除 ${target.path}；统计已从当前视图移除，重新扫描可刷新完整统计`
      renderAll()
      onChange()
      showToast('已删除')
    } catch (error) {
      state.dialogBusy = false
      if (ui.deleteError) {
        ui.deleteError.textContent = error.message || '删除失败'
        ui.deleteError.hidden = false
      }
      if (ui.deleteSubmit) ui.deleteSubmit.disabled = false
    }
  }

  async function submitMove() {
    const target = state.moveTarget
    if (!target || state.dialogBusy) return
    const destination = ui.moveDest?.value || ''
    if (!destination) {
      if (ui.moveError) { ui.moveError.textContent = '请选择目标目录'; ui.moveError.hidden = false }
      return
    }
    state.dialogBusy = true
    if (ui.moveSubmit) ui.moveSubmit.disabled = true
    if (ui.moveError) ui.moveError.hidden = true
    try {
      const result = await api('api/storage/move', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-requested-with': 'fetch' },
        body: JSON.stringify({ path: target.path, destination }),
      })
      state.dialogBusy = false
      closeMoveDialog()
      removePathLocally(target.path, target.kind)
      state.localMutationNote = `已移动到 ${result?.to || destination}；当前视图已移除原位置，重新扫描可查看目标位置`
      renderAll()
      onChange()
      showToast('已移动')
    } catch (error) {
      state.dialogBusy = false
      if (ui.moveError) {
        ui.moveError.textContent = error.message || '移动失败'
        ui.moveError.hidden = false
      }
      if (ui.moveSubmit) ui.moveSubmit.disabled = false
    }
  }

  function closeContextMenu() {
    if (!ui.contextMenu) return
    ui.contextMenu.hidden = true
    ui.contextMenu.replaceChildren()
    state.menuTarget = null
  }

  function menuItem(text, action, { disabled = false, danger = false, checked = null } = {}) {
    const button = el('button', `storage-context-menu-item${danger ? ' is-danger' : ''}${checked ? ' is-checked' : ''}`)
    button.type = 'button'
    button.dataset.storageMenuAction = action
    if (checked === null) button.setAttribute('role', 'menuitem')
    else {
      button.setAttribute('role', 'menuitemradio')
      button.setAttribute('aria-checked', checked ? 'true' : 'false')
      button.append(el('span', 'storage-menu-check', checked ? '✓' : ''))
    }
    button.append(el('span', 'storage-menu-text', text))
    if (disabled) button.disabled = true
    return button
  }

  function showContextMenu({ x, y, target = null, includeActions = true, includeStyles = false }) {
    if (!ui.contextMenu) return
    closeContextMenu()
    state.menuTarget = target
    const menu = ui.contextMenu
    const rootNode = state.scan?.tree
    const isRootTarget = Boolean(target?.path && rootNode && target.path === rootNode.path)
    if (includeActions && target) {
      menu.append(menuItem('复制完整地址', 'copy'))
      menu.append(menuItem('移动到…', 'move', { disabled: isRootTarget || state.busy }))
      menu.append(menuItem('删除…', 'delete', { disabled: isRootTarget || state.busy, danger: true }))
      if (target.kind === 'dir' && state.treeMap.has(target.path)) {
        menu.append(el('div', 'storage-context-menu-sep'))
        menu.append(menuItem(state.expanded.has(target.path) ? '收起目录' : '展开目录', 'toggle'))
      }
      if (includeStyles) menu.append(el('div', 'storage-context-menu-sep'))
    }
    if (includeStyles) {
      menu.append(el('div', 'storage-context-menu-label', '可视化样式（右键切换）'))
      for (const style of CHART_STYLES) {
        menu.append(menuItem(style.label, `style:${style.id}`, { checked: state.chartStyle === style.id }))
      }
      if (!target) menu.append(el('div', 'storage-context-menu-hint', '右键目录/文件可同时执行清理操作'))
    }
    if (!menu.children.length) return
    menu.hidden = false
    menu.style.left = '0px'
    menu.style.top = '0px'
    const rect = menu.getBoundingClientRect()
    const maxX = Math.max(8, window.innerWidth - rect.width - 8)
    const maxY = Math.max(8, window.innerHeight - rect.height - 8)
    menu.style.left = `${Math.max(8, Math.min(maxX, x))}px`
    menu.style.top = `${Math.max(8, Math.min(maxY, y))}px`
  }

  function handleMenuAction(action) {
    const target = state.menuTarget
    if (action === 'copy') {
      closeContextMenu()
      if (target) void copyText(target.path)
      return
    }
    if (action === 'move') {
      closeContextMenu()
      if (target) openMoveDialog(target)
      return
    }
    if (action === 'delete') {
      closeContextMenu()
      if (target) openDeleteDialog(target)
      return
    }
    if (action === 'toggle') {
      closeContextMenu()
      if (target?.kind === 'dir') toggleTreeNode(target.path)
      return
    }
    if (action.startsWith('style:')) {
      const styleId = action.slice('style:'.length)
      if (CHART_STYLES.some(item => item.id === styleId)) {
        state.chartStyle = styleId
        saveChartStyle(styleId)
        closeContextMenu()
        drawTreemap()
        renderHeaderAndActions()
      }
    }
  }

  function selectTreeTarget(row) {
    const pathValue = row.dataset.storageTreePath
    if (row.dataset.storageTreeKind === 'file') {
      const info = state.fileMap.get(pathValue)
      if (!info) return null
      selectFile(info.file, info.parentPath)
      return state.selected
    }
    selectDir(pathValue)
    return state.selected
  }

  function selectChartTarget(block, { reveal = false } = {}) {
    if (!block) return null
    if (block.kind === 'dir') {
      selectDir(block.path, { reveal })
      return state.selected
    }
    if (block.kind === 'file') {
      const info = state.fileMap.get(block.path)
      if (info) {
        selectFile(info.file, info.parentPath, { reveal })
        return state.selected
      }
    }
    return null
  }

  function bindLongPress(element, handler) {
    if (!element) return
    let timer = null
    let startX = 0
    let startY = 0
    const clear = () => {
      if (timer) {
        clearTimeout(timer)
        timer = null
      }
    }
    element.addEventListener('pointerdown', event => {
      if (event.pointerType === 'mouse') return
      clear()
      startX = event.clientX
      startY = event.clientY
      timer = setTimeout(() => {
        timer = null
        state.suppressClickUntil = Date.now() + 700
        handler(event)
      }, 550)
    })
    element.addEventListener('pointermove', event => {
      if (timer && (Math.abs(event.clientX - startX) > 10 || Math.abs(event.clientY - startY) > 10)) clear()
    })
    element.addEventListener('pointerup', clear)
    element.addEventListener('pointercancel', clear)
    element.addEventListener('pointerleave', clear)
  }

  function bindEvents() {
    state.chartStyle = loadChartStyle()
    ui.rootSelect?.addEventListener('change', () => {
      const target = ui.rootSelect.value
      if (!target) return
      state.error = ''
      state.localMutationNote = ''
      state.search = ''
      state.searchBaseExpanded = null
      if (ui.treeSearch) ui.treeSearch.value = ''
      state.treeBatch = new Map()
      const lastScan = state.overview?.lastScan
      if (lastScan && (lastScan.path === target || lastScan.path.startsWith(`${target}/`))) {
        state.scan = lastScan
        state.currentPath = lastScan.tree?.path || lastScan.path
        buildTreeIndex(lastScan, { resetExpanded: true })
        const node = state.treeMap.get(state.currentPath)
        if (node) state.selected = { path: node.path, kind: 'dir', name: node.name, size: Number(node.bytes) || 0, allocatedBytes: nodeAllocated(node) }
      } else {
        state.scan = null
        state.currentPath = target
        state.treeMap = new Map()
        state.parentMap = new Map()
        state.fileMap = new Map()
        state.expanded = new Set()
        state.selected = { path: '', kind: 'dir', name: '', size: 0, allocatedBytes: 0 }
      }
      renderAll()
      onChange()
    })
    ui.scanButton?.addEventListener('click', () => { void scan() })
    ui.cancelButton?.addEventListener('click', () => { void cancelScan() })
    ui.treeSearch?.addEventListener('input', handleTreeSearchInput)
    ui.treeSearchClear?.addEventListener('click', clearTreeSearch)
    ui.treeCollapse?.addEventListener('click', collapseAllTree)
    ui.tree?.addEventListener('keydown', handleTreeKeydown)
    ui.tree?.addEventListener('contextmenu', event => {
      const row = event.target.closest('.storage-tree-row')
      if (!row) return
      event.preventDefault()
      const target = selectTreeTarget(row)
      if (target) showContextMenu({ x: event.clientX, y: event.clientY, target, includeActions: true, includeStyles: false })
    })
    ui.tree?.addEventListener('click', event => {
      if (Date.now() < state.suppressClickUntil) return
      const toggle = event.target.closest('[data-storage-tree-toggle]')
      if (toggle) {
        event.stopPropagation()
        toggleTreeNode(toggle.dataset.storageTreeToggle)
        return
      }
      const more = event.target.closest('[data-storage-tree-more]')
      if (more) {
        const pathValue = more.dataset.storageTreeMore
        state.treeBatch.set(pathValue, (state.treeBatch.get(pathValue) || TREE_PAGE_SIZE) + TREE_PAGE_SIZE)
        renderTree()
        return
      }
      const row = event.target.closest('.storage-tree-row')
      if (!row) return
      const pathValue = row.dataset.storageTreePath
      if (row.dataset.storageTreeKind === 'file') {
        const info = state.fileMap.get(pathValue)
        if (info) selectFile(info.file, info.parentPath)
      } else {
        selectDir(pathValue)
      }
    })
    ui.tree?.addEventListener('dblclick', event => {
      if (event.target.closest('[data-storage-tree-toggle]')) return
      const row = event.target.closest('.storage-tree-row')
      if (!row || row.dataset.storageTreeKind !== 'dir') return
      toggleTreeNode(row.dataset.storageTreePath)
    })
    ui.canvas?.addEventListener('pointermove', event => {
      const block = blockAt(event.clientX, event.clientY)
      state.hoverBlock = block ? { path: block.path, kind: block.kind } : null
      updateTreemapTip(event, block)
      ui.canvas.style.cursor = block && (block.kind === 'dir' || block.kind === 'file') ? 'pointer' : 'default'
    })
    ui.canvas?.addEventListener('pointerleave', () => {
      state.hoverBlock = null
      updateTreemapTip(null, null)
    })
    ui.canvas?.addEventListener('contextmenu', event => {
      event.preventDefault()
      const block = blockAt(event.clientX, event.clientY)
      let target = null
      if (block) target = selectChartTarget(block, { reveal: true })
      showContextMenu({ x: event.clientX, y: event.clientY, target, includeActions: Boolean(target), includeStyles: true })
    })
    ui.canvas?.addEventListener('click', event => {
      if (Date.now() < state.suppressClickUntil) return
      const block = blockAt(event.clientX, event.clientY)
      if (!block) return
      if (block.kind === 'dir') selectDir(block.path, { reveal: true })
      else if (block.kind === 'file') {
        const info = state.fileMap.get(block.path)
        if (info) selectFile(info.file, info.parentPath, { reveal: true })
      }
    })
    const view = $('#view-storage')
    view?.addEventListener('click', event => {
      const crumb = event.target.closest('[data-storage-crumb]')
      if (crumb) {
        selectDir(crumb.dataset.storageCrumb, { reveal: true })
      }
    })
    ui.upButton?.addEventListener('click', () => {
      const parent = state.parentMap.get(state.currentPath)
      if (parent) selectDir(parent)
    })
    ui.actionsButton?.addEventListener('click', () => {
      if (!state.selected?.path) return
      const rect = ui.actionsButton.getBoundingClientRect()
      showContextMenu({ x: rect.left, y: rect.bottom + 4, target: state.selected, includeActions: true, includeStyles: false })
    })
    ui.chartStyleButton?.addEventListener('click', () => {
      const rect = ui.chartStyleButton.getBoundingClientRect()
      showContextMenu({ x: rect.left, y: rect.bottom + 4, target: null, includeActions: false, includeStyles: true })
    })
    ui.contextMenu?.addEventListener('click', event => {
      const button = event.target.closest('[data-storage-menu-action]')
      if (!button || button.disabled) return
      handleMenuAction(button.dataset.storageMenuAction)
    })
    document.addEventListener('pointerdown', event => {
      if (ui.contextMenu && !ui.contextMenu.hidden && !ui.contextMenu.contains(event.target)) closeContextMenu()
    }, true)
    document.addEventListener('keydown', event => {
      if (event.key === 'Escape' && ui.contextMenu && !ui.contextMenu.hidden) closeContextMenu()
    })
    bindLongPress(ui.tree, event => {
      const row = event.target.closest?.('.storage-tree-row')
      if (!row) return
      const target = selectTreeTarget(row)
      if (target) showContextMenu({ x: event.clientX, y: event.clientY, target, includeActions: true, includeStyles: false })
    })
    bindLongPress(ui.canvas, event => {
      const block = blockAt(event.clientX, event.clientY)
      const target = block ? selectChartTarget(block, { reveal: true }) : null
      showContextMenu({ x: event.clientX, y: event.clientY, target, includeActions: Boolean(target), includeStyles: true })
    })
    ui.deleteInput?.addEventListener('input', () => {
      if (ui.deleteSubmit) ui.deleteSubmit.disabled = ui.deleteInput.value.trim() !== '确认删除'
      if (ui.deleteError) ui.deleteError.hidden = true
    })
    ui.deleteSubmit?.addEventListener('click', () => { void submitDelete() })
    ui.moveSubmit?.addEventListener('click', () => { void submitMove() })
    for (const button of document.querySelectorAll('[data-close-storage-delete]')) {
      button.addEventListener('click', closeDeleteDialog)
    }
    for (const button of document.querySelectorAll('[data-close-storage-move]')) {
      button.addEventListener('click', closeMoveDialog)
    }
    ui.deleteDialog?.addEventListener('close', () => { state.dialogTarget = null })
    ui.moveDialog?.addEventListener('close', () => { state.moveTarget = null })
    window.addEventListener('blur', closeContextMenu)
    window.addEventListener('resize', () => {
      closeContextMenu()
      if (!state.started || !state.scan) return
      if (state.redrawTimer) clearTimeout(state.redrawTimer)
      state.redrawTimer = setTimeout(() => { drawTreemap() }, 80)
    })
    if (typeof ResizeObserver !== 'undefined' && ui.canvas?.parentElement) {
      const observer = new ResizeObserver(() => {
        if (!state.started || !state.scan) return
        drawTreemap()
      })
      observer.observe(ui.canvas.parentElement)
    }
  }

  function start() {
    if (state.started) return
    state.started = true
    void loadOverview()
  }

  function stop() {
    state.started = false
  }

  async function refresh() {
    await loadOverview()
  }

  function summary() {
    const scan = state.scan || state.overview?.lastScan
    if (!scan) return { text: '尚未扫描' }
    return { text: `${scan.name || basename(scan.path)} · ${formatBytes(scan.totalBytes)}` }
  }

  bindEvents()
  renderShell()
  renderHeaderAndActions()
  void loadOverview()

  return {
    summary,
    refresh,
    start,
    stop,
    scan,
  }
}
