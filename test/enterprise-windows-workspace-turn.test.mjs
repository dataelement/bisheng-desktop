import { execFileSync } from 'node:child_process'
import { test } from 'vitest'

test('instruction discovery on a Windows drive can reach the model and save the reply', () => {
  // The local provider captures native realpath at import time. Isolate fault injection from other suites.
  execFileSync(process.execPath, ['--input-type=module', '-e', String.raw`
    import assert from 'node:assert/strict'
    import fs from 'node:fs'
    import { mkdtemp, mkdir, writeFile, symlink, rm } from 'node:fs/promises'
    import { syncBuiltinESMExports } from 'node:module'
    import { tmpdir } from 'node:os'
    import { join } from 'node:path'
    import { Context } from '@deepseek-ai/cordis'
    import { AgentRegistry } from '@deepseek-ai/dsh-agent'
    import * as AgentInstructions from '@deepseek-ai/dsh-agent-instructions'
    import { AgentLoop } from '@deepseek-ai/dsh-agent-loop'
    import { LlmRuntime, LlmAdapter, createUserMessage } from '@deepseek-ai/dsh-llm'
    import { SessionStore, SessionId } from '@deepseek-ai/dsh-session'
    import { SessionProjectionRegistry } from '@deepseek-ai/dsh-session-projection'
    import { SystemPrompt } from '@deepseek-ai/dsh-system-prompt'
    import * as NativeToolRegistry from '@deepseek-ai/dsh-tool-registry-native'
    import { ToolRuntime } from '@deepseek-ai/dsh-tools'
    import { WorkingDirectoryService } from '@deepseek-ai/dsh-working-directory'
    import { WorkspaceRegistry } from '@deepseek-ai/dsh-workspace'

    const root = await mkdtemp(join(tmpdir(), 'bisheng-turn-'))
    const cwd = join(root, 'workspace')
    const marker = join(cwd, '.git')
    const ctx = new Context()
    const native = fs.realpath.native
    const nativeLstat = fs.promises.lstat
    let faultPath, faultCode, deniedEntry
    let faults = 0
    const requests = []
    try {
      process.env.DSH_HOME = join(root, 'profile')
      process.env.DSH_AGENTS_HOME = join(root, 'home')
      await mkdir(cwd)
      await mkdir(join(root, '.git'))
      await writeFile(join(root, 'AGENTS.md'), 'parent instruction fixture')
      fs.realpath.native = (path, ...args) => {
        if (path === faultPath) {
          faults++
          const error = Object.assign(new Error('fixture native realpath'), { path, code: faultCode, syscall: 'realpath' })
          return args.at(-1)(error)
        }
        return native(path, ...args)
      }
      fs.promises.lstat = async (path, options) => {
        if (path === deniedEntry) throw Object.assign(new Error('fixture entry denied'), { path, code: 'EACCES', syscall: 'lstat' })
        return nativeLstat(path, options)
      }
      syncBuiltinESMExports()
      const { LocalFileSystem } = await import('@deepseek-ai/dsh-fs-local')
      await ctx.plugin(LocalFileSystem, { cwd })
      ctx.provide('workspaceRegistry', {
        list: () => [{ path: cwd }],
        readableSessionCwd: WorkspaceRegistry.prototype.readableSessionCwd
      })
      for (const plugin of [SessionStore, SessionProjectionRegistry, AgentRegistry, SystemPrompt,
        ToolRuntime, NativeToolRegistry, LlmRuntime, AgentLoop]) await ctx.plugin(plugin)
      await ctx.plugin(WorkingDirectoryService, { defaultDirectory: cwd })
      await ctx.plugin(AgentInstructions, { maxBytes: 8192, projectRootMarkers: ['.git', '.project-root'] })

      class Model extends LlmAdapter {
        async *stream(request) {
          requests.push(request)
          yield { type: 'text-delta', index: 0, text: 'hello from fixture' }
          yield { type: 'finish', reason: { kind: 'stop' } }
        }
      }
      ctx.llm.registerAdapter(['fixture'], new Model())
      const endings = new Map()
      ctx.on('session/event', (session, event) => {
        if (event.type === 'turn/end') endings.set(session.header.id, event.data.reason)
      })
      async function send(id, expectedRoot) {
        const before = requests.length
        const { agent } = await ctx.agents.create({ sessionId: SessionId(id), meta: { cwd },
          agentOptions: { provider: 'fixture', model: 'test' } })
        agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: 'hi' }] }))
        await agent.whenIdle()
        const events = agent.session.surface.nodes.map(seq => agent.session.eventAt(seq))
        const replies = events.filter(event => event.type === 'assistant/message')
        if (expectedRoot === undefined) {
          assert.equal(endings.get(id)?.kind, 'error', id)
          assert.ok(endings.get(id).error.message.includes(marker), endings.get(id).error.message)
          assert.equal(requests.length, before, id)
          assert.equal(replies.length, 0, id)
          return
        }
        assert.equal(endings.get(id)?.kind, 'completed', JSON.stringify(endings.get(id)))
        assert.equal(requests.length, before + 1, id)
        const messages = JSON.stringify(requests.at(-1).messages)
        assert.ok(messages.includes('"hi"'), messages)
        assert.equal(messages.includes('parent instruction fixture'), expectedRoot === root, id)
        assert.equal(replies.length, 1, id)
        assert.ok(replies[0].data.message.content.some(block => block.type === 'text' && block.text === 'hello from fixture'), id)
      }

      await send('normal-turn', root)
      faultPath = marker
      faultCode = 'EPERM'
      if (process.platform === 'win32') {
        deniedEntry = marker
        await send('metadata-denied')
        deniedEntry = undefined
        // The missing marker reports ENOENT first, then native realpath of its parent reports EPERM.
        faultPath = cwd
        await assert.rejects(ctx.fs.resolve(marker), error => error.cause?.path === cwd && error.cause.code === 'EPERM')
        await send('absent-marker', root)
        faultPath = marker
        await writeFile(marker, 'gitdir: ../checkout')
        const beforeMarker = faults
        await send('git-worktree-file', cwd)
        assert.equal(faults, beforeMarker, 'a regular marker needs no realpath')
        await rm(marker)
        await mkdir(marker)
        faultCode = 'UNKNOWN'
        await send('git-directory', cwd)
        await rm(marker, { recursive: true })
        await symlink(join(root, '.git'), marker, 'junction')
        await send('unresolved-junction')
        await rm(marker)
        const custom = join(cwd, '.project-root')
        await writeFile(custom, '')
        faultPath = custom
        const beforeCustom = faults
        await send('custom-project-marker', cwd)
        assert.equal(faults, beforeCustom, 'configured markers use the same metadata probe')
      } else {
        await send('posix-denied')
        faultCode = 'EIO'
        await send('posix-io-error')
      }
    } finally {
      fs.realpath.native = native
      fs.promises.lstat = nativeLstat
      syncBuiltinESMExports()
      await ctx.fiber.dispose()
      await rm(root, { recursive: true, force: true })
    }
  `], { timeout: 30_000, stdio: 'pipe' })
})
