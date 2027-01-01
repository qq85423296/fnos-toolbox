import { descriptionText } from './fnos-catalog.js?v=5.8.8'

const plain = value => typeof value === 'string' ? descriptionText(value).trim() : ''
const supported = new Set(['text', 'password', 'file', 'radio', 'checkbox', 'select', 'switch'])
const rulesAllowed = new Set(['required', 'min', 'max', 'len', 'pattern', 'message', 'whitespace'])
const boundedString = value => typeof value === 'string' && value.length <= 8192 && !value.includes('\0')
const scalar = v => boundedString(v) || Number.isFinite(v) || typeof v === 'boolean'
const hiddenInput = /passw|(?:^|[_. -])(?:pwd|pass)(?:$|[_. -])|secret|token|api[_-]?key|密码|密钥|口令/i

function expect(ok, reason = '安装向导格式有误，请核对安装包版本。') {
  if (!ok) throw new Error(reason)
}

function parseRules(rules) {
  expect(Array.isArray(rules) && rules.length <= 20)
  return rules.map(rule => {
    expect(rule && typeof rule === 'object' && !Array.isArray(rule) &&
      Object.keys(rule).every(k => rulesAllowed.has(k)), '安装包包含尚未支持的校验规则，未提交安装。')
    for (const k of ['required', 'whitespace']) expect(rule[k] == null || typeof rule[k] === 'boolean')
    for (const k of ['min', 'max', 'len']) expect(rule[k] == null || (Number.isSafeInteger(rule[k]) && rule[k] >= 0))
    expect(rule.pattern == null || (typeof rule.pattern === 'string' && rule.pattern.length <= 1024))
    return { ...rule, message: plain(rule.message) }
  })
}

function fieldDefinition(item, keys) {
  const { field, label, helpText, initValue, options } = item || {}
  let type = item?.type
  if (type === 'tips') return { type, help: plain(helpText) }
  expect(supported.has(type), '此版本暂不支持向导中的控件「' + (plain(type).slice(0, 40) || '未知') + '」，未提交安装。')
  expect(typeof field === 'string' && /^[a-zA-Z_][\w.-]{0,119}$/.test(field) &&
    !/^TRIM_/i.test(field) && !/(^|\.)(__proto__|prototype|constructor)(\.|$)/i.test(field) && !keys.has(field),
    '安装向导存在重复或无效的字段名。')
  keys.add(field)
  expect(keys.size <= 200)
  if (type === 'text' && hiddenInput.test(field + ' ' + plain(label))) type = 'password'
  const rules = parseRules(item.rules ?? [])
  const result = { type, field, label: plain(label) || field, help: plain(helpText), rules,
    required: rules.some(rule => rule.required), initial: initValue ?? '' }
  if (type === 'file') {
    expect(item.multiple !== true && (item.directory == null || typeof item.directory === 'boolean'))
    const accept = item.directory !== false || !item.accept ? [] : Array.isArray(item.accept) ? item.accept : [item.accept]
    expect(accept.length <= 100 && accept.every(s => typeof s === 'string' && /^\.?[\w+-][\w.+-]{0,63}$/.test(s)),
      '该文件类型筛选条件暂不支持，未提交安装。')
    // A package cannot preselect a path on behalf of the administrator.
    result.initial = ''
    if (initValue) result.help = [result.help, '请重新选择所需路径，安装包中的默认路径不会自动提交。'].filter(Boolean).join('\n')
    result.picker = { multiple: false, directory: item.directory ?? undefined, ...(accept.length ? { accept } : {}) }
  } else if (type === 'switch') {
    expect([true, false, 'true', 'false', ''].includes(result.initial))
    result.initial = String(result.initial) === 'true'
  } else if (['radio', 'checkbox', 'select'].includes(type)) {
    expect(Array.isArray(options) && options.length > 0 && options.length <= 100 &&
      options.every(o => scalar(o?.value) && plain(o.label) && !o.disabled))
    result.options = options.map(o => ({ value: o.value, label: plain(o.label) }))
    const allowed = new Map(result.options.map(o => [String(o.value), o.value]))
    expect(allowed.size === options.length)
    const resolve = v => {
      expect(scalar(v) && allowed.has(String(v)))
      return allowed.get(String(v))
    }
    if (type === 'checkbox') {
      const list = Array.isArray(result.initial) ? result.initial : result.initial === '' ? [] : String(result.initial).split(',')
      result.initial = list.map(resolve)
    } else if (result.initial !== '') result.initial = resolve(result.initial)
  } else {
    expect(boundedString(result.initial) || Number.isFinite(result.initial))
    result.initial = String(result.initial)
  }
  return result
}

export function wizardSteps(wizard) {
  const steps = wizard.wizardContent
  if (!wizard.hasWizard && (steps == null || (Array.isArray(steps) && !steps.length))) return []
  expect(Array.isArray(steps) && steps.length > 0 && steps.length <= 20, '飞牛未返回完整的安装步骤，请重新读取。')
  const keys = new Set()
  return steps.map(step => {
    expect(Array.isArray(step?.items) && step.items.length <= 60)
    return { title: plain(step.stepTitle) || '应用配置', items: step.items.map(item => fieldDefinition(item, keys)) }
  })
}

function validPath(path, picker) {
  if (!boundedString(path) || path.length > 4096 || !path.startsWith('/') || /[\\\x00-\x1f]/.test(path)) return false
  const parts = path.slice(1).split('/')
  if (parts.some(s => !s || s === '.' || s === '..')) return false
  if (/^vol[1-9]\d*$/.test(parts[0])) {
    const root = parts[1]
    if (!root || root === 'docker' || root.startsWith('_') || (root.startsWith('@app') && root !== '@appshare')) return false
  }
  return !picker.accept || picker.accept.some(ext => path.toLowerCase().endsWith('.' + ext.replace(/^\./, '').toLowerCase()))
}

function checkPatterns(rows, signal) {
  signal?.throwIfAborted()
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL('./fnos-pattern.js?v=5.8.8', import.meta.url))
    const finish = result => {
      worker.terminate()
      clearTimeout(timer)
      signal?.removeEventListener('abort', cancel)
      if (Number.isInteger(result) && result >= -1 && result < rows.length) resolve(result)
      else reject(new Error('安装包的格式校验失败或超时，请检查输入后重试。'))
    }
    const cancel = () => finish(null)
    const timer = setTimeout(cancel, 1800)
    signal?.addEventListener('abort', cancel, { once: true })
    worker.onmessage = event => finish(event.data)
    worker.onerror = cancel
    worker.postMessage(rows.map(({ pattern, value }) => ({ pattern, value })))
  })
}

function invalid(item, message) {
  const error = new Error(message || '请检查「' + item.label + '」。')
  error.field = item.field
  throw error
}

// The same checks apply to the visible step and to the exact final payload.
export async function wizardValues(steps, values, signal) {
  const parameters = []
  const patterns = []
  for (const { items } of steps) {
    for (const item of items) {
      const { type, field, options, rules, label } = item
      if (type === 'tips') continue
      const value = values.get(field)
      const empty = value === '' || (Array.isArray(value) && !value.length)
      if (options) {
        const selected = type === 'checkbox' ? value : value === '' ? [] : [value]
        if (!Array.isArray(selected) || new Set(selected).size !== selected.length ||
          !selected.every(v => options.some(o => o.value === v))) invalid(item)
      } else if (type === 'switch' ? typeof value !== 'boolean' : !boundedString(value)) invalid(item)
      if (type === 'file' && !empty && !validPath(value, item.picker)) invalid(item, '请选择有效的「' + label + '」。')
      for (const rule of rules) {
        if ((rule.required && empty) || ((rule.required || rule.whitespace) && typeof value === 'string' && !value.trim())) {
          invalid(item, rule.message || '请填写或选择「' + label + '」。')
        }
        if (empty) continue
        const size = typeof value === 'string' ? [...value].length : Array.isArray(value) ? value.length : Number(value)
        if ((rule.len != null && size !== rule.len) || (rule.min != null && size < rule.min) || (rule.max != null && size > rule.max)) {
          invalid(item, rule.message || '请检查「' + label + '」的长度或数量。')
        }
        if (rule.pattern != null) patterns.push({ pattern: rule.pattern, value: String(value), field, label, message: rule.message })
      }
      parameters.push({ key: field, value })
    }
  }
  if (patterns.length) {
    let index
    try { index = await checkPatterns(patterns, signal) } catch {
      signal?.throwIfAborted()
      throw new Error('无法完成格式校验，请检查向导规则或连接后重试。')
    }
    if (index !== -1) {
      const p = patterns[index]
      invalid(p, p.message || '「' + p.label + '」格式不正确。')
    }
  }
  return parameters
}

function fieldControl(item, id, { element, pickFile, signal, busy }) {
  const { label, type, initial, help, required, options } = item
  const row = element('div', 'install-field')
  const heading = element('label', '', label + (required ? ' *' : ''))
  const error = element('span', 'wizard-field-error')
  error.setAttribute('role', 'alert')
  error.id = id + '-error'
  row.append(heading)
  let read, focus
  function report(text) {
    error.textContent = text
    focus.setAttribute('aria-invalid', String(Boolean(text)))
    if (text) {
      focus.focus()
      error.scrollIntoView({ block: 'nearest' })
    }
  }
  if (type === 'checkbox' || type === 'radio') {
    const inputs = options.map((option, i) => {
      const input = element('input')
      input.type = type
      input.name = id
      input.id = id + '-' + i
      input.checked = type === 'radio' ? initial === option.value : initial.includes(option.value)
      const choice = element('label', 'install-check')
      choice.append(input, option.label)
      row.append(choice)
      return input
    })
    heading.id = id + '-title'
    row.setAttribute('role', type === 'radio' ? 'radiogroup' : 'group')
    row.setAttribute('aria-labelledby', heading.id)
    focus = inputs[0]
    read = () => type === 'radio' ? options[inputs.findIndex(i => i.checked)]?.value ?? ''
      : options.filter((_, i) => inputs[i].checked).map(o => o.value)
  } else if (type === 'file') {
    const { picker } = item
    const kind = picker.directory ? '文件夹' : picker.directory === false ? '文件' : '文件或文件夹'
    const actions = element('div', 'wizard-picker')
    const choose = element('button', 'button secondary', '选择' + kind)
    const clear = element('button', 'button secondary', '清除')
    const path = element('output', 'wizard-path')
    path.setAttribute('aria-live', 'polite')
    choose.type = clear.type = 'button'
    choose.id = heading.htmlFor = id
    focus = choose
    clear.hidden = true
    read = () => path.value
    function update(value) {
      path.value = value
      clear.hidden = !value
      report('')
    }
    choose.addEventListener('click', async () => {
      if (choose.disabled || signal.aborted) return
      choose.disabled = clear.disabled = true
      busy(true)
      try {
        const paths = await pickFile(picker)
        if (signal.aborted || !paths?.length) return
        if (!Array.isArray(paths) || paths.length !== 1 || !validPath(paths[0], picker)) {
          report('请选择符合要求的' + kind + '。')
        } else update(paths[0])
      } catch {
        if (!signal.aborted) report('无法使用文件选择器。请在飞牛桌面中打开应用岛后重试。')
      } finally {
        if (!signal.aborted) {
          choose.disabled = clear.disabled = false
          busy(false)
        }
      }
    })
    clear.addEventListener('click', () => update(''))
    actions.append(choose, clear)
    row.append(actions, path)
    if (picker.accept) row.append(element('small', '', '支持 ' + picker.accept.join('、')))
  } else {
    const input = element(type === 'select' ? 'select' : 'input')
    input.id = heading.htmlFor = id
    focus = input
    if (type === 'select') {
      if (initial === '' || !required) input.add(new Option('请选择', ''))
      for (const option of options) input.add(new Option(option.label, String(option.value)))
      input.value = String(initial)
      read = () => options.find(o => String(o.value) === input.value)?.value ?? ''
    } else if (type === 'switch') {
      input.type = 'checkbox'
      input.setAttribute('role', 'switch')
      input.checked = initial
      read = () => input.checked
    } else {
      input.type = type
      input.autocomplete = type === 'password' ? 'new-password' : 'off'
      input.spellcheck = false
      input.maxLength = 8192
      input.value = initial
      read = () => input.value
    }
    if (required && type !== 'switch') input.setAttribute('aria-required', 'true')
    row.append(input)
  }
  if (help) row.append(element('p', 'install-help', help))
  focus.setAttribute('aria-describedby', error.id)
  row.append(error)
  row.addEventListener('input', () => report(''))
  return { row, read, report }
}

// Keep the mounted controls while navigating. Only read them for validation and submission.
export function showWizard({ plan, volumeID, autoStart, element, pickFile, signal, area, title, message, footer,
  button, close, warn, clearWarning, submit }) {
  const pages = []
  const controls = new Map()
  const checks = []
  const action = plan.upgrade ? '更新' : '安装'
  const addPage = (name, step) => {
    const node = element('section', 'wizard-page')
    pages.push({ name, node, step })
    area.append(node)
    return node
  }
  function checkbox(parent, label, checked, required = false) {
    const input = element('input')
    input.type = 'checkbox'
    input.checked = checked
    const row = element('label', 'install-check')
    row.append(input, label)
    parent.append(row)
    if (required) {
      checks.push({ parent, input })
      input.addEventListener('change', updateButtons)
    }
    return input
  }
  let agreement, trust, page = 0, busy = false
  if (plan.license) {
    const terms = addPage('许可协议')
    const text = element('div', 'install-license', plan.license)
    text.tabIndex = 0
    terms.append(text)
    agreement = checkbox(terms, '我已阅读并同意以上许可协议', false, true)
  }
  for (const step of plan.steps) {
    const group = addPage(step.title, step)
    for (const item of step.items) {
      if (item.type === 'tips') {
        group.append(element('div', 'wizard-tip', item.help))
        continue
      }
      const control = fieldControl(item, 'wizard-' + controls.size, { element, pickFile, signal, busy: setBusy })
      controls.set(item.field, { ...control, index: pages.length - 1 })
      group.append(control.row)
    }
  }
  const review = addPage('确认' + action)
  review.append(element('p', 'install-location', (plan.systemDisk ? '程序安装到系统分区，数据存放在' : '安装到') + '存储空间 ' + volumeID))
  if (plan.steps.length) review.append(element('div', 'wizard-tip', '已填写 ' + plan.steps.length + ' 步配置。可返回修改，确认后交给飞牛处理。'))
  if (plan.signature) {
    const warning = plan.signatureInvalid
      ? '飞牛未通过此安装包的签名校验（证书不被信任或签名无效）。请核对指纹并确认仅在信任发布者时继续。'
      : '飞牛未验证此安装包。请与发布者核对指纹后再继续。'
    review.append(element('div', 'app-details-warning', warning),
      element('code', 'wizard-fingerprint', plan.signature))
    trust = checkbox(review, '我已核对指纹并信任该安装包', false, true)
  }
  const files = plan.fileScope && checkbox(review, '允许用户向此应用授权访问所选文件', false)
  const start = checkbox(review, action + '完成后立即启动', autoStart)
  const previous = button('上一步', () => show(page - 1))
  const next = button('', advance, true)
  footer.replaceChildren(button('取消', close), previous, next)
  function setBusy(value) {
    busy = value
    area.inert = busy
    updateButtons()
  }
  function updateButtons() {
    previous.disabled = busy
    next.disabled = busy || checks.some(c => c.parent === pages[page].node && !c.input.checked)
  }
  function show(index) {
    page = index
    clearWarning()
    pages.forEach(({ node }, i) => { node.hidden = i !== index })
    title.textContent = pages.length > 1 ? action + '向导' : '确认' + action
    message.textContent = pages.length > 1
      ? ['第 ' + (index + 1) + ' / ' + pages.length + ' 步', plan.publisher].filter(Boolean).join(' · ')
      : plan.publisher || plan.name
    const heading = element('h3', 'wizard-heading', pages[index].name)
    area.querySelector('.wizard-heading')?.remove()
    if (pages.length > 1) {
      heading.tabIndex = -1
      area.prepend(heading)
      heading.focus({ preventScroll: true })
    }
    previous.hidden = index === 0
    next.textContent = pages[index].node === review ? '确认' + action : '下一步'
    updateButtons()
    area.parentElement.scrollTop = 0
  }
  async function advance() {
    if (busy || signal.aborted) return
    clearWarning()
    setBusy(true)
    try {
      const { step, node } = pages[page]
      const values = new Map()
      for (const [key, control] of controls) {
        if (node === review || control.index === page) values.set(key, control.read())
      }
      if (node === review) {
        await submit({ volumeID, start: start.checked, accepted: agreement?.checked, trusted: trust?.checked,
          allowFiles: files?.checked, values })
      } else {
        if (step) await wizardValues([step], values, signal)
        if (!signal.aborted) {
          setBusy(false)
          show(page + 1)
        }
      }
    } catch (e) {
      if (signal.aborted) return
      const control = controls.get(e.field)
      if (control) {
        setBusy(false)
        if (page !== control.index) show(control.index)
        control.report(e.message)
      } else warn(e.message)
    } finally {
      if (!signal.aborted && next.isConnected) setBusy(false)
    }
  }
  show(0)
}
