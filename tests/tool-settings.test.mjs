import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdir, mkdtemp, readdir, readFile, rm, stat } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  TOOL_IDS,
  applySettingsPatch,
  defaultEnabledTools,
  isToolId,
  settingsFromFile,
  validateEnabledTools,
  validateSettingsPatch,
  writeSettingsFile,
} from '../app/scripts/lib/tool-settings.mjs'

const root = fileURLToPath(new URL('..', import.meta.url))

test('工具登记包含端口映射、端口扫描、网络诊断、系统监控和存储空间且默认全部开启', () => {
  assert.deepEqual(TOOL_IDS, ['mappings', 'scan', 'netdiag', 'monitor', 'storage'])
  assert.deepEqual(defaultEnabledTools(), [...TOOL_IDS])
  const copy = defaultEnabledTools()
  copy.pop()
  assert.deepEqual(defaultEnabledTools(), [...TOOL_IDS])
  for (const id of TOOL_IDS) assert.equal(isToolId(id), true)
  for (const bad of ['', 'all', 'Mappings', 'bookmarks', 'text', 'image', null, undefined, 1, {}]) {
    assert.equal(isToolId(bad), false)
  }
})

test('enabledTools 校验接受子集与空数组并拒绝非法输入', () => {
  assert.deepEqual(validateEnabledTools([]), [])
  assert.deepEqual(validateEnabledTools(['storage', 'monitor', 'netdiag', 'scan', 'mappings']), ['mappings', 'scan', 'netdiag', 'monitor', 'storage'])
  assert.deepEqual(validateEnabledTools([...TOOL_IDS].reverse()), [...TOOL_IDS])
  for (const bad of [
    null,
    undefined,
    'scan',
    {},
    1,
    ['scan', 'unknown'],
    ['scan', 'scan'],
    ['bookmarks'],
    ['netdiag', 'netdiag'],
    [1],
    [null],
  ]) {
    assert.throws(() => validateEnabledTools(bad), error => error.status === 400)
  }
})

test('设置补丁只更新提供的字段，校验失败不修改原设置', () => {
  const current = { portOpenMode: 'ip', enabledTools: ['scan'], toolSchema: 2 }
  const next = applySettingsPatch(current, { enabledTools: ['mappings', 'netdiag'] })
  assert.deepEqual(next, { portOpenMode: 'ip', enabledTools: ['mappings', 'netdiag'], toolSchema: 4 })
  assert.deepEqual(current, { portOpenMode: 'ip', enabledTools: ['scan'], toolSchema: 2 })
  const nextMode = applySettingsPatch(next, { portOpenMode: 'domain' })
  assert.deepEqual(nextMode, { portOpenMode: 'domain', enabledTools: ['mappings', 'netdiag'], toolSchema: 4 })
  for (const body of [
    { enabledTools: ['bad'] },
    { enabledTools: 'scan' },
    { enabledTools: ['scan', 'scan'] },
    { portOpenMode: 'bad' },
    { enabledTools: ['scan'], portOpenMode: 'bad' },
  ]) {
    assert.throws(() => applySettingsPatch(next, body), error => error.status === 400)
  }
  assert.deepEqual(next, { portOpenMode: 'ip', enabledTools: ['mappings', 'netdiag'], toolSchema: 4 })
  assert.deepEqual(validateSettingsPatch({}), {})
  assert.deepEqual(validateSettingsPatch({ enabledTools: [] }), { enabledTools: [] })
})

test('settingsFromFile 兼容旧配置并逐级默认开启网络诊断、系统监控与存储空间', () => {
  const defaults = { portOpenMode: 'domain', enabledTools: [...TOOL_IDS], toolSchema: 4 }
  assert.deepEqual(settingsFromFile({}), defaults)
  assert.deepEqual(settingsFromFile({ portOpenMode: 'ip' }), {
    portOpenMode: 'ip',
    enabledTools: [...TOOL_IDS],
    toolSchema: 4,
  })
  assert.deepEqual(settingsFromFile({ portOpenMode: 'domain', enabledTools: ['mappings', 'scan'] }), {
    portOpenMode: 'domain',
    enabledTools: ['mappings', 'scan', 'netdiag', 'monitor', 'storage'],
    toolSchema: 4,
  })
  assert.deepEqual(settingsFromFile({ portOpenMode: 'domain', enabledTools: ['mappings'] }), {
    portOpenMode: 'domain',
    enabledTools: ['mappings', 'netdiag', 'monitor', 'storage'],
    toolSchema: 4,
  })
  assert.deepEqual(settingsFromFile({ enabledTools: ['scan'] }), {
    portOpenMode: 'domain',
    enabledTools: ['scan', 'netdiag', 'monitor', 'storage'],
    toolSchema: 4,
  })
  assert.deepEqual(settingsFromFile({ enabledTools: [] }), {
    portOpenMode: 'domain',
    enabledTools: ['netdiag', 'monitor', 'storage'],
    toolSchema: 4,
  })
  // schema 2 保留关闭选择，补 monitor 与 storage。
  assert.deepEqual(settingsFromFile({ toolSchema: 2, enabledTools: [] }), {
    portOpenMode: 'domain',
    enabledTools: ['monitor', 'storage'],
    toolSchema: 4,
  })
  assert.deepEqual(settingsFromFile({ toolSchema: 2, enabledTools: ['mappings'] }), {
    portOpenMode: 'domain',
    enabledTools: ['mappings', 'monitor', 'storage'],
    toolSchema: 4,
  })
  assert.deepEqual(settingsFromFile({ toolSchema: 2, enabledTools: ['mappings', 'scan', 'netdiag'] }), {
    portOpenMode: 'domain',
    enabledTools: ['mappings', 'scan', 'netdiag', 'monitor', 'storage'],
    toolSchema: 4,
  })
  // schema 3 保留关闭选择，只补 storage。
  assert.deepEqual(settingsFromFile({ toolSchema: 3, enabledTools: ['scan'] }), {
    portOpenMode: 'domain',
    enabledTools: ['scan', 'storage'],
    toolSchema: 4,
  })
  assert.deepEqual(settingsFromFile({ toolSchema: 3, enabledTools: [] }), {
    portOpenMode: 'domain',
    enabledTools: ['storage'],
    toolSchema: 4,
  })
  // schema 4 保留用户选择。
  assert.deepEqual(settingsFromFile({ toolSchema: 4, enabledTools: ['scan'] }), {
    portOpenMode: 'domain',
    enabledTools: ['scan'],
    toolSchema: 4,
  })
  assert.deepEqual(settingsFromFile({ toolSchema: 4, enabledTools: [] }), {
    portOpenMode: 'domain',
    enabledTools: [],
    toolSchema: 4,
  })
  assert.deepEqual(settingsFromFile({ enabledTools: ['bookmarks', 'text', 'markdown'] }), defaults)
  assert.deepEqual(settingsFromFile({ portOpenMode: 'bad', enabledTools: ['scan', 'scan'] }), defaults)
  assert.deepEqual(settingsFromFile(null), defaults)
})

test('设置文件原子写入且不残留临时文件', async t => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'relay-settings-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const file = path.join(directory, 'settings.json')
  const value = { portOpenMode: 'domain', enabledTools: ['scan'], toolSchema: 4 }
  await writeSettingsFile(file, value)
  assert.deepEqual(JSON.parse(await readFile(file, 'utf8')), value)
  const info = await stat(file)
  assert.equal(info.mode & 0o077, 0)
  assert.deepEqual((await readdir(directory)).filter(name => name.includes('.tmp')), [])

  await writeSettingsFile(file, { portOpenMode: 'ip', enabledTools: [], toolSchema: 4 })
  assert.deepEqual(JSON.parse(await readFile(file, 'utf8')), { portOpenMode: 'ip', enabledTools: [], toolSchema: 4 })
  assert.deepEqual((await readdir(directory)).filter(name => name.includes('.tmp')), [])

  const blocked = path.join(directory, 'as-dir')
  await mkdir(blocked)
  await assert.rejects(writeSettingsFile(blocked, value))
  assert.deepEqual((await readdir(directory)).filter(name => name.startsWith('as-dir.')), [])
})

test('页面开关、前端登记与服务端工具清单保持一致', async () => {
  const index = await readFile(path.join(root, 'app/ui/index.html'), 'utf8')
  const app = await readFile(path.join(root, 'app/ui/app.js'), 'utf8')
  const server = await readFile(path.join(root, 'app/scripts/server.mjs'), 'utf8')
  const style = await readFile(path.join(root, 'app/ui/style.css'), 'utf8')
  const manifest = await readFile(path.join(root, 'manifest'), 'utf8')
  for (const id of TOOL_IDS) {
    assert.ok(index.includes(`data-tool="${id}"`), `缺少 data-tool=${id}`)
    assert.ok(index.includes(`view-${id}`), `缺少 view-${id}`)
  }
  for (const marker of [
    'id="app-config-dialog"',
    'id="app-config-overview"',
    'id="app-config-menu"',
    'id="save-settings"',
    'id="home-tools-empty"',
    'name="portOpenMode"',
    'id="my-apps-nav"',
    'id="nav-apps-link"',
    'id="view-apps"',
    'id="apps-grid"',
    'id="apps-config-dialog"',
    'id="update-dialog"',
    'id="footer-update-check"',
    'id="footer-github"',
    'id="footer-gitee"',
    'id="view-app"',
  ]) {
    assert.ok(index.includes(marker), `页面缺少 ${marker}`)
  }
  for (const removed of [
    'view-bookmarks',
    'view-topology',
    'view-text',
    'view-markdown',
    'view-image',
    '规划中',
    'tools.css',
    '2.2.1',
  ]) {
    assert.equal(index.includes(removed), false, `页面仍包含已移除内容：${removed}`)
  }
  for (const marker of [
    'enabledTools',
    'hashchange',
    'popstate',
    'data-tool',
    'initNetdiag',
    'createAppsController',
    'refreshAfterAppsChange',
  ]) {
    assert.ok(app.includes(marker), `app.js 缺少 ${marker}`)
  }
  for (const removed of ['initBookmarks', 'initTopology', 'initTextTools', 'initImageTools', 'initMarkdownTools']) {
    assert.equal(app.includes(removed), false, `app.js 仍包含已移除模块：${removed}`)
  }
  assert.ok(index.includes('view-netdiag'))
  assert.ok(index.includes('data-tool="netdiag"'))
  assert.ok(index.includes('data-tool="netdiag"'))
  assert.ok(app.includes('netdiag'))
  assert.ok(server.includes("from './lib/tool-settings.mjs'"))
  assert.ok(server.includes("from './lib/app-manager.mjs'"))
  assert.ok(style.includes('.apps-grid'))
  assert.ok(style.includes('.sidebar-update-box'))
  assert.ok(manifest.includes('飞牛工具箱'))
  assert.ok(index.includes('view-monitor'))
  assert.ok(index.includes('data-tool="monitor"'))
  assert.ok(index.includes('data-tool="monitor"'))
  assert.ok(index.includes('view-storage'))
  assert.ok(index.includes('data-tool="storage"'))
  assert.ok(index.includes('data-tool="storage"'))
  assert.ok(app.includes('monitor'))
  assert.ok(app.includes('storage'))
  assert.ok(manifest.includes('version               = 5.3.1'))
})
