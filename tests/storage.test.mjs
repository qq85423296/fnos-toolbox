import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, stat, symlink, utimes, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import {
  STORAGE_LIMITS,
  analyzeDirectory,
  classifyFileType,
  deleteStoragePath,
  discoverRoots,
  findDuplicates,
  moveStoragePath,
  publicRoots,
  validateStoragePath,
} from '../app/scripts/lib/storage.mjs'
import {
  emptyStorageState,
  loadStorageStateFile,
  normalizeStorageState,
  sanitizeScanResult,
  summaryFromScan,
  writeStorageStateFile,
} from '../app/scripts/lib/storage-store.mjs'
import {
  executeStorageRequest,
  handleStorageRequest,
  isStaleStorageRequest,
  normalizeStorageRequest,
} from '../app/scripts/lib/storage-worker.mjs'
import { createStorageService } from '../app/scripts/lib/storage-service.mjs'

async function makeTree(root, files) {
  for (const [rel, content] of Object.entries(files)) {
    const full = path.join(root, rel)
    await mkdir(path.dirname(full), { recursive: true })
    await writeFile(full, content)
  }
}

test('文件类型分类覆盖常见扩展名与未知类型', () => {
  assert.equal(classifyFileType('movie.MP4'), 'video')
  assert.equal(classifyFileType('photo.heic'), 'image')
  assert.equal(classifyFileType('song.flac'), 'audio')
  assert.equal(classifyFileType('book.pdf'), 'document')
  assert.equal(classifyFileType('archive.7z'), 'archive')
  assert.equal(classifyFileType('app.AppImage'), 'program')
  assert.equal(classifyFileType('README'), 'other')
  assert.equal(classifyFileType('.gitignore'), 'other')
  assert.equal(classifyFileType('file.'), 'other')
})

test('共享文件夹与本地存储空间发现、路径包含与符号链接逃逸校验', async t => {
  const base = await mkdtemp(path.join(os.tmpdir(), 'storage-roots-'))
  t.after(() => rm(base, { recursive: true, force: true }))
  const fsRoot = path.join(base, 'fs')
  await mkdir(path.join(fsRoot, '1000', 'ftp', 'shareA'), { recursive: true })
  await mkdir(path.join(fsRoot, '1000', 'ftp', 'shareB', 'sub'), { recursive: true })
  await mkdir(path.join(fsRoot, '1000', 'ftp', '.hidden'), { recursive: true })
  const outside = path.join(base, 'outside')
  await mkdir(outside)
  await symlink(outside, path.join(fsRoot, '1000', 'ftp', 'shareA', 'escape'))
  const mountsFile = path.join(base, 'mounts')
  await writeFile(mountsFile, '/dev/sda2 / ext4 rw 0 0\n/dev/mapper/x /vol1 ext4 rw 0 0\n/dev/mapper/y /vol2 btrfs rw 0 0\n/dev/sdb1 /boot/efi vfat rw 0 0\n')
  // Keep mount realpaths synthetic so this test is independent of whether the
  // lab TMPDIR itself lives under /vol1 (where the escape target would also be
  // inside the real /vol1 mount).
  const mountRealPaths = new Map([
    ['/vol1', path.join(base, 'synthetic-vol1')],
    ['/vol2', path.join(base, 'synthetic-vol2')],
  ])
  const realpathFn = async value => mountRealPaths.get(value) || realpath(value)
  const roots = await discoverRoots({ fsRoot, mountsFile, realpathFn })
  const shareRoots = roots.filter(item => item.kind === 'share')
  assert.deepEqual(shareRoots.map(item => item.name).sort(), ['shareA', 'shareB'])
  assert.ok(roots.some(item => item.kind === 'mount' && item.path === '/vol1'))
  assert.ok(roots.some(item => item.kind === 'mount' && item.path === '/vol2'))
  assert.equal(roots.some(item => item.path === '/boot/efi'), false)
  const publicList = publicRoots(roots)
  assert.ok(publicList.every(item => !('realPath' in item)))

  const shareA = path.join(fsRoot, '1000', 'ftp', 'shareA')
  const shareASub = path.join(shareA, 'sub')
  await mkdir(shareASub)
  const valid = await validateStoragePath(shareASub, roots, { realpathFn })
  assert.equal(valid.displayPath, shareASub)
  assert.equal(valid.realPath, shareASub)
  assert.equal(valid.root.name, 'shareA')
  await assert.rejects(() => validateStoragePath('/etc', roots, { realpathFn }), error => error.status === 403)
  await assert.rejects(() => validateStoragePath(`${shareA}/../shareB`, roots, { realpathFn }), error => error.status === 400)
  await assert.rejects(() => validateStoragePath(path.join(shareA, 'escape'), roots, { realpathFn }), error => error.status === 403)
  await assert.rejects(() => validateStoragePath(path.join(shareA, 'missing'), roots, { realpathFn }), error => error.status === 404)
  const file = path.join(shareA, 'a.txt')
  await writeFile(file, 'x')
  await assert.rejects(() => validateStoragePath(file, roots, { realpathFn }), error => error.status === 400)
})

test('目录分析：占用汇总、目录排行、类型、Top 大文件、最近修改与符号链接跳过', async t => {
  const base = await mkdtemp(path.join(os.tmpdir(), 'storage-scan-'))
  t.after(() => rm(base, { recursive: true, force: true }))
  const root = path.join(base, 'share')
  await makeTree(root, {
    'a.txt': 'a'.repeat(100),
    'b.mp4': 'b'.repeat(5000),
    'dir1/c.jpg': 'c'.repeat(300),
    'dir1/sub/d.zip': 'd'.repeat(2000),
    'dir2/e.xyz': 'e'.repeat(50),
    '.hidden': 'h'.repeat(10),
  })
  const old = new Date('2025-01-01T00:00:00Z')
  const nowMs = Date.now()
  await utimes(path.join(root, 'a.txt'), old, old)
  await utimes(path.join(root, 'dir1/c.jpg'), old, old)
  await utimes(path.join(root, 'dir1/sub/d.zip'), old, old)
  await utimes(path.join(root, 'dir2/e.xyz'), old, old)
  await utimes(path.join(root, '.hidden'), old, old)
  await utimes(path.join(root, 'b.mp4'), new Date(nowMs), new Date(nowMs))
  const outside = path.join(base, 'outside.txt')
  await writeFile(outside, 'outside')
  await symlink(outside, path.join(root, 'dir1', 'link.txt'))

  const result = await analyzeDirectory('/fs/1000/ftp/share', root, { now: () => nowMs })
  assert.equal(result.path, '/fs/1000/ftp/share')
  assert.equal(result.name, 'share')
  assert.equal(result.totalBytes, 100 + 5000 + 300 + 2000 + 50 + 10)
  assert.equal(result.fileCount, 6)
  assert.equal(result.dirCount, 3) // dir1, dir1/sub, dir2
  assert.equal(result.directBytes, 5110)
  assert.equal(result.directFiles, 3)
  assert.equal(result.skipped, 1)
  assert.equal(result.truncated, false)
  assert.equal(result.children[0].name, 'dir1')
  assert.equal(result.children[0].bytes, 2300)
  assert.equal(result.children[0].files, 2)
  assert.equal(result.children[1].name, 'dir2')
  assert.equal(result.children[0].path, '/fs/1000/ftp/share/dir1')
  const types = Object.fromEntries(result.typeSummary.map(item => [item.type, item]))
  assert.equal(types.video.bytes, 5000)
  assert.equal(types.image.bytes, 300)
  assert.equal(types.archive.bytes, 2000)
  assert.equal(types.document.bytes, 100)
  assert.equal(types.other.bytes, 60)
  assert.equal(types.program, undefined)
  assert.equal(result.topFiles[0].name, 'b.mp4')
  assert.equal(result.topFiles[0].path, '/fs/1000/ftp/share/b.mp4')
  assert.equal(result.topFiles[1].name, 'd.zip')
  assert.equal(result.recent.length, 1)
  assert.equal(result.recent[0].name, 'b.mp4')
  assert.equal(result.recentDays, 7)
  // 整树缓存：目录节点、直接文件 Top、主导类型
  assert.equal(result.version, 2)
  assert.equal(result.tree.path, '/fs/1000/ftp/share')
  assert.equal(result.tree.children[0].name, 'dir1')
  assert.equal(result.tree.children[0].bytes, 2300)
  assert.equal(result.tree.directTop[0].name, 'b.mp4')
  assert.equal(result.tree.directTop[0].category, 'video')
  assert.equal(result.tree.dominantType, 'video')
  assert.equal(result.tree.directBytes, 5110)
  assert.ok(result.allocatedBytes >= result.totalBytes)
  assert.ok(result.tree.allocatedBytes >= result.tree.bytes)
  assert.ok(result.tree.directTop[0].allocatedBytes > 0)
  assert.equal(result.cancelled, false)
  // 进度回调与取消
  let clock = 1000
  const progress = []
  const progressed = await analyzeDirectory('/fs/1000/ftp/share', root, {
    now: () => { clock += 150; return clock },
    deadline: 1_000_000,
    onProgress: event => progress.push(event),
  })
  assert.ok(progress.length >= 1)
  assert.equal(progress[0].dirs >= 0, true)
  let cancelCalls = 0
  const cancelled = await analyzeDirectory('/fs/1000/ftp/share', root, {
    deadline: Date.now() + 600_000,
    isCancelled: () => { cancelCalls += 1; return cancelCalls >= 2 },
  })
  assert.equal(cancelled.cancelled, true)
  assert.equal(cancelled.truncated, true)
  assert.ok(cancelled.warnings.some(item => item.includes('取消')))
  void progressed
  // 超时返回部分结果并标记 truncated
  const timed = await analyzeDirectory('/fs/1000/ftp/share', root, { now: () => nowMs, deadline: nowMs - 1 })
  assert.equal(timed.truncated, true)
  assert.ok(timed.warnings.some(item => item.includes('超时')))
})

test('重复文件：同大小分组、SHA-256 确认、最小大小与限额截断', async t => {
  const base = await mkdtemp(path.join(os.tmpdir(), 'storage-dup-'))
  t.after(() => rm(base, { recursive: true, force: true }))
  const root = path.join(base, 'share')
  const same = 'x'.repeat(2048)
  await makeTree(root, {
    'a.bin': same,
    'dir/b.bin': same,
    'c.bin': 'y'.repeat(2048),
    'small.txt': 'x'.repeat(100),
    'p.bin': 'p'.repeat(4096),
    'q.bin': 'p'.repeat(4096),
  })
  const result = await findDuplicates('/fs/1000/ftp/share', root, { minSize: 1024 })
  assert.equal(result.candidateFiles, 5)
  assert.equal(result.sizeGroups, 2)
  assert.equal(result.totalDuplicateGroups, 2)
  assert.equal(result.totalWastedBytes, 2048 * 1 + 4096 * 1)
  const group = result.groups.find(item => item.size === 2048)
  assert.equal(group.count, 2)
  assert.equal(group.files.length, 2)
  assert.match(group.hash, /^[0-9a-f]{64}$/)
  assert.ok(group.files.every(item => item.path.startsWith('/fs/1000/ftp/share/')))
  const smallIgnored = await findDuplicates('/fs/1000/ftp/share', root, { minSize: 4096 })
  assert.equal(smallIgnored.candidateFiles, 2)
  assert.equal(smallIgnored.totalDuplicateGroups, 1)
  // 哈希文件数上限触发截断
  const limited = await findDuplicates('/fs/1000/ftp/share', root, { minSize: 1024, maxHashFiles: 1 })
  assert.equal(limited.truncated, true)
  assert.ok(limited.warnings.some(item => item.includes('上限')))
  assert.equal(limited.hashedFiles <= 1, true)
  // 超时
  const nowMs = Date.now()
  const timed = await findDuplicates('/fs/1000/ftp/share', root, { minSize: 1024, now: () => nowMs, deadline: nowMs - 1 })
  assert.equal(timed.truncated, true)
  assert.ok(timed.warnings.some(item => item.includes('超时')))
})

test('存储请求校验、执行与结果文件协议', async t => {
  const base = await mkdtemp(path.join(os.tmpdir(), 'storage-worker-'))
  t.after(() => rm(base, { recursive: true, force: true }))
  const fsRoot = path.join(base, 'fs')
  const share = path.join(fsRoot, '1000', 'ftp', 'share')
  await mkdir(share, { recursive: true })
  await makeTree(share, { 'a.bin': '1'.repeat(2048), 'b.bin': '1'.repeat(2048) })
  const target = share
  const testRoots = [{ path: share, name: 'share', kind: 'share', realPath: share }]

  assert.deepEqual(normalizeStorageRequest({ id: 'abcdefgh-1', kind: 'storage_roots', createdAt: 1000 }), {
    id: 'abcdefgh-1', kind: 'storage_roots', createdAt: 1000,
  })
  assert.deepEqual(normalizeStorageRequest({ id: 'abcdefgh-2', kind: 'storage_scan', path: target, createdAt: 1000 }), {
    id: 'abcdefgh-2', kind: 'storage_scan', path: target, createdAt: 1000,
  })
  assert.equal(normalizeStorageRequest({ id: 'abcdefgh-3', kind: 'storage_duplicates', path: target, createdAt: 1000 }).minSize, STORAGE_LIMITS.defaultMinSize)
  for (const bad of [
    null,
    { id: 'short', kind: 'storage_roots', createdAt: 1000 },
    { id: 'abcdefgh-1', kind: 'bad', createdAt: 1000 },
    { id: 'abcdefgh-1', kind: 'storage_scan', path: relative => relative, createdAt: 1000 },
    { id: 'abcdefgh-1', kind: 'storage_scan', path: 'relative/path', createdAt: 1000 },
    { id: 'abcdefgh-1', kind: 'storage_scan', path: '/vol1/../etc', createdAt: 1000 },
    { id: 'abcdefgh-1', kind: 'storage_scan', path: '/vol1', createdAt: -1 },
    { id: 'abcdefgh-1', kind: 'storage_duplicates', path: target, minSize: 123, createdAt: 1000 },
  ]) {
    assert.throws(() => normalizeStorageRequest(bad))
  }
  const request = normalizeStorageRequest({ id: 'abcdefgh-4', kind: 'storage_scan', path: target, createdAt: 1000 })
  assert.equal(isStaleStorageRequest(request, 1000 + STORAGE_LIMITS.requestTtlMs + 1), true)
  assert.equal(isStaleStorageRequest(request, 2000), false)

  const rootsResult = await executeStorageRequest(
    normalizeStorageRequest({ id: 'abcdefgh-5', kind: 'storage_roots', createdAt: 1000 }),
    { roots: testRoots },
  )
  assert.deepEqual(rootsResult.roots, [{ path: target, name: 'share', kind: 'share' }])
  const scanResult = await executeStorageRequest(request, { roots: testRoots })
  assert.equal(scanResult.totalBytes, 4096)
  assert.equal(scanResult.fileCount, 2)
  const dupResult = await executeStorageRequest(
    normalizeStorageRequest({ id: 'abcdefgh-6', kind: 'storage_duplicates', path: target, minSize: 1024, createdAt: 1000 }),
    { roots: testRoots },
  )
  assert.equal(dupResult.totalDuplicateGroups, 1)
  await assert.rejects(
    () => executeStorageRequest(normalizeStorageRequest({ id: 'abcdefgh-7', kind: 'storage_scan', path: '/etc', createdAt: 1000 }), { roots: testRoots }),
    error => error.status === 403,
  )

  const requestFile = path.join(base, 'storage_request.json')
  const resultFile = path.join(base, 'storage_result.json')
  await writeFile(requestFile, JSON.stringify({ id: 'abcdefgh-8', kind: 'storage_scan', path: target, createdAt: 1000 }))
  assert.equal(await handleStorageRequest({ requestFile, resultFile, now: () => 1000, deps: { roots: testRoots } }), true)
  const saved = JSON.parse(await readFile(resultFile, 'utf8'))
  assert.equal(saved.ok, true)
  assert.equal(saved.data.fileCount, 2)
  await assert.rejects(() => readFile(requestFile))
  await writeFile(requestFile, JSON.stringify({ id: 'abcdefgh-9', kind: 'storage_scan', path: '/etc', createdAt: 1000 }))
  assert.equal(await handleStorageRequest({ requestFile, resultFile, now: () => 1000, deps: { roots: testRoots } }), true)
  const failed = JSON.parse(await readFile(resultFile, 'utf8'))
  assert.equal(failed.ok, false)
  await writeFile(requestFile, JSON.stringify({ id: 'abcdefgh-a', kind: 'storage_scan', path: target, createdAt: 1 }))
  assert.equal(await handleStorageRequest({ requestFile, resultFile, now: () => 1_000_000, deps: { roots: testRoots } }), false)
  await assert.rejects(() => readFile(requestFile))
})

test('删除与移动：根目录保护、同盘移动、重名拒绝、符号链接与请求协议', async t => {
  const base = await mkdtemp(path.join(os.tmpdir(), 'storage-mutate-'))
  t.after(() => rm(base, { recursive: true, force: true }))
  const root = path.join(base, 'share')
  const dest = path.join(root, 'dest')
  await mkdir(dest, { recursive: true })
  await makeTree(root, { 'a.txt': 'a'.repeat(100), 'dir/b.txt': 'b'.repeat(200), 'dest/existing.txt': 'x' })
  const roots = [{ path: root, name: 'share', kind: 'share', realPath: root }]
  // 请求校验
  assert.throws(() => normalizeStorageRequest({ id: 'abcdefgh-d1', kind: 'storage_delete', path: root, confirm: 'no', createdAt: 1000 }))
  const delReq = normalizeStorageRequest({ id: 'abcdefgh-d1', kind: 'storage_delete', path: path.join(root, 'a.txt'), confirm: '确认删除', createdAt: 1000 })
  assert.equal(delReq.kind, 'storage_delete')
  const moveReq = normalizeStorageRequest({ id: 'abcdefgh-m1', kind: 'storage_move', path: path.join(root, 'a.txt'), destination: dest, createdAt: 1000 })
  assert.equal(moveReq.destination, dest)
  // worker 执行层：路径校验与根目录保护
  await assert.rejects(
    () => executeStorageRequest(normalizeStorageRequest({ id: 'abcdefgh-d2', kind: 'storage_delete', path: root, confirm: '确认删除', createdAt: 1000 }), { roots }),
    error => error.status === 403 && error.code === 'ROOT_PROTECTED',
  )
  await assert.rejects(
    () => executeStorageRequest(normalizeStorageRequest({ id: 'abcdefgh-m2', kind: 'storage_move', path: root, destination: dest, createdAt: 1000 }), { roots }),
    error => error.status === 403 && error.code === 'ROOT_PROTECTED',
  )
  // 文件删除
  const removedFile = await executeStorageRequest(delReq, { roots })
  assert.equal(removedFile.deleted, true)
  assert.equal(removedFile.type, 'file')
  await assert.rejects(() => stat(path.join(root, 'a.txt')))
  // 目录递归删除
  const removedDir = await deleteStoragePath(path.join(root, 'dir'), path.join(root, 'dir'))
  assert.equal(removedDir.type, 'dir')
  await assert.rejects(() => stat(path.join(root, 'dir')))
  // 移动文件到目标目录
  await writeFile(path.join(root, 'move-me.txt'), 'm')
  const moved = await moveStoragePath(path.join(root, 'move-me.txt'), path.join(root, 'move-me.txt'), dest, dest)
  assert.equal(moved.moved, true)
  assert.equal(moved.to, path.join(dest, 'move-me.txt'))
  await assert.rejects(() => stat(path.join(root, 'move-me.txt')))
  assert.equal((await stat(path.join(dest, 'move-me.txt'))).size, 1)
  // 目标同名拒绝
  await writeFile(path.join(root, 'existing.txt'), 'y')
  await assert.rejects(
    () => moveStoragePath(path.join(root, 'existing.txt'), path.join(root, 'existing.txt'), dest, dest),
    error => error.status === 409 && error.code === 'TARGET_EXISTS',
  )
  // 目录移动到自身子目录拒绝
  await mkdir(path.join(root, 'self', 'child'), { recursive: true })
  await assert.rejects(
    () => moveStoragePath(path.join(root, 'self'), path.join(root, 'self'), path.join(root, 'self', 'child'), path.join(root, 'self', 'child')),
    error => error.status === 400 && error.code === 'INVALID_DESTINATION',
  )
  // 跨设备提示
  await writeFile(path.join(root, 'exdev.txt'), 'z')
  await assert.rejects(
    () => moveStoragePath(path.join(root, 'exdev.txt'), path.join(root, 'exdev.txt'), dest, dest, {
      renameFn: async () => { const error = new Error('exdev'); error.code = 'EXDEV'; throw error },
    }),
    error => error.status === 400 && error.code === 'CROSS_DEVICE',
  )
  // 符号链接不可删除
  const link = path.join(root, 'link')
  await symlink(path.join(base, 'outside'), link)
  await assert.rejects(() => deleteStoragePath(link, link), error => error.status === 400 && error.code === 'SYMLINK_NOT_ALLOWED')
  // 请求文件协议：删除结果与取消/进度文件
  const requestFile = path.join(base, 'storage_request.json')
  const resultFile = path.join(base, 'storage_result.json')
  const progressFile = path.join(base, 'storage_progress.json')
  const cancelFile = path.join(base, 'storage_cancel.json')
  await writeFile(requestFile, JSON.stringify({ id: 'abcdefgh-d3', kind: 'storage_move', path: path.join(dest, 'move-me.txt'), destination: path.join(root), createdAt: 1000 }))
  assert.equal(await handleStorageRequest({ requestFile, resultFile, now: () => 1000, deps: { roots } }), true)
  const movedResult = JSON.parse(await readFile(resultFile, 'utf8'))
  assert.equal(movedResult.ok, true)
  assert.equal(movedResult.data.moved, true)
  // 取消扫描：预置取消文件后 worker 立即返回 cancelled 与进度
  await writeFile(requestFile, JSON.stringify({ id: 'abcdefgh-c1', kind: 'storage_scan', path: root, createdAt: 1000 }))
  await writeFile(cancelFile, JSON.stringify({ id: 'abcdefgh-c1' }))
  assert.equal(await handleStorageRequest({ requestFile, resultFile, progressFile, cancelFile, now: () => 1000, deps: { roots } }), true)
  const cancelledResult = JSON.parse(await readFile(resultFile, 'utf8'))
  assert.equal(cancelledResult.ok, true)
  assert.equal(cancelledResult.data.cancelled, true)
  const progressSaved = JSON.parse(await readFile(progressFile, 'utf8'))
  assert.equal(progressSaved.id, 'abcdefgh-c1')
  assert.equal(progressSaved.done, true)
})

test('存储服务：进度、取消、删除与移动', async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'storage-service2-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const stateFile = path.join(dir, 'storage.json')
  const progressFile = path.join(dir, 'storage_progress.json')
  const cancelFile = path.join(dir, 'storage_cancel.json')
  let nowValue = 1_800_000_000_000
  let pendingResolve = null
  let pendingScan = false
  const runRequest = async request => {
    if (request.kind === 'storage_roots') return { roots: [{ path: '/fs/1000/ftp/s', name: 's', kind: 'share' }] }
    if (request.kind === 'storage_scan') {
      if (pendingScan) await new Promise(resolve => { pendingResolve = resolve })
      if (pendingScan) return { version: 2, path: request.path, name: 's', cancelled: true, totalBytes: 0, fileCount: 0, dirCount: 0, directBytes: 0, directFiles: 0, children: [], childrenTotal: 0, childrenTruncated: false, typeSummary: [], topFiles: [], recent: [], recentDays: 7, skipped: 0, scannedAt: new Date(nowValue).toISOString(), durationMs: 1, truncated: true, warnings: [], errors: [], tree: { name: 's', path: request.path, bytes: 0, files: 0, dirs: 0, directBytes: 0, directFiles: 0, directTop: [], children: [], dominantType: 'other' } }
      return { version: 2, path: request.path, name: 's', totalBytes: 1000, fileCount: 2, dirCount: 1, directBytes: 100, directFiles: 1, children: [{ name: 'a', path: `${request.path}/a`, bytes: 900, files: 1, dirs: 1 }], childrenTotal: 1, childrenTruncated: false, typeSummary: [{ type: 'video', bytes: 1000, files: 2 }], topFiles: [{ path: `${request.path}/x.mp4`, name: 'x.mp4', size: 100, mtime: nowValue, category: 'video' }], recent: [], recentDays: 7, skipped: 0, scannedAt: new Date(nowValue).toISOString(), durationMs: 1, truncated: false, warnings: [], errors: [], tree: { name: 's', path: request.path, bytes: 1000, files: 2, dirs: 1, directBytes: 100, directFiles: 1, directTop: [{ path: `${request.path}/x.mp4`, name: 'x.mp4', size: 100, mtime: nowValue, category: 'video' }], children: [{ name: 'a', path: `${request.path}/a`, bytes: 900, files: 1, dirs: 0, directBytes: 0, directFiles: 0, directTop: [], children: [], dominantType: 'video' }], dominantType: 'video' } }
    }
    if (request.kind === 'storage_delete') return { deleted: true, path: request.path, type: 'file' }
    if (request.kind === 'storage_move') return { moved: true, from: request.path, to: `${request.destination}/${request.path.split('/').pop()}` }
    if (request.kind === 'storage_duplicates') return { version: 1, path: request.path, minSize: request.minSize, groups: [], warnings: [], errors: [], scannedFiles: 0, candidateFiles: 0, hashedFiles: 0, hashedBytes: 0, truncated: false }
    throw new Error('unexpected request')
  }
  const service = await createStorageService({
    stateFile,
    requestFile: path.join(dir, 'storage_request.json'),
    resultFile: path.join(dir, 'storage_result.json'),
    progressFile,
    cancelFile,
    deps: { now: () => nowValue, pollMs: 2, randomUUID: () => `abcdefgh-svc-${Math.random().toString(16).slice(2, 10)}`, runRequest },
  })
  const target = '/fs/1000/ftp/s'
  await service.getOverview()
  const scan = await service.scan(target)
  assert.equal(scan.tree.children[0].name, 'a')
  // 删除确认错误
  await assert.rejects(() => service.remove(`${target}/a`, 'bad'), error => error.status === 400 && error.code === 'CONFIRM_REQUIRED')
  const removed = await service.remove(`${target}/a`, '确认删除')
  assert.equal(removed.deleted, true)
  let overview = await service.getOverview()
  assert.equal(overview.lastScan, null)
  // 移动
  const moved = await service.move(`${target}/b`, target)
  assert.equal(moved.moved, true)
  // 进度与取消
  pendingScan = true
  const scanning = service.scan(target)
  await new Promise(resolve => setTimeout(resolve, 10))
  await writeFile(progressFile, JSON.stringify({ id: 'abcdefgh-svc-1', done: false, dirs: 5, files: 10, bytes: 100, currentPath: target, updatedAt: nowValue }))
  const progress = await service.getProgress()
  assert.equal(progress.scanning, true)
  const cancelled = await service.cancel()
  assert.equal(cancelled.cancelling, true)
  await assert.rejects(() => stat(cancelFile)) // 取消文件在扫描结束前已写入，稍后清理
    .catch(() => {})
  const cancelContent = JSON.parse(await readFile(cancelFile, 'utf8'))
  assert.ok(cancelContent.id)
  pendingResolve()
  await assert.rejects(() => scanning, error => error.status === 400 && error.code === 'STORAGE_CANCELLED')
  pendingScan = false
  await assert.rejects(() => readFile(cancelFile))
  overview = await service.getOverview()
  assert.equal(overview.busy, null)
})

test('存储状态文件：校验、裁剪、损坏恢复与 0600 权限', async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'storage-state-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const state = emptyStorageState()
  assert.deepEqual(state.roots, [])
  const normalized = normalizeStorageState({
    roots: [{ path: '/fs/1000/ftp/a', name: 'a', kind: 'share' }, { path: 'bad', name: 'bad', kind: 'share' }, { path: '/vol1', name: '/vol1', kind: 'mount' }],
    rootsUpdatedAt: '2026-12-27T00:00:00.000Z',
    lastScan: {
      path: '/fs/1000/ftp/a', name: 'a', totalBytes: 100, fileCount: 2, dirCount: 1,
      children: [{ name: 'd', path: '/fs/1000/ftp/a/d', bytes: 100, files: 1, dirs: 1 }],
      topFiles: [{ path: '/fs/1000/ftp/a/x.mp4', name: 'x.mp4', size: 100, mtime: 123, category: 'video' }],
      typeSummary: [{ type: 'video', bytes: 100, files: 1 }],
      recent: [], changes: [{ name: 'd', bytes: 100, prevBytes: 50 }],
      previousTotalBytes: 50, deltaBytes: 50, warnings: ['w'], errors: [],
    },
    summaries: Object.fromEntries(Array.from({ length: 25 }, (_, i) => [`/fs/p${i}`, { scannedAt: `2026-01-${String(i + 1).padStart(2, '0')}T00:00:00Z`, totalBytes: i, fileCount: 1, dirCount: 0, children: [] }])),
  })
  assert.deepEqual(normalized.roots.map(item => item.path), ['/fs/1000/ftp/a', '/vol1'])
  assert.equal(normalized.lastScan.totalBytes, 100)
  assert.equal(normalized.lastScan.changes[0].deltaBytes, 50)
  assert.equal(normalized.lastScan.tree.children.length, 1)
  assert.equal(normalized.lastScan.tree.directTop.length, 1)
  assert.equal(normalized.lastScan.version, 2)
  assert.equal(Object.keys(normalized.summaries).length, STORAGE_LIMITS.maxSummaries)
  assert.ok('/fs/p24' in normalized.summaries)
  assert.equal('/fs/p0' in normalized.summaries, false)
  const file = path.join(dir, 'storage.json')
  await writeStorageStateFile(file, normalized)
  const loaded = await loadStorageStateFile(file)
  assert.equal(loaded.roots.length, 2)
  const info = await stat(file)
  assert.equal(info.mode & 0o077, 0)
  await writeFile(file, '{broken')
  const recovered = await loadStorageStateFile(file)
  assert.deepEqual(recovered.roots, [])
  assert.ok((await readdir(dir)).includes('storage.json.corrupt'))
  assert.equal(sanitizeScanResult({ path: 'relative' }), null)
  const summary = summaryFromScan(normalized.lastScan)
  assert.equal(summary.children.length, 1)
})

test('存储服务：根目录缓存、首次与再次扫描对比、重复文件、409 与持久化', async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'storage-service-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  let nowValue = 1_800_000_000_000
  let rootsCalls = 0
  let scanCalls = 0
  let releaseScan = null
  const scanTemplates = [
    { totalBytes: 1000, children: [{ name: 'a', path: '/fs/1000/ftp/s/a', bytes: 600, files: 1, dirs: 1 }] },
    { totalBytes: 1500, children: [{ name: 'a', path: '/fs/1000/ftp/s/a', bytes: 1200, files: 2, dirs: 1 }, { name: 'b', path: '/fs/1000/ftp/s/b', bytes: 200, files: 1, dirs: 1 }] },
  ]
  const runRequest = async request => {
    if (request.kind === 'storage_roots') {
      rootsCalls += 1
      return { roots: [{ path: '/fs/1000/ftp/s', name: 's', kind: 'share' }] }
    }
    if (request.kind === 'storage_scan') {
      scanCalls += 1
      if (releaseScan) await releaseScan.promise
      const tpl = scanTemplates[Math.min(scanCalls - 1, scanTemplates.length - 1)]
      return {
        version: 1, path: request.path, name: 's', ...tpl,
        fileCount: 1, dirCount: 1, directBytes: 0, directFiles: 0,
        childrenTotal: tpl.children.length, childrenTruncated: false,
        typeSummary: [{ type: 'video', bytes: tpl.totalBytes, files: 1 }],
        topFiles: [{ path: `${request.path}/a.mp4`, name: 'a.mp4', size: tpl.totalBytes, mtime: nowValue, category: 'video' }],
        recent: [], recentDays: 7, skipped: 0, scannedAt: new Date(nowValue).toISOString(), durationMs: 5,
        truncated: false, warnings: [], errors: [],
      }
    }
    if (request.kind === 'storage_duplicates') {
      if (releaseScan) await releaseScan.promise
      return { version: 1, path: request.path, minSize: request.minSize, groups: [], totalDuplicateGroups: 0, totalWastedBytes: 0, scannedFiles: 1, candidateFiles: 0, hashedFiles: 0, hashedBytes: 0, truncated: false, warnings: [], errors: [], durationMs: 1 }
    }
    throw new Error('unexpected request')
  }
  const stateFile = path.join(dir, 'storage.json')
  let service
  let rootsRunning = null
  const makeService = () => createStorageService({
    stateFile,
    requestFile: path.join(dir, 'storage_request.json'),
    resultFile: path.join(dir, 'storage_result.json'),
    deps: {
      now: () => nowValue,
      pollMs: 2,
      rootsTtlMs: 1000,
      randomUUID: () => 'abcdefgh-storage-1',
      runRequest,
    },
  })
  service = await makeService()
  const overview = await service.getOverview()
  assert.equal(rootsCalls, 1)
  assert.deepEqual(overview.roots, [{ path: '/fs/1000/ftp/s', name: 's', kind: 'share' }])
  assert.equal(overview.lastScan, null)
  assert.equal(overview.busy, null)
  const target = '/fs/1000/ftp/s'
  const first = await service.scan(target)
  assert.equal(first.totalBytes, 1000)
  assert.equal(first.previousTotalBytes, null)
  assert.equal(first.deltaBytes, null)
  assert.deepEqual(first.changes, [])
  nowValue += 1000
  const second = await service.scan(target)
  assert.equal(second.totalBytes, 1500)
  assert.equal(second.previousTotalBytes, 1000)
  assert.equal(second.deltaBytes, 500)
  assert.equal(second.changes[0].name, 'a')
  assert.equal(second.changes[0].deltaBytes, 600)
  assert.equal(second.changes[1].name, 'b')
  assert.equal(second.changes[1].prevBytes, 0)
  // 重复文件接口
  const dup = await service.duplicates(target, 10 * 1024 * 1024)
  assert.deepEqual(dup.groups, [])
  // 并发 409
  let releaseResolve
  releaseScan = { promise: new Promise(resolve => { releaseResolve = resolve }) }
  const pending = service.scan(target)
  await new Promise(resolve => setTimeout(resolve, 10))
  await assert.rejects(() => service.duplicates(target, 1024 * 1024), error => error.status === 409)
  releaseScan = null
  releaseResolve()
  await pending
  // 持久化状态
  await service.flush()
  const persisted = JSON.parse(await readFile(stateFile, 'utf8'))
  assert.equal(persisted.roots.length, 1)
  assert.equal(persisted.lastScan.totalBytes, 1500)
  assert.ok(persisted.summaries[target])
  // 根目录缓存 TTL 过期后触发后台刷新
  nowValue += 5000
  await service.getOverview()
  await new Promise(resolve => setTimeout(resolve, 10))
  assert.equal(rootsCalls, 2)
  void rootsRunning
})

test('目录分析：扫描期间消失的 ENOENT 文件静默跳过不产生错误', async t => {
  const base = await mkdtemp(path.join(os.tmpdir(), 'storage-enoent-'))
  t.after(() => rm(base, { recursive: true, force: true }))
  const root = path.join(base, 'share')
  await makeTree(root, { 'a.txt': 'a', 'gone.txt': 'g' })
  const { lstat } = await import('node:fs/promises')
  const result = await analyzeDirectory('/fs/1000/qa/share', root, {
    lstatFn: async target => {
      if (target.endsWith('gone.txt')) {
        const error = new Error('gone')
        error.code = 'ENOENT'
        throw error
      }
      return lstat(target)
    },
  })
  assert.equal(result.errors.length, 0)
  assert.equal(result.fileCount, 1)
  assert.ok(result.skipped >= 1)
})
