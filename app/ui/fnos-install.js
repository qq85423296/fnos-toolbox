import { descriptionText, isFnosAppName, storeDetail } from './fnos-catalog.js?v=5.8.8'
import { showWizard, wizardSteps, wizardValues } from './fnos-wizard.js?v=5.8.8'

const FILE_SCOPE = 'trim.file.userAccess'
const BASE = '/app-center/v1/'
const validId = value => typeof value === 'string' && /^[A-Za-z0-9_.:-]{1,128}$/.test(value)
const validVolume = value => Number.isSafeInteger(value) && value > 0
const validTask = value => (Number.isSafeInteger(value) && value > 0) || validId(value)
const plain = value => typeof value === 'string' ? descriptionText(value).trim() : ''
const ensure = (test, message) => { if (!test) throw new Error(message) }

export function settingsAnchor(appName) {
  ensure(isFnosAppName(appName), '飞牛应用标识无效')
  return 'trim.setting/application-settings?appName=' + encodeURIComponent(appName)
}

// Never use release fields, package URLs or local paths from a subscribed repository here.
export function checkStoreApp(app, detail, installed) {
  ensure(isFnosAppName(app.appName) && app.status === 'noinstall' && detail?.status === 'noinstall' &&
    Array.isArray(installed) && !installed.some(row => row.appName === app.appName), '安装状态已变化，请刷新应用列表。')
  ensure(validId(app.sourceID) && app.sourceID === detail.sourceID && app.version === detail.version &&
    (app.versionID == null || app.versionID === detail.versionID) && /^[\w.+-]{1,80}$/.test(app.version) &&
    app.docker === (detail.docker === true), '飞牛应用来源或版本已变化，请刷新目录。')
  ensure(!app.restricted && !detail.manualInstall && detail.control?.isInstall !== false && detail.canInstall !== false &&
    [app.riskLevel, detail.riskControl?.riskLevel].every(level => !level || level === 'none'),
    '飞牛已限制此版本的安装，请核对应用来源和安全要求。')
  const meta = storeDetail(detail, app.appName)
  ensure(!meta.incompatible, '此版本与当前飞牛系统不兼容。')
  return meta
}

export function downloadRequest(app, volumeID) {
  ensure(validVolume(volumeID) && isFnosAppName(app.appName) && validId(app.sourceID) &&
    app.status === 'noinstall' && !app.restricted, '请重新选择应用和存储空间。')
  return { packageSourceType: 'cloud', appName: app.appName, sourceID: app.sourceID, version: app.version, volumeID }
}

function matchPackage(app, pkg) {
  ensure(pkg && !pkg.installed && !pkg.isUpgrade && pkg.canInstall !== false && pkg.installedInfo?.installed !== true &&
    (pkg.appName == null || pkg.appName === app.appName) && (pkg.version == null || pkg.version === app.version) &&
    (pkg.sourceID == null || pkg.sourceID === app.sourceID) &&
    (pkg.packageType == null || pkg.packageType === 'cloud') &&
    (pkg.packageSourceType == null || pkg.packageSourceType === 'cloud'),
    '安装包与所选飞牛应用不符，或应用已安装。请刷新列表。')
}

export function stagedApp(stage, pkg) {
  ensure(isFnosAppName(stage.appname) && pkg?.appName === stage.appname && pkg.version === stage.version &&
    pkg.packageType === 'path' && pkg.canInstall !== false && (pkg.docker == null || pkg.docker === (stage.kind === 'docker')),
    '飞牛返回的安装包与已校验的 FPK 不符。')
  const upgrade = pkg.installed === true
  ensure(upgrade ? pkg.installedInfo?.canUpgrade === true : !pkg.isUpgrade && !pkg.installedInfo?.installed,
    '飞牛不允许本次安装或升级，请核对已安装的版本。')
  return { appName: stage.appname, version: stage.version, name: stage.name || stage.appname,
    docker: stage.kind === 'docker', upgrade, staged: true }
}

function readScopes(value) {
  if (value == null || (typeof value === 'object' && !Object.keys(value).length)) return []
  ensure(Array.isArray(value) && value.every(scope => scope === FILE_SCOPE),
    '安装包申请了当前版本无法确认的权限，已停止提交。')
  return value
}

export function installPlan(app, info) {
  ensure(info && !info.taskId, '飞牛已有任务，请等待处理完成后刷新应用列表。')
  const { wizardInfo: w, constraint, docker, packageVerification: verification } = info
  ensure(w && typeof w === 'object' && !Array.isArray(w), '未能读取飞牛安装向导。')
  if (app.staged) {
    ensure([info, w].every(row => (row.appName == null || row.appName === app.appName) &&
      (row.version == null || row.version === app.version) && (row.packageType == null || row.packageType === 'path')),
      '飞牛解析的应用标识或版本与暂存包不符。')
    if (app.upgrade) ensure(validVolume(w.installedVolumeID), '未能确认已安装应用的数据卷，已停止更新。')
  } else {
    matchPackage(app, info)
    matchPackage(app, w)
  }
  const confirmation = verification?.requiresConfirmation || ['unsigned', 'untrusted', 'invalid'].includes(verification?.status)
  const fingerprinted = app.staged && typeof verification?.fingerprint === 'string' && /^[a-zA-Z0-9:+/=_.-]{16,256}$/.test(verification.fingerprint)
  ensure(!confirmation || fingerprinted, '安装包签名校验未通过或缺少可信的确认指纹，已停止安装。')
  ensure(!docker?.isNotAvailable && !docker?.isNotInitialized, 'Docker 尚未就绪。请先安装并初始化 Docker，然后重试。')
  ensure(!constraint || constraint.isSystemVersionMatch === true, '当前飞牛系统版本不符合安装要求。')
  const deps = constraint?.dependencyApps ?? []
  ensure(Array.isArray(deps), '未能读取应用依赖。')
  // App center marks runtime-only dependencies (for example nodejs_v24) as
  // installed with status nostart; do not require every dependency service to
  // be running. A dependency is satisfied by installed + isMatch when the
  // platform reports it; missing/mismatched dependencies still block.
  const missing = deps.filter(d => !d?.isInstalled || d.isMatch === false)
  if (missing.length) {
    const names = missing.map(d => (plain(d?.name) || plain(d?.appName) || '依赖应用') +
      (d?.isInstalled ? '（版本不匹配）' : '（未安装）'))
    throw new Error('请先在应用列表处理依赖，然后重试。' + names.join('、'))
  }
  const scopes = readScopes(w.apiScope)
  const existing = app.upgrade ? readScopes(w.oldApiScope) : []
  ensure(['root', 'volume', ''].includes(w.installType) && (w.docker == null || w.docker === app.docker),
    '安装位置或应用类型不匹配，请刷新后重试。')
  const license = w.hasLicense ? plain(w.licenseContent) : ''
  ensure(!w.hasLicense || license, '飞牛未返回可阅读的许可协议，请重试。')
  return { systemDisk: w.installType === 'root', license,
    fileScope: scopes.includes(FILE_SCOPE) && !existing.includes(FILE_SCOPE),
    upgrade: Boolean(app.upgrade), installedVolumeID: app.upgrade ? w.installedVolumeID : null,
    signature: confirmation ? verification.fingerprint : '', fingerprint: verification?.fingerprint,
    signatureStatus: verification?.status || '', signatureInvalid: verification?.status === 'invalid',
    steps: wizardSteps(w), publisher: plain(w.distributor) || plain(w.maintainer), name: plain(w.name) || app.name }
}

export async function installRequest(app, plan, { volumeID, start, accepted, allowFiles, trusted, values }, signal) {
  ensure(validVolume(volumeID) && isFnosAppName(app.appName) && (app.staged || app.status === 'noinstall') &&
    (!plan.upgrade || (app.staged && app.upgrade && volumeID === plan.installedVolumeID)) &&
    typeof start === 'boolean', '无效的安装选项。')
  ensure(!plan.license || accepted === true, '请先阅读并同意许可协议。')
  ensure(!plan.signature || (app.staged && trusted === true), '请先核对安装包指纹。')
  return {
    appName: app.appName, packageType: app.staged ? 'path' : 'cloud',
    ...(plan.upgrade ? { updateVersion: app.version } : { version: app.version }),
    systemParameters: { agreedToProtocol: true, installVolumeID: plan.systemDisk ? 0 : volumeID, dataVolumeId: volumeID,
      ...(plan.signature ? { signatureConfirmation: plan.signature } : {}),
      immediateStart: start, apiScope: plan.fileScope ? { [FILE_SCOPE]: allowFiles === true } : {} },
    customParameters: await wizardValues(plan.steps, values, signal),
  }
}

export function createFnosInstaller({ element, icon, request, volumes, installed, available, refresh, openSettings, pickFile, formatSize }) {
  const dialog = document.querySelector('#fnos-install')
  const body = dialog.querySelector('#fnos-install-body')
  const title = dialog.querySelector('h2')
  const footer = dialog.querySelector('.dialog-actions')
  let current
  function clearFields() {
    for (const input of body.querySelectorAll('input[type=password], output')) input.value = ''
  }
  function close() {
    clearFields()
    current?.abort()
    current = null
    dialog.close()
    body.replaceChildren()
    footer.replaceChildren()
  }
  dialog.querySelector('[data-install-close]').addEventListener('click', close)
  dialog.addEventListener('cancel', event => { event.preventDefault(); close() })
  dialog.addEventListener('close', () => { if (!dialog.open && current) close() })

  function open(app, resolveStage) {
    if (current || !available(app)) {
      resolveStage?.(null)
      return
    }
    current = new AbortController()
    const { signal } = current
    if (resolveStage) signal.addEventListener('abort', () => resolveStage(null), { once: true })
    const live = () => !signal.aborted && dialog.open
    const message = element('p', 'install-help')
    message.setAttribute('role', 'status')
    const head = element('div', 'app-details-identity')
    const info = element('div')
    info.append(element('h3', '', app.name), element('p', '', (app.staged ? 'FPK · ' : '飞牛应用中心 · ') + (app.docker ? 'Docker' : '原生应用') + ' · v' + app.version))
    head.append(icon(app), info)
    const area = element('section', 'install-options')
    const error = element('div', 'alert error')
    error.hidden = true
    error.setAttribute('role', 'alert')
    body.replaceChildren(head, message, area, error)
    let submitted = false
    const check = () => ensure(live() && available(app), '应用状态已改变，请刷新列表后重试。')
    const call = (method, path, data) => {
      signal.throwIfAborted()
      const timeout = AbortSignal.timeout?.(20000)
      return request(method, BASE + path, data, timeout && AbortSignal.any ? AbortSignal.any([signal, timeout]) : signal)
    }
    const inspect = async () => {
      if (app.staged) {
        const list = await installed()
        check()
        ensure(Array.isArray(list) && list.some(row => row.appName === app.appName) === app.upgrade,
          '已安装状态发生变化，请重新选择安装包。')
        return {}
      }
      const [detail, list] = await Promise.all([
        call('GET', 'app/detail?language=zh-CN&isBanner=false&appName=' + encodeURIComponent(app.appName)), installed(),
      ])
      check()
      return checkStoreApp(app, detail, list)
    }
    const query = new URLSearchParams({ appName: app.appName, language: 'zh-CN',
      packageType: app.staged ? 'path' : 'cloud', [app.upgrade ? 'updateVersion' : 'version']: app.version })
    const readPlan = async () => installPlan(app, await call('GET', (app.upgrade ? 'update/info?' : 'install/info?') + query))
    function button(label, action, primary = false) {
      const b = element('button', 'button ' + (primary ? 'primary' : 'secondary'), label)
      b.type = 'button'
      b.addEventListener('click', () => {
        if (live() && !b.disabled && b.isConnected) action()
      })
      return b
    }
    function status(heading, text) {
      title.textContent = heading
      message.textContent = text
      clearFields()
      area.inert = false
      area.replaceChildren()
      error.hidden = true
      footer.replaceChildren(button('关闭', close))
      body.scrollTop = 0
    }
    function warn(text) {
      error.textContent = text
      error.hidden = false
      error.scrollIntoView({ block: 'nearest' })
    }
    function settingsButton() {
      const b = button('飞牛设置', async () => {
        b.disabled = true
        const ok = await openSettings(app.appName)
        if (!live()) return
        if (ok) close()
        else {
          b.disabled = false
          warn('当前窗口无法唤起飞牛设置。请从飞牛桌面打开应用岛后重试。')
        }
      })
      return b
    }
    async function run(heading, text, action, retry) {
      status(heading, text)
      try {
        await action()
      } catch (e) {
        if (!live()) return
        status(submitted ? '请核对安装状态' : '暂时无法继续', submitted
          ? '安装请求已发出，请在应用列表核对状态，避免重复安装。' : '尚未提交安装。')
        const reason = e.name === 'TimeoutError' ? '请求超时，请检查与飞牛的连接。' : e.message
        area.append(element('p', 'app-details-warning', submitted ? '飞牛未确认安装成功，请刷新应用列表。' : reason))
        if (!submitted && retry) footer.append(button('重新读取', retry, true))
        if (submitted) void refresh()
      }
    }
    async function poll(id, download) {
      ensure(validTask(id), '未收到有效的飞牛任务编号。')
      const bar = element('progress')
      bar.max = 100
      bar.setAttribute('aria-label', download ? '下载进度' : '安装进度')
      area.append(bar, element('p', 'install-help', '关闭窗口仅停止查看进度，飞牛会继续处理已提交的任务。'))
      const deadline = Date.now() + 300000
      while (Date.now() < deadline) {
        const result = download
          ? await call('GET', 'download/status?language=zh-CN&downloadTaskId=' + encodeURIComponent(id))
          : await call('POST', 'install/status', { taskId: id, language: 'zh-CN' })
        signal.throwIfAborted()
        if (result?.status === 2) return result
        ensure([0, 1].includes(result?.status), download ? '飞牛下载未完成。' : '飞牛安装未完成。')
        if (Number.isFinite(result.progress)) {
          bar.value = Math.min(100, Math.max(0, result.progress * (download ? 100 : 1)))
          message.textContent = (download ? '正在下载 ' : '正在安装 ') + Math.floor(bar.value) + '%'
        }
        await new Promise(resolve => setTimeout(resolve, 1000))
      }
      throw new Error('等待飞牛任务超时，请稍后刷新应用列表。')
    }

    function confirm(plan, volumeID, autoStart) {
      check()
      status('确认安装', plan.name)
      showWizard({ plan, volumeID, autoStart, element, pickFile, signal, area, title, message, footer, button,
        close, warn, clearWarning: () => { error.hidden = true },
        async submit(input) {
          const payload = await installRequest(app, plan, input, signal)
          input.values.clear()
          check()
          const [latest, disks, detail] = await Promise.all([readPlan(), volumes(signal), inspect()])
          check()
          ensure(JSON.stringify(latest) === JSON.stringify(plan), '飞牛安装选项发生变化，请关闭并重新确认。')
          ensure(disks.volumes.some(v => v.id === volumeID && v.availableBytes > (detail.size || 0)),
            '选择的存储空间已不可用，请重新选择。')
          if (resolveStage) {
            resolveStage(payload)
            close()
            return
          }
          submitted = true
          await run('正在安装', '正在向飞牛提交安装请求…', async () => {
            const task = await call('POST', 'install/task', payload).finally(() => { payload.customParameters.length = 0 })
            await poll(task?.taskId, false)
            if (!live()) return
            status('安装完成', '飞牛已完成安装，正在刷新应用列表…')
            const item = await refresh(app.appName)
            if (!live()) return
            message.textContent = item?.status === 'running' ? '应用已启动，可在首页或已安装列表中打开。'
              : item ? '可在已安装列表中查看应用状态。' : '飞牛安装任务已完成，应用状态仍在同步。'
            footer.replaceChildren(button('完成', close, true))
            if (item) footer.prepend(settingsButton())
          })
        },
      })
    }
    function loadOptions(volumeID, autoStart) {
      const retry = () => loadOptions(volumeID, autoStart)
      void run('安装向导', '正在读取安装选项…', async () => {
        const plan = await readPlan()
        confirm(plan, plan.installedVolumeID ?? volumeID, autoStart)
      }, retry)
    }
    async function choose() {
      const [detail, config, disks] = await Promise.all([inspect(), call('GET', 'sysconfig?language=zh-CN'), volumes(signal)])
      check()
      if (app.upgrade) return loadOptions(null, config.autoRunNewApp !== false)
      status('安装应用', [detail.publisher, detail.size && '安装大小 ' + formatSize(detail.size)].filter(Boolean).join(' · '))
      const target = element('label', 'install-field', app.staged ? '安装位置' : '下载和安装位置')
      const list = element('select')
      list.id = 'install-volume'
      const preferred = config.downloadAndInstallVolumeID ?? config.volumeID
      list.add(new Option('请选择存储空间', ''))
      for (const { id, availableBytes } of disks.volumes) {
        if (!validVolume(id) || !Number.isFinite(availableBytes)) continue
        const free = (availableBytes / (1024 ** 3)).toFixed(1)
        const option = new Option('存储空间 ' + id + ' · 可用 ' + free + ' GiB' + (preferred === id ? ' · 默认' : ''), String(id))
        // fnOS requires more than 8 GiB free in its storage picker.
        option.disabled = availableBytes <= Math.max(8 * 1024 ** 3, detail.size || 0)
        if (option.disabled) option.text += '（空间不足）'
        list.add(option)
        if (preferred === id && !option.disabled) list.value = option.value
      }
      ensure([...list.options].some(o => o.value && !o.disabled), '未找到可用的数据卷，请检查存储空间和剩余容量。')
      target.append(list)
      area.append(target, element('p', 'install-help', app.staged ? '下一步配置并核对安装选项。' : '飞牛负责下载，下一步在这里完成安装向导。不会更改默认存储位置。'))
      const next = button(app.staged ? '继续' : '下载并继续', () => {
        const volumeID = Number(list.value)
        if (!validVolume(volumeID) || list.selectedOptions[0].disabled) return
        if (app.staged) return loadOptions(volumeID, config.autoRunNewApp !== false)
        void run('正在下载', '正在核对飞牛应用版本…', async () => {
          await inspect()
          check()
          const task = await call('POST', 'download/task', downloadRequest(app, volumeID))
          const result = await poll(task?.downloadTaskId, true)
          matchPackage(app, result)
          loadOptions(volumeID, config.autoRunNewApp !== false)
        })
      }, true)
      next.disabled = !list.value
      list.addEventListener('change', () => { next.disabled = !list.value || list.selectedOptions[0].disabled })
      footer.replaceChildren(button('取消', close), next)
    }
    dialog.showModal()
    const start = () => run('安装应用', '正在读取飞牛安装信息…', choose, start)
    void start()
  }
  function confirmStage(stage, pkg) {
    const app = stagedApp(stage, pkg)
    return new Promise(resolve => open(app, resolve))
  }
  return { open, close, confirmStage }
}
