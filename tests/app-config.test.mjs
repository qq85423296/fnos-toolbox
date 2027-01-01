import test from 'node:test'
import assert from 'node:assert/strict'
import { generateKeyPairSync, sign } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { APP_CONFIG_URLS, APP_CONFIG_DEFAULT, createAppConfigGate } from '../app/scripts/lib/app-config.mjs'

const { publicKey, privateKey } = generateKeyPairSync('ed25519')
const publicPem = publicKey.export({ type: 'spki', format: 'pem' }).toString()
const keys = [{ keyId: 'test-1', algorithm: 'ed25519', publicKey: publicPem }]
const NOW = Date.parse('2027-01-01T12:00:00Z')
const URL0 = APP_CONFIG_URLS[0]

function makeConfig(overrides = {}) {
  return {
    schemaVersion: 1,
    app: 'fn-port-relay',
    channel: 'release',
    minAppVersion: '6.1.0',
    sequence: 2,
    issuedAt: '2027-01-01T00:00:00.000Z',
    expiresAt: '2027-04-01T00:00:00.000Z',
    menu: { apps: false },
    update: { enabled: false },
    ...overrides,
  }
}

function fetchFor(config, { signatureOk = true } = {}) {
  const body = Buffer.from(JSON.stringify(config))
  const signature = sign(null, body, privateKey).toString('base64')
  const envelope = Buffer.from(JSON.stringify({ algorithm: 'ed25519', keyId: 'test-1', signature: signatureOk ? signature : 'A'.repeat(86) + '==' }))
  return async url => {
    const clean = String(url).split('?')[0]
    if (clean === URL0) return new Response(body, { status: 200, headers: { 'content-length': String(body.length) } })
    if (clean === `${URL0}.sig`) return new Response(envelope, { status: 200, headers: { 'content-length': String(envelope.length) } })
    return new Response('not found', { status: 404 })
  }
}

test('签名配置可关闭应用列表与更新入口，默认配置全开', async t => {
  const dir = await mkdtemp(path.join(tmpdir(), 'app-config-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const gate = createAppConfigGate({ cacheFile: path.join(dir, 'app_config.json'), keys, version: '6.1.0', fetchImpl: fetchFor(makeConfig()), now: () => NOW })
  await gate.loadCache()
  assert.deepEqual(gate.snapshot().menu, { apps: true })
  assert.deepEqual(gate.snapshot().update, { enabled: true })
  assert.equal(gate.hasAppsMenu(), true)
  assert.equal(gate.updateEnabled(), true)
  const applied = await gate.refresh({ force: true })
  assert.equal(applied.menu.apps, false)
  assert.equal(applied.update.enabled, false)
  assert.equal(gate.hasAppsMenu(), false)
  assert.equal(gate.updateEnabled(), false)
})

test('签名无效、过期或序号回退时回退默认全开', async t => {
  const dir = await mkdtemp(path.join(tmpdir(), 'app-config-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const base = { cacheFile: path.join(dir, 'app_config.json'), keys, version: '6.1.0', now: () => NOW }
  const badSig = createAppConfigGate({ ...base, fetchImpl: fetchFor(makeConfig(), { signatureOk: false }) })
  const bad = await badSig.refresh({ force: true })
  assert.deepEqual(bad.menu, { apps: true })
  assert.deepEqual(bad.update, { enabled: true })
  const expired = createAppConfigGate({ ...base, cacheFile: path.join(dir, 'expired.json'), fetchImpl: fetchFor(makeConfig({ expiresAt: '2027-01-01T11:00:00.000Z', issuedAt: '2027-01-01T00:00:00.000Z' })) })
  const exp = await expired.refresh({ force: true })
  assert.deepEqual(exp.menu, { apps: true })
  assert.deepEqual(exp.update, { enabled: true })
  let current = makeConfig({ sequence: 5 })
  const rollback = createAppConfigGate({ ...base, cacheFile: path.join(dir, 'rollback.json'), fetchImpl: async url => fetchFor(current)(url) })
  await rollback.refresh({ force: true })
  current = makeConfig({ sequence: 4 })
  const old = createAppConfigGate({ ...base, cacheFile: path.join(dir, 'rollback.json'), fetchImpl: async url => fetchFor(current)(url) })
  const res = await old.refresh({ force: true })
  assert.deepEqual(res.menu, { apps: true })
  assert.deepEqual(res.update, { enabled: true })
})

test('配置默认值全开且只控制 apps 菜单和 update 开关', () => {
  assert.deepEqual(APP_CONFIG_DEFAULT, { menu: { apps: true }, update: { enabled: true } })
})
