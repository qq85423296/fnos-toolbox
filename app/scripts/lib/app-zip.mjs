import { inflateRawSync } from 'node:zlib'

const EOCD_SIGNATURE = 0x06054b50
const CENTRAL_SIGNATURE = 0x02014b50
const LOCAL_SIGNATURE = 0x04034b50
const MAX_ENTRIES = 128
const MAX_TOTAL_UNCOMPRESSED = 20 * 1024 * 1024
const MAX_ENTRY_UNCOMPRESSED = 5 * 1024 * 1024
const MAX_COMPRESSED = 5 * 1024 * 1024

function zipError(message, code = 'INVALID_ZIP') {
  const error = new Error(message)
  error.status = 400
  error.code = code
  return error
}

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

export function crc32(buffer) {
  let value = 0xffffffff
  for (const byte of buffer) value = CRC_TABLE[(value ^ byte) & 0xff] ^ (value >>> 8)
  return (value ^ 0xffffffff) >>> 0
}

function findEndOfCentralDirectory(buffer) {
  const minimum = Math.max(0, buffer.length - 65557)
  for (let offset = buffer.length - 22; offset >= minimum; offset -= 1) {
    if (buffer.readUInt32LE(offset) === EOCD_SIGNATURE) {
      const commentLength = buffer.readUInt16LE(offset + 20)
      if (offset + 22 + commentLength === buffer.length) return offset
    }
  }
  return -1
}

function validateEntryName(rawName) {
  if (!rawName || rawName.length > 240) throw zipError('压缩包内文件名无效')
  if (rawName.includes('\\') || rawName.includes('\0') || rawName.startsWith('/')) throw zipError('压缩包包含不安全路径')
  if (/^[A-Za-z]:/.test(rawName)) throw zipError('压缩包包含绝对路径')
  const isDirectory = rawName.endsWith('/')
  const name = isDirectory ? rawName.slice(0, -1) : rawName
  if (!name) throw zipError('压缩包包含空文件名')
  const segments = name.split('/')
  if (segments.some(segment => !segment || segment === '.' || segment === '..')) throw zipError('压缩包路径包含越界片段')
  return { name, isDirectory }
}

export function readZip(buffer, options = {}) {
  if (!Buffer.isBuffer(buffer)) throw zipError('压缩包内容无效')
  const maxCompressed = options.maxCompressed || MAX_COMPRESSED
  const maxEntries = options.maxEntries || MAX_ENTRIES
  const maxTotal = options.maxTotalUncompressed || MAX_TOTAL_UNCOMPRESSED
  const maxEntry = options.maxEntryUncompressed || MAX_ENTRY_UNCOMPRESSED
  if (!buffer.length || buffer.length > maxCompressed) throw zipError('压缩包大小超出限制')
  const eocd = findEndOfCentralDirectory(buffer)
  if (eocd < 0) throw zipError('压缩包缺少结束目录')
  const diskNumber = buffer.readUInt16LE(eocd + 4)
  const centralDisk = buffer.readUInt16LE(eocd + 6)
  const entriesOnDisk = buffer.readUInt16LE(eocd + 8)
  const totalEntries = buffer.readUInt16LE(eocd + 10)
  const centralSize = buffer.readUInt32LE(eocd + 12)
  const centralOffset = buffer.readUInt32LE(eocd + 16)
  if (diskNumber !== 0 || centralDisk !== 0 || entriesOnDisk !== totalEntries) throw zipError('不支持分卷压缩包')
  if (totalEntries < 1 || totalEntries > maxEntries) throw zipError('压缩包文件数量超出限制')
  if (totalEntries === 0xffff || centralSize === 0xffffffff || centralOffset === 0xffffffff) throw zipError('不支持 ZIP64 压缩包')
  if (centralOffset + centralSize > eocd) throw zipError('压缩包中央目录损坏')
  const files = new Map()
  const seen = new Set()
  let cursor = centralOffset
  let totalUncompressed = 0
  for (let index = 0; index < totalEntries; index += 1) {
    if (cursor + 46 > eocd || buffer.readUInt32LE(cursor) !== CENTRAL_SIGNATURE) throw zipError('压缩包中央目录项损坏')
    const flags = buffer.readUInt16LE(cursor + 8)
    const method = buffer.readUInt16LE(cursor + 10)
    const crc = buffer.readUInt32LE(cursor + 16)
    const compressedSize = buffer.readUInt32LE(cursor + 20)
    const uncompressedSize = buffer.readUInt32LE(cursor + 24)
    const nameLength = buffer.readUInt16LE(cursor + 28)
    const extraLength = buffer.readUInt16LE(cursor + 30)
    const commentLength = buffer.readUInt16LE(cursor + 32)
    const localOffset = buffer.readUInt32LE(cursor + 42)
    const centralEnd = cursor + 46 + nameLength + extraLength + commentLength
    if (centralEnd > centralOffset + centralSize) throw zipError('压缩包中央目录越界')
    if (flags & 0x1) throw zipError('压缩包包含加密文件')
    if (![0, 8].includes(method)) throw zipError('压缩包使用了不支持的压缩方式')
    if (compressedSize === 0xffffffff || uncompressedSize === 0xffffffff || localOffset === 0xffffffff) throw zipError('不支持 ZIP64 压缩包')
    if (compressedSize > maxCompressed) throw zipError('压缩包条目压缩大小超出限制')
    const rawName = buffer.subarray(cursor + 46, cursor + 46 + nameLength).toString('utf8')
    const { name, isDirectory } = validateEntryName(rawName)
    const normalized = name.toLowerCase()
    if (seen.has(normalized)) throw zipError('压缩包包含重复文件')
    seen.add(normalized)
    cursor = centralEnd
    if (isDirectory) continue
    if (uncompressedSize > maxEntry) throw zipError('压缩包条目解压大小超出限制')
    totalUncompressed += uncompressedSize
    if (totalUncompressed > maxTotal) throw zipError('压缩包解压总大小超出限制')
    if (localOffset + 30 > buffer.length || buffer.readUInt32LE(localOffset) !== LOCAL_SIGNATURE) throw zipError('压缩包本地文件头损坏')
    const localFlags = buffer.readUInt16LE(localOffset + 6)
    if (localFlags & 0x1) throw zipError('压缩包包含加密文件')
    const localNameLength = buffer.readUInt16LE(localOffset + 26)
    const localExtraLength = buffer.readUInt16LE(localOffset + 28)
    const dataStart = localOffset + 30 + localNameLength + localExtraLength
    const dataEnd = dataStart + compressedSize
    if (dataEnd > buffer.length) throw zipError('压缩包条目数据越界')
    const localName = buffer.subarray(localOffset + 30, localOffset + 30 + localNameLength).toString('utf8')
    if (localName !== rawName) throw zipError('压缩包本地文件名不一致')
    const compressed = buffer.subarray(dataStart, dataEnd)
    let data
    try {
      data = method === 0
        ? Buffer.from(compressed)
        : inflateRawSync(compressed, { maxOutputLength: Math.max(1, uncompressedSize) })
    } catch {
      throw zipError('压缩包解压失败')
    }
    if (data.length !== uncompressedSize) throw zipError('压缩包文件大小与目录不一致')
    if (crc32(data) !== crc) throw zipError('压缩包文件校验和不匹配')
    files.set(name, data)
  }
  return files
}
