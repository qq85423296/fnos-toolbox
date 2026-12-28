import assert from 'node:assert/strict'
import test from 'node:test'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('..', import.meta.url))

test('5.2.1 存储 TreeSize 风格、右键菜单、多样式与一屏布局静态一致性', async () => {
  const index = await readFile(path.join(root, 'app/ui/index.html'), 'utf8')
  const app = await readFile(path.join(root, 'app/ui/app.js'), 'utf8')
  const storage = await readFile(path.join(root, 'app/ui/tools/storage.js'), 'utf8')
  const style = await readFile(path.join(root, 'app/ui/style.css'), 'utf8')
  const manifest = await readFile(path.join(root, 'manifest'), 'utf8')
  const pkg = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8'))

  assert.equal(pkg.version, '5.2.1')
  assert.ok(manifest.includes('version               = 5.2.1'))
  for (const marker of [
    'id="storage-tree"',
    'role="tree"',
    'aria-label="目录层级树"',
    'id="storage-tree-search"',
    'id="storage-tree-search-clear"',
    'id="storage-tree-collapse"',
    'id="storage-tree-empty"',
    'class="storage-table-head"',
    'id="storage-treemap"',
    'id="storage-treemap-summary"',
    'id="storage-treemap-legend"',
    'id="storage-chart-style-button"',
    'id="storage-status-total"',
    'id="storage-status-selection"',
    'id="storage-actions-button"',
    'id="storage-context-menu"',
    'style.css?v=5.2.1',
    'app.js?v=5.2.1',
  ]) {
    assert.ok(index.includes(marker), `index.html 缺少 ${marker}`)
  }
  for (const removed of [
    'id="storage-children"',
    'id="storage-types"',
    'id="storage-recent"',
    'id="storage-topfiles"',
    'id="storage-changes"',
    'id="storage-current-files"',
    'id="storage-dup-section"',
    'id="storage-dup-button"',
    'id="storage-copy-button"',
    'id="storage-move-button"',
    'id="storage-delete-button"',
    'class="storage-cards"',
    'class="storage-workspace"',
    'class="form-note storage-note"',
  ]) {
    assert.equal(index.includes(removed), false, `index.html 应已移除旧元素 ${removed}`)
  }
  assert.ok(index.includes('v5.2.1'))

  for (const marker of [
    "import { initStorage } from './tools/storage.js?v=5.2.1'",
    "import { initNetdiag } from './tools/netdiag.js?v=5.2.1'",
    "import { initMonitor } from './tools/monitor.js?v=5.2.1'",
  ]) {
    assert.ok(app.includes(marker), `app.js 缺少版本化模块引用 ${marker}`)
  }

  for (const marker of [
    'TREE_PAGE_SIZE = 60',
    'CHART_STYLES',
    "id: 'treemap'",
    "id: 'sunburst'",
    "id: 'bars'",
    'drawSunburst',
    'drawBars',
    'highlightSelectedBlock',
    'loadChartStyle',
    'saveChartStyle',
    'storage-row-progress',
    'storage-context-menu',
    'showContextMenu',
    'handleMenuAction',
    '复制完整地址',
    '移动到…',
    '删除…',
    'bindLongPress',
    'contextmenu',
    'selectChartTarget',
    "row.setAttribute('role', 'treeitem')",
    "row.setAttribute('aria-expanded'",
    "row.setAttribute('aria-selected'",
    'data-storage-tree-toggle',
    'data-storage-tree-more',
    'hasUnrecordedContent',
    '旧版快照或超过上限',
    'handleTreeSearchInput',
    'clearTreeSearch',
    'handleTreeKeydown',
    "event.key === 'ArrowUp'",
    "event.key === 'ArrowDown'",
    "event.key === 'ArrowLeft'",
    "event.key === 'ArrowRight'",
    "event.key === 'Enter'",
    'state.expanded',
    'state.treeBatch',
    'selectDir',
    'selectFile',
    'drawTreemapGroup',
    'treemapItemsFor',
    'allocatedBytes',
    'api/storage/scan',
    'api/storage/delete',
    'api/storage/move',
    '确认删除',
    'const destination = target || state.scan?.path || state.currentPath || state.roots[0]?.path',
  ]) {
    assert.ok(storage.includes(marker), `storage.js 缺少 ${marker}`)
  }
  assert.equal(storage.includes('#storage-children'), false, '前端不再渲染旧单层列表')
  assert.equal(storage.includes('#storage-dup-button'), false, '页面不再包含重复文件查找入口')
  assert.equal(storage.includes('api/storage/duplicates'), false, '页面不再包含重复文件区块请求')
  assert.equal(storage.includes('已跳过 ${formatCount(scan.skipped)} 个符号链接或特殊文件'), false, '不再显示符号链接跳过噪声提示')

  const selectStart = storage.indexOf('function selectDir(')
  const selectEnd = storage.indexOf('function selectFile(', selectStart)
  assert.ok(selectStart >= 0 && selectEnd > selectStart, '未找到 selectDir 函数')
  const selectBody = storage.slice(selectStart, selectEnd)
  assert.equal(selectBody.includes('api('), false, '导航不得调用后端 API 或触发扫描')
  assert.equal(selectBody.includes('fetch('), false, '导航不得发起网络请求')
  const toggleStart = storage.indexOf('function toggleTreeNode(')
  const toggleEnd = storage.indexOf('function collapseAllTree(', toggleStart)
  assert.ok(toggleStart >= 0 && toggleEnd > toggleStart, '未找到 toggleTreeNode 函数')
  const toggleBody = storage.slice(toggleStart, toggleEnd)
  assert.equal(toggleBody.includes('selectDir'), false, '箭头展开/收起不得切换当前目录')
  assert.equal(toggleBody.includes('api('), false, '箭头展开/收起不得触发扫描')
  const searchStart = storage.indexOf('function handleTreeSearchInput(')
  const searchEnd = storage.indexOf('function clearTreeSearch(', searchStart)
  assert.ok(searchStart >= 0 && searchEnd > searchStart, '未找到搜索处理函数')
  const searchBody = storage.slice(searchStart, searchEnd)
  assert.equal(searchBody.includes('api('), false, '搜索不得触发扫描')

  for (const marker of [
    '.storage-result {',
    '.storage-tree-panel {',
    '.storage-table-head, .storage-tree-row {',
    'grid-template-columns: minmax(160px, 1fr) 92px 96px 68px 68px 62px',
    '.storage-tree-row.is-selected',
    '.storage-row-progress {',
    '.storage-context-menu {',
    '.storage-context-menu-item',
    '.storage-chart-style-button',
    '.storage-treemap {',
    '.storage-statusbar {',
    '@media (min-width: 761px)',
    'height: calc(100vh - 16px)',
    '@media (max-width: 760px)',
    '.storage-col-alloc, .storage-col-dirs { display: none; }',
    'grid-template-columns: minmax(72px, 1fr) 62px 40px 42px',
  ]) {
    assert.ok(style.includes(marker), `style.css 缺少 ${marker}`)
  }
})
