import assert from 'node:assert/strict'
import test from 'node:test'
import { spawnSync } from 'node:child_process'
import { access, mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('..', import.meta.url))
const appDir = path.join(root, 'app')
const cmdDir = path.join(root, 'cmd')

function runScript(script, args, env) {
  return spawnSync('bash', [path.join(cmdDir, script), ...args], {
    encoding: 'utf8',
    timeout: 15_000,
    env: { ...process.env, ...env },
  })
}

async function exists(file) {
  try {
    await access(file)
    return true
  } catch {
    return false
  }
}

test('生命周期脚本启动、状态、重启、升级和卸载数据保留', async t => {
  const base = await mkdtemp(path.join(os.tmpdir(), 'r-'))
  t.after(() => rm(base, { recursive: true, force: true }))
  const dataDir = path.join(base, 'v')
  const socketPath = path.join(base, 's')
  const tempLog = path.join(base, 't.log')
  const env = {
    TRIM_APPDEST: appDir,
    TRIM_PKGVAR: dataDir,
    TRIM_TEMP_LOGFILE: tempLog,
    NODE_BIN: process.execPath,
    PORT_RELAY_SOCKET: socketPath,
    PORT_RELAY_LAN_IP: '10.20.30.40',
    GATEWAY_PREFIX: '/app/fn-port-relay',
    TRIM_APPVER: '1.0.0',
  }

  const installed = runScript('install_callback', [], env)
  assert.equal(installed.status, 0, installed.stderr)
  assert.equal((await readFile(path.join(dataDir, 'ports.json'), 'utf8')).trim(), '[]')

  const started = runScript('main', ['start'], env)
  assert.equal(started.status, 0, started.stderr)
  assert.equal(runScript('main', ['status'], env).status, 0)
  const socketInfo = await stat(socketPath)
  assert.equal(socketInfo.isSocket(), true)
  const firstPid = Number((await readFile(path.join(dataDir, 'app.pid'), 'utf8')).trim())
  assert.ok(firstPid > 0)
  process.kill(firstPid, 0)
  const scanFile = path.join(dataDir, 'scanner_data.json')
  assert.equal(await exists(scanFile), false)
  await writeFile(path.join(dataDir, 'scanner_trigger'), `${Date.now()}\n`)
  let scanData = null
  for (let i = 0; i < 30; i++) {
    if (await exists(scanFile)) {
      scanData = JSON.parse(await readFile(scanFile, 'utf8'))
      break
    }
    await new Promise(resolve => setTimeout(resolve, 100))
  }
  assert.ok(scanData && Array.isArray(scanData.ports))

  const restarted = runScript('main', ['restart'], env)
  assert.equal(restarted.status, 0, restarted.stderr)
  assert.equal(runScript('main', ['status'], env).status, 0)
  const secondPid = Number((await readFile(path.join(dataDir, 'app.pid'), 'utf8')).trim())
  assert.notEqual(secondPid, firstPid)

  const stopped = runScript('main', ['stop'], env)
  assert.equal(stopped.status, 0, stopped.stderr)
  assert.equal(runScript('main', ['status'], env).status, 3)
  assert.equal(await exists(socketPath), false)

  const configFile = path.join(dataDir, 'ports.json')
  const sample = `${JSON.stringify([{ port: 18080, name: '备份', protocol: 'http', tlsInsecure: false, enabled: true }], null, 2)}\n`
  await writeFile(configFile, sample)
  assert.equal(runScript('upgrade_init', [], env).status, 0)
  assert.equal(await readFile(`${configFile}.bak`, 'utf8'), sample)
  assert.equal(runScript('upgrade_callback', [], env).status, 0)
  assert.equal(await readFile(configFile, 'utf8'), sample)

  await writeFile(configFile, '{broken')
  assert.equal(runScript('upgrade_callback', [], env).status, 0)
  assert.equal(await readFile(configFile, 'utf8'), sample)

  const volume = path.join(base, 'vol1')
  const persistentVar = path.join(volume, '@appdata', 'fn-port-relay')
  const persistentEtc = path.join(volume, '@appconf', 'fn-port-relay')
  await mkdir(path.join(persistentVar, 'nested'), { recursive: true })
  await mkdir(persistentEtc, { recursive: true })
  await writeFile(path.join(persistentVar, 'ports.json'), sample)
  const uninstallEnv = {
    ...env,
    TRIM_PKGVAR: persistentVar,
    TRIM_PKGETC: persistentEtc,
    wizard_remove_data: 'false',
  }
  assert.equal(runScript('uninstall_callback', [], uninstallEnv).status, 0)
  assert.equal(await exists(path.join(persistentVar, 'ports.json')), true)
  assert.equal(runScript('uninstall_callback', [], { ...uninstallEnv, wizard_remove_data: 'true' }).status, 0)
  assert.equal(await exists(persistentVar), false)
  assert.equal(await exists(persistentEtc), false)
})
