import { mkdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'

export const APPS_VIEW_MODES = Object.freeze(['card', 'list', 'compact'])
export const CARD_STYLES = Object.freeze(['auto', 'compact', 'metric'])
export const METRIC_KEYS = Object.freeze(['cpu', 'memory', 'temp', 'mappings', 'scan', 'storage', 'netdiag', 'status', 'version'])
export const UI_CATEGORIES = Object.freeze(['ai', 'tools', 'media', 'music', 'system', 'download', 'life', 'games', 'other'])
const ICON_FILE_PATTERN = /^[a-f0-9]{32}\.(png|jpg|webp)$/
const KEY_PATTERN = /^[A-Za-z0-9_.:-]{1,120}$/

export function defaultPreferences() {
  return { schemaVersion: 1, appsViewMode: 'card', sidebarCollapsed: false, apps: {} }
}

export function validatePreferences(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw Object.assign(new Error('界面设置必须是对象'), { status: 400, code: 'INVALID_PREFERENCES' })
  const out = defaultPreferences()
  if (value.schemaVersion !== undefined && value.schemaVersion !== 1) throw Object.assign(new Error('界面设置版本无效'), { status: 400, code: 'INVALID_PREFERENCES' })
  if (value.appsViewMode !== undefined) {
    if (!APPS_VIEW_MODES.includes(value.appsViewMode)) throw Object.assign(new Error('应用列表展示风格无效'), { status: 400, code: 'INVALID_PREFERENCES' })
    out.appsViewMode = value.appsViewMode
  }
  if (value.sidebarCollapsed !== undefined) {
    if (typeof value.sidebarCollapsed !== 'boolean') throw Object.assign(new Error('侧栏收起状态无效'), { status: 400, code: 'INVALID_PREFERENCES' })
    out.sidebarCollapsed = value.sidebarCollapsed
  }
  if (value.apps !== undefined) {
    if (!value.apps || typeof value.apps !== 'object' || Array.isArray(value.apps)) throw Object.assign(new Error('应用界面配置无效'), { status: 400, code: 'INVALID_PREFERENCES' })
    const entries = Object.entries(value.apps)
    if (entries.length > 400) throw Object.assign(new Error('应用界面配置数量过多'), { status: 400, code: 'INVALID_PREFERENCES' })
    for (const [key, item] of entries) {
      if (!KEY_PATTERN.test(key)) throw Object.assign(new Error('应用配置键无效'), { status: 400, code: 'INVALID_PREFERENCES' })
      if (!item || typeof item !== 'object' || Array.isArray(item)) throw Object.assign(new Error('应用配置项无效'), { status: 400, code: 'INVALID_PREFERENCES' })
      const next = {}
      for (const field of ['overview', 'menu', 'showIcon']) {
        if (item[field] !== undefined) {
          if (typeof item[field] !== 'boolean') throw Object.assign(new Error('应用显示开关无效'), { status: 400, code: 'INVALID_PREFERENCES' })
          next[field] = item[field]
        }
      }
      for (const field of ['overviewOrder', 'menuOrder']) {
        if (item[field] !== undefined) {
          if (!Number.isSafeInteger(item[field]) || item[field] < 0 || item[field] > 100000) throw Object.assign(new Error('应用排序值无效'), { status: 400, code: 'INVALID_PREFERENCES' })
          next[field] = item[field]
        }
      }
      if (item.category !== undefined) {
        if (!UI_CATEGORIES.includes(item.category)) throw Object.assign(new Error('应用二级分类无效'), { status: 400, code: 'INVALID_PREFERENCES' })
        next.category = item.category
      }
      if (item.customIcon !== undefined) {
        if (typeof item.customIcon !== 'string' || !ICON_FILE_PATTERN.test(item.customIcon)) throw Object.assign(new Error('自定义图标文件名无效'), { status: 400, code: 'INVALID_PREFERENCES' })
        next.customIcon = item.customIcon
      }
      if (item.cardStyle !== undefined) {
        if (!CARD_STYLES.includes(item.cardStyle)) throw Object.assign(new Error('卡片样式无效'), { status: 400, code: 'INVALID_PREFERENCES' })
        next.cardStyle = item.cardStyle
      }
      if (item.metrics !== undefined) {
        if (!Array.isArray(item.metrics) || item.metrics.length > METRIC_KEYS.length) throw Object.assign(new Error('快捷指标配置无效'), { status: 400, code: 'INVALID_PREFERENCES' })
        const metrics = []
        for (const metric of item.metrics) {
          if (!METRIC_KEYS.includes(metric) || metrics.includes(metric)) throw Object.assign(new Error('快捷指标无效'), { status: 400, code: 'INVALID_PREFERENCES' })
          metrics.push(metric)
        }
        next.metrics = metrics
      }
      if (Object.keys(next).length) out.apps[key] = next
    }
  }
  return out
}

export async function loadUiPreferences(file) {
  try {
    return validatePreferences(JSON.parse(await readFile(file, 'utf8')))
  } catch {
    return defaultPreferences()
  }
}

export async function saveUiPreferences(file, value) {
  const normalized = validatePreferences(value)
  await mkdir(path.dirname(file), { recursive: true, mode: 0o700 })
  await writeFile(file, `${JSON.stringify(normalized, null, 2)}\n`, { mode: 0o600 })
  return normalized
}
