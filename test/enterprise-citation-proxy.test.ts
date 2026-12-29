import { createServer, type RequestListener, type Server } from 'node:http'
import { once } from 'node:events'
import { afterEach, expect, it, vi } from 'vitest'

const { createEnterpriseProxyHandler } = await vi.importActual<{
  createEnterpriseProxyHandler(options: { enterpriseClient: object }): RequestListener
}>('../packages/dsh-desktop-enterprise/enterprise-proxy.js')

const servers: Server[] = []
async function serve(handler: RequestListener) {
  const server = createServer(handler)
  servers.push(server)
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('Invalid server address')
  return 'http://127.0.0.1:' + address.port
}

afterEach(async () => {
  vi.restoreAllMocks()
  for (const server of servers.splice(0)) {
    server.closeAllConnections()
    await new Promise<void>(resolve => server.close(() => resolve()))
  }
})

const path = '/workspace/knowledge/work-citation'
const redeem = '/api/v1/citations/work-preview/redeem'
const object = '/workspace/object/tenant-bucket/doc.pdf?X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Credential=tmp%2Fa&X-Amz-Signature=secret'
const proxy = (base: string) => serve(createEnterpriseProxyHandler({
  enterpriseClient: {
    _getSessionAuth: async () => ({ base: base + '/prefix', tokens: { access_token: 'token' } }),
    getWebSessionCookie: async () => 'session'
  }
}))

it('serves the fixed work route, redeems using the signed-in identity and preserves signed PDF bytes', async () => {
  const requests: unknown[] = []
  const upstream = await serve(async (req, res) => {
    let body = ''
    for await (const chunk of req) body += chunk
    requests.push([req.url, req.headers.authorization, req.headers.cookie, body])
    if (req.url === '/prefix' + path) {
      res.setHeader('Content-Type', 'text/html')
      res.end('<html><head></head><body>Preview</body></html>')
    } else if (req.url === '/prefix' + redeem) {
      res.setHeader('Cache-Control', 'no-store')
      res.end('ok')
    } else res.end('%PDF')
  })
  const origin = await proxy(upstream)
  const body = JSON.stringify({ ticket: 'x'.repeat(43) })
  const html = await (await fetch(origin + path + '#ticket=fragment')).text()
  expect(html).toContain('Preview')
  expect(html).not.toContain('dshChatPresentation')
  const response = await fetch(origin + redeem, { method: 'POST', body })
  expect(response.headers.get('cache-control')).toBe('no-store')
  expect(await response.text()).toBe('ok')
  expect(await (await fetch(origin + object, { headers: { authorization: 'Bearer caller', cookie: 'private=1' } })).text()).toBe('%PDF')
  expect(requests).toEqual([
    ['/prefix' + path, 'Bearer session', expect.stringContaining('access_token_cookie=session'), ''],
    ['/prefix' + redeem, 'Bearer session', expect.stringContaining('access_token_cookie=session'), body],
    ['/prefix' + object, undefined, undefined, '']
  ])
})

it('keeps the signed URL out of network error logs and responses', async () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  const upstream = await serve(req => req.socket.destroy())
  const response = await fetch((await proxy(upstream)) + object)
  expect(response.status).toBe(502)
  expect(JSON.stringify(warn.mock.calls) + await response.text()).not.toMatch(/secret|X-Amz-|doc.pdf/)
})
