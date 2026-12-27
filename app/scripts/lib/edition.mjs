export const EDITIONS = Object.freeze(['standard', 'advanced'])

export function resolveEdition(env = process.env) {
  return env?.TOOLBOX_EDITION === 'standard' ? 'standard' : 'advanced'
}

export function editionCapabilities(edition) {
  const advanced = edition === 'advanced'
  return {
    rootWorker: advanced,
    smart: advanced,
    storageAnalysis: advanced,
    portScanWorker: advanced,
    rawNetworkDiagnostics: advanced,
    lowPrivilegeMetrics: true,
  }
}

export function currentPlatform(arch = process.arch) {
  return arch === 'arm64' ? 'arm' : 'x86'
}

export function packageKeyFor(edition, platform) {
  return edition === 'advanced' ? `root-${platform}` : platform
}

export function expectedRunAs(edition) {
  return edition === 'advanced' ? 'root' : 'package'
}
