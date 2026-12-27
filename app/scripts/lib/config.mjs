import { mkdir, open, readFile, rename, stat, unlink } from 'node:fs/promises'
import path from 'node:path'

export class PortStore {
  constructor(file) {
    this.file = file
    this.items = new Map()
  }

  async init() {
    await mkdir(path.dirname(this.file), { recursive: true, mode: 0o700 })
    let value
    try {
      value = JSON.parse(await readFile(this.file, 'utf8'))
    } catch (error) {
      if (error.code !== 'ENOENT') throw error
    }
    if (value !== undefined) {
      if (!Array.isArray(value)) throw new Error('端口配置必须是数组')
      for (const item of value) this.items.set(item.port, normalizePort(item))
    }
    return this
  }

  list() {
    return [...this.items.values()].sort((a, b) => a.port - b.port)
  }

  get(port) {
    return this.items.get(Number(port)) || null
  }

  async put(input) {
    const item = normalizePort(input)
    if (this.items.has(item.port) && input?.replace !== true) {
      const error = new Error('该端口已存在')
      error.code = 'PORT_EXISTS'
      throw error
    }
    const before = this.items.get(item.port)
    this.items.set(item.port, item)
    try {
      await this.save()
    } catch (error) {
      if (before) this.items.set(item.port, before)
      else this.items.delete(item.port)
      throw error
    }
    return item
  }

  async remove(port) {
    const key = Number(port)
    const before = this.items.get(key)
    if (!before) return false
    this.items.delete(key)
    try {
      await this.save()
    } catch (error) {
      this.items.set(key, before)
      throw error
    }
    return true
  }

  async update(port, input) {
    const key = Number(port)
    const before = this.items.get(key)
    if (!before) return null
    const item = normalizePort({ ...before, ...input, port: input?.port === undefined ? before.port : input.port })
    if (item.port !== key && this.items.has(item.port)) {
      const error = new Error('该端口已存在')
      error.code = 'PORT_EXISTS'
      error.status = 409
      throw error
    }
    this.items.delete(key)
    this.items.set(item.port, item)
    try {
      await this.save()
    } catch (error) {
      this.items.delete(item.port)
      this.items.set(key, before)
      throw error
    }
    return item
  }

  async save() {
    const directory = path.dirname(this.file)
    const temporary = `${this.file}.${process.pid}.tmp`
    const handle = await open(temporary, 'wx', 0o600)
    try {
      await handle.writeFile(`${JSON.stringify(this.list(), null, 2)}\n`)
      await handle.sync()
      // Some NAS mounts ignore the creation mode and report 0700. Try to
      // normalize it, then accept any owner-only mode without group/other
      // access instead of failing a legitimate save.
      await handle.chmod(0o600).catch(() => {})
      await handle.close()
      await rename(temporary, this.file)
      const info = await stat(this.file)
      if (!isOwnerOnlyMode(info.mode)) throw new Error('端口配置文件权限不安全')
    } catch (error) {
      await handle.close().catch(() => {})
      await unlink(temporary).catch(() => {})
      throw error
    }
  }
}

export function isOwnerOnlyMode(mode) {
  const bits = Number(mode) & 0o777
  return (bits & 0o077) === 0 && (bits & 0o600) === 0o600
}

export function normalizePort(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('端口配置必须是对象')
  const port = Number(input.port)
  if (!Number.isSafeInteger(port) || port < 1 || port > 65535) throw new Error('端口必须是 1–65535 的整数')
  if ([5666, 5667].includes(port)) throw new Error('不能代理飞牛桌面自身端口，避免循环转发')
  const name = String(input.name || `端口 ${port}`).trim()
  if (!name || name.length > 80 || /[\u0000-\u001f\u007f]/.test(name)) throw new Error('名称必须为 1–80 个非控制字符')
  const protocol = input.protocol === undefined ? 'http' : input.protocol
  if (!['http', 'https'].includes(protocol)) throw new Error('协议只能是 http 或 https')
  return {
    port,
    name,
    protocol,
    tlsInsecure: protocol === 'https' && input.tlsInsecure === true,
    enabled: input.enabled !== false,
  }
}
