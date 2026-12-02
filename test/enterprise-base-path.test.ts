import { createServer } from 'node:http'
import { afterEach, describe, expect, it } from 'vitest'
import { parseAuthorization, requestJson } from '../packages/dsh-desktop-enterprise/contract.js'
import { resolveEnterpriseEndpoint } from '../packages/dsh-desktop-enterprise/desktop/enterprise-request'

const cleanup: Array<() => Promise<void>> = []
afterEach(async () => { for (const close of cleanup.splice(0)) await close() })

describe('enterprise deployment prefix', () => {
  it('sends config, authorization and token requests below a two-level prefix', async () => {
    const paths: string[] = []
    const server = createServer((req, res) => {
      paths.push(req.url ?? '')
      res.setHeader('content-type', 'application/json')
      res.end(JSON.stringify({ data: { ok: true } }))
    })
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    cleanup.push(() => new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())))
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('Missing listener')
    const base = 'http://127.0.0.1:' + address.port + '/team/bisheng'
    for (const route of ['config', 'authorizations', 'token']) {
      await requestJson(base, '/api/v1/dsh/' + route, { method: route === 'config' ? 'GET' : 'POST', body: route === 'config' ? undefined : {} })
    }
    expect(paths).toEqual(['config', 'authorizations', 'token'].map(route => '/team/bisheng/api/v1/dsh/' + route))
    expect((await resolveEnterpriseEndpoint(base, '/api/v1/dsh/models')).endpoint.href).toBe(base + '/api/v1/dsh/models')
    await expect(resolveEnterpriseEndpoint(base, 'https://other.example/api')).rejects.toMatchObject({ code: 'invalid_request' })
  })

  it('accepts only the authorization page within the configured deployment', () => {
    const base = 'https://enterprise.example/team/bisheng'
    const response = { auth_id: 'authorization-1', authorize_url: base + '/desktop-login?auth_id=authorization-1', expires_in: 60 }
    expect(parseAuthorization(response, base).authorize_url).toBe(response.authorize_url)
    for (const url of ['https://enterprise.example/desktop-login', 'https://enterprise.example/team/other/desktop-login', 'https://other.example/team/bisheng/desktop-login']) {
      expect(() => parseAuthorization({ ...response, authorize_url: url + '?auth_id=authorization-1' }, base)).toThrow('confirmed platform origin')
    }
  })
})
