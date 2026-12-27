const TYPE_LABELS = {
  bundled: '随包应用',
  declarative: '声明式应用',
  external: '独立应用',
}
const SOURCE_TYPE_LABELS = {
  builtin: '内置目录',
  github: 'GitHub',
  gitee: 'Gitee',
  declarative: '第三方',
}
const EDITION_LABELS = {
  standard: '标准版（商店默认，不含 Root）',
  advanced: '高级版（独立分发 / 本地构建）',
}
const CHANNEL_LABELS = {
  local: '本地开发版',
  store: '飞牛应用商城',
  independent: '独立分发',
}

function element(tag, className = '', text = '') {
  const node = document.createElement(tag)
  if (className) node.className = className
  if (text) node.textContent = text
  return node
}

function formatDate(value) {
  if (!value) return '—'
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return String(value)
  return date.toLocaleString('zh-CN', { hour12: false })
}

function shortFingerprint(value) {
  if (!value) return '—'
  return `${value.slice(0, 12)}…${value.slice(-8)}`
}

function permissionSummary(app) {
  const permissions = app.permissions || []
  if (!permissions.length) return app.installed ? '无需额外权限' : '安装时校验权限清单'
  return permissions.map(item => item.capability).join('、')
}

export function createAppsController({
  api,
  setView,
  getCurrentView,
  onAppsChanged,
  showToast,
}) {
  const state = {
    apps: [],
    sources: [],
    revision: 0,
    repairRequired: false,
    repairMessage: '',
    filter: 'all',
    query: '',
    about: null,
    sourcePreview: null,
    confirmAction: null,
    activeAppId: null,
    activeDetail: null,
    actionResults: {},
    actionBusy: new Set(),
    loadingApps: false,
    updateBusy: false,
    sourceBusy: false,
  }

  const nav = document.querySelector('#my-apps-nav')
  const appsGrid = document.querySelector('#apps-grid')
  const appsError = document.querySelector('#apps-error')
  const appsStatus = document.querySelector('#apps-status')
  const sourceList = document.querySelector('#apps-sources-list')
  const appsCount = document.querySelector('#apps-count')
  const repairBanner = document.querySelector('#apps-repair-banner')
  const repairMessage = document.querySelector('#apps-repair-message')
  const filterTabs = [...document.querySelectorAll('#apps-filter-tabs [data-app-filter]')]
  const searchInput = document.querySelector('#apps-search')
  const sourceDialog = document.querySelector('#source-dialog')
  const sourceForm = document.querySelector('#source-form')
  const sourcePreview = document.querySelector('#source-preview')
  const sourceError = document.querySelector('#source-error')
  const sourceConfirm = document.querySelector('#source-confirm-button')
  const actionDialog = document.querySelector('#app-action-dialog')
  const actionTitle = document.querySelector('#app-action-title')
  const actionBody = document.querySelector('#app-action-body')
  const actionError = document.querySelector('#app-action-error')
  const actionConfirm = document.querySelector('#app-action-confirm')
  const updateDialog = document.querySelector('#update-dialog')
  const updateBody = document.querySelector('#update-dialog-body')
  const appViewTitle = document.querySelector('#app-view-title')
  const appViewMeta = document.querySelector('#app-view-meta')
  const appViewBody = document.querySelector('#app-view-body')
  const appViewError = document.querySelector('#app-view-error')
  const appViewRefresh = document.querySelector('#app-view-refresh')
  const appViewUninstall = document.querySelector('#app-view-uninstall')

  function showAppsError(message) {
    if (!appsError) return
    appsError.textContent = message || ''
    appsError.hidden = !message
  }

  function setStatus(message) {
    if (appsStatus) appsStatus.textContent = message || ''
  }

  function appById(id) {
    return state.apps.find(app => app.id === id) || null
  }

  function installedApp(id) {
    return state.apps.find(app => app.id === id && app.installed) || null
  }

  function syncActiveClass() {
    const current = getCurrentView()
    for (const item of document.querySelectorAll('#my-apps-nav .side-item')) {
      const view = item.dataset.view || ''
      const active = view === current || (view.startsWith('app/') && view === current)
      item.classList.toggle('active', active)
    }
  }

  function renderNavigation() {
    if (!nav) return
    const installed = state.apps.filter(app => app.installed)
    const current = getCurrentView()
    nav.replaceChildren()
    if (!installed.length) {
      const empty = element('p', 'side-apps-empty', '暂无应用，前往底部“应用列表”安装')
      nav.append(empty)
    } else {
      for (const app of installed) {
        const view = app.builtin ? app.entry.view : `app/${app.id}`
        const button = element('button', 'side-item')
        button.type = 'button'
        button.dataset.view = view
        button.dataset.appId = app.id
        if (current === view) button.classList.add('active')
        if (app.iconUrl && app.icon === 'icon.png') {
          const image = document.createElement('img')
          image.className = 'side-app-icon'
          image.src = app.iconUrl
          image.alt = ''
          button.append(image)
        } else {
          button.append(element('span', 'side-icon', app.icon || '◈'))
        }
        button.append(element('span', 'side-app-name', app.name))
        nav.append(button)
      }
    }
    if (appsCount) appsCount.textContent = String(installed.length)
  }

  function renderSources() {
    if (!sourceList) return
    const children = []
    const builtin = element('article', 'apps-source-item apps-source-builtin')
    const builtinMain = element('div', 'apps-source-main')
    builtinMain.append(
      element('strong', '', '飞牛工具箱内置目录'),
      element('p', 'form-note', '随签名主包发布的官方应用，离线可用；无需联网或信任配置。'),
    )
    const builtinActions = element('div', 'apps-source-actions')
    if (state.about?.repos?.github) {
      const github = element('button', 'button secondary', '添加 GitHub 官方源')
      github.type = 'button'
      github.dataset.sourcePreset = 'github'
      builtinActions.append(github)
    }
    if (state.about?.repos?.gitee) {
      const gitee = element('button', 'button secondary', '添加 Gitee 官方源')
      gitee.type = 'button'
      gitee.dataset.sourcePreset = 'gitee'
      builtinActions.append(gitee)
    }
    builtin.append(builtinMain, builtinActions)
    children.push(builtin)
    for (const source of state.sources) {
      const item = element('article', `apps-source-item${source.paused ? ' paused' : ''}`)
      const main = element('div', 'apps-source-main')
      const head = element('div', 'apps-source-head')
      head.append(
        element('strong', '', source.name || source.id),
        element('span', 'app-badge', SOURCE_TYPE_LABELS[source.platform] || source.platform),
        source.paused ? element('span', 'app-badge warn', '已暂停') : element('span', 'app-badge ok', '已启用'),
      )
      const meta = element('p', 'form-note')
      meta.textContent = `${source.owner}/${source.repo} · 分支 ${source.branch} · ${source.dir || '根目录'} · ${source.entriesCount ?? source.entries ?? 0} 个应用 · 指纹 ${shortFingerprint(source.fingerprint)}`
      const line = element('p', 'form-note')
      line.textContent = `目录序号 ${source.sequence} · 最近刷新 ${formatDate(source.lastRefreshAt)}${source.lastError ? ` · 上次错误：${source.lastError}` : ''}`
      main.append(head, meta, line)
      const actions = element('div', 'apps-source-actions')
      const refresh = element('button', 'button secondary', '刷新')
      refresh.type = 'button'
      refresh.dataset.sourceAction = 'refresh'
      refresh.dataset.sourceId = source.id
      refresh.disabled = state.sourceBusy || source.paused
      const pause = element('button', 'button secondary', source.paused ? '继续' : '暂停')
      pause.type = 'button'
      pause.dataset.sourceAction = 'toggle'
      pause.dataset.sourceId = source.id
      pause.disabled = state.sourceBusy
      const remove = element('button', 'button secondary danger-text', '移除')
      remove.type = 'button'
      remove.dataset.sourceAction = 'remove'
      remove.dataset.sourceId = source.id
      remove.disabled = state.sourceBusy
      actions.append(refresh, pause, remove)
      item.append(main, actions)
      children.push(item)
    }
    sourceList.replaceChildren(...children)
  }

  function filteredApps() {
    const query = state.query.trim().toLowerCase()
    return state.apps.filter(app => {
      if (state.filter === 'installed' && !app.installed) return false
      if (state.filter === 'updates' && !app.updateAvailable) return false
      if (state.filter === 'official' && !app.builtin) return false
      if (state.filter === 'thirdparty' && app.builtin) return false
      if (!query) return true
      const haystack = [
        app.name,
        app.summary,
        app.id,
        app.publisherId,
        app.publisherName,
        app.source?.name,
      ].filter(Boolean).join(' ').toLowerCase()
      return haystack.includes(query)
    })
  }

  function appIcon(app) {
    if (app.iconUrl && app.icon === 'icon.png') {
      const image = document.createElement('img')
      image.className = 'app-card-icon'
      image.src = app.iconUrl
      image.alt = ''
      image.addEventListener('error', () => {
        const fallback = element('div', 'app-card-icon app-icon-fallback', '◈')
        image.replaceWith(fallback)
      })
      return image
    }
    return element('div', 'app-card-icon app-icon-fallback', app.icon || '◈')
  }

  function renderAppsGrid() {
    if (!appsGrid) return
    const list = filteredApps()
    if (state.repairRequired) {
      appsGrid.replaceChildren()
      return
    }
    if (!list.length) {
      const empty = element('div', 'empty apps-empty')
      empty.append(
        element('h3', '', state.query || state.filter !== 'all' ? '没有符合条件的应用' : '应用列表为空'),
        element('p', '', state.query || state.filter !== 'all' ? '调整筛选或搜索条件，或从底部添加 GitHub / Gitee 应用源。' : '点击右上角“添加应用源”接入第三方仓库。'),
      )
      appsGrid.replaceChildren(empty)
      return
    }
    const cards = list.map(app => {
      const card = element('article', `app-card${app.installed ? ' installed' : ''}`)
      card.dataset.appId = app.id
      const head = element('div', 'app-card-head')
      head.append(appIcon(app))
      const titleWrap = element('div', 'app-card-title')
      const titleRow = element('div', 'app-card-title-row')
      titleRow.append(element('h3', '', app.name))
      titleRow.append(element('span', 'app-version', app.installed && app.installedVersion && app.installedVersion !== app.latestVersion
        ? `v${app.installedVersion} → v${app.latestVersion}`
        : `v${app.installed ? app.installedVersion : app.latestVersion}`))
      titleWrap.append(titleRow)
      const meta = element('p', 'app-card-meta')
      meta.textContent = `${SOURCE_TYPE_LABELS[app.source?.kind] || app.source?.name || '内置'} · ${app.publisherName || app.publisherId || '未知发布者'}`
      titleWrap.append(meta)
      head.append(titleWrap)
      card.append(head, element('p', 'app-card-summary', app.summary))
      const badges = element('div', 'app-card-badges')
      badges.append(element('span', 'app-badge', app.appTypeLabel || TYPE_LABELS[app.type] || app.type))
      if (app.installed) badges.append(element('span', 'app-badge ok', '已安装'))
      if (app.updateAvailable) badges.append(element('span', 'app-badge warn', '可更新'))
      if (app.sourcePaused && !app.builtin) badges.append(element('span', 'app-badge warn', '来源暂停'))
      if (app.runtime?.background) badges.append(element('span', 'app-badge', '有后台任务'))
      const perm = element('span', 'app-permission-hint')
      perm.textContent = permissionSummary(app)
      badges.append(perm)
      card.append(badges)
      const actions = element('div', 'app-card-actions')
      if (app.installed) {
        const open = element('button', 'button primary', '打开')
        open.type = 'button'
        open.dataset.appAction = 'open'
        open.dataset.appId = app.id
        actions.append(open)
        if (app.updateAvailable) {
          const update = element('button', 'button secondary', '更新')
          update.type = 'button'
          update.dataset.appAction = 'update'
          update.dataset.appId = app.id
          update.disabled = Boolean(app.sourcePaused)
          if (app.sourcePaused) update.title = '应用源已暂停，无法更新'
          actions.append(update)
        }
        const uninstall = element('button', 'button secondary danger-text', '卸载')
        uninstall.type = 'button'
        uninstall.dataset.appAction = 'uninstall'
        uninstall.dataset.appId = app.id
        actions.append(uninstall)
      } else {
        const install = element('button', 'button primary', '安装')
        install.type = 'button'
        install.dataset.appAction = 'install'
        install.dataset.appId = app.id
        install.disabled = Boolean(app.sourcePaused) || state.repairRequired
        if (app.sourcePaused) install.title = '应用源已暂停，请先恢复来源'
        actions.append(install)
      }
      card.append(actions)
      return card
    })
    appsGrid.replaceChildren(...cards)
  }

  function renderAppsView() {
    if (repairBanner) {
      repairBanner.hidden = !state.repairRequired
      if (repairMessage) repairMessage.textContent = state.repairMessage || '应用注册表需要修复'
    }
    for (const tab of filterTabs) {
      const active = tab.dataset.appFilter === state.filter
      tab.classList.toggle('active', active)
      tab.setAttribute('aria-selected', active ? 'true' : 'false')
    }
    const installedCount = state.apps.filter(app => app.installed).length
    const updateCount = state.apps.filter(app => app.updateAvailable).length
    setStatus(`共 ${state.apps.length} 个应用 · 已安装 ${installedCount} 个 · 可更新 ${updateCount} 个 · 已配置 ${state.sources.length} 个第三方应用源`)
    renderSources()
    renderAppsGrid()
  }

  function updateAboutUi() {
    const about = state.about
    if (!about) return
    const versionText = `v${about.version}`
    for (const id of ['sidebar-version', 'about-version']) {
      const node = document.getElementById(id)
      if (node) node.textContent = versionText
    }
    const channel = document.getElementById('about-channel')
    if (channel) channel.textContent = CHANNEL_LABELS[about.channel] || about.channel || '开发版'
    const edition = document.getElementById('about-edition')
    if (edition) edition.textContent = EDITION_LABELS[about.edition] || about.edition || '高级版'
    const github = document.getElementById('footer-github')
    const gitee = document.getElementById('footer-gitee')
    const aboutGithub = document.getElementById('about-github')
    const aboutGitee = document.getElementById('about-gitee')
    if (about.repos?.github) {
      for (const node of [github, aboutGithub]) if (node) node.href = about.repos.github
    }
    if (about.repos?.gitee) {
      for (const node of [gitee, aboutGitee]) if (node) node.href = about.repos.gitee
    }
    renderUpdateStatus()
  }

  function updateResult() {
    return state.about?.lastResult || null
  }

  function updateText(result) {
    if (!result) return '尚未检查更新'
    if (result.ok === false) return '检查失败，点击重试'
    if (result.available) return `发现新版本 v${result.latestVersion}，点击查看`
    return `已是最新版本 v${result.currentVersion}`
  }

  function renderUpdateStatus() {
    const result = updateResult()
    const text = state.updateBusy ? '正在检测更新…' : updateText(result)
    const footerStatus = document.getElementById('footer-update-status')
    if (footerStatus) {
      footerStatus.textContent = text
      footerStatus.classList.toggle('has-update', Boolean(result?.ok && result.available))
      footerStatus.classList.toggle('is-error', Boolean(result?.ok === false))
      footerStatus.title = result?.error || (result?.source ? `检查来源：${result.source}` : '')
    }
    const aboutStatus = document.getElementById('about-update-status')
    if (aboutStatus) aboutStatus.textContent = text
    const aboutMessage = document.getElementById('about-update-message')
    if (aboutMessage) {
      aboutMessage.textContent = result?.ok && result.available
        ? `最新版本 v${result.latestVersion}（${result.releasedAt || '发布日期未知'}）`
        : (result?.ok === false ? result.error || '检查更新失败' : '')
    }
    const button = document.getElementById('footer-update-check')
    if (button) button.disabled = state.updateBusy
    const aboutButton = document.getElementById('about-update-check')
    if (aboutButton) aboutButton.disabled = state.updateBusy
  }

  function openDialog(dialog) {
    if (!dialog || dialog.open) return
    if (typeof dialog.showModal === 'function') dialog.showModal()
    else dialog.setAttribute('open', '')
  }

  function closeDialog(dialog) {
    if (!dialog) return
    if (typeof dialog.close === 'function') dialog.close()
    else dialog.removeAttribute('open')
  }

  function showConfirm({ title, description, details = [], confirmLabel = '确认', danger = false, onConfirm }) {
    state.confirmAction = onConfirm
    if (actionTitle) actionTitle.textContent = title
    if (actionError) {
      actionError.textContent = ''
      actionError.hidden = true
    }
    if (actionBody) {
      const children = []
      if (description) children.push(element('p', '', description))
      if (details.length) {
        const list = element('ul', 'app-action-details')
        for (const detail of details) list.append(element('li', '', detail))
        children.push(list)
      }
      actionBody.replaceChildren(...children)
    }
    if (actionConfirm) {
      actionConfirm.textContent = confirmLabel
      actionConfirm.className = `button ${danger ? 'danger' : 'primary'}`
      actionConfirm.disabled = false
    }
    openDialog(actionDialog)
  }

  async function refreshApps({ notify = false } = {}) {
    if (state.loadingApps) return
    state.loadingApps = true
    try {
      const data = await api('api/apps')
      state.apps = Array.isArray(data.apps) ? data.apps : []
      state.sources = Array.isArray(data.sources) ? data.sources : []
      state.revision = data.revision || 0
      state.repairRequired = Boolean(data.repairRequired)
      state.repairMessage = data.repairMessage || ''
      showAppsError('')
      renderNavigation()
      renderAppsView()
      if (notify) await onAppsChanged()
    } catch (error) {
      showAppsError(error.message || '读取应用列表失败')
    } finally {
      state.loadingApps = false
    }
  }

  async function loadAbout() {
    try {
      state.about = await api('api/about')
      updateAboutUi()
    } catch (error) {
      const footerStatus = document.getElementById('footer-update-status')
      if (footerStatus) footerStatus.textContent = '版本信息读取失败'
    }
  }

  function openUpdateDialog() {
    const result = updateResult()
    if (!updateBody) return
    const children = []
    if (!result) {
      children.push(element('p', '', '尚未检查更新。'))
    } else if (result.ok === false) {
      children.push(element('p', '', result.error || '检查更新失败，请检查网络后重试。'))
    } else {
      const rows = element('dl', 'about-list')
      const row = (label, value) => {
        const wrap = document.createElement('div')
        wrap.append(element('dt', '', label), element('dd', '', value))
        rows.append(wrap)
      }
      row('当前版本', `v${result.currentVersion}`)
      row('最新版本', `v${result.latestVersion}`)
      row('发布日期', result.releasedAt || '—')
      row('检查来源', result.source || '—')
      children.push(rows)
      if (result.notes?.length) {
        const notes = element('ul', 'update-notes')
        for (const note of result.notes) notes.append(element('li', '', note))
        children.push(notes)
      }
      if (result.available) {
        children.push(element('p', 'form-note', state.about?.edition === 'standard'
          ? '商城标准版由飞牛应用中心升级；选择高级版需管理员在受支持的安装流程中确认，本页不会自动替换程序。'
          : '独立分发版请从发布页下载签名包并按发布说明升级；工具箱只检查版本，不会自动替换程序。'))
        const links = element('div', 'update-links')
        if (result.releaseUrl) {
          const link = element('a', 'button primary', '打开发布页')
          link.href = result.releaseUrl
          link.target = '_blank'
          link.rel = 'noopener noreferrer'
          link.dataset.external = ''
          links.append(link)
        }
        if (result.changelogUrl) {
          const link = element('a', 'button secondary', '查看更新日志')
          link.href = result.changelogUrl
          link.target = '_blank'
          link.rel = 'noopener noreferrer'
          link.dataset.external = ''
          links.append(link)
        }
        if (links.childNodes.length) children.push(links)
      } else {
        children.push(element('p', 'form-note', '当前已是最新可用版本。'))
      }
      if (result.editions?.advanced) {
        children.push(element('p', 'form-note', `高级版选项：v${result.editions.advanced.version}${result.editions.advanced.available ? '（需管理员确认后按支持的安装方式升级）' : '（当前不可用）'}`))
      }
    }
    updateBody.replaceChildren(...children)
    openDialog(updateDialog)
  }

  async function checkUpdate({ force = true, silent = false } = {}) {
    if (state.updateBusy) return null
    state.updateBusy = true
    renderUpdateStatus()
    try {
      const result = await api('api/update/check', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ force }),
      })
      state.about = { ...(state.about || {}), version: result.currentVersion, edition: result.edition, channel: result.channel, lastResult: result }
      updateAboutUi()
      if (!silent) {
        showToast(result.available ? `发现新版本 v${result.latestVersion}` : `当前已是最新版本 v${result.currentVersion}`)
        openUpdateDialog()
      }
      return result
    } catch (error) {
      state.about = { ...(state.about || {}), lastResult: { ok: false, error: error.message || '检查更新失败', currentVersion: state.about?.version } }
      renderUpdateStatus()
      if (!silent) showToast(error.message || '检查更新失败')
      return null
    } finally {
      state.updateBusy = false
      renderUpdateStatus()
    }
  }

  async function confirmInstall(app, updating = false) {
    const details = [
      `应用：${app.name}（${app.id}）`,
      `版本：${updating ? `${app.installedVersion} → ${app.latestVersion}` : app.latestVersion}`,
      `来源：${app.source?.name || '内置目录'}`,
      `发布者：${app.publisherName || app.publisherId || '飞牛工具箱'}`,
      `权限：${permissionSummary(app)}`,
    ]
    if (!app.builtin) {
      details.push('安装前将校验来源指纹、Ed25519 签名、包摘要与安全解包限制。')
      details.push('声明式应用只能请求已授权能力，后台运行固定为关闭。')
    }
    showConfirm({
      title: updating ? `更新「${app.name}」` : `安装「${app.name}」`,
      description: updating ? '更新会替换应用版本并保留可用设置；不会改变工具箱版本类型。' : '安装后应用会自动加入左侧“我的应用”，无需修改壳代码。',
      details,
      confirmLabel: updating ? '确认更新' : '确认安装',
      async onConfirm() {
        const endpoint = `api/apps/${encodeURIComponent(app.id)}/${updating ? 'update' : 'install'}`
        async function submit(acceptPermissions, reviewedPermissions = []) {
          return api(endpoint, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
              sourceId: app.sourceId,
              acceptPermissions,
              ...(reviewedPermissions.length ? { reviewedPermissions } : {}),
            }),
          })
        }
        try {
          await submit(Boolean(app.builtin))
        } catch (error) {
          if (!['PERMISSIONS_REVIEW_REQUIRED', 'PERMISSIONS_REQUIRED'].includes(error.code)) throw error
          const details = error.details || {}
          const added = Array.isArray(details.addedPermissions) ? details.addedPermissions : []
          const permissions = added.length ? added : (Array.isArray(details.permissions) ? details.permissions : [])
          showConfirm({
            title: added.length ? `「${app.name}」更新新增权限` : `确认「${app.name}」申请的权限`,
            description: added.length
              ? '本次更新新增以下权限，必须由管理员逐项确认后才会替换当前可信版本：'
              : '应用安装前需要管理员确认以下权限，拒绝或关闭面板不会安装或授予权限：',
            details: permissions.map(item => `${item.capability}：${item.reason}`),
            confirmLabel: added.length ? '确认权限并更新' : '确认权限并安装',
            async onConfirm() {
              await submit(true, permissions.map(item => item.capability))
            },
          })
          return { reopen: true }
        }
      },
    })
  }

  function confirmUninstall(app) {
    const current = installedApp(app.id)
    if (!current) return
    showConfirm({
      title: `卸载「${current.name}」`,
      description: '卸载后应用会立即从“我的应用”移除，并停止该应用对应的后台任务、入口与定时检查；重启后不会自动恢复。',
      details: [
        current.builtin
          ? '内置应用的安装材料仍随工具箱签名包存在，可离线重新安装；映射、诊断或监控等历史数据默认保留。'
          : '声明式应用包与可写缓存会被清除；已授予的权限一并撤销，重新安装需重新确认。',
        '卸载不是“隐藏菜单”：完成前会先停止对应任务并核对后台资源。',
      ],
      confirmLabel: '确认卸载',
      danger: true,
      async onConfirm() {
        const result = await api(`api/apps/${encodeURIComponent(current.id)}/uninstall`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({}),
        })
        if (state.activeAppId === current.id) {
          closeAppView()
          setView('home')
        }
        if (current.builtin && getCurrentView() === current.entry?.view) setView('home')
        return result
      },
    })
  }

  function openApp(app) {
    if (!app.installed) return
    const view = app.builtin ? app.entry.view : `app/${app.id}`
    setView(view)
  }

  function resetSourcePreview() {
    state.sourcePreview = null
    if (sourcePreview) {
      sourcePreview.hidden = true
      sourcePreview.replaceChildren()
    }
    if (sourceConfirm) sourceConfirm.disabled = true
    if (sourceError) {
      sourceError.textContent = ''
      sourceError.hidden = true
    }
  }

  function openSourceDialog(prefillUrl = '') {
    if (!sourceForm) return
    sourceForm.reset()
    const urlInput = document.querySelector('#source-url')
    if (urlInput) urlInput.value = prefillUrl || ''
    const dir = document.querySelector('#source-dir')
    if (dir) dir.value = 'toolbox'
    resetSourcePreview()
    openDialog(sourceDialog)
  }

  function sourcePayloadFromForm() {
    const url = document.querySelector('#source-url')?.value.trim() || ''
    const branch = document.querySelector('#source-branch')?.value.trim() || ''
    const dirValue = document.querySelector('#source-dir')?.value.trim() || ''
    return {
      url,
      ...(branch ? { branch } : {}),
      ...(dirValue !== 'toolbox' ? { dir: dirValue } : {}),
    }
  }

  async function previewSource(event) {
    event?.preventDefault()
    if (state.sourceBusy) return
    if (sourceError) {
      sourceError.textContent = ''
      sourceError.hidden = true
    }
    const payload = sourcePayloadFromForm()
    if (!payload.url) {
      if (sourceError) {
        sourceError.textContent = '请输入 GitHub 或 Gitee 仓库地址'
        sourceError.hidden = false
      }
      return
    }
    state.sourceBusy = true
    if (sourceConfirm) sourceConfirm.disabled = true
    const previewButton = document.querySelector('#source-preview-button')
    if (previewButton) previewButton.disabled = true
    try {
      const preview = await api('api/sources/preview', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(payload),
      })
      state.sourcePreview = { ...preview, request: payload }
      if (sourcePreview) {
        const children = []
        const title = element('strong', '', `${preview.name}（${preview.sourceId}）`)
        const info = element('p', 'form-note')
        info.textContent = `${preview.platform} · ${preview.owner}/${preview.repo} · 分支 ${preview.branch} · 目录 ${preview.dir || '根目录'}`
        const fp = element('p', 'form-note')
        fp.textContent = `来源指纹 ${preview.fingerprint}`
        const keyLine = element('p', 'form-note')
        keyLine.textContent = `签名密钥 ${preview.keyIds.join('、') || '—'} · 索引序号 ${preview.sequence} · 有效期至 ${formatDate(preview.expiresAt)}`
        const list = element('p', 'form-note')
        list.textContent = `可预览应用 ${preview.entriesCount} 个：${preview.entries.map(entry => `${entry.name} v${entry.version}`).join('、') || '无'}`
        children.push(title, info, fp, keyLine, list)
        if (preview.alreadyAdded) children.push(element('p', 'alert error', '该应用源已经添加。'))
        sourcePreview.replaceChildren(...children)
        sourcePreview.hidden = false
      }
      if (sourceConfirm) sourceConfirm.disabled = Boolean(preview.alreadyAdded)
    } catch (error) {
      resetSourcePreview()
      if (sourceError) {
        sourceError.textContent = error.message || '来源预览失败'
        sourceError.hidden = false
      }
    } finally {
      state.sourceBusy = false
      if (previewButton) previewButton.disabled = false
    }
  }

  async function confirmAddSource() {
    const preview = state.sourcePreview
    if (!preview || state.sourceBusy) return
    state.sourceBusy = true
    if (sourceConfirm) sourceConfirm.disabled = true
    try {
      const payload = {
        ...preview.request,
        fingerprint: preview.fingerprint,
      }
      const data = await api('api/sources', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(payload),
      })
      state.apps = Array.isArray(data.apps) ? data.apps : state.apps
      state.sources = Array.isArray(data.sources) ? data.sources : state.sources
      state.revision = data.revision || state.revision
      closeDialog(sourceDialog)
      state.sourcePreview = null
      renderNavigation()
      renderAppsView()
      showToast(`已添加应用源「${preview.name}」，可在应用列表查看并安装其中的应用`)
      await onAppsChanged()
    } catch (error) {
      if (sourceError) {
        sourceError.textContent = error.message || '添加应用源失败'
        sourceError.hidden = false
      }
    } finally {
      state.sourceBusy = false
      if (sourceConfirm) sourceConfirm.disabled = false
    }
  }

  async function handleSourceAction(action, sourceId) {
    const source = state.sources.find(item => item.id === sourceId)
    if (!source) return
    if (action === 'remove') {
      showConfirm({
        title: `移除应用源「${source.name}」`,
        description: '移除后已安装的应用会保留但冻结更新，之后无法再从该源安装或刷新。',
        details: [
          `仓库：${source.owner}/${source.repo} · 分支 ${source.branch}`,
          '不会自动卸载已安装应用；如需彻底停止其入口与任务，请到应用卡片单独卸载。',
        ],
        confirmLabel: '移除应用源',
        danger: true,
        async onConfirm() {
          const encoded = encodeURIComponent(source.id)
          const data = await api(`api/sources/${encoded}`, {
            method: 'DELETE',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({}),
          })
          state.apps = data.apps || []
          state.sources = data.sources || []
          state.revision = data.revision || state.revision
          renderNavigation()
          renderAppsView()
          await onAppsChanged()
          if (data.installedRetained?.length) showToast(`已移除应用源，保留已安装应用 ${data.installedRetained.length} 个`)
        },
      })
      return
    }
    state.sourceBusy = true
    renderSources()
    try {
      const encoded = encodeURIComponent(source.id)
      let data
      if (action === 'refresh') {
        data = await api(`api/sources/${encoded}/refresh`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({}),
        })
      } else if (action === 'toggle') {
        data = await api(`api/sources/${encoded}`, {
          method: 'PATCH',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ paused: !source.paused }),
        })
      }
      if (data) {
        state.apps = data.apps || state.apps
        state.sources = data.sources || state.sources
        state.revision = data.revision || state.revision
        renderNavigation()
        renderAppsView()
        await onAppsChanged()
        showToast(action === 'refresh' ? `已刷新「${source.name}」` : (source.paused ? `已继续「${source.name}」` : `已暂停「${source.name}」，不再联网`))
      }
    } catch (error) {
      showAppsError(error.message || '应用源操作失败')
      await refreshApps()
    } finally {
      state.sourceBusy = false
      renderSources()
    }
  }

  async function refreshAllSources() {
    if (state.loadingApps) return
    state.loadingApps = true
    if (appsStatus) appsStatus.textContent = '正在刷新目录…'
    const button = document.querySelector('#apps-refresh')
    if (button) button.disabled = true
    try {
      const data = await api('api/apps/refresh', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({}),
      })
      state.apps = Array.isArray(data.apps) ? data.apps : state.apps
      state.sources = Array.isArray(data.sources) ? data.sources : state.sources
      state.revision = data.revision || state.revision
      const failed = (data.outcomes || []).filter(item => !item.ok)
      renderNavigation()
      renderAppsView()
      await onAppsChanged()
      if (failed.length) showAppsError(`部分应用源刷新失败：${failed.map(item => item.error || item.id).join('；')}`)
      else showToast('目录已刷新')
    } catch (error) {
      showAppsError(error.message || '刷新目录失败')
    } finally {
      state.loadingApps = false
      if (button) button.disabled = false
    }
  }

  async function repairRegistry() {
    showConfirm({
      title: '重置应用注册表',
      description: '此操作会恢复到首次安装状态（默认安装网络诊断与系统监控），并清除第三方应用源与声明式应用安装记录。',
      details: [
        '现有端口映射、网络诊断、监控历史和存储扫描数据文件不会被删除。',
        '如果注册表损坏且无法修复，请在使用前备份应用数据目录。',
      ],
      confirmLabel: '确认重置',
      danger: true,
      async onConfirm() {
        const data = await api('api/apps/repair', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ confirm: '重置应用注册表' }),
        })
        state.apps = data.apps || []
        state.sources = data.sources || []
        state.revision = data.revision || 0
        state.repairRequired = false
        state.repairMessage = ''
        renderNavigation()
        renderAppsView()
        await onAppsChanged()
      },
    })
  }

  function closeAppView() {
    state.activeAppId = null
    state.activeDetail = null
    state.actionResults = {}
    state.actionBusy.clear()
    if (appViewError) {
      appViewError.textContent = ''
      appViewError.hidden = true
    }
    if (appViewBody) appViewBody.replaceChildren()
    if (appViewTitle) appViewTitle.textContent = '应用'
    if (appViewMeta) appViewMeta.textContent = ''
  }

  function resolveBinding(binding) {
    if (typeof binding !== 'string') return undefined
    const [actionId, field] = binding.split('.')
    const result = state.actionResults[actionId]
    if (!result || !Object.hasOwn(result, field)) return undefined
    return result[field]
  }

  function formatValue(value, unit = '') {
    if (value === undefined || value === null || value === '') return '—'
    if (typeof value === 'number') {
      const rendered = Number.isInteger(value) ? String(value) : value.toFixed(1)
      return `${rendered}${unit ? ` ${unit}` : ''}`
    }
    return `${value}${unit ? ` ${unit}` : ''}`
  }

  function renderDeclarativeBody() {
    if (!appViewBody) return
    const detail = state.activeDetail
    if (!detail) {
      appViewBody.replaceChildren(element('p', 'form-note', '正在读取应用页面…'))
      return
    }
    const { manifest, view } = detail
    if (appViewTitle) appViewTitle.textContent = manifest.name
    if (appViewMeta) {
      appViewMeta.textContent = `${manifest.summary} · v${manifest.version} · ${manifest.publisherId} · ${manifest.license || '许可未声明'}`
    }
    const children = []
    for (const block of view.blocks || []) {
      if (block.type === 'gauge') {
        const card = element('section', 'declarative-card declarative-gauge')
        card.append(element('p', 'declarative-label', block.label))
        const value = resolveBinding(block.value)
        const valueLine = element('p', 'declarative-value', formatValue(value, block.unit))
        card.append(valueLine)
        const progress = document.createElement('progress')
        progress.className = 'declarative-progress'
        progress.max = block.max || 100
        progress.min = block.min || 0
        if (typeof value === 'number' && Number.isFinite(value)) progress.value = Math.min(progress.max, Math.max(progress.min, value))
        else progress.value = 0
        card.append(progress)
        const range = element('p', 'form-note', `${block.min ?? 0} – ${block.max ?? 100}${block.unit ? ` ${block.unit}` : ''}`)
        card.append(range)
        children.push(card)
      } else if (block.type === 'stat') {
        const card = element('section', 'declarative-card declarative-stat')
        card.append(element('p', 'declarative-label', block.label))
        card.append(element('p', 'declarative-value', formatValue(resolveBinding(block.value), block.unit)))
        children.push(card)
      } else if (block.type === 'text') {
        children.push(element('p', 'declarative-text', block.text))
      } else if (block.type === 'notice') {
        children.push(element('p', 'alert info', block.text))
      } else if (block.type === 'button') {
        const button = element('button', 'button primary declarative-button', state.actionBusy.has(block.action) ? '读取中…' : block.label)
        button.type = 'button'
        button.dataset.declarativeAction = block.action
        button.disabled = state.actionBusy.has(block.action)
        children.push(button)
      }
    }
    if (detail.grants?.capabilities?.length) {
      const perm = element('p', 'form-note declarative-permissions')
      perm.textContent = `已授权能力：${detail.grants.capabilities.join('、')}（仅来自应用清单，可随卸载撤销）`
      children.push(perm)
    }
    appViewBody.replaceChildren(...children)
  }

  async function runAction(actionId, { silent = false } = {}) {
    const appId = state.activeAppId
    if (!appId || state.actionBusy.has(actionId)) return
    state.actionBusy.add(actionId)
    if (appViewError) {
      appViewError.textContent = ''
      appViewError.hidden = true
    }
    renderDeclarativeBody()
    try {
      const result = await api(`api/apps/${encodeURIComponent(appId)}/actions/${encodeURIComponent(actionId)}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({}),
      })
      state.actionResults[actionId] = result.data || {}
    } catch (error) {
      if (!silent && appViewError) {
        appViewError.textContent = error.message || '应用动作执行失败'
        appViewError.hidden = false
      }
    } finally {
      state.actionBusy.delete(actionId)
      renderDeclarativeBody()
    }
  }

  async function loadAppView(appId) {
    state.activeAppId = appId
    state.activeDetail = null
    state.actionResults = {}
    state.actionBusy.clear()
    if (appViewError) {
      appViewError.textContent = ''
      appViewError.hidden = true
    }
    if (appViewBody) appViewBody.replaceChildren(element('p', 'form-note', '正在读取应用页面…'))
    if (appViewTitle) appViewTitle.textContent = '应用'
    if (appViewMeta) appViewMeta.textContent = ''
    try {
      const detail = await api(`api/apps/${encodeURIComponent(appId)}`)
      if (state.activeAppId !== appId) return
      state.activeDetail = detail
      renderDeclarativeBody()
      const openActions = (detail.view?.actions || []).filter(action => action.trigger === 'open')
      for (const action of openActions) await runAction(action.id, { silent: false })
    } catch (error) {
      if (state.activeAppId !== appId) return
      if (appViewError) {
        appViewError.textContent = error.message || '应用页面读取失败'
        appViewError.hidden = false
      }
      if (appViewBody) appViewBody.replaceChildren()
    }
  }

  function refreshActiveAppView() {
    const detail = state.activeDetail
    if (!detail) return
    const actions = (detail.view?.actions || []).filter(action => action.trigger === 'open')
    for (const action of actions) void runAction(action.id)
    if (!actions.length) showToast('已刷新')
  }

  function titleForView(view) {
    if (typeof view === 'string' && view.startsWith('app/')) return installedApp(view.slice(4))?.name || '应用'
    if (view === 'apps') return '应用列表'
    return ''
  }

  async function handleAppAction(action, appId) {
    const app = appById(appId)
    if (!app) return
    if (action === 'open') openApp(app)
    else if (action === 'install') await confirmInstall(app, false)
    else if (action === 'update') await confirmInstall(app, true)
    else if (action === 'uninstall') confirmUninstall(app)
  }

  // Static event bindings.
  document.querySelector('.side-nav')?.addEventListener('click', event => {
    const button = event.target.closest('#my-apps-nav [data-view]')
    if (!button) return
    setView(button.dataset.view)
  })
  appsGrid?.addEventListener('click', event => {
    const button = event.target.closest('button[data-app-action]')
    if (!button) return
    void handleAppAction(button.dataset.appAction, button.dataset.appId)
  })
  filterTabs.forEach(tab => {
    tab.addEventListener('click', () => {
      state.filter = tab.dataset.appFilter
      renderAppsView()
    })
  })
  searchInput?.addEventListener('input', () => {
    state.query = searchInput.value
    renderAppsGrid()
  })
  document.querySelector('#apps-refresh')?.addEventListener('click', () => { void refreshAllSources() })
  document.querySelector('#apps-add-source')?.addEventListener('click', openSourceDialog)
  document.querySelector('#apps-repair-button')?.addEventListener('click', () => { void repairRegistry() })
  sourceList?.addEventListener('click', event => {
    const preset = event.target.closest('button[data-source-preset]')
    if (preset) {
      const url = state.about?.repos?.[preset.dataset.sourcePreset] || ''
      openSourceDialog(url)
      return
    }
    const button = event.target.closest('button[data-source-action]')
    if (!button) return
    void handleSourceAction(button.dataset.sourceAction, button.dataset.sourceId)
  })
  sourceForm?.addEventListener('submit', event => { void previewSource(event) })
  sourceForm?.addEventListener('input', () => {
    if (state.sourcePreview) resetSourcePreview()
  })
  sourceConfirm?.addEventListener('click', () => { void confirmAddSource() })
  for (const button of document.querySelectorAll('[data-close-source]')) {
    button.addEventListener('click', () => closeDialog(sourceDialog))
  }
  actionConfirm?.addEventListener('click', async () => {
    const action = state.confirmAction
    if (!action) return
    actionConfirm.disabled = true
    if (actionError) {
      actionError.textContent = ''
      actionError.hidden = true
    }
    try {
      const outcome = await action()
      if (outcome && outcome.reopen) {
        actionConfirm.disabled = false
        return
      }
      state.confirmAction = null
      closeDialog(actionDialog)
      await refreshApps({ notify: false })
      await onAppsChanged()
    } catch (error) {
      if (actionError) {
        actionError.textContent = error.message || '操作失败'
        actionError.hidden = false
      }
    } finally {
      actionConfirm.disabled = false
    }
  })
  for (const button of document.querySelectorAll('[data-close-app-action]')) {
    button.addEventListener('click', () => {
      state.confirmAction = null
      closeDialog(actionDialog)
    })
  }
  actionDialog?.addEventListener('close', () => { state.confirmAction = null })
  const footerUpdate = document.getElementById('footer-update-check')
  footerUpdate?.addEventListener('click', () => { void checkUpdate({ force: true }) })
  const footerStatus = document.getElementById('footer-update-status')
  footerStatus?.addEventListener('click', () => {
    const result = updateResult()
    if (!result || result.ok === false) void checkUpdate({ force: true })
    else openUpdateDialog()
  })
  document.getElementById('about-update-check')?.addEventListener('click', () => { void checkUpdate({ force: true }) })
  for (const button of document.querySelectorAll('[data-close-update]')) {
    button.addEventListener('click', () => closeDialog(updateDialog))
  }
  appViewRefresh?.addEventListener('click', refreshActiveAppView)
  appViewUninstall?.addEventListener('click', () => {
    const app = state.activeAppId ? installedApp(state.activeAppId) : null
    if (app) confirmUninstall(app)
  })
  appViewBody?.addEventListener('click', event => {
    const button = event.target.closest('button[data-declarative-action]')
    if (!button) return
    void runAction(button.dataset.declarativeAction)
  })

  return {
    async loadAll() {
      await Promise.all([refreshApps(), loadAbout()])
      renderNavigation()
      renderAppsView()
    },
    async refreshApps() {
      await refreshApps()
    },
    loadAbout,
    renderNavigation,
    renderAppsView,
    updateAboutUi,
    checkUpdate,
    syncActiveClass,
    titleForView,
    openAppView: loadAppView,
    closeAppView,
    isInstalled(appId) {
      return Boolean(installedApp(appId))
    },
    appName(appId) {
      return installedApp(appId)?.name || null
    },
    refreshActiveAppView,
    autoCheckUpdate() {
      void checkUpdate({ force: false, silent: true })
    },
  }
}
