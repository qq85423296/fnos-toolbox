const DEFAULT_ALLOWED_HOSTS = Object.freeze([
  'github.com',
  'api.github.com',
  'raw.githubusercontent.com',
  'objects.githubusercontent.com',
  'gitee.com',
  'raw.giteeusercontent.com',
])

function fetchError(message, status = 502, code = 'FETCH_FAILED') {
  const error = new Error(message)
  error.status = status
  error.code = code
  return error
}

export function validateRemoteUrl(value, { allowedHosts = DEFAULT_ALLOWED_HOSTS } = {}) {
  let url
  try {
    url = new URL(value)
  } catch {
    throw fetchError('地址格式无效', 400, 'INVALID_URL')
  }
  if (url.protocol !== 'https:') throw fetchError('仅允许 HTTPS 地址', 400, 'INVALID_URL')
  if (url.username || url.password) throw fetchError('地址不得包含凭据', 400, 'INVALID_URL')
  if (url.port && url.port !== '443') throw fetchError('地址端口不受支持', 400, 'INVALID_URL')
  if (!allowedHosts.includes(url.hostname.toLowerCase())) {
    throw fetchError(`不支持的主机：${url.hostname}`, 400, 'HOST_NOT_ALLOWED')
  }
  return url
}

async function readBodyLimited(response, maxBytes) {
  const contentLength = Number(response.headers.get('content-length') || 0)
  if (Number.isFinite(contentLength) && contentLength > maxBytes) {
    throw fetchError('远程文件超过大小限制', 413, 'RESPONSE_TOO_LARGE')
  }
  if (response.body && typeof response.body.getReader === 'function') {
    const reader = response.body.getReader()
    const chunks = []
    let size = 0
    try {
      while (true) {
        const { value, done } = await reader.read()
        if (done) break
        if (!value) continue
        const chunk = Buffer.from(value)
        size += chunk.length
        if (size > maxBytes) {
          await reader.cancel().catch(() => {})
          throw fetchError('远程文件超过大小限制', 413, 'RESPONSE_TOO_LARGE')
        }
        chunks.push(chunk)
      }
    } finally {
      reader.releaseLock?.()
    }
    return Buffer.concat(chunks)
  }
  const arrayBuffer = await response.arrayBuffer()
  if (arrayBuffer.byteLength > maxBytes) throw fetchError('远程文件超过大小限制', 413, 'RESPONSE_TOO_LARGE')
  return Buffer.from(arrayBuffer)
}

function githubContentsRawUrl(rawUrl) {
  if (rawUrl.hostname.toLowerCase() !== 'raw.githubusercontent.com') return null
  const segments = rawUrl.pathname.split('/').filter(Boolean).map(segment => {
    try {
      return decodeURIComponent(segment)
    } catch {
      return segment
    }
  })
  if (segments.length < 4) return null
  const [owner, repo, branch, ...rest] = segments
  const encodedPath = rest.map(segment => encodeURIComponent(segment)).join('/')
  return `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/contents/${encodedPath}?ref=${encodeURIComponent(branch)}`
}

async function fetchDirect(initialUrl, options, acceptHeader, headersOverride = {}) {
  const { maxBytes, timeoutMs, allowedHosts, fetchImpl, headers, maxRedirects } = options
  let current = validateRemoteUrl(initialUrl, { allowedHosts })
  for (let redirect = 0; redirect <= maxRedirects; redirect += 1) {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), timeoutMs)
    timer.unref?.()
    try {
      let response
      try {
        response = await fetchImpl(current.href, {
          method: 'GET',
          redirect: 'manual',
          signal: controller.signal,
          headers: {
            accept: acceptHeader,
            'user-agent': 'fn-toolbox/5.1.1',
            ...headers,
            ...headersOverride,
          },
        })
      } catch (error) {
        if (error?.name === 'AbortError') throw fetchError('远程请求超时', 504, 'FETCH_TIMEOUT')
        throw fetchError(`远程请求失败：${error?.message || '网络错误'}`, 502, 'FETCH_FAILED')
      }
      if ([301, 302, 303, 307, 308].includes(response.status)) {
        const location = response.headers.get('location')
        if (!location) throw fetchError('远程重定向缺少目标地址', 502, 'BAD_REDIRECT')
        if (redirect === maxRedirects) throw fetchError('远程重定向次数过多', 502, 'TOO_MANY_REDIRECTS')
        let next
        try {
          next = new URL(location, current)
        } catch {
          throw fetchError('远程重定向地址无效', 502, 'BAD_REDIRECT')
        }
        current = validateRemoteUrl(next.href, { allowedHosts })
        continue
      }
      if (!response.ok) throw fetchError(`远程请求失败（HTTP ${response.status}）`, 502, 'HTTP_ERROR')
      const body = await readBodyLimited(response, maxBytes)
      return { url: current.href, body, status: response.status, headers: response.headers }
    } catch (error) {
      if (error?.name === 'AbortError') throw fetchError('远程请求超时', 504, 'FETCH_TIMEOUT')
      throw error
    } finally {
      clearTimeout(timer)
    }
  }
  throw fetchError('远程重定向次数过多', 502, 'TOO_MANY_REDIRECTS')
}

export async function fetchBuffer(url, options = {}) {
  const {
    maxBytes = 5 * 1024 * 1024,
    timeoutMs = 12000,
    allowedHosts = DEFAULT_ALLOWED_HOSTS,
    fetchImpl = globalThis.fetch,
    headers = {},
    maxRedirects = 3,
    accept = '*/*',
  } = options
  if (typeof fetchImpl !== 'function') throw fetchError('当前环境不支持网络请求', 500, 'FETCH_UNAVAILABLE')
  const normalized = { maxBytes, timeoutMs, allowedHosts, fetchImpl, headers, maxRedirects }
  const original = validateRemoteUrl(url, { allowedHosts })
  try {
    return await fetchDirect(original.href, normalized, accept)
  } catch (error) {
    const fallback = githubContentsRawUrl(original)
    if (!fallback || !['FETCH_FAILED', 'FETCH_TIMEOUT', 'HTTP_ERROR', 'BAD_REDIRECT'].includes(error.code)) throw error
    return fetchDirect(fallback, normalized, accept === '*/*' ? 'application/vnd.github.raw+json' : accept, {
      accept: 'application/vnd.github.raw+json',
    })
  }
}

export async function fetchJson(url, options = {}) {
  const result = await fetchBuffer(url, { ...options, accept: 'application/json' })
  let value
  try {
    value = JSON.parse(result.body.toString('utf8'))
  } catch {
    throw fetchError('远程 JSON 格式无效', 502, 'INVALID_JSON')
  }
  return { ...result, value }
}

export const ALLOWED_REMOTE_HOSTS = DEFAULT_ALLOWED_HOSTS
