import http from 'node:http'
import https from 'node:https'
import { forwardResponse } from './rewrite.mjs'

const HOP_BY_HOP = new Set([
  'connection', 'keep-alive', 'proxy-authenticate', 'proxy-authorization',
  'te', 'trailer', 'transfer-encoding',
])

function forwardHeaders(req, port, websocket = false) {
  const headers = { ...req.headers }
  if (!websocket) {
    for (const key of HOP_BY_HOP) delete headers[key]
  }
  const forwardedFor = [req.socket.remoteAddress, req.headers['x-forwarded-for']].filter(Boolean).join(', ')
  if (forwardedFor) headers['x-forwarded-for'] = forwardedFor
  else delete headers['x-forwarded-for']
  headers['x-forwarded-proto'] = req.headers['x-forwarded-proto'] || 'http'
  headers['x-forwarded-host'] = req.headers.host || `127.0.0.1:${port}`
  if (!websocket) headers['accept-encoding'] = 'identity'
  return headers
}

function normalizeOrigin(headers, target) {
  const value = headers.origin
  if (!value || value === 'null') return
  try {
    const origin = new URL(value)
    // Keep the original host so CSRF host comparison still applies. Only the
    // transport changes when the public HTTPS proxy reaches a local HTTP app.
    if (['http:', 'https:'].includes(origin.protocol) && headers.host) {
      // URL.host omits default ports while the HTTP Host header may include
      // them. Rebuild from the received Host instead of requiring string
      // equality between two different serializations of the same origin.
      headers.origin = `${target.protocol}://${headers.host}`
    }
  } catch {
    // Leave malformed origins for the target application's own rejection.
  }
}

export function proxyHttp(req, res, port, target, prefix) {
  const transport = target.protocol === 'https' ? https : http
  const headers = forwardHeaders(req, port)
  normalizeOrigin(headers, target)
  const options = {
    hostname: '127.0.0.1',
    port,
    method: req.method,
    path: req.url,
    headers,
    agent: false,
    timeout: 60_000,
    ...(target.protocol === 'https' ? { rejectUnauthorized: !target.tlsInsecure } : {}),
  }
  const upstream = transport.request(options, (upstreamResponse) => {
    forwardResponse(req, res, upstreamResponse, prefix)
  })
  upstream.on('timeout', () => upstream.destroy(new Error('UPSTREAM_TIMEOUT')))
  upstream.on('error', (error) => {
    if (res.headersSent) {
      res.destroy(error)
      return
    }
    res.writeHead(error.code === 'UPSTREAM_TIMEOUT' || error.code === 'ETIMEDOUT' ? 504 : 502, {
      'content-type': 'text/plain; charset=utf-8',
      'cache-control': 'no-store',
    })
    res.end(error.code === 'UPSTREAM_TIMEOUT' || error.code === 'ETIMEDOUT'
      ? '上游服务响应超时。'
      : '无法连接本机目标端口。请检查端口是否已启动并允许本机访问。')
  })
  req.pipe(upstream)
}

export function proxyUpgrade(req, socket, head, port, target) {
  const transport = target.protocol === 'https' ? https : http
  const headers = forwardHeaders(req, port, true)
  normalizeOrigin(headers, target)
  const upstream = transport.request({
    hostname: '127.0.0.1',
    port,
    method: req.method,
    path: req.url,
    headers,
    agent: false,
    timeout: 60_000,
    ...(target.protocol === 'https' ? { rejectUnauthorized: !target.tlsInsecure } : {}),
  })
  upstream.on('upgrade', (upstreamResponse, upstreamSocket, upstreamHead) => {
    // Node's `head` is empty on many upgrade responses, so forward a valid
    // status line and headers rather than relying on raw response bytes.
    const lines = [`${upstreamResponse.httpVersion} ${upstreamResponse.statusCode} ${upstreamResponse.statusMessage}`]
    for (let index = 0; index < upstreamResponse.rawHeaders.length; index += 2) {
      lines.push(`${upstreamResponse.rawHeaders[index]}: ${upstreamResponse.rawHeaders[index + 1]}`)
    }
    socket.write(`${lines.join('\r\n')}\r\n\r\n`)
    upstreamSocket.pipe(socket)
    socket.pipe(upstreamSocket)
    const close = () => {
      upstreamSocket.destroy()
      socket.destroy()
    }
    upstreamSocket.on('error', close)
    socket.on('error', close)
    upstreamSocket.on('close', close)
    socket.on('close', close)
  })
  upstream.on('response', (upstreamResponse) => {
    socket.end(`HTTP/${upstreamResponse.httpVersion} ${upstreamResponse.statusCode}\r\n\r\n`)
    upstreamResponse.resume()
  })
  upstream.on('timeout', () => upstream.destroy(new Error('UPSTREAM_TIMEOUT')))
  upstream.on('error', () => socket.destroy())
  upstream.end()
}
