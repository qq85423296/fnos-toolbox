import { spawn } from 'node:child_process'
import {
  accessSync,
  chmodSync,
  chownSync,
  constants as fsConstants,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import net from 'node:net'
import path from 'node:path'
import {
  NETDIAG_LIMITS,
  cidr24ForAddress,
  parseArpTable,
  parseIpAddrOutput,
  parseIpNeighOutput,
  parsePingOutput,
  parseTracerouteOutput,
} from './netdiag.mjs'

const PING_CANDIDATES = ['/usr/bin/ping', '/bin/ping']
const TRACEROUTE_CANDIDATES = ['/usr/sbin/traceroute', '/sbin/traceroute', '/usr/bin/traceroute']
const IP_CANDIDATES = ['/usr/sbin/ip', '/sbin/ip', '/bin/ip']
const INTERFACE_RE = /^[A-Za-z0-9_.:@-]{1,32}$/

function diagError(message, code = 'DIAG_ERROR') {
  const error = new Error(message)
  error.code = code
  return error
}

function sanitizeOutput(value, maxLength = 240) {
  return String(value ?? '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').slice(0, maxLength)
}

export function normalizeDiagRequest(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw diagError('诊断请求格式无效')
  const id = typeof value.id === 'string' ? value.id : ''
  if (!/^[A-Za-z0-9_-]{8,64}$/.test(id)) throw diagError('诊断请求 ID 无效')
  const kind = String(value.kind || '')
  const createdAt = Number(value.createdAt)
  if (!Number.isFinite(createdAt) || createdAt <= 0) throw diagError('诊断请求时间无效')
  if (kind === 'ping') {
    const target = String(value.target || '')
    if (!net.isIP(target)) throw diagError('Ping 目标必须是 IP 地址')
    const count = value.count === undefined ? NETDIAG_LIMITS.defaultPingCount : Number(value.count)
    if (!Number.isInteger(count) || count < 1 || count > NETDIAG_LIMITS.maxPingCount) throw diagError('Ping 次数超出范围')
    return { id, kind, target, count, createdAt }
  }
  if (kind === 'traceroute') {
    const target = String(value.target || '')
    if (!net.isIP(target)) throw diagError('Traceroute 目标必须是 IP 地址')
    const maxHops = value.maxHops === undefined ? NETDIAG_LIMITS.defaultMaxHops : Number(value.maxHops)
    if (!Number.isInteger(maxHops) || maxHops < 1 || maxHops > NETDIAG_LIMITS.maxHops) throw diagError('Traceroute 跳数超出范围')
    return { id, kind, target, maxHops, createdAt }
  }
  if (kind === 'lan_scan') {
    const iface = String(value.interface || '')
    const cidr = String(value.cidr || '')
    if (!INTERFACE_RE.test(iface)) throw diagError('局域网网卡名称无效')
    if (!/^(?:\d{1,3}\.){3}0\/24$/.test(cidr)) throw diagError('局域网网段仅支持 /24')
    const parts = cidr.split('/')[0].split('.').map(Number)
    if (parts.some(part => !Number.isInteger(part) || part < 0 || part > 255)) throw diagError('局域网网段无效')
    return { id, kind, interface: iface, cidr, createdAt }
  }
  throw diagError('不支持的诊断类型')
}

export function isStaleDiagRequest(request, now = Date.now()) {
  return !request || typeof request.createdAt !== 'number' || now - request.createdAt > NETDIAG_LIMITS.diagRequestTtlMs
}

export function findExecutable(candidates) {
  for (const file of candidates) {
    try {
      accessSync(file, fsConstants.X_OK)
      return file
    } catch {}
  }
  return null
}

export function spawnProcess(file, args, { timeoutMs = 5000, maxBuffer = 256 * 1024 } = {}) {
  return new Promise(resolve => {
    let settled = false
    let stdout = ''
    let stderr = ''
    let timedOut = false
    let child
    const finish = value => {
      if (settled) return
      settled = true
      resolve(value)
    }
    try {
      child = spawn(file, args, { stdio: ['ignore', 'pipe', 'pipe'], shell: false })
    } catch (error) {
      finish({ status: null, stdout: '', stderr: '', timedOut: false, error: error.code || error.message })
      return
    }
    const timer = setTimeout(() => {
      timedOut = true
      try { child.kill('SIGTERM') } catch {}
      setTimeout(() => { try { child.kill('SIGKILL') } catch {} }, 400).unref?.()
    }, timeoutMs)
    child.stdout.on('data', chunk => {
      if (stdout.length < maxBuffer) stdout += chunk.toString('utf8')
    })
    child.stderr.on('data', chunk => {
      if (stderr.length < maxBuffer) stderr += chunk.toString('utf8')
    })
    child.once('error', error => {
      clearTimeout(timer)
      finish({ status: null, stdout, stderr, timedOut, error: error.code || error.message })
    })
    child.once('close', status => {
      clearTimeout(timer)
      finish({ status, stdout, stderr, timedOut, error: null })
    })
  })
}

export function buildPingCommand(target, count, binaries = {}) {
  const ping = binaries.ping || findExecutable(PING_CANDIDATES)
  if (!ping) throw diagError('系统缺少 ping 命令')
  const family = net.isIPv6(target) ? 6 : 4
  const timeoutSeconds = Math.min(15, count + 2)
  const args = [
    ...(family === 6 ? ['-6'] : []),
    '-n',
    '-c', String(count),
    '-W', '1',
    '-w', String(timeoutSeconds),
    target,
  ]
  return { file: ping, args, timeoutMs: timeoutSeconds * 1000 + 1500 }
}

export function buildTracerouteCommand(target, maxHops, binaries = {}) {
  const traceroute = binaries.traceroute || findExecutable(TRACEROUTE_CANDIDATES)
  if (!traceroute) throw diagError('当前系统缺少 traceroute 命令')
  const family = net.isIPv6(target) ? 6 : 4
  const args = [
    family === 6 ? '-6' : '-4',
    '-n',
    '-q', '1',
    '-w', '1',
    '-m', String(maxHops),
    target,
  ]
  return { file: traceroute, args, timeoutMs: Math.min(35, maxHops + 4) * 1000 }
}

async function readInterfaces({ spawn = spawnProcess, ip = findExecutable(IP_CANDIDATES) } = {}) {
  if (!ip) throw diagError('系统缺少 ip 命令')
  const result = await spawn(ip, ['-j', 'addr', 'show'], { timeoutMs: 2000, maxBuffer: 1024 * 1024 })
  if (result.status !== 0 || !result.stdout) throw diagError('无法读取本机网卡信息')
  try {
    return parseIpAddrOutput(result.stdout)
  } catch {
    throw diagError('无法解析本机网卡信息')
  }
}

function sortIp(left, right) {
  const a = left.ip.split('.').map(Number)
  const b = right.ip.split('.').map(Number)
  for (let i = 0; i < 4; i++) {
    if (a[i] !== b[i]) return a[i] - b[i]
  }
  return left.mac.localeCompare(right.mac)
}

async function scanLan(request, { spawn = spawnProcess, ip = findExecutable(IP_CANDIDATES), ping = findExecutable(PING_CANDIDATES) } = {}) {
  if (!ping) throw diagError('系统缺少 ping 命令')
  const interfaces = await readInterfaces({ spawn, ip })
  const entry = interfaces.find(item => item.name === request.interface)
  if (!entry) throw diagError('局域网网卡不存在')
  const ipv4 = (entry.addresses || []).find(item => item.family === 4)
  if (!ipv4) throw diagError('所选网卡没有 IPv4 地址')
  const expectedCidr = cidr24ForAddress(ipv4.address)
  if (!expectedCidr || expectedCidr !== request.cidr) throw diagError('局域网网段与网卡不匹配')
  const base = expectedCidr.split('/')[0].split('.').slice(0, 3).join('.')
  const hosts = Array.from({ length: 254 }, (_, index) => `${base}.${index + 1}`)
  const concurrency = 48
  let cursor = 0
  async function worker() {
    while (cursor < hosts.length) {
      const host = hosts[cursor++]
      await spawn(ping, ['-n', '-c', '1', '-W', '1', '-w', '1', host], { timeoutMs: 1200, maxBuffer: 16 * 1024 })
    }
  }
  await Promise.all(Array.from({ length: concurrency }, worker))
  let neighbors = []
  const neigh = await spawn(ip, ['-j', 'neigh', 'show'], { timeoutMs: 2000, maxBuffer: 1024 * 1024 })
  if (neigh.status === 0 && neigh.stdout) {
    try {
      neighbors = parseIpNeighOutput(neigh.stdout)
    } catch {}
  }
  const prefix = `${base}.`
  let devices = neighbors
    .filter(item => (item.dev === request.interface || !item.dev) && item.ip.startsWith(prefix))
    .sort(sortIp)
  if (!devices.length) {
    try {
      devices = parseArpTable(readFileSync('/proc/net/arp', 'utf8'))
        .filter(item => item.dev === request.interface && item.ip.startsWith(prefix))
        .sort(sortIp)
    } catch {}
  }
  return {
    interface: request.interface,
    cidr: expectedCidr,
    scanned: hosts.length,
    devices,
  }
}

export async function executeDiagRequest(request, deps = {}) {
  const spawn = deps.spawn || spawnProcess
  if (request.kind === 'ping') {
    const command = buildPingCommand(request.target, request.count, deps.binaries || {})
    const result = await spawn(command.file, command.args, { timeoutMs: command.timeoutMs, maxBuffer: 256 * 1024 })
    const parsed = parsePingOutput(result.stdout)
    if (parsed.sent === null) {
      const reason = result.error === 'ENOENT'
        ? '系统缺少 ping 命令'
        : result.timedOut ? 'Ping 执行超时' : sanitizeOutput(result.stderr || 'Ping 未返回有效结果', 160)
      throw diagError(reason)
    }
    return {
      target: request.target,
      family: net.isIPv6(request.target) ? 6 : 4,
      ...parsed,
      timedOut: Boolean(result.timedOut),
    }
  }
  if (request.kind === 'traceroute') {
    const command = buildTracerouteCommand(request.target, request.maxHops, deps.binaries || {})
    const result = await spawn(command.file, command.args, { timeoutMs: command.timeoutMs, maxBuffer: 256 * 1024 })
    const parsed = parseTracerouteOutput(result.stdout, request.target)
    if (!parsed.hops.length) {
      const reason = result.error === 'ENOENT'
        ? '当前系统缺少 traceroute 命令'
        : result.timedOut ? 'Traceroute 执行超时' : sanitizeOutput(result.stderr || 'Traceroute 未返回有效结果', 160)
      throw diagError(reason)
    }
    return {
      target: request.target,
      family: net.isIPv6(request.target) ? 6 : 4,
      maxHops: request.maxHops,
      ...parsed,
      timedOut: Boolean(result.timedOut),
    }
  }
  if (request.kind === 'lan_scan') {
    return scanLan(request, { spawn, ip: deps.binaries?.ip, ping: deps.binaries?.ping })
  }
  throw diagError('不支持的诊断类型')
}

function writeResultAtomic(file, result, gid) {
  mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
  const temporary = `${file}.${process.pid}.${Date.now()}.tmp`
  try {
    writeFileSync(temporary, `${JSON.stringify(result, null, 2)}\n`, { mode: 0o640 })
    chmodSync(temporary, 0o640)
    if (process.getuid?.() === 0 && Number.isInteger(gid) && gid > 0) {
      chownSync(temporary, 0, gid)
    }
    renameSync(temporary, file)
  } catch (error) {
    try { unlinkSync(temporary) } catch {}
    throw error
  }
}

function removeFile(file) {
  try { unlinkSync(file) } catch {}
}

export async function handleDiagRequest({
  requestFile,
  resultFile,
  gid = 0,
  now = () => Date.now(),
  deps = {},
} = {}) {
  if (!requestFile || !resultFile || !existsSync(requestFile)) return false
  const startedAt = now()
  let raw
  try {
    raw = readFileSync(requestFile, 'utf8')
  } catch {
    removeFile(requestFile)
    return false
  }
  let parsed
  try {
    parsed = JSON.parse(raw)
  } catch {
    removeFile(requestFile)
    return false
  }
  const id = typeof parsed?.id === 'string' && /^[A-Za-z0-9_-]{8,64}$/.test(parsed.id) ? parsed.id : null
  let request
  try {
    request = normalizeDiagRequest(parsed)
  } catch (error) {
    if (id) {
      writeResultAtomic(resultFile, {
        id,
        ok: false,
        kind: typeof parsed?.kind === 'string' ? parsed.kind.slice(0, 20) : '',
        error: error.message || '诊断请求无效',
        startedAt,
        finishedAt: now(),
      }, gid)
    }
    removeFile(requestFile)
    return true
  }
  if (isStaleDiagRequest(request, now())) {
    removeFile(requestFile)
    return false
  }
  let result
  try {
    const data = await executeDiagRequest(request, deps)
    result = {
      id: request.id,
      ok: true,
      kind: request.kind,
      data,
      error: null,
      startedAt,
      finishedAt: now(),
    }
  } catch (error) {
    result = {
      id: request.id,
      ok: false,
      kind: request.kind,
      data: null,
      error: error.message || '诊断执行失败',
      startedAt,
      finishedAt: now(),
    }
  }
  try {
    writeResultAtomic(resultFile, result, gid)
  } finally {
    removeFile(requestFile)
  }
  console.log(`[${new Date().toISOString()}] netdiag ${request.kind} ${result.ok ? 'ok' : 'fail'} (${result.finishedAt - startedAt}ms)`)
  return true
}
