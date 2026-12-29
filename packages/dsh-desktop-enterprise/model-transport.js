import { randomUUID } from 'node:crypto'

/**
 * Send one model request through the authenticated local broker without replay.
 * @param {{ origin: string; capability: string } | undefined} broker Validated broker configuration.
 * @param {unknown} body Serialized model request, already checked by the adapter.
 * @param {AbortSignal | undefined} signal Caller cancellation.
 * @param {Record<string, string>} attribution Allowlisted attribution headers.
 * @param {{ connectionKey?: string, responses?: boolean }} [target] Local identity binding; never sent upstream.
 * @returns {Promise<Response>}
 */
export async function brokerChat(broker, body, signal, attribution, { connectionKey, responses = false } = {}) {
  if (!broker) return Response.json({ error: { code: 'enterprise_models_unavailable', message: 'Enterprise models are unavailable.' } }, { status: 503 })
  const requestId = randomUUID()
  const startedAt = Date.now()
  let response
  try {
    response = await fetch(new URL(responses ? '/v1/responses' : '/v1/chat', `${broker.origin}/`), {
      method: 'POST',
      redirect: 'error',
      signal,
      headers: {
        authorization: `Bearer ${broker.capability}`,
        'content-type': 'application/json',
        'x-request-id': requestId
      },
      body: JSON.stringify({ request: body, attribution, ...(connectionKey === undefined ? {} : { connectionKey }) })
    })
  } catch (error) {
    if (signal?.aborted) throw error
    console.warn('[enterprise] broker model request failed', { requestId, phase: 'broker_response_headers', duration: Date.now() - startedAt, code: error?.cause?.code })
    return Response.json({ error: { code: 'network_error', message: 'Could not reach the BiSheng platform.' }, request_id: requestId }, { status: 502, headers: { 'x-request-id': requestId, 'cache-control': 'no-store' } })
  }
  return response
}
