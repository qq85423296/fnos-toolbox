import assert from 'node:assert/strict'
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { fetchSourceSnapshot, fetchDeclarativePackage, fetchExternalPackage } from '../app/scripts/lib/app-sources.mjs'
import { compareSemver } from '../app/scripts/lib/semver.mjs'
import { createAppManager } from '../app/scripts/lib/app-manager.mjs'

const ROOT = path.resolve(import.meta.dirname, '..')
const TOOLBOX_DIR = path.join(ROOT, 'toolbox')
const RAW_BASE = 'https://raw.githubusercontent.com/qq85423296/fnos-toolbox/main/toolbox'
const API_URL = 'https://api.github.com/repos/qq85423296/fnos-toolbox'

async function readTree(dir, prefix = '') {
  const result = {}
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const relative = prefix ? `${prefix}/${entry.name}` : entry.name
    if (entry.isDirectory()) Object.assign(result, await readTree(path.join(dir, entry.name), relative))
    else result[relative] = await readFile(path.join(dir, entry.name))
  }
  return result
}

test('官方 toolbox 应用源签名、版本单调性与多应用声明有效', async () => {
  const files = await readTree(TOOLBOX_DIR)
  const responses = new Map()
  responses.set(API_URL, Buffer.from(JSON.stringify({ default_branch: 'main' })))
  for (const [relative, data] of Object.entries(files)) responses.set(`${RAW_BASE}/${relative}`, data)
  const calls = []
  const fetchImpl = async (url) => {
    calls.push(String(url))
    const data = responses.get(String(url))
    if (!data) return new Response('not found', { status: 404 })
    return new Response(data, { status: 200, headers: { 'content-type': 'application/json' } })
  }
  const now = Date.parse('2026-12-28T00:30:00Z')
  const snapshot = await fetchSourceSnapshot('https://github.com/qq85423296/fnos-toolbox', { fetchImpl, now, timeoutMs: 1000 })
  assert.equal(snapshot.descriptor.sourceId, 'fn.toolbox.official')
  assert.equal(snapshot.fingerprint, 'd173ee7177766f3f91e528f8f087d283bd4e565aafff82f68525636ea836bf42')
  assert.ok(snapshot.index.sequence >= 2)
  const byId = new Map(snapshot.index.entries.map(entry => [entry.id, entry]))
  for (const id of ['fn.toolbox.memory', 'fn.toolbox.cpu', 'fn.toolbox.capacity', 'fn.toolbox.traffic']) {
    assert.ok(byId.has(id), `缺少在线应用 ${id}`)
  }
  const declarativeEntries = snapshot.index.entries.filter(entry => entry.type === 'declarative')
  const externalEntries = snapshot.index.entries.filter(entry => entry.type === 'external')
  for (const entry of declarativeEntries) {
    const pkg = await fetchDeclarativePackage(snapshot, entry, { fetchImpl, timeoutMs: 1000 })
    assert.equal(pkg.manifest.id, entry.id)
    assert.equal(pkg.manifest.version, entry.version)
    assert.equal(pkg.view.schemaVersion, 1)
    assert.ok(pkg.manifest.permissions.length >= 0)
    assert.equal(pkg.manifest.runtime.background, false)
  }
  const capabilities = new Map()
  for (const entry of declarativeEntries) {
    const pkg = await fetchDeclarativePackage(snapshot, entry, { fetchImpl, timeoutMs: 1000 })
    capabilities.set(entry.id, pkg.manifest.permissions.map(item => item.capability))
  }
  const externalById = new Map(externalEntries.map(entry => [entry.id, entry]))
  assert.ok(externalById.has('fn.toolbox.editor'))
  assert.ok(externalById.has('fn.toolbox.media-bridge'))
  assert.equal(externalById.get('fn.toolbox.editor').appname, 'com.qq85423296.fnos-editor')
  assert.equal(externalById.get('fn.toolbox.editor').version, '1.0.2')
  assert.equal(externalById.get('fn.toolbox.editor').kind, 'native')
  assert.equal(externalById.get('fn.toolbox.editor').privilege, 'root')
  assert.equal(externalById.get('fn.toolbox.media-bridge').appname, 't3-media-bridge')
  assert.equal(externalById.get('fn.toolbox.media-bridge').version, '1.1.5')
  for (const entry of externalEntries) {
    const pkg = await fetchExternalPackage(snapshot, entry, { platform: 'x86', fetchImpl, timeoutMs: 1000 })
    assert.equal(pkg.packageInfo.appname, entry.appname)
    assert.equal(pkg.packageInfo.version, entry.version)
    assert.equal(pkg.packageInfo.kind, entry.kind)
    assert.equal(pkg.packageInfo.runAs, entry.privilege)
    assert.equal(pkg.buffer.length, pkg.artifact.size)
  }
  assert.deepEqual(capabilities.get('fn.toolbox.memory'), ['metrics.memory.read'])
  assert.deepEqual(capabilities.get('fn.toolbox.cpu'), ['metrics.cpu.read'])
  assert.deepEqual(capabilities.get('fn.toolbox.capacity'), ['metrics.storage.read'])
  assert.ok(capabilities.get('fn.toolbox.traffic').includes('metrics.network.read'))
  const memoryVersion = byId.get('fn.toolbox.memory').version
  assert.equal(compareSemver(memoryVersion, '1.0.0'), 0)
})


test('官方源外部 FPK 条目进入应用列表但不写入声明式注册表，并支持按需下载校验', async t => {
  const files = await readTree(TOOLBOX_DIR)
  const responses = new Map()
  responses.set(API_URL, Buffer.from(JSON.stringify({ default_branch: 'main' })))
  for (const [relative, data] of Object.entries(files)) responses.set(`${RAW_BASE}/${relative}`, data)
  const fetchImpl = async (url) => {
    const data = responses.get(String(url))
    if (!data) return new Response('not found', { status: 404 })
    return new Response(data, { status: 200, headers: { 'content-type': 'application/json' } })
  }
  const dir = await mkdtemp(path.join(os.tmpdir(), 'toolbox-external-catalog-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const manager = await createAppManager({
    registryFile: path.join(dir, 'apps.json'),
    sourcesFile: path.join(dir, 'sources.json'),
    appsDir: path.join(dir, 'apps'),
    appVersion: '3.2.1',
    fetchImpl,
    timeoutMs: 1000,
  })
  const preview = await manager.previewSource({ url: 'https://github.com/qq85423296/fnos-toolbox' })
  const previewEditor = preview.entries.find(entry => entry.id === 'fn.toolbox.editor')
  assert.equal(previewEditor.type, 'external')
  assert.equal(previewEditor.appname, 'com.qq85423296.fnos-editor')
  await manager.addSource({ url: 'https://github.com/qq85423296/fnos-toolbox', fingerprint: preview.fingerprint })
  const snap = await manager.snapshot()
  const editor = snap.apps.find(app => app.id === 'fn.toolbox.editor')
  assert.equal(editor.type, 'external')
  assert.equal(editor.appname, 'com.qq85423296.fnos-editor')
  assert.equal(editor.kind, 'native')
  assert.equal(editor.privilege, 'root')
  assert.equal(editor.installed, false)
  assert.equal(editor.sourceId, 'github:qq85423296/fnos-toolbox@main/toolbox')
  const media = snap.apps.find(app => app.id === 'fn.toolbox.media-bridge')
  assert.equal(media.appname, 't3-media-bridge')
  assert.equal(media.type, 'external')
  await assert.rejects(manager.install('fn.toolbox.editor', { acceptPermissions: true }), error => error.code === 'EXTERNAL_APP_INSTALL')
  const pkg = await manager.fetchExternalCatalogPackage(editor.sourceId, editor.id, { platform: 'x86' })
  assert.equal(pkg.packageInfo.appname, 'com.qq85423296.fnos-editor')
  assert.equal(pkg.packageInfo.version, '1.0.2')
  assert.equal(pkg.packageInfo.runAs, 'root')
  assert.equal(pkg.buffer.length, pkg.artifact.size)
})
