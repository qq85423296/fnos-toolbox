import { createHash, generateKeyPairSync, sign } from 'node:crypto'

const CRC_TABLE = (() => {
  const table = new Uint32Array(256)
  for (let index = 0; index < 256; index += 1) {
    let value = index
    for (let bit = 0; bit < 8; bit += 1) {
      value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1
    }
    table[index] = value >>> 0
  }
  return table
})()

function crc32(buffer) {
  let value = 0xffffffff
  for (const byte of buffer) value = CRC_TABLE[(value ^ byte) & 0xff] ^ (value >>> 8)
  return (value ^ 0xffffffff) >>> 0
}

export function sha256(value) {
  return createHash('sha256').update(value).digest('hex')
}

export function createZip(entries) {
  const locals = []
  const centrals = []
  let offset = 0
  for (const [name, raw] of Object.entries(entries)) {
    const data = Buffer.isBuffer(raw) ? raw : Buffer.from(raw)
    const nameBuffer = Buffer.from(name, 'utf8')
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
    local.writeUInt16LE(nameBuffer.length, 26)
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
    central.writeUInt16LE(nameBuffer.length, 28)
    central.writeUInt16LE(0, 30)
    central.writeUInt16LE(0, 32)
    central.writeUInt16LE(0, 34)
    central.writeUInt16LE(0, 36)
    central.writeUInt32LE(0, 38)
    central.writeUInt32LE(offset, 42)
    locals.push(local, nameBuffer, data)
    centrals.push(central, nameBuffer)
    offset += local.length + nameBuffer.length + data.length
  }
  const centralBuffer = Buffer.concat(centrals)
  const eocd = Buffer.alloc(22)
  eocd.writeUInt32LE(0x06054b50, 0)
  eocd.writeUInt16LE(0, 4)
  eocd.writeUInt16LE(0, 6)
  eocd.writeUInt16LE(Object.keys(entries).length, 8)
  eocd.writeUInt16LE(Object.keys(entries).length, 10)
  eocd.writeUInt32LE(centralBuffer.length, 12)
  eocd.writeUInt32LE(offset, 16)
  eocd.writeUInt16LE(0, 20)
  return Buffer.concat([...locals, centralBuffer, eocd])
}

export function makeKeyPair() {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519')
  return {
    publicKeyPem: publicKey.export({ type: 'spki', format: 'pem' }).toString(),
    sign(data) {
      return sign(null, Buffer.isBuffer(data) ? data : Buffer.from(data), privateKey)
    },
  }
}

export function signEnvelope(keyPair, keyId, data) {
  return JSON.stringify({
    algorithm: 'ed25519',
    keyId,
    signature: keyPair.sign(data).toString('base64'),
  })
}

export function makeToolboxFixture(options = {}) {
  const now = options.now ?? Date.parse('2026-12-27T00:00:00Z')
  const keyPair = options.keyPair || makeKeyPair()
  const keyId = options.keyId || 'example-key-1'
  const owner = options.owner || 'example'
  const repo = options.repo || 'tools'
  const branch = options.branch || 'main'
  const dir = options.dir ?? 'toolbox'
  const platform = options.platform || 'github'
  const version = options.version || '1.0.0'
  const id = options.id || 'org.example.memory'
  const publisherId = options.publisherId || 'org.example'
  const sourceId = options.sourceId || 'org.example.tools'
  const name = options.name || '内存仪表'
  const sequence = options.sequence ?? 1
  const issuedAt = options.issuedAt || new Date(now - 60_000).toISOString()
  const expiresAt = options.expiresAt || new Date(now + 7 * 24 * 3600_000).toISOString()
  const appBytes = Buffer.from(JSON.stringify({
    schemaVersion: 1,
    id,
    publisherId,
    name,
    summary: options.summary || '打开时读取一次本机内存使用率',
    category: options.appCategory || 'system',
    version,
    type: 'declarative',
    license: 'MIT',
    compatibility: {
      shell: options.shellRange || '>=1.0.0 <2.0.0',
      api: 1,
      platforms: ['any'],
    },
    menu: { title: options.menuTitle || name, category: options.category || 'system' },
    entry: 'view.json',
    permissions: options.permissions || [
      { capability: 'metrics.memory.read', reason: '显示内存占用百分比' },
    ],
    runtime: { mode: 'onOpen', background: false },
    data: { schemaVersion: 1, retention: 'ask' },
    requires: [],
    optional: [],
  }, null, 2))
  const viewBytes = Buffer.from(JSON.stringify({
    schemaVersion: 1,
    title: options.viewTitle || name,
    actions: options.actions || [
      { id: 'snapshot', trigger: 'open', capability: 'metrics.memory.read' },
    ],
    blocks: options.blocks || [
      { type: 'gauge', label: '内存使用率', value: 'snapshot.usedPercent', unit: '%' },
      { type: 'stat', label: '采样时间', value: 'snapshot.sampledAt' },
      { type: 'button', label: '刷新', action: 'snapshot' },
      { type: 'text', text: '本页面由工具箱壳按 JSON 声明安全渲染。' },
    ],
  }, null, 2))
  const licenseBytes = Buffer.from('MIT License\n\nCopyright (c) 2026 Example\n')
  const zip = createZip({
    'app.json': appBytes,
    'view.json': viewBytes,
    LICENSE: licenseBytes,
    ...(options.iconPng ? { 'icon.png': options.iconPng } : {}),
  })
  const zipBytes = options.artifactBytes || zip
  const release = {
    id,
    publisherId,
    publisherKeyId: keyId,
    type: 'declarative',
    channel: options.channel || 'stable',
    version,
    releasedAt: new Date(now - 60_000).toISOString(),
    notes: options.notes || ['新增只读内存仪表'],
    manifestSha256: options.manifestSha256 || sha256(appBytes),
    artifacts: [
      {
        platform: 'any',
        path: 'app.zip',
        size: options.artifactSize ?? zipBytes.length,
        sha256: options.artifactSha256 || sha256(zipBytes),
      },
    ],
  }
  const releaseBytes = Buffer.from(JSON.stringify(release, null, 2))
  const releasePath = `releases/${id}/${version}/release.json`
  const index = {
    schemaVersion: 1,
    sourceId,
    sequence,
    issuedAt,
    expiresAt,
    entries: [
      {
        id,
        publisherId,
        publisherKeyId: keyId,
        name,
        summary: options.summary || '打开时读取一次本机内存使用率',
        category: options.appCategory || 'system',
        type: 'declarative',
        version,
        channel: options.channel || 'stable',
        release: releasePath,
        releaseSha256: options.releaseSha256 || sha256(releaseBytes),
      },
    ],
    revocations: options.revocations || [],
  }
  const source = {
    schemaVersion: 1,
    sourceId,
    name: options.sourceName || '示例应用源',
    signingKeys: [
      {
        keyId,
        algorithm: 'ed25519',
        publicKey: options.publicKeyPem || keyPair.publicKeyPem,
      },
    ],
    mirrors: [],
  }
  const files = new Map()
  const rawBase = platform === 'github'
    ? `https://raw.githubusercontent.com/${owner}/${repo}/${branch}${dir ? `/${dir}` : ''}`
    : `https://gitee.com/${owner}/${repo}/raw/${branch}${dir ? `/${dir}` : ''}`
  function set(relative, value) {
    files.set(`${rawBase}/${relative}`, Buffer.isBuffer(value) ? value : Buffer.from(value))
  }
  set('source.json', JSON.stringify(source, null, 2))
  set('index.json', JSON.stringify(index, null, 2))
  set('index.json.sig', options.indexSignature || signEnvelope(keyPair, keyId, Buffer.from(JSON.stringify(index, null, 2))))
  set(releasePath, releaseBytes)
  set(`${releasePath}.sig`, options.releaseSignature || signEnvelope(keyPair, keyId, releaseBytes))
  set(`releases/${id}/${version}/app.zip`, zipBytes)
  const apiUrl = platform === 'github'
    ? `https://api.github.com/repos/${owner}/${repo}`
    : `https://gitee.com/api/v5/repos/${owner}/${repo}`
  const responses = new Map(files)
  responses.set(apiUrl, Buffer.from(JSON.stringify({ default_branch: branch })))
  const calls = []
  async function fetchImpl(url, init = {}) {
    calls.push(String(url))
    const body = responses.get(String(url))
    if (!body) {
      return new Response(JSON.stringify({ error: 'not found' }), {
        status: 404,
        headers: { 'content-type': 'application/json' },
      })
    }
    if (init.method && init.method !== 'GET') {
      return new Response('method not allowed', { status: 405 })
    }
    return new Response(body, {
      status: 200,
      headers: {
        'content-type': String(url).endsWith('.json') || String(url).endsWith('.sig') ? 'application/json' : 'application/octet-stream',
        'content-length': String(body.length),
      },
    })
  }
  return {
    keyPair,
    keyId,
    source,
    index,
    release,
    appBytes,
    viewBytes,
    zipBytes,
    files,
    responses,
    calls,
    fetchImpl,
    url: `https://${platform === 'github' ? 'github.com' : 'gitee.com'}/${owner}/${repo}`,
    rawBase,
    releasePath,
    set,
    setJson(relative, value) {
      const text = JSON.stringify(value, null, 2)
      set(relative, text)
      return Buffer.from(text)
    },
  }
}
