import { spawnSync } from 'node:child_process'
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

// Compare only fixed, harmless probes against the shell used by the local
// runner. Never pass agent input to a shell or launch a browser here.
it.skipIf(process.platform !== 'darwin')('agrees with macOS Bash for direct and prepared HOME prefixes', () => {
  const home = '/Users/test'
  for (const prefix of [
    'saved=$HOME HOME=$saved ',
    'unset saved; saved=$HOME HOME=$saved ',
    'unset saved; saved=/tmp/change HOME=$saved ',
    'unset saved; saved=/tmp/change HOME=$saved true; ',
    'unset HOME; ',
    'env -u HOME ',
    'saved=$HOME; unset HOME; HOME=$saved; ',
    'saved=$HOME; unset HOME; export HOME=$saved; '
  ]) {
    const result = spawnSync('/bin/bash', ['-c', prefix + '/usr/bin/printenv HOME'], {
      encoding: 'utf8', env: { HOME: home, PATH: '/usr/bin:/bin' }, timeout: 3000
    })
    expect(result.stderr).toBe('')
    expect([0, 1]).toContain(result.status)
    expect(changesChromeHome(prefix + 'google-chrome', home), prefix).toBe(result.stdout !== home + '\n')
  }
})

it.each([
  // /bin/bash 3.2 -c sees the outer saved value on the first external
  // command. An explicit unset is a builtin and changes prefix visibility.
  ['saved=$HOME HOME=$saved google-chrome', true],
  ['unset saved; saved=$HOME HOME=$saved google-chrome', false],
  ['unset saved; /usr/bin/true; saved=$HOME HOME=$saved google-chrome', true],
  ['unset saved; saved=/tmp/change HOME=$saved chrome', true],
  ['true; saved=$HOME HOME=$saved chrome', false],
  ['(unset saved); saved=$HOME HOME=$saved chrome', true],
  ['unset saved; saved="$HOME" copy=$saved HOME="$copy" command chrome', false],
  ['saved=/tmp/change; saved=$HOME HOME=$saved chrome', true],
  ['saved=$HOME; saved=/tmp/change HOME=$saved chrome', false],
  ['saved=$HOME; saved=/tmp/change HOME=$saved echo ok; HOME=$saved chrome', false],
  ['saved=/tmp/change; saved=$HOME HOME=$saved echo ok; HOME=$saved chrome', true],
  ['HOME=/tmp/change result=$(chrome) echo ok', true],
  ['HOME=/tmp/change echo "$(chrome)"', false],
  ['HOME=/tmp/change env HOME=$HOME chrome', false],
  ['HOME=/tmp/change export other=ok; chrome', false],
  ['unset HOME; chrome', true],
  ['saved=$HOME; unset HOME; HOME=$saved; chrome', true],
  ['saved=$HOME; unset HOME; HOME=$saved; export HOME; chrome', false],
  ['saved=$HOME; unset HOME; export HOME=$saved; chrome', false],
  ['saved=$HOME; unset HOME; HOME=$saved echo ok; chrome', true],
  ['unset HOME; HOME="${HOME-/Users/test}" chrome', false],
  ['HOME=; HOME="${HOME-/Users/test}" chrome', true],
  ['unset -v -- OTHER HOME; chrome', true],
  ['command unset HOME; google-chrome', true],
  ['unset -f HOME; chrome', false],
  ['unset OTHER; chrome', false],
  ['(unset HOME); chrome', false],
  ['false && unset HOME; chrome', false],
  ['saved=$HOME; unset HOME; HOME=$saved chrome', false],
  ['unset HOME; env HOME=/Users/test chrome', false],
  ['unset HOME; chrome --version', false],
  ['env -u HOME echo ok; chrome', false]
])('models Bash command prefixes and unset without leaking scope: %s', (command, expected) => {
  expect(changesChromeHome(command, '/Users/test')).toBe(expected)
})

it.each([
  ['saved=$HOME HOME=$saved; chrome', false],
  ['saved=$HOME; HOME=$saved chrome', false],
  ['saved="$HOME" copy="$saved" HOME="$copy"; chrome', false],
  ['saved=/tmp/change HOME=$saved; chrome', true],
  ['saved=$HOME; saved=/tmp/change HOME=$saved; chrome', true],
  ['saved=$HOME; saved=/tmp/change echo ok; HOME=$saved chrome', false],
  ['HOME=/tmp/change echo ok; chrome', false],
  ['HOME=/tmp/change result=$(chrome); echo ok', true]
])('tracks standalone assignment order and command scope: %s', (command, expected) => {
  expect(changesChromeHome(command, '/Users/test')).toBe(expected)
})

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

const batch = 'CHROME=' + chrome + '; for size in 360 768 1440; do HOME=/tmp/demo "$CHROME" --headless --window-size="$size,800"; done'
const wrappedEnv = 'env -u TMPDIR HOME=/tmp/demo chrome --headless'
const fallback = 'HOME="${HOME:-/tmp/demo}" chrome --headless'

it.each([
  [batch, true],
  [batch.replace('HOME=/tmp/demo ', ''), false],
  ['for i in; do HOME=/tmp/demo chrome; done', false],
  ['for i in a b; do (export HOME=/tmp/demo); chrome; done', false],
  ['if [ -x ' + chrome + ' ]; then HOME=/tmp/demo ' + chrome + '; fi', true],
  ['if false; then HOME=/tmp/demo chrome; else chrome; fi', false],
  ['if true; then chrome; else HOME=/tmp/demo chrome; fi', false],
  ['if false; then :; elif true; then HOME=/tmp/demo chrome; fi', true],
  ['while false; do HOME=/tmp/demo chrome; done', false],
  ['while read size; do HOME=/tmp/demo chrome; done', true],
  ['(export HOME=/tmp/demo; chrome --headless)', true],
  ['(export HOME=/tmp/demo); chrome', false],
  ['{ export HOME=/tmp/demo; }; chrome', true],
  ['{ HOME=/tmp/demo chrome; } > out', true],
  ['{ export HOME=/tmp/demo; } | cat; chrome', false],
  ['{ export HOME=/tmp/demo; } & chrome', false],
  ['false && (HOME=/tmp/demo chrome)', false],
  ['report=$(HOME=/tmp/demo chrome --headless)', true],
  ['echo "$(HOME=/tmp/demo chrome --headless)"', true],
  ["echo '$(HOME=/tmp/demo chrome --headless)'", false],
  ['echo "$(export HOME=/tmp/demo)"; chrome', false],
  ['preview() { HOME=/tmp/demo chrome; }; echo ok', false]
])('inspects nested Bash launches in %s', (command, blocked) => {
  expect(changesChromeHome(command, '/Users/test')).toBe(blocked)
})

it.each([
  ['HOME=/tmp/demo exec chrome --headless', true],
  ['HOME=/tmp/demo exec -a preview chrome --headless', true],
  ['HOME=/tmp/demo exec -a chrome printf ok', false],
  ['HOME=/tmp/demo exec chrome --version', false],
  [wrappedEnv, true],
  ['env -- HOME=/tmp/demo chrome --headless', true],
  ['exec /usr/bin/env -i -u TMPDIR HOME=/tmp/demo ' + chrome, true],
  ['env -u TMPDIR HOME=/tmp/demo printf chrome', false],
  ['export HOME=/tmp/demo; env -u TMPDIR HOME=/Users/test chrome', false],
  ['CHROME=$(command -v chrome); HOME=/tmp/demo "$CHROME" --headless', true],
  ['HOME=/tmp/demo "$(command -v chrome)" --headless', true],
  ['HOME=/tmp/demo "$(command -v printf)" chrome', false],
  ['CHROME=chrome; HOME=/tmp/demo \'$CHROME\' --headless', false],
  ['HOME=/tmp/demo command -v chrome', false]
])('distinguishes wrapped launches and lookups in %s', (command, blocked) => {
  expect(changesChromeHome(command, '/Users/test')).toBe(blocked)
})

it.each([
  [fallback, false],
  ['HOME="${HOME%/}" chrome', false],
  ['HOME="${HOME:?}" chrome', false],
  ['HOME="${HOME:-/tmp/demo}/preview" chrome', true],
  ['export HOME=/tmp/demo; HOME="${HOME%/}" chrome', true],
  ['export HOME=/tmp/demo; HOME="${HOME:-/Users/test}" chrome', true],
  ['HOME=; HOME="${HOME:-/tmp/demo}" chrome', true],
  ["HOME='$HOME' chrome", true],
  ["HOME='${HOME}' chrome", true],
  ['HOME=\\$HOME chrome', true],
  ['HOME="\\$HOME" chrome', true],
  ["env HOME='$HOME' chrome", true],
  ['env HOME="${HOME:-/tmp/demo}" chrome', false],
  ['export HOME="${HOME%/}"; chrome', false],
  ['OLD=$HOME; export HOME=/tmp/demo; HOME="$OLD" chrome', false]
])('uses Bash quoting and HOME expansion in %s', (command, blocked) => {
  expect(changesChromeHome(command, '/Users/test')).toBe(blocked)
})


it.each([
  ['for i in 1 2; do chrome; HOME=/tmp/demo; done', true],
  ['for i in 1; do chrome; HOME=/tmp/demo; done', false],
  ['for HOME in /tmp/a /tmp/b; do chrome; done', true],
  ['for HOME in "/tmp/demo"; do :; done; chrome', true],
  ["for HOME in '/tmp/demo'; do :; done; chrome", true],
  ['for HOME in "$HOME"; do :; done; chrome', false],
  ['for size in "1"; do export HOME=/tmp/demo; done; chrome', true],
  ['for HOME in "$HOME" "$HOME/."; do chrome; done', false],
  ['for HOME in "$HOME" /tmp/demo; do chrome; done', true],
  ['for browser in printf chrome; do HOME=/tmp/demo "$browser"; done', true],
  ['for i in 1 2; do HOME=/tmp/demo printf x; chrome; done', false],
  ['for line in "$(HOME=/tmp/demo chrome)"; do echo "$line"; done', true],
  ['HOME=/tmp/demo exec -a preview -l chrome', true],
  ['HOME=/tmp/demo exec -cl chrome', true],
  ['HOME=/tmp/demo exec -c env HOME=/Users/test chrome', false],
  ['env -u HOME HOME=/Users/test chrome', false],
  ['env -u HOME chrome', true],
  ['env -S "HOME=/tmp/demo chrome --headless"', true],
  ['env -S "HOME=/tmp/demo printf chrome"', false],
  ['env "HOME=~" chrome', true],
  ['env "HOME=$HOME" chrome', false],
  ['declare -x HOME=/tmp/demo; chrome', true],
  ['declare -rx HOME=/tmp/demo; chrome', true],
  ['typeset -r -x HOME=/tmp/demo; chrome', true],
  ['declare -rx HOME="$HOME"; chrome', false],
  ['typeset HOME=/tmp/demo; chrome', true],
  ['declare -p HOME; echo HOME=/tmp/demo chrome', false],
  ['HOME="${HOME/absent/other}" chrome', false],
  ['HOME="${HOME/test/other}" chrome', true],
  ['HOME=/tmp/demo nice chrome', true],
  ['CHROME=$(which chrome); HOME=/tmp/demo "$CHROME"', true],
  ['HOME=/tmp/demo which chrome', false]
])('checks loop state and launcher arguments in %s', (command, blocked) => {
  expect(changesChromeHome(command, '/Users/test')).toBe(blocked)
})

it('bounds repeated variable expansion and nested loops', () => {
  const script = 'x=a; ' + 'x="$x$x"; '.repeat(40) + 'for i in 1 2; do '.repeat(24)
    + 'HOME=/tmp/demo printf chrome; ' + 'done; '.repeat(24) + 'HOME=/tmp/demo chrome'
  expect(changesChromeHome(script, '/Users/test')).toBe(true)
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
    const blocked = ['unset HOME; chrome', 'unset saved; saved=/tmp/change HOME=$saved chrome', 'saved=/tmp/change HOME=$saved; chrome', retry, retry + ' --no-sandbox', wrappedChrome, batch, wrappedEnv, "HOME='$HOME' chrome"]
    for (const command of blocked) {
      const result = await run(command)
      if (platform === 'darwin') expect(result).toMatchObject({ isError: true, error: { message: expect.stringContaining('--user-data-dir') } })
      else expect(result?.isError).toBeFalsy()
    }
    expect(execute).toHaveBeenCalledTimes(platform === 'darwin' ? 0 : blocked.length)
    for (const command of [...examples, unchangedHome, skippedExport, fallback, 'unset saved; saved=$HOME HOME=$saved chrome', 'saved=$HOME HOME=$saved; chrome']) {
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
