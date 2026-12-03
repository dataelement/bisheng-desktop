import { createHash, randomUUID } from 'node:crypto'

export type EnterpriseFetch = (
  input: string,
  init?: RequestInit
) => Promise<Response>

const enterpriseTransports = new WeakSet<EnterpriseFetch>()
const responseTraces = new WeakMap<Response, { traceId: string, upstreamTraceId?: string }>()

export function safeEnterpriseTraceId(value: unknown): string | undefined {
  return typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(value) ? value : undefined
}

export function enterpriseResponseTrace(response: Response) {
  return responseTraces.get(response)
}

/** Deliberately omit messages, stacks and arbitrary error fields: they may contain credentials. */
export function enterpriseNetworkFailure(error: unknown): { networkCode?: string } {
  const codes = new Set(['ECONNRESET', 'ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'ETIMEDOUT', 'EPIPE',
    'ENETUNREACH', 'EHOSTUNREACH', 'CERT_HAS_EXPIRED', 'DEPTH_ZERO_SELF_SIGNED_CERT',
    'SELF_SIGNED_CERT_IN_CHAIN', 'UNABLE_TO_VERIFY_LEAF_SIGNATURE', 'ERR_TLS_CERT_ALTNAME_INVALID',
    'UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_HEADERS_TIMEOUT', 'UND_ERR_BODY_TIMEOUT', 'UND_ERR_SOCKET'])
  let current = error
  for (let depth = 0; depth < 5 && typeof current === 'object' && current !== null; depth++) {
    if ('code' in current && typeof current.code === 'string' && codes.has(current.code)) return { networkCode: current.code }
    current = 'cause' in current ? current.cause : undefined
  }
  return {}
}

function failureOutcome(signal: AbortSignal | null | undefined, error: unknown): 'timeout' | 'aborted' | 'network_error' {
  if (signal?.aborted) {
    const reason: unknown = signal.reason
    const timedOut = reason instanceof DOMException && reason.name === 'TimeoutError' ||
      typeof reason === 'object' && reason !== null && 'code' in reason && reason.code === 'upstream_timeout'
    return timedOut ? 'timeout' : 'aborted'
  }
  const code = enterpriseNetworkFailure(error).networkCode
  return code && ['ETIMEDOUT', 'UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_HEADERS_TIMEOUT', 'UND_ERR_BODY_TIMEOUT'].includes(code) ? 'timeout' : 'network_error'
}

export function createEnterpriseFetch(fetchImpl: EnterpriseFetch, note?: (line: string) => void): EnterpriseFetch {
  // Request helpers and services can both wrap a transport. Emit each HTTP attempt only once.
  if (enterpriseTransports.has(fetchImpl)) return fetchImpl
  const report = (record: Record<string, unknown>, failed = false) => {
    const line = '[enterprise-http] ' + JSON.stringify(record)
    try {
      if (note) note(line)
      else if (failed) console.warn('[enterprise-http]', JSON.stringify(record))
      else console.info('[enterprise-http]', JSON.stringify(record))
    } catch {
      // Optional diagnostics must not fail or replay a business request.
    }
  }
  const transport: EnterpriseFetch = async (input, init = {}) => {
    if (init.redirect !== undefined && init.redirect !== 'error') {
      throw new Error('Enterprise requests cannot follow redirects.')
    }
    const headers = new Headers(init.headers)
    const traceId = safeEnterpriseTraceId(headers.get('x-trace-id')) ?? safeEnterpriseTraceId(headers.get('x-request-id')) ?? randomUUID()
    headers.set('x-trace-id', traceId)
    const url = new URL(input)
    const operation = ['config', 'authorizations', 'token', 'logout', 'models', 'chat/completions', 'responses', 'usage']
      .find(name => url.pathname.endsWith('/api/v1/dsh/' + name))
    const context = {
      traceId, operation: operation ?? 'other',
      originHash: createHash('sha256').update(url.origin).digest('hex').slice(0, 16),
      // Do not log ticket query strings, deployment prefixes or dynamic resource identifiers.
      routeHash: createHash('sha256').update(url.pathname).digest('hex').slice(0, 16),
      method: init.method ?? 'GET'
    }
    const startedAt = performance.now()
    report({ event: 'http_start', ...context })
    try {
      const response = await fetchImpl(input, { ...init, headers, redirect: 'error' })
      const upstreamTraceId = safeEnterpriseTraceId(response.headers.get('x-trace-id'))
      responseTraces.set(response, { traceId, upstreamTraceId })
      report({ event: 'http_headers', ...context,
        upstreamTraceId, requestId: safeEnterpriseTraceId(response.headers.get('x-request-id')),
        status: response.status, durationMs: Math.round(performance.now() - startedAt) })
      return response
    } catch (error) {
      report({ event: 'http_failed', ...context,
        outcome: failureOutcome(init.signal, error),
        ...enterpriseNetworkFailure(error), durationMs: Math.round(performance.now() - startedAt) }, true)
      throw error
    }
  }
  enterpriseTransports.add(transport)
  return transport
}

export function createElectronEnterpriseFetch(netFetch: EnterpriseFetch, note?: (line: string) => void): EnterpriseFetch {
  return createEnterpriseFetch(netFetch, note)
}
