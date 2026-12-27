import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import { PortStore, isOwnerOnlyMode, normalizePort } from '../app/scripts/lib/config.mjs'

test('配置权限只允许所有者访问，兼容 NAS 报告 0700 的情况', () => {
  for (const mode of [0o600, 0o700]) assert.equal(isOwnerOnlyMode(mode), true)
  for (const mode of [0o640, 0o660, 0o664, 0o604, 0o400, 0o000]) assert.equal(isOwnerOnlyMode(mode), false)
})

test('端口规范化拒绝循环转发、非法协议和控制字符', () => {
  for (const port of [0, -1, 65536, 1.5, 5666, 5667]) assert.throws(() => normalizePort({ port }))
  assert.throws(() => normalizePort({ port: 18080, protocol: 'ftp' }))
  assert.throws(() => normalizePort({ port: 18080, name: 'bad\nname' }))
  assert.deepEqual(normalizePort({ port: 443, protocol: 'https', tlsInsecure: true }), {
    port: 443, name: '端口 443', protocol: 'https', tlsInsecure: true, enabled: true,
  })
})

test('配置原子保存、重载、更新与删除，失败不留下半文件', async t => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'relay-store-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const file = path.join(directory, 'ports.json')
  const store = await new PortStore(file).init()
  await store.put({ name: '备份', port: 18080 })
  await assert.rejects(store.put({ name: '重复备份', port: 18080 }), error => error.code === 'PORT_EXISTS')
  await store.put({ name: '备份中心', port: 18080, replace: true, enabled: false })
  assert.equal(store.list().length, 1)
  const reloaded = await new PortStore(file).init()
  assert.equal(reloaded.get(18080).name, '备份中心')
  assert.equal(reloaded.get(18080).enabled, false)
  assert.equal((await readFile(file, 'utf8')).includes('备份中心'), true)
  await reloaded.remove(18080)
  assert.equal((await new PortStore(file).init()).list().length, 0)
})

test('编辑映射支持修改名称、端口、协议，并拒绝端口冲突', async t => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'relay-edit-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const file = path.join(directory, 'ports.json')
  const store = await new PortStore(file).init()
  await store.put({ name: '原服务', port: 18080, protocol: 'http' })
  await store.put({ name: '占用端口', port: 18081 })
  const updated = await store.update(18080, { name: '新服务', port: 18082, protocol: 'https', tlsInsecure: true })
  assert.equal(updated.name, '新服务')
  assert.equal(updated.port, 18082)
  assert.equal(updated.protocol, 'https')
  assert.equal(updated.tlsInsecure, true)
  assert.equal(store.get(18080), null)
  assert.equal(store.get(18082).name, '新服务')
  await assert.rejects(store.update(18082, { port: 18081 }), error => error.code === 'PORT_EXISTS')
  assert.equal(store.get(18082).name, '新服务')
  assert.equal((await new PortStore(file).init()).get(18082).name, '新服务')
})
