import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { expect, it, vi } from 'vitest'
import type { EnterpriseServiceOptions } from '../packages/dsh-desktop-enterprise/desktop/enterprise-service'
import { startEnterpriseDesktop } from '../packages/dsh-desktop-enterprise/desktop/enterprise-desktop'

vi.mock('../packages/dsh-desktop-enterprise/desktop/enterprise-service', () => ({
  EnterpriseService: class {
    constructor(private options: EnterpriseServiceOptions) {}
    async restore() {
      this.options.note?.({ event: 'enterprise_state_transition', revision: 2, requestId: 'req-catalog', errorCode: 'catalog_down', oldPhase: 'connected', newPhase: 'degraded', oldModelsAvailable: true, newModelsAvailable: false, oldModelCount: 1, newModelCount: 0 })
    }
    async stop() {}
  }
}))
vi.mock('../packages/dsh-desktop-enterprise/desktop/credential-broker', () => ({
  startEnterpriseCredentialBroker: async () => ({ async stop() {} })
}))

it('retains false and zero transition values in the desktop diagnostic sink', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'desktop-diagnostics-'))
  const lines: string[] = []
  const runtime = await startEnterpriseDesktop({
    userDataPath: directory, allowInsecureLoopback: true,
    safeStorage: { isEncryptionAvailable: () => false, encryptString: () => Buffer.alloc(0), decryptString: () => '' },
    fetchImpl: async () => new Response(), note: line => lines.push(line)
  })
  try {
    expect(lines).toEqual(['[enterprise] enterprise_state_transition requestId=req-catalog revision=2 errorCode=catalog_down oldPhase=connected newPhase=degraded oldModelsAvailable=true newModelsAvailable=false oldModelCount=1 newModelCount=0'])
  } finally {
    await runtime.stop()
    await rm(directory, { recursive: true, force: true })
  }
})
