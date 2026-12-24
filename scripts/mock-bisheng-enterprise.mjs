import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto'
import { createServer } from 'node:http'
import { pathToFileURL } from 'node:url'

const HOST = '127.0.0.1'
const DEFAULT_PORT = 17860
const CLIENT_ID = 'dsh-desktop'
const DEFAULT_CONTRACT_VERSION = '0.5.0'
const AUTH_TTL_MS = 5 * 60 * 1000
const TICKET_TTL_MS = 60 * 1000
const ACCESS_TTL_SECONDS = 300
const REFRESH_TTL_SECONDS = 30 * 24 * 60 * 60
const MAX_BODY = 128 * 1024
const WORKBENCH_ID = '0123456789abcdef0123456789abcdef'
const WORKBENCH_VERSION = 'fedcba9876543210fedcba9876543210'
const LEGACY_WORKBENCH_ID = 'abcdef0123456789abcdef0123456789'
const LEGACY_VERSION = '1234567890abcdef1234567890abcdef'
const WORKBENCH_ARTIFACT = Buffer.from('enterprise-workbench-package')
const WORKBENCH_SHA256 = createHash('sha256').update(WORKBENCH_ARTIFACT).digest('hex')

function workbenchCatalog() {
  return [
    {
      id: WORKBENCH_ID, identity_kind: 'repository', workbench_key: 'cinderzhan/dsh-media-workbench', legacy_id: null,
      package_name: 'dsh-media-workbench', display_name: 'Media workbench', description: '内容运营工作台',
      current_version: { id: WORKBENCH_VERSION, version: '0.12.6' }, verification_level: 'static', updated_at: '2026-10-15T00:00:00Z'
    },
    {
      id: LEGACY_WORKBENCH_ID, identity_kind: 'legacy', workbench_key: null, legacy_id: 'legacy-workbench',
      package_name: 'legacy-workbench', display_name: 'Legacy workbench', description: '旧格式工作台',
      current_version: { id: LEGACY_VERSION, version: '0.1.0' }, verification_level: 'static', updated_at: '2026-10-15T00:00:00Z'
    }
  ]
}

function workbenchDetail(entry) {
  const artifact = `/api/v1/dsh/market/workbenches/${entry.id}/versions/${entry.current_version.id}/artifact`
  return {
    ...entry,
    current_version: { ...entry.current_version, sha256: WORKBENCH_SHA256, size_bytes: WORKBENCH_ARTIFACT.length, artifact_url: artifact },
    package_metadata: {
      repository_url: entry.identity_kind === 'repository' ? `https://github.com/${entry.workbench_key}` : null,
      patch_entry_id: entry.package_name, server_entry: 'index.js', client_entry: 'client.js', bundle_patch: 'cordis.patch.yml',
      license: null, node_engine: null, dependencies: [], legacy_manifest: entry.identity_kind === 'legacy'
    }
  }
}

const EMPLOYEE_MODELS = [
  'bisheng:42',
  'openai:gpt-4.1',
  'anthropic:claude-sonnet-4-5',
  'moonshot:kimi-k2'
]

const INITIAL_MODEL_USAGE = {
  'bisheng:42': 128,
  'openai:gpt-4.1': 8640,
  'anthropic:claude-sonnet-4-5': 4320,
  'moonshot:kimi-k2': 2160,
  'bisheng:reasoner': 640
}

const MODEL_LIMITS = {
  'bisheng:42': 100000,
  'openai:gpt-4.1': 50000,
  'anthropic:claude-sonnet-4-5': 50000,
  'moonshot:kimi-k2': 80000,
  'bisheng:reasoner': 30000
}

const MONTHLY_LIMIT = 300000

const USERS = [
  {
    id: 'user-alice', username: 'alice', displayName: 'Alice 演示员工',
    email: 'alice@demo.bisheng.local', password: 'WorkBuddy123!',
    tenant: { id: 'tenant-demo', name: '毕昇演示企业' },
    models: EMPLOYEE_MODELS
  },
  {
    id: 'user-admin', username: 'admin', displayName: 'Admin 演示管理员',
    email: 'admin@demo.bisheng.local', password: 'Admin123!',
    tenant: { id: 'tenant-demo', name: '毕昇演示企业' },
    models: [...EMPLOYEE_MODELS, 'bisheng:reasoner']
  }
]

const MODELS = {
  'bisheng:42': {
    id: 'bisheng:42', object: 'model', created: 1788883200, owned_by: 'bisheng',
    display_name: 'DeepSeek V3 · Mock', capabilities: { streaming: true, tools: true, reasoning_content: false }
  },
  'openai:gpt-4.1': {
    id: 'openai:gpt-4.1', object: 'model', created: 1788883200, owned_by: 'openai',
    display_name: 'GPT-4.1 · Mock', capabilities: { streaming: true, tools: true, reasoning_content: false }
  },
  'anthropic:claude-sonnet-4-5': {
    id: 'anthropic:claude-sonnet-4-5', object: 'model', created: 1788883200, owned_by: 'anthropic',
    display_name: 'Claude Sonnet 4.5 · Mock', capabilities: { streaming: true, tools: true, reasoning_content: true }
  },
  'moonshot:kimi-k2': {
    id: 'moonshot:kimi-k2', object: 'model', created: 1788883200, owned_by: 'moonshot',
    display_name: 'Kimi K2 · Mock', capabilities: { streaming: true, tools: true, reasoning_content: true }
  },
  'bisheng:reasoner': {
    id: 'bisheng:reasoner', object: 'model', created: 1788883200, owned_by: 'bisheng',
    display_name: '毕昇 Mock Reasoner', capabilities: { streaming: true, tools: true, reasoning_content: true }
  }
}

// Default model (desktop 1.6.0): numeric BiSheng ids, listed first only when a scenario is on.
const DEFAULT_MODEL_EXTRA = {
  'bisheng:7': {
    id: 'bisheng:7', object: 'model', created: 1788883200, owned_by: 'bisheng',
    display_name: 'Hunyuan Turbo · Mock', capabilities: { streaming: true, tools: true, reasoning_content: false },
    pricing_hint: { ratio: '0.50', base: false, free: false }
  },
  'bisheng:12': {
    id: 'bisheng:12', object: 'model', created: 1788883200, owned_by: 'bisheng',
    display_name: 'Qwen3 Max · Mock', capabilities: { streaming: true, tools: true, reasoning_content: false },
    pricing_hint: { ratio: '2.00', base: false, free: false }
  },
  'bisheng:3': {
    id: 'bisheng:3', object: 'model', created: 1788883200, owned_by: 'bisheng',
    display_name: 'GLM 4.6 · Mock', capabilities: { streaming: true, tools: true, reasoning_content: false },
    pricing_hint: { ratio: '1.00', base: true, free: false }
  }
}
// Ids the employee cannot see: 15 is the company default hidden from them, 99 was taken down.
const HIDDEN_MODEL_NAMES = { 15: '内部模型（仅研发）', 99: 'Kimi K1.5（已下架）' }
/** tenant: the company default; personal: the employee's stored setting (null = follow the company). */
export const DEFAULT_MODEL_SCENARIOS = Object.freeze({
  tenant: { tenant: 7, personal: null },
  personal: { tenant: 7, personal: { mode: 'model', model_id: 12 } },
  last: { tenant: 7, personal: { mode: 'last' } },
  unavailable: { tenant: 7, personal: { mode: 'model', model_id: 99 } },
  'tenant-hidden': { tenant: 15, personal: null },
  none: { tenant: null, personal: null }
})

function defaultModelName(id) {
  return DEFAULT_MODEL_EXTRA[`bisheng:${id}`]?.display_name ?? HIDDEN_MODEL_NAMES[id] ?? null
}

/** DefaultModelState as the server computes it (interface contract 2026-12-15). */
function defaultModelState(tenantId, setting, visibleIds) {
  const visible = id => id !== null && visibleIds.includes(`bisheng:${id}`)
  const mode = setting?.mode ?? null
  const personalId = mode === 'model' ? setting.model_id : null
  const tenantVisible = visible(tenantId)
  const effective = mode === 'model' && visible(personalId)
    ? { source: 'personal', model_id: personalId }
    : mode !== 'last' && tenantVisible ? { source: 'tenant', model_id: tenantId } : { source: 'last', model_id: null }
  return {
    personal: { mode, model_id: personalId, display_name: personalId === null ? null : defaultModelName(personalId), unavailable: personalId !== null && !visible(personalId) },
    tenant: { model_id: tenantId, display_name: tenantId === null ? null : defaultModelName(tenantId), visible: tenantVisible },
    effective
  }
}

function opaque(prefix) {
  return `${prefix}${randomBytes(24).toString('base64url')}`
}

function hash(value) {
  return createHash('sha256').update(value).digest('hex')
}

function requestId(request) {
  const supplied = request.headers['x-request-id']
  return typeof supplied === 'string' && supplied.length <= 128 ? supplied : randomUUID()
}

function sendJson(response, status, body, id = randomUUID()) {
  const payload = JSON.stringify(body)
  response.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'x-request-id': id,
    'content-length': Buffer.byteLength(payload)
  })
  response.end(payload)
}

function sendError(response, status, code, message, type = 'invalid_request_error', id = randomUUID()) {
  sendJson(response, status, { error: { message, type, code }, request_id: id }, id)
}

function sendHtml(response, status, html, headers = {}) {
  response.writeHead(status, {
    'content-type': 'text/html; charset=utf-8',
    'cache-control': 'no-store',
    ...headers
  })
  response.end(html)
}

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/gu, (char) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  })[char])
}

function layout(title, content) {
  return `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${escapeHtml(title)}</title><style>body{margin:0;background:#f4f6f9;color:#172033;font:15px system-ui}.card{box-sizing:border-box;max-width:620px;margin:7vh auto;padding:30px;border:1px solid #dde2ea;border-radius:20px;background:white;box-shadow:0 20px 60px #14213d18}h1{margin:8px 0 12px;font-size:26px}p{color:#5d6676;line-height:1.65}.tag{display:inline-flex;padding:4px 8px;border-radius:999px;color:#1257c7;background:#eaf2ff;font-size:12px;font-weight:700}label{display:grid;gap:6px;margin:14px 0;font-weight:650}input{height:40px;padding:0 11px;border:1px solid #cbd2dc;border-radius:9px;font:inherit}button,.button{display:inline-flex;align-items:center;justify-content:center;min-height:40px;padding:0 15px;border:0;border-radius:9px;color:#fff;background:#2468f2;font:inherit;font-weight:700;text-decoration:none;cursor:pointer}.secondary{color:#364152;background:#edf0f4}.actions{display:flex;gap:10px;margin-top:18px}.facts{display:grid;grid-template-columns:1fr 1fr;gap:10px}.facts div{padding:12px;border-radius:10px;background:#f5f7fa}.facts span{display:block;color:#6d7480;font-size:12px}.facts strong{display:block;margin-top:4px;overflow-wrap:anywhere}code{overflow-wrap:anywhere}</style><body><main class="card">${content}</main></body></html>`
}

async function readBody(request) {
  const chunks = []
  let size = 0
  for await (const chunk of request) {
    const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
    size += bytes.length
    if (size > MAX_BODY) throw Object.assign(new Error('request too large'), { status: 413 })
    chunks.push(bytes)
  }
  return Buffer.concat(chunks).toString('utf8')
}

async function readJson(request) {
  const body = JSON.parse(await readBody(request) || '{}')
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Error('body must be an object')
  return body
}

async function readForm(request) {
  return new URLSearchParams(await readBody(request))
}

function sameSecret(left, right) {
  const a = Buffer.from(left)
  const b = Buffer.from(right)
  return a.length === b.length && timingSafeEqual(a, b)
}

function validCallback(value) {
  try {
    const url = new URL(value)
    return url.protocol === 'http:' && url.hostname === '127.0.0.1' && url.pathname === '/dsh/callback' && !url.search && !url.hash
  } catch {
    return false
  }
}

function exactFields(body, required, optional = []) {
  const keys = Object.keys(body)
  return required.every((key) => keys.includes(key)) && keys.every((key) => required.includes(key) || optional.includes(key))
}

function loginPage(origin, auth) {
  if (!auth) {
    const link = new URL('bisheng://login')
    link.searchParams.set('server', origin)
    return layout('打开 DSH Desktop', `<span class="tag">固定入口</span><h1>在 DSH Desktop 中连接毕昇</h1><p>此链接只携带平台地址。客户端确认后会新建 PKCE 登录事务。</p><a class="button" href="${escapeHtml(link)}">打开 DSH Desktop</a>`)
  }
  return layout('登录毕昇企业账号', `<span class="tag">BiSheng Mock</span><h1>登录并授权 DSH Desktop</h1><p>Mock 会模拟已有的毕昇登录与授权确认页。</p><form method="post" action="/__mock/authorize"><input type="hidden" name="auth_id" value="${escapeHtml(auth.id)}"><label>邮箱<input name="email" type="email" value="alice@demo.bisheng.local" required></label><label>密码<input name="password" type="password" value="WorkBuddy123!" required></label><div class="actions"><button name="decision" value="allow">允许并返回 Desktop</button><button class="secondary" name="decision" value="deny">取消</button></div></form><p>员工：alice@demo.bisheng.local / WorkBuddy123!<br>管理员：admin@demo.bisheng.local / Admin123!</p>`)
}

function ticketPage(callback, ticket) {
  return layout('返回 DSH Desktop', `<span class="tag">授权成功</span><h1>正在返回 DSH Desktop</h1><p>若浏览器未自动返回，可在当前登录事务中粘贴下方一次性授权码。</p><p><code>${escapeHtml(ticket)}</code></p><a class="button" href="${escapeHtml(callback)}">返回 DSH Desktop</a><script>location.replace(${JSON.stringify(callback)})</script>`)
}

function publicIdentity(user) {
  return {
    user: { id: user.id, username: user.username, display_name: user.displayName },
    tenant: user.tenant
  }
}

function bearer(request) {
  const value = request.headers.authorization
  return typeof value === 'string' && value.startsWith('Bearer ') ? value.slice(7) : undefined
}

function tokenPayload(state, session, user) {
  const access = opaque('access_')
  const refresh = opaque('refresh_')
  const now = Date.now()
  session.accessHash = hash(access)
  session.accessExpiresAt = now + ACCESS_TTL_SECONDS * 1000
  session.refreshHash = hash(refresh)
  session.refreshExpiresAt = Math.min(session.expiresAt, now + REFRESH_TTL_SECONDS * 1000)
  state.access.set(session.accessHash, session.id)
  state.refresh.set(session.refreshHash, { sessionId: session.id, used: false })
  return {
    token_type: 'Bearer', access_token: access, expires_in: ACCESS_TTL_SECONDS,
    refresh_token: refresh, refresh_expires_in: Math.floor((session.refreshExpiresAt - now) / 1000),
    session_id: session.id, session_expires_at: new Date(session.expiresAt).toISOString(),
    ...publicIdentity(user)
  }
}

function sessionFromAccess(state, request) {
  const token = bearer(request)
  const sessionId = token ? state.access.get(hash(token)) : undefined
  const session = sessionId ? state.sessions.get(sessionId) : undefined
  if (!session || session.revoked || session.accessHash !== hash(token) || session.accessExpiresAt <= Date.now()) return undefined
  return session
}

/**
 * @param {{ host?: string, port?: number, contractVersion?: '0.4.0' | '0.5.0', auditContext?: unknown, defaultModel?: keyof typeof DEFAULT_MODEL_SCENARIOS }} [options]
 */
export function createMockEnterpriseServer(options = {}) {
  const host = options.host ?? HOST
  if (host !== HOST) throw new Error('The BiSheng mock must bind to 127.0.0.1.')
  const contractVersion = options.contractVersion ?? DEFAULT_CONTRACT_VERSION
  const state = {
    origin: '', authorizations: new Map(), tickets: new Map(), sessions: new Map(),
    access: new Map(), refresh: new Map(), users: new Map(USERS.map((user) => [user.id, user])), usage: new Map(),
    auditContext: options.auditContext, configRequests: 0, chatRequests: [],
    defaultModels: new Map()
  }
  if (options.defaultModel !== undefined && !Object.hasOwn(DEFAULT_MODEL_SCENARIOS, options.defaultModel)) {
    throw new Error(`Unknown default model scenario: ${options.defaultModel}`)
  }
  // Without a scenario the mock stays an older server: no capability, no extra models.
  const scenario = options.defaultModel === undefined ? undefined : DEFAULT_MODEL_SCENARIOS[options.defaultModel]
  const modelsFor = user => scenario ? [...Object.keys(DEFAULT_MODEL_EXTRA), ...user.models] : user.models
  const modelEntry = id => MODELS[id] ?? DEFAULT_MODEL_EXTRA[id]
  const userDefaultModel = user => defaultModelState(scenario.tenant,
    state.defaultModels.has(user.id) ? state.defaultModels.get(user.id) : scenario.personal, modelsFor(user))

  const server = createServer(async (request, response) => {
    const id = requestId(request)
    try {
      const url = new URL(request.url ?? '/', state.origin)
      if (request.method === 'GET' && url.pathname === '/healthz') return sendJson(response, 200, { ok: true, origin: state.origin }, id)
      if (request.method === 'GET' && url.pathname === '/') return sendHtml(response, 200, layout('BiSheng DSH Mock', `<span class="tag">READY</span><h1>DSH 登录与模型 Mock</h1><div class="facts"><div><span>BASE</span><strong>${escapeHtml(state.origin)}</strong></div><div><span>合同版本</span><strong>${contractVersion}</strong></div></div><p>在 DSH Desktop Dev 的「设置 → 账号与企业」中填写此 BASE。</p>`))
      if (request.method === 'GET' && url.pathname === '/api/v1/dsh/config') {
        state.configRequests += 1
        return sendJson(response, 200, {
          enabled: true, client_id: CLIENT_ID, contract_version: contractVersion,
          ...(state.auditContext === undefined ? {} : { audit_context: state.auditContext }),
          ...(scenario ? { default_model: { version: 1 } } : {})
        }, id)
      }
      if (scenario && url.pathname === '/api/v1/dsh/me/default-model' && (request.method === 'GET' || request.method === 'PUT')) {
        // Platform envelope: failures keep HTTP 200 and use status_code, like the real endpoint.
        const session = sessionFromAccess(state, request)
        if (!session) return sendJson(response, 200, { status_code: 401, status_message: 'Unauthorized', data: { code: 'invalid_access_token' } }, id)
        const user = state.users.get(session.userId)
        if (request.method === 'PUT') {
          const body = await readJson(request)
          const keys = Object.keys(body ?? {}).sort().join(',')
          const valid = (body.mode === null && keys === 'mode') || (body.mode === 'last' && keys === 'mode') ||
            (body.mode === 'model' && keys === 'mode,model_id' && Number.isSafeInteger(body.model_id) && body.model_id > 0)
          if (!valid) return sendJson(response, 200, { status_code: 400, status_message: 'Invalid default model request.', data: null }, id)
          if (process.env.BISHENG_MOCK_DEFAULT_MODEL_FAIL === '1') return sendJson(response, 200, { status_code: 500, status_message: 'Mock failure.', data: null }, id)
          if (body.mode === 'model' && !modelsFor(user).includes(`bisheng:${body.model_id}`)) {
            return sendJson(response, 200, { status_code: 26177, status_message: '该模型对你不可见，不能设为默认模型。', data: null }, id)
          }
          // Choosing the company default follows the company: no record is kept.
          state.defaultModels.set(user.id, body.mode === null || (body.mode === 'model' && body.model_id === scenario.tenant)
            ? null : body.mode === 'last' ? { mode: 'last' } : { mode: 'model', model_id: body.model_id })
        }
        return sendJson(response, 200, { status_code: 200, status_message: 'SUCCESS', data: userDefaultModel(user) }, id)
      }
      if (request.method === 'GET' && url.pathname === '/api/v1/dsh/market/capabilities') {
        return sendJson(response, 200, {
          status_code: 200,
          status_message: 'ok',
          data: {
            allow_third_party_plugins: process.env.MOCK_ALLOW_THIRD_PARTY_PLUGINS === '1',
            allow_third_party_workbenches: process.env.MOCK_ALLOW_THIRD_PARTY_WORKBENCHES === '1'
          }
        }, id)
      }
      if (url.pathname.startsWith('/api/v1/dsh/market/workbenches')) {
        const session = sessionFromAccess(state, request)
        if (!session) return sendError(response, 401, 'invalid_access_token', 'Access token is invalid.', 'authentication_error', id)
        const rows = process.env.MOCK_WORKBENCH_EMPTY === '1' ? [] : workbenchCatalog()
        if (request.method === 'GET' && url.pathname === '/api/v1/dsh/market/workbenches') {
          if (process.env.MOCK_WORKBENCH_BAD === '1') return sendJson(response, 200, { status_code: 500, status_message: 'ERROR', data: null }, id)
          const page = Number(url.searchParams.get('page') || '1')
          const size = Number(url.searchParams.get('size') || '20')
          const start = Math.max(0, (page - 1) * size)
          return sendJson(response, 200, { status_code: 200, status_message: 'SUCCESS', data: { data: rows.slice(start, start + size), total: rows.length } }, id)
        }
        const detail = /^\/api\/v1\/dsh\/market\/workbenches\/([a-f0-9]{32})$/u.exec(url.pathname)
        if (request.method === 'GET' && detail) {
          const entry = rows.find(item => item.id === detail[1])
          if (!entry) return sendJson(response, 200, { status_code: 26207, status_message: 'NOT_FOUND', data: null }, id)
          return sendJson(response, 200, { status_code: 200, status_message: 'SUCCESS', data: workbenchDetail(entry) }, id)
        }
        const artifact = /^\/api\/v1\/dsh\/market\/workbenches\/([a-f0-9]{32})\/versions\/([a-f0-9]{32})\/artifact$/u.exec(url.pathname)
        if (request.method === 'GET' && artifact) {
          const entry = rows.find(item => item.id === artifact[1] && item.current_version.id === artifact[2])
          if (!entry) return sendJson(response, 200, { status_code: 26207, status_message: 'NOT_FOUND' }, id)
          response.writeHead(200, {
            'content-type': 'application/gzip',
            'content-disposition': 'attachment; filename="workbench.tgz"',
            etag: `"${WORKBENCH_SHA256}"`,
            'cache-control': 'no-store',
            'x-content-type-options': 'nosniff',
            'content-length': WORKBENCH_ARTIFACT.length
          })
          response.end(WORKBENCH_ARTIFACT)
          return undefined
        }
      }

      if (request.method === 'POST' && url.pathname === '/api/v1/dsh/authorizations') {
        const body = await readJson(request)
        if (!exactFields(body, ['client_id', 'redirect_uri', 'code_challenge', 'code_challenge_method', 'state'], ['device_name', 'client_version']) || body.client_version != null && (typeof body.client_version !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._+-]{0,63}$/u.test(body.client_version)) || body.client_id !== CLIENT_ID || body.code_challenge_method !== 'S256' || !validCallback(body.redirect_uri) || !/^[A-Za-z0-9_-]{43}$/u.test(body.code_challenge) || !/^[A-Za-z0-9_-]{43}$/u.test(body.state)) {
          return sendError(response, 400, 'invalid_authorization_request', 'Authorization request is invalid.', 'invalid_request_error', id)
        }
        const authId = opaque('auth_')
        state.authorizations.set(authId, {
          id: authId, redirectUri: body.redirect_uri, challenge: body.code_challenge, clientVersion: body.client_version ?? null,
          state: body.state, expiresAt: Date.now() + AUTH_TTL_MS, consumed: false
        })
        const authorize = new URL('/desktop-login', state.origin)
        authorize.searchParams.set('auth_id', authId)
        return sendJson(response, 200, { auth_id: authId, authorize_url: authorize.toString(), expires_in: 300 }, id)
      }

      if (request.method === 'GET' && url.pathname === '/desktop-login') {
        const auth = state.authorizations.get(url.searchParams.get('auth_id'))
        return sendHtml(response, auth ? 200 : 200, loginPage(state.origin, auth))
      }

      if (request.method === 'POST' && url.pathname === '/__mock/authorize') {
        const form = await readForm(request)
        const auth = state.authorizations.get(form.get('auth_id'))
        if (!auth || auth.consumed || auth.expiresAt <= Date.now()) return sendHtml(response, 400, layout('授权失效', '<h1>授权事务已失效</h1>'))
        const callback = new URL(auth.redirectUri)
        callback.searchParams.set('auth_id', auth.id)
        callback.searchParams.set('state', auth.state)
        if (form.get('decision') !== 'allow') {
          auth.consumed = true
          callback.searchParams.set('error', 'access_denied')
          return sendHtml(response, 200, layout('已取消', `<h1>已取消授权</h1><a class="button" href="${escapeHtml(callback)}">返回 DSH Desktop</a><script>location.replace(${JSON.stringify(callback.toString())})</script>`))
        }
        const user = USERS.find((candidate) => candidate.email === form.get('email'))
        if (!user || !sameSecret(form.get('password') ?? '', user.password)) return sendHtml(response, 401, layout('登录失败', '<h1>账号或密码错误</h1>'))
        auth.consumed = true
        const ticket = opaque('ticket_')
        state.tickets.set(hash(ticket), { authId: auth.id, userId: user.id, expiresAt: Date.now() + TICKET_TTL_MS, consumed: false })
        callback.searchParams.set('identity_ticket', ticket)
        return sendHtml(response, 200, ticketPage(callback.toString(), ticket))
      }

      if (request.method === 'POST' && url.pathname === '/api/v1/dsh/token') {
        const body = await readJson(request)
        if (body.grant_type === 'identity_ticket') {
          if (!exactFields(body, ['grant_type', 'identity_ticket', 'auth_id', 'code_verifier'])) return sendError(response, 400, 'invalid_request', 'Token request fields are invalid.', 'invalid_request_error', id)
          const ticket = state.tickets.get(hash(body.identity_ticket ?? ''))
          const auth = state.authorizations.get(body.auth_id)
          if (!ticket || !auth || ticket.authId !== auth.id || ticket.consumed || ticket.expiresAt <= Date.now() || !/^[A-Za-z0-9._~-]{43,128}$/u.test(body.code_verifier ?? '') || createHash('sha256').update(body.code_verifier ?? '', 'ascii').digest('base64url') !== auth.challenge) {
            return sendError(response, 400, 'invalid_identity_ticket', 'Identity ticket is invalid, consumed, or expired.', 'authentication_error', id)
          }
          ticket.consumed = true
          const user = state.users.get(ticket.userId)
          const session = { id: opaque('session_'), userId: user.id, clientVersion: auth.clientVersion, expiresAt: Date.now() + REFRESH_TTL_SECONDS * 1000, revoked: false }
          const models = new Map(modelsFor(user).map((model) => [model, INITIAL_MODEL_USAGE[model] ?? 0]))
          const total = [...models.values()].reduce((sum, value) => sum + value, 0)
          state.sessions.set(session.id, session)
          state.usage.set(session.id, { total, models })
          return sendJson(response, 200, tokenPayload(state, session, user), id)
        }
        if (body.grant_type === 'refresh_token') {
          if (!exactFields(body, ['grant_type', 'refresh_token'])) return sendError(response, 400, 'invalid_request', 'Refresh request fields are invalid.', 'invalid_request_error', id)
          const record = state.refresh.get(hash(body.refresh_token ?? ''))
          const session = record ? state.sessions.get(record.sessionId) : undefined
          if (record?.used && session) session.revoked = true
          if (!record || record.used || !session || session.revoked || session.refreshHash !== hash(body.refresh_token ?? '') || session.refreshExpiresAt <= Date.now()) {
            return sendError(response, 401, record?.used ? 'refresh_token_reused' : 'invalid_refresh_token', 'Refresh token is invalid.', 'authentication_error', id)
          }
          record.used = true
          return sendJson(response, 200, tokenPayload(state, session, state.users.get(session.userId)), id)
        }
        return sendError(response, 400, 'unsupported_grant_type', 'Grant type is unsupported.', 'invalid_request_error', id)
      }

      if (request.method === 'GET' && url.pathname === '/api/v1/dsh/models') {
        const session = sessionFromAccess(state, request)
        if (!session) return sendError(response, 401, 'invalid_access_token', 'Access token is invalid.', 'authentication_error', id)
        const user = state.users.get(session.userId)
        return sendJson(response, 200, {
          object: 'list', data: modelsFor(user).map(modelEntry),
          ...(scenario ? { default_model: userDefaultModel(user) } : {})
        }, id)
      }

      if (request.method === 'GET' && url.pathname === '/api/v1/dsh/usage') {
        const session = sessionFromAccess(state, request)
        if (!session) return sendError(response, 401, 'invalid_access_token', 'Access token is invalid.', 'authentication_error', id)
        const user = state.users.get(session.userId)
        const usage = state.usage.get(session.id) ?? { total: 0, models: new Map() }
        const model = url.searchParams.get('model')
        if (model && !modelsFor(user).includes(model)) {
          return sendError(response, 403, 'model_not_allowed', 'Model is not assigned to this user.', 'permission_error', id)
        }
        const used = model ? usage.models.get(model) ?? 0 : usage.total
        const limit = model ? MODEL_LIMITS[model] : MONTHLY_LIMIT
        const now = new Date()
        const reset = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1))
        return sendJson(response, 200, {
          month: now.toISOString().slice(0, 7), billing_timezone: 'Asia/Shanghai',
          period_start: new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)).toISOString(),
          reset_at: reset.toISOString(), used, limit, remaining: limit - used,
          source: 'live', as_of: now.toISOString(), quota_state: used >= limit ? 'exhausted' : 'available'
        }, id)
      }

      if (request.method === 'POST' && url.pathname === '/api/v1/dsh/chat/completions') {
        const session = sessionFromAccess(state, request)
        if (!session) return sendError(response, 401, 'invalid_access_token', 'Access token is invalid.', 'authentication_error', id)
        const body = await readJson(request)
        const user = state.users.get(session.userId)
        state.chatRequests.push({ requestId: id, model: body.model, audit_context: body.audit_context })
        if (!modelsFor(user).includes(body.model)) return sendError(response, 403, 'model_not_allowed', 'Model is not assigned to this user.', 'permission_error', id)
        if (body.stream !== true || body.stream_options?.include_usage !== true) return sendError(response, 400, 'invalid_request', 'Streaming with usage is required.', 'invalid_request_error', id)
        const prompt = JSON.stringify(body.messages ?? []).length % 40 + 12
        const completion = 24
        const currentUsage = state.usage.get(session.id) ?? { total: 0, models: new Map() }
        const cached = Math.min(8, Math.max(0, prompt - 1))
        const tokens = prompt + completion
        currentUsage.total += tokens
        currentUsage.models.set(body.model, (currentUsage.models.get(body.model) ?? 0) + tokens)
        state.usage.set(session.id, currentUsage)
        response.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-store', 'x-request-id': id, connection: 'keep-alive' })
        response.write(`data: ${JSON.stringify({ id: `chatcmpl-${randomUUID()}`, object: 'chat.completion.chunk', created: Math.floor(Date.now() / 1000), model: body.model, choices: [{ index: 0, delta: { role: 'assistant' }, finish_reason: null }] })}\n\n`)
        const selectedModel = modelEntry(body.model)
        if (selectedModel.capabilities.reasoning_content) response.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta: { reasoning_content: '先验证登录、模型权限与用量。' }, finish_reason: null }] })}\n\n`)
        response.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: `Mock 联调成功：当前请求已通过 DSH access token 调用 ${selectedModel.display_name}。` }, finish_reason: null }] })}\n\n`)
        response.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] })}\n\n`)
        const usage = { prompt_tokens: prompt, completion_tokens: completion, total_tokens: prompt + completion }
        if (contractVersion !== '0.4.0') usage.prompt_tokens_details = { cached_tokens: cached, cache_creation_tokens: null }
        response.write(`data: ${JSON.stringify({ choices: [], usage })}\n\n`)
        response.end('data: [DONE]\n\n')
        return
      }

      if (request.method === 'POST' && url.pathname === '/api/v1/dsh/logout') {
        let session = sessionFromAccess(state, request)
        if (!session) {
          const body = await readJson(request)
          const record = state.refresh.get(hash(body.refresh_token ?? ''))
          session = record ? state.sessions.get(record.sessionId) : undefined
        }
        if (!session) return sendError(response, 401, 'session_revoked', 'Session cannot be identified.', 'authentication_error', id)
        session.revoked = true
        response.writeHead(204, { 'cache-control': 'no-store', 'x-request-id': id }).end()
        return
      }

      sendError(response, 404, 'not_found', 'Route not found.', 'invalid_request_error', id)
    } catch (error) {
      sendError(response, error.status ?? 500, 'internal_error', error.message ?? 'Mock request failed.', 'server_error', id)
    }
  })

  return {
    state,
    async listen() {
      await new Promise((resolve, reject) => {
        server.once('error', reject)
        server.listen(options.port ?? DEFAULT_PORT, host, resolve)
      })
      const address = server.address()
      if (!address || typeof address === 'string') throw new Error('Mock did not receive a TCP port.')
      state.origin = `http://${host}:${address.port}`
      return state.origin
    },
    async close() {
      if (!server.listening) return
      await new Promise((resolve) => server.close(() => resolve()))
    }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const auditModes = {
    both: { fields: ['conversation_id', 'request_kind'] },
    conversation: { fields: ['conversation_id'] },
    kind: { fields: ['request_kind'] },
    malformed: { fields: 'invalid' },
    none: undefined
  }
  const mode = process.env.BISHENG_MOCK_AUDIT_MODE ?? 'none'
  if (!Object.hasOwn(auditModes, mode)) throw new Error('BISHENG_MOCK_AUDIT_MODE must be both/conversation/kind/malformed/none.')
  // Default model: BISHENG_MOCK_DEFAULT_MODEL or --default-model=<scenario>; unset = older server.
  const argument = process.argv.find(value => value.startsWith('--default-model='))?.slice('--default-model='.length)
  const defaultModel = argument ?? process.env.BISHENG_MOCK_DEFAULT_MODEL ?? undefined
  if (defaultModel !== undefined && !Object.hasOwn(DEFAULT_MODEL_SCENARIOS, defaultModel)) {
    throw new Error(`Default model scenario must be one of ${Object.keys(DEFAULT_MODEL_SCENARIOS).join('/')}.`)
  }
  const port = process.env.BISHENG_MOCK_PORT ? Number(process.env.BISHENG_MOCK_PORT) : undefined
  const service = createMockEnterpriseServer({ auditContext: auditModes[mode], ...(defaultModel ? { defaultModel } : {}), ...(port ? { port } : {}) })
  const origin = await service.listen()
  process.stdout.write(`BiSheng DSH Mock listening at ${origin}${defaultModel ? ` (default model: ${defaultModel})` : ''}\n`)
  process.stdout.write('DSH Desktop Dev: Settings -> Account & Enterprise -> enter this BASE\n')
  const stop = async () => { await service.close(); process.exit(0) }
  process.once('SIGINT', stop)
  process.once('SIGTERM', stop)
}
