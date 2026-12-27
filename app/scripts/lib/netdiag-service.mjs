import { randomUUID } from 'node:crypto'
import { readFile, rename, unlink, writeFile } from 'node:fs/promises'
import net from 'node:net'
import path from 'node:path'
import {
  NETDIAG_LIMITS,
  checkDns,
  checkMappings,
  checkOutbound,
  checkTls,
  collectNetworkInfo,
  getNeighbors,
  normalizeMac,
  resolveTarget,
  sendWol as sendWolPacket,
  validateHostname,
} from './netdiag.mjs'
import {
  defaultNetdiagState,
  loadNetdiagFile,
  normalizeNetdiagState,
  snapshotNetdiagState,
  writeNetdiagFile,
} from './netdiag-store.mjs'
import { normalizeDiagRequest } from './netdiag-worker.mjs'

function serviceError(message, status = 400, code = 'NETDIAG_ERROR') {
  const error = new Error(message)
  error.status = status
  error.code = code
  return error
}

function formatMs(value) {
  if (!Number.isFinite(value)) return '—'
  return `${value < 10 ? value.toFixed(2) : value.toFixed(1)} ms`
}

function firstAddress(result) {
  if (!result) return ''
  return result.a?.[0] || result.aaaa?.[0] || ''
}

export async function createNetdiagService({
  store,
  stateFile,
  requestFile,
  resultFile,
  tcpCheck,
  workerEnabled = true,
  deps = {},
}) {
  const net = {
    collectNetworkInfo,
    getNeighbors,
    checkDns,
    checkTls,
    checkOutbound,
    resolveTarget,
    sendWol: sendWolPacket,
    checkMappings,
    ...deps,
  }
  const now = deps.now || (() => Date.now())
  const makeId = deps.randomUUID || randomUUID
  const pollMs = deps.pollMs || 100

  let state = await loadNetdiagFile(stateFile)
  let stateQueue = Promise.resolve()
  let activeDiag = null
  let generation = 0
  let temporaryCounter = 0

  function snapshot() {
    return snapshotNetdiagState(state)
  }

  async function mutate(mutator) {
    const run = stateQueue.then(async () => {
      const draft = structuredClone(state)
      const next = mutator(draft) || draft
      const normalized = normalizeNetdiagState(next)
      await writeNetdiagFile(stateFile, normalized)
      state = normalized
      return snapshot()
    })
    stateQueue = run.catch(() => {})
    return run
  }

  async function writeDiagRequest(request) {
    const temporary = `${requestFile}.${process.pid}.${++temporaryCounter}.tmp`
    try {
      await writeFile(temporary, `${JSON.stringify(request)}\n`, { mode: 0o600 })
      await rename(temporary, requestFile)
    } catch (error) {
      await unlink(temporary).catch(() => {})
      throw error
    }
  }

  async function readDiagResult(id) {
    try {
      const parsed = JSON.parse(await readFile(resultFile, 'utf8'))
      if (!parsed || parsed.id !== id) return null
      return parsed
    } catch {
      return null
    }
  }

  async function requestDiag(kind, payload, timeoutMs) {
    if (!workerEnabled) throw serviceError('标准版不支持需要高级权限的网络诊断，请升级高级版后使用', 403, 'ADVANCED_REQUIRED')
    if (activeDiag) throw serviceError('已有诊断任务进行中，请稍候', 409, 'DIAG_BUSY')
    const id = makeId()
    const request = normalizeDiagRequest({ id, kind, ...payload, createdAt: now() })
    activeDiag = id
    const requestGeneration = generation
    try {
      await writeDiagRequest(request)
      const deadline = now() + timeoutMs
      while (now() < deadline) {
        if (requestGeneration !== generation) throw serviceError('诊断已取消', 499, 'DIAG_CANCELLED')
        const result = await readDiagResult(id)
        if (result) {
          if (!result.ok) throw serviceError(String(result.error || '诊断执行失败'), 502, 'DIAG_FAILED')
          return result.data
        }
        await new Promise(resolve => setTimeout(resolve, pollMs))
      }
      await unlink(requestFile).catch(() => {})
      throw serviceError('诊断执行超时，请稍后重试', 504, 'DIAG_TIMEOUT')
    } finally {
      activeDiag = null
    }
  }

  async function abort() {
    generation += 1
    await unlink(requestFile).catch(() => {})
    return { cancelled: true }
  }

  async function buildNetworkView() {
    const info = await net.collectNetworkInfo()
    let neighbors = []
    try {
      neighbors = await net.getNeighbors()
    } catch {
      neighbors = []
    }
    return {
      lanInterfaces: info.lanInterfaces,
      gateway: info.gateway,
      dnsServers: info.dnsServers,
      primaryIpv4: info.primaryIpv4,
      ipv6Addresses: info.ipv6Addresses,
      defaultTestDomain: info.defaultTestDomain,
      neighbors,
      busy: Boolean(activeDiag),
    }
  }

  async function getState() {
    const network = await buildNetworkView()
    return { ...snapshot(), network }
  }

  async function checkDomainInternal(domain) {
    const normalized = validateHostname(domain)
    const [dnsResult, tlsResult] = await Promise.all([
      net.checkDns(normalized),
      net.checkTls(normalized),
    ])
    let status = 'ok'
    let error = null
    if (!tlsResult.ok) {
      status = 'fail'
      error = tlsResult.error || '证书检查失败'
    } else if (!dnsResult.ok) {
      status = 'warn'
      error = dnsResult.error || '域名解析失败'
    } else if (tlsResult.expired) {
      status = 'fail'
      error = '证书已过期'
    } else if (!tlsResult.hostnameMatch) {
      status = 'fail'
      error = '证书与域名不匹配'
    } else if (!tlsResult.trusted) {
      status = 'fail'
      error = `证书链不受信${tlsResult.authorizationError ? `（${tlsResult.authorizationError}）` : ''}`
    } else if (Number.isFinite(tlsResult.daysLeft) && tlsResult.daysLeft <= 30) {
      status = 'warn'
      error = `证书将在 ${Math.max(0, tlsResult.daysLeft)} 天内到期`
    }
    return {
      domain: normalized,
      time: new Date(now()).toISOString(),
      status,
      daysLeft: Number.isFinite(tlsResult.daysLeft) ? tlsResult.daysLeft : null,
      validTo: tlsResult.validTo || null,
      error,
      dns: dnsResult,
      tls: tlsResult,
    }
  }

  function domainSummary(result) {
    return {
      time: result.time,
      status: result.status,
      daysLeft: result.daysLeft,
      validTo: result.validTo,
      error: result.error,
    }
  }

  async function updateWatchedDomain(domain, result) {
    const summary = domainSummary(result)
    return mutate(draft => {
      const entry = draft.watchedDomains.find(item => item.domain === domain)
      if (entry) entry.lastCheck = summary
      return draft
    })
  }

  async function checkDomain(domain) {
    const result = await checkDomainInternal(domain)
    if (state.watchedDomains.some(item => item.domain === result.domain)) {
      const next = await updateWatchedDomain(result.domain, result)
      return { result, state: next }
    }
    return { result, state: snapshot() }
  }

  async function addDomain({ domain, setPrimary = false } = {}) {
    const normalized = validateHostname(domain)
    if (state.watchedDomains.some(item => item.domain === normalized)) {
      throw serviceError('该域名已在关注列表中', 400, 'DOMAIN_EXISTS')
    }
    if (state.watchedDomains.length >= NETDIAG_LIMITS.maxWatchedDomains) {
      throw serviceError(`最多保存 ${NETDIAG_LIMITS.maxWatchedDomains} 个关注域名`, 400, 'DOMAIN_LIMIT')
    }
    const result = await checkDomainInternal(normalized)
    const next = await mutate(draft => {
      draft.watchedDomains.push({
        domain: normalized,
        addedAt: now(),
        lastCheck: domainSummary(result),
      })
      if (setPrimary === true || !draft.primaryDomain) draft.primaryDomain = normalized
      return draft
    })
    return { state: next, result }
  }

  async function removeDomain(domain) {
    let normalized
    try {
      normalized = validateHostname(domain)
    } catch {
      throw serviceError('域名无效')
    }
    if (!state.watchedDomains.some(item => item.domain === normalized)) {
      throw serviceError('关注域名不存在', 404, 'DOMAIN_NOT_FOUND')
    }
    const next = await mutate(draft => {
      draft.watchedDomains = draft.watchedDomains.filter(item => item.domain !== normalized)
      if (draft.primaryDomain === normalized) draft.primaryDomain = null
      return draft
    })
    return { state: next }
  }

  async function setPrimaryDomain({ domain } = {}) {
    const normalized = validateHostname(domain)
    if (!state.watchedDomains.some(item => item.domain === normalized)) {
      throw serviceError('请先关注该域名', 400, 'DOMAIN_NOT_WATCHED')
    }
    const next = await mutate(draft => {
      draft.primaryDomain = normalized
      return draft
    })
    return { state: next }
  }

  async function checkHealth() {
    const network = await net.collectNetworkInfo()
    const gatewayPromise = network.gateway
      ? requestDiag('ping', { target: network.gateway, count: 3 }, 8000)
        .then(data => ({ ok: true, data }))
        .catch(error => ({ ok: false, error: error.message || '网关检测失败' }))
      : Promise.resolve(null)
    const externalV4 = net.checkOutbound(4).catch(error => ({ ok: false, family: 4, ip: null, ms: 0, error: error.message || '探测失败' }))
    const externalV6 = network.ipv6Addresses.length
      ? net.checkOutbound(6).catch(error => ({ ok: false, family: 6, ip: null, ms: 0, error: error.message || '探测失败' }))
      : Promise.resolve({ ok: false, family: 6, ip: null, ms: 0, error: '本机未检测到可用 IPv6 地址' })
    const dnsDomain = network.defaultTestDomain || 'www.baidu.com'
    const [dnsResult, v4, v6, mappingResult, gatewayResult, domainResult] = await Promise.all([
      net.checkDns(dnsDomain).catch(error => ({ domain: dnsDomain, ok: false, a: [], aaaa: [], cname: [], ms: 0, error: error.message || '解析失败' })),
      externalV4,
      externalV6,
      net.checkMappings(store.list(), tcpCheck).catch(() => ({ total: 0, enabled: 0, online: 0, offline: [] })),
      gatewayPromise,
      state.primaryDomain
        ? checkDomainInternal(state.primaryDomain).catch(error => ({ domain: state.primaryDomain, status: 'fail', time: new Date(now()).toISOString(), daysLeft: null, validTo: null, error: error.message || '域名检查失败', dns: null, tls: null }))
        : Promise.resolve(null),
    ])
    const items = []
    const hasNetwork = Boolean(network.primaryIpv4 || network.ipv6Addresses.length)
    const localStatus = !hasNetwork ? 'fail' : (!network.gateway ? 'warn' : 'ok')
    items.push({
      id: 'local',
      label: '本机网络',
      status: localStatus,
      summary: !hasNetwork
        ? '未检测到可用网络接口'
        : `${network.primaryIpv4 || network.ipv6Addresses[0] || '无地址'}${network.gateway ? ` · 网关 ${network.gateway}` : ' · 未检测到默认网关'}`,
      detail: {
        primaryIpv4: network.primaryIpv4,
        gateway: network.gateway,
        gatewayDev: network.gatewayDev,
        dnsServers: network.dnsServers,
        ipv6Addresses: network.ipv6Addresses,
        lancount: network.lanInterfaces.length,
      },
    })
    if (!network.gateway) {
      items.push({
        id: 'gateway',
        label: '网关连通',
        status: 'warn',
        summary: '未检测到默认网关，无法测试',
        detail: { error: '未检测到默认网关' },
      })
    } else if (!gatewayResult || !gatewayResult.ok) {
      items.push({
        id: 'gateway',
        label: '网关连通',
        status: 'fail',
        summary: gatewayResult?.error || '网关 Ping 失败',
        detail: { target: network.gateway, error: gatewayResult?.error || '网关 Ping 失败' },
      })
    } else {
      const data = gatewayResult.data
      const allReceived = data.received > 0 && data.lossPercent === 0
      const someReceived = data.received > 0
      items.push({
        id: 'gateway',
        label: '网关连通',
        status: allReceived ? 'ok' : someReceived ? 'warn' : 'fail',
        summary: allReceived
          ? `平均 ${formatMs(data.avg)} · 丢包 0%`
          : someReceived
            ? `平均 ${formatMs(data.avg)} · 丢包 ${data.lossPercent}%`
            : '网关无响应',
        detail: {
          target: network.gateway,
          sent: data.sent,
          received: data.received,
          lossPercent: data.lossPercent,
          avg: data.avg,
          min: data.min,
          max: data.max,
          lines: data.lines,
        },
      })
    }
    items.push({
      id: 'dns',
      label: 'DNS 解析',
      status: dnsResult.ok ? 'ok' : 'fail',
      summary: dnsResult.ok
        ? `${dnsResult.domain} → ${firstAddress(dnsResult)} · ${formatMs(dnsResult.ms)}`
        : `${dnsResult.domain}：${dnsResult.error || '解析失败'}`,
      detail: { ...dnsResult, servers: network.dnsServers },
    })
    items.push({
      id: 'ipv4',
      label: 'IPv4 出口',
      status: v4.ok ? 'ok' : 'fail',
      summary: v4.ok ? `公网 ${v4.ip} · ${formatMs(v4.ms)}` : (v4.error || 'IPv4 出口探测失败'),
      detail: { ...v4 },
    })
    if (!network.ipv6Addresses.length) {
      items.push({
        id: 'ipv6',
        label: 'IPv6 出口',
        status: 'warn',
        summary: '本机未检测到可用 IPv6 地址',
        detail: { addresses: [], result: v6 },
      })
    } else if (v6.ok) {
      items.push({
        id: 'ipv6',
        label: 'IPv6 出口',
        status: 'ok',
        summary: `公网 ${v6.ip} · ${formatMs(v6.ms)}`,
        detail: { ...v6 },
      })
    } else {
      items.push({
        id: 'ipv6',
        label: 'IPv6 出口',
        status: 'warn',
        summary: `IPv6 出口不可用（${v6.error || '探测失败'}）`,
        detail: { addresses: network.ipv6Addresses, ...v6 },
      })
    }
    items.push({
      id: 'mappings',
      label: '端口映射',
      status: mappingResult.offline.length === 0 ? 'ok' : 'warn',
      summary: mappingResult.total === 0
        ? '暂无端口映射'
        : mappingResult.enabled === 0
          ? `${mappingResult.total} 个映射，均未启用`
          : mappingResult.offline.length === 0
            ? `${mappingResult.total} 个映射，${mappingResult.enabled} 个启用且在线`
            : `${mappingResult.total} 个映射，${mappingResult.online} 个在线，${mappingResult.offline.length} 个异常`,
      detail: {
        total: mappingResult.total,
        enabled: mappingResult.enabled,
        online: mappingResult.online,
        offline: mappingResult.offline,
      },
    })
    if (!state.primaryDomain) {
      items.push({
        id: 'domain',
        label: '飞牛域名',
        status: 'info',
        summary: '未设置体检域名',
        detail: { notSet: true },
      })
    } else if (domainResult) {
      const publicIpv4 = v4.ok ? v4.ip : null
      const resolvedIps = [...(domainResult.dns?.a || []), ...(domainResult.dns?.aaaa || [])]
      const matchedPublic = Boolean(publicIpv4 && resolvedIps.includes(publicIpv4))
      let status = domainResult.status
      let summary = ''
      let error = domainResult.error
      if (status === 'ok' && publicIpv4 && !matchedPublic) {
        status = 'warn'
        error = '域名解析未包含当前公网 IPv4'
      }
      if (!domainResult.dns?.ok && !domainResult.tls?.ok) {
        status = 'fail'
        error = domainResult.dns?.error || domainResult.tls?.error || '域名检查失败'
      }
      if (status === 'fail') {
        summary = `${state.primaryDomain}：${error || '检查失败'}`
      } else if (status === 'warn') {
        summary = `${state.primaryDomain}：${error || `证书剩余 ${domainResult.daysLeft ?? '—'} 天`}`
      } else {
        summary = `${state.primaryDomain} · 证书剩余 ${domainResult.daysLeft ?? '—'} 天`
      }
      items.push({
        id: 'domain',
        label: '飞牛域名',
        status,
        summary,
        detail: {
          domain: state.primaryDomain,
          matchedPublic,
          publicIpv4,
          dns: domainResult.dns,
          tls: domainResult.tls,
          daysLeft: domainResult.daysLeft,
          validTo: domainResult.validTo,
          error,
        },
      })
    }
    const counts = { ok: 0, warn: 0, fail: 0 }
    for (const item of items) {
      if (Object.hasOwn(counts, item.status)) counts[item.status] += 1
    }
    const status = counts.fail > 0 ? 'fail' : counts.warn > 0 ? 'warn' : 'ok'
    const lastCheck = { time: new Date(now()).toISOString(), status, summary: counts, items }
    const next = await mutate(draft => {
      draft.lastCheck = lastCheck
      return draft
    })
    return { state: next, result: lastCheck }
  }

  async function scanLan({ interface: iface } = {}) {
    const info = await net.collectNetworkInfo()
    const target = info.lanInterfaces.find(item => item.name === iface)
    if (!target) throw serviceError('请选择当前局域网网卡', 400, 'INVALID_INTERFACE')
    const data = await requestDiag('lan_scan', { interface: target.name, cidr: target.cidr }, 12000)
    return { ...data, time: new Date(now()).toISOString() }
  }

  async function sendWol({ mac } = {}) {
    const normalized = normalizeMac(mac)
    const info = await net.collectNetworkInfo()
    return net.sendWol(normalized, info.lanInterfaces)
  }

  async function addWolDevice({ name = '', mac, sendNow = false } = {}) {
    const normalizedMac = normalizeMac(mac)
    const deviceName = String(name ?? '').trim().slice(0, NETDIAG_LIMITS.maxNameLength)
    if (state.wolDevices.some(item => item.mac === normalizedMac)) {
      throw serviceError('该设备已保存', 400, 'WOL_EXISTS')
    }
    if (state.wolDevices.length >= NETDIAG_LIMITS.maxWolDevices) {
      throw serviceError(`最多保存 ${NETDIAG_LIMITS.maxWolDevices} 个唤醒设备`, 400, 'WOL_LIMIT')
    }
    const device = { id: makeId(), name: deviceName, mac: normalizedMac }
    const next = await mutate(draft => {
      draft.wolDevices.push(device)
      return draft
    })
    let sent = null
    if (sendNow === true) {
      try {
        sent = await sendWol({ mac: normalizedMac })
      } catch (error) {
        return { state: next, sent: null, error: error.message || '唤醒包发送失败' }
      }
    }
    return { state: next, sent }
  }

  async function removeWolDevice(id) {
    if (!state.wolDevices.some(item => item.id === id)) {
      throw serviceError('唤醒设备不存在', 404, 'WOL_NOT_FOUND')
    }
    const next = await mutate(draft => {
      draft.wolDevices = draft.wolDevices.filter(item => item.id !== id)
      return draft
    })
    return { state: next }
  }

  function parsePingCount(value) {
    if (value === undefined || value === null || value === '') return NETDIAG_LIMITS.defaultPingCount
    const count = Number(value)
    if (!Number.isInteger(count) || count < 1 || count > NETDIAG_LIMITS.maxPingCount) {
      throw serviceError(`Ping 次数需为 1-${NETDIAG_LIMITS.maxPingCount}`, 400, 'INVALID_COUNT')
    }
    return count
  }

  function parseMaxHops(value) {
    if (value === undefined || value === null || value === '') return NETDIAG_LIMITS.defaultMaxHops
    const hops = Number(value)
    if (!Number.isInteger(hops) || hops < 1 || hops > NETDIAG_LIMITS.maxHops) {
      throw serviceError(`Traceroute 跳数需为 1-${NETDIAG_LIMITS.maxHops}`, 400, 'INVALID_HOPS')
    }
    return hops
  }

  async function ping(body = {}) {
    const resolved = await net.resolveTarget(body.target)
    const count = parsePingCount(body.count)
    const timeoutSeconds = Math.min(15, count + 2)
    const data = await requestDiag('ping', { target: resolved.ip, count }, timeoutSeconds * 1000 + 4000)
    return { target: resolved.input, resolvedIp: resolved.ip, family: resolved.family, ...data }
  }

  async function traceroute(body = {}) {
    const resolved = await net.resolveTarget(body.target)
    const maxHops = parseMaxHops(body.maxHops)
    const timeoutMs = Math.min(35, maxHops + 4) * 1000 + 4000
    const data = await requestDiag('traceroute', { target: resolved.ip, maxHops }, timeoutMs)
    return { target: resolved.input, resolvedIp: resolved.ip, family: resolved.family, ...data }
  }

  return {
    getState,
    checkHealth,
    checkDomain,
    addDomain,
    removeDomain,
    setPrimaryDomain,
    scanLan,
    sendWol,
    addWolDevice,
    removeWolDevice,
    ping,
    traceroute,
    abort,
    get state() {
      return { busy: Boolean(activeDiag) }
    },
    getDefaultState: defaultNetdiagState,
    stateFile,
    requestFile,
    resultFile,
  }
}
