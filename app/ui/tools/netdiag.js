const STATUS_SYMBOLS = { ok: '✓', warn: '!', fail: '×', info: 'i' }
const STATUS_LABELS = { ok: '通过', warn: '提醒', fail: '失败', info: '提示' }

function formatTime(value) {
  if (!value) return '—'
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return String(value)
  return date.toLocaleString('zh-CN', { hour12: false })
}

function formatDate(value) {
  if (!value) return '—'
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return String(value)
  return date.toLocaleDateString('zh-CN')
}

function formatMs(value) {
  if (!Number.isFinite(Number(value))) return '—'
  const number = Number(value)
  return `${number < 10 ? number.toFixed(2) : number.toFixed(1)} ms`
}

function domainStatusLabel(status, daysLeft) {
  if (status === 'ok') return '正常'
  if (status === 'warn') return Number.isFinite(daysLeft) && daysLeft <= 30 ? '即将到期' : '提醒'
  return '异常'
}

function formatCheckDetail(item) {
  const d = item.detail || {}
  const lines = []
  if (item.id === 'local') {
    if (d.primaryIpv4) lines.push(`局域网 IPv4：${d.primaryIpv4}`)
    if (d.gateway) lines.push(`默认网关：${d.gateway}${d.gatewayDev ? `（${d.gatewayDev}）` : ''}`)
    if (Array.isArray(d.dnsServers) && d.dnsServers.length) lines.push(`DNS 服务器：${d.dnsServers.join('、')}`)
    if (Array.isArray(d.ipv6Addresses) && d.ipv6Addresses.length) lines.push(`IPv6 地址：${d.ipv6Addresses.join('、')}`)
    if (!lines.length) lines.push('未检测到可用网络接口')
    return lines.join('\n')
  }
  if (item.id === 'gateway') {
    if (d.target) lines.push(`目标：${d.target}`)
    if (d.error) lines.push(`错误：${d.error}`)
    if (Number.isFinite(d.sent)) {
      lines.push(`发送 ${d.sent} · 接收 ${d.received} · 丢包 ${d.lossPercent ?? '—'}%`)
      lines.push(`延迟：最小 ${formatMs(d.min)} / 平均 ${formatMs(d.avg)} / 最大 ${formatMs(d.max)}`)
    }
    if (Array.isArray(d.lines) && d.lines.length) {
      lines.push('')
      lines.push(...d.lines.slice(0, 20))
    }
    return lines.join('\n')
  }
  if (item.id === 'dns') {
    if (d.domain) lines.push(`域名：${d.domain}`)
    lines.push(`A：${(d.a || []).join(', ') || '无'}`)
    lines.push(`AAAA：${(d.aaaa || []).join(', ') || '无'}`)
    if (Array.isArray(d.cname) && d.cname.length) lines.push(`CNAME：${d.cname.join(', ')}`)
    if (Number.isFinite(d.ms)) lines.push(`耗时：${formatMs(d.ms)}`)
    if (Array.isArray(d.servers) && d.servers.length) lines.push(`DNS 服务器：${d.servers.join('、')}`)
    if (d.error) lines.push(`错误：${d.error}`)
    return lines.join('\n')
  }
  if (item.id === 'ipv4' || item.id === 'ipv6') {
    if (Array.isArray(d.addresses) && d.addresses.length) lines.push(`本机 IPv6：${d.addresses.join('、')}`)
    if (d.ok) {
      if (d.ip) lines.push(`公网地址：${d.ip}`)
      if (Number.isFinite(d.ms)) lines.push(`耗时：${formatMs(d.ms)}`)
      if (d.endpoint) lines.push(`探测端点：${d.endpoint}`)
    } else {
      if (d.endpoint) lines.push(`探测端点：${d.endpoint}`)
      if (d.error) lines.push(`原因：${d.error}`)
    }
    return lines.join('\n')
  }
  if (item.id === 'mappings') {
    lines.push(`映射总数：${d.total ?? 0} · 已启用：${d.enabled ?? 0} · 在线：${d.online ?? 0}`)
    if (Array.isArray(d.offline) && d.offline.length) {
      lines.push('异常端口：')
      for (const entry of d.offline) lines.push(`  ${entry.port} · ${entry.name || '未命名'}`)
    }
    return lines.join('\n')
  }
  if (item.id === 'domain') {
    if (d.notSet) return '未设置体检域名，可在“域名证书”中添加并设为体检域名。'
    if (d.domain) lines.push(`域名：${d.domain}`)
    if (Number.isFinite(d.daysLeft)) lines.push(`证书剩余：${d.daysLeft} 天`)
    if (d.validTo) lines.push(`到期时间：${formatDate(d.validTo)}`)
    if (d.tls?.subject) lines.push(`证书主题：${d.tls.subject}`)
    if (d.tls?.issuer) lines.push(`签发者：${d.tls.issuer}`)
    if (d.dns?.ok) lines.push(`解析：${[...(d.dns.a || []), ...(d.dns.aaaa || [])].join(', ') || '无记录'}`)
    if (d.tls && typeof d.tls.trusted === 'boolean') lines.push(`证书链受信：${d.tls.trusted ? '是' : '否'}`)
    if (d.tls && typeof d.tls.hostnameMatch === 'boolean') lines.push(`域名匹配：${d.tls.hostnameMatch ? '是' : '否'}`)
    if (d.error) lines.push(`说明：${d.error}`)
    return lines.join('\n')
  }
  try {
    return JSON.stringify(d, null, 2)
  } catch {
    return ''
  }
}

export function initNetdiag({ root = document, onChange = () => {} } = {}) {
  const $ = selector => root.querySelector(selector)
  const $$ = selector => [...root.querySelectorAll(selector)]
  const checkButton = $('#netdiag-check-button')
  const tabs = $$('[data-netdiag-tab]')
  const panels = $$('.netdiag-panel')
  const checkError = $('#netdiag-check-error')
  const domainError = $('#netdiag-domain-error')
  const lanError = $('#netdiag-lan-error')
  const wolError = $('#netdiag-wol-error')
  const diagError = $('#netdiag-diag-error')
  const state = {
    primaryDomain: null,
    lastCheck: null,
    watchedDomains: [],
    wolDevices: [],
    network: null,
    lanScan: null,
    checking: false,
    scanningLan: false,
    diagBusy: false,
    domainBusy: false,
    activeTab: 'check',
    diagMode: 'ping',
    diagResult: null,
    tempDomainResult: null,
  }
  let toastTimer = null
  let initialized = false

  function showToast(message) {
    const toast = $('#toast')
    if (!toast) return
    toast.textContent = message
    toast.classList.add('show')
    clearTimeout(toastTimer)
    toastTimer = setTimeout(() => toast.classList.remove('show'), 3500)
  }

  function setAlert(element, message) {
    if (!element) return
    element.textContent = message || ''
    element.hidden = !message
  }

  async function request(path, options = {}) {
    const response = await fetch(path, {
      ...options,
      headers: {
        accept: 'application/json',
        'x-requested-with': 'fetch',
        ...(options.body ? { 'content-type': 'application/json' } : {}),
        ...options.headers,
      },
    })
    const value = await response.json().catch(() => ({}))
    if (!response.ok) throw new Error(value.error || `请求失败（${response.status}）`)
    return value
  }

  async function copyText(text) {
    try {
      await navigator.clipboard.writeText(text)
      showToast('已复制')
      return
    } catch {}
    try {
      const area = root.createElement('textarea')
      area.value = text
      area.className = 'copy-fallback'
      root.body.appendChild(area)
      area.select()
      const ok = root.execCommand('copy')
      area.remove()
      showToast(ok ? '已复制' : '复制失败，请手动复制')
    } catch {
      showToast('复制失败，请手动复制')
    }
  }

  function applyState(payload) {
    if (!payload || typeof payload !== 'object') return
    if (Object.hasOwn(payload, 'primaryDomain')) state.primaryDomain = payload.primaryDomain
    if (Object.hasOwn(payload, 'lastCheck')) state.lastCheck = payload.lastCheck
    if (Array.isArray(payload.watchedDomains)) state.watchedDomains = payload.watchedDomains
    if (Array.isArray(payload.wolDevices)) state.wolDevices = payload.wolDevices
    if (payload.network && typeof payload.network === 'object') state.network = payload.network
  }

  function notify() {
    try { onChange() } catch {}
  }

  function summary() {
    const last = state.lastCheck
    if (!last || !last.time) return { text: '尚未体检', status: 'neutral' }
    const counts = last.summary || {}
    const statusText = last.status === 'ok'
      ? '全部通过'
      : last.status === 'fail'
        ? `${counts.fail ?? 0} 项检测失败`
        : `${counts.warn ?? 0} 项需关注`
    return {
      text: `上次体检 ${formatTime(last.time)} · ${statusText}`,
      status: last.status,
    }
  }

  function setTab(tab) {
    const allowed = ['check', 'domains', 'lan', 'tools']
    const target = allowed.includes(tab) ? tab : 'check'
    state.activeTab = target
    for (const button of tabs) {
      const active = button.dataset.netdiagTab === target
      button.classList.toggle('active', active)
      button.setAttribute('aria-selected', active ? 'true' : 'false')
    }
    for (const panel of panels) {
      panel.hidden = panel.id !== `netdiag-panel-${target}`
    }
  }

  function statusBadge(status, label) {
    const badge = document.createElement('span')
    badge.className = `netdiag-badge ${status || 'info'}`
    badge.textContent = label || STATUS_LABELS[status] || '提示'
    return badge
  }

  function renderCheck() {
    const updated = $('#netdiag-updated')
    const banner = $('#netdiag-summary')
    const title = $('#netdiag-summary-title')
    const copy = $('#netdiag-summary-copy')
    const itemsElement = $('#netdiag-items')
    const empty = $('#netdiag-empty')
    const last = state.lastCheck
    if (updated) updated.textContent = last?.time ? `上次体检 ${formatTime(last.time)}` : '尚未体检'
    if (banner && title && copy) {
      banner.classList.remove('neutral', 'ok', 'warn', 'fail', 'busy')
      if (state.checking) {
        banner.classList.add('busy')
        title.textContent = '正在体检…'
        copy.textContent = '正在检测网络、DNS、出口与端口映射'
      } else if (!last) {
        banner.classList.add('neutral')
        title.textContent = '尚未体检'
        copy.textContent = '点击“开始体检”，只检测不改网络设置'
      } else {
        banner.classList.add(last.status || 'neutral')
        const counts = last.summary || {}
        if (last.status === 'ok') {
          title.textContent = '全部通过'
          copy.textContent = `${counts.ok ?? 0} 项检测正常`
        } else if (last.status === 'fail') {
          title.textContent = `${counts.fail ?? 0} 项检测失败`
          copy.textContent = '请先排查标红项，再重新体检'
        } else {
          title.textContent = `${counts.warn ?? 0} 项需关注`
          copy.textContent = '存在提醒项，展开详情查看'
        }
      }
    }
    if (checkButton) {
      checkButton.disabled = state.checking
      checkButton.textContent = state.checking ? '正在体检…' : '开始体检'
    }
    for (const quickButton of $$('[data-netdiag-quick-check]')) {
      quickButton.disabled = state.checking
      quickButton.textContent = state.checking ? '正在体检…' : '开始体检'
    }
    if (!itemsElement) return
    const items = Array.isArray(last?.items) ? last.items : []
    if (empty) empty.hidden = items.length > 0 || state.checking
    itemsElement.replaceChildren(...items.map(item => {
      const row = document.createElement('article')
      row.className = 'netdiag-item'
      const main = document.createElement('div')
      main.className = 'netdiag-item-main'
      const icon = document.createElement('span')
      icon.className = `netdiag-status ${item.status || 'info'}`
      icon.textContent = STATUS_SYMBOLS[item.status] || 'i'
      icon.setAttribute('aria-hidden', 'true')
      const label = document.createElement('strong')
      label.className = 'netdiag-item-label'
      label.textContent = item.label || ''
      const summaryText = document.createElement('span')
      summaryText.className = 'netdiag-item-summary'
      summaryText.textContent = item.summary || ''
      const detailToggle = document.createElement('button')
      detailToggle.type = 'button'
      detailToggle.className = 'button secondary netdiag-detail-toggle'
      detailToggle.textContent = '详情'
      detailToggle.setAttribute('aria-expanded', 'false')
      const detail = document.createElement('div')
      detail.className = 'netdiag-detail'
      detail.hidden = true
      const pre = document.createElement('pre')
      pre.className = 'netdiag-detail-pre'
      pre.textContent = formatCheckDetail(item)
      detail.appendChild(pre)
      if (item.id === 'mappings' && Array.isArray(item.detail?.offline) && item.detail.offline.length) {
        const link = document.createElement('button')
        link.type = 'button'
        link.className = 'button secondary netdiag-detail-action'
        link.textContent = '前往端口映射'
        link.addEventListener('click', () => { location.hash = 'mappings' })
        detail.appendChild(link)
      }
      if (item.id === 'domain' && item.detail?.notSet) {
        const link = document.createElement('button')
        link.type = 'button'
        link.className = 'button secondary netdiag-detail-action'
        link.textContent = '去设置域名'
        link.addEventListener('click', () => setTab('domains'))
        detail.appendChild(link)
      }
      detailToggle.addEventListener('click', () => {
        detail.hidden = !detail.hidden
        detailToggle.textContent = detail.hidden ? '详情' : '收起'
        detailToggle.setAttribute('aria-expanded', detail.hidden ? 'false' : 'true')
      })
      main.append(icon, label, summaryText, detailToggle)
      row.append(main, detail)
      return row
    }))
  }

  function renderDomainResult() {
    const box = $('#netdiag-domain-result')
    if (!box) return
    const result = state.tempDomainResult
    if (!result) {
      box.hidden = true
      box.replaceChildren()
      return
    }
    box.hidden = false
    box.replaceChildren()
    const card = document.createElement('div')
    card.className = 'netdiag-domain-card netdiag-temp-result'
    const head = document.createElement('div')
    head.className = 'netdiag-row-main'
    const domain = document.createElement('strong')
    domain.className = 'netdiag-row-title'
    domain.textContent = result.domain || ''
    head.append(domain, statusBadge(result.status, domainStatusLabel(result.status, result.daysLeft)))
    card.appendChild(head)
    const lines = []
    if (result.dns) {
      lines.push(`DNS A：${(result.dns.a || []).join(', ') || '无'}`)
      lines.push(`DNS AAAA：${(result.dns.aaaa || []).join(', ') || '无'}`)
      if (result.dns.error) lines.push(`DNS 错误：${result.dns.error}`)
    }
    if (result.tls) {
      if (result.tls.subject) lines.push(`证书主题：${result.tls.subject}`)
      if (result.tls.issuer) lines.push(`签发者：${result.tls.issuer}`)
      if (result.tls.validTo) lines.push(`到期：${formatDate(result.tls.validTo)}（剩余 ${result.daysLeft ?? '—'} 天）`)
      if (typeof result.tls.trusted === 'boolean') lines.push(`证书链受信：${result.tls.trusted ? '是' : '否'}`)
      if (typeof result.tls.hostnameMatch === 'boolean') lines.push(`域名匹配：${result.tls.hostnameMatch ? '是' : '否'}`)
      if (result.tls.protocol) lines.push(`协议：${result.tls.protocol}${result.tls.cipher ? ` · ${result.tls.cipher}` : ''}`)
      if (result.tls.error) lines.push(`证书错误：${result.tls.error}`)
    }
    if (result.error) lines.push(`说明：${result.error}`)
    const pre = document.createElement('pre')
    pre.className = 'netdiag-detail-pre'
    pre.textContent = lines.join('\n') || '无详细信息'
    card.appendChild(pre)
    const actions = document.createElement('div')
    actions.className = 'netdiag-row-actions'
    const watched = state.watchedDomains.some(entry => entry.domain === result.domain)
    if (!watched) {
      const addButton = document.createElement('button')
      addButton.type = 'button'
      addButton.className = 'button primary'
      addButton.textContent = '加入关注'
      addButton.addEventListener('click', () => { void addDomainFromValue(result.domain) })
      actions.appendChild(addButton)
    } else {
      const setPrimary = document.createElement('button')
      setPrimary.type = 'button'
      setPrimary.className = 'button secondary'
      setPrimary.textContent = state.primaryDomain === result.domain ? '当前体检域名' : '设为体检域名'
      setPrimary.disabled = state.primaryDomain === result.domain
      setPrimary.addEventListener('click', () => { void setPrimaryDomain(result.domain) })
      actions.appendChild(setPrimary)
    }
    card.appendChild(actions)
    box.appendChild(card)
  }

  function renderDomains() {
    const input = $('#netdiag-domain-input')
    const summaryElement = $('#netdiag-domain-summary')
    const list = $('#netdiag-domain-list')
    const empty = $('#netdiag-domain-empty')
    if (summaryElement) {
      summaryElement.textContent = `关注域名（${state.watchedDomains.length}/10）${state.primaryDomain ? ` · 体检域名：${state.primaryDomain}` : ''}`
    }
    if (input) input.disabled = state.domainBusy
    for (const id of ['#netdiag-domain-check', '#netdiag-domain-add']) {
      const button = $(id)
      if (button) button.disabled = state.domainBusy
    }
    if (!list) return
    if (empty) empty.hidden = state.watchedDomains.length > 0
    list.replaceChildren(...state.watchedDomains.map(entry => {
      const card = document.createElement('article')
      card.className = 'netdiag-domain-card'
      const head = document.createElement('div')
      head.className = 'netdiag-row-main'
      const title = document.createElement('strong')
      title.className = 'netdiag-row-title'
      title.textContent = entry.domain
      head.append(title, statusBadge(entry.lastCheck?.status || 'info', entry.lastCheck ? domainStatusLabel(entry.lastCheck.status, entry.lastCheck.daysLeft) : '待检查'))
      if (state.primaryDomain === entry.domain) {
        const primary = document.createElement('span')
        primary.className = 'netdiag-primary-badge'
        primary.textContent = '体检域名'
        head.appendChild(primary)
      }
      const meta = document.createElement('p')
      meta.className = 'netdiag-row-meta'
      const last = entry.lastCheck
      if (!last) {
        meta.textContent = '尚未检查'
      } else if (last.error) {
        meta.textContent = last.error
      } else {
        meta.textContent = `剩余 ${last.daysLeft ?? '—'} 天 · 到期 ${formatDate(last.validTo)}`
      }
      const actions = document.createElement('div')
      actions.className = 'netdiag-row-actions'
      const recheck = document.createElement('button')
      recheck.type = 'button'
      recheck.className = 'button secondary'
      recheck.dataset.netdiagAction = 'recheck-domain'
      recheck.dataset.domain = entry.domain
      recheck.textContent = '重新检查'
      recheck.disabled = state.domainBusy
      actions.appendChild(recheck)
      if (state.primaryDomain !== entry.domain) {
        const primaryButton = document.createElement('button')
        primaryButton.type = 'button'
        primaryButton.className = 'button secondary'
        primaryButton.dataset.netdiagAction = 'set-primary-domain'
        primaryButton.dataset.domain = entry.domain
        primaryButton.textContent = '设为体检域名'
        primaryButton.disabled = state.domainBusy
        actions.appendChild(primaryButton)
      }
      const remove = document.createElement('button')
      remove.type = 'button'
      remove.className = 'button danger'
      remove.dataset.netdiagAction = 'delete-domain'
      remove.dataset.domain = entry.domain
      remove.textContent = '删除'
      remove.disabled = state.domainBusy
      actions.appendChild(remove)
      card.append(head, meta, actions)
      return card
    }))
    renderDomainResult()
  }

  function renderWolDevices() {
    const list = $('#netdiag-wol-list')
    const empty = $('#netdiag-wol-empty')
    if (!list) return
    if (empty) empty.hidden = state.wolDevices.length > 0
    list.replaceChildren(...state.wolDevices.map(device => {
      const row = document.createElement('article')
      row.className = 'netdiag-device-row'
      const main = document.createElement('div')
      main.className = 'netdiag-device-main'
      const name = document.createElement('strong')
      name.className = 'netdiag-device-ip'
      name.textContent = device.name || device.mac
      const mac = document.createElement('span')
      mac.className = 'netdiag-device-mac'
      mac.textContent = device.name ? device.mac : ''
      main.append(name, mac)
      const actions = document.createElement('div')
      actions.className = 'netdiag-row-actions'
      const wake = document.createElement('button')
      wake.type = 'button'
      wake.className = 'button secondary'
      wake.dataset.wolAction = 'wake'
      wake.dataset.mac = device.mac
      wake.textContent = '唤醒'
      const remove = document.createElement('button')
      remove.type = 'button'
      remove.className = 'button danger'
      remove.dataset.wolAction = 'delete'
      remove.dataset.id = device.id
      remove.textContent = '删除'
      actions.append(wake, remove)
      row.append(main, actions)
      return row
    }))
  }

  function renderLan() {
    const select = $('#netdiag-interface')
    const button = $('#netdiag-lan-button')
    const summaryElement = $('#netdiag-lan-summary')
    const devicesElement = $('#netdiag-devices')
    const empty = $('#netdiag-lan-empty')
    const interfaces = Array.isArray(state.network?.lanInterfaces) ? state.network.lanInterfaces : []
    if (select) {
      const previous = select.value
      select.replaceChildren()
      if (!interfaces.length) {
        const option = document.createElement('option')
        option.value = ''
        option.textContent = '未检测到局域网网卡'
        select.appendChild(option)
        select.disabled = true
      } else {
        select.disabled = state.scanningLan
        for (const item of interfaces) {
          const option = document.createElement('option')
          option.value = item.name
          option.textContent = `${item.name} · ${item.address}/${item.prefix}`
          select.appendChild(option)
        }
        if (previous && interfaces.some(item => item.name === previous)) select.value = previous
      }
    }
    if (button) {
      button.disabled = state.scanningLan || !interfaces.length
      button.textContent = state.scanningLan ? '正在发现…' : '发现设备'
    }
    const devices = Array.isArray(state.lanScan?.devices)
      ? state.lanScan.devices
      : (Array.isArray(state.network?.neighbors) ? state.network.neighbors : [])
    if (summaryElement) {
      if (state.scanningLan) summaryElement.textContent = '正在扫描当前局域网 /24…'
      else if (state.lanScan?.time) summaryElement.textContent = `上次发现 ${formatTime(state.lanScan.time)} · ${devices.length} 台设备`
      else if (devices.length) summaryElement.textContent = `最近邻居缓存 ${devices.length} 台（点击“发现设备”主动扫描）`
      else summaryElement.textContent = '尚未发现设备'
    }
    if (empty) empty.hidden = devices.length > 0 || state.scanningLan
    if (devicesElement) {
      devicesElement.replaceChildren(...devices.map(device => {
        const row = document.createElement('article')
        row.className = 'netdiag-device-row'
        const main = document.createElement('div')
        main.className = 'netdiag-device-main'
        const ip = document.createElement('strong')
        ip.className = 'netdiag-device-ip'
        ip.textContent = device.ip
        const mac = document.createElement('span')
        mac.className = 'netdiag-device-mac'
        mac.textContent = device.mac
        main.append(ip, mac)
        if (device.state) {
          const badge = document.createElement('span')
          badge.className = 'netdiag-badge info'
          badge.textContent = device.state.includes('REACHABLE') ? '在线' : '缓存'
          main.appendChild(badge)
        }
        const actions = document.createElement('div')
        actions.className = 'netdiag-row-actions'
        const wake = document.createElement('button')
        wake.type = 'button'
        wake.className = 'button secondary'
        wake.dataset.lanAction = 'wake'
        wake.dataset.mac = device.mac
        wake.textContent = '唤醒'
        const copy = document.createElement('button')
        copy.type = 'button'
        copy.className = 'button secondary'
        copy.dataset.lanAction = 'copy-ip'
        copy.dataset.copy = device.ip
        copy.textContent = '复制 IP'
        actions.append(wake, copy)
        row.append(main, actions)
        return row
      }))
    }
    renderWolDevices()
  }

  function renderTools() {
    for (const button of $$('[data-netdiag-tool]')) {
      const active = button.dataset.netdiagTool === state.diagMode
      button.classList.toggle('active', active)
      button.setAttribute('aria-selected', active ? 'true' : 'false')
    }
    const countSelect = $('#netdiag-count')
    const hopsSelect = $('#netdiag-hops')
    const submit = $('#netdiag-diag-submit')
    if (countSelect) countSelect.hidden = state.diagMode !== 'ping'
    if (hopsSelect) hopsSelect.hidden = state.diagMode !== 'traceroute'
    if (submit) {
      submit.disabled = state.diagBusy
      submit.textContent = state.diagBusy
        ? (state.diagMode === 'ping' ? '正在 Ping…' : '正在追踪路由…')
        : (state.diagMode === 'ping' ? '开始 Ping' : '开始 Traceroute')
    }
    const resultBox = $('#netdiag-diag-result')
    const title = $('#netdiag-diag-title')
    const summary = $('#netdiag-diag-summary')
    const pre = $('#netdiag-diag-pre')
    if (!resultBox || !title || !summary || !pre) return
    const result = state.diagResult
    if (!result) {
      resultBox.hidden = true
      title.textContent = '结果'
      summary.textContent = ''
      pre.textContent = ''
      return
    }
    resultBox.hidden = false
    const data = result.data || {}
    if (result.mode === 'ping') {
      title.textContent = `Ping 结果 · ${result.input}`
      const parts = [`目标 ${result.resolvedIp || data.target || result.input}`]
      if (Number.isFinite(data.sent)) parts.push(`发送 ${data.sent}，接收 ${data.received ?? '—'}，丢包 ${data.lossPercent ?? '—'}%`)
      if (Number.isFinite(data.avg)) parts.push(`平均 ${formatMs(data.avg)}`)
      if (data.timedOut) parts.push('执行超时')
      summary.textContent = parts.join(' · ')
      pre.textContent = Array.isArray(data.lines) && data.lines.length ? data.lines.join('\n') : '无输出'
    } else {
      title.textContent = `Traceroute 结果 · ${result.input}`
      const hops = Array.isArray(data.hops) ? data.hops : []
      const parts = [`目标 ${result.resolvedIp || data.target || result.input}`, `${hops.length} 跳`]
      parts.push(data.reached ? '已到达目标' : '未到达目标')
      if (data.timedOut) parts.push('执行超时')
      summary.textContent = parts.join(' · ')
      const lines = [`目标 ${result.resolvedIp || data.target || result.input} · 最多 ${data.maxHops ?? '—'} 跳`]
      for (const hop of hops) {
        const rtt = Array.isArray(hop.rtts) && hop.rtts.length
          ? hop.rtts.map(value => `${value} ms`).join(' / ')
          : '*'
        lines.push(`${String(hop.hop).padStart(2, ' ')}  ${hop.host || '*'}  ${rtt}`)
      }
      if (hops.length === 0) lines.push('无路由结果')
      pre.textContent = lines.join('\n')
    }
  }

  function renderAll() {
    renderCheck()
    renderDomains()
    renderLan()
    renderTools()
  }

  async function loadState() {
    try {
      const data = await request('api/netdiag')
      applyState(data)
      setAlert(checkError, '')
      renderAll()
      notify()
    } catch (error) {
      setAlert(checkError, error.message || '读取网络诊断状态失败')
      renderAll()
    }
  }

  async function checkHealth() {
    if (state.checking) return
    setTab('check')
    state.checking = true
    setAlert(checkError, '')
    renderCheck()
    notify()
    try {
      const data = await request('api/netdiag/check', { method: 'POST', body: '{}' })
      if (data?.state) applyState(data.state)
      else if (data?.lastCheck !== undefined) applyState(data)
      showToast('体检完成')
    } catch (error) {
      setAlert(checkError, error.message || '体检失败')
    } finally {
      state.checking = false
      renderCheck()
      notify()
    }
  }

  async function withDomainBusy(task) {
    if (state.domainBusy) return
    state.domainBusy = true
    setAlert(domainError, '')
    renderDomains()
    try {
      await task()
    } catch (error) {
      setAlert(domainError, error.message || '操作失败')
    } finally {
      state.domainBusy = false
      renderDomains()
    }
  }

  async function checkDomainValue(domain) {
    await withDomainBusy(async () => {
      const input = $('#netdiag-domain-input')
      const value = String(domain ?? input?.value ?? '').trim()
      if (!value) throw new Error('请输入域名')
      const data = await request('api/netdiag/domains/check', {
        method: 'POST',
        body: JSON.stringify({ domain: value }),
      })
      state.tempDomainResult = data.result || null
      if (data.state) applyState(data.state)
      if (input) input.value = data.result?.domain || value
      notify()
      renderAll()
    })
  }

  async function addDomainFromValue(domain) {
    await withDomainBusy(async () => {
      const input = $('#netdiag-domain-input')
      const value = String(domain ?? input?.value ?? '').trim()
      if (!value) throw new Error('请输入域名')
      const data = await request('api/netdiag/domains', {
        method: 'POST',
        body: JSON.stringify({ domain: value }),
      })
      if (data.state) applyState(data.state)
      state.tempDomainResult = data.result || null
      if (input) input.value = ''
      showToast('已添加关注域名')
      renderAll()
      notify()
    })
  }

  async function setPrimaryDomain(domain) {
    await withDomainBusy(async () => {
      const data = await request('api/netdiag/domains/primary', {
        method: 'POST',
        body: JSON.stringify({ domain }),
      })
      if (data.state) applyState(data.state)
      showToast('已设为体检域名')
      renderAll()
      notify()
    })
  }

  async function recheckDomain(domain) {
    await withDomainBusy(async () => {
      const data = await request('api/netdiag/domains/check', {
        method: 'POST',
        body: JSON.stringify({ domain }),
      })
      if (data.state) applyState(data.state)
      state.tempDomainResult = data.result || null
      showToast('已重新检查')
      renderAll()
      notify()
    })
  }

  async function deleteDomain(domain) {
    const confirmed = await confirmAction('删除关注域名？', `将删除「${domain}」的关注记录，不会影响飞牛上的实际证书。`, '删除')
    if (!confirmed) return
    await withDomainBusy(async () => {
      const data = await request(`api/netdiag/domains/${encodeURIComponent(domain)}`, { method: 'DELETE' })
      if (data.state) applyState(data.state)
      if (state.tempDomainResult?.domain === domain) state.tempDomainResult = null
      showToast('已删除关注域名')
      renderAll()
      notify()
    })
  }

  async function scanLan() {
    if (state.scanningLan) return
    const select = $('#netdiag-interface')
    const iface = select?.value
    if (!iface) {
      setAlert(lanError, '请选择当前局域网网卡')
      return
    }
    state.scanningLan = true
    setAlert(lanError, '')
    renderLan()
    try {
      const data = await request('api/netdiag/lan/scan', {
        method: 'POST',
        body: JSON.stringify({ interface: iface }),
      })
      state.lanScan = {
        time: data.time,
        devices: Array.isArray(data.devices) ? data.devices : [],
        interface: data.interface,
        cidr: data.cidr,
        scanned: data.scanned,
      }
      showToast(`发现 ${state.lanScan.devices.length} 台设备`)
    } catch (error) {
      setAlert(lanError, error.message || '局域网扫描失败')
    } finally {
      state.scanningLan = false
      renderLan()
    }
  }

  async function sendWolRequest(mac, errorElement, successMessage) {
    try {
      setAlert(errorElement, '')
      await request('api/netdiag/wol', { method: 'POST', body: JSON.stringify({ mac }) })
      showToast(successMessage || '已发送唤醒包')
    } catch (error) {
      setAlert(errorElement, error.message || '发送唤醒包失败')
    }
  }

  async function handleWolForm(save, sendNow) {
    const nameInput = $('#netdiag-wol-name')
    const macInput = $('#netdiag-wol-mac')
    const name = nameInput?.value.trim() || ''
    const mac = macInput?.value.trim() || ''
    setAlert(wolError, '')
    try {
      if (!mac) throw new Error('请输入正确的 MAC 地址，例如 AA:BB:CC:DD:EE:FF')
      if (save) {
        const data = await request('api/netdiag/wol-devices', {
          method: 'POST',
          body: JSON.stringify({ name, mac, sendNow }),
        })
        if (data.state) applyState(data.state)
        if (data.error) {
          setAlert(wolError, data.error)
        } else {
          showToast(sendNow && data.sent ? '已保存并发送唤醒包' : '已保存唤醒设备')
        }
        if (nameInput) nameInput.value = ''
        if (macInput) macInput.value = ''
        renderLan()
      } else {
        await request('api/netdiag/wol', { method: 'POST', body: JSON.stringify({ mac }) })
        showToast('已发送唤醒包')
      }
    } catch (error) {
      setAlert(wolError, error.message || '唤醒失败')
    }
  }

  async function deleteWolDevice(id) {
    try {
      setAlert(wolError, '')
      const data = await request(`api/netdiag/wol-devices/${encodeURIComponent(id)}`, { method: 'DELETE' })
      if (data.state) applyState(data.state)
      showToast('已删除唤醒设备')
      renderLan()
    } catch (error) {
      setAlert(wolError, error.message || '删除失败')
    }
  }

  async function runDiagnostic(event) {
    event?.preventDefault()
    if (state.diagBusy) return
    const targetInput = $('#netdiag-target')
    const target = targetInput?.value.trim() || ''
    setAlert(diagError, '')
    if (!target) {
      setAlert(diagError, '请输入目标 IP 或域名')
      return
    }
    const body = { target }
    if (state.diagMode === 'ping') body.count = Number($('#netdiag-count')?.value || 4)
    else body.maxHops = Number($('#netdiag-hops')?.value || 20)
    state.diagBusy = true
    state.diagResult = null
    renderTools()
    try {
      const data = await request(`api/netdiag/${state.diagMode}`, {
        method: 'POST',
        body: JSON.stringify(body),
      })
      state.diagResult = { mode: state.diagMode, input: target, ...data }
      renderTools()
    } catch (error) {
      setAlert(diagError, error.message || '诊断失败')
    } finally {
      state.diagBusy = false
      renderTools()
    }
  }

  function confirmAction(title, copy, confirmLabel = '确认') {
    const dialog = $('#netdiag-confirm-dialog')
    if (!dialog || typeof dialog.showModal !== 'function') {
      return Promise.resolve(root.defaultView ? root.defaultView.confirm(copy) : false)
    }
    const titleElement = $('#netdiag-confirm-title')
    const copyElement = $('#netdiag-confirm-copy')
    const okButton = $('#netdiag-confirm-ok')
    const cancelButton = $('#netdiag-confirm-cancel')
    if (titleElement) titleElement.textContent = title
    if (copyElement) copyElement.textContent = copy
    if (okButton) okButton.textContent = confirmLabel
    return new Promise(resolve => {
      let settled = false
      const finish = value => {
        if (settled) return
        settled = true
        okButton?.removeEventListener('click', onOk)
        cancelButton?.removeEventListener('click', onCancel)
        dialog.removeEventListener('close', onClose)
        if (dialog.open) dialog.close()
        resolve(value)
      }
      const onOk = () => finish(true)
      const onCancel = () => finish(false)
      const onClose = () => finish(false)
      okButton?.addEventListener('click', onOk)
      cancelButton?.addEventListener('click', onCancel)
      dialog.addEventListener('close', onClose)
      dialog.showModal()
    })
  }

  function bindEvents() {
    if (initialized) return
    initialized = true
    for (const tabButton of tabs) {
      tabButton.addEventListener('click', () => setTab(tabButton.dataset.netdiagTab))
    }
    checkButton?.addEventListener('click', () => { void checkHealth() })
    for (const quickButton of $$('[data-netdiag-quick-check]')) {
      quickButton.addEventListener('click', () => {
        if (root.defaultView) root.defaultView.location.hash = 'netdiag'
        void checkHealth()
      })
    }
    $('#netdiag-domain-check')?.addEventListener('click', () => { void checkDomainValue() })
    $('#netdiag-domain-add')?.addEventListener('click', () => { void addDomainFromValue() })
    $('#netdiag-domain-input')?.addEventListener('keydown', event => {
      if (event.key === 'Enter') {
        event.preventDefault()
        void checkDomainValue()
      }
    })
    $('#netdiag-domain-input')?.addEventListener('input', () => setAlert(domainError, ''))
    $('#netdiag-domain-list')?.addEventListener('click', event => {
      const button = event.target.closest('button[data-netdiag-action]')
      if (!button) return
      const domain = button.dataset.domain
      if (button.dataset.netdiagAction === 'recheck-domain') void recheckDomain(domain)
      if (button.dataset.netdiagAction === 'set-primary-domain') void setPrimaryDomain(domain)
      if (button.dataset.netdiagAction === 'delete-domain') void deleteDomain(domain)
    })
    $('#netdiag-lan-button')?.addEventListener('click', () => { void scanLan() })
    $('#netdiag-devices')?.addEventListener('click', event => {
      const button = event.target.closest('button[data-lan-action]')
      if (!button) return
      if (button.dataset.lanAction === 'copy-ip') void copyText(button.dataset.copy || '')
      if (button.dataset.lanAction === 'wake') void sendWolRequest(button.dataset.mac, lanError, '已发送唤醒包')
    })
    $('#netdiag-wol-list')?.addEventListener('click', event => {
      const button = event.target.closest('button[data-wol-action]')
      if (!button) return
      if (button.dataset.wolAction === 'wake') void sendWolRequest(button.dataset.mac, wolError, '已发送唤醒包')
      if (button.dataset.wolAction === 'delete') void deleteWolDevice(button.dataset.id)
    })
    $('#netdiag-wol-form')?.addEventListener('submit', event => {
      event.preventDefault()
      void handleWolForm(true, true)
    })
    $('#netdiag-wol-save')?.addEventListener('click', () => { void handleWolForm(true, false) })
    $('#netdiag-wol-only')?.addEventListener('click', () => { void handleWolForm(false, false) })
    $('#netdiag-wol-mac')?.addEventListener('input', () => setAlert(wolError, ''))
    for (const toolButton of $$('[data-netdiag-tool]')) {
      toolButton.addEventListener('click', () => {
        state.diagMode = toolButton.dataset.netdiagTool === 'traceroute' ? 'traceroute' : 'ping'
        setAlert(diagError, '')
        renderTools()
      })
    }
    $('#netdiag-diag-form')?.addEventListener('submit', event => { void runDiagnostic(event) })
    $('#netdiag-gateway-fill')?.addEventListener('click', () => {
      const gateway = state.network?.gateway
      const target = $('#netdiag-target')
      if (gateway && target) {
        target.value = gateway
        setAlert(diagError, '')
      } else {
        showToast('未检测到默认网关')
      }
    })
    $('#netdiag-diag-copy')?.addEventListener('click', () => {
      const title = $('#netdiag-diag-title')?.textContent || ''
      const summary = $('#netdiag-diag-summary')?.textContent || ''
      const pre = $('#netdiag-diag-pre')?.textContent || ''
      void copyText([title, summary, pre].filter(Boolean).join('\n'))
    })
    $('#netdiag-diag-clear')?.addEventListener('click', () => {
      state.diagResult = null
      setAlert(diagError, '')
      renderTools()
    })
  }

  bindEvents()
  setTab('check')
  renderAll()
  void loadState()

  return {
    summary,
    refresh: loadState,
    checkHealth,
    setTab,
  }
}
