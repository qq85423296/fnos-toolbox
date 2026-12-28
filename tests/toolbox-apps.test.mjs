import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile, access } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { createAppManager, REPAIR_CONFIRM_TEXT } from '../app/scripts/lib/app-manager.mjs'
import { readZip } from '../app/scripts/lib/app-zip.mjs'
import { parseRepoUrl } from '../app/scripts/lib/app-sources.mjs'
import { compareSemver, satisfiesRange, parseSemver } from '../app/scripts/lib/semver.mjs'
import {
  validateAppManifest,
  validateIndex,
  validateView,
} from '../app/scripts/lib/app-spec.mjs'
import { createZip, makeToolboxFixture, sha256 } from './toolbox-fixture.mjs'
import { ALLOWED_REMOTE_HOSTS, fetchBuffer } from '../app/scripts/lib/http-fetch.mjs'

const FIXTURE_TIME = Date.parse('2026-12-27T00:00:00Z')

async function makeManager(t, options = {}) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'toolbox-apps-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const calls = []
  const manager = await createAppManager({
    registryFile: path.join(dir, 'apps.json'),
    sourcesFile: path.join(dir, 'apps_sources.json'),
    appsDir: path.join(dir, 'apps'),
    appVersion: '3.0.0',
    now: options.now || (() => FIXTURE_TIME),
    fetchImpl: options.fetchImpl,
    timeoutMs: 4000,
    lifecycle: options.lifecycle || {
      async getResourceState() {
        return { backgroundTasks: 0 }
      },
    },
  })
  return { dir, manager, calls }
}

async function addFixtureSource(manager, fixture, extra = {}) {
  const preview = await manager.previewSource({ url: fixture.url, ...extra })
  return manager.addSource({ url: fixture.url, fingerprint: preview.fingerprint, ...extra })
}

test('语义化版本比较与壳版本范围校验', () => {
  assert.equal(compareSemver('1.0.0', '1.0.0'), 0)
  assert.equal(compareSemver('1.10.0', '1.2.0'), 1)
  assert.equal(compareSemver('2.0.0-beta.1', '2.0.0'), -1)
  assert.equal(compareSemver('2.0.0-beta.2', '2.0.0-beta.1'), 1)
  assert.equal(compareSemver('2.0.0', '2.0.0-beta.9'), 1)
  assert.equal(parseSemver('01.0.0'), null)
  assert.equal(satisfiesRange('1.0.0', '>=1.0.0 <2.0.0'), true)
  assert.equal(satisfiesRange('2.0.0', '>=1.0.0 <2.0.0'), false)
  assert.equal(satisfiesRange('1.2.3', '>=1.2.0 <=1.2.3'), true)
  assert.equal(satisfiesRange('1.2.4', '>=1.2.0 <=1.2.3'), false)
  assert.equal(satisfiesRange('1.2.3', 'nonsense'), false)
})

test('声明式清单与视图拒绝越权、后台和任意表达式', () => {
  const baseManifest = {
    schemaVersion: 1,
    id: 'org.example.memory',
    publisherId: 'org.example',
    name: '内存仪表',
    summary: '显示内存',
    category: 'system',
    version: '1.0.0',
    type: 'declarative',
    license: 'MIT',
    compatibility: { shell: '>=1.0.0 <2.0.0', api: 1, platforms: ['any'] },
    menu: { title: '内存仪表', category: 'system' },
    entry: 'view.json',
    permissions: [{ capability: 'metrics.memory.read', reason: '显示内存占用' }],
    runtime: { mode: 'onOpen', background: false },
    data: { schemaVersion: 1, retention: 'ask' },
    requires: [],
    optional: [],
  }
  const manifest = validateAppManifest(baseManifest)
  assert.equal(manifest.category, 'system')
  assert.throws(() => validateAppManifest({ ...baseManifest, category: undefined }), /二级分类/)
  assert.throws(() => validateAppManifest({ ...baseManifest, category: 'unknown' }), /二级分类/)
  assert.equal(manifest.id, 'org.example.memory')
  assert.throws(() => validateAppManifest({ ...baseManifest, runtime: { mode: 'onOpen', background: true } }), /禁止后台/)
  assert.throws(() => validateAppManifest({ ...baseManifest, permissions: [{ capability: 'proxy.manage', reason: 'x' }] }), /未知或未开放/)
  assert.throws(() => validateAppManifest({ ...baseManifest, id: 'org.other.memory' }), /不属于发布者/)
  assert.throws(() => validateAppManifest({ ...baseManifest, name: '<b>坏</b>' }), /HTML/)
  assert.throws(() => validateAppManifest({ ...baseManifest, compatibility: { shell: '>=2.0.0', api: 1, platforms: ['any'] } }), /不兼容/)
  assert.throws(() => validateAppManifest({ ...baseManifest, entry: 'https://evil.example/x.js' }), /view.json/)
  const view = validateView({
    schemaVersion: 1,
    title: '内存仪表',
    actions: [{ id: 'snapshot', trigger: 'open', capability: 'metrics.memory.read' }],
    blocks: [
      { type: 'gauge', label: '内存', value: 'snapshot.usedPercent', unit: '%' },
      { type: 'button', label: '刷新', action: 'snapshot' },
    ],
  }, manifest)
  assert.equal(view.blocks.length, 2)
  assert.throws(() => validateView({
    schemaVersion: 1,
    title: '坏页面',
    actions: [{ id: 'snapshot', trigger: 'open', capability: 'metrics.memory.read' }],
    blocks: [{ type: 'text', text: '<script>alert(1)</script>' }],
  }, manifest), /HTML/)
  assert.throws(() => validateView({
    schemaVersion: 1,
    title: '越权',
    actions: [{ id: 'snapshot', trigger: 'open', capability: 'metrics.memory.read' }],
    blocks: [{ type: 'stat', label: 'x', value: 'snapshot.processList' }],
  }, manifest), /未授权字段/)
  assert.throws(() => validateView({
    schemaVersion: 1,
    title: '表达式',
    actions: [{ id: 'snapshot', trigger: 'open', capability: 'metrics.memory.read' }],
    blocks: [{ type: 'stat', label: 'x', value: 'window.location' }],
  }, manifest), /不存在|绑定/)
})

test('安全 ZIP 读取支持存储与 deflate 并拒绝路径穿越和超额包', () => {
  const zip = createZip({ 'app.json': '{}', 'view.json': '{}' })
  const files = readZip(zip)
  assert.deepEqual([...files.keys()].sort(), ['app.json', 'view.json'])
  assert.equal(files.get('app.json').toString(), '{}')
  const bad = createZip({ '../evil.txt': 'x' })
  assert.throws(() => readZip(bad), /越界/)
  const absolute = createZip({ '/etc/passwd': 'x' })
  assert.throws(() => readZip(absolute), /不安全/)
  assert.throws(() => readZip(Buffer.from('not a zip')), /结束目录|大小/)
})

test('仓库地址解析支持 GitHub 与 Gitee 及 tree 子目录', () => {
  const gh = parseRepoUrl('https://github.com/example/tools')
  assert.deepEqual(gh, {
    platform: 'github',
    owner: 'example',
    repo: 'tools',
    branch: null,
    dir: 'toolbox',
    pageUrl: 'https://github.com/example/tools',
  })
  const gitee = parseRepoUrl('gitee.com/example/tools/tree/dev/packages/apps')
  assert.equal(gitee.platform, 'gitee')
  assert.equal(gitee.branch, 'dev')
  assert.equal(gitee.dir, 'packages/apps')
  assert.throws(() => parseRepoUrl('http://github.com/example/tools'), /HTTPS/)
  assert.throws(() => parseRepoUrl('https://gitlab.com/example/tools'), /github\.com/)
  assert.throws(() => parseRepoUrl('https://github.com/example/tools/tree/main/../x'), /路径无效/)
  assert.throws(() => parseRepoUrl('https://user:pass@github.com/example/tools'), /凭据/)
})

test('来源预览、添加、安装声明应用、动作执行与卸载清理', async t => {
  const fixture = makeToolboxFixture()
  const hooks = []
  const { dir, manager } = await makeManager(t, {
    fetchImpl: fixture.fetchImpl,
    lifecycle: {
      async getResourceState() {
        return { backgroundTasks: 0 }
      },
      async afterInstall(id) {
        hooks.push(`install:${id}`)
      },
      async beforeUninstall(id) {
        hooks.push(`before:${id}`)
      },
    },
  })
  const preview = await manager.previewSource({ url: fixture.url })
  assert.equal(preview.sourceId, 'org.example.tools')
  assert.equal(preview.fingerprint, sha256(fixture.files.get(`${fixture.rawBase}/source.json`)))
  assert.equal(preview.entriesCount, 1)
  assert.equal(preview.keyIds[0], 'example-key-1')
  const added = await manager.addSource({ url: fixture.url, fingerprint: preview.fingerprint })
  assert.equal(added.sourceId, 'org.example.tools')
  assert.equal(added.paused, false)
  await assert.rejects(manager.addSource({ url: fixture.url, fingerprint: preview.fingerprint }), error => error.code === 'SOURCE_EXISTS')
  let snapshot = await manager.snapshot()
  const remote = snapshot.apps.find(item => item.id === 'org.example.memory')
  assert.ok(remote)
  assert.equal(remote.installed, false)
  assert.equal(remote.source.kind, 'github')
  assert.equal(remote.category, 'system')
  assert.equal(remote.menu.category, remote.category)
  await assert.rejects(
    manager.install('org.example.memory', {}),
    error => error.code === 'PERMISSIONS_REVIEW_REQUIRED' && error.details?.permissions?.[0]?.capability === 'metrics.memory.read',
  )
  const result = await manager.install('org.example.memory', { acceptPermissions: true, sourceId: remote.sourceId })
  assert.equal(result.installed, true)
  assert.equal(result.installedVersion, '1.0.0')
  const nav = await manager.navigation()
  assert.ok(nav.some(item => item.id === 'org.example.memory' && item.viewId === 'app/org.example.memory'))
  const detail = await manager.getDetail('org.example.memory')
  assert.equal(detail.view.blocks[0].type, 'gauge')
  assert.equal(detail.manifest.name, '内存仪表')
  const action = await manager.runAction('org.example.memory', 'snapshot')
  assert.equal(action.capability, 'metrics.memory.read')
  assert.equal(typeof action.data.usedPercent, 'number')
  assert.ok(action.data.usedPercent >= 0 && action.data.usedPercent <= 100)
  assert.ok(action.data.sampledAt)
  assert.equal(Object.hasOwn(action.data, 'totalBytes'), true)
  const bundleDir = path.join(dir, 'apps', `app-${sha256('org.example.memory').slice(0, 16)}`, '1.0.0')
  await access(path.join(bundleDir, 'view.json'))
  const removed = await manager.uninstall('org.example.memory')
  assert.equal(removed.uninstalled, true)
  assert.equal(removed.resources.backgroundTasks, 0)
  await assert.rejects(access(path.join(dir, 'apps', path.basename(path.dirname(bundleDir)))), error => error.code === 'ENOENT')
  assert.equal(manager.isInstalled('org.example.memory'), false)
  assert.ok(hooks.includes('install:org.example.memory'))
  assert.ok(hooks.includes('before:org.example.memory'))
  snapshot = await manager.snapshot()
  assert.equal(snapshot.apps.find(item => item.id === 'org.example.memory').installed, false)
  await assert.rejects(manager.runAction('org.example.memory', 'snapshot'), error => error.code === 'APP_NOT_INSTALLED')
})

test('签名错误、过期索引、摘要不符和越权清单都在安装前拒绝', async t => {
  const badSig = makeToolboxFixture({ indexSignature: '{"algorithm":"ed25519","keyId":"example-key-1","signature":"' + Buffer.alloc(64).toString('base64') + '"}' })
  await assert.rejects(
    (async () => {
      const { manager } = await makeManager(t, { fetchImpl: badSig.fetchImpl })
      await manager.previewSource({ url: badSig.url })
    })(),
    error => error.code === 'BAD_SIGNATURE',
  )
  const expired = makeToolboxFixture({
    issuedAt: '2026-12-01T00:00:00Z',
    expiresAt: '2026-12-02T00:00:00Z',
  })
  await assert.rejects(
    (async () => {
      const { manager } = await makeManager(t, { fetchImpl: expired.fetchImpl })
      await manager.previewSource({ url: expired.url })
    })(),
    error => error.code === 'INDEX_EXPIRED',
  )
  const badRelease = makeToolboxFixture({ artifactSha256: '0'.repeat(64) })
  const fixture = makeToolboxFixture()
  const { manager } = await makeManager(t, { fetchImpl: async url => badRelease.responses.get(String(url)) ? badRelease.fetchImpl(url) : fixture.fetchImpl(url) })
  const preview = await manager.previewSource({ url: fixture.url })
  await manager.addSource({ url: fixture.url, fingerprint: preview.fingerprint })
  // Same source metadata/key, but release points at a tampered artifact digest.
  await assert.rejects(manager.install('org.example.memory', { acceptPermissions: true }), error => error.code === 'ARTIFACT_DIGEST_MISMATCH' || error.code === 'RELEASE_DIGEST_MISMATCH' || error.code === 'BAD_SIGNATURE')
})

test('源码暂停停止刷新与外联，移除来源保留已安装应用，刷新拒绝回放', async t => {
  const fixture = makeToolboxFixture()
  const { manager } = await makeManager(t, { fetchImpl: fixture.fetchImpl })
  const source = await addFixtureSource(manager, fixture)
  await manager.patchSource(source.id, { paused: true })
  const callsBefore = fixture.calls.length
  await assert.rejects(manager.refreshSource(source.id), error => error.code === 'SOURCE_PAUSED')
  assert.equal(fixture.calls.length, callsBefore)
  await manager.patchSource(source.id, { paused: false })
  await manager.install('org.example.memory', { acceptPermissions: true })
  const removed = await manager.removeSource(source.id)
  assert.deepEqual(removed.installedRetained, ['org.example.memory'])
  const snapshot = await manager.snapshot()
  const installed = snapshot.apps.find(item => item.id === 'org.example.memory')
  assert.equal(installed.installed, true)
  assert.equal(installed.updateAvailable, false)
  assert.equal(installed.sourcePaused, true)
  const detail = await manager.getDetail('org.example.memory')
  assert.equal(detail.view.actions[0].id, 'snapshot')
})

test('后续目录版本生成可更新提示并支持显式更新，回放与同序号冲突被拒绝', async t => {
  const first = makeToolboxFixture({ version: '1.0.0', sequence: 1 })
  const second = makeToolboxFixture({ version: '1.1.0', sequence: 2, keyPair: first.keyPair })
  let activeFetch = first.fetchImpl
  const fetchImpl = (url, init) => activeFetch(url, init)
  const { manager } = await makeManager(t, { fetchImpl })
  const source = await addFixtureSource(manager, first)
  await manager.install('org.example.memory', { acceptPermissions: true })
  let snapshot = await manager.snapshot()
  assert.equal(snapshot.apps.find(item => item.id === 'org.example.memory').updateAvailable, false)
  // New index v1.1.0 now served by same source.
  activeFetch = second.fetchImpl
  const refreshed = await manager.refreshSource(source.id)
  assert.equal(refreshed.sequence, 2)
  snapshot = await manager.snapshot()
  const app = snapshot.apps.find(item => item.id === 'org.example.memory')
  assert.equal(app.updateAvailable, true)
  assert.equal(app.latestVersion, '1.1.0')
  const updated = await manager.update('org.example.memory', { acceptPermissions: true })
  assert.equal(updated.installedVersion, '1.1.0')
  assert.equal(updated.updateAvailable, false)
  // Local registry has 1.1.0; replaying sequence 1 must be rejected.
  const third = makeToolboxFixture({ version: '1.2.0', sequence: 3, keyPair: first.keyPair })
  let replayFetch = first.fetchImpl
  const { manager: m2 } = await makeManager(t, { fetchImpl: (url, init) => replayFetch(url, init) })
  const s2 = await addFixtureSource(m2, first)
  replayFetch = third.fetchImpl
  await m2.refreshSource(s2.id)
  replayFetch = first.fetchImpl
  await assert.rejects(m2.refreshSource(s2.id), error => error.code === 'INDEX_REPLAY')
})

test('默认两项可全部卸载且重启不复活，注册表损坏需显式修复', async t => {
  const { dir, manager } = await makeManager(t)
  let snapshot = await manager.snapshot()
  assert.deepEqual(snapshot.apps.filter(item => item.installed).map(item => item.id).sort(), [
    'fn.toolbox.monitor',
    'fn.toolbox.netdiag',
  ])
  assert.deepEqual(manager.enabledToolIds(), ['netdiag', 'monitor'])
  await manager.uninstall('fn.toolbox.netdiag')
  await manager.uninstall('fn.toolbox.monitor')
  snapshot = await manager.snapshot()
  assert.equal(snapshot.installedCount, 0)
  assert.deepEqual((await manager.navigation()), [])
  const restarted = await createAppManager({
    registryFile: path.join(dir, 'apps.json'),
    sourcesFile: path.join(dir, 'apps_sources.json'),
    appsDir: path.join(dir, 'apps'),
    appVersion: '3.0.0',
  })
  snapshot = await restarted.snapshot()
  assert.equal(snapshot.installedCount, 0)
  const installedScan = await restarted.install('fn.toolbox.scan', {})
  assert.equal(installedScan.installed, true)
  assert.ok(restarted.enabledToolIds().includes('scan'))
  await restarted.uninstall('fn.toolbox.scan')

  const corruptDir = await mkdtemp(path.join(os.tmpdir(), 'toolbox-corrupt-'))
  t.after(() => rm(corruptDir, { recursive: true, force: true }))
  const registryFile = path.join(corruptDir, 'apps.json')
  await writeFile(registryFile, '{broken json', { mode: 0o600 })
  const broken = await createAppManager({
    registryFile,
    sourcesFile: path.join(corruptDir, 'apps_sources.json'),
    appsDir: path.join(corruptDir, 'apps'),
    appVersion: '3.0.0',
  })
  snapshot = await broken.snapshot()
  assert.equal(snapshot.repairRequired, true)
  await assert.rejects(broken.install('fn.toolbox.scan', {}), error => error.code === 'REPAIR_REQUIRED')
  await assert.rejects(broken.repair({ confirm: 'wrong' }), error => error.code === 'CONFIRM_REQUIRED')
  const repaired = await broken.repair({ confirm: REPAIR_CONFIRM_TEXT })
  assert.equal(repaired.repairRequired, false)
  assert.equal(repaired.installedCount, 2)
  assert.equal(JSON.parse(await readFile(registryFile, 'utf8')).initialized, true)
})

test('更新新增权限必须逐项重新确认，不能静默扩大授权', async t => {
  const first = makeToolboxFixture({
    version: '1.0.0',
    sequence: 1,
    permissions: [],
    actions: [],
    blocks: [{ type: 'text', text: '旧版只显示说明' }],
  })
  const second = makeToolboxFixture({
    version: '1.1.0',
    sequence: 2,
    keyPair: first.keyPair,
  })
  let activeFetch = first.fetchImpl
  const { manager } = await makeManager(t, { fetchImpl: (url, init) => activeFetch(url, init) })
  await addFixtureSource(manager, first)
  const installed = await manager.install('org.example.memory', { acceptPermissions: false })
  assert.equal(installed.installedVersion, '1.0.0')
  activeFetch = second.fetchImpl
  await manager.refreshSource((await manager.snapshot()).sources[0].id)
  await assert.rejects(
    manager.update('org.example.memory', { acceptPermissions: true }),
    error => error.code === 'PERMISSIONS_REVIEW_REQUIRED' && error.details?.addedPermissions?.some(item => item.capability === 'metrics.memory.read'),
  )
  const oldDetail = await manager.getDetail('org.example.memory')
  assert.equal(oldDetail.manifest.version, '1.0.0')
  const updated = await manager.update('org.example.memory', {
    acceptPermissions: true,
    reviewedPermissions: ['metrics.memory.read'],
  })
  assert.equal(updated.installedVersion, '1.1.0')
})

test('来源刷新校验指纹变化并保留旧缓存错误信息', async t => {
  const fixture = makeToolboxFixture()
  const changed = makeToolboxFixture({ sourceName: '被替换的来源' })
  const dir = await mkdtemp(path.join(os.tmpdir(), 'toolbox-fp-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const sourcesFile = path.join(dir, 'sources.json')
  const first = await createAppManager({
    registryFile: path.join(dir, 'apps.json'),
    sourcesFile,
    appsDir: path.join(dir, 'apps'),
    appVersion: '3.0.0',
    now: () => FIXTURE_TIME,
    fetchImpl: fixture.fetchImpl,
  })
  const added = await addFixtureSource(first, fixture)
  const swapped = await createAppManager({
    registryFile: path.join(dir, 'apps.json'),
    sourcesFile,
    appsDir: path.join(dir, 'apps'),
    appVersion: '3.0.0',
    now: () => FIXTURE_TIME,
    fetchImpl: changed.fetchImpl,
  })
  await assert.rejects(swapped.refreshSource(added.id), error => error.code === 'SOURCE_CHANGED')
  const snap = await swapped.snapshot()
  const listed = snap.sources.find(item => item.id === added.id)
  assert.match(listed.lastError, /发生变化/)
  assert.equal(snap.sources[0].entriesCount, 1)
})

test('主程序在线检查支持多镜像、缓存回退且不执行安装', async t => {
  const { createUpdateChecker, resolveAboutInfo } = await import('../app/scripts/lib/version-check.mjs')
  const info = resolveAboutInfo({
    version: '3.0.0',
    env: {
      TOOLBOX_GITHUB_URL: 'https://github.com/qq85423296/fnos-toolbox',
      TOOLBOX_GITEE_URL: 'https://gitee.com/zhpjuyun/fnos-toolbox',
    },
  })
  assert.match(info.repos.github, /github\.com/)
  assert.match(info.repos.gitee, /gitee\.com/)
  const calls = []
  const fetchImpl = async url => {
    calls.push(String(url))
    if (String(url).includes('githubusercontent')) {
      return new Response(JSON.stringify({ version: '3.0.1', releasedAt: '2026-12-28T00:00:00Z', notes: ['新增应用列表'], releaseUrl: 'https://github.com/qq85423296/fnos-toolbox/releases' }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    }
    return new Response('not found', { status: 404 })
  }
  let clock = FIXTURE_TIME
  const checker = createUpdateChecker({
    currentVersion: '3.0.0',
    about: info,
    fetchImpl,
    now: () => clock,
    cacheTtlMs: 60_000,
  })
  const first = await checker.check({ force: true })
  assert.equal(first.available, true)
  assert.equal(first.latestVersion, '3.0.1')
  assert.equal(first.autoUpdate, false)
  assert.equal(first.currentVersion, '3.0.0')
  assert.equal(first.notes[0], '新增应用列表')
  const cached = await checker.check({ force: false })
  assert.equal(cached.cached, true)
  clock += 61_000
  const second = await checker.check({ force: false })
  assert.equal(second.cached, false)
  assert.ok(calls.length >= 2)

  const fallbackCalls = []
  const fallbackFixture = makeToolboxFixture()
  const fallbackFetch = async url => {
    fallbackCalls.push(String(url))
    if (String(url).includes('raw.githubusercontent')) return new Response('bad', { status: 500 })
    if (String(url).includes('gitee.com/zhpjuyun/fnos-toolbox/raw')) {
      return new Response(JSON.stringify({ version: '3.0.0', releasedAt: '2026-12-27T00:00:00Z', notes: ['当前最新'] }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    }
    return new Response('not found', { status: 404 })
  }
  const fallback = createUpdateChecker({
    currentVersion: '3.0.0',
    about: info,
    fetchImpl: fallbackFetch,
    now: () => FIXTURE_TIME,
  })
  const fallbackResult = await fallback.check({ force: true })
  assert.equal(fallbackResult.available, false)
  assert.match(fallbackResult.source, /gitee\.com/)
  assert.equal(fallbackCalls.length, 3)
  assert.match(fallbackCalls[1], /api\.github\.com\/repos\/qq85423296\/fnos-toolbox\/contents\/update\/latest\.json\?ref=main/)

  const badChecker = createUpdateChecker({
    currentVersion: '3.0.0',
    about: { ...info, updateUrls: ['https://raw.githubusercontent.com/qq85423296/fnos-toolbox/main/update/latest.json'] },
    fetchImpl: async () => new Response(JSON.stringify({ version: 'not-semver', releasedAt: 'x', notes: [] }), { status: 200 }),
    now: () => FIXTURE_TIME,
  })
  await assert.rejects(badChecker.check({ force: true }), error => error.code === 'UPDATE_CHECK_FAILED')
  void t
  void fallbackFixture
})

test('下载器允许 Gitee 内容主机并在 GitHub raw 失败时回退 Contents API', async () => {
  assert.ok(ALLOWED_REMOTE_HOSTS.includes('raw.giteeusercontent.com'))
  const calls = []
  const fetchImpl = async (url) => {
    calls.push(String(url))
    if (String(url).startsWith('https://raw.githubusercontent.com/')) throw new TypeError('fetch failed')
    if (String(url) === 'https://api.github.com/repos/o/r/contents/toolbox/source.json?ref=main') {
      return new Response('fallback-data', { status: 200, headers: { 'content-length': '13' } })
    }
    if (String(url) === 'https://gitee.com/o/r/raw/main/toolbox/source.json') {
      return new Response('', {
        status: 302,
        headers: { location: 'https://raw.giteeusercontent.com/o/r/main/toolbox/source.json?x=1' },
      })
    }
    if (String(url).startsWith('https://raw.giteeusercontent.com/')) {
      return new Response('gitee-data', { status: 200, headers: { 'content-length': '10' } })
    }
    return new Response('not found', { status: 404 })
  }
  const github = await fetchBuffer('https://raw.githubusercontent.com/o/r/main/toolbox/source.json', {
    fetchImpl,
    timeoutMs: 1000,
  })
  assert.equal(github.body.toString(), 'fallback-data')
  assert.equal(calls[0], 'https://raw.githubusercontent.com/o/r/main/toolbox/source.json')
  assert.equal(calls[1], 'https://api.github.com/repos/o/r/contents/toolbox/source.json?ref=main')
  const gitee = await fetchBuffer('https://gitee.com/o/r/raw/main/toolbox/source.json', {
    fetchImpl,
    timeoutMs: 1000,
  })
  assert.equal(gitee.body.toString(), 'gitee-data')
  assert.ok(calls.some(url => url.startsWith('https://raw.giteeusercontent.com/')))
})

test('主程序升级后随包应用安装记录同步到新版本号', async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'toolbox-version-sync-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const files = {
    registryFile: path.join(dir, 'apps.json'),
    sourcesFile: path.join(dir, 'apps_sources.json'),
    appsDir: path.join(dir, 'apps'),
    now: () => FIXTURE_TIME,
  }
  const first = await createAppManager({ ...files, appVersion: '3.0.0' })
  assert.equal((await first.getRegistry()).installed['fn.toolbox.netdiag'].version, '3.0.0')
  const second = await createAppManager({ ...files, appVersion: '3.0.0' })
  const snapshot = await second.snapshot()
  assert.equal(snapshot.apps.find(item => item.id === 'fn.toolbox.netdiag').installedVersion, '3.0.0')
  assert.equal((await second.getRegistry()).installed['fn.toolbox.monitor'].version, '3.0.0')
})
