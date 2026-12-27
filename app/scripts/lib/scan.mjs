const RUNTIME_APP_NAMES = new Set([
  'nodejs_v22', 'nodejs_v24', 'nodejs_v20', 'python312', 'python311', 'java-21-openjdk',
])

const SYSTEM_SERVICES = [
  ['nginx', 'Web 服务（Nginx）', '系统服务 · nginx'],
  ['sshd', 'SSH 远程登录', '系统服务 · OpenSSH'],
  ['smbd', '文件共享（SMB）', '系统服务 · Samba'],
  ['nmbd', 'NetBIOS 名称服务', '系统服务 · Samba'],
  ['nfsd', 'NFS 文件共享', '系统服务 · NFS'],
  ['rpcbind', 'RPC 服务', '系统服务 · rpcbind'],
  ['dockerd', 'Docker 引擎', '系统服务 · dockerd'],
  ['containerd', '容器运行时', '系统服务 · containerd'],
  ['postgres', 'PostgreSQL 数据库', '系统服务 · postgres'],
  ['redis-server', 'Redis 缓存', '系统服务 · redis'],
  ['avahi-daemon', 'mDNS 服务发现', '系统服务 · Avahi'],
  ['NetworkManager', '网络管理器', '系统服务 · NetworkManager'],
  ['cron', '定时任务', '系统服务 · cron'],
  ['systemd', '系统管理服务', '系统服务 · systemd'],
  ['upnp_service', 'UPnP 服务', '系统服务 · UPnP'],
  ['pxy', '飞牛代理服务', '系统服务 · pxy'],
]

export function parseManifest(text, appname = '') {
  const values = {}
  for (const match of String(text || '').matchAll(/^([A-Za-z0-9_]+)\s*=\s*(.*?)\s*$/gm)) {
    values[match[1]] = match[2].replace(/^"(.*)"$/, '$1')
  }
  const display = values.display_name && !values.display_name.startsWith('${')
    ? values.display_name
    : (appname || values.appname || '')
  const port = values.service_port && !values.service_port.startsWith('${}')
    ? values.service_port
    : null
  return {
    appname: values.appname || appname,
    display_name: display,
    version: values.version || '',
    service_port: port,
  }
}

function parseLocalAddress(local) {
  if (!local) return { addr: null, port: null }
  if (local.startsWith('[')) {
    const end = local.indexOf(']')
    if (end < 0) return { addr: null, port: null }
    const addr = local.slice(1, end)
    const port = Number.parseInt(local.slice(end + 2), 10)
    return { addr, port: Number.isInteger(port) ? port : null }
  }
  const separator = local.lastIndexOf(':')
  if (separator < 0) return { addr: null, port: null }
  const addr = local.slice(0, separator)
  const port = Number.parseInt(local.slice(separator + 1), 10)
  return { addr: addr === '*' ? '0.0.0.0' : addr, port: Number.isInteger(port) ? port : null }
}

export function parseSsOutput(text) {
  const results = []
  for (const rawLine of String(text || '').split('\n')) {
    const line = rawLine.trim()
    if (!line || line.startsWith('State') || line.startsWith('Netid')) continue
    const fields = line.split(/\s+/)
    if (fields.length < 5 || fields[0] !== 'LISTEN') continue
    const { addr, port } = parseLocalAddress(fields[3])
    if (addr === null || port === null || port < 1 || port > 65535) continue
    const detail = fields.slice(5).join(' ')
    const matches = [...detail.matchAll(/\(\("([^"]+)",pid=(\d+)/g)]
    if (matches.length === 0) {
      results.push({ proto: 'tcp', addr, port, state: 'LISTEN', pid: null, process: null, local_addr: fields[3] })
      continue
    }
    const seenPid = new Set()
    for (const match of matches) {
      const pid = Number.parseInt(match[2], 10)
      if (seenPid.has(pid)) continue
      seenPid.add(pid)
      results.push({
        proto: 'tcp',
        addr,
        port,
        state: 'LISTEN',
        pid: Number.isInteger(pid) ? pid : null,
        process: match[1],
        local_addr: fields[3],
      })
    }
  }
  return results
}

export function parseDockerPorts(raw) {
  const mappings = []
  const seen = new Set()
  const pattern = /(?:^|,\s*)(?:\[[0-9a-fA-F:]*\]|[\d.]+)?:?(\d+)->(\d+)\/(tcp|udp)/g
  for (const match of String(raw || '').matchAll(pattern)) {
    const hostPort = Number.parseInt(match[1], 10)
    const containerPort = Number.parseInt(match[2], 10)
    const protocol = match[3]
    const key = `${hostPort}/${protocol}`
    if (seen.has(key)) continue
    seen.add(key)
    mappings.push({ host_port: hostPort, container_port: containerPort, protocol })
  }
  return mappings
}

export function parseDockerPsOutput(text) {
  const containers = []
  for (const rawLine of String(text || '').split('\n')) {
    const line = rawLine.trim()
    if (!line) continue
    const [id, name, image, status, ports] = line.split('|')
    if (!id || !name) continue
    containers.push({
      id,
      name,
      image: image || '',
      status: status || '',
      ports_raw: ports || '',
      port_mappings: parseDockerPorts(ports || ''),
    })
  }
  return containers
}

export function classifyReachability(addr) {
  if (['0.0.0.0', '::', '*'].includes(addr)) return 'external'
  if (['127.0.0.1', '::1', 'localhost'].includes(addr)) return 'local'
  const parts = String(addr || '').split('.').map(Number)
  if (parts.length === 4 && parts.every(Number.isInteger)) {
    if (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31) return 'container'
    return 'external'
  }
  return 'external'
}

function appOwner(app) {
  return {
    type: 'fnos_app',
    name: app.display_name || app.appname,
    appname: app.appname,
    icon: app.icon || null,
    detail: `飞牛应用 · ${app.appname}${app.version ? ` · v${app.version}` : ''}`,
  }
}

function findAppByPort(port, apps) {
  if (!port) return null
  for (const app of Object.values(apps || {})) {
    if (app && app.service_port && String(app.service_port) === String(port)) return appOwner(app)
  }
  return null
}

function findAppByCmdline(cmdline, apps) {
  if (!cmdline) return null
  const patterns = [
    /\/vol\d+\/@appcenter\/([^/\s]+)/,
    /\/usr\/local\/apps\/@appcenter\/([^/\s]+)/,
    /\/var\/apps\/([^/\s]+)/,
  ]
  const matches = []
  for (const pattern of patterns) {
    const match = cmdline.match(pattern)
    if (match?.[1]) matches.push(match[1])
  }
  for (const appname of matches) {
    if (RUNTIME_APP_NAMES.has(appname)) continue
    if (apps[appname]) return appOwner(apps[appname])
  }
  for (const appname of matches) {
    if (apps[appname]) return appOwner(apps[appname])
  }
  return null
}

function findDockerContainerByCgroup(cgroup, containers) {
  const match = String(cgroup || '').match(/docker-([a-f0-9]{64})\.scope/)
  if (!match) return null
  const shortId = match[1].slice(0, 12)
  return (containers || []).find(item => item.id?.startsWith(shortId)) || null
}

function dockerOwner(container, type = 'docker') {
  return {
    type,
    name: container?.name || 'Docker 容器',
    icon: null,
    container_id: container?.id ? container.id.slice(0, 12) : null,
    image: container?.image || '',
    detail: container?.image ? `Docker 容器 · ${container.image}` : 'Docker 容器',
  }
}

function findDockerProxy(port, cmdline, processName, containers) {
  const text = `${cmdline || ''} ${processName || ''}`
  if (!text.includes('docker-proxy')) return null
  const hostMatch = (cmdline || '').match(/-host-port\s+(\d+)/)
  const containerMatch = (cmdline || '').match(/-container-port\s+(\d+)/)
  const hostPort = hostMatch ? Number.parseInt(hostMatch[1], 10) : port
  const containerPort = containerMatch ? Number.parseInt(containerMatch[1], 10) : null
  const container = (containers || []).find(item => (item.port_mappings || []).some(mapping => (
    mapping.host_port === hostPort && (containerPort === null || mapping.container_port === containerPort)
  )))
  const name = container?.name || `Docker 端口 ${hostPort}`
  const target = containerPort === null ? '?' : containerPort
  return {
    type: 'docker_proxy',
    name,
    icon: null,
    container_id: container?.id ? container.id.slice(0, 12) : null,
    image: container?.image || '',
    detail: `Docker 映射 · ${hostPort}→${target}${container?.image ? ` · ${container.image}` : ''}`,
  }
}

export function classifyOwner(entry, raw) {
  const app = raw?.fnos_apps || {}
  const containers = raw?.docker_containers || []
  const proc = raw?.proc_data?.[String(entry.pid)] || {}
  const cmdline = proc.cmdline || ''
  const cgroup = proc.cgroup || ''

  const byPort = findAppByPort(entry.port, app)
  if (byPort) return byPort
  const byCmdline = findAppByCmdline(cmdline, app)
  if (byCmdline) return byCmdline
  const container = findDockerContainerByCgroup(cgroup, containers)
  if (container) return dockerOwner(container, 'docker')
  const proxy = findDockerProxy(entry.port, cmdline, entry.process, containers)
  if (proxy) return proxy

  const processLower = String(entry.process || '').toLowerCase()
  if (processLower && processLower.includes('docker-proxy')) {
    return { type: 'docker_proxy', name: 'Docker 端口代理', icon: null, detail: 'Docker 端口代理' }
  }
  for (const [key, name, detail] of SYSTEM_SERVICES) {
    if (processLower.includes(key.toLowerCase())) {
      return { type: 'system', name, icon: null, detail }
    }
  }
  if (entry.pid && entry.pid <= 2) {
    return { type: 'kernel', name: '内核', icon: null, detail: '内核线程' }
  }
  return {
    type: 'unknown',
    name: entry.process || '未知服务',
    icon: null,
    detail: entry.pid ? `PID ${entry.pid}${entry.process ? ` · ${entry.process}` : ''}` : '',
  }
}

export function summarize(ports) {
  const summary = {
    total: 0,
    web: 0,
    fnos_app: 0,
    docker: 0,
    system: 0,
    kernel: 0,
    unknown: 0,
    external: 0,
    local: 0,
    container: 0,
  }
  for (const item of ports || []) {
    summary.total += 1
    if (item.owner?.type === 'fnos_app') summary.fnos_app += 1
    else if (item.owner?.type === 'docker' || item.owner?.type === 'docker_proxy') summary.docker += 1
    else if (item.owner?.type === 'system') summary.system += 1
    else if (item.owner?.type === 'kernel') summary.kernel += 1
    else summary.unknown += 1
    if (item.web?.is_web) summary.web += 1
    if (['external', 'local', 'container'].includes(item.reachability)) summary[item.reachability] += 1
  }
  return summary
}

export function typeLabel(type) {
  return ({
    fnos_app: '飞牛应用',
    docker: 'Docker',
    docker_proxy: 'Docker',
    system: '系统服务',
    kernel: '内核',
    unknown: '未知',
  })[type] || '未知'
}

export function reachabilityLabel(value) {
  return ({ external: '对外监听', local: '仅本机', container: '容器网络' })[value] || ''
}
