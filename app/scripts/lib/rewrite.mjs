import { readFileSync } from 'node:fs'

const bridgeSource = readFileSync(new URL('./browser-bridge.js', import.meta.url), 'utf8')
const MAX_REWRITE_BYTES = 16 * 1024 * 1024

function prefixed(path, prefix) {
  if (!path || !path.startsWith('/') || path.startsWith('//')) return path
  if (path === prefix || path.startsWith(`${prefix}/`)) return path
  return `${prefix}${path}`
}

function bridgeScript(prefix) {
  return `<script>window.__FNOS_GATEWAY_CONFIG__=${JSON.stringify({ prefix, customPaths: [], eventsPath: '/health' })};${bridgeSource}</script>`
}

function rewriteInlineModules(html, prefix) {
  return html.replace(/(<script\b([^>]*)>)([\s\S]*?)(<\/script\s*>)/gi, (match, open, attributes, source, close) => {
    const type = attributes.match(/\btype\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i)
    const scriptType = type?.[1] ?? type?.[2] ?? type?.[3] ?? ''
    if (scriptType.trim().toLowerCase() !== 'module') return match
    return open + rewriteJavaScript(source, prefix) + close
  })
}

export function rewriteHtml(body, prefix) {
  let html = body.toString('utf8')
  html = html.replace(/(\b(?:src|href|action)=["'])(\/(?!\/)[^"']*)/gi, (_, attribute, path) => attribute + prefixed(path, prefix))
  html = rewriteInlineModules(html, prefix)
  const base = `<base href="${prefix}/">`
  if (/<base\b[^>]*>/i.test(html)) html = html.replace(/<base\s+href\s*=\s*["'][^"']*["'][^>]*>/i, base)
  else html = /<head\b[^>]*>/i.test(html) ? html.replace(/(<head\b[^>]*>)/i, `$1${base}`) : base + html
  const script = bridgeScript(prefix)
  return /<head\b[^>]*>/i.test(html) ? html.replace(/<head\b[^>]*>/i, head => head + script) : script + html
}

export function rewriteCss(body, prefix) {
  return body.toString('utf8').replace(/url\(\s*(["']?)(\/(?!\/)[^)"']+)\1\s*\)/gi, (_match, quote, path) => `url(${quote}${prefixed(path, prefix)}${quote})`)
}

export function rewriteJavaScript(body, prefix) {
  let source = body.toString('utf8')
  source = source.replace(/(\bfrom\s*["'])(\/(?!\/)[^"']+)/g, (_, attribute, path) => attribute + prefixed(path, prefix))
  source = source.replace(/(\bimport\s*["'])(\/(?!\/)[^"']+)/g, (_, attribute, path) => attribute + prefixed(path, prefix))
  source = source.replace(/(\bimport\s*\(\s*["'])(\/(?!\/)[^"']+)/g, (_, attribute, path) => attribute + prefixed(path, prefix))
  return source
}

export function rewriteLocation(value, prefix) {
  return typeof value === 'string' ? prefixed(value, prefix) : value
}

function textKind(headers) {
  const type = String(headers['content-type'] || '').toLowerCase()
  if (type.includes('text/html')) return 'html'
  if (type.includes('text/css')) return 'css'
  if (type.includes('javascript') || type.includes('ecmascript')) return 'js'
  return null
}

export function forwardResponse(req, res, upstreamResponse, prefix) {
  const headers = { ...upstreamResponse.headers }
  if (headers.location) headers.location = rewriteLocation(headers.location, prefix)
  const kind = textKind(headers)
  const encoding = String(headers['content-encoding'] || 'identity').toLowerCase()
  const eventStream = String(headers['content-type'] || '').toLowerCase().startsWith('text/event-stream')
  if (!kind || encoding !== 'identity' || eventStream) {
    res.writeHead(upstreamResponse.statusCode || 502, headers)
    upstreamResponse.pipe(res)
    return
  }
  const chunks = []
  let size = 0
  upstreamResponse.on('data', chunk => {
    size += chunk.length
    if (size <= MAX_REWRITE_BYTES) chunks.push(chunk)
    else upstreamResponse.destroy(new Error('REWRITE_RESPONSE_TOO_LARGE'))
  })
  upstreamResponse.on('end', () => {
    const original = Buffer.concat(chunks)
    const rewritten = kind === 'html' ? rewriteHtml(original, prefix) : kind === 'css' ? rewriteCss(original, prefix) : rewriteJavaScript(original, prefix)
    const body = Buffer.from(rewritten)
    delete headers.etag
    delete headers['content-md5']
    delete headers['transfer-encoding']
    headers['content-length'] = String(body.length)
    res.writeHead(upstreamResponse.statusCode || 502, headers)
    res.end(body)
  })
  upstreamResponse.on('error', error => {
    if (res.headersSent) res.destroy(error)
    else {
      res.writeHead(502, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' })
      res.end('上游文本响应无法安全重写。')
    }
  })
}
