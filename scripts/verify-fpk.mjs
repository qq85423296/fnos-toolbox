#!/usr/bin/env node
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { verifyUpdatePackage } from '../app/scripts/lib/fpk.mjs'

function parseArgs(argv) {
  const result = {}
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (arg.startsWith('--')) result[arg.slice(2)] = argv[i + 1]?.startsWith('--') ? true : argv[++i]
  }
  return result
}

const args = parseArgs(process.argv.slice(2))
const file = process.argv[2]
if (!file || file.startsWith('--')) {
  console.error('usage: verify-fpk.mjs <file.fpk> --edition standard|advanced --version X.Y.Z [--platform x86|arm] [--sha256 <64hex>]')
  process.exit(2)
}
try {
  const buffer = readFileSync(file)
  const platform = args.platform || 'x86'
  const sha256 = createHash('sha256').update(buffer).digest('hex')
  const info = verifyUpdatePackage(buffer, {
    edition: args.edition,
    version: args.version,
    platform,
    expectedSha256: args.sha256 || undefined,
    expectedSize: args.size ? Number(args.size) : undefined,
  })
  console.log(JSON.stringify({
    ok: true,
    file,
    appname: info.manifest.appname,
    version: info.manifest.version,
    platform: info.manifest.platform,
    edition: args.edition,
    runAs: info.runAs,
    hasScannerWorker: info.hasScannerWorker,
    size: buffer.length,
    sha256,
  }))
} catch (error) {
  console.error(JSON.stringify({ ok: false, error: error.message, code: error.code || '' }))
  process.exit(1)
}
