import os from 'node:os'
import net from 'node:net'

const VIRTUAL_INTERFACE = /^(lo|docker|br-|veth|virbr|vmnet|tailscale|wg|zt|tun|tap|kube|podman)/i
const LAN_INTERFACE = /^(en|eth|wlan|wl|bond|usb)/i

export function isPrivateIPv4(value) {
  if (!net.isIPv4(value)) return false
  const [a, b] = value.split('.').map(Number)
  return a === 10
    || (a === 172 && b >= 16 && b <= 31)
    || (a === 192 && b === 168)
    || (a === 169 && b === 254)
}

export function pickLanIPv4(interfaces = os.networkInterfaces()) {
  const candidates = []
  for (const [name, addresses] of Object.entries(interfaces || {})) {
    for (const address of addresses || []) {
      if (address.internal) continue
      if (address.family !== 'IPv4' && address.family !== 4) continue
      if (!isPrivateIPv4(address.address)) continue
      const score = LAN_INTERFACE.test(name) ? 3 : VIRTUAL_INTERFACE.test(name) ? 0 : 2
      candidates.push({ name, ip: address.address, score })
    }
  }
  candidates.sort((left, right) => right.score - left.score || left.name.localeCompare(right.name))
  return candidates[0]?.ip || null
}

export function parseOrigin(value) {
  try {
    const url = new URL(String(value))
    return ['http:', 'https:'].includes(url.protocol) ? url.origin : null
  } catch {
    return null
  }
}

export function requestOrigin(req, fallback) {
  try {
    const protocol = String(req.headers['x-forwarded-proto'] || 'http').split(',')[0].trim().toLowerCase()
    if (!['http', 'https'].includes(protocol)) return fallback
    const host = String(req.headers['x-forwarded-host'] || req.headers.host || '').split(',')[0].trim()
    if (!host) return fallback
    return new URL(`${protocol}://${host}`).origin
  } catch {
    return fallback
  }
}

export function formatHost(value) {
  const host = String(value || '127.0.0.1')
  return net.isIPv6(host) ? `[${host}]` : host
}

export function lanAddressContext({ env = process.env, interfaces = os.networkInterfaces(), req } = {}) {
  const configuredOrigin = parseOrigin(env.PORT_RELAY_LAN_ORIGIN)
  const configuredIp = isPrivateIPv4(String(env.PORT_RELAY_LAN_IP || '')) ? env.PORT_RELAY_LAN_IP : null
  const detectedIp = configuredIp || pickLanIPv4(interfaces)

  let requestHost = null
  try {
    const host = String(req?.headers?.['x-forwarded-host'] || req?.headers?.host || '').split(',')[0].trim()
    if (host) requestHost = new URL(`http://${host}`).hostname
  } catch {
    requestHost = null
  }

  const ip = detectedIp || requestHost || '127.0.0.1'
  const lanOrigin = configuredOrigin || `http://${formatHost(detectedIp || requestHost || '127.0.0.1')}:5666`
  return { ip, lanOrigin }
}
