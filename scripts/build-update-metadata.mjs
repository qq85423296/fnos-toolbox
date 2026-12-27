#!/usr/bin/env node
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { verifyUpdatePackage } from '../app/scripts/lib/fpk.mjs'
import { validateUpdateMetadata } from '../app/scripts/lib/version-check.mjs'
import { compareSemver, isValidSemver } from '../app/scripts/lib/semver.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
function parseArgs(argv) {
  const result = { note: [] }
  for (let i = 0; i < argv.length; i += 1) {
    const item = argv[i]
    if (!item.startsWith('--')) continue
    const key = item.slice(2)
    const value = argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[++i] : true
    if (key === 'note') result.note.push(value)
    else result[key] = value
  }
  return result
}
const args = parseArgs(process.argv.slice(2))
const standardVersion = args['standard-version']
const advancedVersion = args['advanced-version']
if (!isValidSemver(standardVersion) || !isValidSemver(advancedVersion)) {
  console.error('Need valid --standard-version and --advanced-version')
  process.exit(2)
}
const standardFile = args['standard-file']
const advancedFile = args['advanced-file']
if (!standardFile || !advancedFile) {
  console.error('Need --standard-file and --advanced-file')
  process.exit(2)
}
const sha256 = buffer => createHash('sha256').update(buffer).digest('hex')
const releasedAt = args['released-at'] || new Date().toISOString()
const notes = args.note.length ? args.note : [
  '标准版/高级版分离：标准版以普通包用户运行，高级版保留受控 root 采集与降权 Web',
  '实现在线更新下载、SHA-256/FPK 结构校验与飞牛应用中心安装确认',
  '新增 CPU 负载、卷容量看板、网络吞吐等签名声明式在线应用',
  '侧栏滚动条改为深色，融入侧栏主题',
]
const packagesDir = path.join(ROOT, 'update/packages')
mkdirSync(packagesDir, { recursive: true })
function prepare(file, version, edition) {
  const data = readFileSync(file)
  verifyUpdatePackage(data, { edition, version, platform: 'x86' })
  const filename = `fn-port-relay-${version}-${edition}-x86.fpk`
  copyFileSync(file, path.join(packagesDir, filename))
  return {
    edition,
    version,
    platform: 'x86',
    appname: 'fn-port-relay',
    privilege: edition === 'advanced' ? 'root' : 'package',
    url: `https://raw.githubusercontent.com/qq85423296/fnos-toolbox/main/update/packages/${filename}`,
    gitee: `https://gitee.com/zhpjuyun/fnos-toolbox/raw/main/update/packages/${filename}`,
    size: data.length,
    sha256: sha256(data),
  }
}
const standardPkg = prepare(standardFile, standardVersion, 'standard')
const advancedPkg = prepare(advancedFile, advancedVersion, 'advanced')
const topVersion = compareSemver(standardVersion, advancedVersion) >= 0 ? standardVersion : advancedVersion
const metadata = {
  schemaVersion: 2,
  version: topVersion,
  releasedAt,
  notes,
  changelogUrl: 'https://github.com/qq85423296/fnos-toolbox/blob/main/CHANGELOG.md',
  releaseUrl: 'https://github.com/qq85423296/fnos-toolbox/releases',
  installSupported: true,
  editions: {
    standard: {
      version: standardVersion,
      available: true,
      notes: [
        '标准版以专用包用户 fn-port-relay 运行，不启动 root 采集进程',
        '支持应用壳、应用列表、签名声明式在线应用、端口映射与基础系统监控',
        '网络诊断 ICMP/局域网扫描、端口扫描、存储空间分析、硬盘 SMART 需要高级版',
      ],
    },
    advanced: {
      version: advancedVersion,
      available: true,
      notes: [
        '启用 root 受控采集进程：端口扫描、存储空间分析、硬盘 SMART、Ping/Traceroute/局域网扫描',
        'Web 管理服务继续以专用包用户 fn-port-relay 运行，不直接以 root 处理页面请求',
        '升级通过飞牛应用中心安装同应用 ID 的更新包，保留应用、映射、设置与已安装应用数据',
        '第三方声明式应用不继承高级版权限；跨版本类型切换需管理员明确确认',
      ],
    },
  },
  packages: { x86: standardPkg, 'root-x86': advancedPkg },
}
validateUpdateMetadata(metadata)
writeFileSync(path.join(ROOT, 'update/latest.json'), `${JSON.stringify(metadata, null, 2)}\n`)
console.log(JSON.stringify({ ok: true, version: topVersion, standard: standardPkg, advanced: advancedPkg }, null, 2))
