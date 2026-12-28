import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import http from 'node:http'
import net from 'node:net'

const socketPath = process.env.PORT_RELAY_SOCKET || '/tmp/fn-port-relay-dev.sock'
const upstreamPort = 18991
const upstream = http.createServer((req, res) => {
  if (req.url === '/') {
    const page = '<!doctype html><html><head><title>集成验证服务</title></head><body>ok</body></html>'
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'content-length': Buffer.byteLength(page) })
    res.end(page)
    return
  }
  const body = JSON.stringify({ url: req.url, host: req.headers.host, forwardedHost: req.headers['x-forwarded-host'] })
  res.writeHead(200, { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) })
  res.end(body)
})
upstream.on('upgrade', (req, socket) => {
  socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n')
  socket.end()
})
await new Promise(resolve => upstream.listen(upstreamPort, '127.0.0.1', resolve))

const storageStatePath = process.env.PORT_RELAY_STORAGE_FILE
if (storageStatePath) {
  writeFileSync(storageStatePath, JSON.stringify({
    version: 1,
    rootsUpdatedAt: new Date().toISOString(),
    roots: [{ path: '/vol1', name: '/vol1', kind: 'mount' }],
    lastScan: null,
    summaries: {},
  }))
}

const smartCachePath = process.env.PORT_RELAY_MONITOR_SMART_FILE
if (smartCachePath) {
  writeFileSync(smartCachePath, JSON.stringify({
    version: 1,
    updatedAt: new Date().toISOString(),
    devices: {},
    error: null,
  }))
}

const scanDataPath = process.env.PORT_RELAY_SCANNER_DATA
if (scanDataPath) {
  writeFileSync(scanDataPath, JSON.stringify({
    version: 1,
    scan_ts: Date.now(),
    scan_time: new Date().toISOString(),
    ports: [{ proto: 'tcp', addr: '0.0.0.0', port: upstreamPort, state: 'LISTEN', pid: 4321, process: 'demo-service', local_addr: `0.0.0.0:${upstreamPort}` }],
    proc_data: { '4321': { cmdline: '/vol1/@appcenter/demo-app/server', cgroup: '' } },
    fnos_apps: { 'demo-app': { appname: 'demo-app', display_name: '集成验证应用', version: '1.0.0', service_port: String(upstreamPort), icon: null } },
    docker_containers: [],
  }))
}

function request(path, { method = 'GET', body, headers = {} } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({
      socketPath, path, method,
      headers: {
        'x-trim-isadmin': 'true', 'x-requested-with': 'fetch', accept: 'application/json',
        'x-trim-userid': '1000',
        ...headers,
        ...(body ? { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) } : {}),
      },
    }, res => {
      let text = ''
      res.on('data', chunk => { text += chunk })
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, text }))
    })
    req.on('error', reject)
    if (body) req.write(body)
    req.end()
  })
}
async function api(path, options = {}) {
  const response = await request(path, options)
  const data = JSON.parse(response.text)
  if (response.status >= 400) throw new Error(JSON.stringify(data))
  return data
}

try {
  const anonymous = await request('/api/ports', { headers: { 'x-trim-userid': '', 'x-trim-isadmin': '' } })
  assert.equal(anonymous.status, 403)
  const anonymousSettings = await request('/api/settings', {
    headers: { 'x-trim-userid': '', 'x-trim-isadmin': '' },
  })
  assert.equal(anonymousSettings.status, 403)
  const anonymousAsset = await request('/app/fn-port-relay/app.js', {
    headers: { 'x-trim-userid': '', 'x-trim-isadmin': '' },
  })
  assert.equal(anonymousAsset.status, 403)
  const defaultTools = ['netdiag', 'monitor']
  const anonymousApps = await request('/api/apps', {
    headers: { 'x-trim-userid': '', 'x-trim-isadmin': '' },
  })
  assert.equal(anonymousApps.status, 403)
  const initialSettings = await api('/api/settings')
  assert.equal(initialSettings.portOpenMode, 'domain')
  assert.deepEqual(initialSettings.enabledTools, defaultTools)
  const initialApps = await api('/api/apps')
  assert.deepEqual(
    initialApps.apps.filter(app => app.installed).map(app => app.id).sort(),
    ['fn.toolbox.monitor', 'fn.toolbox.netdiag'],
  )
  assert.equal(initialApps.apps.length, 5)
  assert.equal(initialApps.repairRequired, false)
  assert.deepEqual(initialApps.sources, [])
  assert.deepEqual((await api('/api/navigation')).items.map(item => item.id), defaultTools.map(id => `fn.toolbox.${id}`))
  const savedSettings = await api('/api/settings', {
    method: 'PATCH', body: JSON.stringify({ portOpenMode: 'ip' }),
  })
  assert.equal(savedSettings.portOpenMode, 'ip')
  const badSettings = await request('/api/settings', {
    method: 'PATCH', body: JSON.stringify({ portOpenMode: 'bad' }),
  })
  assert.equal(badSettings.status, 400)
  await api('/api/settings', { method: 'PATCH', body: JSON.stringify({ portOpenMode: 'domain' }) })
  const rejectedToolPatch = await request('/api/settings', {
    method: 'PATCH', body: JSON.stringify({ enabledTools: ['scan'] }),
  })
  assert.equal(rejectedToolPatch.status, 400)
  assert.equal(JSON.parse(rejectedToolPatch.text).code, 'USE_APP_LIST')
  assert.deepEqual((await api('/api/settings')).enabledTools, defaultTools)
  const gatedStorage = await request('/api/storage/overview')
  assert.equal(gatedStorage.status, 409)
  assert.equal(JSON.parse(gatedStorage.text).code, 'APP_NOT_INSTALLED')
  await api('/api/apps/fn.toolbox.mappings/install', { method: 'POST', body: '{}' })
  await api('/api/apps/fn.toolbox.scan/install', { method: 'POST', body: '{}' })
  await api('/api/apps/fn.toolbox.storage/install', { method: 'POST', body: '{}' })
  assert.deepEqual((await api('/api/settings')).enabledTools, ['mappings', 'scan', 'netdiag', 'monitor', 'storage'])
  const anonymousNetdiag = await request('/api/netdiag', {
    headers: { 'x-trim-userid': '', 'x-trim-isadmin': '' },
  })
  assert.equal(anonymousNetdiag.status, 403)
  const anonymousMonitor = await request('/api/monitor/overview', {
    headers: { 'x-trim-userid': '', 'x-trim-isadmin': '' },
  })
  assert.equal(anonymousMonitor.status, 403)
  const monitorOverview = await api('/api/monitor/overview')
  assert.ok(typeof monitorOverview.sampledAt === 'string')
  assert.ok(monitorOverview.cpu && typeof monitorOverview.cpu.cores === 'number')
  assert.ok(monitorOverview.memory && typeof monitorOverview.memory.totalBytes === 'number')
  assert.ok(Array.isArray(monitorOverview.network))
  assert.ok(Array.isArray(monitorOverview.filesystems))
  assert.ok(Array.isArray(monitorOverview.disks))
  assert.ok(Array.isArray(monitorOverview.alerts))
  assert.equal(monitorOverview.thresholds.cpuPercent, 90)
  assert.ok(Array.isArray(monitorOverview.topProcesses?.byCpu))
  const monitorHistory = await api('/api/monitor/history?range=24h')
  assert.equal(monitorHistory.range, '24h')
  assert.ok(Array.isArray(monitorHistory.points))
  const monitorHistory1h = await api('/api/monitor/history')
  assert.equal(monitorHistory1h.range, '1h')
  const monitorBadRange = await request('/api/monitor/history?range=7d')
  assert.equal(monitorBadRange.status, 400)
  const noMonitorMutation = await request('/api/monitor/refresh', {
    method: 'POST', headers: { 'x-requested-with': '' }, body: '{}',
  })
  assert.equal(noMonitorMutation.status, 403)
  const monitorRefresh = await api('/api/monitor/refresh', { method: 'POST', body: '{}' })
  assert.ok(monitorRefresh.cpu)
  const monitorRefresh413 = await request('/api/monitor/refresh', {
    method: 'POST', body: 'x'.repeat(33 * 1024),
  })
  assert.ok([413, 400].includes(monitorRefresh413.status))
  const anonymousStorage = await request('/api/storage/overview', {
    headers: { 'x-trim-userid': '', 'x-trim-isadmin': '' },
  })
  assert.equal(anonymousStorage.status, 403)
  const storageOverview = await api('/api/storage/overview')
  assert.ok(Array.isArray(storageOverview.roots))
  assert.equal(storageOverview.roots.length, 1)
  assert.equal(storageOverview.roots[0].path, '/vol1')
  assert.equal(storageOverview.lastScan, null)
  const noStorageMutation = await request('/api/storage/scan', {
    method: 'POST', headers: { 'x-requested-with': '' }, body: JSON.stringify({ path: '/vol1' }),
  })
  assert.equal(noStorageMutation.status, 403)
  const badStoragePath = await request('/api/storage/scan', {
    method: 'POST', body: JSON.stringify({ path: '/etc' }),
  })
  assert.equal(badStoragePath.status, 403)
  const badStorageTraversal = await request('/api/storage/scan', {
    method: 'POST', body: JSON.stringify({ path: '/vol1/../etc' }),
  })
  assert.equal(badStorageTraversal.status, 400)
  const badDuplicateSize = await request('/api/storage/duplicates', {
    method: 'POST', body: JSON.stringify({ path: '/vol1', minSize: 123 }),
  })
  assert.equal(badDuplicateSize.status, 400)
  const storageProgress = await api('/api/storage/progress')
  assert.equal(storageProgress.scanning, false)
  const anonymousStorageDelete = await request('/api/storage/delete', {
    method: 'POST', headers: { 'x-trim-userid': '', 'x-trim-isadmin': '' }, body: JSON.stringify({ path: '/vol1/x', confirm: '确认删除' }),
  })
  assert.equal(anonymousStorageDelete.status, 403)
  const noConfirmDelete = await request('/api/storage/delete', {
    method: 'POST', body: JSON.stringify({ path: '/vol1/x', confirm: 'no' }),
  })
  assert.equal(noConfirmDelete.status, 400)
  const outsideDelete = await request('/api/storage/delete', {
    method: 'POST', body: JSON.stringify({ path: '/etc/passwd', confirm: '确认删除' }),
  })
  assert.equal(outsideDelete.status, 403)
  const outsideMove = await request('/api/storage/move', {
    method: 'POST', body: JSON.stringify({ path: '/etc/passwd', destination: '/vol1' }),
  })
  assert.equal(outsideMove.status, 403)
  const noCancelMutation = await request('/api/storage/cancel', {
    method: 'POST', headers: { 'x-requested-with': '' }, body: '{}',
  })
  assert.equal(noCancelMutation.status, 403)
  const cancelIdle = await api('/api/storage/cancel', { method: 'POST', body: '{}' })
  assert.equal(cancelIdle.cancelling, false)
  const netdiagState = await api('/api/netdiag')
  assert.deepEqual(netdiagState.watchedDomains, [])
  assert.deepEqual(netdiagState.wolDevices, [])
  assert.ok(Array.isArray(netdiagState.network?.neighbors))
  assert.ok(Array.isArray(netdiagState.network?.lanInterfaces))
  assert.ok(Array.isArray(netdiagState.network?.dnsServers))
  const noNetdiagMutation = await request('/api/netdiag/check', {
    method: 'POST', headers: { 'x-requested-with': '' }, body: '{}',
  })
  assert.equal(noNetdiagMutation.status, 403)
  const badDomain = await request('/api/netdiag/domains/check', {
    method: 'POST', body: JSON.stringify({ domain: 'http://bad host' }),
  })
  assert.equal(badDomain.status, 400)
  const badPingCount = await request('/api/netdiag/ping', {
    method: 'POST', body: JSON.stringify({ target: '127.0.0.1', count: 99 }),
  })
  assert.equal(badPingCount.status, 400)
  const badTracerouteHops = await request('/api/netdiag/traceroute', {
    method: 'POST', body: JSON.stringify({ target: '127.0.0.1', maxHops: 99 }),
  })
  assert.equal(badTracerouteHops.status, 400)
  const badTarget = await request('/api/netdiag/ping', {
    method: 'POST', body: JSON.stringify({ target: 'bad target;rm', count: 4 }),
  })
  assert.equal(badTarget.status, 400)
  const badInterface = await request('/api/netdiag/lan/scan', {
    method: 'POST', body: JSON.stringify({ interface: 'no_such_iface' }),
  })
  assert.equal(badInterface.status, 400)
  const badMac = await request('/api/netdiag/wol', {
    method: 'POST', body: JSON.stringify({ mac: 'not-a-mac' }),
  })
  assert.equal(badMac.status, 400)
  const badWolDevice = await request('/api/netdiag/wol-devices', {
    method: 'POST', body: JSON.stringify({ name: '测试', mac: 'not-a-mac' }),
  })
  assert.equal(badWolDevice.status, 400)
  const wolDevices = await api('/api/netdiag/wol-devices')
  assert.deepEqual(wolDevices.devices, [])
  for (const invalidTools of ['scan', null, {}, ['unknown'], ['bookmarks'], ['scan', 'scan'], [1]]) {
    const invalidSettings = await request('/api/settings', {
      method: 'PATCH',
      body: JSON.stringify({ portOpenMode: 'ip', enabledTools: invalidTools }),
    })
    assert.equal(invalidSettings.status, 400)
    const currentSettings = await api('/api/settings')
    assert.equal(currentSettings.portOpenMode, 'domain')
    assert.deepEqual(currentSettings.enabledTools, ['mappings', 'scan', 'netdiag', 'monitor', 'storage'])
  }
  const nonAdmin = await request('/api/ports', { headers: { 'x-trim-isadmin': 'false' } })
  assert.equal(nonAdmin.status, 403)
  const noUser = await request('/api/ports', { headers: { 'x-trim-userid': '' } })
  assert.equal(noUser.status, 403)
  const noFetchHeader = await request('/api/ports', {
    method: 'POST', headers: { 'x-requested-with': '' }, body: JSON.stringify({ name: '拒绝', port: 18081 }),
  })
  assert.equal(noFetchHeader.status, 403)

  const created = await api('/api/ports', {
    method: 'POST', body: JSON.stringify({ name: '集成验证', port: upstreamPort, protocol: 'http', replace: true }),
  })
  assert.equal(created.item.relayUrl, `http://localhost/app/fn-port-relay/p/${upstreamPort}/`)
  assert.match(created.item.lanUrl, new RegExp(`^http://[^/]+/app/fn-port-relay/p/${upstreamPort}/$`))
  assert.match(created.item.serviceUrl, new RegExp(`^http://[^/]+:${upstreamPort}/$`))
  assert.ok(!created.item.serviceUrl.includes('192.168.0.154'))
  assert.equal(created.item.openUrl, `http://localhost:${upstreamPort}/`)
  const edited = await api(`/api/ports/${upstreamPort}`, {
    method: 'PATCH', body: JSON.stringify({ name: '集成验证-已编辑', protocol: 'http' }),
  })
  assert.equal(edited.item.name, '集成验证-已编辑')
  assert.equal(edited.item.port, upstreamPort)
  const healthMeta = JSON.parse((await request('/health')).text)
  assert.equal(healthMeta.version, '5.0.1')
  const ui = await request('/app/fn-port-relay/')
  assert.equal(ui.status, 200)
  assert.ok(ui.text.includes('scan-type-filter'))
  assert.ok(ui.text.includes('type-scroll'))
  assert.ok(ui.text.includes('data-type="fnos_app"'))
  assert.ok(ui.text.includes('data-close-dialog'))
  const uiJs = await request('/app/fn-port-relay/app.js?v=5.0.1')
  assert.equal(uiJs.status, 200)
  assert.ok(uiJs.text.includes('port-details'))
  assert.ok(uiJs.text.includes('openEditDialog'))
  assert.ok(uiJs.text.includes('enabledTools'))
  assert.ok(uiJs.text.includes('hashchange'))
  assert.ok(uiJs.text.includes('initNetdiag'))
  assert.ok(uiJs.text.includes('initMonitor'))
  assert.ok(uiJs.text.includes('initStorage'))
  assert.ok(uiJs.text.includes('createAppsController'))
  assert.ok(uiJs.text.includes('refreshAfterAppsChange'))
  assert.ok(uiJs.text.includes('netdiag'))
  assert.ok(!uiJs.text.includes('initBookmarks'))
  const uiAppsJs = await request('/app/fn-port-relay/apps.js?v=5.0.1')
  assert.equal(uiAppsJs.status, 200)
  assert.ok(uiAppsJs.text.includes('createAppsController'))
  assert.ok(uiAppsJs.text.includes("api('api/sources/preview'"))
  assert.ok(uiAppsJs.text.includes("api('api/update/check'"))
  assert.ok(uiAppsJs.text.includes('runAction'))
  const anonymousAppsJs = await request('/app/fn-port-relay/apps.js', {
    headers: { 'x-trim-userid': '', 'x-trim-isadmin': '' },
  })
  assert.equal(anonymousAppsJs.status, 403)
  const uiCss = await request('/app/fn-port-relay/style.css?v=5.0.1')
  assert.equal(uiCss.status, 200)
  assert.ok(uiCss.text.includes('.port-row'))
  assert.ok(uiCss.text.includes('.tool-toggle-row'))
  assert.ok(uiCss.text.includes('.netdiag-summary'))
  assert.ok(uiCss.text.includes('.monitor-cards'))
  assert.ok(uiCss.text.includes('.monitor-chart-svg'))
  assert.ok(uiCss.text.includes('.storage-result'))
  assert.ok(uiCss.text.includes('.storage-table-head'))
  assert.ok(uiCss.text.includes('.storage-tree-row'))
  assert.ok(uiCss.text.includes('.storage-tree-toggle'))
  assert.ok(uiCss.text.includes('.storage-tree-more'))
  assert.ok(uiCss.text.includes('.storage-row-progress'))
  assert.ok(uiCss.text.includes('.storage-context-menu'))
  assert.ok(uiCss.text.includes('.storage-chart-style-button'))
  assert.ok(uiCss.text.includes('.storage-statusbar'))
  assert.ok(uiCss.text.includes('.apps-grid'))
  assert.ok(uiCss.text.includes('.sidebar-update-box'))
  const defaultIcon = await request('/app/fn-port-relay/images/service-default.svg')
  assert.equal(defaultIcon.status, 200)
  assert.ok(defaultIcon.text.includes('<svg'))
  assert.ok(ui.text.includes('sidebar'))
  assert.ok(ui.text.includes('view-scan'))
  assert.ok(ui.text.includes('view-home'))
  assert.ok(ui.text.includes('view-settings'))
  assert.ok(ui.text.includes('view-netdiag'))
  assert.ok(ui.text.includes('view-monitor'))
  assert.ok(ui.text.includes('data-tool="monitor"'))
  assert.ok(ui.text.includes('id="monitor-refresh"'))
  assert.ok(ui.text.includes('id="monitor-charts"'))
  assert.ok(ui.text.includes('view-storage'))
  assert.ok(ui.text.includes('data-tool="storage"'))
  assert.ok(ui.text.includes('id="storage-scan-button"'))
  assert.ok(ui.text.includes('id="storage-tree"'))
  assert.ok(ui.text.includes('role="tree"'))
  assert.ok(ui.text.includes('id="storage-tree-search"'))
  assert.ok(ui.text.includes('id="storage-tree-search-clear"'))
  assert.ok(ui.text.includes('id="storage-tree-collapse"'))
  assert.ok(ui.text.includes('id="storage-tree-empty"'))
  assert.ok(ui.text.includes('id="storage-treemap"'))
  assert.ok(ui.text.includes('class="storage-table-head"'))
  assert.ok(ui.text.includes('id="storage-status-total"'))
  assert.ok(ui.text.includes('id="storage-status-selection"'))
  assert.ok(ui.text.includes('id="storage-context-menu"'))
  assert.ok(ui.text.includes('id="storage-actions-button"'))
  assert.ok(ui.text.includes('id="storage-chart-style-button"'))
  assert.ok(!ui.text.includes('id="storage-copy-button"'))
  assert.ok(!ui.text.includes('id="storage-children"'))
  assert.ok(!ui.text.includes('id="storage-types"'))
  assert.ok(!ui.text.includes('id="storage-recent"'))
  assert.ok(!ui.text.includes('id="storage-topfiles"'))
  assert.ok(!ui.text.includes('id="storage-changes"'))
  assert.ok(!ui.text.includes('id="storage-dup-button"'))
  assert.ok(ui.text.includes('data-tool="netdiag"'))
  assert.ok(ui.text.includes('id="netdiag-check-button"'))
  assert.ok(!ui.text.includes('id="tool-manage"'))
  assert.ok(ui.text.includes('id="app-config-dialog"'))
  assert.ok(ui.text.includes('id="my-apps-nav"'))
  assert.ok(ui.text.includes('id="nav-apps-link"'))
  assert.ok(ui.text.includes('id="view-apps"'))
  assert.ok(ui.text.includes('id="apps-grid"'))
  assert.ok(ui.text.includes('id="apps-config-dialog"'))
  assert.ok(ui.text.includes('id="app-action-dialog"'))
  assert.ok(ui.text.includes('id="update-dialog"'))
  assert.ok(ui.text.includes('id="footer-update-check"'))
  assert.ok(ui.text.includes('id="footer-github"'))
  assert.ok(ui.text.includes('id="footer-gitee"'))
  assert.ok(ui.text.includes('id="view-app"'))
  assert.ok(ui.text.includes('id="app-view-body"'))
  assert.ok(!ui.text.includes('name="enabledTools"'))
  assert.ok(!ui.text.includes('id="restore-all-tools"'))
  assert.ok(ui.text.includes('id="home-tools-empty"'))
  assert.ok(ui.text.includes('data-tool="mappings"'))
  assert.ok(ui.text.includes('data-tool="scan"'))
  assert.ok(!ui.text.includes('data-tool-group="network"'))
  assert.ok(!ui.text.includes('view-bookmarks'))
  assert.ok(!ui.text.includes('view-topology'))
  assert.ok(!ui.text.includes('tools.css'))
  assert.ok(ui.text.includes('飞牛工具箱'))
  assert.ok(ui.text.includes('mobile-menu-button'))
  assert.match(ui.headers['content-security-policy'], /script-src 'self'/)
  assert.match(ui.headers['content-security-policy'], /img-src 'self' data:;/)
  assert.ok(!ui.headers['content-security-policy'].includes('unsafe-inline'))
  const removedAsset = await request('/app/fn-port-relay/vendor/pica.mjs')
  assert.equal(removedAsset.status, 404)
  const traversal = await request('/app/fn-port-relay/lib/../manifest')
  assert.equal(traversal.status, 404)
  const netdiagJs = await request('/app/fn-port-relay/tools/netdiag.js')
  assert.equal(netdiagJs.status, 200)
  assert.ok(netdiagJs.text.includes('initNetdiag'))
  assert.ok(netdiagJs.text.includes('api/netdiag'))
  const anonymousNetdiagAsset = await request('/app/fn-port-relay/tools/netdiag.js', {
    headers: { 'x-trim-userid': '', 'x-trim-isadmin': '' },
  })
  assert.equal(anonymousNetdiagAsset.status, 403)
  const monitorJs = await request('/app/fn-port-relay/tools/monitor.js')
  assert.equal(monitorJs.status, 200)
  assert.ok(monitorJs.text.includes('initMonitor'))
  assert.ok(monitorJs.text.includes('api/monitor/overview'))
  const anonymousMonitorAsset = await request('/app/fn-port-relay/tools/monitor.js', {
    headers: { 'x-trim-userid': '', 'x-trim-isadmin': '' },
  })
  assert.equal(anonymousMonitorAsset.status, 403)
  const storageJs = await request('/app/fn-port-relay/tools/storage.js')
  assert.equal(storageJs.status, 200)
  assert.ok(storageJs.text.includes('initStorage'))
  assert.ok(storageJs.text.includes('api/storage/scan'))
  assert.ok(storageJs.text.includes('data-storage-tree-toggle'))
  assert.ok(storageJs.text.includes('data-storage-tree-more'))
  assert.ok(storageJs.text.includes('TREE_PAGE_SIZE = 60'))
  assert.ok(storageJs.text.includes('ArrowRight'))
  assert.ok(storageJs.text.includes('ArrowLeft'))
  assert.ok(storageJs.text.includes('selectDir'))
  assert.ok(storageJs.text.includes('hasUnrecordedContent'))
  assert.ok(storageJs.text.includes('storage-status-total'))
  assert.ok(storageJs.text.includes('storage-context-menu'))
  assert.ok(storageJs.text.includes('复制完整地址'))
  assert.ok(storageJs.text.includes('drawSunburst'))
  assert.ok(storageJs.text.includes('drawBars'))
  assert.ok(storageJs.text.includes('storage-row-progress'))
  assert.equal(storageJs.text.includes('api/storage/duplicates'), false)
  assert.equal(storageJs.headers['cache-control'], 'no-cache')
  assert.deepEqual(storageJs.headers['content-type'], 'text/javascript; charset=utf-8')
  const anonymousStorageAsset = await request('/app/fn-port-relay/tools/storage.js', {
    headers: { 'x-trim-userid': '', 'x-trim-isadmin': '' },
  })
  assert.equal(anonymousStorageAsset.status, 403)
  const sdk = await request('/app/fn-port-relay/vendor/trimapp.js')
  assert.equal(sdk.status, 200)
  assert.ok(sdk.text.includes('TrimApp'))
  const health = await request(`/p/${upstreamPort}/health?x=1`)
  const data = JSON.parse(health.text)
  assert.equal(data.url, '/health?x=1')
  assert.equal(data.forwardedHost, 'localhost')
  const status = await api('/api/ports/status')
  assert.equal(status.items.find(item => item.port === upstreamPort)?.online, true)
  if (scanDataPath) {
    const scan = await api('/api/scan')
    const item = scan.items.find(entry => entry.port === upstreamPort)
    assert.equal(item?.owner?.type, 'fnos_app')
    assert.equal(item?.owner?.name, '集成验证应用')
    assert.equal(item?.web?.is_web, true)
    assert.equal(item?.web?.title, '集成验证服务')
    assert.equal(item?.reachability, 'external')
    assert.match(item?.directUrl || '', new RegExp(`^http://[^/]+:${upstreamPort}/$`))
    assert.equal(item?.relayUrl, `http://localhost/app/fn-port-relay/p/${upstreamPort}/`)
    assert.equal(scan.summary.fnos_app, 1)
  }
  const redirect = await request(`/app/fn-port-relay/p/${upstreamPort}`)
  assert.equal(redirect.status, 308)
  assert.equal(redirect.headers.location, `/app/fn-port-relay/p/${upstreamPort}/`)

  const key = Buffer.from('relay-integration').toString('base64')
  const frame = await new Promise((resolve, reject) => {
    const socket = net.connect({ path: socketPath })
    let text = ''
    const timer = setTimeout(() => { socket.destroy(); reject(new Error('WebSocket upgrade timeout')) }, 3000)
    socket.on('connect', () => socket.write(`GET /p/${upstreamPort}/socket HTTP/1.1\r\nHost: localhost\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: ${key}\r\nSec-WebSocket-Version: 13\r\n\r\n`))
    socket.on('data', chunk => {
      text += chunk.toString()
      if (text.includes('101 Switching Protocols')) {
        clearTimeout(timer)
        socket.end()
        resolve(text)
      }
    })
    socket.on('error', reject)
  })
  assert.ok(frame.includes('101 Switching Protocols'))

  await api(`/api/ports/${upstreamPort}`, { method: 'PATCH', body: JSON.stringify({ enabled: false }) })
  const disabled = await request(`/p/${upstreamPort}/health`)
  assert.equal(disabled.status, 503)
  await api(`/api/ports/${upstreamPort}`, { method: 'DELETE' })
  await api('/api/ports', {
    method: 'POST', body: JSON.stringify({ name: '迁移测试', port: upstreamPort, protocol: 'http' }),
  })
  const moved = await api(`/api/ports/${upstreamPort}`, {
    method: 'PATCH', body: JSON.stringify({ port: upstreamPort + 1, name: '迁移后' }),
  })
  assert.equal(moved.item.port, upstreamPort + 1)
  assert.equal(moved.item.name, '迁移后')
  const afterMove = await api('/api/ports')
  assert.equal(afterMove.items.some(item => item.port === upstreamPort), false)
  assert.equal(afterMove.items.some(item => item.port === upstreamPort + 1 && item.name === '迁移后'), true)
  await api(`/api/ports/${upstreamPort + 1}`, { method: 'DELETE' })

  await api('/api/ports', {
    method: 'POST', body: JSON.stringify({ name: '卸载验证', port: upstreamPort, protocol: 'http' }),
  })
  const uninstallMonitor = await api('/api/apps/fn.toolbox.monitor/uninstall', { method: 'POST', body: '{}' })
  assert.equal(uninstallMonitor.uninstalled, true)
  assert.equal(uninstallMonitor.resources.backgroundTasks, 0)
  assert.equal(uninstallMonitor.resources.monitorActive, false)
  const monitorAfterUninstall = await request('/api/monitor/overview')
  assert.equal(monitorAfterUninstall.status, 409)
  const monitorResources = await api('/api/apps/fn.toolbox.monitor/resources')
  assert.equal(monitorResources.installed, false)
  assert.equal(monitorResources.resources.backgroundTasks, 0)
  const uninstallStorage = await api('/api/apps/fn.toolbox.storage/uninstall', { method: 'POST', body: '{}' })
  assert.equal(uninstallStorage.resources.backgroundTasks, 0)
  assert.equal((await request('/api/storage/overview')).status, 409)
  const uninstallMappings = await api('/api/apps/fn.toolbox.mappings/uninstall', { method: 'POST', body: '{}' })
  assert.equal(uninstallMappings.uninstalled, true)
  const proxyAfterUninstall = await request(`/p/${upstreamPort}/health`)
  assert.equal(proxyAfterUninstall.status, 503)
  assert.equal((await request('/api/ports')).status, 409)
  await api('/api/apps/fn.toolbox.netdiag/uninstall', { method: 'POST', body: '{}' })
  assert.equal((await request('/api/netdiag')).status, 409)
  await api('/api/apps/fn.toolbox.scan/uninstall', { method: 'POST', body: '{}' })
  assert.equal((await request('/api/scan')).status, 409)
  const emptySettings = await api('/api/settings')
  assert.deepEqual(emptySettings.enabledTools, [])
  const emptyApps = await api('/api/apps')
  assert.equal(emptyApps.installedCount, 0)
  assert.equal(emptyApps.apps.length, 5)
  assert.deepEqual((await api('/api/navigation')).items, [])
  console.log('INTEGRATION_OK http-query gateway-redirect websocket disabled-state monitor storage apps lifecycle')
} finally {
  await new Promise(resolve => upstream.close(resolve))
}
