import { createHash, randomUUID } from 'node:crypto'
import { chmod, mkdir, readdir, rename, unlink, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fetchBuffer, ALLOWED_REMOTE_HOSTS } from './http-fetch.mjs'
import { compareSemver } from './semver.mjs'
import { verifyUpdatePackage } from './fpk.mjs'
import { editionCapabilities, packageKeyFor, resolveEdition } from './edition.mjs'

function installerError(message, status = 400, code = 'UPDATE_PREPARE_FAILED') {
  const error = new Error(message)
  error.status = status
  error.code = code
  return error
}

export function resolveUpdateTarget(metadata, {
  targetEdition,
  currentVersion,
  currentEdition,
  platform = 'x86',
} = {}) {
  if (!metadata) throw installerError('尚未取得更新元数据', 409, 'UPDATE_METADATA_MISSING')
  if (!['standard', 'advanced'].includes(targetEdition)) {
    throw installerError('目标版本类型无效', 400, 'INVALID_EDITION')
  }
  const editionInfo = metadata.editions?.[targetEdition]
  if (!editionInfo) throw installerError(`更新源没有${targetEdition === 'standard' ? '标准版' : '高级版'}`, 409, 'EDITION_UNAVAILABLE')
  if (editionInfo.available === false) {
    throw installerError(`更新源暂不提供${targetEdition === 'standard' ? '标准版' : '高级版'}`, 409, 'EDITION_UNAVAILABLE')
  }
  const version = editionInfo.version || metadata.version
  const packageKey = packageKeyFor(targetEdition, platform)
  const pkg = metadata.packages?.[packageKey]
  if (!pkg || !pkg.sha256 || !pkg.size || (!pkg.url && !pkg.gitee)) {
    throw installerError(`更新源没有当前架构（${platform}）的${targetEdition === 'standard' ? '标准版' : '高级版'}安装包`, 409, 'PACKAGE_UNAVAILABLE')
  }
  if (pkg.version && pkg.version !== version) {
    throw installerError('更新包版本与版本信息不一致', 502, 'UPDATE_METADATA_INVALID')
  }
  if (pkg.manifestVersion && pkg.manifestVersion !== version) {
    throw installerError('更新包 manifest 版本与版本信息不一致', 502, 'UPDATE_METADATA_INVALID')
  }
  if (pkg.platform && pkg.platform !== platform && !(targetEdition === 'standard' && pkg.platform === 'all')) {
    throw installerError('更新包架构与当前设备不一致', 502, 'UPDATE_METADATA_INVALID')
  }
  if (pkg.edition && pkg.edition !== targetEdition) {
    throw installerError('更新包版本类型与目标不一致', 502, 'UPDATE_METADATA_INVALID')
  }
  const expectedPrivilege = targetEdition === 'advanced' ? 'root' : 'package'
  if (pkg.privilege && pkg.privilege !== expectedPrivilege) {
    throw installerError('更新包权限声明与版本类型不一致', 502, 'UPDATE_METADATA_INVALID')
  }
  const comparison = compareSemver(version, currentVersion)
  if (targetEdition === currentEdition) {
    if (comparison <= 0) throw installerError('当前版本类型已是最新版本', 409, 'UP_TO_DATE')
  } else if (comparison < 0) {
    throw installerError('飞牛应用中心不支持降级安装，请先确认目标版本号', 409, 'DOWNGRADE_UNSUPPORTED')
  }
  return {
    targetEdition,
    version,
    packageKey,
    package: pkg,
    appname: pkg.appname || 'fn-port-relay',
  }
}

export async function stageUpdatePackage({
  metadata,
  targetEdition,
  currentVersion,
  currentEdition,
  platform = 'x86',
  fetchImpl = globalThis.fetch,
  timeoutMs = 60000,
  appDir,
  now = () => Date.now(),
} = {}) {
  if (!appDir) throw installerError('更新包目录不可用', 500, 'UPDATE_DIR_UNAVAILABLE')
  const target = resolveUpdateTarget(metadata, { targetEdition, currentVersion, currentEdition, platform })
  const urls = []
  for (const candidate of [target.package.url, target.package.gitee]) {
    if (candidate && !urls.includes(candidate)) urls.push(candidate)
  }
  let lastFetchError = null
  let body = null
  let sourceUrl = ''
  for (const url of urls) {
    try {
      const response = await fetchBuffer(url, {
        fetchImpl,
        timeoutMs,
        maxBytes: target.package.size,
        allowedHosts: ALLOWED_REMOTE_HOSTS,
        accept: 'application/octet-stream',
      })
      if (response.body.length !== target.package.size) {
        throw installerError(`更新包大小不符（期望 ${target.package.size}，实际 ${response.body.length}）`, 502, 'PACKAGE_SIZE_MISMATCH')
      }
      body = response.body
      sourceUrl = response.url || url
      break
    } catch (error) {
      if (String(error?.code || '').startsWith('PACKAGE_')) throw error
      if (error?.code === 'RESPONSE_TOO_LARGE') {
        throw installerError('更新包大小超过元数据声明，已拒绝', 502, 'PACKAGE_SIZE_MISMATCH')
      }
      lastFetchError = error
    }
  }
  if (!body) {
    throw installerError(`下载更新包失败：${lastFetchError?.message || '网络错误'}`, 502, 'UPDATE_DOWNLOAD_FAILED')
  }
  const digest = createHash('sha256').update(body).digest('hex')
  if (digest !== target.package.sha256) {
    throw installerError('更新包 SHA-256 校验失败', 502, 'PACKAGE_DIGEST_MISMATCH')
  }
  const verified = verifyUpdatePackage(body, {
    edition: targetEdition,
    version: target.version,
    platform: target.package.platform === 'all' ? 'all' : platform,
    expectedSha256: target.package.sha256,
    expectedSize: target.package.size,
    appname: target.appname,
  })
  if (verified.runAs !== (targetEdition === 'advanced' ? 'root' : 'package')) {
    throw installerError('更新包权限校验失败', 502, 'PACKAGE_PRIVILEGE_MISMATCH')
  }
  const updateDir = path.join(appDir, 'updates')
  await mkdir(updateDir, { recursive: true, mode: 0o700 })
  await chmod(updateDir, 0o700).catch(() => {})
  const fileName = `fn-port-relay-${target.version}-${targetEdition}-${platform}.fpk`
  const finalPath = path.join(updateDir, fileName)
  const temporary = `${finalPath}.${randomUUID()}.tmp`
  try {
    await writeFile(temporary, body, { mode: 0o600 })
    await rename(temporary, finalPath)
    await chmod(finalPath, 0o600).catch(() => {})
  } catch (error) {
    await unlink(temporary).catch(() => {})
    throw installerError(`保存更新包失败：${error.message || error}`, 500, 'UPDATE_SAVE_FAILED')
  }
  for (const name of await readdir(updateDir).catch(() => [])) {
    if (name === fileName || !name.endsWith('.fpk')) continue
    await unlink(path.join(updateDir, name)).catch(() => {})
  }
  return {
    ok: true,
    path: finalPath,
    fileName,
    version: target.version,
    edition: targetEdition,
    platform,
    size: body.length,
    sha256: digest,
    appname: verified.manifest.appname,
    manifestVersion: verified.manifest.version,
    runAs: verified.runAs,
    sourceUrl,
    preparedAt: new Date(now()).toISOString(),
  }
}
