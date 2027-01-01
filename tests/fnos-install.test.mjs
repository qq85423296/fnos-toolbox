import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { runInNewContext } from 'node:vm'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { installVolumes } from '../app/scripts/lib/monitor.mjs'
import { loadStoreIndex } from '../app/ui/fnos-catalog.js'
import { checkStoreApp, downloadRequest, settingsAnchor, installPlan, installRequest, stagedApp } from '../app/ui/fnos-install.js'

const raw = {
  appName: 'demo.photo', name: '相册', sourceID: 'fn-demo', versionID: 21, version: '1.2.3',
  status: 'noinstall', source: 'official', docker: true, riskControl: { riskLevel: 'none' },
  appDetail: { distributor: '示例开发者', installSize: 1000 },
}
const app = (await loadStoreIndex(async () => ({ list: [raw] }))).get(raw.appName)
const wizard = { name: raw.name, installType: 'volume', docker: true, hasLicense: false, hasWizard: false, apiScope: [] }
const config = { volumeID: 3, start: false, values: new Map() }
const step = (...items) => ({ ...wizard, hasWizard: true, wizardContent: [{ stepTitle: '配置', items }] })

test('已安装应用的设置通过固定飞牛页面打开，不接受路径、参数或自身覆盖', () => {
  assert.equal(settingsAnchor(raw.appName), 'trim.setting/application-settings?appName=demo.photo')
  for (const name of ['fn-port-relay', 'FN-Port-Relay', 'test?a=1', 'x&y', './bad', '', 'a\n', null]) {
    assert.throws(() => settingsAnchor(name))
  }
})

test('只允许当前飞牛目录中的未安装条目，绑定来源、版本、类型，不透传下载地址或订阅包信息', () => {
  assert.equal(checkStoreApp(app, raw, []).publisher, '示例开发者')
  assert.throws(() => checkStoreApp(app, raw, [raw]))
  assert.throws(() => checkStoreApp(app, raw, null))
  for (const diff of [{ appName: 'other' }, { sourceID: 'other' }, { version: '2' }, { versionID: 22 },
    { status: 'installing' }, { docker: false }, { manualInstall: true }, { canInstall: false },
    { riskControl: { riskLevel: 'high' } }, { appDetail: { isAboveOsVersionLimit: true } }]) {
    assert.throws(() => checkStoreApp(app, { ...raw, ...diff }, []))
  }
  assert.throws(() => checkStoreApp({ ...app, riskLevel: 'high' }, raw, []))
  assert.deepEqual(downloadRequest({ ...app, url: 'https://example.invalid', path: 'fake.fpk' }, 5), {
    packageSourceType: 'cloud', appName: 'demo.photo', version: '1.2.3', sourceID: 'fn-demo', volumeID: 5,
  })
  for (const v of [0, -1, 1.1, '3']) assert.throws(() => downloadRequest(app, v))
})

test('普通安装保留数据卷与启动设置，系统分区与数据卷独立，不使用目录以外的权限', async () => {
  const plan = installPlan(app, { wizardInfo: wizard, constraint: { isSystemVersionMatch: true } })
  assert.deepEqual(await installRequest(app, plan, { ...config, allowFiles: true }), {
    appName: 'demo.photo', version: '1.2.3', packageType: 'cloud',
    systemParameters: { installVolumeID: 3, dataVolumeId: 3, agreedToProtocol: true, immediateStart: false, apiScope: {} },
    customParameters: [],
  })
  const system = installPlan(app, { wizardInfo: { ...wizard, installType: 'root' } })
  const { systemParameters } = await installRequest(app, system, { ...config, start: true })
  assert.equal(systemParameters.installVolumeID, 0)
  assert.equal(systemParameters.dataVolumeId, 3)
  assert.equal(systemParameters.immediateStart, true)
})

test('许可、向导及文件授权逐项确认，参数保留字段类型并拒绝未声明的选项', async () => {
  const options = ['a', 'b'].map(value => ({ label: value, value }))
  const plan = installPlan(app, { wizardInfo: {
    ...step({ type: 'tips', helpText: '<em>提示</em>' }, { type: 'text', field: 'wizard_name', rules: [{ required: true }] },
      { type: 'radio', field: 'mode', options }, { type: 'select', field: 'kind', options },
      { type: 'checkbox', field: 'tools', initValue: 'a,b', options }, { type: 'switch', field: 'enabled' }),
    hasLicense: true, licenseContent: '<p>协议</p>', apiScope: ['trim.file.userAccess'],
  } })
  assert.equal(plan.license, '协议')
  assert.equal(plan.steps[0].items[0].help, '提示')
  const values = new Map([['wizard_name', 'test'], ['mode', 'a'], ['kind', 'b'], ['tools', ['a', 'b']], ['enabled', false]])
  await assert.rejects(installRequest(app, plan, { ...config, values }), /协议/)
  const input = { ...config, values, accepted: true }
  const req = await installRequest(app, plan, input)
  assert.deepEqual(req.customParameters, Array.from(values, ([key, value]) => ({ key, value })))
  assert.deepEqual(req.systemParameters.apiScope, { 'trim.file.userAccess': false })
  assert.deepEqual((await installRequest(app, plan, { ...input, allowFiles: true })).systemParameters.apiScope, { 'trim.file.userAccess': true })
  for (const [key, value] of [['wizard_name', ' '], ['mode', 'x'], ['tools', 'a'], ['tools', ['a', 'x']], ['enabled', 'false']]) {
    await assert.rejects(installRequest(app, plan, { ...input, values: new Map(values).set(key, value) }))
  }
})

test('已有任务、不兼容、未满足依赖、验证异常或未知向导不允许跳过确认', () => {
  for (const extra of [{ taskId: 'other' }, { installed: true }, { packageType: 'path' }, { packageSourceType: 'file' },
    { version: 'wrong' }, { sourceID: 'wrong' }, { docker: { isNotInitialized: true } }, { docker: { isNotAvailable: true } },
    { constraint: { isSystemVersionMatch: false } },
    { constraint: { isSystemVersionMatch: true, dependencyApps: [{ isInstalled: false }] } },
    { packageVerification: { requiresConfirmation: true } }, { packageVerification: { status: 'invalid' } }]) {
    assert.throws(() => installPlan(app, { wizardInfo: wizard, ...extra }))
  }
  for (const w of [undefined, { ...wizard, hasLicense: true }, { ...wizard, apiScope: ['unknown'] }, { ...wizard, hasWizard: true },
    step({ type: 'file', field: 'file', multiple: true }), step({ type: 'javascript', field: 'pass' }), step({ type: 'text', field: 'TRIM_APPDEST' }),
    step({ type: 'text', field: 'x', rules: [{ custom: 'unknown' }] }), step({ type: 'radio', field: 'mode', options: [] }),
    step({ type: 'text', field: 'x' }, { type: 'text', field: 'x' })]) {
    assert.throws(() => installPlan(app, { wizardInfo: w }))
  }
})

test('仅枚举可读取的本机数据卷，按编号排序且不返回设备和路径', async t => {
  const dir = await mkdtemp(path.join(tmpdir(), 'volumes-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const file = path.join(dir, 'mounts')
  await writeFile(file, ['/ ext4', '/vol7 btrfs', '/vol7 btrfs', '/vol3 ext4', '/vol2 nfs', '/vol5 ext4',
    '/vol1/home ext4', '/fs trimafs', '/vol0 xfs'].map(s => 'test ' + s + ' rw 0 0').join('\n'))
  const calls = []
  const volumes = installVolumes({ mountsFile: file, statfs(mount) {
    calls.push(mount)
    if (mount === '/vol5') throw new Error('unavailable')
    return { bavail: 10, bfree: 11, bsize: 4096, blocks: 20 }
  } })
  assert.deepEqual(calls, ['/vol7', '/vol3', '/vol5'])
  assert.deepEqual(volumes, [{ id: 3, availableBytes: 40960 }, { id: 7, availableBytes: 40960 }])
})

test('多步向导遮蔽密码和敏感文本，校验规则与类型，参数只按声明顺序提交', async t => {
  const code = await readFile(new URL('../app/ui/fnos-pattern.js', import.meta.url), 'utf8')
  const originalWorker = globalThis.Worker
  let workers = 0
  globalThis.Worker = class {
    constructor(url) {
      assert.ok(url.pathname.endsWith('/fnos-pattern.js'))
      workers++
    }
    postMessage(data) {
      const self = { postMessage: result => this.onmessage({ data: result }) }
      runInNewContext(code + '\nself.onmessage({data})', { self, data }, { timeout: 500 })
    }
    terminate() { workers-- }
  }
  t.after(() => {
    if (originalWorker === undefined) delete globalThis.Worker
    else globalThis.Worker = originalWorker
    assert.equal(workers, 0)
  })
  const w = step({ type: 'password', field: 'secret', label: '新密码', rules: [
    { required: true }, { min: 4, max: 12, message: '长度应为 4 到 12' }, { pattern: '^[a-z]+$', message: '只允许小写字母' },
  ] }, { type: 'text', field: 'api_key' })
  w.wizardContent.push({ stepTitle: '网络', items: [
    { type: 'select', field: 'network', options: [{ value: 0, label: '关闭' }, { value: 1, label: '开启' }], initValue: 0 },
    { type: 'text', field: 'port', rules: [{ len: 4 }] },
    { type: 'checkbox', field: 'colors', rules: [{ min: 2 }], options: ['red','blue'].map(value => ({ label: value, value })) },
  ] })
  const plan = installPlan(app, { wizardInfo: w })
  assert.equal(plan.steps[0].items[1].type, 'password')
  assert.equal(plan.steps[1].items[0].initial, 0)
  const values = new Map([['secret','example'],['api_key',''],['network',0],['port','8888'],['colors',['red','blue']],['unknown','ignored']])
  const send = (key, value) => installRequest(app, plan, { ...config, values: new Map(values).set(key, value) })
  for (const [k, v, match] of [['secret','',/新密码/],['secret','x',/长度/],['secret','n0pe',/小写/],
    ['port','99',/port/], ['colors',['red'],/colors/],['network','1',/network/]]) {
    await assert.rejects(send(k, v), e => e.field === k && match.test(e.message) && !e.message.includes('n0pe'))
  }
  const payload = await send('secret','example')
  assert.deepEqual(payload.customParameters, [...values].slice(0, 5).map(([key,value]) => ({ key, value })))
})

test('文件和目录限单选绝对路径，禁止越界、保留目录、格式不符和包静默预选', async () => {
  const plan = installPlan(app, { wizardInfo: step(
    { type: 'file', field: 'config', directory: false, accept: ['.json'], rules: [{required:true}], initValue: '/vol2/mock/example.json' },
    { type: 'file', field: 'folder', directory: true }) })
  assert.equal(plan.steps[0].items[0].initial, '')
  const send = file => installRequest(app, plan, { ...config, values: new Map([['config',file], ['folder','/vol1/mock/data']]) })
  for (const bad of ['', '../a.json', '/vol1/../a.json', '/vol2/docker/a.json', '/vol1/@appdata/a.json', '/vol2/mock/other.txt', ['/vol2/mock/a.json']]) {
    await assert.rejects(send(bad), err => err.field === 'config')
  }
  assert.equal((await send('/vol2/mock/配置.JSON')).customParameters[0].value, '/vol2/mock/配置.JSON')
})

test('暂存 FPK 对照身份及升级许可，用户必须核对未验证指纹，升级保留原卷和既有授权', async () => {
  const stage = { appname: raw.appName, name: raw.name, version: raw.version, kind: 'docker' }
  const parsed = { appName: raw.appName, version: raw.version, installed: true, installedInfo: { canUpgrade: true },
    packageType: 'path', docker: true }
  for (const diff of [{ appName: 'other' }, { version: '7' }, { packageType: 'cloud' }, { docker: false },
    { installedInfo: {} }, { installedInfo: { canUpgrade: false } }]) {
    assert.throws(() => stagedApp(stage, { ...parsed, ...diff }))
  }
  const staged = stagedApp(stage, parsed)
  const wizardInfo = { ...step({ type: 'switch', field: 'enable' }), installedVolumeID: 3,
    oldApiScope: ['trim.file.userAccess'], apiScope: ['trim.file.userAccess'] }
  const fingerprint = 'ab'.repeat(32)
  const info = { wizardInfo, packageVerification: { status: 'unsigned', requiresConfirmation: true, fingerprint } }
  const plan = installPlan(staged, info)
  assert.throws(() => installPlan(app, info))
  assert.throws(() => installPlan(staged, { ...info, wizardInfo: { ...wizardInfo, installedVolumeID: 0 } }))
  assert.throws(() => installPlan(staged, { ...info, packageVerification: { requiresConfirmation: true } }))
  assert.equal(installPlan(staged, { ...info, packageVerification: { status: 'invalid', fingerprint } }).signatureInvalid, true)
  assert.throws(() => installPlan(staged, { ...info, packageVerification: { status: 'invalid' } }))
  const data = { ...config, values: new Map([['enable', true]]), allowFiles: true, trusted: true }
  await assert.rejects(installRequest(staged, plan, { ...data, trusted: false }), /指纹/)
  await assert.rejects(installRequest(staged, plan, { ...data, volumeID: 6 }))
  const body = await installRequest(staged, plan, data)
  assert.deepEqual(body.customParameters, [{ key: 'enable', value: true }])
  assert.equal(body.updateVersion, parsed.version)
  assert.equal(body.version, undefined)
  assert.equal(body.packageType, 'path')
  assert.deepEqual(body.systemParameters.apiScope, {})
  assert.equal(body.systemParameters.signatureConfirmation, fingerprint)
  const fresh = stagedApp(stage, { ...parsed, installed: false })
  const install = await installRequest(fresh, installPlan(fresh, info), data)
  assert.equal(install.version, parsed.version)
  assert.deepEqual(install.systemParameters.apiScope, { 'trim.file.userAccess': true })
})

test('依赖失败显示原因，不接受未识别的校验规则、保留字段或重复跨步键', () => {
  const deps = [{ appName: 'nodejs_v24', isInstalled: true, isMatch: true, installedAppInfo: { status: 'nostart' } }]
  assert.doesNotThrow(() => installPlan(app, { wizardInfo: wizard, constraint: { isSystemVersionMatch: true, dependencyApps: deps } }))
  assert.throws(() => installPlan(app, { wizardInfo: wizard, constraint: { isSystemVersionMatch: true, dependencyApps: [{ appName: 'demo.db', isInstalled: true, isMatch: false, installedAppInfo: { status: 'stopped' } }] } }),
    /demo.db（版本不匹配）/)
  for (const field of ['__proto__', 'a.prototype', 'constructor', 'TRIM_APPNAME', 'bad\nkey']) {
    assert.throws(() => installPlan(app, { wizardInfo: step({ type: 'text', field }) }))
  }
  const multiple = step({ type: 'password', field: 'one' })
  multiple.wizardContent.push({ items: [{ type: 'text', field: 'one' }] })
  assert.throws(() => installPlan(app, { wizardInfo: multiple }))
  for (const rule of [{ callback: 'ignored' }, { pattern: '['.repeat(1025) }, { required: 'true' }, { min: -1 }]) {
    assert.throws(() => installPlan(app, { wizardInfo: step({ type: 'text', field: 'one', rules: [rule] }) }))
  }
})
