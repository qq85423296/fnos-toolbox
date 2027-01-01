import assert from 'node:assert/strict'
import { mkdtemp, readFile, readdir, rm, stat, access } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { gzipSync } from 'node:zlib'
import { createAppManager } from '../app/scripts/lib/app-manager.mjs'
import { inspectFpk, verifyUpdatePackage } from '../app/scripts/lib/fpk.mjs'
import { fetchDeclarativePackage, fetchSourceSnapshot, parseRepoUrl } from '../app/scripts/lib/app-sources.mjs'
import { createUpdateChecker, resolveAboutInfo, validateUpdateMetadata } from '../app/scripts/lib/version-check.mjs'
import { resolveUpdateTarget, stageUpdatePackage } from '../app/scripts/lib/update-installer.mjs'
import { currentPlatform, editionCapabilities, expectedRunAs, packageKeyFor, resolveEdition } from '../app/scripts/lib/edition.mjs'
import { createZip, makeToolboxFixture, sha256 } from './toolbox-fixture.mjs'

const NOW = Date.parse('2026-12-27T12:00:00Z')
const REPO_RAW = 'https://raw.githubusercontent.com/qq85423296/fnos-toolbox/main/update/packages'
const GITEE_RAW = 'https://gitee.com/zhpjuyun/fnos-toolbox/raw/main/update/packages'

function tarHeader(name, size, type = '0') {
  const header = Buffer.alloc(512)
  header.write(name, 0, 100, 'utf8')
  header.write('0000644\0', 100, 8, 'ascii')
  header.write('0000000\0', 108, 8, 'ascii')
  header.write('0000000\0', 116, 8, 'ascii')
  header.write(`${size.toString(8).padStart(11, '0')}\0`, 124, 12, 'ascii')
  header.write('00000000000\0', 136, 12, 'ascii')
  header.write('        ', 148, 8, 'ascii')
  header.write(type, 156, 1, 'ascii')
  header.write('ustar\0', 257, 6, 'ascii')
  header.write('00', 263, 2, 'ascii')
  return header
}

function createTar(files) {
  const parts = []
  for (const [name, content] of Object.entries(files)) {
    const data = Buffer.isBuffer(content) ? content : Buffer.from(content)
    parts.push(tarHeader(name, data.length), data)
    const remainder = data.length % 512
    if (remainder) parts.push(Buffer.alloc(512 - remainder))
  }
  parts.push(Buffer.alloc(1024))
  return Buffer.concat(parts)
}

function createFpk({
  version = '3.0.1',
  edition = 'standard',
  platform = 'x86',
  appname = 'fn-port-relay',
  includeScanner = edition === 'advanced',
  privilege = edition === 'advanced' ? 'root' : 'package',
  marker = `TOOLBOX_EDITION=${edition}`,
  extraInner = {},
  manifestOverride = '',
} = {}) {
  const privilegeJson = JSON.stringify({
    defaults: { 'run-as': privilege },
    username: 'fn-port-relay',
    groupname: 'fn-port-relay',
  }, null, 2)
  const inner = createTar({
    'config/privilege': privilegeJson,
    ...(includeScanner ? { 'scripts/scanner-worker.mjs': '#!/usr/bin/env node\n' } : {}),
    ...extraInner,
  })
  const manifest = manifestOverride || `appname = ${appname}\nversion = ${version}\nplatform = ${platform}\ndisplay_name = 应用岛\n`
  const outer = createTar({
    manifest,
    'config/privilege': privilegeJson,
    'cmd/main': `#!/bin/bash\nset -u\nexport ${marker}\n`,
    'app.tgz': gzipSync(inner),
  })
  return gzipSync(outer)
}

function metadataFor({ standardVersion = '3.0.1', advancedVersion = '3.0.2', standardPkg, advancedPkg } = {}) {
  return {
    schemaVersion: 2,
    version: advancedVersion,
    releasedAt: '2026-12-27T10:00:00.000Z',
    notes: ['测试版本'],
    changelogUrl: 'https://github.com/qq85423296/fnos-toolbox/blob/main/CHANGELOG.md',
    releaseUrl: 'https://github.com/qq85423296/fnos-toolbox/releases',
    installSupported: true,
    editions: {
      standard: { version: standardVersion, available: true, notes: ['标准版更新'] },
      advanced: { version: advancedVersion, available: true, notes: ['高级版权限说明'] },
    },
    packages: {
      x86: {
        edition: 'standard',
        version: standardVersion,
        platform: 'x86',
        appname: 'fn-port-relay',
        privilege: 'package',
        url: `${REPO_RAW}/fn-port-relay-${standardVersion}-standard-x86.fpk`,
        gitee: `${GITEE_RAW}/fn-port-relay-${standardVersion}-standard-x86.fpk`,
        size: standardPkg.size,
        sha256: standardPkg.sha256,
      },
      'root-x86': {
        edition: 'advanced',
        version: advancedVersion,
        platform: 'x86',
        appname: 'fn-port-relay',
        privilege: 'root',
        url: `${REPO_RAW}/fn-port-relay-${advancedVersion}-advanced-x86.fpk`,
        gitee: `${GITEE_RAW}/fn-port-relay-${advancedVersion}-advanced-x86.fpk`,
        size: advancedPkg.size,
        sha256: advancedPkg.sha256,
      },
    },
  }
}

function pkgInfo(buffer) {
  return { size: buffer.length, sha256: sha256(buffer) }
}

function responseMap(entries) {
  const map = new Map(Object.entries(entries).map(([url, body]) => [url, Buffer.isBuffer(body) ? body : Buffer.from(String(body))]))
  return async (url) => {
    const body = map.get(String(url))
    if (!body) return new Response(JSON.stringify({ error: 'not found' }), { status: 404, headers: { 'content-type': 'application/json' } })
    return new Response(body, { status: 200, headers: { 'content-length': String(body.length) } })
  }
}

test('权限版辅助：标准版与高级版能力、包键和架构映射', () => {
  assert.equal(resolveEdition({ TOOLBOX_EDITION: 'standard' }), 'standard')
  assert.equal(resolveEdition({ TOOLBOX_EDITION: 'advanced' }), 'advanced')
  assert.equal(resolveEdition({}), 'advanced')
  assert.equal(packageKeyFor('standard', 'x86'), 'x86')
  assert.equal(packageKeyFor('advanced', 'x86'), 'root-x86')
  assert.equal(packageKeyFor('advanced', 'arm'), 'root-arm')
  assert.equal(expectedRunAs('standard'), 'package')
  assert.equal(expectedRunAs('advanced'), 'root')
  assert.equal(currentPlatform('x64'), 'x86')
  assert.equal(currentPlatform('arm64'), 'arm')
  assert.equal(editionCapabilities('standard').rootWorker, false)
  assert.equal(editionCapabilities('standard').storageAnalysis, false)
  assert.equal(editionCapabilities('advanced').rootWorker, true)
  assert.equal(editionCapabilities('advanced').storageAnalysis, true)
})

test('更新元数据 schema 2 校验 editions、包地址、权限与版本一致性', () => {
  const std = createFpk({ version: '3.0.1', edition: 'standard' })
  const adv = createFpk({ version: '3.0.2', edition: 'advanced' })
  const meta = metadataFor({ standardPkg: pkgInfo(std), advancedPkg: pkgInfo(adv) })
  const parsed = validateUpdateMetadata(meta)
  assert.equal(parsed.schemaVersion, 2)
  assert.equal(parsed.editions.standard.version, '3.0.1')
  assert.equal(parsed.packages.x86.url.startsWith(REPO_RAW), true)
  assert.equal(parsed.packages['root-x86'].gitee.startsWith(GITEE_RAW), true)
  assert.equal(parsed.installSupported, true)
  const bads = [
    { ...meta, version: '3.0.0' },
    { ...meta, editions: undefined },
    { ...meta, editions: { ...meta.editions, standard: { version: 'bad', available: true } } },
    { ...meta, packages: { ...meta.packages, x86: { ...meta.packages.x86, url: 'http://raw.githubusercontent.com/x/y.z' } } },
    { ...meta, packages: { ...meta.packages, x86: { ...meta.packages.x86, url: 'https://evil.example/x.fpk' } } },
    { ...meta, packages: { ...meta.packages, x86: { ...meta.packages.x86, sha256: 'bad' } } },
    { ...meta, packages: { ...meta.packages, x86: { ...meta.packages.x86, size: 0 } } },
    { ...meta, packages: { ...meta.packages, x86: { ...meta.packages.x86, edition: 'advanced' } } },
    { ...meta, packages: { ...meta.packages, 'root-x86': { ...meta.packages['root-x86'], privilege: 'package' } } },
  ]
  for (const bad of bads) assert.throws(() => validateUpdateMetadata(bad), error => error.code === 'INVALID_UPDATE_METADATA')
})

test('更新检查按当前版本类型选择最新版本与切换选项', async () => {
  const std = createFpk({ version: '3.0.1', edition: 'standard' })
  const adv = createFpk({ version: '3.0.2', edition: 'advanced' })
  const meta = metadataFor({ standardPkg: pkgInfo(std), advancedPkg: pkgInfo(adv) })
  const metaText = JSON.stringify(meta)
  const url = 'https://raw.githubusercontent.com/qq85423296/fnos-toolbox/main/update/latest.json'
  const fetchImpl = responseMap({ [url]: metaText })
  const check = async (version, edition) => {
    const about = resolveAboutInfo({ version, env: { TOOLBOX_EDITION: edition, TOOLBOX_UPDATE_URLS: url } })
    const checker = createUpdateChecker({ currentVersion: version, about, fetchImpl, now: () => NOW, timeoutMs: 1000 })
    return { checker, result: await checker.check({ force: true }) }
  }
  const standardOld = await check('3.0.0', 'standard')
  assert.equal(standardOld.result.currentEdition, 'standard')
  assert.equal(standardOld.result.available, true)
  assert.equal(standardOld.result.latestVersion, '3.0.1')
  assert.equal(standardOld.result.editions.standard.updateAvailable, true)
  assert.equal(standardOld.result.switchOptions.canSwitchToAdvanced, true)
  assert.equal(standardOld.result.switchOptions.advancedVersion, '3.0.2')
  assert.equal(standardOld.checker.metadata().packages.x86.url.startsWith(REPO_RAW), true)
  assert.equal(Object.hasOwn(standardOld.result.packages || {}, 'x86'), false)
  const standardLatest = await check('3.0.1', 'standard')
  assert.equal(standardLatest.result.available, false)
  assert.equal(standardLatest.result.latestVersion, '3.0.1')
  assert.equal(standardLatest.result.switchOptions.canSwitchToAdvanced, true)
  const advancedOld = await check('3.0.0', 'advanced')
  assert.equal(advancedOld.result.available, true)
  assert.equal(advancedOld.result.latestVersion, '3.0.2')
  assert.equal(advancedOld.result.switchOptions.canSwitchToStandard, true)
  const advancedLatest = await check('3.0.2', 'advanced')
  assert.equal(advancedLatest.result.available, false)
  assert.equal(advancedLatest.result.latestVersion, '3.0.2')
  const sameStd = createFpk({ version: '3.0.0', edition: 'standard' })
  const sameAdv = createFpk({ version: '3.0.0', edition: 'advanced' })
  const sameMeta = metadataFor({ standardVersion: '3.0.0', advancedVersion: '3.0.0', standardPkg: pkgInfo(sameStd), advancedPkg: pkgInfo(sameAdv) })
  const sameChecker = createUpdateChecker({
    currentVersion: '3.0.0',
    about: resolveAboutInfo({ version: '3.0.0', env: { TOOLBOX_EDITION: 'standard', TOOLBOX_UPDATE_URLS: url } }),
    fetchImpl: responseMap({ [url]: JSON.stringify(sameMeta) }),
    now: () => NOW,
  })
  const same = await sameChecker.check({ force: true })
  assert.equal(same.available, false)
  assert.equal(same.switchOptions.canSwitchToAdvanced, false)
})

test('FPK 校验解析 manifest/privilege/edition 并拒绝错包', () => {
  const std = createFpk({ version: '3.0.1', edition: 'standard' })
  const adv = createFpk({ version: '3.0.2', edition: 'advanced' })
  const info = inspectFpk(std)
  assert.equal(info.manifest.appname, 'fn-port-relay')
  assert.equal(info.manifest.version, '3.0.1')
  assert.equal(info.manifest.platform, 'x86')
  assert.equal(info.runAs, 'package')
  assert.equal(info.hasScannerWorker, false)
  assert.ok(info.mainText.includes('TOOLBOX_EDITION=standard'))
  const verifiedStd = verifyUpdatePackage(std, { edition: 'standard', version: '3.0.1', platform: 'x86', expectedSha256: sha256(std), expectedSize: std.length })
  assert.equal(verifiedStd.runAs, 'package')
  const verifiedAdv = verifyUpdatePackage(adv, { edition: 'advanced', version: '3.0.2', platform: 'x86' })
  assert.equal(verifiedAdv.runAs, 'root')
  assert.equal(verifiedAdv.hasScannerWorker, true)
  assert.throws(() => verifyUpdatePackage(adv, { edition: 'standard', version: '3.0.2', platform: 'x86' }), /权限类型不符|标准版/)
  assert.throws(() => verifyUpdatePackage(std, { edition: 'standard', version: '3.0.2', platform: 'x86' }), /版本不符/)
  assert.throws(() => verifyUpdatePackage(std, { edition: 'standard', version: '3.0.1', platform: 'arm' }), /架构不符/)
  assert.throws(() => verifyUpdatePackage(std, { edition: 'standard', version: '3.0.1', platform: 'x86', expectedSha256: '0'.repeat(64) }), /摘要不符/)
  assert.throws(() => verifyUpdatePackage(std, { edition: 'standard', version: '3.0.1', platform: 'x86', expectedSize: std.length + 1 }), /大小不符/)
  const badPriv = createFpk({ version: '3.0.1', edition: 'standard', privilege: 'root', includeScanner: false, marker: 'TOOLBOX_EDITION=standard' })
  assert.throws(() => verifyUpdatePackage(badPriv, { edition: 'standard', version: '3.0.1', platform: 'x86' }), /权限类型不符/)
  const badMarker = createFpk({ version: '3.0.1', edition: 'standard', marker: 'TOOLBOX_EDITION=advanced' })
  assert.throws(() => verifyUpdatePackage(badMarker, { edition: 'standard', version: '3.0.1', platform: 'x86' }), /类型标记/)
  const stdWithScanner = createFpk({ version: '3.0.1', edition: 'standard', includeScanner: true })
  assert.throws(() => verifyUpdatePackage(stdWithScanner, { edition: 'standard', version: '3.0.1', platform: 'x86' }), /不应包含后台采集进程/)
  const wrongApp = createFpk({ version: '3.0.1', edition: 'standard', appname: 'other-app' })
  assert.throws(() => verifyUpdatePackage(wrongApp, { edition: 'standard', version: '3.0.1', platform: 'x86' }), /应用标识不符/)
  assert.throws(() => inspectFpk(Buffer.from('not fpk')), /安装包|gzip|过小/)
})

test('更新准备：选择目标包、校验 SHA-256/FPK、镜像回退与拒绝错包', async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'toolbox-update-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const std = createFpk({ version: '3.0.1', edition: 'standard' })
  const adv = createFpk({ version: '3.0.2', edition: 'advanced' })
  const meta = validateUpdateMetadata(metadataFor({ standardPkg: pkgInfo(std), advancedPkg: pkgInfo(adv) }))
  const stdUrl = `${REPO_RAW}/fn-port-relay-3.0.1-standard-x86.fpk`
  const advUrl = `${REPO_RAW}/fn-port-relay-3.0.2-advanced-x86.fpk`
  const stdGitee = `${GITEE_RAW}/fn-port-relay-3.0.1-standard-x86.fpk`
  const fetchOk = responseMap({ [stdUrl]: std, [advUrl]: adv, [stdGitee]: std })
  const preparedStd = await stageUpdatePackage({ metadata: meta, targetEdition: 'standard', currentVersion: '3.0.0', currentEdition: 'standard', platform: 'x86', fetchImpl: fetchOk, appDir: dir, now: () => NOW })
  assert.equal(preparedStd.edition, 'standard')
  assert.equal(preparedStd.version, '3.0.1')
  assert.equal(preparedStd.runAs, 'package')
  assert.equal(preparedStd.sha256, sha256(std))
  const info = await stat(preparedStd.path)
  assert.equal(info.mode & 0o077, 0)
  await access(preparedStd.path)
  const preparedAdv = await stageUpdatePackage({ metadata: meta, targetEdition: 'advanced', currentVersion: '3.0.1', currentEdition: 'standard', platform: 'x86', fetchImpl: fetchOk, appDir: dir, now: () => NOW })
  assert.equal(preparedAdv.edition, 'advanced')
  assert.equal(preparedAdv.version, '3.0.2')
  assert.equal(preparedAdv.runAs, 'root')
  assert.deepEqual((await readdir(path.join(dir, 'updates'))).filter(name => name.endsWith('.fpk')), [path.basename(preparedAdv.path)])
  // fallback: GitHub URL fails, Gitee returns same bytes
  const fallbackFetch = responseMap({ [stdGitee]: std, [stdUrl]: '' })
  const fallback = await stageUpdatePackage({ metadata: meta, targetEdition: 'standard', currentVersion: '3.0.0', currentEdition: 'standard', platform: 'x86', fetchImpl: async url => String(url) === stdUrl ? new Response('err', { status: 500 }) : fallbackFetch(url), appDir: dir, now: () => NOW })
  assert.equal(fallback.version, '3.0.1')
  // digest mismatch must stop before write
  const wrongMeta = validateUpdateMetadata(metadataFor({ standardPkg: { size: std.length, sha256: 'f'.repeat(64) }, advancedPkg: pkgInfo(adv) }))
  const before = (await readdir(path.join(dir, 'updates'))).filter(name => name.endsWith('.fpk'))
  await assert.rejects(
    stageUpdatePackage({ metadata: wrongMeta, targetEdition: 'standard', currentVersion: '3.0.0', currentEdition: 'standard', platform: 'x86', fetchImpl: fetchOk, appDir: dir }),
    error => error.code === 'PACKAGE_DIGEST_MISMATCH',
  )
  assert.deepEqual((await readdir(path.join(dir, 'updates'))).filter(name => name.endsWith('.fpk')), before)
  // privilege mismatch: metadata claims advanced but package is a standard-privilege package with matching version/hash
  const badPrivAdv = createFpk({ version: '3.0.2', edition: 'standard', privilege: 'package', includeScanner: false, marker: 'TOOLBOX_EDITION=standard' })
  const mismatchMeta = validateUpdateMetadata(metadataFor({ standardPkg: pkgInfo(std), advancedPkg: pkgInfo(badPrivAdv) }))
  const badPrivFetch = responseMap({ [`${REPO_RAW}/fn-port-relay-3.0.2-advanced-x86.fpk`]: badPrivAdv })
  await assert.rejects(
    stageUpdatePackage({ metadata: mismatchMeta, targetEdition: 'advanced', currentVersion: '3.0.1', currentEdition: 'standard', platform: 'x86', fetchImpl: badPrivFetch, appDir: dir }),
    error => error.code === 'PACKAGE_PRIVILEGE_MISMATCH',
  )
  assert.throws(
    () => resolveUpdateTarget(meta, { targetEdition: 'standard', currentVersion: '3.0.1', currentEdition: 'standard', platform: 'x86' }),
    error => error.code === 'UP_TO_DATE',
  )
  assert.throws(
    () => resolveUpdateTarget(meta, { targetEdition: 'standard', currentVersion: '3.0.2', currentEdition: 'advanced', platform: 'x86' }),
    error => error.code === 'DOWNGRADE_UNSUPPORTED',
  )
  assert.throws(
    () => resolveUpdateTarget(meta, { targetEdition: 'standard', currentVersion: '3.0.0', currentEdition: 'standard', platform: 'arm' }),
    error => error.code === 'PACKAGE_UNAVAILABLE',
  )
  // same-version standard -> advanced switch is allowed by prepare; the platform
  // later decides whether the app center accepts same-version replacement.
  const sameAdv = createFpk({ version: '3.0.0', edition: 'advanced' })
  const sameMeta = validateUpdateMetadata(metadataFor({ standardVersion: '3.0.0', advancedVersion: '3.0.0', standardPkg: pkgInfo(std), advancedPkg: pkgInfo(sameAdv) }))
  sameMeta.packages['root-x86'].url = `${REPO_RAW}/same.fpk`
  sameMeta.packages['root-x86'].gitee = `${GITEE_RAW}/same.fpk`
  const sameFetch = responseMap({ [`${REPO_RAW}/same.fpk`]: sameAdv })
  const same = await stageUpdatePackage({ metadata: sameMeta, targetEdition: 'advanced', currentVersion: '3.0.0', currentEdition: 'standard', platform: 'x86', fetchImpl: sameFetch, appDir: dir })
  assert.equal(same.version, '3.0.0')
})

test('新增只读能力白名单与执行结果字段受限', async t => {
  const cases = [
    {
      id: 'org.example.cpu', name: 'CPU 测试', capability: 'metrics.cpu.read',
      permission: { capability: 'metrics.cpu.read', reason: '显示 CPU' },
      blocks: [{ type: 'gauge', label: 'CPU', value: 'snapshot.usagePercent', unit: '%', min: 0, max: 100 }, { type: 'stat', label: '负载', value: 'snapshot.load1' }],
      fields: ['usagePercent', 'load1', 'load5', 'sampledAt'],
      check: data => { assert.ok(data.usagePercent === null || (typeof data.usagePercent === 'number' && data.usagePercent >= 0 && data.usagePercent <= 100)); assert.equal(typeof data.load1, 'number'); assert.equal(typeof data.sampledAt, 'string') },
    },
    {
      id: 'org.example.capacity', name: '容量测试', capability: 'metrics.storage.read',
      permission: { capability: 'metrics.storage.read', reason: '显示容量' },
      blocks: [{ type: 'gauge', label: '容量', value: 'snapshot.usedPercent', unit: '%' }, { type: 'stat', label: '卷数', value: 'snapshot.mountCount' }],
      fields: ['mountCount', 'usedPercent', 'totalBytes', 'usedBytes', 'freeBytes', 'mounts', 'sampledAt'],
      check: data => { assert.equal(typeof data.mountCount, 'number'); assert.ok(Array.isArray(data.mounts)); assert.ok(data.totalBytes >= 0); assert.equal(typeof data.sampledAt, 'string') },
    },
    {
      id: 'org.example.traffic', name: '吞吐测试', capability: 'metrics.network.read',
      permission: { capability: 'metrics.network.read', reason: '显示吞吐' },
      blocks: [{ type: 'stat', label: '网卡', value: 'snapshot.interfaceCount' }, { type: 'stat', label: '接收', value: 'snapshot.rxBytesPerSec', unit: 'B/s' }],
      fields: ['interfaceCount', 'rxBytes', 'txBytes', 'rxBytesPerSec', 'txBytesPerSec', 'sampledAt'],
      check: data => { assert.equal(typeof data.interfaceCount, 'number'); assert.ok(data.rxBytes >= 0 && data.txBytes >= 0); assert.ok(data.rxBytesPerSec >= 0 && data.txBytesPerSec >= 0); assert.equal(typeof data.sampledAt, 'string') },
    },
  ]
  for (const item of cases) {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'toolbox-cap-'))
    t.after(() => rm(dir, { recursive: true, force: true }))
    const fixture = makeToolboxFixture({
      id: item.id, publisherId: 'org.example', name: item.name, version: '1.0.0',
      permissions: [item.permission],
      actions: [{ id: 'snapshot', trigger: 'open', capability: item.capability }],
      blocks: item.blocks,
      sourceId: 'org.example.tools',
    })
    const manager = await createAppManager({
      registryFile: path.join(dir, 'apps.json'), sourcesFile: path.join(dir, 'sources.json'),
      appsDir: path.join(dir, 'apps'), appVersion: '3.0.0', fetchImpl: fixture.fetchImpl,
    })
    const preview = await manager.previewSource({ url: fixture.url })
    await manager.addSource({ url: fixture.url, fingerprint: preview.fingerprint })
    await manager.install(item.id, { acceptPermissions: true })
    const result = await manager.runAction(item.id, 'snapshot')
    assert.equal(result.capability, item.capability)
    assert.deepEqual(Object.keys(result.data).sort(), [...item.fields].sort())
    item.check(result.data)
  }
})

test('声明式视图拒绝未开放的字段/能力与越权绑定', () => {
  const fixture = makeToolboxFixture({
    id: 'org.example.bad', publisherId: 'org.example', name: '坏页面',
    permissions: [{ capability: 'metrics.cpu.read', reason: '显示 CPU' }],
    actions: [{ id: 'snapshot', trigger: 'open', capability: 'metrics.cpu.read' }],
    blocks: [{ type: 'stat', label: 'PID', value: 'snapshot.pid' }],
  })
  return assert.rejects(async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'toolbox-bad-'))
    try {
      const manager = await createAppManager({ registryFile: path.join(dir, 'apps.json'), sourcesFile: path.join(dir, 'sources.json'), appsDir: path.join(dir, 'apps'), appVersion: '3.0.0', fetchImpl: fixture.fetchImpl })
      const preview = await manager.previewSource({ url: fixture.url })
      await manager.addSource({ url: fixture.url, fingerprint: preview.fingerprint })
      await manager.install('org.example.bad', { acceptPermissions: true })
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  }, /未授权字段/)
})


test('应用源 GitHub 主地址不可用时回退同源 Gitee 镜像并保持验签', async () => {
  const fixture = makeToolboxFixture({ platform: 'github' })
  const mirrorBase = 'https://gitee.com/zhpjuyun/fnos-toolbox/raw/main/toolbox'
  const primaryBase = fixture.rawBase
  const mirrorMap = new Map()
  for (const [url, body] of fixture.files) mirrorMap.set(url.replace(primaryBase, mirrorBase), body)
  const fetchImpl = async (url) => {
    const target = String(url)
    if (target.startsWith(primaryBase) || target.startsWith('https://api.github.com/')) {
      return new Response('rate limited', { status: 403 })
    }
    const body = mirrorMap.get(target)
    if (!body) return new Response('not found', { status: 404 })
    return new Response(body, { status: 200, headers: { 'content-length': String(body.length) } })
  }
  const parsed = parseRepoUrl(fixture.url)
  parsed.branch = 'main'
  const snapshot = await fetchSourceSnapshot(parsed, {
    fetchImpl,
    now: Date.parse('2026-12-27T00:00:00Z'),
    timeoutMs: 1000,
    mirrorBases: [mirrorBase],
  })
  assert.equal(snapshot.fingerprint, sha256(fixture.files.get(`${primaryBase}/source.json`)))
  assert.ok(snapshot.mirrorBases.includes(mirrorBase))
  const entry = snapshot.index.entries[0]
  const pkg = await fetchDeclarativePackage(snapshot, entry, { fetchImpl, timeoutMs: 1000 })
  assert.equal(pkg.manifest.id, entry.id)
  assert.equal(pkg.view.blocks[0].type, 'gauge')
})

test('仓库 update/latest.json 与发布包一致且通过 schema 2 与 FPK 校验', async () => {
  const root = path.resolve(import.meta.dirname, '..')
  const metadata = validateUpdateMetadata(JSON.parse(await readFile(path.join(root, 'update/latest.json'), 'utf8')))
  assert.equal(metadata.schemaVersion, 2)
  assert.equal(metadata.version, '6.0.0')
  assert.equal(metadata.editions.standard.version, '6.0.0')
  assert.equal(metadata.editions.standard.available, true)
  assert.equal(metadata.editions.advanced.version, '5.9.5')
  assert.equal(metadata.editions.advanced.available, true)
  for (const [key, edition] of [['x86', 'standard'], ['arm', 'standard'], ['root-x86', 'advanced'], ['root-arm', 'advanced']]) {
    const pkg = metadata.packages[key]
    assert.equal(pkg.edition, edition)
    const filename = pkg.url.split('/').pop()
    const buffer = await readFile(path.join(root, 'update/packages', filename))
    assert.equal(buffer.length, pkg.size)
    assert.equal(sha256(buffer), pkg.sha256)
    const info = verifyUpdatePackage(buffer, { edition, version: pkg.version, platform: pkg.platform, expectedSha256: pkg.sha256, expectedSize: pkg.size })
    assert.equal(info.manifest.appname, 'fn-port-relay')
    assert.equal(info.runAs, pkg.privilege)
  }
})

test('侧栏滚动轨道透明、滑块可见，并保留应用中心更新流程', async () => {
  const root = path.resolve(import.meta.dirname, '..')
  const style = await readFile(path.join(root, 'app/ui/style.css'), 'utf8')
  assert.match(style, /scrollbar-color:\s*#8baacb\s+transparent/)
  assert.match(style, /\.sidebar::-webkit-scrollbar-track, \.side-nav::-webkit-scrollbar-track\s*\{\s*background:\s*transparent/)
  assert.match(style, /\.sidebar::-webkit-scrollbar-thumb, \.side-nav::-webkit-scrollbar-thumb\s*\{\s*background:\s*#8baacb/)
  const apps = await readFile(path.join(root, 'app/ui/apps.js'), 'utf8')
  for (const marker of [
    '/app-center/v1/download/task',
    '/app-center/v1/download/status',
    '/app-center/v1/update/info',
    '/app-center/v1/update/task',
    '/app-center/v1/update/status',
    'api/update/prepare',
    '立即更新',
    'canSwitchToAdvanced',
    'start-update',
    'selfUpdate: true',
  ]) assert.ok(apps.includes(marker), `apps.js 缺少 ${marker}`)
})
