import { describe, it, expect } from 'vitest'
import http from 'node:http'
import { EnterpriseClient } from '../packages/dsh-desktop-enterprise/enterprise-client.js'
import { createEnterpriseProxyHandler, PROXY_ROUTE_PREFIXES } from '../packages/dsh-desktop-enterprise/enterprise-proxy.js'

function startMockUpstream(handler) {
  return new Promise((resolve) => {
    const server = http.createServer(handler)
    server.listen(0, '127.0.0.1', () => {
      const port = server.address().port
      resolve({
        server,
        base: `http://127.0.0.1:${port}`,
        close: () => new Promise(res => server.close(res))
      })
    })
  })
}

describe('Enterprise Proxy Middleware', () => {
  it('drops the upstream response when the login is replaced during a request', async () => {
    let client
    const upstream = await startMockUpstream((req, res) => {
      if (req.url.endsWith('/web-session')) return res.end(JSON.stringify({ cookie: 'short-ticket' }))
      client.invalidate()
      res.end('previous history')
    })
    client = new EnterpriseClient({ getSessionAuth: async () => ({ base: upstream.base, tokens: { access_token: 'old' } }) })
    const local = http.createServer(createEnterpriseProxyHandler({ enterpriseClient: client }))
    await new Promise(resolve => local.listen(0, '127.0.0.1', resolve))
    try {
      const response = await fetch(`http://127.0.0.1:${local.address().port}/api/v1/chat/list`)
      expect(response.status).toBe(409)
      expect(await response.text()).not.toContain('previous history')
    } finally {
      await new Promise(resolve => local.close(resolve))
      await upstream.close()
    }
  })

  it('preserves signed object URLs without adding bearer authorization', async () => {
    let received
    const upstream = await startMockUpstream((req, res) => {
      received = { url: req.url, authorization: req.headers.authorization }
      res.writeHead(req.headers.authorization ? 400 : 200, { 'content-type': 'image/png' })
      res.end('image')
    })
    const handler = createEnterpriseProxyHandler({
      enterpriseClient: { _getSessionAuth: async () => ({ base: upstream.base, tokens: { access_token: 'token' } }), getWebSessionCookie: async () => 'cookie' }
    })
    const local = http.createServer(handler)
    await new Promise(resolve => local.listen(0, '127.0.0.1', resolve))
    try {
      const url = '/workspace/bisheng/icon/test?X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Credential=fixture&X-Amz-Signature=fixture'
      const response = await fetch(`http://127.0.0.1:${local.address().port}${url}`, { headers: { authorization: 'Bearer caller' } })
      expect(response.status).toBe(200)
      expect(received).toEqual({ url, authorization: undefined })
    } finally {
      await new Promise(resolve => local.close(resolve))
      await upstream.close()
    }
  })

  it('defines the required proxy prefix paths', () => {
    expect(PROXY_ROUTE_PREFIXES).toContain('/workspace')
    expect(PROXY_ROUTE_PREFIXES).toContain('/api/v1')
    expect(PROXY_ROUTE_PREFIXES).toContain('/api/auth')
    expect(PROXY_ROUTE_PREFIXES).toContain('/api/user')
  })

  it('forwards an isolated short ticket and never the native credential to an independent browser', async () => {
    let capturedHeaders = null
    const upstream = await startMockUpstream((req, res) => {
      if (req.url === '/api/v1/dsh/web-session') {
        res.end(JSON.stringify({ cookie: 'short-ticket', expires_in: 300 }))
        return
      }
      capturedHeaders = req.headers
      res.writeHead(200, {
        'content-type': 'text/html; charset=utf-8',
        'x-frame-options': 'DENY',
        'content-security-policy': "frame-ancestors 'none'",
        'set-cookie': 'some_session=abc; Domain=remote.example.com; Path=/'
      })
      res.end('<html><body>Workspace App</body></html>')
    })

    try {
      const mockAuth = {
        base: upstream.base,
        tokens: { access_token: 'mock-access-token-123' }
      }

      const handler = createEnterpriseProxyHandler({
        getSessionAuth: async () => mockAuth,
        refreshSessionTokens: async () => {}
      })

      const localServer = http.createServer(handler)
      await new Promise(res => localServer.listen(0, '127.0.0.1', res))
      const localPort = localServer.address().port

      try {
        const clientRes = await fetch(`http://127.0.0.1:${localPort}/workspace/knowledge?embed=dsh&dshLocale=zh`, {
          headers: {
            'x-custom-client': 'test-1'
          }
        })

        expect(clientRes.status).toBe(200)
        const text = await clientRes.text()
        expect(text).toContain('Workspace App')
        expect(text).toContain('dshChatPresentation')
        expect(text).toContain('dshHostLocale')
        expect(text).toContain('dsh:locale')

        // Verify injected headers on upstream
        expect(capturedHeaders['x-custom-client']).toBe('test-1')
        expect(capturedHeaders.authorization).toBe('Bearer short-ticket')
        expect(capturedHeaders.cookie).not.toContain('mock-access-token-123')
        expect(capturedHeaders.cookie).toContain('umi_locale=zh-CN')
        expect(capturedHeaders['accept-language']).toContain('zh-CN')

        // Verify stripped headers on downstream
        expect(clientRes.headers.get('x-frame-options')).toBeNull()
        expect(clientRes.headers.get('content-security-policy')).toBeNull()

        // Verify cleaned set-cookie and seeded locale cookie
        const setCookie = clientRes.headers.get('set-cookie')
        expect(setCookie).toContain('some_session=abc')
        expect(setCookie).toContain('access_token_cookie=short-ticket')
        expect(setCookie).not.toContain('mock-access-token-123')
        expect(setCookie).toContain('umi_locale=zh-CN')
        expect(setCookie?.toLowerCase()).not.toContain('domain=')
      } finally {
        await new Promise(res => localServer.close(res))
      }
    } finally {
      await upstream.close()
    }
  })

  it('automatically refreshes token and retries on 401', async () => {
    let attempts = 0
    let tokensUsed = []

    const upstream = await startMockUpstream((req, res) => {
      const auth = req.headers.authorization
      if (req.url.startsWith('/api/v1/dsh/web-session')) {
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ cookie: 'web-cookie-for-' + (auth?.split(' ')[1] || 'none'), expires_in: 300 }))
        return
      }
      attempts++
      tokensUsed.push(auth)

      if (auth?.includes('initial-expired-token')) {
        res.writeHead(401, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ detail: 'Token expired' }))
        return
      }

      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ ok: true, attempts }))
    })

    try {
      let currentToken = 'initial-expired-token'
      const handler = createEnterpriseProxyHandler({
        getSessionAuth: async () => ({
          base: upstream.base,
          tokens: { access_token: currentToken }
        }),
        refreshSessionTokens: async () => {
          currentToken = 'fresh-valid-token'
        }
      })

      const localServer = http.createServer(handler)
      await new Promise(res => localServer.listen(0, '127.0.0.1', res))
      const localPort = localServer.address().port

      try {
        const clientRes = await fetch(`http://127.0.0.1:${localPort}/api/v1/user/info`, {
          method: 'GET'
        })

        expect(clientRes.status).toBe(200)
        const data = await clientRes.json()
        expect(data.ok).toBe(true)
        expect(attempts).toBe(2)
        expect(tokensUsed).toEqual(['Bearer web-cookie-for-initial-expired-token', 'Bearer web-cookie-for-fresh-valid-token'])
      } finally {
        await new Promise(res => localServer.close(res))
      }
    } finally {
      await upstream.close()
    }
  })

  it('redirects /workspace to login when no session is active', async () => {
    const handler = createEnterpriseProxyHandler({
      getSessionAuth: async () => null,
      refreshSessionTokens: async () => {}
    })

    const localServer = http.createServer(handler)
    await new Promise(res => localServer.listen(0, '127.0.0.1', res))
    const localPort = localServer.address().port

    try {
      const clientRes = await fetch(`http://127.0.0.1:${localPort}/workspace/c/new`, {
        redirect: 'manual'
      })
      expect(clientRes.status).toBe(302)
      expect(clientRes.headers.get('location')).toContain('login=enterprise')

      const apiRes = await fetch(`http://127.0.0.1:${localPort}/api/v1/user/info`)
      expect(apiRes.status).toBe(401)
    } finally {
      await new Promise(res => localServer.close(res))
    }
  })
})

it('keeps upstream native credentials and auth cookies out of the local browser', async () => {
  let headers
  const upstream = await startMockUpstream((req, res) => {
    headers = req.headers
    res.writeHead(200, { 'set-cookie': ['platform_access_sid=remote; Path=/', 'platform_session_hint=sid', 'platform_refresh_sid=refresh', 'access_token_cookie=remote', 'app=allowed'] })
    res.end('ok')
  })
  const proxy = createEnterpriseProxyHandler({ enterpriseClient: {
    _getSessionAuth: async () => ({ base: upstream.base, tokens: { access_token: 'native-at' } }),
    getWebSessionCookie: async () => 'short-cookie'
  } })
  const local = http.createServer(proxy)
  await new Promise(resolve => local.listen(0, '127.0.0.1', resolve))
  try {
    const response = await fetch('http://127.0.0.1:' + local.address().port + '/workspace/', {
      headers: { authorization: 'Bearer browser', cookie: 'platform_session_hint=x; platform_access_x=browser; ordinary=ok' }
    })
    expect(headers.authorization).toBe('Bearer short-cookie')
    expect(headers.cookie).toContain('ordinary=ok')
    expect(headers.cookie).not.toMatch(/browser|platform_/)
    const cookies = response.headers.get('set-cookie')
    expect(cookies).toContain('app=allowed')
    expect(cookies).not.toMatch(/remote|platform_|native-at/)
  } finally { await new Promise(resolve => local.close(resolve)); await upstream.close() }
})

it.each([null, 'native-at'])('does not proxy a native credential if a separate short ticket is unavailable (%s)', async ticket => {
  let calls = 0
  const upstream = await startMockUpstream((_req, res) => { calls++; res.end('unexpected') })
  const local = http.createServer(createEnterpriseProxyHandler({ enterpriseClient: {
    _getSessionAuth: async () => ({ base: upstream.base, tokens: { access_token: 'native-at' } }),
    getWebSessionCookie: async () => ticket
  } }))
  await new Promise(resolve => local.listen(0, '127.0.0.1', resolve))
  try {
    const response = await fetch('http://127.0.0.1:' + local.address().port + '/api/v1/user/info')
    expect(response.status).toBe(401)
    expect(calls).toBe(0)
  } finally { await new Promise(resolve => local.close(resolve)); await upstream.close() }
})
