import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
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

test('界面偏好校验、持久化与卡片指标', async t => {
  assert.deepEqual(defaultPreferences(), { schemaVersion: 1, appsViewMode: 'card', sidebarCollapsed: false, apps: {} })
  assert.deepEqual(APPS_VIEW_MODES, ['card', 'list', 'compact'])
  const valid = validatePreferences({
    schemaVersion: 1,
    appsViewMode: 'list',
    sidebarCollapsed: true,
    apps: {
      'fn.toolbox.monitor': { overview: true, menu: false, overviewOrder: 1, menuOrder: 2, cardStyle: 'metric', metrics: ['cpu', 'memory'] },
      'external:t3-media-bridge': { overview: false, menu: true, metrics: ['status'] },
    },
  })
  assert.equal(valid.appsViewMode, 'list')
  assert.equal(valid.sidebarCollapsed, true)
  assert.deepEqual(valid.apps['fn.toolbox.monitor'].metrics, ['cpu', 'memory'])
  assert.throws(() => validatePreferences({ appsViewMode: 'grid' }), /展示风格/)
  assert.throws(() => validatePreferences({ apps: { 'bad key': {} } }), /配置键/)
  assert.throws(() => validatePreferences({ apps: { 'fn.toolbox.monitor': { metrics: ['nope'] } } }), /指标/)
  assert.throws(() => validatePreferences({ apps: { 'fn.toolbox.monitor': { overviewOrder: -1 } } }), /排序/)
  assert.throws(() => validatePreferences({ apps: { 'fn.toolbox.monitor': { overview: 'yes' } } }), /显示开关/)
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
  for (const marker of [
    'id="apps-config"', 'id="apps-config-dialog"', 'id="apps-sources-list"', 'id="source-form"',
    '第三方源开发规则与 Git 地址要求', 'https://github.com/&lt;owner&gt;/&lt;repo&gt;',
    'id="apps-filter-tabs"', 'data-app-filter="latest"', 'data-app-filter="fnapps"', 'data-app-filter="docker"',
    'id="apps-category-tabs"', 'data-app-category="ai"', 'data-app-category="media"', 'data-app-category="games"',
    'id="apps-view-switch"', 'data-apps-view="card"', 'data-apps-view="list"', 'data-apps-view="compact"',
    'id="nav-groups"', 'id="nav-search"', 'id="apps-overview-config"', 'id="overview-config-dialog"',
    'id="sidebar-collapse-toggle"', 'id="feedback-widget"', 'id="feedback-open"', 'id="feedback-dismiss"',
    'id="feedback-dialog"', 'id="feedback-frame"',
  ]) assert.ok(index.includes(marker), `index.html 缺少 ${marker}`)
  for (const marker of ['unifiedEntries', 'classifyToolboxApp', 'openConfigDialog', 'openOverviewConfigDialog', 'overviewModel', 'renderExternalCard', 'METRIC_AVAILABILITY']) {
    assert.ok(appsJs.includes(marker), `apps.js 缺少 ${marker}`)
  }
  for (const marker of ['renderOverview', 'setupSidebarCollapse', 'setupFeedback', 'feedback-frame', 'nav-tiles', 'sidebar-collapsed']) {
    assert.ok(appJs.includes(marker), `app.js 缺少 ${marker}`)
  }
  for (const marker of ['body.sidebar-collapsed', '.nav-tiles', '.apps-grid.view-list', '.apps-grid.view-compact', '.feedback-widget', '.overview-config-dialog']) {
    assert.ok(css.includes(marker), `style.css 缺少 ${marker}`)
  }
})
