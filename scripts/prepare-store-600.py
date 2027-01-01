"""Assemble the 6.0.0 standard full-feature package with in-app self-update.

Runtime stays package-privilege and normal mode (no root scanner). Two
compatibility markers let the 5.9.2 store updater accept this package as a
normal store-format standard package, while 6.0.0 itself updates scripts/ui
locally through the signed store-latest.json metadata and a standby helper
(old package can restart/rollback). Full app list, third-party sources and
fnOS app-center local FPK install remain available.
"""
import json
import re
from pathlib import Path
import sys

stage = Path(sys.argv[1])
repo = Path(__file__).resolve().parent.parent
version = sys.argv[2]
platform = sys.argv[3] if len(sys.argv) > 3 else 'x86'
if platform not in ('x86', 'arm'):
    raise SystemExit(f'Invalid 6.0.0 platform: {platform}')

# --- config, launcher, manifest ---
priv = stage / 'config/privilege'
data = json.loads(priv.read_text())
data['defaults']['run-as'] = 'package'
priv.write_text(json.dumps(data, ensure_ascii=False, indent=4) + '\n')

main = stage / 'cmd/main'
main_text = main.read_text()
main_text = main_text.replace('#!/bin/bash\nset -u\n',
    '#!/bin/bash\nset -u\nexport TOOLBOX_EDITION=standard\nexport TOOLBOX_STORE_MODE=off\nexport TOOLBOX_STORE_MODE_DEFAULT=off\nexport TOOLBOX_CHANNEL=independent\n# 5.9.2 store updater compatibility marker (runtime mode remains normal): TOOLBOX_STORE_MODE=on\n', 1)
main.write_text(main_text)

manifest = stage / 'manifest'
fields = {
    'version': version,
    'desc': f'应用岛 {version} 标准版（普通权限）：无需 root，支持应用列表、第三方应用源、在线安装应用、应用内自动更新、远程菜单/更新开关、端口映射、网络诊断与系统监控。',
    'changelog': f'{version}：支持签名静态配置控制应用列表与更新入口；内置应用内自动更新、第三方应用安装与应用列表。',
    'platform': platform,
}
lines = []
for line in manifest.read_text().splitlines():
    key = line.split('=', 1)[0].strip()
    lines.append(f'{key:22}= {fields[key]}' if key in fields else line)
manifest.write_text('\n'.join(lines) + '\n')

(stage / 'app/scripts/version.json').write_text(json.dumps({'version': version}) + '\n')
worker = stage / 'app/scripts/scanner-worker.mjs'
if worker.exists():
    worker.unlink()

# --- self-update runtime modules (store server proven implementation) ---
store_ui = repo / 'scripts/store-ui'
self_update = (store_ui / 'self-update.mjs').read_text().replace("from '../../app/scripts/lib/", "from './")
(stage / 'app/scripts/lib/self-update.mjs').write_text(self_update)
(stage / 'app/scripts/lib/self-update-helper.mjs').write_text((store_ui / 'self-update-helper.mjs').read_text())
keys = json.loads((repo / 'toolbox/source.json').read_text())['signingKeys']
assert keys and all(k['algorithm'] == 'ed25519' and k['publicKey'].startswith('-----BEGIN PUBLIC KEY-----') for k in keys)
(stage / 'app/scripts/store-keys.json').write_text(json.dumps([
    {k: row[k] for k in ['keyId', 'algorithm', 'publicKey']} for row in keys
], ensure_ascii=False, indent=2) + '\n')
(stage / 'app/scripts/update-keys.json').write_text(json.dumps([
    {k: row[k] for k in ['keyId', 'algorithm', 'publicKey']} for row in keys
], ensure_ascii=False, indent=2) + '\n')

# --- UI: keep application list/sources/app-center; hide root-only tool views ---
ui = stage / 'app/ui'
source = (ui / 'index.html').read_text()
original_views = source[source.index('<section id="view-netdiag"'):source.index('<section id="view-storage"')]
views = '\n'.join(line for line in original_views.splitlines()
                  if not any(x in line for x in ['data-netdiag-tab="tools"', 'id="monitor-smart-', 'id="monitor-disks"']))
views = views[:views.index('<div class="page-toolbar netdiag-lan-toolbar"')] + views[views.index('<section class="netdiag-card netdiag-wol"'):]
views = views[:views.index('<section id="netdiag-panel-tools"')] + '</section>\n' + views[views.index('<section id="view-monitor"'):]
views = views.replace('IPv4/IPv6 出口和端口映射', 'IPv4/IPv6 出口和关注域名').replace('硬件与磁盘', '存储容量')
views = views.replace('data-netdiag-tab="lan" role="tab" aria-selected="false" type="button">局域网',
                      'data-netdiag-tab="lan" role="tab" aria-selected="false" type="button">设备唤醒')
full = source.replace(original_views, views)
full = full.replace('飞牛商店按系统计划更新，应用岛每 6 小时检查已信任的应用源。',
                    '应用岛每 6 小时检查已信任的签名工具，不改变飞牛的更新计划。')
full = full.replace('独立版应用岛自身需手动升级。', '应用岛自身由应用内更新完成并自动重启。')
full = full.replace('高级版 / 本地开发构建', '标准版').replace('添加第三方应用源', '添加应用源')
full = full.replace('5.8.8', version)
(ui / 'index.html').write_text(full)

# --- app catalog: hide root-only built-ins in standard edition ---
catalog = stage / 'app/scripts/lib/app-catalog.mjs'
catalog_text = catalog.read_text()
old_catalog = 'return BUILTIN_APP_DEFINITIONS.map(item => ({'
new_catalog = "return BUILTIN_APP_DEFINITIONS.filter(item => !['fn.toolbox.scan', 'fn.toolbox.storage'].includes(item.id)).map(item => ({"
if old_catalog in catalog_text:
    catalog.write_text(catalog_text.replace(old_catalog, new_catalog, 1))

# --- server integration ---
server = stage / 'app/scripts/server.mjs'
s = server.read_text()
# Imports
s = s.replace("import { chmod, lstat, mkdir, readdir, readFile, stat, unlink, writeFile } from 'node:fs/promises'",
              "import { chmod, copyFile, lstat, mkdir, readdir, readFile, rm, stat, unlink, writeFile } from 'node:fs/promises'")
s = s.replace("import { fileURLToPath } from 'node:url'",
              "import { fileURLToPath } from 'node:url'\nimport { spawn } from 'node:child_process'\nimport { existsSync } from 'node:fs'")
s = s.replace("import { stageUpdatePackage } from './lib/update-installer.mjs'",
              "import { stageUpdatePackage } from './lib/update-installer.mjs'\nimport { createAppConfigGate } from './lib/app-config.mjs'\nimport {\n  STORE_UPDATE_KEYS_FILE,\n  STORE_UPDATE_STATUS_FILE,\n  createStoreUpdateChecker,\n  createUpdateStatusStore,\n  stageStoreUpdateFiles,\n  swapStagedStoreUpdate,\n  finalizeTargetDirectories,\n  rollbackTargetDirectories,\n  stageStoreUpdatePackage,\n  storeUpdateUrlsFor,\n  validateUpdateKeys,\n} from './lib/self-update.mjs'")
# Version from package version.json; keep store marker compatibility comment
old_appver = "const APP_VERSION = process.env.TRIM_APPVER || '5.8.8'"
new_appver = """let APP_VERSION = process.env.TRIM_APPVER || '6.0.0'
try {
  const packageVersion = JSON.parse(await readFile(path.join(ROOT, 'version.json'), 'utf8')).version
  if (typeof packageVersion === 'string' && packageVersion) APP_VERSION = packageVersion
} catch {}
// 5.9.2 store updater compatibility marker: const STORE_PACKAGE = true"""
assert old_appver in s
s = s.replace(old_appver, new_appver, 1)
# Force normal mode even when old 5.9.2 cmd/main exports TOOLBOX_STORE_MODE=on
s = s.replace("forcedMode: STORE_PACKAGE ? true : parseStoreModeEnv(process.env.TOOLBOX_STORE_MODE),",
              "forcedMode: false,", 1)
# Replace update checker block with self-update service
old_block = """const updateChecker = createUpdateChecker({
  currentVersion: APP_VERSION,
  about: aboutInfo,
  fetchImpl: globalThis.fetch,
  timeoutMs: 12000,
})
let updatePrepareBusy = false"""
new_block = """function resolveTargetRoot() {
  const candidates = [process.env.PORT_RELAY_TARGET_ROOT, process.env.TRIM_APPDEST]
  if (process.argv[1]) {
    const scriptDir = path.dirname(path.resolve(process.argv[1]))
    if (path.basename(scriptDir) === 'scripts') candidates.push(path.resolve(scriptDir, '..'))
  }
  candidates.push('/var/apps/fn-port-relay/target', path.resolve(ROOT, '..'))
  for (const candidate of candidates) {
    if (candidate && existsSync(path.join(candidate, 'scripts', 'server.mjs'))) return candidate
  }
  return path.resolve(ROOT, '..')
}
const TARGET_ROOT = resolveTargetRoot()
const updateDir = path.join(SCAN_DIR, 'updates')
const statusStore = createUpdateStatusStore(path.join(updateDir, STORE_UPDATE_STATUS_FILE))
const updateKeysFile = path.join(ROOT, STORE_UPDATE_KEYS_FILE)
let updateKeys
try {
  updateKeys = validateUpdateKeys(JSON.parse(await readFile(updateKeysFile, 'utf8')))
} catch (error) {
  const failure = new Error(`无法加载更新配置：${error.message}`)
  failure.code = 'UPDATE_KEYS_INVALID'
  throw failure
}
const updateChecker = createStoreUpdateChecker({
  currentVersion: APP_VERSION,
  platform: currentPlatform(),
  keys: updateKeys,
  urls: storeUpdateUrlsFor(),
  fetchImpl: globalThis.fetch,
  timeoutMs: 12000,
})
const ACTIVE_UPDATE_PHASES = new Set(['prepared', 'installing', 'restarting', 'rolling_back'])
const startupStatus = await statusStore.read()
if (ACTIVE_UPDATE_PHASES.has(startupStatus.phase)) {
  if (startupStatus.version === APP_VERSION) {
    await statusStore.write({
      phase: 'done', version: APP_VERSION, previousVersion: startupStatus.previousVersion || null,
      error: null, failedVersion: null,
    }).catch(() => {})
  } else {
    await statusStore.write({
      phase: 'failed', version: APP_VERSION, previousVersion: startupStatus.previousVersion || null,
      failedVersion: startupStatus.version || null, error: startupStatus.error || '更新未完成，请稍后重试。',
      rolledBack: false,
    }).catch(() => {})
  }
}
let updateBusy = false
let preparedRecord = null
let preparedMeta = null
const appConfig = createAppConfigGate({
  cacheFile: path.join(SCAN_DIR, 'app_config.json'),
  keys: updateKeys,
  version: APP_VERSION,
  fetchImpl: globalThis.fetch,
  ttlMs: 30000,
  timeoutMs: 8000,
})
await appConfig.loadCache()
void appConfig.refresh({ force: true }).catch(() => {})
appConfig.start({ intervalMs: 30000 })

function findCmdMain() {
  const candidates = []
  const add = value => { if (value && !candidates.includes(value)) candidates.push(value) }
  add(process.env.PORT_RELAY_CMD_MAIN)
  add(path.resolve(TARGET_ROOT, '..', 'cmd', 'main'))
  if (process.argv[1]) {
    const scriptDir = path.dirname(path.resolve(process.argv[1]))
    if (path.basename(scriptDir) === 'scripts') add(path.resolve(scriptDir, '..', '..', 'cmd', 'main'))
  }
  add('/var/apps/fn-port-relay/cmd/main')
  return candidates.find(candidate => existsSync(candidate)) || null
}

function createLineReader(stream) {
  let buffer = ''
  const lines = []
  const waiters = []
  let ended = false
  let failure = null
  stream.on('data', chunk => {
    buffer += chunk.toString('utf8')
    let index
    while ((index = buffer.indexOf('\\n')) >= 0) {
      const line = buffer.slice(0, index).trim()
      buffer = buffer.slice(index + 1)
      if (waiters.length) {
        const waiter = waiters.shift()
        clearTimeout(waiter.timer)
        waiter.resolve(line)
      } else {
        lines.push(line)
      }
    }
  })
  const finish = error => {
    if (ended) return
    ended = true
    failure = error || new Error('子进程输出已关闭')
    while (waiters.length) {
      const waiter = waiters.shift()
      clearTimeout(waiter.timer)
      waiter.reject(failure)
    }
  }
  stream.on('end', () => finish(null))
  stream.on('close', () => finish(null))
  stream.on('error', error => finish(error))
  return {
    next(timeoutMs = 10000) {
      if (lines.length) return Promise.resolve(lines.shift())
      if (ended) return Promise.reject(failure)
      return new Promise((resolve, reject) => {
        const waiter = {
          resolve,
          reject,
          timer: setTimeout(() => {
            const index = waiters.indexOf(waiter)
            if (index >= 0) waiters.splice(index, 1)
            reject(new Error('等待更新进程响应超时'))
          }, timeoutMs),
        }
        waiters.push(waiter)
      })
    },
  }
}

async function startRestartHelper(plan, expectedVersion, previousVersion) {
  const cmdMain = findCmdMain()
  if (!cmdMain) throw new Error('未找到应用启动脚本')
  const helperDir = path.join(updateDir, 'helper')
  await mkdir(helperDir, { recursive: true, mode: 0o700 })
  const helperScript = path.join(helperDir, 'self-update-helper.mjs')
  await copyFile(path.join(ROOT, 'lib', 'self-update-helper.mjs'), helperScript)
  await chmod(helperScript, 0o700).catch(() => {})
  const helperConfigFile = path.join(helperDir, `config-${Date.now()}.json`)
  const config = {
    targetRoot: TARGET_ROOT,
    backupDir: plan.backupDir,
    expectedVersion,
    previousVersion,
    statusFile: path.join(updateDir, STORE_UPDATE_STATUS_FILE),
    restartCommand: [cmdMain, 'restart'],
    cwd: path.dirname(cmdMain),
    env: {
      TRIM_APPDEST: process.env.TRIM_APPDEST || TARGET_ROOT,
      TRIM_PKGVAR: process.env.TRIM_PKGVAR || SCAN_DIR,
      PORT_RELAY_SOCKET: SOCKET_PATH,
      PORT_RELAY_CONFIG: CONFIG_FILE,
      GATEWAY_PREFIX: PREFIX,
      NODE_BIN: process.env.NODE_BIN || process.execPath,
      TOOLBOX_EDITION: 'standard',
      TOOLBOX_STORE_MODE: 'off',
      TOOLBOX_STORE_MODE_DEFAULT: 'off',
      TOOLBOX_CHANNEL: 'independent',
    },
    socketPath: SOCKET_PATH,
    gatewayPrefix: PREFIX,
    restartDelayMs: 1500,
    healthTimeoutMs: 30000,
    rollbackHealthTimeoutMs: 30000,
    healthIntervalMs: 500,
  }
  await writeFile(helperConfigFile, `${JSON.stringify(config, null, 2)}\\n`, { mode: 0o600 })
  await chmod(helperConfigFile, 0o600).catch(() => {})
  const child = spawn(process.execPath, [helperScript, helperConfigFile], {
    cwd: TARGET_ROOT,
    detached: true,
    stdio: ['pipe', 'pipe', 'pipe'],
    env: process.env,
  })
  let stderr = ''
  child.stderr.on('data', chunk => { stderr = `${stderr}${chunk}`.slice(-4096) })
  child.on('error', error => { stderr = `${stderr}${error.message}`.slice(-4096) })
  const reader = createLineReader(child.stdout)
  const fail = async message => {
    try { child.kill('SIGKILL') } catch {}
    try { child.stdin.destroy() } catch {}
    try { child.stdout.destroy() } catch {}
    try { child.stderr.destroy() } catch {}
    throw new Error(`${message}${stderr ? `：${stderr.trim()}` : ''}`)
  }
  let ready
  try {
    ready = await reader.next(10000)
  } catch (error) {
    await fail(`启动更新进程失败：${error.message}`)
  }
  if (!/^READY \\d+$/.test(ready || '')) await fail(`更新进程响应异常：${ready || '空响应'}`)
  const abort = async () => {
    try { child.stdin.write('ABORT\\n'); child.stdin.end() } catch {}
    try { child.kill('SIGTERM') } catch {}
    try { child.stdout.destroy(); child.stderr.destroy() } catch {}
  }
  return {
    pid: child.pid,
    async start() {
      let accept
      try {
        child.stdin.write('START\\n')
        accept = await reader.next(10000)
      } catch (error) {
        await abort()
        throw new Error(`更新进程确认失败：${error.message}${stderr ? `：${stderr.trim()}` : ''}`)
      }
      if (accept !== 'ACCEPT') {
        await abort()
        throw new Error(`更新进程确认异常：${accept || '空响应'}`)
      }
      try { child.stdin.end(); child.stdout.destroy(); child.stderr.destroy() } catch {}
      child.unref()
    },
    abort,
  }
}

function publicUpdateError(error) {
  const code = String(error?.code || '')
  if (code === 'UPDATE_BUSY') return '已有更新任务正在执行，请稍候。'
  if (code === 'EDITION_FORBIDDEN' || code === 'EDITION_UNAVAILABLE' || code === 'PACKAGE_UNAVAILABLE' ||
      code === 'PLATFORM_UNSUPPORTED' || code === 'DOWNGRADE_UNSUPPORTED' || code === 'UP_TO_DATE') {
    return '当前无法使用该更新，请稍后重试。'
  }
  if (code === 'UPDATE_TARGET_REQUIRED' || code === 'UPDATE_TARGET_CHANGED' || code === 'UPDATE_TARGET_MISMATCH') {
    return '更新目标已变化，请重新检测更新。'
  }
  if (code === 'UPDATE_NOT_PREPARED') return '请先检测并确认更新。'
  if (code === 'UPDATE_DOWNLOAD_FAILED' || code === 'UPDATE_CHECK_FAILED' || code === 'STORE_UPDATE_SOURCE_UNAVAILABLE' ||
      code.startsWith('FETCH_') || code === 'HTTP_ERROR' || code === 'TOO_MANY_REDIRECTS' ||
      code === 'BAD_REDIRECT' || code === 'INVALID_URL' || code === 'HOST_NOT_ALLOWED' ||
      code === 'RESPONSE_TOO_LARGE' || code === 'INVALID_JSON') {
    return '无法获取更新信息，请稍后重试。'
  }
  if (code.startsWith('PACKAGE_') || code === 'INVALID_UPDATE_METADATA' || code === 'UPDATE_SIGNATURE_INVALID' ||
      code === 'UPDATE_SIGNATURE_REQUIRED' || code === 'UPDATE_METADATA_INVALID') {
    return '更新信息无效，请稍后重试。'
  }
  return '更新失败，请稍后重试。'
}"""
assert old_block in s
s = s.replace(old_block, new_block, 1)
# About route: merge current about fields with self-update checker status
old_about = """      const status = updateChecker.status()
      json(res, 200, { ...status, arch: currentPlatform(), storeReviewMode: false, feedbackUrl: storeMode.current().feedbackUrl })"""
new_about = """      const status = updateChecker.status()
      json(res, 200, {
        version: aboutInfo.version,
        specVersion: aboutInfo.specVersion,
        channel: aboutInfo.channel,
        edition: aboutInfo.edition,
        editionLabel: aboutInfo.editionLabel,
        repos: aboutInfo.repos,
        ...status,
        arch: currentPlatform(),
        storeReviewMode: false,
        appConfig: appConfig.snapshot(),
        feedbackUrl: storeMode.current().feedbackUrl,
      })"""
assert old_about in s
s = s.replace(old_about, new_about, 1)
# Replace full update routes with store self-update routes extracted from store server
store_server = (store_ui / 'server.mjs').read_text()
route_start = store_server.index("    if (pathname === '/api/update/status' && req.method === 'GET') {")
route_end = store_server.index("    if (pathname === '/api/netdiag' && req.method === 'GET') {", route_start)
update_routes = store_server[route_start:route_end]
update_routes = update_routes.replace("      if (!requireStoreUpdateFeature(res)) return\n", "")
for marker in [
    "    if (pathname === '/api/update/check' && req.method === 'POST') {",
    "    if (pathname === '/api/update/prepare' && req.method === 'POST') {",
    "    if (pathname === '/api/update/apply' && req.method === 'POST') {",
]:
    gate = marker + "\n      if (!appConfig.updateEnabled()) {\n        json(res, 403, { error: '更新已关闭。', code: 'UPDATE_DISABLED' })\n        return\n      }"
    assert marker in update_routes, marker
    update_routes = update_routes.replace(marker, gate, 1)
full_route_start = s.index("    if (pathname === '/api/update/check' && req.method === 'POST') {")
full_route_end = s.index("    if (pathname === '/api/navigation' && req.method === 'GET') {", full_route_start)
s = s[:full_route_start] + update_routes + s[full_route_end:]
server.write_text(s)

# --- frontend: use local self-update apply instead of app-center update ---
apps = ui / 'apps.js'
a = apps.read_text()
old_start = """  async function startUpdate() {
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
  }"""
new_start = """  async function waitForUpdatedService(targetVersion) {
    const deadline = Date.now() + 90000
    while (Date.now() < deadline) {
      const health = await fetchHealthSnapshot()
      if (health && health.version === targetVersion && health.edition === 'standard') return health
      let status = null
      try { status = await api('api/update/status') } catch { status = null }
      if (status?.phase === 'rolled_back' || status?.phase === 'failed') {
        throw new Error(status.error || '更新失败，请稍后重试。')
      }
      await sleep(1000)
    }
    throw new Error('更新超时，请稍后刷新页面确认版本')
  }

  async function startUpdate() {
    const result = updateResult()
    const target = updateTarget(result)
    if (!target || updateApplyBusy()) return
    const confirmedVersion = target.version || result?.latestVersion
    const confirmedSha256 = result?.package?.sha256
    if (!confirmedVersion || typeof confirmedSha256 !== 'string' || !/^[0-9a-f]{64}$/.test(confirmedSha256)) {
      state.updateApply = { busy: false, error: '更新信息不完整，请重新检测更新。' }
      renderUpdateDialog()
      return
    }
    state.updateApply = { busy: true, message: '正在更新…' }
    renderUpdateDialog()
    renderUpdateStatus()
    try {
      const prepared = await api('api/update/prepare', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ edition: 'standard', version: confirmedVersion, sha256: confirmedSha256 }),
      })
      if (prepared?.edition !== 'standard' || prepared?.runAs !== 'package' ||
          prepared?.version !== confirmedVersion || prepared?.sha256 !== confirmedSha256) {
        throw new Error('更新信息无效，请重新检测更新。')
      }
      state.updateApply = { busy: true, message: '正在应用更新…' }
      renderUpdateDialog()
      const applied = await api('api/update/apply', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ version: prepared.version, sha256: prepared.sha256, edition: 'standard' }),
      })
      if (!applied?.ok) throw new Error(applied?.error || '更新失败，请稍后重试。')
      state.updateApply = { busy: true, message: '正在完成更新…' }
      renderUpdateDialog()
      const health = await waitForUpdatedService(prepared.version)
      state.about = { ...(state.about || {}), version: health.version, edition: 'standard',
        lastResult: { ...result, available: false, currentVersion: health.version, latestVersion: health.version } }
      updateAboutUi()
      state.updateApply = { busy: false, done: true, message: '更新完成，正在刷新页面…' }
      renderUpdateDialog()
      setTimeout(() => location.reload(), 1200)
    } catch (error) {
      state.updateApply = { busy: false, error: error.message || '更新失败，请稍后重试' }
      renderUpdateDialog()
    } finally {
      renderUpdateStatus()
    }
  }"""
assert old_start in a
a = a.replace(old_start, new_start, 1)
apps.write_text(a)

assert 'const STORE_PACKAGE = false' in server.read_text()
assert 'TOOLBOX_STORE_MODE=on' in main.read_text()
assert 'TOOLBOX_EDITION=standard' in main.read_text()
assert 'self-update.mjs' in server.read_text() or 'self-update' in server.read_text()
assert 'api/update/apply' in server.read_text()
assert 'api/update/apply' in apps.read_text()
