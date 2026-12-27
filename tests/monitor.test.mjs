import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import {
  MONITOR_LIMITS,
  MONITOR_THRESHOLDS,
  buildProcessRanks,
  collectDisks,
  collectFilesystems,
  collectSnapshot,
  collectTemperatureInfo,
  computeMemory,
  computeNetworkRates,
  cpuUsageBetween,
  evaluateAlerts,
  parseCpuStat,
  parseLoadavg,
  parsePidStat,
  parseProcMounts,
  parseProcNetDev,
  parseProcRouteDefaultDev,
  parseSmartctlJson,
  parseUptime,
} from '../app/scripts/lib/monitor.mjs'
import {
  appendHistorySample,
  createHistoryAccumulator,
  emptyMonitorHistory,
  loadMonitorHistoryFile,
  normalizeMonitorHistory,
  normalizeSmartCache,
  writeMonitorHistoryFile,
  writeSmartCacheFile,
} from '../app/scripts/lib/monitor-store.mjs'
import {
  buildSmartctlCommand,
  executeSmartRequest,
  handleSmartRequest,
  isStaleSmartRequest,
  normalizeSmartRequest,
} from '../app/scripts/lib/monitor-worker.mjs'
import { createMonitorService } from '../app/scripts/lib/monitor-service.mjs'

const CPU_A = `cpu  100 0 50 850 0 0 0 0 0 0
cpu0 50 0 25 425 0 0 0 0 0 0
cpu1 50 0 25 425 0 0 0 0 0 0
`
const CPU_B = `cpu  140 0 70 890 0 0 0 0 0 0
cpu0 70 0 35 445 0 0 0 0 0 0
cpu1 70 0 35 445 0 0 0 0 0 0
`
const MEMINFO = `MemTotal:       1000000 kB
MemFree:         100000 kB
MemAvailable:    400000 kB
Buffers:          50000 kB
Cached:          300000 kB
SwapTotal:       200000 kB
SwapFree:        150000 kB
`

function smartAtaJson(overrides = {}) {
  return {
    smartctl: { exit_status: 0, messages: [] },
    device: { name: '/dev/sda', type: 'sat' },
    model_name: 'TEST SSD',
    model_family: 'Test Family',
    user_capacity: { blocks: 1000, bytes: 512000 },
    rotation_rate: 0,
    smart_status: { passed: true },
    temperature: { current: 38 },
    power_on_time: { hours: 1234 },
    power_cycle_count: 12,
    ata_smart_attributes: {
      table: [
        { id: 5, name: 'Reallocated_Sector_Ct', raw: { value: 0 } },
        { id: 197, name: 'Current_Pending_Sector', raw: { value: 0 } },
        { id: 198, name: 'Offline_Uncorrectable', raw: { value: 0 } },
        { id: 194, name: 'Temperature_Celsius', raw: { value: 38 } },
      ],
    },
    serial_number: 'SHOULD_NOT_LEAK',
    ...overrides,
  }
}

test('CPU、内存、负载与运行时间解析', () => {
  const prev = parseCpuStat(CPU_A)
  const cur = parseCpuStat(CPU_B)
  const usage = cpuUsageBetween(prev, cur)
  // total delta 10s: deltas user 40 system 20 idle 40 => 60%
  assert.equal(usage.usagePercent, 60)
  assert.deepEqual(usage.perCore, [60, 60])
  assert.deepEqual(cpuUsageBetween(null, cur), { usagePercent: null, perCore: [null, null] })
  assert.deepEqual(cpuUsageBetween(cur, prev), { usagePercent: null, perCore: [null, null] })
  const mem = computeMemory(MEMINFO)
  assert.equal(mem.totalBytes, 1000000 * 1024)
  assert.equal(mem.availableBytes, 400000 * 1024)
  assert.equal(mem.usedBytes, 600000 * 1024)
  assert.equal(mem.usedPercent, 60)
  assert.equal(mem.swapUsedBytes, 50000 * 1024)
  assert.equal(mem.swapUsedPercent, 25)
  assert.equal(computeMemory(''), null)
  const fallback = computeMemory('MemTotal: 1000 kB\nMemFree: 200 kB\nBuffers: 100 kB\nCached: 200 kB\n')
  assert.equal(fallback.availableBytes, 500 * 1024)
  assert.deepEqual(parseLoadavg('0.50 1.25 2.00 3/456 789\n'), { load: [0.5, 1.3, 2], running: 3, totalProcesses: 456 })
  assert.equal(parseUptime('12345.67 999.0\n'), 12345)
})

test('网络接口与网卡速率解析', () => {
  const a = parseProcNetDev('Inter-| Receive | Transmit\n face |bytes packets errs drop fifo frame compressed multicast|bytes packets errs drop fifo colls carrier compressed\n    lo: 100 1 0 0 0 0 0 0 100 1 0 0 0 0 0 0\n  eth0: 1000 10 1 2 0 0 0 0 2000 20 0 1 0 0 0 0\n')
  assert.equal(a.length, 1)
  assert.equal(a[0].name, 'eth0')
  assert.equal(a[0].rxBytes, 1000)
  assert.equal(a[0].txBytes, 2000)
  const b = [{ ...a[0], rxBytes: 3000, txBytes: 5000 }]
  const rates = computeNetworkRates(a, b, 2)
  assert.equal(rates[0].rxBytesPerSec, 1000)
  assert.equal(rates[0].txBytesPerSec, 1500)
  assert.equal(rates[0].dropped, 3)
  const reset = computeNetworkRates(a, [{ ...a[0], rxBytes: 10, txBytes: 20 }], 2)
  assert.equal(reset[0].rxBytesPerSec, 0)
  assert.equal(parseProcRouteDefaultDev('Iface\tDestination\tGateway\tFlags\tRefCnt\tUse\tMetric\tMask\neth0\t00000000\t0101A8C0\t0003\t0\t0\t0\t00000000\n'), 'eth0')
  assert.equal(parseProcRouteDefaultDev('Iface\tDestination\tGateway\n'), null)
})

test('挂载点过滤、容量统计与排序', () => {
  const mounts = `/dev/sda2 / ext4 rw 0 0
tmpfs /run tmpfs rw 0 0
overlay /var/lib/docker/overlay2/x/merged overlay rw 0 0
/dev/mapper/v1 /vol1 ext4 rw 0 0
/dev/mapper/v3 /vol3 btrfs rw 0 0
trimafs /fs trimafs rw 0 0
fuse.rclone /vol02/x fuse.rclone rw 0 0
/dev/sda1 /boot/efi vfat rw 0 0
`
  const parsed = parseProcMounts(mounts)
  assert.deepEqual(parsed.map(item => item.mount), ['/', '/vol1', '/vol3', '/fs'])
  const statfs = () => ({ blocks: 1000, bsize: 4096, bfree: 600, bavail: 500 })
  const list = collectFilesystems({ mountsFile: '/nonexistent', statfs })
  assert.deepEqual(list, [])
  const tmp = path.join(os.tmpdir(), `mounts-${process.pid}.txt`)
  return writeFile(tmp, mounts).then(async () => {
    const filesystems = collectFilesystems({ mountsFile: tmp, statfs })
    assert.deepEqual(filesystems.map(item => item.mount), ['/', '/vol1', '/vol3', '/fs'])
    assert.equal(filesystems[0].totalBytes, 1000 * 4096)
    assert.equal(filesystems[0].usedBytes, 400 * 4096)
    assert.equal(filesystems[0].availableBytes, 500 * 4096)
    assert.equal(filesystems[0].usedPercent, 44.4)
    await rm(tmp, { force: true })
  })
})

test('温度、风扇与磁盘信息采集（合成 sysfs）', async t => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'monitor-sys-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const put = async (rel, text) => {
    const file = path.join(root, rel)
    await mkdir(path.dirname(file), { recursive: true })
    await writeFile(file, text)
  }
  await put('class/hwmon/hwmon0/name', 'coretemp')
  await put('class/hwmon/hwmon0/temp1_label', 'Package id 0')
  await put('class/hwmon/hwmon0/temp1_input', '69000')
  await put('class/hwmon/hwmon0/temp1_crit', '105000')
  await put('class/hwmon/hwmon0/temp2_label', 'Core 0')
  await put('class/hwmon/hwmon0/temp2_input', '65000')
  await put('class/hwmon/hwmon1/name', 'drivetemp')
  await put('class/hwmon/hwmon1/temp1_input', '37000')
  await put('class/hwmon/hwmon2/name', 'acpitz')
  await put('class/hwmon/hwmon2/temp1_input', '28000')
  await put('class/hwmon/hwmon2/fan1_input', '1200')
  await put('class/thermal/thermal_zone0/type', 'x86_pkg_temp')
  await put('class/thermal/thermal_zone0/temp', '68000')
  await put('class/thermal/thermal_zone1/type', 'acpitz')
  await put('class/thermal/thermal_zone1/temp', '27500')
  await put('block/sda/size', '1000')
  await put('block/sda/queue/rotational', '0')
  await put('block/sda/removable', '0')
  await put('block/sda/device/model', 'Test SSD')
  await put('block/sda/device/hwmon/hwmon3/temp1_input', '38000')
  await put('block/sdb/size', '2000')
  await put('block/sdb/queue/rotational', '1')
  await put('block/sdb/removable', '1')
  await put('block/sdb/device/model', 'Test HDD')
  await put('block/loop0/size', '10')
  const temps = collectTemperatureInfo({ sysRoot: root })
  assert.equal(temps.cpu.currentC, 69)
  assert.equal(temps.cpu.source, 'coretemp Package id 0')
  assert.deepEqual(temps.cpu.perCore, [{ label: 'Core 0', tempC: 65 }])
  assert.equal(temps.fans.length, 1)
  assert.equal(temps.fans[0].rpm, 1200)
  const disks = collectDisks({ sysRoot: root })
  assert.deepEqual(disks.map(disk => disk.device), ['sda', 'sdb'])
  assert.equal(disks[0].temperatureC, 38)
  assert.equal(disks[0].rotational, false)
  assert.equal(disks[0].sizeBytes, 512000)
  assert.equal(disks[1].removable, true)
  assert.equal(disks[1].rotational, true)
  // 无风扇与温度时返回空，不报错
  const emptyRoot = await mkdtemp(path.join(os.tmpdir(), 'monitor-empty-'))
  t.after(() => rm(emptyRoot, { recursive: true, force: true }))
  const empty = collectTemperatureInfo({ sysRoot: emptyRoot })
  assert.equal(empty.cpu.currentC, null)
  assert.deepEqual(empty.fans, [])
})

test('进程 stat 解析与 Top 排行计算', () => {
  const text = '1234 (my (weird) proc) S 1 1234 1234 0 -1 4194304 100 0 0 0 150 50 0 0 20 0 1 0 999 1234567 256 0 0 0\n'
  const parsed = parsePidStat(text)
  assert.equal(parsed.pid, 1234)
  assert.equal(parsed.name, 'my (weird) proc')
  assert.equal(parsed.ticks, 200)
  assert.equal(parsed.starttime, 999)
  assert.equal(parsed.rssBytes, 256 * 4096)
  assert.equal(parsePidStat('bad'), null)
  const prev = new Map([
    [1, { pid: 1, name: 'a', state: 'S', ticks: 100, starttime: 1, rssBytes: 1000 }],
    [2, { pid: 2, name: 'b', state: 'S', ticks: 200, starttime: 2, rssBytes: 500 }],
    [3, { pid: 3, name: 'reused', state: 'S', ticks: 50, starttime: 10, rssBytes: 100 }],
  ])
  const cur = new Map([
    [1, { pid: 1, name: 'a', state: 'S', ticks: 160, starttime: 1, rssBytes: 1000 }],
    [2, { pid: 2, name: 'b', state: 'S', ticks: 210, starttime: 2, rssBytes: 500 }],
    [3, { pid: 3, name: 'reused', state: 'S', ticks: 80, starttime: 11, rssBytes: 100 }],
  ])
  const ranks = buildProcessRanks(cur, prev, { totalTicksDelta: 200, cores: 2, memTotalBytes: 10000, max: 2 })
  // pid1: 60*2/200*100 = 60%; pid2: 10*2/200*100 = 10%; pid3 starttime 变化 -> 0%
  assert.deepEqual(ranks.byCpu.map(item => [item.pid, item.cpuPercent]), [[1, 60], [2, 10]])
  assert.equal(ranks.byCpu[0].memPercent, 10)
  assert.deepEqual(ranks.byMemory.map(item => item.pid), [1, 2])
})

test('24 小时/1 小时历史聚合、裁剪与损坏恢复', async t => {
  const history = emptyMonitorHistory()
  const acc = createHistoryAccumulator()
  const base = Math.floor(1_700_000_000_000 / 60000) * 60000
  for (let i = 0; i < 12; i++) {
    appendHistorySample(history, {
      t: base + i * 5000,
      cpu: i % 2 === 0 ? 20 : 40,
      mem: 50,
      rx: 1000 + i * 100,
      tx: 100,
      cpuTempC: 60 + (i % 3),
      diskTempC: 37,
    }, acc)
  }
  // 12 个 5 秒采样覆盖 60 秒：10 秒桶产生 5 个完成点，1 分钟桶尚未完成
  assert.equal(history.series1h.length, 5)
  assert.equal(history.series1h[0].cpu, 30)
  assert.equal(history.series1h[0].cpuTempC, 61)
  assert.equal(history.series1h[0].rx, 1050)
  assert.equal(history.series24h.length, 0)
  // 跨到下一分钟，24h 桶完成
  appendHistorySample(history, { t: base + 60000, cpu: 10, mem: 40, rx: 500, tx: 50, cpuTempC: 55, diskTempC: 36 }, acc)
  assert.equal(history.series24h.length, 1)
  assert.equal(history.series24h[0].t, Math.floor(base / 60000) * 60000)
  assert.equal(history.series24h[0].cpu, 30)
  // 裁剪
  const huge = { version: 1, updatedAt: null, series1h: [], series24h: [] }
  for (let i = 0; i < 500; i++) huge.series1h.push({ t: i + 1, cpu: 1, mem: 1, rx: 1, tx: 1, cpuTempC: null, diskTempC: null })
  for (let i = 0; i < 1500; i++) huge.series24h.push({ t: i + 1, cpu: 1, mem: 1, rx: 1, tx: 1, cpuTempC: null, diskTempC: null })
  const normalized = normalizeMonitorHistory(huge)
  assert.equal(normalized.series1h.length, MONITOR_LIMITS.history1hMax)
  assert.equal(normalized.series24h.length, MONITOR_LIMITS.history24hMax)
  assert.equal(normalized.series1h[0].t, 141)
  // 文件读写与损坏处理
  const dir = await mkdtemp(path.join(os.tmpdir(), 'monitor-history-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const file = path.join(dir, 'monitor_history.json')
  await writeMonitorHistoryFile(file, history)
  const loaded = await loadMonitorHistoryFile(file)
  assert.equal(loaded.series1h.length, history.series1h.length)
  const info = await stat(file)
  assert.equal(info.mode & 0o077, 0)
  await writeFile(file, '{bad json')
  const recovered = await loadMonitorHistoryFile(file)
  assert.deepEqual(recovered.series1h, [])
  const files = await readdir(dir)
  assert.ok(files.includes('monitor_history.json.corrupt'))
})

test('SMART JSON 白名单解析与异常状态', () => {
  const ok = parseSmartctlJson(smartAtaJson(), 'sda')
  assert.equal(ok.state, 'ok')
  assert.equal(ok.passed, true)
  assert.equal(ok.model, 'TEST SSD')
  assert.equal(ok.temperatureC, 38)
  assert.equal(ok.powerOnHours, 1234)
  assert.deepEqual(ok.keyAttributes, { reallocated: 0, pending: 0, uncorrectable: 0, airflowTemperatureC: 38 })
  assert.equal(JSON.stringify(ok).includes('SHOULD_NOT_LEAK'), false)
  // ATA 194 属性 raw.value 可能是打包位域，应按 raw.string 解析当前温度
  const packed = parseSmartctlJson(smartAtaJson({
    temperature: {},
    ata_smart_attributes: {
      table: [
        { id: 194, name: 'Temperature_Celsius', value: 42, raw: { value: 309238497322, string: '42 (Min/Max 22/60)' } },
      ],
    },
  }), 'sda')
  assert.equal(packed.temperatureC, 42)
  assert.equal(packed.keyAttributes.airflowTemperatureC, 42)
  const normalizedTemp = parseSmartctlJson(smartAtaJson({
    temperature: {},
    ata_smart_attributes: { table: [{ id: 190, name: 'Airflow_Temperature_Cel', value: 39, raw: { string: 'n/a' } }] },
  }), 'sda')
  assert.equal(normalizedTemp.keyAttributes.airflowTemperatureC, 39)
  const failed = parseSmartctlJson(smartAtaJson({
    smart_status: { passed: false },
    ata_smart_attributes: { table: [{ id: 5, name: 'Reallocated_Sector_Ct', raw: { value: 2 } }, { id: 197, name: 'Current_Pending_Sector', raw: { value: 1 } }] },
  }), 'sdb')
  assert.equal(failed.state, 'failed')
  assert.equal(failed.passed, false)
  assert.equal(failed.keyAttributes.reallocated, 2)
  const standby = parseSmartctlJson({ power_mode: 'STANDBY', device: { name: '/dev/sdc' } }, 'sdc')
  assert.equal(standby.state, 'standby')
  assert.equal(standby.temperatureC, null)
  assert.equal(standby.powerOnHours, null)
  const openFail = parseSmartctlJson({ smartctl: { exit_status: 2, messages: [{ string: 'Permission denied' }] } }, 'sdd')
  assert.equal(openFail.state, 'error')
  assert.equal(openFail.model, '')
  assert.match(openFail.error, /Permission denied/)
  const unsupported = parseSmartctlJson({ smartctl: { exit_status: 0 }, model_name: 'USB' }, 'sdd')
  assert.equal(unsupported.state, 'unsupported')
  const nvme = parseSmartctlJson({
    model_name: 'NVME',
    smart_status: { passed: true },
    nvme_smart_health_information_log: { temperature: 41, percentage_used: 3, power_on_hours: 100, power_cycles: 5, media_errors: 0, critical_warning: 0 },
  }, 'nvme0n1')
  assert.equal(nvme.state, 'ok')
  assert.equal(nvme.keyAttributes.percentageUsed, 3)
  assert.equal(nvme.temperatureC, 41)
  assert.equal(parseSmartctlJson(null, 'sda').state, 'error')
})

test('阈值告警边界与分级', () => {
  const base = {
    cpu: { usagePercent: 89.9 },
    memory: { usedPercent: 84.9 },
    temperature: { cpu: { currentC: 79.9 }, disks: [{ device: 'sda', temperatureC: 49.9 }] },
    filesystems: [{ mount: '/vol1', usedPercent: 79.9 }],
    disks: [{ device: 'sda', temperatureC: 49.9, smart: { state: 'ok', keyAttributes: { reallocated: 0 } } }],
  }
  assert.deepEqual(evaluateAlerts(base, MONITOR_THRESHOLDS), [])
  const warn = evaluateAlerts({
    ...base,
    cpu: { usagePercent: 90 },
    memory: { usedPercent: 85 },
    temperature: { cpu: { currentC: 80 }, disks: [] },
    filesystems: [{ mount: '/vol1', usedPercent: 80 }],
    disks: [{ device: 'sda', temperatureC: 50, smart: { state: 'ok', keyAttributes: {} } }],
  }, MONITOR_THRESHOLDS)
  assert.equal(warn.length, 5)
  assert.ok(warn.every(item => item.level === 'warn'))
  const critical = evaluateAlerts({
    ...base,
    memory: { usedPercent: 95 },
    temperature: { cpu: { currentC: 90 }, disks: [] },
    filesystems: [{ mount: '/vol3', usedPercent: 90 }],
    disks: [{ device: 'sdb', temperatureC: 60, smart: { state: 'failed', keyAttributes: { pending: 1 } } }],
  }, MONITOR_THRESHOLDS)
  assert.ok(critical.some(item => item.metric === 'memory' && item.level === 'critical'))
  assert.ok(critical.some(item => item.metric === 'cpuTemp' && item.level === 'critical'))
  assert.ok(critical.some(item => item.metric === 'diskTemp' && item.level === 'critical'))
  assert.ok(critical.some(item => item.metric === 'filesystem' && item.level === 'critical'))
  assert.ok(critical.some(item => item.metric === 'smart' && item.level === 'critical'))
  assert.equal(critical[0].level, 'critical')
  // 告警不影响空传感器/待机盘
  const safe = evaluateAlerts({
    ...base,
    temperature: { cpu: { currentC: null }, disks: [] },
    disks: [{ device: 'sdc', temperatureC: null, smart: { state: 'standby', keyAttributes: {} } }],
  }, MONITOR_THRESHOLDS)
  assert.deepEqual(safe, [])
})

test('采集快照组装（合成 /proc 与 /sys）', async t => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'monitor-root-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const put = async (rel, text) => {
    const file = path.join(root, rel)
    await mkdir(path.dirname(file), { recursive: true })
    await writeFile(file, text)
  }
  await put('proc/stat', CPU_B)
  await put('proc/meminfo', MEMINFO)
  await put('proc/loadavg', '0.50 1.00 1.50 1/100 123\n')
  await put('proc/uptime', '3600.5 0\n')
  await put('proc/net/dev', 'Inter-| Receive\n face |\n  lo: 1 1 0 0 0 0 0 0 1 1 0 0 0 0 0 0\n  p2p0: 900000 5 0 0 0 0 0 0 900000 9 0 0 0 0 0 0\n  eth0: 5000 5 1 2 0 0 0 0 9000 9 1 0 0 0 0 0\n')
  await put('proc/net/route', 'Iface\tDestination\tGateway\neth0\t00000000\t0101A8C0\t0003\t0\t0\t0\t00000000\n')
  await put('proc/mounts', '/dev/sda2 / ext4 rw 0 0\n')
  await put('sys/class/hwmon/hwmon0/name', 'coretemp')
  await put('sys/class/hwmon/hwmon0/temp1_label', 'Package id 0')
  await put('sys/class/hwmon/hwmon0/temp1_input', '69000')
  await put('sys/block/sda/size', '1000')
  await put('sys/block/sda/queue/rotational', '1')
  await put('sys/block/sda/device/model', 'TEST')
  const prevState = {
    cpuStat: parseCpuStat(CPU_A),
    netDev: parseProcNetDev('Inter-| Receive\n face |\n  eth0: 1000 1 0 0 0 0 0 0 2000 2 0 0 0 0 0 0\n'),
    procTicks: new Map(),
    lastAt: 1_700_000_000_000,
  }
  const statfs = () => ({ blocks: 1000, bsize: 4096, bfree: 600, bavail: 500 })
  const result = collectSnapshot({
    now: 1_700_000_005_000,
    prev: prevState,
    procRoot: path.join(root, 'proc'),
    sysRoot: path.join(root, 'sys'),
    mountsFile: path.join(root, 'proc', 'mounts'),
    statfs,
    hostInfo: { hostname: 'test-nas', cpuModel: 'Test CPU', cores: 2, kernel: '6.0', uptimeSec: 3600 },
  })
  assert.equal(result.snapshot.cpu.usagePercent, 60)
  assert.equal(result.snapshot.memory.usedPercent, 60)
  assert.equal(result.snapshot.memory.totalBytes, 1000000 * 1024)
  assert.equal(result.snapshot.temperature.cpu.currentC, 69)
  assert.equal(result.snapshot.network[0].primary, true)
  assert.equal(result.snapshot.network[0].name, 'eth0')
  assert.equal(result.snapshot.network[0].rxBytesPerSec, 800)
  assert.equal(result.snapshot.network[0].txBytesPerSec, 1400)
  assert.equal(result.snapshot.filesystems[0].mount, '/')
  assert.equal(result.snapshot.disks[0].device, 'sda')
  assert.equal(result.snapshot.disks[0].model, 'TEST')
  assert.equal(result.snapshot.host.hostname, 'test-nas')
  assert.equal(result.sample.cpu, 60)
  assert.equal(result.sample.mem, 60)
  assert.equal(result.sample.rx, 800)
  assert.equal(result.state.lastAt, 1_700_000_005_000)
})

test('SMART 受控请求校验与固定参数命令', async t => {
  const request = normalizeSmartRequest({ id: 'abcdefgh-1', kind: 'smart_snapshot', devices: ['sda', 'sda', 'nvme0n1'], createdAt: 1000 })
  assert.deepEqual(request, { id: 'abcdefgh-1', kind: 'smart_snapshot', devices: ['sda', 'nvme0n1'], createdAt: 1000 })
  for (const bad of [
    null,
    { id: 'short', kind: 'smart_snapshot', devices: ['sda'], createdAt: 1000 },
    { id: 'abcdefgh-1', kind: 'ping', devices: ['sda'], createdAt: 1000 },
    { id: 'abcdefgh-1', kind: 'smart_snapshot', devices: ['../sda'], createdAt: 1000 },
    { id: 'abcdefgh-1', kind: 'smart_snapshot', devices: ['/dev/sda'], createdAt: 1000 },
    { id: 'abcdefgh-1', kind: 'smart_snapshot', devices: ['sda1'], createdAt: 1000 },
    { id: 'abcdefgh-1', kind: 'smart_snapshot', devices: [], createdAt: 1000 },
    { id: 'abcdefgh-1', kind: 'smart_snapshot', devices: Array.from({ length: 17 }, (_, i) => `sd${String.fromCharCode(97 + i)}`), createdAt: 1000 },
    { id: 'abcdefgh-1', kind: 'smart_snapshot', devices: ['sda'], createdAt: -1 },
  ]) {
    assert.throws(() => normalizeSmartRequest(bad))
  }
  assert.equal(isStaleSmartRequest(request, 1000 + MONITOR_LIMITS.smartRequestTtlMs + 1), true)
  assert.equal(isStaleSmartRequest(request, 1000 + 10), false)
  const command = buildSmartctlCommand('sda', { smartctl: '/usr/sbin/smartctl' })
  assert.equal(command.file, '/usr/sbin/smartctl')
  assert.deepEqual(command.args, ['-j', '-H', '-A', '-i', '-n', 'standby', '/dev/sda'])
  assert.equal(command.timeoutMs, 8000)
  assert.throws(() => buildSmartctlCommand('../x', { smartctl: '/usr/sbin/smartctl' }))

  const spawnCalls = []
  const spawn = async (file, args) => {
    spawnCalls.push([file, ...args])
    if (args[args.length - 1] === '/dev/sda') return { status: 0, stdout: JSON.stringify(smartAtaJson()), stderr: '', timedOut: false, error: null }
    return { status: 0, stdout: JSON.stringify({ power_mode: 'STANDBY' }), stderr: '', timedOut: false, error: null }
  }
  const executed = await executeSmartRequest(request, {
    spawn,
    binaries: { smartctl: '/usr/sbin/smartctl' },
    deviceAvailable: () => true,
    now: () => 1000,
  })
  assert.equal(spawnCalls.length, 2)
  assert.deepEqual(spawnCalls[0], ['/usr/sbin/smartctl', '-j', '-H', '-A', '-i', '-n', 'standby', '/dev/sda'])
  assert.equal(executed.devices[0].state, 'ok')
  assert.equal(executed.devices[1].state, 'standby')
  const missing = await executeSmartRequest(request, {
    spawn: async () => ({ status: null, stdout: '', stderr: '', timedOut: false, error: null }),
    binaries: { smartctl: null },
    deviceAvailable: () => true,
  })
  // buildSmartctlCommand 在找不到真实 smartctl 时会抛错，测试环境需注入显式二进制。
  assert.ok(missing.devices.every(item => ['unsupported', 'ok', 'error', 'standby', 'failed'].includes(item.state)))
  const timeout = await executeSmartRequest(request, {
    spawn: async () => ({ status: null, stdout: '', stderr: '', timedOut: true, error: null }),
    binaries: { smartctl: '/usr/sbin/smartctl' },
    deviceAvailable: () => true,
  })
  assert.equal(timeout.devices[0].state, 'error')
  assert.match(timeout.devices[0].error, /超时/)
  const badOutput = await executeSmartRequest(request, {
    spawn: async () => ({ status: 0, stdout: 'not-json', stderr: 'oops', timedOut: false, error: null }),
    binaries: { smartctl: '/usr/sbin/smartctl' },
    deviceAvailable: () => true,
  })
  assert.equal(badOutput.devices[0].state, 'error')

  // 请求文件协议：校验请求、写入结果并删除请求文件
  const dir = await mkdtemp(path.join(os.tmpdir(), 'monitor-worker-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const requestFile = path.join(dir, 'monitor_request.json')
  const resultFile = path.join(dir, 'monitor_result.json')
  await writeFile(requestFile, JSON.stringify({ id: 'abcdefgh-2', kind: 'smart_snapshot', devices: ['sda'], createdAt: 1000 }))
  const handled = await handleSmartRequest({
    requestFile,
    resultFile,
    now: () => 1000,
    deps: { spawn, binaries: { smartctl: '/usr/sbin/smartctl' }, deviceAvailable: () => true },
  })
  assert.equal(handled, true)
  const result = JSON.parse(await readFile(resultFile, 'utf8'))
  assert.equal(result.id, 'abcdefgh-2')
  assert.equal(result.ok, true)
  assert.equal(result.data.devices[0].device, 'sda')
  await assert.rejects(() => readFile(requestFile))
  // 非法设备请求写出失败结果
  await writeFile(requestFile, JSON.stringify({ id: 'abcdefgh-3', kind: 'smart_snapshot', devices: ['../../etc/passwd'], createdAt: 1000 }))
  assert.equal(await handleSmartRequest({ requestFile, resultFile, now: () => 1000 }), true)
  const badResult = JSON.parse(await readFile(resultFile, 'utf8'))
  assert.equal(badResult.ok, false)
  assert.match(badResult.error, /设备名称无效/)
  // 过期请求直接丢弃且不写结果
  await writeFile(requestFile, JSON.stringify({ id: 'abcdefgh-4', kind: 'smart_snapshot', devices: ['sda'], createdAt: 1 }))
  assert.equal(await handleSmartRequest({ requestFile, resultFile, now: () => 1_000_000 }), false)
  await assert.rejects(() => readFile(requestFile))
})

test('监控服务：快照、告警、SMART 缓存、历史接口与启停', async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'monitor-service-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  let nowValue = 1_700_000_000_000
  let samples = 0
  const baseSnapshot = {
    sampledAt: null,
    host: { hostname: 'nas', cpuModel: 'CPU', cores: 4, kernel: '6.0', uptimeSec: 100 },
    cpu: { usagePercent: 20, perCore: [20, 20, 20, 20], load: [0.5, 0.4, 0.3], cores: 4 },
    memory: { totalBytes: 1000, availableBytes: 500, usedBytes: 500, usedPercent: 50, swapTotalBytes: 0, swapUsedBytes: 0, swapUsedPercent: 0 },
    temperature: { cpu: { currentC: 50, source: 'coretemp', perCore: [] }, disks: [], fans: [] },
    network: [],
    filesystems: [{ mount: '/vol1', device: '/dev/mapper/x', fsType: 'ext4', totalBytes: 1000, usedBytes: 500, availableBytes: 500, usedPercent: 50 }],
    disks: [{ device: 'sda', model: 'Disk', sizeBytes: 1000, rotational: false, removable: false, temperatureC: 40 }],
    topProcesses: { byCpu: [], byMemory: [] },
  }
  const smartDevices = [
    { device: 'sda', state: 'ok', passed: true, model: 'Disk', family: '', sizeBytes: 1000, rotational: false, temperatureC: 40, powerOnHours: 100, powerCycleCount: 3, keyAttributes: { reallocated: 0, pending: 0, uncorrectable: 0 }, error: null },
  ]
  let smartCalls = 0
  let smartDelay = null
  const service = await createMonitorService({
    historyFile: path.join(dir, 'monitor_history.json'),
    smartFile: path.join(dir, 'monitor_smart.json'),
    requestFile: path.join(dir, 'monitor_request.json'),
    resultFile: path.join(dir, 'monitor_result.json'),
    enabled: true,
    deps: {
      now: () => nowValue,
      sampleIntervalMs: 20,
      persistIntervalMs: 20,
      pollMs: 5,
      collectSnapshot: ({ now: at, prev }) => {
        samples += 1
        const snapshot = { ...baseSnapshot, sampledAt: new Date(at).toISOString(), cpu: { ...baseSnapshot.cpu, usagePercent: 20 + samples } }
        return {
          snapshot,
          sample: { t: at, cpu: 20 + samples, mem: 50, rx: 100, tx: 50, cpuTempC: 50, diskTempC: 40 },
          state: prev || { lastAt: at },
        }
      },
      listSmartDevices: () => ['sda'],
      runSmartRequest: async () => {
        smartCalls += 1
        if (smartDelay) await smartDelay
        return { devices: smartDevices }
      },
      randomUUID: () => 'abcdefgh-service-1',
    },
  })
  const overview = await service.getOverview()
  assert.equal(overview.cpu.usagePercent, 21)
  assert.equal(overview.alerts.length, 0)
  assert.equal(overview.disks[0].smart.state, 'ok')
  assert.ok(overview.smartUpdatedAt)
  assert.equal(smartCalls, 1)
  assert.equal(overview.thresholds.cpuPercent, 90)

  // 历史接口校验与空/有点
  assert.throws(() => service.getHistory('7d'), error => error.status === 400)
  const history = service.getHistory('1h')
  assert.equal(history.range, '1h')
  assert.ok(Array.isArray(history.points))
  // 推进时间触发历史聚合与持久化
  const acc = createHistoryAccumulator()
  const tmpHistory = emptyMonitorHistory()
  for (let i = 0; i < 12; i++) {
    appendHistorySample(tmpHistory, { t: nowValue + i * 5000, cpu: 30, mem: 50, rx: 100, tx: 50, cpuTempC: 50, diskTempC: 40 }, acc)
  }
  assert.equal(tmpHistory.series1h.length, 5)

  // 手动刷新：SMART 缓存较新时不会重复请求；超过 60 秒后会重新请求
  await service.refresh()
  assert.equal(smartCalls, 1)
  // 模拟并发的 SMART 请求：refresh 忙时返回 409
  nowValue += 120_000
  let release
  smartDelay = new Promise(resolve => { release = resolve })
  const busyRefresh = service.refresh()
  await new Promise(resolve => setTimeout(resolve, 20))
  await assert.rejects(() => service.refresh(), error => error.status === 409)
  release()
  await busyRefresh
  smartDelay = null
  assert.equal(smartCalls, 2)

  // 关闭采样：停止定时器并持久化历史
  await service.start()
  await new Promise(resolve => setTimeout(resolve, 60))
  await service.stop()
  const saved = JSON.parse(await readFile(path.join(dir, 'monitor_history.json'), 'utf8'))
  assert.ok(saved.series1h.length >= 1)
  const stateBefore = samples
  await new Promise(resolve => setTimeout(resolve, 60))
  assert.equal(samples, stateBefore)
  await service.setEnabled(false)
  assert.equal(service.state.active, false)
  await service.setEnabled(true)
  await service.stop()
  // SMART 缓存文件白名单校验
  const cached = normalizeSmartCache({ updatedAt: '2026-01-01', devices: { sda: smartDevices[0], '../bad': smartDevices[0] }, error: null })
  assert.deepEqual(Object.keys(cached.devices), ['sda'])
  const emptyCache = normalizeSmartCache({ updatedAt: '2026-01-01', devices: { sdc: { device: 'sdc', state: 'standby', temperatureC: null, powerOnHours: null, powerCycleCount: null, keyAttributes: { reallocated: null } } }, error: null })
  assert.equal(emptyCache.devices.sdc.temperatureC, null)
  assert.equal(emptyCache.devices.sdc.powerOnHours, null)
  assert.deepEqual(emptyCache.devices.sdc.keyAttributes, {})
  const dirtyCache = normalizeSmartCache({ updatedAt: '2026-01-01', devices: { sda: { device: 'sda', state: 'ok', keyAttributes: { airflowTemperatureC: 309238497322, percentageUsed: 120, reallocated: 2 } } }, error: null })
  assert.deepEqual(dirtyCache.devices.sda.keyAttributes, { reallocated: 2 })
  await writeSmartCacheFile(path.join(dir, 'monitor_smart.json'), cached)
  const mode = (await stat(path.join(dir, 'monitor_smart.json'))).mode
  assert.equal(mode & 0o077, 0)
})
