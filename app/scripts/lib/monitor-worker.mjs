import {
  accessSync,
  chmodSync,
  chownSync,
  constants as fsConstants,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import path from 'node:path'
import {
  MONITOR_LIMITS,
  SMART_DEVICE_RE,
  parseSmartctlJson,
} from './monitor.mjs'
import { spawnProcess } from './netdiag-worker.mjs'

const SMARTCTL_CANDIDATES = ['/usr/sbin/smartctl', '/usr/bin/smartctl', '/sbin/smartctl']

function smartError(message, code = 'MONITOR_ERROR') {
  const error = new Error(message)
  error.code = code
  return error
}

function sanitizeText(value, maxLength = 160) {
  return String(value ?? '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').trim().slice(0, maxLength)
}

function findExecutable(candidates) {
  for (const file of candidates) {
    try {
      accessSync(file, fsConstants.X_OK)
      return file
    } catch {}
  }
  return null
}

export function normalizeSmartRequest(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw smartError('SMART 请求格式无效')
  const id = typeof value.id === 'string' ? value.id : ''
  if (!/^[A-Za-z0-9_-]{8,64}$/.test(id)) throw smartError('SMART 请求 ID 无效')
  if (String(value.kind || '') !== 'smart_snapshot') throw smartError('不支持的监控请求类型')
  const createdAt = Number(value.createdAt)
  if (!Number.isFinite(createdAt) || createdAt <= 0) throw smartError('SMART 请求时间无效')
  if (!Array.isArray(value.devices)) throw smartError('SMART 设备列表无效')
  const devices = []
  for (const entry of value.devices) {
    const device = String(entry || '')
    if (!SMART_DEVICE_RE.test(device)) throw smartError('SMART 设备名称无效')
    if (!devices.includes(device)) devices.push(device)
  }
  if (devices.length < 1 || devices.length > MONITOR_LIMITS.smartMaxDevices) {
    throw smartError(`SMART 设备数量需为 1-${MONITOR_LIMITS.smartMaxDevices}`)
  }
  return { id, kind: 'smart_snapshot', devices, createdAt }
}

export function isStaleSmartRequest(request, now = Date.now()) {
  return !request || typeof request.createdAt !== 'number' || now - request.createdAt > MONITOR_LIMITS.smartRequestTtlMs
}

export function buildSmartctlCommand(device, binaries = {}) {
  if (!SMART_DEVICE_RE.test(device)) throw smartError('SMART 设备名称无效')
  const smartctl = binaries.smartctl || findExecutable(SMARTCTL_CANDIDATES)
  if (!smartctl) throw smartError('系统缺少 smartctl，无法读取 SMART')
  return {
    file: smartctl,
    args: ['-j', '-H', '-A', '-i', '-n', 'standby', `/dev/${device}`],
    timeoutMs: MONITOR_LIMITS.smartTimeoutMs,
  }
}

function defaultDeviceAvailable(device, blockRoot = '/sys/block', devRoot = '/dev') {
  try {
    if (!existsSync(path.join(blockRoot, device))) return false
    return statSync(path.join(devRoot, device)).isBlockDevice()
  } catch {
    return false
  }
}

export async function executeSmartRequest(request, deps = {}) {
  const spawn = deps.spawn || spawnProcess
  const deviceAvailable = deps.deviceAvailable || defaultDeviceAvailable
  const startedAt = (deps.now || Date.now)()
  const results = []
  for (const device of request.devices) {
    const elapsed = (deps.now || Date.now)() - startedAt
    const remaining = MONITOR_LIMITS.smartOverallTimeoutMs - elapsed
    if (remaining <= 0) {
      results.push({ device, state: 'error', passed: null, model: '', family: '', sizeBytes: null, rotational: null, temperatureC: null, powerOnHours: null, powerCycleCount: null, keyAttributes: {}, error: 'SMART 读取超时' })
      continue
    }
    if (!deviceAvailable(device)) {
      results.push({ device, state: 'error', passed: null, model: '', family: '', sizeBytes: null, rotational: null, temperatureC: null, powerOnHours: null, powerCycleCount: null, keyAttributes: {}, error: '磁盘设备不存在' })
      continue
    }
    let command
    try {
      command = buildSmartctlCommand(device, deps.binaries || {})
    } catch (error) {
      results.push({ device, state: 'unsupported', passed: null, model: '', family: '', sizeBytes: null, rotational: null, temperatureC: null, powerOnHours: null, powerCycleCount: null, keyAttributes: {}, error: error.message || '系统缺少 smartctl' })
      continue
    }
    const timeoutMs = Math.min(command.timeoutMs, remaining)
    const result = await spawn(command.file, command.args, { timeoutMs, maxBuffer: 512 * 1024 })
    if (result.error === 'ENOENT') {
      results.push({ device, state: 'unsupported', passed: null, model: '', family: '', sizeBytes: null, rotational: null, temperatureC: null, powerOnHours: null, powerCycleCount: null, keyAttributes: {}, error: '系统缺少 smartctl，无法读取 SMART' })
      continue
    }
    if (result.timedOut) {
      results.push({ device, state: 'error', passed: null, model: '', family: '', sizeBytes: null, rotational: null, temperatureC: null, powerOnHours: null, powerCycleCount: null, keyAttributes: {}, error: 'SMART 读取超时' })
      continue
    }
    let parsed
    try {
      parsed = JSON.parse(String(result.stdout || ''))
    } catch {
      const reason = sanitizeText(result.stderr) || (result.error ? `SMART 读取失败（${sanitizeText(result.error, 40)}）` : 'SMART 输出无法解析')
      results.push({ device, state: 'error', passed: null, model: '', family: '', sizeBytes: null, rotational: null, temperatureC: null, powerOnHours: null, powerCycleCount: null, keyAttributes: {}, error: reason })
      continue
    }
    const item = parseSmartctlJson(parsed, device)
    if (result.status !== 0 && item.state === 'ok') {
      // smartctl exit status bits can still accompany valid health data; parseSmartctlJson already handles open failures.
    }
    results.push(item)
  }
  return { devices: results }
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

export async function handleSmartRequest({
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
    request = normalizeSmartRequest(parsed)
  } catch (error) {
    if (id) {
      writeResultAtomic(resultFile, {
        id,
        ok: false,
        kind: 'smart_snapshot',
        data: null,
        error: error.message || 'SMART 请求无效',
        startedAt,
        finishedAt: now(),
      }, gid)
    }
    removeFile(requestFile)
    return true
  }
  if (isStaleSmartRequest(request, now())) {
    removeFile(requestFile)
    return false
  }
  let result
  try {
    const data = await executeSmartRequest(request, deps)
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
      error: error.message || 'SMART 读取失败',
      startedAt,
      finishedAt: now(),
    }
  }
  try {
    writeResultAtomic(resultFile, result, gid)
  } finally {
    removeFile(requestFile)
  }
  console.log(`[${new Date().toISOString()}] monitor ${request.kind} ${result.ok ? 'ok' : 'fail'} (${result.finishedAt - startedAt}ms)`)
  return true
}
