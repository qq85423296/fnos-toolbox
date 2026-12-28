import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import {
  APPS_VIEW_MODES,
  defaultPreferences,
  loadUiPreferences,
  saveUiPreferences,
  validatePreferences,
} from '../app/scripts/lib/ui-preferences.mjs'

const ROOT = path.resolve(import.meta.dirname, '..')

test('界面偏好保留首页、菜单、图标与指标，忽略过时的分类和卡片样式', async t => {
  assert.deepEqual(defaultPreferences(), { schemaVersion: 1, appsViewMode: 'card', sidebarCollapsed: false, apps: {} })
  assert.deepEqual(APPS_VIEW_MODES, ['card', 'list', 'compact'])
  const valid = validatePreferences({
    schemaVersion: 1,
    appsViewMode: 'list',
    sidebarCollapsed: true,
    apps: {
      'fn.toolbox.monitor': { overview: true, menu: false, overviewOrder: 1, menuOrder: 2, cardStyle: 'metric', metrics: ['cpu', 'memory'], showIcon: true, category: 'system', customIcon: '0123456789abcdef0123456789abcdef.png' },
      'external:t3-media-bridge': { overview: false, menu: true, metrics: ['status'], showIcon: false, category: 'media' },
    },
  })
  assert.equal(valid.appsViewMode, 'list')
  assert.equal(valid.sidebarCollapsed, true)
  assert.deepEqual(valid.apps['fn.toolbox.monitor'].metrics, ['cpu', 'memory'])
  assert.equal(valid.apps['fn.toolbox.monitor'].showIcon, true)
  for (const item of Object.values(valid.apps)) {
    assert.equal(Object.hasOwn(item, 'category'), false)
    assert.equal(Object.hasOwn(item, 'cardStyle'), false)
  }
  assert.equal(valid.apps['external:t3-media-bridge'].overview, false)
  assert.equal(valid.apps['external:t3-media-bridge'].menu, true)
  assert.equal(valid.apps['external:t3-media-bridge'].showIcon, false)
  assert.throws(() => validatePreferences({ appsViewMode: 'grid' }), /展示风格/)
  assert.throws(() => validatePreferences({ apps: { 'bad key': {} } }), /配置键/)
  assert.throws(() => validatePreferences({ apps: { 'fn.toolbox.monitor': { metrics: ['nope'] } } }), /指标/)
  assert.throws(() => validatePreferences({ apps: { 'fn.toolbox.monitor': { overviewOrder: -1 } } }), /排序/)
  assert.throws(() => validatePreferences({ apps: { 'fn.toolbox.monitor': { overview: 'yes' } } }), /显示开关/)
  assert.deepEqual(validatePreferences({ apps: { example: { category: 'unknown', cardStyle: 'metric' } } }).apps, {})
  assert.throws(() => validatePreferences({ apps: { 'fn.toolbox.monitor': { customIcon: '../evil.png' } } }), /图标文件名/)
  const dir = await mkdtemp(path.join(os.tmpdir(), 'toolbox-ui-prefs-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const file = path.join(dir, 'ui_preferences.json')
  await saveUiPreferences(file, valid)
  const loaded = await loadUiPreferences(file)
  assert.deepEqual(loaded, valid)
  assert.equal((await readFile(file, 'utf8')).includes('sidebarCollapsed'), true)
  const missing = await loadUiPreferences(path.join(dir, 'missing.json'))
  assert.deepEqual(missing, defaultPreferences())
})

test('新版界面静态结构：应用源配置弹窗、分类、视图切换、导航配置、侧栏收起与反馈入口', async () => {
  const index = await readFile(path.join(ROOT, 'app/ui/index.html'), 'utf8')
  const appsJs = await readFile(path.join(ROOT, 'app/ui/apps.js'), 'utf8')
  const appJs = await readFile(path.join(ROOT, 'app/ui/app.js'), 'utf8')
  const css = await readFile(path.join(ROOT, 'app/ui/style.css'), 'utf8')
  const config = index.slice(index.indexOf('<dialog id="app-config-dialog"'), index.indexOf('<dialog id="overview-config-dialog"'))
  assert.doesNotMatch(config, /二级分类|卡片样式|桌面\/导航|app-config-category|app-config-card-style/)
  assert.match(config, /工具箱首页/)
  assert.match(config, /飞牛系统桌面/)
  assert.doesNotMatch(appJs + appsJs, /cardStyle|categoryFor\(/)
  assert.ok(css.includes('.sidebar-brand > img, .sidebar-brand > div { display: none !important; }'))
  for (const marker of [
    'id="apps-config"', 'id="apps-config-dialog"', 'id="apps-sources-list"', 'id="source-form"',
    '第三方源开发规则与 Git 地址要求', 'https://github.com/&lt;owner&gt;/&lt;repo&gt;',
    'id="apps-filter-tabs"', 'data-app-filter="latest"', 'data-app-filter="fnapps"', 'data-app-filter="docker"',
    'id="apps-category-tabs"', 'data-app-category="ai"', 'data-app-category="media"', 'data-app-category="games"',
    'id="apps-view-switch"', 'data-apps-view="card"', 'data-apps-view="list"', 'data-apps-view="compact"',
    'id="nav-groups"', 'id="nav-search"', 'id="apps-overview-config"', 'id="overview-config-dialog"', 'id="app-config-dialog"', 'id="app-config-icon-file"', 'id="app-config-overview"', 'id="app-config-menu"', 'id="app-config-desktop-note"', 'id="nav-filters"', 'id="nav-clear"',
    '二级分类（必填）', '通用界面能力',
    'id="sidebar-collapse-toggle"', 'id="feedback-widget"', 'id="feedback-open"', 'id="feedback-dismiss"',
    'id="feedback-dialog"', 'id="feedback-frame"',
  ]) assert.ok(index.includes(marker), `index.html 缺少 ${marker}`)
  for (const marker of ['unifiedEntries', 'classifyToolboxApp', 'openConfigDialog', 'openOverviewConfigDialog', 'overviewModel', 'renderExternalCard', 'METRIC_AVAILABILITY', 'openAppConfigDialog', 'customIconFor', 'showIconFor', 'data-app-config-key']) {
    assert.ok(appsJs.includes(marker), `apps.js 缺少 ${marker}`)
  }
  for (const marker of ['renderOverview', 'setupSidebarCollapse', 'setupFeedback', 'feedback-frame', 'nav-tile', 'sidebar-collapsed']) {
    assert.ok(appJs.includes(marker), `app.js 缺少 ${marker}`)
  }
  for (const marker of ['body.sidebar-collapsed', '.nav-tiles', '.apps-grid.view-list', '.apps-grid.view-compact', '.feedback-widget', '.overview-config-dialog']) {
    assert.ok(css.includes(marker), `style.css 缺少 ${marker}`)
  }
})

test('单应用图标与显示设置同时保存，保留排序并校验权限和 256 KB 上限', { timeout: 15000 }, async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'ui-'))
  // Use a relative socket name even when the isolated run directory exceeds sun_path.
  const originalDir = process.cwd()
  const socketPath = 'ui.sock'
  process.chdir(dir)
  t.after(async () => {
    process.chdir(originalDir)
    await rm(dir, { recursive: true, force: true })
  })
  const server = spawn(process.execPath, [path.join(ROOT, 'app/scripts/server.mjs')], {
    cwd: dir,
    env: {
      PATH: process.env.PATH, HOME: dir, TMPDIR: dir, PORT_RELAY_SOCKET: socketPath,
      PORT_RELAY_CONFIG: path.join(dir, 'ports.json'), PORT_RELAY_SCANNER_DIR: dir,
      TOOLBOX_STORE_MODE: 'off',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  const exit = once(server, 'exit')
  async function request(route, method = 'GET', body, extraHeaders) {
    const headers = {
      'x-trim-userid': '1000', 'x-trim-isadmin': 'true', 'x-requested-with': 'fetch',
      'content-type': 'application/json', ...extraHeaders,
    }
    const req = http.request({ socketPath, path: '/api/ui/' + route, method, headers, agent: false })
    const response = once(req, 'response')
    req.end(body && JSON.stringify(body))
    const [res] = await response
    const chunks = []
    for await (const chunk of res) chunks.push(chunk)
    const bytes = Buffer.concat(chunks)
    return { status: res.statusCode, data: res.headers['content-type']?.startsWith('application/json') ? JSON.parse(bytes) : bytes }
  }
  try {
    await Promise.race([once(server.stdout, 'data'), exit.then(() => { throw Error('测试服务启动失败') })])
    const key = 'external:example'
    const display = { overview: false, menu: true, showIcon: true, metrics: ['version'] }
    const app = { overviewOrder: 8, menuOrder: 3 }
    const prefs = { appsViewMode: 'compact', apps: { [key]: { ...app, category: 'tools', cardStyle: 'metric' } } }
    const saved = await request('preferences', 'PATCH', prefs)
    assert.equal(saved.status, 200)
    assert.deepEqual(saved.data.preferences.apps[key], app)
    const bytes = Buffer.alloc(256 * 1024)
    Buffer.from('89504e470d0a1a0a', 'hex').copy(bytes)
    const icon = { key, mime: 'image/png', data: bytes.toString('base64'), display }
    assert.equal((await request('app-icon', 'POST', { key }, { 'x-trim-isadmin': 'false' })).status, 403)
    assert.equal((await request('app-icon', 'POST', { key }, { 'x-requested-with': '' })).status, 403)
    const uploaded = await request('app-icon', 'POST', icon)
    assert.equal(uploaded.status, 200)
    assert.equal(uploaded.data.preferences.appsViewMode, 'compact')
    const { customIcon, ...settings } = uploaded.data.preferences.apps[key]
    assert.match(customIcon, /^[a-f0-9]{32}\.png$/)
    assert.deepEqual(settings, { ...app, ...display })
    const readIcon = () => request('app-icon?key=' + encodeURIComponent(key))
    assert.deepEqual((await readIcon()).data, bytes)
    const tooBig = Buffer.concat([bytes, Buffer.alloc(1)]).toString('base64')
    assert.equal((await request('app-icon', 'POST', { ...icon, data: tooBig })).status, 413)
    assert.equal((await request('app-icon/reset', 'POST', { key, display: { menu: 1 } })).status, 400)
    assert.deepEqual((await request('preferences')).data.preferences, uploaded.data.preferences)
    const reset = await request('app-icon/reset', 'POST', { key, display: { overview: true, menu: false } })
    assert.equal(reset.status, 200)
    assert.deepEqual(reset.data.preferences.apps[key], { ...app, ...display, overview: true, menu: false })
    assert.equal((await readIcon()).status, 404)
  } finally {
    server.kill('SIGTERM')
    await exit
  }
})
