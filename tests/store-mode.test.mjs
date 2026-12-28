import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import {
  DEFAULT_STORE_MODE_URLS,
  createStoreModeGate,
  parseStoreModeConfig,
  parseStoreModeEnv,
  storeModeUrlsFromEnv,
} from '../app/scripts/lib/store-mode.mjs'

const ROOT = path.resolve(import.meta.dirname, '..')

async function freePort() {
  return await new Promise((resolve, reject) => {
    const server = net.createServer()
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const port = server.address().port
      server.close(() => resolve(port))
    })
  })
}

async function withServer(envExtra, fn) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'toolbox-store-mode-'))
  const port = await freePort()
  const server = spawn(process.execPath, [path.join(ROOT, 'app/scripts/server.mjs')], {
    cwd: ROOT,
    env: {
      ...process.env,
      GATEWAY_PREFIX: '/app/fn-port-relay',
      PORT_RELAY_TCP_PORT: String(port),
      PORT_RELAY_DEV_ADMIN: '1',
      PORT_RELAY_LAN_IP: '10.20.30.40',
      PORT_RELAY_CONFIG: path.join(dir, 'ports.json'),
      PORT_RELAY_SETTINGS: path.join(dir, 'settings.json'),
      PORT_RELAY_SCANNER_DIR: dir,
      PORT_RELAY_STORE_MODE_FILE: path.join(dir, 'store_mode.json'),
      TRIM_APPVER: '5.2.1',
      ...envExtra,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  const base = `http://127.0.0.1:${port}`
  try {
    let ready = false
    for (let i = 0; i < 100; i += 1) {
      try {
        const r = await fetch(`${base}/health`)
        if (r.ok) { ready = true; break }
      } catch {}
      await new Promise(resolve => setTimeout(resolve, 100))
    }
    assert.equal(ready, true, 'test server should start')
    await fn(base, dir)
  } finally {
    server.kill('SIGTERM')
    await new Promise(resolve => {
      if (server.exitCode !== null) { resolve(); return }
      const timer = setTimeout(() => { server.kill('SIGKILL'); resolve() }, 2000)
      server.once('exit', () => { clearTimeout(timer); resolve() })
    })
    await rm(dir, { recursive: true, force: true })
  }
}

test('远程开关配置解析、环境变量和默认顺序', () => {
  const parsed = parseStoreModeConfig(JSON.stringify({ schemaVersion: 1, storeReviewMode: true, updatedAt: '2026-12-28T00:00:00.000Z', note: '审核模式', feedbackUrl: 'https://s1.surveyplus.cn/lite/11705139738401792' }))
  assert.equal(parsed.storeReviewMode, true)
  assert.equal(parsed.note, '审核模式')
  assert.equal(parsed.feedbackUrl, 'https://s1.surveyplus.cn/lite/11705139738401792')
  assert.throws(() => parseStoreModeConfig(JSON.stringify({ schemaVersion: 1, storeReviewMode: true, feedbackUrl: 'http://example.com' })), /feedbackUrl/)
  assert.throws(() => parseStoreModeConfig('not-json'), error => error.code === 'STORE_MODE_INVALID')
  assert.throws(() => parseStoreModeConfig(JSON.stringify({ schemaVersion: 2, storeReviewMode: true })), /schemaVersion/)
  assert.throws(() => parseStoreModeConfig(JSON.stringify({ schemaVersion: 1, storeReviewMode: 'true' })), /布尔/)
  assert.equal(parseStoreModeEnv('on'), true)
  assert.equal(parseStoreModeEnv('off'), false)
  assert.equal(parseStoreModeEnv(''), null)
  assert.equal(parseStoreModeEnv('maybe'), null)
  assert.deepEqual(storeModeUrlsFromEnv(''), [...DEFAULT_STORE_MODE_URLS])
  assert.match(DEFAULT_STORE_MODE_URLS[0], /gitee\.com\/zhpjuyun\/fnos-toolbox\/raw\/main\/update\/store-mode\.json/)
  assert.throws(() => storeModeUrlsFromEnv('https://evil.example/store-mode.json'))
})

test('远程开关：Gitee 优先、GitHub 回退、失败缓存与 TTL/强制刷新', async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'toolbox-store-gate-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const cacheFile = path.join(dir, 'store_mode.json')
  let clock = 1_000_000
  const calls = []
  const urls = ['https://gitee.com/zhpjuyun/fnos-toolbox/raw/main/update/store-mode.json', 'https://raw.githubusercontent.com/qq85423296/fnos-toolbox/main/update/store-mode.json']
  let giteeOk = true
  let mode = true
  const fetchImpl = async (url) => {
    calls.push(String(url))
    if (String(url).startsWith(urls[0]) && !giteeOk) return new Response('down', { status: 503 })
    if (String(url).startsWith(urls[0]) || String(url).startsWith(urls[1])) {
      return new Response(JSON.stringify({ schemaVersion: 1, storeReviewMode: mode, updatedAt: '2026-12-28T00:00:00.000Z' }), { status: 200, headers: { 'content-type': 'application/json' } })
    }
    return new Response('not found', { status: 404 })
  }
  const gate = createStoreModeGate({ cacheFile, urls, fetchImpl, timeoutMs: 1000, ttlMs: 10_000, now: () => clock, defaultMode: true })
  assert.equal(gate.isReviewMode(), true)
  const first = await gate.refresh()
  assert.equal(first.storeReviewMode, true)
  assert.equal(first.source, 'gitee')
  assert.equal(calls.length, 1)
  assert.match(calls[0], /[?&]_=1000000/)
  assert.equal(JSON.parse(await readFile(cacheFile, 'utf8')).storeReviewMode, true)
  // TTL: no extra fetch until stale
  await gate.refresh()
  assert.equal(calls.length, 1)
  clock += 10_001
  mode = false
  const second = await gate.refresh()
  assert.equal(second.storeReviewMode, false)
  assert.equal(calls.length, 2)
  // Gitee failure falls back to GitHub
  clock += 10_001
  giteeOk = true
  const failingGitee = async (url) => {
    calls.push(String(url))
    if (String(url).startsWith(urls[0])) return new Response('down', { status: 503 })
    return new Response(JSON.stringify({ schemaVersion: 1, storeReviewMode: true }), { status: 200 })
  }
  const gate2 = createStoreModeGate({ cacheFile: path.join(dir, 'store_mode2.json'), urls, fetchImpl: failingGitee, timeoutMs: 1000, ttlMs: 0, now: () => clock, defaultMode: false })
  const fallback = await gate2.refresh({ force: true })
  assert.equal(fallback.storeReviewMode, true)
  assert.equal(fallback.source, 'github')
  // Invalid remote response keeps previous cached policy and records error
  const gate3 = createStoreModeGate({ cacheFile, urls, fetchImpl: async () => new Response('{"bad":true}', { status: 200 }), timeoutMs: 1000, ttlMs: 0, now: () => clock, defaultMode: true })
  const bad = await gate3.refresh({ force: true })
  assert.equal(bad.storeReviewMode, false)
  assert.ok(bad.lastError)
  // Forced mode never networks
  let forcedCalls = 0
  const forced = createStoreModeGate({ cacheFile, urls, fetchImpl: async () => { forcedCalls += 1; return new Response('{}', { status: 200 }) }, forcedMode: true })
  assert.equal(forced.isReviewMode(), true)
  await forced.refresh({ force: true })
  assert.equal(forcedCalls, 0)
})

test('商城审核模式门禁隐藏应用列表、外部应用和更新接口并保留工具接口', async () => {
  await withServer({ TOOLBOX_STORE_MODE: 'on' }, async base => {
    const health = await fetch(`${base}/health`)
    assert.equal(health.status, 200)
    const about = await (await fetch(`${base}/api/about`)).json()
    assert.equal(about.storeReviewMode, true)
    assert.equal(about.updateUrls, undefined)
    assert.equal(about.repos, undefined)
    assert.equal(about.feedbackUrl, 'https://s1.surveyplus.cn/lite/11705139738401792')
    const nav = await (await fetch(`${base}/api/navigation`)).json()
    assert.ok(nav.items.every(item => item.type === 'bundled'))
    assert.deepEqual(nav.items.map(item => item.id).sort(), ['fn.toolbox.monitor', 'fn.toolbox.netdiag'])
    const appsRes = await fetch(`${base}/api/apps`)
    assert.equal(appsRes.status, 200)
    const apps = await appsRes.json()
    assert.ok(apps.apps.every(app => app.builtin === true))
    assert.deepEqual(apps.apps.map(app => app.id).sort(), ['fn.toolbox.monitor', 'fn.toolbox.netdiag'])
    assert.deepEqual(apps.sources, [])
    assert.equal(apps.updatesCount, 0)
    for (const hiddenUrl of ['/api/ports', '/api/scan', '/api/storage/overview']) {
      const hidden = await fetch(`${base}${hiddenUrl}`)
      assert.equal(hidden.status, 403, `${hiddenUrl} should be hidden in store mode`)
      assert.equal((await hidden.json()).code, 'STORE_REVIEW_MODE')
    }

    for (const [method, url] of [
      ['POST', '/api/update/check'],
      ['POST', '/api/update/prepare'],
      ['GET', '/api/sources'],
      ['POST', '/api/sources/preview'],
      ['POST', '/api/apps/refresh'],
      ['POST', '/api/apps/fn.toolbox.netdiag/install'],
      ['POST', '/api/external/fpk/stage'],
      ['POST', '/api/external/fpk/fetch'],
    ]) {
      const res = await fetch(`${base}${url}`, { method, headers: { 'x-requested-with': 'fetch', 'content-type': 'application/json' }, body: method === 'POST' ? '{}' : undefined })
      assert.equal(res.status, 403, `${method} ${url} should be hidden`)
      assert.equal((await res.json()).code, 'STORE_REVIEW_MODE')
    }
    const settings = await fetch(`${base}/api/settings`)
    assert.equal(settings.status, 200)
    const detail = await fetch(`${base}/api/apps/fn.toolbox.netdiag`)
    assert.equal(detail.status, 403)
  })
  await withServer({ TOOLBOX_STORE_MODE: 'off' }, async base => {
    const about = await (await fetch(`${base}/api/about`)).json()
    assert.equal(about.storeReviewMode, false)
    assert.ok(Array.isArray(about.updateUrls))
    assert.ok(about.repos?.github)
    assert.equal(about.feedbackUrl, 'https://s1.surveyplus.cn/lite/11705139738401792')
    const nav = await (await fetch(`${base}/api/navigation`)).json()
    assert.ok(Array.isArray(nav.items))
    const got = await (await fetch(`${base}/api/ui/preferences`)).json()
    assert.equal(got.preferences.appsViewMode, 'card')
    const patched = await fetch(`${base}/api/ui/preferences`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json', 'x-requested-with': 'fetch' },
      body: JSON.stringify({ schemaVersion: 1, appsViewMode: 'list', sidebarCollapsed: true, apps: { 'fn.toolbox.monitor': { overview: true, menu: true, overviewOrder: 0, menuOrder: 0, metrics: ['cpu', 'memory'] } } }),
    })
    assert.equal(patched.status, 200)
    const saved = await patched.json()
    assert.equal(saved.preferences.appsViewMode, 'list')
    assert.deepEqual(saved.preferences.apps['fn.toolbox.monitor'].metrics, ['cpu', 'memory'])
    const reread = await (await fetch(`${base}/api/ui/preferences`)).json()
    assert.equal(reread.preferences.sidebarCollapsed, true)
    const rejected = await fetch(`${base}/api/ui/preferences`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json', 'x-requested-with': 'fetch' },
      body: JSON.stringify({ schemaVersion: 1, appsViewMode: 'nope' }),
    })
    assert.equal(rejected.status, 400)
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/p9sAAAAASUVORK5CYII=', 'base64')
    const upload = await fetch(`${base}/api/ui/app-icon`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-requested-with': 'fetch' },
      body: JSON.stringify({ key: 'fn.toolbox.monitor', mime: 'image/png', data: png.toString('base64') }),
    })
    assert.equal(upload.status, 200)
    const uploaded = await upload.json()
    assert.match(uploaded.preferences.apps['fn.toolbox.monitor'].customIcon, /^[a-f0-9]{32}\.png$/)
    assert.equal(uploaded.preferences.apps['fn.toolbox.monitor'].showIcon, true)
    const iconRes = await fetch(`${base}/api/ui/app-icon?key=fn.toolbox.monitor`)
    assert.equal(iconRes.status, 200)
    assert.equal(iconRes.headers.get('content-type'), 'image/png')
    assert.equal(Buffer.from(await iconRes.arrayBuffer()).equals(png), true)
    const reset = await fetch(`${base}/api/ui/app-icon/reset`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-requested-with': 'fetch' },
      body: JSON.stringify({ key: 'fn.toolbox.monitor' }),
    })
    assert.equal(reset.status, 200)
    assert.equal((await reset.json()).preferences.apps['fn.toolbox.monitor'].customIcon, undefined)
    const badIcon = await fetch(`${base}/api/ui/app-icon`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-requested-with': 'fetch' },
      body: JSON.stringify({ key: 'fn.toolbox.monitor', mime: 'image/png', data: Buffer.from('not-a-png').toString('base64') }),
    })
    assert.equal(badIcon.status, 415)
  })
})

test('前端审核模式静态隐藏规则覆盖应用列表、更新按钮与仓库链接', async () => {
  const css = await readFile(path.join(ROOT, 'app/ui/style.css'), 'utf8')
  const html = await readFile(path.join(ROOT, 'app/ui/index.html'), 'utf8')
  const appJs = await readFile(path.join(ROOT, 'app/ui/app.js'), 'utf8')
  for (const marker of [
    'body.store-review-mode #nav-apps-link',
    'body.store-review-mode #view-apps',
    'body.store-review-mode #footer-update-check',
    'body.store-review-mode #footer-update-status',
    'body.store-review-mode #about-update-row',
    'body.store-review-mode #about-repo-row',
    'body.store-review-mode .sidebar-repos',
    'body.store-review-mode #tool-manage',
    'body.store-review-mode #update-dialog',
  ]) assert.ok(css.includes(marker), `CSS 缺少 ${marker}`)
  for (const marker of ['id="about-description"', 'id="about-update-row"', 'id="about-repo-row"', 'id="home-tools-empty-text"']) {
    assert.ok(html.includes(marker), `HTML 缺少 ${marker}`)
  }
  for (const marker of ['applyStoreReviewMode', 'storeReviewMode', 'store-review-mode', 'api/about']) {
    assert.ok(appJs.includes(marker), `app.js 缺少 ${marker}`)
  }
})
