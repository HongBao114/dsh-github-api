/**
 * GitHub 仓库读写插件。
 *
 * 注册 4 个工具，让模型用你个人账号里的 GitHub 令牌直接读取、修改仓库内容：
 *
 * | 工具 | 用途 |
 * |---|---|
 * | `github_auth` | 查看 / 保存 / 删除令牌，报告登录账号、令牌类型和限流 |
 * | `github_repos` | 列仓库、仓库详情、分支、提交，新建仓库 |
 * | `github_file` | 读 / 写 / 删 / 列仓库里的文件（写和删各产生一次提交） |
 * | `github_request` | 兜底的任意 REST 请求（issue、PR、release、workflow……） |
 *
 * 令牌来源按优先级取第一个有值的：插件配置 `token` → 凭据服务记录 →
 * 环境变量 `GITHUB_TOKEN` / `GH_TOKEN` → 数据目录里的 `token` 文件。
 * 工具结果里永远不会出现令牌原文。
 *
 * 网页半边（client.js）在「设置 → GitHub 账号」里给同一套操作做界面：
 * 这里注册 /plugins/github-api/* 三个接口给它用，令牌不经过对话记录。
 *
 * 只依赖 Node 自带的 `fetch`、`Buffer` 和 `node:fs`，不装任何 npm 包。
 *
 * @module github-api
 */

import { spawn } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'

/** Loader 行 id / 数据目录名。 */
export const name = 'github-api'

/** 只需要工具注册表；webServer / credentials 都是可选服务。 */
export const inject = ['tools']

/** 插件数据目录，和别的插件一样放在 DSH_HOME/plugins-data 下面。 */
const DATA_DIR = join(process.env.DSH_HOME || join(homedir(), '.dsh'), 'plugins-data', name)

/** 可以直接把令牌写进来的文件（一行，不要引号）。 */
const TOKEN_FILE = join(DATA_DIR, 'token')

/** 记事本另存为常带上 .txt，顺手也认一下。 */
const TOKEN_FILE_ALIAS = `${TOKEN_FILE}.txt`

/** 记住上次认证成功的账号名，下次省一次请求。 */
const ACCOUNT_FILE = join(DATA_DIR, 'account.json')

/**
 * 凭据服务里这条记录的地址，格式必须是 `<数据归属>/<名字>`。
 * 凭据服务在**启动时**解析整个文件，key 不合格式会让 DSH 起不来
 * （这是 1.0.1 那次崩溃的原因：那时写的是不带斜杠的 `github-repos`）。
 * 归属用插件短名 `github-api`，和 `llm-pi-ai`、`client-connection` 的写法一致。
 */
const CREDENTIAL_KEY = 'github-api/token'

// 两段都必须是 `[a-z][a-z0-9-]*`（凭据服务启动时按这个格式解析整个文件）。
// 写错的话下次启动 DSH 会因为读不了凭据文件而起不来，所以在加载时就拦住。
if (!/^[a-z][a-z0-9-]*\/[a-z][a-z0-9-]*$/.test(CREDENTIAL_KEY)) {
  throw new Error(`github-api: 凭据键 "${CREDENTIAL_KEY}" 必须是 <归属>/<名字>，两段都只能用小写字母、数字和连字符`)
}

/** npm 发布令牌的凭据记录：同一个归属，另一个名字。 */
const NPM_CREDENTIAL_KEY = 'github-api/npm-token'

if (!/^[a-z][a-z0-9-]*\/[a-z][a-z0-9-]*$/.test(NPM_CREDENTIAL_KEY)) {
  throw new Error(`github-api: 凭据键 "${NPM_CREDENTIAL_KEY}" 必须是 <归属>/<名字>`)
}

/** npm 令牌也可以直接写进这个文件（一行，不要引号）。 */
const NPM_TOKEN_FILE = join(DATA_DIR, 'npm-token')

/** 发布命令的最长等待时间（毫秒）；pnpm 首次启动可能要一分钟上下。 */
const PUBLISH_TIMEOUT_MS = 240_000

/** 网页半边访问的三个接口，全部在这个前缀下面。 */
const UI_PATH = '/plugins/github-api'

/** 一次工具结果最多返回这么多字符。 */
const MAX_OUTPUT_CHARS = 16_000

/** `github_file` 读文件时默认返回多少字符。 */
const DEFAULT_MAX_CHARS = 16_000

/** `github_file` 读文件时单次最多返回多少字符。 */
const HARD_MAX_CHARS = 60_000

/** 网页接口请求体上限：一个令牌远小于它。 */
const MAX_BODY_BYTES = 8 * 1024

/** 默认配置：装好什么都不改也能用（只是要先给个令牌）。 */
export const DEFAULTS = Object.freeze({
  apiBase: 'https://api.github.com',
  npmRegistry: 'https://registry.npmjs.org',
  token: '',
  defaultOwner: '',
  readOnly: false,
  allowEnvToken: true,
  timeoutMs: 30_000,
  userAgent: 'dsh-github-api/1.1.1',
})

/** 合并默认值与配置，规整类型并收集问题。 */
export function normalize(source) {
  const merged = { ...DEFAULTS, ...(source || {}) }
  const problems = []

  let apiBase = String(merged.apiBase || DEFAULTS.apiBase).trim().replace(/\/+$/, '')
  if (!/^https?:\/\//i.test(apiBase)) {
    problems.push(`apiBase 要是 http(s) 地址，现在是 ${JSON.stringify(merged.apiBase)}，已退回 ${DEFAULTS.apiBase}`)
    apiBase = DEFAULTS.apiBase
  }

  let npmRegistry = String(merged.npmRegistry || DEFAULTS.npmRegistry).trim().replace(/\/+$/, '')
  if (!/^https?:\/\//i.test(npmRegistry)) {
    problems.push(`npmRegistry 要是 http(s) 地址，现在是 ${JSON.stringify(merged.npmRegistry)}，已退回 ${DEFAULTS.npmRegistry}`)
    npmRegistry = DEFAULTS.npmRegistry
  }

  const timeoutMs = Number(merged.timeoutMs)
  if (merged.timeoutMs !== undefined && !(Number.isFinite(timeoutMs) && timeoutMs >= 1000)) {
    problems.push(`timeoutMs 要是 ≥ 1000 的毫秒数，现在是 ${JSON.stringify(merged.timeoutMs)}，已退回 ${DEFAULTS.timeoutMs}`)
  }

  return {
    apiBase,
    npmRegistry,
    token: String(merged.token ?? '').trim(),
    defaultOwner: String(merged.defaultOwner ?? '').trim(),
    readOnly: merged.readOnly === true,
    allowEnvToken: merged.allowEnvToken !== false,
    timeoutMs: Number.isFinite(timeoutMs) && timeoutMs >= 1000 ? Math.min(timeoutMs, 120_000) : DEFAULTS.timeoutMs,
    userAgent: String(merged.userAgent || DEFAULTS.userAgent),
    problems,
  }
}

/**
 * 按优先级找令牌，返回 `{ token, source, kind }`；找不到时 `token` 是空串。
 * 每次操作都重新解析，所以改完令牌文件或配置下一句就生效，不用重启。
 */
export async function resolveToken(ctx, settings) {
  if (settings.token) return { token: settings.token, source: '插件配置里的 token', kind: 'config' }

  const credentials = credentialService(ctx)
  if (credentials) {
    try {
      const record = await credentials.readRecord(CREDENTIAL_KEY)
      const key = record?.kind === 'api-key' ? record.key : undefined
      if (key && key.trim()) return { token: key.trim(), source: '已保存的凭据记录（设置里填的）', kind: 'credential' }
    } catch {
      // 凭据服务不可用就继续看后面的来源
    }
  }

  if (settings.allowEnvToken) {
    for (const variable of ['GITHUB_TOKEN', 'GH_TOKEN']) {
      const value = process.env[variable]
      if (value && value.trim()) return { token: value.trim(), source: `环境变量 ${variable}`, kind: 'env' }
    }
  }

  const fromFile = readTokenFile()
  if (fromFile) return { token: fromFile.value, source: `令牌文件 ${fromFile.file}`, kind: 'file' }

  return { token: '', source: '还没有配置', kind: 'none' }
}

/** 可选注入的凭据服务；profile 里没有它时返回 undefined。 */
function credentialService(ctx) {
  try {
    const service = ctx.get?.('credentials')
    if (!service) return undefined
    if (typeof service.readRecord !== 'function' || typeof service.modifyRecord !== 'function') return undefined
    return service
  } catch {
    return undefined
  }
}

/** 读令牌文件（含 .txt 别名），没有或读不到就返回 undefined。 */
function readTokenFile() {
  for (const file of [TOKEN_FILE, TOKEN_FILE_ALIAS]) {
    try {
      const value = readFileSync(file, 'utf8').trim()
      if (value) return { file, value }
    } catch {
      // 没有这个文件很正常
    }
  }
  return undefined
}

/** 把令牌写进数据目录里的文件（Windows 上靠 NTFS 权限，其余平台 0600）。 */
function writeTokenFile(token) {
  mkdirSync(DATA_DIR, { recursive: true })
  writeFileSync(TOKEN_FILE, `${token}\n`, { encoding: 'utf8', mode: 0o600 })
  try {
    chmodSync(TOKEN_FILE, 0o600)
  } catch {
    // Windows 上改了也不影响使用
  }
}

/** 拼请求地址：允许写 `/repos/o/r`，也允许写完整的 api 地址。 */
export function buildUrl(apiBase, rawPath, query) {
  const base = String(apiBase).replace(/\/+$/, '')
  let url
  if (/^https?:\/\//i.test(String(rawPath))) {
    url = new URL(String(rawPath))
    if (url.origin !== new URL(base).origin) {
      throw new Error(`只允许请求 ${base} 这个地址，收到的是 ${url.origin}`)
    }
  } else {
    const clean = String(rawPath || '/').startsWith('/') ? String(rawPath || '/') : `/${rawPath}`
    url = new URL(`${base}${clean}`)
  }
  for (const [key, value] of Object.entries(query || {})) {
    if (value === undefined || value === null || value === '') continue
    url.searchParams.set(key, String(value))
  }
  return url.toString()
}

/** 发一次 GitHub REST 请求，网络错误抛异常，HTTP 错误交给调用方判断。 */
export async function request(settings, token, options) {
  const { method = 'GET', path, query, body, accept, signal } = options
  const url = buildUrl(settings.apiBase, path, query)
  const headers = {
    accept: accept || 'application/vnd.github+json',
    'x-github-api-version': '2022-11-28',
    'user-agent': settings.userAgent,
  }
  if (token) headers.authorization = `Bearer ${token}`
  let payload
  if (body !== undefined) {
    payload = JSON.stringify(body)
    headers['content-type'] = 'application/json'
  }

  const signals = [AbortSignal.timeout(settings.timeoutMs)]
  if (signal) signals.push(signal)

  let response
  try {
    response = await fetch(url, {
      method,
      headers,
      body: payload,
      signal: AbortSignal.any(signals),
    })
  } catch (error) {
    throw new Error(`连不上 ${new URL(url).origin}：${describeFetchError(error)}`)
  }

  let text = ''
  try {
    text = await response.text()
  } catch {
    text = ''
  }
  let json
  try {
    json = text.trim() ? JSON.parse(text) : undefined
  } catch {
    json = undefined
  }

  return {
    ok: response.ok,
    status: response.status,
    statusText: response.statusText,
    headers: response.headers,
    text,
    json,
    method,
    url,
  }
}

/** 把 fetch 的网络错误翻成人话。 */
function describeFetchError(error) {
  if (error?.name === 'TimeoutError') return '请求超时'
  if (error?.name === 'AbortError') return '已取消'
  const cause = error?.cause
  const inner = cause?.errors?.[0] ?? cause
  const code = inner?.code
  if (code === 'ENOTFOUND') return '域名解析失败（网络可能要走代理）'
  if (code === 'ECONNREFUSED' || code === 'ECONNRESET') return '连接被拒绝或中断'
  if (code === 'ETIMEDOUT' || code === 'UND_ERR_CONNECT_TIMEOUT') return '连接超时（网络可能要走代理）'
  const message = inner?.message || error?.message || String(error)
  return code ? `${code}：${message}` : String(message)
}

/** 失败时的统一说明：状态码、GitHub 的原话、缺令牌或缺权限怎么办。 */
export function failureText(result, token) {
  const target = (() => {
    try {
      const url = new URL(result.url)
      return `${result.method} ${url.pathname}`
    } catch {
      return `${result.method} ${result.url}`
    }
  })()
  const lines = [`请求失败：HTTP ${result.status}${result.statusText ? ` ${result.statusText}` : ''}（${target}）`]
  if (result.json?.message) lines.push(`GitHub 的原话：${result.json.message}`)
  const details = Array.isArray(result.json?.errors) ? result.json.errors.slice(0, 3) : []
  for (const detail of details) {
    const text = detail?.message || detail?.code || (typeof detail === 'string' ? detail : JSON.stringify(detail))
    if (text) lines.push(`- ${text}`)
  }
  if (!token && [401, 403, 404].includes(result.status)) {
    lines.push('现在没有 GitHub 令牌：私有仓库和任何写操作都要令牌。先跑一次 github_auth，或者到「设置 → GitHub 账号」填一个。')
  }
  if (token && result.status === 403) {
    lines.push('令牌是有的，所以大概率是权限不够：classic 令牌要勾 repo；fine-grained 令牌要在目标仓库上给 Contents 的 Read and write（要建仓库再给 Administration）。')
  }
  if (token && result.status === 404) {
    lines.push('404 多半是仓库、分支或路径写错了；地址没错的话，也可能是这个令牌看不到该私有仓库。')
  }
  if (result.status === 401) lines.push('令牌可能过期或被撤销了，用 github_auth 重新保存一个，或者在「设置 → GitHub 账号」里换一个。')
  if (result.status === 403 && /rate limit/i.test(result.json?.message || '')) lines.push(rateLine(result.headers))
  if (result.status === 409) lines.push('文件在读取之后又被改过（sha 不匹配），重新读一次再写。')
  return lines.filter(Boolean).join('\n')
}

/** 失败就抛错，成功把结果原样返回。 */
function ensureOk(result, token) {
  if (!result.ok) throw new Error(failureText(result, token))
  return result
}

/** 限流信息，附在每个响应后面。 */
function rateLine(headers) {
  const info = rateInfo(headers)
  if (!info) return undefined
  return `限流：剩余 ${info.remaining}${info.limit ? `/${info.limit}` : ''}${info.resetAt ? `，${timeText(info.resetAt)} 重置` : ''}`
}

/** 把限流响应头拆成结构化信息。 */
function rateInfo(headers) {
  const remaining = headers?.get?.('x-ratelimit-remaining')
  if (remaining === null || remaining === undefined) return undefined
  const limit = Number(headers.get('x-ratelimit-limit'))
  const reset = Number(headers.get('x-ratelimit-reset'))
  return {
    remaining: Number(remaining),
    limit: Number.isFinite(limit) ? limit : undefined,
    reset: Number.isFinite(reset) && reset > 0 ? new Date(reset * 1000).toISOString() : undefined,
    resetAt: Number.isFinite(reset) && reset > 0 ? new Date(reset * 1000) : undefined,
  }
}

/** Link 头里有下一页时给一句翻页提示。 */
function nextPageHint(headers) {
  const link = headers?.get?.('link')
  if (!link) return undefined
  const next = /<([^>]+)>;\s*rel="next"/.exec(link)
  if (!next) return undefined
  const page = /[?&]page=(\d+)/.exec(next[1])
  return page ? `还有更多结果，下一页用 page=${page[1]}` : '还有更多结果'
}

/** 本地时间 `YYYY-MM-DD HH:mm`。 */
function timeText(value) {
  if (!value) return '未知时间'
  const date = value instanceof Date ? value : new Date(value)
  if (Number.isNaN(date.getTime())) return String(value)
  const pad = number => String(number).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`
}

/** 字节数转成人话。 */
function bytesText(size) {
  if (!Number.isFinite(size)) return '大小未知'
  if (size < 1024) return `${size} B`
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KB`
  return `${(size / 1024 / 1024).toFixed(2)} MB`
}

/** 仓库内的相对路径 → URL 尾巴，保留 `/` 只转义每一段。 */
function contentsSuffix(path) {
  const cleaned = String(path ?? '').replace(/^\/+/, '').replace(/\/+$/, '')
  return cleaned ? `/${cleaned.split('/').map(encodeURIComponent).join('/')}` : ''
}

/** 取必填字符串参数。 */
function requireText(value, field, hint) {
  const text = String(value ?? '').trim()
  if (!text) throw new Error(`${field} 不能为空${hint ? `：${hint}` : ''}`)
  return text
}

/** 取数字参数并夹在范围内。 */
function clampNumber(value, fallback, min, max) {
  const number = Number(value)
  if (!Number.isFinite(number)) return fallback
  return Math.min(Math.max(Math.trunc(number), min), max)
}

/** 截断长文本。 */
function bound(text, limit = MAX_OUTPUT_CHARS) {
  const value = String(text ?? '')
  if (value.length <= limit) return value
  return `${value.slice(0, limit)}\n…（已截断，原始长度 ${value.length} 个字符）`
}

/** 读 JSON，失败返回 undefined。 */
function readJson(file) {
  try {
    return JSON.parse(readFileSync(file, 'utf8'))
  } catch {
    return undefined
  }
}

/** 写 JSON，失败返回 false。 */
function writeJson(file, value) {
  try {
    mkdirSync(DATA_DIR, { recursive: true })
    writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`, 'utf8')
    return true
  } catch {
    return false
  }
}

/** 组装运行时：令牌解析、默认 owner、只读开关。 */
function createRuntime(ctx, settings) {
  const cache = { login: undefined }

  const runtime = {
    ctx,
    settings,

    /** 当前令牌 `{ token, source }`。 */
    token() {
      return resolveToken(ctx, settings)
    },

    /** owner 的解析顺序：参数 → 配置 → 缓存 → 记忆文件 → 当前账号。 */
    async defaultOwner(explicit) {
      const given = String(explicit ?? '').trim()
      if (given) return given
      if (settings.defaultOwner) return settings.defaultOwner
      if (cache.login) return cache.login
      const remembered = readJson(ACCOUNT_FILE)
      if (remembered?.login) {
        cache.login = remembered.login
        return cache.login
      }
      const resolved = await resolveToken(ctx, settings)
      if (!resolved.token) return undefined
      const result = await request(settings, resolved.token, { path: '/user' })
      if (result.ok && result.json?.login) {
        cache.login = result.json.login
        writeJson(ACCOUNT_FILE, { login: result.json.login, at: new Date().toISOString() })
        return cache.login
      }
      return undefined
    },

    /** 写操作前的检查。 */
    writable() {
      if (settings.readOnly) {
        throw new Error('插件现在是只读模式（配置 readOnly: true），写操作被拒绝了。要放开就把 readOnly 改成 false。')
      }
    },

    /** 记住当前账号，省一次请求。 */
    remember(login) {
      if (!login) return
      cache.login = login
      writeJson(ACCOUNT_FILE, { login, at: new Date().toISOString() })
    },
  }

  return runtime
}

/**
 * 令牌的查询 / 保存 / 删除。
 * 工具（github_auth）和网页（设置 → GitHub 账号）共用这一份实现。
 */
function createOperations(runtime, settings) {
  const { ctx } = runtime

  /** 当前状态；有令牌就顺便验一次并回报账号、类型、限流。 */
  async function state() {
    const resolved = await runtime.token()
    const base = {
      configured: Boolean(resolved.token),
      source: resolved.source,
      sourceKind: resolved.kind,
      apiBase: settings.apiBase,
      readOnly: settings.readOnly,
      tokenFile: TOKEN_FILE,
      problems: settings.problems,
    }
    if (!resolved.token) return base

    const result = await request(settings, resolved.token, { path: '/user' })
    if (!result.ok) {
      return {
        ...base,
        error: `HTTP ${result.status}${result.json?.message ? `：${result.json.message}` : ''}`,
      }
    }
    const account = result.json || {}
    runtime.remember(account.login)
    const scopes = result.headers.get('x-oauth-scopes')
    return {
      ...base,
      login: account.login,
      name: account.name || '',
      tokenKind: scopes ? 'classic' : 'fine-grained',
      scopes: scopes || '',
      expires: result.headers.get('github-authentication-token-expiration') || '',
      rate: rateInfo(result.headers),
    }
  }

  /**
   * 验证并保存令牌。
   * @param token 令牌原文。
   * @returns 保存位置和新状态；验证失败抛错，不写任何东西。
   */
  async function save(token) {
    const value = String(token ?? '').trim()
    if (!value) throw new Error('令牌是空的。')

    const verified = await request(settings, value, { path: '/user' })
    if (!verified.ok) {
      throw new Error(
        `令牌验证失败：HTTP ${verified.status}${verified.json?.message ? `（${verified.json.message}）` : ''}。没有保存。`,
      )
    }

    const credentials = credentialService(ctx)
    let storedIn = ''
    let warning = ''
    if (credentials) {
      try {
        await credentials.modifyRecord(CREDENTIAL_KEY, async () => ({ kind: 'api-key', key: value }))
        storedIn = '凭据服务'
      } catch (error) {
        warning = `凭据服务保存失败（${error?.message || error}），改存令牌文件。`
      }
    }
    if (!storedIn) {
      writeTokenFile(value)
      storedIn = `令牌文件 ${TOKEN_FILE}`
    }
    if (settings.token) warning = '配置里也写了 token，它优先级更高，会继续用配置里的那个。'

    runtime.remember(verified.json?.login)
    const after = await state()
    return { ...after, storedIn, warning: warning || undefined }
  }

  /** 删除保存的令牌（凭据记录 + 令牌文件），配置和环境变量不动。 */
  async function forget() {
    const removed = []
    const credentials = credentialService(ctx)
    if (credentials) {
      try {
        await credentials.deleteRecord(CREDENTIAL_KEY)
        removed.push('凭据服务里的记录')
      } catch {
        // 没有记录或删不掉都不影响后面
      }
    }
    for (const file of [TOKEN_FILE, TOKEN_FILE_ALIAS]) {
      if (!existsSync(file)) continue
      try {
        unlinkSync(file)
        removed.push(file)
      } catch {
        // 删不掉就让状态回报剩下的来源
      }
    }
    const after = await state()
    return { ...after, removed }
  }

  return { state, save, forget }
}

// ---------------------------------------------------------------------------
// npm 发布
// ---------------------------------------------------------------------------

/** 读 npm 令牌文件（含 .txt 别名），没有就返回 undefined。 */
function readNpmTokenFile() {
  for (const file of [NPM_TOKEN_FILE, `${NPM_TOKEN_FILE}.txt`]) {
    try {
      const value = readFileSync(file, 'utf8').trim()
      if (value) return { file, value }
    } catch {
      // 没有这个文件很正常
    }
  }
  return undefined
}

/** 把 npm 令牌写进数据目录（一行，0600）。 */
function writeNpmTokenFile(token) {
  mkdirSync(DATA_DIR, { recursive: true })
  writeFileSync(NPM_TOKEN_FILE, `${token}\n`, { encoding: 'utf8', mode: 0o600 })
  try {
    chmodSync(NPM_TOKEN_FILE, 0o600)
  } catch {
    // Windows 上改了也不影响使用
  }
}

/**
 * 按优先级找 npm 令牌：凭据服务 → 环境变量 NPM_TOKEN → 令牌文件。
 * 每次操作都重新解析，所以改完令牌下一句就生效。
 */
async function resolveNpmToken(ctx, settings) {
  const credentials = credentialService(ctx)
  if (credentials) {
    try {
      const record = await credentials.readRecord(NPM_CREDENTIAL_KEY)
      const key = record?.kind === 'api-key' ? record.key : undefined
      if (key && key.trim()) return { token: key.trim(), source: '已保存的凭据记录（设置里填的）', kind: 'credential' }
    } catch {
      // 凭据服务不可用就继续看后面的来源
    }
  }

  if (settings.allowEnvToken) {
    const value = process.env.NPM_TOKEN
    if (value && value.trim()) return { token: value.trim(), source: '环境变量 NPM_TOKEN', kind: 'env' }
  }

  const fromFile = readNpmTokenFile()
  if (fromFile) return { token: fromFile.value, source: `令牌文件 ${fromFile.file}`, kind: 'file' }

  return { token: '', source: '还没有配置', kind: 'none' }
}

/** npm 接口失败时的说明。和 GitHub 分开写：这里的 404/403 含义不一样。 */
function npmFailureText(result) {
  const lines = [`请求失败：HTTP ${result.status}${result.statusText ? ` ${result.statusText}` : ''}（${result.method} ${result.url}）`]
  if (result.json?.message) lines.push(`npm 的原话：${result.json.message}`)
  if (result.status === 401) lines.push('令牌无效或已过期：去 npm 网站重新生成一个，再点「保存并验证」。')
  if (result.status === 403) lines.push('令牌没被接受：Granular Access Token 需要 Read and write 权限，并勾上 Bypass 2FA。')
  return lines.join('\n')
}

/** 用 npm registry 的地址发一次请求（复用 GitHub 那套 fetch 封装）。 */
function npmRequest(settings, token, options) {
  return request({ ...settings, apiBase: settings.npmRegistry }, token, options)
}

/**
 * 找能执行 publish 的运行时：优先 DSH 自带的 node + pnpm，
 * 其次 PATH 里的 pnpm。返回候选列表，调用方按顺序试到第一个能启动的。
 */
function publishCandidates() {
  const list = []
  const windows = process.platform === 'win32'
  const home = process.env.DSH_HOME || join(homedir(), '.dsh')
  const runtimes = join(home, 'dsh-runtimes')
  try {
    for (const entry of readdirSync(runtimes, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue
      const deps = join(runtimes, entry.name, 'dependencies')
      const node = join(deps, 'node', 'bin', windows ? 'node.exe' : 'node')
      const pnpm = join(deps, 'pnpm', 'bin', 'pnpm.mjs')
      if (existsSync(node) && existsSync(pnpm)) list.push({ command: node, prefix: [pnpm], label: 'DSH 自带的 pnpm' })
    }
  } catch {
    // 没有 dsh-runtimes 目录就只看 PATH
  }
  list.push({ command: windows ? 'pnpm.cmd' : 'pnpm', prefix: [], label: 'PATH 里的 pnpm', shell: windows })
  return list
}

/** 起一个子进程跑 pnpm publish，收集输出；超时就杀掉。 */
function runPublisher(candidate, options) {
  const args = [...candidate.prefix, 'publish', '--no-git-checks', '--access', options.access]
  if (options.tag) args.push('--tag', options.tag)
  if (options.dryRun) args.push('--dry-run')
  return new Promise((resolvePromise, rejectPromise) => {
    let child
    try {
      child = spawn(candidate.command, args, {
        cwd: options.dir,
        env: { ...process.env, NPM_CONFIG_USERCONFIG: options.rcPath, CI: '1' },
        shell: candidate.shell === true,
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      })
    } catch (error) {
      rejectPromise(error)
      return
    }
    let output = ''
    const collect = chunk => {
      output = (output + String(chunk)).slice(-120_000)
    }
    child.stdout?.on('data', collect)
    child.stderr?.on('data', collect)
    const timer = setTimeout(() => {
      try {
        child.kill('SIGKILL')
      } catch {
        // 已经退出了
      }
    }, PUBLISH_TIMEOUT_MS)
    child.on('error', error => {
      clearTimeout(timer)
      rejectPromise(error)
    })
    child.on('close', code => {
      clearTimeout(timer)
      resolvePromise({ code, output })
    })
  })
}

/** npm 令牌的状态 / 保存 / 删除 / 发布。 */
function createNpmOperations(ctx, settings) {
  /** 令牌来源、账号；有令牌就顺手 whoami 一下。 */
  async function state() {
    const resolved = await resolveNpmToken(ctx, settings)
    const base = {
      configured: Boolean(resolved.token),
      source: resolved.source,
      sourceKind: resolved.kind,
      registry: settings.npmRegistry,
    }
    if (!resolved.token) return base
    try {
      const result = await npmRequest(settings, resolved.token, { path: '/-/whoami' })
      if (!result.ok) return { ...base, configured: false, error: npmFailureText(result) }
      return { ...base, configured: true, login: result.json?.username }
    } catch (error) {
      return { ...base, configured: false, error: `连不上 ${settings.npmRegistry}：${error?.message || error}` }
    }
  }

  /** 验证并保存令牌；验证失败不写任何东西。 */
  async function save(token) {
    const value = String(token ?? '').trim()
    if (!value) throw new Error('令牌是空的。')

    const verified = await npmRequest(settings, value, { path: '/-/whoami' })
    if (!verified.ok) throw new Error(`令牌验证失败：${npmFailureText(verified)}`)
    const login = verified.json?.username

    const credentials = credentialService(ctx)
    let storedIn = ''
    let warning = ''
    if (credentials) {
      try {
        await credentials.modifyRecord(NPM_CREDENTIAL_KEY, async () => ({ kind: 'api-key', key: value }))
        storedIn = '凭据服务'
      } catch (error) {
        warning = `凭据服务保存失败（${error?.message || error}），改存令牌文件。`
      }
    }
    if (!storedIn) {
      writeNpmTokenFile(value)
      storedIn = `令牌文件 ${NPM_TOKEN_FILE}`
    }

    const after = await state()
    return { ...after, login: login ?? after.login, storedIn, warning: warning || undefined }
  }

  /** 删除保存的 npm 令牌（凭据记录 + 令牌文件），环境变量不动。 */
  async function forget() {
    const removed = []
    const credentials = credentialService(ctx)
    if (credentials) {
      try {
        await credentials.deleteRecord(NPM_CREDENTIAL_KEY)
        removed.push('凭据服务里的记录')
      } catch {
        // 没有记录或删不掉都不影响后面
      }
    }
    for (const file of [NPM_TOKEN_FILE, `${NPM_TOKEN_FILE}.txt`]) {
      if (!existsSync(file)) continue
      try {
        unlinkSync(file)
        removed.push(file)
      } catch {
        // 删不掉就让状态回报剩下的来源
      }
    }
    const after = await state()
    return { ...after, removed }
  }

  /** 在 dir 里跑一次 pnpm publish，然后去 registry 确认版本真的上线。 */
  async function publish(args) {
    const dir = resolve(String(args.dir || '').trim() || '.')
    const manifestPath = join(dir, 'package.json')
    if (!existsSync(manifestPath)) throw new Error(`找不到 ${manifestPath}：dir 要指向含 package.json 的包目录。`)
    let manifest
    try {
      manifest = JSON.parse(readFileSync(manifestPath, 'utf8'))
    } catch (error) {
      throw new Error(`${manifestPath} 不是合法 JSON：${error?.message || error}`)
    }
    const packageName = String(manifest.name || '').trim()
    const version = String(manifest.version || '').trim()
    if (!packageName || !version) throw new Error('package.json 里缺少 name 或 version。')

    const resolved = await resolveNpmToken(ctx, settings)
    if (!resolved.token) throw new Error('发布需要 npm 令牌：到「设置 → npm 发布」填一个，或者用 npm_publish action="save" 存一个。')

    const access = args.access === 'restricted' ? 'restricted' : 'public'
    const tag = String(args.tag || '').trim()
    const dryRun = args.dryRun === true
    const rcPath = join(DATA_DIR, `.npmrc-${process.pid}-${Date.now()}`)
    mkdirSync(DATA_DIR, { recursive: true })
    const registryHost = new URL(settings.npmRegistry).host
    writeFileSync(rcPath, `registry=${settings.npmRegistry}\n//${registryHost}/:_authToken=${resolved.token}\n`, { encoding: 'utf8', mode: 0o600 })
    try {
      chmodSync(rcPath, 0o600)
    } catch {
      // Windows 上改了也不影响使用
    }

    let attempt
    let lastError
    try {
      for (const candidate of publishCandidates()) {
        try {
          attempt = await runPublisher(candidate, { dir, rcPath, tag, access, dryRun })
          attempt.label = candidate.label
          break
        } catch (error) {
          if (error?.code !== 'ENOENT') throw error
          lastError = error
        }
      }
    } finally {
      try {
        unlinkSync(rcPath)
      } catch {
        // 临时文件删不掉不影响结果
      }
    }
    if (!attempt) throw new Error(`找不到 pnpm：${lastError?.message || 'PATH 里没有 pnpm，DSH 运行时里也没有'}`)

    const result = {
      package: packageName,
      version,
      tag: tag || 'latest',
      access,
      dryRun,
      publisher: attempt.label,
      code: attempt.code,
      output: bound(attempt.output.trim() || '（没有输出）', 4000),
    }
    if (attempt.code !== 0) return result
    if (dryRun) return result

    try {
      const verify = await npmRequest(settings, resolved.token, {
        path: `/${encodeURIComponent(packageName)}`,
        query: { cachebust: String(Date.now()) },
      })
      if (verify.ok) {
        result.latest = verify.json?.['dist-tags']?.latest
        result.published = Boolean(verify.json?.versions?.[version])
      }
    } catch {
      // 发布成功但核对失败时不要谎报失败
    }
    return result
  }

  return { state, save, forget, publish }
}

// ---------------------------------------------------------------------------
// 给网页半边用的 HTTP 接口
// ---------------------------------------------------------------------------

/** 网页接口统一的 JSON 响应。 */
function sendJson(res, status, body) {
  const payload = JSON.stringify(body)
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
    'content-length': Buffer.byteLength(payload),
  })
  res.end(payload)
}

/** 读 JSON 请求体，超过上限就拒绝。 */
function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = []
    let size = 0
    req.on('data', chunk => {
      size += chunk.length
      if (size > MAX_BODY_BYTES) {
        reject(new Error('请求体太大'))
        req.destroy()
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => {
      const text = Buffer.concat(chunks).toString('utf8').trim()
      if (!text) return resolve({})
      try {
        resolve(JSON.parse(text))
      } catch {
        reject(new Error('请求体不是 JSON'))
      }
    })
    req.on('error', reject)
  })
}

/**
 * 同源闸：挡住别的网站发过来的请求（本机 socket 上也可能有恶意 Origin）。
 * 浏览器同源请求带 sec-fetch-site: same-origin；桌面面板的 fetch 同源同样放行。
 */
function sameOrigin(req) {
  const site = String(req.headers['sec-fetch-site'] || '').trim().toLowerCase()
  if (site && !['same-origin', 'none'].includes(site)) return false
  const origin = String(req.headers.origin || '').trim()
  if (!origin) return true
  try {
    return new URL(origin).host === String(req.headers.host || '').trim()
  } catch {
    return false
  }
}

/** 网页接口的守卫：方法、同源、自定义头。返回 true 表示已经拒绝了。 */
function blocked(req, res, method) {
  if (!sameOrigin(req)) {
    sendJson(res, 403, { ok: false, error: '跨站请求被拒绝' })
    return true
  }
  if (String(req.method || '').toUpperCase() !== method) {
    res.writeHead(405, { allow: method, 'content-type': 'application/json; charset=utf-8' })
    res.end(JSON.stringify({ ok: false, error: `只接受 ${method}` }))
    return true
  }
  if (method !== 'GET' && req.headers['x-github-api'] !== '1') {
    sendJson(res, 403, { ok: false, error: '缺少 x-github-api 请求头' })
    return true
  }
  return false
}

/**
 * 注册网页接口。没有 webServer（比如纯命令行 profile）就什么也不做。
 *
 * DSH 0.3 起，插件行可能比 webServer 服务更早就绪，apply 里当场 `ctx.get('webServer')`
 * 会拿到 undefined，接口就静默消失了（设置页因此 404）。所以用 `ctx.inject` 等服务
 * 就绪后再注册；服务始终不出现的 profile 里这段就永远不执行，四个工具照常可用。
 * @param ctx 插件上下文。
 * @param operations 共用的令牌操作。
 * @param npmOperations npm 令牌和发布操作。
 */
function registerWebRoutes(ctx, operations, npmOperations) {
  /** 服务就绪后执行一次；注册挂在注入上下文上，服务下线时自动回收。 */
  const attach = webCtx => {
    let server
    try {
      server = webCtx.get?.('webServer') ?? webCtx.webServer
    } catch {
      server = undefined
    }
    if (!server || typeof server.register !== 'function') return

    const route = (path, handler) => {
      webCtx.effect(() => server.register({ kind: 'exact', path: `${UI_PATH}${path}`, handler }))
    }

    route('/state', (req, res) => {
      if (blocked(req, res, 'GET')) return
      operations.state()
        .then(state => sendJson(res, 200, { ok: true, state }))
        .catch(error => sendJson(res, 500, { ok: false, error: error?.message || String(error) }))
    })

    route('/token', (req, res) => {
      if (blocked(req, res, 'POST')) return
      readJsonBody(req)
        .then(body => {
          if (typeof body.token !== 'string') throw new Error('缺少 token 字段')
          return operations.save(body.token)
        })
        .then(state => sendJson(res, 200, { ok: true, state }))
        .catch(error => sendJson(res, 400, { ok: false, error: error?.message || String(error) }))
    })

    route('/token/delete', (req, res) => {
      if (blocked(req, res, 'POST')) return
      operations.forget()
        .then(state => sendJson(res, 200, { ok: true, state }))
        .catch(error => sendJson(res, 500, { ok: false, error: error?.message || String(error) }))
    })

    route('/npm/state', (req, res) => {
      if (blocked(req, res, 'GET')) return
      npmOperations.state()
        .then(state => sendJson(res, 200, { ok: true, state }))
        .catch(error => sendJson(res, 500, { ok: false, error: error?.message || String(error) }))
    })

    route('/npm/token', (req, res) => {
      if (blocked(req, res, 'POST')) return
      readJsonBody(req)
        .then(body => {
          if (typeof body.token !== 'string') throw new Error('缺少 token 字段')
          return npmOperations.save(body.token)
        })
        .then(state => sendJson(res, 200, { ok: true, state }))
        .catch(error => sendJson(res, 400, { ok: false, error: error?.message || String(error) }))
    })

    route('/npm/token/delete', (req, res) => {
      if (blocked(req, res, 'POST')) return
      npmOperations.forget()
        .then(state => sendJson(res, 200, { ok: true, state }))
        .catch(error => sendJson(res, 500, { ok: false, error: error?.message || String(error) }))
    })

    route('/npm/publish', (req, res) => {
      if (blocked(req, res, 'POST')) return
      readJsonBody(req)
        .then(body => npmOperations.publish({
          dir: body.dir,
          tag: body.tag,
          access: body.access,
          dryRun: body.dryRun === true,
        }))
        .then(result => sendJson(res, 200, { ok: result.code === 0, result }))
        .catch(error => sendJson(res, 400, { ok: false, error: error?.message || String(error) }))
    })

    console.log(`[${name}] 设置页接口已就绪：${UI_PATH}/*`)
  }

  if (typeof ctx.inject === 'function') {
    try {
      ctx.inject(['webServer'], attach)
      return
    } catch (error) {
      // 老版本 cordis 没有可用的 inject 时退回当场注册
      console.log(`[${name}] 等待 webServer 失败，改成立即注册：${error?.message || error}`)
    }
  }
  attach(ctx)
}

// ---------------------------------------------------------------------------
// 工具
// ---------------------------------------------------------------------------

/** 5 个工具的定义。 */
function createTools(runtime, operations, npmOperations) {
  const settings = runtime.settings

  /** 发请求，不判断 HTTP 状态。 */
  function api(options, signal) {
    return runtime.token().then(resolved => request(settings, resolved.token, { ...options, signal }))
  }

  /** 发请求并要求成功，失败抛错。 */
  async function requireOk(options, signal) {
    const resolved = await runtime.token()
    const result = await request(settings, resolved.token, { ...options, signal })
    ensureOk(result, resolved.token)
    return result
  }

  /** owner：参数 → 配置 → 记忆 → 当前账号，一个都没有就报错。 */
  async function requireOwner(explicit) {
    const owner = await runtime.defaultOwner(explicit)
    if (!owner) {
      throw new Error('不知道要操作哪个账号：要么传 owner，要么在配置里写 defaultOwner，要么配好令牌（能自动取当前账号）。')
    }
    return owner
  }

  // ---------- github_auth ----------

  /** 把状态翻成一段给人看的话。 */
  async function authStatus() {
    const state = await operations.state()
    const lines = []
    if (!state.configured) {
      lines.push('还没有配置 GitHub 令牌 —— 现在只能读公开仓库，私有仓库和写操作都会失败。')
      lines.push('')
      lines.push('最简单的配法：在 DSH 里点「设置 → GitHub 账号」，把令牌粘进去，点「保存并验证」。令牌只留在本机，不会进入对话记录。')
      lines.push('')
      lines.push(`也可以把令牌原文写进 ${TOKEN_FILE}（一行，不要引号，文件名不要带 .txt），或者让模型调用 github_auth action="save" path="<令牌文件路径>"。`)
      lines.push('还可以写在 profile 的 cordis.patch.yml 里（config.token）或者环境变量 GITHUB_TOKEN。')
      lines.push('')
      lines.push('令牌怎么做：GitHub → Settings → Developer settings → Personal access tokens。classic 勾 repo；fine-grained 选好仓库，给 Contents 的 Read and write（想建仓库再加 Administration）。')
      lines.push('** 不要把令牌贴进对话：工具参数会留在会话记录里。已经贴过的话，去 GitHub 撤销并重新生成。')
      lines.push(`API：${state.apiBase}`)
      lines.push(`只读模式：${state.readOnly ? '开' : '关'}`)
      if (state.problems.length) lines.push(`配置问题：${state.problems.join('；')}`)
      return lines.join('\n')
    }

    if (state.error) {
      return [
        `令牌来源：${state.source}`,
        `令牌验证失败：${state.error}`,
        '这个令牌可能已过期、被撤销，或者复制时多了空格。到「设置 → GitHub 账号」换一个，或者用 github_auth action="save" 重新保存。',
      ].join('\n')
    }

    lines.push(`已连接：${state.login}${state.name ? `（${state.name}）` : ''}`)
    lines.push(`令牌来源：${state.source}`)
    lines.push(`令牌类型：${state.tokenKind === 'classic' ? `classic，scopes：${state.scopes.slice(0, 300)}` : 'fine-grained 或 GitHub App（没有 scopes 头）'}`)
    if (state.expires) lines.push(`令牌到期：${state.expires}`)
    lines.push(`默认 owner：${settings.defaultOwner || state.login}`)
    lines.push(`API：${state.apiBase}`)
    lines.push(`只读模式：${state.readOnly ? '开（write / delete / create 会被拒绝）' : '关'}`)
    const rate = state.rate ? `限流：剩余 ${state.rate.remaining}${state.rate.limit ? `/${state.rate.limit}` : ''}${state.rate.reset ? `，${timeText(state.rate.reset)} 重置` : ''}` : undefined
    if (rate) lines.push(rate)
    if (state.tokenKind === 'classic' && !/(^|,\s*)(repo|public_repo)(,|$)/.test(state.scopes)) {
      lines.push('提示：这个 classic 令牌没有 repo scope，私有仓库和写操作会失败。')
    }
    if (settings.problems.length) lines.push(`配置问题：${settings.problems.join('；')}`)
    return lines.join('\n')
  }

  /** 从文件或参数拿令牌，交给共用的保存操作。 */
  async function authSave(args) {
    let token = ''
    let fromFile = false
    if (args.path) {
      const file = requireText(args.path, 'path', '令牌文件的完整路径')
      if (!existsSync(file)) throw new Error(`找不到这个文件：${file}`)
      token = readFileSync(file, 'utf8').trim()
      fromFile = true
    } else if (args.token) {
      token = String(args.token).trim()
    } else {
      throw new Error('save 需要 path（推荐）或 token 之一；只要人在 DSH 界面里，直接用「设置 → GitHub 账号」更快。')
    }
    if (!token) throw new Error('从这个来源读到的令牌是空的，检查一下文件里有没有内容。')

    const state = await operations.save(token)
    const lines = [`已连接：${state.login}${state.name ? `（${state.name}）` : ''}`]
    lines.push(`保存位置：${state.storedIn === '凭据服务' ? '凭据服务（和插件配置分开存放，不会出现在对话里）' : state.storedIn}`)
    lines.push(`令牌类型：${state.tokenKind === 'classic' ? `classic，scopes：${state.scopes.slice(0, 300)}` : 'fine-grained 或 GitHub App（没有 scopes 头）'}`)
    if (state.rate) lines.push(`限流：剩余 ${state.rate.remaining}${state.rate.limit ? `/${state.rate.limit}` : ''}`)
    if (state.warning) lines.push(`注意：${state.warning}`)
    if (fromFile && args.removeFileAfterSave === true) {
      try {
        unlinkSync(String(args.path))
        lines.push(`已删除 ${args.path}`)
      } catch (error) {
        lines.push(`删除 ${args.path} 失败：${error?.message || error}`)
      }
    } else if (fromFile) {
      lines.push(`令牌文件还留在 ${args.path}：确认没用了就自己删掉，或者下次传 removeFileAfterSave=true。`)
    }
    lines.push('现在可以让模型列仓库、读写文件了。')
    return lines.join('\n')
  }

  /** 删掉保存的令牌。 */
  async function authForget() {
    const state = await operations.forget()
    const lines = []
    lines.push(state.removed.length ? `已删除：${state.removed.join('、')}` : '没有找到保存过的令牌。')
    if (state.configured) {
      lines.push(`还有一个令牌在用：${state.source}。要彻底断开就改配置或环境变量。`)
    } else {
      lines.push('现在没有任何令牌，只剩公开仓库的匿名读取。')
    }
    return lines.join('\n')
  }

  // ---------- github_repos ----------

  /** 列当前账号能看到的仓库。 */
  async function listRepositories(args, signal) {
    const resolved = await runtime.token()
    const perPage = clampNumber(args.perPage, 30, 1, 100)
    const page = clampNumber(args.page, 1, 1, 10_000)
    const result = await request(settings, resolved.token, {
      path: '/user/repos',
      query: {
        affiliation: 'owner,collaborator,organization_member',
        sort: 'updated',
        direction: 'desc',
        per_page: perPage,
        page,
      },
      signal,
    })
    ensureOk(result, resolved.token)
    const repos = Array.isArray(result.json) ? result.json : []
    if (!repos.length) return '这个账号还没有任何仓库。'
    const lines = [`仓库 ${repos.length} 个（第 ${page} 页，每页 ${perPage}，按更新时间倒序）`]
    for (const repo of repos) {
      lines.push(
        `- ${repo.full_name}${repo.private ? ' · 私有' : ''} · 默认分支 ${repo.default_branch || '未知'} · ${timeText(repo.pushed_at || repo.updated_at)} 更新`,
      )
      if (repo.description) lines.push(`  ${bound(String(repo.description).replace(/\s+/g, ' ').trim(), 200)}`)
    }
    const hint = nextPageHint(result.headers)
    if (hint) lines.push(hint)
    return lines.join('\n')
  }

  /** 一个仓库的详情。 */
  async function repositoryInfo(args, signal) {
    const owner = await requireOwner(args.owner)
    const repo = requireText(args.repo, 'repo')
    const result = await requireOk({ path: `/repos/${owner}/${repo}`, signal })
    const data = result.json || {}
    const permissions = data.permissions || {}
    const lines = [
      `${data.full_name || `${owner}/${repo}`}${data.private ? '（私有）' : '（公开）'}${data.fork ? ' · fork' : ''}`,
    ]
    if (data.description) lines.push(`描述：${data.description}`)
    lines.push(
      `默认分支：${data.default_branch || '未知'}`,
      `最后推送：${timeText(data.pushed_at)}`,
      `地址：${data.html_url || `https://github.com/${owner}/${repo}`}`,
      `可写：${permissions.push ? '是' : '否'}${permissions.admin ? '（管理员）' : ''}`,
      `大小：${bytesText((data.size || 0) * 1024)}${data.language ? ` · 主要语言 ${data.language}` : ''}`,
      `关注：${data.stargazers_count ?? 0} star · ${data.forks_count ?? 0} fork · ${data.open_issues_count ?? 0} 未关闭 issue`,
    )
    if (data.visibility) lines.push(`可见性：${data.visibility}`)
    return lines.join('\n')
  }

  /** 分支列表。 */
  async function listBranches(args, signal) {
    const owner = await requireOwner(args.owner)
    const repo = requireText(args.repo, 'repo')
    const perPage = clampNumber(args.perPage, 100, 1, 100)
    const result = await requireOk({
      path: `/repos/${owner}/${repo}/branches`,
      query: { per_page: perPage, page: clampNumber(args.page, 1, 1, 10_000) },
      signal,
    })
    const branches = Array.isArray(result.json) ? result.json : []
    if (!branches.length) return `${owner}/${repo} 没有任何分支。`
    const lines = [`${owner}/${repo} 的分支 ${branches.length} 个`]
    for (const branch of branches) {
      const author = branch.commit?.commit?.author?.name
      lines.push(
        `- ${branch.name}${branch.protected ? ' · 受保护' : ''} · ${String(branch.commit?.sha || '').slice(0, 7)}${author ? ` · ${author}` : ''}`,
      )
    }
    const hint = nextPageHint(result.headers)
    if (hint) lines.push(hint)
    return lines.join('\n')
  }

  /** 最近的提交。 */
  async function listCommits(args, signal) {
    const resolved = await runtime.token()
    const owner = await requireOwner(args.owner)
    const repo = requireText(args.repo, 'repo')
    const perPage = clampNumber(args.perPage, 20, 1, 100)
    const result = await request(settings, resolved.token, {
      path: `/repos/${owner}/${repo}/commits`,
      query: {
        sha: args.branch || undefined,
        path: args.path || undefined,
        per_page: perPage,
        page: clampNumber(args.page, 1, 1, 10_000),
      },
      signal,
    })
    if (result.status === 409) return `${owner}/${repo} 还是空的，没有任何提交。`
    ensureOk(result, resolved.token)
    const commits = Array.isArray(result.json) ? result.json : []
    if (!commits.length) return `${owner}/${repo}${args.branch ? ` 的 ${args.branch}` : ''} 上没有提交。`
    const lines = [`${owner}/${repo} 最近 ${commits.length} 个提交${args.branch ? `（${args.branch}）` : ''}`]
    for (const commit of commits) {
      const message = String(commit.commit?.message || '').split('\n')[0]
      const author = commit.commit?.author?.name || commit.author?.login || '未知作者'
      lines.push(`- ${String(commit.sha || '').slice(0, 7)} · ${timeText(commit.commit?.author?.date)} · ${author} —— ${message}`)
    }
    const hint = nextPageHint(result.headers)
    if (hint) lines.push(hint)
    return lines.join('\n')
  }

  /** 新建仓库。 */
  async function createRepository(args, signal) {
    runtime.writable()
    const resolved = await runtime.token()
    if (!resolved.token) throw new Error('建仓库需要令牌，先到「设置 → GitHub 账号」配一个。')
    const repoName = requireText(args.name, 'name', '仓库名，例如 my-demo')
    const result = await request(settings, resolved.token, {
      method: 'POST',
      path: '/user/repos',
      body: {
        name: repoName,
        private: args.private === true,
        description: args.description ? String(args.description) : undefined,
        auto_init: args.autoInit !== false,
      },
      signal,
    })
    ensureOk(result, resolved.token)
    const data = result.json || {}
    return [
      `已创建 ${data.full_name || repoName}${data.private ? '（私有）' : '（公开）'}`,
      `默认分支：${data.default_branch || 'main'}`,
      `地址：${data.html_url || ''}`,
      args.autoInit === false
        ? '没有初始化 README，第一个文件用 github_file action="write" 写进去就行。'
        : '已经带了 README，可以直接写文件。',
    ].join('\n')
  }

  // ---------- github_file ----------

  /** 读文件、读目录、列目录。 */
  async function readPath(args, signal) {
    const resolved = await runtime.token()
    const owner = await requireOwner(args.owner)
    const repo = requireText(args.repo, 'repo')
    const path = String(args.path ?? '')
    const result = await request(settings, resolved.token, {
      path: `/repos/${owner}/${repo}/contents${contentsSuffix(path)}`,
      query: args.branch ? { ref: args.branch } : undefined,
      signal,
    })
    if (result.status === 404) {
      const why = resolved.token
        ? '可能是路径写错了、分支不存在，或者这个令牌对该仓库没有 Contents 读取权限。'
        : '可能是路径写错了、分支不存在，或者没配令牌读不到私有仓库。'
      throw new Error(`${owner}/${repo} 里找不到 ${path || '根目录'}${args.branch ? `（分支 ${args.branch}）` : ''}。${why}`)
    }
    ensureOk(result, resolved.token)

    if (Array.isArray(result.json)) {
      const entries = result.json
      const lines = [`${owner}/${repo} 的目录 ${path || '/'}${args.branch ? `（${args.branch}）` : ''}，共 ${entries.length} 项`]
      for (const entry of entries) {
        const kind = entry.type === 'dir' ? '目录' : entry.type === 'file' ? '文件' : entry.type
        lines.push(
          `- ${kind} ${entry.name}${entry.type === 'file' ? `（${bytesText(entry.size)}，sha ${String(entry.sha || '').slice(0, 7)}）` : ''}`,
        )
      }
      lines.push('读文件用 action="read" 加上完整路径。')
      return lines.join('\n')
    }

    const file = result.json || {}
    const head = `${path || '/'}${args.branch ? ` @ ${args.branch}` : ''}（${bytesText(file.size)}，sha ${String(file.sha || '').slice(0, 7)}）`
    if (file.encoding === 'none' || typeof file.content !== 'string') {
      return [
        head,
        '这个文件没有内联内容：要么超过 1 MB，要么是符号链接 / 子模块。',
        '要抓原文就用 github_request：path 填 '
        + `/repos/${owner}/${repo}/contents${contentsSuffix(path)}，accept 填 application/vnd.github.raw。`,
      ].join('\n')
    }

    const buffer = Buffer.from(file.content, 'base64')
    if (buffer.includes(0)) {
      return `${head}\n看起来是二进制文件，没有返回内容（${bytesText(buffer.length)}，${buffer.length} 字节）。`
    }

    const text = buffer.toString('utf8')
    const maxChars = clampNumber(args.maxChars, DEFAULT_MAX_CHARS, 1, HARD_MAX_CHARS)
    const offset = clampNumber(args.offset, 0, 0, Number.MAX_SAFE_INTEGER)
    const slice = text.slice(offset, offset + maxChars)
    const totalLines = text.split('\n').length
    const lines = [head, `共 ${text.length} 个字符、${totalLines} 行`, '', slice]
    if (offset + slice.length < text.length) {
      lines.push('', `…还没读完：用 offset=${offset + slice.length} 接着读。`)
    }
    return lines.join('\n')
  }

  /** 写文件（新建或更新，一次提交）。 */
  async function writeFile(args, signal) {
    runtime.writable()
    const resolved = await runtime.token()
    if (!resolved.token) throw new Error('写文件需要令牌，先到「设置 → GitHub 账号」配一个。')
    const owner = await requireOwner(args.owner)
    const repo = requireText(args.repo, 'repo')
    const path = requireText(args.path, 'path', '例如 docs/notes.md')
    const message = requireText(args.message, 'message', '这是一次提交的说明')
    if (args.content === undefined || args.content === null) {
      throw new Error('write 需要 content；要建空文件就传空字符串。')
    }

    const isBase64 = args.encoding === 'base64'
    const payload = isBase64
      ? String(args.content).replace(/\s+/g, '')
      : Buffer.from(String(args.content), 'utf8').toString('base64')

    const target = `/repos/${owner}/${repo}/contents${contentsSuffix(path)}`
    let sha = args.sha ? String(args.sha) : undefined
    if (!sha) {
      const existing = await request(settings, resolved.token, {
        path: target,
        query: args.branch ? { ref: args.branch } : undefined,
        signal,
      })
      if (existing.status !== 404) {
        ensureOk(existing, resolved.token)
        if (Array.isArray(existing.json)) throw new Error(`${path} 是个目录，不能当文件写。`)
        sha = existing.json?.sha
      }
    }

    const body = { message, content: payload }
    if (sha) body.sha = sha
    if (args.branch) body.branch = args.branch
    const result = await request(settings, resolved.token, { method: 'PUT', path: target, body, signal })
    if (result.status === 409) {
      throw new Error(`${path} 在读取之后又被改过（sha 不匹配），重新读一次再写。`)
    }
    ensureOk(result, resolved.token)
    const data = result.json || {}
    return [
      `${sha ? '已更新' : '已新建'} ${owner}/${repo}/${path}${args.branch ? ` @ ${args.branch}` : ''}`,
      `提交：${String(data.commit?.sha || '').slice(0, 7)} —— ${message}`,
      `内容：${isBase64 ? 'base64' : 'UTF-8'}，${bytesText(Buffer.from(payload, 'base64').length)}`,
      data.content?.html_url || `https://github.com/${owner}/${repo}/blob/${args.branch || 'HEAD'}/${path}`,
    ].join('\n')
  }

  /** 删文件（一次提交）。 */
  async function deleteFile(args, signal) {
    runtime.writable()
    const resolved = await runtime.token()
    if (!resolved.token) throw new Error('删文件需要令牌，先到「设置 → GitHub 账号」配一个。')
    const owner = await requireOwner(args.owner)
    const repo = requireText(args.repo, 'repo')
    const path = requireText(args.path, 'path', '例如 docs/notes.md')
    const message = requireText(args.message, 'message', '这是一次提交的说明')

    const target = `/repos/${owner}/${repo}/contents${contentsSuffix(path)}`
    let sha = args.sha ? String(args.sha) : undefined
    if (!sha) {
      const existing = await request(settings, resolved.token, {
        path: target,
        query: args.branch ? { ref: args.branch } : undefined,
        signal,
      })
      if (existing.status === 404) throw new Error(`${owner}/${repo} 里找不到 ${path}。`)
      ensureOk(existing, resolved.token)
      if (Array.isArray(existing.json) || existing.json?.type === 'dir') {
        throw new Error(`${path} 是个目录，contents 接口删不了目录，只能逐个文件删。`)
      }
      sha = existing.json?.sha
    }

    const body = { message, sha }
    if (args.branch) body.branch = args.branch
    const result = await request(settings, resolved.token, { method: 'DELETE', path: target, body, signal })
    ensureOk(result, resolved.token)
    const data = result.json || {}
    return [
      `已删除 ${owner}/${repo}/${path}${args.branch ? ` @ ${args.branch}` : ''}`,
      `提交：${String(data.commit?.sha || '').slice(0, 7)} —— ${message}`,
    ].join('\n')
  }

  // ---------- github_request ----------

  /** 兜底：任意 REST 请求。 */
  async function rawRequest(args, signal) {
    const method = String(args.method || 'GET').toUpperCase()
    if (!['GET', 'POST', 'PATCH', 'PUT', 'DELETE'].includes(method)) {
      throw new Error(`method 只支持 GET / POST / PATCH / PUT / DELETE，收到 ${method}。`)
    }
    if ((method === 'POST' || method === 'PATCH' || method === 'PUT') && args.bodyJson === undefined && args.body === undefined) {
      throw new Error(`${method} 需要 body（JSON 对象）或 bodyJson（JSON 字符串）。`)
    }
    if (settings.readOnly && method !== 'GET') {
      throw new Error('插件现在是只读模式（配置 readOnly: true），只允许 GET。')
    }

    let body
    if (args.bodyJson !== undefined) {
      try {
        body = JSON.parse(String(args.bodyJson))
      } catch (error) {
        throw new Error(`bodyJson 不是合法 JSON：${error?.message || error}`)
      }
    } else if (args.body !== undefined) {
      body = args.body
    }

    const path = requireText(args.path, 'path', '例如 /repos/owner/repo/issues')
    const resolved = await runtime.token()
    const result = await request(settings, resolved.token, {
      method,
      path,
      query: args.query,
      body,
      accept: args.accept,
      signal,
    })
    ensureOk(result, resolved.token)

    const lines = [`HTTP ${result.status} · ${method} ${path}`]
    const text = args.raw === true || result.json === undefined
      ? (result.text || '（空响应）')
      : JSON.stringify(result.json, null, 2)
    const limit = clampNumber(args.maxChars, MAX_OUTPUT_CHARS, 1, HARD_MAX_CHARS)
    const offset = clampNumber(args.offset, 0, 0, Number.MAX_SAFE_INTEGER)
    const rest = text.slice(offset)
    lines.push('', rest.slice(0, limit))
    if (offset + limit < text.length) {
      lines.push('', `…还没读完：用 offset=${offset + limit} 接着读（全文 ${text.length} 个字符）。`)
    }
    const hint = nextPageHint(result.headers)
    if (hint) lines.push('', hint)
    const rate = rateLine(result.headers)
    if (rate) lines.push(rate)
    return lines.join('\n')
  }

  // ---------- npm_publish ----------

  /** npm 令牌状态。 */
  async function npmStatus() {
    const state = await npmOperations.state()
    const lines = []
    if (!state.configured) {
      lines.push('还没有配置 npm 令牌 —— 发布到 npm 需要它，查状态不受影响。')
      lines.push('')
      lines.push('配法：在 DSH 里点「设置 → npm 发布」，把 npm 令牌粘进去；或者 npm_publish action="save" path="<令牌文件路径>"。')
      if (state.error) lines.push(`当前令牌验证失败：${state.error}`)
    } else {
      lines.push(`npm 账号：${state.login || '未知'}`)
      lines.push(`令牌来源：${state.source}`)
    }
    lines.push(`registry：${state.registry}`)
    lines.push(`令牌文件（可选）：${NPM_TOKEN_FILE}`)
    return lines.join('\n')
  }

  /** 保存 npm 令牌；path 优先，令牌不进对话。 */
  async function npmSave(args) {
    let token = args.token
    let file
    if (args.path) {
      file = resolve(String(args.path))
      token = readFileSync(file, 'utf8')
    }
    const state = await npmOperations.save(token)
    if (args.removeFileAfterSave === true && file) {
      try {
        unlinkSync(file)
      } catch {
        // 删不掉也不影响令牌已经保存
      }
    }
    return [
      `已验证并保存：${state.login || '未知账号'}`,
      `存到：${state.storedIn}`,
      ...(state.warning ? [`注意：${state.warning}`] : []),
    ].join('\n')
  }

  /** 删除保存的 npm 令牌。 */
  async function npmForget() {
    const state = await npmOperations.forget()
    const removed = Array.isArray(state.removed) ? state.removed : []
    if (!removed.length) return `没有可删除的 npm 令牌（当前：${state.source}）。`
    return `已删除：${removed.join('、')}${state.configured ? `；不过还在用：${state.source}` : ''}`
  }

  /** 发布并汇报结果。 */
  async function npmPublish(args) {
    const result = await npmOperations.publish(args)
    const lines = [
      `${result.dryRun ? '试运行' : '发布'}：${result.package}@${result.version}`,
      `目录：${resolve(String(args.dir || '.'))}`,
      `registry：${settings.npmRegistry}`,
      `执行器：${result.publisher}`,
      result.tag !== 'latest' ? `标签：${result.tag}` : null,
      '',
      result.output,
    ].filter(value => value !== null)
    if (result.code !== 0) {
      lines.unshift(`pnpm 退出码 ${result.code}，这次发布没有成功。`)
      const output = String(result.output || '')
      if (/bypass 2fa|two-factor authentication/i.test(output)) {
        lines.push('', '这个 npm 令牌没勾「Bypass 2FA」：到 npm 网站重新生成一个 Granular Access Token，勾上 Bypass 2FA 再保存。')
      } else if (/ENEEDAUTH|E401|401 Unauthorized/i.test(output)) {
        lines.push('', 'npm 令牌无效或过期：到「设置 → npm 发布」重新保存一个。')
      } else if (/EPUBLISHCONFLICT|previously published/i.test(output)) {
        lines.push('', '这个版本号已经发布过了：先升 package.json 里的 version 再发。')
      }
      return lines.join('\n')
    }
    lines.push('')
    if (result.dryRun) lines.push('试运行通过：没有真的上传。')
    else if (result.published) lines.push(`已在 registry 上确认：${result.package}@${result.version}（latest：${result.latest}）。`)
    else lines.push(`命令成功，但 registry 上暂时没查到 ${result.version}：npm 有时要缓存几分钟，稍后再看包页。`)
    return lines.join('\n')
  }

  return [
    {
      name: 'github_auth',
      description:
        'Manage the GitHub token these tools use. action "status" (default) reports the token source, the signed-in '
        + 'account, token scopes and rate limit; "save" validates a token read from a file or given inline and stores it; '
        + '"forget" deletes the stored token. The token itself is never returned. Prefer path over token, because tool '
        + 'arguments are kept in the session transcript; the DSH settings page "GitHub 账号" does the same without the '
        + 'transcript.',
      parameters: {
        type: 'object',
        properties: {
          action: {
            type: 'string',
            enum: ['status', 'save', 'forget'],
            description: 'status: report the current token, account and rate limit (default). save: store a token. forget: delete the stored token.',
          },
          path: {
            type: 'string',
            description: 'save: file whose whole content is the token. The token never enters the transcript. Absolute paths preferred.',
          },
          token: {
            type: 'string',
            description: 'save: the token text itself. Only use when a file is impossible; this value is recorded in the session transcript.',
          },
          removeFileAfterSave: {
            type: 'boolean',
            description: 'save with path: delete that file once the token is stored. Defaults to false.',
          },
        },
      },
      output: {
        schema: { type: 'string' },
        render: (_args, value) => [{ type: 'text', text: value }],
      },
      timeoutMs: 60_000,
      execute(args) {
        const action = String(args.action || 'status')
        if (action === 'save') return authSave(args)
        if (action === 'forget') return authForget()
        return authStatus()
      },
    },

    {
      name: 'github_repos',
      description:
        'List, inspect and create GitHub repositories for the signed-in account, and list branches and commits of one '
        + 'repository. owner defaults to the signed-in account. repo is required for every action except list and create. '
        + 'Reads work on public repositories without a token; list, create and everything writable need one.',
      parameters: {
        type: 'object',
        properties: {
          action: {
            type: 'string',
            enum: ['list', 'info', 'branches', 'commits', 'create'],
            description: 'list: repositories the account can push to, newest first. info: one repository. branches: branch names. commits: recent commits. create: a new repository.',
          },
          owner: {
            type: 'string',
            description: 'Account or organization. Omit to use the configured default, then the signed-in account.',
          },
          repo: {
            type: 'string',
            description: 'Repository name without the owner. Required for info, branches and commits.',
          },
          branch: {
            type: 'string',
            description: 'commits: branch, tag or commit to start from. Defaults to the repository default branch.',
          },
          path: {
            type: 'string',
            description: 'commits: only commits that touched this file or directory.',
          },
          perPage: {
            type: 'integer',
            description: 'Rows per page, 1 through 100. Defaults to 30.',
          },
          page: {
            type: 'integer',
            description: 'Page number, starting at 1. Defaults to 1.',
          },
          name: {
            type: 'string',
            description: 'create: repository name.',
          },
          private: {
            type: 'boolean',
            description: 'create: make it private. Defaults to false (public).',
          },
          description: {
            type: 'string',
            description: 'create: repository description.',
          },
          autoInit: {
            type: 'boolean',
            description: 'create: initialize with a README so the first clone is not empty. Defaults to true.',
          },
        },
      },
      output: {
        schema: { type: 'string' },
        render: (_args, value) => [{ type: 'text', text: value }],
      },
      timeoutMs: 60_000,
      execute(args, exec) {
        const action = String(args.action || '')
        if (action === 'list') return listRepositories(args, exec.signal)
        if (action === 'info') return repositoryInfo(args, exec.signal)
        if (action === 'branches') return listBranches(args, exec.signal)
        if (action === 'commits') return listCommits(args, exec.signal)
        if (action === 'create') return createRepository(args, exec.signal)
        throw new Error(`未知的 action：${JSON.stringify(action)}，可选 list / info / branches / commits / create`)
      },
    },

    {
      name: 'github_file',
      description:
        'Read, write, delete and list files in a GitHub repository through the contents API. write creates or updates '
        + 'one file on a branch and records one commit; delete removes one file with one commit. message is required for '
        + 'write and delete. branch defaults to the repository default branch. Reading works on public repositories '
        + 'without a token.',
      parameters: {
        type: 'object',
        properties: {
          action: {
            type: 'string',
            enum: ['read', 'write', 'delete', 'list'],
            description: 'read: file text or directory listing. write: create or update one file. delete: remove one file. list: directory listing.',
          },
          owner: {
            type: 'string',
            description: 'Account or organization. Omit to use the configured default, then the signed-in account.',
          },
          repo: {
            type: 'string',
            description: 'Repository name without the owner.',
          },
          path: {
            type: 'string',
            description: 'Path inside the repository, such as src/index.ts. Empty reads the repository root; required for write and delete.',
          },
          branch: {
            type: 'string',
            description: 'Branch to read, commit to, or delete from. Defaults to the repository default branch.',
          },
          content: {
            type: 'string',
            description: 'write: complete new file content. An empty string creates an empty file.',
          },
          encoding: {
            type: 'string',
            enum: ['text', 'base64'],
            description: 'write: how to interpret content. Defaults to text (UTF-8). Use base64 for binary files.',
          },
          message: {
            type: 'string',
            description: 'write and delete: commit message. Required.',
          },
          sha: {
            type: 'string',
            description: 'write and delete: current blob sha, when you already have it; a mismatch fails instead of overwriting. Omit to look it up.',
          },
          offset: {
            type: 'integer',
            description: 'read: character offset to start at. Defaults to 0.',
          },
          maxChars: {
            type: 'integer',
            description: 'read: characters to return, up to 60000. Defaults to 16000.',
          },
        },
      },
      output: {
        schema: { type: 'string' },
        render: (_args, value) => [{ type: 'text', text: value }],
      },
      timeoutMs: 60_000,
      execute(args, exec) {
        const action = String(args.action || '')
        if (action === 'read' || action === 'list') return readPath(args, exec.signal)
        if (action === 'write') return writeFile(args, exec.signal)
        if (action === 'delete') return deleteFile(args, exec.signal)
        throw new Error(`未知的 action：${JSON.stringify(action)}，可选 read / write / delete / list`)
      },
    },

    {
      name: 'github_request',
      description:
        'Send one arbitrary GitHub REST request as the signed-in account, for anything the other tools do not cover: '
        + 'issues, pull requests, releases, tags, workflows, labels, collaborators. Returns the HTTP status and the JSON '
        + 'body, bounded; pass raw for responses that are not JSON. Use it only when no dedicated action fits.',
      parameters: {
        type: 'object',
        properties: {
          method: {
            type: 'string',
            enum: ['GET', 'POST', 'PATCH', 'PUT', 'DELETE'],
            description: 'HTTP method. Defaults to GET.',
          },
          path: {
            type: 'string',
            description: 'API path such as /repos/owner/repo/issues, or a full https://api.github.com URL. Query strings go in query.',
          },
          query: {
            type: 'object',
            description: 'Query string parameters. Values are converted to strings; empty values are dropped.',
            additionalProperties: true,
          },
          body: {
            type: 'object',
            description: 'JSON request body for POST, PATCH and PUT.',
            additionalProperties: true,
          },
          bodyJson: {
            type: 'string',
            description: 'JSON request body as a string, for bodies that are arrays. Use instead of body.',
          },
          accept: {
            type: 'string',
            description: 'Override the Accept header, for example application/vnd.github.raw or application/vnd.github.v3.diff.',
          },
          raw: {
            type: 'boolean',
            description: 'Return the body text instead of parsed JSON. Defaults to false.',
          },
          maxChars: {
            type: 'integer',
            description: 'Characters to return, up to 60000. Defaults to 16000.',
          },
          offset: {
            type: 'integer',
            description: 'Character offset to start at when the response is longer than maxChars. Defaults to 0.',
          },
        },
        required: ['path'],
      },
      output: {
        schema: { type: 'string' },
        render: (_args, value) => [{ type: 'text', text: value }],
      },
      timeoutMs: 60_000,
      execute(args, exec) {
        return rawRequest(args, exec.signal)
      },
    },

    {
      name: 'npm_publish',
      description:
        'Manage the npm token this plugin keeps for publishing, and publish a local package directory to the npm registry. '
        + 'action "status" (default) reports the stored token and the npm account; "save" validates a token read from a file '
        + '(preferred, keeps it out of the transcript) or given inline and stores it; "forget" deletes it; "publish" runs '
        + 'pnpm publish in dir with the stored token, removes the temporary .npmrc right after, then checks the registry. '
        + 'The token is never returned.',
      parameters: {
        type: 'object',
        properties: {
          action: {
            type: 'string',
            enum: ['status', 'save', 'forget', 'publish'],
            description: 'status: report the stored token and npm account (default). save: store a token. forget: delete it. publish: publish a package directory.',
          },
          path: {
            type: 'string',
            description: 'save: file whose whole content is the token. Preferred over token; the token never enters the transcript.',
          },
          token: {
            type: 'string',
            description: 'save: the token text itself. Only when a file is impossible; tool arguments are kept in the session transcript.',
          },
          removeFileAfterSave: {
            type: 'boolean',
            description: 'save with path: delete that file once the token is stored. Defaults to false.',
          },
          dir: {
            type: 'string',
            description: 'publish: package directory containing package.json.',
          },
          tag: {
            type: 'string',
            description: 'publish: dist-tag to publish under. Defaults to latest.',
          },
          access: {
            type: 'string',
            enum: ['public', 'restricted'],
            description: 'publish: npm access for the package. Defaults to public.',
          },
          dryRun: {
            type: 'boolean',
            description: 'publish: pass --dry-run so pnpm lists what it would publish and uploads nothing.',
          },
        },
      },
      output: {
        schema: { type: 'string' },
        render: (_args, value) => [{ type: 'text', text: value }],
      },
      timeoutMs: 300_000,
      execute(args) {
        const action = String(args.action || 'status')
        if (action === 'save') return npmSave(args)
        if (action === 'forget') return npmForget()
        if (action === 'publish') return npmPublish(args)
        return npmStatus()
      },
    },
  ]
}

/**
 * 注册 5 个工具和网页接口。
 * @param ctx cordis 插件上下文。
 * @param config cordis.patch.yml 里这一行的 `config`。
 */
export function apply(ctx, config) {
  const settings = normalize(config)
  const runtime = createRuntime(ctx, settings)
  const operations = createOperations(runtime, settings)
  const npmOperations = createNpmOperations(ctx, settings)

  // 先把数据目录建出来：想直接往 token 文件里写令牌的人不用再自己建文件夹。
  try {
    mkdirSync(DATA_DIR, { recursive: true })
  } catch (error) {
    console.log(`[${name}] 建数据目录失败：${error?.message || error}`)
  }

  for (const definition of createTools(runtime, operations, npmOperations)) {
    ctx.effect(() => ctx.tools.register(definition))
  }

  registerWebRoutes(ctx, operations, npmOperations)

  console.log(`[${name}] 已启用，API ${settings.apiBase}${settings.readOnly ? '（只读模式）' : ''}`)
  for (const problem of settings.problems) console.log(`[${name}] 配置有问题：${problem}`)
}
