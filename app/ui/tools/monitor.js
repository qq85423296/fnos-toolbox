const SMART_ATTR_LABELS = {
  reallocated: '重映射',
  pending: '待映射',
  uncorrectable: '不可纠正',
  commandTimeout: '命令超时',
  airflowTemperatureC: '气流温度',
  percentageUsed: '寿命已用',
  mediaErrors: '介质错误',
  criticalWarning: '严重警告',
}

const SMART_STATE_LABELS = {
  ok: '正常',
  failed: '异常',
  standby: '待机',
  unsupported: '不支持',
  error: '无法读取',
}

const CHART_DEFS = [
  {
    id: 'cpu',
    title: 'CPU 使用率',
    max: 100,
    thresholds: [90],
    series: [{ key: 'cpu', label: 'CPU', color: '#2563eb' }],
    tick: value => `${Math.round(value)}%`,
    format: value => `${Number(value).toFixed(1)}%`,
  },
  {
    id: 'mem',
    title: '内存使用率',
    max: 100,
    thresholds: [85, 95],
    series: [{ key: 'mem', label: '内存', color: '#7c3aed' }],
    tick: value => `${Math.round(value)}%`,
    format: value => `${Number(value).toFixed(1)}%`,
  },
  {
    id: 'net',
    title: '网络吞吐',
    autoMax: true,
    thresholds: [],
    series: [
      { key: 'rx', label: '↓ 接收', color: '#0ea5e9' },
      { key: 'tx', label: '↑ 发送', color: '#f59e0b' },
    ],
    tick: value => formatRate(value),
    format: value => formatRate(value),
  },
  {
    id: 'temp',
    title: '温度',
    max: 100,
    thresholds: [80],
    series: [
      { key: 'cpuTempC', label: 'CPU', color: '#dc2626' },
      { key: 'diskTempC', label: '硬盘最高', color: '#059669' },
    ],
    tick: value => `${Math.round(value)}°C`,
    format: value => `${Math.round(Number(value))}°C`,
  },
]

function pad2(value) {
  return String(value).padStart(2, '0')
}

function formatTime(value) {
  if (!value) return '—'
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return '—'
  return `${pad2(date.getHours())}:${pad2(date.getMinutes())}:${pad2(date.getSeconds())}`
}

function formatHHMM(value) {
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return '—'
  return `${pad2(date.getHours())}:${pad2(date.getMinutes())}`
}

function formatBytes(value) {
  const num = Number(value)
  if (!Number.isFinite(num) || num < 0) return '—'
  const units = ['B', 'KB', 'MB', 'GB', 'TB', 'PB']
  let index = 0
  let current = num
  while (current >= 1024 && index < units.length - 1) {
    current /= 1024
    index++
  }
  return `${current >= 100 || index === 0 ? current.toFixed(0) : current.toFixed(1)} ${units[index]}`
}

function formatRate(value) {
  const num = Number(value)
  if (!Number.isFinite(num) || num < 0) return '—'
  return `${formatBytes(num)}/s`
}

function formatPercent(value, digits = 1) {
  const num = Number(value)
  if (!Number.isFinite(num)) return '—'
  return `${num.toFixed(digits)}%`
}

function formatUptime(seconds) {
  const num = Number(seconds)
  if (!Number.isFinite(num) || num < 0) return '—'
  const days = Math.floor(num / 86400)
  const hours = Math.floor((num % 86400) / 3600)
  const minutes = Math.floor((num % 3600) / 60)
  if (days > 0) return `${days} 天 ${hours} 小时`
  if (hours > 0) return `${hours} 小时 ${minutes} 分`
  return `${minutes} 分`
}

function el(tag, className, text) {
  const node = document.createElement(tag)
  if (className) node.className = className
  if (text !== undefined && text !== null) node.textContent = String(text)
  return node
}

function svgEl(tag, attrs = {}) {
  const node = document.createElementNS('http://www.w3.org/2000/svg', tag)
  for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, String(value))
  return node
}

function niceMax(value) {
  const num = Number(value)
  if (!Number.isFinite(num) || num <= 0) return 1024
  const exponent = Math.floor(Math.log10(num))
  const base = 10 ** exponent
  const fraction = num / base
  const nice = fraction <= 1 ? 1 : fraction <= 2 ? 2 : fraction <= 5 ? 5 : 10
  return nice * base
}

export function initMonitor({ root = document, onChange = () => {} } = {}) {
  const $ = selector => root.querySelector(selector)
  const $$ = selector => [...root.querySelectorAll(selector)]
  const ui = {
    updated: $('#monitor-updated'),
    refresh: $('#monitor-refresh'),
    error: $('#monitor-error'),
    alerts: $('#monitor-alerts'),
    cpuCard: $('#monitor-card-cpu'),
    cpuValue: $('#monitor-cpu-value'),
    cpuBar: $('#monitor-cpu-bar'),
    cpuSub: $('#monitor-cpu-sub'),
    cpuExtra: $('#monitor-cpu-extra'),
    cpuBadge: $('#monitor-cpu-badge'),
    memCard: $('#monitor-card-memory'),
    memValue: $('#monitor-mem-value'),
    memBar: $('#monitor-mem-bar'),
    memSub: $('#monitor-mem-sub'),
    memExtra: $('#monitor-mem-extra'),
    memBadge: $('#monitor-mem-badge'),
    tempCard: $('#monitor-card-temperature'),
    tempValue: $('#monitor-temp-value'),
    tempSub: $('#monitor-temp-sub'),
    tempExtra: $('#monitor-temp-extra'),
    tempBadge: $('#monitor-temp-badge'),
    netValue: $('#monitor-net-value'),
    netSub: $('#monitor-net-sub'),
    netExtra: $('#monitor-net-extra'),
    rangeTabs: $$('[data-monitor-range]'),
    historyRange: $('#monitor-history-range'),
    historyError: $('#monitor-history-error'),
    charts: $('#monitor-charts'),
    smartStatus: $('#monitor-smart-status'),
    smartNote: $('#monitor-smart-note'),
    filesystems: $('#monitor-filesystems'),
    disks: $('#monitor-disks'),
    network: $('#monitor-network'),
    procTabs: $$('[data-monitor-proc]'),
    processes: $('#monitor-processes'),
  }
  const state = {
    overview: null,
    range: '1h',
    procMode: 'cpu',
    history: { '1h': null, '24h': null },
    historyError: { '1h': '', '24h': '' },
    alertsExpanded: false,
    networkExpanded: false,
    error: '',
    refreshing: false,
    running: false,
    timer: null,
    pollCount: 0,
    overviewSeq: 0,
    historySeq: 0,
  }

  function setHidden(node, hidden) {
    if (node) node.hidden = Boolean(hidden)
  }

  function alertLevelFor(metricNames) {
    const alerts = state.overview?.alerts || []
    const matched = alerts.filter(item => metricNames.includes(item.metric))
    if (matched.some(item => item.level === 'critical')) return 'critical'
    if (matched.length) return 'warn'
    return null
  }

  function applyBadge(node, card, level) {
    if (!node || !card) return
    if (!level) {
      node.hidden = true
      card.classList.remove('is-warn', 'is-critical')
      return
    }
    node.hidden = false
    node.textContent = level === 'critical' ? '严重' : '偏高'
    node.className = `monitor-badge ${level === 'critical' ? 'is-critical' : 'is-warn'}`
    card.classList.toggle('is-warn', level === 'warn')
    card.classList.toggle('is-critical', level === 'critical')
  }

  function renderToolbar() {
    if (!ui.updated) return
    if (state.error && state.overview) {
      ui.updated.textContent = `上次更新 ${formatTime(state.overview.sampledAt)} · 刷新失败`
      ui.updated.classList.add('monitor-updated-error')
    } else if (state.error) {
      ui.updated.textContent = '读取失败'
      ui.updated.classList.add('monitor-updated-error')
    } else if (state.overview?.sampledAt) {
      ui.updated.textContent = `监控中 · 最后更新 ${formatTime(state.overview.sampledAt)}`
      ui.updated.classList.remove('monitor-updated-error')
    } else {
      ui.updated.textContent = '正在读取…'
    }
    if (ui.refresh) {
      ui.refresh.disabled = state.refreshing
      ui.refresh.textContent = state.refreshing ? '刷新中…' : '刷新'
    }
    if (ui.error) {
      ui.error.textContent = state.error || ''
      ui.error.hidden = !state.error
    }
  }

  function renderAlerts() {
    if (!ui.alerts) return
    const alerts = state.overview?.alerts || []
    ui.alerts.replaceChildren()
    if (!alerts.length) {
      const ok = el('div', 'monitor-alert-ok', '✓ 各项指标正常')
      ui.alerts.append(ok)
      return
    }
    const sorted = [...alerts].sort((a, b) => (a.level === b.level ? 0 : (a.level === 'critical' ? -1 : 1)))
    const visible = state.alertsExpanded ? sorted : sorted.slice(0, 4)
    for (const item of visible) {
      const row = el('div', `monitor-alert-item ${item.level === 'critical' ? 'is-critical' : 'is-warn'}`)
      row.append(el('span', 'monitor-alert-dot', item.level === 'critical' ? '!' : '!'))
      row.append(el('span', 'monitor-alert-text', item.message))
      ui.alerts.append(row)
    }
    if (sorted.length > 4) {
      const toggle = el('button', 'monitor-alert-toggle', state.alertsExpanded ? '收起告警' : `还有 ${sorted.length - 4} 项`)
      toggle.type = 'button'
      toggle.dataset.monitorAction = 'toggle-alerts'
      ui.alerts.append(toggle)
    }
  }

  function renderCards() {
    const o = state.overview
    const thresholds = o?.thresholds || {}
    const cpu = o?.cpu
    const mem = o?.memory
    const temp = o?.temperature
    const network = o?.network || []
    const cpuLevel = alertLevelFor(['cpu'])
    const memLevel = alertLevelFor(['memory'])
    const tempLevel = alertLevelFor(['cpuTemp'])
    const cpuValue = cpu?.usagePercent
    if (ui.cpuValue) ui.cpuValue.textContent = Number.isFinite(cpuValue) ? formatPercent(cpuValue) : '—'
    if (ui.cpuBar) ui.cpuBar.style.width = `${Number.isFinite(cpuValue) ? Math.min(100, Math.max(0, cpuValue)) : 0}%`
    if (ui.cpuSub) {
      const loads = Array.isArray(cpu?.load) ? cpu.load.map(item => (Number.isFinite(item) ? item.toFixed(2) : '—')) : ['—', '—', '—']
      ui.cpuSub.textContent = o ? `${cpu?.cores ?? o.host?.cores ?? '—'} 核 · 负载 ${loads.join(' · ')}` : '正在读取…'
    }
    if (ui.cpuExtra) {
      const perCore = Array.isArray(cpu?.perCore) ? cpu.perCore.filter(Number.isFinite) : []
      ui.cpuExtra.textContent = perCore.length ? `每核 ${perCore.map(value => formatPercent(value, 0)).join(' / ')}` : ''
    }
    applyBadge(ui.cpuBadge, ui.cpuCard, cpuLevel)

    const memValue = mem?.usedPercent
    if (ui.memValue) ui.memValue.textContent = Number.isFinite(memValue) ? formatPercent(memValue) : '—'
    if (ui.memBar) ui.memBar.style.width = `${Number.isFinite(memValue) ? Math.min(100, Math.max(0, memValue)) : 0}%`
    if (ui.memSub) {
      ui.memSub.textContent = mem
        ? `已用 ${formatBytes(mem.usedBytes)} / 共 ${formatBytes(mem.totalBytes)}`
        : '正在读取…'
    }
    if (ui.memExtra) {
      ui.memExtra.textContent = mem
        ? (mem.swapTotalBytes > 0
          ? `Swap 已用 ${formatBytes(mem.swapUsedBytes)} / ${formatBytes(mem.swapTotalBytes)}`
          : '无 Swap')
        : ''
    }
    applyBadge(ui.memBadge, ui.memCard, memLevel)

    const cpuTemp = temp?.cpu?.currentC
    if (ui.tempValue) ui.tempValue.textContent = Number.isFinite(cpuTemp) ? `${Math.round(cpuTemp)}°C` : '—'
    if (ui.tempSub) ui.tempSub.textContent = temp?.cpu?.source ? `来源 ${temp.cpu.source}` : (o ? '未检测到温度传感器' : '正在读取…')
    if (ui.tempExtra) {
      const chips = []
      for (const disk of temp?.disks || []) chips.push(`${disk.device} ${Math.round(disk.currentC)}°C`)
      for (const fan of temp?.fans || []) chips.push(`${fan.label} ${fan.rpm} RPM`)
      if (o && !(temp?.fans || []).length) chips.push('未检测到风扇传感器')
      ui.tempExtra.textContent = chips.join(' · ')
    }
    applyBadge(ui.tempBadge, ui.tempCard, tempLevel)
    if (ui.tempCard) {
      const diskWarn = (o?.alerts || []).some(item => item.metric === 'diskTemp')
      if (!tempLevel && diskWarn) ui.tempCard.classList.add('is-warn')
    }

    const primary = network.find(item => item.primary) || network[0]
    if (ui.netValue) {
      ui.netValue.textContent = primary
        ? formatRate((primary.rxBytesPerSec || 0) + (primary.txBytesPerSec || 0))
        : (o ? '—' : '正在读取…')
    }
    if (ui.netSub) {
      ui.netSub.textContent = primary
        ? `${primary.name} · ↓ ${formatRate(primary.rxBytesPerSec)} ↑ ${formatRate(primary.txBytesPerSec)}`
        : (o ? '未检测到网络接口' : '正在读取…')
    }
    if (ui.netExtra) ui.netExtra.textContent = network.length > 1 ? `共 ${network.length} 个接口` : ''

    void thresholds
  }

  function buildChartSvg(def, points) {
    const width = 600
    const height = 180
    const left = 46
    const right = 12
    const top = 14
    const bottom = 24
    const plotW = width - left - right
    const plotH = height - top - bottom
    let max = def.max || 0
    if (def.autoMax) {
      let peak = 0
      for (const point of points) {
        for (const series of def.series) {
          const value = Number(point[series.key])
          if (Number.isFinite(value) && value > peak) peak = value
        }
      }
      max = niceMax(peak)
    }
    for (const point of points) {
      for (const series of def.series) {
        const value = Number(point[series.key])
        if (Number.isFinite(value) && value > max) max = Math.ceil(value + 5)
      }
    }
    if (!Number.isFinite(max) || max <= 0) max = 100
    const firstT = points[0]?.t ?? 0
    const lastT = points[points.length - 1]?.t ?? firstT
    const span = Math.max(1, lastT - firstT)
    const xFor = t => (points.length === 1 ? left + plotW : left + ((t - firstT) / span) * plotW)
    const yFor = value => top + plotH - (Math.min(max, Math.max(0, value)) / max) * plotH

    const svg = svgEl('svg', {
      viewBox: `0 0 ${width} ${height}`,
      class: 'monitor-chart-svg',
      role: 'img',
      'aria-label': def.title,
      preserveAspectRatio: 'none',
    })
    for (let i = 0; i <= 4; i++) {
      const ratio = i / 4
      const y = top + plotH - ratio * plotH
      svg.append(svgEl('line', { x1: left, x2: width - right, y1: y, y2: y, class: 'monitor-chart-grid' }))
      const label = svgEl('text', { x: left - 6, y: y + 3, class: 'monitor-chart-label', 'text-anchor': 'end' })
      label.textContent = def.tick(max * ratio)
      svg.append(label)
    }
    for (const threshold of def.thresholds || []) {
      if (threshold > max) continue
      const y = yFor(threshold)
      svg.append(svgEl('line', { x1: left, x2: width - right, y1: y, y2: y, class: 'monitor-chart-threshold' }))
    }
    const xStart = svgEl('text', { x: left, y: height - 7, class: 'monitor-chart-label', 'text-anchor': 'start' })
    xStart.textContent = formatHHMM(firstT)
    svg.append(xStart)
    const xEnd = svgEl('text', { x: width - right, y: height - 7, class: 'monitor-chart-label', 'text-anchor': 'end' })
    xEnd.textContent = formatHHMM(lastT)
    svg.append(xEnd)
    for (const series of def.series) {
      let segment = []
      const flush = () => {
        if (segment.length >= 2) {
          svg.append(svgEl('polyline', {
            points: segment.map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).join(' '),
            fill: 'none',
            stroke: series.color,
            'stroke-width': 1.8,
            'stroke-linejoin': 'round',
            'stroke-linecap': 'round',
          }))
        } else if (segment.length === 1) {
          svg.append(svgEl('circle', { cx: segment[0][0].toFixed(1), cy: segment[0][1].toFixed(1), r: 2.2, fill: series.color }))
        }
        segment = []
      }
      for (const point of points) {
        const value = Number(point[series.key])
        if (!Number.isFinite(value)) {
          flush()
          continue
        }
        segment.push([xFor(point.t), yFor(value)])
      }
      flush()
    }
    return { svg, width, height, left, right, plotW }
  }

  function renderChartCard(def, points) {
    const card = el('article', 'monitor-chart')
    const head = el('div', 'monitor-chart-head')
    head.append(el('strong', '', def.title))
    const legend = el('div', 'monitor-chart-legend')
    for (const series of def.series) {
      if (def.series.length === 1) continue
      const item = el('span', 'monitor-legend-item')
      const dot = el('span', 'monitor-legend-dot')
      dot.style.background = series.color
      item.append(dot, el('span', '', series.label))
      legend.append(item)
    }
    head.append(legend)
    card.append(head)
    const { svg, width, left, right, plotW } = buildChartSvg(def, points)
    const wrap = el('div', 'monitor-chart-wrap')
    const tip = el('div', 'monitor-chart-tip')
    tip.hidden = true
    wrap.append(svg, tip)
    card.append(wrap)
    const n = points.length
    svg.addEventListener('pointermove', event => {
      if (!n) return
      const rect = svg.getBoundingClientRect()
      if (!rect.width) return
      const xInView = ((event.clientX - rect.left) / rect.width) * width
      const ratio = Math.min(1, Math.max(0, (xInView - left) / plotW))
      const index = Math.min(n - 1, Math.max(0, Math.round(ratio * (n - 1))))
      const point = points[index]
      const values = def.series
        .map(series => {
          const value = Number(point[series.key])
          return Number.isFinite(value) ? `${series.label} ${def.format(value)}` : null
        })
        .filter(Boolean)
      tip.textContent = `${formatHHMM(point.t)} · ${values.join(' · ') || '无数据'}`
      tip.hidden = false
      tip.style.left = `${Math.min(92, Math.max(8, ratio * 100))}%`
    })
    svg.addEventListener('pointerleave', () => { tip.hidden = true })
    return card
  }

  function renderHistory() {
    if (!ui.charts) return
    const range = state.range
    for (const tab of ui.rangeTabs) {
      const active = tab.dataset.monitorRange === range
      tab.classList.toggle('active', active)
      tab.setAttribute('aria-selected', active ? 'true' : 'false')
    }
    const data = state.history[range]
    const error = state.historyError[range]
    if (ui.historyError) {
      ui.historyError.textContent = error || ''
      ui.historyError.hidden = !error
    }
    if (ui.historyRange) {
      const points = data?.points || []
      ui.historyRange.textContent = points.length
        ? `最近 ${range === '1h' ? '1 小时' : '24 小时'} · 数据自 ${formatHHMM(points[0].t)} 起`
        : `最近 ${range === '1h' ? '1 小时' : '24 小时'}`
    }
    ui.charts.replaceChildren()
    if (error) {
      const box = el('div', 'monitor-history-empty')
      box.append(el('span', '', '历史曲线加载失败'))
      const retry = el('button', 'button secondary', '重试')
      retry.type = 'button'
      retry.dataset.monitorAction = 'retry-history'
      box.append(retry)
      ui.charts.append(box)
      return
    }
    if (!data) {
      ui.charts.append(el('div', 'monitor-history-empty', '正在读取历史曲线…'))
      return
    }
    const points = data.points || []
    if (!points.length) {
      ui.charts.append(el('div', 'monitor-history-empty', '历史数据积累中，约 1 分钟后可查看曲线'))
      return
    }
    for (const def of CHART_DEFS) ui.charts.append(renderChartCard(def, points))
  }

  function renderHardware() {
    const o = state.overview
    const thresholds = o?.thresholds || {}
    const disks = o?.disks || []
    const filesystems = o?.filesystems || []
    if (ui.smartStatus) {
      if (!o) ui.smartStatus.textContent = ''
      else if (o.smartRefreshing) ui.smartStatus.textContent = 'SMART 刷新中…'
      else if (o.smartUpdatedAt) ui.smartStatus.textContent = `SMART 更新于 ${formatTime(o.smartUpdatedAt)}`
      else ui.smartStatus.textContent = ''
    }
    if (ui.smartNote) {
      const note = o?.smartError ? `SMART 信息不可用：${o.smartError}（容量与温度仍可查看）` : ''
      ui.smartNote.textContent = note
      ui.smartNote.hidden = !note
    }
    if (ui.filesystems) {
      ui.filesystems.replaceChildren()
      if (!filesystems.length) {
        ui.filesystems.append(el('p', 'form-note', o ? '未检测到本地分区' : '正在读取…'))
      }
      for (const fsInfo of filesystems) {
        const level = !Number.isFinite(fsInfo.usedPercent)
          ? null
          : fsInfo.usedPercent >= thresholds.diskUsageCritical
            ? 'critical'
            : fsInfo.usedPercent >= thresholds.diskUsageWarn ? 'warn' : null
        const row = el('div', `monitor-fs-row${level ? ` is-${level}` : ''}`)
        const head = el('div', 'monitor-fs-head')
        head.append(el('strong', '', fsInfo.mount))
        head.append(el('span', 'monitor-fs-type', fsInfo.fsType))
        head.append(el('span', 'monitor-fs-pct', formatPercent(fsInfo.usedPercent)))
        const bar = el('div', 'monitor-bar')
        const fill = el('span')
        fill.style.width = `${Number.isFinite(fsInfo.usedPercent) ? Math.min(100, Math.max(0, fsInfo.usedPercent)) : 0}%`
        bar.append(fill)
        row.append(head, bar)
        row.append(el('small', 'monitor-sub', `已用 ${formatBytes(fsInfo.usedBytes)} / 共 ${formatBytes(fsInfo.totalBytes)} · 可用 ${formatBytes(fsInfo.availableBytes)}`))
        ui.filesystems.append(row)
      }
    }
    if (ui.disks) {
      ui.disks.replaceChildren()
      if (!disks.length) {
        ui.disks.append(el('p', 'form-note', o ? '未检测到物理磁盘' : '正在读取…'))
      }
      for (const disk of disks) {
        const tempLevel = !Number.isFinite(disk.temperatureC)
          ? null
          : disk.temperatureC >= thresholds.diskTempCritical
            ? 'critical'
            : disk.temperatureC >= thresholds.diskTempWarn ? 'warn' : null
        const smartState = disk.smart?.state || null
        const card = el('div', `monitor-disk${tempLevel ? ` is-${tempLevel}` : ''}`)
        const main = el('div', 'monitor-disk-main')
        main.append(el('strong', '', disk.device))
        if (disk.model) main.append(el('span', 'monitor-disk-model', disk.model))
        const type = disk.removable ? 'USB' : disk.rotational === false ? 'SSD' : disk.rotational === true ? 'HDD' : ''
        const sizeText = [formatBytes(disk.sizeBytes), type].filter(Boolean).join(' · ')
        if (sizeText) main.append(el('span', 'monitor-disk-size', sizeText))
        card.append(main)
        const meta = el('div', 'monitor-disk-meta')
        const tempChip = el('span', `monitor-chip${tempLevel ? ` is-${tempLevel}` : ''}`, Number.isFinite(disk.temperatureC) ? `温度 ${Math.round(disk.temperatureC)}°C` : '温度 —')
        meta.append(tempChip)
        let smartText
        let smartClass = 'monitor-chip'
        if (smartState) {
          smartText = `SMART ${SMART_STATE_LABELS[smartState] || smartState}`
          const level = smartState === 'failed' ? 'critical' : smartState === 'ok' ? 'ok' : 'muted'
          smartClass += ` smart-${level}`
        } else if (o?.smartRefreshing) {
          smartText = 'SMART 读取中…'
          smartClass += ' smart-muted'
        } else {
          smartText = 'SMART —'
          smartClass += ' smart-muted'
        }
        const smartChip = el('span', smartClass, smartText)
        if (disk.smart?.error) smartChip.title = disk.smart.error
        meta.append(smartChip)
        if (Number.isFinite(disk.smart?.powerOnHours)) meta.append(el('span', 'monitor-chip smart-muted', `通电 ${disk.smart.powerOnHours} 小时`))
        card.append(meta)
        const attrs = el('div', 'monitor-disk-attrs')
        const keyAttrs = disk.smart?.keyAttributes || {}
        const bad = []
        for (const key of ['reallocated', 'pending', 'uncorrectable', 'mediaErrors']) {
          const value = Number(keyAttrs[key])
          if (Number.isFinite(value) && value > 0) bad.push(`${SMART_ATTR_LABELS[key]} ${value}`)
        }
        if (smartState === 'failed') {
          attrs.textContent = disk.smart?.error || 'SMART 健康检测未通过'
          attrs.classList.add('is-critical')
        } else if (bad.length) {
          attrs.textContent = `异常指标：${bad.join(' · ')}`
          attrs.classList.add('is-critical')
        } else if (Number.isFinite(keyAttrs.percentageUsed)) {
          attrs.textContent = `寿命已用 ${keyAttrs.percentageUsed}%`
        } else if (smartState === 'ok') {
          attrs.textContent = '无异常'
        } else if (disk.smart?.error && smartState !== 'standby') {
          attrs.textContent = disk.smart.error
        } else {
          attrs.textContent = ''
        }
        card.append(attrs)
        ui.disks.append(card)
      }
    }
  }

  function renderNetwork() {
    if (!ui.network) return
    const network = state.overview?.network || []
    ui.network.replaceChildren()
    if (!network.length) {
      ui.network.append(el('p', 'form-note', state.overview ? '未检测到网络接口' : '正在读取…'))
      return
    }
    const visible = state.networkExpanded ? network : network.slice(0, 4)
    for (const item of visible) {
      const row = el('div', 'monitor-net-row')
      const name = el('div', 'monitor-net-name')
      name.append(el('strong', '', item.name))
      if (item.primary) name.append(el('span', 'monitor-chip subtle', '主'))
      row.append(name)
      row.append(el('span', 'monitor-net-rate', `↓ ${formatRate(item.rxBytesPerSec)}`))
      row.append(el('span', 'monitor-net-rate', `↑ ${formatRate(item.txBytesPerSec)}`))
      row.append(el('span', 'monitor-net-total', `累计 ↓ ${formatBytes(item.rxBytesTotal)} ↑ ${formatBytes(item.txBytesTotal)}`))
      const errors = (item.rxErrors || 0) + (item.txErrors || 0) + (item.dropped || 0)
      row.append(el('span', `monitor-net-errors${errors ? ' is-warn' : ''}`, errors ? `错包/丢包 ${errors}` : '错包 0'))
      ui.network.append(row)
    }
    if (network.length > 4) {
      const toggle = el('button', 'monitor-more', state.networkExpanded ? '收起接口' : `显示全部接口（${network.length}）`)
      toggle.type = 'button'
      toggle.dataset.monitorAction = 'toggle-network'
      ui.network.append(toggle)
    }
  }

  function renderProcesses() {
    if (!ui.processes) return
    for (const tab of ui.procTabs) {
      const active = tab.dataset.monitorProc === state.procMode
      tab.classList.toggle('active', active)
      tab.setAttribute('aria-selected', active ? 'true' : 'false')
    }
    const rows = state.procMode === 'mem'
      ? state.overview?.topProcesses?.byMemory || []
      : state.overview?.topProcesses?.byCpu || []
    ui.processes.replaceChildren()
    if (!rows.length) {
      ui.processes.append(el('p', 'form-note', state.overview ? '未读取到进程信息（系统可能限制 /proc 访问）' : '正在读取…'))
      return
    }
    const header = el('div', 'monitor-proc-row monitor-proc-head')
    header.append(el('span', 'monitor-rank', '#'), el('span', '', '进程'), el('span', '', 'CPU'), el('span', '', '内存'))
    ui.processes.append(header)
    rows.forEach((item, index) => {
      const row = el('div', 'monitor-proc-row')
      row.append(el('span', 'monitor-rank', index + 1))
      const name = el('span', 'monitor-proc-name')
      const strong = el('strong', '', item.name)
      strong.title = item.name
      name.append(strong)
      name.append(el('small', '', `PID ${item.pid}`))
      row.append(name)
      row.append(el('span', 'monitor-proc-value', formatPercent(item.cpuPercent)))
      row.append(el('span', 'monitor-proc-value', formatPercent(item.memPercent)))
      ui.processes.append(row)
    })
  }

  function renderAll() {
    renderToolbar()
    renderAlerts()
    renderCards()
    renderHistory()
    renderHardware()
    renderNetwork()
    renderProcesses()
  }

  async function requestJson(path, options = {}) {
    const response = await fetch(path, {
      ...options,
      headers: { accept: 'application/json', ...options.headers },
    })
    const value = await response.json().catch(() => ({}))
    if (!response.ok) {
      const error = new Error(value.error || `请求失败（${response.status}）`)
      error.status = response.status
      throw error
    }
    return value
  }

  async function loadOverview() {
    const seq = ++state.overviewSeq
    try {
      const data = await requestJson('api/monitor/overview')
      if (seq !== state.overviewSeq) return
      state.overview = data
      state.error = ''
      renderAll()
      onChange()
    } catch (error) {
      if (seq !== state.overviewSeq) return
      state.error = error.message || '读取监控数据失败'
      renderToolbar()
    }
  }

  async function loadHistory(range = state.range) {
    const seq = ++state.historySeq
    state.historyError[range] = ''
    try {
      const data = await requestJson(`api/monitor/history?range=${encodeURIComponent(range)}`)
      if (seq !== state.historySeq) return
      state.history[range] = data
      if (range === state.range) renderHistory()
    } catch (error) {
      if (seq !== state.historySeq) return
      state.historyError[range] = error.message || '历史曲线加载失败'
      if (range === state.range) renderHistory()
    }
  }

  async function refresh() {
    if (state.refreshing) return
    state.refreshing = true
    renderToolbar()
    try {
      const data = await requestJson('api/monitor/refresh', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-requested-with': 'fetch' },
        body: '{}',
      })
      state.overview = data
      state.error = ''
      state.history[state.range] = null
      renderAll()
      onChange()
      showToast('已刷新')
      await loadHistory(state.range)
    } catch (error) {
      const message = error.status === 409 ? '监控刷新进行中，请稍候' : (error.message || '刷新失败')
      showToast(message)
      state.error = message
      renderToolbar()
    } finally {
      state.refreshing = false
      renderToolbar()
    }
  }

  function showToast(message) {
    const toast = $('#toast')
    if (!toast) return
    toast.textContent = message
    toast.classList.add('show')
    clearTimeout(showToast.timer)
    showToast.timer = setTimeout(() => toast.classList.remove('show'), 3500)
  }

  function setRange(range) {
    if (!['1h', '24h'].includes(range)) return
    state.range = range
    renderHistory()
    void loadHistory(range)
  }

  function bindEvents() {
    ui.refresh?.addEventListener('click', () => { void refresh() })
    for (const tab of ui.rangeTabs) {
      tab.addEventListener('click', () => setRange(tab.dataset.monitorRange))
    }
    for (const tab of ui.procTabs) {
      tab.addEventListener('click', () => {
        state.procMode = tab.dataset.monitorProc === 'mem' ? 'mem' : 'cpu'
        renderProcesses()
      })
    }
    ui.alerts?.addEventListener('click', event => {
      if (event.target.closest('[data-monitor-action="toggle-alerts"]')) {
        state.alertsExpanded = !state.alertsExpanded
        renderAlerts()
      }
    })
    ui.charts?.addEventListener('click', event => {
      if (event.target.closest('[data-monitor-action="retry-history"]')) void loadHistory(state.range)
    })
    ui.network?.addEventListener('click', event => {
      if (event.target.closest('[data-monitor-action="toggle-network"]')) {
        state.networkExpanded = !state.networkExpanded
        renderNetwork()
      }
    })
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden && state.running) void loadOverview()
    })
  }

  function start() {
    if (state.running) return
    state.running = true
    state.pollCount = 0
    void loadOverview()
    void loadHistory(state.range)
    state.timer = setInterval(() => {
      if (document.hidden) return
      state.pollCount += 1
      void loadOverview()
      if (state.pollCount % 6 === 0) void loadHistory(state.range)
    }, 5000)
  }

  function stop() {
    state.running = false
    if (state.timer) {
      clearInterval(state.timer)
      state.timer = null
    }
  }

  function summary() {
    const o = state.overview
    if (!o) return { text: '尚未采样' }
    const alerts = o.alerts || []
    if (alerts.length) return { text: `${alerts.length} 项需关注`, alerts: alerts.length }
    const parts = [
      `CPU ${formatPercent(o.cpu?.usagePercent)}`,
      `内存 ${formatPercent(o.memory?.usedPercent)}`,
      `温度 ${Number.isFinite(o.temperature?.cpu?.currentC) ? `${Math.round(o.temperature.cpu.currentC)}°C` : '—'}`,
    ]
    return { text: parts.join(' · '), alerts: 0 }
  }

  bindEvents()
  renderAll()
  void loadOverview()

  return {
    summary,
    refresh,
    start,
    stop,
    setRange,
  }
}
