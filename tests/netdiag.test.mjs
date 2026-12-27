import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtemp, readFile, rm, writeFile, stat } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import {
  buildWolPacket,
  checkDns,
  checkMappings,
  checkOutbound,
  checkTls,
  collectNetworkInfo,
  getLanInterfaces,
  normalizeMac,
  parseArpTable,
  parseIpAddrOutput,
  parseIpNeighOutput,
  parseIpRouteOutput,
  parseOutboundIp,
  parsePingOutput,
  parseTracerouteOutput,
  resolveTarget,
  validateHostname,
} from '../app/scripts/lib/netdiag.mjs'
import {
  loadNetdiagFile,
  normalizeNetdiagState,
  writeNetdiagFile,
} from '../app/scripts/lib/netdiag-store.mjs'
import {
  buildPingCommand,
  buildTracerouteCommand,
  executeDiagRequest,
  handleDiagRequest,
  isStaleDiagRequest,
  normalizeDiagRequest,
} from '../app/scripts/lib/netdiag-worker.mjs'
import { createNetdiagService } from '../app/scripts/lib/netdiag-service.mjs'

const PING_GOOD = `PING 192.168.1.1 (192.168.1.1) 56(84) bytes of data.
64 bytes from 192.168.1.1: icmp_seq=1 ttl=64 time=0.42 ms
64 bytes from 192.168.1.1: icmp_seq=2 ttl=64 time=0.51 ms
64 bytes from 192.168.1.1: icmp_seq=3 ttl=64 time=0.39 ms

--- 192.168.1.1 ping statistics ---
3 packets transmitted, 3 received, 0% packet loss, time 2041ms
rtt min/avg/max/mdev = 0.390/0.440/0.510/0.050 ms`

const PING_LOSS = `PING 10.0.0.1 (10.0.0.1) 56(84) bytes of data.

--- 10.0.0.1 ping statistics ---
4 packets transmitted, 0 received, 100% packet loss, time 3070ms`

const TRACE_GOOD = `traceroute to 1.1.1.1 (1.1.1.1), 20 hops max, 60 byte packets
 1  192.168.1.1  0.512 ms
 2  * 
 3  1.1.1.1  12.345 ms`

const ADDR_JSON = JSON.stringify([
  { ifindex: 1, ifname: 'lo', address: '00:00:00:00:00:00', addr_info: [{ family: 'inet', local: '127.0.0.1', prefixlen: 8, scope: 'host' }] },
  { ifindex: 2, ifname: 'enp2s0-ovs', address: 'aa:bb:cc:dd:ee:01', addr_info: [
    { family: 'inet', local: '192.168.1.10', prefixlen: 24, scope: 'global', broadcast: '192.168.1.255' },
    { family: 'inet6', local: 'fe80::1', prefixlen: 64, scope: 'link' },
    { family: 'inet6', local: '2001:db8::10', prefixlen: 64, scope: 'global' },
  ] },
  { ifindex: 3, ifname: 'docker0', address: 'aa:bb:cc:dd:ee:02', addr_info: [
    { family: 'inet', local: '172.17.0.1', prefixlen: 16, scope: 'global' },
  ] },
])
const ROUTE_JSON = JSON.stringify([
  { dst: 'default', gateway: '192.168.1.1', dev: 'enp2s0-ovs', prefsrc: '192.168.1.10' },
])
const NEIGH_JSON = JSON.stringify([
  { dst: '192.168.1.20', dev: 'enp2s0-ovs', lladdr: 'aa:bb:cc:dd:ee:20', state: ['REACHABLE'] },
  { dst: '192.168.1.21', dev: 'enp2s0-ovs', lladdr: 'aa:bb:cc:dd:ee:21', state: ['STALE'] },
  { dst: '192.168.1.22', dev: 'enp2s0-ovs', state: ['FAILED'] },
  { dst: '192.168.1.23', dev: 'enp2s0-ovs', lladdr: '00:00:00:00:00:00', state: ['REACHABLE'] },
])
const ARP_TABLE = `IP address       HW type     Flags       HW address            Mask     Device
192.168.1.30     0x1         0x2         aa:bb:cc:dd:ee:30     *        enp2s0-ovs
192.168.1.31     0x1         0x0         00:00:00:00:00:00     *        enp2s0-ovs`

test('域名、MAC 与 Wake-on-LAN 帧校验', () => {
  assert.equal(validateHostname(' NAS.Example.COM. '), 'nas.example.com')
  assert.equal(validateHostname('localhost', { requireDot: false }), 'localhost')
  for (const bad of ['', 'http://nas.example.com', 'nas example.com', 'a..b.com', '-a.com', 'a-.com', 'a'.repeat(64) + '.com']) {
    assert.throws(() => validateHostname(bad), error => error.status === 400)
  }
  assert.throws(() => validateHostname('localhost'))
  assert.equal(normalizeMac('aa-bb-cc-dd-ee-ff'), 'AA:BB:CC:DD:EE:FF')
  assert.equal(normalizeMac('aabb.ccdd.eeff'), 'AA:BB:CC:DD:EE:FF')
  assert.throws(() => normalizeMac('not-mac'), error => error.status === 400)
  const packet = buildWolPacket('AA:BB:CC:DD:EE:FF')
  assert.equal(packet.length, 102)
  assert.equal(packet.subarray(0, 6).toString('hex'), 'ffffffffffff')
  assert.equal(packet.subarray(6, 12).toString('hex'), 'aabbccddeeff')
  assert.equal(packet.subarray(96, 102).toString('hex'), 'aabbccddeeff')
})

test('Ping 与 Traceroute 输出解析', () => {
  const good = parsePingOutput(PING_GOOD)
  assert.equal(good.sent, 3)
  assert.equal(good.received, 3)
  assert.equal(good.lossPercent, 0)
  assert.equal(good.avg, 0.44)
  assert.equal(good.min, 0.39)
  assert.equal(good.max, 0.51)
  assert.ok(good.lines.some(line => line.includes('icmp_seq=1')))
  const loss = parsePingOutput(PING_LOSS)
  assert.equal(loss.sent, 4)
  assert.equal(loss.received, 0)
  assert.equal(loss.lossPercent, 100)
  assert.equal(loss.avg, null)
  assert.equal(parsePingOutput('nothing').sent, null)
  const trace = parseTracerouteOutput(TRACE_GOOD, '1.1.1.1')
  assert.equal(trace.hops.length, 3)
  assert.equal(trace.hops[0].host, '192.168.1.1')
  assert.equal(trace.hops[1].timeout, true)
  assert.equal(trace.hops[2].host, '1.1.1.1')
  assert.equal(trace.hops[2].rtts[0], 12.345)
  assert.equal(trace.reached, true)
  assert.equal(parseTracerouteOutput(TRACE_GOOD, '9.9.9.9').reached, false)
})

test('网卡、路由、邻居与 ARP 输出解析', () => {
  const interfaces = parseIpAddrOutput(ADDR_JSON)
  assert.equal(interfaces.length, 3)
  const lan = getLanInterfaces(interfaces)
  assert.equal(lan.length, 1)
  assert.deepEqual(lan[0], {
    name: 'enp2s0-ovs',
    mac: 'aa:bb:cc:dd:ee:01',
    address: '192.168.1.10',
    prefix: 24,
    cidr: '192.168.1.0/24',
    broadcast: '192.168.1.255',
  })
  const routes = parseIpRouteOutput(ROUTE_JSON)
  assert.deepEqual(routes, [{ dst: 'default', dev: 'enp2s0-ovs', gateway: '192.168.1.1', prefsrc: '192.168.1.10' }])
  const neighbors = parseIpNeighOutput(NEIGH_JSON)
  assert.equal(neighbors.length, 2)
  assert.equal(neighbors[0].mac, 'AA:BB:CC:DD:EE:20')
  const arp = parseArpTable(ARP_TABLE)
  assert.equal(arp.length, 1)
  assert.equal(arp[0].ip, '192.168.1.30')
  assert.equal(parseOutboundIp('203.0.113.10'), '203.0.113.10')
  assert.equal(parseOutboundIp('fl=1\nip=2001:db8::1\nloc=CN'), '2001:db8::1')
  assert.equal(parseOutboundIp('not-an-ip'), null)
})

test('collectNetworkInfo 组合本机网卡、网关、DNS 与 IPv6', async () => {
  const run = async (command, args) => {
    if (args[0] === '-j' && args[1] === 'addr') return { ok: true, stdout: ADDR_JSON }
    if (args[0] === '-j' && args[1] === 'route') return { ok: true, stdout: ROUTE_JSON }
    return { ok: false, stdout: '' }
  }
  const info = await collectNetworkInfo({
    run,
    networkInterfaces: { enp2s0: [{ family: 'IPv4', address: '192.168.1.10', netmask: '255.255.255.0', internal: false }] },
    dnsServers: ['192.168.1.1', '223.5.5.5'],
  })
  assert.equal(info.primaryIpv4, '192.168.1.10')
  assert.equal(info.gateway, '192.168.1.1')
  assert.deepEqual(info.dnsServers, ['192.168.1.1', '223.5.5.5'])
  assert.deepEqual(info.ipv6Addresses, ['2001:db8::10'])
  assert.equal(info.lanInterfaces[0].cidr, '192.168.1.0/24')
  assert.equal(info.defaultTestDomain, 'www.baidu.com')
})

test('DNS、出口、证书与映射检查可注入离线数据', async () => {
  const fakeResolver = {
    resolve4: async name => { if (name === 'nas.example.com') return ['203.0.113.10']; throw Object.assign(new Error('not found'), { code: 'ENOTFOUND' }) },
    resolve6: async name => { if (name === 'v6.example.com') return ['2001:db8::1']; throw Object.assign(new Error('no data'), { code: 'ENODATA' }) },
    resolveCname: async () => { throw Object.assign(new Error('no data'), { code: 'ENODATA' }) },
  }
  const okDns = await checkDns('nas.example.com', { resolve: fakeResolver })
  assert.equal(okDns.ok, true)
  assert.deepEqual(okDns.a, ['203.0.113.10'])
  const v6Dns = await checkDns('v6.example.com', { resolve: fakeResolver })
  assert.equal(v6Dns.ok, true)
  assert.deepEqual(v6Dns.aaaa, ['2001:db8::1'])
  const badDns = await checkDns('none.example.com', { resolve: fakeResolver })
  assert.equal(badDns.ok, false)
  assert.match(badDns.error, /域名不存在|无法解析/)
  assert.equal((await checkDns('http://bad host')).ok, false)

  const request = async (url, family) => {
    if (family === 4) return { ok: true, text: '203.0.113.10\n' }
    if (url.includes('cloudflare')) return { ok: true, text: 'fl=1\nip=2001:db8::5\nloc=CN\n' }
    return { ok: false, error: 'ENETUNREACH' }
  }
  const v4 = await checkOutbound(4, { request })
  assert.equal(v4.ok, true)
  assert.equal(v4.ip, '203.0.113.10')
  const v6 = await checkOutbound(6, { request })
  assert.equal(v6.ok, true)
  assert.equal(v6.ip, '2001:db8::5')
  const failed = await checkOutbound(6, { request: async () => ({ ok: false, error: 'TIMEOUT' }) })
  assert.equal(failed.ok, false)
  assert.match(failed.error, /TIMEOUT/)
  // 实机出口链路较慢（冷启动/并发可达 7 秒），默认超时放宽到 12 秒且由调用方透传给底层请求。
  let defaultTimeout = null
  const timed = await checkOutbound(4, {
    request: async (url, family, timeoutMs) => {
      defaultTimeout = timeoutMs
      return { ok: true, text: '203.0.113.11' }
    },
  })
  assert.equal(timed.ok, true)
  assert.equal(defaultTimeout, 12000)

  const invalidTls = await checkTls('bad host')
  assert.equal(invalidTls.ok, false)

  const mappings = await checkMappings([
    { port: 18080, name: 'A', enabled: true },
    { port: 18081, name: 'B', enabled: true },
    { port: 18082, name: 'C', enabled: false },
  ], async port => port === 18080)
  assert.deepEqual(mappings, {
    total: 3,
    enabled: 2,
    online: 1,
    offline: [{ port: 18081, name: 'B' }],
  })
  assert.deepEqual(await checkMappings([], async () => true), { total: 0, enabled: 0, online: 0, offline: [] })
  const resolved = await resolveTarget('nas.example.com', {
    lookup: async (host, options) => ({ address: '203.0.113.10', family: 4 }),
  })
  assert.deepEqual(resolved, { input: 'nas.example.com', ip: '203.0.113.10', family: 4 })
  assert.deepEqual(await resolveTarget('127.0.0.1'), { input: '127.0.0.1', ip: '127.0.0.1', family: 4 })
  await assert.rejects(() => resolveTarget('bad target;rm'), error => error.status === 400)
})

test('netdiag 状态文件校验、限制与原子保存', async t => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'netdiag-state-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const file = path.join(directory, 'netdiag.json')
  const state = normalizeNetdiagState({
    primaryDomain: 'NAS.Example.com',
    watchedDomains: [
      { domain: 'nas.example.com', addedAt: 1, lastCheck: { status: 'warn', daysLeft: 10, validTo: '2027-01-01T00:00:00.000Z', error: 'soon' } },
      { domain: 'nas.example.com', addedAt: 2 },
      { domain: 'bad domain' },
    ],
    wolDevices: [
      { id: 'pc-1', name: '书房电脑', mac: 'aa-bb-cc-dd-ee-ff' },
      { mac: 'bad' },
    ],
  })
  assert.equal(state.watchedDomains.length, 1)
  assert.equal(state.watchedDomains[0].lastCheck.daysLeft, 10)
  assert.equal(state.primaryDomain, 'nas.example.com')
  assert.equal(state.wolDevices.length, 1)
  assert.equal(state.wolDevices[0].mac, 'AA:BB:CC:DD:EE:FF')
  await writeNetdiagFile(file, state)
  const info = await stat(file)
  assert.equal(info.mode & 0o077, 0)
  assert.deepEqual(await loadNetdiagFile(file), state)
  const orphan = normalizeNetdiagState({ primaryDomain: 'other.example.com', watchedDomains: [] })
  assert.equal(orphan.primaryDomain, null)
  assert.deepEqual(await loadNetdiagFile(path.join(directory, 'missing.json')), {
    version: 1, primaryDomain: null, lastCheck: null, watchedDomains: [], wolDevices: [],
  })
})

test('采集请求校验与命令参数构建', () => {
  const now = Date.now()
  const ping = normalizeDiagRequest({ id: 'abcdefgh-1', kind: 'ping', target: '192.168.1.1', count: 4, createdAt: now })
  assert.deepEqual(ping, { id: 'abcdefgh-1', kind: 'ping', target: '192.168.1.1', count: 4, createdAt: now })
  assert.equal(isStaleDiagRequest(ping, now + 1000), false)
  assert.equal(isStaleDiagRequest(ping, now + 31000), true)
  assert.equal(normalizeDiagRequest({ id: 'abcdefgh-2', kind: 'traceroute', target: '2001:db8::1', createdAt: now }).maxHops, 20)
  assert.equal(normalizeDiagRequest({ id: 'abcdefgh-3', kind: 'lan_scan', interface: 'eth0', cidr: '192.168.1.0/24', createdAt: now }).cidr, '192.168.1.0/24')
  for (const bad of [
    null,
    {},
    { id: 'short', kind: 'ping', target: '192.168.1.1', createdAt: now },
    { id: 'abcdefgh', kind: 'ping', target: 'not-ip', createdAt: now },
    { id: 'abcdefgh', kind: 'ping', target: '192.168.1.1', count: 99, createdAt: now },
    { id: 'abcdefgh', kind: 'traceroute', target: '192.168.1.1', maxHops: 0, createdAt: now },
    { id: 'abcdefgh', kind: 'lan_scan', interface: '../bad', cidr: '192.168.1.0/24', createdAt: now },
    { id: 'abcdefgh', kind: 'lan_scan', interface: 'eth0', cidr: '192.168.0.0/16', createdAt: now },
    { id: 'abcdefgh', kind: 'shell', target: '192.168.1.1', createdAt: now },
  ]) {
    assert.throws(() => normalizeDiagRequest(bad))
  }
  const command = buildPingCommand('192.168.1.1', 4, { ping: '/usr/bin/ping' })
  assert.equal(command.file, '/usr/bin/ping')
  assert.deepEqual(command.args.slice(0, 8), ['-n', '-c', '4', '-W', '1', '-w', '6', '192.168.1.1'].slice(0, 8))
  const v6 = buildPingCommand('2001:db8::1', 4, { ping: '/usr/bin/ping' })
  assert.equal(v6.args[0], '-6')
  const trace = buildTracerouteCommand('2001:db8::1', 20, { traceroute: '/usr/sbin/traceroute' })
  assert.equal(trace.file, '/usr/sbin/traceroute')
  assert.deepEqual(trace.args, ['-6', '-n', '-q', '1', '-w', '1', '-m', '20', '2001:db8::1'])
})

test('采集执行与请求/结果文件协议', async t => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'netdiag-worker-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const pingSpawn = async (file, args) => ({ status: 0, stdout: PING_GOOD, stderr: '', timedOut: false, error: null })
  const pingData = await executeDiagRequest(
    normalizeDiagRequest({ id: 'abcdefgh-4', kind: 'ping', target: '192.168.1.1', count: 3, createdAt: Date.now() }),
    { spawn: pingSpawn, binaries: { ping: '/usr/bin/ping' } },
  )
  assert.equal(pingData.target, '192.168.1.1')
  assert.equal(pingData.family, 4)
  assert.equal(pingData.received, 3)
  const traceData = await executeDiagRequest(
    normalizeDiagRequest({ id: 'abcdefgh-5', kind: 'traceroute', target: '1.1.1.1', maxHops: 10, createdAt: Date.now() }),
    { spawn: async () => ({ status: 0, stdout: TRACE_GOOD, stderr: '', timedOut: false, error: null }), binaries: { traceroute: '/usr/sbin/traceroute' } },
  )
  assert.equal(traceData.hops.length, 3)
  assert.equal(traceData.reached, true)

  const lanSpawn = async (file, args) => {
    if (args[0] === '-j' && args[1] === 'addr') return { status: 0, stdout: ADDR_JSON, stderr: '' }
    if (args[0] === '-j' && args[1] === 'neigh') return { status: 0, stdout: JSON.stringify([{ dst: '192.168.1.20', dev: 'enp2s0-ovs', lladdr: 'aa:bb:cc:dd:ee:20', state: ['REACHABLE'] }]), stderr: '' }
    return { status: 0, stdout: '', stderr: '' }
  }
  const lanData = await executeDiagRequest(
    normalizeDiagRequest({ id: 'abcdefgh-6', kind: 'lan_scan', interface: 'enp2s0-ovs', cidr: '192.168.1.0/24', createdAt: Date.now() }),
    { spawn: lanSpawn, binaries: { ip: '/usr/sbin/ip', ping: '/usr/bin/ping' } },
  )
  assert.equal(lanData.scanned, 254)
  assert.equal(lanData.devices.length, 1)
  assert.equal(lanData.devices[0].ip, '192.168.1.20')
  // 回归：iproute2 6.x 的 `ip -j neigh show dev X` 不输出 dev 字段，
  // 现在改为整表读取并按 dev 归属过滤；缺少 dev 的条目归入当前网卡，其他网卡被排除。
  const lanCommands = []
  const noDevSpawn = async (file, args) => {
    lanCommands.push(args)
    if (args[0] === '-j' && args[1] === 'addr') return { status: 0, stdout: ADDR_JSON, stderr: '' }
    if (args[0] === '-j' && args[1] === 'neigh') {
      return {
        status: 0,
        stdout: JSON.stringify([
          { dst: '192.168.1.20', lladdr: 'aa:bb:cc:dd:ee:20', state: ['REACHABLE'] },
          { dst: '192.168.1.21', dev: 'enp2s0-ovs', lladdr: 'aa:bb:cc:dd:ee:21', state: ['STALE'] },
          { dst: '192.168.1.22', dev: 'docker0', lladdr: 'aa:bb:cc:dd:ee:22', state: ['REACHABLE'] },
        ]),
        stderr: '',
      }
    }
    return { status: 0, stdout: '', stderr: '' }
  }
  const noDevData = await executeDiagRequest(
    normalizeDiagRequest({ id: 'abcdefgh-61', kind: 'lan_scan', interface: 'enp2s0-ovs', cidr: '192.168.1.0/24', createdAt: Date.now() }),
    { spawn: noDevSpawn, binaries: { ip: '/usr/sbin/ip', ping: '/usr/bin/ping' } },
  )
  assert.deepEqual(lanCommands.filter(args => args[1] === 'neigh'), [['-j', 'neigh', 'show']])
  assert.deepEqual(noDevData.devices.map(item => item.ip), ['192.168.1.20', '192.168.1.21'])
  await assert.rejects(
    () => executeDiagRequest(
      normalizeDiagRequest({ id: 'abcdefgh-7', kind: 'lan_scan', interface: 'enp2s0-ovs', cidr: '192.168.2.0/24', createdAt: Date.now() }),
      { spawn: lanSpawn, binaries: { ip: '/usr/sbin/ip', ping: '/usr/bin/ping' } },
    ),
    /网段与网卡不匹配/,
  )

  const requestFile = path.join(directory, 'request.json')
  const resultFile = path.join(directory, 'result.json')
  await writeFile(requestFile, JSON.stringify({ id: 'abcdefgh-8', kind: 'ping', target: '192.168.1.1', count: 3, createdAt: Date.now() }))
  assert.equal(await handleDiagRequest({
    requestFile,
    resultFile,
    deps: { spawn: pingSpawn, binaries: { ping: '/usr/bin/ping' } },
  }), true)
  const result = JSON.parse(await readFile(resultFile, 'utf8'))
  assert.equal(result.id, 'abcdefgh-8')
  assert.equal(result.ok, true)
  assert.equal(result.kind, 'ping')
  assert.equal(result.data.received, 3)
  await assert.rejects(() => readFile(requestFile))
  await writeFile(requestFile, JSON.stringify({ id: 'abcdefgh-9', kind: 'ping', target: '192.168.1.1', count: 3, createdAt: Date.now() - 60000 }))
  assert.equal(await handleDiagRequest({ requestFile, resultFile }), false)
  await assert.rejects(() => readFile(requestFile))
})

test('服务层：状态、体检、域名、局域网、唤醒与诊断协议', async t => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'netdiag-service-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const stateFile = path.join(directory, 'netdiag.json')
  const requestFile = path.join(directory, 'request.json')
  const resultFile = path.join(directory, 'result.json')
  const networkInfo = {
    lanInterfaces: [{ name: 'enp2s0-ovs', mac: 'aa:bb:cc:dd:ee:01', address: '192.168.1.10', prefix: 24, cidr: '192.168.1.0/24', broadcast: '192.168.1.255' }],
    gateway: '192.168.1.1',
    gatewayDev: 'enp2s0-ovs',
    dnsServers: ['192.168.1.1'],
    primaryIpv4: '192.168.1.10',
    ipv6Addresses: ['2001:db8::10'],
    defaultTestDomain: 'www.baidu.com',
  }
  const store = { list: () => [{ port: 18080, name: '测试', enabled: true }, { port: 18081, name: '离线', enabled: true }] }
  const calls = { checks: 0, wol: [], domainChecks: 0 }
  const deps = {
    collectNetworkInfo: async () => { calls.checks += 1; return networkInfo },
    getNeighbors: async () => [{ ip: '192.168.1.20', mac: 'AA:BB:CC:DD:EE:20', dev: 'enp2s0-ovs', state: 'REACHABLE' }],
    checkDns: async domain => ({ domain, ok: true, a: domain === 'nas.example.com' ? ['203.0.113.10'] : ['203.0.113.10'], aaaa: [], cname: [], ms: 5, error: null }),
    checkOutbound: async family => ({ ok: true, family, ip: family === 4 ? '203.0.113.10' : '2001:db8::5', ms: 10, endpoint: 'test', error: null }),
    checkTls: async domain => {
      calls.domainChecks += 1
      return {
        ok: true, domain, connected: true, trusted: true, authorizationError: null,
        hostnameMatch: true, hostnameError: null, subject: 'CN=nas.example.com', issuer: 'CN=Test CA',
        validFrom: '2026-01-01T00:00:00.000Z', validTo: '2027-01-01T00:00:00.000Z', daysLeft: 60,
        expired: false, fingerprint256: 'AA', serialNumber: '01', san: ['DNS:nas.example.com'],
        protocol: 'TLSv1.3', cipher: 'TLS_AES_256_GCM_SHA384', error: null,
      }
    },
    sendWol: async (mac, interfaces) => { calls.wol.push({ mac, interfaces }); return { sent: true, mac, targets: ['255.255.255.255'] } },
    resolveTarget: async value => String(value) === 'bad' ? (() => { throw Object.assign(new Error('无法解析目标域名'), { status: 400 }) })() : ({ input: value, ip: /^\d/.test(value) ? value : '203.0.113.10', family: 4 }),
    pollMs: 10,
  }
  const fakeSpawn = async (file, args) => {
    if (args[0] === '-j' && args[1] === 'addr') return { status: 0, stdout: ADDR_JSON, stderr: '', timedOut: false, error: null }
    if (args[0] === '-j' && args[1] === 'neigh') return { status: 0, stdout: NEIGH_JSON, stderr: '', timedOut: false, error: null }
    if (file.includes('traceroute') || args.includes('-m')) return { status: 0, stdout: TRACE_GOOD, stderr: '', timedOut: false, error: null }
    return { status: 0, stdout: PING_GOOD, stderr: '', timedOut: false, error: null }
  }
  let workerBusy = false
  const workerTimer = setInterval(async () => {
    if (workerBusy) return
    workerBusy = true
    try {
      await handleDiagRequest({ requestFile, resultFile, deps: { spawn: fakeSpawn, binaries: { ping: '/usr/bin/ping', traceroute: '/usr/sbin/traceroute', ip: '/usr/sbin/ip' } } })
    } catch {} finally {
      workerBusy = false
    }
  }, 10)
  t.after(() => clearInterval(workerTimer))
  const service = await createNetdiagService({
    store,
    stateFile,
    requestFile,
    resultFile,
    tcpCheck: async port => port === 18080,
    deps,
  })
  const initial = await service.getState()
  assert.deepEqual(initial.watchedDomains, [])
  assert.deepEqual(initial.wolDevices, [])
  assert.equal(initial.network.gateway, '192.168.1.1')
  assert.equal(initial.network.neighbors.length, 1)
  assert.equal(calls.checks, 1)

  const health = await service.checkHealth()
  assert.equal(health.result.status, 'warn')
  assert.equal(health.result.summary.fail, 0)
  assert.equal(health.result.summary.warn, 1)
  const domainItem = health.result.items.find(item => item.id === 'domain')
  assert.equal(domainItem.status, 'info')
  const mappingItem = health.result.items.find(item => item.id === 'mappings')
  assert.equal(mappingItem.status, 'warn')
  assert.equal(mappingItem.detail.offline[0].port, 18081)
  const saved = JSON.parse(await readFile(stateFile, 'utf8'))
  assert.equal(saved.lastCheck.status, 'warn')

  const checked = await service.checkDomain('nas.example.com')
  assert.equal(checked.result.status, 'ok')
  assert.equal(checked.result.daysLeft, 60)
  assert.equal(checked.state.watchedDomains.length, 0)
  const added = await service.addDomain({ domain: 'NAS.Example.com' })
  assert.equal(added.state.primaryDomain, 'nas.example.com')
  assert.equal(added.state.watchedDomains.length, 1)
  assert.equal(added.state.watchedDomains[0].lastCheck.daysLeft, 60)
  await assert.rejects(() => service.addDomain({ domain: 'nas.example.com' }), /已在关注列表/)
  for (let i = 0; i < 9; i++) {
    await service.addDomain({ domain: `nas${i}.example.com` })
  }
  await assert.rejects(() => service.addDomain({ domain: 'extra.example.com' }), /最多保存 10 个/)
  await assert.rejects(() => service.setPrimaryDomain({ domain: 'not-watched.example.com' }), /请先关注/)
  const primary = await service.setPrimaryDomain({ domain: 'nas1.example.com' })
  assert.equal(primary.state.primaryDomain, 'nas1.example.com')
  const healthWithDomain = await service.checkHealth()
  const domainCheck = healthWithDomain.result.items.find(item => item.id === 'domain')
  assert.equal(domainCheck.status, 'ok')
  assert.match(domainCheck.summary, /证书剩余 60 天/)
  const removed = await service.removeDomain('nas1.example.com')
  assert.equal(removed.state.primaryDomain, null)
  await assert.rejects(() => service.removeDomain('missing.example.com'), error => error.status === 404)

  const lan = await service.scanLan({ interface: 'enp2s0-ovs' })
  assert.equal(lan.interface, 'enp2s0-ovs')
  assert.equal(lan.devices.length, 2)
  await assert.rejects(() => service.scanLan({ interface: 'missing0' }), error => error.status === 400)

  const ping = await service.ping({ target: '192.168.1.1', count: 3 })
  assert.equal(ping.resolvedIp, '192.168.1.1')
  assert.equal(ping.received, 3)
  await assert.rejects(() => service.ping({ target: '192.168.1.1', count: 99 }), error => error.status === 400)
  const trace = await service.traceroute({ target: '1.1.1.1', maxHops: 10 })
  assert.equal(trace.hops.length, 3)
  await assert.rejects(() => service.traceroute({ target: '1.1.1.1', maxHops: 99 }), error => error.status === 400)
  await assert.rejects(() => service.ping({ target: 'bad' }), error => error.status === 400)

  const sent = await service.sendWol({ mac: 'aa-bb-cc-dd-ee-ff' })
  assert.equal(sent.sent, true)
  assert.equal(calls.wol.length, 1)
  assert.equal(calls.wol[0].interfaces[0].name, 'enp2s0-ovs')
  const wolAdded = await service.addWolDevice({ name: '书房电脑', mac: 'aa-bb-cc-dd-ee-ff', sendNow: false })
  assert.equal(wolAdded.state.wolDevices.length, 1)
  assert.equal(wolAdded.state.wolDevices[0].mac, 'AA:BB:CC:DD:EE:FF')
  await assert.rejects(() => service.addWolDevice({ name: '重复', mac: 'aa-bb-cc-dd-ee-ff' }), /已保存/)
  const woke = await service.addWolDevice({ name: '第二台', mac: '11-22-33-44-55-66', sendNow: true })
  assert.equal(woke.state.wolDevices.length, 2)
  assert.equal(woke.sent.sent, true)
  const wolRemoved = await service.removeWolDevice(woke.state.wolDevices.find(item => item.mac === '11:22:33:44:55:66').id)
  assert.equal(wolRemoved.state.wolDevices.length, 1)
  await assert.rejects(() => service.removeWolDevice('missing-id'), error => error.status === 404)
  await assert.rejects(() => service.addWolDevice({ name: 'bad', mac: 'bad' }), error => error.status === 400)
})
