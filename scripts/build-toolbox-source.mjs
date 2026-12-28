#!/usr/bin/env node
import { createHash, createPrivateKey, createPublicKey, sign } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { crc32 } from '../app/scripts/lib/app-zip.mjs'
import { validateAppManifest, validateExternalRelease, validateIndex, validateView } from '../app/scripts/lib/app-spec.mjs'
import { inspectExternalPackage } from '../app/scripts/lib/external-fpk.mjs'
import { compareSemver, isValidSemver } from '../app/scripts/lib/semver.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

function parseArgs(argv) {
  const args = {}
  for (let i = 0; i < argv.length; i += 1) {
    const item = argv[i]
    if (!item.startsWith('--')) continue
    const key = item.slice(2)
    args[key] = argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[++i] : true
  }
  return args
}

function sha256(buffer) {
  return createHash('sha256').update(buffer).digest('hex')
}

function createStoreZip(entries) {
  const locals = []
  const centrals = []
  let offset = 0
  for (const [name, raw] of entries) {
    const data = Buffer.isBuffer(raw) ? raw : Buffer.from(raw)
    const nameBuf = Buffer.from(name, 'utf8')
    const checksum = crc32(data)
    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(20, 4)
    local.writeUInt16LE(0x0800, 6)
    local.writeUInt16LE(0, 8)
    local.writeUInt16LE(0, 10)
    local.writeUInt16LE(0, 12)
    local.writeUInt32LE(checksum, 14)
    local.writeUInt32LE(data.length, 18)
    local.writeUInt32LE(data.length, 22)
    local.writeUInt16LE(nameBuf.length, 26)
    local.writeUInt16LE(0, 28)
    const central = Buffer.alloc(46)
    central.writeUInt32LE(0x02014b50, 0)
    central.writeUInt16LE(0x031e, 4)
    central.writeUInt16LE(20, 6)
    central.writeUInt16LE(0x0800, 8)
    central.writeUInt16LE(0, 10)
    central.writeUInt16LE(0, 12)
    central.writeUInt16LE(0, 14)
    central.writeUInt32LE(checksum, 16)
    central.writeUInt32LE(data.length, 20)
    central.writeUInt32LE(data.length, 24)
    central.writeUInt16LE(nameBuf.length, 28)
    central.writeUInt16LE(0, 30)
    central.writeUInt16LE(0, 32)
    central.writeUInt16LE(0, 34)
    central.writeUInt16LE(0, 36)
    central.writeUInt32LE(0, 38)
    central.writeUInt32LE(offset, 42)
    locals.push(local, nameBuf, data)
    centrals.push(central, nameBuf)
    offset += local.length + nameBuf.length + data.length
  }
  const centralBuf = Buffer.concat(centrals)
  const eocd = Buffer.alloc(22)
  eocd.writeUInt32LE(0x06054b50, 0)
  eocd.writeUInt16LE(0, 4)
  eocd.writeUInt16LE(0, 6)
  eocd.writeUInt16LE(entries.length, 8)
  eocd.writeUInt16LE(entries.length, 10)
  eocd.writeUInt32LE(centralBuf.length, 12)
  eocd.writeUInt32LE(offset, 16)
  eocd.writeUInt16LE(0, 20)
  return Buffer.concat([...locals, centralBuf, eocd])
}

function signEnvelope(privateKey, keyId, data) {
  return `${JSON.stringify({
    algorithm: 'ed25519',
    keyId,
    signature: sign(null, data, privateKey).toString('base64'),
  }, null, 2)}\n`
}

function writeAtomic(file, data) {
  mkdirSync(path.dirname(file), { recursive: true })
  writeFileSync(file, data)
}

const args = parseArgs(process.argv.slice(2))
const sourceDir = path.resolve(ROOT, args['source-dir'] || 'toolbox-src')
const outDir = path.resolve(ROOT, args['out-dir'] || 'toolbox')
const keyFile = args.key || process.env.TOOLBOX_SOURCE_KEY_FILE
if (!keyFile) {
  console.error('Missing --key or TOOLBOX_SOURCE_KEY_FILE (private Ed25519 key, not stored in repo)')
  process.exit(2)
}
const sequence = Number(args.sequence)
if (!Number.isSafeInteger(sequence) || sequence < 1) {
  console.error('Missing or invalid --sequence')
  process.exit(2)
}
const issuedAt = args['issued-at'] || new Date(Date.now() - 60_000).toISOString()
const expiresAt = args['expires-at'] || new Date(Date.now() + 30 * 24 * 3600_000).toISOString()
const releasedAt = args['released-at'] || issuedAt
if (Number.isNaN(Date.parse(issuedAt)) || Number.isNaN(Date.parse(expiresAt)) || Date.parse(expiresAt) <= Date.parse(issuedAt)) {
  console.error('Invalid issued-at/expires-at')
  process.exit(2)
}

const sourceFile = path.join(outDir, 'source.json')
if (!existsSync(sourceFile)) {
  console.error(`source.json not found: ${sourceFile}`)
  process.exit(2)
}
const source = JSON.parse(readFileSync(sourceFile, 'utf8'))
const signingKey = source.signingKeys?.[0]
if (!signingKey || signingKey.algorithm !== 'ed25519') {
  console.error('source.json must contain an ed25519 signing key')
  process.exit(2)
}
const privateKey = createPrivateKey(readFileSync(keyFile, 'utf8'))
const derivedPublic = createPublicKey(privateKey).export({ type: 'spki', format: 'pem' }).toString().trim()
if (derivedPublic !== signingKey.publicKey.trim()) {
  console.error('Private key does not match source.json public key')
  process.exit(2)
}
const keyId = signingKey.keyId

const releasesRoot = path.join(sourceDir, 'releases')
if (!existsSync(releasesRoot)) {
  console.error(`releases directory not found: ${releasesRoot}`)
  process.exit(2)
}
const byApp = new Map()
for (const appId of readdirSync(releasesRoot, { withFileTypes: true }).filter(item => item.isDirectory()).map(item => item.name)) {
  const versions = readdirSync(path.join(releasesRoot, appId), { withFileTypes: true })
    .filter(item => item.isDirectory() && isValidSemver(item.name))
    .map(item => item.name)
  if (!versions.length) continue
  versions.sort(compareSemver)
  const version = versions[versions.length - 1]
  byApp.set(appId, version)
}

const existingIndexPath = path.join(outDir, 'index.json')
if (existsSync(existingIndexPath)) {
  try {
    const existing = JSON.parse(readFileSync(existingIndexPath, 'utf8'))
    if (Number.isSafeInteger(existing.sequence) && sequence <= existing.sequence) {
      console.error(`Sequence ${sequence} must be greater than existing sequence ${existing.sequence}`)
      process.exit(2)
    }
  } catch (error) {
    if (error?.message?.startsWith?.('Sequence')) throw error
  }
}

const entries = []
const defaultLicense = existsSync(path.join(sourceDir, 'LICENSE')) ? readFileSync(path.join(sourceDir, 'LICENSE')) : null
for (const [appId, version] of [...byApp.entries()].sort(([a], [b]) => a.localeCompare(b))) {
  const releaseDir = path.join(releasesRoot, appId, version)
  const externalFile = path.join(releaseDir, 'external.json')
  if (existsSync(externalFile)) {
    const template = JSON.parse(readFileSync(externalFile, 'utf8'))
    const publisherId = template.publisherId || appId.split('.').slice(0, -1).join('.')
    if (!publisherId || !appId.startsWith(`${publisherId}.`)) {
      console.error(`External publisherId mismatch for ${appId}@${version}`)
      process.exit(2)
    }
    if (!Array.isArray(template.artifacts) || !template.artifacts.length) {
      console.error(`Missing artifacts in external.json for ${appId}@${version}`)
      process.exit(2)
    }
    const artifacts = []
    for (const item of template.artifacts) {
      if (!item || typeof item.platform !== 'string' || typeof item.path !== 'string') {
        console.error(`Invalid external artifact entry for ${appId}@${version}`)
        process.exit(2)
      }
      const sourcePath = path.join(releaseDir, item.path)
      if (!existsSync(sourcePath)) {
        console.error(`Missing external FPK artifact ${item.path} for ${appId}@${version}`)
        process.exit(2)
      }
      const buffer = readFileSync(sourcePath)
      let info
      try {
        info = inspectExternalPackage(buffer, { platform: item.platform === 'arm' ? 'arm' : 'x86' })
      } catch (error) {
        console.error(`Invalid external FPK ${item.path}: ${error.message}`)
        process.exit(2)
      }
      if (info.appname !== template.appname || info.version !== version || info.name !== template.displayName || info.kind !== template.kind || info.runAs !== template.privilege) {
        console.error(`External FPK metadata mismatch for ${appId}@${version}: ${info.appname}@${info.version} ${info.kind}/${info.runAs} ${info.name}`)
        process.exit(2)
      }
      if (item.platform !== 'any' && info.platform !== item.platform) {
        console.error(`External FPK platform mismatch for ${appId}@${version}: ${info.platform} != ${item.platform}`)
        process.exit(2)
      }
      artifacts.push({
        platform: item.platform,
        path: item.path,
        size: buffer.length,
        sha256: sha256(buffer),
        buffer,
      })
    }
    const notes = Array.isArray(template.notes) && template.notes.length ? template.notes : [`${template.displayName} ${version}`]
    const release = {
      id: appId,
      publisherId,
      publisherKeyId: keyId,
      type: 'external',
      channel: 'stable',
      version,
      releasedAt,
      notes,
      category: template.category,
      appname: template.appname,
      displayName: template.displayName,
      kind: template.kind,
      privilege: template.privilege,
      artifacts: artifacts.map(({ platform, path: artifactPath, size, sha256: digest }) => ({
        platform,
        path: artifactPath,
        size,
        sha256: digest,
      })),
    }
    validateExternalRelease(release, {
      id: appId,
      publisherId,
      publisherKeyId: keyId,
      type: 'external',
      version,
      channel: 'stable',
      category: template.category,
      appname: template.appname,
      kind: template.kind,
      privilege: template.privilege,
    })
    const releaseBytes = Buffer.from(`${JSON.stringify(release, null, 2)}\n`)
    const releasePath = `releases/${appId}/${version}`
    const outputDir = path.join(outDir, releasePath)
    for (const item of artifacts) {
      writeAtomic(path.join(outputDir, item.path), item.buffer)
    }
    writeAtomic(path.join(outputDir, 'release.json'), releaseBytes)
    writeAtomic(path.join(outputDir, 'release.json.sig'), signEnvelope(privateKey, keyId, releaseBytes))
    entries.push({
      id: appId,
      publisherId,
      publisherKeyId: keyId,
      name: template.name,
      summary: template.summary,
      category: template.category,
      type: 'external',
      appname: template.appname,
      kind: template.kind,
      privilege: template.privilege,
      version,
      channel: 'stable',
      release: `${releasePath}/release.json`,
      releaseSha256: sha256(releaseBytes),
    })
    continue
  }
  const appBytes = readFileSync(path.join(releaseDir, 'app.json'))
  const viewBytes = readFileSync(path.join(releaseDir, 'view.json'))
  const manifest = validateAppManifest(JSON.parse(appBytes.toString('utf8')))
  if (manifest.id !== appId || manifest.version !== version) {
    console.error(`Manifest mismatch for ${appId}@${version}`)
    process.exit(2)
  }
  const view = validateView(JSON.parse(viewBytes.toString('utf8')), manifest)
  const licensePath = path.join(releaseDir, 'LICENSE')
  const license = existsSync(licensePath) ? readFileSync(licensePath) : defaultLicense
  if (!license || !license.length) {
    console.error(`Missing LICENSE for ${appId}@${version}`)
    process.exit(2)
  }
  const zipEntries = [['app.json', appBytes], ['view.json', viewBytes], ['LICENSE', license]]
  if (manifest.menu?.icon === 'icon.png') {
    const iconPath = path.join(releaseDir, 'icon.png')
    if (!existsSync(iconPath)) {
      console.error(`Missing icon.png for ${appId}@${version}`)
      process.exit(2)
    }
    zipEntries.push(['icon.png', readFileSync(iconPath)])
  }
  const zipBytes = createStoreZip(zipEntries)
  const notesPath = path.join(releaseDir, 'notes.json')
  const notes = existsSync(notesPath) ? JSON.parse(readFileSync(notesPath, 'utf8')) : [`${manifest.name} ${version}`]
  if (!Array.isArray(notes) || !notes.length || notes.some(note => typeof note !== 'string')) {
    console.error(`Invalid notes.json for ${appId}@${version}`)
    process.exit(2)
  }
  const release = {
    id: appId,
    publisherId: manifest.publisherId,
    publisherKeyId: keyId,
    type: 'declarative',
    channel: 'stable',
    version,
    releasedAt,
    notes,
    manifestSha256: sha256(appBytes),
    artifacts: [{ platform: 'any', path: 'app.zip', size: zipBytes.length, sha256: sha256(zipBytes) }],
  }
  const releaseBytes = Buffer.from(`${JSON.stringify(release, null, 2)}\n`)
  const releasePath = `releases/${appId}/${version}`
  const outputDir = path.join(outDir, releasePath)
  writeAtomic(path.join(outputDir, 'app.zip'), zipBytes)
  writeAtomic(path.join(outputDir, 'release.json'), releaseBytes)
  writeAtomic(path.join(outputDir, 'release.json.sig'), signEnvelope(privateKey, keyId, releaseBytes))
  entries.push({
    id: appId,
    publisherId: manifest.publisherId,
    publisherKeyId: keyId,
    name: manifest.name,
    summary: manifest.summary,
    category: manifest.category,
    type: 'declarative',
    version,
    channel: 'stable',
    release: `${releasePath}/release.json`,
    releaseSha256: sha256(releaseBytes),
  })
}
if (!entries.length) {
  console.error('No declarative releases found')
  process.exit(2)
}

const index = {
  schemaVersion: 1,
  sourceId: source.sourceId,
  sequence,
  issuedAt,
  expiresAt,
  entries,
  revocations: [],
}
const validated = validateIndex(index, { keys: source.signingKeys, sourceId: source.sourceId })
const indexBytes = Buffer.from(`${JSON.stringify(validated, null, 2)}\n`)
// Re-serialize validated form for deterministic signature (keep entry order).
const canonical = Buffer.from(`${JSON.stringify(index, null, 2)}\n`)
writeAtomic(path.join(outDir, 'index.json'), canonical)
writeAtomic(path.join(outDir, 'index.json.sig'), signEnvelope(privateKey, keyId, canonical))
console.log(JSON.stringify({
  ok: true,
  sequence,
  issuedAt,
  expiresAt,
  entries: entries.map(item => `${item.id}@${item.version}`),
  indexSha256: sha256(canonical),
  sourceFingerprint: sha256(readFileSync(sourceFile)),
}, null, 2))
