export const DEFAULT_INSTALLED_APP_IDS = Object.freeze([
  'fn.toolbox.netdiag',
  'fn.toolbox.monitor',
])

export const BUILTIN_APP_DEFINITIONS = Object.freeze([
  {
    id: 'fn.toolbox.netdiag',
    publisherId: 'fn.toolbox',
    publisherName: '飞牛工具箱',
    name: '网络诊断',
    summary: '外网体检、域名证书、局域网设备与 Ping/Traceroute 诊断',
    icon: '⌁',
    category: 'network',
    viewId: 'netdiag',
    defaultInstalled: true,
    permissions: [
      { capability: 'network.diagnostics', reason: '按管理员点击执行受控网络体检与诊断' },
      { capability: 'network.wol', reason: '按管理员操作发送局域网唤醒包' },
    ],
    runtime: { mode: 'onOpen', background: false },
  },
  {
    id: 'fn.toolbox.monitor',
    publisherId: 'fn.toolbox',
    publisherName: '飞牛工具箱',
    name: '系统监控',
    summary: 'CPU、内存、温度、磁盘 SMART、网络流量与历史曲线',
    icon: '▤',
    category: 'system',
    viewId: 'monitor',
    defaultInstalled: true,
    permissions: [
      { capability: 'metrics.system.read', reason: '读取本机 CPU、内存、磁盘、网络与进程名聚合指标' },
      { capability: 'metrics.smart.read', reason: '按打开页面或刷新操作只读采集硬盘 SMART' },
      { capability: 'background.history', reason: '安装并打开监控期间保留 1 小时/24 小时历史曲线' },
    ],
    runtime: { mode: 'onOpen', background: true },
  },
  {
    id: 'fn.toolbox.mappings',
    publisherId: 'fn.toolbox',
    publisherName: '飞牛工具箱',
    name: '端口映射',
    summary: '把 NAS 本机 HTTP/HTTPS 服务经飞牛网关与中转地址安全开放',
    icon: '⇄',
    category: 'network',
    viewId: 'mappings',
    defaultInstalled: false,
    permissions: [
      { capability: 'proxy.manage', reason: '仅管理员维护固定回环目标端口并代理 HTTP/HTTPS/WebSocket' },
    ],
    runtime: { mode: 'onDemand', background: false },
  },
  {
    id: 'fn.toolbox.scan',
    publisherId: 'fn.toolbox',
    publisherName: '飞牛工具箱',
    name: '端口扫描',
    summary: '检测本机监听端口，识别飞牛应用、Docker、系统服务与网页标题',
    icon: '⌕',
    category: 'network',
    viewId: 'scan',
    defaultInstalled: false,
    permissions: [
      { capability: 'system.ports.read', reason: '按管理员点击读取本机监听端口与应用归属' },
    ],
    runtime: { mode: 'onDemand', background: false },
  },
  {
    id: 'fn.toolbox.storage',
    publisherId: 'fn.toolbox',
    publisherName: '飞牛工具箱',
    name: '存储空间',
    summary: '目录占用树、Treemap/旭日图/条形排行、搜索与确认后的清理',
    icon: '▦',
    category: 'storage',
    viewId: 'storage',
    defaultInstalled: false,
    permissions: [
      { capability: 'storage.metadata.read', reason: '按管理员选择目录读取文件名、大小、占用块与时间' },
      { capability: 'storage.move', reason: '仅在管理员显式选择并确认后同存储空间移动' },
      { capability: 'storage.delete', reason: '仅在管理员输入确认文本后删除选定项' },
    ],
    runtime: { mode: 'onDemand', background: false },
  },
])

export function buildBuiltinCatalog(appVersion) {
  return BUILTIN_APP_DEFINITIONS.map(item => ({
    schemaVersion: 1,
    id: item.id,
    publisherId: item.publisherId,
    publisherName: item.publisherName,
    name: item.name,
    summary: item.summary,
    version: appVersion,
    type: 'bundled',
    icon: item.icon,
    category: item.category,
    menu: { title: item.name, category: item.category },
    entry: { kind: 'builtin', view: item.viewId },
    permissions: item.permissions,
    runtime: item.runtime,
    defaultInstalled: item.defaultInstalled,
    source: {
      kind: 'builtin',
      id: 'builtin',
      name: '飞牛工具箱内置',
      url: '',
      paused: false,
    },
  }))
}

export function builtinAppById(id, appVersion) {
  return buildBuiltinCatalog(appVersion).find(item => item.id === id) || null
}
