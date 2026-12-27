import { execFile } from 'node:child_process'
import { X509Certificate } from 'node:crypto'
import dns from 'node:dns/promises'
import dgram from 'node:dgram'
import https from 'node:https'
import net from 'node:net'
import os from 'node:os'
import { readFile } from 'node:fs/promises'
import tls from 'node:tls'
import { domainToASCII } from 'node:url'
import { isPrivateIPv4, pickLanIPv4 } from './address.mjs'

export const NETDIAG_LIMITS = Object.freeze({
  maxWatchedDomains: 10,
  maxWolDevices: 20,
  maxPingCount: 10,
  defaultPingCount: 4,
  maxHops: 30,
  defaultMaxHops: 20,
  maxNameLength: 40,
  maxDomainLength: 253,
  diagRequestTtlMs: 30_000,
})

export const OUTBOUND_ENDPOINTS = Object.freeze({
  4: ['https://www.cloudflare.com/cdn-cgi/trace', 'https://api4.ipify.org'],
  6: ['https://www.cloudflare.com/cdn-cgi/trace', 'https://api6.ipify.org'],
})

const DEFAULT_DNS_TEST_DOMAIN = 'www.baidu.com'
const VIRTUAL_INTERFACE = /^(lo|docker|br-|veth|virbr|vmnet|tailscale|wg|zt|tun|tap|kube|podman)/i
const LAN_INTERFACE = /^(en|eth|wlan|wl|bond|usb)/i
const MAC_RE = /^[0-9A-F]{2}(?::[0-9A-F]{2}){5}$/
const HOSTNAME_LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i

function netdiagError(message, status = 400, code = 'NETDIAG_ERROR') {
  const error = new Error(message)
  error.status = status
  error.code = code
  return error
}

function sanitizeLine(value, maxLength = 240) {
  return String(value ?? '')
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '')
    .replace(/\t/g, ' ')
    .trimEnd()
    .slice(0, maxLength)
}

export function validateHostname(value, { requireDot = true } = {}) {
  const raw = String(value ?? '').trim().replace(/\.$/, '')
  if (!raw) throw netdiagError(requireDot ? '请输入域名' : '请输入目标 IP 或域名')
  if (raw.length > NETDIAG_LIMITS.maxDomainLength) throw netdiagError('域名过长')
  if (/[\s/?#@:\\]/.test(raw)) {
    throw netdiagError(requireDot ? '请输入有效域名，例如 nas.example.com' : '请输入有效的 IP 或域名')
  }
  const ascii = domainToASCII(raw)
  if (!ascii || ascii.length > NETDIAG_LIMITS.maxDomainLength) {
    throw netdiagError(requireDot ? '请输入有效域名，例如 nas.example.com' : '请输入有效的 IP 或域名')
  }
  const labels = ascii.toLowerCase().split('.')
  if (labels.some(label => !HOSTNAME_LABEL.test(label))) {
    throw netdiagError(requireDot ? '请输入有效域名，例如 nas.example.com' : '请输入有效的 IP 或域名')
  }
  if (requireDot && labels.length < 2) {
    throw netdiagError('请输入有效域名，例如 nas.example.com')
  }
  return labels.join('.')
}

export function normalizeMac(value) {
  const compact = String(value ?? '').trim().replace(/[:.\-\s]/g, '').toUpperCase()
  if (!/^[0-9A-F]{12}$/.test(compact)) {
    throw netdiagError('请输入正确的 MAC 地址，例如 AA:BB:CC:DD:EE:FF')
  }
  return compact.match(/../g).join(':')
}

export function isValidMac(value) {
  return typeof value === 'string' && MAC_RE.test(value)
}

export function buildWolPacket(mac) {
  const normalized = normalizeMac(mac)
  const bytes = Buffer.from(normalized.replace(/:/g, ''), 'hex')
  const packet = Buffer.alloc(102, 0xff)
  for (let i = 0; i < 16; i++) bytes.copy(packet, 6 + i * 6)
  return packet
}

export function parsePingOutput(raw) {
  const text = String(raw ?? '')
  const allLines = text.split(/\r?\n/).map(line => sanitizeLine(line, 240)).filter(line => line.length > 0)
  const lines = allLines.slice(0, 80)
  let sent = null
  let received = null
  let lossPercent = null
  const summaryMatch = text.match(/(\d+)\s+packets?\s+transmitted,\s+(\d+)\s+(?:packets?\s+)?received/i)
  if (summaryMatch) {
    sent = Number(summaryMatch[1])
    received = Number(summaryMatch[2])
  }
  const lossMatch = text.match(/([\d.]+)%\s+packet loss/i)
  if (lossMatch) lossPercent = Number(lossMatch[1])
  if (lossPercent === null && sent !== null && received !== null && sent > 0) {
    lossPercent = Math.round(((sent - received) / sent) * 10000) / 100
  }
  const rttMatch = text.match(/(?:rtt|round-trip)[^=]*=\s*([\d.]+)\/([\d.]+)\/([\d.]+)(?:\/([\d.]+))?\s*ms/i)
  return {
    sent,
    received,
    lossPercent,
    min: rttMatch ? Number(rttMatch[1]) : null,
    avg: rttMatch ? Number(rttMatch[2]) : null,
    max: rttMatch ? Number(rttMatch[3]) : null,
    lines,
  }
}

export function parseTracerouteOutput(raw, target = null) {
  const text = String(raw ?? '')
  const hops = []
  for (const line of text.split(/\r?\n/)) {
    const match = line.match(/^\s*(\d+)\s+(.*\S)\s*$/)
    if (!match) continue
    const hop = Number(match[1])
    if (!Number.isInteger(hop) || hop < 1 || hop > 99) continue
    const rest = match[2].trim()
    const tokens = rest.split(/\s+/)
    let host = null
    if (tokens[0] && tokens[0] !== '*' && !/^\d+(?:\.\d+)?$/.test(tokens[0]) && tokens[0] !== 'ms') {
      if (/^(?:\d{1,3}\.){3}\d{1,3}$/.test(tokens[0]) || tokens[0].includes(':') || /^[A-Za-z0-9.-]+$/.test(tokens[0])) {
        host = tokens[0]
      }
    }
    const rtts = [...rest.matchAll(/(\d+(?:\.\d+)?)\s*ms/g)].map(item => Number(item[1]))
    hops.push({
      hop,
      host: host || '*',
      rtts,
      timeout: !host || rtts.length === 0,
    })
    if (hops.length >= 40) break
  }
  const reached = Boolean(target && hops.some(item => item.host === target))
  return { hops, reached }
}

export function parseIpAddrOutput(text) {
  const parsed = JSON.parse(String(text || '[]'))
  if (!Array.isArray(parsed)) return []
  const interfaces = []
  for (const entry of parsed) {
    if (!entry || typeof entry.ifname !== 'string') continue
    const addresses = []
    for (const item of Array.isArray(entry.addr_info) ? entry.addr_info : []) {
      if (!item || !['inet', 'inet6'].includes(item.family)) continue
      const address = String(item.local || '')
      const prefix = Number(item.prefixlen)
      if (!net.isIP(address) || !Number.isInteger(prefix) || prefix < 0 || prefix > (item.family === 'inet' ? 32 : 128)) continue
      const extra = {}
      if (item.family === 'inet') {
        if (item.broadcast) extra.broadcast = item.broadcast
        else extra.broadcast = broadcastForIPv4(address, prefix)
      }
      addresses.push({
        family: item.family === 'inet' ? 4 : 6,
        address,
        prefix,
        scope: item.scope || '',
        ...extra,
      })
    }
    interfaces.push({ name: entry.ifname, mac: entry.address || '', addresses })
  }
  return interfaces
}

export function parseIpRouteOutput(text) {
  const parsed = JSON.parse(String(text || '[]'))
  if (!Array.isArray(parsed)) return []
  return parsed
    .filter(item => item && item.dst === 'default')
    .map(item => ({
      dst: 'default',
      dev: String(item.dev || ''),
      gateway: String(item.gateway || ''),
      prefsrc: String(item.prefsrc || ''),
    }))
}

export function parseIpNeighOutput(text) {
  const parsed = JSON.parse(String(text || '[]'))
  if (!Array.isArray(parsed)) return []
  const seen = new Set()
  const result = []
  for (const entry of parsed) {
    if (!entry || !net.isIPv4(String(entry.dst || ''))) continue
    const ip = String(entry.dst)
    const mac = String(entry.lladdr || '').toUpperCase()
    if (!isValidMac(mac) || mac === '00:00:00:00:00:00') continue
    const state = Array.isArray(entry.state) ? entry.state.map(String) : []
    if (state.some(item => ['FAILED', 'INCOMPLETE'].includes(item))) continue
    const key = `${entry.dev || ''}|${ip}`
    if (seen.has(key)) continue
    seen.add(key)
    result.push({
      ip,
      mac,
      dev: String(entry.dev || ''),
      state: state.join(','),
    })
  }
  return result
}

export function parseArpTable(text) {
  const seen = new Set()
  const result = []
  for (const line of String(text || '').split(/\r?\n/)) {
    const columns = line.trim().split(/\s+/)
    if (columns.length < 6 || columns[0] === 'IP') continue
    if (!net.isIPv4(columns[0])) continue
    const mac = columns[3].toUpperCase()
    if (!isValidMac(mac) || columns[3] === '00:00:00:00:00:00') continue
    const key = `${columns[5]}|${columns[0]}`
    if (seen.has(key)) continue
    seen.add(key)
    result.push({ ip: columns[0], mac, dev: columns[5], state: columns[2] === '0x2' ? 'REACHABLE' : '' })
  }
  return result
}

function broadcastForIPv4(address, prefix) {
  if (!net.isIPv4(address) || prefix < 0 || prefix > 32) return null
  const value = address.split('.').reduce((total, part) => ((total << 8) | Number(part)) >>> 0, 0)
  const mask = prefix === 0 ? 0 : (0xffffffff << (32 - prefix)) >>> 0
  const broadcast = (value | (~mask >>> 0)) >>> 0
  return [broadcast >>> 24, (broadcast >>> 16) & 255, (broadcast >>> 8) & 255, broadcast & 255].join('.')
}

export function cidr24ForAddress(address) {
  if (!net.isIPv4(address)) return null
  const parts = address.split('.').map(Number)
  return `${parts[0]}.${parts[1]}.${parts[2]}.0/24`
}

export function getLanInterfaces(interfaces = []) {
  const candidates = []
  for (const entry of interfaces) {
    for (const item of entry.addresses || []) {
      if (item.family !== 4 || item.scope === 'host') continue
      const score = LAN_INTERFACE.test(entry.name) ? 3 : VIRTUAL_INTERFACE.test(entry.name) ? 0 : 2
      if (!isPrivateIPv4(item.address)) continue
      candidates.push({
        name: entry.name,
        mac: entry.mac || '',
        address: item.address,
        prefix: item.prefix,
        cidr: cidr24ForAddress(item.address),
        broadcast: item.broadcast || broadcastForIPv4(item.address, item.prefix),
        score,
      })
    }
  }
  const filtered = candidates.filter(item => item.score > 0)
  const list = filtered.length ? filtered : candidates
  list.sort((left, right) => right.score - left.score || left.name.localeCompare(right.name) || left.address.localeCompare(right.address))
  return list.map(({ score, ...rest }) => rest)
}

export function runHostCommand(command, args, { timeoutMs = 2000, maxBuffer = 1024 * 1024 } = {}) {
  return new Promise(resolve => {
    let settled = false
    const finish = value => {
      if (settled) return
      settled = true
      resolve(value)
    }
    execFile(command, args, { timeout: timeoutMs, maxBuffer, encoding: 'utf8' }, (error, stdout, stderr) => {
      finish({
        ok: !error,
        status: error?.code ?? 0,
        stdout: stdout || '',
        stderr: stderr || '',
        error: error ? String(error.code || error.message || error) : '',
      })
    })
  })
}

function fallbackInterfaces(networkInterfaces = os.networkInterfaces()) {
  const result = []
  for (const [name, addresses] of Object.entries(networkInterfaces || {})) {
    const list = []
    for (const item of addresses || []) {
      if (!item || !item.address || item.internal) continue
      const family = item.family === 'IPv6' || item.family === 6 ? 6 : 4
      const prefix = family === 4 && item.netmask
        ? item.netmask.split('.').reduce((total, part) => total + Number(part).toString(2).replace(/0/g, '').length, 0)
        : 64
      const entry = { family, address: item.address, prefix, scope: '' }
      if (family === 4 && item.netmask) entry.broadcast = broadcastForIPv4(item.address, prefix)
      list.push(entry)
    }
    result.push({ name, mac: '', addresses: list })
  }
  return result
}

export async function collectNetworkInfo({
  run = runHostCommand,
  networkInterfaces = os.networkInterfaces(),
  dnsServers = dns.getServers(),
} = {}) {
  let interfaces = fallbackInterfaces(networkInterfaces)
  const addr = await run('ip', ['-j', 'addr', 'show'], { timeoutMs: 1500 }).catch(() => null)
  if (addr?.ok && addr.stdout.trim()) {
    try {
      const parsed = parseIpAddrOutput(addr.stdout)
      if (parsed.length) interfaces = parsed
    } catch {}
  }
  let routes = []
  const route = await run('ip', ['-j', 'route', 'show', 'default'], { timeoutMs: 1500 }).catch(() => null)
  if (route?.ok && route.stdout.trim()) {
    try {
      routes = parseIpRouteOutput(route.stdout)
    } catch {}
  }
  const lanInterfaces = getLanInterfaces(interfaces)
  const preferred = lanInterfaces.find(item => item.address === pickLanIPv4(networkInterfaces))
  const gatewayRoute = routes.find(item => item.gateway && net.isIPv4(item.gateway))
  const primaryIpv4 = preferred?.address || lanInterfaces[0]?.address || null
  const gateway = gatewayRoute?.gateway || null
  const ipv6Addresses = []
  for (const entry of interfaces) {
    for (const item of entry.addresses || []) {
      if (item.family !== 6) continue
      const lower = String(item.address || '').toLowerCase()
      if (lower === '::1' || lower.startsWith('fe80:')) continue
      ipv6Addresses.push(item.address)
    }
  }
  const cleanDns = (Array.isArray(dnsServers) ? dnsServers : []).map(String).filter(Boolean).slice(0, 8)
  return {
    interfaces: interfaces.map(entry => ({
      name: entry.name,
      mac: entry.mac || '',
      addresses: entry.addresses.map(item => ({
        family: item.family,
        address: item.address,
        prefix: item.prefix,
        ...(item.broadcast ? { broadcast: item.broadcast } : {}),
      })),
    })),
    lanInterfaces,
    gateway,
    gatewayDev: gatewayRoute?.dev || null,
    dnsServers: cleanDns,
    primaryIpv4,
    ipv6Addresses,
    defaultTestDomain: DEFAULT_DNS_TEST_DOMAIN,
  }
}

export async function getNeighbors({ run = runHostCommand } = {}) {
  const result = await run('ip', ['-j', 'neigh', 'show'], { timeoutMs: 1500 }).catch(() => null)
  if (result?.ok && result.stdout.trim()) {
    try {
      return parseIpNeighOutput(result.stdout)
    } catch {}
  }
  try {
    return parseArpTable(await readFile('/proc/net/arp', 'utf8'))
  } catch {
    return []
  }
}

function dnsErrorText(error) {
  const code = String(error?.code || '')
  if (['ENOTFOUND', 'NODATA', 'ENODATA'].includes(code)) return '域名不存在或无法解析'
  if (['ETIMEOUT', 'ETIMEDOUT'].includes(code)) return '解析超时'
  if (['EREFUSED', 'ECONNREFUSED'].includes(code)) return 'DNS 服务器拒绝请求'
  if (code === 'ESERVFAIL') return 'DNS 服务器返回失败'
  return `解析失败${code ? `（${code}）` : ''}`
}

async function promiseWithTimeout(promise, timeoutMs, code = 'ETIMEOUT') {
  let timer = null
  try {
    return await Promise.race([
      promise,
      new Promise((_, reject) => {
        timer = setTimeout(() => {
          const error = new Error('timeout')
          error.code = code
          reject(error)
        }, timeoutMs)
      }),
    ])
  } finally {
    if (timer) clearTimeout(timer)
  }
}

export async function checkDns(domain, { timeoutMs = 3000, resolve = dns } = {}) {
  let normalized
  try {
    normalized = validateHostname(domain)
  } catch (error) {
    return { domain: String(domain || ''), ok: false, a: [], aaaa: [], cname: [], ms: 0, error: error.message }
  }
  const started = Date.now()
  const settle = promise => promiseWithTimeout(promise, timeoutMs).then(value => ({ ok: true, value })).catch(error => ({ ok: false, error }))
  const [aResult, aaaaResult, cnameResult] = await Promise.all([
    settle(resolve.resolve4(normalized)),
    settle(resolve.resolve6(normalized)),
    settle(resolve.resolveCname(normalized)),
  ])
  const a = aResult.ok ? [...new Set(aResult.value || [])] : []
  const aaaa = aaaaResult.ok ? [...new Set(aaaaResult.value || [])] : []
  const cname = cnameResult.ok ? [...new Set(cnameResult.value || [])] : []
  const ok = a.length > 0 || aaaa.length > 0
  let error = null
  if (!ok) {
    const first = [aResult, aaaaResult].find(item => !item.ok)?.error
    error = first ? dnsErrorText(first) : '未查询到解析记录'
  }
  return { domain: normalized, ok, a, aaaa, cname, ms: Date.now() - started, error }
}

function certName(cert) {
  const subject = cert?.subject || {}
  return String(subject.CN || subject.O || cert?.subjectaltname || '').trim().slice(0, 120)
}

export function checkTls(domain, { timeoutMs = 5000, port = 443, connect = tls.connect } = {}) {
  return new Promise(resolve => {
    const started = Date.now()
    let normalized
    try {
      normalized = validateHostname(domain)
    } catch (error) {
      resolve({ ok: false, domain: String(domain || ''), ms: 0, error: error.message })
      return
    }
    let settled = false
    const finish = value => {
      if (settled) return
      settled = true
      resolve({ domain: normalized, ms: Date.now() - started, ...value })
    }
    let socket
    try {
      socket = connect({
        host: normalized,
        port,
        servername: normalized,
        rejectUnauthorized: false,
        timeout: timeoutMs,
      })
    } catch (error) {
      finish({ ok: false, error: `连接失败（${error.code || error.message}）` })
      return
    }
    socket.once('secureConnect', () => {
      try {
        const cert = socket.getPeerCertificate(true)
        const authorized = socket.authorized === true
        const authorizationError = socket.authorizationError ? String(socket.authorizationError) : null
        if (!cert || !cert.raw) {
          socket.destroy()
          finish({ ok: false, error: '未读取到服务器证书' })
          return
        }
        const x509 = new X509Certificate(cert.raw)
        const validFrom = new Date(cert.valid_from)
        const validTo = new Date(cert.valid_to)
        const now = Date.now()
        const daysLeft = Math.floor((validTo.getTime() - now) / 86400000)
        const hostnameError = tls.checkServerIdentity(normalized, cert)
        const hostnameMatch = !hostnameError
        const san = String(cert.subjectaltname || '').split(',').map(item => item.trim()).filter(Boolean).slice(0, 50)
        const protocol = socket.getProtocol?.() || null
        const cipher = socket.getCipher?.()?.name || null
        socket.destroy()
        finish({
          ok: true,
          connected: true,
          trusted: authorized,
          authorizationError,
          hostnameMatch,
          hostnameError: hostnameMatch ? null : String(hostnameError.message || hostnameError),
          subject: x509.subject.replace(/\n/g, ', ').slice(0, 240),
          issuer: x509.issuer.replace(/\n/g, ', ').slice(0, 240),
          subjectCn: certName(cert),
          validFrom: Number.isNaN(validFrom.getTime()) ? null : validFrom.toISOString(),
          validTo: Number.isNaN(validTo.getTime()) ? null : validTo.toISOString(),
          daysLeft,
          expired: validTo.getTime() <= now,
          fingerprint256: x509.fingerprint256,
          serialNumber: x509.serialNumber,
          san,
          protocol,
          cipher,
          error: null,
        })
      } catch (error) {
        socket.destroy()
        finish({ ok: false, error: `证书读取失败（${error.code || error.message}）` })
      }
    })
    socket.once('timeout', () => {
      socket.destroy()
      finish({ ok: false, connected: false, error: '连接超时' })
    })
    socket.once('error', error => {
      const code = String(error.code || '')
      const messages = {
        ECONNREFUSED: '443 端口拒绝连接',
        ENOTFOUND: '域名解析失败',
        ETIMEDOUT: '连接超时',
        ECONNRESET: '连接被重置',
        EHOSTUNREACH: '主机不可达',
        ENETUNREACH: '网络不可达',
        CERT_HAS_EXPIRED: '证书已过期',
        DEPTH_ZERO_SELF_SIGNED_CERT: '自签名证书不受信',
      }
      socket.destroy()
      finish({ ok: false, connected: false, error: messages[code] || `连接失败（${code || error.message}）` })
    })
  })
}

function httpsRequestText(url, family, timeoutMs) {
  return new Promise(resolve => {
    let parsed
    try {
      parsed = new URL(url)
    } catch {
      resolve({ ok: false, error: '无效探测地址' })
      return
    }
    let settled = false
    let timer = null
    const finish = value => {
      if (settled) return
      settled = true
      if (timer) clearTimeout(timer)
      resolve(value)
    }
    const request = https.request({
      protocol: 'https:',
      hostname: parsed.hostname,
      port: parsed.port ? Number(parsed.port) : 443,
      path: `${parsed.pathname}${parsed.search}`,
      method: 'GET',
      family,
      agent: false,
      timeout: timeoutMs,
      headers: {
        accept: 'text/plain, */*',
        'user-agent': 'fn-port-relay-netdiag',
      },
    }, response => {
      let text = ''
      response.on('data', chunk => {
        if (text.length < 4096) text += chunk.toString('utf8')
      })
      response.on('end', () => {
        if (response.statusCode !== 200) finish({ ok: false, error: `HTTP ${response.statusCode}` })
        else finish({ ok: true, text: text.slice(0, 4096) })
      })
      response.on('error', error => finish({ ok: false, error: error.code || error.message }))
    })
    timer = setTimeout(() => {
      request.destroy()
      finish({ ok: false, error: 'TIMEOUT' })
    }, timeoutMs)
    request.on('timeout', () => {
      request.destroy()
      finish({ ok: false, error: 'TIMEOUT' })
    })
    request.on('error', error => finish({ ok: false, error: error.code || error.message }))
    request.end()
  })
}

export function parseOutboundIp(text) {
  const value = String(text || '').trim()
  if (net.isIP(value)) return value
  const match = value.match(/^ip=(.+)$/m)
  if (match) {
    const candidate = match[1].trim()
    if (net.isIP(candidate)) return candidate
  }
  return null
}

export async function checkOutbound(family, { timeoutMs = 12000, endpoints = OUTBOUND_ENDPOINTS, request = httpsRequestText } = {}) {
  const started = Date.now()
  const urls = endpoints[family] || []
  const errors = []
  for (const url of urls) {
    const response = await request(url, family, timeoutMs)
    if (!response.ok) {
      errors.push(response.error)
      continue
    }
    const ip = parseOutboundIp(response.text)
    if (!ip) {
      errors.push('响应无法解析')
      continue
    }
    return {
      ok: true,
      family,
      ip,
      ms: Date.now() - started,
      endpoint: new URL(url).hostname,
      error: null,
    }
  }
  return {
    ok: false,
    family,
    ip: null,
    ms: Date.now() - started,
    endpoint: null,
    error: errors[0] ? `探测失败（${errors[0]}）` : '无可用探测地址',
  }
}

export async function sendWol(mac, lanInterfaces = [], { port = 9 } = {}) {
  const packet = buildWolPacket(mac)
  const normalized = normalizeMac(mac)
  const targets = new Set(['255.255.255.255'])
  for (const item of lanInterfaces || []) {
    if (item && net.isIPv4(String(item.broadcast || ''))) targets.add(item.broadcast)
  }
  return new Promise((resolve, reject) => {
    let finished = false
    const finish = error => {
      if (finished) return
      finished = true
      try { socket.close() } catch {}
      if (error) reject(error)
      else resolve({ sent: true, mac: normalized, targets: [...targets] })
    }
    const socket = dgram.createSocket('udp4')
    socket.once('error', error => finish(netdiagError(`发送唤醒包失败（${error.code || error.message}）`, 500)))
    socket.bind(() => {
      try {
        socket.setBroadcast(true)
      } catch {}
      let pending = targets.size
      let failed = null
      for (const target of targets) {
        socket.send(packet, 0, packet.length, port, target, error => {
          if (error && !failed) failed = error
          pending -= 1
          if (pending === 0) finish(failed ? netdiagError(`发送唤醒包失败（${failed.code || failed.message}）`, 500) : null)
        })
      }
    })
  })
}

export async function resolveTarget(value, { lookup = dns.lookup } = {}) {
  const input = String(value ?? '').trim()
  if (!input) throw netdiagError('请输入目标 IP 或域名')
  if (net.isIP(input)) return { input, ip: input, family: net.isIPv6(input) ? 6 : 4 }
  const host = validateHostname(input, { requireDot: false })
  for (const family of [4, 6]) {
    try {
      const result = await promiseWithTimeout(lookup(host, { family }), 3000)
      if (result?.address && net.isIP(result.address)) {
        return { input, ip: result.address, family: family === 4 ? 4 : 6 }
      }
    } catch {}
  }
  throw netdiagError('无法解析目标域名，请检查域名或网络', 400)
}

export async function checkMappings(items, tcpCheck, { timeoutMs = 800 } = {}) {
  const enabled = (items || []).filter(item => item.enabled)
  const statuses = new Array(enabled.length)
  let cursor = 0
  async function worker() {
    while (cursor < enabled.length) {
      const index = cursor++
      const item = enabled[index]
      let online = false
      try {
        online = await Promise.race([
          tcpCheck(item.port, timeoutMs),
          new Promise(resolve => setTimeout(() => resolve(false), timeoutMs + 100)),
        ])
      } catch {
        online = false
      }
      statuses[index] = { port: item.port, name: item.name, online }
    }
  }
  await Promise.all(Array.from({ length: Math.min(8, Math.max(1, enabled.length)) }, worker))
  const offline = statuses.filter(item => item && !item.online).map(({ port, name }) => ({ port, name }))
  return {
    total: (items || []).length,
    enabled: enabled.length,
    online: statuses.filter(item => item?.online).length,
    offline,
  }
}

export function buildNetdiagError(message, status = 400, code = 'NETDIAG_ERROR') {
  return netdiagError(message, status, code)
}
