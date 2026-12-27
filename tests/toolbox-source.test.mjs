import assert from 'node:assert/strict'
import { readdir, readFile } from 'node:fs/promises'
import path from 'node:path'
import test from 'node:test'
import { fetchSourceSnapshot, fetchDeclarativePackage } from '../app/scripts/lib/app-sources.mjs'
import { compareSemver } from '../app/scripts/lib/semver.mjs'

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
  const now = Date.parse('2026-12-27T13:30:00Z')
  const snapshot = await fetchSourceSnapshot('https://github.com/qq85423296/fnos-toolbox', { fetchImpl, now, timeoutMs: 1000 })
  assert.equal(snapshot.descriptor.sourceId, 'fn.toolbox.official')
  assert.equal(snapshot.fingerprint, 'd173ee7177766f3f91e528f8f087d283bd4e565aafff82f68525636ea836bf42')
  assert.ok(snapshot.index.sequence >= 2)
  const byId = new Map(snapshot.index.entries.map(entry => [entry.id, entry]))
  for (const id of ['fn.toolbox.memory', 'fn.toolbox.cpu', 'fn.toolbox.capacity', 'fn.toolbox.traffic']) {
    assert.ok(byId.has(id), `缺少在线应用 ${id}`)
  }
  for (const entry of snapshot.index.entries) {
    const pkg = await fetchDeclarativePackage(snapshot, entry, { fetchImpl, timeoutMs: 1000 })
    assert.equal(pkg.manifest.id, entry.id)
    assert.equal(pkg.manifest.version, entry.version)
    assert.equal(pkg.view.schemaVersion, 1)
    assert.ok(pkg.manifest.permissions.length >= 0)
    assert.equal(pkg.manifest.runtime.background, false)
  }
  const capabilities = new Map()
  for (const entry of snapshot.index.entries) {
    const pkg = await fetchDeclarativePackage(snapshot, entry, { fetchImpl, timeoutMs: 1000 })
    capabilities.set(entry.id, pkg.manifest.permissions.map(item => item.capability))
  }
  assert.deepEqual(capabilities.get('fn.toolbox.memory'), ['metrics.memory.read'])
  assert.deepEqual(capabilities.get('fn.toolbox.cpu'), ['metrics.cpu.read'])
  assert.deepEqual(capabilities.get('fn.toolbox.capacity'), ['metrics.storage.read'])
  assert.ok(capabilities.get('fn.toolbox.traffic').includes('metrics.network.read'))
  const memoryVersion = byId.get('fn.toolbox.memory').version
  assert.equal(compareSemver(memoryVersion, '1.0.0'), 0)
})
