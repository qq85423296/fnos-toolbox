import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { analyzeDirectoryFast } from '../app/scripts/lib/storage-fast-scan.mjs'

async function makeTree(base, files) {
  for (const [relative, content] of Object.entries(files)) {
    const target = path.join(base, relative)
    await mkdir(path.dirname(target), { recursive: true })
    await writeFile(target, content)
  }
}

test('快速扫描线程：目录树、文件/目录计数、占用空间与进度回调', async t => {
  const base = await mkdtemp(path.join(os.tmpdir(), 'storage-fast-'))
  t.after(() => rm(base, { recursive: true, force: true }))
  const root = path.join(base, 'share')
  await mkdir(root, { recursive: true })
  await makeTree(root, {
    'a.mp4': 'a'.repeat(5000),
    'b.txt': 'b'.repeat(100),
    'dir1/c.mkv': 'c'.repeat(3000),
    'dir1/sub/d.jpg': 'd'.repeat(700),
    'dir2/e.zip': 'e'.repeat(1200),
    'dir2/sub/f.log': 'f'.repeat(40),
  })
  const progress = []
  const result = await analyzeDirectoryFast('/fs/1000/qa/share', root, {
    onProgress: event => progress.push(event),
  })
  assert.equal(result.version, 2)
  assert.equal(result.cancelled, false)
  assert.equal(result.path, '/fs/1000/qa/share')
  assert.equal(result.fileCount, 6)
  assert.equal(result.dirCount, 4)
  assert.equal(result.totalBytes, 5000 + 100 + 3000 + 700 + 1200 + 40)
  assert.ok(result.allocatedBytes >= result.totalBytes)
  assert.equal(result.tree.bytes, result.totalBytes)
  assert.equal(result.tree.files, 6)
  assert.equal(result.tree.children[0].name, 'dir1')
  assert.equal(result.tree.children[0].bytes, 3700)
  assert.equal(result.tree.children[0].allocatedBytes >= 3700, true)
  assert.equal(result.tree.children[0].directTop[0].name, 'c.mkv')
  assert.equal(result.tree.children[0].directTop[0].allocatedBytes > 0, true)
  assert.equal(result.tree.directTop[0].name, 'a.mp4')
  assert.equal(result.tree.dominantType, 'video')
  assert.equal(result.children.length, 2)
  assert.equal(result.children[0].allocatedBytes >= result.children[0].bytes, true)
  assert.ok(progress.length >= 1)
  assert.equal(progress[0].currentPath, '/fs/1000/qa/share')
  assert.ok(Array.isArray(result.typeSummary) && result.typeSummary.length >= 3)
})

test('快速扫描线程：取消与超时返回部分结果，不读取文件内容', async t => {
  const base = await mkdtemp(path.join(os.tmpdir(), 'storage-fast-cancel-'))
  t.after(() => rm(base, { recursive: true, force: true }))
  const root = path.join(base, 'share')
  await mkdir(root, { recursive: true })
  await makeTree(root, { 'a.bin': 'x'.repeat(100) })
  const cancelled = await analyzeDirectoryFast('/fs/1000/qa/share', root, { isCancelled: () => true })
  assert.equal(cancelled.cancelled, true)
  assert.equal(cancelled.truncated, true)
  assert.ok(cancelled.warnings.some(item => item.includes('取消')))
  const timed = await analyzeDirectoryFast('/fs/1000/qa/share', root, { deadline: Date.now() - 1 })
  assert.equal(timed.truncated, true)
  assert.ok(timed.warnings.some(item => item.includes('超时')))
  assert.equal(timed.tree.bytes, 0)
})
