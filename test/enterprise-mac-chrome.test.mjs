import { Context } from '@deepseek-ai/cordis'
import { ToolCallId } from '@deepseek-ai/dsh-llm'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import ToolsService from '@deepseek-ai/dsh-tools'
import { NativeToolRegistry } from '@deepseek-ai/dsh-tools/pipeline'
import { expect, it, vi } from 'vitest'
import { changesChromeHome, installMacChromePolicy, MAC_CHROME_GUIDANCE } from '../packages/dsh-desktop-enterprise/mac-chrome.js'

const chrome = '"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"'
const retry = [
  'CHROME=' + chrome,
  'PROFILE="$(mktemp -d /tmp/preview.XXXXXX)"',
  'mkdir -p "$PROFILE/home" "$PROFILE/tmp"',
  'HOME="$PROFILE/home" TMPDIR="$PROFILE/tmp" "$CHROME" \\',
  '  --headless=new --user-data-dir="$PROFILE/data" --screenshot=preview.png about:blank'
].join('\n')
const normal = retry.replace('HOME="$PROFILE/home" ', '')

const examples = [
  "cat > example.txt <<'END'\nHOME=/tmp/demo chrome --headless\nEND",
  "printf '%s\\n' 'example\nHOME=/tmp/demo chrome --headless\n' > example-2.txt",
  'printf "%s" "example\nHOME=/tmp/demo chrome --headless\n" > example-3.txt',
  'cat > example.txt <<-END\n\tHOME=/tmp/demo chrome --headless\n\tEND',
  'cat <<A <<B > example.txt\nHOME=/tmp/demo chrome\nA\nHOME=/tmp/demo chrome\nB'
]

it.each([
  'cat <<EOF\nexample\nEOF\nHOME=/tmp/demo chrome --headless',
  'HOME="$HOME/other" chrome --headless',
  'HOME=/tmp/demo > out chrome --headless',
  'cat > foo <<EOF\ntext\nEOF\nenv HOME=/tmp/demo chromium --headless | cat',
  retry, retry + ' --no-sandbox',
  'env HOME=/tmp/test ' + chrome + ' --headless',
  'export HOME=/tmp/test; chromium --headless',
  'HOME=/tmp/test /Applications/Google\\ Chrome.app/Contents/MacOS/Google\\ Chrome --screenshot=x',
  'HOME="$(mktemp -d)" google-chrome --headless',
  'HOME=$(mktemp -d) google-chrome --headless',
  'CHROME=' + chrome + '; HOME=/tmp/work "${CHROME}" --headless'
])('recognizes a temporary Chrome home in case %#', command => {
  expect(changesChromeHome(command, '/Users/test')).toBe(true)
})

it.each([
  ...examples,
  'HOME="$HOME/" chrome --headless', 'HOME="$HOME/." chrome --headless',
  'HOME=/Users/test/ chromium', 'HOME=/tmp/foo | cat; chrome',
  'HOME=/tmp/foo & chrome', 'HOME=/tmp/foo printf x > out; chrome',
  'HOME=/tmp/test chrome --version', 'HOME=/tmp/test npm run build > chrome',
  normal, normal + ' --no-sandbox', 'HOME="$HOME" chromium', 'HOME=/Users/test chrome',
  'HOME=/tmp/test npm test && chromium', 'HOME=/tmp/test echo chrome',
  'echo "HOME=/tmp/test chrome"', 'cat <<EOF\nHOME=/tmp/test chrome\nEOF',
  'HOME=/tmp/test python3 render.py # chrome', 'XDG_CONFIG_HOME=/tmp/test chrome',
  'export OLD="$HOME"; export HOME=/tmp/test; export HOME="$OLD"; chromium'
])('leaves other commands alone in case %#', command => {
  expect(changesChromeHome(command, '/Users/test')).toBe(false)
})

const unchangedHome = 'HOME=~ chrome --headless'
const skippedExport = 'false && export HOME=/tmp/demo; chrome --headless'
const wrappedChrome = 'HOME=/tmp/demo command chrome --headless'

it.each([
  [unchangedHome, false],
  ['HOME=~/. chrome --headless', false],
  ['export HOME=~; chrome --headless', false],
  ['env HOME=~ chrome --headless', false],
  ['HOME="~" chrome --headless', true],
  ["HOME='~' chrome --headless", true],
  ['HOME=~/other chrome --headless', true],
  ['export HOME=/tmp/demo; HOME=~ chrome --headless', true],
  [skippedExport, false],
  ['true || export HOME=/tmp/demo; chrome --headless', false],
  ['true && export HOME=/tmp/demo; chrome --headless', true],
  ['false || export HOME=/tmp/demo; chrome --headless', true],
  ['false && HOME=/tmp/demo chrome --headless', false],
  ['false && true || HOME=/tmp/demo chrome --headless', true],
  ['true || false && HOME=/tmp/demo chrome --headless', true],
  ['! true && export HOME=/tmp/demo; chrome --headless', false],
  ['test -f flag && export HOME=/tmp/demo; chrome --headless', false],
  ['test -f flag && export HOME=/tmp/demo && chrome --headless', true],
  ['export HOME=/tmp/demo; false && export HOME=/Users/test; chrome --headless', true],
  [wrappedChrome, true],
  ['HOME=/tmp/demo command -p -- ' + chrome + ' --headless', true],
  ['command env HOME=/tmp/demo chromium --headless', true],
  ['HOME=/tmp/demo command -v chrome', false],
  ['HOME=/tmp/demo command -V chrome', false],
  ['HOME=/tmp/demo command chrome --version', false],
  ['HOME=/tmp/demo command printf chrome', false],
  ['command chrome --headless', false]
])('checks Bash launch semantics for %s', (command, blocked) => {
  expect(changesChromeHome(command, '/Users/test')).toBe(blocked)
})

it('does not register the desktop policy on a macOS Web server', () => {
  vi.stubEnv('DSH_WEB_RUNTIME', '1')
  try {
    const inject = vi.fn()
    installMacChromePolicy({ inject }, 'darwin')
    expect(inject).not.toHaveBeenCalled()
  } finally {
    vi.unstubAllEnvs()
  }
})

it('does not require the tool services in a minimal profile', async () => {
  const ctx = new Context()
  try {
    await installMacChromePolicy(ctx, 'darwin')?.await()
  } finally {
    await ctx.fiber.dispose()
  }
})

it.each(['darwin', 'linux', 'win32'])('checks the real Harness dispatch path on %s', async platform => {
  const ctx = new Context()
  try {
    // This fixture never persists a session or starts a browser.
    const projections = { register: vi.fn().mockResolvedValue({}) }
    ctx.provide('sessionProjections', projections)
    await ctx.plugin(SystemPrompt).await()
    await ctx.plugin(ToolsService).await()
    ctx.tools.setRoot(new NativeToolRegistry())
    const execute = vi.fn(async (_args) => 'ok')
    let remote = false
    const target = {
      host: 'bound', environment: 'bound',
      resolveHost: () => remote ? { id: 'remote' } : undefined,
      resolveEnvironment: () => remote ? { id: 'remote' } : undefined
    }
    ctx.tools.register({
      ...target,
      name: 'bash', description: 'Record dispatch', parameters: { type: 'object' },
      output: { schema: { type: 'string' }, render: () => [{ type: 'text', text: 'ok' }] },
      execute
    })
    await installMacChromePolicy(ctx, platform)?.await()
    const prompt = await ctx.systemPrompt.assemble()
    expect(prompt.sections.some(section => section.text === MAC_CHROME_GUIDANCE)).toBe(platform === 'darwin')
    const agent = {}
    async function run(command, standalone = false) {
      const batch = await ctx.tools.execute({
        calls: [{ type: 'tool-call', name: 'bash', id: ToolCallId('test'), arguments: JSON.stringify({ command }) }],
        agent: standalone ? undefined : agent, signal: new AbortController().signal
      })
      return batch.results[0]?.result
    }
    const blocked = [retry, retry + ' --no-sandbox', wrappedChrome]
    for (const command of blocked) {
      const result = await run(command)
      if (platform === 'darwin') expect(result).toMatchObject({ isError: true, error: { message: expect.stringContaining('--user-data-dir') } })
      else expect(result?.isError).toBeFalsy()
    }
    expect(execute).toHaveBeenCalledTimes(platform === 'darwin' ? 0 : blocked.length)
    for (const command of [...examples, unchangedHome, skippedExport]) {
      await run(command)
      expect(execute.mock.calls.at(-1)?.[0]).toEqual({ command })
    }
    await run(normal)
    expect(execute.mock.calls.at(-1)?.[0]).toEqual({ command: normal })
    await run(retry, true)
    expect(execute.mock.calls.at(-1)?.[0]).toEqual({ command: retry })
    remote = true
    const count = execute.mock.calls.length
    await run(retry)
    expect(execute).toHaveBeenCalledTimes(count + 1)
    remote = false
    ctx.on('tools/pre-execute', async () => ({ kind: 'deny', reason: 'existing policy' }))
    expect(await run(retry)).toMatchObject({ error: { message: 'existing policy' } })
  } finally {
    await ctx.fiber.dispose()
  }
})
