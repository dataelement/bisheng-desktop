import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { SessionId } from '@deepseek-ai/dsh-session'
import SessionStore from '@deepseek-ai/dsh-session-store'
import PersistedSessionDataService from '@deepseek-ai/dsh-session-data-persisted'
import * as JsonlSessionPersistence from '@deepseek-ai/dsh-session-persistence-jsonl'
import { SessionProjectionRegistry } from '@deepseek-ai/dsh-session-projection'
import { AgentRegistry, assembleContextFor } from '@deepseek-ai/dsh-agent'
import { AgentLoop } from '@deepseek-ai/dsh-agent-loop'
import { SystemPrompt } from '@deepseek-ai/dsh-system-prompt'
import * as NativeToolRegistry from '@deepseek-ai/dsh-tool-registry-native'
import { ToolRuntime } from '@deepseek-ai/dsh-tools'
import { LlmRuntime, LlmAdapter, createUserMessage } from '@deepseek-ai/dsh-llm'
import { applyWorkCitations, citationPrompt } from '../packages/dsh-desktop-enterprise/work-citations.js'
import { applyWorkResources } from '../packages/dsh-desktop-enterprise/work-resources.js'

const source = { kind: 'rag', ref: 'S2', citationId: 'work_' + 'a'.repeat(32), itemId: '1',
  sourceKey: 's_' + 'b'.repeat(32), groupKey: 'g_' + 'c'.repeat(32) }
const account = { connected: true, connectionKey: 'local', base: 'https://example.org', tenant: { id: 3 }, user: { id: 8 } }

async function start(root, request) {
  const ctx = new Context()
  const routes = new Map()
  ctx.provide('connection', { fetch: { register: route => routes.set(route.path, route.fetch) } })
  await ctx.plugin(SessionStore)
  await ctx.plugin(JsonlSessionPersistence, { root, compression: 'zstd' })
  for (const plugin of [SessionProjectionRegistry, PersistedSessionDataService, AgentRegistry, SystemPrompt,
    ToolRuntime, NativeToolRegistry, LlmRuntime, AgentLoop]) await ctx.plugin(plugin)
  const config = { request, state: () => account, refreshState: async () => {} }
  const citations = applyWorkCitations(ctx, config)
  const resources = applyWorkResources(ctx, { ...config, citations })
  const index = async (sessionId, messageId) => {
    const path = '/api/enterprise.work-citations'
    const response = await routes.get(path)(new Request('http://localhost' + path, {
      method: 'POST', body: JSON.stringify({ sessionId, messageId, operation: 'index' })
    }))
    return response.json()
  }
  return { ctx, index, resources, citations }
}

it('rebuilds cited sources after a real tool turn, cold JSONL restore and fork without searching again', async () => {
  const root = await mkdtemp(join(tmpdir(), 'work-source-replay-'))
  const id = SessionId('search-session')
  const scopes = [], prompts = []
  const request = async ({ operation, scope }) => {
    if (operation === 'list') return { spaces: [{ id: 1, name: 'Rules' }] }
    scopes.push(scope)
    return { chunks: [{ content: 'Second page', ref: 'S2' }], workCitations: { version: 1, entries: [source] } }
  }
  class Model extends LlmAdapter {
    async *stream(input) {
      prompts.push(JSON.stringify(input.messages))
      if (prompts.length === 1) {
        const name = 'bisheng_knowledge_search', args = '{"query":"rules"}'
        yield { type: 'block-start', index: 0, blockType: 'tool-call' }
        yield { type: 'tool-call-delta', index: 0, id: 'query', name, argumentsDelta: args }
        yield { type: 'block-end', index: 0, block: { type: 'tool-call', id: 'query', name, arguments: args } }
        yield { type: 'finish', reason: { kind: 'tool-calls' } }
        return
      }
      yield { type: 'text-delta', index: 0, text: 'Rule [S2] [S9]' }
      yield { type: 'finish', reason: { kind: 'stop' } }
    }
  }
  const expected = { entries: [{ kind: source.kind, ref: source.ref, sourceKey: source.sourceKey, groupKey: source.groupKey }] }
  let handle, running, messageId
  try {
    running = await start(root, request)
    const { ctx, resources, index } = running
    ctx.llm.registerAdapter(['local'], new Model())
    handle = await ctx.agents.create({ sessionId: id, agentOptions: { provider: 'local', model: 'mock' } })
    const assemble = () => ctx.systemPrompt.assemble(assembleContextFor(handle.agent))
    expect(JSON.stringify((await assemble()).contexts)).not.toContain(citationPrompt)
    await resources.select(id, [1])
    expect(JSON.stringify((await assemble()).contexts)).toContain(citationPrompt)
    handle.agent.send(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: 'rules' }] }), 'next-turn', true)
    await handle.agent.whenIdle()
    const events = ctx.sessions.get(id).data.snapshotEvents()
    messageId = events.filter(e => e.type === 'assistant/message').at(-1).data.message.id
    expect(prompts).toHaveLength(2)
    expect(prompts[1]).toContain('Second page')
    expect(prompts[1]).not.toContain(source.citationId)
    expect(await index(id, messageId)).toEqual(expected)
    await resources.select(id, [])
    expect(JSON.stringify((await assemble()).contexts)).not.toContain(citationPrompt)
    await handle.dispose()
    handle = null
    await ctx.fiber.dispose()
    running = await start(root, request)
    const data = await running.ctx.sessionData.open(id, { mode: 'write' })
    const child = await data.fork(SessionId('search-branch'), { at: data.snapshotEvents().at(-1).seq, meta: { parentSession: id } })
    for (const log of [data, child]) {
      const session = running.ctx.sessions.prepare(log, { mode: 'restore' })
      const leave = running.ctx.sessions.enter(session)
      running.ctx.sessions.announce(session)
      try {
        expect(await running.index(session.id, messageId)).toEqual(expected)
        const context = await running.citations.begin(session)
        if (log === data) expect(context.scope).toBe(scopes[0])
        else expect(context.scope).not.toBe(scopes[0])
      } finally { leave(); await log.close() }
    }
    expect(scopes).toHaveLength(1)
  } finally {
    await handle?.dispose()
    await running?.ctx.fiber.dispose()
    await rm(root, { recursive: true, force: true })
  }
})
