const SEMVER_PATTERN = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z.-]+))?(?:\+([0-9A-Za-z.-]+))?$/

export function parseSemver(value) {
  if (typeof value !== 'string') return null
  const match = value.trim().match(SEMVER_PATTERN)
  if (!match) return null
  const prerelease = match[4] ? match[4].split('.').map(part => (/^\d+$/.test(part) ? Number(part) : part)) : []
  if (prerelease.some(part => part === '')) return null
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    prerelease,
    build: match[5] || '',
    raw: value.trim(),
  }
}

export function isValidSemver(value) {
  return Boolean(parseSemver(value))
}

export function compareSemver(left, right) {
  const a = typeof left === 'string' ? parseSemver(left) : left
  const b = typeof right === 'string' ? parseSemver(right) : right
  if (!a || !b) throw new Error('无法比较无效的语义化版本')
  for (const key of ['major', 'minor', 'patch']) {
    if (a[key] !== b[key]) return a[key] > b[key] ? 1 : -1
  }
  if (!a.prerelease.length && !b.prerelease.length) return 0
  if (!a.prerelease.length) return 1
  if (!b.prerelease.length) return -1
  const length = Math.max(a.prerelease.length, b.prerelease.length)
  for (let index = 0; index < length; index += 1) {
    const x = a.prerelease[index]
    const y = b.prerelease[index]
    if (x === undefined) return -1
    if (y === undefined) return 1
    if (x === y) continue
    if (typeof x === 'number' && typeof y === 'number') return x > y ? 1 : -1
    if (typeof x === 'number') return -1
    if (typeof y === 'number') return 1
    return x > y ? 1 : -1
  }
  return 0
}

export function maxSemver(versions) {
  let best = null
  for (const value of versions) {
    if (!isValidSemver(value)) continue
    if (!best || compareSemver(value, best) > 0) best = value
  }
  return best
}

export function satisfiesRange(version, range) {
  const parsed = typeof version === 'string' ? parseSemver(version) : version
  if (!parsed || typeof range !== 'string') return false
  const tokens = range.trim().split(/\s+/).filter(Boolean)
  if (!tokens.length || tokens.length > 6) return false
  for (const token of tokens) {
    const match = token.match(/^(>=|<=|>|<|=)?(.+)$/)
    if (!match) return false
    const operator = match[1] || '='
    const target = parseSemver(match[2])
    if (!target) return false
    const order = compareSemver(parsed, target)
    if (operator === '=' && order !== 0) return false
    if (operator === '>' && order <= 0) return false
    if (operator === '>=' && order < 0) return false
    if (operator === '<' && order >= 0) return false
    if (operator === '<=' && order > 0) return false
  }
  return true
}

export function isPrerelease(version) {
  const parsed = typeof version === 'string' ? parseSemver(version) : version
  return Boolean(parsed?.prerelease.length)
}
