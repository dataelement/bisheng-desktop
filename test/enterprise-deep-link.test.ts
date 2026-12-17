import { describe, expect, it } from 'vitest'
import {
  enterpriseLoginDeepLinkFromArgv,
  isInsecurePrivateHttpOrigin,
  normalizeEnterpriseServerUrl,
  parseEnterpriseLoginDeepLink,
  parseWorkbenchDeepLink,
  resolveEnterpriseUrl,
  workbenchDeepLinkFromArgv
} from '../packages/dsh-desktop-enterprise/deep-link.js'

describe('BiSheng enterprise deep link', () => {
  it('accepts only the fixed login destination and one server origin', () => {
    const parsed = parseEnterpriseLoginDeepLink(
      'bisheng://login?server=https%3A%2F%2Fbisheng.example.com'
    )
    expect(parsed.serverUrl).toBe('https://bisheng.example.com')
    expect(parsed.url).toBe('bisheng://login?server=https%3A%2F%2Fbisheng.example.com')
  })

  it('accepts the development login scheme without changing the server origin', () => {
    const parsed = parseEnterpriseLoginDeepLink(
      'bisheng-dev://login?server=https%3A%2F%2Fbisheng.example.com'
    )
    expect(parsed.serverUrl).toBe('https://bisheng.example.com')
    expect(parsed.url).toBe('bisheng-dev://login?server=https%3A%2F%2Fbisheng.example.com')
  })

  it('accepts the product-configured DSH protocol without changing the login payload', () => {
    const base = 'https://dsh.example.com'
    const link = 'dsh-desktop://login?server=' + encodeURIComponent(base)
    expect(parseEnterpriseLoginDeepLink(link, { protocols: ['dsh-desktop', 'dsh-desktop-dev'] }).serverUrl).toBe(base)
    expect(() => parseEnterpriseLoginDeepLink('bisheng://login?server=' + encodeURIComponent(base), { protocols: ['dsh-desktop'] })).toThrow()
  })

  it.each(['http://127.0.0.1:17860', 'http://[::1]:17860'])('allows literal loopback HTTP without a development opt-in: %s', (base) => {
    expect(normalizeEnterpriseServerUrl(base, { allowInsecureLoopback: false })).toBe(base)
    expect(isInsecurePrivateHttpOrigin(base)).toBe(false)
    expect(parseEnterpriseLoginDeepLink('bisheng://login?server=' + encodeURIComponent(base)).serverUrl).toBe(base)
  })

  it.each([
    'http://8.8.8.8',
    'http://bisheng.example.com:8080',
    'http://bisheng.internal',
    'http://localhost:17860',
    'http://192.168.106.119:30006',
    'http://10.1.2.3',
    'http://172.15.0.1',
    'http://172.32.0.1',
    'http://[fd12:3456::1]',
    'http://[2001:db8::1]'
  ])('requires confirmation for every non-loopback HTTP origin: %s', (base) => {
    expect(() => normalizeEnterpriseServerUrl(base)).toThrow('explicit confirmation')
    expect(() => normalizeEnterpriseServerUrl(base, { allowInsecureLoopback: true })).toThrow('explicit confirmation')
    expect(isInsecurePrivateHttpOrigin(base)).toBe(true)
    expect(normalizeEnterpriseServerUrl(base, { allowInsecurePrivateHttp: true })).toBe(base)
    const link = 'bisheng://login?server=' + encodeURIComponent(base)
    expect(() => parseEnterpriseLoginDeepLink(link)).toThrow('explicit confirmation')
    expect(parseEnterpriseLoginDeepLink(link, { allowInsecurePrivateHttp: true }).serverUrl).toBe(base)
  })

  it.each(['https://bisheng.example.com/bisheng', 'https://bisheng.example.com/team/platform'])('preserves deployment prefixes: %s', (base) => {
    expect(normalizeEnterpriseServerUrl(base + '/')).toBe(base)
    const link = 'bisheng://login?server=' + encodeURIComponent(base + '/')
    expect(parseEnterpriseLoginDeepLink(link).serverUrl).toBe(base)
    expect(resolveEnterpriseUrl('/api/v1/dsh/config', base).href).toBe(base + '/api/v1/dsh/config')
    expect(resolveEnterpriseUrl('api/v1/dsh/config', base + '/').href).toBe(base + '/api/v1/dsh/config')
    expect(resolveEnterpriseUrl(base + '/workspace', base).href).toBe(base + '/workspace')
  })

  it.each(['https://other.example.com/api', '//other.example.com/api', '../api', '/%2e%2e/api', 'https://bisheng.example.com/team-other/api', 'https://bisheng.example.com/api'])('rejects requests escaping the platform base: %s', (path) => {
    expect(() => resolveEnterpriseUrl(path, 'https://bisheng.example.com/team')).toThrow()
  })

  it.each(['https://bisheng.example.com/team?token=x', 'https://bisheng.example.com/team#fragment', 'https://user:secret@bisheng.example.com/team'])('still rejects unsafe server addresses: %s', (base) => {
    expect(() => normalizeEnterpriseServerUrl(base)).toThrow()
  })

  it('requires HTTP confirmation for a deployment prefix', () => {
    const base = 'http://bisheng.example.com/team'
    expect(() => normalizeEnterpriseServerUrl(base)).toThrow('explicit confirmation')
    expect(normalizeEnterpriseServerUrl(base, { allowInsecurePrivateHttp: true })).toBe(base)
  })

  it('keeps HTTPS warning-free', () => {
    expect(normalizeEnterpriseServerUrl('https://bisheng.example.com')).toBe('https://bisheng.example.com')
    expect(isInsecurePrivateHttpOrigin('https://bisheng.example.com')).toBe(false)
    expect(isInsecurePrivateHttpOrigin('not a URL')).toBe(false)
  })

  it.each([
    'bisheng://login?server=https%3A%2F%2Fbisheng.example.com&code=legacy',
    'bisheng://login?server=https%3A%2F%2Fbisheng.example.com&server=https%3A%2F%2Fother.example.com',
    'bisheng://login/path?server=https%3A%2F%2Fbisheng.example.com',
    'bisheng://other?server=https%3A%2F%2Fbisheng.example.com',
    'bisheng://login?server=https%3A%2F%2Fuser%3Asecret%40bisheng.example.com',
    'bisheng://login?server=ftp%3A%2F%2Fbisheng.example.com'
  ])('rejects an unsafe or legacy link: %s', (link) => {
    expect(() => parseEnterpriseLoginDeepLink(link)).toThrow()
  })

  it('finds a valid login argument without accepting a malformed one', () => {
    expect(enterpriseLoginDeepLinkFromArgv([
      '/Applications/DSH Desktop.app',
      'bisheng://login?server=https%3A%2F%2Fbisheng.example.com&code=legacy',
      'bisheng://login?server=https%3A%2F%2Fbisheng.example.com'
    ])?.serverUrl).toBe('https://bisheng.example.com')
  })
})

describe('BiSheng workbench deep link (F009)', () => {
  it('accepts the four actions with one absolute project path and canonicalizes the link', () => {
    const parsed = parseWorkbenchDeepLink('bisheng://workbench/publish?path=' + encodeURIComponent('/Users/me/visits'))
    expect(parsed).toEqual({ action: 'publish', path: '/Users/me/visits', url: 'bisheng://workbench/publish?path=%2FUsers%2Fme%2Fvisits' })
    expect(parseWorkbenchDeepLink('bisheng-dev://workbench/try/?path=' + encodeURIComponent('C:\\Users\\me\\visits')).path).toBe('C:\\Users\\me\\visits')
    for (const action of ['try', 'publish', 'status', 'apply']) expect(parseWorkbenchDeepLink(`bisheng://workbench/${action}?path=%2Fp`).action).toBe(action)
    expect(parseWorkbenchDeepLink('dsh-desktop://workbench/status?path=%2Fp', { protocols: ['dsh-desktop'] }).action).toBe('status')
    // publish may carry rebase=online (publish on top of the merged online version); nothing else, and on nothing else.
    expect(parseWorkbenchDeepLink('bisheng://workbench/publish?path=%2Fp&rebase=online')).toMatchObject({ action: 'publish', path: '/p', rebaseOnline: true, url: 'bisheng://workbench/publish?path=%2Fp&rebase=online' })
    expect(parseWorkbenchDeepLink('bisheng://workbench/publish?path=%2Fp')).not.toHaveProperty('rebaseOnline')
    for (const bad of ['bisheng://workbench/try?path=%2Fp&rebase=online', 'bisheng://workbench/publish?path=%2Fp&rebase=yes', 'bisheng://workbench/publish?path=%2Fp&rebase=online&rebase=online', 'bisheng://workbench/publish?rebase=online', 'bisheng://workbench/publish?path=%2Fp&path=%2Fq', 'bisheng://workbench/publish?path=%2Fp&x=1']) expect(() => parseWorkbenchDeepLink(bad), bad).toThrow()
  })

  it('rejects other hosts, unknown actions, relative or traversing paths and extra parameters', () => {
    for (const link of [
      'bisheng://login?server=https%3A%2F%2Fe', 'bisheng://workbench/delete?path=%2Fp', 'bisheng://workbench/publish',
      'bisheng://workbench/publish?path=relative%2Fdir', 'bisheng://workbench/publish?path=%2Fa%2F..%2Fb', 'bisheng://workbench/publish?path=%2Fp&extra=1',
      'bisheng://workbench/publish?path=%2Fp#frag', 'bisheng://user@workbench/publish?path=%2Fp', 'https://workbench/publish?path=%2Fp',
      'bisheng://workbench/publish?path=' + encodeURIComponent('/p\u0000x')
    ]) expect(() => parseWorkbenchDeepLink(link), link).toThrow()
    expect(() => parseWorkbenchDeepLink('bisheng://workbench/publish?path=%2Fp', { protocols: ['dsh-desktop'] })).toThrow()
  })

  it('finds a workbench link in argv and ignores login links and malformed ones', () => {
    expect(workbenchDeepLinkFromArgv(['app', 'bisheng://login?server=https%3A%2F%2Fe', 'bisheng://workbench/bogus?path=%2Fp', 'BISHENG://workbench/apply?path=%2Fp'])).toMatchObject({ action: 'apply', path: '/p' })
    expect(workbenchDeepLinkFromArgv(['app', 'bisheng://login?server=https%3A%2F%2Fe'])).toBeUndefined()
  })
})
