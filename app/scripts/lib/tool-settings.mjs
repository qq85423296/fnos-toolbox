import { chmod, mkdir, rename, unlink, writeFile } from 'node:fs/promises'
import path from 'node:path'

export const TOOL_IDS = Object.freeze([
  'mappings',
  'scan',
  'netdiag',
  'monitor',
  'storage',
])

export const TOOL_SCHEMA_VERSION = 4
const TOOL_ID_SET = new Set(TOOL_IDS)
let temporaryCounter = 0

function settingsError(message, code) {
  const error = new Error(message)
  error.status = 400
  error.code = code
  return error
}

export function defaultEnabledTools() {
  return [...TOOL_IDS]
}

export function isToolId(value) {
  return typeof value === 'string' && TOOL_ID_SET.has(value)
}

export function validateEnabledTools(value) {
  if (!Array.isArray(value)) {
    throw settingsError('enabledTools 必须是工具 ID 数组。', 'INVALID_ENABLED_TOOLS')
  }
  const seen = new Set()
  for (const id of value) {
    if (!isToolId(id)) {
      throw settingsError('enabledTools 包含非法工具 ID。', 'INVALID_ENABLED_TOOL')
    }
    if (seen.has(id)) {
      throw settingsError('enabledTools 不能包含重复工具 ID。', 'DUPLICATE_ENABLED_TOOL')
    }
    seen.add(id)
  }
  return TOOL_IDS.filter(id => seen.has(id))
}

export function validateSettingsPatch(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw settingsError('设置内容必须是对象。', 'INVALID_SETTINGS')
  }
  const patch = {}
  if (Object.hasOwn(body, 'portOpenMode')) {
    if (!['ip', 'domain'].includes(body.portOpenMode)) {
      throw settingsError('点击端口默认打开方式只能是 ip 或 domain。', 'INVALID_PORT_OPEN_MODE')
    }
    patch.portOpenMode = body.portOpenMode
  }
  if (Object.hasOwn(body, 'enabledTools')) {
    patch.enabledTools = validateEnabledTools(body.enabledTools)
  }
  return patch
}

export function applySettingsPatch(current, body) {
  const patch = validateSettingsPatch(body)
  const base = current && typeof current === 'object' && !Array.isArray(current) ? current : {}
  const next = { ...base }
  if (Object.hasOwn(patch, 'portOpenMode')) next.portOpenMode = patch.portOpenMode
  else if (!['ip', 'domain'].includes(next.portOpenMode)) next.portOpenMode = 'domain'
  if (Object.hasOwn(patch, 'enabledTools')) next.enabledTools = patch.enabledTools
  else if (Array.isArray(base.enabledTools)) {
    try {
      next.enabledTools = validateEnabledTools(base.enabledTools)
    } catch {
      next.enabledTools = defaultEnabledTools()
    }
  } else next.enabledTools = defaultEnabledTools()
  next.toolSchema = TOOL_SCHEMA_VERSION
  return next
}

export function settingsFromFile(parsed) {
  const result = {
    portOpenMode: 'domain',
    enabledTools: defaultEnabledTools(),
    toolSchema: TOOL_SCHEMA_VERSION,
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return result
  if (parsed.portOpenMode === 'ip' || parsed.portOpenMode === 'domain') {
    result.portOpenMode = parsed.portOpenMode
  }
  if (Object.hasOwn(parsed, 'enabledTools')) {
    try {
      const tools = validateEnabledTools(parsed.enabledTools)
      const schema = Number(parsed.toolSchema) || 1
      if (schema < 2 && !tools.includes('netdiag')) tools.push('netdiag')
      if (schema < 3 && !tools.includes('monitor')) tools.push('monitor')
      if (schema < 4 && !tools.includes('storage')) tools.push('storage')
      result.enabledTools = TOOL_IDS.filter(id => tools.includes(id))
    } catch {
      result.enabledTools = defaultEnabledTools()
    }
  }
  return result
}

export async function writeSettingsFile(file, value) {
  await mkdir(path.dirname(file), { recursive: true, mode: 0o700 })
  const temporary = `${file}.${process.pid}.${++temporaryCounter}.tmp`
  try {
    await writeFile(temporary, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 })
    await rename(temporary, file)
    await chmod(file, 0o600).catch(() => {})
  } catch (error) {
    await unlink(temporary).catch(() => {})
    throw error
  }
}
