import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { access, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { gzipSync } from 'node:zlib'
import { EXTERNAL_FPK_MAX_BYTES, inspectExternalPackage } from '../app/scripts/lib/external-fpk.mjs'

const ROOT = path.resolve(import.meta.dirname, '..')

function tarHeader(name, size) {
  const header = Buffer.alloc(512)
  header.write(name, 0, 100, 'utf8')
  header.write('0000644\0', 100, 8, 'ascii')
  header.write('0000000\0', 108, 8, 'ascii')
  header.write('0000000\0', 116, 8, 'ascii')
  header.write(`${size.toString(8).padStart(11, '0')}\0`, 124, 12, 'ascii')
  header.write('00000000000\0', 136, 12, 'ascii')
  header.write('        ', 148, 8, 'ascii')
  header.write('0', 156, 1, 'ascii')
  header.write('ustar\0', 257, 6, 'ascii')
  header.write('00', 263, 2, 'ascii')
  return header
}

function createTar(files) {
  const parts = []
  for (const [name, content] of Object.entries(files)) {
    const data = Buffer.isBuffer(content) ? content : Buffer.from(content)
    parts.push(tarHeader(name, data.length), data)
    const rem = data.length % 512
    if (rem) parts.push(Buffer.alloc(512 - rem))
  }
  parts.push(Buffer.alloc(1024))
  return Buffer.concat(parts)
}

function makeFpk({ appname = 'fn-toolbox-test-native', version = '1.0.1', platform = 'x86', displayName = '工具箱测试', docker = false, extraFiles = {} } = {}) {
  const privilege = JSON.stringify({ defaults: { 'run-as': 'package' }, username: appname, groupname: appname })
  const inner = createTar({
    'config/privilege': privilege,
    'config/resource': docker ? JSON.stringify({ 'docker-project': { projects: [{ name: appname, path: 'docker' }] } }) : '{}',
    ...(docker ? { 'docker/docker-compose.yaml': 'services:\n  test:\n    image: scratch\n' } : {}),
    ...extraFiles,
  })
  const manifest = `appname = ${appname}\nversion = ${version}\ndisplay_name = ${displayName}\nplatform = ${platform}\nsource = thirdparty\n`
  const outer = createTar({
    manifest,
    'config/privilege': privilege,
    'cmd/main': '#!/bin/bash\nset -u\ncase "${1:-}" in start) sleep 1 & ;; esac\n',
    'app.tgz': gzipSync(inner),
  })
  return gzipSync(outer)
}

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

test('外部 FPK 校验区分原生与 Docker 应用并拒绝自身/错误架构/超限包', () => {
  const native = makeFpk()
  const n = inspectExternalPackage(native, { platform: 'x86' })
  assert.equal(n.appname, 'fn-toolbox-test-native')
  assert.equal(n.version, '1.0.1')
  assert.equal(n.kind, 'native')
  assert.equal(n.docker, false)
  assert.equal(n.runAs, 'package')
  assert.equal(n.size, native.length)
  assert.match(n.sha256, /^[0-9a-f]{64}$/)
  assert.match(n.fileName, /^fn-toolbox-test-native-1\.0\.1-[0-9a-f]{12}\.fpk$/)
  const docker = makeFpk({ appname: 'fn-toolbox-test-docker', docker: true, displayName: '工具箱Docker测试' })
  const d = inspectExternalPackage(docker, { platform: 'x86' })
  assert.equal(d.kind, 'docker')
  assert.equal(d.docker, true)
  assert.throws(() => inspectExternalPackage(makeFpk({ appname: 'fn-port-relay' }), { platform: 'x86' }), error => error.code === 'SELF_INSTALL_FORBIDDEN')
  assert.throws(() => inspectExternalPackage(makeFpk({ platform: 'arm' }), { platform: 'x86' }), error => error.code === 'FKP_PLATFORM_MISMATCH')
  assert.throws(() => inspectExternalPackage(makeFpk({ version: 'bad' }), { platform: 'x86' }), /version/)
  assert.throws(() => inspectExternalPackage(makeFpk({ displayName: '' }), { platform: 'x86' }), /display_name/)
  assert.throws(() => inspectExternalPackage(Buffer.from('not fpk'), { platform: 'x86' }), error => error.code === 'FKP_INVALID')
  assert.throws(() => inspectExternalPackage(native, { platform: 'x86', maxBytes: 100 }), error => error.code === 'FPK_TOO_LARGE')
  assert.equal(EXTERNAL_FPK_MAX_BYTES, 128 * 1024 * 1024)
})

test('本地 FPK 暂存接口管理员校验、清理旧包并支持清理', async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'toolbox-external-fpk-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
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
      PORT_RELAY_EXTERNAL_FPK_DIR: path.join(dir, 'external'),
      TOOLBOX_STORE_MODE: 'off',
      TRIM_APPVER: '4.0.1',
      TOOLBOX_UPDATE_URLS: 'https://example.invalid/update/latest.json',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  t.after(() => server.kill('SIGTERM'))
  const base = `http://127.0.0.1:${port}`
  let ready = false
  for (let i = 0; i < 100; i += 1) {
    try {
      const r = await fetch(`${base}/health`)
      if (r.ok) { ready = true; break }
    } catch {}
    await new Promise(resolve => setTimeout(resolve, 100))
  }
  assert.equal(ready, true, 'staged test server should start')
  const headers = { 'content-type': 'application/octet-stream', 'x-requested-with': 'fetch' }
  const native = makeFpk()
  const first = await fetch(`${base}/api/external/fpk/stage`, { method: 'POST', headers, body: native })
  assert.equal(first.status, 200)
  const staged1 = await first.json()
  assert.equal(staged1.kind, 'native')
  assert.equal(staged1.appname, 'fn-toolbox-test-native')
  assert.equal(staged1.path, path.join(dir, 'external', staged1.fileName))
  const info = await stat(staged1.path)
  assert.equal(info.mode & 0o077, 0)
  assert.deepEqual(await readFile(staged1.path), native)
  // second staging replaces the old staged package instead of accumulating files
  const docker = makeFpk({ appname: 'fn-toolbox-test-docker', docker: true, displayName: '工具箱Docker测试' })
  const second = await fetch(`${base}/api/external/fpk/stage`, { method: 'POST', headers, body: docker })
  assert.equal(second.status, 200)
  const staged2 = await second.json()
  assert.equal(staged2.kind, 'docker')
  assert.deepEqual((await readdir(path.join(dir, 'external'))).filter(name => name.endsWith('.fpk')), [staged2.fileName])
  await assert.rejects(access(staged1.path))
  // wrong content-type, invalid FPK and self package are rejected
  const badType = await fetch(`${base}/api/external/fpk/stage`, { method: 'POST', headers: { ...headers, 'content-type': 'application/json' }, body: native })
  assert.equal(badType.status, 415)
  const badFpk = await fetch(`${base}/api/external/fpk/stage`, { method: 'POST', headers, body: Buffer.from('not a fpk') })
  assert.equal(badFpk.status, 400)
  const selfFpk = await fetch(`${base}/api/external/fpk/stage`, { method: 'POST', headers, body: makeFpk({ appname: 'fn-port-relay' }) })
  assert.equal(selfFpk.status, 400)
  assert.equal((await selfFpk.json()).code, 'SELF_INSTALL_FORBIDDEN')
  // missing mutation header is rejected
  const noMutation = await fetch(`${base}/api/external/fpk/stage`, { method: 'POST', headers: { 'content-type': 'application/octet-stream' }, body: native })
  assert.equal(noMutation.status, 403)
  // external source fetch route validates its request shape before touching staging
  const fetchBad = await fetch(`${base}/api/external/fpk/fetch`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-requested-with': 'fetch' }, body: '{}' })
  assert.equal(fetchBad.status, 400)
  const fetchMissing = await fetch(`${base}/api/external/fpk/fetch`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-requested-with': 'fetch' }, body: JSON.stringify({ sourceId: 'missing', appId: 'fn.toolbox.editor' }) })
  assert.notEqual(fetchMissing.status, 200)
  // cleanup removes staged packages
  const cleanup = await fetch(`${base}/api/external/fpk/cleanup`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-requested-with': 'fetch' }, body: '{}' })
  assert.equal(cleanup.status, 200)
  assert.equal((await cleanup.json()).removed, 1)
  assert.deepEqual((await readdir(path.join(dir, 'external'))).filter(name => name.endsWith('.fpk')), [])
})

test('前端静态标记包含飞牛应用与本地 FPK 安装流程', async () => {
  const index = await readFile(path.join(ROOT, 'app/ui/index.html'), 'utf8')
  const appJs = await readFile(path.join(ROOT, 'app/ui/apps.js'), 'utf8')
  const server = await readFile(path.join(ROOT, 'app/scripts/server.mjs'), 'utf8')
  for (const marker of ['id="apps-install-fpk"', 'id="apps-fpk-file"', 'data-app-filter="fnapps"', 'data-app-filter="docker"']) {
    assert.ok(index.includes(marker), `index.html 缺少 ${marker}`)
  }
  for (const marker of [
    'api/external/fpk/stage',
    'api/external/fpk/cleanup',
    'api/external/fpk/fetch',
    'data-external-catalog-action',
    'externalCatalogState',
    '/app-center/v1/app/installed',
    '/app-center/v1/download/task',
    '/app-center/v1/install/info',
    '/app-center/v1/install/task',
    '/app-center/v1/install/status',
    '/app-center/v1/uninstall/info',
    '/app-center/v1/uninstall/start',
    '/app-center/v1/start/start',
    '/app-center/v1/stop/start',
    'Docker 应用',
    '原生应用',
  ]) assert.ok(appJs.includes(marker), `apps.js 缺少 ${marker}`)
  assert.ok(server.includes("pathname === '/api/external/fpk/stage'"))
  assert.ok(server.includes("pathname === '/api/external/fpk/fetch'"))
})
