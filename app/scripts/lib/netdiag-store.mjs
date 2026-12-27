import { randomUUID } from 'node:crypto'
import { chmod, mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { NETDIAG_LIMITS, normalizeMac, validateHostname } from './netdiag.mjs'

export function defaultNetdiagState() {
  return {
    version: 1,
    primaryDomain: null,
    lastCheck: null,
    watchedDomains: [],
    wolDevices: [],
  }
}

function sanitizeLastCheck(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  if (!Array.isArray(value.items)) return null
  const items = value.items.slice(0, 20).map(item => ({
    id: String(item?.id || '').slice(0, 40),
    label: String(item?.label || '').slice(0, 60),
    status: ['ok', 'warn', 'fail', 'info'].includes(item?.status) ? item.status : 'warn',
    summary: String(item?.summary || '').slice(0, 240),
    detail: item?.detail && typeof item.detail === 'object' ? item.detail : {},
  }))
  return {
    time: typeof value.time === 'string' ? value.time.slice(0, 40) : null,
    status: ['ok', 'warn', 'fail'].includes(value.status) ? value.status : 'warn',
    summary: {
      ok: Number.isFinite(Number(value.summary?.ok)) ? Number(value.summary.ok) : 0,
      warn: Number.isFinite(Number(value.summary?.warn)) ? Number(value.summary.warn) : 0,
      fail: Number.isFinite(Number(value.summary?.fail)) ? Number(value.summary.fail) : 0,
    },
    items,
  }
}

function sanitizeDomainResult(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  return {
    time: typeof value.time === 'string' ? value.time.slice(0, 40) : null,
    status: ['ok', 'warn', 'fail'].includes(value.status) ? value.status : 'warn',
    daysLeft: Number.isFinite(Number(value.daysLeft)) ? Number(value.daysLeft) : null,
    validTo: typeof value.validTo === 'string' ? value.validTo.slice(0, 40) : null,
    error: value.error ? String(value.error).slice(0, 240) : null,
  }
}

export function normalizeNetdiagState(parsed) {
  const state = defaultNetdiagState()
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return state
  if (parsed.primaryDomain !== undefined && parsed.primaryDomain !== null) {
    try {
      state.primaryDomain = validateHostname(parsed.primaryDomain)
    } catch {
      state.primaryDomain = null
    }
  }
  state.lastCheck = sanitizeLastCheck(parsed.lastCheck)
  if (Array.isArray(parsed.watchedDomains)) {
    const seen = new Set()
    for (const entry of parsed.watchedDomains) {
      if (state.watchedDomains.length >= NETDIAG_LIMITS.maxWatchedDomains) break
      let domain
      try {
        domain = validateHostname(entry?.domain)
      } catch {
        continue
      }
      if (seen.has(domain)) continue
      seen.add(domain)
      state.watchedDomains.push({
        domain,
        addedAt: Number.isFinite(Number(entry?.addedAt)) ? Number(entry.addedAt) : Date.now(),
        lastCheck: sanitizeDomainResult(entry?.lastCheck),
      })
    }
  }
  if (Array.isArray(parsed.wolDevices)) {
    const seen = new Set()
    for (const entry of parsed.wolDevices) {
      if (state.wolDevices.length >= NETDIAG_LIMITS.maxWolDevices) break
      let mac
      try {
        mac = normalizeMac(entry?.mac)
      } catch {
        continue
      }
      if (seen.has(mac)) continue
      seen.add(mac)
      const id = typeof entry?.id === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(entry.id) ? entry.id : randomUUID()
      state.wolDevices.push({
        id,
        name: typeof entry?.name === 'string' ? entry.name.trim().slice(0, NETDIAG_LIMITS.maxNameLength) : '',
        mac,
      })
    }
  }
  if (state.primaryDomain && !state.watchedDomains.some(item => item.domain === state.primaryDomain)) {
    state.primaryDomain = null
  }
  return state
}

export async function loadNetdiagFile(file) {
  try {
    const parsed = JSON.parse(await readFile(file, 'utf8'))
    return normalizeNetdiagState(parsed)
  } catch {
    return defaultNetdiagState()
  }
}

let temporaryCounter = 0
export async function writeNetdiagFile(file, state) {
  await mkdir(path.dirname(file), { recursive: true, mode: 0o700 })
  const temporary = `${file}.${process.pid}.${++temporaryCounter}.tmp`
  try {
    await writeFile(temporary, `${JSON.stringify(state, null, 2)}\n`, { mode: 0o600 })
    await rename(temporary, file)
    await chmod(file, 0o600).catch(() => {})
  } catch (error) {
    await unlink(temporary).catch(() => {})
    throw error
  }
}

export function snapshotNetdiagState(state) {
  return structuredClone(state)
}
