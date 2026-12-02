import { readFileSync } from 'node:fs'
import { describe, expect, it, vi } from 'vitest'

const source = readFileSync(new URL('../packages/dsh-desktop-enterprise/work-ui-client.js', import.meta.url), 'utf8')
const resources = source.slice(source.indexOf('const RESOURCE_NS = '), source.indexOf('function installWorkCompletionNotifications('))
const installWorkResources = new Function('document', resources + '\nreturn installWorkResources')({
  getElementById: () => true
})

const options = {
  skills: { id: JSON.stringify({ name: 'review', label: 'Review', enterprise: true }), label: 'Review' },
  tools: { id: JSON.stringify({ name: 'mcp__bisheng__search', label: 'Search', connectionKey: 'fixture' }), label: 'Search' }
}

function setup({ phase = 'plain', occurrences = [], resolved = true } = {}) {
  let draftRev = 3
  const input = {
    state: { getSnapshot: () => ({ draftRev, phase, occurrences }) },
    focus: vi.fn(),
    insertReference: vi.fn(() => true)
  }
  const scope = { bail: vi.fn(() => { draftRev += 1 }) }
  const commands = new Map()
  const referenceSources = new Map()
  installWorkResources({
    sessions: { scope: () => resolved ? scope : undefined },
    conversation: { input: { for: () => input } },
    locale: { register() {}, bind: () => key => key },
    inputTriggers: { registerSource: source => referenceSources.set(source.name, source) },
    commandUi: { register: command => commands.set(command.name, command) },
    slots: { inject() {} },
    effect: callback => callback(),
    on() {}
  })
  const select = name => commands.get(name).ui.onSelect(options[name], { sessionId: 'task' })
  return { input, scope, select, referenceSources }
}

describe('Work popup caret', () => {
  it('opts tools, skills and knowledge spaces into two-step reference deletion', () => {
    const { referenceSources } = setup()
    expect(Object.fromEntries(Array.from(referenceSources, ([name, source]) => [name, source.selectReferenceBeforeDelete]))).toEqual({
      'desktop-knowledge': true,
      'desktop-skill': true,
      'desktop-tool': true
    })
  })

  it.each([
    ['skills', 'skill', 'plain'],
    ['tools', 'tool', 'claimed']
  ])('returns focus before inserting a reference from %s', (name, kind, phase) => {
    const { input, scope, select } = setup({ phase })
    select(name)
    expect(scope.bail).toHaveBeenCalledExactlyOnceWith(scope, 'slash/input-consume-token', { guard: { kind: 'bare-token', token: '/' + name } })
    expect(input.focus).toHaveBeenCalledBefore(input.insertReference)
    expect(input.insertReference).toHaveBeenCalledExactlyOnceWith({
      source: 'desktop-' + kind, appearance: kind, ref: options[name].id, label: options[name].label, clipboardText: '/' + options[name].label
    }, { start: 0, end: 0, draftRev: 4 })
  })

  it.each(['skills', 'tools'])('does not leave a %s popup when the draft is locked', name => {
    const { input, scope, select } = setup({ phase: 'submitting' })
    expect(() => select(name)).toThrow('Finish editing the current command')
    expect(scope.bail).not.toHaveBeenCalled()
    expect(input.focus).not.toHaveBeenCalled()
    expect(input.insertReference).not.toHaveBeenCalled()
  })

  it('keeps duplicate tool choices from inserting another chip or returning focus early', () => {
    const { input, select } = setup({ occurrences: [{ source: 'desktop-tool', ref: options.tools.id }] })
    select('tools')
    expect(input.focus).not.toHaveBeenCalled()
    expect(input.insertReference).not.toHaveBeenCalled()
  })

  it('does not focus another work task after the opening task is gone', () => {
    const { input, select } = setup({ resolved: false })
    expect(() => select('skills')).toThrow('Work task changed.')
    expect(input.focus).not.toHaveBeenCalled()
  })
})
