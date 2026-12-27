import { createHash } from 'node:crypto'
import { inspectFpk } from './fpk.mjs'
import { isValidSemver } from './semver.mjs'

export const EXTERNAL_FPK_MAX_BYTES = 128 * 1024 * 1024
const APPNAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/

function externalError(message, status = 400, code = 'FPK_INVALID') {
  const error = new Error(message)
  error.status = status
  error.code = code
  return error
}

export function inspectExternalPackage(buffer, { platform = 'x86', maxBytes = EXTERNAL_FPK_MAX_BYTES } = {}) {
  if (!Buffer.isBuffer(buffer) || !buffer.length) throw externalError('FPK 安装包为空')
  if (buffer.length > maxBytes) throw externalError(`FPK 安装包超过大小限制（最大 ${Math.floor(maxBytes / (1024 * 1024))} MiB）`, 413, 'FPK_TOO_LARGE')
  let info
  try {
    info = inspectFpk(buffer, { maxDecompressed: 256 * 1024 * 1024, maxPackageSize: maxBytes })
  } catch (error) {
    throw externalError(error.message || 'FPK 安装包格式无效', error.status || 400, error.code || 'FKP_INVALID')
  }
  const manifest = info.manifest
  if (!manifest.appname || !APPNAME_PATTERN.test(manifest.appname)) {
    throw externalError('FPK manifest 的 appname 无效')
  }
  if (manifest.appname === 'fn-port-relay') {
    throw externalError('工具箱自身更新请使用“在线检测更新”，不支持通过本地 FPK 覆盖', 400, 'SELF_INSTALL_FORBIDDEN')
  }
  if (!manifest.version || !isValidSemver(manifest.version)) {
    throw externalError('FPK manifest 的 version 无效')
  }
  if (!manifest.platform || !['x86', 'arm'].includes(manifest.platform)) {
    throw externalError('FPK manifest 的 platform 无效或未声明')
  }
  if (manifest.platform !== platform) {
    throw externalError(`FPK 架构 ${manifest.platform} 与当前设备 ${platform} 不一致`, 400, 'FKP_PLATFORM_MISMATCH')
  }
  if (!manifest.display_name || !manifest.display_name.trim()) {
    throw externalError('FPK manifest 缺少 display_name')
  }
  const docker = info.files.some(name => /^docker\/(?:docker-)?compose\.ya?ml$/i.test(name))
  const sha256 = createHash('sha256').update(buffer).digest('hex')
  return {
    ok: true,
    appname: manifest.appname,
    version: manifest.version,
    name: manifest.display_name.trim().slice(0, 128),
    platform: manifest.platform,
    kind: docker ? 'docker' : 'native',
    docker,
    runAs: info.runAs,
    size: buffer.length,
    sha256,
    fileName: `${manifest.appname}-${manifest.version}-${sha256.slice(0, 12)}.fpk`,
  }
}
