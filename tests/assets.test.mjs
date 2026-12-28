import assert from 'node:assert/strict'
import test from 'node:test'
import { access } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  STATIC_CSP,
  STATIC_FILES,
  isStaticFile,
  staticCacheControl,
  staticMime,
  staticNameForPath,
} from '../app/scripts/lib/assets.mjs'

const root = fileURLToPath(new URL('..', import.meta.url))
const uiRoot = path.join(root, 'app', 'ui')

test('静态资源白名单只包含当前工具箱所需文件', async () => {
  assert.deepEqual([...STATIC_FILES], [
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
  for (const name of STATIC_FILES) {
    await access(path.join(uiRoot, name))
    assert.equal(isStaticFile(name), true)
  }
  for (const removed of [
    'tools.css',
    'lib/bookmarks.js',
    'tools/bookmarks.js',
    'vendor/pica.mjs',
    'vendor/marked.esm.js',
    'vendor/js-base64.mjs',
  ]) {
    assert.equal(isStaticFile(removed), false)
    assert.equal(staticNameForPath(`/${removed}`), null)
  }
  assert.equal(staticNameForPath('/'), 'index.html')
  assert.equal(staticNameForPath('/../manifest'), null)
  assert.equal(staticNameForPath('/lib/../manifest'), null)
})

test('静态资源 MIME、缓存和 CSP 符合预期', () => {
  assert.equal(staticMime('app.js'), 'text/javascript; charset=utf-8')
  assert.equal(staticMime('style.css'), 'text/css; charset=utf-8')
  assert.equal(staticMime('images/icon_64.png'), 'image/png')
  assert.equal(staticMime('images/service-default.svg'), 'image/svg+xml')
  assert.equal(staticMime('unknown.bin'), 'application/octet-stream')
  assert.equal(staticCacheControl('index.html'), 'no-cache')
  assert.equal(staticCacheControl('app.js'), 'no-cache')
  assert.equal(staticCacheControl('apps.js'), 'no-cache')
  assert.equal(staticCacheControl('style.css'), 'no-cache')
  assert.equal(staticCacheControl('vendor/trimapp.js'), 'public, max-age=3600')
  assert.match(STATIC_CSP, /default-src 'self'/)
  assert.match(STATIC_CSP, /script-src 'self'/)
  assert.match(STATIC_CSP, /img-src 'self' data:/)
  assert.equal(staticCacheControl('tools/storage.js'), 'no-cache')
  assert.equal(staticCacheControl('tools/netdiag.js'), 'no-cache')
  assert.ok(!STATIC_CSP.includes('unsafe-inline'))
  assert.ok(!STATIC_CSP.includes('blob:'))
})
