// Strict static asset whitelist shared by the server and offline tests.
// Only these exact paths are ever served from app/ui.
export const STATIC_FILES = Object.freeze([
  'index.html',
  'app.js',
  'apps.js',
  'style.css',
  'tools/netdiag.js',
  'tools/monitor.js',
  'tools/storage.js',
  'images/icon_64.png',
  'images/icon_256.png',
  'images/service-default.svg',
  'vendor/trimapp.js',
])

const STATIC_SET = new Set(STATIC_FILES)

export const STATIC_MIME = Object.freeze({
  html: 'text/html; charset=utf-8',
  js: 'text/javascript; charset=utf-8',
  css: 'text/css; charset=utf-8',
  png: 'image/png',
  svg: 'image/svg+xml',
})

export const STATIC_CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self'",
  "img-src 'self' data:",
  "frame-src https:",
  "frame-ancestors 'self'",
].join('; ')

export function isStaticFile(name) {
  return typeof name === 'string' && STATIC_SET.has(name)
}

export function staticNameForPath(pathname) {
  if (typeof pathname !== 'string') return null
  if (pathname === '/') return 'index.html'
  if (!pathname.startsWith('/')) return null
  const name = pathname.slice(1)
  return STATIC_SET.has(name) ? name : null
}

export function staticMime(name) {
  if (typeof name !== 'string') return 'application/octet-stream'
  const extension = name.split('.').pop()
  return STATIC_MIME[extension] || 'application/octet-stream'
}

export function staticCacheControl(name) {
  if (['index.html', 'app.js', 'apps.js', 'style.css'].includes(name)) return 'no-cache'
  if (typeof name === 'string' && name.startsWith('tools/')) return 'no-cache'
  return 'public, max-age=3600'
}
